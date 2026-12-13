/**
 * Tutorial auto-editor: turns measured signals from a raw screen recording into
 * an edit plan. Pure and deterministic, so the desktop app, the CLI and the
 * Remotion composition all agree on the same plan.
 *
 * Signals (measured by src/server/auto-edit/signals.ts with FFmpeg):
 * - audio loudness in dBFS per short window, for speech versus silence
 * - screen change per sampled frame (share of pixels that changed, and where),
 *   for "working on screen" versus "idle", and for zoom targets
 *
 * Each moment of the source is classed by those two signals:
 * - talking + screen changing   -> keep, zoomed on the area that changes
 * - talking + screen idle       -> keep the voice, cover the screen with a
 *                                  concept animation (when long enough)
 * - silent  + screen changing   -> speed up (typing without commentary)
 * - silent  + screen idle       -> cut
 */
import { z } from "zod";
import {
  logicConceptFor,
  logicConceptIds,
  spokenBetween,
  type LogicConceptId,
  type TranscriptSegment,
} from "./concepts";
import { sceneSwitchSpans } from "./switches";

export * from "./concepts";
export { sceneSwitchSpans, obsSwitchTimes } from "./switches";

export const FPS = 30;

export type Box = { x: number; y: number; w: number; h: number };

export type Signals = {
  /** Source length in seconds. */
  duration: number;
  /** Source frame size, used to keep zoom boxes at the source aspect ratio. */
  width: number;
  height: number;
  /** Loudness per window of `hop` seconds, in dBFS (-100 for digital silence). */
  audio: { hop: number; db: number[] };
  /**
   * Screen change per sampled frame at `fps`: `activity` is the share of
   * pixels that changed since the previous sample, `boxes` the normalized
   * bounding box of those pixels (null when nothing changed), and `luma`
   * the mean brightness of each sample from 0 to 1 (optional).
   */
  video: {
    fps: number;
    activity: number[];
    boxes: (Box | null)[];
    luma?: number[];
    /**
     * Share of pixels that changed in the bottom 6% of the frame (where a
     * desktop capture shows the taskbar), per sample (optional).
     */
    bottom?: number[];
  };
};

export const styleIds = [
  "light",
  "logic",
  "minimal",
  "standard",
  "punchy",
] as const;
export type StyleId = (typeof styleIds)[number];

export type Style = {
  label: string;
  description: string;
  /** Pauses shorter than this stay in, so speech keeps its rhythm. */
  minSilence: number;
  /** Seconds of audio kept either side of speech, so words are not clipped. */
  pad: number;
  /** Playback speed for silent on-screen work, such as typing code. */
  workSpeed: number;
  /** Longest silent work kept at all; the rest of a longer stretch is cut. */
  maxWork: number;
  /** Zoom toward the area of the screen that changes. */
  zoom: boolean;
  /** Largest zoom factor. */
  maxZoom: number;
  /** Talking with an idle screen this long becomes an animation slot. */
  idleForAnimation: number;
  /** Sound effects at zooms and animation cuts. */
  sfx: boolean;
  /**
   * Which animations idle talking gets: "general" (the topic's animation or
   * a note card) or "logic" (the text-free digital logic set, chosen from
   * what is said; when nothing fits, the screen stays up).
   */
  library?: "general" | "logic";
  /** False drops any intro (the game promo belongs to the Luau videos only). */
  intro?: boolean;
  /** Find OBS scene switches and cut each one from start to end. */
  cutSwitches?: boolean;
};

export const styles: Record<StyleId, Style> = {
  light: {
    label: "Light",
    description:
      "Keeps your pacing: only cuts silences longer than 3 seconds, zooms on code, plays long silent typing at 2×. No automatic animations.",
    minSilence: 3,
    pad: 0.4,
    workSpeed: 2,
    maxWork: 60,
    zoom: true,
    maxZoom: 2,
    idleForAnimation: Number.POSITIVE_INFINITY,
    sfx: false,
  },
  logic: {
    label: "Logic series",
    description:
      "For the Verilog and digital logic videos: light cuts, no zoom (notes and code stay whole), OBS scene switches cut out, and full-screen animations without any text while you talk over a still screen. No game promo.",
    minSilence: 3,
    pad: 0.4,
    workSpeed: 2,
    maxWork: 60,
    // The owner writes notes across a tablet page and scrolls: a fixed zoom
    // cropped most of them (Dec 13), so this series keeps the whole screen.
    zoom: false,
    maxZoom: 2,
    idleForAnimation: 6,
    sfx: false,
    library: "logic",
    intro: false,
    cutSwitches: true,
  },
  minimal: {
    label: "Minimal",
    description:
      "Cuts dead air, gentle zooms on code, animations only where you talk over an idle screen. Suits scripting tutorials.",
    minSilence: 0.5,
    pad: 0.15,
    workSpeed: 3,
    maxWork: 12,
    zoom: true,
    maxZoom: 2,
    idleForAnimation: 5,
    sfx: false,
  },
  standard: {
    label: "Standard",
    description:
      "Tighter cuts, stronger zooms, animations for idle explanations, quiet sound effects.",
    minSilence: 0.4,
    pad: 0.12,
    workSpeed: 4,
    maxWork: 8,
    zoom: true,
    maxZoom: 2.2,
    idleForAnimation: 4,
    sfx: true,
  },
  punchy: {
    label: "Punchy",
    description:
      "Jump cuts on every pause, fast typing, frequent animations and sound effects.",
    minSilence: 0.25,
    pad: 0.08,
    workSpeed: 6,
    maxWork: 5,
    zoom: true,
    maxZoom: 2.5,
    idleForAnimation: 3,
    sfx: true,
  },
};

export const conceptIds = ["dot-product", "note", ...logicConceptIds] as const;
export type ConceptId = (typeof conceptIds)[number];

/** Picks a built-in animation for a topic; anything unknown gets a note card. */
export function conceptFor(text: string): ConceptId {
  return /dot\s*product|:dot\(|\bdot\b/i.test(text) ? "dot-product" : "note";
}

const boxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0.05).max(1),
  h: z.number().min(0.05).max(1),
});

export const clipSchema = z.object({
  /** Source seconds this clip plays; audio always comes from here. */
  from: z.number().min(0),
  to: z.number().min(0),
  speed: z.number().min(0.5).max(8),
  /** Why the planner kept it, shown in the review list. */
  reason: z.enum(["talking", "work", "idle-talk", "marker"]),
  visual: z.discriminatedUnion("type", [
    z.object({ type: z.literal("screen"), zoom: boxSchema.nullable() }),
    z.object({
      type: z.literal("animation"),
      concept: z.enum(conceptIds),
      title: z.string().max(80),
      description: z.string().max(400),
      /**
       * Media key of a reference picture (a photo of the device being
       * talked about) shown above the animation, which then runs below it.
       */
      image: z.string().nullable().optional(),
    }),
  ]),
});
export type Clip = z.infer<typeof clipSchema>;

export const introSchema = z.object({
  title: z.string().min(1).max(60),
  subtitle: z.string().max(120).default(""),
  /** Short tag above the title, such as "NEW GAME · FREE TO PLAY". */
  badge: z.string().max(40).default(""),
  /** Media key for a gameplay clip that plays behind the intro, muted low. */
  video: z.string().nullable().default(null),
  /** Media keys for screenshots of the game, in the order they show. */
  images: z.array(z.string()).max(6).default([]),
  seconds: z.number().min(2).max(10).default(4),
});
export type Intro = z.infer<typeof introSchema>;

export const formulaIds = ["dot-product"] as const;
export type FormulaId = (typeof formulaIds)[number];

/** A sound from the creator's library, played at a source second. */
export const soundSchema = z.object({
  at: z.number().min(0),
  /** Media key of the sound file. */
  key: z.string().min(1),
  name: z.string().max(80).default(""),
  volume: z.number().min(0).max(2).default(1),
});
export type Sound = z.infer<typeof soundSchema>;

/**
 * A picture over the screen for a stretch of source time: an image from the
 * library or a built-in formula card, with an optional caption. It sits on
 * the right, where Studio's Explorer panel is, so the script stays visible.
 */
export const overlaySchema = z.object({
  from: z.number().min(0),
  to: z.number().min(0),
  /** Media key of an image, or null for a built-in formula card. */
  image: z.string().nullable().default(null),
  formula: z.enum(formulaIds).nullable().default(null),
  caption: z.string().max(120).default(""),
});
export type Overlay = z.infer<typeof overlaySchema>;

/** A background track from the library, looped under the whole edit. */
export const musicSchema = z.object({
  key: z.string().min(1),
  name: z.string().max(80).default(""),
  volume: z.number().min(0).max(1).default(0.08),
});
export type Music = z.infer<typeof musicSchema>;

export const editPlanSchema = z.object({
  version: z.literal(1),
  style: z.enum(styleIds),
  source: z.object({
    duration: z.number().positive(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  intro: introSchema.nullable(),
  clips: z.array(clipSchema).max(2000),
  sfx: z.boolean(),
  music: musicSchema.nullable().default(null),
  sounds: z.array(soundSchema).max(500).default([]),
  overlays: z.array(overlaySchema).max(200).default([]),
  /** OBS scene switches that were cut, as source [from, to] seconds. */
  switches: z
    .array(z.tuple([z.number(), z.number()]))
    .max(1000)
    .default([]),
  /** Set when the target length could not be met without cutting speech. */
  note: z.string().nullable(),
});
export type EditPlan = z.infer<typeof editPlanSchema>;

export type Marker = {
  at: number;
  description: string;
  seconds?: number;
  /** A specific animation, instead of one chosen from the description. */
  concept?: ConceptId;
  /** Media key of a reference picture shown above the animation. */
  image?: string | null;
};

export type PlanOptions = {
  style: StyleId;
  /** Wanted output length in seconds; speech is never cut to reach it. */
  targetSeconds?: number;
  /** What the video teaches, used to choose animations for idle talking. */
  topic?: string;
  /** Places where the creator asked for an animation, with what it shows. */
  markers?: Marker[];
  intro?: Intro | null;
  /** Turn off animation slots for idle talking, keeping markers only. */
  autoAnimations?: boolean;
  music?: Music | null;
  sounds?: Sound[];
  overlays?: Overlay[];
  /**
   * Source spans to leave out whatever was said, as [from, to] seconds: a
   * take that went wrong, broken code later fixed on camera.
   */
  cuts?: [number, number][];
  /** What was said, with source times, used to pick each animation. */
  transcript?: TranscriptSegment[];
  /**
   * Exact OBS scene switch times in source seconds (from the OBS log). Each
   * is widened to the whole visible switch and cut.
   */
  switchTimes?: number[];
};

const STEP = 0.1; // planning grid, seconds
const MIN_WORK = 3; // shortest silent work worth speeding up, seconds

type Label = "talk" | "idle-talk" | "work" | "dead";

function percentile(values: number[], p: number) {
  if (!values.length) return -100;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];
}

/**
 * Speech mask on the planning grid. The threshold adapts to the recording:
 * 12 dB above its noise floor (10th percentile), and never below -50 dBFS,
 * with pauses under `minSilence` closed and `pad` kept around speech.
 */
export function speechMask(signals: Signals, style: Style): boolean[] {
  const { hop, db } = signals.audio;
  const floor = percentile(db, 0.1);
  const loud = percentile(db, 0.95);
  const threshold = Math.max(-50, Math.min(floor + 12, loud - 6));
  const steps = Math.ceil(signals.duration / STEP);
  const raw = Array.from({ length: steps }, (_, i) => {
    const a = Math.floor((i * STEP) / hop),
      b = Math.max(a + 1, Math.floor(((i + 1) * STEP) / hop));
    let max = -100;
    for (let j = a; j < b && j < db.length; j++) max = Math.max(max, db[j]);
    return max >= threshold;
  });
  const closed = closeGaps(raw, Math.round(style.minSilence / STEP));
  return dilate(closed, Math.round(style.pad / STEP));
}

/**
 * Which sampled frames show real work on screen. Tuned on Roblox Studio
 * screen recordings: a blinking caret changes a few pixels in the same place
 * every half second, and moving the mouse changes two cursor-sized spots far
 * apart (where it was and where it is), neither of which is work. A sample
 * counts when more than `bigChange` of the pixels changed, or when a small,
 * compact change (a typed character fills much of its own box) happened
 * somewhere new: its box moved more than 1% of the frame from the last one.
 */
export function workSamples(
  signals: Signals,
  minChange = 0.00006,
  bigChange = 0.0006,
): boolean[] {
  const { activity, boxes } = signals.video;
  let last: { x: number; y: number } | null = null;
  return activity.map((a, i) => {
    const box = boxes[i];
    if (!box || a <= minChange) return false;
    if (a > bigChange) {
      last = null;
      return true;
    }
    // Share of the change's bounding box that changed: typing is compact,
    // a mouse move is two specks with empty space between them.
    if (a / Math.max(box.w * box.h, 1e-6) < 0.08) return false;
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    const moved =
      !last ||
      Math.abs(center.x - last.x) > 0.01 ||
      Math.abs(center.y - last.y) > 0.01;
    last = center;
    return moved;
  });
}

/**
 * Screen-activity mask on the planning grid: work samples (see workSamples),
 * held for 0.75 s either side so typing bursts read as one stretch of work.
 */
export function activityMask(signals: Signals): boolean[] {
  const { fps } = signals.video;
  const work = workSamples(signals);
  const steps = Math.ceil(signals.duration / STEP);
  const raw = Array.from({ length: steps }, (_, i) => {
    const a = Math.floor(i * STEP * fps),
      b = Math.max(a + 1, Math.floor((i + 1) * STEP * fps));
    for (let j = a; j < b && j < work.length; j++) if (work[j]) return true;
    return false;
  });
  return dilate(raw, Math.round(0.75 / STEP));
}

/**
 * Shots: stretches between full-screen changes (switching between the script
 * and a playtest, opening another window). One shot keeps one zoom, so the
 * camera does not jump on every jump cut.
 */
export function shotBounds(signals: Signals, cut = 0.2): number[] {
  const { fps, activity } = signals.video;
  const bounds = [0];
  activity.forEach((a, i) => {
    const t = i / fps;
    if (a > cut && t - bounds[bounds.length - 1] > 1) bounds.push(t);
  });
  bounds.push(signals.duration);
  return bounds;
}

function closeGaps(mask: boolean[], max: number) {
  const out = [...mask];
  let i = 0;
  while (i < out.length) {
    if (out[i]) {
      i++;
      continue;
    }
    let j = i;
    while (j < out.length && !out[j]) j++;
    if (i > 0 && j < out.length && j - i < max) out.fill(true, i, j);
    i = j;
  }
  return out;
}

function dilate(mask: boolean[], by: number) {
  const out = [...mask];
  mask.forEach((on, i) => {
    if (on)
      out.fill(true, Math.max(0, i - by), Math.min(mask.length, i + by + 1));
  });
  return out;
}

type Run = { label: Label; from: number; to: number };

function runs(labels: Label[]): Run[] {
  const out: Run[] = [];
  labels.forEach((label, i) => {
    const last = out[out.length - 1];
    if (last && last.label === label) last.to = (i + 1) * STEP;
    else out.push({ label, from: i * STEP, to: (i + 1) * STEP });
  });
  return out;
}

/** Median brightness above which a shot is not zoomed (see zoomBox). */
const BRIGHT = 0.3;

/**
 * Bounding box of where the screen changed during [from, to), kept at the
 * source aspect ratio, padded, and no smaller than 1/maxZoom of the frame.
 * Returns null when the change is spread over most of the screen, or the
 * shot is bright (not code).
 */
export function zoomBox(
  signals: Signals,
  from: number,
  to: number,
  maxZoom: number,
): Box | null {
  const { fps, boxes } = signals.video;
  const { activity } = signals.video;
  const start = Math.floor(from * fps),
    end = Math.ceil(to * fps);
  // Moving game footage in a shot means a playtest: show the whole screen.
  const sampled = activity.slice(start, end);
  const busy = sampled.filter((a) => a > 0.02).length;
  if (sampled.length && busy / sampled.length > 0.3) return null;
  // Zoom is for code. A bright shot is a playtest (sky and baseplate), a web
  // page or a whiteboard: cropping those cuts off what is being shown. This
  // assumes a dark editor theme, Studio's default.
  const luma = signals.video.luma?.slice(start, end) ?? [];
  if (luma.length && percentile(luma, 0.5) > BRIGHT) return null;
  // Aim at small, local changes (typing, the cursor); redraws of most of the
  // screen say nothing about where to look.
  const picked = boxes
    .slice(start, end)
    .filter((b, k): b is Box => b !== null && activity[start + k] <= 0.02);
  if (!picked.length) return null;
  // Aim at where the work is: the middle half of the change centres, so a
  // popup, the output panel or a stray cursor at the edges does not widen
  // the shot. Typing in a script stays inside that box most of the time.
  const xs = picked.map((b) => b.x + b.w / 2),
    ys = picked.map((b) => b.y + b.h / 2);
  const left = percentile(xs, 0.25),
    right = percentile(xs, 0.75),
    top = percentile(ys, 0.25),
    bottom = percentile(ys, 0.75);
  // A box with equal normalized width and height has the frame's own aspect
  // ratio in pixels, so the zoomed picture is never stretched.
  const size = Math.max(
    (right - left) * 1.6,
    (bottom - top) * 1.6,
    1 / maxZoom,
  );
  if (size > 0.8) return null;
  const w = size,
    h = size;
  const cx = (left + right) / 2,
    cy = (top + bottom) / 2;
  const x = Math.min(Math.max(cx - w / 2, 0), 1 - w),
    y = Math.min(Math.max(cy - h / 2, 0), 1 - h);
  const r = (n: number) => Math.round(n * 1000) / 1000;
  return { x: r(x), y: r(y), w: r(w), h: r(h) };
}

export const clipFrames = (clip: Clip) =>
  Math.max(1, Math.round(((clip.to - clip.from) / clip.speed) * FPS));
export const introFrames = (intro: Intro | null) =>
  intro ? Math.round(intro.seconds * FPS) : 0;
export const planFrames = (plan: EditPlan) =>
  introFrames(plan.intro) + plan.clips.reduce((n, c) => n + clipFrames(c), 0);
export const planSeconds = (plan: EditPlan) => planFrames(plan) / FPS;

/** Builds the edit plan for a recording. */
export function planEdit(signals: Signals, options: PlanOptions): EditPlan {
  const style = styles[options.style];
  const speech = speechMask(signals, style);
  const active = activityMask(signals);
  const shots = shotBounds(signals);
  const labels: Label[] = speech.map((talking, i) =>
    talking ? (active[i] ? "talk" : "idle-talk") : active[i] ? "work" : "dead",
  );
  // Short idle-talk stretches are ordinary talking; absorb very short runs
  // of any kind into their neighbours so the edit does not flicker.
  let list = runs(labels).map((r) =>
    r.label === "idle-talk" && r.to - r.from < style.idleForAnimation
      ? { ...r, label: "talk" as Label }
      : r,
  );
  // A few seconds of silent change between sentences (a word typed while
  // thinking, the mouse moving) is a pause: cut it like dead air. Speeding up
  // a second or two between sentences reads as a glitch.
  list = list.map((r) =>
    r.label === "work" && r.to - r.from < MIN_WORK
      ? { ...r, label: "dead" as Label }
      : r,
  );
  list = mergeShort(list, 0.3);

  const topic = options.topic ?? "";
  const autoAnimations = options.autoAnimations ?? true;
  const clips: Clip[] = [];
  for (const run of list) {
    const length = run.to - run.from;
    if (run.label === "dead") continue;
    if (run.label === "work") {
      if (length < MIN_WORK) continue;
      const keep = Math.min(length, style.maxWork * style.workSpeed);
      clips.push(
        ...screenClips(signals, style, shots, {
          from: run.from,
          to: run.from + keep,
          speed: style.workSpeed,
          reason: "work",
        }),
      );
      continue;
    }
    if (
      run.label === "idle-talk" &&
      autoAnimations &&
      style.library === "logic"
    ) {
      clips.push(
        ...logicAnimationClips(signals, style, shots, run, {
          topic,
          transcript: options.transcript,
        }),
      );
      continue;
    }
    if (run.label === "idle-talk" && autoAnimations) {
      clips.push({
        from: round(run.from),
        to: round(run.to),
        speed: 1,
        reason: "idle-talk",
        visual: {
          type: "animation",
          concept: conceptFor(topic),
          title: topic ? topic.slice(0, 80) : "Key idea",
          description: "",
        },
      });
      continue;
    }
    clips.push(
      ...screenClips(signals, style, shots, {
        from: run.from,
        to: run.to,
        speed: 1,
        reason: "talking",
      }),
    );
  }

  const switches = style.cutSwitches
    ? sceneSwitchSpans(signals, options.switchTimes ?? [])
    : (options.switchTimes ?? []).length
      ? sceneSwitchSpans(signals, options.switchTimes ?? [], {
          onlyGiven: true,
        })
      : [];
  const withMarkers = removeSpans(
    applyMarkers(clips, options.markers ?? [], style),
    [...(options.cuts ?? []), ...switches],
  );
  const plan: EditPlan = {
    version: 1,
    style: options.style,
    source: {
      duration: signals.duration,
      width: signals.width,
      height: signals.height,
    },
    intro: style.intro === false ? null : (options.intro ?? null),
    clips: withMarkers,
    sfx: style.sfx,
    music: options.music ?? null,
    sounds: options.sounds ?? [],
    overlays: options.overlays ?? [],
    switches,
    note: null,
  };
  return options.targetSeconds
    ? fitTarget(plan, options.targetSeconds)
    : editPlanSchema.parse(plan);
}

/** Shortest stretch (seconds) that gets a zoom of its own. */
const MIN_SHOT = 4;

/**
 * Screen clips for a stretch, split where the shot changes so each part
 * takes the zoom of its own shot: a long talking stretch can move from the
 * script to a playtest to a whiteboard, and one zoom cannot fit them all.
 * Neighbouring parts that end up with the same zoom are joined again.
 */
function screenClips(
  signals: Signals,
  style: Style,
  shots: number[],
  span: { from: number; to: number; speed: number; reason: Clip["reason"] },
): Clip[] {
  // Parts shorter than a few seconds keep the zoom they sit next to: a
  // camera that moves every second or two is tiring to watch.
  const cuts = [span.from];
  for (const t of shots) {
    if (t - cuts[cuts.length - 1] >= MIN_SHOT && span.to - t >= MIN_SHOT)
      cuts.push(t);
  }
  cuts.push(span.to);
  const out: Clip[] = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const zoom = style.zoom
      ? shotZoom(signals, style, shots, (cuts[i] + cuts[i + 1]) / 2)
      : null;
    const parts: [number, number, Box | null][] = zoom
      ? typingSpans(signals, cuts[i], cuts[i + 1]).map(([a, b, on]) => [
          a,
          b,
          on ? zoom : null,
        ])
      : [[cuts[i], cuts[i + 1], null]];
    for (const [a, b, z] of parts) {
      const last = out[out.length - 1];
      if (
        last &&
        JSON.stringify(last.visual) ===
          JSON.stringify({ type: "screen", zoom: z })
      ) {
        last.to = round(b);
        continue;
      }
      out.push({
        from: round(a),
        to: round(b),
        speed: span.speed,
        reason: span.reason,
        visual: { type: "screen", zoom: z },
      });
    }
  }
  return out;
}

/** Seconds the zoom holds after the last keystroke before easing out. */
const ZOOM_HOLD = 5;

/**
 * Splits [from, to) into zoomed and full-frame parts: zoomed from just
 * before typing starts until ZOOM_HOLD seconds after it stops. Talking over
 * code without typing goes back to the whole screen, and zoomed footage of a
 * 720p recording is soft, so it should not stay up longer than it helps.
 * Parts under MIN_SHOT seconds join their neighbour so the camera does not
 * pump in and out.
 */
export function typingSpans(
  signals: Signals,
  from: number,
  to: number,
): [number, number, boolean][] {
  const { fps } = signals.video;
  const work = workSamples(signals);
  const on: [number, number][] = [];
  for (let i = Math.floor(from * fps); i < Math.ceil(to * fps); i++) {
    if (!work[i]) continue;
    const a = Math.max(from, i / fps - 0.5),
      b = Math.min(to, i / fps + ZOOM_HOLD);
    const last = on[on.length - 1];
    if (last && a <= last[1] + MIN_SHOT) last[1] = Math.max(last[1], b);
    else on.push([a, b]);
  }
  const spans: [number, number, boolean][] = [];
  let at = from;
  for (const [a, b] of on) {
    if (a - at >= MIN_SHOT) spans.push([at, a, false]);
    else if (spans.length) spans[spans.length - 1][1] = a;
    else if (a > at) spans.push([at, a, true]);
    spans.push([a, b, true]);
    at = b;
  }
  if (to - at >= MIN_SHOT || !spans.length) spans.push([at, to, false]);
  else spans[spans.length - 1][1] = to;
  // Join neighbours that ended up the same, and drop short zoomed islands.
  const out: [number, number, boolean][] = [];
  for (const span of spans) {
    if (span[1] - span[0] <= 0) continue;
    const z = span[2] && span[1] - span[0] >= MIN_SHOT - 1;
    const last = out[out.length - 1];
    if (last && last[2] === z) last[1] = span[1];
    else out.push([span[0], span[1], z]);
  }
  return out;
}

/** The zoom of the shot that contains time t. */
function shotZoom(
  signals: Signals,
  style: Style,
  shots: number[],
  t: number,
): Box | null {
  const k = Math.max(0, shots.findIndex((s) => s > t) - 1);
  return zoomBox(
    signals,
    shots[k],
    shots[k + 1] ?? signals.duration,
    style.maxZoom,
  );
}

/** Longest stretch one animation covers before the next part is chosen. */
const ANIMATION_PART = 15;
/** Seconds a newly shown screen stays up before an animation may cover it. */
const SHOW_NEW = 6;

/**
 * Talking over a still screen in the logic series: the stretch is split into
 * parts of about ANIMATION_PART seconds, and each part shows the animation
 * that fits what was said in it (and just before it). A part where nothing
 * fits carries on the animation before it; with nothing before it, the
 * screen stays up. Without a transcript the video's topic decides.
 * Neighbouring parts with the same animation are joined.
 */
function logicAnimationClips(
  signals: Signals,
  style: Style,
  shots: number[],
  run: Run,
  context: { topic: string; transcript?: TranscriptSegment[] },
): Clip[] {
  // A change of screen inside the stretch splits it, so the new screen gets
  // its moment too.
  const inside = shots.find((t) => t > run.from + 0.5 && t < run.to - 0.5);
  if (inside !== undefined)
    return [
      ...logicAnimationClips(
        signals,
        style,
        shots,
        { ...run, to: inside },
        context,
      ),
      ...logicAnimationClips(
        signals,
        style,
        shots,
        { ...run, from: inside },
        context,
      ),
    ];
  const out: Clip[] = [];
  // Whatever just came on screen (notes after a scene switch, a new file, a
  // diagram) stays visible for SHOW_NEW seconds before it can be covered.
  const lastShot = [...shots]
    .reverse()
    .find((t) => t > 0 && t <= run.from + SHOW_NEW);
  if (lastShot !== undefined && lastShot + SHOW_NEW > run.from) {
    const until = Math.min(run.to, lastShot + SHOW_NEW);
    const rest = run.to - until >= style.idleForAnimation ? until : run.to;
    out.push(
      ...screenClips(signals, style, shots, {
        from: run.from,
        to: rest,
        speed: 1,
        reason: "talking",
      }),
    );
    if (rest >= run.to) return out;
    run = { ...run, from: rest };
  }
  const length = run.to - run.from;
  const parts =
    length > ANIMATION_PART + 5 ? Math.round(length / ANIMATION_PART) : 1;
  let previous: LogicConceptId | null = null;
  for (let k = 0; k < parts; k++) {
    const from = run.from + (length * k) / parts,
      to = run.from + (length * (k + 1)) / parts;
    const concept: LogicConceptId | null = context.transcript
      ? (logicConceptFor(spokenBetween(context.transcript, from - 3, to)) ??
        previous)
      : logicConceptFor(context.topic);
    previous = concept;
    const last = out[out.length - 1];
    if (!concept) {
      out.push(
        ...screenClips(signals, style, shots, {
          from,
          to,
          speed: 1,
          reason: "talking",
        }),
      );
      continue;
    }
    if (
      last &&
      last.visual.type === "animation" &&
      last.visual.concept === concept
    ) {
      last.to = round(to);
      continue;
    }
    out.push({
      from: round(from),
      to: round(to),
      speed: 1,
      reason: "idle-talk",
      visual: { type: "animation", concept, title: "", description: "" },
    });
  }
  return out;
}

function mergeShort(list: Run[], min: number): Run[] {
  const out: Run[] = [];
  for (const run of list) {
    const last = out[out.length - 1];
    if (last && (run.to - run.from < min || last.label === run.label)) {
      last.to = run.to;
    } else out.push({ ...run });
  }
  return out;
}

/** Removes source spans from the clips, splitting any clip they cross. */
export function removeSpans(clips: Clip[], spans: [number, number][]): Clip[] {
  let out = clips;
  for (const [from, to] of spans) {
    out = out.flatMap((clip) => {
      if (clip.to <= from || clip.from >= to) return [clip];
      const parts: Clip[] = [];
      if (clip.from < from) parts.push({ ...clip, to: round(from) });
      if (clip.to > to) parts.push({ ...clip, from: round(to) });
      return parts.filter((c) => c.to - c.from > 0.05);
    });
  }
  return out;
}

/**
 * Each marker turns the source around it into an animation clip: from the
 * marker for `seconds` (default 6), keeping the audio. Clips it overlaps are
 * split around it.
 */
export function applyMarkers(
  clips: Clip[],
  markers: Marker[],
  style?: Style,
): Clip[] {
  let out = [...clips];
  const visual = (marker: Marker): Clip["visual"] => {
    if (style?.library === "logic")
      return {
        type: "animation",
        // Text-free set: no titles, and a reference picture when given.
        concept:
          marker.concept ?? logicConceptFor(marker.description) ?? "bits",
        title: "",
        description: "",
        image: marker.image ?? null,
      };
    return {
      type: "animation",
      concept: marker.concept ?? conceptFor(marker.description),
      title: marker.description.slice(0, 80),
      description: marker.description.slice(0, 400),
      image: marker.image ?? null,
    };
  };
  for (const marker of [...markers].sort((a, b) => a.at - b.at)) {
    const from = marker.at,
      to = marker.at + (marker.seconds ?? 6);
    const next: Clip[] = [];
    let placed = false;
    for (const clip of out) {
      if (clip.to <= from || clip.from >= to) {
        next.push(clip);
        continue;
      }
      if (clip.from < from) next.push({ ...clip, to: round(from) });
      if (!placed) {
        next.push({
          from: round(Math.max(from, clip.from)),
          to: round(to),
          speed: 1,
          reason: "marker",
          visual: visual(marker),
        });
        placed = true;
      }
      if (clip.to > to) next.push({ ...clip, from: round(to) });
    }
    if (!placed) {
      // The marker falls in a cut; keep that source span as its own clip.
      next.push({
        from: round(from),
        to: round(to),
        speed: 1,
        reason: "marker",
        visual: visual(marker),
      });
      next.sort((a, b) => a.from - b.from);
    }
    out = next.filter((c) => c.to - c.from > 0.05);
  }
  return out;
}

/**
 * Shortens the plan toward a target length without cutting speech: first
 * speeds silent work up to 8x, then drops silent work, longest first.
 * If speech alone is longer than the target, says so in `note`.
 */
export function fitTarget(plan: EditPlan, target: number): EditPlan {
  const clips = plan.clips.map((c) => ({ ...c }));
  const total = () => planSeconds({ ...plan, clips });
  for (const clip of clips)
    if (total() > target && clip.reason === "work") clip.speed = 8;
  const work = clips
    .filter((c) => c.reason === "work")
    .sort((a, b) => b.to - b.from - (a.to - a.from));
  for (const clip of work) {
    if (total() <= target) break;
    clips.splice(clips.indexOf(clip), 1);
  }
  const seconds = total();
  return editPlanSchema.parse({
    ...plan,
    clips,
    note:
      seconds > target + 1
        ? `Speech alone runs ${Math.round(seconds)} s, so the ${Math.round(target)} s target was not reached. Nothing you said was cut.`
        : null,
  });
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Output frame size: the source's aspect ratio at 1080 lines, even sizes. */
export function outputSize(plan: EditPlan) {
  const { width, height } = plan.source;
  // At least 1080 lines: zoomed code from a 720p recording is upscaled in
  // the browser before encoding, and YouTube gives 1080p uploads far more
  // bitrate than 720p ones.
  const h = Math.max(1080, Math.min(2160, height - (height % 2)));
  const w = Math.round((width / height) * h);
  return { width: w - (w % 2), height: h };
}

/**
 * The source second shown at an output frame, for "add animation here".
 * Returns null during the intro.
 */
export function sourceTimeAt(plan: EditPlan, frame: number): number | null {
  let at = introFrames(plan.intro);
  if (frame < at) return null;
  for (const clip of plan.clips) {
    const frames = clipFrames(clip);
    if (frame < at + frames)
      return round(clip.from + ((frame - at) / FPS) * clip.speed);
    at += frames;
  }
  const last = plan.clips[plan.clips.length - 1];
  return last ? last.to : null;
}

/**
 * The output frame where a source second plays, or null when that second
 * was cut. Sounds and overlays are stored in source time so they stay put
 * when the edit is planned again with another style.
 */
export function outputFrameAt(plan: EditPlan, t: number): number | null {
  let at = introFrames(plan.intro);
  for (const clip of plan.clips) {
    const frames = clipFrames(clip);
    if (t >= clip.from && t < clip.to)
      return at + Math.round(((t - clip.from) / clip.speed) * FPS);
    at += frames;
  }
  return null;
}

/**
 * The output frames that show source seconds [from, to): from the first kept
 * moment to the last, so a cut inside the span shortens it rather than
 * hiding it. Null when all of it was cut.
 */
export function outputSpan(
  plan: EditPlan,
  from: number,
  to: number,
): [number, number] | null {
  let at = introFrames(plan.intro);
  let start: number | null = null,
    end: number | null = null;
  for (const clip of plan.clips) {
    const frames = clipFrames(clip);
    const a = Math.max(from, clip.from),
      b = Math.min(to, clip.to);
    if (a < b) {
      const s = at + Math.round(((a - clip.from) / clip.speed) * FPS);
      const e = at + Math.round(((b - clip.from) / clip.speed) * FPS);
      if (start === null) start = s;
      end = e;
    }
    at += frames;
  }
  return start !== null && end !== null && end > start ? [start, end] : null;
}
