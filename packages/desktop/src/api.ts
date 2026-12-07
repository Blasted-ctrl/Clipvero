import type {
  EditPlan,
  Marker,
  StyleId,
} from "@clipvero/video-engine/auto-edit";
import type { MediaMap } from "@clipvero/video-engine/composition";

export type Recording = {
  /** The file the editor reads: the recording, or several joined in order. */
  path: string;
  name: string;
  /** File names of the recordings that were joined, in order. */
  parts: string[];
  duration: number;
  width: number;
  height: number;
  hasAudio: boolean;
};

export type AnalyzeRequest = {
  path: string;
  style: StyleId;
  targetSeconds?: number;
  topic?: string;
  markers: Marker[];
  intro: {
    title: string;
    subtitle: string;
    badge: string;
    images: string[];
    video: string | null;
  } | null;
};

/** Files picked for the game promo intro. */
export type IntroMedia = { images: string[]; video: string | null };

export type RenderEvent =
  | { type: "progress"; progress: number }
  | { type: "done"; output: string; duration: number }
  | { type: "error"; message: string };

/** What the preload script exposes to the window as `window.clipvero`. */
export type DesktopApi = {
  pickRecording(): Promise<Recording | null>;
  pickImages(): Promise<string[]>;
  pickGameplay(): Promise<string | null>;
  analyze(request: AnalyzeRequest): Promise<EditPlan>;
  preview(
    path: string,
    intro: IntroMedia,
  ): Promise<{ source: string; media: MediaMap }>;
  render(plan: EditPlan, path: string, intro: IntroMedia): Promise<boolean>;
  onRender(listener: (event: RenderEvent) => void): () => void;
  reveal(path: string): Promise<void>;
};
