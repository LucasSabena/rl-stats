import type { TFunction } from "i18next";
import { getArenaDisplayName, getArenaImagePath } from "@/lib/arenaMap";
import { deriveRank, rankIconIndex } from "@/lib/rank";
import type {
  AnalyticsData,
  AppSettings,
  DailyRollup,
  MatchDetail,
  MatchSession,
  MatchSummary,
  SessionCurveData,
  SessionMatch,
  SessionSummary,
  TeammateEntry,
  UserPreset,
} from "@/lib/types";
import { formatDuration, formatLocalDateKey } from "@/lib/utils";
import { longestWinStreak, matchFacts, recapFacts } from "./facts";
import type {
  BreakdownCard,
  BreakdownRow,
  ConfigCard,
  MatchCard,
  RecapCard,
  RecapDay,
  RecapGame,
  ShareResult,
} from "./model";

/** Everything the builders need to know about who is sharing. */
export interface ShareIdentity {
  name: string;
  ids: ReadonlySet<string>;
}

export function shareIdentity(settings: AppSettings | undefined, fallback: string): ShareIdentity {
  const ids = [settings?.localPrimaryId, ...(settings?.linkedPlayerIds ?? [])];
  return {
    name: settings?.playerName?.trim() || fallback,
    ids: new Set(ids.filter((id): id is string => Boolean(id))),
  };
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const longDate = (date: Date, locale: string) =>
  date.toLocaleDateString(locale, { weekday: "long", day: "numeric", month: "long" });

const shortDate = (date: Date, locale: string) =>
  date.toLocaleDateString(locale, { day: "numeric", month: "short" });

/** `new Date("2026-12-22")` is UTC midnight: the day before in the Americas. */
const localDay = (key: string) => new Date(`${key}T00:00:00`);

const decimal = (value: number, locale: string) =>
  value.toLocaleString(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

// ─── Match ──────────────────────────────────────────────────────────────────

interface MatchInput {
  startTime: Date;
  durationSeconds: number | null;
  arena: string | null;
  scoreBlue: number;
  scoreOrange: number;
  winner: number | null;
  localTeam: number | null;
  overtime: boolean;
  matchType: string | null;
  playlist: string | null;
  goals: { team: number; time: number; scorerId: string }[];
  players: {
    id: string;
    name: string;
    team: number;
    score: number;
    goals: number;
    assists: number;
    saves: number;
    shots: number;
    demos: number;
    mmr: number | null;
  }[];
}

function buildMatch(input: MatchInput, who: ShareIdentity, t: TFunction, locale: string): MatchCard {
  const { players } = input;
  // By account first: two people in a lobby can share a display name.
  const local =
    players.find((player) => who.ids.has(player.id)) ??
    players.find((player) => sameName(player.name, who.name)) ??
    null;
  const localTeam = input.localTeam ?? local?.team ?? null;
  const ownTeam: 0 | 1 = localTeam === 1 ? 1 : 0;
  const ownScore = ownTeam === 1 ? input.scoreOrange : input.scoreBlue;
  const rivalScore = ownTeam === 1 ? input.scoreBlue : input.scoreOrange;
  const result: ShareResult | null =
    localTeam === null
      ? null
      : input.winner === null
        ? "draw"
        : input.winner === localTeam
          ? "win"
          : "loss";
  const isMvp =
    local !== null &&
    local.score > 0 &&
    players.length > 1 &&
    players.every((player) => player === local || player.score < local.score);

  const goals = [...input.goals].sort((a, b) => a.time - b.time);
  const span = Math.max(input.durationSeconds ?? 0, goals.at(-1)?.time ?? 0, 1);
  const rank = local?.mmr ? deriveRank(local.mmr, input.playlist) : null;

  return {
    kind: "match",
    slug: `partida-${formatLocalDateKey(input.startTime)}`,
    date: longDate(input.startTime, locale),
    result,
    resultLabel: result
      ? t(`share:result.${result}`)
      : t(input.winner === 1 ? "share:result.orangeWon" : "share:result.blueWon"),
    meta: [
      input.matchType ? t(`history:matchTypes.${input.matchType}`, { defaultValue: input.matchType }) : null,
      input.playlist,
      input.arena ? getArenaDisplayName(input.arena) : null,
      input.durationSeconds ? formatDuration(Math.round(input.durationSeconds)) : null,
    ]
      .filter(Boolean)
      .join(" · "),
    arenaImage: getArenaImagePath(input.arena),
    ownTeam,
    ownScore,
    rivalScore,
    goals: goals.map((goal) => ({
      at: Math.min(Math.max(goal.time / span, 0), 1),
      team: goal.team === 1 ? 1 : 0,
      clock: formatDuration(Math.max(0, Math.round(goal.time))),
      isLocal: local !== null && goal.scorerId === local.id,
    })),
    players: [...players]
      .filter((player) => player.team === 0 || player.team === 1)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((player) => ({
        name: player.name,
        team: player.team === 1 ? 1 : 0,
        score: player.score,
        goals: player.goals,
        assists: player.assists,
        saves: player.saves,
        isLocal: player === local,
      })),
    me: local
      ? {
          name: local.name,
          isMvp,
          stats: [
            { label: t("share:stats.score"), value: String(local.score) },
            { label: t("share:stats.goals", { count: local.goals }), value: String(local.goals) },
            { label: t("share:stats.assists", { count: local.assists }), value: String(local.assists) },
            { label: t("share:stats.saves", { count: local.saves }), value: String(local.saves) },
            { label: t("share:stats.shots", { count: local.shots }), value: String(local.shots) },
          ],
          rank:
            rank && local.mmr
              ? { iconUrl: `/ranks/${rankIconIndex(rank)}-64.webp`, label: rank.label, mmr: Math.round(local.mmr) }
              : null,
        }
      : null,
    anonymousLabel: t("share:anonymous"),
    names: players.filter((player) => player !== local).map((player) => player.name),
    columns: {
      score: t("share:columns.score"),
      goals: t("share:columns.goals"),
      assists: t("share:columns.assists"),
      saves: t("share:columns.saves"),
    },
    facts: matchFacts(
      {
        won: result === "win" ? true : result === "loss" ? false : null,
        overtime: input.overtime,
        ownScore,
        rivalScore,
        goals: goals.map((goal) => (goal.team === 1 ? 1 : 0) === ownTeam),
        me: local ? { ...local, isMvp } : null,
      },
      t,
    ),
  };
}

export function matchCard(match: MatchDetail, who: ShareIdentity, t: TFunction, locale: string): MatchCard {
  return buildMatch(
    {
      startTime: new Date(match.startTime * 1000),
      durationSeconds: match.durationSeconds,
      arena: match.arena,
      scoreBlue: match.teamBlueScore,
      scoreOrange: match.teamOrangeScore,
      winner: match.winnerTeamNum,
      localTeam: match.localTeamNum ?? null,
      overtime: match.isOvertime,
      matchType: match.matchType ?? null,
      playlist: match.playlist ?? null,
      goals: match.goals.map((goal) => ({ team: goal.scorerTeam, time: goal.time, scorerId: goal.scorerId })),
      players: match.players.map((player) => ({ ...player, mmr: player.mmr ?? null })),
    },
    who,
    t,
    locale,
  );
}

/** The match that just ended, before opening its history entry. */
export function finishedMatchCard(
  summary: SessionSummary,
  who: ShareIdentity,
  t: TFunction,
  locale: string,
): MatchCard {
  const ids = summary.local_primary_id ? new Set([...who.ids, summary.local_primary_id]) : who.ids;
  const stat = (stats: Record<string, unknown>, key: string) => Number(stats[key] ?? 0) || 0;
  return buildMatch(
    {
      startTime: new Date(),
      durationSeconds: summary.duration_seconds,
      arena: null,
      scoreBlue: summary.score_blue,
      scoreOrange: summary.score_orange,
      winner: summary.winner,
      localTeam: summary.local_team_num,
      overtime: false,
      matchType: summary.match_type ?? null,
      playlist: null,
      goals: [],
      players: summary.players.map(({ primary_id, name, team_num, stats }) => ({
        id: primary_id,
        name,
        team: team_num,
        score: stat(stats, "score"),
        goals: stat(stats, "goals"),
        assists: stat(stats, "assists"),
        saves: stat(stats, "saves"),
        shots: stat(stats, "shots"),
        demos: stat(stats, "demos"),
        mmr: null,
      })),
    },
    { ...who, ids },
    t,
    locale,
  );
}

// ─── Recaps ─────────────────────────────────────────────────────────────────

interface Totals {
  matches: number;
  wins: number;
  losses: number;
  goals: number;
  goalsConceded: number | null;
  assists: number;
  saves: number;
  shots: number;
}

interface RecapInput {
  slug: string;
  title: string;
  date: string;
  totals: Totals;
  games?: RecapGame[];
  days?: RecapDay[];
  /** True when each entry of `days` is one calendar day, not a week or month. */
  daily?: boolean;
  mates?: { name: string; wins: number; losses: number }[];
  arenaImage?: string | null;
  bestStreak?: number;
}

function buildRecap(input: RecapInput, who: ShareIdentity, t: TFunction, locale: string): RecapCard {
  const { totals } = input;
  const games = input.games ?? [];
  const decided = totals.wins + totals.losses;
  const winRate = decided > 0 ? Math.round((totals.wins / decided) * 100) : 0;
  const perMatch = (value: number) =>
    totals.matches > 0
      ? t("share:recap.perMatch", { value: decimal(value / totals.matches, locale) })
      : undefined;
  const mates = [...(input.mates ?? [])]
    .filter((mate) => mate.wins + mate.losses >= 2)
    .sort((a, b) => b.wins + b.losses - (a.wins + a.losses));

  return {
    kind: "recap",
    slug: input.slug,
    player: who.name,
    title: input.title,
    date: input.date,
    wins: totals.wins,
    losses: totals.losses,
    winsLabel: t("share:recap.wins", { count: totals.wins }),
    lossesLabel: t("share:recap.losses", { count: totals.losses }),
    winRate: t("share:recap.winRate", { winRate }),
    stats: [
      { label: t("share:stats.goals", { count: totals.goals }), value: String(totals.goals), detail: perMatch(totals.goals) },
      { label: t("share:stats.assists", { count: totals.assists }), value: String(totals.assists), detail: perMatch(totals.assists) },
      { label: t("share:stats.saves", { count: totals.saves }), value: String(totals.saves), detail: perMatch(totals.saves) },
      { label: t("share:stats.shots", { count: totals.shots }), value: String(totals.shots), detail: perMatch(totals.shots) },
    ],
    games,
    days: input.days ?? [],
    stripLabel: t(games.length > 1 ? "share:recap.matchByMatch" : "share:recap.dayByDay"),
    mates: mates.map((mate) => ({ name: mate.name, record: `${mate.wins}–${mate.losses}` })),
    matesLabel: t("share:recap.playedWith"),
    names: mates.map((mate) => mate.name),
    arenaImage: input.arenaImage ?? null,
    facts: recapFacts(
      {
        ...totals,
        bestStreak: input.bestStreak ?? longestWinStreak(games.map((game) => game.result)),
        days: input.daily ? (input.days ?? []) : [],
        bestMate: [...mates].sort((a, b) => b.wins - b.losses - (a.wins - a.losses))[0] ?? null,
      },
      t,
    ),
  };
}

function gameOf(blue: number, orange: number, winner: number | null, team: number | null): RecapGame {
  const own = team === 1 ? orange : blue;
  const rival = team === 1 ? blue : orange;
  return {
    result: team === null ? null : winner === null ? "draw" : winner === team ? "win" : "loss",
    score: `${own}–${rival}`,
  };
}

/** Teammates of the session with the record you had next to each of them. */
function matesOf(matches: SessionMatch[], who: ShareIdentity) {
  const mates = new Map<string, { name: string; wins: number; losses: number }>();
  for (const match of matches) {
    if (match.local_team === null || match.winner === null) continue;
    const won = match.winner === match.local_team;
    for (const player of match.players) {
      if (player.team_num !== match.local_team) continue;
      if (who.ids.has(player.primary_id) || sameName(player.name, who.name)) continue;
      const mate = mates.get(player.primary_id) ?? { name: player.name, wins: 0, losses: 0 };
      if (won) mate.wins += 1;
      else mate.losses += 1;
      mates.set(player.primary_id, mate);
    }
  }
  return [...mates.values()];
}

export function sessionCard(
  session: MatchSession,
  matches: SessionMatch[],
  who: ShareIdentity,
  t: TFunction,
  locale: string,
): RecapCard {
  const played = matches
    .filter((match) => match.match_type !== "training")
    .sort((a, b) => a.start_time.localeCompare(b.start_time));
  const start = new Date(session.start_time);
  const minutes = Math.max(1, Math.round(session.duration_seconds / 60));
  const title =
    minutes < 60
      ? t("share:recap.sessionMinutes", { minutes })
      : minutes % 60 === 0
        ? t("share:recap.sessionHours", { hours: minutes / 60 })
        : t("share:recap.sessionHoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  return buildRecap(
    {
      slug: `sesion-${formatLocalDateKey(start)}`,
      title,
      date: longDate(start, locale),
      totals: {
        matches: session.match_count,
        wins: session.wins,
        losses: session.losses,
        goals: session.goals_scored,
        goalsConceded: session.goals_conceded,
        assists: session.total_assists,
        saves: session.total_saves,
        shots: session.total_shots,
      },
      games: played.map((match) =>
        gameOf(match.score_blue, match.score_orange, match.winner, match.local_team),
      ),
      mates: matesOf(played, who),
      arenaImage: getArenaImagePath(played.at(-1)?.arena),
    },
    who,
    t,
    locale,
  );
}

export function dayCard(
  rollup: DailyRollup,
  matches: MatchSummary[],
  who: ShareIdentity,
  t: TFunction,
  locale: string,
): RecapCard {
  const played = matches
    .filter(
      (match) =>
        match.matchType !== "training" &&
        match.status !== "cancelled" &&
        formatLocalDateKey(new Date(match.startTime * 1000)) === rollup.date,
    )
    .sort((a, b) => a.startTime - b.startTime);
  const today = formatLocalDateKey(new Date()) === rollup.date;
  return buildRecap(
    {
      slug: `dia-${rollup.date}`,
      title: t(today ? "share:recap.today" : "share:recap.day"),
      date: longDate(localDay(rollup.date), locale),
      totals: {
        matches: rollup.matchesPlayed,
        wins: rollup.wins,
        losses: rollup.losses,
        goals: rollup.totalGoals,
        goalsConceded: rollup.goalsConceded,
        assists: rollup.totalAssists,
        saves: rollup.totalSaves,
        shots: rollup.totalShots,
      },
      // A partial page of matches would draw a strip that contradicts the record.
      games:
        played.length === rollup.matchesPlayed
          ? played.map((match) =>
              gameOf(match.teamBlueScore, match.teamOrangeScore, match.winnerTeamNum, match.localTeamNum ?? null),
            )
          : [],
      arenaImage: getArenaImagePath(played.at(-1)?.arena),
    },
    who,
    t,
    locale,
  );
}

export function periodCard(
  data: AnalyticsData,
  rollups: DailyRollup[],
  title: string,
  who: ShareIdentity,
  t: TFunction,
  locale: string,
): RecapCard {
  const days = [...rollups]
    .filter((day) => day.matchesPlayed > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const first = days[0] ? localDay(days[0].date) : null;
  const last = days.length > 0 ? localDay(days[days.length - 1].date) : null;
  const date =
    first && last
      ? first.getTime() === last.getTime()
        ? longDate(first, locale)
        : `${shortDate(first, locale)} – ${shortDate(last, locale)}`
      : longDate(new Date(), locale);
  return buildRecap(
    {
      slug: `resumen-${formatLocalDateKey(last ?? new Date())}`,
      title,
      date,
      totals: {
        matches: data.totalMatches,
        wins: data.wins,
        losses: data.losses,
        goals: data.totalGoals,
        goalsConceded: null,
        assists: data.totalAssists,
        saves: data.totalSaves,
        shots: data.totalShots,
      },
      days: groupDays(days, locale),
      daily: days.length <= 31,
      bestStreak: data.bestStreak,
    },
    who,
    t,
    locale,
  );
}

/** Days up to a month, then weeks, then months: never more than ~31 columns. */
function groupDays(days: DailyRollup[], locale: string): RecapDay[] {
  if (days.length <= 31) {
    return days.map((day) => ({
      label: localDay(day.date).toLocaleDateString(locale, { day: "numeric", month: "numeric" }),
      wins: day.wins,
      losses: day.losses,
    }));
  }
  const months = new Map<string, RecapDay>();
  for (const day of days) {
    const key = day.date.slice(0, 7);
    const month = months.get(key) ?? {
      label: localDay(day.date).toLocaleDateString(locale, { month: "short" }),
      wins: 0,
      losses: 0,
    };
    month.wins += day.wins;
    month.losses += day.losses;
    months.set(key, month);
  }
  return [...months.values()];
}

// ─── Breakdowns ─────────────────────────────────────────────────────────────

interface Bucket {
  label: string;
  played: number;
  winRate: number;
}

const percent = (value: number) => `${Math.round(value)}%`;

function bucketRows(buckets: Bucket[], t: TFunction): BreakdownRow[] {
  return buckets.map((bucket) => ({
    label: bucket.label,
    value: bucket.winRate,
    valueLabel: percent(bucket.winRate),
    detail: t("share:breakdown.matches", { count: bucket.played }),
  }));
}

const bestIndex = (buckets: Bucket[], minSample: number) => {
  let best = -1;
  buckets.forEach((bucket, index) => {
    if (bucket.played < minSample) return;
    if (best < 0 || bucket.winRate > buckets[best].winRate) best = index;
  });
  return best < 0 ? 0 : best;
};

/** "When do I play best along a session", from the fatigue curve. */
export function fatigueCard(
  curve: SessionCurveData,
  who: ShareIdentity,
  period: string,
  t: TFunction,
): BreakdownCard | null {
  const points = curve.byGameNumber ?? [];
  if (points.length === 0) return null;
  const buckets = points.map((point) => ({
    ...point,
    label: t("share:breakdown.gameNumber", { number: point.label }),
  }));
  const highlight = bestIndex(buckets, curve.minSample ?? 3);
  const facts: string[] = [];
  const drop = curve.breakpointGame;
  if (drop?.splitAfter !== undefined) {
    facts.push(
      t("share:facts.fatigue", {
        game: drop.splitAfter,
        before: percent(drop.beforeWr),
        after: percent(drop.afterWr),
      }),
    );
  }
  const minutes = curve.breakpointMinute?.splitAfterMinutes;
  if (minutes !== undefined) facts.push(t("share:facts.fatigueMinutes", { minutes }));
  facts.push(t("share:facts.bestGame", { game: points[highlight].label }));
  return {
    kind: "breakdown",
    slug: "fatiga",
    date: period,
    player: who.name,
    title: t("share:breakdown.fatigueTitle"),
    heroValue: percent(buckets[highlight].winRate),
    heroLabel: t("share:breakdown.fatigueLabel", { game: points[highlight].label }),
    rows: bucketRows(buckets, t),
    highlight,
    isWinRate: true,
    names: [],
    facts,
  };
}

export function chemistryCard(
  teammates: TeammateEntry[],
  minSample: number,
  who: ShareIdentity,
  period: string,
  t: TFunction,
): BreakdownCard | null {
  if (teammates.length === 0) return null;
  const buckets = teammates.map((mate) => ({ ...mate, label: mate.name }));
  const highlight = bestIndex(buckets, minSample);
  const best = teammates[highlight];
  return {
    kind: "breakdown",
    slug: "quimica",
    date: period,
    player: who.name,
    title: t("share:breakdown.chemistryTitle"),
    heroValue: percent(best.winRate),
    heroLabel: t("share:breakdown.chemistryLabel"),
    rows: bucketRows(buckets, t),
    highlight,
    isWinRate: true,
    names: [],
    facts: [
      t("share:facts.bestMate", { name: best.name, record: `${best.won}–${best.lost}` }),
      t("share:facts.mateMatches", { name: best.name, count: best.played }),
    ],
  };
}

/** Win rate by any dimension of the custom builder, mood included. */
export function winRateCard(
  input: { slug: string; title: string; buckets: Bucket[]; minSample: number },
  who: ShareIdentity,
  period: string,
  t: TFunction,
): BreakdownCard | null {
  const { buckets } = input;
  if (buckets.length === 0) return null;
  const highlight = bestIndex(buckets, input.minSample);
  const best = buckets[highlight];
  const worst = [...buckets]
    .filter((bucket) => bucket.played >= input.minSample)
    .sort((a, b) => a.winRate - b.winRate)[0];
  const facts = [t("share:facts.bestBucket", { label: best.label, winRate: percent(best.winRate) })];
  if (worst && worst !== best) {
    facts.push(
      t("share:facts.bucketGap", {
        best: best.label,
        worst: worst.label,
        points: Math.round(best.winRate - worst.winRate),
      }),
    );
  }
  return {
    kind: "breakdown",
    slug: input.slug,
    date: period,
    player: who.name,
    title: input.title,
    heroValue: percent(best.winRate),
    heroLabel: t("share:breakdown.winRateIn", { label: best.label }),
    rows: bucketRows(buckets, t),
    highlight,
    isWinRate: true,
    names: [],
    facts,
  };
}

/** Any other metric of the custom builder: goals, saves, matches played. */
export function metricCard(
  input: {
    title: string;
    metric: string;
    rows: { label: string; value: number; played: number }[];
  },
  who: ShareIdentity,
  period: string,
  t: TFunction,
  locale: string,
): BreakdownCard | null {
  const { rows } = input;
  if (rows.length === 0) return null;
  const highlight = rows.reduce((best, row, index) => (row.value > rows[best].value ? index : best), 0);
  const format = (value: number) => value.toLocaleString(locale, { maximumFractionDigits: 1 });
  return {
    kind: "breakdown",
    slug: "analisis",
    date: period,
    player: who.name,
    title: input.title,
    heroValue: format(rows[highlight].value),
    heroLabel: input.metric,
    rows: rows.map((row) => ({
      label: row.label,
      value: row.value,
      valueLabel: format(row.value),
      detail: t("share:breakdown.matches", { count: row.played }),
    })),
    highlight,
    isWinRate: false,
    names: [],
    facts: [t("share:facts.topBucket", { label: rows[highlight].label })],
  };
}

// ─── Settings preset ────────────────────────────────────────────────────────

export function configCard(preset: UserPreset, t: TFunction, locale: string): ConfigCard {
  const field = (key: string, value: string | number | null | undefined) => ({
    label: t(`presets:fields.${key}`),
    value: value === null || value === undefined ? "" : String(value).trim(),
  });
  const { camera, deadzone, controls, hardware } = preset;
  const groups = [
    camera && {
      title: t("share:config.camera"),
      items: [
        field("fov", camera.fov),
        field("height", camera.height),
        field("angle", camera.angle),
        field("distance", camera.distance),
        field("stiffness", camera.stiffness),
        field("swivelSpeed", camera.swivelSpeed),
        field("transitionSpeed", camera.transitionSpeed),
        field("ballCam", camera.ballCamera),
        field("cameraShake", camera.cameraShake),
      ],
    },
    deadzone && {
      title: t("share:config.deadzone"),
      items: [
        field("deadzoneShape", deadzone.deadzoneShape),
        field("deadzone", deadzone.deadzone),
        field("dodgeDeadzone", deadzone.dodgeDeadzone),
        field("aerialSensitivity", deadzone.aerialSensitivity),
        field("steeringSensitivity", deadzone.steeringSensitivity),
      ],
    },
    controls && {
      title: t("share:config.controls"),
      items: [
        field("powerslide", controls.powerslide),
        field("boost", controls.boost),
        field("jump", controls.jump),
        field("airRollLeft", controls.airRollLeft),
        field("airRollRight", controls.airRollRight),
      ],
    },
    hardware && {
      title: t("share:config.hardware"),
      items: [
        field("controller", hardware.controller),
        field("monitor", hardware.monitor),
        field("headset", hardware.headset),
      ],
    },
  ]
    .filter((group): group is NonNullable<typeof group> => Boolean(group))
    .map((group) => ({ ...group, items: group.items.filter((item) => item.value !== "") }))
    .filter((group) => group.items.length > 0);

  return {
    kind: "config",
    slug: `config-${preset.name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-")}`,
    name: preset.name,
    date: new Date().toLocaleDateString(locale, { dateStyle: "long" }),
    groups,
    names: [],
    facts: preset.description?.trim() ? [preset.description.trim()] : [],
  };
}
