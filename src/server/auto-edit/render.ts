/**
 * Renders a tutorial edit plan with the shared Remotion composition. The raw
 * recording, the sound pack and intro screenshots are served from a loopback
 * server with a per-run token, so nothing else on the machine can read them.
 * Used by the CLI now and by the desktop app's main process next.
 */
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import {
  openBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import {
  editPlanSchema,
  outputSize,
  planSeconds,
  type EditPlan,
} from "@clipvero/video-engine/auto-edit";
import { sfxMedia } from "@clipvero/video-engine/sfx";
import { binary, collect, probeSource } from "./signals";

const MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".flac": "audio/flac",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** Serves exactly the files named in `files`, with byte ranges for video. */
export async function fileServer(files: Record<string, string>) {
  const token = randomBytes(24).toString("hex");
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const path = files[decodeURIComponent(url.pathname.slice(1))];
      if (url.searchParams.get("token") !== token || !path) {
        res.writeHead(404).end();
        return;
      }
      const info = await stat(path);
      const match = req.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
      const start = match ? Number(match[1]) : 0;
      const end =
        match && match[2]
          ? Math.min(Number(match[2]), info.size - 1)
          : info.size - 1;
      if (start > end || start >= info.size) {
        res.writeHead(416).end();
        return;
      }
      res.writeHead(match ? 206 : 200, {
        "Content-Type":
          MIME[extname(path).toLowerCase()] ?? "application/octet-stream",
        "Access-Control-Allow-Origin": "*",
        "Accept-Ranges": "bytes",
        "Content-Length": end - start + 1,
        ...(match
          ? { "Content-Range": `bytes ${start}-${end}/${info.size}` }
          : {}),
      });
      if (req.method === "HEAD") return void res.end();
      createReadStream(path, { start, end }).pipe(res);
    } catch {
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Could not start the local media server.");
  const base = `http://127.0.0.1:${address.port}`;
  return {
    url: (key: string) => `${base}/${encodeURIComponent(key)}?token=${token}`,
    close: () => new Promise<void>((ok) => server.close(() => ok())),
  };
}

const AUDIO = new Set([".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac"]);
const VIDEO = new Set([".mp4", ".mov", ".mkv", ".webm"]);

/**
 * The files a tutorial render may read: the recording, the built-in sounds,
 * and named extras (intro screenshots and gameplay, library music, sounds
 * and images).
 */
export function mediaFiles(
  sfxDir: string,
  source: string,
  images: Record<string, string> = {},
) {
  const files: Record<string, string> = { source: resolve(source) };
  for (const [key, path] of Object.entries(sfxMedia)) {
    const file = resolve(sfxDir, path.replace(/^\/sfx\//, ""));
    if (existsSync(file)) files[key] = file;
  }
  for (const [key, path] of Object.entries(images)) files[key] = resolve(path);
  return files;
}

export function mediaMap(
  files: Record<string, string>,
  url: (key: string) => string,
) {
  return Object.fromEntries(
    Object.keys(files)
      .filter((k) => k !== "source")
      .map((k) => [
        k,
        {
          src: url(k),
          kind: AUDIO.has(extname(files[k]).toLowerCase())
            ? "audio"
            : VIDEO.has(extname(files[k]).toLowerCase())
              ? "video"
              : "image",
        },
      ]),
  );
}

export type RenderOptions = {
  plan: EditPlan;
  source: string;
  output: string;
  /** Intro screenshots: media key -> file path. */
  images?: Record<string, string>;
  onProgress?: (progress: number) => void;
  /** Render a single PNG at this output frame instead of the whole video. */
  stillFrame?: number;
  /** Repository root, for the composition entry and the sound pack. */
  root?: string;
  /** Packaged apps: a prebuilt composition bundle, so no bundling at runtime. */
  serveUrl?: string;
  /** Packaged apps: where the sound pack lives (default root/public/sfx). */
  sfxDir?: string;
  /** Packaged apps: a bundled Chrome Headless Shell. */
  browserExecutable?: string;
  /** Packaged apps: the Remotion compositor outside app.asar. */
  binariesDirectory?: string;
};

/** Bundles the composition entry; only used where no prebuilt bundle exists. */
export async function bundleComposition(root: string, outDir: string) {
  const { bundle } = await import("@remotion/bundler");
  return bundle({
    entryPoint: resolve(root, "packages/video-engine/src/root.tsx"),
    outDir,
    publicDir: null,
  });
}

export async function renderTutorial(options: RenderOptions) {
  const plan = editPlanSchema.parse(options.plan);
  const root = options.root ?? process.cwd();
  const files = mediaFiles(
    options.sfxDir ?? resolve(root, "public/sfx"),
    options.source,
    options.images,
  );
  const binariesDirectory = options.binariesDirectory ?? null;
  const server = await fileServer(files);
  const browser = await openBrowser("chrome", {
    browserExecutable:
      options.browserExecutable ??
      (process.env.REMOTION_BROWSER_EXECUTABLE?.trim() || undefined),
    chromiumOptions: { gl: "angle" },
  });
  try {
    const serveUrl =
      options.serveUrl ??
      (await bundleComposition(
        root,
        resolve(root, `.render/tutorial-bundle-${process.pid}`),
      ));
    const media = mediaMap(files, server.url);
    const inputProps = { plan, source: server.url("source"), media };
    const composition = await selectComposition({
      serveUrl,
      id: "TutorialEdit",
      inputProps,
      puppeteerInstance: browser,
      binariesDirectory,
    });
    if (options.stillFrame !== undefined) {
      await renderStill({
        composition,
        serveUrl,
        inputProps,
        frame: options.stillFrame,
        output: options.output,
        puppeteerInstance: browser,
        binariesDirectory,
      });
      return null;
    }
    const common = {
      composition,
      serveUrl,
      inputProps,
      puppeteerInstance: browser,
      binariesDirectory,
      // Sharp code text: near-lossless frames from the browser and a low
      // CRF, since YouTube re-encodes everything anyway.
      jpegQuality: 95,
      crf: 16,
    };
    if (composition.durationInFrames <= CHUNK_FRAMES) {
      await renderMedia({
        ...common,
        codec: "h264",
        colorSpace: "bt709",
        enforceAudioTrack: true,
        outputLocation: options.output,
        onProgress: ({ progress }) => options.onProgress?.(progress),
      });
    } else {
      await renderInChunks(common, options);
    }
    // Check the file that came out, not the one we asked for.
    const info = await probeSource(options.output);
    const expected = outputSize(plan);
    if (
      info.width !== expected.width ||
      info.height !== expected.height ||
      Math.abs(info.duration - planSeconds(plan)) > 0.25 ||
      !info.hasAudio
    )
      throw new Error(
        `Rendered video failed validation: ${info.width}x${info.height}, ${info.duration.toFixed(2)} s, audio ${info.hasAudio}.`,
      );
    return info;
  } finally {
    await browser.close({ silent: true });
    await server.close();
  }
}

/** Frames per piece when a long edit is rendered in pieces (5 minutes). */
const CHUNK_FRAMES = 9000;

type RenderCommon = Omit<
  Parameters<typeof renderMedia>[0],
  "codec" | "outputLocation"
>;

/**
 * Long edits (a 30-minute tutorial is 60,000 frames) render in 5-minute
 * pieces, each retried on its own and kept next to the output until the
 * whole edit is done, so a failure late in the run loses one piece, not an
 * hour of work, and running the same plan again picks up where it stopped.
 * Pieces carry uncompressed sound, which is encoded once at the join, so
 * there are no gaps or clicks between pieces.
 */
async function renderInChunks(common: RenderCommon, options: RenderOptions) {
  const total = common.composition.durationInFrames;
  const dir = `${options.output}.pieces`;
  await mkdir(dir, { recursive: true });
  const key = createHash("sha256")
    .update(JSON.stringify(common.inputProps?.plan ?? null))
    .digest("hex")
    .slice(0, 12);
  const ranges: [number, number][] = [];
  for (let from = 0; from < total; from += CHUNK_FRAMES)
    ranges.push([from, Math.min(total, from + CHUNK_FRAMES) - 1]);
  const pieces: string[] = [];
  let done = 0;
  for (const [i, range] of ranges.entries()) {
    const out = join(dir, `${key}-${i}.mkv`);
    const frames = range[1] - range[0] + 1;
    if (!existsSync(out)) {
      const partial = join(dir, `${key}-${i}.partial.mkv`);
      for (let attempt = 1; ; attempt++) {
        try {
          await renderMedia({
            ...common,
            codec: "h264-mkv",
            colorSpace: "bt709",
            enforceAudioTrack: true,
            frameRange: range,
            outputLocation: partial,
            onProgress: ({ progress }) =>
              options.onProgress?.(((done + progress * frames) / total) * 0.98),
          });
          break;
        } catch (error) {
          if (attempt >= 3) throw error;
        }
      }
      await rename(partial, out);
    }
    done += frames;
    pieces.push(out);
  }
  const list = join(dir, `${key}.txt`);
  await writeFile(
    list,
    pieces.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"),
  );
  await collect(binary("ffmpeg"), [
    "-v",
    "error",
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "192k",
    "-movflags",
    "+faststart",
    options.output,
  ]);
  await rm(dir, { recursive: true, force: true });
  options.onProgress?.(1);
}
