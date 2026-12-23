import {
  CENTER_CIRCLE,
  GOAL_DEPTH,
  GOAL_HALF_WIDTH,
  HALF_LENGTH,
  HALF_WIDTH,
  OUTLINE,
  VIEW,
} from "@/lib/pitch";

export const VIEW_BOX = `${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`;
const POINTS = OUTLINE.join(" ");

/** The pitch from above, inside an svg with `VIEW_BOX`. */
export function Pitch({ part = "all" }: { part?: "all" | "floor" | "lines" }) {
  const line = { strokeWidth: 1, vectorEffect: "non-scaling-stroke" as const };
  return (
    <g aria-hidden="true">
      {part !== "lines" && (
        <>
          {([-1, 1] as const).map((side) => (
            <rect
              key={side}
              x={side === -1 ? -HALF_LENGTH - GOAL_DEPTH : HALF_LENGTH}
              y={-GOAL_HALF_WIDTH}
              width={GOAL_DEPTH}
              height={GOAL_HALF_WIDTH * 2}
              className={
                side === -1
                  ? "fill-team-blue-bg stroke-team-blue"
                  : "fill-team-orange-bg stroke-team-orange"
              }
              {...line}
            />
          ))}
          <polygon points={POINTS} className="fill-bg-panel" />
        </>
      )}
      {part !== "floor" && (
        <g className="fill-none stroke-border-highlight">
          <polygon points={POINTS} {...line} />
          <line y1={-HALF_WIDTH} y2={HALF_WIDTH} {...line} />
          <circle r={CENTER_CIRCLE} {...line} />
        </g>
      )}
    </g>
  );
}
