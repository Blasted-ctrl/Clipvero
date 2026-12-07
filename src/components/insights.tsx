"use client";
import { useState } from "react";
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
] as const;
const n = (v: number | null | undefined) =>
  v == null ? "—" : new Intl.NumberFormat().format(v);
const when = (v: number | null) =>
  v == null ? "never" : new Date(v).toLocaleString();

export function InsightsPage() {
  const [section, setSection] =
    useState<(typeof sections)[number]["id"]>("channel");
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
      {query.isPending ? (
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
