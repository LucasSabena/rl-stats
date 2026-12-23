import { memo, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { CarFront, Share2 } from "lucide-react";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { ShareModal } from "@/components/share/ShareModal";
import { winRateCard } from "@/lib/share/build";
import { useCustomBreakdown } from "@/hooks/useAnalytics";
import { carName } from "@/lib/carNames";
import type {
  AnalyticsPeriod,
  BreakdownBucket,
  DataScope,
  DateRange,
  MatchTypeFilter,
  PlaylistFilter,
} from "@/lib/types";
import { cn, formatBoost, formatNumber, formatSpeed } from "@/lib/utils";

interface CarsPanelProps {
  period: AnalyticsPeriod;
  playlist: PlaylistFilter;
  matchType: MatchTypeFilter;
  scope: DataScope;
  playerId: string | null;
  username: string;
  dateLabel: string;
  dateRange?: DateRange;
}

const DRIVING: { key: string; value: (car: BreakdownBucket) => string }[] = [
  { key: "avgSpeed", value: (car) => formatSpeed(car.avgSpeed ?? null) },
  {
    key: "boostPerMinute",
    value: (car) => (car.boostPerMinute == null ? "—" : formatNumber(Math.round(car.boostPerMinute))),
  },
  { key: "emptyPct", value: (car) => formatBoost(car.emptyPct ?? null) },
  { key: "airPct", value: (car) => formatBoost(car.airPct ?? null) },
];

/** "Which car do I play best with?": results and driving, car by car. */
export const CarsPanel = memo(function CarsPanel({
  period,
  playlist,
  matchType,
  scope,
  playerId,
  username,
  dateLabel,
  dateRange,
}: CarsPanelProps) {
  const { t } = useTranslation(["analytics", "common", "share"]);
  const [shareOpen, setShareOpen] = useState(false);

  const filters = useMemo(
    () => ({ playlist, matchType, scope, playerId, dateRange }),
    [playlist, matchType, scope, playerId, dateRange],
  );
  const { data, isLoading, isError, refetch } = useCustomBreakdown(period, "car", filters);
  const minSample = data?.minSample ?? 3;

  const cars = useMemo(
    () =>
      (data?.buckets ?? [])
        .slice(0, 8)
        .map((bucket) => ({ ...bucket, label: carName(bucket.label) ?? bucket.label })),
    [data],
  );

  const shareCard = useMemo(
    () =>
      data?.available
        ? winRateCard(
            { slug: "autos", title: t("share:breakdown.carTitle"), buckets: cars, minSample },
            { name: username, ids: new Set() },
            dateLabel,
            t,
          )
        : null,
    [data, cars, minSample, username, dateLabel, t],
  );

  if (isLoading) {
    return <Skeleton className="h-48 w-full rounded-lg" />;
  }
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
  if (!data?.available || cars.length === 0) {
    return null;
  }

  const head = "px-2 py-2 text-right font-medium whitespace-nowrap";
  const cell = "tabular px-2 py-2 text-right whitespace-nowrap";

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-2 text-sm font-semibold text-text-primary">
          <CarFront size={15} className="text-accent-primary" />
          {t("analytics:cars.title")}
        </h4>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={Share2}
          onClick={() => setShareOpen(true)}
          disabled={!shareCard}
          aria-label={t("common:buttons.share")}
        />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border-subtle text-[11px] text-text-tertiary">
              <th scope="col" className="py-2 pr-2 text-left font-medium">
                {t("analytics:cars.car")}
              </th>
              {["played", "winRate", "goals", ...DRIVING.map(({ key }) => key)].map((key) => (
                <th key={key} scope="col" className={head}>
                  {t(`analytics:cars.${key}`)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cars.map((car) => {
              const reliable = car.played >= minSample;
              return (
                <tr
                  key={car.key}
                  className={cn(
                    "border-b border-border-subtle/50 text-text-secondary last:border-0",
                    !reliable && "opacity-60",
                  )}
                >
                  <th scope="row" className="py-2 pr-2 text-left font-medium text-text-primary">
                    {car.label}
                  </th>
                  <td className={cell}>{car.played}</td>
                  <td
                    className={cn(
                      cell,
                      "font-semibold",
                      reliable
                        ? car.winRate >= 50
                          ? "text-accent-success"
                          : "text-accent-danger"
                        : "text-text-tertiary",
                    )}
                  >
                    {car.winRate}%
                  </td>
                  <td className={cell}>{formatNumber(car.avgGoals)}</td>
                  {DRIVING.map(({ key, value }) => (
                    <td key={key} className={cell}>
                      {value(car)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <ShareModal isOpen={shareOpen} onClose={() => setShareOpen(false)} card={shareCard} />
    </Card>
  );
});
