/**
 * What a share card says, independent of how it is drawn.
 *
 * Builders (`build.ts`) turn app data into one of these cards and the
 * renderers in `cards/` lay them out for each format, so a card never has to
 * guess what a pre-formatted "stat" string meant.
 */

export type ShareFormat = "story" | "post" | "wide";

export const SHARE_FORMATS: Record<ShareFormat, { width: number; height: number }> = {
  story: { width: 1080, height: 1920 },
  post: { width: 1080, height: 1350 },
  wide: { width: 1600, height: 900 },
};

export type ShareResult = "win" | "loss" | "draw";

export interface ShareStatItem {
  label: string;
  value: string;
  /** Small line under the label, e.g. a per-match average. */
  detail?: string;
}

interface ShareCardBase {
  /** Used for the downloaded file name. */
  slug: string;
  date: string;
  /**
   * Things worth saying about this card, strongest first. The first one is
   * the headline by default; the share dialog lets the user pick another or
   * write their own.
   */
  facts: string[];
  /** Other people named on the card; empty when there is nobody to hide. */
  names: string[];
}

export interface SharePlayerRow {
  name: string;
  team: 0 | 1;
  score: number;
  goals: number;
  assists: number;
  saves: number;
  isLocal: boolean;
}

export interface ShareGoal {
  /** 0-1 position along the match. */
  at: number;
  team: 0 | 1;
  clock: string;
  isLocal: boolean;
}

export interface MatchCard extends ShareCardBase {
  kind: "match";
  result: ShareResult | null;
  resultLabel: string;
  /** Mode, arena, duration: "Ranked · Doubles · Utopia Coliseum · 6:12". */
  meta: string;
  arenaImage: string | null;
  /** The local player's side; blue when it is unknown. */
  ownTeam: 0 | 1;
  ownScore: number;
  rivalScore: number;
  goals: ShareGoal[];
  players: SharePlayerRow[];
  me: {
    name: string;
    isMvp: boolean;
    stats: ShareStatItem[];
    rank: { iconUrl: string; label: string; mmr: number } | null;
  } | null;
  columns: { score: string; goals: string; assists: string; saves: string };
  /** Stand-in for hidden names: "Jugador 1". */
  anonymousLabel: string;
}

export interface RecapGame {
  result: ShareResult | null;
  score: string;
}

export interface RecapDay {
  label: string;
  wins: number;
  losses: number;
}

export interface RecapCard extends ShareCardBase {
  kind: "recap";
  player: string;
  title: string;
  wins: number;
  losses: number;
  winsLabel: string;
  lossesLabel: string;
  winRate: string;
  stats: ShareStatItem[];
  /** One entry per match, in order. Preferred over `days` when present. */
  games: RecapGame[];
  days: RecapDay[];
  stripLabel: string;
  mates: { name: string; record: string }[];
  matesLabel: string;
  arenaImage: string | null;
}

export interface BreakdownRow {
  label: string;
  /** 0-100. */
  value: number;
  valueLabel: string;
  detail: string;
}

export interface BreakdownCard extends ShareCardBase {
  kind: "breakdown";
  player: string;
  title: string;
  heroValue: string;
  heroLabel: string;
  rows: BreakdownRow[];
  highlight: number;
  /** Draws the 50% reference line; only meaningful for win rates. */
  isWinRate: boolean;
}

export interface ConfigCard extends ShareCardBase {
  kind: "config";
  name: string;
  groups: { title: string; items: { label: string; value: string }[] }[];
}

export interface YearCard extends ShareCardBase {
  kind: "year";
  year: string;
  player: string;
  /** Flat color behind everything: each year has its own. */
  color: string;
  stats: ShareStatItem[];
  /** One entry per day of the year, on a Monday-first grid. */
  days: { week: number; weekday: number; level: number; won: boolean }[];
}

export type ShareCard = MatchCard | RecapCard | BreakdownCard | ConfigCard | YearCard;

export interface ShareOptions {
  format: ShareFormat;
  /** Replaces the card's main sentence; empty hides it. */
  headline: string;
  /** Replaces everyone else's name, for posts that leave the group chat. */
  hideNames: boolean;
}
