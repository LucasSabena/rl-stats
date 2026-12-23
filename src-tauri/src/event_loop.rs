//! Live event loop: consumes Stats API events, drives the session, persists
//! finished matches and fans updates out to the UI, overlays and series.

use super::*;

/// Win/loss counters for the current session. Bundled so the persist helper
/// and the event loop share one mutable record.
#[derive(Default, Clone)]
pub struct SessionTally {
    pub(crate) wins: i32,
    pub(crate) losses: i32,
    pub(crate) streak: i32,
    pub(crate) last_was_win: Option<bool>,
    pub(crate) matches: i32,
    pub(crate) goals_for: i32,
    pub(crate) goals_against: i32,
    pub(crate) duration_seconds: i64,
    pub(crate) started_at: Option<chrono::DateTime<chrono::Utc>>,
    /// Match starts per local hour of day, for the end-of-session summary's
    /// "best hour" line.
    pub(crate) hours: [u32; 24],
}

impl SessionTally {
    /// Fold one persisted non-training match into the running session tally.
    pub(crate) fn add_match(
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

    /// Count one decided match and extend or restart the streak.
    pub(crate) fn record_result(&mut self, is_win: bool) {
        if is_win {
            self.wins += 1;
        } else {
            self.losses += 1;
        }
        let step = if is_win { 1 } else { -1 };
        self.streak = if self.last_was_win == Some(is_win) {
            self.streak + step
        } else {
            step
        };
        self.last_was_win = Some(is_win);
    }

    /// Local hour with the most matches in this session, if any.
    pub(crate) fn best_hour(&self) -> Option<u32> {
        self.hours
            .iter()
            .enumerate()
            .max_by_key(|(_, count)| **count)
            .filter(|(_, count)| **count > 0)
            .map(|(hour, _)| hour as u32)
    }

    pub(crate) fn reset(&mut self) {
        *self = Self::default();
    }
}

/// Persist a finished session: write the match, update the tally, emit
/// `match-summary`/`match-finished` (showing the focus prompt when enabled)
/// and sync the detected identity. Shared by the normal delayed path and the
/// interrupted path (a new match arriving before the grace window elapsed).
pub(crate) async fn persist_finished_session(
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

            let is_cancelled = summary.status == crate::core::models::MATCH_STATUS_CANCELLED;
            if !is_training && !is_cancelled {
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
                // `local_team_num` is the same resolution history uses. When
                // the player could not be identified (spectating, a new
                // account) the result is unknown: it used to be counted as a
                // loss in the session record and on the OBS counters.
                if let Some(is_win) = summary.local_team_num.map(|team| team == winner) {
                    tally.record_result(is_win);
                    obs_text::update_obs_files_win(is_win, tally.wins, tally.losses, tally.streak);
                }
            }

            // Overlays keep the session widget fresh after every persisted
            // match (the engine refetches `/api/v2/session`).
            {
                let hub = app_handle.state::<AppState>().broadcast_hub.clone();
                hub.publish_typed("session_changed", None);
            }

            let _ = app_handle.emit("match-summary", &summary);
            // Post-match mood question: a card over the game, answered there
            // or ignored. Unrated matches also wait in the desktop app (see
            // `MoodInbox`), so an ignored or missed card never loses one.
            let prompt_settings = get_settings(db_pool).unwrap_or_default();
            // A cancelled lobby never produced a match — asking for a mood is
            // noise, so the prompt only fires for real finishes.
            let mood_prompt = !is_training && !is_cancelled && prompt_settings.mood_prompt_enabled;
            let local_scores = summary.local_team_num.map(|team| {
                if team == 0 {
                    (summary.score_blue, summary.score_orange)
                } else {
                    (summary.score_orange, summary.score_blue)
                }
            });
            let result = match (summary.winner, summary.local_team_num) {
                _ if is_cancelled => None,
                (Some(winner), Some(team)) if winner == team => Some("win"),
                (Some(_), Some(_)) => Some("loss"),
                (None, Some(_)) => Some("draw"),
                _ => None,
            };
            let prompt_shown = mood_prompt
                && (prompt_settings.prompt_in_game || prompt_settings.prompt_focus_enabled)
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
                        take_focus: prompt_settings.prompt_focus_enabled,
                        result: result.map(str::to_string),
                        score_for: local_scores.map(|(own, _)| own),
                        score_against: local_scores.map(|(_, rival)| rival),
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
                    "result": result,
                    "scoreFor": local_scores.map(|(own, _)| own),
                    "scoreAgainst": local_scores.map(|(_, rival)| rival),
                    "promptShown": prompt_shown,
                    "moodPrompt": mood_prompt,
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
                            // Written through its own connection: without this
                            // the next save would put the old values back.
                            db_pool.invalidate_settings_cache();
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
pub(crate) async fn finalize_active_training(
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
pub(crate) async fn process_events(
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

        // Read before the session handles the event: closing a replay resets it.
        let already_happened = match &event {
            RlEvent::GoalScored { .. } | RlEvent::BallHit { .. } | RlEvent::CrossbarHit { .. } => {
                session.is_replaying()
            }
            RlEvent::StatfeedEvent { .. } | RlEvent::MatchEnded { .. } => session.is_saved_replay(),
            _ => false,
        };
        session.handle_event(event.clone());

        // A replay repeats the events of the match: announcing them would show
        // the goal twice, and its ending would advance the active series.
        if !already_happened {
            let last_touch_team = session.live_state().last_touch_team;
            let overlay = app_handle.state::<AppState>().overlay_server.clone();
            broadcast_to_overlay(&overlay, &event, last_touch_team, &app_handle);

            if let Some(live_event) = map_live_event(&event) {
                let _ = app_handle.emit("live-event", live_event);
            }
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

            // Account mismatch detection. Who plays in a replay says nothing
            // about who is signed in.
            if !mismatch_state.alerted
                && !session.is_saved_replay()
                && last_identity_check.elapsed() >= StdDuration::from_secs(2)
            {
                last_identity_check = Instant::now();
                let settings = get_settings(&db_pool).unwrap_or_default();
                let local_identity = resolve_local_player_identity(
                    session.players().values(),
                    &settings,
                    signed_in_steam_id().as_deref(),
                );

                if let Some((detected_pid, _detected_team)) = &local_identity {
                    let app_dir = app_handle.path().app_data_dir().unwrap_or_default();
                    // A detected platform id that belongs to the linked
                    // identity set is the same local player, not a mismatch.
                    let is_other_account = !settings.is_local_id(detected_pid);
                    let owner = is_other_account
                        .then(|| find_profile_by_primary_id(&app_dir, detected_pid))
                        .and_then(|found| found.ok().flatten());
                    if owner.is_some() {
                        session.mark_account_taken();
                    }
                    // A profile without an account is about to learn this one:
                    // nothing to ask unless it is somebody else's.
                    let is_mismatch = is_other_account
                        && (owner.is_some() || !settings.local_identity_ids().is_empty());

                    if is_mismatch && settings.warn_on_profile_mismatch {
                        let detected_player_name = session
                            .players()
                            .iter()
                            .find(|(id, _)| *id == detected_pid)
                            .map(|(_, player)| player.name.clone())
                            .unwrap_or_default();

                        let active_profile = get_active_profile(&app_dir).ok();
                        let mut payload = serde_json::json!({
                            "detected_primary_id": detected_pid,
                            "detected_player_name": detected_player_name,
                            "current_profile_id": active_profile.as_ref().map(|p| p.id.clone()).unwrap_or_default(),
                            "current_profile_name": active_profile.as_ref().map(|p| p.name.clone()).unwrap_or_else(|| settings.player_name.clone()),
                            "auto_switch_enabled": settings.auto_switch_profile_on_exact_match,
                            "matched_profile_is_exact_primary_id": false,
                        });

                        if let Some(profile) = owner {
                            payload["matched_profile_id"] = serde_json::json!(profile.id);
                            payload["matched_profile_name"] = serde_json::json!(profile.name);
                            payload["matched_profile_is_exact_primary_id"] =
                                serde_json::json!(true);
                        } else if let Ok(Some(profile)) =
                            find_matching_profile(&app_dir, detected_pid, &detected_player_name)
                        {
                            // The same name is not a reason to offer the
                            // profile that is already open.
                            if active_profile.as_ref().map(|p| &p.id) != Some(&profile.id) {
                                payload["matched_profile_id"] = serde_json::json!(profile.id);
                                payload["matched_profile_name"] = serde_json::json!(profile.name);
                            }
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

pub(crate) fn map_live_event(event: &RlEvent) -> Option<serde_json::Value> {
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
                "goalSpeed": data.ball_speed,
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
        RlEvent::MatchEnded {
            winner_team_num, ..
        } => (
            "MatchEnded",
            serde_json::json!({ "winnerTeamNum": winner_team_num }),
        ),
        RlEvent::BallHit { .. } => ("BallHit", serde_json::json!({})),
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
pub(crate) async fn auto_advance_series(
    app_handle: tauri::AppHandle,
    winner_team_num: Option<i32>,
) {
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

pub(crate) fn broadcast_to_overlay(
    overlay: &std::sync::Arc<tokio::sync::Mutex<Option<OverlayServer>>>,
    event: &RlEvent,
    last_touch_team: Option<i32>,
    app_handle: &tauri::AppHandle,
) {
    // Bridge: a finished live match advances the active series and, when the
    // series is linked to a tournament bracket match, reports the result there
    // too. It only depends on the database, so it must run even when the
    // overlay server is off.
    if let RlEvent::MatchEnded {
        winner_team_num, ..
    } = event
    {
        let app_handle = app_handle.clone();
        let winner = *winner_team_num;
        tauri::async_runtime::spawn(async move {
            auto_advance_series(app_handle, winner).await;
        });
    }

    if let Ok(guard) = overlay.try_lock() {
        if let Some(ref server) = *guard {
            match event {
                RlEvent::GoalScored { data } => {
                    server.broadcast_goal(&data.scorer.name, data.scorer.team_num, data.ball_speed);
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
                RlEvent::BallHit { .. } => {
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
                RlEvent::MatchEnded {
                    winner_team_num, ..
                } => {
                    server.broadcast_match_ended(*winner_team_num);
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
pub(crate) fn spawn_match_mmr_enrichment(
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

#[cfg(test)]
mod tally_tests {
    use super::SessionTally;

    #[test]
    fn streak_grows_and_restarts_on_a_result_change() {
        let mut tally = SessionTally::default();
        for won in [true, true, false, false, false, true] {
            tally.record_result(won);
        }
        assert_eq!((tally.wins, tally.losses, tally.streak), (3, 3, 1));

        tally.record_result(true);
        assert_eq!(tally.streak, 2);
        tally.record_result(false);
        assert_eq!(tally.streak, -1);
    }
}
