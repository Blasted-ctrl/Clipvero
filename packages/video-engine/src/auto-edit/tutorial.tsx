import {
  AbsoluteFill,
  Audio,
  Easing,
  Img,
  interpolate,
  OffthreadVideo,
  Sequence,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { MediaMap } from "../composition";
import { sfxId, type SfxName } from "../sfx";
import { DotProductScene } from "./dot-product";
import {
  clipFrames,
  FPS,
  introFrames,
  type Box,
  type Clip,
  type EditPlan,
  type Intro,
} from "./plan";

export type TutorialProps = {
  plan: EditPlan;
  /** URL of the raw recording. */
  source: string;
  /** Sound effects and intro screenshots, keyed like the main composition. */
  media: MediaMap;
};

const FULL: Box = { x: 0, y: 0, w: 1, h: 1 };
const ZOOM_FRAMES = 14;
const FADE_FRAMES = 8;
const sans = "Arial, sans-serif";

type Placed = { clip: Clip; from: number; frames: number; prevZoom: Box };

/** Lays the clips end to end after the intro, in output frames. */
export function placeClips(plan: EditPlan): Placed[] {
  let at = introFrames(plan.intro);
  let prevZoom = FULL;
  return plan.clips.map((clip) => {
    const placed = { clip, from: at, frames: clipFrames(clip), prevZoom };
    at += placed.frames;
    prevZoom =
      clip.visual.type === "screen" ? (clip.visual.zoom ?? FULL) : FULL;
    return placed;
  });
}

/** Sound cues: a whoosh into and out of each animation, a soft pop on zoom-ins. */
export function tutorialCues(plan: EditPlan) {
  if (!plan.sfx)
    return [] as { frame: number; sound: SfxName; volume: number }[];
  const cues: { frame: number; sound: SfxName; volume: number }[] = [];
  if (plan.intro) cues.push({ frame: 0, sound: "riser", volume: 0.35 });
  const placed = placeClips(plan);
  placed.forEach((p, i) => {
    const before = placed[i - 1]?.clip.visual.type;
    if (p.clip.visual.type === "animation" && before !== "animation")
      cues.push({
        frame: Math.max(0, p.from - 4),
        sound: "whoosh",
        volume: 0.4,
      });
    if (p.clip.visual.type === "screen" && before === "animation")
      cues.push({
        frame: Math.max(0, p.from - 4),
        sound: "swish",
        volume: 0.35,
      });
    if (
      p.clip.visual.type === "screen" &&
      p.clip.visual.zoom &&
      p.prevZoom === FULL
    )
      cues.push({ frame: p.from, sound: "pop", volume: 0.2 });
  });
  return cues;
}

function lerpBox(a: Box, b: Box, t: number): Box {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    w: a.w + (b.w - a.w) * t,
    h: a.h + (b.h - a.h) * t,
  };
}

function ScreenClip({
  clip,
  source,
  prevZoom,
}: {
  clip: Clip;
  source: string;
  prevZoom: Box;
}) {
  const frame = useCurrentFrame();
  const target =
    clip.visual.type === "screen" ? (clip.visual.zoom ?? FULL) : FULL;
  const t = interpolate(frame, [0, ZOOM_FRAMES], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.inOut(Easing.cubic),
  });
  const box = lerpBox(prevZoom, target, t);
  const scale = 1 / box.w;
  return (
    <AbsoluteFill style={{ overflow: "hidden", background: "black" }}>
      <AbsoluteFill
        style={{
          transformOrigin: "0 0",
          transform: `scale(${scale}) translate(${-box.x * 100}%, ${-box.y * 100}%)`,
        }}
      >
        <OffthreadVideo
          src={source}
          trimBefore={Math.round(clip.from * FPS)}
          playbackRate={clip.speed}
          muted={clip.speed > 1.01}
          style={{ width: "100%", height: "100%", objectFit: "contain" }}
        />
      </AbsoluteFill>
      {clip.speed > 1.01 ? (
        <div
          style={{
            position: "absolute",
            right: 40,
            top: 36,
            padding: "8px 18px",
            borderRadius: 999,
            background: "rgba(10,14,20,0.75)",
            color: "#e8edf3",
            fontFamily: sans,
            fontSize: 30,
            fontWeight: 700,
          }}
        >
          {clip.speed}×
        </div>
      ) : null}
    </AbsoluteFill>
  );
}

function NoteCard({
  title,
  description,
}: {
  title: string;
  description: string;
}) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 16 } });
  const line = interpolate(frame, [6, 26], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  return (
    <AbsoluteFill
      style={{
        background: "#0f141b",
        justifyContent: "center",
        padding: "0 12%",
        fontFamily: sans,
      }}
    >
      <div
        style={{
          color: "#e8edf3",
          fontSize: 92,
          fontWeight: 700,
          transform: `translateY(${(1 - enter) * 40}px)`,
          opacity: enter,
        }}
      >
        {title}
      </div>
      <div
        style={{
          height: 8,
          width: `${line * 40}%`,
          background: "#4aa8ff",
          borderRadius: 4,
          margin: "28px 0",
        }}
      />
      {description && description !== title ? (
        <div
          style={{
            color: "#a9b4c4",
            fontSize: 48,
            lineHeight: 1.35,
            opacity: line,
          }}
        >
          {description}
        </div>
      ) : null}
    </AbsoluteFill>
  );
}

function AnimationClip({
  clip,
  source,
  frames,
}: {
  clip: Clip;
  source: string;
  frames: number;
}) {
  const frame = useCurrentFrame();
  if (clip.visual.type !== "animation") return null;
  const opacity = interpolate(
    frame,
    [0, FADE_FRAMES, frames - FADE_FRAMES, frames],
    [0, 1, 1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const { concept, title, description } = clip.visual;
  return (
    <AbsoluteFill style={{ background: "black" }}>
      {/* The creator keeps talking; only the picture is replaced. */}
      <Audio
        src={source}
        trimBefore={Math.round(clip.from * FPS)}
        trimAfter={Math.round(clip.to * FPS)}
      />
      <AbsoluteFill style={{ opacity }}>
        {concept === "dot-product" ? (
          <DotProductScene title={title || "Dot product"} />
        ) : (
          <NoteCard title={title} description={description} />
        )}
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

function IntroCard({ intro, media }: { intro: Intro; media: MediaMap }) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 14 } });
  const images = intro.images.filter((key) => media[key]);
  const per = images.length ? durationInFrames / images.length : 0;
  const index = images.length
    ? Math.min(images.length - 1, Math.floor(frame / per))
    : -1;
  const local = frame - index * per;
  const out = interpolate(
    frame,
    [durationInFrames - FADE_FRAMES, durationInFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  return (
    <AbsoluteFill style={{ background: "#0f141b", opacity: out }}>
      {index >= 0 ? (
        <AbsoluteFill
          style={{
            transform: `scale(${1.05 + (local / per) * 0.08})`,
            opacity: interpolate(local, [0, 8], [0, 1], {
              extrapolateRight: "clamp",
            }),
          }}
        >
          <Img
            src={media[images[index]].src}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        </AbsoluteFill>
      ) : null}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(0deg, rgba(10,14,20,0.9) 0%, rgba(10,14,20,0.2) 60%)",
          justifyContent: "flex-end",
          padding: "0 6% 7%",
          fontFamily: sans,
        }}
      >
        <div
          style={{
            color: "white",
            fontSize: 110,
            fontWeight: 800,
            transform: `translateY(${(1 - enter) * 60}px)`,
            opacity: enter,
          }}
        >
          {intro.title}
        </div>
        {intro.subtitle ? (
          <div
            style={{
              color: "#cfd8e3",
              fontSize: 46,
              marginTop: 12,
              opacity: enter,
            }}
          >
            {intro.subtitle}
          </div>
        ) : null}
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

export function TutorialComposition({ plan, source, media }: TutorialProps) {
  const placed = placeClips(plan);
  return (
    <AbsoluteFill style={{ background: "black" }}>
      {plan.intro ? (
        <Sequence durationInFrames={introFrames(plan.intro)}>
          <IntroCard intro={plan.intro} media={media} />
        </Sequence>
      ) : null}
      {placed.map(({ clip, from, frames, prevZoom }, i) => (
        <Sequence key={i} from={from} durationInFrames={frames}>
          {clip.visual.type === "screen" ? (
            <ScreenClip clip={clip} source={source} prevZoom={prevZoom} />
          ) : (
            <AnimationClip clip={clip} source={source} frames={frames} />
          )}
        </Sequence>
      ))}
      {tutorialCues(plan).map((cue, i) => {
        const file = media[sfxId(cue.sound)];
        return file ? (
          <Sequence key={`sfx-${i}`} from={cue.frame} durationInFrames={36}>
            <Audio src={file.src} volume={cue.volume} />
          </Sequence>
        ) : null;
      })}
    </AbsoluteFill>
  );
}
