// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { bestRank, inSeason, parseRank, readRlstatsPage, seasonName } from "./rlstatsPage";

interface Column {
  name: string;
  rank: string;
  division: string;
  rating: string;
  icon: string;
  matches: number;
}

const row = (cells: string[], tag = "td") =>
  `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join("")}</tr>`;

const season = (number: number, reward: string, columns: Column[]) => `
  <div class="block-body" data-season="${number}">
    <div class="block-reward"><h2 style="color: red">${reward}</h2><p>Season Reward Level</p><h2>0/10 Wins</h2></div>
    <div class="block-skills">
      <table>
        ${row(columns.map((column) => column.name), "th")}
        ${row(columns.map((column) => column.rank))}
        ${row(columns.map((column) => `Division ${column.division}`))}
        ${row(columns.map((column) => column.rating))}
        ${row(columns.map((column) => `<img src="/images/ranks/${column.icon}.png"/>`), "th")}
        ${row(columns.map((column) => `Matches Played: ${column.matches}`))}
        ${row(columns.map(() => "Win Streak: 2"))}
      </table>
      <div class="unranked-block center"><table><tr><th>Casual</th></tr><tr><td>Rating 1006</td></tr></table></div>
    </div>
  </div>`;

const stats = (number: number | null, values: string[]) => `
  <div class="block-stats"${number ? ` data-season="${number}"` : ""}>
    <table>${row(Array(6).fill('<img src="/x.png"/>'), "th")}${row(values)}</table>
  </div>`;

const DUEL: Column = {
  name: "1v1 Duel",
  rank: "Platinum II",
  division: "III",
  rating: '<mmr style="color:red">~18</mmr> 697 <mmr style="color:green">~3</mmr>',
  icon: "s32rank11",
  matches: 72,
};
// Who has no rank gets an estimate, next to the icon of having none.
const STANDARD: Column = {
  ...DUEL,
  name: "3v3 Standard",
  rank: "Champion I",
  rating: "1,082",
  icon: "s32rank0",
  matches: 0,
};
const UNPLAYED: Column = { ...STANDARD, name: "Tournaments", rank: "Unranked", rating: "100" };

function page({ heading = "Stats (Total)", totals = "" } = {}) {
  return `<html><head><title>Someone's Best's Profile | RLStats</title>
    <link rel="canonical" href="https://rlstats.net/profile/Epic/0123abcd">
    <script>
      data.addColumn('date', 'Day');
      data.addColumn('number', "Duel");
      //data.addColumn('number', "Solo Standard");
      data.addColumn('number', "Snow Day");
      data.addRows([
        [new Date(1785753095*1000), 697, 0,],[new Date(1785454181*1000), 713, 0,],[new Date(1785287680*1000), 713, 628,],
      ]);
    </script></head><body>
    <section id="stats"><h4>${heading}<span><button>Show Seasonal Stats</button></span></h4>${totals}</section>
    <section id="skills">
      ${season(15, "Diamond", [DUEL, STANDARD, UNPLAYED])}
      ${season(14, "Grand Champion", [{ ...DUEL, rank: "Grand Champion", icon: "s4rank19", name: "1v1 Solo Duel" }])}
    </section></body></html>`;
}

const TOTALS =
  stats(15, ["1,200 Wins", "300 MVPs", "2,000 Goals", "900 Assists", "1,500 Saves", "4,000 Shots"]) +
  stats(14, ["1,000 Wins", "250 MVPs", "1,700 Goals", "800 Assists", "1,300 Saves", "3,500 Shots"]);

describe("readRlstatsPage", () => {
  it("reads whose it is and every season", () => {
    const history = readRlstatsPage(page({ totals: TOTALS }))!;
    expect(history.account).toBe("Epic|0123abcd");
    expect(history.seasons.map((entry) => entry.season)).toEqual([15, 14]);
    const { data } = history.seasons[0];
    expect(data).toMatchObject({ player: "Someone's Best", reward: "Diamond", casualMmr: 1006 });
    expect(data.ranks).toEqual([
      { playlist: "duel", rank: "Platinum II", division: 3, mmr: 697, matches: 72 },
      { playlist: "standard", rank: "Unranked", division: null, mmr: 1082, matches: 0 },
    ]);
    expect(history.seasons[1].data.ranks[0]).toMatchObject({ playlist: "duel", rank: "Grand Champion" });
  });

  it("tells what was done in a season from the totals of two", () => {
    const { seasons } = readRlstatsPage(page({ totals: TOTALS }))!;
    expect(inSeason(seasons, 15)).toEqual({
      wins: 200,
      mvps: 50,
      goals: 300,
      assists: 100,
      saves: 200,
      shots: 500,
    });
    expect(inSeason(seasons, 14)).toBeNull();
  });

  it("gives the totals of an old page to its newest season", () => {
    const history = readRlstatsPage(
      page({ heading: "Stats", totals: stats(null, ["9", "8", "7", "6", "5", "4"]) }),
    );
    expect(history?.seasons.map(({ data }) => data.totals?.wins)).toEqual([9, undefined]);
  });

  it("skips the seasons nobody looked at", () => {
    const history = readRlstatsPage(page({ totals: stats(15, Array(6).fill("9")) + stats(14, Array(6).fill("0")) }));
    expect(history?.seasons[1].data.totals).toBeNull();
  });

  it("does not take the numbers of one season for totals", () => {
    const history = readRlstatsPage(page({ heading: "Stats (Seasonal)", totals: TOTALS }));
    expect(history?.seasons[0].data.totals).toBeNull();
  });

  it("keeps a reading of the chart only when the rating moved", () => {
    expect(readRlstatsPage(page())?.ratings.map(({ playlist, mmr }) => [playlist, mmr])).toEqual([
      ["duel", 713],
      ["snowday", 628],
      ["duel", 697],
    ]);
  });

  it("refuses any other page", () => {
    expect(readRlstatsPage("<title>Just a moment...</title>")).toBeNull();
    expect(readRlstatsPage(page().replace("rlstats.net/profile", "example.com/profile"))).toBeNull();
  });
});

it("names seasons and ranks as the game does", () => {
  expect(seasonName(14)).toEqual({ number: 14, legacy: true });
  expect(seasonName(37)).toEqual({ number: 23, legacy: false });
  expect(parseRank("Grand Champion III")).toMatchObject({ tier: "Grand Champion", division: 3 });
  expect(parseRank("Champion I")).toMatchObject({ tier: "Champion", division: 1 });
  expect(bestRank(readRlstatsPage(page())!.seasons[0].data.ranks)?.playlist).toBe("duel");
  expect(bestRank([])).toBeNull();
});
