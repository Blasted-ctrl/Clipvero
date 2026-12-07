import { interpolate, spring, useCurrentFrame, useVideoConfig } from "remotion";

/**
 * Original concept animation: the dot product as a game developer uses it.
 * A top-down baseplate with an NPC and a player circling it; the NPC's look
 * vector and the unit vector toward the player are dotted every frame, and
 * the readout shows whether the player is in front (within 60 degrees).
 * Everything derives from the frame number, so preview and render agree.
 */
const W = 1920,
  H = 1080;
const sans = "Arial, sans-serif";
/** Radius of the 60-degree view cone, kept inside the baseplate. */
const CONE = 330;
const mono = "Consolas, 'Courier New', monospace";
const BLUE = "#4aa8ff",
  ORANGE = "#ff9f43",
  GREEN = "#3ddc84",
  RED = "#ff5c5c",
  INK = "#e8edf3",
  MUTED = "#8a96a8";

export function DotProductScene({ title }: { title: string }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const enter = spring({ frame, fps, config: { damping: 18 } });
  // Player angle relative to where the NPC looks: sweeps from in front to
  // behind and back over six seconds.
  const t = frame / fps;
  const theta = (150 * Math.sin((2 * Math.PI * t) / 6) * Math.PI) / 180;
  const dot = Math.cos(theta);
  const inFront = dot > 0.5;

  // Baseplate geometry (left side).
  const cx = 560,
    cy = 600,
    radius = 300;
  const look = { x: 0, y: -1 }; // NPC looks "up" the screen
  const toPlayer = { x: Math.sin(theta), y: -Math.cos(theta) };
  const player = { x: cx + toPlayer.x * radius, y: cy + toPlayer.y * radius };
  const arrow = 200;
  const arcR = 90;
  const arcEnd = {
    x: cx + toPlayer.x * arcR,
    y: cy + toPlayer.y * arcR,
  };
  const sweep = theta >= 0 ? 1 : 0;
  const cone = (deg: number) => {
    const a = (deg * Math.PI) / 180;
    return `${cx + Math.sin(a) * CONE},${cy - Math.cos(a) * CONE}`;
  };

  const barX = 1080,
    barW = 680,
    barY = 830;
  const marker = barX + ((dot + 1) / 2) * barW;
  const threshold = barX + ((0.5 + 1) / 2) * barW;
  const show = (delay: number) =>
    interpolate(frame, [delay, delay + 12], [0, 1], {
      extrapolateLeft: "clamp",
      extrapolateRight: "clamp",
    });

  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      style={{ width: "100%", height: "100%", background: "#0f141b" }}
    >
      <defs>
        <pattern
          id="studs"
          width="60"
          height="60"
          patternUnits="userSpaceOnUse"
        >
          <rect width="60" height="60" fill="#18212c" />
          <rect
            x="1"
            y="1"
            width="58"
            height="58"
            fill="none"
            stroke="#223041"
            strokeWidth="2"
          />
        </pattern>
        {[
          ["look", BLUE],
          ["to", ORANGE],
        ].map(([id, color]) => (
          <marker
            key={id}
            id={`head-${id}`}
            viewBox="0 0 10 10"
            refX="8"
            refY="5"
            markerWidth="5"
            markerHeight="5"
            orient="auto-start-reverse"
          >
            <path d="M0,0 L10,5 L0,10 z" fill={color} />
          </marker>
        ))}
      </defs>

      <text
        x={80}
        y={110}
        fill={INK}
        fontFamily={sans}
        fontSize={64}
        fontWeight={700}
        opacity={enter}
      >
        {title}
      </text>
      <text
        x={80}
        y={175}
        fill={MUTED}
        fontFamily={mono}
        fontSize={38}
        opacity={show(8)}
      >
        a · b = |a| |b| cos θ
      </text>

      <g opacity={enter}>
        <rect
          x={120}
          y={230}
          width={880}
          height={780}
          rx={24}
          fill="url(#studs)"
        />
        <path
          d={`M ${cx} ${cy} L ${cone(-60)} A ${CONE} ${CONE} 0 0 1 ${cone(60)} Z`}
          fill={inFront ? GREEN : BLUE}
          opacity={0.12}
        />
        <path
          d={`M ${cx} ${cy - arcR} A ${arcR} ${arcR} 0 0 ${sweep} ${arcEnd.x} ${arcEnd.y}`}
          fill="none"
          stroke={INK}
          strokeWidth={4}
          opacity={0.7}
        />
        <text
          x={cx + (theta >= 0 ? 24 : -60)}
          y={cy - arcR - 16}
          fill={INK}
          fontFamily={sans}
          fontSize={30}
        >
          θ
        </text>
        <line
          x1={cx}
          y1={cy}
          x2={cx + look.x * arrow}
          y2={cy + look.y * arrow}
          stroke={BLUE}
          strokeWidth={10}
          markerEnd="url(#head-look)"
        />
        <line
          x1={cx}
          y1={cy}
          x2={cx + toPlayer.x * arrow}
          y2={cy + toPlayer.y * arrow}
          stroke={ORANGE}
          strokeWidth={10}
          markerEnd="url(#head-to)"
          opacity={show(10)}
        />
        <rect
          x={cx - 36}
          y={cy - 36}
          width={72}
          height={72}
          rx={10}
          fill="#c9d3df"
          stroke="#0f141b"
          strokeWidth={4}
        />
        <text
          x={cx}
          y={cy + 80}
          fill={MUTED}
          fontFamily={sans}
          fontSize={26}
          textAnchor="middle"
        >
          NPC
        </text>
        <rect
          x={player.x - 30}
          y={player.y - 30}
          width={60}
          height={60}
          rx={10}
          fill={ORANGE}
          stroke="#0f141b"
          strokeWidth={4}
        />
        <text
          x={player.x}
          y={player.y + 66}
          fill={ORANGE}
          fontFamily={sans}
          fontSize={26}
          textAnchor="middle"
        >
          Player
        </text>
        <text x={160} y={985} fill={BLUE} fontFamily={mono} fontSize={28}>
          LookVector
        </text>
        <text x={400} y={985} fill={ORANGE} fontFamily={mono} fontSize={28}>
          dir (unit)
        </text>
      </g>

      <g opacity={show(14)}>
        <rect
          x={1040}
          y={230}
          width={800}
          height={420}
          rx={24}
          fill="#151c26"
        />
        {[
          ["local", " dir = (player.Position - npc.Position).Unit"],
          ["local", " facing = npc.CFrame.LookVector:Dot(dir)"],
          ["if", " facing > 0.5 then"],
          ["", "  -- in front: within 60° of where it looks"],
          ["end", ""],
        ].map(([kw, rest], i) => (
          <text
            key={i}
            x={1075}
            y={310 + i * 70}
            fontFamily={mono}
            fontSize={24}
          >
            <tspan fill="#c792ea">{kw}</tspan>
            <tspan fill={i === 3 ? MUTED : INK}>{rest}</tspan>
          </text>
        ))}
      </g>

      <g opacity={show(20)}>
        <text x={1080} y={740} fill={INK} fontFamily={mono} fontSize={44}>
          facing ={" "}
          <tspan fill={inFront ? GREEN : RED} fontWeight={700}>
            {dot.toFixed(2)}
          </tspan>
        </text>
        <text
          x={1760}
          y={740}
          fill={inFront ? GREEN : RED}
          fontFamily={sans}
          fontSize={40}
          fontWeight={700}
          textAnchor="end"
        >
          {inFront ? "IN FRONT" : dot > 0 ? "TO THE SIDE" : "BEHIND"}
        </text>
        <rect
          x={barX}
          y={barY}
          width={barW}
          height={16}
          rx={8}
          fill="#26313f"
        />
        <rect
          x={threshold}
          y={barY}
          width={barX + barW - threshold}
          height={16}
          rx={8}
          fill={GREEN}
          opacity={0.35}
        />
        <circle cx={marker} cy={barY + 8} r={18} fill={inFront ? GREEN : RED} />
        {[
          [-1, barX],
          [0, barX + barW / 2],
          [0.5, threshold],
          [1, barX + barW],
        ].map(([label, x]) => (
          <text
            key={label}
            x={x}
            y={barY + 62}
            fill={MUTED}
            fontFamily={mono}
            fontSize={26}
            textAnchor="middle"
          >
            {label}
          </text>
        ))}
      </g>
    </svg>
  );
}
