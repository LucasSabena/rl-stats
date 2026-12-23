import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { formatNumber } from "@/lib/utils";
import type { PlayerStats } from "@/lib/types";
import { positionHeat, positioning, territory, touchHeat, type Phase, type Tank } from "./heat";
import { HeatPitch } from "./HeatPitch";
import { PlayerTable } from "./PlayerTable";
import { isSameAccount, type Track } from "./track";

const LAYOUT = "grid gap-4 lg:grid-cols-[minmax(0,3fr)_minmax(20rem,2fr)]";
const PHASES: Phase[] = ["all", "attack", "defense"];
const TANKS: Tank[] = ["all", "boost", "empty"];

/** Where each player was, second by second. */
export function PositionHeatMap({ track, localId }: { track: Track; localId?: string }) {
  const { t } = useTranslation("matchDetail");
  const [picked, setPicked] = useState<string | null>(null);
  const [phase, setPhase] = useState<Phase>("all");
  const [tank, setTank] = useState<Tank>("all");

  const rows = useMemo(
    () =>
      track.players
        .map((player, index) => ({ ...player, stats: positioning(track, index) }))
        .filter((player) => player.stats !== null)
        .sort((a, b) => a.team - b.team),
    [track],
  );
  const id =
    picked ?? rows.find((row) => localId && isSameAccount(row.id, localId))?.id ?? rows[0]?.id;
  const player = track.players.findIndex((candidate) => candidate.id === id);
  const grid = useMemo(
    () => (player === -1 ? null : positionHeat(track, player, phase, tank)),
    [track, player, phase, tank],
  );
  const [blueShare, orangeShare] = useMemo(() => territory(track), [track]);
  if (!grid) return null;
  const { name, team } = track.players[player];

  return (
    <div className={LAYOUT}>
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <SegmentedControl
            size="sm"
            aria-label={t("field.heat.phase")}
            value={phase}
            onChange={setPhase}
            options={PHASES.map((value) => ({ value, label: t(`field.heat.phases.${value}`) }))}
          />
          <SegmentedControl
            size="sm"
            aria-label={t("field.heat.tank")}
            value={tank}
            onChange={setTank}
            options={TANKS.map((value) => ({ value, label: t(`field.heat.tanks.${value}`) }))}
          />
        </div>
        <HeatPitch
          grid={grid}
          label={t("field.heat.label", { name })}
          attacks={team === 0 ? "right" : "left"}
        />
      </div>

      <div className="flex flex-col gap-5">
        <PlayerTable
          headers={["defense", "middle", "attack", "behindBall", "toBall"].map((key) =>
            t(`field.heat.${key}`),
          )}
          rows={rows.map(({ stats, ...row }) => ({
            ...row,
            cells: stats
              ? [
                  `${stats.defense}%`,
                  `${stats.middle}%`,
                  `${stats.attack}%`,
                  `${stats.behindBall}%`,
                  `${formatNumber(Math.round(stats.toBall))}\u00a0m`,
                ]
              : [],
          }))}
          selected={id ?? null}
          onSelect={setPicked}
        />
        <div>
          <p className="mb-1.5 text-[11px] text-text-tertiary">{t("field.heat.territory")}</p>
          <div className="flex h-2 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
            <span className="bg-team-blue" style={{ width: `${blueShare}%` }} />
            <span className="flex-1 bg-team-orange" />
          </div>
          <p className="tabular mt-1.5 flex justify-between text-[12px] text-text-secondary">
            <span>
              {t("teams.blue")} {blueShare}%
            </span>
            <span>
              {orangeShare}% {t("teams.orange")}
            </span>
          </p>
        </div>
      </div>
    </div>
  );
}

/** Without a replay, the touches are all there is to tell where they played. */
export function TouchHeatMap({ players, localId }: { players: PlayerStats[]; localId?: string }) {
  const { t } = useTranslation("matchDetail");
  const [picked, setPicked] = useState<string | null>(null);
  const rows = useMemo(
    () =>
      players
        .filter((player) => player.hits?.length)
        .sort((a, b) => a.team - b.team || b.score - a.score),
    [players],
  );
  const player = rows.find((row) => row.id === (picked ?? localId)) ?? rows[0];
  const grid = useMemo(() => touchHeat(player?.hits ?? []), [player]);
  if (!player) return null;

  return (
    <div className={LAYOUT}>
      <HeatPitch
        grid={grid}
        label={t("field.heat.touchLabel", { name: player.name })}
        attacks={player.team === 1 ? "left" : "right"}
      />
      <PlayerTable
        headers={[t("field.heat.touches"), t("fieldMap.rivalHalf")]}
        rows={rows.map(({ id, name, team, hits = [] }) => {
          const forward = (hits ?? []).filter(([, y]) => (team === 1 ? y < 0 : y > 0)).length;
          const count = hits?.length ?? 0;
          return { id, name, team, cells: [count, `${Math.round((forward / count) * 100)}%`] };
        })}
        selected={player.id}
        onSelect={setPicked}
      />
    </div>
  );
}
