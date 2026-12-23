//! Matches uploaded to ballchasing.com, through its public API
//! (<https://ballchasing.com/doc/api>) and with the player's own key.
//!
//! Whoever uploads a replay makes it searchable by any of its players, so the
//! site can have matches the player never saved.

use std::time::Duration;

use chrono::{DateTime, TimeZone, Utc};
use reqwest::header::{HeaderValue, AUTHORIZATION, RETRY_AFTER};
use reqwest::StatusCode;
use serde::de::DeserializeOwned;
use serde::Deserialize;

use super::cars::body_asset;
use super::{
    playlist_of_size, winner_of, Account, ImportSource, ImportedMatch, ImportedPlayer, Unusable,
    PRIVATE_MATCH,
};
use crate::core::models::{PlayerStats, PlayerTelemetry};

pub const API: &str = "https://ballchasing.com/api";

/// Why the site did not answer what was asked.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Refusal {
    InvalidKey,
    /// The site restricted the account: insisting is what it asks not to do.
    Blocked,
    /// Too many calls, come back after this long.
    TooMany(Duration),
    /// Deleted or made private since it was listed.
    Gone,
    /// No connection, or the site is having trouble.
    Unreachable(String),
}

pub struct Client {
    http: reqwest::Client,
    api: String,
    key: HeaderValue,
    /// Between calls. The free tier gets two a second.
    pub pause: Duration,
}

impl Client {
    pub fn new(api: &str, key: &str) -> Result<Self, Refusal> {
        let mut key = HeaderValue::from_str(key.trim()).map_err(|_| Refusal::InvalidKey)?;
        if key.is_empty() {
            return Err(Refusal::InvalidKey);
        }
        key.set_sensitive(true);
        let http = reqwest::Client::builder()
            .user_agent(concat!("rl-stats/", env!("CARGO_PKG_VERSION")))
            .timeout(Duration::from_secs(30))
            .build()
            .map_err(unreachable)?;
        Ok(Self {
            http,
            api: api.to_string(),
            key,
            pause: Duration::from_millis(550),
        })
    }

    /// Who the key belongs to.
    pub async fn owner(&self) -> Result<Owner, Refusal> {
        self.get(&format!("{}/", self.api)).await
    }

    /// First page with the replays an account appears in, latest match first.
    pub fn search(&self, account: &str) -> String {
        let query = form_urlencoded::Serializer::new(String::new())
            .append_pair("player-id", account)
            .append_pair("count", "200")
            .append_pair("sort-by", "replay-date")
            .finish();
        format!("{}/replays?{query}", self.api)
    }

    pub async fn page(&self, url: &str) -> Result<Page, Refusal> {
        let mut page: Page = self.get(url).await?;
        // It comes from the answer, and the key goes wherever it points.
        page.next = page.next.filter(|next| next.starts_with(&self.api));
        Ok(page)
    }

    pub async fn replay(&self, id: &str) -> Result<Replay, Refusal> {
        self.get(&format!("{}/replays/{id}", self.api)).await
    }

    async fn get<T: DeserializeOwned>(&self, url: &str) -> Result<T, Refusal> {
        let answer = self
            .http
            .get(url)
            .header(AUTHORIZATION, self.key.clone())
            .send()
            .await
            .map_err(unreachable)?;
        match answer.status() {
            StatusCode::UNAUTHORIZED => Err(Refusal::InvalidKey),
            StatusCode::FORBIDDEN => Err(Refusal::Blocked),
            StatusCode::NOT_FOUND => Err(Refusal::Gone),
            StatusCode::TOO_MANY_REQUESTS => {
                let seconds = answer
                    .headers()
                    .get(RETRY_AFTER)
                    .and_then(|value| value.to_str().ok()?.parse().ok())
                    .unwrap_or(60);
                // The site rounds it down.
                Err(Refusal::TooMany(Duration::from_secs(seconds + 1)))
            }
            status if status.is_success() => answer.json().await.map_err(unreachable),
            status => Err(Refusal::Unreachable(status.to_string())),
        }
    }
}

fn unreachable(error: reqwest::Error) -> Refusal {
    Refusal::Unreachable(error.without_url().to_string())
}

/// How the site searches for a player, or `None` when it cannot: it knows
/// PlayStation accounts by name.
pub fn search_id(primary_id: &str) -> Option<String> {
    let mut parts = primary_id.split('|');
    let platform = parts.next()?.to_lowercase();
    let uid = parts.next()?.trim();
    (matches!(platform.as_str(), "steam" | "epic" | "xbox" | "switch")
        && !uid.is_empty()
        && uid != "0")
        .then(|| format!("{platform}:{uid}"))
}

#[derive(Debug, Deserialize)]
pub struct Owner {
    pub steam_id: String,
    pub name: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Page {
    pub list: Vec<Listed>,
    pub next: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct Listed {
    pub id: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Replay {
    id: String,
    status: String,
    rocket_league_id: Option<String>,
    match_guid: Option<String>,
    recorder: Option<String>,
    map_code: Option<String>,
    match_type: String,
    playlist_id: String,
    duration: f64,
    overtime: bool,
    date: String,
    date_has_timezone: bool,
    blue: Team,
    orange: Team,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Team {
    players: Vec<Player>,
    stats: TeamStats,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct TeamStats {
    core: Core,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Player {
    name: String,
    id: PlayerId,
    car_id: Option<u32>,
    stats: Stats,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct PlayerId {
    platform: String,
    id: String,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Stats {
    core: Core,
    boost: Boost,
    movement: Movement,
    demo: Demo,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Core {
    score: f64,
    goals: f64,
    assists: f64,
    saves: f64,
    shots: f64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Boost {
    /// Used per minute.
    bpm: f64,
    avg_amount: f64,
    amount_collected: f64,
    time_zero_boost: f64,
    time_full_boost: f64,
}

/// Speeds in units per second and distances in units, of which a metre has 100.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Movement {
    avg_speed: f64,
    total_distance: f64,
    time_slow_speed: f64,
    time_boost_speed: f64,
    time_supersonic_speed: f64,
    time_low_air: f64,
    time_high_air: f64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct Demo {
    inflicted: f64,
}

impl Replay {
    /// Uploaded so recently that the site has not read it yet.
    pub fn is_pending(&self) -> bool {
        self.status == "pending"
    }

    /// `tz` is for the replays that only have a local time.
    pub fn read<Tz: TimeZone>(self, tz: &Tz) -> Result<ImportedMatch, Unusable> {
        if self.status != "ok" {
            return Err(Unusable::Unreadable);
        }
        let date = DateTime::parse_from_rfc3339(&self.date).map_err(|_| Unusable::Unreadable)?;
        let end_time = if self.date_has_timezone {
            date.with_timezone(&Utc)
        } else {
            tz.from_local_datetime(&date.naive_local())
                .earliest()
                .map_or_else(|| date.to_utc(), |date| date.to_utc())
        };
        let blue = read_team(&self.blue, 0);
        let orange = read_team(&self.orange, 1);
        let (match_type, playlist) = queue(&self.playlist_id, blue.len().max(orange.len()))
            .filter(|_| self.match_type != "Offline")
            .ok_or(Unusable::NotAMatch)?;
        if blue.is_empty() || orange.is_empty() {
            return Err(Unusable::NotAMatch);
        }
        let score_blue = self.blue.stats.core.goals as i32;
        let score_orange = self.orange.stats.core.goals as i32;
        let known = |id: Option<String>| id.filter(|id| !id.is_empty());
        Ok(ImportedMatch {
            source: ImportSource::Ballchasing,
            source_id: self.id,
            recording_id: known(self.rocket_league_id).map(|id| id.to_uppercase()),
            guid: known(self.match_guid).map(|guid| guid.to_uppercase()),
            start_time: end_time - chrono::Duration::seconds(self.duration as i64),
            end_time,
            time_approximate: !self.date_has_timezone,
            arena: known(self.map_code).map(|map| map.to_lowercase()),
            score_blue,
            score_orange,
            // The site does not say who forfeited.
            winner: winner_of(score_blue, score_orange),
            is_overtime: self.overtime,
            match_type,
            playlist,
            players: blue.into_iter().chain(orange).collect(),
            goals: Vec::new(),
            track: None,
            recorder: known(self.recorder),
        })
    }
}

fn queue(playlist: &str, players_a_side: usize) -> Option<(&'static str, Option<&'static str>)> {
    Some(match playlist {
        "season" | "offline" => return None,
        "private" | "local-lobby" => (PRIVATE_MATCH, playlist_of_size(players_a_side)),
        "unranked-duels" => ("casual", Some("Duel")),
        "unranked-doubles" => ("casual", Some("Doubles")),
        "unranked-standard" => ("casual", Some("Standard")),
        "unranked-chaos" => ("casual", Some("Chaos")),
        "ranked-duels" => ("ranked", Some("Duel")),
        "ranked-doubles" => ("ranked", Some("Doubles")),
        "ranked-standard" | "ranked-solo-standard" => ("ranked", Some("Standard")),
        "ranked-hoops" => ("ranked", Some("Hoops")),
        "ranked-rumble" => ("ranked", Some("Rumble")),
        "ranked-dropshot" => ("ranked", Some("Dropshot")),
        "ranked-snowday" => ("ranked", Some("Snowday")),
        "tournament" => ("tournament", Some("Tournament")),
        "hoops" => ("casual", Some("Hoops")),
        "rumble" => ("casual", Some("Rumble")),
        "dropshot" => ("casual", Some("Dropshot")),
        "snowday" => ("casual", Some("Snowday")),
        "heatseeker" => ("casual", Some("Heatseeker")),
        "" => ("other", playlist_of_size(players_a_side)),
        // The modes that come and go.
        _ => ("casual", None),
    })
}

fn read_team(team: &Team, team_num: i32) -> Vec<ImportedPlayer> {
    let mut players: Vec<ImportedPlayer> = Vec::new();
    for player in &team.players {
        let platform = match player.id.platform.as_str() {
            "steam" => "Steam",
            "epic" => "Epic",
            "ps4" => "PS4",
            "xbox" => "Xbox",
            "switch" => "Switch",
            // Bots have no account.
            _ => continue,
        };
        let account = Account::new(platform, &player.id.id);
        // Split screen: the guest plays with the same account.
        if players.iter().any(|other| other.account == account) {
            continue;
        }
        let core = &player.stats.core;
        players.push(ImportedPlayer {
            account,
            name: player.name.clone(),
            team_num,
            stats: PlayerStats {
                score: core.score as i32,
                goals: core.goals as i32,
                assists: core.assists as i32,
                saves: core.saves as i32,
                shots: core.shots as i32,
                demos: player.stats.demo.inflicted as i32,
                boost: player.stats.boost.avg_amount.round() as i32,
                car: player.car_id.and_then(body_asset),
                telemetry: telemetry_of(&player.stats),
                ..Default::default()
            },
        });
    }
    players
}

fn telemetry_of(
    Stats {
        boost, movement, ..
    }: &Stats,
) -> Option<PlayerTelemetry> {
    let seconds =
        movement.time_slow_speed + movement.time_boost_speed + movement.time_supersonic_speed;
    (seconds > 0.0).then(|| PlayerTelemetry {
        seconds,
        avg_speed: movement.avg_speed * 0.036,
        distance: movement.total_distance / 100.0,
        supersonic_seconds: movement.time_supersonic_speed,
        air_seconds: movement.time_low_air + movement.time_high_air,
        boost_used: (boost.bpm * seconds / 60.0).round() as i32,
        boost_collected: boost.amount_collected.round() as i32,
        empty_seconds: boost.time_zero_boost,
        full_seconds: boost.time_full_boost,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn searches_by_account() {
        assert_eq!(search_id("Steam|765|0").as_deref(), Some("steam:765"));
        assert_eq!(search_id("Epic|AbC|0").as_deref(), Some("epic:AbC"));
        // By number there is no way to find them.
        assert_eq!(search_id("PS4|1983|0"), None);
        assert_eq!(search_id("Unknown|0|0"), None);
        assert_eq!(search_id(""), None);
    }

    #[test]
    fn keys_that_cannot_be_sent_are_not_valid() {
        for key in ["", "  ", "a\nb"] {
            assert_eq!(Client::new(API, key).err(), Some(Refusal::InvalidKey));
        }
        let client = Client::new(API, " key ").unwrap();
        assert!(!format!("{:?}", client.key).contains("key"));
        assert_eq!(
            client.search("steam:765"),
            "https://ballchasing.com/api/replays?player-id=steam%3A765&count=200&sort-by=replay-date"
        );
    }

    #[test]
    fn every_queue_of_the_site_has_a_place() {
        assert_eq!(
            queue("ranked-solo-standard", 3),
            Some(("ranked", Some("Standard")))
        );
        assert_eq!(queue("unranked-chaos", 4), Some(("casual", Some("Chaos"))));
        assert_eq!(queue("private", 1), Some((PRIVATE_MATCH, Some("Duel"))));
        assert_eq!(queue("spike-rush", 3), Some(("casual", None)));
        assert_eq!(queue("offline", 2), None);
    }
}
