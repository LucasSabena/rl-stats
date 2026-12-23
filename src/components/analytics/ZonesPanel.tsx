import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Clapperboard, Map as MapIcon } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { HeatPitch } from "@/components/match-detail/field/HeatPitch";
import { usePositionHeat } from "@/hooks/useMatchTrack";
import type { AnalyticsPeriod, DateRange, MatchTypeFilter, PlaylistFilter } from "@/lib/types";

interface ZonesPanelProps {
  period: AnalyticsPeriod;
  playlist: PlaylistFilter;
  matchType: MatchTypeFilter;
  playerId: string | null;
  dateRange?: DateRange;
}

const THIRDS = ["defense", "middle", "attack"] as const;

/** Where the player spends their time, over every match with a replay. */
export const ZonesPanel = memo(function ZonesPanel({
  period,
  playlist,
  matchType,
  playerId,
  dateRange,
}: ZonesPanelProps) {
  const { t } = useTranslation(["analytics", "matchDetail"]);
  const filters = useMemo(
    () => ({ playlist, matchType, playerId, dateRange }),
    [playlist, matchType, playerId, dateRange],
  );
  const { data, isLoading, isError, refetch } = usePositionHeat(period, filters);
  const heat = useMemo(() => {
    if (!data) return null;
    const { columns, rows, seconds } = data;
    const thirds = [0, 0, 0];
    seconds.forEach((amount, index) => {
      thirds[Math.floor((((index % columns) + 0.5) / columns) * 3)] += amount;
    });
    const total = thirds[0] + thirds[1] + thirds[2];
    return {
      grid: { columns, rows, cells: seconds },
      total,
      shares: thirds.map((sum) => Math.round((sum / (total || 1)) * 100)),
    };
  }, [data]);

  if (isLoading) return <Skeleton className="h-80 w-full rounded-lg" />;
  if (isError) {
    return (
      <Card className="flex items-center justify-between gap-3 p-4">
        <p className="text-xs text-accent-danger">{t("analytics:panelError.message")}</p>
        <Button variant="secondary" size="sm" onClick={() => void refetch()}>
          {t("analytics:panelError.retry")}
        </Button>
      </Card>
    );
  }
  if (!data || !heat) return null;

  const title = (
    <h4 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
      <MapIcon size={15} className="text-accent-primary" />
      {t("analytics:zones.title")}
    </h4>
  );
  if (data.matches === 0) {
    return (
      <Card>
        {title}
        <p className="mt-2 flex items-center gap-2 text-xs text-text-tertiary">
          <Clapperboard size={14} className="shrink-0" aria-hidden="true" />
          {t("analytics:zones.empty")}
        </p>
      </Card>
    );
  }

  return (
    <Card>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        {title}
        <p className="tabular text-[11px] text-text-tertiary">
          {t("analytics:zones.sample", {
            count: data.matches,
            minutes: Math.round(heat.total / 60),
          })}
        </p>
      </div>
      <div className="grid items-center gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <HeatPitch grid={heat.grid} label={t("analytics:zones.title")} attacks="right" />
        <dl className="flex flex-col gap-4">
          {THIRDS.map((third, index) => (
            <div key={third}>
              <div className="mb-1.5 flex items-baseline justify-between">
                <dt className="text-xs text-text-secondary">{t(`analytics:zones.${third}`)}</dt>
                <dd className="tabular text-lg font-semibold text-text-primary">
                  {heat.shares[index]}%
                </dd>
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-bg-panel" aria-hidden="true">
                <div
                  className="h-full rounded-full bg-accent-primary"
                  style={{ width: `${heat.shares[index]}%` }}
                />
              </div>
            </div>
          ))}
        </dl>
      </div>
    </Card>
  );
});
