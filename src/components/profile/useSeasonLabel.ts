import { useTranslation } from "react-i18next";
import { seasonName } from "@/lib/rlstatsPage";

/** `S14`, or `OG 14` for the ones before the game went free to play. */
export function useSeasonLabel() {
  const { t } = useTranslation("pastMatches");
  return (season: number) => {
    const { number, legacy } = seasonName(season);
    return t(legacy ? "seasons.legacy" : "seasons.number", { number });
  };
}
