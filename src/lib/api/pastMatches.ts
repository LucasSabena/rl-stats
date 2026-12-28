import { invokeCommand } from "./core";
import type { SeasonData } from "../rlstatsPage";

export type ImportSource = "replay" | "ballchasing";
export type ImportErrorCode = "invalidKey" | "blocked" | "unreachable" | "storage";

export interface ImportProgress {
  source: ImportSource | null;
  running: boolean;
  /** New recordings found, and how many were read. */
  total: number;
  done: number;
  added: number;
  /** Matches the history already had. */
  linked: number;
  unusable: number;
  notMine: number;
  otherAccounts: { primaryId: string; name: string; matches: number }[];
  /** The site asked to stop calling until then. */
  waitingUntil: string | null;
  error: ImportErrorCode | null;
}

export interface HistoryImportStatus {
  progress: ImportProgress;
  totals: { added: number; linked: number; oldest: string | null; newest: string | null };
  folders: string[];
  replays: number;
  hasBallchasingKey: boolean;
}

export interface MatchOrigin {
  source: ImportSource;
  sourceId: string;
  /** The source did not say in which time zone it was played. */
  timeApproximate: boolean;
}

export interface SeasonHistory {
  /** `Steam|7656…`, as the address of the rlstats.net profile. */
  account: string;
  /** Newest first. */
  seasons: { season: number; data: SeasonData }[];
  /** Oldest first. */
  ratings: { playlist: string; at: string; mmr: number }[];
}

/** Totals of the whole account. Dates are plain days (`2016-07-20`). */
export interface EpicTotals {
  matches: number;
  firstMatch: string;
  lastMatch: string | null;
  daysPlayed: number | null;
  ranked: number | null;
  duel: number | null;
  doubles: number | null;
  standard: number | null;
  soloStandard: number | null;
  premiumPasses: number | null;
  trades: number | null;
  cratesOpened: number | null;
  items: number | null;
  itemsEver: number | null;
  /** Day Epic took the numbers. */
  updated: string | null;
}

export async function getHistoryImport(): Promise<HistoryImportStatus> {
  return invokeCommand("get_history_import", {});
}

/** Without a folder, the ones the game saves replays to. */
export async function importReplays(folder?: string): Promise<void> {
  return invokeCommand("import_replays", { folder: folder ?? null });
}

/** Without a key, the one saved the last time. */
export async function importBallchasing(key?: string): Promise<void> {
  return invokeCommand("import_ballchasing", { key: key ?? null });
}

export async function stopHistoryImport(): Promise<void> {
  return invokeCommand("stop_history_import", {});
}

export async function forgetBallchasingKey(): Promise<void> {
  return invokeCommand("forget_ballchasing_key", {});
}

/** Returns how many matches there were. */
export async function removeImportedMatches(): Promise<number> {
  return invokeCommand("remove_imported_matches", {}, { timeoutMs: 0 });
}

export async function getMatchOrigin(matchId: number): Promise<MatchOrigin | null> {
  return invokeCommand("get_match_origin", { matchId });
}

/** Where everything was during a match. Empty when it has no replay. */
export async function getMatchTrack(matchId: number): Promise<ArrayBuffer> {
  const data = await invokeCommand<ArrayBuffer | number[]>("get_match_track", { matchId });
  // Without its custom protocol, Tauri sends bytes as plain numbers.
  return Array.isArray(data) ? Uint8Array.from(data).buffer : data;
}

export async function getSeasonHistories(): Promise<SeasonHistory[]> {
  return invokeCommand("get_season_histories", {});
}

export async function saveSeasonHistory(history: SeasonHistory): Promise<void> {
  return invokeCommand("save_season_history", { history });
}

export async function deleteSeasonHistory(account: string): Promise<void> {
  return invokeCommand("delete_season_history", { account });
}

export async function getEpicTotals(): Promise<EpicTotals | null> {
  return invokeCommand("get_epic_totals", {});
}

/** Fails with `notAReport` when the file is not the PDF Epic sends. */
export async function saveEpicReport(file: File): Promise<void> {
  const pdf = Array.from(new Uint8Array(await file.arrayBuffer()));
  return invokeCommand("save_epic_report", { pdf });
}

export async function deleteEpicTotals(): Promise<void> {
  return invokeCommand("delete_epic_totals", {});
}
