import type { SeasonHistory } from "./api/pastMatches";
import type { DerivedRank, RankTier } from "./rank";

/**
 * Reads a rlstats.net profile page that the player saved from their browser.
 *
 * It is the only place that still shows the rank of every past season, but it
 * turns programs away, so the player opens it and hands over the file. The
 * markup is much the same since 2019.
 */

/** What the site writes for a rating it does not have. */
const NO_RATING = 100;

/** Season 1 of the free-to-play era is number 15 for the site. */
const FIRST_FREE_SEASON = 15;

export const SEASON_PLAYLISTS = [
  "duel",
  "doubles",
  "standard",
  "soloStandard",
  "quads",
  "tournament",
  "heatseeker",
  "hoops",
  "rumble",
  "dropshot",
  "snowday",
] as const;
export type SeasonPlaylist = (typeof SEASON_PLAYLISTS)[number];

export interface SeasonRank {
  playlist: SeasonPlaylist;
  /** `Diamond III`, in English. `Unranked` when it was not played enough. */
  rank: string;
  /** 1 to 4. `null` where there is none. */
  division: number | null;
  mmr: number;
  matches: number;
}

export interface CareerTotals {
  wins: number;
  mvps: number;
  goals: number;
  assists: number;
  saves: number;
  shots: number;
}

export interface SeasonData {
  /** Name the player had when the page was saved. */
  player: string;
  ranks: SeasonRank[];
  casualMmr: number | null;
  /** Level of the season reward: `Champion`. */
  reward: string | null;
  /** Since the first match ever until the end of the season. */
  totals: CareerTotals | null;
}

const TOTALS: (keyof CareerTotals)[] = ["wins", "mvps", "goals", "assists", "saves", "shots"];

const TIERS: RankTier[] = [
  "Bronze",
  "Silver",
  "Gold",
  "Platinum",
  "Diamond",
  "Champion",
  "Grand Champion",
  "Supersonic Legend",
];

/** `null` when the page is not a profile of the site. */
export function readRlstatsPage(html: string): SeasonHistory | null {
  const page = new DOMParser().parseFromString(html, "text/html");
  const link = page.querySelector('link[rel="canonical"]')?.getAttribute("href") ?? "";
  const [, platform, id] = link.match(/^https?:\/\/(?:www\.)?rlstats\.net\/profile\/(\w+)\/([^/?#]+)/i) ?? [];
  const blocks = [...page.querySelectorAll("#skills .block-body[data-season]")];
  if (!platform || !id || blocks.length === 0) return null;

  const player = text(page.querySelector("title")).replace(/'s Profile \| RLStats$/i, "");
  const totals = readTotals(page, seasonOf(blocks[0]));
  return {
    account: `${platform}|${decodeURIComponent(id)}`,
    seasons: blocks.map((block) => ({
      season: seasonOf(block),
      data: {
        player,
        ranks: [...block.querySelectorAll(".block-skills > table")].flatMap(readRanks),
        casualMmr: readCasual(block),
        reward: readReward(block),
        totals: totals.get(seasonOf(block)) ?? null,
      },
    })),
    ratings: readRatings(html),
  };
}

const text = (element: Element | null | undefined) =>
  (element?.textContent ?? "").replace(/\s+/g, " ").trim();

const numberIn = (value: string | undefined) => Number((value ?? "").replace(/\D/g, ""));

const seasonOf = (element: Element) => Number(element.getAttribute("data-season"));

/** The site names queues `2v2 Doubles` in tables and `Doubles` in the chart. */
function playlistOf(label: string): SeasonPlaylist | null {
  const name = label.replace(/^\dv\d\s+/, "").toLowerCase();
  if (name === "solo standard") return "soloStandard";
  if (name === "solo duel") return "duel";
  if (name === "snow day") return "snowday";
  const key = name.replace(/s$/, "");
  return SEASON_PLAYLISTS.find((playlist) => playlist.replace(/s$/, "") === key) ?? null;
}

/** Each queue is a column: name, rank, division, rating, icon, matches, streak. */
function readRanks(table: Element): SeasonRank[] {
  const rows = [...table.querySelectorAll("tr")].map((row) => [...row.children]);
  const [names, ranks, divisions, ratings, icons, matches] = rows;
  if (!matches) return [];
  return names.flatMap((name, column) => {
    const playlist = playlistOf(text(name));
    // What is around the rating is how far the next division is.
    const rating = ratings[column]?.cloneNode(true) as Element | undefined;
    rating?.querySelectorAll("mmr").forEach((distance) => distance.remove());
    const mmr = numberIn(text(rating));
    const played = numberIn(text(matches[column]));
    if (!playlist || (mmr <= NO_RATING && played === 0)) return [];
    // Without a rank it still writes the one the rating would give. The icon
    // tells them apart.
    const icon = icons[column]?.querySelector("img")?.getAttribute("src") ?? "";
    const rank = /rank0\.\w+$/.test(icon) ? "Unranked" : text(ranks[column]);
    const division = ["I", "II", "III", "IV"].indexOf(text(divisions[column]).replace("Division ", "")) + 1;
    return [
      {
        playlist,
        rank,
        division: rank === "Unranked" || rank === "Supersonic Legend" ? null : division || null,
        mmr,
        matches: played,
      },
    ];
  });
}

function readCasual(block: Element): number | null {
  const [, rating] = text(block.querySelector(".unranked-block")).match(/Rating\s*([\d,]+)/) ?? [];
  const mmr = numberIn(rating);
  return mmr > NO_RATING ? mmr : null;
}

function readReward(block: Element): string | null {
  const reward = text(block.querySelector(".block-reward h2"));
  return TIERS.find((tier) => tier === reward) ?? null;
}

function readTotals(page: Document, newest: number): Map<number, CareerTotals> {
  const totals = new Map<number, CareerTotals>();
  // The site can also show what was done within each season. That is not what
  // is saved, so better nothing than mixing both.
  if (/\bSeasonal\)/.test(text(page.querySelector("#stats h4")))) return totals;
  for (const block of page.querySelectorAll("#stats .block-stats")) {
    const values = [...block.querySelectorAll("td")].map((cell) => numberIn(text(cell)));
    // All zeros: nobody looked at the profile during that season.
    if (values.length !== TOTALS.length || !values.some(Boolean)) continue;
    // Old pages only have today's.
    totals.set(
      block.hasAttribute("data-season") ? seasonOf(block) : newest,
      Object.fromEntries(TOTALS.map((key, index) => [key, values[index]])) as unknown as CareerTotals,
    );
  }
  return totals;
}

/** The chart of the page: the latest hundred readings of each rating. */
function readRatings(html: string): SeasonHistory["ratings"] {
  // Some queues are commented out, and have no values either.
  const columns = [...html.matchAll(/^\s*data\.addColumn\('number',\s*"([^"]+)"\)/gm)].map(
    ([, label]) => playlistOf(label),
  );
  const ratings: SeasonHistory["ratings"] = [];
  const previous = new Map<string, number>();
  const rows = [...html.matchAll(/\[new Date\((\d+)\*1000\),([^\]]*)\]/g)].reverse();
  for (const [, seconds, values] of rows) {
    values
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .forEach((value, index) => {
        const playlist = columns[index];
        const mmr = Number(value);
        // Every reading has every queue: only the one that moved says something.
        if (!playlist || !(mmr > NO_RATING) || previous.get(playlist) === mmr) return;
        previous.set(playlist, mmr);
        ratings.push({ playlist, at: new Date(Number(seconds) * 1000).toISOString(), mmr });
      });
  }
  return ratings;
}

/** Number of a season the way players say it. `legacy` is before free to play. */
export function seasonName(season: number): { number: number; legacy: boolean } {
  return season < FIRST_FREE_SEASON
    ? { number: season, legacy: true }
    : { number: season - FIRST_FREE_SEASON + 1, legacy: false };
}

/** What `RankInsignia` draws for a rank as the page writes it. */
export function parseRank(label: string): DerivedRank {
  const tier = TIERS.find((name) => label.startsWith(name)) ?? "Unranked";
  const division = ["I", "II", "III"].indexOf(label.slice(tier.length).trim()) + 1;
  return { tier, division, label, short: label, progress: 0 };
}

/** The best rank of the season, by the ladder and then by rating. */
export function bestRank(ranks: SeasonRank[]): SeasonRank | null {
  const level = ({ rank }: SeasonRank) => {
    const { tier, division } = parseRank(rank);
    return TIERS.indexOf(tier) * 10 + division;
  };
  return (
    ranks
      .filter(({ rank }) => rank !== "Unranked")
      .sort((a, b) => level(b) - level(a) || b.mmr - a.mmr)[0] ?? null
  );
}

/** What was done in each season: its totals minus those of the one before. */
export function inSeason(
  seasons: SeasonHistory["seasons"],
  season: number,
): CareerTotals | null {
  const totals = (number: number) =>
    seasons.find((entry) => entry.season === number)?.data.totals;
  const now = totals(season);
  const before = totals(season - 1);
  if (!now || !before) return null;
  return Object.fromEntries(TOTALS.map((key) => [key, now[key] - before[key]])) as unknown as CareerTotals;
}
