/**
 * Concept animations for the digital logic, Verilog and SystemVerilog series,
 * and how a stretch of speech picks one. The animations themselves live in
 * logic.tsx; this file is pure so the planner and tests can use it.
 *
 * The creator's rules for these: the animation takes over the whole screen,
 * shows only the visual (no titles, labels, captions, scores or bullet dots),
 * stays minimal, and the creator's voice does the explaining.
 */

export const logicConceptIds = [
  "bits",
  "binary-count",
  "bus",
  "gate-and",
  "gate-or",
  "gate-not",
  "gate-nand",
  "gate-nor",
  "gate-xor",
  "mux",
  "adder",
  "clock",
  "timing",
  "analog-digital",
  "analog-wave",
  "flip-flop",
  "shift-register",
  "fsm",
  "module",
  "transistor",
  "fpga",
] as const;
export type LogicConceptId = (typeof logicConceptIds)[number];

/**
 * What the creator says that points at each animation. Several matches add
 * up, so the concept talked about most in a stretch wins; on a tie the one
 * listed first (the more specific one) wins.
 */
const vocabulary: [LogicConceptId, RegExp][] = [
  [
    "flip-flop",
    /flip[\s-]?flops?|\bd ?ff\b|\blatch(es|ed)?\b|posedge|negedge|rising edge|falling edge|sequential logic|non[\s-]?blocking/gi,
  ],
  [
    "shift-register",
    /shift registers?|shift(ing|s|ed)? (it |them |the bits? )?(left|right)|<<|>>/gi,
  ],
  [
    "fsm",
    /state machines?|\bfsms?\b|next state|current state|state transitions?|\bmoore\b|\bmealy\b/gi,
  ],
  [
    "mux",
    /multiplex(er|ers|ing)?|\bmux(es)?\b|demux|select (line|signal|bit)s?/gi,
  ],
  [
    "adder",
    /\badders?\b|half adder|full adder|carry|\baddition\b|adding (two|the) (bits|numbers)|ripple/gi,
  ],
  ["gate-nand", /\bnand\b/gi],
  ["gate-nor", /\bnor\b/gi],
  ["gate-xor", /\bx-?or\b|exclusive or/gi],
  [
    "gate-not",
    /\bnot gates?\b|\binverters?\b|\binvert(s|ed|ing)?\b|\bnegat(e|es|ed|ion)\b|\bcomplement\b/gi,
  ],
  [
    "gate-and",
    /\band gates?\b|\banding\b|logical and|bitwise and|\band operat(or|ion)\b/gi,
  ],
  [
    "gate-or",
    /\bor gates?\b|\boring\b|logical or|bitwise or|\bor operat(or|ion)\b/gi,
  ],
  ["gate-and", /logic gates?|\bgates\b|boolean/gi],
  [
    "timing",
    /timing diagrams?|waveform viewer|gtkwave|\bsimulat(e|ion|or)\b|test ?bench|propagation delay|\bdelay\b|setup time|hold time/gi,
  ],
  [
    "clock",
    /\bclocks?\b|\bclk\b|frequency|\bperiod\b|duty cycle|\bhertz\b|[mkg]hz\b|oscillat|square waves?/gi,
  ],
  [
    "analog-digital",
    /\banalog(ue)?\b|continuous|sine waves?|\bvoltages?\b|\bsampl(e|ed|ing)\b|quantiz/gi,
  ],
  [
    "transistor",
    /transistors?|\bcmos\b|mosfets?|\bnmos\b|\bpmos\b|turns? (on|off)|\bswitch(es)?\b/gi,
  ],
  [
    "fpga",
    /\bfpgas?\b|\bluts?\b|look[\s-]?up tables?|synthes(is|ize|ized)|\bvivado\b|\bquartus\b|\basics?\b|\bsilicon\b|\bchips?\b|programmable/gi,
  ],
  [
    "module",
    /\bmodules?\b|\bports?\b|inputs? and outputs?|instantiat|black box|hierarch|\bendmodule\b/gi,
  ],
  [
    "bus",
    /\bbus(es)?\b|\bwires?\b|\bvectors?\b|\bbits? wide\b|\d+[\s-]bit\b|\bwidth\b/gi,
  ],
  ["binary-count", /\bcounters?\b|count(s|ing)? up|binary count|increment/gi],
  [
    "bits",
    /\bbits?\b|\bbinary\b|zeros? and ones?|ones? and zeros?|\bbytes?\b|1s and 0s|0s and 1s|\bhex(adecimal)?\b|\bdigital\b|\bhigh (and|or) low\b|logic levels?/gi,
  ],
];

/**
 * The animation that best fits what was said, or null when nothing in it
 * points at one (then the screen stays up rather than show something
 * unrelated).
 */
export function logicConceptFor(text: string): LogicConceptId | null {
  if (!text.trim()) return null;
  const score = new Map<LogicConceptId, number>();
  const rank = new Map<LogicConceptId, number>();
  vocabulary.forEach(([id, pattern], i) => {
    const hits = text.match(pattern)?.length ?? 0;
    if (!rank.has(id)) rank.set(id, i);
    if (hits) score.set(id, (score.get(id) ?? 0) + hits);
  });
  let best: LogicConceptId | null = null;
  for (const [id, n] of score) {
    if (
      !best ||
      n > score.get(best)! ||
      (n === score.get(best)! && rank.get(id)! < rank.get(best)!)
    )
      best = id;
  }
  return best;
}

/** A stretch of speech with its time in the source, from a transcript. */
export type TranscriptSegment = { start: number; end: number; text: string };

/** Everything said between two source seconds. */
export function spokenBetween(
  transcript: TranscriptSegment[],
  from: number,
  to: number,
): string {
  return transcript
    .filter((s) => s.end > from && s.start < to)
    .map((s) => s.text)
    .join(" ");
}

/**
 * Reads a transcript: Whisper-style JSON ({ segments: [{ start, end, text }] }
 * or a bare array of those, word lists included) or SRT / WebVTT captions.
 */
export function parseTranscript(raw: string): TranscriptSegment[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    const data = JSON.parse(trimmed) as unknown;
    const list = Array.isArray(data)
      ? data
      : ((data as { segments?: unknown[]; words?: unknown[] }).segments ??
        (data as { words?: unknown[] }).words ??
        []);
    return list
      .map(
        (s) =>
          s as { start?: number; end?: number; text?: string; word?: string },
      )
      .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end))
      .map((s) => ({
        start: Number(s.start),
        end: Number(s.end),
        text: String(s.text ?? s.word ?? "").trim(),
      }));
  }
  const time = (t: string) => {
    const m = t.trim().match(/(?:(\d+):)?(\d+):(\d+)[.,](\d+)/);
    if (!m) return NaN;
    return (
      Number(m[1] ?? 0) * 3600 +
      Number(m[2]) * 60 +
      Number(m[3]) +
      Number(`0.${m[4]}`)
    );
  };
  const out: TranscriptSegment[] = [];
  for (const block of trimmed.split(/\r?\n\s*\r?\n/)) {
    const lines = block.split(/\r?\n/);
    const at = lines.findIndex((l) => l.includes("-->"));
    if (at < 0) continue;
    const [a, b] = lines[at].split("-->");
    const start = time(a),
      end = time(b);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    out.push({
      start,
      end,
      text: lines
        .slice(at + 1)
        .join(" ")
        .replace(/<[^>]+>/g, "")
        .trim(),
    });
  }
  return out;
}
