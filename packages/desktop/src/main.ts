/**
 * Clipvero desktop auto-editor: Electron main process. Measures and plans in
 * Node, previews with the Remotion Player in the window, and renders with
 * Remotion here in the main process (the setup Remotion documents for
 * Electron). The window can only use files the user picked in a dialog.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { basename, extname, join, resolve } from "node:path";
import {
  introSchema,
  musicSchema,
  overlaySchema,
  planEdit,
  soundSchema,
  type EditPlan,
  type Signals,
} from "@clipvero/video-engine/auto-edit";
import {
  joinRecordings,
  measureSignals,
  probeSource,
} from "../../../src/server/auto-edit/signals";
import {
  fileServer,
  mediaFiles,
  mediaMap,
  renderTutorial,
} from "../../../src/server/auto-edit/render";
import { sfxId, sfxNames } from "@clipvero/video-engine/sfx";
import type {
  AnalyzeRequest,
  IntroMedia,
  LibraryItem,
  LibraryKind,
  RenderEvent,
} from "./api";

/** The repository root: composition entry and sound pack live there. */
const ROOT = resolve(__dirname, "../../..");

/**
 * Where the render pieces live. In development they come from the repository
 * (the composition is bundled on first render). In the installed app,
 * scripts/package.ts puts them in the resources folder: a prebuilt
 * composition, the sound pack, Chrome Headless Shell, and the Remotion
 * compositor and FFmpeg unpacked from app.asar so they can run.
 */
function packagedPaths() {
  if (!app.isPackaged) return { sfxDir: join(ROOT, "public/sfx") };
  const res = process.resourcesPath;
  const unpacked = join(res, "app.asar.unpacked", "node_modules");
  const manifest = JSON.parse(
    readFileSync(join(res, "render-manifest.json"), "utf8"),
  ) as { compositor: string; browser: string; ffmpeg: string; ffprobe: string };
  process.env.FFMPEG_PATH = join(unpacked, manifest.ffmpeg);
  process.env.FFPROBE_PATH = join(unpacked, manifest.ffprobe);
  const browser = join(res, "browser", manifest.browser);
  return {
    sfxDir: join(res, "sfx"),
    serveUrl: join(res, "remotion-bundle"),
    binariesDirectory: join(unpacked, manifest.compositor),
    browserExecutable: existsSync(browser) ? browser : undefined,
  };
}
let paths: ReturnType<typeof packagedPaths> = { sfxDir: "" };
const picked = new Set<string>();
const signalCache = new Map<string, Promise<Signals>>();
let preview: Awaited<ReturnType<typeof fileServer>> | null = null;
let rendering = false;

function allowed(path: string) {
  if (!picked.has(resolve(path)))
    throw new Error("Choose the file again from the dialog.");
  return resolve(path);
}

/** Media keys for the promo intro files, as the composition names them. */
function introKeys(intro: IntroMedia) {
  const keys: Record<string, string> = Object.fromEntries(
    intro.images.map((p, i) => [`intro-${i}`, allowed(p)]),
  );
  if (intro.video) keys["intro-video"] = allowed(intro.video);
  return keys;
}

/**
 * The creator's media library: music, sound effects and images imported once
 * and reused across videos. Files are copied into the app's data folder, so
 * moving or deleting the originals does not break old edits. The built-in
 * sound pack is listed too, but cannot be removed.
 */
const LIBRARY_EXTENSIONS: Record<LibraryKind, string[]> = {
  music: ["mp3", "wav", "ogg", "m4a", "aac", "flac"],
  sound: ["mp3", "wav", "ogg", "m4a", "aac", "flac"],
  image: ["png", "jpg", "jpeg", "webp"],
};
const libraryDir = () => join(app.getPath("userData"), "library");
const libraryIndex = () => join(libraryDir(), "library.json");

type StoredItem = Omit<LibraryItem, "key" | "builtin"> & { file: string };

function readLibrary(): StoredItem[] {
  try {
    return JSON.parse(readFileSync(libraryIndex(), "utf8")) as StoredItem[];
  } catch {
    return [];
  }
}

function writeLibrary(items: StoredItem[]) {
  mkdirSync(libraryDir(), { recursive: true });
  writeFileSync(libraryIndex(), JSON.stringify(items, null, 2));
}

function listLibrary(): LibraryItem[] {
  const builtins: LibraryItem[] = sfxNames.map((name) => ({
    id: name,
    key: sfxId(name),
    name: `${name[0].toUpperCase()}${name.slice(1)} (built-in)`,
    kind: "sound",
    volume: 0.6,
    builtin: true,
  }));
  return [
    ...readLibrary().map((item) => ({
      id: item.id,
      key: `lib-${item.id}`,
      name: item.name,
      kind: item.kind,
      volume: item.volume,
      builtin: false,
    })),
    ...builtins,
  ];
}

/** Media keys for the library's own files (built-in sounds are added anyway). */
function libraryKeys() {
  return Object.fromEntries(
    readLibrary()
      .map((item) => [`lib-${item.id}`, join(libraryDir(), item.file)] as const)
      .filter(([, path]) => existsSync(path)),
  );
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: "#0f141b",
    title: "Clipvero Auto Editor",
    webPreferences: {
      preload: join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  void win.loadFile(join(__dirname, "index.html"));
  return win;
}

ipcMain.handle("pick-recording", async () => {
  const result = await dialog.showOpenDialog({
    title: "Choose a recording (or several parts of one video)",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm"] }],
  });
  if (result.canceled || !result.filePaths.length) return null;
  // OBS names files by date and time, so name order is recording order.
  const parts = result.filePaths
    .map((p) => resolve(p))
    .sort((a, b) =>
      basename(a).localeCompare(basename(b), undefined, { numeric: true }),
    );
  parts.forEach((p) => picked.add(p));
  let path = parts[0];
  if (parts.length > 1) {
    const dir = join(app.getPath("userData"), "joined");
    mkdirSync(dir, { recursive: true });
    path = join(
      dir,
      `${basename(parts[0], extname(parts[0]))}-joined-${parts.length}.mp4`,
    );
    await joinRecordings(parts, path);
    picked.add(path);
  }
  const info = await probeSource(path);
  return {
    path,
    name:
      parts.length > 1 ? `${parts.length} recordings joined` : basename(path),
    parts: parts.map((p) => basename(p)),
    ...info,
  };
});

ipcMain.handle("pick-gameplay", async () => {
  const result = await dialog.showOpenDialog({
    title: "Choose a gameplay clip for the intro",
    properties: ["openFile"],
    filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm"] }],
  });
  const path = result.filePaths[0];
  if (result.canceled || !path) return null;
  picked.add(resolve(path));
  return resolve(path);
});

ipcMain.handle("pick-images", async () => {
  const result = await dialog.showOpenDialog({
    title: "Choose game screenshots",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp"] }],
  });
  if (result.canceled) return [];
  const chosen = result.filePaths.slice(0, 6).map((p) => resolve(p));
  chosen.forEach((p) => picked.add(p));
  return chosen;
});

ipcMain.handle("library-list", () => listLibrary());

ipcMain.handle("library-add", async (_event, kind: LibraryKind) => {
  if (!(kind in LIBRARY_EXTENSIONS)) throw new Error("Unknown library kind.");
  const result = await dialog.showOpenDialog({
    title:
      kind === "music"
        ? "Add background music"
        : kind === "sound"
          ? "Add sound effects"
          : "Add images",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: kind, extensions: LIBRARY_EXTENSIONS[kind] }],
  });
  if (result.canceled) return listLibrary();
  const items = readLibrary();
  mkdirSync(libraryDir(), { recursive: true });
  for (const path of result.filePaths) {
    const id = randomUUID();
    const file = `${id}${extname(path).toLowerCase()}`;
    copyFileSync(path, join(libraryDir(), file));
    items.push({
      id,
      name: basename(path, extname(path)).slice(0, 80),
      kind,
      volume: kind === "music" ? 0.08 : 1,
      file,
    });
  }
  writeLibrary(items);
  return listLibrary();
});

ipcMain.handle(
  "library-update",
  (_event, id: string, change: { name?: string; volume?: number }) => {
    const items = readLibrary().map((item) =>
      item.id === id
        ? {
            ...item,
            name: change.name?.slice(0, 80) ?? item.name,
            volume:
              change.volume === undefined
                ? item.volume
                : Math.min(2, Math.max(0, change.volume)),
          }
        : item,
    );
    writeLibrary(items);
    return listLibrary();
  },
);

ipcMain.handle("library-remove", (_event, id: string) => {
  const items = readLibrary();
  const item = items.find((i) => i.id === id);
  if (item) rmSync(join(libraryDir(), item.file), { force: true });
  writeLibrary(items.filter((i) => i.id !== id));
  return listLibrary();
});

ipcMain.handle("analyze", async (_event, request: AnalyzeRequest) => {
  const path = allowed(request.path);
  if (!signalCache.has(path)) signalCache.set(path, measureSignals(path));
  const signals = await signalCache.get(path)!;
  const keys = Object.keys(
    introKeys({
      images: request.intro?.images ?? [],
      video: request.intro?.video ?? null,
    }),
  );
  // Library references must name files that exist, so a stale edit cannot
  // point the renderer anywhere else.
  const known = new Set([
    ...Object.keys(libraryKeys()),
    ...sfxNames.map((n) => sfxId(n)),
  ]);
  const music =
    request.music && known.has(request.music.key)
      ? musicSchema.parse(request.music)
      : null;
  const sounds = (request.sounds ?? [])
    .filter((s) => known.has(s.key))
    .map((s) => soundSchema.parse(s));
  const overlays = (request.overlays ?? [])
    .filter((o) => o.image === null || known.has(o.image))
    .map((o) => overlaySchema.parse(o));
  return planEdit(signals, {
    style: request.style,
    targetSeconds: request.targetSeconds,
    topic: request.topic,
    markers: request.markers,
    music,
    sounds,
    overlays,
    intro: request.intro?.title
      ? introSchema.parse({
          ...request.intro,
          images: keys.filter((k) => k !== "intro-video"),
          video: keys.includes("intro-video") ? "intro-video" : null,
        })
      : null,
  });
});

ipcMain.handle("preview", async (_event, path: string, intro: IntroMedia) => {
  const files = mediaFiles(paths.sfxDir, allowed(path), {
    ...libraryKeys(),
    ...introKeys(intro),
  });
  await preview?.close();
  preview = await fileServer(files);
  return { source: preview.url("source"), media: mediaMap(files, preview.url) };
});

ipcMain.handle(
  "render",
  async (event, plan: EditPlan, path: string, intro: IntroMedia) => {
    if (rendering) throw new Error("A render is already running.");
    const source = allowed(path);
    const save = await dialog.showSaveDialog({
      title: "Export edited video",
      defaultPath: source.replace(extname(source), ".edited.mp4"),
      filters: [{ name: "MP4 video", extensions: ["mp4"] }],
    });
    if (save.canceled || !save.filePath) return false;
    const send = (e: RenderEvent) => event.sender.send("render-event", e);
    rendering = true;
    void renderTutorial({
      plan,
      source,
      output: save.filePath,
      images: { ...libraryKeys(), ...introKeys(intro) },
      root: ROOT,
      ...paths,
      onProgress: (progress) => send({ type: "progress", progress }),
    })
      .then((info) =>
        send({
          type: "done",
          output: save.filePath!,
          duration: info?.duration ?? 0,
        }),
      )
      .catch((error: Error) => send({ type: "error", message: error.message }))
      .finally(() => (rendering = false));
    return true;
  },
);

ipcMain.handle("reveal", (_event, path: string) =>
  shell.showItemInFolder(resolve(path)),
);

void app.whenReady().then(() => {
  try {
    paths = packagedPaths();
  } catch (error) {
    dialog.showErrorBox(
      "Clipvero could not start",
      `The installed render files are missing or damaged. Reinstall the app.\n\n${String(error)}`,
    );
    app.quit();
    return;
  }
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});
app.on("window-all-closed", () => {
  void preview?.close();
  if (process.platform !== "darwin") app.quit();
});
