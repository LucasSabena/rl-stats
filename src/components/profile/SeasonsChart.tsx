import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Card } from "@/components/ui/Card";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import type { SeasonHistory } from "@/lib/api";
import { formatDate } from "@/lib/utils";
import { useSeasonLabel } from "./useSeasonLabel";

/** Not blue nor orange, which are the teams. Told apart by color-blind people too. */
const LINES = {
  duel: "light-dark(#6a4ce2, #9887ef)",
  doubles: "light-dark(#f2a600, #d28e05)",
  standard: "light-dark(#00b894, #00a888)",
};
type ChartPlaylist = keyof typeof LINES;
const PLAYLISTS = Object.keys(LINES) as ChartPlaylist[];

type Point = { x: number } & Partial<Record<ChartPlaylist, number>>;

export function SeasonsChart({ history }: { history: SeasonHistory }) {
  const { t } = useTranslation("pastMatches");
  const label = useSeasonLabel();
  const [view, setView] = useState<"seasons" | "latest">("seasons");

  const bySeason = useMemo<Point[]>(
    () =>
      [...history.seasons].reverse().map(({ season, data }) => ({
        x: season,
        ...Object.fromEntries(
          data.ranks
            .filter(({ playlist }) => playlist in LINES)
            .map(({ playlist, mmr }) => [playlist, mmr]),
        ),
      })),
    [history],
  );
  const latest = useMemo(() => {
    const points = new Map<number, Point>();
    for (const { playlist, at, mmr } of history.ratings) {
      if (!(playlist in LINES)) continue;
      const x = Date.parse(at);
      points.set(x, { ...(points.get(x) ?? { x }), [playlist]: mmr });
    }
    return [...points.values()];
  }, [history]);

  const isLatest = view === "latest";
  const data = isLatest ? latest : bySeason;
  const xLabel = (x: number) => (isLatest ? formatDate(x) : label(x));

  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-text-primary">{t("seasons.chart.title")}</h3>
        {latest.length > 1 && (
          <SegmentedControl
            size="sm"
            aria-label={t("seasons.chart.title")}
            value={view}
            onChange={setView}
            options={[
              { value: "seasons", label: t("seasons.chart.seasons") },
              { value: "latest", label: t("seasons.chart.latest") },
            ]}
          />
        )}
      </div>
      <div className="h-64 w-full">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} margin={{ top: 4, right: 12, left: -12, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="var(--color-border-subtle)" />
            <XAxis
              dataKey="x"
              type={isLatest ? "number" : "category"}
              domain={isLatest ? ["dataMin", "dataMax"] : undefined}
              tick={{ fontSize: 11, fill: "var(--color-text-tertiary)" }}
              tickFormatter={xLabel}
              minTickGap={16}
            />
            <YAxis
              domain={["auto", "auto"]}
              tick={{ fontSize: 11, fill: "var(--color-text-tertiary)" }}
              axisLine={false}
              tickLine={false}
              width={52}
            />
            <Tooltip
              contentStyle={{
                background: "var(--color-bg-panel)",
                border: "1px solid var(--color-border-subtle)",
                borderRadius: 8,
                fontSize: 12,
              }}
              itemStyle={{ color: "var(--color-text-primary)" }}
              labelStyle={{ color: "var(--color-text-secondary)" }}
              labelFormatter={xLabel}
            />
            <Legend
              iconType="circle"
              iconSize={8}
              formatter={(name: string) => (
                <span className="text-xs text-text-secondary">{name}</span>
              )}
            />
            {PLAYLISTS.map((playlist) => (
              <Line
                key={playlist}
                dataKey={playlist}
                name={t(`playlists.${playlist}`)}
                stroke={LINES[playlist]}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4 }}
                connectNulls
                isAnimationActive={false}
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}
