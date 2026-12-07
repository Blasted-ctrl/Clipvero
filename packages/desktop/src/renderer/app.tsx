import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Player, type PlayerRef } from "@remotion/player";
import {
  clipFrames,
  conceptFor,
  FPS,
  introFrames,
  outputSize,
  planFrames,
  sourceTimeAt,
  styleIds,
  styles,
  type Clip,
  type EditPlan,
  type Marker,
  type StyleId,
} from "@clipvero/video-engine/auto-edit";
import { TutorialComposition } from "@clipvero/video-engine/auto-edit/tutorial";
import type { MediaMap } from "@clipvero/video-engine/composition";
import type { DesktopApi, Recording } from "../api";

declare global {
  interface Window {
    clipvero: DesktopApi;
  }
}
const api = window.clipvero;

const clock = (seconds: number) => {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const reasonLabel: Record<Clip["reason"], string> = {
  talking: "Talking",
  work: "Typing",
  "idle-talk": "Idle talk",
  marker: "Your animation",
};

type RenderState =
  | { status: "idle" }
  | { status: "rendering"; progress: number }
  | { status: "done"; output: string }
  | { status: "error"; message: string };

function App() {
  const [recording, setRecording] = useState<Recording | null>(null);
  const [style, setStyle] = useState<StyleId>("light");
  const [target, setTarget] = useState("");
  const [topic, setTopic] = useState("");
  const [introTitle, setIntroTitle] = useState("");
  const [introSubtitle, setIntroSubtitle] = useState("");
  const [introBadge, setIntroBadge] = useState("NEW GAME · FREE TO PLAY");
  const [images, setImages] = useState<string[]>([]);
  const [gameplay, setGameplay] = useState<string | null>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);
  const [plan, setPlan] = useState<EditPlan | null>(null);
  const [preview, setPreview] = useState<{
    source: string;
    media: MediaMap;
  } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<{ at: number; text: string } | null>(
    null,
  );
  const [render, setRender] = useState<RenderState>({ status: "idle" });
  const player = useRef<PlayerRef>(null);

  useEffect(
    () =>
      api.onRender((event) => {
        if (event.type === "progress")
          setRender({ status: "rendering", progress: event.progress });
        if (event.type === "done")
          setRender({ status: "done", output: event.output });
        if (event.type === "error")
          setRender({ status: "error", message: event.message });
      }),
    [],
  );

  async function run<T>(label: string, task: () => Promise<T>) {
    setBusy(label);
    setError("");
    try {
      return await task();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message.replace(
              /^Error invoking remote method '[^']+': (Error: )?/,
              "",
            )
          : String(e),
      );
    } finally {
      setBusy("");
    }
  }

  async function analyze(nextMarkers = markers) {
    if (!recording) return;
    await run(
      "Measuring speech and screen activity… (first run reads the whole recording)",
      async () => {
        const minutes = Number(target);
        const next = await api.analyze({
          path: recording.path,
          style,
          targetSeconds: minutes > 0 ? minutes * 60 : undefined,
          topic: topic.trim() || undefined,
          markers: nextMarkers,
          intro: introTitle.trim()
            ? {
                title: introTitle.trim(),
                subtitle: introSubtitle.trim(),
                badge: introBadge.trim(),
                images,
                video: gameplay,
              }
            : null,
        });
        setPreview(
          await api.preview(recording.path, { images, video: gameplay }),
        );
        setPlan(next);
      },
    );
  }

  function updateClip(index: number, change: (clip: Clip) => Clip | null) {
    if (!plan) return;
    const clips = plan.clips
      .map((c, i) => (i === index ? change(c) : c))
      .filter((c): c is Clip => c !== null);
    setPlan({ ...plan, clips });
  }

  function toggleAnimation(clip: Clip): Clip {
    if (clip.visual.type === "animation")
      return { ...clip, visual: { type: "screen", zoom: null } };
    const title = topic.trim() || "Key idea";
    return {
      ...clip,
      speed: 1,
      visual: {
        type: "animation",
        concept: conceptFor(title),
        title,
        description: "",
      },
    };
  }

  function startAdding() {
    if (!plan || !player.current) return;
    player.current.pause();
    const at = sourceTimeAt(plan, player.current.getCurrentFrame());
    if (at === null)
      return setError("Move past the intro to add an animation.");
    setAdding({ at, text: "" });
  }

  async function confirmAdding() {
    if (!adding?.text.trim()) return;
    const next = [
      ...markers,
      { at: adding.at, description: adding.text.trim() },
    ];
    setMarkers(next);
    setAdding(null);
    await analyze(next);
  }

  const frames = plan ? Math.max(1, planFrames(plan)) : 1;
  const size = plan ? outputSize(plan) : { width: 1920, height: 1080 };
  const starts = useMemo(() => {
    if (!plan) return [];
    let at = introFrames(plan.intro);
    return plan.clips.map((c) => {
      const start = at;
      at += clipFrames(c);
      return start;
    });
  }, [plan]);

  return (
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "340px 1fr",
        height: "100vh",
      }}
    >
      <aside
        style={{
          borderRight: "1px solid var(--line)",
          padding: 20,
          overflowY: "auto",
        }}
      >
        <h1 style={{ fontSize: 18, margin: "0 0 16px" }}>
          Clipvero Auto Editor
        </h1>
        <button
          className={recording ? "" : "primary"}
          style={{ width: "100%" }}
          disabled={Boolean(busy)}
          onClick={() =>
            run("Opening… (several parts are joined first)", async () => {
              const next = await api.pickRecording();
              if (next) {
                setRecording(next);
                setPlan(null);
                setMarkers([]);
              }
            })
          }
        >
          {recording ? "Choose other recordings" : "Choose recording(s)"}
        </button>
        {recording ? (
          <p style={{ color: "var(--muted)", margin: "8px 0 0" }}>
            {recording.name} · {clock(recording.duration)} · {recording.width}×
            {recording.height}
            {recording.hasAudio ? "" : " · no audio track"}
          </p>
        ) : null}
        {recording && recording.parts.length > 1 ? (
          <ol
            style={{
              color: "var(--muted)",
              fontSize: 12,
              margin: "4px 0 0",
              paddingLeft: 18,
            }}
          >
            {recording.parts.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ol>
        ) : null}

        <label>Editing style</label>
        <div role="radiogroup" style={{ display: "grid", gap: 8 }}>
          {styleIds.map((id) => (
            <button
              key={id}
              role="radio"
              aria-checked={style === id}
              onClick={() => setStyle(id)}
              style={{
                textAlign: "left",
                borderColor: style === id ? "var(--accent)" : undefined,
              }}
            >
              <strong>{styles[id].label}</strong>
              <div style={{ color: "var(--muted)", fontSize: 12 }}>
                {styles[id].description}
              </div>
            </button>
          ))}
        </div>

        <label htmlFor="topic">What does this video teach?</label>
        <input
          id="topic"
          placeholder="Dot product"
          value={topic}
          onChange={(e) => setTopic(e.target.value)}
        />
        <label htmlFor="target">Target length in minutes (optional)</label>
        <input
          id="target"
          inputMode="decimal"
          placeholder="2"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />

        <label htmlFor="intro">Intro plug for your game (optional)</label>
        <input
          id="intro"
          placeholder="Game name"
          value={introTitle}
          onChange={(e) => setIntroTitle(e.target.value)}
        />
        <input
          aria-label="Intro tag"
          placeholder="NEW GAME · FREE TO PLAY"
          style={{ marginTop: 6 }}
          value={introBadge}
          onChange={(e) => setIntroBadge(e.target.value)}
        />
        <input
          aria-label="Intro message"
          placeholder="If you enjoy what I do, please try my new game. It's free!"
          style={{ marginTop: 6 }}
          value={introSubtitle}
          onChange={(e) => setIntroSubtitle(e.target.value)}
        />
        <button
          style={{ marginTop: 6, width: "100%" }}
          onClick={async () => setGameplay(await api.pickGameplay())}
        >
          {gameplay ? "Gameplay clip chosen" : "Add gameplay clip"}
        </button>
        <button
          style={{ marginTop: 6, width: "100%" }}
          onClick={async () => setImages(await api.pickImages())}
        >
          {images.length
            ? `${images.length} screenshot(s) chosen`
            : "Add screenshots"}
        </button>

        {markers.length ? (
          <>
            <label>Your animations</label>
            {markers.map((m, i) => (
              <div
                key={i}
                style={{
                  display: "flex",
                  gap: 8,
                  alignItems: "center",
                  marginBottom: 4,
                }}
              >
                <span style={{ flex: 1 }}>
                  {clock(m.at)} · {m.description}
                </span>
                <button
                  aria-label={`Remove animation at ${clock(m.at)}`}
                  onClick={() => setMarkers(markers.filter((_, j) => j !== i))}
                >
                  ✕
                </button>
              </div>
            ))}
          </>
        ) : null}

        <button
          className="primary"
          style={{ width: "100%", marginTop: 20 }}
          disabled={!recording || Boolean(busy)}
          onClick={() => analyze()}
        >
          {plan ? "Re-run auto edit" : "Auto edit"}
        </button>
        {plan ? (
          <p style={{ color: "var(--muted)", fontSize: 12 }}>
            Re-running replaces changes made in the clip list; your animations
            are kept.
          </p>
        ) : null}
      </aside>

      <main style={{ padding: 20, overflowY: "auto" }}>
        {busy ? <p role="status">{busy}</p> : null}
        {error ? (
          <p role="alert" style={{ color: "#ff8a8a" }}>
            {error}
          </p>
        ) : null}
        {!plan && !busy ? (
          <div
            style={{
              color: "var(--muted)",
              marginTop: "20vh",
              textAlign: "center",
            }}
          >
            Choose a screen recording, pick a style, then press Auto edit.
          </div>
        ) : null}
        {plan && preview ? (
          <>
            <div
              style={{
                display: "flex",
                gap: 12,
                alignItems: "center",
                marginBottom: 12,
                flexWrap: "wrap",
              }}
            >
              <strong>
                {clock(plan.source.duration)} → {clock(frames / FPS)}
              </strong>
              <span style={{ color: "var(--muted)" }}>
                {plan.clips.length} clips · {styles[plan.style].label}
              </span>
              <span style={{ flex: 1 }} />
              <button onClick={startAdding}>Add animation here</button>
              <button
                className="primary"
                disabled={render.status === "rendering" || !plan.clips.length}
                onClick={async () => {
                  setError("");
                  try {
                    if (
                      await api.render(plan, recording!.path, {
                        images,
                        video: gameplay,
                      })
                    )
                      setRender({ status: "rendering", progress: 0 });
                  } catch (e) {
                    setError(String(e));
                  }
                }}
              >
                Export MP4
              </button>
            </div>
            {plan.note ? <p style={{ color: "#ffcf70" }}>{plan.note}</p> : null}
            {render.status === "rendering" ? (
              <p role="status">
                Rendering {Math.round(render.progress * 100)}%
              </p>
            ) : null}
            {render.status === "done" ? (
              <p role="status">
                Exported.{" "}
                <button onClick={() => api.reveal(render.output)}>
                  Show in folder
                </button>
              </p>
            ) : null}
            {render.status === "error" ? (
              <p role="alert" style={{ color: "#ff8a8a" }}>
                Render failed: {render.message}
              </p>
            ) : null}
            {adding ? (
              <div
                style={{
                  background: "var(--panel)",
                  padding: 12,
                  borderRadius: 8,
                  marginBottom: 12,
                }}
              >
                <label htmlFor="anim">
                  Animation at {clock(adding.at)} of the recording: what should
                  it show?
                </label>
                <input
                  id="anim"
                  autoFocus
                  placeholder="Dot product: NPC checks if the player is in front"
                  value={adding.text}
                  onChange={(e) =>
                    setAdding({ ...adding, text: e.target.value })
                  }
                  onKeyDown={(e) => e.key === "Enter" && confirmAdding()}
                />
                <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
                  <button className="primary" onClick={confirmAdding}>
                    Add
                  </button>
                  <button onClick={() => setAdding(null)}>Cancel</button>
                </div>
              </div>
            ) : null}
            <Player
              ref={player}
              component={TutorialComposition}
              inputProps={{
                plan,
                source: preview.source,
                media: preview.media,
              }}
              durationInFrames={frames}
              fps={FPS}
              compositionWidth={size.width}
              compositionHeight={size.height}
              controls
              style={{ width: "100%", borderRadius: 8, overflow: "hidden" }}
            />
            <h2 style={{ fontSize: 15, marginTop: 20 }}>Clips</h2>
            <ol style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {plan.clips.map((clip, i) => (
                <li
                  key={`${clip.from}-${i}`}
                  style={{
                    display: "flex",
                    gap: 10,
                    alignItems: "center",
                    padding: "6px 0",
                    borderBottom: "1px solid var(--line)",
                  }}
                >
                  <button
                    aria-label={`Play clip ${i + 1}`}
                    onClick={() => player.current?.seekTo(starts[i])}
                  >
                    {clock(starts[i] / FPS)}
                  </button>
                  <span style={{ width: 120 }}>
                    {clip.visual.type === "animation"
                      ? "Animation"
                      : reasonLabel[clip.reason]}
                    {clip.speed > 1 ? ` ${clip.speed}×` : ""}
                  </span>
                  <span style={{ color: "var(--muted)", flex: 1 }}>
                    source {clock(clip.from)}–{clock(clip.to)}
                    {clip.visual.type === "screen" && clip.visual.zoom
                      ? " · zoomed"
                      : ""}
                    {clip.visual.type === "animation"
                      ? ` · ${clip.visual.title}`
                      : ""}
                  </span>
                  <button onClick={() => updateClip(i, toggleAnimation)}>
                    {clip.visual.type === "animation"
                      ? "Show screen"
                      : "Animate"}
                  </button>
                  <button
                    aria-label={`Cut clip ${i + 1}`}
                    onClick={() => updateClip(i, () => null)}
                  >
                    Cut
                  </button>
                </li>
              ))}
            </ol>
          </>
        ) : null}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
