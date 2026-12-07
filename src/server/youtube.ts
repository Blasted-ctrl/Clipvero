import { z } from "zod";
import { all, one, run, transaction } from "./db";
import { AppError, requireValue } from "./errors";
import { scoreMetadata } from "@/lib/insights/metadata-score";
import { outlierScores } from "@/lib/insights/outliers";
import { baselineLevel, trackVideo } from "@/lib/insights/kalman";
import { writeText } from "./text-router";

/**
 * Public YouTube Data API v3 reads with a server API key (YOUTUBE_API_KEY).
 * This needs no OAuth: it sees what any viewer sees (titles, descriptions,
 * tags, view/like/comment counts). Impressions, click-through and retention
 * need the YouTube Analytics API with the owner's OAuth consent, which is a
 * later slice. Cost per refresh: 1 (channel) + up to 2 (uploads pages) + up
 * to 2 (video batches) of the default 10,000 daily units.
 */
const base = "https://www.googleapis.com/youtube/v3";
const MAX_UPLOADS = 100;

class YouTubeError extends AppError {
  constructor(
    status: number,
    message: string,
    public reason: string,
  ) {
    super(status, message);
  }
}

export function youtubeConfigured() {
  return !!process.env.YOUTUBE_API_KEY;
}

async function youtube(path: string, params: Record<string, string>) {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key)
    throw new AppError(
      503,
      "Add YOUTUBE_API_KEY to .env to read YouTube channels.",
    );
  const url = new URL(`${base}/${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set("key", key);
  let response: Response;
  try {
    response = await fetch(url, {
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AppError(502, "YouTube did not respond. Try again shortly.");
  }
  const text = await response.text();
  if (text.length > 4 * 1024 * 1024)
    throw new AppError(502, "YouTube returned an oversized response.");
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AppError(502, "YouTube returned an unreadable response.");
  }
  if (!response.ok) {
    const reason = z
      .object({
        error: z.object({
          errors: z.array(z.object({ reason: z.string() })).optional(),
        }),
      })
      .safeParse(body);
    const code =
      (reason.success && reason.data.error.errors?.[0]?.reason) ||
      String(response.status);
    throw new YouTubeError(
      response.status === 403 ? 503 : 502,
      code === "quotaExceeded"
        ? "Today's YouTube API quota is used up. It resets at midnight Pacific time."
        : `YouTube rejected the request (${code.replace(/[^a-zA-Z0-9_]/g, "").slice(0, 60)}). Check that the API key is valid and the YouTube Data API is enabled for it.`,
      code,
    );
  }
  return body;
}

/** Accepts @handle, a channel id, or a youtube.com channel/handle URL. */
export function parseChannelInput(input: string) {
  const value = input.trim();
  let candidate = value;
  if (
    /^https?:\/\//i.test(value) ||
    /^(www\.|m\.)?youtube\.com\//i.test(value)
  ) {
    let url: URL;
    try {
      url = new URL(/^https?:/i.test(value) ? value : `https://${value}`);
    } catch {
      throw new AppError(400, "That doesn't look like a YouTube link.");
    }
    if (!/(^|\.)youtube\.com$/i.test(url.hostname))
      throw new AppError(400, "Use a youtube.com channel link.");
    const [first, second] = url.pathname.split("/").filter(Boolean);
    candidate = first === "channel" && second ? second : (first ?? "");
  }
  if (/^UC[\w-]{22}$/.test(candidate)) return { id: candidate };
  const handle = candidate.replace(/^@/, "");
  if (/^[\w.-]{3,30}$/.test(handle)) return { handle: `@${handle}` };
  throw new AppError(
    400,
    "Enter a channel handle like @yourchannel, a channel id, or a channel link.",
  );
}

const thumbs = z
  .record(z.string(), z.object({ url: z.string().url() }))
  .optional();
const channelSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.string(),
        snippet: z.object({
          title: z.string(),
          customUrl: z.string().optional(),
          thumbnails: thumbs,
        }),
        contentDetails: z.object({
          relatedPlaylists: z.object({ uploads: z.string() }),
        }),
        statistics: z
          .object({ subscriberCount: z.string().optional() })
          .optional(),
      }),
    )
    .optional(),
});
const playlistSchema = z.object({
  items: z.array(
    z.object({ contentDetails: z.object({ videoId: z.string() }) }),
  ),
  nextPageToken: z.string().optional(),
});
const videosSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      snippet: z.object({
        title: z.string(),
        description: z.string().default(""),
        tags: z.array(z.string()).optional(),
        publishedAt: z.string(),
        thumbnails: thumbs,
      }),
      contentDetails: z.object({ duration: z.string().optional() }).optional(),
      statistics: z
        .object({
          viewCount: z.string().optional(),
          likeCount: z.string().optional(),
          commentCount: z.string().optional(),
        })
        .optional(),
    }),
  ),
});

export function isoSeconds(duration?: string) {
  const m = duration?.match(
    /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/,
  );
  if (!m) return null;
  const [, d, h, min, s] = m.map((x) => Number(x ?? 0));
  return Math.round(d * 86400 + h * 3600 + min * 60 + s);
}
const bestThumb = (t?: Record<string, { url: string }>) =>
  t?.maxres?.url ?? t?.high?.url ?? t?.medium?.url ?? t?.default?.url ?? null;
const count = (s?: string) => (s == null ? null : Number(s));

export async function addChannel(
  workspaceId: string,
  input: string,
  role: "own" | "competitor",
) {
  const target = parseChannelInput(input);
  const data = channelSchema.parse(
    await youtube("channels", {
      part: "snippet,contentDetails,statistics",
      ...(target.id ? { id: target.id } : { forHandle: target.handle! }),
    }),
  );
  const channel = data.items?.[0];
  if (!channel) throw new AppError(404, "No YouTube channel matched that.");
  if (role === "own") {
    const existing = one<{ channel_id: string }>(
      "SELECT channel_id FROM youtube_channels WHERE workspace_id=? AND role='own'",
      workspaceId,
    );
    if (existing && existing.channel_id !== channel.id)
      throw new AppError(
        409,
        "Your channel is already linked. Remove it first to link another.",
      );
  }
  run(
    `INSERT INTO youtube_channels(workspace_id,channel_id,role,handle,title,uploads_playlist,subscribers,thumbnail_url,added_at)
     VALUES (?,?,?,?,?,?,?,?,?)
     ON CONFLICT(workspace_id,channel_id) DO UPDATE SET role=excluded.role,handle=excluded.handle,title=excluded.title,
       uploads_playlist=excluded.uploads_playlist,subscribers=excluded.subscribers,thumbnail_url=excluded.thumbnail_url`,
    workspaceId,
    channel.id,
    role,
    channel.snippet.customUrl ?? target.handle ?? null,
    channel.snippet.title,
    channel.contentDetails.relatedPlaylists.uploads,
    count(channel.statistics?.subscriberCount),
    bestThumb(channel.snippet.thumbnails),
    Date.now(),
  );
  return refreshChannel(workspaceId, channel.id);
}

export async function refreshChannel(workspaceId: string, channelId: string) {
  const channel = requireValue(
    one<{ uploads_playlist: string }>(
      "SELECT uploads_playlist FROM youtube_channels WHERE workspace_id=? AND channel_id=?",
      workspaceId,
      channelId,
    ),
    "Channel not found.",
  );
  const ids: string[] = [];
  let page: string | undefined;
  do {
    let body: unknown;
    try {
      body = await youtube("playlistItems", {
        part: "contentDetails",
        playlistId: channel.uploads_playlist,
        maxResults: "50",
        ...(page ? { pageToken: page } : {}),
      });
    } catch (error) {
      // A channel with no public uploads has no uploads playlist yet.
      if (
        !page &&
        error instanceof YouTubeError &&
        error.reason === "playlistNotFound"
      )
        break;
      throw error;
    }
    const list = playlistSchema.parse(body);
    ids.push(...list.items.map((i) => i.contentDetails.videoId));
    page = list.nextPageToken;
  } while (page && ids.length < MAX_UPLOADS);
  const videos: z.infer<typeof videosSchema>["items"] = [];
  for (let i = 0; i < ids.length; i += 50)
    videos.push(
      ...videosSchema.parse(
        await youtube("videos", {
          part: "snippet,statistics,contentDetails",
          id: ids.slice(i, i + 50).join(","),
        }),
      ).items,
    );
  const now = Date.now();
  transaction(() => {
    for (const v of videos) {
      run(
        `INSERT INTO youtube_videos(workspace_id,video_id,channel_id,title,description,tags,published_at,duration_seconds,thumbnail_url)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT(workspace_id,video_id) DO UPDATE SET title=excluded.title,description=excluded.description,
           tags=excluded.tags,duration_seconds=excluded.duration_seconds,thumbnail_url=excluded.thumbnail_url`,
        workspaceId,
        v.id,
        channelId,
        v.snippet.title,
        v.snippet.description,
        JSON.stringify(v.snippet.tags ?? []),
        Date.parse(v.snippet.publishedAt),
        isoSeconds(v.contentDetails?.duration),
        bestThumb(v.snippet.thumbnails),
      );
      const views = count(v.statistics?.viewCount);
      if (views != null)
        run(
          "INSERT OR IGNORE INTO youtube_snapshots VALUES (?,?,?,?,?,?)",
          workspaceId,
          v.id,
          now,
          views,
          count(v.statistics?.likeCount),
          count(v.statistics?.commentCount),
        );
    }
    run(
      "UPDATE youtube_channels SET refreshed_at=? WHERE workspace_id=? AND channel_id=?",
      now,
      workspaceId,
      channelId,
    );
  });
  return { channelId, videos: videos.length, refreshedAt: now };
}

export function removeChannel(workspaceId: string, channelId: string) {
  transaction(() => {
    run(
      "DELETE FROM youtube_snapshots WHERE workspace_id=? AND video_id IN (SELECT video_id FROM youtube_videos WHERE workspace_id=? AND channel_id=?)",
      workspaceId,
      workspaceId,
      channelId,
    );
    run(
      "DELETE FROM youtube_videos WHERE workspace_id=? AND channel_id=?",
      workspaceId,
      channelId,
    );
    const r = run(
      "DELETE FROM youtube_channels WHERE workspace_id=? AND channel_id=?",
      workspaceId,
      channelId,
    );
    if (!r.changes) throw new AppError(404, "Channel not found.");
  });
  return { removed: channelId };
}

type ChannelRow = {
  channel_id: string;
  role: "own" | "competitor";
  handle: string | null;
  title: string;
  subscribers: number | null;
  thumbnail_url: string | null;
  refreshed_at: number | null;
};
type VideoRow = {
  video_id: string;
  channel_id: string;
  title: string;
  description: string;
  tags: string;
  published_at: number;
  duration_seconds: number | null;
  thumbnail_url: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  fetched_at: number | null;
  snapshots: number;
};

function videoRows(workspaceId: string, channelId: string) {
  return all<VideoRow>(
    `SELECT v.*, s.views, s.likes, s.comments, s.fetched_at,
       (SELECT COUNT(*) FROM youtube_snapshots c WHERE c.workspace_id=v.workspace_id AND c.video_id=v.video_id) AS snapshots
     FROM youtube_videos v
     LEFT JOIN youtube_snapshots s ON s.workspace_id=v.workspace_id AND s.video_id=v.video_id
       AND s.fetched_at=(SELECT MAX(fetched_at) FROM youtube_snapshots m WHERE m.workspace_id=v.workspace_id AND m.video_id=v.video_id)
     WHERE v.workspace_id=? AND v.channel_id=? ORDER BY v.published_at DESC`,
    workspaceId,
    channelId,
  );
}

/** Shorts aren't flagged by the API; three minutes or less is the best public signal. */
const isShort = (v: { duration_seconds: number | null }) =>
  v.duration_seconds != null && v.duration_seconds <= 180;

export function insightsOverview(workspaceId: string) {
  const channels = all<ChannelRow>(
    "SELECT channel_id,role,handle,title,subscribers,thumbnail_url,refreshed_at FROM youtube_channels WHERE workspace_id=? ORDER BY role='own' DESC, added_at",
    workspaceId,
  );
  return {
    configured: youtubeConfigured(),
    channels: channels.map((c) => {
      const rows = videoRows(workspaceId, c.channel_id);
      const at = c.refreshed_at ?? Date.now();
      const outliers = outlierScores(
        rows
          .filter((r) => r.views != null)
          .map((r) => ({
            id: r.video_id,
            publishedAt: r.published_at,
            views: r.views!,
          })),
        at,
      );
      return {
        id: c.channel_id,
        role: c.role,
        handle: c.handle,
        title: c.title,
        subscribers: c.subscribers,
        thumbnail: c.thumbnail_url,
        refreshedAt: c.refreshed_at,
        videos: rows.map((r) => ({
          id: r.video_id,
          title: r.title,
          publishedAt: r.published_at,
          durationSeconds: r.duration_seconds,
          short: isShort(r),
          thumbnail: r.thumbnail_url,
          views: r.views,
          likes: r.likes,
          comments: r.comments,
          measuredAt: r.fetched_at,
          snapshots: r.snapshots,
          outlier: outliers.get(r.video_id) ?? null,
          seoScore:
            c.role === "own"
              ? scoreMetadata({
                  title: r.title,
                  description: r.description,
                  tags: JSON.parse(r.tags) as string[],
                  short: isShort(r),
                }).score
              : null,
        })),
      };
    }),
  };
}

function videoRecord(workspaceId: string, videoId: string) {
  return requireValue(
    one<VideoRow & { role: string }>(
      `SELECT v.*, c.role, NULL AS views, NULL AS likes, NULL AS comments, NULL AS fetched_at, 0 AS snapshots
       FROM youtube_videos v JOIN youtube_channels c ON c.workspace_id=v.workspace_id AND c.channel_id=v.channel_id
       WHERE v.workspace_id=? AND v.video_id=?`,
      workspaceId,
      videoId,
    ),
    "Video not found.",
  );
}

export function videoInsight(
  workspaceId: string,
  videoId: string,
  keyword?: string,
) {
  const video = videoRecord(workspaceId, videoId);
  const snapshots = all<{ fetched_at: number; views: number }>(
    "SELECT fetched_at, views FROM youtube_snapshots WHERE workspace_id=? AND video_id=? ORDER BY fetched_at",
    workspaceId,
    videoId,
  );
  // Prior: the channel's other uploads' lifetime views per hour. Old uploads
  // pull this down, so it only seeds the filter; a few measurements of this
  // video quickly outweigh it.
  const peers = all<{
    views: number;
    published_at: number;
    fetched_at: number;
  }>(
    `SELECT s.views, v.published_at, s.fetched_at FROM youtube_videos v
     JOIN youtube_snapshots s ON s.workspace_id=v.workspace_id AND s.video_id=v.video_id
       AND s.fetched_at=(SELECT MAX(fetched_at) FROM youtube_snapshots m WHERE m.workspace_id=v.workspace_id AND m.video_id=v.video_id)
     WHERE v.workspace_id=? AND v.channel_id=? AND v.video_id<>?`,
    workspaceId,
    video.channel_id,
    videoId,
  );
  const prior = baselineLevel(
    peers.map(
      (p) => p.views / Math.max((p.fetched_at - p.published_at) / 3600_000, 1),
    ),
  );
  const track = trackVideo(
    video.published_at,
    snapshots.map((s) => ({ at: s.fetched_at, views: s.views })),
    prior == null ? {} : { priorLevel: prior, priorLevelVariance: 2 },
  );
  const tags = JSON.parse(video.tags) as string[];
  return {
    id: video.video_id,
    title: video.title,
    description: video.description,
    tags,
    publishedAt: video.published_at,
    short: isShort(video),
    thumbnail: video.thumbnail_url,
    snapshots: snapshots.map((s) => ({ at: s.fetched_at, views: s.views })),
    metadata: scoreMetadata({
      title: video.title,
      description: video.description,
      tags,
      keyword,
      short: isShort(video),
    }),
    track,
    priorFromChannel: prior != null,
  };
}

const suggestionSchema = z.object({
  titles: z.array(z.string().trim().min(1).max(100)).min(1).max(8),
  descriptionOpening: z.string().trim().max(400),
  thumbnailText: z.array(z.string().trim().min(1).max(40)).max(5).default([]),
});

/**
 * The language-model layer: rewrites based on the failed checks. Output is
 * validated and re-scored with the same checklist; nothing is changed on
 * YouTube.
 */
export async function suggestMetadata(
  workspaceId: string,
  videoId: string,
  keyword?: string,
) {
  const video = videoInsight(workspaceId, videoId, keyword);
  const failed = video.metadata.checks
    .filter((c) => !c.passed)
    .map((c) => `- ${c.label}: ${c.detail}`)
    .join("\n");
  const prompt = `You help a YouTube creator improve a video's title and description. Keep claims faithful to the original; do not invent facts, numbers or promises the video does not make.
Return only JSON: {"titles": [5 alternative titles, each 20-70 characters], "descriptionOpening": "a rewritten first 1-2 sentences, under 300 characters", "thumbnailText": [up to 3 short thumbnail text ideas, 2-4 words each]}.
${keyword ? `Target search phrase: "${keyword}" (put it near the start of the title and in the first sentence).` : ""}
${video.short ? "This is a YouTube Short." : ""}
Checks that failed:
${failed || "- none"}

Current title: ${video.title}
Current description (first 1500 characters):
${video.description.slice(0, 1500)}`;
  const { text, provider } = await writeText(prompt);
  const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
  let parsed: z.infer<typeof suggestionSchema>;
  try {
    parsed = suggestionSchema.parse(JSON.parse(json));
  } catch {
    throw new AppError(
      502,
      "The writer returned suggestions in an unexpected shape. Try again.",
    );
  }
  const rest = video.description
    .split(/\n\s*\n/)
    .slice(1)
    .join("\n\n");
  return {
    provider,
    titles: parsed.titles.map((title) => ({
      title,
      score: scoreMetadata({
        title,
        description: video.description,
        tags: video.tags,
        keyword,
        short: video.short,
      }).score,
    })),
    descriptionOpening: parsed.descriptionOpening,
    descriptionScore: scoreMetadata({
      title: video.title,
      description: `${parsed.descriptionOpening}\n\n${rest}`,
      tags: video.tags,
      keyword,
      short: video.short,
    }).score,
    thumbnailText: parsed.thumbnailText,
  };
}

/** Refreshes every linked channel; used by `pnpm insights:poll`. */
export async function refreshAllChannels() {
  const rows = all<{ workspace_id: string; channel_id: string }>(
    "SELECT workspace_id, channel_id FROM youtube_channels",
  );
  const results = [];
  for (const r of rows) {
    try {
      results.push(await refreshChannel(r.workspace_id, r.channel_id));
    } catch (error) {
      results.push({
        channelId: r.channel_id,
        error: error instanceof Error ? error.message : "failed",
      });
    }
  }
  return results;
}
