use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Represents a completed match stored in the database.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Match {
    pub id: i64,
    pub guid: String,
    pub start_time: chrono::DateTime<chrono::Utc>,
    pub end_time: Option<chrono::DateTime<chrono::Utc>>,
    pub arena: Option<String>,
    pub score_blue: i32,
    pub score_orange: i32,
    pub winner: Option<i32>, // 0 = blue, 1 = orange, None = no result (see `status`)
    pub is_online: bool,
    pub is_overtime: bool,
    pub duration_seconds: i32,
    pub match_type: Option<String>,
    pub playlist: Option<String>,
    /// Post-match self-reported mood (`very_happy` | `happy` | `neutral` |
    /// `angry` | `very_angry`), `None` when the player never rated the match.
    /// Added in migration v22; defaults to `None` for old rows.
    #[serde(default)]
    pub mood: Option<String>,
    /// Free-form user notes (migration v27).
    #[serde(default)]
    pub notes: Option<String>,
    /// User tags stored as a JSON array string (migration v27).
    #[serde(default)]
    pub tags: Vec<String>,
    /// Match lifecycle outcome (migration v31): `completed` (a winner was
    /// recorded), `draw` (ran its course with no winner), or `cancelled`
    /// (aborted before producing a result — never really started or quit
    /// early). Cancelled matches stay in history but are excluded from every
    /// analytic aggregate.
    #[serde(default = "default_match_status")]
    pub status: String,
}

fn default_match_status() -> String {
    MATCH_STATUS_COMPLETED.to_string()
}

pub const MATCH_STATUS_COMPLETED: &str = "completed";
pub const MATCH_STATUS_DRAW: &str = "draw";
pub const MATCH_STATUS_CANCELLED: &str = "cancelled";

/// Wall-clock duration a no-winner match must reach to be treated as a real
/// draw instead of a cancelled/abandoned game. Regulation is 300s plus replay
/// time; anything that ended well short of that without a winner never
/// produced a result.
pub const DRAW_MIN_DURATION_SECONDS: i32 = 280;

/// Whether a stored winner is the `-1` of a match the game called off. Versions
/// up to 4.3 kept it as is, so it still comes in backups and from the cloud.
pub fn is_no_contest(winner: Option<i64>) -> bool {
    winner.is_some_and(|team| !matches!(team, 0 | 1))
}

/// Derive the stored `matches.status` from the recorded outcome fields.
///
/// A match with a winner is `completed`. Without a winner the only
/// legitimate draw is a tied scoreboard after roughly a full regulation
/// period (overtime-disabled private matches); everything else — a lobby
/// cancelled before kickoff or a game abandoned mid-play — is `cancelled`
/// and must not count as a played match in analytics.
pub fn derive_match_status(
    winner: Option<i32>,
    score_blue: i32,
    score_orange: i32,
    duration_seconds: i32,
) -> &'static str {
    if winner.is_some() {
        MATCH_STATUS_COMPLETED
    } else if score_blue == score_orange && duration_seconds >= DRAW_MIN_DURATION_SECONDS {
        MATCH_STATUS_DRAW
    } else {
        MATCH_STATUS_CANCELLED
    }
}

/// Represents a player in a match.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Player {
    pub id: i64,
    pub primary_id: String,
    pub name: String,
    pub team_num: i32,
    pub stats: PlayerStats,
}

/// Accumulated statistics for a player during a match.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PlayerStats {
    pub score: i32,
    pub goals: i32,
    pub shots: i32,
    pub assists: i32,
    pub saves: i32,
    pub touches: i32,
    pub car_touches: i32,
    pub demos: i32,
    /// Top speed of the match in km/h. Only means something with `telemetry`:
    /// without it, it is `0` or the last reading an older version kept.
    pub speed: f64,
    /// Average boost of the match, 0-100. Same caveat as `speed`.
    pub boost: i32,
    pub mmr: Option<i32>,
    pub kickoff_goals: i32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head_to_head: Option<HeadToHeadRecord>,
    /// Car body, as the game names the asset but in lowercase (`body_octane`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub car: Option<String>,
    /// `None` when the game never showed this player's car (rivals) or the
    /// match was recorded by an older version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub telemetry: Option<PlayerTelemetry>,
    /// Every hit on the ball, in order.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hits: Vec<BallHit>,
}

/// What a player's car did during one match, measured while the ball was in
/// play. The game only reports cars of the local player's team, or everybody's
/// when spectating.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PlayerTelemetry {
    /// Seconds with the car on the field; every other `seconds` is part of it.
    pub seconds: f64,
    /// km/h.
    pub avg_speed: f64,
    /// Metres.
    pub distance: f64,
    pub supersonic_seconds: f64,
    pub air_seconds: f64,
    pub boost_used: i32,
    pub boost_collected: i32,
    pub empty_seconds: f64,
    pub full_seconds: f64,
}

/// One hit on the ball. Stored as a plain array because a match has hundreds:
/// `[x, y, z, speed before, speed after, clock, at]`, in game units and km/h.
/// The clock is `null` in overtime, where the game stops it. `at` is when, in
/// tenths of a second since the match started: it puts the hits of all the
/// players in order.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BallHit(
    pub i32,
    pub i32,
    pub i32,
    pub i32,
    pub i32,
    pub Option<i32>,
    /// `None` in the hits of 4.4.0, which did not keep it.
    #[serde(default)]
    pub Option<i32>,
);

/// Live player data as received from UpdateState events.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LivePlayer {
    #[serde(default)]
    pub id: String,
    pub name: String,
    pub team: i32,
    pub score: i32,
    pub goals: i32,
    pub shots: i32,
    pub assists: i32,
    pub saves: i32,
    pub touches: i32,
    pub car_touches: i32,
    pub demos: i32,
    /// km/h. `None` when the game does not show this player's car, which is
    /// every rival unless spectating.
    #[serde(default)]
    pub speed: Option<f64>,
    /// 0-100. `None` like `speed`.
    #[serde(default)]
    pub boost: Option<i32>,
    pub kickoff_goals: i32,
    /// Index of the player in the match; events identify players by it.
    #[serde(default)]
    pub shortcut: i32,
    /// See [`PlayerStats::car`].
    #[serde(default)]
    pub car: Option<String>,
    #[serde(skip)]
    pub airborne: bool,
    #[serde(skip)]
    pub supersonic: bool,
    #[serde(skip)]
    pub demolished: bool,
}

/// Ball state from the API.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BallState {
    pub location: Option<Vec<f64>>,
    pub speed: f64,
    /// Team that last touched the ball (`0` blue, `1` orange), when the
    /// stream reports `Ball.TeamNum`. Drives the possession indicator on
    /// overlays. `None` when absent.
    #[serde(default)]
    pub team_num: Option<i32>,
}

/// Game state from UpdateState.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GameState {
    pub teams: Option<Vec<TeamInfo>>,
    pub time: i32,
    pub is_overtime: bool,
    pub ball: Option<BallState>,
    pub arena: Option<String>,
    /// The snapshot shows a replay: the one after a goal or a saved one.
    #[serde(default)]
    pub is_replay: bool,
    /// Somebody won: the match is over and only its podium is left.
    #[serde(default)]
    pub has_winner: bool,
    /// Player currently being observed, when the stream reports it.
    pub target: Option<LiveTarget>,
    /// Numeric playlist id reported by the official Stats API (`Game.PlaylistId`).
    /// This is the authoritative playlist for the current match, unlike the
    /// team-size inference that used to be the only source.
    pub playlist_id: Option<i32>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamInfo {
    pub score: i32,
    /// Team name reported by the API (`Game.Teams[].Name`, e.g. "Blue").
    #[serde(default)]
    pub name: String,
    /// Team index (0 = Blue, 1 = Orange).
    #[serde(default)]
    pub team_num: i32,
    /// Primary color as a hex string without `#` (`Game.Teams[].ColorPrimary`).
    #[serde(default)]
    pub color_primary: String,
    /// Secondary color as a hex string without `#`.
    #[serde(default)]
    pub color_secondary: String,
}

/// The vehicle the observer is currently watching (`Game.Target`).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveTarget {
    pub name: String,
    pub team_num: i32,
    pub shortcut: i32,
}

/// Current live match state held in memory.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct LiveMatchState {
    pub match_guid: Option<String>,
    pub arena: Option<String>,
    pub is_online: bool,
    pub is_overtime: bool,
    pub time_remaining: i32,
    pub score_blue: i32,
    pub score_orange: i32,
    pub players: Vec<LivePlayer>,
    pub ball_speed: f64,
    pub player_count: usize,
    pub match_type: Option<String>,
    pub last_touch_team: Option<i32>,
    /// Team names/colors reported by the API (Blue first, Orange second).
    #[serde(default)]
    pub teams: Vec<TeamInfo>,
    /// Player the observer camera is following, for the focused-player card.
    #[serde(default)]
    pub target: Option<LiveTarget>,
    /// Numeric playlist id from the Stats API, when the stream reports it.
    pub playlist_id: Option<i32>,
    /// Seconds since the current solo (Free Play) session started. `None`
    /// during real matches; the UI shows it as a live training timer so the
    /// player can see the stint that will be persisted when they leave.
    #[serde(default)]
    pub training_elapsed_seconds: Option<i64>,
    /// The player is watching a saved replay, so nothing here is being played.
    #[serde(default)]
    pub is_replay: bool,
}

/// Represents a statfeed event payload (e.g., "Shot on Goal", "Save").
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatfeedEventData {
    pub event_name: String,
    pub main_target: StatfeedTarget,
    pub secondary_target: Option<StatfeedTarget>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatfeedTarget {
    pub id: String,
    pub name: String,
    pub team_num: i32,
    /// Per-match unique player index reported by the Stats API (`Shortcut`).
    /// It is the only stable intra-match identifier real `GoalScored` events
    /// carry (they ship no `PrimaryId`), so it is used to attribute goals when
    /// the player id is missing.
    #[serde(default)]
    pub shortcut: i32,
}

/// Represents a goal scored event.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GoalScoredData {
    pub scorer: StatfeedTarget,
    pub assister: Option<StatfeedTarget>,
    /// `GoalTime` from the Stats API: seconds elapsed in the round that just
    /// ended (kickoff → goal). A value within the kickoff threshold is direct
    /// proof the goal came off the restart, with no anchor bookkeeping needed.
    /// `0` means the stream did not report it (or it is a replay artifact).
    #[serde(default)]
    pub goal_time: i32,
    /// Ball speed at the goal, in km/h.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ball_speed: Option<f64>,
    /// Where the ball went in: `[x, y, z]` in game units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<Vec<f64>>,
    /// Last player to touch the ball. Not the scorer on a deflection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_touch: Option<StatfeedTarget>,
}

/// One or more players hitting the ball at once.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BallHitData {
    pub players: Vec<StatfeedTarget>,
    /// km/h before and after the hit.
    pub pre_speed: f64,
    pub post_speed: f64,
    pub location: Option<Vec<f64>>,
}

/// All possible Rocket League Stats API events.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "event")]
pub enum RlEvent {
    #[serde(rename = "UpdateState")]
    UpdateState {
        match_guid: Option<String>,
        game: GameState,
        #[serde(default)]
        players: HashMap<String, LivePlayer>,
    },
    #[serde(rename = "BallHit")]
    BallHit { data: BallHitData },
    #[serde(rename = "GoalScored")]
    GoalScored { data: GoalScoredData },
    #[serde(rename = "StatfeedEvent")]
    StatfeedEvent { data: StatfeedEventData },
    #[serde(rename = "MatchCreated")]
    MatchCreated,
    #[serde(rename = "MatchInitialized")]
    MatchInitialized,
    #[serde(rename = "MatchEnded")]
    MatchEnded {
        winner_team_num: Option<i32>,
        /// The game called it off: it counts for nobody.
        #[serde(default)]
        no_contest: bool,
    },
    #[serde(rename = "MatchPaused")]
    MatchPaused,
    #[serde(rename = "MatchUnpaused")]
    MatchUnpaused,
    #[serde(rename = "RoundStarted")]
    RoundStarted,
    #[serde(rename = "ClockUpdatedSeconds")]
    ClockUpdatedSeconds { time: i32 },
    #[serde(rename = "CountdownBegin")]
    CountdownBegin,
    #[serde(rename = "CrossbarHit")]
    CrossbarHit { data: CrossbarHitData },
    #[serde(rename = "GoalReplayStart")]
    GoalReplayStart,
    #[serde(rename = "GoalReplayEnd")]
    GoalReplayEnd,
    #[serde(rename = "GoalReplayWillEnd")]
    GoalReplayWillEnd,
    #[serde(rename = "MatchDestroyed")]
    MatchDestroyed,
    #[serde(rename = "PodiumStart")]
    PodiumStart,
    #[serde(rename = "ReplayCreated")]
    ReplayCreated,
    /// Catch-all for unknown or future events.
    #[serde(other)]
    Unknown,
}

/// Raw wrapper to inspect the event name before full parsing.
#[derive(Clone, Debug, Deserialize)]
pub struct RawRlEvent {
    pub event: String,
    #[serde(flatten)]
    pub extra: serde_json::Value,
}

/// Match event stored for replay/history.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct MatchEvent {
    pub id: i64,
    pub match_id: i64,
    pub event_type: String,
    pub event_data: String,
    pub occurred_at: chrono::DateTime<chrono::Utc>,
}

/// Daily rollup for analytics.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct DailyRollup {
    pub date: String,
    pub matches_played: i32,
    pub wins: i32,
    pub losses: i32,
    pub goals_scored: i32,
    pub goals_conceded: i32,
    pub total_shots: i32,
    pub total_saves: i32,
    pub avg_duration_seconds: i32,
    pub total_demos: i32,
    pub total_assists: i32,
    pub avg_score: i32,
    pub kickoff_goals_scored: i32,
    pub kickoff_goals_conceded: i32,
}

/// Data for CrossbarHit events.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrossbarHitData {
    pub player: StatfeedTarget,
    /// km/h.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ball_speed: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub location: Option<Vec<f64>>,
}

/// Session summary generated when a match ends.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SessionSummary {
    pub match_guid: String,
    pub duration_seconds: i32,
    pub score_blue: i32,
    pub score_orange: i32,
    pub winner: Option<i32>,
    #[serde(default)]
    pub local_primary_id: Option<String>,
    #[serde(default)]
    pub local_team_num: Option<i32>,
    pub players: Vec<Player>,
    pub match_type: Option<String>,
    /// Match lifecycle outcome; `completed` for summaries written before the
    /// `status` concept existed.
    #[serde(default = "default_match_status")]
    pub status: String,
    pub kickoff_goals_scored: i32,
    pub kickoff_goals_conceded: i32,
}

/// Head-to-head record between the local player and another player.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct HeadToHeadRecord {
    pub wins_against: i32,
    pub losses_against: i32,
    pub wins_together: i32,
    pub losses_together: i32,
}

/// Connection status for the ingestor.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ConnectionStatus {
    pub connected: bool,
    pub address: String,
    pub last_error: Option<String>,
    pub reconnect_attempts: u32,
    pub game_running: bool,
}

/// Camera settings preset section.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CameraSettings {
    pub fov: i32,
    pub height: i32,
    pub angle: f64,
    pub distance: i32,
    pub stiffness: f64,
    pub swivel_speed: f64,
    pub transition_speed: f64,
    pub ball_camera: String,
    pub camera_shake: String,
}

/// Control settings preset section.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ControlSettings {
    pub powerslide: String,
    pub air_roll_left: String,
    pub air_roll_right: String,
    pub boost: String,
    pub jump: String,
    pub ball_cam: String,
    pub brake: String,
    pub throttle: String,
}

/// Deadzone settings preset section.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeadzoneSettings {
    pub deadzone_shape: String,
    pub deadzone: f64,
    pub dodge_deadzone: f64,
    pub aerial_sensitivity: f64,
    pub steering_sensitivity: f64,
}

/// Hardware settings preset section.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareSettings {
    pub controller: String,
    pub monitor: String,
    pub headset: String,
}

/// User-defined preset containing camera, control, deadzone and hardware settings.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPreset {
    pub id: i64,
    pub name: String,
    pub description: Option<String>,
    pub camera: Option<CameraSettings>,
    pub controls: Option<ControlSettings>,
    pub deadzone: Option<DeadzoneSettings>,
    pub hardware: Option<HardwareSettings>,
    pub created_at: String,
    pub updated_at: String,
}

/// Input for creating or updating a user preset (used by commands).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UserPresetInput {
    pub id: Option<i64>,
    pub name: String,
    pub description: Option<String>,
    pub camera: Option<CameraSettings>,
    pub controls: Option<ControlSettings>,
    pub deadzone: Option<DeadzoneSettings>,
    pub hardware: Option<HardwareSettings>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn winner_means_completed_regardless_of_duration() {
        assert_eq!(
            derive_match_status(Some(0), 1, 0, 30),
            MATCH_STATUS_COMPLETED
        );
        assert_eq!(
            derive_match_status(Some(1), 0, 0, 0),
            MATCH_STATUS_COMPLETED
        );
    }

    #[test]
    fn tied_full_length_game_without_winner_is_a_draw() {
        assert_eq!(
            derive_match_status(None, 2, 2, DRAW_MIN_DURATION_SECONDS),
            MATCH_STATUS_DRAW
        );
        assert_eq!(derive_match_status(None, 0, 0, 300), MATCH_STATUS_DRAW);
    }

    #[test]
    fn short_or_zero_length_game_without_winner_is_cancelled() {
        assert_eq!(derive_match_status(None, 0, 0, 0), MATCH_STATUS_CANCELLED);
        assert_eq!(
            derive_match_status(None, 0, 0, DRAW_MIN_DURATION_SECONDS - 1),
            MATCH_STATUS_CANCELLED
        );
        // Abandoned mid-game with an untied score still never produced a result.
        assert_eq!(derive_match_status(None, 1, 0, 120), MATCH_STATUS_CANCELLED);
    }
}
