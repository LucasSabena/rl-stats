import type { RecapTally, YearRecap, YearRecapEntry } from "@/lib/api";
import { ARENAS, mulberry32, ROSTER } from "./mockData";

const key = (date: Date) => date.toLocaleDateString("en-CA");

/** A believable year: weeks with and without matches, evenings, a good May. */
function fakeYear(year: number, until: string, seed: number, busy: number): YearRecap {
  const rng = mulberry32(seed);
  const days: RecapTally[] = [];
  const hours = new Array<number>(24).fill(0);
  const weekdays = new Array<number>(7).fill(0);
  const arenas = new Map<string, RecapTally>();
  const mmr: [string, number][] = [];
  let rating = 1080 + Math.round(rng() * 80);
  for (const date = new Date(year, 0, 3, 12); key(date) <= until; date.setDate(date.getDate() + 1)) {
    const mood = 0.5 + 0.5 * Math.sin(date.getMonth() * 0.9 + seed);
    if (rng() > busy * (0.35 + mood * 0.65)) continue;
    const matches = 1 + Math.floor(rng() * rng() * 16);
    let wins = 0;
    for (let i = 0; i < matches; i++) {
      const won = rng() < 0.54;
      if (won) wins++;
      rating += won ? 9 : -9;
      hours[[23, 0, 1, 19, 20, 21, 22, 21, 22, 23, 18, 15][Math.floor(rng() * 12)]]++;
      const name = ARENAS[Math.floor(rng() * rng() * ARENAS.length)];
      const arena = arenas.get(name) ?? { key: name, matches: 0, wins: 0 };
      arena.matches++;
      if (won) arena.wins++;
      arenas.set(name, arena);
    }
    weekdays[(date.getDay() + 6) % 7] += matches;
    days.push({ key: key(date), matches, wins });
    mmr.push([key(date), rating]);
  }
  const matches = days.reduce((sum, day) => sum + day.matches, 0);
  const wins = days.reduce((sum, day) => sum + day.wins, 0);
  const peak = mmr.reduce((best, point) => (point[1] > best[1] ? point : best));
  const share = (part: number) => Math.round(matches * part);
  return {
    year,
    firstDate: days[0].key,
    lastDate: days[days.length - 1].key,
    matches,
    wins,
    losses: matches - wins,
    playSeconds: matches * 372,
    trainingSeconds: matches * 61,
    points: matches * 338,
    goals: share(1.12),
    assists: share(0.58),
    saves: share(1.21),
    shots: share(2.9),
    demos: share(0.38),
    goalsAgainst: share(2.4),
    mvps: share(0.24),
    hatTricks: share(0.05),
    overtimeMatches: share(0.12),
    overtimeWins: share(0.07),
    closeMatches: share(0.31),
    closeWins: share(0.17),
    nightMatches: share(0.4),
    peopleMet: matches * 3,
    days,
    longestDayRun: { count: 11, from: `${year}-05-04`, to: `${year}-05-14` },
    hours,
    weekdays,
    bestStreak: { count: 14, from: `${year}-05-08`, to: `${year}-05-09` },
    worstStreak: { count: 7, from: `${year}-03-02`, to: `${year}-03-03` },
    bestMatch: {
      matchId: 1,
      date: `${year}-05-09`,
      won: true,
      scoreFor: 6,
      scoreAgainst: 5,
      overtime: true,
      arena: "underwater_p",
      points: 1046,
      goals: 4,
      assists: 1,
      saves: 5,
    },
    biggestWin: null,
    longestSession: { date: `${year}-05-09`, matches: 18, wins: 14, seconds: 7600 },
    mates: ROSTER.slice(1, 4).map((mate, i) => ({
      id: mate.primaryId,
      name: mate.name,
      matches: share(0.31 - i * 0.1),
      wins: share(0.18 - i * 0.055),
    })),
    rivals: ROSTER.slice(4, 6).map((rival, i) => ({
      id: rival.primaryId,
      name: rival.name,
      matches: 9 - i * 3,
      wins: 5 - i,
    })),
    arenas: [...arenas.values()].sort((a, b) => b.matches - a.matches),
    playlists: [{ key: "doubles", matches, wins }],
    moods: [
      { key: "very_angry", matches: share(0.04), wins: 0 },
      { key: "angry", matches: share(0.09), wins: 0 },
      { key: "neutral", matches: share(0.1), wins: 0 },
      { key: "happy", matches: share(0.2), wins: 0 },
      { key: "very_happy", matches: share(0.12), wins: 0 },
    ].filter((mood) => mood.matches > 0),
    mmr: [
      {
        playlist: "Doubles",
        start: mmr[0][1],
        end: mmr[mmr.length - 1][1],
        peak: peak[1],
        peakDate: peak[0],
        points: mmr,
      },
    ],
  };
}

/** Seen from the start: during development nobody wants it to open by itself. */
export const mockRecaps: YearRecapEntry[] = [
  { seen: true, recap: fakeYear(2026, "2026-12-21", 11, 0.62) },
  { seen: true, recap: fakeYear(2025, "2025-12-30", 5, 0.35) },
  { seen: true, recap: fakeYear(2024, "2024-12-12", 23, 0.12) },
];
