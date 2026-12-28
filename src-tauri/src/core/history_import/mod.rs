//! Matches played before the app was there to record them.
//!
//! Rocket League hands nobody its match history: the only copies left are the
//! replays players saved, on their disk or on ballchasing.com. Each source is
//! read into an [`ImportedMatch`], and `storage::history_import` puts it in the
//! history, or links it to the match the app had already recorded.

use chrono::{DateTime, Utc};
use serde::Serialize;

use crate::core::models::PlayerStats;
use track::Track;

pub mod ballchasing;
mod cars;
pub mod epic_report;
pub mod job;
pub mod replay;
pub mod track;
pub mod watch;

/// `matches.match_type` of a game against people outside the public queues.
pub const PRIVATE_MATCH: &str = "other";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportSource {
    /// A `.replay` file saved by the game.
    Replay,
    Ballchasing,
}

impl ImportSource {
    /// How the database names it.
    pub fn key(self) -> &'static str {
        match self {
            Self::Replay => "replay",
            Self::Ballchasing => "ballchasing",
        }
    }
}

/// An account of a player, whatever way each source writes it.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Account {
    /// First part of a primary id: `Steam`, `Epic`, `PS4`, `Xbox`, `Switch`.
    pub platform: &'static str,
    /// Id within the platform, in lowercase.
    pub uid: String,
}

impl Account {
    pub fn new(platform: &'static str, uid: impl AsRef<str>) -> Self {
        Self {
            platform,
            uid: uid.as_ref().trim().to_lowercase(),
        }
    }

    /// The id the Stats API would give this player.
    pub fn primary_id(&self) -> String {
        format!("{}|{}|0", self.platform, self.uid)
    }
}

/// Id within the platform of a primary id (`Steam|7656…|0`), in lowercase.
pub fn uid_of(primary_id: &str) -> Option<String> {
    let uid = primary_id.split('|').nth(1)?.trim();
    (!uid.is_empty() && uid != "0").then(|| uid.to_lowercase())
}

#[derive(Clone, Debug)]
pub struct ImportedMatch {
    pub source: ImportSource,
    /// Id the source gives this recording. The same match can have several,
    /// one per player who saved it.
    pub source_id: String,
    /// Id the game gives the recording, in uppercase: the same file is known
    /// by it wherever it is.
    pub recording_id: Option<String>,
    /// Id the game gives the match. Replays carry it since late 2024.
    pub guid: Option<String>,
    pub start_time: DateTime<Utc>,
    pub end_time: DateTime<Utc>,
    /// The source only had a local time without its time zone.
    pub time_approximate: bool,
    pub arena: Option<String>,
    pub score_blue: i32,
    pub score_orange: i32,
    pub winner: Option<i32>,
    pub is_overtime: bool,
    pub match_type: &'static str,
    pub playlist: Option<&'static str>,
    pub players: Vec<ImportedPlayer>,
    /// In order. Empty when the source does not say when they were scored.
    pub goals: Vec<ImportedGoal>,
    /// Name of who recorded it, when the source tells.
    pub recorder: Option<String>,
    /// Where everything was, when the source is the recording itself.
    pub track: Option<Track>,
}

#[derive(Clone, Debug)]
pub struct ImportedPlayer {
    pub account: Account,
    pub name: String,
    pub team_num: i32,
    pub stats: PlayerStats,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ImportedGoal {
    /// Position of the scorer in [`ImportedMatch::players`].
    pub scorer: Option<usize>,
    pub scorer_name: String,
    pub team_num: i32,
    pub at: DateTime<Utc>,
    /// Seconds left on the clock.
    pub clock: Option<i32>,
    /// Seconds since the kickoff, `0` when unknown.
    pub goal_time: i32,
    pub is_overtime: bool,
}

/// Why a recording did not become a match.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unusable {
    /// Damaged, or not a replay at all.
    Unreadable,
    /// Training, bots or a mode without two teams.
    NotAMatch,
    /// Saved before the match ended.
    Unfinished,
}

/// Playlist label of a match with `size` players a side.
pub(crate) fn playlist_of_size(size: usize) -> Option<&'static str> {
    match size {
        1 => Some("Duel"),
        2 => Some("Doubles"),
        3 => Some("Standard"),
        4 => Some("Chaos"),
        _ => None,
    }
}

/// Team that won. The scoreboard decides unless the source knows better: who
/// forfeits can be ahead.
pub(crate) fn winner_of(score_blue: i32, score_orange: i32) -> Option<i32> {
    match score_blue.cmp(&score_orange) {
        std::cmp::Ordering::Greater => Some(0),
        std::cmp::Ordering::Less => Some(1),
        std::cmp::Ordering::Equal => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uid_ignores_platform_and_case() {
        assert_eq!(
            uid_of("Epic|B70AABA205564285BA80B143E6F0F56D|0").as_deref(),
            Some("b70aaba205564285ba80b143e6f0f56d")
        );
        assert_eq!(uid_of("Unknown|0|0"), None);
        assert_eq!(uid_of("nothing"), None);
        assert_eq!(Account::new("Steam", " 765 ").primary_id(), "Steam|765|0");
    }
}
