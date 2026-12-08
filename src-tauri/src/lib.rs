use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration as StdDuration, Instant};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, Listener, Manager, WebviewUrl, WebviewWindowBuilder,
};
#[cfg(not(debug_assertions))]
use tauri_plugin_updater::UpdaterExt;
use tokio::sync::RwLock;
use tracing::{error, info};

pub mod commands;
pub mod core;
pub mod error;
mod updater;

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
use crate::core::settings::{get_settings, set_settings, sync_rl_installations};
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
            commands::analytics::get_training_analytics,
            commands::analytics::get_career_records,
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
            commands::settings::set_data_retention_cmd,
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
                    // v21's backfill ran with the old classification (no
                    // GoalTime, no OT handling, false positives from the live
                    // re-anchor bug kept in matches it never touched). v25
                    // re-derives every kickoff count from stored evidence and
                    // rewrites whole matches, so run it once on top of v21.
                    let kickoff_repair_pending = !crate::core::storage::get_kv_flag(
                        &pool,
                        "analytics_repair_kickoff_v25",
                    );
                    if rollups_dirty || kickoff_repair_pending {
                        if rollups_dirty {
                            info!("Running one-off v21 analytics repair");
                        }
                        if kickoff_repair_pending {
                            info!("Running v25 kickoff-goal recount");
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
                        if let Err(e) = create_overlay_window_inner(&app_handle, &app_settings).await {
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
                                    if overlay_win.is_none() {
                                        if let Err(e) = create_overlay_window_inner(&app_handle, &app_settings).await {
                                            tracing::warn!(error = %e, "Failed to create overlay window when game started");
                                        }
                                    } else if let Some(ref win) = overlay_win {
                                        crate::commands::overlay_window::bring_overlay_to_front(win);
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

/// Win/loss counters for the current session. Bundled so the persist helper
/// and the event loop share one mutable record.
#[derive(Default, Clone)]
pub struct SessionTally {
    wins: i32,
    losses: i32,
    streak: i32,
    last_was_win: Option<bool>,
    matches: i32,
    goals_for: i32,
    goals_against: i32,
    duration_seconds: i64,
    started_at: Option<chrono::DateTime<chrono::Utc>>,
    /// Match starts per local hour of day, for the end-of-session summary's
    /// "best hour" line.
    hours: [u32; 24],
}

impl SessionTally {
    /// Fold one persisted non-training match into the running session tally.
    fn add_match(
        &mut self,
        summary: &crate::core::models::SessionSummary,
        started_at: Option<chrono::DateTime<chrono::Utc>>,
    ) {
        self.matches += 1;
        self.duration_seconds += i64::from(summary.duration_seconds.max(0));
        if let Some(team) = summary.local_team_num {
            let (for_goals, against_goals) = if team == 0 {
                (summary.score_blue, summary.score_orange)
            } else {
                (summary.score_orange, summary.score_blue)
            };
            self.goals_for += for_goals;
            self.goals_against += against_goals;
        }
        if let Some(start) = started_at {
            let hour = start
                .with_timezone(&chrono::Local)
                .format("%H")
                .to_string()
                .parse::<usize>()
                .unwrap_or(0)
                .min(23);
            self.hours[hour] += 1;
        }
    }

    /// Local hour with the most matches in this session, if any.
    fn best_hour(&self) -> Option<u32> {
        self.hours
            .iter()
            .enumerate()
            .max_by_key(|(_, count)| **count)
            .filter(|(_, count)| **count > 0)
            .map(|(hour, _)| hour as u32)
    }

    fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Persist a finished session: write the match, update the tally, emit
/// `match-summary`/`match-finished` (showing the focus prompt when enabled)
/// and sync the detected identity. Shared by the normal delayed path and the
/// interrupted path (a new match arriving before the grace window elapsed).
async fn persist_finished_session(
    session: &mut SessionManager,
    db_pool: &Arc<DbPool>,
    app_handle: &tauri::AppHandle,
    tally: &mut SessionTally,
) {
    // Read before persisting: `persist_finished_match` consumes the session
    // (resets it), so the start time is gone afterwards.
    let session_started_at = session.started_at();

    // Capture the roster too: if the frontend never delivered an MMR snapshot
    // (slow provider, window hidden), the match is enriched in the background
    // after it is saved.
    let enrichment_roster = if session.is_real_match() {
        let live = session.live_state();
        Some((
            live.players,
            live.playlist_id
                .and_then(crate::core::mmr::playlists::playlist_id_to_key)
                .map(str::to_string),
            live.is_online,
        ))
    } else {
        None
    };

    // The SQLite write is synchronous: run it with `block_in_place` so it
    // does not stall the Tokio worker that also drives IPC and overlay tasks.
    let persisted = tokio::task::block_in_place(|| session.persist_finished_match(db_pool));
    match persisted {
        Ok(result) => {
            let PersistResult {
                match_id,
                is_training,
                skipped_training,
                summary,
                detected_primary_id,
                detected_player_name,
            } = result;

            // Training tracking disabled: nothing was written, just close the
            // session quietly without firing match-summary/match-finished.
            if skipped_training {
                session.handle_event(RlEvent::MatchDestroyed);
                let final_state = session.live_state();
                let _ = app_handle.emit("live-update", final_state);
                return;
            }
            info!(guid = %summary.match_guid, "Match persisted");

            // Server-side MMR snapshot: never blocks persistence and never
            // overwrites values the frontend already delivered.
            if !is_training {
                if let Some((players, playlist, is_online)) = enrichment_roster {
                    if is_online {
                        spawn_match_mmr_enrichment(app_handle, match_id, players, playlist);
                    }
                }
            }

            if !is_training {
                tally.add_match(&summary, session_started_at);
                if tally.started_at.is_none() {
                    // The summary carries duration, not start time; the first
                    // persisted match anchors the session window.
                    tally.started_at = session_started_at.or_else(|| {
                        Some(
                            chrono::Utc::now()
                                - chrono::Duration::seconds(i64::from(
                                    summary.duration_seconds.max(0),
                                )),
                        )
                    });
                }
            }

            if let Some(winner) = summary.winner {
                let settings = get_settings(db_pool).unwrap_or_default();
                let identity_ids = settings.local_identity_ids();
                let local_team = summary
                    .players
                    .iter()
                    .find(|p| identity_ids.iter().any(|id| id == &p.primary_id))
                    .map(|p| p.team_num);
                let is_win = local_team == Some(winner);
                if is_win {
                    tally.wins += 1;
                } else {
                    tally.losses += 1;
                }
                tally.streak = match tally.last_was_win {
                    Some(true) if is_win => tally.streak + 1,
                    Some(false) if !is_win => tally.streak - 1,
                    _ => {
                        if is_win {
                            1
                        } else {
                            -1
                        }
                    }
                };
                tally.last_was_win = Some(is_win);
                obs_text::update_obs_files_win(is_win, tally.wins, tally.losses, tally.streak);
            }

            // Overlays keep the session widget fresh after every persisted
            // match (the engine refetches `/api/v2/session`).
            {
                let hub = app_handle.state::<AppState>().broadcast_hub.clone();
                hub.publish_typed("session_changed", None);
            }

            let _ = app_handle.emit("match-summary", &summary);
            // Post-match mood prompt: the frontend opens the mood
            // modal on this event (skipped for training matches).
            //
            // When the focus prompt is enabled, show the generic
            // prompt window on top of the game instead: the
            // desktop modal stands down (see `promptShown`).
            let is_cancelled = summary.status == crate::core::models::MATCH_STATUS_CANCELLED;
            let prompt_settings = get_settings(db_pool).unwrap_or_default();
            // A cancelled lobby never produced a match — asking for a mood is
            // noise, so the prompt only fires for real finishes.
            let mood_prompt = !is_training && !is_cancelled && prompt_settings.mood_prompt_enabled;
            let prompt_shown = mood_prompt
                && prompt_settings.prompt_focus_enabled
                && (!prompt_settings.prompt_only_when_game_running
                    || app_handle
                        .state::<AppState>()
                        .game_running
                        .load(std::sync::atomic::Ordering::Relaxed))
                && crate::commands::prompt_window::show_prompt_window(
                    app_handle,
                    crate::commands::prompt_window::PromptPayload {
                        kind: "mood".to_string(),
                        match_id,
                    },
                    u64::from(prompt_settings.prompt_timeout_secs),
                )
                .is_ok();
            let _ = app_handle.emit(
                "match-finished",
                serde_json::json!({
                    "matchId": match_id,
                    "guid": summary.match_guid,
                    "isTraining": is_training,
                    "winner": summary.winner,
                    "scoreBlue": summary.score_blue,
                    "scoreOrange": summary.score_orange,
                    "status": summary.status,
                    "promptShown": prompt_shown,
                    // The desktop modal follows the same switch and timeout
                    // as the focus window.
                    "moodPrompt": mood_prompt,
                    "promptTimeoutSecs": prompt_settings.prompt_timeout_secs,
                }),
            );
            session.handle_event(RlEvent::MatchDestroyed);
            let final_state = session.live_state();
            let _ = app_handle.emit("live-update", final_state);

            // Sync detected identity to the active profile only when it does not
            // clearly belong to another configured profile. This prevents a match
            // played on the wrong app profile from silently reassigning identities.
            if let (Some(pid), Some(pname)) = (detected_primary_id, detected_player_name) {
                if !pid.is_empty() {
                    let app_dir = app_handle.path().app_data_dir().unwrap_or_default();
                    if let Ok(active_profile) = get_active_profile(&app_dir) {
                        let belongs_to_other_profile = find_profile_by_primary_id(&app_dir, &pid)
                            .ok()
                            .flatten()
                            .map(|profile| profile.id != active_profile.id)
                            .unwrap_or(false);

                        // Only write the detected id back when it already IS
                        // the profile's canonical identity (including the id
                        // persist_match just learned on a fresh profile). A
                        // different platform id — Steam vs Epic for the same
                        // Rocket League account — must never overwrite the
                        // stored primary id or prior match history stops
                        // resolving to the local player.
                        let settings = get_settings(db_pool).unwrap_or_default();
                        let is_canonical =
                            settings.local_primary_id.as_deref() == Some(pid.as_str());

                        if !belongs_to_other_profile && is_canonical {
                            let _ = update_profile_player_identity(
                                &app_dir,
                                &active_profile.id,
                                &pid,
                                &pname,
                            );
                        }
                    }
                }
            }
        }
        Err(e) => {
            tracing::error!(error = %e, "Failed to persist match");
        }
    }
}

/// Persist an in-progress training stint when external evidence says it is
/// over (the game process closed). Free Play never emits MatchEnded, and
/// waiting for the idle sweeper would lose the tail of the session.
async fn finalize_active_training(
    session_manager: &Arc<RwLock<SessionManager>>,
    db_pool: &Arc<DbPool>,
    app_handle: &tauri::AppHandle,
) {
    let mut session = session_manager.write().await;
    if session.check_training_superseded_finalize() {
        let mut tally = SessionTally::default();
        persist_finished_session(&mut session, db_pool, app_handle, &mut tally).await;
    }
}

/// Background task that consumes events from the ingestor and drives the session manager.
/// Emits Tauri `live-update` events when game state changes so the frontend can react in real time.
async fn process_events(
    mut ingestor: IngestorHandle,
    session_manager: Arc<RwLock<SessionManager>>,
    db_pool: Arc<DbPool>,
    app_handle: tauri::AppHandle,
    session_tally: Arc<tokio::sync::Mutex<SessionTally>>,
) {
    info!("Event processing task started");

    // Set once per session when the roster first proves a real match (more
    // than one player). Free Play entries never set it, so a post-match prompt
    // survives a hop into training and only yields when an actual game starts.
    let mut real_match_started = false;

    struct MismatchState {
        alerted: bool,
        last_detected_id: Option<String>,
    }

    let mut mismatch_state = MismatchState {
        alerted: false,
        last_detected_id: None,
    };
    let mut last_live_publish = Instant::now() - StdDuration::from_secs(1);
    let mut last_identity_check = Instant::now() - StdDuration::from_secs(5);

    // Free Play stints end with silence, not with a game event, so the loop
    // multiplexes the event channel with a periodic tick: without the tick a
    // fully quiet training stint would never wake this task to persist itself.
    const IDLE_TICK_SECS: u64 = 5;
    let mut idle_tick = tokio::time::interval(tokio::time::Duration::from_secs(IDLE_TICK_SECS));
    idle_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    // A finished match is persisted after a short grace window (the stream
    // may still deliver its final stats). The window is a deadline in the
    // select below instead of an inline sleep, so live events keep flowing to
    // the dashboard and overlay while it runs.
    const PERSIST_GRACE: StdDuration = StdDuration::from_secs(2);
    let mut persist_deadline: Option<tokio::time::Instant> = None;

    loop {
        let event = tokio::select! {
            event = ingestor.event_rx.recv() => event,
            _ = async {
                match persist_deadline {
                    Some(deadline) => tokio::time::sleep_until(deadline).await,
                    None => std::future::pending::<()>().await,
                }
            } => {
                persist_deadline = None;
                let mut session = session_manager.write().await;
                if session.phase() == &MatchPhase::Finished {
                    let mut tally = session_tally.lock().await;
                    persist_finished_session(&mut session, &db_pool, &app_handle, &mut tally).await;
                }
                continue;
            }
            _ = idle_tick.tick() => {
                let mut session = session_manager.write().await;
                let was_finished = session.phase() == &MatchPhase::Finished;
                if was_finished {
                    continue;
                }
                if session.check_training_idle_finalize() {
                    drop(session);
                    let mut session = session_manager.write().await;
                    if session.phase() == &MatchPhase::Finished {
                        let mut tally = session_tally.lock().await;
                        persist_finished_session(
                            &mut session,
                            &db_pool,
                            &app_handle,
                            &mut tally,
                        )
                        .await;
                    }
                }
                continue;
            }
            else => break,
        };
        let Some(event) = event else {
            break;
        };
        let mut session = session_manager.write().await;
        let was_finished = session.phase() == &MatchPhase::Finished;

        match &event {
            RlEvent::MatchCreated | RlEvent::MatchInitialized => {
                // A match that finished inside the grace window (the player
                // hopped into training or queued the next match in <2s) was
                // never persisted — and reset() below would wipe it forever,
                // losing the match, its summary event and its mood prompt.
                // Persist it first. The persist consumes the session, so the
                // new MatchCreated starts from a clean slate.
                let interrupted = session.phase() == &MatchPhase::Finished;
                persist_deadline = None;
                if interrupted {
                    let mut tally = session_tally.lock().await;
                    persist_finished_session(&mut session, &db_pool, &app_handle, &mut tally).await;
                } else if session.is_training_session()
                    && session.check_training_superseded_finalize()
                {
                    // The player left training and queued straight into a
                    // match: the training stint is over even though Free Play
                    // never emits MatchEnded. Finalize + persist before
                    // reset() erases it.
                    let mut tally = session_tally.lock().await;
                    persist_finished_session(&mut session, &db_pool, &app_handle, &mut tally).await;
                }
                real_match_started = false;
                // NOTE: the tally is deliberately NOT reset per match. It is
                // the running Rocket League session record (OBS overlay +
                // end-of-session summary) and resets when the game closes.
                mismatch_state.alerted = false;
                mismatch_state.last_detected_id = None;
                last_live_publish = Instant::now() - StdDuration::from_secs(1);
                last_identity_check = Instant::now() - StdDuration::from_secs(5);
                obs_text::update_obs_files(0, 0, "");
                // No `match-started` / prompt hide here: a MatchCreated also
                // fires for Free Play. The real signal is the roster reaching
                // two players, handled on UpdateState below.
            }
            _ => {}
        }

        session.handle_event(event.clone());

        {
            let last_touch_team = session.live_state().last_touch_team;
            let overlay = app_handle.state::<AppState>().overlay_server.clone();
            broadcast_to_overlay(&overlay, &event, last_touch_team, &app_handle);
        }

        if let Some(live_event) = map_live_event(&event) {
            let _ = app_handle.emit("live-event", live_event);
        }

        // Only emit live-update for UpdateState events to avoid flickering
        // from high-frequency non-state events (goals, statfeed, etc.)
        if matches!(&event, RlEvent::UpdateState { .. }) {
            // Yield focus when the incoming session proves it is a real match.
            // A Free Play hop leaves the prompt open.
            if !real_match_started && session.is_real_match() {
                real_match_started = true;
                let _ = crate::commands::prompt_window::defer_prompt_window(&app_handle);
                let _ = app_handle.emit(
                    "match-started",
                    serde_json::json!({
                        "timestamp": chrono::Utc::now().to_rfc3339()
                    }),
                );
            }

            // Rocket League can publish up to 120 snapshots per second. The session still
            // processes every packet, but UI/IPC work is capped at 20 FPS to avoid saturating
            // WebView2 and the main thread while the game is under load.
            if last_live_publish.elapsed() >= StdDuration::from_millis(50) {
                last_live_publish = Instant::now();
                let live_data = session.live_state();
                let _ = app_handle.emit("live-update", &live_data);

                let overlay = app_handle.state::<AppState>().overlay_server.clone();
                if let Ok(guard) = overlay.try_lock() {
                    if let Some(ref server) = *guard {
                        server.broadcast_state(&live_data);
                    }
                };
            }

            // Account mismatch detection
            if !mismatch_state.alerted && last_identity_check.elapsed() >= StdDuration::from_secs(2)
            {
                last_identity_check = Instant::now();
                let settings = get_settings(&db_pool).unwrap_or_default();
                let local_identity =
                    resolve_local_player_identity(session.players().values(), &settings);

                if let Some((detected_pid, _detected_team)) = &local_identity {
                    // A detected platform id that belongs to the linked
                    // identity set is the same local player, not a mismatch.
                    let is_mismatch = !settings.is_local_id(detected_pid);

                    if is_mismatch && settings.warn_on_profile_mismatch {
                        let detected_player_name = session
                            .players()
                            .iter()
                            .find(|(id, _)| *id == detected_pid)
                            .map(|(_, player)| player.name.clone())
                            .unwrap_or_default();

                        let app_dir = app_handle.path().app_data_dir().unwrap_or_default();
                        let active_profile = get_active_profile(&app_dir).ok();
                        let mut payload = serde_json::json!({
                            "detected_primary_id": detected_pid,
                            "detected_player_name": detected_player_name,
                            "current_profile_id": active_profile.as_ref().map(|p| p.id.clone()).unwrap_or_default(),
                            "current_profile_name": active_profile.as_ref().map(|p| p.name.clone()).unwrap_or_else(|| settings.player_name.clone()),
                            "auto_switch_enabled": settings.auto_switch_profile_on_exact_match,
                            "matched_profile_is_exact_primary_id": false,
                        });

                        if let Ok(Some(profile)) =
                            find_profile_by_primary_id(&app_dir, detected_pid)
                        {
                            payload["matched_profile_id"] = serde_json::json!(profile.id);
                            payload["matched_profile_name"] = serde_json::json!(profile.name);
                            payload["matched_profile_is_exact_primary_id"] =
                                serde_json::json!(true);
                        } else if let Ok(Some(profile)) =
                            find_matching_profile(&app_dir, detected_pid, &detected_player_name)
                        {
                            payload["matched_profile_id"] = serde_json::json!(profile.id);
                            payload["matched_profile_name"] = serde_json::json!(profile.name);
                        }

                        let _ = app_handle.emit("account-mismatch", payload);
                    }
                    // Once the local identity is known, there is no reason to query SQLite and
                    // profiles again for every subsequent snapshot in this match.
                    mismatch_state.alerted = true;
                    mismatch_state.last_detected_id = Some(detected_pid.clone());
                }
            }
        }

        let is_finished = session.phase() == &MatchPhase::Finished;
        if !was_finished && is_finished {
            persist_deadline = Some(tokio::time::Instant::now() + PERSIST_GRACE);
        }
    }

    info!("Event processing task ended");
}

fn map_live_event(event: &RlEvent) -> Option<serde_json::Value> {
    let (event_type, data) = match event {
        RlEvent::MatchCreated | RlEvent::MatchInitialized => {
            ("MatchCreated", serde_json::json!({}))
        }
        RlEvent::GoalScored { data } => (
            "GoalScored",
            serde_json::json!({
                "scorerName": data.scorer.name,
                "scorerTeam": data.scorer.team_num,
                "assisterName": data.assister.as_ref().map(|assister| assister.name.clone()),
                "goalTime": data.goal_time,
            }),
        ),
        RlEvent::StatfeedEvent { data } => (
            "StatfeedEvent",
            serde_json::json!({
                "eventName": data.event_name,
                "mainTargetName": data.main_target.name,
                "mainTargetTeam": data.main_target.team_num,
                "secondaryTargetName": data
                    .secondary_target
                    .as_ref()
                    .map(|target| target.name.clone()),
            }),
        ),
        RlEvent::MatchEnded { winner_team_num } => (
            "MatchEnded",
            serde_json::json!({ "winnerTeamNum": winner_team_num }),
        ),
        RlEvent::BallHit => ("BallHit", serde_json::json!({})),
        RlEvent::CrossbarHit { data } => (
            "CrossbarHit",
            serde_json::json!({
                "playerName": data.player.name,
                "teamNum": data.player.team_num,
            }),
        ),
        RlEvent::CountdownBegin => ("CountdownBegin", serde_json::json!({})),
        RlEvent::MatchPaused => ("MatchPaused", serde_json::json!({})),
        RlEvent::MatchUnpaused => ("MatchUnpaused", serde_json::json!({})),
        RlEvent::GoalReplayStart => ("GoalReplayStart", serde_json::json!({})),
        RlEvent::GoalReplayEnd => ("GoalReplayEnd", serde_json::json!({})),
        RlEvent::ClockUpdatedSeconds { time } => {
            ("ClockUpdatedSeconds", serde_json::json!({ "time": time }))
        }
        RlEvent::RoundStarted => ("RoundStarted", serde_json::json!({})),
        _ => return None,
    };

    Some(serde_json::json!({
        "id": uuid::Uuid::new_v4().to_string(),
        "type": event_type,
        "timestamp": chrono::Utc::now().timestamp(),
        "data": data
    }))
}

/// Advances the active series (and the linked bracket match) when a live
/// match ends. Only a match with a definite winner counts, and each game is
/// processed once (guarded by the last processed winner).
async fn auto_advance_series(app_handle: tauri::AppHandle, winner_team_num: Option<i32>) {
    use crate::core::broadcast::{store as broadcast_store, tournament};

    let Some(winner_team_num) = winner_team_num else {
        return;
    };
    let state = app_handle.state::<AppState>();
    let pool = state.db_pool.clone();
    let hub = state.broadcast_hub.clone();

    // Debounce: MatchEnded can be emitted twice for the same game in some
    // streams; only one auto-advance may land within a short window.
    {
        use std::sync::atomic::Ordering;
        static LAST: std::sync::atomic::AtomicI64 = std::sync::atomic::AtomicI64::new(0);
        let now = chrono::Utc::now().timestamp_millis();
        let previous = LAST.load(Ordering::SeqCst);
        if now - previous < 5_000 {
            return;
        }
        LAST.store(now, Ordering::SeqCst);
    }

    let pool_task = pool.clone();
    let series = tauri::async_runtime::spawn_blocking(move || {
        broadcast_store::get_active_series(&pool_task)
    })
    .await
    .ok()
    .and_then(Result::ok)
    .flatten();
    let Some(series) = series.filter(|series| series.status == "live") else {
        return;
    };

    let winner_team_id = if winner_team_num == 0 {
        series.team_a_id.clone()
    } else if winner_team_num == 1 {
        series.team_b_id.clone()
    } else {
        None
    };
    let score_a = series.score_a + i64::from(winner_team_num == 0);
    let score_b = series.score_b + i64::from(winner_team_num == 1);

    let pool_task = pool.clone();
    let series_id = series.id.clone();
    let winner_for_task = winner_team_id.clone();
    let updated = tauri::async_runtime::spawn_blocking(move || {
        broadcast_store::record_series_game(
            &pool_task,
            &series_id,
            winner_for_task.as_deref(),
            i64::from(winner_team_num == 0),
            i64::from(winner_team_num == 1),
            None,
            0,
            None,
        )?;
        broadcast_store::update_series_score(&pool_task, &series_id, score_a, score_b)
    })
    .await
    .ok()
    .and_then(Result::ok);

    let Some(updated) = updated else {
        return;
    };
    info!(
        series = %updated.id,
        score_a = updated.score_a,
        score_b = updated.score_b,
        "Live match advanced the active series"
    );
    if updated.status == "finished" {
        let label = if updated.name.is_empty() {
            "Serie".to_string()
        } else {
            updated.name.clone()
        };
        crate::core::broadcast::discord::notify(
            &pool,
            &format!(
                "🏆 **{label} finalizada** · {score_a}–{score_b}",
                score_a = updated.score_a,
                score_b = updated.score_b
            ),
        );
    }

    // Linked bracket match: report the series result and advance the tree.
    if updated.status == "finished" {
        let pool_task = pool.clone();
        let series_id = updated.id.clone();
        let report = tauri::async_runtime::spawn_blocking(move || -> Option<serde_json::Value> {
            let connection = pool_task.get().ok()?;
            let match_id: Option<String> = connection
                .query_row(
                    "SELECT id FROM tournament_matches WHERE series_id = ?1",
                    rusqlite::params![series_id],
                    |row| row.get(0),
                )
                .ok();
            let match_id = match_id?;
            tournament::report_tournament_match(
                &pool_task,
                &match_id,
                updated.score_a,
                updated.score_b,
                None,
            )
            .ok()?;
            tournament::tournament_snapshot(&pool_task, None).ok()
        })
        .await
        .ok()
        .flatten();
        if let Some(snapshot) = report {
            hub.publish_typed("tournament", Some(snapshot));
        }
    }

    let pool_task = pool.clone();
    let snapshot = tauri::async_runtime::spawn_blocking(move || {
        broadcast_store::series_snapshot(&pool_task, Some(&updated.id))
    })
    .await
    .ok()
    .and_then(Result::ok);
    if let Some(snapshot) = snapshot {
        hub.publish_typed("series", Some(snapshot));
    }
}

fn broadcast_to_overlay(
    overlay: &std::sync::Arc<tokio::sync::Mutex<Option<OverlayServer>>>,
    event: &RlEvent,
    last_touch_team: Option<i32>,
    app_handle: &tauri::AppHandle,
) {
    if let Ok(guard) = overlay.try_lock() {
        if let Some(ref server) = *guard {
            match event {
                RlEvent::GoalScored { data } => {
                    server.broadcast_goal(&data.scorer.name, data.scorer.team_num);
                }
                RlEvent::StatfeedEvent { data } => {
                    server.broadcast_statfeed(
                        &data.event_name,
                        &data.main_target.name,
                        data.main_target.team_num,
                        data.secondary_target.as_ref().map(|t| t.name.as_str()),
                        data.secondary_target.as_ref().map(|t| t.team_num),
                    );
                }
                RlEvent::BallHit => {
                    server.broadcast_ball_hit(last_touch_team.unwrap_or(-1));
                }
                RlEvent::CrossbarHit { data } => {
                    server.broadcast_crossbar(&data.player.name, data.player.team_num);
                }
                RlEvent::ClockUpdatedSeconds { time } => {
                    server.broadcast_clock(*time);
                }
                RlEvent::MatchCreated | RlEvent::MatchInitialized => {
                    server.broadcast_match_started();
                }
                RlEvent::MatchEnded { winner_team_num } => {
                    server.broadcast_match_ended(*winner_team_num);
                    // Bridge: a finished live match advances the active series
                    // and, when the series is linked to a tournament bracket
                    // match, reports the result there too.
                    let app_handle = app_handle.clone();
                    let winner = *winner_team_num;
                    tauri::async_runtime::spawn(async move {
                        auto_advance_series(app_handle, winner).await;
                    });
                }
                RlEvent::CountdownBegin => {
                    server.broadcast_countdown_begin();
                }
                RlEvent::GoalReplayStart => {
                    server.broadcast_replay_start();
                }
                RlEvent::GoalReplayEnd => {
                    server.broadcast_replay_end();
                }
                RlEvent::MatchPaused => {
                    server.broadcast_match_paused();
                }
                RlEvent::MatchUnpaused => {
                    server.broadcast_match_unpaused();
                }
                _ => {}
            }
        }
    }
}

/// Fills missing per-player MMR for a just-persisted match, in the background.
///
/// The frontend usually captures the live MMR snapshot during the match, but a
/// slow provider or a hidden window can miss it. This runs the same provider
/// chain after persistence and only writes `NULL` values.
fn spawn_match_mmr_enrichment(
    app_handle: &tauri::AppHandle,
    match_id: i64,
    players: Vec<crate::core::models::LivePlayer>,
    playlist: Option<String>,
) {
    let state = app_handle.state::<AppState>();
    let db_pool = Arc::clone(&state.db_pool);
    let scraper = state.rlstats_scraper.clone();
    let app = app_handle.clone();

    tauri::async_runtime::spawn(async move {
        let Ok(settings) = get_settings(&db_pool) else {
            return;
        };
        let snapshot = crate::core::mmr::resolve_lobby_mmr(
            Arc::clone(&db_pool),
            settings.rapidapi_key.clone(),
            settings.rapidapi_enabled,
            settings.tracker_api_key.clone(),
            settings.parsebot_api_key.clone(),
            settings.parsebot_scraper_id.clone(),
            settings.parsebot_endpoint.clone(),
            settings.parsebot_enabled,
            settings.local_identity_ids(),
            true,
            playlist,
            settings.mmr_scraper_enabled.then_some(scraper).flatten(),
            players,
        )
        .await;

        let Ok(snapshot) = snapshot else {
            return;
        };
        let mmr_by_primary_id: std::collections::HashMap<String, Option<i32>> = snapshot
            .players
            .iter()
            // Estimates are not real values; never persist them as such.
            .filter(|player| !player.estimated)
            .map(|player| (player.primary_id.clone(), player.mmr))
            .collect();

        match crate::core::storage::update_match_players_mmr(&db_pool, match_id, &mmr_by_primary_id)
        {
            Ok(updated) if updated > 0 => {
                info!(match_id, updated, "Post-match MMR enrichment filled values");
                let _ = app.emit(
                    "match-mmr-enriched",
                    serde_json::json!({ "matchId": match_id }),
                );
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(error = %error, match_id, "Post-match MMR enrichment failed");
            }
        }
    });
}

/// Background refresh of the user's own Tracker Network profile.
///
/// Deliberately conservative with the network:
/// - It only runs while Rocket League is actually running. Refreshing a profile
///   every few minutes around the clock (even with the game closed) sent
///   hundreds of automated requests per day from the user's residential IP,
///   which is what anti-bot systems score as abuse and then punish with
///   challenges on every site behind the same IP.
/// - It never touches rlstats.net: that host is already reached through the
///   embedded WebView2 scraper (`core/mmr/webview.rs`), which behaves like a
///   real browser. Plain HTTP requests to it were both useless (Cloudflare
///   rejects them) and the main source of the automated-looking traffic.
/// - Consecutive failures back off exponentially (with jitter) instead of
///   hammering the API on a fixed cadence.
async fn tracker_refresh_loop(
    db_pool: Arc<DbPool>,
    app_handle: tauri::AppHandle,
    game_running_flag: Arc<std::sync::atomic::AtomicBool>,
) {
    tokio::time::sleep(tokio::time::Duration::from_secs(10)).await;

    let mut failure_streak: u32 = 0;

    loop {
        let settings = match get_settings(&db_pool) {
            Ok(s) => s,
            Err(e) => {
                tracing::error!(error = %e, "Failed to read settings for tracker refresh");
                tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                continue;
            }
        };

        if !settings.tracker_auto_refresh {
            tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
            continue;
        }

        // Do not generate traffic unless the user is actually playing.
        let game_running = game_running_flag.load(std::sync::atomic::Ordering::Relaxed);
        if !game_running {
            failure_streak = 0;
            tokio::time::sleep(tokio::time::Duration::from_secs(30)).await;
            continue;
        }

        let (platform, username) = match (
            settings.tracker_platform.clone(),
            settings.tracker_username.clone(),
        ) {
            (Some(p), Some(u)) => (p, u),
            _ => {
                tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                continue;
            }
        };

        let Some(api_key) = settings.tracker_api_key.clone() else {
            // Without a Tracker API key there is nothing safe to refresh: the
            // RLStats fallback used to run here and is intentionally gone.
            tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
            continue;
        };

        let base_interval_secs = (settings.tracker_refresh_interval_min.max(1) as u64) * 60;

        let fetch_result = match TrackerClient::new(Some(api_key)) {
            Ok(client) => client.fetch_profile(&platform, &username).await,
            Err(e) => {
                tracing::error!(error = %e, "Failed to create TrackerClient for auto-refresh");
                tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                continue;
            }
        };

        let mut sleep_secs = base_interval_secs + pseudo_random_below(base_interval_secs / 10);
        match fetch_result {
            Ok(profile) => {
                failure_streak = 0;
                if let Ok(profile_json) = serde_json::to_string(&profile) {
                    if let Err(e) = crate::core::storage::upsert_tracker_cache(
                        &db_pool,
                        &platform,
                        &username,
                        &profile_json,
                    ) {
                        tracing::error!(error = %e, "Failed to cache tracker profile");
                    } else {
                        let _ = app_handle.emit("tracker-profile-updated", &profile);
                    }
                }
            }
            Err(error) => {
                failure_streak = failure_streak.saturating_add(1);
                tracing::warn!(
                    error = %error,
                    failure_streak,
                    "Auto-refresh tracker profile failed"
                );

                if failure_streak >= TRACKER_REFRESH_MAX_FAILURES {
                    tracing::warn!(
                        failure_streak,
                        "Pausing tracker auto-refresh until the next game launch"
                    );
                    // Wait for the game to close (and then for a new launch)
                    // before trying again, so a persistent error cannot turn
                    // into an endless retry loop.
                    loop {
                        tokio::time::sleep(tokio::time::Duration::from_secs(60)).await;
                        let running = game_running_flag.load(std::sync::atomic::Ordering::Relaxed);
                        if !running {
                            break;
                        }
                    }
                    failure_streak = 0;
                    continue;
                }

                // Exponential backoff, capped, with up to +20% jitter so the
                // retries never look like a metronome.
                let backoff = base_interval_secs
                    .saturating_mul(1u64 << failure_streak.min(4))
                    .min(60 * 60);
                let jitter = backoff / 5;
                sleep_secs = backoff + pseudo_random_below(jitter);
            }
        }

        tokio::time::sleep(tokio::time::Duration::from_secs(sleep_secs)).await;
    }
}

/// Small non-cryptographic jitter source. `rand` is not a dependency and this
/// only needs to break up perfectly periodic retry timing, not be secure.
fn pseudo_random_below(bound: u64) -> u64 {
    if bound == 0 {
        return 0;
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.subsec_nanos() as u64)
        .unwrap_or(0);
    nanos % bound
}

/// Internal helper to create the overlay window without going through the command system.
/// Used during startup restoration.
async fn create_overlay_window_inner(
    app: &tauri::AppHandle,
    settings: &crate::core::settings::AppSettings,
) -> Result<(), String> {
    let url = WebviewUrl::App("index.html".into());

    #[cfg(target_os = "windows")]
    let builder = WebviewWindowBuilder::new(app, "overlay", url)
        .title("RL Overlay")
        .inner_size(
            settings.overlay_width as f64,
            settings.overlay_height as f64,
        )
        .position(
            settings.overlay_position_x as f64,
            settings.overlay_position_y as f64,
        )
        .transparent(true)
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .shadow(false)
        .visible_on_all_workspaces(true);

    #[cfg(not(target_os = "windows"))]
    let builder = WebviewWindowBuilder::new(app, "overlay", url)
        .title("RL Overlay")
        .inner_size(
            settings.overlay_width as f64,
            settings.overlay_height as f64,
        )
        .position(
            settings.overlay_position_x as f64,
            settings.overlay_position_y as f64,
        )
        .decorations(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .minimizable(false)
        .maximizable(false)
        .shadow(false)
        .visible_on_all_workspaces(true);

    let win = builder
        .build()
        .map_err(|e| format!("Failed to create overlay window: {}", e))?;

    win.set_ignore_cursor_events(settings.overlay_clickthrough)
        .map_err(|e| e.to_string())?;

    let _ = win.emit(
        "overlay-settings-updated",
        serde_json::json!({
            "showScore": settings.overlay_show_score,
            "showPlayers": settings.overlay_show_players,
            "showStats": settings.overlay_show_stats,
            "showTimer": settings.overlay_show_timer,
            "fontScale": settings.overlay_font_scale,
            "opacity": settings.overlay_opacity,
            "playerScope": settings.overlay_player_scope,
            "showNames": settings.overlay_show_names,
            "showPlayerScore": settings.overlay_show_player_score,
            "showBoost": settings.overlay_show_boost,
            "showMmr": settings.overlay_show_mmr,
            "showSpeed": settings.overlay_show_speed,
        }),
    );
    let _ = win.emit("overlay-opacity-changed", settings.overlay_opacity);
    let _ = win.emit(
        "overlay-clickthrough-changed",
        settings.overlay_clickthrough,
    );

    // Re-assert TOPMOST without stealing focus (see overlay_window.rs).
    let _ = win.show();
    let _ = win.set_always_on_top(true);

    Ok(())
}
