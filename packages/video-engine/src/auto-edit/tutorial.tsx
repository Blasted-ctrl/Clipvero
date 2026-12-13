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
import { logicConceptIds, type LogicConceptId } from "./concepts";
import { DotProductScene } from "./dot-product";
import { LogicScene, ReferenceLayout } from "./logic";
import { OverlayCard } from "./overlay";
import {
  clipFrames,
  FPS,
  introFrames,
  outputFrameAt,
  outputSpan,
  planFrames,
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
  const u = useVideoConfig().height / 1080;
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
            right: 40 * u,
            top: 36 * u,
            padding: `${8 * u}px ${18 * u}px`,
            borderRadius: 999,
            background: "rgba(10,14,20,0.75)",
            color: "#e8edf3",
            fontFamily: sans,
            fontSize: 30 * u,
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
  const { fps, height } = useVideoConfig();
  const u = height / 1080;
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
          fontSize: 92 * u,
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
            fontSize: 48 * u,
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

const isLogic = (concept: string): concept is LogicConceptId =>
  (logicConceptIds as readonly string[]).includes(concept);

function AnimationClip({
  clip,
  source,
  frames,
  media,
}: {
  clip: Clip;
  source: string;
  frames: number;
  media: MediaMap;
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
  const image = clip.visual.image ? media[clip.visual.image]?.src : undefined;
  // Same clip, same seed: preview and render match, neighbours differ.
  const seed = Math.round(clip.from * 10);
  const scene = isLogic(concept) ? (
    <LogicScene concept={concept} seed={seed} />
  ) : concept === "dot-product" ? (
    <DotProductScene title={title || "Dot product"} />
  ) : (
    <NoteCard title={title} description={description} />
  );
  return (
    <AbsoluteFill style={{ background: "black" }}>
      {/* The creator keeps talking; only the picture is replaced. */}
      <Audio
        src={source}
        trimBefore={Math.round(clip.from * FPS)}
        trimAfter={Math.round(clip.to * FPS)}
      />
      <AbsoluteFill style={{ opacity }}>
        {image ? (
          <ReferenceLayout image={image}>{scene}</ReferenceLayout>
        ) : (
          scene
        )}
      </AbsoluteFill>
    </AbsoluteFill>
  );
}

/**
 * The game promo that opens each video. With a gameplay clip: the clip plays
 * full-bleed with its sound turned low, the screenshot slides in as a framed
 * card, and the message sits bottom-left. Without one: the screenshots play
 * full-bleed as a slow slideshow under the message.
 */
function IntroCard({ intro, media }: { intro: Intro; media: MediaMap }) {
  const frame = useCurrentFrame();
  const { fps, durationInFrames, height } = useVideoConfig();
  const u = height / 1080; // sizes below are designed at 1080 lines
  const enter = spring({ frame, fps, config: { damping: 14 } });
  const video = intro.video && media[intro.video] ? media[intro.video] : null;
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
  const card = spring({ frame: frame - 6, fps, config: { damping: 15 } });
  return (
    <AbsoluteFill style={{ background: "#0f141b", opacity: out }}>
      {video ? (
        <AbsoluteFill>
          <OffthreadVideo
            src={video.src}
            volume={0.3}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        </AbsoluteFill>
      ) : index >= 0 ? (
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
      {video && index >= 0 ? (
        <div
          style={{
            position: "absolute",
            right: "6%",
            top: "12%",
            width: "38%",
            aspectRatio: "16 / 9",
            borderRadius: 18 * u,
            overflow: "hidden",
            border: `${6 * u}px solid white`,
            boxShadow: `0 ${20 * u}px ${60 * u}px rgba(0,0,0,0.45)`,
            transform: `translateX(${(1 - card) * 120}%) rotate(${2 * card}deg)`,
          }}
        >
          <Img
            src={media[images[index]].src}
            style={{ width: "100%", height: "100%", objectFit: "cover" }}
          />
        </div>
      ) : null}
      <AbsoluteFill
        style={{
          background:
            "linear-gradient(0deg, rgba(10,14,20,0.92) 0%, rgba(10,14,20,0.35) 45%, rgba(10,14,20,0) 70%)",
          justifyContent: "flex-end",
          padding: "0 6% 7%",
          fontFamily: sans,
        }}
      >
        {intro.badge ? (
          <div
            style={{
              display: "inline-block",
              alignSelf: "flex-start",
              background: "#3ddc84",
              color: "#06121f",
              fontSize: 30 * u,
              fontWeight: 800,
              padding: `${6 * u}px ${16 * u}px`,
              borderRadius: 999,
              marginBottom: 14 * u,
              opacity: enter,
            }}
          >
            {intro.badge}
          </div>
        ) : null}
        <div
          style={{
            color: "white",
            fontSize: 96 * u,
            fontWeight: 800,
            lineHeight: 1.05,
            transform: `translateY(${(1 - enter) * 60 * u}px)`,
            opacity: enter,
          }}
        >
          {intro.title}
        </div>
        {intro.subtitle ? (
          <div
            style={{
              color: "#dfe6ee",
              fontSize: 42 * u,
              lineHeight: 1.3,
              maxWidth: "60%",
              marginTop: 14 * u,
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
            <AnimationClip
              clip={clip}
              source={source}
              frames={frames}
              media={media}
            />
          )}
        </Sequence>
      ))}
      {plan.overlays.map((overlay, i) => {
        const span = outputSpan(plan, overlay.from, overlay.to);
        return span ? (
          <Sequence
            key={`overlay-${i}`}
            from={span[0]}
            durationInFrames={span[1] - span[0]}
          >
            <OverlayCard
              overlay={overlay}
              media={media}
              frames={span[1] - span[0]}
            />
          </Sequence>
        ) : null;
      })}
      {plan.music && media[plan.music.key] ? (
        <Sequence
          from={introFrames(plan.intro)}
          durationInFrames={Math.max(
            1,
            planFrames(plan) - introFrames(plan.intro),
          )}
        >
          <Audio
            src={media[plan.music.key].src}
            volume={plan.music.volume}
            loop
          />
        </Sequence>
      ) : null}
      {plan.sounds.map((sound, i) => {
        const at = outputFrameAt(plan, sound.at);
        const file = media[sound.key];
        return at !== null && file ? (
          <Sequence key={`sound-${i}`} from={at} durationInFrames={FPS * 8}>
            <Audio src={file.src} volume={sound.volume} />
          </Sequence>
        ) : null;
      })}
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
