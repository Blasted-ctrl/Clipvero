/**
 * Auto-edit a raw tutorial recording.
 *
 *   pnpm autoedit part1.mp4 part2.mp4 part3.mp4 --style light   (joined in order)
 *   pnpm autoedit recording.mp4 --style minimal --topic "dot product"
 *   pnpm autoedit recording.mp4 --target 120 --marker "125:Dot product in Roblox"
 *   pnpm autoedit recording.mp4 --intro-title "My Game" --intro-image shot.png --intro-video play.mp4
 *   pnpm autoedit recording.mp4 --cut 610-742      (leave out a source span, seconds)
 *   pnpm autoedit recording.mp4 --music song.mp3:0.08 --sound "754.2:boom.wav"
 *   pnpm autoedit recording.mp4 --picture "300-330:formula:Dot product" --picture "400-410:diagram.png"
 *   pnpm autoedit a.mp4 b.mp4 --style logic --obs-log "obs.txt" --transcript joined.srt
 *       (logic series: cuts OBS scene switches, picks text-free animations from speech)
 *   pnpm autoedit recording.mp4 --style logic --visual "300-312:analog-wave:scope.jpg"
 *       (that span becomes an animation, with a reference picture above it)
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
  conceptIds,
  editPlanSchema,
  obsSwitchTimes,
  parseTranscript,
  type ConceptId,
  introSchema,
  planEdit,
  planSeconds,
  styleIds,
  type Marker,
  type Overlay,
  type Sound,
  type StyleId,
} from "@clipvero/video-engine/auto-edit";
import {
  joinRecordings,
  measureSignals,
  probeSource,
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
    music: { type: "string" },
    sound: { type: "string", multiple: true },
    picture: { type: "string", multiple: true },
    visual: { type: "string", multiple: true },
    transcript: { type: "string" },
    "obs-log": { type: "string" },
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
(values.visual ?? []).forEach((v, i) => {
  const match = v.match(
    /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?):([a-z-]+)(?::(.+))?$/,
  );
  if (!match || Number(match[2]) <= Number(match[1]))
    fail(
      `--visual "${v}" should look like "300-312:clock" or "300-312:analog-wave:scope.jpg".`,
    );
  if (!conceptIds.includes(match[3] as ConceptId))
    fail(
      `--visual: "${match[3]}" is not an animation. Pick one of ${conceptIds.join(", ")}.`,
    );
  if (match[4]) images[`visual-${i}`] = match[4];
  markers.push({
    at: Number(match[1]),
    seconds: Number(match[2]) - Number(match[1]),
    description: match[3],
    concept: match[3] as ConceptId,
    image: match[4] ? `visual-${i}` : null,
  });
});

// Music, sounds and pictures, all in source seconds.
let music = null as { key: string; name: string; volume: number } | null;
if (values.music) {
  const match = values.music.match(/^(.+?)(?::(\d*\.?\d+))?$/)!;
  images["music"] = match[1];
  music = {
    key: "music",
    name: basename(match[1]),
    volume: match[2] ? Number(match[2]) : 0.08,
  };
}
const sounds: Sound[] = (values.sound ?? []).map((v, i) => {
  const match = v.match(/^(\d+(?:\.\d+)?):(.+?)(?::(\d*\.?\d+))?$/);
  if (!match)
    fail(
      `--sound "${v}" should look like "754.2:boom.wav" or "754.2:boom.wav:0.8".`,
    );
  images[`sound-${i}`] = match[2];
  return {
    at: Number(match[1]),
    key: `sound-${i}`,
    name: basename(match[2]),
    volume: match[3] ? Number(match[3]) : 1,
  };
});
const overlays: Overlay[] = (values.picture ?? []).map((v, i) => {
  const match = v.match(/^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?):([^:]+)(?::(.*))?$/);
  if (!match || Number(match[2]) <= Number(match[1]))
    fail(
      `--picture "${v}" should look like "300-330:formula:Caption" or "300-330:image.png".`,
    );
  const formula = match[3] === "formula";
  if (!formula) images[`picture-${i}`] = match[3];
  return {
    from: Number(match[1]),
    to: Number(match[2]),
    image: formula ? null : `picture-${i}`,
    formula: formula ? ("dot-product" as const) : null,
    caption: (match[4] ?? "").slice(0, 120),
  };
});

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
  const transcript = values.transcript
    ? parseTranscript(await readFile(values.transcript, "utf8"))
    : undefined;
  if (transcript) console.log(`Transcript: ${transcript.length} segments.`);
  // OBS logs each recording's scene switches; joined recordings add up.
  let switchTimes: number[] | undefined;
  if (values["obs-log"]) {
    const log = await readFile(values["obs-log"], "utf8");
    switchTimes = [];
    let offset = 0;
    for (const file of positionals) {
      const { duration } = await probeSource(file);
      for (const t of obsSwitchTimes(log, { file, duration }))
        if (t < duration) switchTimes.push(offset + t);
      offset += duration;
    }
    console.log(`OBS log: ${switchTimes.length} scene switches.`);
  }
  plan = planEdit(signals, {
    transcript,
    switchTimes,
    style: values.style as StyleId,
    targetSeconds: values.target ? Number(values.target) : undefined,
    topic: values.topic,
    markers,
    cuts,
    music,
    sounds,
    overlays,
    autoAnimations: !values["no-animations"],
    intro: values["intro-title"]
      ? introSchema.parse({
          title: values["intro-title"],
          subtitle: values["intro-subtitle"] ?? "",
          badge: values["intro-badge"] ?? "",
          images: Object.keys(images).filter((k) => /^intro-\d+$/.test(k)),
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
if (plan.switches.length)
  console.log(
    `Cut ${plan.switches.length} scene switches: ` +
      plan.switches
        .map(([a, b]) => `${a.toFixed(1)}-${b.toFixed(1)}`)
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
