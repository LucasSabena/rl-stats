use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration as StdDuration, Instant};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Listener, Manager,
};
#[cfg(not(debug_assertions))]
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::RwLock;
use tracing::{error, info};

pub mod commands;
pub mod core;
pub mod error;
mod event_loop;
mod tracker_refresh;
mod updater;

pub use event_loop::SessionTally;
use event_loop::*;
use tracker_refresh::*;

/// Guards the exit flush so the second `ExitRequested` (fired after the flush
/// finishes) falls through to the real exit instead of looping.
static EXIT_FLUSH_DONE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Consecutive Tracker auto-refresh failures after which the refresh loop
/// stops retrying until the next game launch (a session-level circuit breaker).
const TRACKER_REFRESH_MAX_FAILURES: u32 = 5;

use crate::core::autostart::configure_autostart;
use crate::core::broadcast::chat::ChatManager;
use crate::core::broadcast::recording::RecordingManager;
use crate::core::broadcast::store as broadcast_store;
use crate::core::broadcast::BroadcastHub;
use crate::core::history_import::job::{game_folders, ImportJob};
use crate::core::history_import::watch::ReplayWatcher;
use crate::core::ingestor::{start_ingestor, CommandSender, IngestorHandle};
use crate::core::models::RlEvent;
use crate::core::obs_text;
use crate::core::overlay::assets::AssetStore;
use crate::core::overlay::{AuthToken, OverlayServer};
use crate::core::process_watcher::ProcessWatcher;
use crate::core::profiles::{
    find_matching_profile, find_profile_by_primary_id, get_active_profile, get_db_path_for_profile,
    init_profiles, update_profile_player_identity,
};
use crate::core::session::{
    resolve_local_player_identity, MatchPhase, PersistResult, SessionManager,
};
use crate::core::settings::{
    get_settings, set_settings, signed_in_steam_id, sync_rl_installations,
};
use crate::core::storage::{init_storage, DbPool};
use crate::core::tracker_api::TrackerClient;

pub struct AppState {
    pub db_pool: Arc<DbPool>,
    pub session_manager: Arc<RwLock<SessionManager>>,
    pub ingestor_status: Arc<RwLock<core::models::ConnectionStatus>>,
    pub game_running: Arc<std::sync::atomic::AtomicBool>,
    /// Running W/L tally for the current Rocket League session. Accumulates
    /// across matches and is emitted (then reset) when the game process
    /// closes, so the UI can show an end-of-session summary.
    pub session_tally: Arc<tokio::sync::Mutex<SessionTally>>,
    pub overlay_server: Arc<tokio::sync::Mutex<Option<OverlayServer>>>,
    pub overlay_handle: Arc<std::sync::Mutex<Option<tauri::WebviewWindow>>>,
    /// Shared broadcast fan-out: overlay server, chat and the action
    /// orchestrator all publish on the same channel.
    pub broadcast_hub: BroadcastHub,
    /// Read-only Twitch/Kick chat readers.
    pub chat: ChatManager,
    /// Match recorder + replay ("retransmisión").
    pub recordings: RecordingManager,
    /// Where uploaded broadcast assets (logos, fonts) live on disk.
    pub broadcast_assets_dir: PathBuf,
    /// Sender for Stats API commands (pause, POV, replay, …). `None` until the
    /// ingestor starts.
    pub game_commands: Arc<std::sync::Mutex<Option<CommandSender>>>,
    /// Hidden WebView2-backed rlstats.net scraper used by the primary MMR
    /// provider. Lazily creates its window on first lookup. `None` in tests
    /// and in builds where the scraper could not be created: the scraper is
    /// Wry-typed, so it cannot be instantiated under the mock runtime.
    pub rlstats_scraper: Option<Arc<core::mmr::webview::RlstatsScraper>>,
}

pub(crate) fn diagnostics_log_directory() -> PathBuf {
    dirs::data_local_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("com.lukit.rl-stats")
        .join("logs")
}

fn init_diagnostics() -> Option<tracing_appender::non_blocking::WorkerGuard> {
    let log_directory = diagnostics_log_directory();
    if let Err(error) = std::fs::create_dir_all(&log_directory) {
        eprintln!("Could not create diagnostics directory: {error}");
        return None;
    }

    // Rolling daily logs capped at one week: the folder previously grew
    // without limit while troubleshooting.
    let file_appender = match tracing_appender::rolling::Builder::new()
        .filename_prefix("rl-stats.log")
        .rotation(tracing_appender::rolling::Rotation::DAILY)
        .max_log_files(7)
        .build(&log_directory)
    {
        Ok(appender) => appender,
        Err(error) => {
            eprintln!("Could not create rolling log appender: {error}");
            return None;
        }
    };
    let (non_blocking, guard) = tracing_appender::non_blocking(file_appender);
    let subscriber = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .with_ansi(false)
        .with_writer(non_blocking);

    if subscriber.try_init().is_err() {
        return None;
    }

    let previous_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic_info| {
        let payload = panic_info
            .payload()
            .downcast_ref::<&str>()
            .copied()
            .or_else(|| {
                panic_info
                    .payload()
                    .downcast_ref::<String>()
                    .map(String::as_str)
            })
            .unwrap_or("non-string panic payload");
        let location = panic_info
            .location()
            .map(ToString::to_string)
            .unwrap_or_else(|| "unknown location".to_string());
        error!(payload, location, "Unhandled Rust panic");
        previous_hook(panic_info);
    }));

    Some(guard)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Check if launched with --minimized (autostart)
    let start_minimized = std::env::args().any(|arg| arg == "--minimized");

    let _diagnostics_guard = init_diagnostics();

    let result = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
            }
        }))
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_opener::init())
        .manage(Arc::<ImportJob>::default())
        .invoke_handler(tauri::generate_handler![
            commands::live::get_live_state,
            commands::live::get_live_head_to_head,
            commands::live::get_connection_status,
            commands::mmr::fetch_live_mmr_snapshot,
            commands::mmr::set_session_mmr_snapshot,
            commands::mmr::set_local_mmr,
            commands::mmr::get_local_mmr,
            commands::mmr::get_mmr_provider_health,
            commands::mmr::test_mmr_provider,
            commands::mmr::get_mmr_history,
            commands::history::get_matches,
            commands::history::get_match_detail,
            commands::history::delete_match_cmd,
            commands::history::update_match_cmd,
            commands::history::get_adjacent_matches,
            commands::history::set_match_mood_cmd,
            commands::history::export_history_csv,
            commands::history_import::get_history_import,
            commands::history_import::import_replays,
            commands::history_import::import_ballchasing,
            commands::history_import::stop_history_import,
            commands::history_import::forget_ballchasing_key,
            commands::history_import::remove_imported_matches,
            commands::history_import::get_match_origin,
            commands::history_import::get_match_track,
            commands::history_import::get_season_histories,
            commands::history_import::save_season_history,
            commands::history_import::delete_season_history,
            commands::history_import::get_epic_totals,
            commands::history_import::save_epic_report,
            commands::history_import::delete_epic_totals,
            commands::analytics::get_analytics,
            commands::analytics::get_analytics_comparison,
            commands::analytics::get_sessions,
            commands::analytics::get_daily_rollups,
            commands::analytics::get_session_matches,
            commands::analytics::get_insights,
            commands::analytics::get_player_analytics_summary,
            commands::analytics::get_player_analytics_matches,
            commands::analytics::get_session_curve,
            commands::analytics::get_teammate_stats,
            commands::analytics::get_custom_breakdown,
            commands::analytics::get_position_heat,
            commands::analytics::get_training_analytics,
            commands::analytics::get_career_records,
            commands::analytics::get_year_recaps,
            commands::analytics::mark_recap_seen,
            commands::analytics::recompute_kickoff_goals,
            commands::prompt_window::show_prompt,
            commands::prompt_window::hide_prompt,
            commands::prompt_window::get_pending_prompt,
            commands::prompt_window::get_prompt_state,
            commands::players::get_player_directory,
            commands::players::get_player_detail,
            commands::players::get_player_detail_by_primary_id,
            commands::settings::get_settings_cmd,
            commands::settings::set_settings_cmd,
            commands::settings::configure_rl_ini_cmd,
            commands::settings::configure_rl_ini_all_cmd,
            commands::settings::sync_rl_installations_cmd,
            commands::settings::export_data_json,
            commands::settings::import_data_json,
            commands::settings::preview_data_retention_cmd,
            commands::settings::apply_data_retention_cmd,
            commands::settings::list_database_backups_cmd,
            commands::settings::restore_database_backup_cmd,
            commands::settings::get_storage_stats_cmd,
            commands::settings::clear_all_data_cmd,
            commands::presets::list_user_presets_cmd,
            commands::presets::get_user_preset_cmd,
            commands::presets::save_user_preset_cmd,
            commands::presets::delete_user_preset_cmd,
            commands::presets::export_preset_json_cmd,
            commands::presets::import_preset_json_cmd,
            commands::training_packs::list_training_packs,
            commands::training_packs::upsert_training_pack,
            commands::training_packs::delete_training_pack,
            commands::detect::detect_rl_path,
            commands::detect::inspect_rl_path,
            commands::detect::detect_local_accounts_cmd,
            commands::diagnostics::report_frontend_error,
            commands::diagnostics::get_diagnostics_info,
            commands::diagnostics::get_recent_logs,
            commands::diagnostics::open_log_folder,
            commands::window::toggle_overlay_mode,
            commands::window::is_overlay_mode,
            commands::tracker::fetch_tracker_profile,
            commands::tracker::get_cached_profile,
            commands::tracker::refresh_tracker_profile,
            commands::rlstats::get_cached_rlstats_profile,
            commands::overlay::start_overlay_server,
            commands::overlay::stop_overlay_server,
            commands::overlay::get_overlay_server_status,
            commands::overlay::get_overlay_urls,
            commands::overlay::get_overlay_state,
            commands::overlay::get_dock_url,
            commands::overlay::get_lan_url,
            commands::broadcast::set_broadcast_state,
            commands::broadcast::set_broadcast_delay,
            commands::broadcast::control_broadcast_timer,
            commands::broadcast::set_graphic_visibility,
            commands::broadcast::send_game_command,
            commands::broadcast::refresh_broadcast,
            commands::broadcast::list_broadcast_tokens,
            commands::broadcast::create_broadcast_token,
            commands::broadcast::revoke_broadcast_token,
            commands::broadcast::list_broadcast_assets,
            commands::broadcast::upload_broadcast_asset,
            commands::broadcast::delete_broadcast_asset,
            commands::broadcast::list_broadcast_packs,
            commands::broadcast::save_broadcast_pack,
            commands::broadcast::delete_broadcast_pack,
            commands::broadcast::list_broadcast_scenes,
            commands::broadcast::save_broadcast_scene,
            commands::broadcast::delete_broadcast_scene,
            commands::broadcast::list_teams,
            commands::broadcast::save_team,
            commands::broadcast::delete_team,
            commands::broadcast::list_team_roster,
            commands::broadcast::add_team_roster_player,
            commands::broadcast::remove_team_roster_player,
            commands::broadcast::get_series_state,
            commands::broadcast::create_series,
            commands::broadcast::update_series_score,
            commands::broadcast::record_series_game,
            commands::broadcast::reset_series,
            commands::broadcast::delete_series_cmd,
            commands::broadcast::configure_chat,
            commands::broadcast::get_chat_status,
            commands::broadcast::get_overlay_pack_tokens,
            commands::broadcast::set_discord_webhook,
            commands::broadcast::test_discord_webhook,
            commands::tournament::list_tournaments,
            commands::tournament::save_tournament,
            commands::tournament::delete_tournament,
            commands::tournament::list_tournament_teams,
            commands::tournament::add_tournament_team,
            commands::tournament::remove_tournament_team,
            commands::tournament::set_tournament_team_checked_in,
            commands::tournament::generate_tournament_bracket,
            commands::tournament::list_tournament_matches,
            commands::tournament::report_tournament_match,
            commands::tournament::start_tournament_match_series,
            commands::tournament::schedule_tournament_match,
            commands::tournament::get_tournament_snapshot,
            commands::recording::start_recording,
            commands::recording::stop_recording,
            commands::recording::list_recordings,
            commands::recording::delete_recording,
            commands::recording::replay_recording,
            commands::recording::stop_replay,
            commands::recording::get_recording_status,
            commands::overlay_window::create_overlay_window,
            commands::overlay_window::destroy_overlay_window,
            commands::overlay_window::get_overlay_window_state,
            commands::overlay_window::toggle_overlay_enabled,
            commands::overlay_window::update_overlay_position,
            commands::overlay_window::update_overlay_size,
            commands::overlay_window::update_overlay_opacity,
            commands::overlay_window::set_overlay_clickthrough,
            commands::overlay_window::notify_overlay_settings_changed,
            commands::overlay_window::set_overlay_interactive,
            commands::profiles::list_profiles_cmd,
            commands::profiles::get_active_profile_cmd,
            commands::profiles::create_profile_cmd,
            commands::profiles::delete_profile_cmd,
            commands::profiles::switch_profile_cmd,
            commands::profiles::rename_profile_cmd,
            commands::profiles::find_matching_profile_cmd,
            commands::profiles::update_profile_player_identity_cmd,
            commands::profiles::link_player_identity_cmd,
            commands::profiles::get_profile_comparison_cmd,
            commands::friends::add_friend_cmd,
            commands::friends::remove_friend_cmd,
            commands::friends::get_friends_cmd,
            commands::friends::is_friend_cmd,
            commands::cloud::get_cloud_config_cmd,
            commands::cloud::set_cloud_config_cmd,
            commands::cloud::get_cloud_sync_status_cmd,
            commands::cloud::get_profile_sync_status_cmd,
            commands::cloud::prepare_cloud_push_batch_cmd,
            commands::cloud::mark_cloud_push_succeeded_cmd,
            commands::cloud::mark_cloud_push_failed_cmd,
            commands::cloud::enqueue_existing_profile_history_for_sync_cmd,
            commands::cloud::apply_cloud_pull_batch_cmd,
            commands::cloud::get_last_pulled_revision_cmd,
            commands::cloud::set_last_pulled_revision_cmd,
            commands::cloud::prune_sync_outbox_cmd,
            commands::cloud::scrub_settings_secrets_cmd,
            commands::cloud::create_cloud_backup_cmd,
        ])
        .setup(move |app| {
            #[cfg(all(desktop, not(debug_assertions)))]
            {
                let handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    match handle.updater() {
                        Ok(updater) => match updater.check().await {
                            Ok(Some(update)) => {
                                info!(
                                    version = %update.version,
                                    "Update available: {}",
                                    update.version
                                );
                            }
                            Ok(None) => {
                                info!("App is up to date");
                            }
                            Err(e) => {
                                tracing::warn!(error = %e, "Background update check failed");
                            }
                        },
                        Err(e) => {
                            tracing::warn!(error = %e, "Failed to create updater handle");
                        }
                    }
                });
            }

            let app_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&app_dir)?;

            crate::core::app_sync::init_app_sync(&app_dir)?;

            let active_profile_id = init_profiles(&app_dir)?;

            // Attempt recovery from a legacy app-data directory even if profiles.json
            // already exists. This handles Tauri identifier changes.
            if let Ok(true) = crate::core::profiles::try_migrate_from_legacy(&app_dir) {
                info!("Migrated data from legacy directory");
            }

            let db_path = get_db_path_for_profile(&app_dir, &active_profile_id);

            // A staged restore (Settings > Data) swaps the database before the
            // pool opens; the previous file is kept as a pre-restore backup.
            if let Err(error) = crate::core::storage::apply_pending_restore(&app_dir, &db_path) {
                tracing::error!(error = %error, "Could not apply staged database restore");
            }

            info!(profile_id = %active_profile_id, db_path = %db_path.display(), "Initializing storage");
            let db_pool = Arc::new(init_storage(&db_path)?);

            // Housekeeping: strip API keys that older versions queued into the
            // cloud outbox and prune flushed rows so the table cannot grow
            // forever. Blocking SQLite work runs off the async runtime.
            {
                let pool = db_pool.clone();
                let app_dir_for_backup = app_dir.clone();
                let profile_for_backup = active_profile_id.clone();
                tauri::async_runtime::spawn_blocking(move || {
                    match crate::core::storage::ensure_daily_backup(
                        &pool,
                        &app_dir_for_backup,
                        &profile_for_backup,
                        24,
                    ) {
                        Ok(Some(path)) => tracing::info!(path = %path.display(), "Auto backup ready"),
                        Ok(None) => {}
                        Err(e) => tracing::warn!(error = %e, "Auto backup failed"),
                    }
                    match crate::core::storage::sync::scrub_settings_secrets(&pool) {
                        Ok(scrubbed) if scrubbed > 0 => {
                            tracing::warn!(
                                scrubbed,
                                "Removed API keys from queued settings sync payloads"
                            );
                        }
                        Ok(_) => {}
                        Err(e) => tracing::warn!(error = %e, "Settings secret scrub failed"),
                    }
                    match crate::core::storage::sync::prune_synced_outbox(&pool, 30) {
                        Ok(pruned) if pruned > 0 => {
                            tracing::info!(pruned, "Pruned synced outbox rows");
                        }
                        Ok(_) => {}
                        Err(e) => tracing::warn!(error = %e, "Outbox prune failed"),
                    }
                    // 2.16.0 applied the inherited `data_retention_days: 90`
                    // default on startup and deleted older matches. Retention
                    // must be opt-in: reset the stored value once for every
                    // install that upgraded through that build, and never
                    // auto-prune again.
                    if !crate::core::storage::get_kv_flag(&pool, "retention_opt_in_v1") {
                        if let Ok(mut settings) = get_settings(&pool) {
                            if settings.data_retention_days != 0 {
                                settings.data_retention_days = 0;
                                if let Err(e) = set_settings(&pool, &settings) {
                                    tracing::warn!(error = %e, "Could not reset data retention");
                                } else {
                                    tracing::warn!(
                                        "Data retention reset to 0 (opt-in); no matches will be deleted automatically"
                                    );
                                }
                            }
                        }
                        let _ = crate::core::storage::set_kv_flag(&pool, "retention_opt_in_v1");
                    }
                    // Existing installs kept the old 5-minute tracker refresh
                    // cadence. Raise it once to the new 30-minute default so the
                    // anti-bot fix reaches every profile, not just fresh ones.
                    if !crate::core::storage::get_kv_flag(&pool, "tracker_interval_30_v1") {
                        if let Ok(mut settings) = get_settings(&pool) {
                            if settings.tracker_refresh_interval_min < 30 {
                                settings.tracker_refresh_interval_min = 30;
                                if let Err(e) = set_settings(&pool, &settings) {
                                    tracing::warn!(error = %e, "Could not raise tracker refresh interval");
                                } else {
                                    tracing::info!(
                                        "Tracker refresh interval raised to 30 minutes"
                                    );
                                }
                            }
                        }
                        let _ = crate::core::storage::set_kv_flag(&pool, "tracker_interval_30_v1");
                    }
                });
            }

            // One-off v21 analytics repair (runs once per profile database):
            // daily rollups switch to local-time dates and kickoff goals are
            // recounted from the goal timeline. Runs in the background so a
            // large history never blocks the window.
            {
                let pool = db_pool.clone();
                tauri::async_runtime::spawn(async move {
                    // v21 repair, then a second pass that purges training rows
                    // from the daily rollups. Databases upgraded from before the
                    // training-exclusion fix carry training stints counted as
                    // "matches played", which made the analytics summary show
                    // more games than wins + losses.
                    let rollups_dirty = !crate::core::storage::get_kv_flag(
                        &pool,
                        "analytics_repair_v21",
                    );
                    // Goals repeated by their own replay skew the kickoff
                    // counts, so they go first. Runs every startup because the
                    // cloud can bring them back from a device still on 4.3.
                    let goals_removed = crate::core::storage::remove_replayed_goals(&pool)
                        .unwrap_or_else(|error| {
                            tracing::warn!(error = %error, "Repeated goal cleanup failed");
                            0
                        });
                    // v21's backfill ran with the old classification (no
                    // GoalTime, no OT handling, false positives from the live
                    // re-anchor bug kept in matches it never touched). v25
                    // re-derives every kickoff count from stored evidence and
                    // rewrites whole matches, so run it once on top of v21.
                    let kickoff_repair_pending = goals_removed > 0
                        || !crate::core::storage::get_kv_flag(
                            &pool,
                            "analytics_repair_kickoff_v25",
                        );
                    if rollups_dirty || kickoff_repair_pending {
                        if rollups_dirty {
                            info!("Running one-off v21 analytics repair");
                        }
                        if kickoff_repair_pending {
                            info!("Running kickoff-goal recount");
                        }
                        let settings =
                            crate::core::settings::get_settings(&pool).unwrap_or_default();
                        let backfill = crate::core::patterns::recompute_kickoff_goals(
                            &pool,
                            settings.kickoff_goal_threshold_seconds,
                        );
                        match backfill {
                            Ok(report) => info!(report = %report, "Kickoff backfill finished"),
                            Err(error) => {
                                tracing::warn!(error = %error, "Kickoff backfill failed");
                            }
                        }
                    }

                    let training_repair_pending = !crate::core::storage::get_kv_flag(
                        &pool,
                        "analytics_repair_training_v23",
                    );
                    if training_repair_pending {
                        // Old builds persisted a finished training stint once
                        // per following MatchCreated, minting duplicate rows
                        // with inflated durations. Drop them before the rollup
                        // rebuild below so both the training totals and the
                        // match analytics start clean.
                        if let Err(error) =
                            crate::core::storage::remove_duplicate_training_rows(&pool)
                        {
                            tracing::warn!(error = %error, "Training dedup failed");
                        }
                    }

                    // Match rows created but never finished (app closed or the
                    // stream dropped mid-game) stay 'completed' shells with no
                    // winner forever and used to count as played matches. Mark
                    // stale ones cancelled; runs every startup since new stale
                    // rows can appear after any unclean exit.
                    if let Err(error) =
                        crate::core::storage::cancel_stale_unfinished_matches(&pool)
                    {
                        tracing::warn!(error = %error, "Stale match cleanup failed");
                    }

                    let no_contests = crate::core::storage::cancel_no_contest_matches(&pool)
                        .unwrap_or_else(|error| {
                            tracing::warn!(error = %error, "No-contest cleanup failed");
                            0
                        });

                    // Free Play with a party used to be persisted as a real
                    // match: every player sat on one team, 0–0, with no winner.
                    // Reclassify those legacy rows before the rollup rebuild so
                    // they stop counting as played matches.
                    let one_sided_repair_pending = !crate::core::storage::get_kv_flag(
                        &pool,
                        "analytics_repair_one_sided_v27",
                    );
                    if one_sided_repair_pending {
                        if let Err(error) =
                            crate::core::storage::reclassify_one_sided_training_rows(&pool)
                        {
                            tracing::warn!(error = %error, "One-sided training repair failed");
                        }
                    }

                    if rollups_dirty
                        || training_repair_pending
                        || kickoff_repair_pending
                        || one_sided_repair_pending
                        || no_contests > 0
                    {
                        let settings =
                            crate::core::settings::get_settings(&pool).unwrap_or_default();
                        let names = crate::core::storage::identity_candidate_names(&settings);
                        if let Err(error) =
                            crate::core::storage::rebuild_daily_rollups_for_identity(
                                &pool,
                                &settings.local_identity_ids(),
                                &names,
                            )
                        {
                            tracing::warn!(error = %error, "Rollup rebuild failed");
                        }
                    }

                    for flag in [
                        "analytics_repair_v21",
                        "analytics_repair_training_v23",
                        "analytics_repair_kickoff_v25",
                        "analytics_repair_one_sided_v27",
                    ] {
                        if let Err(error) = crate::core::storage::set_kv_flag(&pool, flag) {
                            tracing::warn!(error = %error, flag, "Could not persist repair flag");
                        }
                    }
                });
            }

            let settings = get_settings(&db_pool).unwrap_or_default();
            let port = settings.port;

            // Auto-configure the Stats API INI for every detected install so
            // the game exports stats no matter which platform it launches from.
            {
                let pool = db_pool.clone();
                tauri::async_runtime::spawn(async move {
                    match sync_rl_installations(&pool, port) {
                        Ok(result) => {
                            info!(
                                installs = result.paths.len(),
                                failures = result.failures.len(),
                                "Stats API INI auto-configured for all installs"
                            );
                        }
                        Err(error) => {
                            tracing::warn!(error = %error, "Failed to auto-configure Stats API INIs");
                        }
                    }
                });
            }

            // A replay saved in the game completes its match by itself.
            {
                let pool = db_pool.clone();
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    // The window comes first.
                    tokio::time::sleep(tokio::time::Duration::from_secs(8)).await;
                    let _ = tauri::async_runtime::spawn_blocking(move || {
                        if let Err(error) = crate::core::storage::remove_lost_tracks(&pool) {
                            tracing::warn!(%error, "Could not tidy up the tracks");
                        }
                        let mut watcher = ReplayWatcher::default();
                        loop {
                            match watcher.scan(&pool, &game_folders()) {
                                Ok(completed) => {
                                    if !completed.is_empty() {
                                        info!(?completed, "Completed matches with their replays");
                                        let _ = app_handle.emit("match-replay-found", completed);
                                    }
                                }
                                Err(error) => {
                                    tracing::warn!(%error, "Could not look for new replays");
                                }
                            }
                            std::thread::sleep(std::time::Duration::from_secs(5));
                        }
                    })
                    .await;
                });
            }

            // Configure autostart based on current setting
            configure_autostart(settings.auto_start);

            // Start hidden if launched via autostart
            let main_window = app.get_webview_window("main");

            // Build system tray
            let (show_label, quit_label) = tray_labels(&settings.language);
            let show_item = MenuItem::with_id(app, "show", show_label, true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", quit_label, true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_item, &quit_item])?;

            let tray_builder = TrayIconBuilder::new();
            let tray_builder = if let Some(icon) = app.default_window_icon() {
                tray_builder.icon(icon.clone())
            } else {
                tracing::warn!("No default tray icon is available");
                tray_builder
            };
            let tray = tray_builder
                .tooltip("RL Stats")
                .menu(&menu)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        let app = tray.app_handle();
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.show();
                            let _ = window.set_focus();
                        }
                    }
                })
                .build(app)?;

            // Intercept close event to hide instead of quitting
            if let Some(ref window) = main_window {
                let window_clone = window.clone();
                window.on_window_event(move |event| {
                    if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                        api.prevent_close();
                        let _ = window_clone.hide();
                    }
                });
            }

            // If launched via autostart, start minimized to tray
            if start_minimized {
                if let Some(ref window) = main_window {
                    let _ = window.hide();
                }
            }

            let watcher = ProcessWatcher::new();
            let app_handle_for_watcher = app.handle().clone();
            let game_running_flag = watcher.start(app_handle_for_watcher);

            let ingestor = start_ingestor(port, Arc::clone(&game_running_flag));
            let ingestor_status = Arc::clone(&ingestor.status);
            let game_commands = Arc::new(std::sync::Mutex::new(Some(ingestor.commands.clone())));

            // Broadcast Studio: shared hub, chat readers and uploaded assets.
            let broadcast_hub = BroadcastHub::new();
            let chat = ChatManager::new(broadcast_hub.clone());
            let recordings = RecordingManager::new(
                app.path()
                    .app_data_dir()
                    .unwrap_or_else(|_| std::env::temp_dir())
                    .join("broadcast_recordings"),
            );
            if let Err(error) = recordings.ensure_dir() {
                tracing::warn!(error = %error, "Could not create recordings directory");
            }
            core::broadcast::recording::spawn_recorder(broadcast_hub.clone(), recordings.clone());
            let broadcast_assets_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir())
                .join("broadcast_assets");
            if let Err(error) = AssetStore::new(broadcast_assets_dir.clone()).ensure() {
                tracing::warn!(error = %error, "Could not create broadcast assets directory");
            }
            // Persist (or load) the admin token immediately so the frontend can
            // show stable overlay URLs even before the server starts.
            if let Err(error) = broadcast_store::ensure_admin_token(&db_pool) {
                tracing::warn!(error = %error, "Could not ensure broadcast admin token");
            }

            let session_manager = Arc::new(RwLock::new(SessionManager::new(
                settings.kickoff_goal_threshold_seconds,
            )));

            let session_mgr_clone = Arc::clone(&session_manager);
            let db_pool_clone = Arc::clone(&db_pool);
            let app_handle = app.handle().clone();
            let session_tally = Arc::new(tokio::sync::Mutex::new(SessionTally::default()));
            let session_tally_for_events = Arc::clone(&session_tally);
            tauri::async_runtime::spawn(async move {
                process_events(
                    ingestor,
                    session_mgr_clone,
                    db_pool_clone,
                    app_handle,
                    session_tally_for_events,
                )
                .await;
            });

            let db_pool_tracker = Arc::clone(&db_pool);
            let app_handle_tracker = app.handle().clone();
            let game_running_for_tracker = Arc::clone(&game_running_flag);
            tauri::async_runtime::spawn(async move {
                tracker_refresh_loop(db_pool_tracker, app_handle_tracker, game_running_for_tracker)
                    .await;
            });

            let session_manager_for_game_events = Arc::clone(&session_manager);
            let session_tally_for_listener = Arc::clone(&session_tally);
            app.manage(AppState {
                db_pool: db_pool.clone(),
                session_manager,
                ingestor_status,
                game_running: game_running_flag,
                session_tally,
                overlay_server: Arc::new(tokio::sync::Mutex::new(None)),
                overlay_handle: Arc::new(std::sync::Mutex::new(None)),
                broadcast_hub: broadcast_hub.clone(),
                chat: chat.clone(),
                recordings,
                broadcast_assets_dir: broadcast_assets_dir.clone(),
                game_commands: Arc::clone(&game_commands),
                rlstats_scraper: Some(core::mmr::webview::RlstatsScraper::new(
                    app.handle().clone(),
                )),
            });

            // Operator actions (Tauri commands, dock, Stream Deck) are handled
            // by a single listener that also owns their persistence.
            core::broadcast::actions::spawn_action_listener(
                broadcast_hub.clone(),
                db_pool.clone(),
                game_commands,
                app.handle().clone(),
            );

            // Chat readers start automatically when the user left them on.
            if settings.chat_enabled {
                if !settings.chat_twitch_channel.trim().is_empty() {
                    chat.start_twitch(&settings.chat_twitch_channel);
                }
                if !settings.chat_kick_channel.trim().is_empty() {
                    chat.start_kick(&settings.chat_kick_channel);
                }
            }

            // Restore the OBS overlay server when the user left it running.
            // It used to require a manual start on every launch, so streamers
            // had to remember to flip it before going live.
            if settings.overlay_server_enabled && settings.overlay_server_port > 0 {
                let app_handle = app.handle().clone();
                let port = settings.overlay_server_port;
                tauri::async_runtime::spawn(async move {
                    let state = app_handle.state::<AppState>();
                    let settings = get_settings(&state.db_pool).unwrap_or_default();
                    let _ = broadcast_store::ensure_admin_token(&state.db_pool);
                    let tokens: Vec<AuthToken> = broadcast_store::list_tokens(&state.db_pool)
                        .unwrap_or_default()
                        .into_iter()
                        .map(|token| AuthToken {
                            token: token.token,
                            role: token.role,
                        })
                        .collect();
                    let mut server =
                        OverlayServer::with_hub(port, state.broadcast_hub.clone());
                    server.set_db_pool(state.db_pool.clone());
                    server.set_tokens(tokens);
                    server.set_bind_lan(settings.overlay_bind_lan);
                    server.set_delay_seconds(settings.overlay_delay_seconds as u64);
                    server.set_active_state(&settings.broadcast_active_state);
                    server.set_assets_dir(state.broadcast_assets_dir.clone());
                    match server.start().await {
                        Ok(()) => {
                            *state.overlay_server.lock().await = Some(server);
                            info!(port, "Overlay server auto-started");
                        }
                        Err(e) => {
                            tracing::warn!(port, error = %e, "Could not auto-start overlay server");
                        }
                    }
                });
            }

            // Store tray in app state so it stays alive. We move it into a "leaked" Box to
            // keep it for the lifetime of the app without having to manage it through AppState.
            // The tray handle must not be dropped.
            app.manage(TrayHandle {
                _tray: Box::new(tray),
            });

            // Pre-create the post-match prompt window hidden: its webview loads
            // with the app instead of during the seconds after a match ends.
            // Best effort — the pull model covers a cold window if this fails.
            crate::commands::prompt_window::prewarm_prompt_window(app.handle());

            // Keeper tasks: Windows pushes a topmost WebView behind a game
            // that is itself topmost after alt-tabbing back into Rocket
            // League. Re-assert the z-order while each window is on screen so
            // the overlay/prompt do not silently fall to the background.
            {
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut tick = tokio::time::interval(tokio::time::Duration::from_secs(2));
                    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    loop {
                        tick.tick().await;
                        let running = app_handle
                            .state::<AppState>()
                            .game_running
                            .load(std::sync::atomic::Ordering::Relaxed);
                        if running {
                            crate::commands::overlay_window::keep_overlay_on_top(&app_handle);
                        }
                    }
                });
            }
            {
                let app_handle = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut tick = tokio::time::interval(tokio::time::Duration::from_secs(1));
                    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    loop {
                        tick.tick().await;
                        crate::commands::prompt_window::keep_prompt_on_top(&app_handle);
                    }
                });
            }

            // Restore overlay window if it was enabled last session and game is running
            // Also setup game status listener to auto-show/hide overlay
            if settings.overlay_enabled {
                let app_handle = app.handle().clone();
                let pool = db_pool.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(tokio::time::Duration::from_secs(2)).await;
                    let app_settings = get_settings(&pool).unwrap_or_default();

                    // Only restore overlay if game is currently running
                    let game_running = app_settings.game_running;
                    if app_settings.overlay_enabled && game_running {
                        if let Err(e) = commands::overlay_window::show_overlay_window(&app_handle, &app_settings) {
                            tracing::warn!(error = %e, "Failed to restore overlay window on startup");
                        }
                    }
                });
            }

            // Setup game status change listener to auto-show/hide overlay
            {
                let app_handle = app.handle().clone();
                let pool = db_pool.clone();
                let session_manager = Arc::clone(&session_manager_for_game_events);
                tauri::async_runtime::spawn(async move {
                    let app_handle_for_listener = app_handle.clone();
                    let pool_for_closure = pool.clone();
                    let session_manager_for_closure = Arc::clone(&session_manager);
                    let session_tally_for_closure = Arc::clone(&session_tally_for_listener);

                    let _receiver = app_handle_for_listener.listen("game-status-changed", move |event| {
                        let payload: serde_json::Value = serde_json::from_str(event.payload()).unwrap_or_default();
                        let game_running = payload.get("running").and_then(|v| v.as_bool()).unwrap_or(false);
                        let active_platform = payload
                            .get("platform")
                            .and_then(|v| v.as_str())
                            .map(str::to_string);
                        let pool = pool_for_closure.clone();
                        let app_handle = app_handle.clone();
                        let session_manager = Arc::clone(&session_manager_for_closure);
                        let session_tally = Arc::clone(&session_tally_for_closure);

                        tauri::async_runtime::spawn(async move {
                            // Update game_running + active_platform in settings
                            if let Ok(mut app_settings) = get_settings(&pool) {
                                app_settings.game_running = game_running;
                                app_settings.active_platform = active_platform.clone();
                                let _ = set_settings(&pool, &app_settings);
                            }

                            if !game_running {
                                // Game closed: a live training stint ends here,
                                // and its last-activity timestamp is the best
                                // available end. Move any pending mood question to the app.
                                finalize_active_training(&session_manager, &pool, &app_handle).await;
                                let _ = crate::commands::prompt_window::defer_prompt_window(
                                    &app_handle,
                                );

                                // End-of-session summary: emit the running
                                // tally once per Rocket League run and reset it
                                // so the next run starts from zero.
                                let mut tally = session_tally.lock().await;
                                if tally.matches > 0 {
                                    let payload = serde_json::json!({
                                        "matches": tally.matches,
                                        "wins": tally.wins,
                                        "losses": tally.losses,
                                        "streak": tally.streak,
                                        "goalsFor": tally.goals_for,
                                        "goalsAgainst": tally.goals_against,
                                        "durationSeconds": tally.duration_seconds,
                                        "startedAt": tally.started_at.map(|d| d.to_rfc3339()),
                                        "bestHour": tally.best_hour(),
                                    });
                                    let _ = app_handle.emit("session-summary", payload);
                                    tally.reset();
                                }
                            }

                            if let Ok(app_settings) = get_settings(&pool) {
                                if !app_settings.overlay_enabled {
                                    return;
                                }

                                let overlay_win = app_handle.get_webview_window("overlay");

                                if game_running {
                                    // Game started (or relaunched from another
                                    // launcher, Steam <-> Epic): show overlay if
                                    // enabled. Re-assert always-on-top without
                                    // stealing focus — `show()` alone leaves the
                                    // window behind exclusive fullscreen.
                                    if let Err(e) = commands::overlay_window::show_overlay_window(&app_handle, &app_settings) {
                                        tracing::warn!(error = %e, "Failed to show the overlay when the game started");
                                    }
                                } else {
                                    // Game closed: hide overlay
                                    if let Some(ref win) = overlay_win {
                                        let _ = win.hide();
                                    }
                                }
                            }
                        });
                    });

                    // Keep task alive
                    loop {
                        tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                    }
                });
            }

            Ok(())
        })
        .build(tauri::generate_context!());

    match result {
        Ok(app) => {
            app.run(|app_handle, event| {
                if let tauri::RunEvent::ExitRequested { api, .. } = event {
                    if EXIT_FLUSH_DONE.swap(true, std::sync::atomic::Ordering::SeqCst) {
                        // Second pass: the flush already ran, let the exit through.
                        return;
                    }
                    // Quitting mid-match or mid-training used to drop the whole
                    // in-memory session. Hold the exit until it is persisted and
                    // the WAL is checkpointed, then exit again.
                    api.prevent_exit();
                    let app_handle = app_handle.clone();
                    tauri::async_runtime::spawn(async move {
                        flush_before_exit(&app_handle).await;
                        app_handle.exit(0);
                    });
                }
            });
        }
        Err(error) => {
            error!(error = %error, "Tauri application exited with an error");
        }
    }
}

/// Persists any in-flight session and checkpoints SQLite before the process
/// exits. Runs on the `ExitRequested` path (tray quit, OS session end).
async fn flush_before_exit(app_handle: &tauri::AppHandle) {
    let (session_manager, db_pool, session_tally, overlay_server) = {
        let state = app_handle.state::<AppState>();
        (
            Arc::clone(&state.session_manager),
            Arc::clone(&state.db_pool),
            Arc::clone(&state.session_tally),
            Arc::clone(&state.overlay_server),
        )
    };

    {
        let mut guard = overlay_server.lock().await;
        if let Some(ref mut server) = *guard {
            server.stop();
        }
        *guard = None;
    }

    {
        let mut session = session_manager.write().await;
        if session.force_finalize_for_exit() {
            let mut tally = session_tally.lock().await;
            persist_finished_session(&mut session, &db_pool, app_handle, &mut tally).await;
        }
    }

    if let Ok(conn) = db_pool.get() {
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    }
    info!("Exit flush complete");
}

/// Wrapper to keep the tray icon alive for the app lifetime.
pub struct TrayHandle {
    _tray: Box<tauri::tray::TrayIcon>,
}

impl TrayHandle {
    pub(crate) fn tray(&self) -> &tauri::tray::TrayIcon {
        &self._tray
    }
}

/// Localized system-tray menu labels: (show, quit).
pub(crate) fn tray_labels(language: &str) -> (&'static str, &'static str) {
    match language {
        "en" => ("Show", "Quit"),
        "pt" => ("Mostrar", "Sair"),
        _ => ("Mostrar", "Salir"),
    }
}

/// Rebuilds the tray menu in the given language.
pub(crate) fn apply_tray_language(app: &tauri::AppHandle, language: &str) {
    use tauri::Manager;
    let Some(tray_state) = app.try_state::<TrayHandle>() else {
        return;
    };
    let (show_label, quit_label) = tray_labels(language);
    let (Ok(show_item), Ok(quit_item)) = (
        MenuItem::with_id(app, "show", show_label, true, None::<&str>),
        MenuItem::with_id(app, "quit", quit_label, true, None::<&str>),
    ) else {
        return;
    };
    if let Ok(menu) = Menu::with_items(app, &[&show_item, &quit_item]) {
        let _ = tray_state.tray().set_menu(Some(menu));
    }
}
