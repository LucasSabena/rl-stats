import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";
import { longestWinStreak, matchFacts, recapFacts, worstDeficit } from "./facts";
import type { MatchFactsInput, RecapFactsInput } from "./facts";

// Facts are asserted by key: the wording belongs to the locale files.
const t = ((key: string) => key.replace("share:facts.", "")) as unknown as TFunction;

const me = { goals: 0, assists: 0, saves: 0, demos: 0, score: 200, isMvp: false };
const match = (over: Partial<MatchFactsInput>): MatchFactsInput => ({
  won: true,
  overtime: false,
  ownScore: 3,
  rivalScore: 2,
  goals: [],
  me,
  ...over,
});
const recap = (over: Partial<RecapFactsInput>): RecapFactsInput => ({
  matches: 8,
  wins: 5,
  losses: 3,
  goals: 10,
  goalsConceded: 12,
  saves: 4,
  bestStreak: 2,
  bestMate: null,
  days: [],
  ...over,
});

describe("worstDeficit", () => {
  it("finds the deepest hole of the match", () => {
    expect(worstDeficit([false, false, true, true, true])).toEqual({ own: 0, rival: 2 });
    expect(worstDeficit([true, false, true])).toBeNull();
  });
});

describe("matchFacts", () => {
  it("only calls it a comeback when the match was won from two down", () => {
    const goals = [false, false, true, true, true];
    expect(matchFacts(match({ goals }), t)[0]).toBe("comeback");
    expect(matchFacts(match({ goals, won: false }), t)).not.toContain("comeback");
  });

  it("never celebrates a loss as a win", () => {
    const facts = matchFacts(
      match({ won: false, overtime: true, ownScore: 0, rivalScore: 6, me: { ...me, isMvp: true } }),
      t,
    );
    expect(facts).toEqual(["overtimeLoss", "mvpLoss"]);
  });

  it("always has something to say about a match you played", () => {
    expect(matchFacts(match({ won: false, ownScore: 0, rivalScore: 4 }), t)).toEqual(["score"]);
  });

  it("does not claim a result when the winner is unknown", () => {
    expect(matchFacts(match({ won: null, overtime: true, me: null }), t)).toEqual([]);
  });
});

describe("recapFacts", () => {
  it("is empty when nothing was played", () => {
    expect(recapFacts(recap({ matches: 0, wins: 0, losses: 0 }), t)).toEqual([]);
  });

  it("prefers unbeaten over a streak when there were no losses", () => {
    const facts = recapFacts(recap({ matches: 4, wins: 4, losses: 0, bestStreak: 4 }), t);
    expect(facts).toContain("unbeaten");
    expect(facts).not.toContain("streak");
  });

  it("names a best day only out of several played days", () => {
    const day = (label: string, wins: number, losses: number) => ({ label, wins, losses });
    expect(recapFacts(recap({ days: [day("a", 5, 1), day("b", 1, 2)] }), t)).not.toContain("bestDay");
    expect(
      recapFacts(recap({ days: [day("a", 5, 1), day("b", 1, 2), day("c", 3, 1)] }), t),
    ).toEqual(expect.arrayContaining(["winningDays", "bestDay"]));
  });
});

describe("longestWinStreak", () => {
  it("is broken by losses and draws", () => {
    expect(longestWinStreak(["win", "win", "loss", "win", "win", "win", "draw", "win"])).toBe(3);
    expect(longestWinStreak([])).toBe(0);
  });
});
