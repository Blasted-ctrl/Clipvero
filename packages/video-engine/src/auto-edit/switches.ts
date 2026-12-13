/**
 * OBS scene switches (desktop to notes and back, and the like), found so the
 * edit can cut each one from the moment it starts to the moment it ends.
 *
 * Two sources, best first:
 * - OBS's own log, which records every scene switch with the time of day,
 *   next to the "Recording Start" line of the recording it happened in;
 * - the picture: a switch replaces the whole capture at once, the taskbar
 *   band included (switching windows inside one capture leaves the taskbar),
 *   between two stretches where the screen was settled. Moving footage (a
 *   simulation playing, a game) is never settled, so it does not count.
 * Either way the cut is widened to everything visible around the switch:
 * the mouse travelling to OBS before it and the transition settling after.
 */
import type { Signals } from "./plan";

/** Share of the frame that changes in one sample when the scene switches. */
const BIG = 0.35;
/** Below this the screen is settled: a caret blinking, nothing moving. */
const SETTLED = 0.01;
/** Above this something is still moving (a mouse, a transition, a window). */
const MOVING = 0.0003;
/** How far before a switch its lead-in (mouse to OBS, a hotkey) may reach. */
const LEAD = 2.5;
/** How long after a switch the transition may take to settle. */
const TAIL = 2.5;
/** Kept off either side of the visible switch, seconds. */
const PAD = 0.25;
/** Share of the taskbar band that changes when the whole capture changes. */
const WHOLE = 0.5;
/** How far before a logged switch OBS's window may have come up, seconds. */
const LOOKBACK = 6;
/** Switches this close together are one trip (to OBS, click, back). */
const GROUP = 6;

function median(values: number[]) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

/**
 * Source spans to cut for scene switches, as [from, to] seconds. `given`
 * are exact switch times (from the OBS log); with `onlyGiven` the picture is
 * not searched for more.
 */
export function sceneSwitchSpans(
  signals: Signals,
  given: number[] = [],
  options: { onlyGiven?: boolean } = {},
): [number, number][] {
  const { fps, activity } = signals.video;
  const at = (t: number) => Math.round(t * fps);
  const calm = (from: number, to: number) =>
    median(activity.slice(Math.max(0, at(from)), Math.max(0, at(to)))) <
    SETTLED;

  // A logged time is when OBS was told to switch; the picture changes on the
  // next frames, so snap to the biggest change within a second after it (or
  // just before, as the log line and the file's first frame differ slightly).
  const events = given.map((t) => {
    let best = at(t),
      size = 0;
    for (let i = at(t - 0.75); i <= at(t + 1.25); i++) {
      if (i >= 0 && i < activity.length && activity[i] > size) {
        size = activity[i];
        best = i;
      }
    }
    return size > 0.05 ? best / fps : t;
  });
  // A switch made by clicking in OBS shows OBS's own window first: start
  // from the moment that came up, if it did so shortly before.
  for (const t of [...events]) {
    for (let i = at(t - 0.3); i >= Math.max(0, at(t - LOOKBACK)); i--)
      if (activity[i] > BIG * 0.6) {
        events.push(i / fps);
        break;
      }
  }
  if (!options.onlyGiven) {
    // Switching windows or tabs inside one capture replaces most of the
    // screen too, but leaves the taskbar; a scene switch replaces the whole
    // capture, taskbar included. Without the taskbar measurement, only the
    // OBS log is trusted.
    const bottom = signals.video.bottom;
    if (bottom)
      activity.forEach((a, i) => {
        const t = i / fps;
        if (
          a > BIG &&
          bottom[i] > WHOLE &&
          calm(t - 3, t - 0.5) &&
          calm(t + 1, t + 4)
        )
          events.push(t);
      });
  }
  events.sort((a, b) => a - b);

  // One trip to OBS can show as several big changes close together.
  const groups: [number, number][] = [];
  for (const t of events) {
    const last = groups[groups.length - 1];
    if (last && t - last[1] <= GROUP) last[1] = t;
    else groups.push([t, t]);
  }

  const spans: [number, number][] = [];
  for (const [first, last] of groups) {
    let i = at(first) - 1;
    while (i >= 0 && first - i / fps <= LEAD && activity[i] > MOVING) i--;
    let j = at(last) + 1;
    while (
      j < activity.length &&
      j / fps - last <= TAIL &&
      activity[j] > MOVING
    )
      j++;
    const from = Math.max(0, (i + 1) / fps - PAD),
      to = Math.min(signals.duration, j / fps + PAD);
    const prev = spans[spans.length - 1];
    if (prev && from <= prev[1]) prev[1] = Math.max(prev[1], to);
    else spans.push([from, to]);
  }
  const r = (n: number) => Math.round(n * 100) / 100;
  return spans.map(([a, b]) => [r(a), r(b)]);
}

type ObsRecording = {
  start: number;
  stop: number | null;
  file: string | null;
  switches: { at: number; scene: string }[];
};

/** The recordings in an OBS log, with their scene switches in seconds from the recording's start. */
export function obsRecordings(log: string): ObsRecording[] {
  const out: ObsRecording[] = [];
  let current: ObsRecording | null = null;
  let day = 0,
    previous = -1;
  for (const line of log.split(/\r?\n/)) {
    const m = line.match(/^(\d{1,2}):(\d{2}):(\d{2})\.(\d{3}):\s?(.*)$/);
    if (!m) continue;
    let t =
      Number(m[1]) * 3600 +
      Number(m[2]) * 60 +
      Number(m[3]) +
      Number(m[4]) / 1000;
    // Past midnight the clock starts again.
    if (previous >= 0 && t + day < previous - 12 * 3600) day += 86400;
    t += day;
    previous = t;
    const text = m[5];
    if (/=+\s*Recording Start/i.test(text)) {
      current = { start: t, stop: null, file: null, switches: [] };
      out.push(current);
    } else if (/=+\s*Recording Stop/i.test(text)) {
      if (current) current.stop = t - current.start;
      current = null;
    } else if (current) {
      const file = text.match(/Writing (?:file|Output) '([^']+)'/i);
      if (file && !current.file) current.file = file[1];
      const scene = text.match(/switched to scene '(.*)'/i);
      if (scene)
        current.switches.push({ at: t - current.start, scene: scene[1] });
    }
  }
  return out;
}

const baseName = (path: string) =>
  path
    .split(/[\\/]/)
    .pop()!
    .replace(/\.[^.]+$/, "")
    .toLowerCase();

/**
 * Scene switch times, in seconds from the start of one recording, read from
 * an OBS log. The recording is found by its file name (OBS logs the file it
 * writes), else by its length. Throws when the log has no such recording.
 */
export function obsSwitchTimes(
  log: string,
  recording: { file?: string; duration?: number },
): number[] {
  const all = obsRecordings(log);
  const byName = recording.file
    ? all.find((r) => r.file && baseName(r.file) === baseName(recording.file!))
    : undefined;
  const byLength =
    recording.duration === undefined
      ? undefined
      : all
          .filter(
            (r) =>
              r.stop !== null && Math.abs(r.stop - recording.duration!) < 5,
          )
          .sort(
            (a, b) =>
              Math.abs(a.stop! - recording.duration!) -
              Math.abs(b.stop! - recording.duration!),
          )[0];
  const match = byName ?? byLength ?? (all.length === 1 ? all[0] : undefined);
  if (!match)
    throw new Error(
      `The OBS log has no recording that matches ${recording.file ?? "this video"}.`,
    );
  return match.switches.map((s) => Math.round(s.at * 1000) / 1000);
}
