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
   * bounding box of those pixels (null when nothing changed).
   */
  video: { fps: number; activity: number[]; boxes: (Box | null)[] };
};

export const styleIds = ["minimal", "standard", "punchy"] as const;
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
};

export const styles: Record<StyleId, Style> = {
  minimal: {
    label: "Minimal",
    description:
      "Cuts dead air, gentle zooms on code, animations only where you talk over an idle screen. Suits scripting tutorials.",
    minSilence: 0.6,
    pad: 0.15,
    workSpeed: 3,
    maxWork: 12,
    zoom: true,
    maxZoom: 1.6,
    idleForAnimation: 5,
    sfx: false,
  },
  standard: {
    label: "Standard",
    description:
      "Tighter cuts, stronger zooms, animations for idle explanations, quiet sound effects.",
    minSilence: 0.45,
    pad: 0.12,
    workSpeed: 4,
    maxWork: 8,
    zoom: true,
    maxZoom: 1.9,
    idleForAnimation: 4,
    sfx: true,
  },
  punchy: {
    label: "Punchy",
    description:
      "Jump cuts on every pause, fast typing, frequent animations and sound effects.",
    minSilence: 0.3,
    pad: 0.08,
    workSpeed: 6,
    maxWork: 5,
    zoom: true,
    maxZoom: 2.2,
    idleForAnimation: 3,
    sfx: true,
  },
};

export const conceptIds = ["dot-product", "note"] as const;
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
    }),
  ]),
});
export type Clip = z.infer<typeof clipSchema>;

export const introSchema = z.object({
  title: z.string().min(1).max(60),
  subtitle: z.string().max(120).default(""),
  /** Media keys for screenshots of the game, in the order they show. */
  images: z.array(z.string()).max(6).default([]),
  seconds: z.number().min(2).max(10).default(4),
});
export type Intro = z.infer<typeof introSchema>;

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
  /** Set when the target length could not be met without cutting speech. */
  note: z.string().nullable(),
});
export type EditPlan = z.infer<typeof editPlanSchema>;

export type Marker = { at: number; description: string; seconds?: number };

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
};

const STEP = 0.1; // planning grid, seconds
const MIN_WORK = 1.6; // shortest silent work worth keeping, seconds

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
 * Screen-activity mask on the planning grid. A sample counts as activity when
 * more than `minChange` of the pixels changed (0.0001 of a 320x180 thumbnail
 * is six pixels: about one typed character at 1080p); activity is then held for
 * 0.75 s either side so typing bursts read as one stretch of work.
 */
export function activityMask(signals: Signals, minChange = 0.0001): boolean[] {
  const { fps, activity } = signals.video;
  const steps = Math.ceil(signals.duration / STEP);
  const raw = Array.from({ length: steps }, (_, i) => {
    const a = Math.floor(i * STEP * fps),
      b = Math.max(a + 1, Math.floor((i + 1) * STEP * fps));
    for (let j = a; j < b && j < activity.length; j++)
      if (activity[j] > minChange) return true;
    return false;
  });
  return dilate(raw, Math.round(0.75 / STEP));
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

/**
 * Bounding box of where the screen changed during [from, to), kept at the
 * source aspect ratio, padded, and no smaller than 1/maxZoom of the frame.
 * Returns null when the change is spread over most of the screen.
 */
export function zoomBox(
  signals: Signals,
  from: number,
  to: number,
  maxZoom: number,
): Box | null {
  const { fps, boxes } = signals.video;
  const picked = boxes
    .slice(Math.floor(from * fps), Math.ceil(to * fps))
    .filter((b): b is Box => b !== null);
  if (!picked.length) return null;
  // Trim stray changes (a notification, the cursor crossing the screen) by
  // using the 10th to 90th percentile of the edges, not their extremes.
  const left = percentile(
      picked.map((b) => b.x),
      0.1,
    ),
    top = percentile(
      picked.map((b) => b.y),
      0.1,
    ),
    right = percentile(
      picked.map((b) => b.x + b.w),
      0.9,
    ),
    bottom = percentile(
      picked.map((b) => b.y + b.h),
      0.9,
    );
  // A box with equal normalized width and height has the frame's own aspect
  // ratio in pixels, so the zoomed picture is never stretched.
  const size = Math.max(
    (right - left) * 1.3,
    (bottom - top) * 1.3,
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
  list = mergeShort(list, 0.3);

  const topic = options.topic ?? "";
  const autoAnimations = options.autoAnimations ?? true;
  const clips: Clip[] = [];
  for (const run of list) {
    const length = run.to - run.from;
    if (run.label === "dead") continue;
    if (run.label === "work") {
      // A second or so of silent change next to speech is the tail of the
      // activity window, not real work; sped up it would only flicker.
      if (length < MIN_WORK) continue;
      const keep = Math.min(length, style.maxWork * style.workSpeed);
      clips.push({
        from: round(run.from),
        to: round(run.from + keep),
        speed: style.workSpeed,
        reason: "work",
        visual: { type: "screen", zoom: screenZoom(signals, run, style) },
      });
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
    clips.push({
      from: round(run.from),
      to: round(run.to),
      speed: 1,
      reason: "talking",
      visual: { type: "screen", zoom: screenZoom(signals, run, style) },
    });
  }

  const withMarkers = applyMarkers(clips, options.markers ?? []);
  const plan: EditPlan = {
    version: 1,
    style: options.style,
    source: {
      duration: signals.duration,
      width: signals.width,
      height: signals.height,
    },
    intro: options.intro ?? null,
    clips: withMarkers,
    sfx: style.sfx,
    note: null,
  };
  return options.targetSeconds
    ? fitTarget(plan, options.targetSeconds)
    : editPlanSchema.parse(plan);
}

function screenZoom(signals: Signals, run: Run, style: Style) {
  return style.zoom ? zoomBox(signals, run.from, run.to, style.maxZoom) : null;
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

/**
 * Each marker turns the source around it into an animation clip: from the
 * marker for `seconds` (default 6), keeping the audio. Clips it overlaps are
 * split around it.
 */
export function applyMarkers(clips: Clip[], markers: Marker[]): Clip[] {
  let out = [...clips];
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
          visual: {
            type: "animation",
            concept: conceptFor(marker.description),
            title: marker.description.slice(0, 80),
            description: marker.description.slice(0, 400),
          },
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
        visual: {
          type: "animation",
          concept: conceptFor(marker.description),
          title: marker.description.slice(0, 80),
          description: marker.description.slice(0, 400),
        },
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
  const h = Math.min(1080, height - (height % 2));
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
