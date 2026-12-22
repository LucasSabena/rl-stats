import { describe, expect, it } from "vitest";
import type { YearRecap } from "@/lib/api";
import {
  arenaQuiz,
  buildStory,
  calendarDays,
  goalsQuiz,
  playStyle,
  recapToOpen,
  seasonShares,
} from "./story";

const recap = (over: Partial<YearRecap> = {}): YearRecap => ({
  year: 2026,
  firstDate: "2026-01-02",
  lastDate: "2026-12-20",
  matches: 100,
  wins: 55,
  losses: 45,
  playSeconds: 36_000,
  trainingSeconds: 0,
  points: 40_000,
  goals: 90,
  assists: 50,
  saves: 130,
  shots: 250,
  demos: 45,
  goalsAgainst: 80,
  mvps: 20,
  hatTricks: 4,
  overtimeMatches: 10,
  overtimeWins: 6,
  closeMatches: 30,
  closeWins: 16,
  nightMatches: 5,
  peopleMet: 300,
  days: [],
  longestDayRun: null,
  hours: [],
  weekdays: [],
  bestStreak: null,
  worstStreak: null,
  bestMatch: null,
  biggestWin: null,
  longestSession: null,
  mates: [],
  rivals: [],
  arenas: [],
  playlists: [],
  moods: [],
  mmr: [],
  ...over,
});

describe("story", () => {
  it("leaves out the chapters the year cannot tell", () => {
    expect(buildStory(recap({ goals: 0 }))).toEqual(["kickoff", "time", "style", "final"]);
    const full = buildStory(
      recap({
        bestStreak: { count: 6, from: "2026-02-01", to: "2026-02-02" },
        mates: [{ id: "a", name: "A", matches: 9, wins: 5 }],
      }),
    );
    expect(full).toEqual(["kickoff", "time", "goals", "style", "mates", "streak", "final"]);
  });

  it("opens by itself once, in December or when it was missed", () => {
    const entry = (year: number, seen = false, matches = 100) => ({
      seen,
      recap: recap({ year, matches }),
    });
    const december = new Date(2026, 11, 22);
    const march = new Date(2027, 2, 1);
    expect(recapToOpen([entry(2026)], december)?.year).toBe(2026);
    expect(recapToOpen([entry(2027), entry(2026)], march)?.year).toBe(2026);
    expect(recapToOpen([entry(2026, true)], december)).toBeNull();
    expect(recapToOpen([entry(2026, false, 4)], december)).toBeNull();
    // In November the year is not over: nobody is interrupted with half of it.
    expect(recapToOpen([entry(2026)], new Date(2026, 10, 30))).toBeNull();
  });

  it.each([5, 6, 17, 90, 1234])("offers four different amounts around %i goals", (goals) => {
    for (let matches = 100; matches < 104; matches++) {
      const quiz = goalsQuiz(recap({ goals, matches }));
      expect(new Set(quiz.options).size).toBe(4);
      expect(quiz.options).toContain(goals);
      expect(quiz.options.slice().sort((a, b) => a - b)).toEqual(quiz.options);
      expect(quiz.options[0]).toBeGreaterThan(0);
    }
  });

  it("joins the variants of an arena before asking about it", () => {
    const quiz = arenaQuiz(
      recap({
        arenas: [
          { key: "park_p", matches: 20, wins: 9 },
          { key: "stadium_p", matches: 12, wins: 6 },
          { key: "stadium_day_p", matches: 10, wins: 6 },
          { key: "farm_p", matches: 8, wins: 2 },
        ],
      }),
    );
    expect(quiz?.answer).toMatchObject({ name: "DFH Stadium", matches: 22, wins: 12 });
    expect(quiz?.options).toHaveLength(3);
    expect(quiz?.options).toContain(quiz?.answer);
  });

  it("does not ask when two arenas are tied", () => {
    const arenas = ["park_p", "farm_p", "cs_p"].map((key) => ({ key, matches: 5, wins: 3 }));
    expect(arenaQuiz(recap({ arenas }))).toBeNull();
  });

  it("names the style after what stands out", () => {
    expect(playStyle(recap({ goals: 180 }))).toBe("striker");
    expect(playStyle(recap({ saves: 260 }))).toBe("wall");
    expect(playStyle(recap({ demos: 120 }))).toBe("demolisher");
    expect(playStyle(recap())).toBe("allrounder");
  });

  it("splits the year into seasons without counting a day twice", () => {
    const days = ["2026-03-10", "2026-03-11", "2026-12-13", "2026-12-14"].map((key) => ({
      key,
      matches: 2,
      wins: 1,
    }));
    const shares = seasonShares(recap({ days }));
    expect(shares.map((share) => share.season.number)).toEqual([21, 22, 24, 25]);
    expect(shares.reduce((sum, share) => sum + share.matches, 0)).toBe(8);
  });

  it("lays the year out in weeks that start on Monday", () => {
    const days = calendarDays(recap({ days: [{ key: "2026-12-31", matches: 3, wins: 2 }] }));
    expect(days).toHaveLength(365);
    // January 1st 2026 was a Thursday.
    expect(days[0]).toMatchObject({ date: "2026-01-01", week: 0, weekday: 3 });
    expect(days.at(-1)).toMatchObject({ date: "2026-12-31", matches: 3, week: 52 });
    expect(calendarDays(recap({ year: 2028 }))).toHaveLength(366);
  });
});
