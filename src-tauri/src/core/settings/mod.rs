use crate::core::storage::DbPool;
use crate::error::{AppError, AppResult};
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use tracing::{info, warn};

/// Application settings persisted in the database.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub player_name: String,
    pub local_primary_id: Option<String>,
    /// Other platform ids bound to the same local player (e.g. the same
    /// Rocket League account reached through Steam and Epic). `local_primary_id`
    /// stays the canonical identity; entries here count as "me" for match
    /// detection and analytics instead of silently replacing the primary id.
    pub linked_player_ids: Vec<String>,
    pub auto_start: bool,
    pub port: u16,
    pub data_retention_days: i32,
    pub rl_path: Option<String>,
    pub rl_paths: Vec<String>,
    pub platform: Option<String>,
    pub active_platform: Option<String>,
    pub theme: String,
    pub language: String,
    pub default_match_type: Option<String>,
    pub tracker_api_key: Option<String>,
    pub tracker_platform: Option<String>,
    pub tracker_username: Option<String>,
    pub rapidapi_key: Option<String>,
    pub rapidapi_enabled: bool,
    pub parsebot_api_key: Option<String>,
    pub parsebot_scraper_id: Option<String>,
    pub parsebot_endpoint: Option<String>,
    pub parsebot_enabled: bool,
    /// Enables the local embedded-webview rlstats.net scrape as the primary
    /// live-MMR source. When off, resolution falls back to history/estimates.
    pub mmr_scraper_enabled: bool,
    pub tracker_auto_refresh: bool,
    pub tracker_refresh_interval_min: u32,
    pub session_gap_minutes: u32,
    pub kickoff_goal_threshold_seconds: i32,
    // ─── Training tracking ────────────────────────────────────────────────
    pub training_tracking_enabled: bool,
    /// Weekly goal: matches to play (0 = no goal).
    pub weekly_goal_matches: u32,
    /// Weekly goal: matches to win (0 = no goal).
    pub weekly_goal_wins: u32,
    // ─── Overlay window settings ─────────────────────────────────────────
    pub overlay_enabled: bool,
    pub overlay_opacity: f64,
    pub overlay_position_x: i32,
    pub overlay_position_y: i32,
    pub overlay_width: i32,
    pub overlay_height: i32,
    pub overlay_show_score: bool,
    pub overlay_show_players: bool,
    pub overlay_show_stats: bool,
    pub overlay_show_timer: bool,
    pub overlay_font_scale: String,
    /// Design pack used by the in-game overlay window ("" = classic look or
    /// the active broadcast scene's pack).
    pub overlay_pack_id: String,
    pub overlay_clickthrough: bool,
    pub overlay_player_scope: String,
    pub overlay_show_names: bool,
    pub overlay_show_player_score: bool,
    pub overlay_show_boost: bool,
    pub overlay_show_mmr: bool,
    pub overlay_show_speed: bool,
    /// Whether the OBS overlay HTTP server auto-starts with the app.
    pub overlay_server_enabled: bool,
    /// TCP port for the OBS overlay server (default 9528).
    pub overlay_server_port: u16,
    // ─── Broadcast Studio ────────────────────────────────────────────────
    /// When true the server binds to 0.0.0.0 instead of 127.0.0.1. LAN mode
    /// always requires the token (tournament dual-PC setups).
    pub overlay_bind_lan: bool,
    /// Broadcast delay in seconds applied to the overlay feed (0 = off).
    /// Tournaments use it to align graphics with a delayed video feed.
    pub overlay_delay_seconds: u32,
    /// Active broadcast state (waiting | live | replay | post | brb).
    pub broadcast_active_state: String,
    // ─── Chat (read-only) ────────────────────────────────────────────────
    pub chat_enabled: bool,
    pub chat_twitch_channel: String,
    pub chat_kick_channel: String,
    pub chat_show_badges: bool,
    pub chat_max_messages: u32,
    /// Discord webhook used for tournament notifications. Device-local and
    /// stripped from cloud sync (it is a credential).
    pub discord_webhook: String,
    // ─── OBS Studio (obs-websocket) ──────────────────────────────────────
    pub obs_ws_enabled: bool,
    pub obs_ws_url: String,
    pub obs_ws_password: String,
    pub obs_auto_switch: bool,
    pub obs_scene_waiting: String,
    pub obs_scene_live: String,
    pub obs_scene_replay: String,
    pub obs_scene_post: String,
    pub game_running: bool,
    pub warn_on_profile_mismatch: bool,
    pub auto_switch_profile_on_exact_match: bool,
    pub auto_sync_on_match_end: bool,
    /// Show the post-match card over the game without taking focus from it.
    pub prompt_in_game: bool,
    /// Let that card take focus, so it can be answered with the full gamepad
    /// or the keyboard. Off by default: exclusive fullscreen minimizes.
    pub prompt_focus_enabled: bool,
    pub prompt_timeout_secs: u32,
    pub prompt_only_when_game_running: bool,
    /// Ask for the post-match mood at all (focus window and desktop modal).
    pub mood_prompt_enabled: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            player_name: String::new(),
            local_primary_id: None,
            linked_player_ids: Vec::new(),
            auto_start: true,
            port: 49123,
            // 0 = keep the full history. The old value (90) was never applied
            // until 2.16.0 and must never silently delete a user's matches.
            data_retention_days: 0,
            rl_path: None,
            rl_paths: Vec::new(),
            platform: None,
            active_platform: None,
            theme: "dark".to_string(),
            language: "es".to_string(),
            default_match_type: Some("ranked".to_string()),
            tracker_api_key: None,
            tracker_platform: None,
            tracker_username: None,
            rapidapi_key: None,
            rapidapi_enabled: false,
            parsebot_api_key: None,
            parsebot_scraper_id: None,
            parsebot_endpoint: None,
            parsebot_enabled: false,
            // Opt-in: the rlstats.net scrape sends every lobby member's
            // primary id to a third party, so the user must consent first.
            mmr_scraper_enabled: false,
            tracker_auto_refresh: true,
            // 30 minutes: the refresh loop only runs while the game is open, so
            // a short interval produced needless automated traffic from the
            // user's IP without adding useful freshness.
            tracker_refresh_interval_min: 30,
            session_gap_minutes: 30,
            kickoff_goal_threshold_seconds: 7,
            training_tracking_enabled: true,
            weekly_goal_matches: 0,
            weekly_goal_wins: 0,
            overlay_enabled: false,
            overlay_opacity: 0.75,
            overlay_position_x: 40,
            overlay_position_y: 80,
            overlay_width: 420,
            overlay_height: 320,
            overlay_show_score: true,
            overlay_show_players: true,
            overlay_show_stats: true,
            overlay_show_timer: true,
            overlay_font_scale: "medium".to_string(),
            overlay_pack_id: String::new(),
            overlay_clickthrough: true,
            overlay_player_scope: "all".to_string(),
            overlay_show_names: true,
            overlay_show_player_score: true,
            overlay_show_boost: false,
            overlay_show_mmr: false,
            overlay_show_speed: false,
            overlay_server_enabled: false,
            overlay_server_port: 9528,
            overlay_bind_lan: false,
            overlay_delay_seconds: 0,
            broadcast_active_state: "waiting".to_string(),
            chat_enabled: false,
            chat_twitch_channel: String::new(),
            chat_kick_channel: String::new(),
            chat_show_badges: true,
            chat_max_messages: 30,
            discord_webhook: String::new(),
            obs_ws_enabled: false,
            obs_ws_url: "ws://127.0.0.1:4455".to_string(),
            obs_ws_password: String::new(),
            obs_auto_switch: true,
            obs_scene_waiting: String::new(),
            obs_scene_live: String::new(),
            obs_scene_replay: String::new(),
            obs_scene_post: String::new(),
            game_running: false,
            warn_on_profile_mismatch: true,
            auto_switch_profile_on_exact_match: false,
            auto_sync_on_match_end: true,
            prompt_in_game: true,
            prompt_focus_enabled: false,
            prompt_timeout_secs: 30,
            prompt_only_when_game_running: true,
            mood_prompt_enabled: true,
        }
    }
}

impl AppSettings {
    /// Returns a copy with only the keys present in `patch` replaced. Unknown
    /// keys are ignored so an older or newer frontend can never fail a save.
    pub fn with_patch(&self, patch: serde_json::Value) -> AppResult<AppSettings> {
        let invalid = |e: serde_json::Error| AppError::ParseError(format!("Invalid settings: {e}"));
        let serde_json::Value::Object(patch) = patch else {
            return Err(AppError::ParseError(
                "Invalid settings: expected an object".to_string(),
            ));
        };
        let mut merged = serde_json::to_value(self).map_err(invalid)?;
        if let Some(target) = merged.as_object_mut() {
            for (key, value) in patch {
                if let Some(slot) = target.get_mut(&key) {
                    *slot = value;
                }
            }
        }
        serde_json::from_value(merged).map_err(invalid)
    }

    fn to_kv(&self) -> Vec<(&str, String)> {
        vec![
            ("player_name", self.player_name.clone()),
            (
                "local_primary_id",
                self.local_primary_id.clone().unwrap_or_default(),
            ),
            (
                "linked_player_ids",
                serde_json::to_string(&self.linked_player_ids).unwrap_or_else(|_| "[]".into()),
            ),
            ("auto_start", self.auto_start.to_string()),
            ("port", self.port.to_string()),
            ("data_retention_days", self.data_retention_days.to_string()),
            ("rl_path", self.rl_path.clone().unwrap_or_default()),
            (
                "rl_paths",
                serde_json::to_string(&self.rl_paths).unwrap_or_else(|_| "[]".into()),
            ),
            ("platform", self.platform.clone().unwrap_or_default()),
            (
                "active_platform",
                self.active_platform.clone().unwrap_or_default(),
            ),
            ("theme", self.theme.clone()),
            ("language", self.language.clone()),
            (
                "default_match_type",
                self.default_match_type.clone().unwrap_or_default(),
            ),
            (
                "tracker_api_key",
                self.tracker_api_key.clone().unwrap_or_default(),
            ),
            (
                "tracker_platform",
                self.tracker_platform.clone().unwrap_or_default(),
            ),
            (
                "tracker_username",
                self.tracker_username.clone().unwrap_or_default(),
            ),
            (
                "rapidapi_key",
                self.rapidapi_key.clone().unwrap_or_default(),
            ),
            ("rapidapi_enabled", self.rapidapi_enabled.to_string()),
            (
                "parsebot_api_key",
                self.parsebot_api_key.clone().unwrap_or_default(),
            ),
            (
                "parsebot_scraper_id",
                self.parsebot_scraper_id.clone().unwrap_or_default(),
            ),
            (
                "parsebot_endpoint",
                self.parsebot_endpoint.clone().unwrap_or_default(),
            ),
            ("parsebot_enabled", self.parsebot_enabled.to_string()),
            ("mmr_scraper_enabled", self.mmr_scraper_enabled.to_string()),
            (
                "tracker_auto_refresh",
                self.tracker_auto_refresh.to_string(),
            ),
            (
                "tracker_refresh_interval_min",
                self.tracker_refresh_interval_min.to_string(),
            ),
            ("session_gap_minutes", self.session_gap_minutes.to_string()),
            (
                "kickoff_goal_threshold_seconds",
                self.kickoff_goal_threshold_seconds.to_string(),
            ),
            (
                "training_tracking_enabled",
                self.training_tracking_enabled.to_string(),
            ),
            ("weekly_goal_matches", self.weekly_goal_matches.to_string()),
            ("weekly_goal_wins", self.weekly_goal_wins.to_string()),
            ("overlay_enabled", self.overlay_enabled.to_string()),
            ("overlay_opacity", self.overlay_opacity.to_string()),
            ("overlay_position_x", self.overlay_position_x.to_string()),
            ("overlay_position_y", self.overlay_position_y.to_string()),
            ("overlay_width", self.overlay_width.to_string()),
            ("overlay_height", self.overlay_height.to_string()),
            ("overlay_show_score", self.overlay_show_score.to_string()),
            (
                "overlay_show_players",
                self.overlay_show_players.to_string(),
            ),
            ("overlay_show_stats", self.overlay_show_stats.to_string()),
            ("overlay_show_timer", self.overlay_show_timer.to_string()),
            ("overlay_font_scale", self.overlay_font_scale.clone()),
            ("overlay_pack_id", self.overlay_pack_id.clone()),
            (
                "overlay_clickthrough",
                self.overlay_clickthrough.to_string(),
            ),
            ("overlay_player_scope", self.overlay_player_scope.clone()),
            ("overlay_show_names", self.overlay_show_names.to_string()),
            (
                "overlay_show_player_score",
                self.overlay_show_player_score.to_string(),
            ),
            ("overlay_show_boost", self.overlay_show_boost.to_string()),
            ("overlay_show_mmr", self.overlay_show_mmr.to_string()),
            ("overlay_show_speed", self.overlay_show_speed.to_string()),
            (
                "overlay_server_enabled",
                self.overlay_server_enabled.to_string(),
            ),
            ("overlay_server_port", self.overlay_server_port.to_string()),
            ("overlay_bind_lan", self.overlay_bind_lan.to_string()),
            (
                "overlay_delay_seconds",
                self.overlay_delay_seconds.to_string(),
            ),
            (
                "broadcast_active_state",
                self.broadcast_active_state.clone(),
            ),
            ("chat_enabled", self.chat_enabled.to_string()),
            ("chat_twitch_channel", self.chat_twitch_channel.clone()),
            ("chat_kick_channel", self.chat_kick_channel.clone()),
            ("chat_show_badges", self.chat_show_badges.to_string()),
            ("chat_max_messages", self.chat_max_messages.to_string()),
            ("discord_webhook", self.discord_webhook.clone()),
            ("obs_ws_enabled", self.obs_ws_enabled.to_string()),
            ("obs_ws_url", self.obs_ws_url.clone()),
            ("obs_ws_password", self.obs_ws_password.clone()),
            ("obs_auto_switch", self.obs_auto_switch.to_string()),
            ("obs_scene_waiting", self.obs_scene_waiting.clone()),
            ("obs_scene_live", self.obs_scene_live.clone()),
            ("obs_scene_replay", self.obs_scene_replay.clone()),
            ("obs_scene_post", self.obs_scene_post.clone()),
            ("game_running", self.game_running.to_string()),
            (
                "warn_on_profile_mismatch",
                self.warn_on_profile_mismatch.to_string(),
            ),
            (
                "auto_switch_profile_on_exact_match",
                self.auto_switch_profile_on_exact_match.to_string(),
            ),
            (
                "auto_sync_on_match_end",
                self.auto_sync_on_match_end.to_string(),
            ),
            ("prompt_in_game", self.prompt_in_game.to_string()),
            (
                "prompt_focus_enabled",
                self.prompt_focus_enabled.to_string(),
            ),
            ("prompt_timeout_secs", self.prompt_timeout_secs.to_string()),
            (
                "prompt_only_when_game_running",
                self.prompt_only_when_game_running.to_string(),
            ),
            ("mood_prompt_enabled", self.mood_prompt_enabled.to_string()),
        ]
    }

    /// Every platform id that resolves to the local player: the canonical
    /// `local_primary_id` first, then each linked account. Empty strings are
    /// dropped so callers can treat an empty vec as "no identity configured".
    pub fn local_identity_ids(&self) -> Vec<String> {
        let mut ids = Vec::with_capacity(1 + self.linked_player_ids.len());
        if let Some(pid) = &self.local_primary_id {
            if !pid.is_empty() {
                ids.push(pid.clone());
            }
        }
        for id in &self.linked_player_ids {
            if !id.is_empty() && !ids.contains(id) {
                ids.push(id.clone());
            }
        }
        ids
    }

    /// Whether `primary_id` is one of the local player's platform ids.
    pub fn is_local_id(&self, primary_id: &str) -> bool {
        if primary_id.is_empty() {
            return false;
        }
        self.local_primary_id.as_deref() == Some(primary_id)
            || self.linked_player_ids.iter().any(|id| id == primary_id)
    }

    /// Registers `primary_id` as another platform id of the local player.
    /// Returns true when the set changed. When the canonical id is still
    /// unset the id becomes the primary instead of a link.
    pub fn link_player_id(&mut self, primary_id: &str) -> bool {
        let primary_id = primary_id.trim();
        if primary_id.is_empty() {
            return false;
        }
        if self.local_primary_id.is_none() {
            self.local_primary_id = Some(primary_id.to_string());
            return true;
        }
        if self.is_local_id(primary_id) {
            return false;
        }
        self.linked_player_ids.push(primary_id.to_string());
        true
    }

    /// Settings payload safe to send to the cloud: API keys stripped.
    pub fn for_sync(&self) -> AppSettings {
        let mut settings = self.clone();
        settings.tracker_api_key = None;
        settings.rapidapi_key = None;
        settings.parsebot_api_key = None;
        settings.obs_ws_password = String::new();
        settings.discord_webhook = String::new();
        settings
    }

    /// Overlays settings pulled from another device.
    ///
    /// Device-local values (install paths, active platform, overlay window
    /// geometry and server state, autostart) and secrets always stay as they
    /// are on this machine; everything else follows the remote copy.
    pub fn merge_remote(&mut self, remote: &AppSettings) {
        let mut merged = remote.clone();
        merged.rl_path = self.rl_path.clone();
        merged.rl_paths = self.rl_paths.clone();
        merged.platform = self.platform.clone();
        merged.active_platform = self.active_platform.clone();
        merged.game_running = self.game_running;
        merged.auto_start = self.auto_start;
        merged.overlay_enabled = self.overlay_enabled;
        merged.overlay_position_x = self.overlay_position_x;
        merged.overlay_position_y = self.overlay_position_y;
        merged.overlay_server_enabled = self.overlay_server_enabled;
        merged.overlay_server_port = self.overlay_server_port;
        merged.overlay_bind_lan = self.overlay_bind_lan;
        merged.overlay_delay_seconds = self.overlay_delay_seconds;
        merged.discord_webhook = self.discord_webhook.clone();
        merged.obs_ws_enabled = self.obs_ws_enabled;
        merged.obs_ws_url = self.obs_ws_url.clone();
        merged.obs_ws_password = self.obs_ws_password.clone();
        merged.obs_auto_switch = self.obs_auto_switch;
        merged.obs_scene_waiting = self.obs_scene_waiting.clone();
        merged.obs_scene_live = self.obs_scene_live.clone();
        merged.obs_scene_replay = self.obs_scene_replay.clone();
        merged.obs_scene_post = self.obs_scene_post.clone();
        merged.tracker_api_key = self.tracker_api_key.clone();
        merged.rapidapi_key = self.rapidapi_key.clone();
        merged.parsebot_api_key = self.parsebot_api_key.clone();
        *self = merged;
    }
}

/// Load settings from the database, returning defaults if none exist.
///
/// Cached per pool: settings are read on hot paths (the live-match loop, every
/// analytics command) and re-reading ~50 rows each time was measurable. The
/// cache is refreshed by [`set_settings`], the only writer.
pub fn get_settings(pool: &DbPool) -> AppResult<AppSettings> {
    if let Some(cached) = pool.cached_settings() {
        return Ok(cached);
    }

    let conn = pool
        .get()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let settings = settings_from_connection(&conn)?;
    pool.store_settings(settings.clone());
    Ok(settings)
}

/// Read settings straight from a profile database file without opening a pool,
/// running migrations or checkpointing the WAL. Profile lookups happen inside
/// the live-match loop, so this keeps them cheap.
pub fn get_settings_from_path(db_path: &Path) -> AppResult<AppSettings> {
    let conn =
        rusqlite::Connection::open_with_flags(db_path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| AppError::StorageError(e.to_string()))?;

    settings_from_connection(&conn)
}

fn settings_from_connection(conn: &rusqlite::Connection) -> AppResult<AppSettings> {
    let mut settings = AppSettings::default();

    let mut stmt = conn
        .prepare("SELECT key, value FROM app_settings")
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let rows = stmt
        .query_map([], |row| {
            let key: String = row.get(0)?;
            let value: String = row.get(1)?;
            Ok((key, value))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    for row in rows {
        let (key, value) = row.map_err(|e| AppError::StorageError(e.to_string()))?;
        match key.as_str() {
            "player_name" => settings.player_name = value,
            "local_primary_id" => {
                settings.local_primary_id = if value.is_empty() { None } else { Some(value) };
            }
            "linked_player_ids" => {
                if !value.is_empty() {
                    settings.linked_player_ids =
                        serde_json::from_str(&value).unwrap_or_else(|_| Vec::new());
                }
            }
            "auto_start" => settings.auto_start = value.parse().unwrap_or(true),
            "port" => settings.port = value.parse().unwrap_or(49123),
            "data_retention_days" => settings.data_retention_days = value.parse().unwrap_or(0),
            "rl_path" => {
                settings.rl_path = if value.is_empty() { None } else { Some(value) };
            }
            "rl_paths" => {
                if !value.is_empty() {
                    settings.rl_paths = serde_json::from_str(&value).unwrap_or_else(|_| Vec::new());
                }
            }
            "platform" => {
                settings.platform = if value.is_empty() { None } else { Some(value) };
            }
            "active_platform" => {
                settings.active_platform = if value.is_empty() { None } else { Some(value) };
            }
            "theme" => settings.theme = value,
            "language" => settings.language = value,
            "default_match_type" => {
                settings.default_match_type = if value.is_empty() { None } else { Some(value) };
            }
            "tracker_api_key" => {
                settings.tracker_api_key = if value.is_empty() { None } else { Some(value) };
            }
            "tracker_platform" => {
                settings.tracker_platform = if value.is_empty() { None } else { Some(value) };
            }
            "tracker_username" => {
                settings.tracker_username = if value.is_empty() { None } else { Some(value) };
            }
            "rapidapi_key" => {
                settings.rapidapi_key = if value.is_empty() { None } else { Some(value) };
            }
            "rapidapi_enabled" => settings.rapidapi_enabled = value.parse().unwrap_or(false),
            "parsebot_api_key" => {
                settings.parsebot_api_key = if value.is_empty() { None } else { Some(value) };
            }
            "parsebot_scraper_id" => {
                settings.parsebot_scraper_id = if value.is_empty() { None } else { Some(value) };
            }
            "parsebot_endpoint" => {
                settings.parsebot_endpoint = if value.is_empty() { None } else { Some(value) };
            }
            "parsebot_enabled" => settings.parsebot_enabled = value.parse().unwrap_or(false),
            // Opt-in scrape: absent or unparsable values must not silently
            // re-enable sharing lobby ids with a third party.
            "mmr_scraper_enabled" => settings.mmr_scraper_enabled = value.parse().unwrap_or(false),
            "tracker_auto_refresh" => settings.tracker_auto_refresh = value.parse().unwrap_or(true),
            "tracker_refresh_interval_min" => {
                settings.tracker_refresh_interval_min = value.parse().unwrap_or(30)
            }
            "session_gap_minutes" => settings.session_gap_minutes = value.parse().unwrap_or(30),
            "kickoff_goal_threshold_seconds" => {
                settings.kickoff_goal_threshold_seconds = value.parse().unwrap_or(7)
            }
            "training_tracking_enabled" => {
                settings.training_tracking_enabled = value.parse().unwrap_or(true)
            }
            "weekly_goal_matches" => settings.weekly_goal_matches = value.parse().unwrap_or(0),
            "weekly_goal_wins" => settings.weekly_goal_wins = value.parse().unwrap_or(0),
            "overlay_enabled" => settings.overlay_enabled = value.parse().unwrap_or(false),
            "overlay_opacity" => settings.overlay_opacity = value.parse::<f64>().unwrap_or(0.75),
            "overlay_position_x" => settings.overlay_position_x = value.parse().unwrap_or(40),
            "overlay_position_y" => settings.overlay_position_y = value.parse().unwrap_or(80),
            "overlay_width" => settings.overlay_width = value.parse().unwrap_or(420),
            "overlay_height" => settings.overlay_height = value.parse().unwrap_or(320),
            "overlay_show_score" => settings.overlay_show_score = value.parse().unwrap_or(true),
            "overlay_show_players" => settings.overlay_show_players = value.parse().unwrap_or(true),
            "overlay_show_stats" => settings.overlay_show_stats = value.parse().unwrap_or(true),
            "overlay_show_timer" => settings.overlay_show_timer = value.parse().unwrap_or(true),
            "overlay_font_scale" => settings.overlay_font_scale = value,
            "overlay_pack_id" => settings.overlay_pack_id = value,
            "overlay_clickthrough" => settings.overlay_clickthrough = value.parse().unwrap_or(true),
            "overlay_player_scope" => settings.overlay_player_scope = value,
            "overlay_show_names" => settings.overlay_show_names = value.parse().unwrap_or(true),
            "overlay_show_player_score" => {
                settings.overlay_show_player_score = value.parse().unwrap_or(true)
            }
            "overlay_show_boost" => settings.overlay_show_boost = value.parse().unwrap_or(false),
            "overlay_show_mmr" => settings.overlay_show_mmr = value.parse().unwrap_or(false),
            "overlay_show_speed" => settings.overlay_show_speed = value.parse().unwrap_or(false),
            "overlay_server_enabled" => {
                settings.overlay_server_enabled = value.parse().unwrap_or(false)
            }
            "overlay_server_port" => settings.overlay_server_port = value.parse().unwrap_or(9528),
            "overlay_bind_lan" => settings.overlay_bind_lan = value.parse().unwrap_or(false),
            "overlay_delay_seconds" => settings.overlay_delay_seconds = value.parse().unwrap_or(0),
            "broadcast_active_state" => settings.broadcast_active_state = value,
            "chat_enabled" => settings.chat_enabled = value.parse().unwrap_or(false),
            "chat_twitch_channel" => settings.chat_twitch_channel = value,
            "chat_kick_channel" => settings.chat_kick_channel = value,
            "chat_show_badges" => settings.chat_show_badges = value.parse().unwrap_or(true),
            "chat_max_messages" => settings.chat_max_messages = value.parse().unwrap_or(30),
            "discord_webhook" => settings.discord_webhook = value,
            "obs_ws_enabled" => settings.obs_ws_enabled = value.parse().unwrap_or(false),
            "obs_ws_url" => settings.obs_ws_url = value,
            "obs_ws_password" => settings.obs_ws_password = value,
            "obs_auto_switch" => settings.obs_auto_switch = value.parse().unwrap_or(true),
            "obs_scene_waiting" => settings.obs_scene_waiting = value,
            "obs_scene_live" => settings.obs_scene_live = value,
            "obs_scene_replay" => settings.obs_scene_replay = value,
            "obs_scene_post" => settings.obs_scene_post = value,
            "game_running" => settings.game_running = value.parse().unwrap_or(false),
            "warn_on_profile_mismatch" => {
                settings.warn_on_profile_mismatch = value.parse().unwrap_or(true)
            }
            "auto_switch_profile_on_exact_match" => {
                settings.auto_switch_profile_on_exact_match = value.parse().unwrap_or(false)
            }
            "auto_sync_on_match_end" => {
                settings.auto_sync_on_match_end = value.parse().unwrap_or(true)
            }
            "prompt_in_game" => settings.prompt_in_game = value.parse().unwrap_or(true),
            "prompt_focus_enabled" => {
                settings.prompt_focus_enabled = value.parse().unwrap_or(false)
            }
            "prompt_timeout_secs" => settings.prompt_timeout_secs = value.parse().unwrap_or(30),
            "prompt_only_when_game_running" => {
                settings.prompt_only_when_game_running = value.parse().unwrap_or(true)
            }
            "mood_prompt_enabled" => settings.mood_prompt_enabled = value.parse().unwrap_or(true),
            _ => {}
        }
    }

    Ok(normalize_install_paths(settings))
}

/// Keeps the legacy single-path fields (`rl_path`) and the multi-install list
/// (`rl_paths`) in sync. Prefer `rl_paths` as the source of truth going forward:
///
/// - Empty list + legacy path → seeds the list with the legacy path.
/// - Non-empty list + no legacy path → picks the first valid entry as `rl_path`.
/// - Deduplicates and drops empty entries.
fn normalize_install_paths(mut settings: AppSettings) -> AppSettings {
    let mut paths: Vec<String> = settings
        .rl_paths
        .iter()
        .filter(|path| !path.trim().is_empty())
        .cloned()
        .collect();

    if paths.is_empty() {
        if let Some(legacy) = settings
            .rl_path
            .clone()
            .filter(|path| !path.trim().is_empty())
        {
            paths.push(legacy);
        }
    }

    let mut seen = HashSet::new();
    paths.retain(|path| seen.insert(path.to_ascii_lowercase()));

    if settings.rl_path.is_none() || settings.rl_path.as_ref().is_none_or(String::is_empty) {
        settings.rl_path = paths.first().cloned();
    }

    settings.rl_paths = paths;
    settings
}

/// Save settings to the database.
pub fn set_settings(pool: &DbPool, settings: &AppSettings) -> AppResult<()> {
    let conn = pool
        .get()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // ~50 key/value upserts plus the sync enqueue must land together: without a
    // transaction a crash mid-save left settings half-written and re-synced.
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    write_settings_kv(&tx, settings)?;

    // Secrets (Tracker / RapidAPI / ParseBot keys) must never leave the
    // device: the sync payload strips them. The local DB keeps the real
    // values.
    crate::core::storage::sync::enqueue_upsert_conn(
        &tx,
        "app_settings",
        "all",
        serde_json::to_value(settings.for_sync())
            .map_err(|e| AppError::ParseError(format!("Failed to serialize settings: {e}")))?,
    )?;

    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Keep the per-pool cache coherent with the rows just written.
    pool.store_settings(settings.clone());

    info!("Settings saved");
    Ok(())
}

/// Writes every key/value pair without opening a transaction or enqueueing
/// a sync change. Callers own atomicity.
fn write_settings_kv(conn: &rusqlite::Connection, settings: &AppSettings) -> AppResult<()> {
    for (key, value) in settings.to_kv() {
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    }
    Ok(())
}

/// Applies settings pulled from another device without re-enqueueing them.
///
/// Device-local fields (paths, overlay window geometry, server state) and
/// secrets stay exactly as they are on this machine.
pub(crate) fn set_settings_conn_no_sync(
    conn: &rusqlite::Connection,
    remote: &AppSettings,
) -> AppResult<()> {
    let mut merged = get_settings_conn(conn)?;
    merged.merge_remote(remote);

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    write_settings_kv(&tx, &merged)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

/// Reads settings straight from an open connection.
pub(crate) fn get_settings_conn(conn: &rusqlite::Connection) -> AppResult<AppSettings> {
    settings_from_connection(conn)
}

pub fn configure_rl_ini(game_root: &str, port: u16) -> AppResult<()> {
    let root = normalize_game_root(Path::new(game_root)).ok_or_else(|| {
        AppError::ConfigError("La ruta no contiene una instalación válida de Rocket League.".into())
    })?;

    let ini_path = root.join("TAGame/Config/DefaultStatsAPI.ini");

    if let Some(parent) = ini_path.parent() {
        fs::create_dir_all(parent).map_err(|e| AppError::ConfigError(e.to_string()))?;
    }

    let existing = fs::read_to_string(&ini_path).unwrap_or_default();
    let content = merge_stats_api_config(&existing, port, 20);

    fs::write(&ini_path, content).map_err(|e| AppError::ConfigError(e.to_string()))?;

    info!(path = %ini_path.display(), "Wrote Rocket League Stats API INI");
    Ok(())
}

/// Configures the Stats API INI for every configured install path. Failing
/// paths are skipped so one broken install never blocks the rest.
pub fn configure_rl_ini_for_all(paths: &[String], port: u16) -> Vec<String> {
    let mut failures = Vec::new();
    let mut seen = HashSet::new();

    for path in paths {
        let normalized = path.trim().replace('\\', "/");
        if normalized.is_empty() || !seen.insert(normalized.to_ascii_lowercase()) {
            continue;
        }
        match configure_rl_ini(&normalized, port) {
            Ok(()) => {}
            Err(error) => {
                warn!(path = %normalized, error = %error, "Skipped Stats API INI configuration for install");
                failures.push(normalized);
            }
        }
    }

    failures
}

fn merge_stats_api_config(existing: &str, port: u16, packet_rate: u16) -> String {
    let mut lines: Vec<String> = existing.lines().map(str::to_string).collect();
    let mut in_section = false;
    let mut found_section = false;
    let mut found_port = false;
    let mut found_rate = false;

    for line in &mut lines {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && trimmed.ends_with(']') {
            in_section = trimmed.eq_ignore_ascii_case("[TAGame.MatchStatsExporter_TA]");
            found_section |= in_section;
            continue;
        }
        if !in_section {
            continue;
        }
        if trimmed.to_ascii_lowercase().starts_with("port=") {
            *line = format!("Port={port}");
            found_port = true;
        } else if trimmed.to_ascii_lowercase().starts_with("packetsendrate=") {
            *line = format!("PacketSendRate={packet_rate}");
            found_rate = true;
        }
    }

    if !found_section {
        if !lines.is_empty() && !lines.last().is_some_and(String::is_empty) {
            lines.push(String::new());
        }
        lines.push("[TAGame.MatchStatsExporter_TA]".into());
        lines.push(format!("Port={port}"));
        lines.push(format!("PacketSendRate={packet_rate}"));
    } else {
        let insert_at = lines
            .iter()
            .position(|line| {
                line.trim()
                    .eq_ignore_ascii_case("[TAGame.MatchStatsExporter_TA]")
            })
            .map(|index| index + 1)
            .unwrap_or(lines.len());
        if !found_rate {
            lines.insert(insert_at, format!("PacketSendRate={packet_rate}"));
        }
        if !found_port {
            lines.insert(insert_at, format!("Port={port}"));
        }
    }

    format!("{}\n", lines.join("\n"))
}

/// Find all candidate paths for DefaultStatsAPI.ini across known Steam/Epic installations.
/// This is intentionally fast: only checks known paths + Steam libraryfolders.vdf.
fn find_rl_ini_candidates() -> Vec<PathBuf> {
    let mut candidates = Vec::new();

    // Discover Steam library folders from libraryfolders.vdf
    let mut steam_root_candidates: Vec<PathBuf> = vec![
        PathBuf::from("C:/Program Files (x86)/Steam"),
        PathBuf::from("C:/Program Files/Steam"),
        PathBuf::from("D:/Steam"),
        PathBuf::from("D:/SteamLibrary"),
        PathBuf::from("E:/Steam"),
        PathBuf::from("E:/SteamLibrary"),
    ];
    if let Some(data_dir) = dirs::data_dir() {
        steam_root_candidates.push(data_dir.join("Steam"));
    }

    for steam_root in &steam_root_candidates {
        let vdf = steam_root.join("steamapps/libraryfolders.vdf");
        if vdf.exists() {
            if let Ok(text) = fs::read_to_string(&vdf) {
                for line in text.lines() {
                    let trimmed = line.trim();
                    // Match line like: "path"		"A:\\SteamLibrary"
                    if trimmed.starts_with("\"path\"") {
                        let parts: Vec<&str> = trimmed.split('"').collect();
                        if parts.len() >= 4 {
                            let path_str = parts[3];
                            let path = PathBuf::from(path_str.replace("\\\\", "/"));
                            if path.is_absolute() {
                                candidates.push(path.join("steamapps/common/rocketleague/TAGame/Config/DefaultStatsAPI.ini"));
                            }
                        }
                    }
                }
            }
        }

        // Always include the default steamapps/common under this root
        candidates.push(
            steam_root.join("steamapps/common/rocketleague/TAGame/Config/DefaultStatsAPI.ini"),
        );
    }

    // Epic Games common paths
    let epic_candidates = [
        "C:/Program Files/Epic Games/RocketLeague/TAGame/Config/DefaultStatsAPI.ini",
        "C:/Program Files/Epic Games/Rocket League/TAGame/Config/DefaultStatsAPI.ini",
        "D:/Epic Games/RocketLeague/TAGame/Config/DefaultStatsAPI.ini",
        "D:/Epic Games/Rocket League/TAGame/Config/DefaultStatsAPI.ini",
        "E:/Epic Games/RocketLeague/TAGame/Config/DefaultStatsAPI.ini",
        "E:/Epic Games/Rocket League/TAGame/Config/DefaultStatsAPI.ini",
    ];
    for path in &epic_candidates {
        candidates.push(PathBuf::from(path));
    }

    // Remove duplicates while preserving order
    let mut seen = std::collections::HashSet::new();
    candidates.retain(|p| seen.insert(p.clone()));

    candidates
}

/// Check if a discovered path actually looks like a valid Rocket League installation
/// by verifying the executable exists.
fn validate_rl_installation(game_root: &Path) -> bool {
    // Common executable locations
    let exe_candidates = [
        game_root.join("RocketLeague.exe"),
        game_root.join("Binaries/Win64/RocketLeague.exe"),
    ];
    exe_candidates.iter().any(|p| p.exists())
}

fn normalize_game_root(path: &Path) -> Option<PathBuf> {
    let start = if path.is_file() { path.parent()? } else { path };
    start
        .ancestors()
        .take(6)
        .find(|candidate| validate_rl_installation(candidate))
        .map(Path::to_path_buf)
}

/// Given a path like ".../rocketleague/TAGame/Config/DefaultStatsAPI.ini",
/// return the game root directory (e.g., ".../rocketleague").
fn extract_game_root(ini_path: &Path) -> Option<PathBuf> {
    let mut current = ini_path.to_path_buf();

    // Walk up 3 levels: file -> Config -> TAGame -> game root
    current = current.parent()?.to_path_buf();
    current = current.parent()?.to_path_buf();
    current = current.parent()?.to_path_buf();

    Some(current)
}

/// Detected installation info returned to the frontend.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct RlInstallation {
    pub path: String,
    pub platform: String, // "steam" or "epic"
    pub valid: bool,
    pub source: String,
    pub configured: bool,
}

/// Extract unique Rocket League installation root paths from INI candidates.
/// Optionally filter by platform ("steam" or "epic").
/// Validates that the installation looks real by checking for the executable.
fn get_legacy_rl_installation_paths(platform_filter: Option<&str>) -> Vec<RlInstallation> {
    let mut seen = HashSet::new();
    let mut installations = Vec::new();

    for ini_path in find_rl_ini_candidates() {
        let Some(root) = extract_game_root(&ini_path) else {
            continue;
        };

        // If the game root doesn't exist on disk, don't even return it.
        // This stops garbage paths from cluttering the UI.
        if !root.exists() {
            continue;
        }

        let normalized = root.to_string_lossy().to_string().to_ascii_lowercase();
        if !seen.insert(normalized.clone()) {
            continue;
        }

        // Infer platform from path
        let path_lower = root.to_string_lossy().to_ascii_lowercase();
        let inferred_platform = if path_lower.contains("epic") {
            "epic"
        } else {
            "steam"
        };

        // Apply platform filter if provided
        if let Some(filter) = platform_filter {
            if filter.to_ascii_lowercase() != inferred_platform {
                continue;
            }
        }

        let valid_root = root.clone();

        // Si es una ruta configurada desde Documents/OneDrive, intentamos derivar
        // donde está realmente el juego basándonos en si el ejecutable existe,
        // pero esto normalmente falla porque los documentos no contienen el .exe.
        // Así que usamos nuestro validador.
        let valid = validate_rl_installation(&valid_root);

        // Si la validación falla y la ruta contiene "Documents" o "OneDrive",
        // significa que extrajimos "My Games/Rocket League" como game root,
        // pero el ejecutable obviamente no está ahí. En este caso no es una
        // instalación real del juego que podamos reportar como válida.
        if !valid
            && (valid_root.to_string_lossy().contains("Documents")
                || valid_root.to_string_lossy().contains("OneDrive"))
        {
            continue;
        }

        installations.push(RlInstallation {
            configured: valid_root
                .join("TAGame/Config/DefaultStatsAPI.ini")
                .exists(),
            path: valid_root.to_string_lossy().to_string().replace("\\", "/"),
            platform: inferred_platform.to_string(),
            valid,
            source: "known-path".into(),
        });
    }

    // Filter out completely invalid installations to clean up the UI
    // Only return ones where the executable was found
    installations.retain(|inst| inst.valid);

    // Sort by path
    installations.sort_by(|a, b| a.path.cmp(&b.path));

    installations
}

fn quoted_values(line: &str) -> Vec<&str> {
    line.split('"').skip(1).step_by(2).collect()
}

#[cfg_attr(not(target_os = "windows"), allow(unused_mut))]
fn steam_base_paths() -> Vec<PathBuf> {
    let mut roots = vec![
        PathBuf::from("C:/Program Files (x86)/Steam"),
        PathBuf::from("C:/Program Files/Steam"),
        PathBuf::from("D:/Steam"),
        PathBuf::from("D:/SteamLibrary"),
        PathBuf::from("E:/Steam"),
        PathBuf::from("E:/SteamLibrary"),
    ];

    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam") {
            if let Ok(path) = key.get_value::<String, _>("SteamPath") {
                roots.push(PathBuf::from(path));
            }
        }
    }

    roots
}

fn steam_libraries() -> Vec<PathBuf> {
    let roots = steam_base_paths();
    let mut libraries = roots.clone();
    for root in roots {
        if let Ok(text) = fs::read_to_string(root.join("steamapps/libraryfolders.vdf")) {
            for line in text.lines() {
                let values = quoted_values(line);
                if values.len() >= 2 && values[0].eq_ignore_ascii_case("path") {
                    let path = PathBuf::from(values[1].replace("\\\\", "/"));
                    if path.is_absolute() {
                        libraries.push(path);
                    }
                }
            }
        }
    }
    let mut seen = HashSet::new();
    libraries.retain(|path| seen.insert(path.to_string_lossy().to_ascii_lowercase()));
    libraries
}

fn steam_game_root(library: &Path) -> PathBuf {
    if let Ok(text) = fs::read_to_string(library.join("steamapps/appmanifest_252950.acf")) {
        for line in text.lines() {
            let values = quoted_values(line);
            if values.len() >= 2 && values[0].eq_ignore_ascii_case("installdir") {
                return library.join("steamapps/common").join(values[1]);
            }
        }
    }
    library.join("steamapps/common/rocketleague")
}

fn epic_manifest_roots() -> Vec<PathBuf> {
    let program_data = std::env::var_os("PROGRAMDATA")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("C:/ProgramData"));
    let manifests = program_data.join("Epic/EpicGamesLauncher/Data/Manifests");
    let Ok(entries) = fs::read_dir(manifests) else {
        return Vec::new();
    };

    entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if path.extension().and_then(|extension| extension.to_str()) != Some("item") {
                return None;
            }
            let text = fs::read_to_string(path).ok()?;
            let manifest: serde_json::Value = serde_json::from_str(&text).ok()?;
            let name = manifest
                .get("DisplayName")
                .or_else(|| manifest.get("AppName"))
                .and_then(|value| value.as_str())
                .unwrap_or_default();
            if !name.to_ascii_lowercase().contains("rocket league") {
                return None;
            }
            manifest
                .get("InstallLocation")
                .and_then(|value| value.as_str())
                .map(PathBuf::from)
        })
        .collect()
}

fn push_installation(
    installations: &mut Vec<RlInstallation>,
    seen: &mut HashSet<String>,
    root: PathBuf,
    platform: &str,
    source: &str,
    platform_filter: Option<&str>,
) {
    if platform_filter.is_some_and(|filter| !filter.eq_ignore_ascii_case(platform)) {
        return;
    }
    let Some(root) = normalize_game_root(&root) else {
        return;
    };
    let normalized = root.to_string_lossy().to_ascii_lowercase();
    if !seen.insert(normalized) {
        return;
    }
    installations.push(RlInstallation {
        configured: root.join("TAGame/Config/DefaultStatsAPI.ini").exists(),
        path: root.to_string_lossy().replace('\\', "/"),
        platform: platform.into(),
        valid: true,
        source: source.into(),
    });
}

pub fn get_rl_installation_paths(platform_filter: Option<&str>) -> Vec<RlInstallation> {
    let mut installations = get_legacy_rl_installation_paths(platform_filter);
    let mut seen: HashSet<String> = installations
        .iter()
        .map(|installation| installation.path.to_ascii_lowercase())
        .collect();

    for library in steam_libraries() {
        push_installation(
            &mut installations,
            &mut seen,
            steam_game_root(&library),
            "steam",
            "steam-manifest",
            platform_filter,
        );
    }
    for root in epic_manifest_roots() {
        push_installation(
            &mut installations,
            &mut seen,
            root,
            "epic",
            "epic-manifest",
            platform_filter,
        );
    }

    installations.sort_by(|left, right| {
        right
            .configured
            .cmp(&left.configured)
            .then_with(|| left.path.cmp(&right.path))
    });
    installations
}

pub fn inspect_rl_installation(path: &str, platform: Option<&str>) -> AppResult<RlInstallation> {
    let root = normalize_game_root(Path::new(path)).ok_or_else(|| {
        AppError::ConfigError("No encontramos RocketLeague.exe dentro de esa carpeta.".into())
    })?;
    let platform = match platform {
        Some(platform) => platform.to_string(),
        None => platform_for_path(&root.to_string_lossy()),
    };
    Ok(RlInstallation {
        configured: root.join("TAGame/Config/DefaultStatsAPI.ini").exists(),
        path: root.to_string_lossy().replace('\\', "/"),
        platform,
        valid: true,
        source: "manual".into(),
    })
}

/// Best-effort platform inference from a path: Epic installs live under
/// "Epic Games", Steam installs under a Steam library. Falls back to "unknown".
pub fn platform_for_path(path: &str) -> String {
    let lower = path.to_ascii_lowercase().replace('\\', "/");
    if lower.contains("epic") || lower.contains("epicgameslauncher") || lower.contains("heroic") {
        "epic".into()
    } else if lower.contains("steam")
        || lower.contains("steamapps")
        || lower.contains("steamlibrary")
        || lower.contains("252950")
    {
        "steam".into()
    } else {
        "unknown".into()
    }
}

/// Derives the platform of the running installation from its executable path.
/// Path heuristics come first; if ambiguous, the executable is matched against
/// every detected install root to pin the exact platform.
pub fn detect_platform_from_exe(exe_path: &str) -> String {
    let inferred = platform_for_path(exe_path);
    if inferred != "unknown" {
        return inferred;
    }
    let lower = exe_path.to_ascii_lowercase().replace('\\', "/");
    for installation in get_rl_installation_paths(None) {
        let root = installation.path.to_ascii_lowercase();
        if lower.starts_with(&root) {
            return installation.platform;
        }
    }
    "unknown".into()
}

/// Merges configured install paths with every detected installation, keeping
/// order and dropping duplicates/invalid entries. Detected installs are added
/// automatically so the Stats API gets configured everywhere.
pub fn reconcile_install_paths(paths: &[String], detected: &[RlInstallation]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut merged = Vec::new();

    for path in paths {
        let normalized = path.trim().replace('\\', "/");
        if normalized.is_empty() || !seen.insert(normalized.to_ascii_lowercase()) {
            continue;
        }
        merged.push(normalized);
    }

    for installation in detected {
        if !installation.valid {
            continue;
        }
        let normalized = installation.path.trim().replace('\\', "/");
        if seen.insert(normalized.to_ascii_lowercase()) {
            merged.push(normalized);
        }
    }

    merged
}

/// Result of a full install sync: what is configured now and what failed.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct InstallSyncResult {
    pub paths: Vec<String>,
    pub configured: Vec<String>,
    pub failures: Vec<String>,
}

/// Reconciles `rl_paths` with everything detected on disk, persists the result
/// (only when something changed, to avoid cloud-sync noise) and writes the
/// Stats API INI for every install. The INI port comes from settings.
pub fn sync_rl_installations(pool: &DbPool, port: u16) -> AppResult<InstallSyncResult> {
    let mut settings = get_settings(pool)?;
    let detected = get_rl_installation_paths(None);
    let merged = reconcile_install_paths(&settings.rl_paths, &detected);

    if merged != settings.rl_paths || settings.rl_path.as_ref().is_none_or(String::is_empty) {
        let changed = merged != settings.rl_paths;
        settings.rl_paths = merged.clone();
        if settings.rl_path.is_none() || settings.rl_path.as_ref().is_none_or(String::is_empty) {
            settings.rl_path = settings.rl_paths.first().cloned();
        }
        if changed {
            set_settings(pool, &settings)?;
        }
    }

    let failures = configure_rl_ini_for_all(&settings.rl_paths, port);
    let configured: Vec<String> = settings
        .rl_paths
        .iter()
        .filter(|path| {
            !failures
                .iter()
                .any(|failure| failure.eq_ignore_ascii_case(path))
        })
        .cloned()
        .collect();

    Ok(InstallSyncResult {
        paths: settings.rl_paths,
        configured,
        failures,
    })
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DetectedAccount {
    pub primary_id: String,
    pub platform: String,
    pub display_name: String,
    pub account_name: String,
    pub active: bool,
    pub source: String,
}

/// What Steam adds to an account number to get its 64-bit id.
#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
const STEAM_ID_BASE: u64 = 76_561_197_960_265_728;

/// Account number of the user signed in to Steam, while Steam is open.
#[cfg(target_os = "windows")]
fn active_steam_user() -> Option<u32> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey("Software\\Valve\\Steam\\ActiveProcess")
        .ok()?
        .get_value::<u32, _>("ActiveUser")
        .ok()
        .filter(|id| *id != 0)
}

#[cfg(not(target_os = "windows"))]
fn active_steam_user() -> Option<u32> {
    None
}

/// Rocket League id of the account signed in to Steam, while Steam is open.
pub fn signed_in_steam_id() -> Option<String> {
    active_steam_user().map(|account| format!("Steam|{}|0", STEAM_ID_BASE + u64::from(account)))
}

#[cfg_attr(not(target_os = "windows"), allow(dead_code))]
fn parse_steam_loginusers(text: &str, active_account_id: Option<u32>) -> Vec<DetectedAccount> {
    let mut accounts = Vec::new();
    let mut current_id: Option<u64> = None;
    let mut display_name = String::new();
    let mut account_name = String::new();
    let mut most_recent = false;

    let flush = |accounts: &mut Vec<DetectedAccount>,
                 current_id: &mut Option<u64>,
                 display_name: &mut String,
                 account_name: &mut String,
                 most_recent: &mut bool| {
        if let Some(steam_id) = current_id.take() {
            let account_id = steam_id.saturating_sub(STEAM_ID_BASE) as u32;
            accounts.push(DetectedAccount {
                primary_id: format!("Steam|{steam_id}|0"),
                platform: "steam".into(),
                display_name: if display_name.is_empty() {
                    account_name.clone()
                } else {
                    display_name.clone()
                },
                account_name: account_name.clone(),
                // The file is only a guess for when Steam is closed: it can
                // still name the previous account right after switching.
                active: active_account_id.map_or(*most_recent, |active| active == account_id),
                source: "steam-loginusers".into(),
            });
        }
        display_name.clear();
        account_name.clear();
        *most_recent = false;
    };

    for line in text.lines() {
        let values = quoted_values(line);
        if values.len() == 1
            && values[0].len() >= 16
            && values[0]
                .chars()
                .all(|character| character.is_ascii_digit())
        {
            flush(
                &mut accounts,
                &mut current_id,
                &mut display_name,
                &mut account_name,
                &mut most_recent,
            );
            current_id = values[0].parse().ok();
        } else if values.len() >= 2 {
            match values[0].to_ascii_lowercase().as_str() {
                "personaname" => display_name = values[1].into(),
                "accountname" => account_name = values[1].into(),
                "mostrecent" => most_recent = values[1] == "1",
                _ => {}
            }
        }
    }
    flush(
        &mut accounts,
        &mut current_id,
        &mut display_name,
        &mut account_name,
        &mut most_recent,
    );
    accounts.sort_by_key(|account| !account.active);
    accounts
}

pub fn detect_local_accounts() -> Vec<DetectedAccount> {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        let Ok(steam) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam")
        else {
            return Vec::new();
        };
        let steam_path = steam.get_value::<String, _>("SteamPath").ok();
        if let Some(path) = steam_path {
            if let Ok(text) = fs::read_to_string(PathBuf::from(path).join("config/loginusers.vdf"))
            {
                return parse_steam_loginusers(&text, active_steam_user());
            }
        }
    }
    Vec::new()
}

#[cfg(test)]
mod tests {
    use super::{
        detect_platform_from_exe, merge_stats_api_config, normalize_install_paths,
        parse_steam_loginusers, platform_for_path, reconcile_install_paths, AppSettings,
    };

    /// A save must only touch what it carries. The frontend sends a patch;
    /// before `with_patch` everything it left out went back to defaults.
    #[test]
    fn patch_keeps_every_value_it_does_not_mention() {
        let stored = AppSettings {
            chat_twitch_channel: "lucas".into(),
            discord_webhook: "https://discord.com/api/webhooks/1/x".into(),
            obs_ws_password: "secret".into(),
            overlay_delay_seconds: 30,
            overlay_pack_id: "neon-circuit".into(),
            port: 50000,
            ..AppSettings::default()
        };

        let patched = stored
            .with_patch(serde_json::json!({
                "session_gap_minutes": 45,
                "tracker_api_key": null,
                "not_a_setting": true,
            }))
            .expect("valid patch");

        assert_eq!(patched.session_gap_minutes, 45);
        assert_eq!(patched.chat_twitch_channel, "lucas");
        assert_eq!(patched.discord_webhook, stored.discord_webhook);
        assert_eq!(patched.obs_ws_password, "secret");
        assert_eq!(patched.overlay_delay_seconds, 30);
        assert_eq!(patched.overlay_pack_id, "neon-circuit");
        assert_eq!(patched.port, 50000);
    }

    #[test]
    fn patch_rejects_wrong_types_instead_of_saving_defaults() {
        let stored = AppSettings::default();
        assert!(stored
            .with_patch(serde_json::json!({ "port": "abc" }))
            .is_err());
        assert!(stored.with_patch(serde_json::json!([1, 2])).is_err());
    }

    #[test]
    fn for_sync_strips_api_keys_and_keeps_everything_else() {
        let settings = AppSettings {
            player_name: "Alice".into(),
            tracker_api_key: Some("tracker-secret".into()),
            rapidapi_key: Some("rapid-secret".into()),
            parsebot_api_key: Some("parsebot-secret".into()),
            ..Default::default()
        };

        let safe = settings.for_sync();
        assert!(safe.tracker_api_key.is_none());
        assert!(safe.rapidapi_key.is_none());
        assert!(safe.parsebot_api_key.is_none());
        assert_eq!(safe.player_name, "Alice");

        // Serializing the sync payload must not contain the secrets.
        let value = serde_json::to_value(&safe).unwrap();
        let text = value.to_string();
        assert!(!text.contains("tracker-secret"));
        assert!(!text.contains("rapid-secret"));
        assert!(!text.contains("parsebot-secret"));

        // The original keeps the real values for the local database.
        assert_eq!(settings.tracker_api_key.as_deref(), Some("tracker-secret"));
    }

    #[test]
    fn focus_prompt_defaults_to_opt_in_off() {
        let settings = AppSettings::default();
        assert!(!settings.prompt_focus_enabled);
        assert_eq!(settings.prompt_timeout_secs, 30);
        assert!(settings.prompt_only_when_game_running);
        assert!(settings.mood_prompt_enabled);

        // The new keys must survive a to_kv/from_kv round trip.
        let kv = settings.to_kv();
        let get = |key: &str| {
            kv.iter()
                .find(|(k, _)| *k == key)
                .map(|(_, v)| v.clone())
                .unwrap()
        };
        assert_eq!(get("prompt_focus_enabled"), "false");
        assert_eq!(get("prompt_timeout_secs"), "30");
        assert_eq!(get("prompt_only_when_game_running"), "true");
        assert_eq!(get("mood_prompt_enabled"), "true");
    }

    #[test]
    fn prompt_settings_survive_a_database_round_trip() {
        let dir = std::env::temp_dir().join(format!(
            "rl-stats-settings-test-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pool = crate::core::storage::init_storage(dir.join("test.db")).expect("init storage");

        let settings = AppSettings {
            prompt_focus_enabled: true,
            prompt_timeout_secs: 60,
            prompt_only_when_game_running: false,
            mood_prompt_enabled: false,
            ..Default::default()
        };
        super::set_settings(&pool, &settings).expect("save settings");

        let loaded = super::get_settings(&pool).expect("load settings");
        assert!(loaded.prompt_focus_enabled);
        assert_eq!(loaded.prompt_timeout_secs, 60);
        assert!(!loaded.prompt_only_when_game_running);
        assert!(!loaded.mood_prompt_enabled);
    }

    #[test]
    fn merges_stats_config_without_removing_other_values() {
        let input = "[Other]\nEnabled=True\n\n[TAGame.MatchStatsExporter_TA]\nPort=1\n";
        let merged = merge_stats_api_config(input, 49_123, 20);
        assert!(merged.contains("[Other]\nEnabled=True"));
        assert!(merged.contains("Port=49123"));
        assert!(merged.contains("PacketSendRate=20"));
    }

    #[test]
    fn parses_and_prioritizes_active_steam_account() {
        let input = "\"users\"\n{\n\"76561198313604674\"\n{\n\"AccountName\" \"login\"\n\"PersonaName\" \"Si Locura\"\n\"MostRecent\" \"1\"\n}\n}";
        let accounts = parse_steam_loginusers(input, Some(353_338_946));
        assert_eq!(accounts.len(), 1);
        assert_eq!(accounts[0].display_name, "Si Locura");
        assert!(accounts[0].active);
    }

    #[test]
    fn only_the_signed_in_steam_account_is_active() {
        let input = "\"users\"\n{\n\"76561198313604674\"\n{\n\"PersonaName\" \"Before\"\n\"MostRecent\" \"1\"\n}\n\"76561198313604675\"\n{\n\"PersonaName\" \"Now\"\n\"MostRecent\" \"0\"\n}\n}";
        let active = |signed_in| {
            parse_steam_loginusers(input, signed_in)
                .into_iter()
                .filter(|account| account.active)
                .map(|account| account.display_name)
                .collect::<Vec<_>>()
        };
        assert_eq!(active(Some(353_338_947)), ["Now"]);
        assert_eq!(active(None), ["Before"]);
    }

    #[test]
    fn seeds_paths_from_legacy_field() {
        let settings = AppSettings {
            rl_path: Some("D:/SteamLibrary/steamapps/common/rocketleague".into()),
            rl_paths: vec![],
            ..AppSettings::default()
        };
        let normalized = normalize_install_paths(settings);
        assert_eq!(
            normalized.rl_paths,
            vec!["D:/SteamLibrary/steamapps/common/rocketleague"]
        );
        assert_eq!(
            normalized.rl_path.as_deref(),
            Some("D:/SteamLibrary/steamapps/common/rocketleague")
        );
    }

    #[test]
    fn backfills_legacy_path_from_list() {
        let settings = AppSettings {
            rl_path: None,
            rl_paths: vec!["C:/Epic/RocketLeague".into()],
            ..AppSettings::default()
        };
        let normalized = normalize_install_paths(settings);
        assert_eq!(normalized.rl_path.as_deref(), Some("C:/Epic/RocketLeague"));
        assert_eq!(normalized.rl_paths.len(), 1);
    }

    #[test]
    fn deduplicates_and_drops_empty_paths() {
        let settings = AppSettings {
            rl_path: Some("A:/Game".into()),
            rl_paths: vec![
                "A:/Game".into(),
                "a:/game".into(),
                "".into(),
                "B:/Game".into(),
            ],
            ..AppSettings::default()
        };
        let normalized = normalize_install_paths(settings);
        assert_eq!(normalized.rl_paths.len(), 2);
    }

    #[test]
    fn infers_platform_from_path() {
        assert_eq!(
            platform_for_path("C:/Program Files/Epic Games/RocketLeague"),
            "epic"
        );
        assert_eq!(
            platform_for_path("D:/SteamLibrary/steamapps/common/rocketleague"),
            "steam"
        );
        assert_eq!(platform_for_path("C:/Games/Rocket League"), "unknown");
        // Launcher-adjacent spellings and Steam app-id layouts
        assert_eq!(
            platform_for_path("C:/ProgramData/Epic/EpicGamesLauncher/Data/Manifests"),
            "epic"
        );
        assert_eq!(
            platform_for_path("E:/SteamLibrary/steamapps/common/rocketleague/Binaries/Win64"),
            "steam"
        );
        assert_eq!(
            platform_for_path("D:/Games/steamapps/common/rocketleague"),
            "steam"
        );
    }

    #[test]
    fn reconciles_configured_with_detected_paths() {
        let configured = vec!["D:/Steam/rocketleague".to_string()];
        let detected = vec![
            crate::core::settings::RlInstallation {
                path: "D:/Steam/rocketleague".into(),
                platform: "steam".into(),
                valid: true,
                source: "steam-manifest".into(),
                configured: true,
            },
            crate::core::settings::RlInstallation {
                path: "C:/Epic Games/RocketLeague".into(),
                platform: "epic".into(),
                valid: true,
                source: "epic-manifest".into(),
                configured: false,
            },
            crate::core::settings::RlInstallation {
                path: "C:/Broken/Path".into(),
                platform: "steam".into(),
                valid: false,
                source: "known-path".into(),
                configured: false,
            },
        ];
        let merged = reconcile_install_paths(&configured, &detected);
        assert_eq!(
            merged,
            vec!["D:/Steam/rocketleague", "C:/Epic Games/RocketLeague"]
        );
    }

    #[test]
    fn detects_platform_from_epic_exe_path() {
        let platform = detect_platform_from_exe(
            "C:/Program Files/Epic Games/RocketLeague/Binaries/Win64/RocketLeague.exe",
        );
        assert_eq!(platform, "epic");
    }

    #[test]
    fn detects_platform_from_steam_exe_path() {
        let platform = detect_platform_from_exe(
            "D:/SteamLibrary/steamapps/common/rocketleague/Binaries/Win64/RocketLeague.exe",
        );
        assert_eq!(platform, "steam");
    }

    #[test]
    fn configures_stats_api_ini_for_every_install() {
        use std::fs;
        let temp = std::env::temp_dir().join(format!("rl-stats-test-{}", std::process::id()));
        let steam_root = temp.join("SteamLibrary/steamapps/common/rocketleague");
        let epic_root = temp.join("Epic Games/RocketLeague");

        fs::create_dir_all(steam_root.join("Binaries/Win64")).unwrap();
        fs::create_dir_all(epic_root.join("Binaries/Win64")).unwrap();
        fs::write(steam_root.join("Binaries/Win64/RocketLeague.exe"), b"fake").unwrap();
        fs::write(epic_root.join("Binaries/Win64/RocketLeague.exe"), b"fake").unwrap();

        let paths = vec![
            steam_root.to_string_lossy().to_string(),
            epic_root.to_string_lossy().to_string(),
        ];
        let failures = super::configure_rl_ini_for_all(&paths, 49123);

        assert!(failures.is_empty(), "failures: {failures:?}");
        let steam_ini = steam_root.join("TAGame/Config/DefaultStatsAPI.ini");
        let epic_ini = epic_root.join("TAGame/Config/DefaultStatsAPI.ini");
        assert!(steam_ini.exists(), "Steam INI was not written");
        assert!(epic_ini.exists(), "Epic INI was not written");
        for ini in [&steam_ini, &epic_ini] {
            let content = fs::read_to_string(ini).unwrap();
            assert!(content.contains("Port=49123"));
            assert!(content.contains("PacketSendRate=20"));
        }

        fs::remove_dir_all(&temp).ok();
    }

    #[test]
    fn one_broken_install_does_not_block_the_rest() {
        use std::fs;
        let temp =
            std::env::temp_dir().join(format!("rl-stats-test-broken-{}", std::process::id()));
        let good_root = temp.join("SteamLibrary/steamapps/common/rocketleague");
        let broken_root = temp.join("Broken/Path");

        fs::create_dir_all(good_root.join("Binaries/Win64")).unwrap();
        fs::write(good_root.join("Binaries/Win64/RocketLeague.exe"), b"fake").unwrap();
        fs::create_dir_all(&broken_root).unwrap();

        let paths = vec![
            good_root.to_string_lossy().to_string(),
            broken_root.to_string_lossy().to_string(),
        ];
        let failures = super::configure_rl_ini_for_all(&paths, 49123);

        assert_eq!(failures.len(), 1);
        assert!(failures[0].contains("Broken"));
        assert!(good_root.join("TAGame/Config/DefaultStatsAPI.ini").exists());

        fs::remove_dir_all(&temp).ok();
    }
}
