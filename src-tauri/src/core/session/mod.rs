use crate::core::mmr::playlists::{match_type_from_playlist_id, playlist_id_to_match_label};
use crate::core::mmr::{playlist_label_to_key, update_local_mmr_estimate};
use crate::core::models::{
    LiveMatchState, LivePlayer, Player, PlayerStats, RlEvent, SessionSummary,
};
use crate::core::settings::{get_settings, set_settings, signed_in_steam_id, AppSettings};
use crate::core::storage::{
    compute_head_to_head_conn, finish_match_conn, get_conn, get_or_create_player_conn,
    insert_match_conn, insert_match_event_conn, insert_match_player_conn, insert_session_conn,
    rebuild_daily_rollups_for_identity, upsert_daily_rollup_conn, DbPool, FinishMatchUpdate,
    MatchMmrSnapshot, MatchPlayerRow,
};
use crate::error::AppResult;
use chrono::{DateTime, Local, Utc};
use std::collections::HashMap;
use telemetry::{Measured, TelemetryTracker};
use tracing::{debug, info, warn};

pub(crate) mod telemetry;

/// State machine for match lifecycle tracking.
#[derive(Clone, Debug, PartialEq)]
pub enum MatchPhase {
    Waiting,
    Active,
    Finished,
}

/// Manages the current match session in memory.
pub struct SessionManager {
    phase: MatchPhase,
    match_id: Option<i64>,
    match_guid: Option<String>,
    start_time: Option<chrono::DateTime<chrono::Utc>>,
    arena: Option<String>,
    is_online: bool,
    is_overtime: bool,
    time_remaining: i32,
    score_blue: i32,
    score_orange: i32,
    players: HashMap<String, LivePlayer>,
    account_taken: bool,
    events: Vec<(String, String, chrono::DateTime<chrono::Utc>, Option<i32>)>, // (event_type, json, occurred_at, game clock)
    ball_speed: f64,
    /// Numeric playlist id reported by the Stats API for the current match.
    /// `None` for streams that do not emit it.
    playlist_id: Option<i32>,
    winner_team_num: Option<i32>,
    /// The game called the match off (somebody never joined or left early).
    no_contest: bool,
    /// A replay is on screen: the one after a goal, or a saved one.
    in_replay: bool,
    /// The game announced a saved replay (Match History) instead of a match.
    replay_loaded: bool,
    /// At least one snapshot was being played and not replayed.
    seen_live_play: bool,
    /// The match on screen is on record. The game keeps reporting it until the
    /// podium closes, which must not be taken for another match.
    saved: bool,
    /// Scorer, team and clock of the goal this round ended with. The clock
    /// stops with a goal, so the same three again are the same goal.
    last_goal: Option<(String, i32, i32)>,
    telemetry: TelemetryTracker,
    /// Highest number of distinct players any UpdateState snapshot reported.
    /// Sticky: once the roster grew it never drops back, so a teammate leaving
    /// mid-match cannot turn a real match into a solo session.
    max_player_count: usize,
    /// Sticky proof that the session ever showed players on two different
    /// teams. Solo Free Play and Free Play with a party (everybody on one
    /// team) never do; a real match does on its first full snapshot.
    had_opposing_teams: bool,
    last_touch_team: Option<i32>,
    /// Team names/colors from the API for the focused/scorebug overlays.
    teams: Vec<crate::core::models::TeamInfo>,
    /// Player currently observed by the spectator camera.
    target: Option<crate::core::models::LiveTarget>,
    mmr_snapshot: Option<MatchMmrSnapshot>,
    // Kickoff goal tracking
    kickoff_threshold_seconds: i32,
    /// Game clock reading when the current round started.
    ///
    /// `None` until a round-start marker is seen. This used to default to `0`,
    /// which made the non-overtime window `time_remaining >= 0 - threshold`,
    /// i.e. always true — so every goal in the match was recorded as a kickoff
    /// goal. Real streams frequently carry no `RoundStarted` at all, so the
    /// default was the common case rather than an edge case.
    round_start_game_time: Option<i32>,
    round_start_wall_time: Option<chrono::DateTime<chrono::Utc>>,
    kickoff_goals_by_player: HashMap<String, i32>,
    /// Timestamp of the last event processed while the session was live.
    /// Free Play never emits `MatchEnded` when the player leaves, so this is
    /// the only signal that the training stint is over.
    last_activity: Option<chrono::DateTime<chrono::Utc>>,
    /// Set when the session was finalized by the idle-training sweeper rather
    /// than by a game event; the true end of the stint is `last_activity`,
    /// not the moment the sweeper ran.
    idle_finalized: bool,
}

/// How long a training (solo) session may go without events before the
/// sweeper considers it finished.
///
/// Free Play emits events while the player is actually playing, but some
/// streams go quiet for long stretches (menus inside the mode, settings,
/// walking away). The sweeper is only a fallback: a new match or the game
/// process closing finalize the stint immediately. Three minutes keeps a
/// quiet training session in one piece instead of chopping it into
/// zero-duration slivers.
pub const TRAINING_IDLE_FINALIZE_SECS: i64 = 180;

/// Clock reading (seconds) of a fresh regulation round. Used to tell a real
/// opening kickoff from a mid-match snapshot when the app connects late.
pub const REGULATION_CLOCK_SECONDS: i32 = 300;

impl SessionManager {
    pub fn new(kickoff_threshold_seconds: i32) -> Self {
        Self {
            phase: MatchPhase::Waiting,
            match_id: None,
            match_guid: None,
            start_time: None,
            arena: None,
            is_online: false,
            is_overtime: false,
            time_remaining: 0,
            score_blue: 0,
            score_orange: 0,
            players: HashMap::new(),
            account_taken: false,
            events: Vec::new(),
            ball_speed: 0.0,
            playlist_id: None,
            winner_team_num: None,
            no_contest: false,
            in_replay: false,
            replay_loaded: false,
            seen_live_play: false,
            saved: false,
            last_goal: None,
            telemetry: TelemetryTracker::default(),
            max_player_count: 0,
            had_opposing_teams: false,
            last_touch_team: None,
            teams: Vec::new(),
            target: None,
            mmr_snapshot: None,
            kickoff_threshold_seconds,
            round_start_game_time: None,
            round_start_wall_time: None,
            kickoff_goals_by_player: HashMap::new(),
            last_activity: None,
            idle_finalized: false,
        }
    }

    pub fn phase(&self) -> &MatchPhase {
        &self.phase
    }

    /// When the current session started, if it has started.
    pub fn started_at(&self) -> Option<chrono::DateTime<chrono::Utc>> {
        self.start_time
    }

    /// Keeps this match from giving the profile its identity: the account
    /// playing it already belongs to another profile.
    pub fn mark_account_taken(&mut self) {
        self.account_taken = true;
    }

    pub fn players(&self) -> &HashMap<String, LivePlayer> {
        &self.players
    }

    /// Store the MMR snapshot so it can be persisted with the finished match.
    pub fn set_mmr_snapshot(&mut self, snapshot: MatchMmrSnapshot) {
        self.mmr_snapshot = Some(snapshot);
    }

    /// Update the kickoff-goal window live when the setting changes.
    ///
    /// The threshold used to be read once at startup, so changing it in
    /// Settings had no effect until the app restarted.
    pub fn set_kickoff_threshold_seconds(&mut self, threshold: i32) {
        self.kickoff_threshold_seconds = threshold.max(1);
    }

    /// Whether the session holds no evidence of a real match.
    ///
    /// A solo session is training no matter what the scoreboard says: one
    /// player cannot play a real match, and Free Play / custom training can
    /// still move the goal counter. With several players the session is
    /// training when it never showed opposing teams and nothing hit the
    /// scoreboard (Free Play with a party, or a one-sided practice). Any of
    /// these proves a real match instead:
    /// - a player on the opposing team in any snapshot (sticky, so a teammate
    ///   leaving mid-match can never flip it back);
    /// - a winner reported by `MatchEnded`;
    /// - any score at all, which shows the other side exists even if the
    ///   roster snapshot only ever listed one team.
    fn is_training_by_content(&self) -> bool {
        // An end reported by MatchEnded is proof of a real match: Free Play
        // never ends. This is checked first so it also covers the degenerate
        // case where no roster snapshot ever arrived.
        if self.winner_team_num.is_some() || self.no_contest {
            return false;
        }
        // A server-side match carries a real match_guid (`is_online`): it can
        // never be Free Play. A party lobby destroyed before kickoff used to
        // fall through to the party-training rule below and was discarded as
        // a "training" stint instead of being kept as a cancelled match.
        // (PlaylistId is not a safe discriminator here: Free Play reports
        // playlist ids too, so it cannot separate Free Play from a cancelled
        // queue lobby.)
        if self.is_online {
            return false;
        }
        if self.max_player_count <= 1 {
            return true;
        }
        !self.had_opposing_teams && self.score_blue == 0 && self.score_orange == 0
    }

    /// Whether this is a saved replay being watched, not a match being
    /// played. A replay reports the same events as the match it shows, so
    /// saving it would count the match again, on the day it was watched.
    pub fn is_saved_replay(&self) -> bool {
        self.replay_loaded || (self.in_replay && !self.seen_live_play)
    }

    /// Whether the session shows something that is on record already, or must
    /// never be.
    fn has_nothing_to_record(&self) -> bool {
        self.saved || self.is_saved_replay()
    }

    /// Whether what is on screen already happened (goal replay included).
    pub fn is_replaying(&self) -> bool {
        self.in_replay || self.replay_loaded
    }

    /// Map the player of an event onto a key that exists in `self.players`.
    ///
    /// Kickoff goals and ball hits are stored per player and read back by the
    /// session's player key at persist time. The scorer id comes from a
    /// different parser path (`PrimaryId`/`Id`) than the player map key
    /// (`PrimaryId`/`id`, falling back to the object index or the name), so an
    /// exact match is not guaranteed — and a mismatch means the count is
    /// written under a key nobody ever reads, leaving kickoff goals at zero.
    fn resolve_player_key(&self, target: &crate::core::models::StatfeedTarget) -> Option<String> {
        if !target.id.is_empty() {
            if self.players.contains_key(&target.id) {
                return Some(target.id.clone());
            }
            if let Some(key) = self
                .players
                .keys()
                .find(|k| k.eq_ignore_ascii_case(&target.id))
            {
                return Some(key.clone());
            }
        }

        // Real events carry no id, only the index the player has in this match.
        if target.shortcut > 0 {
            if let Some((key, _)) = self
                .players
                .iter()
                .find(|(_, p)| p.shortcut == target.shortcut && p.name == target.name)
            {
                return Some(key.clone());
            }
        }

        // Fall back to the display name, which the parser also uses as a key
        // when no id is present. Two roster entries can share a name (party
        // members, bots vs humans): a bare first-match could attribute the
        // kickoff goal to the wrong team. Only accept a unique name, or
        // disambiguate by the team from the event payload.
        if !target.name.is_empty() {
            let mut by_name = self
                .players
                .iter()
                .filter(|(_, p)| p.name.eq_ignore_ascii_case(&target.name));
            match (by_name.next(), by_name.next()) {
                (Some((key, _)), None) => return Some(key.clone()),
                (Some(_), Some(_)) => {
                    if let Some((key, _)) = self.players.iter().find(|(_, p)| {
                        p.name.eq_ignore_ascii_case(&target.name) && p.team == target.team_num
                    }) {
                        return Some(key.clone());
                    }
                }
                _ => {}
            }
        }

        None
    }

    /// Anchor the start of a round for kickoff-goal detection.
    fn mark_round_start(&mut self, at: DateTime<Utc>) {
        self.round_start_game_time = Some(self.time_remaining);
        self.round_start_wall_time = Some(at);
    }

    /// Was the goal being processed scored straight off a kickoff?
    ///
    /// `GoalTime` (seconds elapsed in the round that just ended) is the direct
    /// evidence: a round shorter than the threshold is a kickoff goal. That
    /// works in regulation and overtime alike and does not depend on any
    /// anchor, which is what the real stream requires — `GoalScored` carries
    /// no `PrimaryId` and the score-update snapshot often lands before it.
    ///
    /// The anchor fallbacks below only exist for streams (and fixtures) that
    /// do not report `GoalTime`. Returns false when no anchor has been
    /// observed, so an unknown anchor can never mark every goal as a kickoff
    /// goal.
    fn is_kickoff_goal(
        &self,
        goal: &crate::core::models::GoalScoredData,
        at: DateTime<Utc>,
    ) -> bool {
        if goal.goal_time > 0 {
            return goal.goal_time <= self.kickoff_threshold_seconds;
        }

        if self.is_overtime {
            // Overtime: the game clock never moves, so only wall-clock time
            // since the last restart anchor is usable.
            return self
                .round_start_wall_time
                .map(|start| {
                    let elapsed = (at - start).num_seconds();
                    (0..=i64::from(self.kickoff_threshold_seconds)).contains(&elapsed)
                })
                .unwrap_or(false);
        }

        // Regulation fallback: the clock counts down, so a goal is a kickoff
        // goal while time_remaining is still within `threshold` below the
        // round start. The upper bound guards against a clock that moves up
        // (overtime artifacts / corrupted readings) producing a false positive.
        self.round_start_game_time
            .map(|start| {
                self.time_remaining >= start - self.kickoff_threshold_seconds
                    && self.time_remaining <= start
            })
            .unwrap_or(false)
    }

    pub fn live_state(&self) -> LiveMatchState {
        let player_count = self.players.len();
        // Live consumers (OBS overlay, live panel) get the derived type, not
        // the raw session field: it is `None` until persistence resolves the
        // queue from `PlaylistId`.
        let live_match_type = if self.is_training_by_content() {
            Some("training".to_string())
        } else {
            self.playlist_id
                .and_then(match_type_from_playlist_id)
                .map(str::to_string)
        };
        LiveMatchState {
            match_guid: self.match_guid.clone(),
            arena: self.arena.clone(),
            is_online: self.is_online,
            is_overtime: self.is_overtime,
            time_remaining: self.time_remaining,
            score_blue: self.score_blue,
            score_orange: self.score_orange,
            players: self.players.values().cloned().collect(),
            ball_speed: self.ball_speed,
            player_count,
            match_type: live_match_type,
            last_touch_team: self.last_touch_team,
            teams: self.teams.clone(),
            target: self.target.clone(),
            playlist_id: self.playlist_id,
            training_elapsed_seconds: if self.is_training_by_content() {
                self.start_time
                    .map(|start| (Utc::now() - start).num_seconds().max(0))
            } else {
                None
            },
            is_replay: self.is_saved_replay(),
        }
    }

    /// Process an incoming RL event and update session state.
    pub fn handle_event(&mut self, event: RlEvent) {
        self.handle_event_at(event, Utc::now());
    }

    /// `handle_event` for something that happened at a known moment, so a
    /// recorded stream can be fed faster than it was played.
    pub fn handle_event_at(&mut self, event: RlEvent, at: DateTime<Utc>) {
        if !matches!(event, RlEvent::Unknown) {
            self.last_activity = Some(at);
            self.idle_finalized = false;
        }
        match &event {
            RlEvent::MatchCreated | RlEvent::MatchInitialized => {
                info!("Match created/initialized");
                // A replay is announced before or after the match it loads.
                let replay_loaded = self.replay_loaded && !self.has_meaningful_match_data();
                self.reset();
                self.saved = false;
                self.replay_loaded = replay_loaded;
                self.phase = MatchPhase::Active;
                self.start_time = Some(at);
            }
            // Never for goal replays, but a match already being played must not
            // be lost if that ever changes.
            RlEvent::ReplayCreated if !self.seen_live_play => {
                info!("Saved replay loaded; it will not be recorded");
                self.replay_loaded = true;
            }
            RlEvent::UpdateState {
                match_guid,
                game,
                players,
            } => {
                if self.saved && !game.has_winner {
                    // Another match, whose start the app missed.
                    self.reset();
                    self.saved = false;
                }
                if self.phase == MatchPhase::Waiting {
                    self.phase = MatchPhase::Active;
                    self.start_time = Some(at);
                }
                if self.phase == MatchPhase::Active {
                    self.in_replay = game.is_replay;
                    self.seen_live_play |= !game.is_replay;
                    if let Some(guid) = match_guid {
                        self.match_guid = Some(guid.clone());
                        self.is_online = true;
                    }
                    self.arena.clone_from(&game.arena);
                    self.is_overtime = game.is_overtime;
                    self.time_remaining = game.time;
                    if game.playlist_id.is_some() {
                        self.playlist_id = game.playlist_id;
                    }
                    // Anchor the opening kickoff. Streams don't reliably emit a
                    // round-start marker before the first goal, so without this
                    // the opening kickoff could never be detected.
                    //
                    // Only a clock that is still near a fresh regulation period
                    // (300s) proves a real opening kickoff. Anchoring on any
                    // positive reading marked goals as kickoffs when the app
                    // connected mid-match (e.g. first snapshot at 182s).
                    if self.round_start_game_time.is_none()
                        && game.time > 0
                        && game.time >= REGULATION_CLOCK_SECONDS - self.kickoff_threshold_seconds
                    {
                        self.mark_round_start(at);
                    }
                    // NOTE: a score change in this snapshot must NOT re-anchor
                    // the round. In the real stream the score update arrives
                    // *before* `GoalScored`, so re-anchoring here makes
                    // `is_kickoff_goal` compare the goal against its own
                    // moment and marks every goal as a kickoff goal. The
                    // `GoalScored` handler re-anchors after classifying; that
                    // is enough for streams without round markers.
                    if let Some(teams) = &game.teams {
                        if !teams.is_empty() {
                            self.score_blue = teams[0].score;
                        }
                        if teams.len() > 1 {
                            self.score_orange = teams[1].score;
                        }
                        if !teams.is_empty() {
                            self.teams = teams.clone();
                        }
                    }
                    // Spectator camera target (focused-player card).
                    if let Some(target) = &game.target {
                        self.target = Some(target.clone());
                    }
                    self.ball_speed = game.ball.as_ref().map(|ball| ball.speed).unwrap_or(0.0);
                    // `Ball.TeamNum` is the last team that touched the ball.
                    // Only overwrite when the snapshot actually reports it:
                    // some streams omit it and stale values are better than
                    // losing possession entirely.
                    if let Some(team) = game.ball.as_ref().and_then(|ball| ball.team_num) {
                        self.last_touch_team = Some(team);
                    }
                    // Free Play with a party reports every player on one team
                    // (the local team); a real match always shows players on
                    // both teams. This is what tells a party training session
                    // apart from a ranked match, since both have >1 player.
                    self.max_player_count = self.max_player_count.max(players.len());
                    if players.values().any(|player| player.team == 0)
                        && players.values().any(|player| player.team == 1)
                    {
                        self.had_opposing_teams = true;
                    }
                    // Merge players from the snapshot into the session map.
                    // We update existing players with their latest stats AND keep any
                    // player who appeared in a previous snapshot but is no longer present
                    // (e.g. teammate who left before MatchEnded). Without this, departed
                    // players are lost and the match looks like it had fewer participants.
                    for (key, player) in players.iter() {
                        let mut player = player.clone();
                        if player.car.is_none() {
                            player.car = self.players.get(key).and_then(|p| p.car.clone());
                        }
                        self.players.insert(key.clone(), player);
                    }
                    if game.is_replay {
                        self.telemetry.stop_play();
                    } else {
                        self.telemetry.tick(at, game.time, players);
                    }
                    info!(
                        player_count = players.len(),
                        time = game.time,
                        arena = ?game.arena,
                        blue = self.score_blue,
                        orange = self.score_orange,
                        "UpdateState"
                    );
                }
            }
            RlEvent::ClockUpdatedSeconds { time } => {
                self.time_remaining = *time;
            }
            RlEvent::RoundStarted | RlEvent::CountdownBegin | RlEvent::GoalReplayEnd
                if self.phase == MatchPhase::Active =>
            {
                let event_name = match &event {
                    RlEvent::RoundStarted => "RoundStarted",
                    RlEvent::GoalReplayEnd => "GoalReplayEnd",
                    _ => "CountdownBegin",
                };
                info!("{} event", event_name);
                self.in_replay = false;
                if matches!(&event, RlEvent::RoundStarted) {
                    self.last_goal = None;
                    self.telemetry.start_play();
                } else {
                    self.telemetry.stop_play();
                }
                self.mark_round_start(at);
                // GoalReplayEnd is only used as a kickoff anchor; it is not
                // part of the persisted match timeline.
                if !matches!(&event, RlEvent::GoalReplayEnd) {
                    let json =
                        serde_json::json!({"time_remaining": self.time_remaining}).to_string();
                    self.events
                        .push((event_name.into(), json, at, Some(self.time_remaining)));
                }
            }
            RlEvent::GoalReplayStart if self.phase == MatchPhase::Active => {
                self.in_replay = true;
                self.telemetry.stop_play();
            }
            RlEvent::GoalScored { data } if self.phase == MatchPhase::Active => {
                // Replay artifacts: real streams emit a second `GoalScored`
                // while the replay plays, either with an empty scorer and
                // `GoalTime=0` or as a copy of the first one. Persisting it
                // added ghost goals to the backfill timeline and re-anchoring
                // on it corrupted the round bookkeeping mid-replay.
                let unknown_scorer = data.scorer.name.trim().is_empty()
                    || data.scorer.name.eq_ignore_ascii_case("unknown");
                let goal = (
                    data.scorer.name.clone(),
                    data.scorer.team_num,
                    self.time_remaining,
                );
                if self.in_replay
                    || (unknown_scorer && data.goal_time <= 0)
                    || self.last_goal.as_ref() == Some(&goal)
                {
                    debug!("Ignoring replay-artifact GoalScored");
                    return;
                }
                self.last_goal = Some(goal);
                self.telemetry.stop_play();

                info!(
                    scorer = %data.scorer.name,
                    goal_time = data.goal_time,
                    "Goal scored"
                );
                // Persist the game-clock reading alongside the goal: it is the
                // evidence the kickoff backfill uses to recount history, and
                // the dedicated column carries it for cheap queries.
                let mut value = serde_json::to_value(data).unwrap_or(serde_json::json!({}));
                if let Some(obj) = value.as_object_mut() {
                    obj.insert(
                        "gameTimeRemaining".into(),
                        serde_json::json!(self.time_remaining),
                    );
                    obj.insert("isOvertime".into(), serde_json::json!(self.is_overtime));
                }
                let json = serde_json::to_string(&value).unwrap_or_default();
                let goal_clock = self.time_remaining;
                self.events
                    .push(("GoalScored".into(), json, at, Some(goal_clock)));

                // Classify before the anchor moves: `GoalTime` is authoritative
                // when present, and the fallback anchors must be read as they
                // were during the round that just ended.
                let is_kickoff_goal = self.is_kickoff_goal(data, at);

                if is_kickoff_goal {
                    match self.resolve_player_key(&data.scorer) {
                        Some(key) => {
                            *self.kickoff_goals_by_player.entry(key.clone()).or_insert(0) += 1;
                            info!(
                                scorer = %data.scorer.name,
                                key = %key,
                                "Kickoff goal detected"
                            );
                        }
                        None => {
                            // Persisting under an unmatched key silently drops
                            // the goal at save time, which is how kickoff goals
                            // ended up permanently at zero.
                            warn!(
                                scorer = %data.scorer.name,
                                scorer_id = %data.scorer.id,
                                "Kickoff goal scorer did not match any player in the session"
                            );
                        }
                    }
                }

                // Re-anchor after every regulation goal so goals scored off the
                // kickoff that follows this one are detected even when the
                // stream never emits GoalReplayEnd / RoundStarted /
                // CountdownBegin. In overtime the anchor must stay on
                // GoalReplayEnd (see above): re-anchoring at the goal moment
                // would push every overtime kickoff goal outside the window.
                if !self.is_overtime {
                    self.mark_round_start(at);
                }
            }
            RlEvent::BallHit { data } if self.phase == MatchPhase::Active && !self.in_replay => {
                let clock = (!self.is_overtime).then_some(self.time_remaining);
                for player in &data.players {
                    if let Some(key) = self.resolve_player_key(player) {
                        self.telemetry.hit(at, key, clock, data);
                    }
                }
            }
            RlEvent::StatfeedEvent { data } if self.phase == MatchPhase::Active => {
                debug!(event = %data.event_name, target = %data.main_target.name, "Statfeed event");
                let json = serde_json::to_string(&data).unwrap_or_default();
                self.events.push(("StatfeedEvent".into(), json, at, None));
            }
            RlEvent::MatchEnded { .. } | RlEvent::MatchDestroyed | RlEvent::PodiumStart
                if self.has_nothing_to_record() =>
            {
                info!("Podium or saved replay closed; nothing to record");
                self.reset();
            }
            RlEvent::MatchEnded {
                winner_team_num,
                no_contest,
            } if self.phase == MatchPhase::Active => {
                info!(?winner_team_num, no_contest, "Match ended");
                self.winner_team_num = *winner_team_num;
                self.no_contest = *no_contest;
                self.phase = MatchPhase::Finished;
            }
            RlEvent::MatchPaused => {
                info!("Match paused");
                self.telemetry.stop_play();
            }
            RlEvent::MatchUnpaused => {
                info!("Match unpaused");
                self.telemetry.start_play();
            }
            RlEvent::MatchDestroyed | RlEvent::PodiumStart => {
                if self.phase == MatchPhase::Active && self.has_meaningful_match_data() {
                    info!("Match destroyed before formal end; finalizing with last known state");
                    self.phase = MatchPhase::Finished;
                }

                if self.phase == MatchPhase::Finished {
                    if matches!(&event, RlEvent::PodiumStart) {
                        info!("Podium start");
                        let json = serde_json::json!({"type": "PodiumStart"}).to_string();
                        self.events.push(("PodiumStart".into(), json, at, None));
                    }
                    info!("Match destroyed / podium start");
                }
            }
            RlEvent::CrossbarHit { data }
                if self.phase == MatchPhase::Active && !self.in_replay =>
            {
                info!(player = %data.player.name, "Crossbar hit");
                let json = serde_json::to_string(&data).unwrap_or_default();
                self.events
                    .push(("CrossbarHit".into(), json, at, Some(self.time_remaining)));
            }
            _ => {}
        }
    }

    /// Persist the finished match to storage and generate summary.
    pub fn persist_finished_match(&mut self, pool: &DbPool) -> AppResult<PersistResult> {
        if self.phase != MatchPhase::Finished {
            return Err(crate::error::AppError::StorageError(
                "Match not finished".into(),
            ));
        }

        let guid = self
            .match_guid
            .clone()
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
        let start_time = self.start_time.unwrap_or_else(Utc::now);
        // An idle-finalized training stint ended when the events stopped, not
        // when the sweeper noticed. Never let the window go backwards when the
        // last activity predates the session start (clock skew / late init).
        let end_time = if self.idle_finalized {
            self.last_activity.unwrap_or_else(Utc::now)
        } else {
            Utc::now()
        }
        .max(start_time);
        let duration = (end_time - start_time).num_seconds().max(0) as i32;
        // Free Play reports no arena: keep it NULL instead of the literal
        // "Unknown" the UI used to render as a match title (migration v25
        // cleans the rows written by older versions).
        let arena = self.arena.clone();

        let winner = self.winner_team_num.or({
            // A match called off has no winner, whatever the scoreboard says.
            if self.no_contest {
                None
            } else if self.score_blue > self.score_orange {
                Some(0)
            } else if self.score_orange > self.score_blue {
                Some(1)
            } else {
                None
            }
        });
        let is_training = self.is_training_by_content();
        // A match that ended without a winner and never reached a drawn
        // regulation period is cancelled (lobby dissolved before kickoff) or
        // abandoned (quit mid-game) — it stays in history as `cancelled` but
        // must not count as a played match anywhere.
        let status = if is_training {
            crate::core::models::MATCH_STATUS_COMPLETED
        } else if self.no_contest {
            crate::core::models::MATCH_STATUS_CANCELLED
        } else {
            crate::core::models::derive_match_status(
                winner,
                self.score_blue,
                self.score_orange,
                duration,
            )
        };
        let is_cancelled = status == crate::core::models::MATCH_STATUS_CANCELLED;
        let mut settings = get_settings(pool).unwrap_or_else(|_| AppSettings::default());

        // Training-tracking opt-out: when the setting is off, solo sessions are
        // not persisted at all. The reset happens before the check so a disabled
        // tracking session never lingers and leaks into the next real match.
        if is_training && !settings.training_tracking_enabled {
            info!("Training tracking disabled; discarding solo session");
            self.reset();
            return Ok(PersistResult {
                match_id: -1,
                is_training: true,
                skipped_training: true,
                summary: SessionSummary {
                    match_guid: String::new(),
                    duration_seconds: 0,
                    score_blue: 0,
                    score_orange: 0,
                    winner: None,
                    local_primary_id: None,
                    local_team_num: None,
                    players: Vec::new(),
                    match_type: Some("training".into()),
                    status: crate::core::models::MATCH_STATUS_COMPLETED.to_string(),
                    kickoff_goals_scored: 0,
                    kickoff_goals_conceded: 0,
                },
                detected_primary_id: None,
                detected_player_name: None,
            });
        }

        let effective_match_type = if is_training {
            Some("training".to_string())
        } else if let Some(derived) = self.playlist_id.and_then(match_type_from_playlist_id) {
            // The queue itself tells ranked from casual from tournament. This
            // used to fall back to the literal "ranked" for every real match,
            // so casual games were mislabelled in history and analytics.
            Some(derived.to_string())
        } else {
            // Streams without a PlaylistId: respect the user's configured
            // default (`default_match_type` was stored but never read).
            let default = settings
                .default_match_type
                .clone()
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| "other".to_string());
            Some(default)
        };
        let playlist = if is_training {
            None
        } else {
            // Prefer the authoritative PlaylistId; fall back to team size only
            // when the stream did not report one.
            self.playlist_id
                .and_then(playlist_id_to_match_label)
                .map(str::to_string)
                .or_else(|| infer_playlist(self.players.values()))
        };

        let conn = get_conn(pool)?;
        conn.execute("BEGIN IMMEDIATE", [])
            .map_err(|e| crate::error::AppError::StorageError(format!("BEGIN failed: {e}")))?;

        let local_identity = resolve_local_player_identity(
            self.players.values(),
            &settings,
            signed_in_steam_id().as_deref(),
        );

        let h2h_map: HashMap<String, crate::core::models::HeadToHeadRecord> =
            if let Some((local_pid, _)) = &local_identity {
                let opponent_ids: Vec<String> = self
                    .players
                    .keys()
                    .filter(|id| *id != local_pid)
                    .cloned()
                    .collect();
                compute_head_to_head_conn(&conn, std::slice::from_ref(local_pid), &opponent_ids)
                    .unwrap_or_default()
            } else {
                HashMap::new()
            };

        let persist_result = (|| -> AppResult<(i64, Vec<Player>)> {
            let match_id = insert_match_conn(
                &conn,
                &guid,
                start_time,
                arena.as_deref(),
                self.is_online,
                effective_match_type.as_deref(),
                playlist.as_deref(),
            )?;

            let mut players_vec = Vec::new();
            for (primary_id, live) in &self.players {
                let mmr = self
                    .mmr_snapshot
                    .as_ref()
                    .and_then(|snap| snap.mmr_by_primary_id.get(primary_id))
                    .copied()
                    .flatten();
                let kickoff_goals = *self.kickoff_goals_by_player.get(primary_id).unwrap_or(&0);
                let Measured {
                    telemetry,
                    top_speed,
                    avg_boost,
                    hits,
                } = if is_training {
                    // Free Play has unlimited boost and no rounds: its numbers
                    // would not compare with anything.
                    Measured::default()
                } else {
                    self.telemetry.measured(primary_id, Some(start_time))
                };
                let player_stats = PlayerStats {
                    score: live.score,
                    goals: live.goals,
                    shots: live.shots,
                    assists: live.assists,
                    saves: live.saves,
                    touches: live.touches,
                    car_touches: live.car_touches,
                    demos: live.demos,
                    speed: top_speed,
                    boost: avg_boost,
                    mmr,
                    kickoff_goals,
                    head_to_head: None,
                    car: live.car.clone(),
                    telemetry,
                    hits,
                };

                let player_id = get_or_create_player_conn(&conn, primary_id, &live.name)?;
                let h2h_json = h2h_map
                    .get(primary_id)
                    .map(|r| serde_json::to_string(r).unwrap_or_default());

                insert_match_player_conn(
                    &conn,
                    match_id,
                    MatchPlayerRow {
                        player_id,
                        team_num: live.team,
                        stats: player_stats.clone(),
                        head_to_head_json: h2h_json,
                    },
                )?;

                players_vec.push(Player {
                    id: player_id,
                    primary_id: primary_id.clone(),
                    name: live.name.clone(),
                    team_num: live.team,
                    // The summary goes to the UI and is stored again whole:
                    // hundreds of hits have no place in it.
                    stats: PlayerStats {
                        hits: Vec::new(),
                        ..player_stats
                    },
                });
            }

            finish_match_conn(
                &conn,
                match_id,
                FinishMatchUpdate {
                    end_time,
                    score_blue: self.score_blue,
                    score_orange: self.score_orange,
                    winner,
                    is_overtime: self.is_overtime,
                    duration_seconds: duration,
                    status,
                },
            )?;

            for (event_type, event_data, occurred_at, game_clock) in &self.events {
                insert_match_event_conn(
                    &conn,
                    match_id,
                    event_type,
                    event_data,
                    *occurred_at,
                    *game_clock,
                )?;
            }

            Ok((match_id, players_vec))
        })();

        let (match_id, players_vec) = match persist_result {
            Ok(result) => result,
            Err(error) => {
                let _ = conn.execute("ROLLBACK", []);
                return Err(error);
            }
        };
        self.match_id = Some(match_id);

        let my_team = local_identity.as_ref().map(|(_, team_num)| *team_num);

        let is_win = matches!((winner, my_team), (Some(winner_team), Some(my_team)) if winner_team == my_team);
        let is_loss = matches!((winner, my_team), (Some(winner_team), Some(my_team)) if winner_team != my_team);

        // Team goals for the rollup come from the scoreboard, the same source
        // the session list and history use. Player-goal sums diverge when the
        // roster snapshot is incomplete or an own goal moves the score without
        // crediting the shooter's team.
        let my_goals: i32 = my_team
            .map(|team| {
                if team == 0 {
                    self.score_blue
                } else {
                    self.score_orange
                }
            })
            .unwrap_or(0);
        let their_goals: i32 = my_team
            .map(|team| {
                if team == 0 {
                    self.score_orange
                } else {
                    self.score_blue
                }
            })
            .unwrap_or(0);
        let total_shots: i32 = players_vec
            .iter()
            .filter(|p| Some(p.team_num) == my_team)
            .map(|p| p.stats.shots)
            .sum();
        let total_saves: i32 = players_vec
            .iter()
            .filter(|p| Some(p.team_num) == my_team)
            .map(|p| p.stats.saves)
            .sum();
        let total_demos: i32 = players_vec
            .iter()
            .filter(|p| Some(p.team_num) == my_team)
            .map(|p| p.stats.demos)
            .sum();
        let total_assists: i32 = players_vec
            .iter()
            .filter(|p| Some(p.team_num) == my_team)
            .map(|p| p.stats.assists)
            .sum();
        let my_score: i32 = players_vec
            .iter()
            .filter(|p| Some(p.team_num) == my_team)
            .map(|p| p.stats.score)
            .sum();

        let my_kickoff_goals: i32 = players_vec
            .iter()
            .filter(|p| Some(p.team_num) == my_team)
            .map(|p| p.stats.kickoff_goals)
            .sum();
        let their_kickoff_goals: i32 = players_vec
            .iter()
            .filter(|p| my_team.is_some() && Some(p.team_num) != my_team)
            .map(|p| p.stats.kickoff_goals)
            .sum();

        let local_pre_match_mmr = local_identity.as_ref().and_then(|(local_primary_id, _)| {
            players_vec
                .iter()
                .find(|player| player.primary_id == *local_primary_id)
                .and_then(|player| player.stats.mmr)
        });

        let summary = SessionSummary {
            match_guid: guid.clone(),
            duration_seconds: duration,
            score_blue: self.score_blue,
            score_orange: self.score_orange,
            winner,
            local_primary_id: local_identity
                .as_ref()
                .map(|(primary_id, _)| primary_id.clone()),
            local_team_num: my_team,
            players: players_vec,
            match_type: effective_match_type,
            status: status.to_string(),
            kickoff_goals_scored: my_kickoff_goals,
            kickoff_goals_conceded: their_kickoff_goals,
        };

        if let Err(error) = insert_session_conn(&conn, match_id, &summary) {
            let _ = conn.execute("ROLLBACK", []);
            return Err(error);
        }

        // Update daily rollup — skip for training matches and for cancelled
        // ones: an aborted game is not a played match, so it must not inflate
        // `matches_played` or dilute the averages.
        // The bucket date is local time: rollups grouped by UTC date split
        // evening sessions across two days.
        if !is_training && !is_cancelled {
            let date = start_time
                .with_timezone(&Local)
                .format("%Y-%m-%d")
                .to_string();

            let rollup = crate::core::models::DailyRollup {
                date,
                matches_played: 1,
                wins: if is_win { 1 } else { 0 },
                losses: if is_loss { 1 } else { 0 },
                goals_scored: my_goals,
                goals_conceded: their_goals,
                total_shots,
                total_saves,
                avg_duration_seconds: duration,
                total_demos,
                total_assists,
                avg_score: my_score,
                kickoff_goals_scored: my_kickoff_goals,
                kickoff_goals_conceded: their_kickoff_goals,
            };
            if let Err(error) = upsert_daily_rollup_conn(&conn, &rollup) {
                let _ = conn.execute("ROLLBACK", []);
                return Err(error);
            }
        }

        if let Err(error) = conn.execute("COMMIT", []) {
            // Give the connection back clean: a pooled connection left inside
            // a transaction would break every later write that reuses it.
            let _ = conn.execute("ROLLBACK", []);
            return Err(crate::error::AppError::StorageError(format!(
                "COMMIT failed: {error}"
            )));
        }

        if self.is_online {
            if let (Some((local_primary_id, _)), Some(playlist_label), Some(is_win)) = (
                local_identity.as_ref(),
                playlist.as_deref(),
                winner
                    .zip(my_team)
                    .map(|(winner_team, my_team)| winner_team == my_team),
            ) {
                if let Some(playlist_key) = playlist_label_to_key(playlist_label) {
                    if let Err(error) = update_local_mmr_estimate(
                        pool,
                        local_primary_id,
                        playlist_key,
                        local_pre_match_mmr,
                        is_win,
                    ) {
                        warn!(error = %error, "Failed to update local MMR estimate");
                    }
                }
            }
        }

        let detected_identity = local_identity.as_ref().map(|(pid, _)| {
            let player_name = self
                .players
                .iter()
                .find(|(id, _)| *id == pid)
                .map(|(_, lp)| lp.name.clone())
                .unwrap_or_default();
            (pid.clone(), player_name)
        });

        if let Some((local_primary_id, _)) = &local_identity {
            // Only learn the identity when nothing is configured yet. If a
            // primary id (or linked ids) already exists and the detected player
            // resolved through another path, silently overwriting it would hide
            // prior match history — the mismatch flow decides instead.
            let should_save = settings.local_identity_ids().is_empty() && !self.account_taken;
            if should_save {
                settings.local_primary_id = Some(local_primary_id.clone());
                settings.link_player_id(local_primary_id);
                if let Err(e) = set_settings(pool, &settings) {
                    warn!(error = %e, "Failed to persist local primary id");
                } else if let Err(e) = rebuild_daily_rollups_for_identity(
                    pool,
                    &settings.local_identity_ids(),
                    &identity_candidate_names(&settings),
                ) {
                    warn!(error = %e, "Failed to rebuild daily rollups after learning local primary id");
                }
            }
        }

        info!(match_id, "Match persisted successfully");
        // The session is single-use: once written it must never be persisted
        // again. Without this reset the manager stayed `Finished` after the
        // save, so the *next* `MatchCreated` re-entered the interrupted path
        // and wrote the same stint a second time — for training (no GUID to
        // collide on) this minted a duplicate row with an inflated duration,
        // which is what polluted the history and the match analytics.
        self.reset();
        self.saved = true;
        Ok(PersistResult {
            match_id,
            is_training,
            skipped_training: false,
            summary,
            detected_primary_id: detected_identity.as_ref().map(|(pid, _)| pid.clone()),
            detected_player_name: detected_identity.as_ref().map(|(_, name)| name.clone()),
        })
    }

    /// Forgets the match. `saved` outlives it: the podium comes after the save.
    fn reset(&mut self) {
        self.phase = MatchPhase::Waiting;
        self.match_id = None;
        self.match_guid = None;
        self.start_time = None;
        self.arena = None;
        self.is_online = false;
        self.is_overtime = false;
        self.time_remaining = 0;
        self.score_blue = 0;
        self.score_orange = 0;
        self.players.clear();
        self.account_taken = false;
        self.events.clear();
        self.ball_speed = 0.0;
        self.winner_team_num = None;
        self.no_contest = false;
        self.in_replay = false;
        self.replay_loaded = false;
        self.seen_live_play = false;
        self.last_goal = None;
        self.telemetry = TelemetryTracker::default();
        self.playlist_id = None;
        self.max_player_count = 0;
        self.had_opposing_teams = false;
        self.last_touch_team = None;
        self.teams.clear();
        self.target = None;
        self.mmr_snapshot = None;
        self.round_start_game_time = None;
        self.round_start_wall_time = None;
        self.kickoff_goals_by_player.clear();
        self.last_activity = None;
        self.idle_finalized = false;
    }

    /// Finalize a training (solo) session that went silent: Free Play never
    /// emits `MatchEnded`/`MatchDestroyed` when the player leaves the mode, so
    /// without this the stint stayed `Active` forever and the next
    /// `MatchCreated` wiped it unpersisted.
    ///
    /// Returns true when the session was transitioned to `Finished`; the
    /// caller persists it through the normal path.
    pub fn check_training_idle_finalize(&mut self) -> bool {
        self.finalize_training_stint(TRAINING_IDLE_FINALIZE_SECS)
    }

    /// A new match starting is itself proof that the training stint ended,
    /// regardless of how recently the last training event arrived.
    pub fn check_training_superseded_finalize(&mut self) -> bool {
        self.finalize_training_stint(0)
    }

    fn finalize_training_stint(&mut self, min_idle_secs: i64) -> bool {
        if self.phase != MatchPhase::Active
            || !self.is_training_by_content()
            || self.has_nothing_to_record()
        {
            return false;
        }
        let Some(last) = self.last_activity else {
            return false;
        };
        let idle_secs = (Utc::now() - last).num_seconds();
        if idle_secs < min_idle_secs {
            return false;
        }
        info!(
            idle_seconds = idle_secs,
            "Training session idle; finalizing stint"
        );
        self.idle_finalized = true;
        self.phase = MatchPhase::Finished;
        true
    }

    /// Whether the current live session is a training (solo or party Free
    /// Play) session.
    pub fn is_training_session(&self) -> bool {
        self.is_training_by_content() && self.phase == MatchPhase::Active
    }

    /// Whether this session is a real match and not a training stint: it
    /// showed players on opposing teams (the reliable "a game actually began"
    /// signal — `MatchCreated` also fires when hopping into Free Play, and
    /// Free Play with a party reports multiple players on one team).
    pub fn is_real_match(&self) -> bool {
        !self.is_training_by_content() && !self.is_saved_replay()
    }

    /// Force-finalizes the in-memory session when the app is exiting.
    ///
    /// Neither a real match quit mid-game nor a training stint interrupted by
    /// closing the app emits a terminal event, so `flush_before_exit` calls
    /// this to persist whatever is in memory instead of dropping it.
    /// Returns `true` when there is something worth persisting.
    pub fn force_finalize_for_exit(&mut self) -> bool {
        if self.phase != MatchPhase::Active
            || !self.has_meaningful_match_data()
            || self.has_nothing_to_record()
        {
            return false;
        }
        // Use the last activity as the end time: it is the closest we get to
        // when the session really stopped.
        self.idle_finalized = true;
        self.phase = MatchPhase::Finished;
        true
    }

    fn has_meaningful_match_data(&self) -> bool {
        // A server guid alone is proof a real match existed — a lobby torn
        // down before the first roster snapshot is still a cancelled match
        // the user wants on record.
        self.match_guid.is_some()
            || !self.players.is_empty()
            || !self.events.is_empty()
            || self.score_blue != 0
            || self.score_orange != 0
    }
}

pub struct PersistResult {
    pub match_id: i64,
    pub is_training: bool,
    /// True when the session was a training session discarded because the
    /// training-tracking setting is off (no row was written, match_id = -1).
    pub skipped_training: bool,
    pub summary: SessionSummary,
    pub detected_primary_id: Option<String>,
    pub detected_player_name: Option<String>,
}

fn infer_playlist<'a>(players: impl Iterator<Item = &'a LivePlayer>) -> Option<String> {
    let (blue_count, orange_count) = players.fold((0usize, 0usize), |(blue, orange), player| {
        match player.team {
            0 => (blue + 1, orange),
            1 => (blue, orange + 1),
            _ => (blue, orange),
        }
    });

    let total = blue_count + orange_count;
    let team_size = blue_count.max(orange_count);
    let playlist = match total {
        0 | 1 => return None, // solo = training, not a real playlist
        2 => "Duel",
        _ => match team_size {
            1 => "Duel",
            2 => "Doubles",
            3 => "Standard",
            4 => "Chaos",
            _ => "Other",
        },
    };

    Some(playlist.to_string())
}

impl Default for SessionManager {
    fn default() -> Self {
        Self::new(7)
    }
}

/// Finds which player of the roster is the local one, or `None` when that
/// cannot be told. The game never says it, and the answer is stored as the
/// profile's identity and decides who won: an unknown player is recoverable
/// (the rosters are kept and re-read once the account is known), a stranger
/// taken for the local player is not.
///
/// `signed_in_id` is the account the launcher has open
/// (see [`crate::core::settings::signed_in_steam_id`]).
pub fn resolve_local_player_identity<'a>(
    players: impl Iterator<Item = &'a LivePlayer>,
    settings: &AppSettings,
    signed_in_id: Option<&str>,
) -> Option<(String, i32)> {
    let players = players.collect::<Vec<_>>();
    let found = |player: &LivePlayer| Some((player.id.clone(), player.team));

    // The open account beats the configured one: both can be in the same
    // lobby when someone else is using the other.
    if settings.active_platform.as_deref() != Some("epic") {
        if let Some(player) = players
            .iter()
            .find(|player| signed_in_id == Some(player.id.as_str()))
        {
            return found(player);
        }
    }

    // Any linked identity counts as the local player — Steam and Epic report
    // different PrimaryIds for the same Rocket League account.
    let linked_ids = settings.local_identity_ids();
    if !linked_ids.is_empty() {
        if let Some(player) = players
            .iter()
            .find(|player| linked_ids.iter().any(|id| id == &player.id))
        {
            return found(player);
        }
    }

    // The local player is on the platform the game was started from. That
    // rules players out; it only points at one when nobody else is on it.
    let prefix = match settings.active_platform.as_deref() {
        Some("steam") => "Steam|",
        Some("epic") => "Epic|",
        _ => "",
    };
    let on_platform: Vec<&LivePlayer> = players
        .iter()
        .copied()
        .filter(|player| !prefix.is_empty() && player.id.starts_with(prefix))
        .collect();
    let candidates = if on_platform.is_empty() {
        &players
    } else {
        &on_platform
    };

    for name in identity_candidate_names(settings) {
        let mut same_name = candidates
            .iter()
            .filter(|player| player.name.trim().eq_ignore_ascii_case(&name));
        if let (Some(player), None) = (same_name.next(), same_name.next()) {
            return found(player);
        }
    }

    match on_platform.as_slice() {
        [player] => found(player),
        _ => None,
    }
}

pub fn identity_candidate_names(settings: &AppSettings) -> Vec<String> {
    let mut names = Vec::new();

    if !settings.player_name.trim().is_empty() {
        names.push(settings.player_name.trim().to_string());
    }

    if let Some(username) = &settings.tracker_username {
        let username = username.trim();
        if !username.is_empty() && !names.iter().any(|name| name.eq_ignore_ascii_case(username)) {
            names.push(username.to_string());
        }
    }

    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::models::{GameState, GoalScoredData, StatfeedTarget};

    const THRESHOLD: i32 = 7;

    fn scorer(id: &str) -> GoalScoredData {
        GoalScoredData {
            scorer: StatfeedTarget {
                id: id.to_string(),
                name: id.to_string(),
                team_num: 0,
                shortcut: 1,
            },
            ..Default::default()
        }
    }

    /// A goal carrying the real `GoalTime` (round duration in seconds).
    fn scorer_with_goal_time(id: &str, goal_time: i32) -> GoalScoredData {
        GoalScoredData {
            scorer: StatfeedTarget {
                id: id.to_string(),
                name: id.to_string(),
                team_num: 0,
                shortcut: 1,
            },
            goal_time,
            ..Default::default()
        }
    }

    fn live_player(id: &str, name: &str) -> LivePlayer {
        LivePlayer {
            id: id.to_string(),
            name: name.to_string(),
            ..Default::default()
        }
    }

    fn local_id(
        roster: &[(&str, &str)],
        settings: &AppSettings,
        signed_in: Option<&str>,
    ) -> Option<String> {
        let roster: Vec<LivePlayer> = roster
            .iter()
            .map(|(id, name)| live_player(id, name))
            .collect();
        resolve_local_player_identity(roster.iter(), settings, signed_in).map(|(id, _)| id)
    }

    fn playing_on(platform: &str) -> AppSettings {
        AppSettings {
            active_platform: Some(platform.into()),
            ..AppSettings::default()
        }
    }

    #[test]
    fn a_stranger_on_the_same_platform_is_never_the_local_player() {
        let roster = [
            ("Epic|1|0", "Stranger"),
            ("Epic|2|0", "Me"),
            ("Steam|3|0", "Other"),
        ];
        let mut settings = playing_on("epic");
        assert_eq!(local_id(&roster, &settings, None), None);

        // Same with an account set up that is not in this lobby.
        settings.local_primary_id = Some("Steam|9|0".into());
        assert_eq!(local_id(&roster, &settings, None), None);

        // The name settles it, and only on the platform being played.
        settings.player_name = "me".into();
        assert_eq!(
            local_id(&roster, &settings, None).as_deref(),
            Some("Epic|2|0")
        );
        settings.player_name = "Other".into();
        assert_eq!(local_id(&roster, &settings, None), None);
    }

    #[test]
    fn the_only_player_on_the_platform_is_the_local_one() {
        let settings = playing_on("epic");
        let lobby = [("Steam|1|0", "A"), ("Epic|2|0", "B"), ("PS4|3|0", "C")];
        assert_eq!(
            local_id(&lobby, &settings, None).as_deref(),
            Some("Epic|2|0")
        );
    }

    #[test]
    fn two_players_with_the_same_name_settle_nothing() {
        let mut settings = playing_on("steam");
        settings.player_name = "Me".into();
        let lobby = [("Steam|1|0", "Me"), ("Steam|2|0", "Me")];
        assert_eq!(local_id(&lobby, &settings, None), None);
    }

    #[test]
    fn the_open_steam_account_wins_over_the_configured_one() {
        let mut settings = playing_on("steam");
        settings.local_primary_id = Some("Steam|1|0".into());
        let lobby = [("Steam|1|0", "Brother"), ("Steam|2|0", "Me")];
        let signed_in = Some("Steam|2|0");
        assert_eq!(
            local_id(&lobby, &settings, signed_in).as_deref(),
            Some("Steam|2|0")
        );

        // Steam can be open with anything while the game runs from Epic.
        settings.active_platform = Some("epic".into());
        assert_eq!(
            local_id(&lobby, &settings, signed_in).as_deref(),
            Some("Steam|1|0")
        );
    }

    fn update_state_with(time: i32, players: HashMap<String, LivePlayer>) -> RlEvent {
        RlEvent::UpdateState {
            match_guid: Some("guid-1".into()),
            game: GameState {
                teams: None,
                time,
                is_overtime: false,
                ball: None,
                arena: Some("stadium_p".into()),
                ..Default::default()
            },
            players,
        }
    }

    /// Free Play and local practice carry no server match guid. (A guid
    /// marks an online match, which can never be training.)
    fn offline_update_state_with(time: i32, players: HashMap<String, LivePlayer>) -> RlEvent {
        match update_state_with(time, players) {
            RlEvent::UpdateState { game, players, .. } => RlEvent::UpdateState {
                match_guid: None,
                game,
                players,
            },
            other => other,
        }
    }

    fn two_players() -> HashMap<String, LivePlayer> {
        let mut players = HashMap::new();
        players.insert("p1".to_string(), live_player("p1", "Alpha"));
        // A real match shows opposing teams; two players on the same team are
        // Free Play with a party (training).
        let mut beta = live_player("p2", "Beta");
        beta.team = 1;
        players.insert("p2".to_string(), beta);
        players
    }

    fn update_state_scored(time: i32, blue: i32, orange: i32) -> RlEvent {
        RlEvent::UpdateState {
            match_guid: Some("guid-1".into()),
            game: GameState {
                teams: Some(vec![
                    crate::core::models::TeamInfo {
                        score: blue,
                        ..Default::default()
                    },
                    crate::core::models::TeamInfo {
                        score: orange,
                        ..Default::default()
                    },
                ]),
                time,
                is_overtime: false,
                ball: None,
                arena: Some("stadium_p".into()),
                ..Default::default()
            },
            players: two_players(),
        }
    }

    /// A live session with the two scorers used across these tests already
    /// present. Kickoff goals are attributed to a player in the session, so a
    /// roster is required for a goal to be recorded at all.
    fn started_session() -> SessionManager {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        let mut players = HashMap::new();
        players.insert("p1".to_string(), live_player("p1", "Alpha"));
        let mut beta = live_player("p2", "Beta");
        beta.team = 1;
        players.insert("p2".to_string(), beta);
        session.handle_event(update_state_with(300, players));
        session
    }

    fn kickoff_goals(session: &SessionManager, id: &str) -> i32 {
        *session.kickoff_goals_by_player.get(id).unwrap_or(&0)
    }

    #[test]
    fn goal_right_off_the_opening_kickoff_counts() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 296 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(kickoff_goals(&session, "p1"), 1);
    }

    #[test]
    fn goal_in_open_play_does_not_count() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 200 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(
            kickoff_goals(&session, "p1"),
            0,
            "a goal 100s into the round is not a kickoff goal"
        );
    }

    /// Regression: `round_start_game_time` used to default to 0, making the
    /// window `time_remaining >= -threshold` — true for every goal. Real
    /// streams often carry no round-start marker, so this was the norm.
    #[test]
    fn goals_are_not_all_kickoff_goals_without_a_round_marker() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);
        // No UpdateState and no RoundStarted: the anchor is unknown.
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 180 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(
            kickoff_goals(&session, "p1"),
            0,
            "an unknown round start must not mark every goal as a kickoff goal"
        );
    }

    /// Regression: in the real stream the score update snapshot lands BEFORE
    /// `GoalScored`. Re-anchoring on that score change made every goal compare
    /// against its own moment (`time_remaining >= time_remaining - threshold`)
    /// and counted every goal — own and conceded — as a kickoff goal. The
    /// anchor must only move on `GoalScored`, round markers and replay end.
    #[test]
    fn score_update_before_goal_does_not_mark_every_goal_as_kickoff() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);
        // Mid-match connect: no opening anchor at all.
        session.handle_event(update_state_scored(182, 0, 0));
        // Real order: score moves first, then the goal event with the frozen
        // clock. Neither is a kickoff.
        session.handle_event(update_state_scored(182, 1, 0));
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 182 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(
            kickoff_goals(&session, "p1"),
            0,
            "a goal whose score snapshot arrived first must not be a kickoff goal"
        );
    }

    /// `GoalTime` is the authoritative kickoff signal on real streams: it is
    /// the duration of the round that just ended, so it classifies a goal with
    /// no anchor at all — including overtime and mid-match connects.
    #[test]
    fn goal_time_drives_kickoff_detection() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 120 });
        session.handle_event(RlEvent::GoalScored {
            data: scorer_with_goal_time("p1", 4),
        });
        assert_eq!(kickoff_goals(&session, "p1"), 1);

        session.handle_event(RlEvent::GoalScored {
            data: scorer_with_goal_time("p2", 90),
        });
        assert_eq!(kickoff_goals(&session, "p2"), 0);
    }

    /// The stream emits a second, scorer-less `GoalScored` with `GoalTime=0`
    /// during the replay. It must not be persisted, counted or re-anchor the
    /// round.
    #[test]
    fn replay_artifact_goal_is_ignored() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 296 });

        let mut artifact = scorer("");
        artifact.scorer.id = String::new();
        artifact.scorer.name = "Unknown".into();
        artifact.scorer.shortcut = 0;
        session.handle_event(RlEvent::GoalScored { data: artifact });

        assert!(
            session
                .events
                .iter()
                .all(|(event_type, _, _, _)| event_type != "GoalScored"),
            "the replay artifact must not reach the persisted timeline"
        );
        assert_eq!(kickoff_goals(&session, "p1"), 0);

        // The real goal right after still counts normally.
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });
        assert_eq!(kickoff_goals(&session, "p1"), 1);
    }

    /// Connecting to a match already in progress must not anchor the opening
    /// kickoff at the current clock: any goal in the following threshold
    /// seconds would count as a kickoff goal.
    #[test]
    fn connecting_mid_match_does_not_anchor_the_opening_kickoff() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);
        session.handle_event(update_state_scored(182, 0, 0));
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 179 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(kickoff_goals(&session, "p1"), 0);
    }

    /// Real streams emit GoalReplayEnd before each restart but frequently no
    /// RoundStarted, so it has to work as a kickoff anchor.
    #[test]
    fn goal_replay_end_anchors_the_next_kickoff() {
        let mut session = started_session();

        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 240 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });
        assert_eq!(kickoff_goals(&session, "p1"), 0);

        // Kickoff after the replay, then an immediate goal.
        session.handle_event(RlEvent::GoalReplayEnd);
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 236 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p2") });

        assert_eq!(kickoff_goals(&session, "p2"), 1);
    }

    #[test]
    fn round_started_resets_the_anchor() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 150 });
        session.handle_event(RlEvent::RoundStarted);
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 145 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(kickoff_goals(&session, "p1"), 1);
    }

    #[test]
    fn goal_exactly_on_the_threshold_still_counts() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds {
            time: 300 - THRESHOLD,
        });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(kickoff_goals(&session, "p1"), 1);

        // One second past the window.
        session.handle_event(RlEvent::GoalReplayEnd);
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 280 });
        session.handle_event(RlEvent::RoundStarted);
        session.handle_event(RlEvent::ClockUpdatedSeconds {
            time: 280 - THRESHOLD - 1,
        });
        session.handle_event(RlEvent::GoalScored { data: scorer("p2") });

        assert_eq!(kickoff_goals(&session, "p2"), 0);
    }

    /// Regression: kickoff goals were stored under the raw scorer id, but read
    /// back at persist time using the session's player-map key. When those
    /// differed the count was written somewhere nobody reads, so kickoff goals
    /// sat permanently at zero.
    #[test]
    fn kickoff_goal_is_attributed_to_the_session_player_key() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        let mut players = HashMap::new();
        players.insert(
            "Player1_guid".to_string(),
            live_player("Player1_guid", "Alpha"),
        );
        session.handle_event(update_state_with(300, players));

        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 297 });
        session.handle_event(RlEvent::GoalScored {
            data: scorer("Player1_guid"),
        });

        assert_eq!(kickoff_goals(&session, "Player1_guid"), 1);
    }

    #[test]
    fn kickoff_goal_matches_the_player_key_case_insensitively() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        let mut players = HashMap::new();
        players.insert("ABC123".to_string(), live_player("ABC123", "Alpha"));
        session.handle_event(update_state_with(300, players));

        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 297 });
        session.handle_event(RlEvent::GoalScored {
            data: scorer("abc123"),
        });

        assert_eq!(kickoff_goals(&session, "ABC123"), 1);
    }

    /// Some streams key players by object index and carry no PrimaryId, so the
    /// only thing tying a goal to a player is the display name.
    #[test]
    fn kickoff_goal_falls_back_to_the_player_name() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        let mut players = HashMap::new();
        players.insert("0".to_string(), live_player("", "Alpha"));
        session.handle_event(update_state_with(300, players));

        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 297 });
        let mut data = scorer("");
        data.scorer.name = "Alpha".into();
        session.handle_event(RlEvent::GoalScored { data });

        assert_eq!(kickoff_goals(&session, "0"), 1);
    }

    #[test]
    fn unmatched_scorer_is_dropped_rather_than_stored_under_a_dead_key() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        let mut players = HashMap::new();
        players.insert("known".to_string(), live_player("known", "Alpha"));
        session.handle_event(update_state_with(300, players));

        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 297 });
        session.handle_event(RlEvent::GoalScored {
            data: scorer("someone-else"),
        });

        assert_eq!(kickoff_goals(&session, "someone-else"), 0);
        assert_eq!(kickoff_goals(&session, "known"), 0);
    }

    #[test]
    fn reset_clears_the_anchor_between_matches() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 296 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });
        assert_eq!(kickoff_goals(&session, "p1"), 1);

        session.handle_event(RlEvent::MatchCreated);
        assert!(session.round_start_game_time.is_none());
        assert_eq!(kickoff_goals(&session, "p1"), 0);
    }

    /// Documents the ordering contract `process_events` relies on: once a
    /// match is Finished, the next MatchCreated wipes the session (phase
    /// back to Active, roster cleared). Persisting must therefore happen
    /// BEFORE the reset — a player hopping into training within the grace
    /// window would otherwise lose the finished match entirely (no history
    /// row, no summary event, no mood prompt).
    #[test]
    fn match_created_after_finish_wipes_the_session() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 296 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });
        session.handle_event(RlEvent::MatchEnded {
            winner_team_num: Some(0),
            no_contest: false,
        });
        assert_eq!(session.phase(), &MatchPhase::Finished);

        session.handle_event(RlEvent::MatchCreated);

        assert_eq!(session.phase(), &MatchPhase::Active);
        assert!(session.players().is_empty());
    }

    fn solo_training_session() -> SessionManager {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);
        let mut players = HashMap::new();
        players.insert("p1".to_string(), live_player("p1", "Alpha"));
        session.handle_event(offline_update_state_with(0, players));
        session
    }

    /// Free Play never emits MatchEnded: after the idle window the sweeper
    /// must transition the solo session to Finished so it gets persisted
    /// instead of being wiped by the next MatchCreated.
    #[test]
    fn idle_solo_session_finalizes() {
        let mut session = solo_training_session();
        assert!(session.is_training_session());

        // Fresh activity: not idle yet.
        assert!(!session.check_training_idle_finalize());
        assert_eq!(session.phase(), &MatchPhase::Active);

        // Simulate a silent stint.
        session.last_activity =
            Some(Utc::now() - chrono::Duration::seconds(TRAINING_IDLE_FINALIZE_SECS + 5));
        assert!(session.check_training_idle_finalize());
        assert_eq!(session.phase(), &MatchPhase::Finished);
        assert!(session.idle_finalized);
    }

    /// A multiplayer match never gets idle-finalized: only solo sessions are.
    #[test]
    fn multiplayer_session_never_idle_finalizes() {
        let mut session = started_session(); // two players
        assert!(!session.is_training_session());
        assert!(!session.check_training_idle_finalize());
        assert_eq!(session.phase(), &MatchPhase::Active);
    }

    /// `is_real_match` is the roster-based signal the event loop uses to tell
    /// a real game from a Free Play hop (both start with MatchCreated).
    #[test]
    fn is_real_match_follows_the_roster() {
        let training = solo_training_session();
        assert!(!training.is_real_match());

        let multiplayer = started_session();
        assert!(multiplayer.is_real_match());
    }

    /// Free Play with a party (or a one-sided custom practice) reports several
    /// players, but all of them on the local team with a 0–0 scoreboard. The
    /// old roster-count-only check saved it as a ranked 0–0 match with an
    /// empty opponent side; it must be training instead.
    #[test]
    fn one_sided_party_session_is_training() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        let mut players = HashMap::new();
        players.insert("p1".to_string(), live_player("p1", "Alpha"));
        players.insert("p2".to_string(), live_player("p2", "Beta"));
        session.handle_event(offline_update_state_with(0, players));

        assert!(session.is_training_session());
        assert!(!session.is_real_match());
        assert!(session.check_training_superseded_finalize());
    }

    /// A team score proves the opposing side exists even when the roster
    /// snapshot only ever listed one team: that is a real (if poorly captured)
    /// match, not training.
    #[test]
    fn one_sided_roster_with_opponent_score_is_a_real_match() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);

        // Two players, both on the local team, but the opponent scored 1.
        let mut players = HashMap::new();
        players.insert("p1".to_string(), live_player("p1", "Alpha"));
        players.insert("p2".to_string(), live_player("p2", "Beta"));
        session.handle_event(RlEvent::UpdateState {
            match_guid: Some("guid-1".into()),
            game: GameState {
                teams: Some(vec![
                    crate::core::models::TeamInfo {
                        score: 2,
                        ..Default::default()
                    },
                    crate::core::models::TeamInfo {
                        score: 1,
                        ..Default::default()
                    },
                ]),
                time: 120,
                is_overtime: false,
                ball: None,
                arena: Some("stadium_p".into()),
                ..Default::default()
            },
            players,
        });

        assert!(session.is_real_match());
        assert!(!session.is_training_session());
        assert!(!session.check_training_idle_finalize());
    }

    /// A winner reported by MatchEnded is proof of a match even in the
    /// degenerate case where the scoreboard never moved.
    #[test]
    fn reported_winner_makes_a_session_a_real_match() {
        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);
        session.handle_event(RlEvent::MatchEnded {
            winner_team_num: Some(0),
            no_contest: false,
        });

        assert!(session.is_real_match());
    }

    #[test]
    fn finished_training_is_persisted_exactly_once() {
        let dir = std::env::temp_dir().join(format!(
            "rl-stats-session-flow-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let pool = crate::core::storage::init_storage(dir.join("test.db")).expect("init storage");

        let mut session = SessionManager::new(THRESHOLD);
        session.handle_event(RlEvent::MatchCreated);
        let mut players = HashMap::new();
        players.insert("p1".to_string(), live_player("p1", "Alpha"));
        session.handle_event(RlEvent::UpdateState {
            match_guid: None,
            game: GameState {
                teams: None,
                time: 0,
                is_overtime: false,
                ball: None,
                arena: Some("stadium_p".into()),
                ..Default::default()
            },
            players,
        });
        session.start_time = Some(Utc::now() - chrono::Duration::minutes(10));
        session.last_activity = Some(Utc::now() - chrono::Duration::minutes(5));
        assert!(session.check_training_idle_finalize());
        let first = session.persist_finished_match(&pool).unwrap();
        session.handle_event(RlEvent::MatchDestroyed);

        // Persisting consumed the session: a second attempt must fail instead
        // of minting a duplicate training row.
        assert_eq!(session.phase(), &MatchPhase::Waiting);
        assert!(session.persist_finished_match(&pool).is_err());
        session.handle_event(RlEvent::MatchCreated);

        let conn = crate::core::storage::get_conn(&pool).unwrap();
        let rows: Vec<(i64, i32, String)> = conn
            .prepare("SELECT id, duration_seconds, match_type FROM matches ORDER BY id")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(rows.len(), 1, "the stint must be written exactly once");
        assert_eq!(rows[0].0, first.match_id);
        assert_eq!(rows[0].1, 300);
        assert_eq!(rows[0].2, "training");
    }

    /// A new match starting supersedes an active training stint immediately,
    /// without waiting for the idle window.
    #[test]
    fn new_match_supersedes_training_stint() {
        let mut session = solo_training_session();
        // No idle time at all — the MatchCreated alone ends the stint.
        assert!(session.check_training_superseded_finalize());
        assert_eq!(session.phase(), &MatchPhase::Finished);
        assert!(session.idle_finalized);
    }

    /// The persisted match type comes from the queue id: a casual 2v2 must not
    /// land in history labelled as ranked, and a tournament must not either.
    #[test]
    fn persisted_match_type_follows_the_queue() {
        let persist = |playlist_id: i32| -> (String, Option<String>) {
            let dir = std::env::temp_dir().join(format!(
                "rl-stats-session-queue-{}-{}-{}",
                std::process::id(),
                playlist_id,
                Utc::now().timestamp_nanos_opt().unwrap_or(0)
            ));
            std::fs::create_dir_all(&dir).unwrap();
            let pool =
                crate::core::storage::init_storage(dir.join("test.db")).expect("init storage");

            let mut session = SessionManager::new(THRESHOLD);
            session.handle_event(RlEvent::MatchCreated);
            let mut players = HashMap::new();
            players.insert("p1".to_string(), live_player("p1", "Alpha"));
            let mut beta = live_player("p2", "Beta");
            beta.team = 1;
            players.insert("p2".to_string(), beta);
            session.handle_event(RlEvent::UpdateState {
                match_guid: Some("queue-guid".into()),
                game: GameState {
                    teams: Some(vec![
                        crate::core::models::TeamInfo {
                            score: 0,
                            ..Default::default()
                        },
                        crate::core::models::TeamInfo {
                            score: 0,
                            ..Default::default()
                        },
                    ]),
                    time: 300,
                    is_overtime: false,
                    ball: None,
                    arena: Some("stadium_p".into()),
                    playlist_id: Some(playlist_id),
                    ..Default::default()
                },
                players,
            });
            session.handle_event(RlEvent::MatchEnded {
                winner_team_num: Some(0),
                no_contest: false,
            });

            let result = session.persist_finished_match(&pool).unwrap();
            let conn = crate::core::storage::get_conn(&pool).unwrap();
            conn.query_row(
                "SELECT match_type, playlist FROM matches WHERE id = ?1",
                rusqlite::params![result.match_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap()
        };

        // Casual Doubles.
        let (match_type, playlist) = persist(2);
        assert_eq!(match_type, "casual");
        assert_eq!(playlist.as_deref(), Some("Doubles"));

        // Ranked Standard.
        let (match_type, _) = persist(13);
        assert_eq!(match_type, "ranked");

        // Tournament.
        let (match_type, _) = persist(34);
        assert_eq!(match_type, "tournament");
    }

    /// The idle-finalized stint keeps its real duration: the persisted
    /// window ends at the last event, not when the sweeper ran.
    #[test]
    fn idle_finalized_duration_uses_last_activity() {
        let mut session = solo_training_session();
        // Pretend the stint started 10 minutes ago and went silent 5 minutes ago.
        session.start_time = Some(Utc::now() - chrono::Duration::minutes(10));
        session.last_activity = Some(Utc::now() - chrono::Duration::minutes(5));
        assert!(session.check_training_idle_finalize());
        assert!(session.idle_finalized);

        let pool = {
            let dir = std::env::temp_dir().join(format!(
                "rl-stats-session-training-{}-{}",
                std::process::id(),
                Utc::now().timestamp_nanos_opt().unwrap_or(0)
            ));
            std::fs::create_dir_all(&dir).unwrap();
            crate::core::storage::init_storage(dir.join("test.db")).expect("init storage")
        };
        let result = session.persist_finished_match(&pool).unwrap();
        assert!(result.is_training);
        let conn = crate::core::storage::get_conn(&pool).unwrap();
        let (duration, match_type): (i32, String) = conn
            .query_row(
                "SELECT duration_seconds, match_type FROM matches WHERE id = ?1",
                rusqlite::params![result.match_id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(match_type, "training");
        // 10 minutes elapsed between start and last activity.
        assert_eq!(
            duration, 300,
            "training duration must span start → last activity"
        );
    }

    /// Regression: streams that never emit GoalReplayEnd / RoundStarted /
    /// CountdownBegin between goals left the anchor pointing at the opening
    /// kickoff, so every kickoff goal after the first was missed. Goals now
    /// re-anchor the round, so the goal right after the restart still counts.
    #[test]
    fn kickoff_goal_after_previous_goal_counts_without_round_markers() {
        let mut session = started_session();

        // First goal at 296 (kickoff goal).
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 296 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });
        assert_eq!(kickoff_goals(&session, "p1"), 1);

        // Restart happens but the stream sends only a clock update (no
        // GoalReplayEnd / RoundStarted / CountdownBegin). Goal right after
        // the restart must count as a kickoff goal.
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 292 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p2") });
        assert_eq!(
            kickoff_goals(&session, "p2"),
            1,
            "kickoff goal after a restart without round markers must count"
        );
    }

    fn overtime_state(time: i32, is_overtime: bool) -> RlEvent {
        RlEvent::UpdateState {
            match_guid: Some("guid-ot".into()),
            game: GameState {
                teams: None,
                time,
                is_overtime,
                ball: None,
                arena: Some("stadium_p".into()),
                ..Default::default()
            },
            players: {
                let mut players = HashMap::new();
                players.insert("p1".to_string(), live_player("p1", "Alpha"));
                players.insert("p2".to_string(), live_player("p2", "Beta"));
                players
            },
        }
    }

    /// Overtime kickoff goals must count when GoalReplayEnd anchors the
    /// restart — the game clock sits at 0, so the wall-clock anchor is the
    /// only signal. Previously the goal-time re-anchor pushed the anchor back
    /// past replay + countdown, so no overtime kickoff goal ever counted.
    #[test]
    fn overtime_kickoff_goal_counts_off_replay_end_anchor() {
        let mut session = started_session();
        session.handle_event(overtime_state(0, true));

        // Goal during overtime, then the replay ends and the restart goal
        // comes quickly.
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });
        session.handle_event(RlEvent::GoalReplayEnd);
        session.handle_event(RlEvent::GoalScored { data: scorer("p2") });

        assert_eq!(
            kickoff_goals(&session, "p2"),
            1,
            "overtime goal right after the replay must count as a kickoff goal"
        );
    }

    /// Without any replay anchor in overtime there is no evidence of a
    /// restart, so the goal must not count.
    #[test]
    fn overtime_goal_without_replay_anchor_does_not_count() {
        let mut session = started_session();
        session.handle_event(overtime_state(0, true));
        // Reset the wall anchor so only the goal-time path remains — which is
        // deliberately disabled in overtime.
        session.round_start_wall_time = None;
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(kickoff_goals(&session, "p1"), 0);
    }

    /// The threshold can be updated live when the setting changes.
    #[test]
    fn kickoff_threshold_updates_live() {
        let mut session = started_session();
        session.set_kickoff_threshold_seconds(1);
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 290 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        assert_eq!(
            kickoff_goals(&session, "p1"),
            0,
            "with a 1s threshold a goal 10s in must not count"
        );
    }

    /// GoalScored events persist the game-clock reading for the backfill.
    #[test]
    fn goal_events_carry_the_game_clock() {
        let mut session = started_session();
        session.handle_event(RlEvent::ClockUpdatedSeconds { time: 294 });
        session.handle_event(RlEvent::GoalScored { data: scorer("p1") });

        let (event_type, json, _, clock) = session
            .events
            .iter()
            .find(|(t, _, _, _)| t == "GoalScored")
            .expect("goal event must be recorded");
        assert_eq!(event_type, "GoalScored");
        assert_eq!(*clock, Some(294));
        let value: serde_json::Value = serde_json::from_str(json).expect("goal json must parse");
        assert_eq!(
            value.get("gameTimeRemaining").and_then(|v| v.as_i64()),
            Some(294)
        );
    }
}
