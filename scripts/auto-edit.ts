/**
 * Auto-edit a raw tutorial recording.
 *
 *   pnpm autoedit recording.mp4 --style minimal --topic "dot product"
 *   pnpm autoedit recording.mp4 --target 120 --marker "125:Dot product in Roblox"
 *   pnpm autoedit recording.mp4 --intro-title "My Game" --intro-image shot.png
 *   pnpm autoedit recording.mp4 --plan-only          (writes the plan, no render)
 *   pnpm autoedit recording.mp4 --plan edited.json   (renders an edited plan)
 *
 * Writes <name>.plan.json next to the output so the plan can be reviewed or
 * edited and rendered again.
 */
import { readFile, writeFile } from "node:fs/promises";
import { basename, extname, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  editPlanSchema,
  introSchema,
  planEdit,
  planSeconds,
  styleIds,
  type Marker,
  type StyleId,
} from "@clipvero/video-engine/auto-edit";
import { measureSignals } from "../src/server/auto-edit/signals";
import { renderTutorial } from "../src/server/auto-edit/render";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    style: { type: "string", default: "minimal" },
    target: { type: "string" },
    topic: { type: "string" },
    marker: { type: "string", multiple: true },
    "intro-title": { type: "string" },
    "intro-subtitle": { type: "string" },
    "intro-image": { type: "string", multiple: true },
    out: { type: "string" },
    plan: { type: "string" },
    "plan-only": { type: "boolean", default: false },
    still: { type: "string" },
    "no-animations": { type: "boolean", default: false },
  },
});

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const input = positionals[0];
if (!input) fail("Usage: pnpm autoedit <recording> [options]");
if (!styleIds.includes(values.style as StyleId))
  fail(`--style must be one of ${styleIds.join(", ")}.`);
const stem = basename(input, extname(input));
const output = resolve(values.out ?? `${stem}.edited.mp4`);
const planPath = output.replace(/\.[^.]+$/, ".plan.json");

const markers: Marker[] = (values.marker ?? []).map((m) => {
  const match = m.match(/^(\d+(?:\.\d+)?)(?:\+(\d+(?:\.\d+)?))?:(.+)$/);
  if (!match)
    fail(`--marker "${m}" should look like "125:what to show" or "125+8:..."`);
  return {
    at: Number(match[1]),
    seconds: match[2] ? Number(match[2]) : undefined,
    description: match[3].trim(),
  };
});
const images = Object.fromEntries(
  (values["intro-image"] ?? []).map((path, i) => [`intro-${i}`, path]),
);

let plan;
if (values.plan) {
  plan = editPlanSchema.parse(JSON.parse(await readFile(values.plan, "utf8")));
} else {
  console.log("Measuring speech and screen activity…");
  const started = Date.now();
  const signals = await measureSignals(input);
  console.log(
    `Measured ${signals.duration.toFixed(1)} s in ${((Date.now() - started) / 1000).toFixed(1)} s.`,
  );
  plan = planEdit(signals, {
    style: values.style as StyleId,
    targetSeconds: values.target ? Number(values.target) : undefined,
    topic: values.topic,
    markers,
    autoAnimations: !values["no-animations"],
    intro: values["intro-title"]
      ? introSchema.parse({
          title: values["intro-title"],
          subtitle: values["intro-subtitle"] ?? "",
          images: Object.keys(images),
        })
      : null,
  });
}

await writeFile(planPath, JSON.stringify(plan, null, 2));
const counts = plan.clips.reduce<Record<string, number>>((n, c) => {
  n[c.reason] = (n[c.reason] ?? 0) + 1;
  return n;
}, {});
console.log(
  `Plan: ${plan.source.duration.toFixed(1)} s -> ${planSeconds(plan).toFixed(1)} s, ` +
    Object.entries(counts)
      .map(([k, v]) => `${v} ${k}`)
      .join(", "),
);
if (plan.note) console.log(plan.note);
console.log(`Plan written to ${planPath}`);
if (values["plan-only"]) process.exit(0);

let last = -1;
const info = await renderTutorial({
  plan,
  source: input,
  output: values.still ? output.replace(/\.[^.]+$/, ".png") : output,
  images,
  stillFrame: values.still ? Number(values.still) : undefined,
  onProgress: (p) => {
    const pct = Math.floor(p * 100);
    if (pct >= last + 10) {
      last = pct;
      console.log(`Rendering ${pct}%`);
    }
  },
});
console.log(
  info
    ? `Done: ${output} (${info.width}x${info.height}, ${info.duration.toFixed(2)} s)`
    : "Still written.",
);
