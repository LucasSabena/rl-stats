import { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { DataTable, type DataTableColumn } from "@/components/ui/DataTable";
import { PlayerLink } from "@/components/ui/PlayerLink";
import { carName } from "@/lib/carNames";
import { formatBoost, formatNumber, formatSpeed } from "@/lib/utils";
import type { PlayerStats } from "@/lib/types";

/** Boost and movement of every car the game let us see. */
export const DrivingTable = memo(function DrivingTable({ players }: { players: PlayerStats[] }) {
  const { t } = useTranslation("matchDetail");
  const rows = useMemo(
    () =>
      players.flatMap(({ id, name, car, speed, boostAmount, telemetry }) => {
        if (!telemetry) return [];
        const share = (seconds: number) => Math.round((seconds / telemetry.seconds) * 100);
        return [
          {
            ...telemetry,
            id,
            name,
            car: carName(car),
            topSpeed: speed ?? 0,
            avgBoost: boostAmount ?? 0,
            supersonic: share(telemetry.supersonicSeconds),
            air: share(telemetry.airSeconds),
            empty: share(telemetry.emptySeconds),
            full: share(telemetry.fullSeconds),
          },
        ];
      }),
    [players],
  );
  if (rows.length === 0) return null;

  type Row = (typeof rows)[number];
  const column = (key: keyof Row & string, format: (value: number) => string) => ({
    key,
    header: t(`driving.${key}`),
    sortable: true,
    className: "tabular whitespace-nowrap",
    render: (row: Row) => format(row[key] as number),
  });
  const columns: DataTableColumn<Row>[] = [
    {
      key: "name",
      header: t("stats.player"),
      sortable: true,
      render: (row) => (
        <div className="min-w-0">
          <PlayerLink player={row.id} name={row.name} className="font-medium text-text-primary" />
          {row.car && (
            <p className="max-w-36 truncate text-[11px] text-text-tertiary" title={row.car}>
              {row.car}
            </p>
          )}
        </div>
      ),
    },
    column("avgSpeed", formatSpeed),
    column("topSpeed", formatSpeed),
    column("distance", (metres) => `${formatNumber(Math.round(metres / 100) / 10)}\u00a0km`),
    column("supersonic", formatBoost),
    column("air", formatBoost),
    column("avgBoost", formatBoost),
    column("boostUsed", formatNumber),
    column("boostCollected", formatNumber),
    column("empty", formatBoost),
    column("full", formatBoost),
  ];

  return (
    <div>
      <h3 className="micro-label mb-4">{t("driving.title")}</h3>
      <DataTable columns={columns} data={rows} keyExtractor={(row) => row.id} />
      {rows.length < players.length && (
        <p className="mt-2 text-[11px] text-text-tertiary">{t("driving.note")}</p>
      )}
    </div>
  );
});
