//! Background Tracker Network / RLStats profile refresh.

use super::*;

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
pub(crate) async fn tracker_refresh_loop(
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
pub(crate) fn pseudo_random_below(bound: u64) -> u64 {
    if bound == 0 {
        return 0;
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.subsec_nanos() as u64)
        .unwrap_or(0);
    nanos % bound
}
