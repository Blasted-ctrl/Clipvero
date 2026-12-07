import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyMarkers,
  editPlanSchema,
  outputFrameAt,
  outputSpan,
  planEdit,
  planSeconds,
  sourceTimeAt,
  typingSpans,
  workSamples,
  zoomBox,
  type Box,
  type Signals,
} from "../packages/video-engine/src/auto-edit/plan";

type Span = [from: number, to: number];
const inside = (t: number, spans: Span[]) =>
  spans.some(([a, b]) => t >= a && t < b);

/** Synthetic signals: speech and screen change switched on for given spans. */
function signals(
  duration: number,
  talking: Span[],
  typing: Span[],
  box: Box = { x: 0.1, y: 0.2, w: 0.2, h: 0.1 },
  level = 0.002,
): Signals {
  const hop = 0.05,
    fps = 4;
  return {
    duration,
    width: 1920,
    height: 1080,
    audio: {
      hop,
      db: Array.from({ length: Math.round(duration / hop) }, (_, i) =>
        inside(i * hop, talking) ? -18 : -70,
      ),
    },
    video: {
      fps,
      activity: Array.from({ length: duration * fps }, (_, i) =>
        inside(i / fps, typing) ? level : 0,
      ),
      boxes: Array.from({ length: duration * fps }, (_, i) =>
        inside(i / fps, typing) ? box : null,
      ),
    },
  };
}

const lesson = () =>
  signals(
    60,
    [
      [0, 10],
      [14, 24],
      [40, 55],
    ],
    [
      [0, 10],
      [24, 34],
      [40, 55],
    ],
  );

test("dead air is cut, idle talk becomes an animation, silent typing is sped up", () => {
  const plan = planEdit(lesson(), { style: "minimal", topic: "Dot product" });
  const reasons = plan.clips.map((c) => c.reason);
  assert.deepEqual(reasons, [
    "talking",
    "idle-talk",
    "talking",
    "work",
    "talking",
  ]);
  const idle = plan.clips[1];
  assert.equal(idle.visual.type, "animation");
  assert.ok(
    idle.visual.type === "animation" && idle.visual.concept === "dot-product",
  );
  assert.ok(
    idle.from < 14 && idle.to > 22,
    "the whole explanation keeps its audio",
  );
  const work = plan.clips[3];
  assert.equal(work.speed, 3);
  // Nothing from the silent, idle stretches 10-14 s, 34-40 s or 55-60 s.
  for (const clip of plan.clips)
    for (const t of [12, 37, 58]) assert.ok(!(t >= clip.from && t < clip.to));
  assert.ok(planSeconds(plan) < 40 && planSeconds(plan) > 30);
});

test("every spoken moment survives, whatever the style", () => {
  for (const style of ["minimal", "standard", "punchy"] as const) {
    const plan = planEdit(lesson(), { style });
    for (const t of [1, 9.5, 15, 23, 41, 54.5])
      assert.ok(
        plan.clips.some((c) => t >= c.from && t < c.to),
        `${style} kept ${t} s`,
      );
  }
});

test("zoom boxes keep the frame's shape and never zoom past the style limit", () => {
  const box = zoomBox(lesson(), 0, 10, 1.6);
  assert.ok(box);
  assert.equal(box.w, box.h, "equal normalized sides keep 16:9 in pixels");
  assert.ok(box.w >= 1 / 1.6 - 0.001);
  assert.ok(box.x + box.w <= 1 && box.y + box.h <= 1);
  const playtest = signals(
    10,
    [[0, 10]],
    [[0, 10]],
    { x: 0, y: 0, w: 1, h: 0.9 },
    0.05,
  );
  assert.equal(
    zoomBox(playtest, 0, 10, 2),
    null,
    "moving game footage is not zoomed",
  );
});

test("a target length speeds up and drops silent typing but never cuts speech", () => {
  const loose = planEdit(lesson(), { style: "minimal" });
  const fitted = planEdit(lesson(), { style: "minimal", targetSeconds: 30 });
  assert.ok(planSeconds(fitted) < planSeconds(loose));
  assert.ok(fitted.clips.every((c) => c.reason !== "work" || c.speed === 8));
  const tight = planEdit(lesson(), { style: "minimal", targetSeconds: 10 });
  assert.match(tight.note ?? "", /Nothing you said was cut/);
  assert.equal(tight.clips.filter((c) => c.reason === "work").length, 0);
});

test("a marker replaces the picture at that moment and splits the clip around it", () => {
  const plan = planEdit(lesson(), {
    style: "minimal",
    markers: [
      { at: 42, seconds: 5, description: "Dot product in an NPC's view cone" },
    ],
  });
  const marker = plan.clips.find((c) => c.reason === "marker");
  assert.ok(marker && marker.from === 42 && marker.to === 47);
  assert.ok(
    marker.visual.type === "animation" &&
      marker.visual.concept === "dot-product",
  );
  assert.ok(plan.clips.some((c) => c.reason === "talking" && c.to === 42));
  assert.ok(plan.clips.some((c) => c.reason === "talking" && c.from === 47));
  // A marker inside a cut keeps that source span.
  const inCut = applyMarkers([], [{ at: 12, description: "Recap" }]);
  assert.deepEqual([inCut[0].from, inCut[0].to], [12, 18]);
});

test("a blinking caret and mouse moves are not work, typing is", () => {
  const base = signals(4, [], []);
  const caret = { x: 0.3, y: 0.3, w: 0.004, h: 0.02 };
  // Caret blinks in place: same box every sample.
  base.video.activity = Array(16).fill(0.0001);
  base.video.boxes = Array(16).fill(caret);
  assert.equal(
    workSamples(base).filter(Boolean).length,
    1,
    "only the first blink",
  );
  // Mouse move: two specks far apart, a sparse box.
  base.video.boxes = Array.from({ length: 16 }, (_, i) => ({
    x: 0.1 + i * 0.03,
    y: 0.2,
    w: 0.2,
    h: 0.2,
  }));
  assert.equal(workSamples(base).filter(Boolean).length, 0);
  // Typing: a compact change stepping along a line.
  base.video.boxes = Array.from({ length: 16 }, (_, i) => ({
    x: 0.1 + i * 0.012,
    y: 0.3,
    w: 0.01,
    h: 0.012,
  }));
  assert.equal(workSamples(base).filter(Boolean).length, 16);
});

test("output frames map back to source time for 'add animation here'", () => {
  const plan = editPlanSchema.parse({
    version: 1,
    style: "minimal",
    source: { duration: 60, width: 1920, height: 1080 },
    intro: { title: "My Game", subtitle: "", images: [], seconds: 2 },
    clips: [
      {
        from: 5,
        to: 10,
        speed: 1,
        reason: "talking",
        visual: { type: "screen", zoom: null },
      },
      {
        from: 20,
        to: 32,
        speed: 3,
        reason: "work",
        visual: { type: "screen", zoom: null },
      },
    ],
    sfx: false,
    note: null,
  });
  assert.equal(sourceTimeAt(plan, 30), null, "inside the intro");
  assert.equal(sourceTimeAt(plan, 60), 5);
  assert.equal(
    sourceTimeAt(plan, 60 + 150 + 30),
    23,
    "sped-up clips scale back",
  );
  assert.equal(planSeconds(plan), 2 + 5 + 4);
});

test("a long talking stretch takes a zoom per shot, not one for the whole stretch", () => {
  const s = signals(60, [[0, 60]], [[0, 60]]);
  // Typing near the top left for 30 s, a full-screen switch, then typing at
  // the bottom right.
  const { boxes, activity, fps } = s.video;
  for (let i = 30 * fps; i < 60 * fps; i++)
    boxes[i] = { x: 0.7, y: 0.75, w: 0.05, h: 0.03 };
  activity[30 * fps] = 0.6;
  const plan = planEdit(s, { style: "light", autoAnimations: false });
  const zooms = plan.clips.map((c) =>
    c.visual.type === "screen" ? c.visual.zoom : null,
  );
  assert.equal(plan.clips.length, 2);
  assert.ok(zooms[0] && zooms[0].x < 0.3, "first shot zooms top left");
  assert.ok(zooms[1] && zooms[1].x > 0.4, "second shot zooms bottom right");
});

test("bright shots (playtests, web pages) are not zoomed", () => {
  const s = signals(30, [[0, 30]], [[0, 30]]);
  const { fps } = s.video;
  s.video.luma = Array.from({ length: 30 * fps }, () => 0.15);
  assert.ok(zoomBox(s, 0, 30, 2), "dark editor is zoomed");
  s.video.luma = Array.from({ length: 30 * fps }, () => 0.4);
  assert.equal(zoomBox(s, 0, 30, 2), null);
});

test("zoom follows typing and lets go a few seconds after it stops", () => {
  // Typing 0-10 s, talking over still code 10-40 s, typing again 40-50 s.
  const s = signals(
    60,
    [[0, 60]],
    [
      [0, 10],
      [40, 50],
    ],
  );
  // A caret that moves a little each sample, as when typing.
  s.video.boxes = s.video.boxes.map((b, i) =>
    b ? { ...b, x: 0.1 + (i % 7) * 0.02 } : b,
  );
  const spans = typingSpans(s, 0, 60);
  const zoomed = spans.filter(([, , on]) => on);
  assert.equal(zoomed.length, 2);
  assert.ok(zoomed[0][1] <= 16, "lets go within the hold after typing");
  assert.ok(zoomed[1][0] >= 38 && zoomed[1][0] <= 40);
  assert.ok(spans.some(([a, b, on]) => !on && a < 30 && b > 30));
});

test("sounds and pictures follow the source time through cuts", () => {
  const plan = editPlanSchema.parse({
    version: 1,
    style: "light",
    source: { duration: 60, width: 1280, height: 720 },
    intro: null,
    clips: [
      {
        from: 0,
        to: 10,
        speed: 1,
        reason: "talking",
        visual: { type: "screen", zoom: null },
      },
      {
        from: 20,
        to: 30,
        speed: 2,
        reason: "work",
        visual: { type: "screen", zoom: null },
      },
    ],
    sfx: false,
    note: null,
  });
  assert.equal(plan.sounds.length, 0, "older plans get empty extras");
  assert.equal(outputFrameAt(plan, 5), 150);
  assert.equal(outputFrameAt(plan, 15), null, "cut seconds have no frame");
  assert.equal(outputFrameAt(plan, 24), 300 + 60);
  assert.deepEqual(outputSpan(plan, 8, 22), [240, 330]);
  assert.equal(outputSpan(plan, 12, 18), null);
});
