import type { TFunction } from "i18next";

/**
 * Picks what is worth saying about a match or a stretch of matches.
 *
 * Each rule only fires on something that really happened, so a card headline
 * is always true and specific. They used to be drawn at random from a list of
 * jokes, and a 0-6 could be shared as "this IS Rocket League".
 */

export interface MatchFactsInput {
  won: boolean | null;
  overtime: boolean;
  ownScore: number;
  rivalScore: number;
  /** Team of each goal in order; true when it was ours. */
  goals: boolean[];
  me: { goals: number; assists: number; saves: number; demos: number; score: number; isMvp: boolean } | null;
}

/** Largest deficit we came back from, or null when we never trailed. */
export function worstDeficit(goals: boolean[]): { own: number; rival: number } | null {
  let own = 0;
  let rival = 0;
  let worst: { own: number; rival: number } | null = null;
  for (const ours of goals) {
    if (ours) own += 1;
    else rival += 1;
    if (rival - own > (worst ? worst.rival - worst.own : 0)) worst = { own, rival };
  }
  return worst;
}

export function matchFacts(input: MatchFactsInput, t: TFunction): string[] {
  const { won, me, ownScore, rivalScore } = input;
  const facts: string[] = [];
  const deficit = worstDeficit(input.goals);

  if (won && deficit && deficit.rival - deficit.own >= 2) {
    facts.push(t("share:facts.comeback", { score: `${deficit.own}–${deficit.rival}` }));
  }
  if (me && me.goals === 3) facts.push(t("share:facts.hatTrick"));
  if (me && me.goals > 3) facts.push(t("share:facts.goals", { count: me.goals }));
  if (me && me.saves >= 4) facts.push(t("share:facts.saves", { count: me.saves }));
  if (input.overtime && won !== null) {
    facts.push(t(won ? "share:facts.overtimeWin" : "share:facts.overtimeLoss"));
  }
  if (me?.isMvp) {
    facts.push(t(won === false ? "share:facts.mvpLoss" : "share:facts.mvp", { score: me.score }));
  }
  if (won && rivalScore === 0) facts.push(t("share:facts.cleanSheet"));
  if (won && ownScore - rivalScore >= 4) facts.push(t("share:facts.blowout"));
  if (me && ownScore >= 2) {
    const involved = Math.min(me.goals + me.assists, ownScore);
    if (involved === ownScore) facts.push(t("share:facts.allGoals"));
    else if (involved / ownScore >= 0.5) {
      facts.push(t("share:facts.someGoals", { involved, total: ownScore }));
    }
  }
  if (me && me.demos >= 4) facts.push(t("share:facts.demos", { count: me.demos }));
  if (facts.length === 0 && Math.abs(ownScore - rivalScore) === 1 && won !== null) {
    facts.push(t(won ? "share:facts.closeWin" : "share:facts.closeLoss"));
  }
  if (me && facts.length === 0) facts.push(t("share:facts.score", { score: me.score }));
  return facts;
}

export interface RecapFactsInput {
  matches: number;
  wins: number;
  losses: number;
  goals: number;
  goalsConceded: number | null;
  saves: number;
  bestStreak: number;
  bestMate: { name: string; wins: number; losses: number } | null;
  days: { label: string; wins: number; losses: number }[];
}

export function recapFacts(input: RecapFactsInput, t: TFunction): string[] {
  const { matches, wins, losses } = input;
  const facts: string[] = [];
  if (matches === 0) return facts;

  if (losses === 0 && wins >= 3) facts.push(t("share:facts.unbeaten", { count: wins }));
  if (input.bestStreak >= 3 && losses > 0) {
    facts.push(t("share:facts.streak", { count: input.bestStreak }));
  }
  const mate = input.bestMate;
  if (mate && mate.wins >= 3 && mate.wins > mate.losses) {
    facts.push(t("share:facts.mate", { name: mate.name, record: `${mate.wins}–${mate.losses}` }));
  }
  if (input.days.length >= 3) {
    const winning = input.days.filter((day) => day.wins > day.losses);
    if (winning.length * 2 > input.days.length) {
      facts.push(t("share:facts.winningDays", { count: winning.length, total: input.days.length }));
    }
    const best = [...winning].sort((a, b) => b.wins - b.losses - (a.wins - a.losses))[0];
    if (best && best.wins >= 2) {
      facts.push(t("share:facts.bestDay", { day: best.label, record: `${best.wins}–${best.losses}` }));
    }
  }
  if (input.goalsConceded !== null && input.goals - input.goalsConceded >= 5) {
    facts.push(t("share:facts.goalDifference", { value: input.goals - input.goalsConceded }));
  }
  facts.push(t("share:facts.goalsInMatches", { goals: input.goals, matches }));
  if (input.saves >= matches * 2) facts.push(t("share:facts.savesInMatches", { saves: input.saves, matches }));
  return facts;
}

/** Longest run of wins in playing order. */
export function longestWinStreak(results: ("win" | "loss" | "draw" | null)[]): number {
  let best = 0;
  let run = 0;
  for (const result of results) {
    run = result === "win" ? run + 1 : 0;
    best = Math.max(best, run);
  }
  return best;
}
