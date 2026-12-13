import { Composition, registerRoot } from "remotion";
import { VideoComposition } from "./composition";
import { dimensions, duration, scriptTimeline } from "./model";
import { outputSize, planFrames, type EditPlan } from "./auto-edit/plan";
import { TutorialComposition } from "./auto-edit/tutorial";
const fallback = scriptTimeline("Clipvero", "9:16", 2);
const emptyPlan: EditPlan = {
  version: 1,
  style: "minimal",
  source: { duration: 1, width: 1920, height: 1080 },
  intro: {
    title: "Clipvero",
    subtitle: "",
    badge: "",
    video: null,
    images: [],
    seconds: 2,
  },
  clips: [],
  sfx: false,
  music: null,
  sounds: [],
  overlays: [],
  switches: [],
  note: null,
};
function Root() {
  return (
    <>
      <Composition
        id="Clipvero"
        component={VideoComposition}
        durationInFrames={60}
        fps={30}
        width={720}
        height={1280}
        defaultProps={{ timeline: fallback, media: {} }}
        calculateMetadata={({ props }) => ({
          ...dimensions(props.timeline.aspect),
          durationInFrames: duration(props.timeline),
        })}
      />
      <Composition
        id="TutorialEdit"
        component={TutorialComposition}
        durationInFrames={60}
        fps={30}
        width={1920}
        height={1080}
        defaultProps={{ plan: emptyPlan, source: "", media: {} }}
        calculateMetadata={({ props }) => ({
          ...outputSize(props.plan),
          durationInFrames: Math.max(1, planFrames(props.plan)),
        })}
      />
    </>
  );
}
registerRoot(Root);
