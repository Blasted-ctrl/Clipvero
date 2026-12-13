import type { ReactNode } from "react";
import {
  Easing,
  Img,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { LogicConceptId } from "./concepts";

/**
 * Full-screen animations for the digital logic, Verilog and SystemVerilog
 * series. The creator's rules: show only the visual (no titles, labels,
 * captions, scores or bullet dots), keep it minimal, and let the voice do the
 * explaining. Bits are drawn as bits. Every scene is a pure function of the
 * frame number and a seed, so preview and render agree and two slots about
 * the same idea do not look identical. Scenes loop, so any length works; the
 * fade in and out is done by the clip around them.
 */

const W = 1920,
  H = 1080;

/** One palette for the whole series: dark, calm, one lit colour, one warm. */
const C = {
  bg: "#0a0d12",
  bgLift: "#111722",
  wire: "#263040",
  low: "#334050",
  high: "#5ec8ff",
  warm: "#ffb454",
  ink: "#cfd8e3",
  faint: "#1a222e",
};
const STROKE = 7;

/** Deterministic noise in [0, 1). */
function rand(seed: number, i: number) {
  let h =
    Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 1, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x2c1b3c6d);
  h ^= h >>> 12;
  h = Math.imul(h, 0x297a2d39);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
}
const bit = (seed: number, i: number) => (rand(seed, i) > 0.5 ? 1 : 0);
const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const ease = (x: number) => Easing.inOut(Easing.cubic)(clamp01(x));
const level = (v: number) => (v ? C.high : C.low);

function useClock() {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  return { frame, t: frame / fps };
}

/** 0 → 1 over `dur` frames after `delay`: elements draw on as a scene opens. */
function appear(frame: number, delay = 0, dur = 18) {
  return interpolate(frame, [delay, delay + dur], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: Easing.out(Easing.cubic),
  });
}

/** Props for a stroke that draws itself on: pathLength 1, offset 1 → 0. */
function drawOn(p: number) {
  return {
    pathLength: 1,
    strokeDasharray: "1 1",
    strokeDashoffset: 1 - p,
  } as const;
}

function Stage({ children }: { children: ReactNode }) {
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="xMidYMid meet"
      style={{ width: "100%", height: "100%", display: "block" }}
    >
      <defs>
        <radialGradient id="lg-bg" cx="50%" cy="48%" r="70%">
          <stop offset="0%" stopColor={C.bgLift} />
          <stop offset="100%" stopColor={C.bg} />
        </radialGradient>
        {/* User-space region: a level wire has a zero-height box, and a
            box-relative filter region would make it disappear. */}
        <filter
          id="lg-glow"
          filterUnits="userSpaceOnUse"
          x={-W}
          y={-H}
          width={W * 3}
          height={H * 3}
        >
          <feGaussianBlur stdDeviation="7" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <rect width={W} height={H} fill="url(#lg-bg)" />
      {children}
    </svg>
  );
}

/**
 * A bit, drawn rather than typed so it looks the same on every machine: a
 * rounded 0 or a 1 with a short flag. `size` is the glyph height.
 */
function BitGlyph({
  x,
  y,
  size,
  value,
  color,
  opacity = 1,
}: {
  x: number;
  y: number;
  size: number;
  value: number;
  color: string;
  opacity?: number;
}) {
  const w = size * 0.56,
    s = Math.max(3, size * 0.11);
  return (
    <g
      opacity={opacity}
      fill="none"
      stroke={color}
      strokeWidth={s}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {value ? (
        <path
          d={`M ${x - w * 0.22} ${y - size * 0.3} L ${x + w * 0.08} ${y - size / 2} L ${x + w * 0.08} ${y + size / 2}`}
        />
      ) : (
        <rect
          x={x - w / 2}
          y={y - size / 2}
          width={w}
          height={size}
          rx={w / 2}
        />
      )}
    </g>
  );
}

/** A bit that rolls to its new value: the old one slides up and out. */
function RollingBit({
  x,
  y,
  size,
  from,
  to,
  p,
  litColor = C.high,
}: {
  x: number;
  y: number;
  size: number;
  from: number;
  to: number;
  p: number;
  litColor?: string;
}) {
  const color = (v: number) => (v ? litColor : C.low);
  if (from === to || p >= 1)
    return <BitGlyph x={x} y={y} size={size} value={to} color={color(to)} />;
  const e = ease(p);
  return (
    <>
      <BitGlyph
        x={x}
        y={y - e * size * 0.5}
        size={size}
        value={from}
        color={color(from)}
        opacity={1 - e}
      />
      <BitGlyph
        x={x}
        y={y + (1 - e) * size * 0.5}
        size={size}
        value={to}
        color={color(to)}
        opacity={e}
      />
    </>
  );
}

/** A row of cells holding bits, as in a register. */
function Cell({
  x,
  y,
  w,
  h,
  lit,
  p = 1,
}: {
  x: number;
  y: number;
  w: number;
  h: number;
  lit: boolean;
  p?: number;
}) {
  return (
    <rect
      x={x - w / 2}
      y={y - h / 2}
      width={w}
      height={h}
      rx={18}
      fill={lit ? "rgba(94,200,255,0.07)" : "rgba(255,255,255,0.015)"}
      stroke={lit ? "rgba(94,200,255,0.55)" : C.wire}
      strokeWidth={4}
      {...drawOn(p)}
    />
  );
}

/* ------------------------------------------------------------------ bits */

function BitsScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const n = 8,
    cw = 150,
    gap = 34,
    x0 = W / 2 - ((n - 1) * (cw + gap)) / 2;
  // Every 0.8 s one bit flips; which one comes from the seed.
  const step = 0.8;
  const k = Math.floor(t / step);
  const local = (t - k * step) / 0.35;
  const value = (i: number, upTo: number) => {
    let v = bit(seed, i);
    for (let j = 0; j <= upTo; j++)
      if (Math.floor(rand(seed + 7, j) * n) === i) v ^= 1;
    return v;
  };
  return (
    <Stage>
      {Array.from({ length: n }, (_, i) => {
        const x = x0 + i * (cw + gap);
        const now = value(i, k),
          before = value(i, k - 1);
        const p = appear(frame, i * 3);
        return (
          <g key={i} opacity={p}>
            <Cell
              x={x}
              y={H / 2}
              w={cw}
              h={200}
              lit={(local > 0.5 ? now : before) === 1}
              p={p}
            />
            <RollingBit
              x={x}
              y={H / 2}
              size={96}
              from={before}
              to={now}
              p={local}
            />
          </g>
        );
      })}
    </Stage>
  );
}

function CountScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const n = 8,
    cw = 150,
    gap = 34,
    x0 = W / 2 - ((n - 1) * (cw + gap)) / 2;
  const step = 0.45;
  const start = Math.floor(rand(seed, 1) * 40);
  const k = Math.floor(t / step);
  const p = (t - k * step) / 0.3;
  const now = (start + k) % 256,
    before = (start + k - 1 + 256) % 256;
  return (
    <Stage>
      {Array.from({ length: n }, (_, i) => {
        const shift = n - 1 - i;
        const a = (before >> shift) & 1,
          b = (now >> shift) & 1;
        const x = x0 + i * (cw + gap);
        const show = appear(frame, i * 3);
        return (
          <g key={i} opacity={show}>
            <Cell
              x={x}
              y={H / 2}
              w={cw}
              h={200}
              lit={(p > 0.5 ? b : a) === 1}
              p={show}
            />
            <RollingBit x={x} y={H / 2} size={96} from={a} to={b} p={p} />
          </g>
        );
      })}
    </Stage>
  );
}

/* ------------------------------------------------------------------ bus */

function BusScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const lanes = 8,
    gap = 62,
    y0 = H / 2 - ((lanes - 1) * gap) / 2,
    x0 = 220,
    x1 = W - 220;
  const speed = 520,
    every = 0.62,
    dash = 150;
  const first = Math.floor((t * speed - (x1 - x0)) / (speed * every)) - 1;
  const last = Math.floor(t / every);
  const words = [] as { x: number; k: number }[];
  for (let k = Math.max(-6, first); k <= last; k++) {
    const x = x0 + (t - k * every) * speed - dash;
    if (x < x1 && x + dash > x0) words.push({ x, k });
  }
  const draw = appear(frame, 0, 24);
  return (
    <Stage>
      {Array.from({ length: lanes }, (_, i) => (
        <line
          key={i}
          x1={x0}
          x2={x0 + (x1 - x0) * draw}
          y1={y0 + i * gap}
          y2={y0 + i * gap}
          stroke={C.wire}
          strokeWidth={STROKE}
          strokeLinecap="round"
        />
      ))}
      <g filter="url(#lg-glow)">
        {words.map(({ x, k }) =>
          Array.from({ length: lanes }, (_, i) =>
            bit(seed + k * 31, i) ? (
              <line
                key={`${k}-${i}`}
                x1={Math.max(x0, x)}
                x2={Math.min(x1, x + dash)}
                y1={y0 + i * gap}
                y2={y0 + i * gap}
                stroke={C.high}
                strokeWidth={STROKE}
                strokeLinecap="round"
              />
            ) : null,
          ),
        )}
      </g>
    </Stage>
  );
}

/* ---------------------------------------------------------------- gates */

type Gate = "and" | "or" | "not" | "nand" | "nor" | "xor";

function gateOut(gate: Gate, a: number, b: number) {
  switch (gate) {
    case "and":
      return a & b;
    case "or":
      return a | b;
    case "not":
      return a ^ 1;
    case "nand":
      return (a & b) ^ 1;
    case "nor":
      return (a | b) ^ 1;
    case "xor":
      return a ^ b;
  }
}

/** Gate body path, inputs' x where they touch it, and the output x. */
function gateShape(gate: Gate, cx: number, cy: number, w: number, h: number) {
  const x0 = cx - w / 2,
    x1 = cx + w / 2,
    y0 = cy - h / 2,
    y1 = cy + h / 2;
  const bubble = gate === "not" || gate === "nand" || gate === "nor" ? 20 : 0;
  const tip = x1 - bubble * 2;
  if (gate === "not")
    return {
      body: `M ${x0} ${y0 + h * 0.08} L ${tip} ${cy} L ${x0} ${y1 - h * 0.08} Z`,
      inX: x0,
      outX: x1,
      bubble,
      tip,
      extra: null as string | null,
    };
  if (gate === "and" || gate === "nand") {
    const r = h / 2;
    return {
      body: `M ${x0} ${y0} H ${tip - r} A ${r} ${r} 0 0 1 ${tip - r} ${y1} H ${x0} Z`,
      inX: x0,
      outX: x1,
      bubble,
      tip,
      extra: null,
    };
  }
  const back = w * 0.22;
  const body = `M ${x0} ${y0} Q ${x0 + back} ${cy} ${x0} ${y1} Q ${x0 + w * 0.55} ${y1} ${tip} ${cy} Q ${x0 + w * 0.55} ${y0} ${x0} ${y0} Z`;
  return {
    body,
    inX: x0 + back * 0.375 * 2 * 0.5 + 2,
    outX: x1,
    bubble,
    tip,
    extra:
      gate === "xor"
        ? `M ${x0 - 34} ${y0} Q ${x0 - 34 + back} ${cy} ${x0 - 34} ${y1}`
        : null,
  };
}

/**
 * A wire whose new value travels along it: the old colour on the whole wire,
 * the new colour drawn from `x0` to the front of the signal.
 */
function SignalWire({
  x0,
  x1,
  y,
  from,
  to,
  p,
  draw = 1,
}: {
  x0: number;
  x1: number;
  y: number;
  from: number;
  to: number;
  p: number;
  draw?: number;
}) {
  const front = x0 + (x1 - x0) * clamp01(p);
  const end = x0 + (x1 - x0) * draw;
  return (
    <g strokeWidth={STROKE} strokeLinecap="round">
      <line
        x1={x0}
        x2={end}
        y1={y}
        y2={y}
        stroke={from ? C.high : C.low}
        filter={from ? "url(#lg-glow)" : undefined}
      />
      {from !== to && p > 0 ? (
        <line
          x1={x0}
          x2={Math.min(front, end)}
          y1={y}
          y2={y}
          stroke={to ? C.high : C.low}
          filter={to ? "url(#lg-glow)" : undefined}
        />
      ) : null}
    </g>
  );
}

function GateScene({ gate, seed }: { gate: Gate; seed: number }) {
  const { frame, t } = useClock();
  const cx = W / 2 + 40,
    cy = H / 2,
    gw = 330,
    gh = 270;
  const shape = gateShape(gate, cx, cy, gw, gh);
  const inputs = gate === "not" ? [cy] : [cy - gh * 0.25, cy + gh * 0.25];
  const step = 1.6;
  const order = [0, 1, 3, 2];
  const startAt = Math.floor(rand(seed, 2) * 4);
  const combo = (k: number) => order[(((k + startAt) % 4) + 4) % 4];
  const k = Math.floor(t / step);
  const local = t - k * step;
  const now = combo(k),
    before = combo(k - 1);
  const ins = (c: number) => (gate === "not" ? [c & 1] : [(c >> 1) & 1, c & 1]);
  const travel = 0.32;
  const pin = clamp01(local / travel);
  const pout = clamp01((local - travel - 0.08) / travel);
  const outNow = gateOut(gate, ins(now)[0], ins(now)[1] ?? 0);
  const outBefore = gateOut(gate, ins(before)[0], ins(before)[1] ?? 0);
  const inStart = cx - gw / 2 - 360;
  const outEnd = cx + gw / 2 + 360;
  const body = appear(frame, 4, 26);
  const wires = appear(frame, 14, 20);
  const settledOut = pout >= 1 ? outNow : outBefore;
  return (
    <Stage>
      {inputs.map((y, i) => (
        <g key={i}>
          <SignalWire
            x0={inStart}
            x1={shape.inX}
            y={y}
            from={ins(before)[i]}
            to={ins(now)[i]}
            p={pin}
            draw={wires}
          />
          <RollingBit
            x={inStart - 70}
            y={y}
            size={58}
            from={ins(before)[i]}
            to={ins(now)[i]}
            p={local / 0.25}
          />
        </g>
      ))}
      <SignalWire
        x0={shape.outX}
        x1={outEnd}
        y={cy}
        from={outBefore}
        to={outNow}
        p={pout}
        draw={wires}
      />
      <RollingBit
        x={outEnd + 70}
        y={cy}
        size={58}
        from={outBefore}
        to={outNow}
        p={(local - travel * 2 - 0.08) / 0.25}
      />
      <g fill="none" stroke={C.ink} strokeWidth={8} strokeLinejoin="round">
        <path d={shape.body} fill="rgba(255,255,255,0.025)" {...drawOn(body)} />
        {shape.extra ? <path d={shape.extra} {...drawOn(body)} /> : null}
        {shape.bubble ? (
          <circle
            cx={shape.tip + shape.bubble}
            cy={cy}
            r={shape.bubble - 4}
            opacity={body}
          />
        ) : null}
      </g>
      <path
        d={shape.body}
        fill="none"
        stroke={C.high}
        strokeWidth={8}
        opacity={settledOut ? 0.25 * body : 0}
        filter="url(#lg-glow)"
      />
    </Stage>
  );
}

/* ------------------------------------------------------------ waveforms */

/**
 * Path of a digital signal between source times t0 and t1, mapped to x0..x1:
 * slot k covers [offset + k * slot, offset + (k + 1) * slot) and holds
 * value(k). Edges land at exact times, so scrolling never jitters.
 */
function stepPath(
  value: (k: number) => number,
  slot: number,
  offset: number,
  t0: number,
  t1: number,
  x0: number,
  x1: number,
  yHigh: number,
  yLow: number,
) {
  const x = (t: number) => x0 + ((t - t0) / (t1 - t0)) * (x1 - x0);
  const y = (v: number) => (v ? yHigh : yLow);
  let k = Math.floor((t0 - offset) / slot);
  let d = `M ${x0} ${y(value(k))}`;
  for (;;) {
    const edge = offset + (k + 1) * slot;
    if (edge >= t1) break;
    const a = value(k),
      b = value(k + 1);
    if (a !== b) d += ` L ${x(edge)} ${y(a)} L ${x(edge)} ${y(b)}`;
    k++;
  }
  return `${d} L ${x1} ${y(value(k))}`;
}

function Trace({
  d,
  color,
  reveal,
  id,
}: {
  d: string;
  color: string;
  reveal: number;
  id: string;
}) {
  return (
    <>
      <clipPath id={id}>
        <rect x={0} y={0} width={W * reveal} height={H} />
      </clipPath>
      <path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={STROKE}
        strokeLinejoin="round"
        strokeLinecap="round"
        clipPath={`url(#${id})`}
        filter="url(#lg-glow)"
      />
    </>
  );
}

const PERIOD = 1.2;
const clk = (k: number) => (((k % 2) + 2) % 2 === 0 ? 1 : 0); // slot = PERIOD/2, rising at k even

function ClockScene() {
  const { frame, t } = useClock();
  const span = 6,
    now = t + span;
  const reveal = appear(frame, 0, 36);
  return (
    <Stage>
      <line
        x1={160}
        x2={W - 160}
        y1={H / 2 + 130}
        y2={H / 2 + 130}
        stroke={C.faint}
        strokeWidth={4}
      />
      <Trace
        id="clk-a"
        d={stepPath(
          clk,
          PERIOD / 2,
          0,
          now - span,
          now,
          160,
          W - 160,
          H / 2 - 130,
          H / 2 + 130,
        )}
        color={C.warm}
        reveal={reveal}
      />
    </Stage>
  );
}

/** Data that changes on falling edges, so a rising edge always samples it cleanly. */
const data = (seed: number) => (k: number) => bit(seed, k + 1000);
/** A flip-flop's output: at each rising edge it takes the data, a little late. */
const qOf = (seed: number) => (k: number) => data(seed)(k - 1);
const Q_DELAY = 0.1;

function TimingRows({
  seed,
  x0,
  x1,
  top,
  rowGap,
  amp,
  reveal,
  span,
  edges = true,
}: {
  seed: number;
  x0: number;
  x1: number;
  top: number;
  rowGap: number;
  amp: number;
  reveal: number;
  span: number;
  edges?: boolean;
}) {
  const { t } = useClock();
  const now = t + span,
    t0 = now - span;
  const x = (tt: number) => x0 + ((tt - t0) / span) * (x1 - x0);
  const rising = [] as number[];
  for (let k = Math.ceil(t0 / PERIOD); k * PERIOD < now; k++)
    rising.push(k * PERIOD);
  const row = (i: number) => top + i * rowGap;
  return (
    <>
      {edges
        ? rising.map((e) => (
            <line
              key={e}
              x1={x(e)}
              x2={x(e)}
              y1={row(0) - amp}
              y2={row(2) + amp}
              stroke={C.faint}
              strokeWidth={3}
              strokeDasharray="10 12"
              opacity={reveal}
            />
          ))
        : null}
      <Trace
        id={`tr-clk-${top}`}
        d={stepPath(
          clk,
          PERIOD / 2,
          0,
          t0,
          now,
          x0,
          x1,
          row(0) - amp,
          row(0) + amp,
        )}
        color={C.warm}
        reveal={reveal}
      />
      <Trace
        id={`tr-d-${top}`}
        d={stepPath(
          data(seed),
          PERIOD,
          PERIOD / 2,
          t0,
          now,
          x0,
          x1,
          row(1) - amp,
          row(1) + amp,
        )}
        color={C.high}
        reveal={reveal}
      />
      <Trace
        id={`tr-q-${top}`}
        d={stepPath(
          qOf(seed),
          PERIOD,
          Q_DELAY,
          t0,
          now,
          x0,
          x1,
          row(2) - amp,
          row(2) + amp,
        )}
        color={C.ink}
        reveal={reveal}
      />
    </>
  );
}

function TimingScene({ seed }: { seed: number }) {
  const { frame } = useClock();
  return (
    <Stage>
      <TimingRows
        seed={seed}
        x0={160}
        x1={W - 160}
        top={300}
        rowGap={240}
        amp={70}
        reveal={appear(frame, 0, 40)}
        span={7}
      />
    </Stage>
  );
}

function FlipFlopScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const span = 6,
    now = t + span;
  // Values at the right edge of the waveforms ("now") drive the wires.
  const kClk = Math.floor(now / (PERIOD / 2));
  const c = clk(kClk);
  const d = data(seed)(Math.floor((now - PERIOD / 2) / PERIOD));
  const q = qOf(seed)(Math.floor((now - Q_DELAY) / PERIOD));
  const sinceEdge = now - Math.floor(now / PERIOD) * PERIOD;
  const pulse = Math.max(0, 1 - sinceEdge / 0.35);
  const bx = 300,
    by = 330,
    bw = 300,
    bh = 420;
  const dy = by + 120,
    cy = by + bh - 110,
    qy = dy;
  const show = appear(frame, 0, 26);
  const wire = (x1: number, x2: number, y: number, v: number) => (
    <line
      x1={x1}
      x2={x1 + (x2 - x1) * show}
      y1={y}
      y2={y}
      stroke={v ? (y === cy ? C.warm : C.high) : C.low}
      strokeWidth={STROKE}
      strokeLinecap="round"
      filter={v ? "url(#lg-glow)" : undefined}
    />
  );
  return (
    <Stage>
      {wire(110, bx, dy, d)}
      {wire(110, bx, cy, c)}
      {wire(bx + bw, bx + bw + 200, qy, q)}
      <rect
        x={bx}
        y={by}
        width={bw}
        height={bh}
        rx={22}
        fill="rgba(255,255,255,0.025)"
        stroke={C.ink}
        strokeWidth={8}
        {...drawOn(show)}
      />
      <rect
        x={bx}
        y={by}
        width={bw}
        height={bh}
        rx={22}
        fill="none"
        stroke={C.high}
        strokeWidth={8}
        opacity={pulse * 0.6}
        filter="url(#lg-glow)"
      />
      <path
        d={`M ${bx} ${cy - 34} L ${bx + 46} ${cy} L ${bx} ${cy + 34}`}
        fill="none"
        stroke={C.ink}
        strokeWidth={7}
        strokeLinejoin="round"
        opacity={show}
      />
      <TimingRows
        seed={seed}
        x0={820}
        x1={W - 120}
        top={dy - 10}
        rowGap={150}
        amp={44}
        reveal={appear(frame, 10, 40)}
        span={span}
      />
    </Stage>
  );
}

/* --------------------------------------------------------------- analog */

const analog = (x: number, t: number, seed: number) =>
  Math.sin(x * 0.0062 - t * 1.6 + seed) * 0.78 +
  Math.sin(x * 0.0157 - t * 2.3 + seed * 2) * 0.22;

function wavePath(
  x0: number,
  x1: number,
  cy: number,
  amp: number,
  f: (x: number) => number,
) {
  let d = "";
  for (let x = x0; x <= x1; x += 6)
    d += `${d ? " L" : "M"} ${x} ${(cy - f(x) * amp).toFixed(1)}`;
  return d;
}

function AnalogDigitalScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const s = (seed % 97) / 10;
  const x0 = 160,
    x1 = W - 160;
  const reveal = appear(frame, 0, 40);
  const levels = 8,
    every = 48;
  const q = (v: number) =>
    (Math.round(((v + 1) / 2) * (levels - 1)) / (levels - 1)) * 2 - 1;
  // Samples fixed to the scrolling wave, so the staircase moves with it.
  const shift = (t * 1.6) / 0.0062;
  const first = Math.ceil((x0 + shift) / every);
  const samples = [] as number[];
  for (let k = first; k * every - shift <= x1; k++)
    samples.push(k * every - shift);
  let stair = "";
  samples.forEach((x, i) => {
    const y = 760 - q(analog(x, t, s)) * 150;
    const next = samples[i + 1] ?? x1;
    stair += `${stair ? " L" : "M"} ${x} ${y} L ${Math.min(next, x1)} ${y}`;
  });
  return (
    <Stage>
      <clipPath id="ad-reveal">
        <rect x={0} y={0} width={W * reveal} height={H} />
      </clipPath>
      <g clipPath="url(#ad-reveal)">
        <path
          d={wavePath(x0, x1, 330, 150, (x) => analog(x, t, s))}
          fill="none"
          stroke={C.warm}
          strokeWidth={STROKE}
          strokeLinecap="round"
          filter="url(#lg-glow)"
        />
        {samples.map((x) => (
          <line
            key={x}
            x1={x}
            x2={x}
            y1={330 - analog(x, t, s) * 150}
            y2={760 - q(analog(x, t, s)) * 150}
            stroke={C.faint}
            strokeWidth={3}
          />
        ))}
        <path
          d={stair}
          fill="none"
          stroke={C.high}
          strokeWidth={STROKE}
          strokeLinejoin="round"
          filter="url(#lg-glow)"
        />
      </g>
    </Stage>
  );
}

function AnalogWaveScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const s = (seed % 97) / 10;
  const reveal = appear(frame, 0, 40);
  return (
    <Stage>
      <clipPath id="aw-reveal">
        <rect x={0} y={0} width={W * reveal} height={H} />
      </clipPath>
      <line
        x1={140}
        x2={W - 140}
        y1={H / 2}
        y2={H / 2}
        stroke={C.faint}
        strokeWidth={4}
      />
      <path
        clipPath="url(#aw-reveal)"
        d={wavePath(140, W - 140, H / 2, 260, (x) => analog(x, t, s))}
        fill="none"
        stroke={C.warm}
        strokeWidth={STROKE + 1}
        strokeLinecap="round"
        filter="url(#lg-glow)"
      />
    </Stage>
  );
}

/* ---------------------------------------------------------------- mux */

function MuxScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const cx = W / 2,
    cy = H / 2 - 30;
  const mw = 220,
    mh = 520;
  const x0 = cx - mw / 2,
    x1 = cx + mw / 2;
  const ins = [0, 1, 2, 3].map((i) => cy - mh * 0.36 + i * mh * 0.24);
  const step = 1.8;
  const k = Math.floor(t / step);
  const sel = Math.floor(rand(seed, k + 50) * 4);
  const prev = Math.floor(rand(seed, k + 49) * 4);
  const local = t - k * step;
  const values = ins.map((_, i) => bit(seed + Math.floor(t / 3.6), i + 10));
  const out = values[sel];
  const route = (i: number) =>
    `M ${x0} ${ins[i]} C ${cx} ${ins[i]}, ${cx - 10} ${cy}, ${x1} ${cy}`;
  const show = appear(frame, 0, 26);
  const swap = ease(local / 0.35);
  const selY = cy + mh / 2 - 8;
  return (
    <Stage>
      {ins.map((y, i) => (
        <g key={i}>
          <line
            x1={x0 - 380 * show}
            x2={x0}
            y1={y}
            y2={y}
            stroke={level(values[i])}
            strokeWidth={STROKE}
            strokeLinecap="round"
            filter={values[i] ? "url(#lg-glow)" : undefined}
          />
          <BitGlyph
            x={x0 - 440}
            y={y}
            size={52}
            value={values[i]}
            color={level(values[i])}
            opacity={show}
          />
        </g>
      ))}
      <path
        d={route(prev)}
        fill="none"
        stroke={level(values[prev])}
        strokeWidth={6}
        opacity={(1 - swap) * show}
        filter="url(#lg-glow)"
      />
      <path
        d={route(sel)}
        fill="none"
        stroke={level(values[sel])}
        strokeWidth={6}
        opacity={swap * show}
        filter="url(#lg-glow)"
      />
      <path
        d={`M ${x0} ${cy - mh / 2} L ${x1} ${cy - mh / 2 + 90} L ${x1} ${cy + mh / 2 - 90} L ${x0} ${cy + mh / 2} Z`}
        fill="rgba(255,255,255,0.02)"
        stroke={C.ink}
        strokeWidth={8}
        strokeLinejoin="round"
        {...drawOn(show)}
      />
      <line
        x1={x1}
        x2={x1 + 380 * show}
        y1={cy}
        y2={cy}
        stroke={level(out)}
        strokeWidth={STROKE}
        strokeLinecap="round"
        filter={out ? "url(#lg-glow)" : undefined}
      />
      {[0, 1].map((b) => {
        const x = cx - 30 + b * 60;
        const v = (sel >> (1 - b)) & 1,
          was = (prev >> (1 - b)) & 1;
        const yTop = selY - (x - x0) * (90 / mw) + 4;
        return (
          <g key={b}>
            <line
              x1={x}
              x2={x}
              y1={yTop}
              y2={yTop + 190 * show}
              stroke={v ? C.warm : C.low}
              strokeWidth={STROKE}
              strokeLinecap="round"
            />
            <RollingBit
              x={x}
              y={yTop + 250}
              size={46}
              from={was}
              to={v}
              p={local / 0.3}
              litColor={C.warm}
            />
          </g>
        );
      })}
    </Stage>
  );
}

/* --------------------------------------------------------------- adder */

function AdderScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const cycle = 6;
  const k = Math.floor(t / cycle);
  const local = t - k * cycle;
  const n = 4;
  const a = Math.floor(rand(seed, k * 2) * 16);
  let b = Math.floor(rand(seed, k * 2 + 1) * 16);
  if ((a & b) === 0) b |= a & 1 ? 1 : 3; // make sure something carries
  b &= 15;
  const sum = a + b;
  const carries = [] as number[];
  let c = 0;
  for (let i = 0; i < n; i++) {
    const s = ((a >> i) & 1) + ((b >> i) & 1) + c;
    c = s >> 1;
    carries.push(c);
  }
  const col = (i: number) => W / 2 + 160 - (i - 1.5) * 180 - 90; // i = bit index, 0 on the right
  const rowA = 430,
    rowB = 590,
    rule = 680,
    rowS = 790,
    rowC = 290;
  const fadeOut = 1 - clamp01((local - (cycle - 0.5)) / 0.4);
  const fadeIn = appear(frame - k * cycle * 30, 0, 16);
  const columnAt = (i: number) => 0.9 + i * 0.75; // when column i is added
  return (
    <Stage>
      <g opacity={Math.min(fadeIn, fadeOut)}>
        {Array.from({ length: n }, (_, i) => (
          <g key={i}>
            <BitGlyph
              x={col(i)}
              y={rowA}
              size={92}
              value={(a >> i) & 1}
              color={level((a >> i) & 1)}
            />
            <BitGlyph
              x={col(i)}
              y={rowB}
              size={92}
              value={(b >> i) & 1}
              color={level((b >> i) & 1)}
            />
          </g>
        ))}
        <line
          x1={col(n) + 30}
          x2={col(0) + 80}
          y1={rule}
          y2={rule}
          stroke={C.ink}
          strokeWidth={6}
          strokeLinecap="round"
        />
        {Array.from({ length: n + 1 }, (_, i) => {
          const p = clamp01(
            (local - columnAt(Math.min(i, n - 1)) - (i === n ? 0.4 : 0)) / 0.3,
          );
          const v = (sum >> i) & 1;
          return p > 0 ? (
            <g
              key={`s${i}`}
              opacity={p}
              transform={`translate(0 ${(1 - ease(p)) * -30})`}
            >
              <BitGlyph
                x={col(i)}
                y={rowS}
                size={92}
                value={v}
                color={level(v)}
              />
            </g>
          ) : null;
        })}
        {carries.map((cv, i) =>
          cv && i < n - 1 ? (
            <g
              key={`c${i}`}
              opacity={clamp01((local - columnAt(i) - 0.2) / 0.3)}
            >
              <BitGlyph
                x={col(i + 1)}
                y={rowC}
                size={52}
                value={1}
                color={C.warm}
              />
            </g>
          ) : null,
        )}
        {Array.from({ length: n }, (_, i) => {
          const p = clamp01((local - columnAt(i) + 0.15) / 0.6);
          const on = p > 0 && p < 1;
          return on ? (
            <rect
              key={`h${i}`}
              x={col(i) - 70}
              y={rowC - 60}
              width={140}
              height={rowS - rowC + 120}
              rx={26}
              fill="rgba(94,200,255,0.06)"
              opacity={Math.sin(p * Math.PI)}
            />
          ) : null;
        })}
      </g>
    </Stage>
  );
}

/* ------------------------------------------------------- shift register */

function ShiftScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const n = 7,
    cw = 150,
    gap = 70,
    x0 = W / 2 - ((n - 1) * (cw + gap)) / 2,
    y = H / 2 - 60;
  const step = 1.2;
  const k = Math.floor(t / step);
  const p = ease((t - k * step) / 0.4);
  const b = (j: number) => bit(seed, j + 200);
  const show = appear(frame, 0, 24);
  const span = 5,
    now = t + span;
  return (
    <Stage>
      <line
        x1={x0 - cw / 2 - 260 * show}
        x2={x0 - cw / 2}
        y1={y}
        y2={y}
        stroke={level(b(k + 1))}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
      {Array.from({ length: n - 1 }, (_, i) => {
        const xa = x0 + i * (cw + gap) + cw / 2,
          v = b(k - i);
        return (
          <line
            key={i}
            x1={xa}
            x2={xa + gap}
            y1={y}
            y2={y}
            stroke={level(v)}
            strokeWidth={STROKE}
          />
        );
      })}
      <line
        x1={x0 + (n - 1) * (cw + gap) + cw / 2}
        x2={x0 + (n - 1) * (cw + gap) + cw / 2 + 260 * show}
        y1={y}
        y2={y}
        stroke={level(b(k - n + 1))}
        strokeWidth={STROKE}
        strokeLinecap="round"
      />
      {Array.from({ length: n }, (_, i) => (
        <Cell
          key={i}
          x={x0 + i * (cw + gap)}
          y={y}
          w={cw}
          h={190}
          lit={false}
          p={show}
        />
      ))}
      {/* Each bit slides one cell right on the edge; a new one comes in. */}
      {Array.from({ length: n + 1 }, (_, i) => {
        const v = b(k - i + 1);
        const x = x0 + (i - 1 + p) * (cw + gap);
        const fade = i === 0 ? p : i === n ? 1 - p : 1;
        return (
          <BitGlyph
            key={k - i}
            x={x}
            y={y}
            size={88}
            value={v}
            color={level(v)}
            opacity={fade * show}
          />
        );
      })}
      <Trace
        id="sh-clk"
        d={stepPath(clk, step / 2, 0, now - span, now, 300, W - 300, 780, 860)}
        color={C.warm}
        reveal={appear(frame, 8, 30)}
      />
    </Stage>
  );
}

/* ------------------------------------------------------------------ fsm */

function FsmScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const states = [
    { x: 660, y: 330 },
    { x: 1260, y: 330 },
    { x: 1260, y: 750 },
    { x: 660, y: 750 },
  ];
  const edges: [number, number][] = [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [1, 3],
    [2, 0],
  ];
  const R = 92;
  const step = 1.6;
  const k = Math.floor(t / step);
  // Walk the graph: each step takes one of the current state's edges.
  const path = [Math.floor(rand(seed, 0) * 4)];
  const taken = [] as number[];
  for (let i = 0; i < k + 1; i++) {
    const from = path[path.length - 1];
    const options = edges
      .map((e, j) => [e, j] as const)
      .filter(([e]) => e[0] === from);
    const [e, j] = options[Math.floor(rand(seed, i + 1) * options.length)];
    path.push(e[1]);
    taken.push(j);
  }
  const local = t - k * step;
  const moving = clamp01((local - 0.6) / 0.7);
  const current = moving >= 1 ? path[k + 1] : path[k];
  const curve = (a: number, b: number) => {
    const A = states[a],
      B = states[b];
    const dx = B.x - A.x,
      dy = B.y - A.y,
      len = Math.hypot(dx, dy);
    const ux = dx / len,
      uy = dy / len;
    const bend = 70;
    const sx = A.x + ux * R - uy * 24,
      sy = A.y + uy * R + ux * 24;
    const ex = B.x - ux * (R + 14) - uy * 24,
      ey = B.y - uy * (R + 14) + ux * 24;
    const mx = (sx + ex) / 2 - uy * bend,
      my = (sy + ey) / 2 + ux * bend;
    return { sx, sy, ex, ey, mx, my, ux, uy };
  };
  const show = appear(frame, 0, 30);
  const active = edges[taken[k]];
  const g = curve(active[0], active[1]);
  const at = (p: number) => ({
    x: (1 - p) ** 2 * g.sx + 2 * (1 - p) * p * g.mx + p * p * g.ex,
    y: (1 - p) ** 2 * g.sy + 2 * (1 - p) * p * g.my + p * p * g.ey,
  });
  const token = at(ease(moving));
  return (
    <Stage>
      {edges.map(([a, b], j) => {
        const c = curve(a, b);
        const on = j === taken[k] && moving > 0 && moving < 1;
        const ang = Math.atan2(c.ey - c.my, c.ex - c.mx);
        const head = (r: number) =>
          `${c.ex + Math.cos(ang + r) * -26},${c.ey + Math.sin(ang + r) * -26}`;
        return (
          <g key={j} opacity={show}>
            <path
              d={`M ${c.sx} ${c.sy} Q ${c.mx} ${c.my} ${c.ex} ${c.ey}`}
              fill="none"
              stroke={on ? C.high : C.low}
              strokeWidth={6}
              strokeLinecap="round"
              {...drawOn(show)}
            />
            <polygon
              points={`${c.ex},${c.ey} ${head(0.45)} ${head(-0.45)}`}
              fill={on ? C.high : C.low}
            />
          </g>
        );
      })}
      {states.map((s, i) => (
        <g key={i}>
          <circle
            cx={s.x}
            cy={s.y}
            r={R}
            fill={
              i === current ? "rgba(94,200,255,0.14)" : "rgba(255,255,255,0.02)"
            }
            stroke={i === current ? C.high : C.ink}
            strokeWidth={8}
            filter={i === current ? "url(#lg-glow)" : undefined}
            {...drawOn(appear(frame, i * 4, 24))}
          />
        </g>
      ))}
      {moving > 0 && moving < 1 ? (
        <circle
          cx={token.x}
          cy={token.y}
          r={16}
          fill={C.high}
          filter="url(#lg-glow)"
        />
      ) : null}
    </Stage>
  );
}

/* --------------------------------------------------------------- module */

function ModuleScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const bx = 560,
    by = 250,
    bw = 800,
    bh = 580;
  const inY = [by + 140, by + 290, by + 440];
  const outY = [by + 210, by + 370];
  const sub = [
    { x: bx + 140, y: by + 120, w: 220, h: 220 },
    { x: bx + 140, y: by + 380, w: 220, h: 120 },
    { x: bx + 470, y: by + 180, w: 200, h: 260 },
  ];
  const show = appear(frame, 0, 30);
  const inner = appear(frame, 12, 30);
  // Routes a signal takes: in → first block → last block → out.
  const routes = [
    `M ${bx - 300} ${inY[0]} H ${sub[0].x} M ${sub[0].x + sub[0].w} ${inY[0] + 30} H ${sub[2].x} M ${sub[2].x + sub[2].w} ${outY[0]} H ${bx + bw + 300}`,
    `M ${bx - 300} ${inY[2]} H ${sub[1].x} M ${sub[1].x + sub[1].w} ${inY[2]} H ${sub[2].x + 60} V ${sub[2].y + sub[2].h} M ${sub[2].x + sub[2].w} ${outY[1]} H ${bx + bw + 300}`,
    `M ${bx - 300} ${inY[1]} H ${sub[0].x} M ${sub[0].x + sub[0].w} ${inY[1] - 40} H ${sub[2].x} M ${sub[2].x + sub[2].w} ${outY[0]} H ${bx + bw + 300}`,
  ];
  const step = 1.4;
  const k = Math.floor(t / step);
  const which = Math.floor(rand(seed, k) * routes.length);
  const p = clamp01((t - k * step) / 1.1);
  return (
    <Stage>
      <g
        stroke={C.wire}
        strokeWidth={STROKE}
        strokeLinecap="round"
        fill="none"
        opacity={show}
      >
        {routes.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      <path
        d={routes[which]}
        fill="none"
        stroke={C.high}
        strokeWidth={STROKE}
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray="0.12 1.2"
        strokeDashoffset={0.12 - p * 1.24}
        filter="url(#lg-glow)"
      />
      <rect
        x={bx}
        y={by}
        width={bw}
        height={bh}
        rx={30}
        fill="rgba(10,13,18,0.55)"
        stroke={C.ink}
        strokeWidth={8}
        {...drawOn(show)}
      />
      {sub.map((s, i) => (
        <rect
          key={i}
          x={s.x}
          y={s.y}
          width={s.w}
          height={s.h}
          rx={18}
          fill="rgba(255,255,255,0.025)"
          stroke="#8796aa"
          strokeWidth={6}
          {...drawOn(inner)}
        />
      ))}
      {/* Wires drawn again above the box so they read as passing into it. */}
      <g
        stroke={C.wire}
        strokeWidth={STROKE}
        strokeLinecap="round"
        fill="none"
        opacity={inner}
      >
        {routes.map((d, i) => (
          <path key={i} d={d} clipPath="url(#mod-inside)" />
        ))}
      </g>
      <clipPath id="mod-inside">
        <rect x={bx} y={by} width={bw} height={bh} />
      </clipPath>
      <path
        d={routes[which]}
        clipPath="url(#mod-inside)"
        fill="none"
        stroke={C.high}
        strokeWidth={STROKE}
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray="0.12 1.2"
        strokeDashoffset={0.12 - p * 1.24}
        filter="url(#lg-glow)"
      />
    </Stage>
  );
}

/* ------------------------------------------------------------ transistor */

function TransistorScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const step = 2;
  const k = Math.floor(t / step) + Math.floor(rand(seed, 3) * 2);
  const on = k % 2 === 1;
  const local = t - Math.floor(t / step) * step;
  const p = ease(local / 0.35);
  const g = on ? p : 1 - p; // gate level 0..1
  const cx = 1000,
    top = 430,
    bottom = 650;
  const show = appear(frame, 0, 30);
  const flow = -t * 1.6;
  const segGap = 26 * (1 - g);
  const segs = [0, 1, 2].map((i) => {
    const h = (bottom - top) / 3;
    return [top + i * h + segGap / 2, top + (i + 1) * h - segGap / 2];
  });
  const lit = (x: number) => `rgba(94,200,255,${x})`;
  return (
    <Stage>
      {/* Supply and ground */}
      <line
        x1={cx + 40}
        x2={cx + 200}
        y1={150}
        y2={150}
        stroke={C.ink}
        strokeWidth={8}
        strokeLinecap="round"
        opacity={show}
      />
      {[0, 1, 2].map((i) => (
        <line
          key={i}
          x1={cx + 120 - (60 - i * 20)}
          x2={cx + 120 + (60 - i * 20)}
          y1={930 + i * 20}
          y2={930 + i * 20}
          stroke={C.ink}
          strokeWidth={7}
          strokeLinecap="round"
          opacity={show}
        />
      ))}
      <path
        d={`M ${cx + 120} 150 V ${top + 20} H ${cx} M ${cx} ${bottom - 20} H ${cx + 120} V 930`}
        fill="none"
        stroke={C.wire}
        strokeWidth={STROKE}
        strokeLinejoin="round"
        {...drawOn(show)}
      />
      <path
        d={`M ${cx + 120} 150 V ${top + 20} H ${cx} M ${cx} ${bottom - 20} H ${cx + 120} V 930`}
        fill="none"
        stroke={lit(g * 0.95)}
        strokeWidth={STROKE}
        strokeLinejoin="round"
        strokeDasharray="18 26"
        strokeDashoffset={flow * 60}
        filter="url(#lg-glow)"
      />
      {segs.map(([a, b], i) => (
        <line
          key={i}
          x1={cx}
          x2={cx}
          y1={a}
          y2={b}
          stroke={g > 0.5 ? C.high : C.ink}
          strokeWidth={10}
          strokeLinecap="round"
          opacity={show}
        />
      ))}
      <line
        x1={cx - 50}
        x2={cx - 50}
        y1={top + 15}
        y2={bottom - 15}
        stroke={C.ink}
        strokeWidth={10}
        strokeLinecap="round"
        opacity={show}
      />
      <line
        x1={cx - 420 * show}
        x2={cx - 50}
        y1={(top + bottom) / 2}
        y2={(top + bottom) / 2}
        stroke={g > 0.5 ? C.warm : C.low}
        strokeWidth={STROKE}
        strokeLinecap="round"
        filter={g > 0.5 ? "url(#lg-glow)" : undefined}
      />
      <RollingBit
        x={cx - 500}
        y={(top + bottom) / 2}
        size={60}
        from={on ? 0 : 1}
        to={on ? 1 : 0}
        p={local / 0.3}
        litColor={C.warm}
      />
    </Stage>
  );
}

/* ---------------------------------------------------------------- fpga */

function FpgaScene({ seed }: { seed: number }) {
  const { frame, t } = useClock();
  const cols = 8,
    rows = 5,
    size = 120,
    pitch = 190;
  const ox = -((cols - 1) * pitch) / 2,
    oy = -((rows - 1) * pitch) / 2;
  const step = 2.2;
  const k = Math.floor(t / step);
  const local = t - k * step;
  // A route through 4 tiles, along the channels between them.
  const pick = (kk: number) =>
    Array.from({ length: 4 }, (_, i) => ({
      c: Math.floor(rand(seed + kk * 13, i * 2) * cols),
      r: Math.floor(rand(seed + kk * 13, i * 2 + 1) * rows),
    }));
  const tiles = pick(k);
  const pos = (c: number, r: number) => ({
    x: ox + c * pitch,
    y: oy + r * pitch,
  });
  let d = "";
  tiles.forEach((tile, i) => {
    const p = pos(tile.c, tile.r);
    if (!i) d = `M ${p.x} ${p.y}`;
    else {
      const q = pos(tiles[i - 1].c, tiles[i - 1].r);
      const mid = q.y + pitch / 2 > p.y ? q.y - pitch / 2 : q.y + pitch / 2;
      d += ` L ${q.x} ${mid} L ${p.x} ${mid} L ${p.x} ${p.y}`;
    }
  });
  const draw = clamp01(local / 1.2);
  const fade = 1 - clamp01((local - step + 0.4) / 0.4);
  const show = appear(frame, 0, 30);
  const tilt = 50 + Math.sin(t * 0.25) * 3;
  const spin = -18 + Math.sin(t * 0.18) * 6;
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        background: `radial-gradient(ellipse at 50% 48%, ${C.bgLift}, ${C.bg} 70%)`,
        perspective: "2200px",
        overflow: "hidden",
      }}
    >
      <div
        style={{
          position: "absolute",
          inset: 0,
          transform: `rotateX(${tilt}deg) rotateZ(${spin}deg) scale(1.05)`,
          transformOrigin: "50% 55%",
        }}
      >
        <Stage>
          <rect width={W} height={H} fill="transparent" />
          <g transform={`translate(${W / 2} ${H / 2})`}>
            {Array.from({ length: cols * rows }, (_, i) => {
              const c = i % cols,
                r = Math.floor(i / cols);
              const p = pos(c, r);
              const hit = tiles.findIndex((tl) => tl.c === c && tl.r === r);
              const lit = hit >= 0 && draw >= hit / 3 ? fade : 0;
              const a = appear(frame, (c + r) * 2, 20) * show;
              return (
                <g key={i} opacity={a}>
                  <rect
                    x={p.x - size / 2}
                    y={p.y - size / 2}
                    width={size}
                    height={size}
                    rx={14}
                    fill={
                      lit
                        ? `rgba(94,200,255,${0.16 * lit})`
                        : "rgba(255,255,255,0.03)"
                    }
                    stroke={lit ? C.high : "#3a4757"}
                    strokeWidth={5}
                  />
                  <rect
                    x={p.x - 22}
                    y={p.y - 22}
                    width={44}
                    height={44}
                    rx={6}
                    fill={lit ? C.high : C.wire}
                    opacity={lit ? lit : 1}
                  />
                </g>
              );
            })}
            <path
              d={d}
              fill="none"
              stroke={C.high}
              strokeWidth={STROKE}
              strokeLinecap="round"
              strokeLinejoin="round"
              opacity={fade}
              filter="url(#lg-glow)"
              {...drawOn(draw)}
            />
          </g>
        </Stage>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- entry */

/** The full-screen animation for a concept from the logic series. */
export function LogicScene({
  concept,
  seed,
}: {
  concept: LogicConceptId;
  seed: number;
}) {
  switch (concept) {
    case "bits":
      return <BitsScene seed={seed} />;
    case "binary-count":
      return <CountScene seed={seed} />;
    case "bus":
      return <BusScene seed={seed} />;
    case "gate-and":
      return <GateScene gate="and" seed={seed} />;
    case "gate-or":
      return <GateScene gate="or" seed={seed} />;
    case "gate-not":
      return <GateScene gate="not" seed={seed} />;
    case "gate-nand":
      return <GateScene gate="nand" seed={seed} />;
    case "gate-nor":
      return <GateScene gate="nor" seed={seed} />;
    case "gate-xor":
      return <GateScene gate="xor" seed={seed} />;
    case "mux":
      return <MuxScene seed={seed} />;
    case "adder":
      return <AdderScene seed={seed} />;
    case "clock":
      return <ClockScene />;
    case "timing":
      return <TimingScene seed={seed} />;
    case "analog-digital":
      return <AnalogDigitalScene seed={seed} />;
    case "analog-wave":
      return <AnalogWaveScene seed={seed} />;
    case "flip-flop":
      return <FlipFlopScene seed={seed} />;
    case "shift-register":
      return <ShiftScene seed={seed} />;
    case "fsm":
      return <FsmScene seed={seed} />;
    case "module":
      return <ModuleScene seed={seed} />;
    case "transistor":
      return <TransistorScene seed={seed} />;
    case "fpga":
      return <FpgaScene seed={seed} />;
  }
}

/**
 * A reference picture (a photo of the device being talked about) on top, with
 * the related animation running in the band beneath it.
 */
export function ReferenceLayout({
  image,
  children,
}: {
  image: string;
  children: ReactNode;
}) {
  const frame = useCurrentFrame();
  const { height } = useVideoConfig();
  const u = height / 1080;
  const enter = appear(frame, 0, 22);
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        background: `radial-gradient(ellipse at 50% 40%, ${C.bgLift}, ${C.bg} 70%)`,
      }}
    >
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          top: 50 * u,
          height: "54%",
          display: "flex",
          justifyContent: "center",
          opacity: enter,
          transform: `translateY(${(1 - enter) * 24 * u}px)`,
        }}
      >
        <Img
          alt=""
          src={image}
          style={{
            height: "100%",
            maxWidth: "80%",
            objectFit: "contain",
            borderRadius: 18 * u,
            boxShadow: `0 ${18 * u}px ${50 * u}px rgba(0,0,0,0.5)`,
          }}
        />
      </div>
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: "40%",
        }}
      >
        <div
          style={{
            position: "absolute",
            inset: 0,
            transform: "scale(1)",
            maskImage:
              "linear-gradient(90deg, transparent, black 8%, black 92%, transparent)",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
