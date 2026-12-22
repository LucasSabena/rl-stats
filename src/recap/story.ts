import type { RecapTally, YearRecap, YearRecapEntry } from "@/lib/api";
import { getArenaDisplayName } from "@/lib/arenaMap";
import { RL_SEASONS, type RlSeason } from "@/lib/seasons";
import { formatLocalDateKey } from "@/lib/utils";

/**
 * What the recap tells and in which order, without a word about how it looks.
 * A chapter only makes it in when the year has enough to say about it.
 */
export type SlideId =
  | "kickoff"
  | "time"
  | "calendar"
  | "seasons"
  | "goals"
  | "style"
  | "mates"
  | "arenas"
  | "streak"
  | "mmr"
  | "mood"
  | "match"
  | "final";

/** Fewer matches than this and the year does not have a story yet. */
export const MIN_MATCHES = 10;

const DAY_MS = 86_400_000;

const parseDay = (date: string) => new Date(`${date}T12:00:00`);

export const percent = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 100) : 0;

/** Stable per year: replaying it must not move the right answers around. */
const seedOf = (recap: YearRecap) => (recap.year * 7 + recap.goals * 3 + recap.matches) >>> 0;

export function isReady(recap: YearRecap): boolean {
  return recap.matches >= MIN_MATCHES;
}

/** The year can still change: it is this one. */
export function isOpen(recap: YearRecap, today = new Date()): boolean {
  return recap.year === today.getFullYear();
}

/**
 * The recap that opens by itself. December brings the one of the year; the
 * rest of the year, whoever missed it still gets the last one, once.
 */
export function recapToOpen(entries: YearRecapEntry[], today = new Date()): YearRecap | null {
  const year = today.getMonth() === 11 ? today.getFullYear() : today.getFullYear() - 1;
  const entry = entries.find(({ recap }) => recap.year === year);
  return entry && !entry.seen && isReady(entry.recap) ? entry.recap : null;
}

export interface GoalsQuiz {
  options: number[];
  answer: number;
}

/** Four amounts in ascending order, the real one somewhere among them. */
export function goalsQuiz(recap: YearRecap): GoalsQuiz {
  const ladders = [
    [1, 1.31, 1.68, 2.13],
    [0.71, 1, 1.36, 1.77],
    [0.54, 0.76, 1, 1.33],
    [0.44, 0.61, 0.81, 1],
  ];
  const place = seedOf(recap) % ladders.length;
  const options: number[] = [];
  for (const step of ladders[place]) {
    // With few goals the steps round to the same number: push them apart.
    const value = Math.round(recap.goals * step);
    options.push(Math.max(value, (options.at(-1) ?? -1) + 1));
  }
  const drift = options[place] - recap.goals;
  return { options: options.map((value) => value - drift), answer: recap.goals };
}

export interface ArenaStat extends RecapTally {
  name: string;
}

/** Day, night and weather variants of an arena are the same place. */
export function arenaStats(recap: YearRecap): ArenaStat[] {
  const byName = new Map<string, ArenaStat>();
  for (const arena of recap.arenas) {
    const name = getArenaDisplayName(arena.key).replace(/\s*\(.*\)$/, "");
    const found = byName.get(name);
    if (found) {
      found.matches += arena.matches;
      found.wins += arena.wins;
    } else {
      byName.set(name, { ...arena, name });
    }
  }
  return [...byName.values()].sort((a, b) => b.wins - a.wins || b.matches - a.matches);
}

export interface ArenaQuiz {
  options: ArenaStat[];
  answer: ArenaStat;
}

export function arenaQuiz(recap: YearRecap): ArenaQuiz | null {
  const [answer, ...others] = arenaStats(recap);
  if (!answer || others.length < 2 || answer.wins === others[0].wins) return null;
  const options = others.slice(0, 2);
  options.splice(seedOf(recap) % 3, 0, answer);
  return { options, answer };
}

export type PlayStyle = "striker" | "playmaker" | "wall" | "demolisher" | "allrounder";

/** What a match usually leaves on the scoreboard, to tell what stands out. */
const USUAL = { goals: 0.9, assists: 0.5, saves: 1.3, demos: 0.45 };

export function playStyle(recap: YearRecap): PlayStyle {
  const per = Math.max(recap.matches, 1);
  const ranked = (
    [
      ["striker", recap.goals / per / USUAL.goals],
      ["playmaker", recap.assists / per / USUAL.assists],
      ["wall", recap.saves / per / USUAL.saves],
      ["demolisher", recap.demos / per / USUAL.demos],
    ] as [PlayStyle, number][]
  ).sort((a, b) => b[1] - a[1]);
  const [first, second] = ranked;
  return first[1] < second[1] * 1.08 ? "allrounder" : first[0];
}

export interface SeasonShare {
  season: RlSeason;
  matches: number;
  wins: number;
}

/** The seasons of the year that were actually played, oldest first. */
export function seasonShares(recap: YearRecap): SeasonShare[] {
  return RL_SEASONS.map((season) => {
    const days = recap.days.filter(
      ({ key }) =>
        key >= season.startDate && (season.endEstimated === true || key <= season.endDate),
    );
    return {
      season,
      matches: days.reduce((sum, day) => sum + day.matches, 0),
      wins: days.reduce((sum, day) => sum + day.wins, 0),
    };
  }).filter((share) => share.matches > 0);
}

export interface CalendarDay {
  date: string;
  /** Column and row of a Monday-first calendar with one column per week. */
  week: number;
  weekday: number;
  matches: number;
  wins: number;
}

export function calendarDays(recap: YearRecap): CalendarDay[] {
  const played = new Map(recap.days.map((day) => [day.key, day]));
  const first = parseDay(`${recap.year}-01-01`);
  const offset = (first.getDay() + 6) % 7;
  const out: CalendarDay[] = [];
  for (let index = 0; ; index++) {
    const date = new Date(first.getTime() + index * DAY_MS);
    if (date.getFullYear() !== recap.year) return out;
    const key = formatLocalDateKey(date);
    const day = played.get(key);
    out.push({
      date: key,
      week: Math.floor((index + offset) / 7),
      weekday: (index + offset) % 7,
      matches: day?.matches ?? 0,
      wins: day?.wins ?? 0,
    });
  }
}

export function busiestDay(recap: YearRecap): RecapTally | null {
  return recap.days.reduce<RecapTally | null>(
    (best, day) => (!best || day.matches > best.matches ? day : best),
    null,
  );
}

export const indexOfMax = (values: number[]) => values.indexOf(Math.max(...values));

/** Rated matches by mood, worst first, only when there is a pattern to tell. */
export function moodTotal(recap: YearRecap): number {
  return recap.moods.reduce((sum, mood) => sum + mood.matches, 0);
}

/** The ladder with most to show, if any playlist has a line worth drawing. */
export function mainMmr(recap: YearRecap) {
  return recap.mmr.find((line) => line.points.length >= 5) ?? null;
}

export function buildStory(recap: YearRecap): SlideId[] {
  const chapters: [SlideId, boolean][] = [
    ["kickoff", true],
    ["time", true],
    ["calendar", recap.days.length >= 5],
    ["seasons", seasonShares(recap).length >= 2],
    ["goals", recap.goals >= 5],
    ["style", true],
    ["mates", recap.mates.length > 0],
    ["arenas", arenaQuiz(recap) !== null],
    ["streak", (recap.bestStreak?.count ?? 0) >= 3],
    ["mmr", mainMmr(recap) !== null],
    ["mood", moodTotal(recap) >= 5],
    ["match", recap.bestMatch !== null],
    ["final", true],
  ];
  return chapters.filter(([, tell]) => tell).map(([id]) => id);
}
