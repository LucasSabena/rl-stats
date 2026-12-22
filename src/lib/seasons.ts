import type { DateRange } from "./types";

/**
 * Rocket League competitive season calendar (free-to-play numbering, which
 * restarted at Season 1 in September 2020).
 *
 * Psyonix does not expose a seasons API, so the table is maintained by hand:
 * append the row of the new season. Each season ends when the next one
 * starts, so there is no second date to keep in step.
 */
export interface RlSeason {
  number: number;
  /** First day of the season, `YYYY-MM-DD`. */
  startDate: string;
  /** Last day that belongs to the season, inclusive. */
  endDate: string;
  /** The season is still open and `endDate` is only the expected one. */
  endEstimated?: boolean;
  /** Light and deep color of its emblem (see `SeasonEmblem`). */
  colors: [string, string];
  /** The arena it brought, when we ship a picture of it. */
  arena: string | null;
}

type SeasonRow = [startDate: string, light: string, deep: string, arena: string | null];

/**
 * One row per season, in order. Themes and arenas come from the announcement
 * of each one; names live in `common:seasons.names`.
 */
const SEASONS: SeasonRow[] = [
  ["2020-09-23", "#5aa9ff", "#1b3b9c", null], // 1
  ["2020-12-09", "#ff4fd8", "#4a1fb8", "music_p"], // 2
  ["2021-04-07", "#ff5a4d", "#8e1226", "stadium_race_day_p"], // 3
  ["2021-08-11", "#f0a04b", "#8a3d14", "outlaw_p"], // 4
  ["2021-11-17", "#9b6bff", "#23136b", "arc_darc_p"], // 5
  ["2022-03-09", "#ffd23f", "#e0431f", "neotokyo_toon_p"], // 6
  ["2022-06-15", "#ffd987", "#8a5a12", "utopiastadium_lux_p"], // 7
  ["2022-09-07", "#4fd6b8", "#125a6b", "street_p"], // 8
  ["2022-12-07", "#ff7a3d", "#1c5fc4", "fni_stadium_p"], // 9
  ["2023-03-08", "#5fd9a0", "#146a58", "outlaw_oasis_p"], // 10
  ["2023-06-07", "#ff8f6b", "#b0286e", "ff_dusk_p"], // 11
  ["2023-09-06", "#4dff9e", "#0b4a3a", "neotokyo_hax_p"], // 12
  ["2023-12-06", "#6fd0ff", "#5b3fc0", "eurostadium_dusk_p"], // 13
  ["2024-03-06", "#48d1e8", "#0f4c8a", "underwater_grs_p"], // 14
  ["2024-06-05", "#ff5fa2", "#5a1f8f", "beach_night_grs_p"], // 15
  ["2024-09-04", "#a8d15a", "#23472d", "woods_night_p"], // 16
  ["2024-12-04", "#ff6ad5", "#3427a8", "neotokyo_arcade_p"], // 17
  ["2025-03-14", "#8fe388", "#1f7a6c", "uf_day_p"], // 18
  ["2025-06-18", "#ffc94d", "#1d4fb5", "stadium_10a_p"], // 19
  ["2025-09-17", "#ff9d5c", "#a3327a", "mall_day_p"], // 20
  ["2025-12-10", "#7fa8ff", "#33306e", "paname_dusk_p"], // 21
  ["2026-03-11", "#ff6b57", "#2b3f9e", null], // 22
  ["2026-06-10", "#6fe07a", "#0f6b46", null], // 23
  ["2026-09-23", "#d7ff3f", "#3b3f46", null], // 24
  ["2026-12-14", "#ffe08a", "#6b2fb3", null], // 25
];

/** Day the running season is expected to close: the end of its Rocket Pass. */
const EXPECTED_END = "2027-03-18";

/** Seasons go live in the morning of a day that already counts as the new one. */
function dayBefore(date: string): string {
  const day = new Date(`${date}T12:00:00`);
  day.setDate(day.getDate() - 1);
  return toLocalDateString(day);
}

export const RL_SEASONS: RlSeason[] = SEASONS.map(([startDate, light, deep, arena], index) => {
  const next = SEASONS[index + 1];
  return {
    number: index + 1,
    startDate,
    colors: [light, deep],
    arena,
    ...(next ? { endDate: dayBefore(next[0]) } : { endDate: EXPECTED_END, endEstimated: true }),
  };
});

export function seasonByNumber(number: number): RlSeason | undefined {
  return RL_SEASONS.find((season) => season.number === number);
}

function toLocalDateString(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** The season that contains `date` (defaults to today), if any. */
export function currentSeason(date: Date = new Date()): RlSeason | undefined {
  const today = toLocalDateString(date);
  // The latest one that has started: past its expected end the last season is
  // still the current one until its successor is added to the table.
  return RL_SEASONS.filter((season) => season.startDate <= today).at(-1);
}

export function seasonDateRange(season: RlSeason): DateRange {
  return { startDate: season.startDate, endDate: season.endDate };
}
