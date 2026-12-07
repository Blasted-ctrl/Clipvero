import type { components } from "@clipvero/shared-types";

export type FoundationIdentity = components["schemas"]["Identity"];
export type NameUpdate = components["schemas"]["NameUpdate"];

export async function foundationApi<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const encoded = body === undefined ? undefined : JSON.stringify(body);
  if (encoded && new TextEncoder().encode(encoded).length > 1024 * 1024)
    throw new Error(
      "This edit exceeds the 1 MB save limit. Reduce scene text or captions before saving.",
    );
  const response = await fetch(`/api/v1/${path}`, {
    method,
    credentials: "same-origin",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: encoded,
  });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401 && !path.startsWith("auth/"))
      window.location.assign(new URL("/login", window.location.origin));
    const message =
      result.error?.message || "The workspace service is unavailable.";
    throw new Error(
      `${message}${result.requestId ? ` (Reference: ${result.requestId})` : ""}`,
    );
  }
  return result as T;
}

type StudioTimeline = import("@/lib/model").Timeline;
const timelineKeys = [
  "schemaVersion",
  "fps",
  "aspect",
  "fontSize",
  "captionColor",
  "accentColor",
  "captionPosition",
  "musicAssetId",
  "musicVolume",
] as const;
const sceneKeys = [
  "id",
  "script",
  "caption",
  "durationFrames",
  "background",
  "assetId",
  "narrationId",
  "sourceVolume",
  "captions",
  "mediaStart",
  "transition",
  "fit",
] as const;
const pick = <T extends object>(value: T, keys: readonly string[]) =>
  Object.fromEntries(
    keys.filter((k) => k in value).map((k) => [k, value[k as keyof T]]),
  );

/**
 * The PostgreSQL service stores schema version 1 timelines and rejects
 * unknown fields. The Node studio's timeline has since gained explainer,
 * conversation and presentation fields that service does not support yet, so
 * send only the version 1 subset.
 */
export function foundationTimeline(timeline: StudioTimeline) {
  return {
    ...pick(timeline, timelineKeys),
    scenes: timeline.scenes.map((scene) => pick(scene, sceneKeys)),
  };
}
