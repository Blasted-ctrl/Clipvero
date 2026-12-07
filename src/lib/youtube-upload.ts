import { z } from "zod";

/** YouTube rejects < and > in titles and descriptions. */
const noAngles = (s: string) => !/[<>]/.test(s);

export const youtubeUploadSchema = z
  .object({
    source: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("render"), projectId: z.string().uuid() }),
      z.object({
        kind: z.literal("file"),
        name: z.string().min(1).max(255),
      }),
    ]),
    title: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .refine(noAngles, "Titles can't contain < or >."),
    description: z
      .string()
      .max(5000)
      .refine(noAngles, "Descriptions can't contain < or >.")
      .refine(
        (s) => new TextEncoder().encode(s).length <= 5000,
        "Descriptions are limited to 5,000 bytes.",
      ),
    tags: z
      .array(z.string().trim().min(1).max(100))
      .max(50)
      .refine(
        (tags) =>
          tags.reduce(
            (n, t) => n + t.length + (t.includes(" ") ? 2 : 0),
            Math.max(0, tags.length - 1),
          ) <= 500,
        "Tags are limited to 500 characters in total.",
      ),
    categoryId: z.enum(["27", "28", "20", "22", "24"]).default("28"),
    privacy: z.enum(["private", "unlisted", "public"]),
    /** UTC milliseconds. Scheduling uploads as private and YouTube publishes then. */
    publishAt: z.number().int().positive().nullable().default(null),
    madeForKids: z.boolean(),
    thumbnailAssetId: z.string().uuid().nullable().default(null),
    consent: z.literal(true),
  })
  .strict()
  .refine(
    (u) => u.publishAt == null || u.publishAt > Date.now() + 15 * 60000,
    "Schedule at least 15 minutes ahead.",
  );
export type YouTubeUploadInput = z.input<typeof youtubeUploadSchema>;

export const categories = [
  { id: "27", label: "Education" },
  { id: "28", label: "Science & Technology" },
  { id: "20", label: "Gaming" },
  { id: "22", label: "People & Blogs" },
  { id: "24", label: "Entertainment" },
] as const;

export type YouTubeUpload = {
  id: string;
  title: string;
  sourceKind: "render" | "file";
  sourceName: string;
  bytes: number;
  privacy: "private" | "unlisted" | "public";
  publishAt: number | null;
  state: "queued" | "uploading" | "done" | "failed" | "uncertain" | "cancelled";
  progress: number | null;
  videoId: string | null;
  error: string | null;
  note: string | null;
  createdAt: number;
};
