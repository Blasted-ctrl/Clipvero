/**
 * Measures the signals the tutorial auto-editor plans from, using FFmpeg only:
 * loudness per 50 ms of audio, and how much (and where) the screen changed
 * between frames sampled at 4 per second on a 320x180 grey thumbnail.
 * Everything streams, so a long recording never sits in memory as video.
 */
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import type { Box, Signals } from "@clipvero/video-engine/auto-edit";

const require = createRequire(import.meta.url);

export function binary(name: "ffmpeg" | "ffprobe") {
  return (
    process.env[name === "ffmpeg" ? "FFMPEG_PATH" : "FFPROBE_PATH"] ||
    ((name === "ffmpeg"
      ? require("ffmpeg-static")
      : require("ffprobe-static").path) as string)
  );
}

const AUDIO_RATE = 16000;
const HOP = 0.05;
const VIDEO_FPS = 4;
const THUMB_W = 320;
const THUMB_H = 180;
/** Share of the frame height, from the bottom, measured on its own. */
const BOTTOM_BAND = 0.06;
/** A grey level change smaller than this is compression noise, not change. */
const PIXEL_DELTA = 18;

export type SourceInfo = {
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
};

export async function probeSource(path: string): Promise<SourceInfo> {
  const out = await collect(binary("ffprobe"), [
    "-v",
    "error",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    path,
  ]);
  const data = JSON.parse(out.toString()) as {
    format?: { duration?: string };
    streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  const video = data.streams?.find((s) => s.codec_type === "video");
  const duration = Number(data.format?.duration);
  if (!video?.width || !video.height || !Number.isFinite(duration))
    throw new Error("The file is not a readable video recording.");
  return {
    duration,
    width: video.width,
    height: video.height,
    hasAudio: Boolean(data.streams?.some((s) => s.codec_type === "audio")),
  };
}

export function collect(command: string, args: string[]) {
  return new Promise<Buffer>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    const chunks: Buffer[] = [];
    let stderr = "";
    child.stdout.on("data", (c: Buffer) => chunks.push(c));
    child.stderr.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-4000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve(Buffer.concat(chunks))
        : reject(new Error(`${command} failed: ${stderr.trim()}`)),
    );
  });
}

/** Streams raw bytes from FFmpeg, handing over whole records of `size` bytes. */
function stream(
  args: string[],
  size: number,
  onRecord: (record: Buffer) => void,
) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(binary("ffmpeg"), args, { windowsHide: true });
    let pending: Buffer = Buffer.alloc(0);
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let offset = 0;
      while (pending.length - offset >= size) {
        onRecord(pending.subarray(offset, offset + size));
        offset += size;
      }
      pending = Buffer.from(pending.subarray(offset));
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr = (stderr + c.toString()).slice(-4000);
    });
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(new Error(`ffmpeg failed: ${stderr.trim()}`)),
    );
  });
}

/** Loudness in dBFS for each 50 ms window of the mixed-down audio. */
export async function measureAudio(path: string): Promise<number[]> {
  const samples = Math.round(AUDIO_RATE * HOP);
  const db: number[] = [];
  await stream(
    [
      "-v",
      "error",
      "-i",
      path,
      "-vn",
      "-ac",
      "1",
      "-ar",
      String(AUDIO_RATE),
      "-f",
      "s16le",
      "pipe:1",
    ],
    samples * 2,
    (record) => {
      let sum = 0;
      for (let i = 0; i < samples; i++) {
        const v = record.readInt16LE(i * 2) / 32768;
        sum += v * v;
      }
      const rms = Math.sqrt(sum / samples);
      db.push(rms > 0 ? Math.max(-100, 20 * Math.log10(rms)) : -100);
    },
  );
  return db;
}

/** Share of changed pixels and their bounding box, per sampled frame. */
export async function measureScreen(path: string) {
  const size = THUMB_W * THUMB_H;
  const activity: number[] = [];
  const boxes: (Box | null)[] = [];
  const luma: number[] = [];
  const bottom: number[] = [];
  // The bottom band is where the taskbar sits in a desktop capture: switching
  // windows leaves it alone, switching OBS scenes usually replaces it.
  const band = Math.round(THUMB_H * BOTTOM_BAND);
  let previous: Buffer | null = null;
  await stream(
    [
      "-v",
      "error",
      "-i",
      path,
      "-an",
      "-vf",
      `fps=${VIDEO_FPS},scale=${THUMB_W}:${THUMB_H}:flags=area,format=gray`,
      "-f",
      "rawvideo",
      "pipe:1",
    ],
    size,
    (frame) => {
      let sum = 0;
      for (let i = 0; i < size; i++) sum += frame[i];
      luma.push(Math.round((sum / size / 255) * 1000) / 1000);
      if (!previous) {
        activity.push(0);
        boxes.push(null);
        bottom.push(0);
        previous = Buffer.from(frame);
        return;
      }
      let changed = 0,
        low = 0,
        minX = THUMB_W,
        minY = THUMB_H,
        maxX = -1,
        maxY = -1;
      for (let y = 0; y < THUMB_H; y++)
        for (let x = 0; x < THUMB_W; x++) {
          const i = y * THUMB_W + x;
          if (Math.abs(frame[i] - previous[i]) > PIXEL_DELTA) {
            changed++;
            if (y >= THUMB_H - band) low++;
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      activity.push(changed / size);
      bottom.push(Math.round((low / (band * THUMB_W)) * 1000) / 1000);
      boxes.push(
        changed
          ? {
              x: minX / THUMB_W,
              y: minY / THUMB_H,
              w: (maxX - minX + 1) / THUMB_W,
              h: (maxY - minY + 1) / THUMB_H,
            }
          : null,
      );
      previous = Buffer.from(frame);
    },
  );
  return { fps: VIDEO_FPS, activity, boxes, luma, bottom };
}

/** Probes and measures a recording; audio and video are read in parallel. */
export async function measureSignals(path: string): Promise<Signals> {
  const info = await probeSource(path);
  const [db, video] = await Promise.all([
    info.hasAudio ? measureAudio(path) : Promise.resolve([] as number[]),
    measureScreen(path),
  ]);
  return {
    duration: info.duration,
    width: info.width,
    height: info.height,
    audio: { hop: HOP, db },
    video,
  };
}

/**
 * Joins recordings of one video, in order, into a single file. Parts recorded
 * with the same settings (the usual case: stopping and restarting OBS) are
 * joined without re-encoding, so a 30-minute part takes seconds; anything
 * else is re-encoded to H.264/AAC at the first part's size.
 */
export async function joinRecordings(parts: string[], output: string) {
  if (parts.length < 2)
    throw new Error("Choose at least two recordings to join.");
  const describe = async (path: string) => {
    const out = await collect(binary("ffprobe"), [
      "-v",
      "error",
      "-print_format",
      "json",
      "-show_streams",
      path,
    ]);
    const streams = (
      JSON.parse(out.toString()) as {
        streams: {
          codec_type: string;
          codec_name: string;
          width?: number;
          height?: number;
          r_frame_rate?: string;
          sample_rate?: string;
          channels?: number;
        }[];
      }
    ).streams;
    return JSON.stringify(
      streams.map((s) => [
        s.codec_type,
        s.codec_name,
        s.width,
        s.height,
        s.codec_type === "video" ? s.r_frame_rate : s.sample_rate,
        s.channels,
      ]),
    );
  };
  const shapes = await Promise.all(parts.map(describe));
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  if (shapes.every((s) => s === shapes[0])) {
    const dir = await mkdtemp(join(tmpdir(), "clipvero-join-"));
    const list = join(dir, "parts.txt");
    // The concat list format quotes paths with single quotes.
    await writeFile(
      list,
      parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join("\n"),
    );
    try {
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
        "-c",
        "copy",
        "-movflags",
        "+faststart",
        output,
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  } else {
    const first = await probeSource(parts[0]);
    const inputs = parts.flatMap((p) => ["-i", p]);
    const scaled = parts
      .map(
        (_, i) =>
          `[${i}:v]scale=${first.width}:${first.height}:force_original_aspect_ratio=decrease,pad=${first.width}:${first.height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v${i}];[${i}:a]aresample=48000[a${i}]`,
      )
      .join(";");
    const chain = parts.map((_, i) => `[v${i}][a${i}]`).join("");
    await collect(binary("ffmpeg"), [
      "-v",
      "error",
      "-y",
      ...inputs,
      "-filter_complex",
      `${scaled};${chain}concat=n=${parts.length}:v=1:a=1[v][a]`,
      "-map",
      "[v]",
      "-map",
      "[a]",
      "-c:v",
      "libx264",
      "-crf",
      "18",
      "-preset",
      "veryfast",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      "-movflags",
      "+faststart",
      output,
    ]);
  }
  return probeSource(output);
}
