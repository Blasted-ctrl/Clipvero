/**
 * End-to-end check of the desktop app: makes a 40-second synthetic screen
 * recording (typing, talking over an idle screen, dead air), drives the real
 * Electron window with Playwright, auto-edits, adds an animation, exports an
 * MP4 and validates it with FFprobe. File dialogs are answered in the main
 * process because a test cannot click native dialogs.
 *
 *   pnpm --filter @clipvero/desktop smoke        (needs a display, or xvfb-run)
 *   SMOKE_EXECUTABLE=out/release/linux-unpacked/clipvero-auto-editor tsx smoke.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "@playwright/test";

const dir = mkdtempSync(join(tmpdir(), "clipvero-desktop-"));
const recording = join(dir, "lesson.mp4");
const output = join(dir, "lesson.edited.mp4");
const ffmpeg = process.env.FFMPEG_PATH || "ffmpeg";
const talking = "between(t,0,8)+between(t,12,22)+between(t,30,38)";
const typing = "between(t,0,8)+between(t,22,28)+between(t,30,38)";
// FFmpeg builds without fontconfig (Windows) need an explicit font file.
const font =
  process.platform === "win32"
    ? ":fontfile='C\\:/Windows/Fonts/arial.ttf'"
    : "";
execFileSync(ffmpeg, [
  "-v",
  "error",
  "-y",
  "-f",
  "lavfi",
  "-i",
  "color=c=0x1e1e1e:s=1280x720:r=30:d=40",
  "-f",
  "lavfi",
  "-i",
  `aevalsrc='if(${talking}, 0.3*sin(2*PI*220*t)*(0.6+0.4*sin(2*PI*3*t)), 0.002*(random(0)-0.5))':s=48000:d=40`,
  "-vf",
  `drawtext=text='local function dot(a, b)':x=120:y=140:fontsize=36:fontcolor=white${font},drawtext=text='%{eif\\:floor(t*4)\\:d}':x=200:y=220:fontsize=36:fontcolor=0x9cdcfe${font}:enable='${typing}'`,
  "-c:v",
  "libx264",
  "-pix_fmt",
  "yuv420p",
  "-c:a",
  "aac",
  "-shortest",
  recording,
]);

// SMOKE_EXECUTABLE tests an installed or unpacked build instead of the source.
const installed = process.env.SMOKE_EXECUTABLE;
// Split it in two, as if recording had been stopped and restarted, so the
// app has to join the parts.
const parts = [0, 20].map((start, i) => {
  const part = join(dir, `lesson-part-${i + 1}.mp4`);
  execFileSync(ffmpeg, [
    "-v",
    "error",
    "-y",
    "-ss",
    String(start),
    "-t",
    "20",
    "-i",
    recording,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    part,
  ]);
  return part;
});

const app = await electron.launch(
  installed
    ? {
        executablePath: installed,
        args: process.getuid?.() === 0 ? ["--no-sandbox"] : [],
      }
    : { args: ["."], cwd: import.meta.dirname },
);
await app.evaluate(
  ({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: files.parts,
    });
    dialog.showSaveDialog = async () => ({
      canceled: false,
      filePath: files.output,
    });
  },
  { parts, output },
);
const page = await app.firstWindow();
page.on(
  "console",
  (m) => m.type() === "error" && console.log("window:", m.text()),
);
await page.getByRole("button", { name: "Choose recording(s)" }).click();
await page.getByText("2 recordings joined").waitFor({ timeout: 60_000 });
await page.getByRole("radio", { name: /Minimal/ }).click();
await page.getByLabel("What does this video teach?").fill("Dot product");
await page.getByRole("button", { name: "Auto edit", exact: true }).click();
await page.getByRole("heading", { name: "Clips" }).waitFor({ timeout: 60_000 });
console.log("Plan:", await page.locator("main strong").first().textContent());
await page.screenshot({ path: join(dir, "planned.png") });

// A built-in sound and the formula card, placed at the playhead.
await page.getByRole("button", { name: "Add sound here" }).click();
await page.getByLabel(/^Sound at/).selectOption({ label: "Thud (built-in)" });
await page.getByRole("button", { name: "Add", exact: true }).click();
await page.getByText("Your sounds").waitFor();
await page.getByRole("button", { name: "Add picture here" }).click();
await page.getByRole("button", { name: "Add", exact: true }).click();
await page.getByText("Your pictures").waitFor();
await page.screenshot({ path: join(dir, "extras.png") });

await page.getByRole("button", { name: "Add animation here" }).click();
await page
  .getByLabel(/what should it show/)
  .fill("Why the dot product is a cosine");
await page.getByRole("button", { name: "Add", exact: true }).click();
await page.getByText("Your animation", { exact: false }).first().waitFor();

await page.getByRole("button", { name: "Export MP4" }).click();
await page
  .getByRole("button", { name: "Show in folder" })
  .waitFor({ timeout: 300_000 });
await page.screenshot({ path: join(dir, "exported.png") });
await app.close();

if (!existsSync(output)) throw new Error("No MP4 was written.");
const probe = execFileSync(process.env.FFPROBE_PATH || "ffprobe", [
  "-v",
  "error",
  "-show_entries",
  "format=duration:stream=codec_type,width,height",
  "-of",
  "json",
  output,
]).toString();
console.log("Exported:", output, probe.replace(/\s+/g, " "));
console.log("Screenshots in", dir);
