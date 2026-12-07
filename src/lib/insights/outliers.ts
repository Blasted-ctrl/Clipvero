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
 * Score = this video's views per day / the median of the channel's other
 * uploads that were published within a factor of four in age (or all other
 * uploads when fewer than three match). 1.0 is typical, 3.0 is three times
 * the usual. Null when there is nothing to compare with.
 */
export function outlierScores(videos: VideoStats[], now: number) {
  const out = new Map<string, number | null>();
  for (const v of videos) {
    const age = Math.max(now - v.publishedAt, 3600_000);
    const others = videos.filter((o) => o.id !== v.id);
    let peers = others.filter((o) => {
      const a = Math.max(now - o.publishedAt, 3600_000);
      return a / age <= 4 && age / a <= 4;
    });
    if (peers.length < 3) peers = others;
    const base = median(peers.map((o) => viewsPerDay(o, now)));
    out.set(
      v.id,
      peers.length && base > 0
        ? Math.round((viewsPerDay(v, now) / base) * 100) / 100
        : null,
    );
  }
  return out;
}
