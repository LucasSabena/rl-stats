import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn, formatDuration, formatSpeed } from "@/lib/utils";
import type { Goal, PlayerStats, Team } from "@/lib/types";

// The pitch seen from above, in game units, with the blue goal on the left.
const HALF_LENGTH = 5120;
const HALF_WIDTH = 4096;
const CORNER = 1152;
const GOAL_DEPTH = 880;
const GOAL_HALF_WIDTH = 893;
const VIEW = { x: -6160, y: -4256, width: 12320, height: 8512 };
const OUTLINE = [
  [HALF_LENGTH - CORNER, -HALF_WIDTH],
  [HALF_LENGTH, CORNER - HALF_WIDTH],
  [HALF_LENGTH, HALF_WIDTH - CORNER],
  [HALF_LENGTH - CORNER, HALF_WIDTH],
  [CORNER - HALF_LENGTH, HALF_WIDTH],
  [-HALF_LENGTH, HALF_WIDTH - CORNER],
  [-HALF_LENGTH, CORNER - HALF_WIDTH],
  [CORNER - HALF_LENGTH, -HALF_WIDTH],
].join(" ");
/** Modes played on another pitch: these positions would land nowhere. */
const OTHER_PITCH = /^(hoops|shattershot|throwback)/i;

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
  arena: string | null;
  localPlayerId?: string | null;
}

/** Every touch on the ball and where each goal went in. */
export const FieldMap = memo(function FieldMap({
  players,
  goals,
  arena,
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

  if (rows.length === 0 || OTHER_PITCH.test(arena ?? "")) return null;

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
    <section className="overflow-hidden rounded-lg border border-border-subtle bg-bg-surface">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border-subtle px-4 py-2.5">
        <h3 className="micro-label">{t("fieldMap.title")}</h3>
        <p className="flex items-center gap-4 text-[11px] text-text-tertiary">
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full bg-text-tertiary" />
            {t("fieldMap.touchLegend")}
          </span>
          <span className="flex items-center gap-1.5">
            <span aria-hidden="true" className="h-2.5 w-2.5 rotate-45 bg-text-tertiary" />
            {t("fieldMap.goalLegend")}
          </span>
        </p>
      </header>

      <div className="grid gap-4 p-4 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]">
        <div className="relative self-start">
          <svg
            viewBox={`${VIEW.x} ${VIEW.y} ${VIEW.width} ${VIEW.height}`}
            role="img"
            aria-label={t("fieldMap.title")}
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

        <table className="w-full table-fixed self-start text-[12px]">
          <thead>
            <tr className="border-b border-border-subtle align-bottom text-[11px] text-text-tertiary">
              <th scope="col" className="w-2/5 px-2 py-2 text-left font-medium">
                {t("stats.player")}
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                {t("fieldMap.strongest")}
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                {t("fieldMap.average")}
              </th>
              <th scope="col" className="px-2 py-2 text-right font-medium">
                {t("fieldMap.rivalHalf")}
              </th>
            </tr>
          </thead>
          <tbody>
            <Row
              name={t("fieldMap.everyone")}
              isSelected={!selected}
              onSelect={() => setPicked(null)}
              {...summarize(players)}
              rivalHalf={null}
            />
            {rows.map(({ player, ...summary }) => (
              <Row
                key={player.id}
                name={player.name}
                team={player.team}
                isSelected={player === selected}
                onSelect={() => setPicked(player.id)}
                {...summary}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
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

function Row({
  name,
  team,
  isSelected,
  onSelect,
  strongest,
  average,
  rivalHalf,
}: Summary & {
  name: string;
  team?: Team;
  isSelected: boolean;
  onSelect: () => void;
}) {
  return (
    <tr
      onClick={onSelect}
      className={cn(
        "cursor-pointer border-b border-border-subtle/50 transition-colors hover:bg-bg-hover",
        isSelected && "bg-accent-primary-muted",
      )}
    >
      <th scope="row" className="px-2 py-2 text-left font-medium">
        <button
          type="button"
          aria-pressed={isSelected}
          className="flex w-full min-w-0 items-center gap-2 text-text-primary"
        >
          {team !== undefined && (
            <span
              aria-hidden="true"
              className={cn(
                "h-2 w-2 shrink-0 rounded-full",
                team === 0 ? "bg-team-blue" : "bg-team-orange",
              )}
            />
          )}
          <span className="truncate">{name}</span>
        </button>
      </th>
      <td className="tabular px-2 py-2 text-right whitespace-nowrap text-text-primary">
        {formatSpeed(strongest)}
      </td>
      <td className="tabular px-2 py-2 text-right whitespace-nowrap text-text-secondary">
        {formatSpeed(average)}
      </td>
      <td className="tabular px-2 py-2 text-right text-text-secondary">
        {rivalHalf === null ? "—" : `${rivalHalf}%`}
      </td>
    </tr>
  );
}

function Pitch() {
  const line = { strokeWidth: 1, vectorEffect: "non-scaling-stroke" as const };
  return (
    <g aria-hidden="true">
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
      <polygon points={OUTLINE} className="fill-bg-panel stroke-border-default" {...line} />
      <line y1={-HALF_WIDTH} y2={HALF_WIDTH} className="stroke-border-default" {...line} />
      <circle r={920} className="fill-none stroke-border-default" {...line} />
    </g>
  );
}
