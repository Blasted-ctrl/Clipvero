/**
 * Title, description and tag checks for a YouTube upload.
 *
 * This is Clipvero's own transparent checklist, not YouTube's ranking and
 * not vidIQ's score. Every point comes from a named check with a reason, so
 * the creator can see exactly why a score moved. Limits that YouTube
 * documents are noted; the rest are common creator guidance.
 */

export type MetadataInput = {
  title: string;
  description: string;
  tags?: string[];
  /** The phrase the video should be found for, e.g. "binary search". */
  keyword?: string;
  /** Shorts read differently: no chapters, short descriptions are fine. */
  short?: boolean;
};
export type Check = {
  id: string;
  label: string;
  weight: number;
  passed: boolean;
  detail: string;
};
export type MetadataScore = { score: number; checks: Check[] };

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    // Plurals match singular phrases: "state machines" counts for "state machine".
    .map((w) => (w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w));

/** True when every word of the phrase appears, in order, in the text. */
export function containsPhrase(text: string, phrase: string) {
  const t = words(text).join(" "),
    p = words(phrase).join(" ");
  return !!p && ` ${t} `.includes(` ${p} `);
}

export function scoreMetadata(input: MetadataInput): MetadataScore {
  const title = input.title.trim(),
    description = input.description.trim(),
    tags = (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
    keyword = input.keyword?.trim() ?? "";
  const hashtags = description.match(/(^|\s)#[\p{L}\p{N}_]+/gu) ?? [];
  const titleLetters = title.replace(/[^\p{L}]/gu, "");
  const upper = titleLetters.replace(/[^\p{Lu}]/gu, "").length;
  const firstLines = description.slice(0, 150);
  const tagChars =
    tags.reduce((n, t) => n + t.length + (t.includes(" ") ? 2 : 0), 0) +
    Math.max(0, tags.length - 1);
  const checks: Check[] = [
    {
      id: "title-length",
      label: "Title fits on mobile",
      weight: 15,
      passed: title.length >= 20 && title.length <= 70,
      detail: `${title.length} characters. YouTube allows 100, but titles past about 70 are cut off in most feeds; under 20 usually says too little.`,
    },
    {
      id: "title-caps",
      label: "Title isn't shouting",
      weight: 5,
      passed: titleLetters.length < 8 || upper / titleLetters.length < 0.5,
      detail: "More than half capital letters reads as clickbait.",
    },
  ];
  if (keyword) {
    checks.push(
      {
        id: "keyword-title",
        label: "Keyword in title",
        weight: 20,
        passed: containsPhrase(title, keyword),
        detail: `"${keyword}" should appear in the title.`,
      },
      {
        id: "keyword-title-front",
        label: "Keyword near the start of the title",
        weight: 10,
        passed: containsPhrase(title.slice(0, 40), keyword),
        detail:
          "The first 40 characters carry the most weight for viewers skimming search results.",
      },
      {
        id: "keyword-description",
        label: "Keyword early in the description",
        weight: 15,
        passed: containsPhrase(firstLines, keyword),
        detail: "The first 150 characters show in search and above the fold.",
      },
      {
        id: "keyword-tags",
        label: "Keyword in tags",
        weight: 5,
        passed: tags.some((t) => containsPhrase(t, keyword)),
        detail:
          "Tags matter little, but they help with common misspellings and the exact phrase.",
      },
    );
  }
  checks.push(
    {
      id: "description-length",
      label: "Description has substance",
      weight: 10,
      passed: input.short
        ? description.length >= 50
        : description.length >= 200,
      detail: `${description.length} characters. Aim for at least ${input.short ? 50 : 200} so search has context.`,
    },
    {
      id: "hashtags",
      label: "One to three hashtags",
      weight: 5,
      passed: hashtags.length >= 1 && hashtags.length <= 3,
      detail: `${hashtags.length} found. YouTube shows the first three above the title and ignores every hashtag on a video with more than 60.`,
    },
    {
      id: "tags",
      label: "Tags within YouTube's limit",
      weight: 5,
      passed: tags.length >= 3 && tagChars <= 500,
      detail: `${tags.length} tags, about ${tagChars} of YouTube's 500 characters.`,
    },
  );
  if (!input.short)
    checks.push({
      id: "chapters",
      label: "Chapters",
      weight: 10,
      passed: hasChapters(description),
      detail:
        "Three or more timestamps starting at 0:00 turn on chapters, which also show in search.",
    });
  const total = checks.reduce((n, c) => n + c.weight, 0);
  const earned = checks.reduce((n, c) => n + (c.passed ? c.weight : 0), 0);
  return { score: Math.round((earned / total) * 100), checks };
}

/** YouTube's chapter rule: 3+ ascending timestamps, the first at 0:00, each at least 10 s apart. */
export function hasChapters(description: string) {
  const times = [
    ...description.matchAll(/^\s*\(?((?:\d{1,2}:)?\d{1,2}:\d{2})\)?\s+\S/gm),
  ].map((m) =>
    m[1]
      .split(":")
      .map(Number)
      .reduce((a, b) => a * 60 + b, 0),
  );
  if (times.length < 3 || times[0] !== 0) return false;
  return times.every((t, i) => i === 0 || t - times[i - 1] >= 10);
}
