/** Bundles the desktop app: Electron main and preload for Node, the window UI for the browser. */
import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";

const external = [
  "electron",
  "@remotion/bundler",
  "@remotion/renderer",
  "ffmpeg-static",
  "ffprobe-static",
];
await mkdir("dist", { recursive: true });
await Promise.all([
  build({
    entryPoints: ["src/main.ts"],
    outfile: "dist/main.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external,
    // import.meta.url is used by createRequire in the shared FFmpeg helpers.
    define: { "import.meta.url": "__importMetaUrl" },
    banner: {
      js: "const __importMetaUrl = require('node:url').pathToFileURL(__filename).href;",
    },
  }),
  build({
    entryPoints: ["src/preload.ts"],
    outfile: "dist/preload.cjs",
    bundle: true,
    platform: "node",
    format: "cjs",
    external: ["electron"],
  }),
  build({
    entryPoints: ["src/renderer/app.tsx"],
    outfile: "dist/app.js",
    bundle: true,
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    define: { "process.env.NODE_ENV": '"production"' },
  }),
]);
await copyFile("src/renderer/index.html", "dist/index.html");
console.log("Built desktop app into dist/.");
