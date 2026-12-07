import type {
  EditPlan,
  Marker,
  StyleId,
} from "@clipvero/video-engine/auto-edit";
import type { MediaMap } from "@clipvero/video-engine/composition";

export type Recording = {
  path: string;
  name: string;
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
  intro: { title: string; subtitle: string; images: string[] } | null;
};

export type RenderEvent =
  | { type: "progress"; progress: number }
  | { type: "done"; output: string; duration: number }
  | { type: "error"; message: string };

/** What the preload script exposes to the window as `window.clipvero`. */
export type DesktopApi = {
  pickRecording(): Promise<Recording | null>;
  pickImages(): Promise<string[]>;
  analyze(request: AnalyzeRequest): Promise<EditPlan>;
  preview(
    path: string,
    images: string[],
  ): Promise<{ source: string; media: MediaMap }>;
  render(plan: EditPlan, path: string, images: string[]): Promise<boolean>;
  onRender(listener: (event: RenderEvent) => void): () => void;
  reveal(path: string): Promise<void>;
};
