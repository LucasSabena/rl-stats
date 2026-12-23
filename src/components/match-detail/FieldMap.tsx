import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn, formatDuration, formatSpeed } from "@/lib/utils";
import { VIEW } from "@/lib/pitch";
import type { Goal, PlayerStats, Team } from "@/lib/types";
import { Pitch, VIEW_BOX } from "./field/Pitch";
import { PlayerTable } from "./field/PlayerTable";

const GOAL_MARK = 190;
/** How close the pointer has to be to a mark to show it. */
const REACH = 420;

interface Mark {
  id: string;
  x: number;
  y: number;
  radius: number;
  team: Team;
  isGoal: boolean;
  title: string;
  speed: number;
  detail: string[];
}

interface FieldMapProps {
  players: PlayerStats[];
  goals: Goal[];
  localPlayerId?: string | null;
}

/** Every touch on the ball and where each goal went in. */
export const FieldMap = memo(function FieldMap({
  players,
  goals,
  localPlayerId,
}: FieldMapProps) {
  const { t } = useTranslation("matchDetail");
  const rows = useMemo(
    () =>
      players
        .filter((player) => player.hits?.length)
        .sort((a, b) => a.team - b.team || b.score - a.score)
        .map((player) => ({ player, ...summarize([player]) })),
    [players],
  );
  // Undefined until somebody chooses: the local player may still be loading.
  const [picked, setPicked] = useState<string | null>();
  const wanted = picked === undefined ? localPlayerId : picked;
  const selected = rows.find((row) => row.player.id === wanted)?.player ?? null;
  const [hovered, setHovered] = useState<Mark | null>(null);

  const marks = useMemo<Mark[]>(() => {
    const touches = rows
      .filter(({ player }) => !selected || player === selected)
      .flatMap(({ player }) =>
        (player.hits ?? []).map(([x, y, z, , speed, clock], index) => ({
          id: `${player.id}-${index}`,
          x: y,
          y: -x,
          // Twice as strong, twice the area.
          radius: Math.max(60, 14 * Math.sqrt(speed)),
          team: player.team,
          isGoal: false,
          title: player.name,
          speed,
          detail: [
            clock === null
              ? t("fieldMap.overtime")
              : t("fieldMap.clock", { time: formatDuration(clock) }),
            // The ball rests with its center about a metre up.
            ...(z > 200 ? [t("fieldMap.height", { count: Math.round(z / 100) - 1 })] : []),
          ],
        })),
      )
      .sort((a, b) => b.radius - a.radius);
    const scored = goals.flatMap((goal) =>
      goal.location && (!selected || goal.scorerName === selected.name)
        ? [
            {
              id: `goal-${goal.id}`,
              x: goal.location[1],
              y: -goal.location[0],
              radius: GOAL_MARK,
              team: goal.scorerTeam,
              isGoal: true,
              title: t("fieldMap.goalBy", { name: goal.scorerName }),
              speed: goal.ballSpeed,
              detail: [],
            },
          ]
        : [],
    );
    return [...touches, ...scored];
  }, [rows, goals, selected, t]);

  if (rows.length === 0) return null;

  const findNearest = (event: React.PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const x = VIEW.x + ((event.clientX - box.left) / box.width) * VIEW.width;
    const y = VIEW.y + ((event.clientY - box.top) / box.height) * VIEW.height;
    let nearest: Mark | null = null;
    let best = REACH;
    for (const mark of marks) {
      const distance = Math.hypot(mark.x - x, mark.y - y);
      if (distance < best) {
        best = distance;
        nearest = mark;
      }
    }
    setHovered(nearest);
  };

  return (
      <div className="grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
        <div className="self-start">
          <div className="relative">
          <svg
            viewBox={VIEW_BOX}
            role="img"
            aria-label={t("field.tabs.touches")}
            className="block w-full"
            onPointerMove={findNearest}
            onPointerLeave={() => setHovered(null)}
          >
            <Pitch />
            {marks.map((mark) => {
              const shared = {
                className: cn(
                  mark.team === 0 ? "fill-team-blue" : "fill-team-orange",
                  mark === hovered ? "stroke-text-primary" : "stroke-bg-surface",
                ),
                fillOpacity: mark.isGoal ? 1 : 0.75,
                strokeWidth: 2,
                vectorEffect: "non-scaling-stroke" as const,
              };
              return mark.isGoal ? (
                <rect
                  key={mark.id}
                  x={mark.x - mark.radius / 2}
                  y={mark.y - mark.radius / 2}
                  width={mark.radius}
                  height={mark.radius}
                  transform={`rotate(45 ${mark.x} ${mark.y})`}
                  {...shared}
                />
              ) : (
                <circle key={mark.id} cx={mark.x} cy={mark.y} r={mark.radius} {...shared} />
              );
            })}
          </svg>
          {hovered && (
            <div
              className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full rounded-lg border border-border-highlight bg-bg-elevated px-2.5 py-1.5 text-[11px] whitespace-nowrap text-text-secondary shadow-lg"
              style={{
                left: `${((hovered.x - VIEW.x) / VIEW.width) * 100}%`,
                top: `${((hovered.y - hovered.radius - 80 - VIEW.y) / VIEW.height) * 100}%`,
              }}
            >
              <p className="text-[13px] font-semibold text-text-primary">
                {formatSpeed(hovered.speed || null)}
              </p>
              <p>{hovered.title}</p>
              {hovered.detail.length > 0 && (
                <p className="text-text-tertiary">{hovered.detail.join(" · ")}</p>
              )}
            </div>
          )}
          </div>
          <p className="mt-2 flex items-center gap-4 text-[11px] text-text-tertiary">
            <span className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-text-tertiary" />
              {t("fieldMap.touchLegend")}
            </span>
            <span className="flex items-center gap-1.5">
              <span aria-hidden="true" className="h-2.5 w-2.5 rotate-45 bg-text-tertiary" />
              {t("fieldMap.goalLegend")}
            </span>
          </p>
        </div>

        <PlayerTable
          headers={[t("fieldMap.strongest"), t("fieldMap.average"), t("fieldMap.rivalHalf")]}
          rows={[
            {
              id: null,
              name: t("fieldMap.everyone"),
              cells: cellsOf({ ...summarize(players), rivalHalf: null }),
            },
            ...rows.map(({ player, ...summary }) => ({
              id: player.id,
              name: player.name,
              team: player.team,
              cells: cellsOf(summary),
            })),
          ]}
          selected={selected?.id ?? null}
          onSelect={setPicked}
        />
      </div>
  );
});

interface Summary {
  strongest: number;
  average: number;
  /** Share of the touches past the half-way line, 0-100. */
  rivalHalf: number | null;
}

function summarize(players: PlayerStats[]): Summary {
  let strongest = 0;
  let total = 0;
  let count = 0;
  let forward = 0;
  for (const { team, hits } of players) {
    for (const [, y, , , speed] of hits ?? []) {
      strongest = Math.max(strongest, speed);
      total += speed;
      count += 1;
      // Blue attacks towards positive y.
      if (team === 0 ? y > 0 : y < 0) forward += 1;
    }
  }
  return {
    strongest,
    average: count ? total / count : 0,
    rivalHalf: count ? Math.round((forward / count) * 100) : null,
  };
}

function cellsOf({ strongest, average, rivalHalf }: Summary): string[] {
  return [
    formatSpeed(strongest),
    formatSpeed(average),
    rivalHalf === null ? "—" : `${rivalHalf}%`,
  ];
}
