import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { Team } from "@/lib/types";

export interface PlayerRow {
  id: string | null;
  name: string;
  team?: Team;
  cells: React.ReactNode[];
}

interface PlayerTableProps {
  headers: string[];
  rows: PlayerRow[];
  selected: string | null;
  onSelect: (id: string | null) => void;
}

/** One line for each player, to choose who the pitch next to it is about. */
export function PlayerTable({ headers, rows, selected, onSelect }: PlayerTableProps) {
  const { t } = useTranslation("matchDetail");
  return (
    <table className="w-full table-fixed self-start text-[12px]">
      <thead>
        <tr className="border-b border-border-subtle align-bottom text-[11px] text-text-tertiary">
          <th scope="col" className="w-2/5 px-2 py-2 text-left font-medium">
            {t("stats.player")}
          </th>
          {headers.map((header) => (
            <th key={header} scope="col" className="px-2 py-2 text-right font-medium">
              {header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map(({ id, name, team, cells }) => {
          const isSelected = id === selected;
          return (
            <tr
              key={id ?? ""}
              onClick={() => onSelect(id)}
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
                  {team !== undefined && <TeamDot team={team} />}
                  <span className="truncate">{name}</span>
                </button>
              </th>
              {cells.map((cell, index) => (
                <td
                  key={headers[index]}
                  className={cn(
                    "tabular px-2 py-2 text-right whitespace-nowrap",
                    index === 0 ? "text-text-primary" : "text-text-secondary",
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function TeamDot({ team }: { team: Team }) {
  return (
    <span
      aria-hidden="true"
      className={cn("h-2 w-2 shrink-0 rounded-full", team === 0 ? "bg-team-blue" : "bg-team-orange")}
    />
  );
}
