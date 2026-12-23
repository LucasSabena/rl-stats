/**
 * Browser-only stand-in for the Rust backend.
 *
 * Installed by main.tsx when the frontend runs outside Tauri in dev mode
 * (plain `pnpm dev`). It uses the official @tauri-apps/api/mocks IPC
 * interceptor and emits the same events the Rust core would, so the live
 * page behaves as if a real match were being played.
 */
import { mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { useMoodInboxStore } from "@/stores/moodInboxStore";
import { useRecapStore } from "@/stores/recapStore";
import { useUIStore } from "@/stores/uiStore";
import { useUpdateStore } from "@/stores/updateStore";
import {
  ARENAS,
  carOf,
  FRIEND_PRIMARY_IDS,
  generateDetail,
  generateHistory,
  LOCAL_NAME,
  LOCAL_PRIMARY_ID,
  ROSTER,
  type MockMatch,
} from "./mockData";
import { makePositionHeat, makeTrack } from "./mockTrack";
import { mockPastMatches } from "./mockPastMatches";
import { mockRecaps } from "./mockRecap";

interface LivePlayerSim {
  id: string;
  name: string;
  team: number;
  score: number;
  goals: number;
  shots: number;
  assists: number;
  saves: number;
  touches: number;
  demos: number;
  /** Null for the rivals: the game does not show their cars. */
  speed: number | null;
  boost: number | null;
  car: string;
}

interface LiveSim {
  guid: string;
  arena: string;
  timeRemaining: number;
  isOvertime: boolean;
  scoreBlue: number;
  scoreOrange: number;
  players: LivePlayerSim[];
  startedAt: number;
  matchNumber: number;
}

const LIVE_PLAYERS: { id: string; name: string; team: number }[] = [
  { id: ROSTER[0].primaryId, name: ROSTER[0].name, team: 0 },
  { id: ROSTER[1].primaryId, name: ROSTER[1].name, team: 0 },
  { id: ROSTER[2].primaryId, name: ROSTER[2].name, team: 0 },
  { id: ROSTER[3].primaryId, name: ROSTER[3].name, team: 1 },
  { id: ROSTER[4].primaryId, name: ROSTER[4].name, team: 1 },
  { id: ROSTER[5].primaryId, name: ROSTER[5].name, team: 1 },
];

let sim: LiveSim = createMatch(1);
let history: MockMatch[] = generateHistory();
let tickTimer: number | null = null;
let eventCounter = 0;

function createMatch(matchNumber: number): LiveSim {
  return {
    guid: `mock-live-${matchNumber}`,
    arena: ARENAS[matchNumber % ARENAS.length],
    timeRemaining: 300,
    isOvertime: false,
    scoreBlue: 0,
    scoreOrange: 0,
    startedAt: Math.floor(Date.now() / 1000),
    matchNumber,
    players: LIVE_PLAYERS.map((p, i) => ({
      ...p,
      score: 0,
      goals: 0,
      shots: 0,
      assists: 0,
      saves: 0,
      touches: 0,
      demos: 0,
      speed: p.team === 0 ? 0 : null,
      boost: p.team === 0 ? 34 + ((i * 17) % 60) : null,
      car: carOf(p.id),
    })),
  };
}

function rawLiveState() {
  return {
    match_guid: sim.guid,
    arena: sim.arena,
    is_online: true,
    is_overtime: sim.isOvertime,
    time_remaining: sim.timeRemaining,
    score_blue: sim.scoreBlue,
    score_orange: sim.scoreOrange,
    players: sim.players,
    ball_speed: 20 + Math.round(Math.random() * 90),
  };
}

function nextEventId(): string {
  eventCounter += 1;
  return `mock-evt-${eventCounter}`;
}

function pushLiveEvent(type: string, data: Record<string, unknown>) {
  void emit("live-event", {
    id: nextEventId(),
    type,
    timestamp: Math.floor(Date.now() / 1000),
    data,
  });
}

function emitLiveUpdate() {
  void emit("live-update", rawLiveState());
}

function simulateGoal() {
  const scoringTeam = Math.random() < 0.52 ? 0 : 1;
  const candidates = sim.players.filter((p) => p.team === scoringTeam);
  const scorer = candidates[Math.floor(Math.random() * candidates.length)];
  const assister =
    Math.random() < 0.6
      ? candidates.find((p) => p.id !== scorer.id)
      : undefined;

  if (scoringTeam === 0) sim.scoreBlue += 1;
  else sim.scoreOrange += 1;

  scorer.goals += 1;
  scorer.score += 30 + Math.floor(Math.random() * 45);
  scorer.shots += 1;
  if (assister) {
    assister.assists += 1;
    assister.score += 15;
  }

  pushLiveEvent("GoalScored", {
    scorer_id: scorer.id,
    scorer_name: scorer.name,
    team: scoringTeam,
    assister_id: assister?.id,
    assister_name: assister?.name,
  });
  if (assister) {
    pushLiveEvent("StatfeedEvent", {
      event_type: "Assist",
      player_id: assister.id,
      player_name: assister.name,
      team: scoringTeam,
    });
  }
  emitLiveUpdate();
}

function tick() {
  if (sim.timeRemaining > 0) {
    sim.timeRemaining -= 1;
  }

  for (const player of sim.players) {
    if (player.boost !== null) {
      player.boost = Math.max(0, Math.min(100, player.boost + (Math.random() * 26 - 11)));
      player.speed = 30 + Math.random() * 52;
    }
    player.touches += Math.random() < 0.32 ? 1 : 0;
    if (Math.random() < 0.05) {
      player.shots += 1;
      player.score += 4;
      pushLiveEvent("StatfeedEvent", {
        event_type: "Shot",
        player_id: player.id,
        player_name: player.name,
        team: player.team,
      });
    } else if (Math.random() < 0.04) {
      player.saves += 1;
      player.score += 10;
      pushLiveEvent("StatfeedEvent", {
        event_type: Math.random() < 0.25 ? "Epic Save" : "Save",
        player_id: player.id,
        player_name: player.name,
        team: player.team,
      });
    } else if (Math.random() < 0.012) {
      player.demos += 1;
      player.score += 20;
      pushLiveEvent("StatfeedEvent", {
        event_type: "Demolish",
        player_id: player.id,
        player_name: player.name,
        team: player.team,
      });
    }
    player.score += Math.random() < 0.4 ? Math.floor(Math.random() * 6) : 0;
  }

  if (sim.timeRemaining === 0 && !sim.isOvertime && sim.scoreBlue === sim.scoreOrange) {
    sim.isOvertime = true;
  }

  if (sim.timeRemaining <= 0 && sim.isOvertime && Math.random() < 0.2) {
    simulateGoal();
  } else if (sim.timeRemaining > 0 && Math.random() < 0.028) {
    simulateGoal();
  }

  const ended =
    sim.timeRemaining <= 0 && (!sim.isOvertime || sim.scoreBlue !== sim.scoreOrange);

  if (ended) {
    finishMatch();
    return;
  }

  emitLiveUpdate();
}

function finishMatch() {
  pushLiveEvent("MatchEnded", {});
  const winner = sim.scoreBlue === sim.scoreOrange ? null : sim.scoreBlue > sim.scoreOrange ? 0 : 1;
  void emit("match-summary", {
    match_guid: sim.guid,
    duration_seconds: 300 - Math.min(sim.timeRemaining, 300) + (sim.isOvertime ? 40 : 0),
    score_blue: sim.scoreBlue,
    score_orange: sim.scoreOrange,
    winner,
    local_primary_id: LOCAL_PRIMARY_ID,
    local_team_num: 0,
    players: sim.players.map((p, i) => ({
      id: i + 1,
      primary_id: p.id,
      name: p.name,
      team_num: p.team,
      stats: {
        score: p.score,
        goals: p.goals,
        shots: p.shots,
        assists: p.assists,
        saves: p.saves,
        touches: p.touches,
        demos: p.demos,
        speed: p.speed,
        boost: p.boost,
      },
    })),
  });

  sim = createMatch(sim.matchNumber + 1);
  window.setTimeout(() => {
    pushLiveEvent("MatchCreated", {});
    pushLiveEvent("CountdownBegin", {});
    emitLiveUpdate();
    startTicking();
  }, 6000);
}

function startTicking() {
  if (tickTimer !== null) window.clearInterval(tickTimer);
  tickTimer = window.setInterval(tick, 1000);
  (window as unknown as { __rlMockTimer?: number }).__rlMockTimer = tickTimer;
}

function liveMmrSnapshot() {
  const playlist = "Ranked Standard";
  return {
    playlist,
    playlistCandidates: [playlist],
    playlistConfidence: "high",
    fetchedAt: new Date().toISOString(),
    players: sim.players.map((p) => {
      const def = ROSTER.find((r) => r.primaryId === p.id);
      return {
        primaryId: p.id,
        playerName: p.name,
        platform: "steam",
        identifier: p.id,
        playlist,
        mmr: def ? def.mmr3v3 : null,
        rankName: null,
        division: null,
        matchesPlayed: 120 + (p.name.length * 13) % 300,
        source: "rlstats-webview",
        cached: false,
        estimated: false,
        stale: false,
        estimateMatchesSinceRefresh: null,
        updatedAt: new Date().toISOString(),
        warning: null,
        error: null,
      };
    }),
    exactCount: sim.players.length,
    historicalCount: 0,
    estimatedCount: 0,
    unavailableCount: 0,
  };
}

function rawSummary(match: MockMatch) {
  return {
    id: match.id,
    guid: match.guid,
    start_time: new Date(match.startTime * 1000).toISOString(),
    end_time: new Date(match.endTime * 1000).toISOString(),
    arena: match.arena,
    score_blue: match.scoreBlue,
    score_orange: match.scoreOrange,
    winner: match.winner,
    local_team_num: match.localTeamNum,
    is_online: match.isOnline,
    is_overtime: match.isOvertime,
    duration_seconds: match.durationSeconds,
    match_type: match.matchType,
    playlist: match.playlist,
  };
}

function applyFilters(args: Record<string, unknown> | undefined) {
  const filters = (args?.filters ?? {}) as Record<string, unknown>;
  let rows = [...history];

  if (filters.match_type) rows = rows.filter((m) => m.matchType === filters.match_type);
  if (filters.playlist) rows = rows.filter((m) => m.playlist === filters.playlist);
  if (filters.result === "win") {
    rows = rows.filter((m) => m.winner !== null && m.winner === m.localTeamNum);
  } else if (filters.result === "loss") {
    rows = rows.filter((m) => m.winner !== null && m.winner !== m.localTeamNum);
  }
  if (filters.date_from) {
    rows = rows.filter((m) => m.startTime >= new Date(`${filters.date_from}T00:00:00`).getTime() / 1000);
  }
  if (filters.date_to) {
    rows = rows.filter((m) => m.startTime <= new Date(`${filters.date_to}T23:59:59`).getTime() / 1000);
  }
  if (filters.search) {
    const needle = String(filters.search).toLowerCase();
    rows = rows.filter((m) =>
      m.playerDefs.some((p) => p.name.toLowerCase().includes(needle)),
    );
  }

  const limit = typeof filters.limit === "number" ? filters.limit : 100;
  const offset = typeof filters.offset === "number" ? filters.offset : 0;
  return rows.slice(offset, offset + limit);
}

const SETTINGS: Record<string, unknown> = {
  player_name: LOCAL_NAME,
  local_primary_id: LOCAL_PRIMARY_ID,
  auto_start: false,
  port: 49123,
  data_retention_days: 90,
  rl_path: "C:/Program Files (x86)/Steam/steamapps/common/rocketleague",
  rl_paths: ["C:/Program Files (x86)/Steam/steamapps/common/rocketleague"],
  active_platform: "steam",
  platform: null,
  theme: "dark",
  language: "es",
  default_match_type: "ranked",
  tracker_api_key: null,
  tracker_platform: null,
  tracker_username: null,
  rapidapi_key: null,
  rapidapi_enabled: false,
  tracker_auto_refresh: false,
  tracker_refresh_interval_min: 30,
  session_gap_minutes: 30,
  kickoff_goal_threshold_seconds: 7,
  overlay_enabled: false,
  game_running: true,
  warn_on_profile_mismatch: false,
  auto_switch_profile_on_exact_match: false,
  auto_sync_on_match_end: false,
};

function analyticsSummary() {
  const totalMatches = history.length;
  const wins = history.filter((m) => m.winner === m.localTeamNum).length;
  const per = { avgScore: 412, avgGoals: 0.9, avgAssists: 0.6, avgSaves: 1.4, avgShots: 2.8 };
  return {
    ...per,
    totalMatches,
    wins,
    losses: totalMatches - wins,
    avgBoost: 41,
    totalGoals: Math.round(totalMatches * per.avgGoals),
    totalAssists: Math.round(totalMatches * per.avgAssists),
    totalSaves: Math.round(totalMatches * per.avgSaves),
    totalShots: Math.round(totalMatches * per.avgShots),
    totalDemos: Math.round(totalMatches * 0.5),
    bestStreak: 5,
    currentStreak: 2,
    peakSpeed: 82.8,
    avgDuration: 332,
  };
}

/** Played, won, goals; then km/h, boost a minute, % without boost and % in the air. */
const CAR_BUCKETS = (
  [
    ["body_octane", 18, 11, 1.1, 53.2, 338, 12.4, 21.5],
    ["body_grain", 9, 5, 0.8, 55.8, 371, 16.1, 26.2],
    ["body_force", 4, 1, 0.5, 51.3, 322, 9.7, 18.8],
    ["body_musclecar", 1, 1, 2, null, null, null, null],
  ] as const
).map(([car, played, won, avgGoals, avgSpeed, boostPerMinute, emptyPct, airPct]) => ({
  key: `car:${car}`,
  label: car,
  played,
  won,
  lost: played - won,
  winRate: Math.round((won / played) * 100),
  avgGoals,
  avgAssists: 0.6,
  avgSaves: 1.4,
  avgShots: 2.8,
  avgDemos: 0.5,
  avgScore: 412,
  avgSpeed,
  boostPerMinute,
  emptyPct,
  airPct,
}));

const PROFILE = {
  id: "mock-profile",
  name: "Principal",
  createdAt: new Date().toISOString(),
  player_name: LOCAL_NAME,
  local_primary_id: LOCAL_PRIMARY_ID,
};

export function installMockBackend() {
  // HMR can re-run this module; drop the previous simulation loop first.
  const prev = (window as unknown as { __rlMockTimer?: number }).__rlMockTimer;
  if (prev !== undefined) window.clearInterval(prev);

  // `?window=prompt` or `?window=overlay` shows the other windows in a tab.
  const label = new URLSearchParams(window.location.search).get("window") ?? "main";
  mockWindows(label);

  // `?recap=new`: nobody saw the recap yet and the game is closed.
  const seenYears = new Set<number>();
  const firstVisit = new URLSearchParams(window.location.search).get("recap") === "new";

  // Handles to put the app in states that need the real backend.
  Object.assign(window, {
    __rlDev: {
      mood: useMoodInboxStore,
      update: useUpdateStore,
      ui: useUIStore,
      recap: useRecapStore,
      recaps: mockRecaps,
    },
  });

  mockIPC((cmd, args) => {
    const past = mockPastMatches(cmd, args);
    if (past !== undefined) return past;
    switch (cmd) {
      case "get_settings_cmd":
        return { ...SETTINGS };
      case "set_settings_cmd":
        Object.assign(SETTINGS, (args as { settings: object }).settings);
        return null;
      case "get_adjacent_matches": {
        const index = history.findIndex((m) => m.id === (args as { matchId?: number }).matchId);
        return { prevId: history[index + 1]?.id ?? null, nextId: history[index - 1]?.id ?? null };
      }
      case "list_database_backups_cmd":
        return [
          {
            name: "rl-stats-2026-12-21.db",
            path: "C:/rl-stats/backups/1.db",
            sizeBytes: 9_400_000,
            modifiedAt: new Date(Date.now() - 86_400_000).toISOString(),
            playerName: LOCAL_NAME,
            matchCount: history.length,
            profileId: PROFILE.id,
          },
        ];
      case "list_broadcast_packs":
        return { packs: [] };
      case "get_connection_status":
        return {
          connected: !firstVisit,
          address: "127.0.0.1:49123",
          last_error: null,
          reconnect_attempts: 0,
          game_running: !firstVisit,
        };
      case "get_live_state":
        return rawLiveState();
      case "get_live_head_to_head":
        return {
          [ROSTER[3].primaryId]: {
            wins_against: 9,
            losses_against: 6,
            wins_together: 14,
            losses_together: 8,
          },
        };
      case "fetch_live_mmr_snapshot":
        return liveMmrSnapshot();
      case "set_session_mmr_snapshot":
        return null;
      case "set_local_mmr":
        return null;
      case "get_mmr_provider_health": {
        const now = new Date().toISOString();
        return [
          {
            provider: "rlstats-webview",
            lastStatus: "ok",
            lastError: null,
            lastOkAt: now,
            lastAttemptAt: now,
            latencyMs: 1840,
            successCount: 12,
            failureCount: 1,
          },
        ];
      }
      case "test_mmr_provider":
        return {
          provider: "rlstats-webview",
          ok: true,
          message: "6 playlists leidas en 1840 ms (Epic/demo).",
          latencyMs: 1840,
          entries: [
            { playlist: "1v1 Solo Duel", mmr: 938, rankName: "Diamond III", division: "Division I", matchesPlayed: 34 },
            { playlist: "2v2 Doubles", mmr: 1423, rankName: "Champion III", division: "Division IV", matchesPlayed: 449 },
            { playlist: "3v3 Standard", mmr: 1261, rankName: "Champion II", division: "Division III", matchesPlayed: 86 },
            { playlist: "3v3 Rumble", mmr: 803, rankName: "Platinum III", division: "Division IV", matchesPlayed: 0 },
          ],
        };
      case "get_matches":
        return { matches: applyFilters(args as Record<string, unknown> | undefined).map(rawSummary) };
      case "get_match_detail": {
        const id = (args as { matchId?: number })?.matchId;
        const match = history.find((m) => m.id === id);
        if (!match) throw new Error(`match ${id} not found`);
        const detail = generateDetail(match);
        return { match: rawSummary(match), ...detail };
      }
      case "delete_match_cmd": {
        const id = (args as { matchId?: number })?.matchId;
        history = history.filter((m) => m.id !== id);
        return null;
      }
      case "update_match_cmd": {
        const { matchId, matchType, playlist } = args as {
          matchId: number;
          matchType: string | null;
          playlist: string | null;
        };
        const match = history.find((m) => m.id === matchId);
        if (match) {
          if (matchType) match.matchType = matchType;
          if (playlist) match.playlist = playlist;
        }
        return null;
      }
      case "get_friends_cmd":
        return FRIEND_PRIMARY_IDS.map((primaryId, i) => {
          const def = ROSTER.find((r) => r.primaryId === primaryId);
          return {
            id: i + 1,
            player_id: i + 1,
            primary_id: primaryId,
            name: def?.name ?? "Amigo",
            tag: null,
            created_at: new Date().toISOString(),
          };
        });
      case "get_cached_profile":
      case "get_cached_rlstats_profile":
        return null;
      case "list_profiles_cmd":
        return [PROFILE];
      case "get_active_profile_cmd":
        return PROFILE;
      case "get_daily_rollups":
        return { rollups: [] };
      case "get_analytics":
        return { summary: analyticsSummary() };
      // Every third match keeps no replay, to see how that looks too.
      case "get_match_track": {
        const match = history.find((m) => m.id === (args as { matchId: number }).matchId);
        return match && match.id % 3 !== 0 ? makeTrack(match, generateDetail(match)) : new ArrayBuffer(0);
      }
      case "get_position_heat":
        return makePositionHeat();
      case "get_custom_breakdown":
        return (args as { dimension: string }).dimension === "car"
          ? { available: true, dimension: "car", minSample: 3, buckets: CAR_BUCKETS }
          : { available: false };
      case "get_storage_stats_cmd":
        return {
          total_matches: history.length,
          total_events: 4200,
          database_size_bytes: 1_240_000,
          oldest_match_date: Math.floor(Date.now() / 1000) - 6 * 86400,
          db_path: "/mock/rlstats.db",
        };
      case "get_player_detail_by_primary_id":
      case "get_player_detail":
        return null;
      case "get_player_directory":
        return { players: [] };
      case "detect_rl_path":
        return [
          {
            path: "C:/Program Files (x86)/Steam/steamapps/common/rocketleague",
            platform: "steam",
            valid: true,
            source: "mock",
            configured: false,
          },
        ];
      case "detect_local_accounts_cmd":
        return [];
      case "inspect_rl_path":
        return {
          path:
            (args as { path?: string } | undefined)?.path ?? "C:/RocketLeague",
          platform: "steam",
          valid: true,
          source: "mock",
          configured: false,
        };
      case "configure_rl_ini_cmd":
      case "report_frontend_error":
        return null;
      case "configure_rl_ini_all_cmd":
        return [];
      case "get_pending_prompt":
        return label === "prompt"
          ? { kind: "mood", match_id: 0, take_focus: false, result: "win", score_for: 3, score_against: 2 }
          : null;
      case "get_prompt_state":
        return null;
      case "get_year_recaps":
        return mockRecaps.map((entry) => ({ ...entry, seen: !firstVisit || seenYears.has(entry.recap.year) }));
      case "mark_recap_seen":
        seenYears.add((args as { year: number }).year);
        return null;
      default:
        return null;
    }
  }, { shouldMockEvents: true });

  pushLiveEvent("MatchCreated", {});
  pushLiveEvent("CountdownBegin", {});
  startTicking();
}
