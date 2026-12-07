/**
 * Performance tracker: a local linear trend Kalman filter over a video's
 * measured view snapshots.
 *
 * Observation: y = ln(1 + views per hour) between two consecutive snapshots,
 * placed at the midpoint of that interval (hours since publish).
 * State: [level, slope], where level is ln(1 + VPH) and slope is its change
 * per hour. Snapshots arrive at irregular times, so the transition and the
 * process noise scale with the elapsed hours (continuous white-noise
 * acceleration model).
 *
 * Forecasts need at least two snapshots (two measured intervals) and
 * integrate the projected VPH curve forward from the last snapshot, so they are only as good as the measured history. Every output
 * is an estimate with an 80% interval, never a guarantee. The prior comes
 * from the channel's own baseline when one is known.
 */

export type Snapshot = { at: number; views: number };
export type KalmanOptions = {
  /** Prior ln(1 + VPH), usually the channel's median at a similar age. */
  priorLevel?: number;
  priorLevelVariance?: number;
  priorSlopeVariance?: number;
  /** Process noise intensity on the slope, per hour. */
  slopeNoise?: number;
  /** Measurement noise variance of ln(1 + VPH). */
  measurementNoise?: number;
};
export type TrackPoint = {
  hours: number;
  observedVph: number;
  filteredVph: number;
  level: number;
  slope: number;
};
export type Forecast = {
  horizonHours: number;
  expectedViews: number;
  low: number;
  high: number;
};
export type Track = {
  points: TrackPoint[];
  currentViews: number;
  currentVph: number;
  /** "rising", "steady" or "fading", from the sign of the filtered slope. */
  momentum: "rising" | "steady" | "fading";
  forecasts: Forecast[];
};

type Mat = [number, number, number, number]; // row-major 2x2

const Z80 = 1.2816;
const HOUR = 3600_000;

export function trackVideo(
  publishedAt: number,
  snapshots: Snapshot[],
  options: KalmanOptions = {},
  horizons = [24, 24 * 7, 24 * 28],
): Track | null {
  const ordered = [...snapshots]
    .filter((s) => Number.isFinite(s.views) && s.at > publishedAt)
    .sort((a, b) => a.at - b.at);
  // The publish moment is a known zero-view point.
  const points: Snapshot[] = [{ at: publishedAt, views: 0 }, ...ordered];
  if (points.length < 2) return null;

  const r = options.measurementNoise ?? 0.15;
  const q = options.slopeNoise ?? 1e-5;
  let x: [number, number] = [options.priorLevel ?? 0, 0];
  let P: Mat = [
    options.priorLevelVariance ?? 25,
    0,
    0,
    options.priorSlopeVariance ?? 1e-3,
  ];
  let t = 0;
  const track: TrackPoint[] = [];
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1],
      cur = points[i];
    const span = (cur.at - prev.at) / HOUR;
    if (span <= 0) continue;
    // Views never go down; a lower count is a correction we treat as no gain.
    const vph = Math.max(0, cur.views - prev.views) / span;
    const mid = (prev.at + cur.at) / 2 / HOUR - publishedAt / HOUR;
    const dt = mid - t;
    [x, P] = predict(x, P, dt, q);
    t = mid;
    // Update with scalar observation H = [1, 0].
    const y = Math.log1p(vph) - x[0];
    const S = P[0] + r;
    const K0 = P[0] / S,
      K1 = P[2] / S;
    x = [x[0] + K0 * y, x[1] + K1 * y];
    P = [(1 - K0) * P[0], (1 - K0) * P[1], P[2] - K1 * P[0], P[3] - K1 * P[1]];
    track.push({
      hours: mid,
      observedVph: vph,
      filteredVph: Math.expm1(x[0]),
      level: x[0],
      slope: x[1],
    });
  }
  if (!track.length) return null;
  const last = points[points.length - 1];
  // One interval (publish to the first snapshot) is only an average pace:
  // its slope can't be identified, so report the average and wait for a
  // second snapshot before forecasting.
  if (track.length < 2) {
    const avg = track[0].observedVph;
    return {
      points: track,
      currentViews: last.views,
      currentVph: avg,
      momentum: "steady",
      forecasts: [],
    };
  }
  const nowHours = (last.at - publishedAt) / HOUR;
  // Roll the state from the last interval midpoint to the last snapshot.
  const [xNow, PNow] = predict(x, P, nowHours - t, q);
  const slopeSd = Math.sqrt(Math.max(PNow[3], 0));
  const momentum =
    xNow[1] > slopeSd * 0.5 && xNow[1] > 1e-3
      ? "rising"
      : xNow[1] < -slopeSd * 0.5 && xNow[1] < -1e-3
        ? "fading"
        : "steady";
  return {
    points: track,
    currentViews: last.views,
    currentVph: Math.max(0, Math.expm1(xNow[0])),
    momentum,
    forecasts: horizons.map((h) => forecast(xNow, PNow, q, r, h, last.views)),
  };
}

function predict(
  x: [number, number],
  P: Mat,
  dt: number,
  q: number,
): [[number, number], Mat] {
  if (dt <= 0) return [x, P];
  // F = [[1, dt], [0, 1]]; Q for white-noise acceleration.
  const [a, b, c, d] = P;
  const FP: Mat = [a + dt * c, b + dt * d, c, d];
  const FPFt: Mat = [FP[0] + dt * FP[1], FP[1], FP[2] + dt * FP[3], FP[3]];
  const Q: Mat = [
    (q * dt ** 3) / 3,
    (q * dt ** 2) / 2,
    (q * dt ** 2) / 2,
    q * dt,
  ];
  return [
    [x[0] + dt * x[1], x[1]],
    [FPFt[0] + Q[0], FPFt[1] + Q[1], FPFt[2] + Q[2], FPFt[3] + Q[3]],
  ];
}

/**
 * Integrates VPH over the horizon in up to 336 steps. A rising slope is only
 * extrapolated for one day because almost every upload decays; letting a
 * young rising trend run for weeks would explode exponentially.
 */
function forecast(
  x: [number, number],
  P: Mat,
  q: number,
  r: number,
  horizonHours: number,
  currentViews: number,
): Forecast {
  let mid = 0,
    low = 0,
    high = 0;
  const step = Math.max(1, horizonHours / 336);
  for (let h = step / 2; h < horizonHours; h += step) {
    const level = x[0] + x[1] * (x[1] > 0 ? Math.min(h, 24) : h);
    // Uncertainty grows with the horizon, but a white-noise acceleration
    // model grows it cubically; holding it after two days keeps 80% bands
    // usable for decaying uploads.
    const [, Ph] = predict(x, P, Math.min(h, 48), q);
    const sd = Math.sqrt(Math.max(Ph[0], 0) + r);
    mid += Math.max(0, Math.expm1(level)) * step;
    low += Math.max(0, Math.expm1(level - Z80 * sd)) * step;
    high += Math.max(0, Math.expm1(level + Z80 * sd)) * step;
  }
  return {
    horizonHours,
    expectedViews: Math.round(currentViews + mid),
    low: Math.round(currentViews + low),
    high: Math.round(currentViews + high),
  };
}

/** ln(1 + VPH) median of other uploads, used as the filter's prior. */
export function baselineLevel(vphs: number[]) {
  const values = vphs
    .filter((v) => Number.isFinite(v) && v >= 0)
    .map((v) => Math.log1p(v))
    .sort((a, b) => a - b);
  if (!values.length) return undefined;
  const m = Math.floor(values.length / 2);
  return values.length % 2 ? values[m] : (values[m - 1] + values[m]) / 2;
}
