import type {
  EditPlan,
  Marker,
  Music,
  Overlay,
  Sound,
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
  music?: Music | null;
  sounds?: Sound[];
  overlays?: Overlay[];
  intro: {
    title: string;
    subtitle: string;
    badge: string;
    images: string[];
    video: string | null;
  } | null;
};

export type LibraryKind = "music" | "sound" | "image";

/** A file in the creator's media library, or a built-in sound. */
export type LibraryItem = {
  id: string;
  /** Media key the plan uses to refer to it. */
  key: string;
  name: string;
  kind: LibraryKind;
  /** Default volume when it is added to an edit (0 to 2, 1 = as recorded). */
  volume: number;
  builtin: boolean;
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
  libraryList(): Promise<LibraryItem[]>;
  libraryAdd(kind: LibraryKind): Promise<LibraryItem[]>;
  libraryUpdate(
    id: string,
    change: { name?: string; volume?: number },
  ): Promise<LibraryItem[]>;
  libraryRemove(id: string): Promise<LibraryItem[]>;
};
