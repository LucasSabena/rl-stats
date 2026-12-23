// Mirrored from Rust backend (serde rename_all = "camelCase")

export type ConnectionStatus =
  | "connected"
  | "disconnected"
  | "connecting"
  | "game_not_running";

export type Team = 0 | 1 | -1;

export interface Player {
  id: string;
  name: string;
  team: Team;
  score: number;
  goals: number;
  shots: number;
  assists: number;
  saves: number;
  demos: number;
  touches: number;
  /** Null when the game does not show this car, which is every rival. */
  boostAmount: number | null;
  /** km/h; null like `boostAmount`. */
  speed: number | null;
  /** Body asset (`body_octane`); `carName` turns it into a name. */
  car?: string | null;
  mmr?: number | null;
  kickoffGoals?: number;
}

/** What a car did while the ball was in play. */
export interface PlayerTelemetry {
  /** Seconds measured; the other `seconds` are part of it. */
  seconds: number;
  /** km/h. */
  avgSpeed: number;
  /** Metres. */
  distance: number;
  supersonicSeconds: number;
  airSeconds: number;
  boostUsed: number;
  boostCollected: number;
  emptySeconds: number;
  fullSeconds: number;
}

/**
 * A hit on the ball: `[x, y, z, km/h before, km/h after, clock, when]`, in game
 * units. The clock is null in overtime. `when` is in tenths of a second since
 * the match started; matches recorded by 4.4.0 do not have it.
 */
export type BallHit = [
  x: number,
  y: number,
  z: number,
  before: number,
  after: number,
  clock: number | null,
  when?: number | null,
];

export interface PlayerStats extends Player {
  mvp?: boolean;
  mmr?: number | null;
  head_to_head?: HeadToHeadRecord | null;
  /** Null for rivals and for matches recorded by older versions. */
  telemetry?: PlayerTelemetry | null;
  hits?: BallHit[];
}

export interface GameState {
  timeRemaining: number;
  isOvertime: boolean;
  /** A saved replay is being watched; nothing of it is recorded. */
  isReplay: boolean;
  arena: string | null;
  ballSpeed: number;
  ballPosition: {
    x: number;
    y: number;
    z: number;
  } | null;
}

export interface LiveMatchState {
  matchGuid: string | null;
  players: Player[];
  gameState: GameState;
  teamBlueScore: number;
  teamOrangeScore: number;
  playerCount?: number;
  matchType?: string | null;
  /** Seconds of the current Free Play stint; null during real matches. */
  trainingElapsedSeconds?: number | null;
}

export interface SessionSummary {
  match_guid: string;
  duration_seconds: number;
  score_blue: number;
  score_orange: number;
  winner: number | null;
  local_primary_id: string | null;
  local_team_num: number | null;
  match_type?: string | null;
  /** "completed" | "draw" | "cancelled" (absent on older payloads). */
  status?: string | null;
  kickoff_goals_scored?: number;
  kickoff_goals_conceded?: number;
  players: {
    id: number;
    primary_id: string;
    name: string;
    team_num: number;
    stats: Record<string, unknown>;
  }[];
}

export type RlEventType =
  | "UpdateState"
  | "BallHit"
  | "GoalScored"
  | "CrossbarHit"
  | "StatfeedEvent"
  | "MatchCreated"
  | "MatchEnded"
  | "GoalReplayStart"
  | "GoalReplayEnd"
  | "PlayerJoined"
  | "PlayerLeft"
  | "CountdownBegin"
  | "MatchPaused"
  | "MatchUnpaused"
  | "ClockUpdatedSeconds"
  | "RoundStarted";

export interface RlEvent {
  id: string;
  type: RlEventType;
  timestamp: number;
  /** Tenths of a second since the match started. */
  tenths?: number;
  data: Record<string, unknown>;
}

export interface MatchSummary {
  id: number;
  matchGuid: string | null;
  startTime: number;
  endTime: number | null;
  durationSeconds: number | null;
  arena: string | null;
  teamBlueScore: number;
  teamOrangeScore: number;
  winnerTeamNum: number | null;
  /** Match lifecycle: "completed" | "draw" | "cancelled". A null winner is a
   * draw only when status says so — cancelled lobbies must never render as
   * draws. */
  status?: string | null;
  localTeamNum?: number | null;
  isOnline: boolean;
  isOvertime: boolean;
  matchType?: MatchType | null;
  playlist?: string | null;
  /** Self-reported post-match mood (`very_happy`…`very_angry`), null = unrated. */
  mood?: string | null;
  /** Free-form user notes (editable from the match detail/edit modal). */
  notes?: string | null;
  /** User tags for filtering and grouping matches. */
  tags?: string[] | null;
}

export interface MatchDetail extends MatchSummary {
  players: PlayerStats[];
  events: RlEvent[];
  goals: Goal[];
}

export interface Goal {
  id: string;
  scorerId: string;
  scorerName: string;
  scorerTeam: Team;
  assisterId?: string;
  assisterName?: string;
  time: number;
  /** km/h; 0 when unknown. */
  ballSpeed: number;
  /** Where the ball went in, `[x, y, z]` in game units. */
  location?: number[] | null;
  /** Who touched the ball last, when it was not the scorer. */
  deflectedBy?: string | null;
}

export interface MatchFilters {
  search?: string;
  result?: "win" | "loss" | "draw" | "cancelled" | null;
  mode?: string | null;
  matchType?: MatchType | null;
  dateFrom?: number | null;
  dateTo?: number | null;
  limit?: number;
  offset?: number;
}

export type AnalyticsPeriod =
  | "day"
  | "week"
  | "month"
  | "session"
  | "year"
  | "alltime";

/** Explicit local-date bounds (e.g. a competitive season). Wins over the
 * relative-days period on the backend. */
export interface DateRange {
  startDate: string; // YYYY-MM-DD
  endDate: string; // YYYY-MM-DD
}

export interface AnalyticsData {
  period: AnalyticsPeriod;
  totalMatches: number;
  wins: number;
  losses: number;
  winRate: number;
  avgScore: number;
  avgGoals: number;
  avgAssists: number;
  avgSaves: number;
  avgShots: number;
  avgBoost: number;
  totalGoals: number;
  totalAssists: number;
  totalSaves: number;
  totalShots: number;
  totalDemos: number;
  totalKickoffGoalsScored: number;
  totalKickoffGoalsConceded: number;
  avgKickoffGoalsScored: number;
  avgKickoffGoalsConceded: number;
  bestStreak: number;
  currentStreak: number;
  peakSpeed: number;
  avgDuration: number;
}

export interface DailyRollup {
  date: string;
  matchesPlayed: number;
  wins: number;
  losses: number;
  avgScore: number;
  totalGoals: number;
  goalsConceded: number;
  totalShots: number;
  totalSaves: number;
  totalDemos: number;
  totalAssists: number;
  avgDurationSeconds: number;
  kickoffGoalsScored: number;
  kickoffGoalsConceded: number;
}

export interface MatchSession {
  id: number;
  start_time: string;
  end_time: string;
  duration_seconds: number;
  match_count: number;
  wins: number;
  losses: number;
  unknown: number;
  goals_scored: number;
  goals_conceded: number;
  total_shots: number;
  total_saves: number;
  total_assists: number;
  total_demos: number;
  kickoff_goals_scored?: number;
  kickoff_goals_conceded?: number;
}

// ─── Career records ─────────────────────────────────────────────────────────

export interface CareerRecord {
  id: string;
  value: number;
  matchId: number | null;
  matchGuid: string | null;
  startTime: string | null;
}

export interface CareerSessionHighlight {
  id: number;
  startTime: string;
  durationSeconds: number;
  matchCount: number;
  wins: number;
  losses: number;
  winRate: number;
  goalsScored: number;
  goalsConceded: number;
}

export interface CareerBestDay {
  date: string;
  wins: number;
  matches: number;
  winRate: number;
}

export interface CareerRecords {
  /** Present and false when the profile has no local identity yet. */
  available?: boolean;
  totalMatches: number;
  wins: number;
  losses: number;
  totalGoals: number;
  totalAssists: number;
  totalSaves: number;
  totalShots: number;
  totalDemos: number;
  playtimeSeconds: number;
  avgScore: number;
  avgBoost: number;
  peakSpeed: number;
  hatTricks: number;
  overtimeWins: number;
  overtimeMatches: number;
  firstMatch: string | null;
  lastMatch: string | null;
  bestStreak: number;
  currentStreak: number;
  records: CareerRecord[];
  bestDay: CareerBestDay | null;
  bestSession: CareerSessionHighlight | null;
  longestSession: CareerSessionHighlight | null;
}

export interface SessionMatchPlayer {
  team_num: number;
  score: number;
  goals: number;
  shots: number;
  assists: number;
  saves: number;
  demos: number;
  speed: number;
  boost: number;
  touches: number;
  name: string;
  primary_id: string;
  kickoff_goals?: number;
}

export interface SessionMatch {
  id: number;
  guid: string;
  start_time: string;
  end_time: string | null;
  arena: string | null;
  score_blue: number;
  score_orange: number;
  winner: number | null;
  is_online: boolean;
  is_overtime: boolean;
  duration_seconds: number;
  match_type: string | null;
  playlist: string | null;
  players: SessionMatchPlayer[];
  local_team: number | null;
  is_win: boolean;
  goal_diff: number | null;
  kickoff_goals_scored?: number;
  kickoff_goals_conceded?: number;
  mood?: string | null;
}

export interface InsightsData {
  available: boolean;
  totalMatches?: number;
  playlists?: { name: string; played: number; won: number; winRate: number }[];
  bestPlaylist?: string;
  bestPlaylistWR?: number;
  byHour?: { hour: number; played: number; won: number; winRate: number }[];
  bestHour?: number;
  bestHourWR?: number;
  otGames?: number;
  otWins?: number;
  otLosses?: number;
  otWinRate?: number;
  closeGames?: number;
  closeWinRate?: number;
  blowoutGames?: number;
  blowoutWins?: number;
  blowoutLosses?: number;
  blowoutWinRate?: number;
  comebackWins?: number;
  collapseLosses?: number;
  contrib?: {
    goalsPct: number;
    assistsPct: number;
    savesPct: number;
    shotsPct: number;
    demosPct: number;
  };
  byWeekday?: { weekday: number; played: number; won: number; winRate: number }[];
  bestWeekday?: number;
  bestWeekdayWR?: number;
  heatmap?: { weekday: number; hour: number; played: number; won: number; winRate: number }[];
  byArena?: { name: string; played: number; won: number; winRate: number }[];
  /** Backend sample threshold below which a bucket is never picked as "best". */
  minSample?: number;
}

export interface PlayerAnalyticsMatch {
  id: number;
  guid: string;
  start_time: string;
  end_time: string | null;
  arena: string | null;
  score_blue: number;
  score_orange: number;
  winner: number | null;
  is_online: boolean;
  is_overtime: boolean;
  duration_seconds: number;
  match_type: string | null;
  playlist: string | null;
  team_num: number;
  is_win: boolean;
  goal_diff: number;
  goals: number;
  assists: number;
  saves: number;
  shots: number;
  score: number;
  demos: number;
  kickoff_goals: number;
  mood?: string | null;
  was_comeback: boolean;
  was_collapse: boolean;
}

export interface OverlayServerStatus {
  running: boolean;
  port: number;
  connected_clients: number;
  /** Persistent admin token used to build overlay URLs; empty when stopped. */
  token?: string;
  /** LAN tournament mode (server listens on all interfaces). */
  bind_lan?: boolean;
  /** Broadcast delay applied to the overlay feed, in seconds. */
  delay_seconds?: number;
  active_state?: string;
}

// ─── Broadcast Studio ───────────────────────────────────────────────────────

export interface BroadcastToken {
  id: string;
  token: string;
  role: "admin" | "referee" | "viewer" | string;
  label: string;
  createdAt: string;
}

export interface BroadcastAsset {
  id: string;
  kind: "logo" | "image" | "font" | "audio" | string;
  name: string;
  fileName: string;
  mime: string;
  sizeBytes: number;
  createdAt: string;
  url: string;
}

export interface FontOption {
  id: string;
  label: string;
  stack: string;
  bundled: boolean;
  vibe: string;
}

export interface BroadcastPack {
  id: string;
  name: string;
  baseId?: string | null;
  builtIn: boolean;
  description?: string;
  tokens: Record<string, unknown>;
}

export interface PacksResponse {
  packs: BroadcastPack[];
  fonts: FontOption[];
}

/** One entry in a scene layout: position/size in % of the 16:9 stage. */
export interface SceneModule {
  module: string;
  x: number;
  y: number;
  w: number;
  h: number;
  enabled?: boolean;
  team?: "blue" | "orange";
  [key: string]: unknown;
}

export interface BroadcastScene {
  id: string;
  name: string;
  packId: string;
  state: "waiting" | "live" | "replay" | "post" | "brb" | string;
  layout: Record<string, SceneModule>;
  updatedAt: string;
}

export interface BroadcastTeam {
  id: string;
  name: string;
  tag: string;
  colorPrimary: string;
  colorSecondary: string;
  logoAssetId?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TeamPlayer {
  id: string;
  teamId: string;
  name: string;
  primaryId?: string | null;
  createdAt: string;
}

export interface TeamSnapshot {
  id: string;
  name: string;
  tag: string;
  colorPrimary: string;
  colorSecondary: string;
  logoUrl: string;
}

export interface SeriesGame {
  index: number;
  winnerTeamId?: string | null;
  scoreA: number;
  scoreB: number;
  arena?: string | null;
  durationSeconds: number;
}

export interface SeriesSnapshot {
  available: boolean;
  id?: string;
  name?: string;
  format?: number;
  winsNeeded?: number;
  scoreA?: number;
  scoreB?: number;
  status?: string;
  winnerTeamId?: string | null;
  teamA?: TeamSnapshot | null;
  teamB?: TeamSnapshot | null;
  games?: SeriesGame[];
}

export interface ChatStatus {
  running: string[];
  enabled?: boolean;
}

// ─── Tournaments ────────────────────────────────────────────────────────────

export interface Tournament {
  id: string;
  name: string;
  format: "single_elim" | "round_robin" | string;
  bestOf: number;
  status: "draft" | "live" | "finished" | string;
  settings: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
}

export interface TournamentTeam {
  tournamentId: string;
  teamId: string;
  seed: number;
  checkedIn: boolean;
}

export interface TournamentMatch {
  id: string;
  tournamentId: string;
  round: number;
  position: number;
  bracket: string;
  teamAId?: string | null;
  teamBId?: string | null;
  scoreA: number;
  scoreB: number;
  winnerTeamId?: string | null;
  seriesId?: string | null;
  status: "pending" | "live" | "finished" | string;
  station?: string | null;
  scheduledAt?: string | null;
}

export interface RecordingSummary {
  id: string;
  label: string;
  startedAt: number;
  endedAt?: number | null;
  durationMs: number;
  events: number;
  sizeBytes: number;
  matchGuid?: string | null;
  active: boolean;
}

export interface RecordingStatus {
  recording: boolean;
  replaying: boolean;
}

export interface TournamentSnapshot {
  available: boolean;
  id?: string;
  name?: string;
  format?: string;
  bestOf?: number;
  status?: string;
  rounds?: number;
  teams?: Array<{
    teamId: string;
    seed: number;
    checkedIn: boolean;
    team: BroadcastTeam;
  }>;
  matches?: TournamentMatch[];
}

export interface ChatEmote {
  name: string;
  url: string;
}

export interface ChatMessage {
  platform: string;
  user: string;
  text: string;
  color?: string | null;
  badges: string[];
  emotes: ChatEmote[];
  timestamp: number;
}

/** Camel-case live match payload as broadcast by the overlay WebSocket. */
export interface OverlayMatchState {
  matchGuid?: string | null;
  arena?: string | null;
  isOnline?: boolean;
  isOvertime?: boolean;
  timeRemaining?: number;
  scoreBlue?: number;
  scoreOrange?: number;
  players?: Array<{
    name: string;
    team: number;
    score?: number;
    goals?: number;
    shots?: number;
    assists?: number;
    saves?: number;
    boost?: number | null;
    speed?: number | null;
  }>;
  ballSpeed?: number;
  playerCount?: number;
  matchType?: string | null;
}

// ─── Session-pattern analytics ─────────────────────────────────────────────

export interface CurvePoint {
  n?: number;
  bucket?: number;
  label: string;
  startMinutes?: number;
  played: number;
  won: number;
  lost: number;
  winRate: number;
  avgGoals: number;
  avgAssists: number;
  avgSaves: number;
  avgShots: number;
  avgDemos: number;
  avgScore: number;
}

export interface CurveBreakpoint {
  /** Game number / minute bucket after which the drop starts. */
  splitAfter?: number;
  splitAfterBucket?: number;
  splitAfterMinutes?: number;
  beforeWr: number;
  afterWr: number;
  beforeN: number;
  afterN: number;
}

export interface SessionCurveData {
  available: boolean;
  totalMatches?: number;
  totalSessions?: number;
  byGameNumber?: CurvePoint[];
  byMinute?: CurvePoint[];
  momentum?: {
    afterWin: CurvePoint;
    afterLoss: CurvePoint;
    firstOfDay: CurvePoint;
    restOfDay: CurvePoint;
  };
  breakpointGame?: CurveBreakpoint | null;
  breakpointMinute?: CurveBreakpoint | null;
  minSample?: number;
}

export interface TeammateEntry {
  primaryId: string;
  name: string;
  played: number;
  won: number;
  lost: number;
  winRate: number;
  isFriend: boolean;
}

export interface TeammateData {
  available: boolean;
  teammates?: TeammateEntry[];
  byTeamSize?: { teamSize: number; played: number; won: number; lost: number; winRate: number }[];
  minSample?: number;
}

export type BreakdownDimension =
  | "hour"
  | "weekday"
  | "playlist"
  | "arena"
  | "car"
  | "match_type"
  | "mood"
  | "game_number"
  | "minute_bucket"
  | "prev_result";

export interface BreakdownBucket extends CurvePoint {
  key: string;
  /** Driving averages; null when none of these matches measured them. */
  avgSpeed?: number | null;
  boostPerMinute?: number | null;
  emptyPct?: number | null;
  airPct?: number | null;
}

export interface BreakdownData {
  available: boolean;
  dimension?: string;
  buckets?: BreakdownBucket[];
  minSample?: number;
}

export interface KickoffBackfillReport {
  goalsScanned: number;
  kickoffFound: number;
  matchesUpdated: number;
  unattributed: number;
  estimatedMatches: number;
  matchesWithoutData: number;
  rollupsRebuilt?: boolean | string;
}
export interface OverlayUrl {
  /** Stable identifier (used as React key and scene presets). */
  id: string;
  name: string;
  /** One-line explanation of what the overlay shows. */
  description: string;
  url: string;
}

/** Optional query-string customization for the enhanced overlay. */
export interface OverlaySceneConfig {
  title: string;
  blueName: string;
  orangeName: string;
  blueLogo: string;
  orangeLogo: string;
  series: number | null;
  hide: string;
  alertTypes: string;
  alertDuration?: number | null;
  alertPosition?: "top" | "bottom" | "center" | "";
  alertMax?: number | null;
  showSpeed?: boolean;
}

export type MatchType =
  | "ranked"
  | "casual"
  | "tournament"
  | "training"
  | "other";

export type PlaylistFilter =
  | "all"
  | "duel"
  | "doubles"
  | "standard"
  | "chaos"
  | "rumble"
  | "dropshot"
  | "hoops"
  | "snowday"
  | "other";

export type MatchTypeFilter = "all" | MatchType;

export type DataScope = "me" | "team";

export interface CloudConfig {
  enabled: boolean;
  supabase_url?: string | null;
  supabase_anon_key?: string | null;
  device_name?: string | null;
  cloud_profile_id?: string | null;
  cloud_profile_ids?: Record<string, string>;
  cloud_sync_enabled: boolean;
  plan_code?: string | null;
  plan_status?: string | null;
  last_sync_at?: string | null;
}

export interface CloudSyncStatus {
  configured: boolean;
  enabled: boolean;
  cloud_sync_enabled: boolean;
  plan_code?: string | null;
  plan_status?: string | null;
  device_id: string;
  pending_app_changes: number;
  failed_app_changes: number;
  last_sync_at?: string | null;
}

export interface SyncStatus {
  device_id: string;
  protocol_version: string;
  pending_changes: number;
  failed_changes: number;
  last_pulled_revision: number;
}

export interface CloudPushRequest {
  p_local_device_id: string;
  p_device_name?: string | null;
  p_platform: string;
  p_app_version: string;
  p_batch_idempotency_key: string;
  p_profile_id?: string | null;
  p_changes: Array<{
    local_outbox_id: number;
    entity_type: string;
    entity_key: string;
    operation: "upsert" | "delete";
    payload_json: unknown;
    idempotency_key: string;
  }>;
}

export interface AppSettings {
  playerName?: string;
  localPrimaryId?: string | null;
  /** Other platform ids bound to the same local player (Steam/Epic). */
  linkedPlayerIds?: string[];
  autoStart: boolean;
  port?: number;
  dataRetentionDays?: number;
  theme?: string;
  language?: string;
  rlPath: string | null;
  rlPaths?: string[];
  platform: "steam" | "epic" | null;
  activePlatform?: "steam" | "epic" | null;
  defaultMatchType: MatchType;
  trackerApiKey?: string | null;
  trackerPlatform?: string | null;
  trackerUsername?: string | null;
  rapidApiKey?: string | null;
  rapidApiEnabled?: boolean;
  parsebotApiKey?: string | null;
  parsebotScraperId?: string | null;
  parsebotEndpoint?: string | null;
  parsebotEnabled?: boolean;
  mmrScraperEnabled?: boolean;
  trackerAutoRefresh?: boolean;
  trackerRefreshIntervalMin?: number;
  sessionGapMinutes?: number;
  kickoffGoalThresholdSeconds?: number;
  overlayEnabled?: boolean;
  overlayOpacity?: number;
  overlayPositionX?: number;
  overlayPositionY?: number;
  overlayWidth?: number;
  overlayHeight?: number;
  overlayShowScore?: boolean;
  overlayShowPlayers?: boolean;
  overlayShowStats?: boolean;
  overlayShowTimer?: boolean;
  overlayFontScale?: string;
  overlayPackId?: string;
  overlayClickthrough?: boolean;
  overlayPlayerScope?: "all" | "team";
  overlayShowNames?: boolean;
  overlayShowPlayerScore?: boolean;
  overlayShowBoost?: boolean;
  overlayShowMmr?: boolean;
  overlayShowSpeed?: boolean;
  overlayServerEnabled?: boolean;
  overlayServerPort?: number;
  overlayBindLan?: boolean;
  overlayDelaySeconds?: number;
  broadcastActiveState?: string;
  chatEnabled?: boolean;
  chatTwitchChannel?: string;
  chatKickChannel?: string;
  chatShowBadges?: boolean;
  chatMaxMessages?: number;
  discordWebhook?: string;
  obsWsEnabled?: boolean;
  obsWsUrl?: string;
  obsWsPassword?: string;
  obsAutoSwitch?: boolean;
  obsSceneWaiting?: string;
  obsSceneLive?: string;
  obsSceneReplay?: string;
  obsScenePost?: string;
  gameRunning?: boolean;
  warnOnProfileMismatch?: boolean;
  autoSwitchProfileOnExactMatch?: boolean;
  autoSyncOnMatchEnd?: boolean;
  /** Post-match card over the game that never takes focus from it. */
  promptInGame?: boolean;
  /** Let that card take focus (full gamepad and keyboard). */
  promptFocusEnabled?: boolean;
  promptTimeoutSecs?: number;
  promptOnlyWhenGameRunning?: boolean;
  moodPromptEnabled?: boolean;
  trainingTrackingEnabled?: boolean;
  weeklyGoalMatches?: number;
  weeklyGoalWins?: number;
}

export interface TrainingStats {
  totalSessions: number;
  totalSeconds: number;
  avgSessionSeconds: number;
  days: { date: string; sessions: number; totalSeconds: number }[];
  byHour: { hour: number; sessions: number; totalSeconds: number }[];
  enabled?: boolean;
  period?: number;
}

// ─── Overlay Window ─────────────────────────────────────────────────────────

export interface OverlayWindowState {
  visible: boolean;
  clickthrough: boolean;
  opacity: number;
  position_x: number;
  position_y: number;
  width: number;
  height: number;
}

export interface OverlayDisplaySettings {
  showScore: boolean;
  showPlayers: boolean;
  showStats: boolean;
  showTimer: boolean;
  fontScale: "small" | "medium" | "large";
  opacity: number;
  playerScope: "all" | "team";
  showNames: boolean;
  showPlayerScore: boolean;
  showBoost: boolean;
  showMmr: boolean;
  showSpeed: boolean;
}

export type OverlayPositionPreset =
  | "top-left"
  | "top-right"
  | "bottom-left"
  | "bottom-right"
  | "custom";

export interface OverlayPackTokens {
  id: string;
  name: string;
  tokens: Record<string, unknown>;
  fonts: FontOption[];
}

export interface OverlayConfigForm {
  enabled: boolean;
  opacity: number;
  positionPreset: OverlayPositionPreset;
  positionX: number;
  positionY: number;
  width: number;
  height: number;
  showScore: boolean;
  showPlayers: boolean;
  showStats: boolean;
  showTimer: boolean;
  fontScale: "small" | "medium" | "large";
  packId: string;
  clickthrough: boolean;
  playerScope: "all" | "team";
  showNames: boolean;
  showPlayerScore: boolean;
  showBoost: boolean;
  showMmr: boolean;
  showSpeed: boolean;
}

export interface UpdateInfo {
  version: string;
  notes: string;
  date: string;
  mandatory: boolean;
}

export interface StorageStats {
  totalMatches: number;
  totalEvents: number;
  databaseSizeBytes: number;
  oldestMatchDate: number | null;
  dbPath?: string | null;
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: string;
  type: "success" | "error" | "warning" | "info";
  title: string;
  message?: string;
  duration?: number;
  /** Optional inline action (e.g. "Deshacer"). Keeps the toast alive longer. */
  action?: ToastAction;
}

// ─── Tracker Network ─────────────────────────────────────────────────────────

export type TrackerPlatform = "epic" | "steam" | "psn" | "xbl" | "switch";

export interface RankTier {
  index: number;
  name: string;
}

export interface RankDivision {
  index: number;
  name: string;
}

export interface RankInfo {
  tier: RankTier;
  division: RankDivision;
  imageUrl: string | null;
}

export interface PlaylistStats {
  rank: RankInfo | null;
  mmr: number | null;
  matchesPlayed: number | null;
  winStreak: number | null;
  loseStreak: number | null;
}

export interface OverviewStats {
  assists: number | null;
  goals: number | null;
  goalShotRatio: number | null;
  mvps: number | null;
  saves: number | null;
  shots: number | null;
  wins: number | null;
  seasonRank: RankInfo | null;
}

export interface RankedPlaylists {
  duel: PlaylistStats | null;
  double: PlaylistStats | null;
  standard: PlaylistStats | null;
}

export interface ExtraPlaylists {
  dropshot: PlaylistStats | null;
  hoops: PlaylistStats | null;
  rumble: PlaylistStats | null;
  snowday: PlaylistStats | null;
}

export interface LinkedAccount {
  platform: string;
  username: string;
}

export interface TrackerStats {
  overview: OverviewStats;
  ranked: RankedPlaylists;
  extra: ExtraPlaylists;
  unranked: PlaylistStats | null;
  totalMatchesPlayed: number | null;
}

export interface TrackerProfile {
  platform: string;
  username: string;
  avatarUrl: string | null;
  countryCode: string | null;
  linkedAccounts: LinkedAccount[];
  stats: TrackerStats;
}

export interface TrackerSettings {
  apiKey: string;
  platform: TrackerPlatform;
  username: string;
  autoRefresh: boolean;
  refreshIntervalMin: number;
}

export interface LiveMmrPlayer {
  primaryId: string;
  playerName: string;
  platform: string;
  identifier: string;
  playlist: string | null;
  mmr: number | null;
  rankName: string | null;
  division: string | null;
  matchesPlayed: number | null;
  source: string | null;
  cached: boolean;
  estimated: boolean;
  stale: boolean;
  estimateMatchesSinceRefresh: number | null;
  updatedAt: string | null;
  warning: string | null;
  error: string | null;
}

export interface LiveMmrSnapshot {
  playlist: string | null;
  playlistCandidates: string[];
  playlistConfidence: string;
  fetchedAt: string;
  players: LiveMmrPlayer[];
  exactCount: number;
  historicalCount: number;
  estimatedCount: number;
  unavailableCount: number;
  averageMmr: number | null;
}

/** Stored local MMR for one playlist (settings manual-MMR form). */
export interface LocalMmrEntry {
  mmr: number;
  /** false = trusted (manual entry or fresh online sync); true = projected. */
  estimated: boolean;
  matchesSinceRefresh: number;
  updatedAt: string;
}

export interface MmrProviderHealth {
  provider: string;
  lastStatus: string;
  lastError: string | null;
  lastOkAt: string | null;
  lastAttemptAt: string;
  latencyMs: number | null;
  successCount: number;
  failureCount: number;
}

export interface MmrProviderTestEntry {
  playlist: string;
  mmr: number | null;
  rankName: string | null;
  division: string | null;
  matchesPlayed: number | null;
}

export interface MmrProviderTestResult {
  provider: string;
  ok: boolean;
  message: string;
  latencyMs: number;
  entries: MmrProviderTestEntry[];
}

export interface RlInstallation {
  path: string;
  platform: "steam" | "epic";
  valid: boolean;
  source: string;
  configured: boolean;
}

export interface InstallSyncResult {
  paths: string[];
  configured: string[];
  failures: string[];
}

export interface DetectedAccount {
  primary_id: string;
  platform: "steam" | "epic";
  display_name: string;
  account_name: string;
  active: boolean;
  source: string;
}

// ─── Player Directory ────────────────────────────────────────────────────────

export interface HeadToHeadRecord {
  wins_against: number;
  losses_against: number;
  wins_together: number;
  losses_together: number;
}

export interface PlayerDirectoryEntry {
  player_id: number;
  primary_id: string;
  name: string;
  total_matches: number;
  matches_as_teammate: number;
  matches_as_opponent: number;
  first_seen: string;
  last_seen: string;
  wins_together: number;
  losses_together: number;
  wins_against: number;
  losses_against: number;
  avg_score_teammate: number;
  avg_goals_teammate: number;
  avg_assists_teammate: number;
}

export interface PlayerDetailRecord {
  player_id: number;
  primary_id: string;
  name: string;
  total_matches: number;
  matches_as_teammate: number;
  matches_as_opponent: number;
  first_seen: string;
  last_seen: string;
  wins_together: number;
  losses_together: number;
  wins_against: number;
  losses_against: number;
  total_goals_together: number;
  total_assists_together: number;
  total_saves_together: number;
  total_shots_together: number;
  total_goals_against: number;
  total_assists_against: number;
  total_saves_against: number;
  total_shots_against: number;
  recent_matches: PlayerMatchEntry[];
}

export interface PlayerMatchEntry {
  match_id: number;
  match_guid: string;
  start_time: string;
  arena: string | null;
  playlist: string | null;
  relationship: "teammate" | "opponent";
  goals: number;
  assists: number;
  saves: number;
  shots: number;
  score: number;
  demos: number;
}

export interface Profile {
  id: string;
  name: string;
  createdAt: string;
  created_at?: string;
  player_name?: string | null;
  local_primary_id?: string | null;
}

// ─── Friends ─────────────────────────────────────────────────────────────────

export interface FriendRecord {
  id: number;
  player_id: number;
  primary_id: string;
  name: string;
  tag: string | null;
  created_at: string;
}

// ─── User Presets ────────────────────────────────────────────────────────────

export interface CameraSettings {
  fov: number;
  height: number;
  angle: number;
  distance: number;
  stiffness: number;
  swivelSpeed: number;
  transitionSpeed: number;
  ballCamera: string;
  cameraShake: string;
}

export interface ControlSettings {
  powerslide: string;
  airRollLeft: string;
  airRollRight: string;
  boost: string;
  jump: string;
  ballCam: string;
  brake: string;
  throttle: string;
}

export interface DeadzoneSettings {
  deadzoneShape: string;
  deadzone: number;
  dodgeDeadzone: number;
  aerialSensitivity: number;
  steeringSensitivity: number;
}

export interface HardwareSettings {
  controller: string;
  monitor: string;
  headset: string;
}

export interface UserPreset {
  id: number;
  name: string;
  description?: string | null;
  camera?: CameraSettings | null;
  controls?: ControlSettings | null;
  deadzone?: DeadzoneSettings | null;
  hardware?: HardwareSettings | null;
  createdAt: string;
  updatedAt: string;
}

export interface UserPresetInput {
  id?: number;
  name: string;
  description?: string | null;
  camera?: CameraSettings | null;
  controls?: ControlSettings | null;
  deadzone?: DeadzoneSettings | null;
  hardware?: HardwareSettings | null;
}
