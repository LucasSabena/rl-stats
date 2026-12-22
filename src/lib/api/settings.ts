import {
  type AppSettings,
  type DetectedAccount,
  type InstallSyncResult,
  type Profile,
  type RlInstallation,
  type StorageStats,
} from "../types";
import { invokeCommand } from "./core";

/**
 * Every setting and its name on the Rust side. Typed as a full record so a
 * field added to `AppSettings` does not compile until it is mapped here, and
 * checked against the Rust struct in `settings.test.ts`: a field missing from
 * either list is a setting that silently never loads or never saves.
 */
export const SETTINGS_KEYS: Record<keyof AppSettings, string> = {
  playerName: "player_name",
  localPrimaryId: "local_primary_id",
  linkedPlayerIds: "linked_player_ids",
  autoStart: "auto_start",
  port: "port",
  dataRetentionDays: "data_retention_days",
  theme: "theme",
  language: "language",
  rlPath: "rl_path",
  rlPaths: "rl_paths",
  platform: "platform",
  activePlatform: "active_platform",
  defaultMatchType: "default_match_type",
  trackerApiKey: "tracker_api_key",
  trackerPlatform: "tracker_platform",
  trackerUsername: "tracker_username",
  rapidApiKey: "rapidapi_key",
  rapidApiEnabled: "rapidapi_enabled",
  parsebotApiKey: "parsebot_api_key",
  parsebotScraperId: "parsebot_scraper_id",
  parsebotEndpoint: "parsebot_endpoint",
  parsebotEnabled: "parsebot_enabled",
  mmrScraperEnabled: "mmr_scraper_enabled",
  trackerAutoRefresh: "tracker_auto_refresh",
  trackerRefreshIntervalMin: "tracker_refresh_interval_min",
  sessionGapMinutes: "session_gap_minutes",
  kickoffGoalThresholdSeconds: "kickoff_goal_threshold_seconds",
  overlayEnabled: "overlay_enabled",
  overlayOpacity: "overlay_opacity",
  overlayPositionX: "overlay_position_x",
  overlayPositionY: "overlay_position_y",
  overlayWidth: "overlay_width",
  overlayHeight: "overlay_height",
  overlayShowScore: "overlay_show_score",
  overlayShowPlayers: "overlay_show_players",
  overlayShowStats: "overlay_show_stats",
  overlayShowTimer: "overlay_show_timer",
  overlayFontScale: "overlay_font_scale",
  overlayPackId: "overlay_pack_id",
  overlayClickthrough: "overlay_clickthrough",
  overlayPlayerScope: "overlay_player_scope",
  overlayShowNames: "overlay_show_names",
  overlayShowPlayerScore: "overlay_show_player_score",
  overlayShowBoost: "overlay_show_boost",
  overlayShowMmr: "overlay_show_mmr",
  overlayShowSpeed: "overlay_show_speed",
  overlayServerEnabled: "overlay_server_enabled",
  overlayServerPort: "overlay_server_port",
  overlayBindLan: "overlay_bind_lan",
  overlayDelaySeconds: "overlay_delay_seconds",
  broadcastActiveState: "broadcast_active_state",
  chatEnabled: "chat_enabled",
  chatTwitchChannel: "chat_twitch_channel",
  chatKickChannel: "chat_kick_channel",
  chatShowBadges: "chat_show_badges",
  chatMaxMessages: "chat_max_messages",
  discordWebhook: "discord_webhook",
  obsWsEnabled: "obs_ws_enabled",
  obsWsUrl: "obs_ws_url",
  obsWsPassword: "obs_ws_password",
  obsAutoSwitch: "obs_auto_switch",
  obsSceneWaiting: "obs_scene_waiting",
  obsSceneLive: "obs_scene_live",
  obsSceneReplay: "obs_scene_replay",
  obsScenePost: "obs_scene_post",
  gameRunning: "game_running",
  warnOnProfileMismatch: "warn_on_profile_mismatch",
  autoSwitchProfileOnExactMatch: "auto_switch_profile_on_exact_match",
  autoSyncOnMatchEnd: "auto_sync_on_match_end",
  promptInGame: "prompt_in_game",
  promptFocusEnabled: "prompt_focus_enabled",
  promptTimeoutSecs: "prompt_timeout_secs",
  promptOnlyWhenGameRunning: "prompt_only_when_game_running",
  moodPromptEnabled: "mood_prompt_enabled",
  trainingTrackingEnabled: "training_tracking_enabled",
  weeklyGoalMatches: "weekly_goal_matches",
  weeklyGoalWins: "weekly_goal_wins",
};

interface RawStorageStats {
  total_matches?: number;
  totalMatches?: number;
  total_events?: number;
  totalEvents?: number;
  database_size_bytes?: number;
  databaseSizeBytes?: number;
  oldest_match_date?: number | null;
  oldestMatchDate?: number | null;
  db_path?: string | null;
  dbPath?: string | null;
}

type RawAppSettings = Record<string, unknown>;

/** Mirrors `impl Default for AppSettings`; only used for absent values. */
const SETTINGS_DEFAULTS: AppSettings = {
  playerName: "",
  localPrimaryId: null,
  linkedPlayerIds: [],
  autoStart: true,
  port: 49123,
  dataRetentionDays: 0,
  rlPath: null,
  rlPaths: [],
  platform: null,
  activePlatform: null,
  theme: "dark",
  language: "es",
  defaultMatchType: "ranked",
  trackerApiKey: null,
  trackerPlatform: null,
  trackerUsername: null,
  rapidApiKey: null,
  rapidApiEnabled: false,
  parsebotApiKey: null,
  parsebotScraperId: null,
  parsebotEndpoint: null,
  parsebotEnabled: false,
  mmrScraperEnabled: false,
  trackerAutoRefresh: true,
  trackerRefreshIntervalMin: 30,
  sessionGapMinutes: 30,
  kickoffGoalThresholdSeconds: 7,
  trainingTrackingEnabled: true,
  weeklyGoalMatches: 0,
  weeklyGoalWins: 0,
  overlayEnabled: false,
  overlayOpacity: 0.75,
  overlayPositionX: 40,
  overlayPositionY: 80,
  overlayWidth: 420,
  overlayHeight: 320,
  overlayShowScore: true,
  overlayShowPlayers: true,
  overlayShowStats: true,
  overlayShowTimer: true,
  overlayFontScale: "medium",
  overlayPackId: "",
  overlayClickthrough: true,
  overlayPlayerScope: "all",
  overlayShowNames: true,
  overlayShowPlayerScore: true,
  overlayShowBoost: false,
  overlayShowMmr: false,
  overlayShowSpeed: false,
  overlayServerEnabled: false,
  overlayServerPort: 9528,
  overlayBindLan: false,
  overlayDelaySeconds: 0,
  broadcastActiveState: "waiting",
  chatEnabled: false,
  chatTwitchChannel: "",
  chatKickChannel: "",
  chatShowBadges: true,
  chatMaxMessages: 30,
  discordWebhook: "",
  obsWsEnabled: false,
  obsWsUrl: "ws://127.0.0.1:4455",
  obsWsPassword: "",
  obsAutoSwitch: true,
  obsSceneWaiting: "",
  obsSceneLive: "",
  obsSceneReplay: "",
  obsScenePost: "",
  gameRunning: false,
  warnOnProfileMismatch: true,
  autoSwitchProfileOnExactMatch: false,
  autoSyncOnMatchEnd: true,
  promptInGame: true,
  promptFocusEnabled: false,
  promptTimeoutSecs: 30,
  promptOnlyWhenGameRunning: true,
  moodPromptEnabled: true,
};

const asPlatform = (value: unknown): "steam" | "epic" | null =>
  value === "steam" || value === "epic" ? value : null;

// Settings
export async function getSettings(): Promise<AppSettings> {
  const raw = await invokeCommand<RawAppSettings>("get_settings_cmd");
  const settings: Record<string, unknown> = { ...SETTINGS_DEFAULTS };
  for (const [key, rawKey] of Object.entries(SETTINGS_KEYS)) {
    if (raw[rawKey] !== undefined && raw[rawKey] !== null) {
      settings[key] = raw[rawKey];
    }
  }
  const mapped = settings as unknown as AppSettings;
  return {
    ...mapped,
    platform: asPlatform(raw.platform),
    activePlatform: asPlatform(raw.active_platform),
    rlPaths: Array.isArray(raw.rl_paths)
      ? (raw.rl_paths as string[])
      : mapped.rlPath
        ? [mapped.rlPath]
        : [],
  };
}

/**
 * Saves only the settings present in `patch`; the backend keeps the rest.
 * Send what changed, never a whole settings object read earlier: that would
 * overwrite whatever another screen saved in the meantime.
 */
export async function setSettings(patch: Partial<AppSettings>): Promise<void> {
  const settings: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    const rawKey = SETTINGS_KEYS[key as keyof AppSettings];
    if (rawKey && value !== undefined) settings[rawKey] = value;
  }
  return invokeCommand<void>("set_settings_cmd", { settings });
}

export async function configureRlIni(
  path: string,
  port?: number,
): Promise<void> {
  return invokeCommand<void>("configure_rl_ini_cmd", {
    path,
    port: port ?? 49123,
  });
}

export async function configureRlIniAll(
  paths: string[],
  port?: number,
): Promise<string[]> {
  return invokeCommand<string[]>("configure_rl_ini_all_cmd", {
    paths,
    port: port ?? 49123,
  });
}

export async function syncRlInstallations(): Promise<InstallSyncResult> {
  return invokeCommand<InstallSyncResult>("sync_rl_installations_cmd");
}

export async function detectRlPath(
  platform?: "steam" | "epic" | null,
): Promise<RlInstallation[]> {
  return invokeCommand<RlInstallation[]>("detect_rl_path", { platform });
}

export async function inspectRlPath(
  path: string,
  platform?: "steam" | "epic" | null,
): Promise<RlInstallation> {
  return invokeCommand<RlInstallation>("inspect_rl_path", { path, platform });
}

export async function detectLocalAccounts(): Promise<DetectedAccount[]> {
  return invokeCommand<DetectedAccount[]>("detect_local_accounts_cmd");
}

export async function reportFrontendError(
  message: string,
  stack?: string,
): Promise<void> {
  return invokeCommand<void>("report_frontend_error", {
    message,
    stack: stack ?? null,
  });
}

export async function exportDataJson(): Promise<string> {
  return invokeCommand<string>("export_data_json");
}

export async function importDataJson(content: string): Promise<void> {
  return invokeCommand<void>("import_data_json", { content });
}

export async function getStorageStats(): Promise<StorageStats> {
  const stats = await invokeCommand<RawStorageStats>("get_storage_stats_cmd");
  return {
    totalMatches: stats.totalMatches ?? stats.total_matches ?? 0,
    totalEvents: stats.totalEvents ?? stats.total_events ?? 0,
    databaseSizeBytes:
      stats.databaseSizeBytes ?? stats.database_size_bytes ?? 0,
    oldestMatchDate: stats.oldestMatchDate ?? stats.oldest_match_date ?? null,
    dbPath: stats.dbPath ?? stats.db_path ?? null,
  };
}

export async function clearAllData(): Promise<void> {
  return invokeCommand<void>("clear_all_data_cmd");
}

// ─── Profiles ────────────────────────────────────────────────────────────────

export async function listProfiles(): Promise<Profile[]> {
  return invokeCommand<Profile[]>("list_profiles_cmd");
}

export interface ProfileComparisonRow {
  id: string;
  name: string;
  isActive: boolean;
  playerName: string | null;
  matches: number;
  wins: number;
  winRate: number | null;
  lastMatchAt: string | null;
  trainingSessions: number;
}

export async function getProfileComparison(): Promise<ProfileComparisonRow[]> {
  return invokeCommand<ProfileComparisonRow[]>("get_profile_comparison_cmd");
}

export async function getActiveProfile(): Promise<Profile> {
  return invokeCommand<Profile>("get_active_profile_cmd");
}

export async function createProfile(
  name: string,
  playerName: string,
): Promise<Profile> {
  return invokeCommand<Profile>("create_profile_cmd", {
    name,
    playerName,
  });
}

export async function deleteProfile(id: string): Promise<void> {
  return invokeCommand<void>("delete_profile_cmd", { id });
}

export async function switchProfile(id: string): Promise<void> {
  return invokeCommand<void>("switch_profile_cmd", { id });
}

export async function renameProfile(
  id: string,
  newName: string,
): Promise<void> {
  return invokeCommand<void>("rename_profile_cmd", { id, newName });
}

export async function updateProfilePlayerIdentity(
  profileId: string,
  primaryId: string,
  playerName: string,
): Promise<void> {
  return invokeCommand<void>("update_profile_player_identity_cmd", {
    profileId,
    primaryId,
    playerName,
  });
}

/**
 * Links an extra platform id (Steam/Epic) of the SAME Rocket League account
 * to the active profile. Unlike `updateProfilePlayerIdentity`, this never
 * replaces the canonical identity — both ids count as the local player.
 */
export async function linkPlayerIdentity(
  primaryId: string,
  playerName?: string,
): Promise<void> {
  return invokeCommand<void>("link_player_identity_cmd", {
    primaryId,
    playerName: playerName ?? null,
  });
}

export async function findMatchingProfile(
  primaryId: string,
  playerName: string,
): Promise<Profile | null> {
  return invokeCommand<Profile | null>("find_matching_profile_cmd", {
    primaryId,
    playerName,
  });
}

// ─── Data retention & backups ───────────────────────────────────────────────

export interface RetentionPreview {
  count: number;
  oldestStartTime: string | null;
  newestStartTime: string | null;
  cutoff: string;
}

/** How many matches a retention run would delete (read-only). */
export async function previewDataRetention(
  days: number,
): Promise<RetentionPreview> {
  return invokeCommand<RetentionPreview>("preview_data_retention_cmd", {
    days,
  });
}

/** Deletes matches older than `days`. Called only after double confirmation. */
export async function applyDataRetention(days: number): Promise<number> {
  return invokeCommand<number>("apply_data_retention_cmd", { days });
}

export interface DatabaseBackupInfo {
  name: string;
  path: string;
  sizeBytes: number;
  modifiedAt: string | null;
  profileId: string | null;
  playerName: string | null;
  matchCount: number | null;
}

export async function listDatabaseBackups(): Promise<DatabaseBackupInfo[]> {
  return invokeCommand<DatabaseBackupInfo[]>("list_database_backups_cmd");
}

/**
 * Stages a backup for restore. The app must be relaunched afterwards; the
 * swap happens at startup and the previous database is kept as a backup.
 */
export async function restoreDatabaseBackup(path: string): Promise<void> {
  return invokeCommand<void>("restore_database_backup_cmd", { path });
}
