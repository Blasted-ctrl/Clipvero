/**
 * Outlier scores: how a video did against its own channel's typical upload
 * of a similar age. Ages are compared through views per day since publish so
 * that a week-old video isn't judged against a year-old one.
 */

export type VideoStats = {
  id: string;
  publishedAt: number;
  views: number;
};

export function viewsPerDay(v: VideoStats, now: number) {
  const days = Math.max((now - v.publishedAt) / 86400_000, 1 / 24);
  return v.views / days;
}

function median(values: number[]) {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b),
    m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * Score = this video's views per day / the median views per day of the
 * channel's ten other uploads closest to it in age (on a log scale). Views
 * per day fall as a video ages, so comparing against a wide age range would
 * make every recent upload look like an outlier. 1.0 is typical, 3.0 is three
 * times the usual. Null when there is nothing to compare with.
 */
export function outlierScores(videos: VideoStats[], now: number, peers = 10) {
  const out = new Map<string, number | null>();
  const age = (v: VideoStats) =>
    Math.log(Math.max(now - v.publishedAt, 3600_000));
  for (const v of videos) {
    const nearest = videos
      .filter((o) => o.id !== v.id)
      .sort((a, b) => Math.abs(age(a) - age(v)) - Math.abs(age(b) - age(v)))
      .slice(0, peers);
    const base = median(nearest.map((o) => viewsPerDay(o, now)));
    out.set(
      v.id,
      nearest.length && base > 0
        ? Math.round((viewsPerDay(v, now) / base) * 100) / 100
        : null,
    );
  }
  return out;
}
