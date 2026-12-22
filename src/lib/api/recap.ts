import { invokeCommand } from "./core";

export interface RecapTally {
  key: string;
  matches: number;
  wins: number;
}

export interface RecapPerson {
  id: string;
  name: string;
  matches: number;
  wins: number;
}

/** Dates are local calendar days, `YYYY-MM-DD`. */
export interface RecapStreak {
  count: number;
  from: string;
  to: string;
}

export interface RecapMatch {
  /** Null once data retention removed the match. */
  matchId: number | null;
  date: string;
  won: boolean | null;
  scoreFor: number;
  scoreAgainst: number;
  overtime: boolean;
  arena: string | null;
  points: number;
  goals: number;
  assists: number;
  saves: number;
}

export interface RecapMmr {
  playlist: string;
  start: number;
  end: number;
  peak: number;
  peakDate: string;
  points: [date: string, mmr: number][];
}

export interface YearRecap {
  year: number;
  firstDate: string;
  lastDate: string;
  matches: number;
  wins: number;
  losses: number;
  playSeconds: number;
  trainingSeconds: number;
  points: number;
  goals: number;
  assists: number;
  saves: number;
  shots: number;
  demos: number;
  goalsAgainst: number;
  mvps: number;
  hatTricks: number;
  overtimeMatches: number;
  overtimeWins: number;
  closeMatches: number;
  closeWins: number;
  nightMatches: number;
  peopleMet: number;
  days: RecapTally[];
  longestDayRun: RecapStreak | null;
  /** By hour of the day, 0-23. */
  hours: number[];
  /** Monday first. */
  weekdays: number[];
  bestStreak: RecapStreak | null;
  worstStreak: RecapStreak | null;
  bestMatch: RecapMatch | null;
  biggestWin: RecapMatch | null;
  longestSession: { date: string; matches: number; wins: number; seconds: number } | null;
  mates: RecapPerson[];
  rivals: RecapPerson[];
  arenas: RecapTally[];
  playlists: RecapTally[];
  moods: RecapTally[];
  mmr: RecapMmr[];
}

export interface YearRecapEntry {
  seen: boolean;
  recap: YearRecap;
}

/** Every year with matches, newest first. */
export async function getYearRecaps(): Promise<YearRecapEntry[]> {
  return invokeCommand("get_year_recaps", {});
}

export async function markRecapSeen(year: number): Promise<void> {
  return invokeCommand("mark_recap_seen", { year });
}
