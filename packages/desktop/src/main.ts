/**
 * Clipvero desktop auto-editor: Electron main process. Measures and plans in
 * Node, previews with the Remotion Player in the window, and renders with
 * Remotion here in the main process (the setup Remotion documents for
 * Electron). The window can only use files the user picked in a dialog.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { existsSync, readFileSync } from "node:fs";
import { basename, extname, join, resolve } from "node:path";
import {
  introSchema,
  planEdit,
  type EditPlan,
  type Signals,
} from "@clipvero/video-engine/auto-edit";
import {
  measureSignals,
  probeSource,
} from "../../../src/server/auto-edit/signals";
import {
  fileServer,
  mediaFiles,
  mediaMap,
  renderTutorial,
} from "../../../src/server/auto-edit/render";
import type { AnalyzeRequest, RenderEvent } from "./api";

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

const imageKeys = (images: string[]) =>
  Object.fromEntries(images.map((p, i) => [`intro-${i}`, allowed(p)]));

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
    title: "Choose a screen recording",
    properties: ["openFile"],
    filters: [{ name: "Video", extensions: ["mp4", "mov", "mkv", "webm"] }],
  });
  const path = result.filePaths[0];
  if (result.canceled || !path) return null;
  picked.add(resolve(path));
  const info = await probeSource(path);
  return { path: resolve(path), name: basename(path), ...info };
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

ipcMain.handle("analyze", async (_event, request: AnalyzeRequest) => {
  const path = allowed(request.path);
  if (!signalCache.has(path)) signalCache.set(path, measureSignals(path));
  const signals = await signalCache.get(path)!;
  const keys = Object.keys(imageKeys(request.intro?.images ?? []));
  return planEdit(signals, {
    style: request.style,
    targetSeconds: request.targetSeconds,
    topic: request.topic,
    markers: request.markers,
    intro: request.intro?.title
      ? introSchema.parse({ ...request.intro, images: keys })
      : null,
  });
});

ipcMain.handle("preview", async (_event, path: string, images: string[]) => {
  const files = mediaFiles(paths.sfxDir, allowed(path), imageKeys(images));
  await preview?.close();
  preview = await fileServer(files);
  return { source: preview.url("source"), media: mediaMap(files, preview.url) };
});

ipcMain.handle(
  "render",
  async (event, plan: EditPlan, path: string, images: string[]) => {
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
      images: imageKeys(images),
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
