/**
 * Builds the installable desktop app.
 *
 *   pnpm --filter @clipvero/desktop dist          (installer for this OS)
 *   pnpm --filter @clipvero/desktop dist --dir    (unpacked folder, for testing)
 *
 * The installed app needs no Node, pnpm or FFmpeg. This script stages:
 * - out/app: the built window and main process, plus a flat npm install of
 *   the only runtime packages (Remotion's renderer and compositor, FFmpeg and
 *   FFprobe); Electron Builder unpacks the binaries from app.asar;
 * - out/resources: the prebuilt composition, the sound pack, Chrome Headless
 *   Shell downloaded for this OS, and render-manifest.json naming them.
 * The Windows installer is built on Windows (see .github/workflows/desktop.yml)
 * because the compositor and browser are platform-specific.
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { build, Platform } from "electron-builder";
import { bundleComposition } from "../../src/server/auto-edit/render";

const here = import.meta.dirname;
const root = resolve(here, "../..");
const out = join(here, "out");
const stage = join(out, "app");
const resources = join(out, "resources");
const rootRequire = createRequire(join(root, "package.json"));
const version = (name: string) =>
  (rootRequire(`${name}/package.json`) as { version: string }).version;
const desktop = rootRequire("./packages/desktop/package.json") as {
  version: string;
  devDependencies: Record<string, string>;
};
const npm = process.platform === "win32" ? "npm.cmd" : "npm";
// Only npm.cmd needs a shell on Windows; node runs directly so its
// arguments are not re-split by cmd.exe.
const run = (command: string, args: string[], cwd: string, shell = false) =>
  execFileSync(command, args, { cwd, stdio: "inherit", shell });

rmSync(out, { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
mkdirSync(resources, { recursive: true });

console.log("1/5 Building the app code");
run(
  process.execPath,
  [join(root, "node_modules/tsx/dist/cli.mjs"), "build.ts"],
  here,
);
cpSync(join(here, "dist"), join(stage, "dist"), { recursive: true });

console.log("2/5 Installing the runtime packages");
writeFileSync(
  join(stage, "package.json"),
  JSON.stringify(
    {
      name: "clipvero-auto-editor",
      productName: "Clipvero Auto Editor",
      version: desktop.version,
      description: "Auto-edits screen-recorded tutorials.",
      author: "Clipvero",
      main: "dist/main.cjs",
      dependencies: {
        "@remotion/renderer": version("@remotion/renderer"),
        // Peer dependencies of the renderer.
        react: version("react"),
        "react-dom": version("react-dom"),
        "ffmpeg-static": version("ffmpeg-static"),
        "ffprobe-static": version("ffprobe-static"),
      },
    },
    null,
    2,
  ),
);
run(
  npm,
  ["install", "--omit=dev", "--no-audit", "--no-fund", "--no-package-lock"],
  stage,
  process.platform === "win32",
);

console.log("3/5 Downloading Chrome Headless Shell for rendering");
// Remotion caches the browser under the nearest package.json's
// node_modules/.remotion, so running from the stage puts it there.
// PACKAGE_BROWSER_DIR can point at an existing Chrome Headless Shell folder
// where remotion.media is unreachable (some sandboxes).
const browserDir = join(resources, "browser");
if (process.env.PACKAGE_BROWSER_DIR) {
  cpSync(process.env.PACKAGE_BROWSER_DIR, browserDir, { recursive: true });
} else {
  writeFileSync(
    join(stage, "ensure-browser.cjs"),
    "require('@remotion/renderer').ensureBrowser().then((s) => console.log(s.type));\n",
  );
  run(process.execPath, ["ensure-browser.cjs"], stage);
  rmSync(join(stage, "ensure-browser.cjs"));
  const cache = join(stage, "node_modules/.remotion/chrome-headless-shell");
  cpSync(cache, browserDir, { recursive: true });
}
rmSync(join(stage, "node_modules/.remotion"), { recursive: true, force: true });
const exe =
  process.platform === "win32"
    ? "chrome-headless-shell.exe"
    : "chrome-headless-shell";
function find(dir: string): string | null {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isFile() && entry.name === exe) return path;
    if (entry.isDirectory()) {
      const hit = find(path);
      if (hit) return hit;
    }
  }
  return null;
}
const browser = find(browserDir);
if (!browser) throw new Error("Chrome Headless Shell was not downloaded.");

console.log("4/5 Prebuilding the composition and collecting resources");
await bundleComposition(root, join(resources, "remotion-bundle"));
cpSync(join(root, "public/sfx"), join(resources, "sfx"), { recursive: true });
const modules = join(stage, "node_modules");
const compositor = readdirSync(join(modules, "@remotion")).find((d) =>
  d.startsWith("compositor-"),
);
if (!compositor)
  throw new Error("No Remotion compositor was installed for this platform.");
const stageRequire = createRequire(join(stage, "package.json"));
const ffmpeg = stageRequire("ffmpeg-static") as string;
const ffprobe = (stageRequire("ffprobe-static") as { path: string }).path;
for (const file of [ffmpeg, ffprobe])
  if (!existsSync(file)) throw new Error(`Missing ${file}`);
writeFileSync(
  join(resources, "render-manifest.json"),
  JSON.stringify(
    {
      compositor: `@remotion/${compositor}`,
      browser: relative(browserDir, browser),
      ffmpeg: relative(modules, ffmpeg),
      ffprobe: relative(modules, ffprobe),
    },
    null,
    2,
  ),
);

console.log("5/5 Packaging with Electron Builder");
const otherProbes = ["darwin", "linux", "win32"]
  .filter((p) => p !== process.platform)
  .map((p) => `!node_modules/ffprobe-static/bin/${p}/**`);
await build({
  projectDir: here,
  targets: (process.platform === "win32"
    ? Platform.WINDOWS
    : process.platform === "darwin"
      ? Platform.MAC
      : Platform.LINUX
  ).createTarget(process.argv.includes("--dir") ? "dir" : null),
  config: {
    appId: "com.clipvero.autoeditor",
    productName: "Clipvero Auto Editor",
    electronVersion: desktop.devDependencies.electron.replace(/^[^\d]*/, ""),
    directories: { app: stage, output: join(out, "release") },
    files: ["dist/**", "package.json", "node_modules/**", ...otherProbes],
    asar: true,
    asarUnpack: [
      "node_modules/@remotion/compositor-*/**",
      "node_modules/ffmpeg-static/**",
      "node_modules/ffprobe-static/**",
    ],
    extraResources: [{ from: resources, to: "." }],
    npmRebuild: false,
    win: { target: [{ target: "nsis", arch: ["x64"] }] },
    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      artifactName: "Clipvero-Auto-Editor-Setup-${version}.${ext}",
    },
    linux: { target: ["AppImage"], category: "AudioVideo" },
    mac: { target: ["dmg"], category: "public.app-category.video" },
  },
});
console.log(`Done: ${join(out, "release")}`);
