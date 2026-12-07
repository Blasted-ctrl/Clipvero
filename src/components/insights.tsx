"use client";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChartNoAxesCombined,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { api, useAction } from "./app-provider";
import { Button } from "./ui/button";
import { Empty, PageHeading } from "./common";
import type { Check as ScoreCheck } from "@/lib/insights/metadata-score";
import type { Track } from "@/lib/insights/kalman";
import { categories, type YouTubeUpload } from "@/lib/youtube-upload";

type Video = {
  id: string;
  title: string;
  publishedAt: number;
  durationSeconds: number | null;
  short: boolean;
  thumbnail: string | null;
  views: number | null;
  likes: number | null;
  comments: number | null;
  measuredAt: number | null;
  snapshots: number;
  outlier: number | null;
  seoScore: number | null;
};
type Channel = {
  id: string;
  role: "own" | "competitor";
  handle: string | null;
  title: string;
  subscribers: number | null;
  thumbnail: string | null;
  refreshedAt: number | null;
  videos: Video[];
};
type Overview = { configured: boolean; channels: Channel[] };
type Detail = {
  id: string;
  title: string;
  description: string;
  tags: string[];
  publishedAt: number;
  short: boolean;
  thumbnail: string | null;
  snapshots: { at: number; views: number }[];
  metadata: { score: number; checks: ScoreCheck[] };
  track: Track | null;
  priorFromChannel: boolean;
};
type Suggestions = {
  provider: string;
  titles: { title: string; score: number }[];
  descriptionOpening: string;
  descriptionScore: number;
  thumbnailText: string[];
};

const sections = [
  { id: "channel", label: "My channel" },
  { id: "video", label: "Score & forecast" },
  { id: "market", label: "Market" },
  { id: "upload", label: "Upload" },
] as const;
const n = (v: number | null | undefined) =>
  v == null ? "—" : new Intl.NumberFormat().format(v);
const when = (v: number | null) =>
  v == null ? "never" : new Date(v).toLocaleString();

export function InsightsPage() {
  // Returning from Google sign-in lands on the Upload section.
  const params = useSearchParams();
  const [section, setSection] = useState<(typeof sections)[number]["id"]>(
    params.has("youtube") ? "upload" : "channel",
  );
  const [videoId, setVideoId] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ["insights"],
    queryFn: () => api<Overview>("insights/overview"),
  });
  const own = query.data?.channels.find((c) => c.role === "own");
  const competitors =
    query.data?.channels.filter((c) => c.role === "competitor") ?? [];
  function open(id: string) {
    setVideoId(id);
    setSection("video");
  }
  return (
    <>
      <PageHeading
        eyebrow="GROW YOUR CHANNEL"
        title="Creator insights"
        description="Public YouTube data, a transparent title and description checklist, and a view forecast built from your own measurements."
      />
      <div className="filter-toolbar">
        <div className="filter-tabs" role="group" aria-label="Insight sections">
          {sections.map((s) => (
            <button
              key={s.id}
              aria-pressed={section === s.id}
              className={section === s.id ? "selected" : ""}
              onClick={() => setSection(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
      </div>
      {section === "upload" ? (
        <UploadPanel />
      ) : query.isPending ? (
        <p role="status">Loading insights…</p>
      ) : query.error ? (
        <p role="alert">{query.error.message}</p>
      ) : !query.data.configured && !query.data.channels.length ? (
        <section className="panel">
          <Empty
            icon={<ChartNoAxesCombined />}
            title="Add a YouTube API key to start"
            description="Set YOUTUBE_API_KEY in .env (a Google Cloud key with the YouTube Data API v3 enabled), then restart Clipvero. It reads public channel data only."
          />
        </section>
      ) : section === "channel" ? (
        own ? (
          <ChannelPanel channel={own} onOpen={open} />
        ) : (
          <LinkChannel role="own" />
        )
      ) : section === "video" ? (
        <VideoPanel
          videos={own?.videos ?? []}
          videoId={videoId}
          onSelect={setVideoId}
        />
      ) : (
        <>
          <LinkChannel role="competitor" />
          {competitors.map((c) => (
            <ChannelPanel key={c.id} channel={c} onOpen={open} />
          ))}
        </>
      )}
    </>
  );
}

function LinkChannel({ role }: { role: "own" | "competitor" }) {
  const client = useQueryClient(),
    { act, busy } = useAction();
  const [value, setValue] = useState("");
  return (
    <section className="panel settings-panel">
      <div className="panel-heading">
        <div>
          <h2>{role === "own" ? "Link your channel" : "Track a channel"}</h2>
          <p className="muted">
            {role === "own"
              ? "Enter your handle or channel link. Clipvero reads your latest 100 public uploads."
              : "Add channels in your niche to see which of their uploads beat their own normal."}
          </p>
        </div>
      </div>
      <form
        className="form-grid"
        onSubmit={async (e) => {
          e.preventDefault();
          const ok = await act(
            () => api("insights/channels", "POST", { channel: value, role }),
            role === "own" ? "Channel linked." : "Channel added.",
          );
          if (ok) {
            setValue("");
            await client.invalidateQueries({ queryKey: ["insights"] });
          }
        }}
      >
        <label>
          Channel
          <input
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="@yourchannel"
            required
            maxLength={200}
          />
        </label>
        <div>
          <Button type="submit" disabled={busy || !value.trim()}>
            {role === "own" ? "Link channel" : "Add channel"}
          </Button>
        </div>
      </form>
    </section>
  );
}

function ChannelPanel({
  channel,
  onOpen,
}: {
  channel: Channel;
  onOpen: (id: string) => void;
}) {
  const client = useQueryClient(),
    { act, busy } = useAction();
  const refresh = () =>
    act(async () => {
      await api(`insights/channels/${channel.id}/refresh`, "POST", {});
      await client.invalidateQueries({ queryKey: ["insights"] });
    }, "Refreshed from YouTube.");
  const remove = () =>
    act(async () => {
      await api(`insights/channels/${channel.id}`, "DELETE");
      await client.invalidateQueries({ queryKey: ["insights"] });
    }, "Channel removed.");
  const videos =
    channel.role === "competitor"
      ? [...channel.videos].sort((a, b) => (b.outlier ?? 0) - (a.outlier ?? 0))
      : channel.videos;
  return (
    <section className="panel">
      <div className="panel-heading">
        <div>
          <h2>
            {channel.title}{" "}
            <span className="muted">{channel.handle ?? ""}</span>
          </h2>
          <p className="muted">
            {n(channel.subscribers)} subscribers · {channel.videos.length}{" "}
            uploads read · measured {when(channel.refreshedAt)} · source:
            YouTube Data API (public counts)
          </p>
        </div>
        <div className="row-between" style={{ gap: 8 }}>
          <Button variant="secondary" disabled={busy} onClick={refresh}>
            <RefreshCw size={15} /> Refresh
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={remove}
            aria-label={`Remove ${channel.title}`}
          >
            <Trash2 size={15} />
          </Button>
        </div>
      </div>
      <p className="notice insight-body">
        Outlier = views per day against this channel&apos;s median upload of a
        similar age (1.0× is typical). Each refresh stores a view snapshot; the
        forecast needs at least two.
      </p>
      <div style={{ overflowX: "auto" }}>
        <table>
          <thead>
            <tr>
              <th>Video</th>
              <th>Published</th>
              <th>Views</th>
              <th>Outlier</th>
              {channel.role === "own" && <th>Checklist</th>}
            </tr>
          </thead>
          <tbody>
            {videos.slice(0, 50).map((v) => (
              <tr key={v.id}>
                <td>
                  {channel.role === "own" ? (
                    <button
                      className="link-button"
                      onClick={() => onOpen(v.id)}
                    >
                      {v.title}
                    </button>
                  ) : (
                    <a
                      href={`https://www.youtube.com/watch?v=${v.id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {v.title}
                    </a>
                  )}
                  {v.short && <span className="muted"> · Short</span>}
                </td>
                <td>{new Date(v.publishedAt).toLocaleDateString()}</td>
                <td>{n(v.views)}</td>
                <td>{v.outlier == null ? "—" : `${v.outlier.toFixed(1)}×`}</td>
                {channel.role === "own" && <td>{v.seoScore ?? "—"}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function VideoPanel({
  videos,
  videoId,
  onSelect,
}: {
  videos: Video[];
  videoId: string | null;
  onSelect: (id: string) => void;
}) {
  const [keyword, setKeyword] = useState("");
  const [applied, setApplied] = useState("");
  const [ideas, setIdeas] = useState<Suggestions | null>(null);
  const { act, busy } = useAction();
  const id = videoId ?? videos[0]?.id ?? null;
  const detail = useQuery({
    queryKey: ["insight-video", id, applied],
    enabled: !!id,
    queryFn: () =>
      api<Detail>(
        `insights/videos/${id}${applied ? `?keyword=${encodeURIComponent(applied)}` : ""}`,
      ),
  });
  if (!videos.length)
    return (
      <section className="panel">
        <Empty
          title="Link your channel first"
          description="Scores and forecasts are built from your own uploads."
        />
      </section>
    );
  return (
    <>
      <section className="panel settings-panel">
        <form
          className="form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            setApplied(keyword.trim());
            setIdeas(null);
          }}
        >
          <label>
            Video
            <select
              value={id ?? ""}
              onChange={(e) => {
                onSelect(e.target.value);
                setIdeas(null);
              }}
            >
              {videos.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Target search phrase <small>optional</small>
            <input
              value={keyword}
              maxLength={100}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="binary search"
            />
          </label>
          <div>
            <Button type="submit" variant="secondary">
              Score
            </Button>
          </div>
        </form>
      </section>
      {detail.isPending ? (
        <p role="status">Loading video…</p>
      ) : detail.error ? (
        <p role="alert">{detail.error.message}</p>
      ) : (
        <div className="overview-lower">
          <section className="panel">
            <div className="panel-heading">
              <h2>Title &amp; description: {detail.data.metadata.score}/100</h2>
            </div>
            <div className="insight-body">
              <p className="muted">
                Clipvero&apos;s own checklist, not YouTube&apos;s ranking.
              </p>
              <ul
                className="check-list"
                style={{ listStyle: "none", padding: 0 }}
              >
                {detail.data.metadata.checks.map((c) => (
                  <li
                    key={c.id}
                    style={{ display: "flex", gap: 8, margin: "8px 0" }}
                  >
                    {c.passed ? (
                      <Check size={16} aria-label="passed" />
                    ) : (
                      <X size={16} aria-label="failed" />
                    )}
                    <span>
                      <strong>{c.label}</strong>{" "}
                      <span className="muted">{c.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
              <Button
                disabled={busy}
                onClick={async () => {
                  const r = await act(() =>
                    api<Suggestions>(`insights/videos/${id}/suggest`, "POST", {
                      keyword: applied || undefined,
                    }),
                  );
                  if (r) setIdeas(r);
                }}
              >
                <Sparkles size={15} /> Suggest improvements
              </Button>
              {ideas && (
                <div style={{ marginTop: 16 }}>
                  <p className="muted">
                    Written by {ideas.provider}, re-scored with the same
                    checklist. Nothing is changed on YouTube.
                  </p>
                  <h3>Titles</h3>
                  <ul>
                    {ideas.titles.map((t) => (
                      <li key={t.title}>
                        {t.title} <span className="muted">({t.score})</span>
                      </li>
                    ))}
                  </ul>
                  <h3>Description opening ({ideas.descriptionScore})</h3>
                  <p>{ideas.descriptionOpening}</p>
                  {!!ideas.thumbnailText.length && (
                    <>
                      <h3>Thumbnail text</h3>
                      <p>{ideas.thumbnailText.join(" · ")}</p>
                    </>
                  )}
                </div>
              )}
            </div>
          </section>
          <section className="panel">
            <div className="panel-heading">
              <h2>Performance tracker</h2>
            </div>
            <Forecast detail={detail.data} />
          </section>
        </div>
      )}
    </>
  );
}

function Forecast({ detail }: { detail: Detail }) {
  const track = detail.track;
  if (!track)
    return (
      <Empty
        icon={<ChartNoAxesCombined />}
        title="Needs a measurement"
        description="Refresh the channel to store a view snapshot. Refreshing every few hours in the first days gives the filter the most to work with."
      />
    );
  const label = (h: number) =>
    h < 48 ? `${h} hours` : `${Math.round(h / 24)} days`;
  return (
    <div className="insight-body">
      <p className="muted">
        A Kalman filter smooths views per hour from {detail.snapshots.length}{" "}
        measured snapshot{detail.snapshots.length === 1 ? "" : "s"}
        {detail.priorFromChannel
          ? ", seeded by your channel's typical pace"
          : ""}
        . Forecasts are estimates with 80% ranges, not promises.
      </p>
      <div className="stats-grid insight-stats">
        <div className="stat-card">
          <span>Views now</span>
          <strong>{n(track.currentViews)}</strong>
        </div>
        <div className="stat-card">
          <span>
            {track.forecasts.length
              ? "Estimated views/hour"
              : "Average views/hour"}
          </span>
          <strong>{n(Math.round(track.currentVph))}</strong>
        </div>
        <div className="stat-card">
          <span>Momentum</span>
          <strong>{track.momentum}</strong>
        </div>
      </div>
      <Sparkline track={track} />
      {!track.forecasts.length && (
        <p className="notice">
          One snapshot only gives the average pace since publishing. Refresh
          again later (or run the poller) to get a trend and a forecast.
        </p>
      )}
      {!!track.forecasts.length && (
        <table>
          <thead>
            <tr>
              <th>In</th>
              <th>Expected total</th>
              <th>80% range</th>
            </tr>
          </thead>
          <tbody>
            {track.forecasts.map((f) => (
              <tr key={f.horizonHours}>
                <td>{label(f.horizonHours)}</td>
                <td>{n(f.expectedViews)}</td>
                <td>
                  {n(f.low)} – {n(f.high)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

/** Observed vs filtered views/hour on a log scale. Measured data only. */
function Sparkline({ track }: { track: Track }) {
  const pts = track.points;
  if (pts.length < 2) return null;
  const w = 480,
    h = 120,
    maxH = pts[pts.length - 1].hours || 1;
  const ys = pts.flatMap((p) => [Math.log1p(p.observedVph), p.level]);
  const lo = Math.min(...ys),
    hi = Math.max(...ys) || 1;
  const x = (v: number) => (v / maxH) * (w - 8) + 4;
  const y = (v: number) => h - 4 - ((v - lo) / (hi - lo || 1)) * (h - 8);
  const line = pts
    .map((p, i) => `${i ? "L" : "M"}${x(p.hours)},${y(p.level)}`)
    .join(" ");
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      role="img"
      aria-label="Views per hour over time: dots are measured, the line is the filtered estimate"
      style={{ width: "100%", height: "auto", margin: "12px 0" }}
    >
      <path d={line} fill="none" stroke="currentColor" strokeWidth={2} />
      {pts.map((p) => (
        <circle
          key={p.hours}
          cx={x(p.hours)}
          cy={y(Math.log1p(p.observedVph))}
          r={3}
          fill="currentColor"
          opacity={0.5}
        />
      ))}
    </svg>
  );
}

type UploadStatus = {
  configured: boolean;
  connection: { channelId: string; title: string } | null;
  uploadDir: string;
  files: { name: string; bytes: number; modifiedAt: number }[];
  renders: { projectId: string; title: string; description: string }[];
  thumbnails: { id: string; name: string }[];
  uploads: YouTubeUpload[];
};
const mb = (b: number) => `${(b / 1024 / 1024).toFixed(b > 1e9 ? 0 : 1)} MB`;

export function UploadPanel() {
  const client = useQueryClient(),
    { act, busy } = useAction();
  const status = useQuery({
    queryKey: ["youtube-upload"],
    queryFn: () => api<UploadStatus>("youtube/status"),
    refetchInterval: (q) =>
      q.state.data?.uploads.some((u) =>
        ["queued", "uploading"].includes(u.state),
      )
        ? 3000
        : false,
  });
  const [source, setSource] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [category, setCategory] = useState("28");
  const [privacy, setPrivacy] = useState<"private" | "unlisted" | "public">(
    "private",
  );
  const [schedule, setSchedule] = useState("");
  const [kids, setKids] = useState("");
  const [thumbnail, setThumbnail] = useState("");
  const [consent, setConsent] = useState(false);
  const [topic, setTopic] = useState("");
  const [notes, setNotes] = useState("");
  const [titleIdeas, setTitleIdeas] = useState<string[]>([]);
  const refresh = () =>
    client.invalidateQueries({ queryKey: ["youtube-upload"] });
  if (status.isPending) return <p role="status">Loading YouTube uploads…</p>;
  if (status.error) return <p role="alert">{status.error.message}</p>;
  const data = status.data;
  const tagList = tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  return (
    <>
      <section className="panel settings-panel">
        <div className="panel-heading">
          <div>
            <h2>YouTube channel</h2>
            <p className="muted">
              {data.connection
                ? `Uploading to ${data.connection.title}.`
                : data.configured
                  ? "Sign in with the Google account that owns your channel."
                  : "Add YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET to .env to enable uploads. The README lists the Google Cloud steps."}
            </p>
          </div>
          {data.connection ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api("youtube/connection", "DELETE");
                  await refresh();
                }, "YouTube disconnected.")
              }
            >
              Disconnect
            </Button>
          ) : (
            <Button
              disabled={busy || !data.configured}
              onClick={() =>
                void act(async () => {
                  const r = await api<{ url: string }>(
                    "youtube/connect",
                    "POST",
                  );
                  window.location.assign(r.url);
                })
              }
            >
              Connect YouTube
            </Button>
          )}
        </div>
        <p className="notice insight-body">
          Until your Google Cloud project passes YouTube&apos;s API audit,
          YouTube locks every video uploaded through the API to private. You can
          make it public yourself in YouTube Studio.
        </p>
      </section>
      {data.connection && (
        <section className="panel settings-panel">
          <div className="panel-heading">
            <h2>New upload</h2>
          </div>
          <form
            className="insight-body"
            onSubmit={async (e) => {
              e.preventDefault();
              const [kind, value] = source.split(":", 2);
              const ok = await act(
                () =>
                  api("youtube/uploads", "POST", {
                    source:
                      kind === "render"
                        ? { kind, projectId: value }
                        : { kind: "file", name: value },
                    title,
                    description,
                    tags: tagList,
                    categoryId: category,
                    privacy,
                    publishAt: schedule ? new Date(schedule).getTime() : null,
                    madeForKids: kids === "yes",
                    thumbnailAssetId: thumbnail || null,
                    consent: true,
                  }),
                "Queued. The publisher uploads it in the background.",
              );
              if (ok) {
                setConsent(false);
                await refresh();
              }
            }}
          >
            <div className="form-grid">
              <label>
                Video
                <select
                  value={source}
                  required
                  onChange={(e) => {
                    setSource(e.target.value);
                    const render = data.renders.find(
                      (r) => `render:${r.projectId}` === e.target.value,
                    );
                    if (render && !title) setTitle(render.title.slice(0, 100));
                    if (render && !description)
                      setDescription(render.description);
                  }}
                >
                  <option value="">Choose a video…</option>
                  {!!data.files.length && (
                    <optgroup label="Upload folder">
                      {data.files.map((f) => (
                        <option key={f.name} value={`file:${f.name}`}>
                          {f.name} ({mb(f.bytes)})
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {!!data.renders.length && (
                    <optgroup label="Approved Clipvero renders">
                      {data.renders.map((r) => (
                        <option
                          key={r.projectId}
                          value={`render:${r.projectId}`}
                        >
                          {r.title}
                        </option>
                      ))}
                    </optgroup>
                  )}
                </select>
                <small>
                  Put finished videos in {data.uploadDir} to see them here.
                </small>
              </label>
              <label>
                Thumbnail{" "}
                <small>optional, PNG or JPEG from Asset Library</small>
                <select
                  value={thumbnail}
                  onChange={(e) => setThumbnail(e.target.value)}
                >
                  <option value="">YouTube picks a frame</option>
                  {data.thumbnails.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <fieldset style={{ border: 0, padding: 0, margin: "12px 0" }}>
              <legend className="muted">
                Draft in your style (uses your linked channel&apos;s best
                videos)
              </legend>
              <div className="form-grid">
                <label>
                  What&apos;s the video about?
                  <input
                    value={topic}
                    maxLength={300}
                    onChange={(e) => setTopic(e.target.value)}
                    placeholder="Dot product in Luau, with a Roblox example"
                  />
                </label>
                <label>
                  Notes <small>optional: links, timestamps, your game</small>
                  <input
                    value={notes}
                    maxLength={2000}
                    onChange={(e) => setNotes(e.target.value)}
                  />
                </label>
              </div>
              <Button
                type="button"
                variant="secondary"
                disabled={busy || topic.trim().length < 3}
                onClick={async () => {
                  const r = await act(() =>
                    api<{
                      titles: string[];
                      description: string;
                      tags: string[];
                    }>("youtube/draft", "POST", { topic, notes }),
                  );
                  if (r) {
                    setTitleIdeas(r.titles);
                    setTitle(r.titles[0] ?? title);
                    setDescription(r.description);
                    setTags(r.tags.join(", "));
                  }
                }}
              >
                <Sparkles size={15} /> Draft title and description
              </Button>
            </fieldset>
            <label>
              Title <small>{title.length}/100</small>
              <input
                value={title}
                required
                maxLength={100}
                onChange={(e) => setTitle(e.target.value)}
                list="title-ideas"
              />
              <datalist id="title-ideas">
                {titleIdeas.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
            <label>
              Description
              <textarea
                value={description}
                rows={8}
                maxLength={5000}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label>
              Tags <small>comma separated</small>
              <input value={tags} onChange={(e) => setTags(e.target.value)} />
            </label>
            <div className="form-grid">
              <label>
                Category
                <select
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Visibility
                <select
                  value={schedule ? "private" : privacy}
                  disabled={!!schedule}
                  onChange={(e) => setPrivacy(e.target.value as typeof privacy)}
                >
                  <option value="private">Private</option>
                  <option value="unlisted">Unlisted</option>
                  <option value="public">Public</option>
                </select>
              </label>
              <label>
                Schedule <small>optional, your local time</small>
                <input
                  type="datetime-local"
                  value={schedule}
                  onChange={(e) => setSchedule(e.target.value)}
                />
              </label>
              <label>
                Made for kids?
                <select
                  value={kids}
                  required
                  onChange={(e) => setKids(e.target.value)}
                >
                  <option value="">Choose…</option>
                  <option value="no">No, it&apos;s not made for kids</option>
                  <option value="yes">Yes, it&apos;s made for kids</option>
                </select>
              </label>
            </div>
            {schedule && (
              <p className="muted">
                Scheduled videos upload as private and YouTube publishes them at
                that time.
              </p>
            )}
            <label className="check-row">
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                required
              />
              Upload this video to {data.connection.title} with these details.
            </label>
            <Button type="submit" disabled={busy || !consent}>
              Queue upload
            </Button>
          </form>
        </section>
      )}
      {!!data.uploads.length && (
        <section className="panel">
          <div className="panel-heading">
            <h2>Uploads</h2>
          </div>
          <div style={{ overflowX: "auto" }}>
            <table>
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Status</th>
                  <th>Details</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.uploads.map((u) => (
                  <tr key={u.id}>
                    <td>
                      {u.title}
                      <br />
                      <small className="muted">
                        {u.sourceName} · {mb(u.bytes)}
                      </small>
                    </td>
                    <td>
                      {u.state === "uploading" && u.progress != null
                        ? `Uploading ${Math.round(u.progress * 100)}%`
                        : u.state === "done"
                          ? u.publishAt
                            ? `Scheduled ${new Date(u.publishAt).toLocaleString()}`
                            : `Uploaded (${u.privacy})`
                          : u.state === "uncertain"
                            ? "Check YouTube Studio"
                            : u.state[0].toUpperCase() + u.state.slice(1)}
                    </td>
                    <td>
                      {u.videoId && (
                        <a
                          href={`https://studio.youtube.com/video/${u.videoId}/edit`}
                          target="_blank"
                          rel="noreferrer"
                        >
                          Open in YouTube Studio
                        </a>
                      )}
                      {u.error && <p className="muted">{u.error}</p>}
                      {u.note && <p className="muted">{u.note}</p>}
                    </td>
                    <td>
                      {(u.state === "failed" || u.state === "uncertain") && (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() => {
                            if (
                              u.state === "uncertain" &&
                              !window.confirm(
                                "Retry only if the video is NOT in YouTube Studio. Retry now?",
                              )
                            )
                              return;
                            void act(async () => {
                              await api(
                                `youtube/uploads/${u.id}/retry`,
                                "POST",
                                {
                                  confirmedMissing: u.state === "uncertain",
                                },
                              );
                              await refresh();
                            }, "Queued again.");
                          }}
                        >
                          Retry
                        </Button>
                      )}
                      {u.state === "queued" && (
                        <Button
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            void act(async () => {
                              await api(`youtube/uploads/${u.id}`, "DELETE");
                              await refresh();
                            }, "Cancelled.")
                          }
                        >
                          Cancel
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </>
  );
}
