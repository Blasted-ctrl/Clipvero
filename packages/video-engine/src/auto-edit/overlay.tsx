import {
  Img,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { MediaMap } from "../composition";
import type { FormulaId, Overlay } from "./plan";

/**
 * Pictures over the screen recording: an image from the creator's library or
 * a built-in formula card, in a framed panel on the right (where Roblox
 * Studio's Explorer sits, so the script on the left stays readable). It
 * slides in, stays while the creator talks about it, and fades out. Sizes
 * are designed at 1080 lines and scale with the output.
 */
const sans = "Arial, sans-serif";
const serif = "'Cambria Math', 'Times New Roman', serif";
const BLUE = "#4aa8ff",
  ORANGE = "#ff9f43",
  GREEN = "#3ddc84",
  INK = "#e8edf3",
  MUTED = "#a9b4c4";

export function OverlayCard({
  overlay,
  media,
  frames,
}: {
  overlay: Overlay;
  media: MediaMap;
  frames: number;
}) {
  const frame = useCurrentFrame();
  const { fps, height } = useVideoConfig();
  const u = height / 1080;
  const enter = spring({ frame, fps, config: { damping: 16 } });
  const out = interpolate(frame, [frames - 10, frames], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const image =
    overlay.image && media[overlay.image] ? media[overlay.image] : null;
  if (!image && !overlay.formula) return null;
  return (
    <div
      style={{
        position: "absolute",
        right: 40 * u,
        top: 110 * u,
        width: "40%",
        padding: 22 * u,
        borderRadius: 22 * u,
        background: "rgba(12,17,24,0.94)",
        border: `${2 * u}px solid rgba(255,255,255,0.12)`,
        boxShadow: `0 ${18 * u}px ${50 * u}px rgba(0,0,0,0.5)`,
        fontFamily: sans,
        opacity: out,
        transform: `translateX(${(1 - enter) * 110}%)`,
      }}
    >
      {image ? (
        <Img
          src={image.src}
          style={{
            width: "100%",
            maxHeight: 560 * u,
            objectFit: "contain",
            borderRadius: 12 * u,
            background: "white",
          }}
        />
      ) : overlay.formula ? (
        <FormulaCard formula={overlay.formula} u={u} />
      ) : null}
      {overlay.caption ? (
        <div
          style={{
            color: INK,
            fontSize: 34 * u,
            fontWeight: 700,
            marginTop: 16 * u,
            lineHeight: 1.25,
          }}
        >
          {overlay.caption}
        </div>
      ) : null}
    </div>
  );
}

/** Built-in formula cards, drawn from the frame number. */
function FormulaCard({ formula, u }: { formula: FormulaId; u: number }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (formula !== "dot-product") return null;
  const second = spring({ frame: frame - 14, fps, config: { damping: 16 } });
  // The angle between the vectors opens and closes slowly, so cos θ and the
  // product's sign can be read off the picture.
  const theta = ((25 + 55 * (1 - Math.cos(frame / 45))) * Math.PI) / 180;
  const ox = 70,
    oy = 190,
    la = 230,
    lb = 170;
  const bx = ox + lb * Math.cos(-theta),
    by = oy + lb * Math.sin(-theta);
  const arc = 60;
  const cos = Math.cos(theta);
  return (
    <div style={{ color: INK }}>
      <div style={{ fontSize: 30 * u, color: MUTED, fontWeight: 700 }}>
        DOT PRODUCT
      </div>
      <div style={{ fontFamily: serif, fontSize: 46 * u, marginTop: 10 * u }}>
        a · b = a<sub>x</sub>b<sub>x</sub> + a<sub>y</sub>b<sub>y</sub> + a
        <sub>z</sub>b<sub>z</sub>
      </div>
      <div
        style={{
          fontFamily: serif,
          fontSize: 50 * u,
          marginTop: 12 * u,
          opacity: second,
          color: GREEN,
        }}
      >
        a · b = |a| |b| cos θ
      </div>
      <svg
        viewBox="0 0 400 230"
        style={{ width: "100%", marginTop: 10 * u, opacity: second }}
      >
        <defs>
          {[
            ["ah", BLUE],
            ["bh", ORANGE],
          ].map(([id, color]) => (
            <marker
              key={id}
              id={id}
              markerWidth="8"
              markerHeight="8"
              refX="6"
              refY="4"
              orient="auto"
            >
              <path d="M0,0 L8,4 L0,8 z" fill={color} />
            </marker>
          ))}
        </defs>
        <path
          d={`M ${ox + arc} ${oy} A ${arc} ${arc} 0 0 0 ${ox + arc * Math.cos(-theta)} ${oy + arc * Math.sin(-theta)}`}
          fill="none"
          stroke={MUTED}
          strokeWidth="3"
        />
        <text
          x={ox + (arc + 18) * Math.cos(-theta / 2)}
          y={oy + (arc + 18) * Math.sin(-theta / 2) + 8}
          fill={MUTED}
          fontSize="24"
          fontFamily={serif}
        >
          θ
        </text>
        <line
          x1={ox}
          y1={oy}
          x2={ox + la}
          y2={oy}
          stroke={BLUE}
          strokeWidth="6"
          markerEnd="url(#ah)"
        />
        <line
          x1={ox}
          y1={oy}
          x2={bx}
          y2={by}
          stroke={ORANGE}
          strokeWidth="6"
          markerEnd="url(#bh)"
        />
        <text x={ox + la + 12} y={oy + 8} fill={BLUE} fontSize="28">
          a
        </text>
        <text x={bx + 10} y={by} fill={ORANGE} fontSize="28">
          b
        </text>
        <text x="250" y="60" fill={INK} fontSize="24" fontFamily={sans}>
          cos θ = {cos.toFixed(2)}
        </text>
      </svg>
    </div>
  );
}
