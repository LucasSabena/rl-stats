import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { pressure, type Moment, type Track } from "./track";

const SLICES = 160;

interface TimelineProps {
  track: Track;
  goals: Moment[];
  onSeek: (t: number) => void;
  /** The replay moves these two on every frame, without rendering. */
  input: React.Ref<HTMLInputElement>;
  playhead: React.Ref<HTMLDivElement>;
}

/** The whole match to jump around: who was pushing, and the goals. */
export const Timeline = memo(function Timeline({
  track,
  goals,
  onSeek,
  input,
  playhead,
}: TimelineProps) {
  const { t } = useTranslation("matchDetail");
  const last = track.samples - 1;
  const area = useMemo(() => {
    const values = pressure(track, SLICES);
    const points = values.map((value, i) => `${i},${(-value * 1.4).toFixed(3)}`);
    return `0,0 ${points.join(" ")} ${SLICES - 1},0`;
  }, [track]);

  return (
    <div className="relative h-14">
      <input
        ref={input}
        type="range"
        min={0}
        max={last}
        step={1}
        defaultValue={0}
        aria-label={t("field.replay.timeline")}
        onChange={(event) => onSeek(event.currentTarget.valueAsNumber)}
        className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
      />
      <div className="absolute inset-x-0 top-3 bottom-0 overflow-hidden rounded-md bg-bg-panel peer-focus-visible:outline-2 peer-focus-visible:outline-[var(--accent)]">
        <svg
          viewBox={`0 -1 ${SLICES - 1} 2`}
          preserveAspectRatio="none"
          className="h-full w-full"
          aria-hidden="true"
        >
          {([0, 1] as const).map((team) => (
            <g key={team}>
              <clipPath id={`pressure-${team}`}>
                <rect x={0} y={team === 0 ? -1 : 0} width={SLICES} height={1} />
              </clipPath>
              <polygon
                points={area}
                clipPath={`url(#pressure-${team})`}
                className={team === 0 ? "fill-team-blue" : "fill-team-orange"}
                fillOpacity={0.45}
              />
            </g>
          ))}
          <line
            x2={SLICES}
            className="stroke-border-default"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      </div>
      {goals.map((goal) => (
        <div
          key={goal.at}
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0"
          style={{ left: `${(goal.at / last) * 100}%` }}
        >
          <span
            className={cn(
              "absolute top-0 left-0 h-2.5 w-2.5 -translate-x-1/2 rounded-full",
              goal.team === 0 ? "bg-team-blue" : "bg-team-orange",
            )}
          />
          <span
            className={cn(
              "absolute top-3 bottom-0 left-0 w-px",
              goal.team === 0 ? "bg-team-blue" : "bg-team-orange",
            )}
          />
        </div>
      ))}
      <div ref={playhead} aria-hidden="true" className="pointer-events-none absolute inset-0">
        <span className="absolute top-2 -bottom-0.5 left-0 w-0.5 -translate-x-1/2 rounded-full bg-text-primary" />
      </div>
    </div>
  );
});
