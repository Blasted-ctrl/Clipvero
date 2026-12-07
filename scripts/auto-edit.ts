/**
 * Auto-edit a raw tutorial recording.
 *
 *   pnpm autoedit part1.mp4 part2.mp4 part3.mp4 --style light   (joined in order)
 *   pnpm autoedit recording.mp4 --style minimal --topic "dot product"
 *   pnpm autoedit recording.mp4 --target 120 --marker "125:Dot product in Roblox"
 *   pnpm autoedit recording.mp4 --intro-title "My Game" --intro-image shot.png --intro-video play.mp4
 *   pnpm autoedit recording.mp4 --cut 610-742      (leave out a source span, seconds)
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
import {
  joinRecordings,
  measureSignals,
} from "../src/server/auto-edit/signals";
import { renderTutorial } from "../src/server/auto-edit/render";

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    style: { type: "string", default: "light" },
    target: { type: "string" },
    topic: { type: "string" },
    marker: { type: "string", multiple: true },
    "intro-title": { type: "string" },
    "intro-subtitle": { type: "string" },
    "intro-image": { type: "string", multiple: true },
    "intro-video": { type: "string" },
    "intro-badge": { type: "string" },
    "intro-seconds": { type: "string" },
    cut: { type: "string", multiple: true },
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

if (!positionals.length)
  fail("Usage: pnpm autoedit <recording> [more recordings…] [options]");
if (!styleIds.includes(values.style as StyleId))
  fail(`--style must be one of ${styleIds.join(", ")}.`);
const stem = basename(positionals[0], extname(positionals[0]));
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
const cuts = (values.cut ?? []).map((c): [number, number] => {
  const match = c.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/);
  if (!match || Number(match[2]) <= Number(match[1]))
    fail(`--cut "${c}" should look like "610-742" (seconds).`);
  return [Number(match[1]), Number(match[2])];
});
const images: Record<string, string> = Object.fromEntries(
  (values["intro-image"] ?? []).map((path, i) => [`intro-${i}`, path]),
);
if (values["intro-video"]) images["intro-video"] = values["intro-video"];

// Several recordings of one video are joined in order first.
let input = positionals[0];
if (positionals.length > 1) {
  input = output.replace(/\.[^.]+$/, ".joined.mp4");
  console.log(`Joining ${positionals.length} recordings…`);
  const joined = await joinRecordings(positionals, input);
  console.log(`Joined: ${joined.duration.toFixed(1)} s in ${input}`);
}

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
    cuts,
    autoAnimations: !values["no-animations"],
    intro: values["intro-title"]
      ? introSchema.parse({
          title: values["intro-title"],
          subtitle: values["intro-subtitle"] ?? "",
          badge: values["intro-badge"] ?? "",
          images: Object.keys(images).filter((k) => k !== "intro-video"),
          video: values["intro-video"] ? "intro-video" : null,
          seconds: values["intro-seconds"]
            ? Number(values["intro-seconds"])
            : undefined,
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
