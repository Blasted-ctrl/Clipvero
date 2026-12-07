import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

process.env.DATA_DIR = mkdtempSync(join(tmpdir(), "clipvero-insights-"));
process.env.YOUTUBE_API_KEY = "test-key";
const { db, run } = await import("../src/server/db");
const { trackVideo, baselineLevel } =
  await import("../src/lib/insights/kalman");
const { scoreMetadata, hasChapters, containsPhrase } =
  await import("../src/lib/insights/metadata-score");
const { outlierScores } = await import("../src/lib/insights/outliers");
const yt = await import("../src/server/youtube");

after(() => {
  db.close();
  rmSync(process.env.DATA_DIR!, { recursive: true, force: true });
});
run("INSERT INTO users VALUES ('u','u@example.test','U','x',0)");
run(
  "INSERT INTO workspaces(id,owner_id,name,credits,created_at) VALUES ('w','u','W',100,0)",
);
run("INSERT INTO users VALUES ('u2','v@example.test','V','x',0)");
run(
  "INSERT INTO workspaces(id,owner_id,name,credits,created_at) VALUES ('w2','u2','W2',100,0)",
);

const H = 3600_000;

test("Kalman tracker follows a steady pace and forecasts within its range", () => {
  const t0 = Date.UTC(2026, 0, 1);
  // A steady 100 views/hour, measured every 6 hours for 3 days.
  const snaps = Array.from({ length: 12 }, (_, i) => ({
    at: t0 + (i + 1) * 6 * H,
    views: (i + 1) * 600,
  }));
  const track = trackVideo(t0, snaps)!;
  assert.ok(Math.abs(track.currentVph - 100) < 15, String(track.currentVph));
  assert.equal(track.momentum, "steady");
  const day = track.forecasts[0];
  assert.equal(day.horizonHours, 24);
  assert.ok(day.low <= day.expectedViews && day.expectedViews <= day.high);
  // Roughly 2,400 more views in a day at that pace.
  assert.ok(
    Math.abs(day.expectedViews - (7200 + 2400)) < 600,
    String(day.expectedViews),
  );
  for (const f of track.forecasts)
    assert.ok(Number.isFinite(f.high) && f.low >= track.currentViews);
});

test("Kalman tracker detects a fading video and handles irregular gaps", () => {
  const t0 = Date.UTC(2026, 0, 1);
  const hours = [2, 5, 11, 26, 50, 75, 120];
  // Views per hour halve every 12 hours.
  const cumulative = (h: number) =>
    Math.round(((500 * 12) / Math.LN2) * (1 - 2 ** (-h / 12)));
  const track = trackVideo(
    t0,
    hours.map((h) => ({ at: t0 + h * H, views: cumulative(h) })),
  )!;
  assert.equal(track.momentum, "fading");
  const week = track.forecasts[1];
  // Total possible views are capped near 8,656; the forecast must not explode.
  assert.ok(week.expectedViews < 12000, String(week.expectedViews));
});

test("Kalman tracker needs a measurement and ignores bad data", () => {
  assert.equal(trackVideo(1000, []), null);
  const t = trackVideo(0, [
    { at: H, views: 100 },
    { at: 2 * H, views: 90 }, // a count correction never means negative views
    { at: 2 * H, views: 95 }, // duplicate time
  ])!;
  assert.ok(t.points.every((p) => p.observedVph >= 0));
  // A single old snapshot is an average pace, never a runaway trend.
  const once = trackVideo(0, [{ at: 4000 * H, views: 4_000_000 }], {
    priorLevel: Math.log1p(50),
    priorLevelVariance: 2,
  })!;
  assert.equal(once.currentVph, 1000);
  assert.equal(once.momentum, "steady");
  assert.deepEqual(once.forecasts, []);
  assert.equal(baselineLevel([]), undefined);
  assert.equal(baselineLevel([0, Math.E - 1, 100]), 1);
});

test("metadata checklist explains every point", () => {
  const weak = scoreMetadata({
    title: "VIDEO",
    description: "",
    keyword: "binary search",
  });
  assert.ok(weak.score < 20, String(weak.score));
  const strong = scoreMetadata({
    title: "Binary search in 60 seconds: the trick interviewers love",
    description:
      "Binary search explained with a gaming lobby: how halving a sorted list finds anything in log n steps.\n\n0:00 Intro\n0:15 Sorted lists\n0:40 Halving\n1:10 Big O\n\n#dsa #coding #shorts" +
      " More context about the lesson ".repeat(3),
    tags: ["binary search", "dsa", "coding interview"],
    keyword: "binary search",
  });
  assert.equal(
    strong.score,
    100,
    JSON.stringify(strong.checks.filter((c) => !c.passed)),
  );
  assert.ok(strong.checks.every((c) => c.detail.length > 0));
  assert.ok(containsPhrase("Learn Binary-Search fast", "binary search"));
  assert.ok(!containsPhrase("binarysearch", "binary search"));
  assert.ok(containsPhrase("Roblox State Machines Explained", "state machine"));
  assert.ok(containsPhrase("class", "class"));
  assert.ok(!hasChapters("0:05 a\n0:30 b\n1:00 c"));
  assert.ok(!hasChapters("0:00 a\n0:05 b\n1:00 c"));
  assert.ok(hasChapters("0:00 a\n1:00:00 b\n1:02:00 c"));
});

test("outlier scores compare against similar-age uploads", () => {
  const now = Date.UTC(2026, 5, 1);
  const day = 24 * H;
  const scores = outlierScores(
    [
      { id: "a", publishedAt: now - 10 * day, views: 1000 },
      { id: "b", publishedAt: now - 12 * day, views: 1200 },
      { id: "c", publishedAt: now - 9 * day, views: 900 },
      { id: "hit", publishedAt: now - 10 * day, views: 5000 },
    ],
    now,
  );
  assert.equal(scores.get("a"), 1);
  assert.ok(scores.get("hit")! > 4.5);
  assert.equal(
    outlierScores([{ id: "x", publishedAt: now, views: 1 }], now).get("x"),
    null,
  );
});

test("channel input parsing accepts handles, ids and links only from YouTube", () => {
  assert.deepEqual(yt.parseChannelInput("@ByteTheory"), {
    handle: "@ByteTheory",
  });
  assert.deepEqual(
    yt.parseChannelInput("https://www.youtube.com/@bytetheory/videos"),
    {
      handle: "@bytetheory",
    },
  );
  const id = "UC" + "a".repeat(22);
  assert.deepEqual(yt.parseChannelInput(`youtube.com/channel/${id}`), { id });
  assert.throws(() => yt.parseChannelInput("https://evil.example/@x"));
  assert.equal(yt.isoSeconds("PT1M5S"), 65);
  assert.equal(yt.isoSeconds("P1DT1H"), 90000);
  assert.equal(yt.isoSeconds(undefined), null);
});

test("linking a channel stores public counts per workspace, and refreshes add snapshots", async () => {
  const channelId = "UC" + "b".repeat(22);
  let views = 1000;
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    assert.equal(url.hostname, "www.googleapis.com");
    calls.push(url.pathname.split("/").pop()!);
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { status: 200 });
    if (url.pathname.endsWith("/channels"))
      return json({
        items: [
          {
            id: url.searchParams.get("id") ?? channelId,
            snippet: { title: "ByteTheory", customUrl: "@bytetheory" },
            contentDetails: {
              relatedPlaylists: { uploads: "UU" + "b".repeat(22) },
            },
            statistics: { subscriberCount: "1200" },
          },
        ],
      });
    if (url.pathname.endsWith("/playlistItems"))
      return json({ items: [{ contentDetails: { videoId: "abcdefghijk" } }] });
    return json({
      items: [
        {
          id: "abcdefghijk",
          snippet: {
            title: "Hash maps explained",
            description: "Hash maps in one minute.",
            tags: ["hash map"],
            publishedAt: new Date(Date.now() - 48 * H).toISOString(),
          },
          contentDetails: { duration: "PT58S" },
          statistics: { viewCount: String(views), likeCount: "50" },
        },
      ],
    });
  }) as typeof fetch;
  try {
    await yt.addChannel("w", "@bytetheory", "own");
    assert.deepEqual(calls, ["channels", "playlistItems", "videos"]);
    views = 1500;
    await new Promise((r) => setTimeout(r, 5));
    await yt.refreshChannel("w", channelId);
    const overview = yt.insightsOverview("w");
    assert.equal(overview.channels.length, 1);
    const video = overview.channels[0].videos[0];
    assert.equal(video.views, 1500);
    assert.equal(video.snapshots, 2);
    assert.equal(video.short, true);
    assert.equal(typeof video.seoScore, "number");
    const detail = yt.videoInsight("w", "abcdefghijk", "hash map");
    assert.ok(detail.track && detail.track.currentViews === 1500);
    // Another workspace sees nothing and cannot read or remove it.
    assert.equal(yt.insightsOverview("w2").channels.length, 0);
    assert.throws(() => yt.videoInsight("w2", "abcdefghijk"), /not found/i);
    assert.throws(() => yt.removeChannel("w2", channelId), /not found/i);
    await assert.rejects(
      () => yt.refreshChannel("w2", channelId),
      /not found/i,
    );
    // Only one own channel per workspace.
    await assert.rejects(
      () => yt.addChannel("w", "UC" + "c".repeat(22), "own"),
      /already linked/,
    );
    yt.removeChannel("w", channelId);
    assert.equal(yt.insightsOverview("w").channels.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("API errors never leak the key and quota errors are readable", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ error: { errors: [{ reason: "quotaExceeded" }] } }),
      { status: 403 },
    )) as typeof fetch;
  try {
    await assert.rejects(
      () => yt.addChannel("w", "@someone", "competitor"),
      (e: Error) => /quota/.test(e.message) && !e.message.includes("test-key"),
    );
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a channel with no public uploads links with zero videos", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/channels"))
      return new Response(
        JSON.stringify({
          items: [
            {
              id: "UC" + "e".repeat(22),
              snippet: { title: "New channel" },
              contentDetails: {
                relatedPlaylists: { uploads: "UU" + "e".repeat(22) },
              },
            },
          ],
        }),
      );
    return new Response(
      JSON.stringify({ error: { errors: [{ reason: "playlistNotFound" }] } }),
      { status: 404 },
    );
  }) as typeof fetch;
  try {
    const result = await yt.addChannel("w2", "@newchannel", "own");
    assert.equal(result.videos, 0);
    assert.equal(yt.insightsOverview("w2").channels[0].videos.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
