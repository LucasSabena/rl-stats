//! Reads a match out of a replay file saved by the game (`.replay`).
//!
//! The header has the score and the stats of each player. What it lacks comes
//! from the recording itself: the queue, overtime, touches, demolitions, and
//! the Epic accounts, which headers left out between 2020 and 2024.

use std::collections::{HashMap, HashSet};

use boxcars::{ActorId, Attribute, HeaderProp, ParserBuilder, RemoteId, Replay};
use chrono::{DateTime, Duration, NaiveDateTime, TimeZone, Utc};

use super::cars::body_asset;
use super::track::read_track;
use super::{
    playlist_of_size, winner_of, Account, ImportSource, ImportedGoal, ImportedMatch,
    ImportedPlayer, Unusable, PRIVATE_MATCH,
};
use crate::core::mmr::playlists::{match_type_from_playlist_id, playlist_id_to_match_label};
use crate::core::models::PlayerStats;

/// `tz` is where the replay was saved: its date is a local time.
pub fn read_replay<Tz: TimeZone>(data: &[u8], tz: &Tz) -> Result<ImportedMatch, Unusable> {
    let replay = ParserBuilder::new(data)
        .on_error_check_crc()
        .ignore_network_data_on_error()
        .parse()
        .map_err(|_| Unusable::Unreadable)?;
    let header = Header(&replay.properties);
    let recording = Recording::read(&replay);

    let id = header
        .text("Id")
        .ok_or(Unusable::Unreadable)?
        .to_uppercase();
    let saved_at = header
        .text("Date")
        .and_then(parse_date)
        .ok_or(Unusable::Unreadable)?;

    let mut players = read_players(&header, &recording);
    let side = |team| players.iter().filter(|p| p.team_num == team).count();
    let (match_type, playlist) = queue(
        header.text("MatchType").unwrap_or_default(),
        recording.playlist_id,
        header.int("TeamSize"),
        side(0).max(side(1)),
    )
    .ok_or(Unusable::NotAMatch)?;
    // Someone else has the rest of the match, or nobody does: the stats are
    // written when it ends.
    if header.flag("bIsUnfinishedMatchReplay") || players.is_empty() {
        return Err(Unusable::Unfinished);
    }
    // Online, bots take the place of rivals who leave. In a private lobby a
    // side without people is practice.
    if match_type == PRIVATE_MATCH && (side(0) == 0 || side(1) == 0) {
        return Err(Unusable::NotAMatch);
    }

    let played = header
        .float("TotalSecondsPlayed")
        .unwrap_or(recording.seconds)
        .max(0.0)
        .round() as i64;
    let epoch = header.long("MatchStartEpoch").map(|epoch| epoch as i64);
    let (start_time, end_time) =
        match_times(saved_at, epoch, played, tz).ok_or(Unusable::Unreadable)?;

    let score_blue = header.int("Team0Score").unwrap_or(0);
    let score_orange = header.int("Team1Score").unwrap_or(0);
    let winner = if recording.no_contest {
        None
    } else if header.flag("bForfeit") {
        // The header leaves zeros out, so no winner is the blue team.
        Some(header.int("WinningTeam").unwrap_or(0))
    } else {
        winner_of(score_blue, score_orange)
    };

    let arena = header.text("MapName").map(str::to_lowercase);
    // Other pitches have their own shape: nothing could be drawn on this one.
    let has_usual_pitch = !arena.as_deref().is_some_and(|arena| {
        ["hoops", "shattershot", "throwback"]
            .iter()
            .any(|other| arena.starts_with(other))
    });
    let goal_frames: Vec<_> = header
        .rows("Goals")
        .iter()
        .filter_map(|goal| {
            let scorer = scorer_of(goal, &players);
            Some((
                usize::try_from(goal.int("frame")?).ok()?,
                scorer,
                goal.int("PlayerTeam").unwrap_or(0),
            ))
        })
        .collect();
    let recorded = has_usual_pitch
        .then(|| read_track(&replay, &players, &goal_frames))
        .flatten();
    let track = recorded.map(|recorded| {
        for (player, measured) in players.iter_mut().zip(recorded.measured) {
            player.stats.speed = measured.top_speed;
            player.stats.boost = measured.avg_boost;
            player.stats.telemetry = measured.telemetry;
            player.stats.hits = measured.hits;
        }
        recorded.track
    });

    Ok(ImportedMatch {
        source: ImportSource::Replay,
        source_id: id.clone(),
        recording_id: Some(id),
        guid: header
            .text("MatchGUID")
            .or_else(|| header.text("MatchGuid"))
            .or(recording.guid.as_deref())
            .filter(|guid| !guid.is_empty())
            .map(str::to_uppercase),
        start_time,
        end_time,
        time_approximate: false,
        arena,
        score_blue,
        score_orange,
        winner,
        is_overtime: recording.overtime_frame.is_some(),
        match_type,
        playlist,
        goals: read_goals(&header, &recording, &players, start_time),
        players,
        track,
        recorder: header.text("PlayerName").map(str::to_string),
    })
}

/// Properties of a replay header. The game leaves out the ones worth zero.
struct Header<'a>(&'a [(String, HeaderProp)]);

impl<'a> Header<'a> {
    fn get(&self, name: &str) -> Option<&'a HeaderProp> {
        self.0
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    }

    fn text(&self, name: &str) -> Option<&'a str> {
        self.get(name)?.as_string()
    }

    fn int(&self, name: &str) -> Option<i32> {
        self.get(name)?.as_i32()
    }

    fn long(&self, name: &str) -> Option<u64> {
        self.get(name)?.as_u64()
    }

    fn float(&self, name: &str) -> Option<f32> {
        self.get(name)?.as_float()
    }

    fn flag(&self, name: &str) -> bool {
        self.get(name)
            .and_then(HeaderProp::as_bool)
            .unwrap_or(false)
    }

    fn rows(&self, name: &str) -> Vec<Header<'a>> {
        self.get(name)
            .and_then(HeaderProp::as_array)
            .map(|rows| rows.iter().map(|row| Header(row)).collect())
            .unwrap_or_default()
    }

    /// The account of a `PlayerStats` row, unless the header left it out.
    fn account(&self) -> Option<Account> {
        let platform = match self.get("Platform") {
            Some(HeaderProp::Byte { value, .. }) => value.as_deref(),
            _ => None,
        };
        let id = self.long("OnlineID").filter(|id| *id != 0);
        let number = |platform| id.map(|id| Account::new(platform, id.to_string()));
        let playstation = || Some(playstation(id.unwrap_or(0), self.text("Name")?));
        match platform {
            Some("OnlinePlatform_Steam") => number("Steam"),
            Some("OnlinePlatform_PS4") => playstation(),
            Some("OnlinePlatform_Dingo") => number("Xbox"),
            Some("OnlinePlatform_NNX") => number("Switch"),
            Some("OnlinePlatform_Epic") => {
                let HeaderProp::Struct { fields, .. } = self.get("PlayerID")? else {
                    return None;
                };
                Header(fields)
                    .text("EpicAccountId")
                    .filter(|id| !id.is_empty())
                    .map(|id| Account::new("Epic", id))
            }
            // The first replays do not name the platform.
            None if id.is_some_and(is_steam_id) => number("Steam"),
            None => playstation(),
            Some(_) => None,
        }
    }
}

fn is_steam_id(id: u64) -> bool {
    id >> 32 == 0x0110_0001
}

/// The first replays gave every PlayStation account the same number, and told
/// them apart by name.
fn playstation(id: u64, name: &str) -> Account {
    if id > 1 {
        Account::new("PS4", id.to_string())
    } else {
        Account::new("PS4", name)
    }
}

fn parse_date(text: &str) -> Option<NaiveDateTime> {
    ["%Y-%m-%d %H-%M-%S", "%Y-%m-%d:%H-%M"]
        .iter()
        .find_map(|format| NaiveDateTime::parse_from_str(text, format).ok())
}

/// Start and end of the match.
///
/// The date is written when the game saves the replay, once the match is over.
/// Since late 2024 there is also the exact start, which does not depend on the
/// clock of the PC.
fn match_times<Tz: TimeZone>(
    saved_at: NaiveDateTime,
    epoch: Option<i64>,
    played: i64,
    tz: &Tz,
) -> Option<(DateTime<Utc>, DateTime<Utc>)> {
    let end = tz
        .from_local_datetime(&saved_at)
        .earliest()
        .map(|end| end.with_timezone(&Utc));
    let Some(start) = epoch.and_then(|epoch| DateTime::from_timestamp(epoch, 0)) else {
        // `None` is an hour that daylight saving time skipped.
        let end = end.unwrap_or_else(|| saved_at.and_utc());
        return Some((end - Duration::seconds(played), end));
    };
    // Goal replays and countdowns are not played time.
    let believable = played - 5..=played + 40 * 60;
    let end = end.filter(|end| believable.contains(&(*end - start).num_seconds()));
    // Saved in another time zone. They all sit on a quarter of an hour, so what
    // is left over is how long the match took.
    let elsewhere = || {
        let took = (saved_at.and_utc() - start).num_seconds().rem_euclid(900);
        start + Duration::seconds(took.max(played))
    };
    Some((start, end.unwrap_or_else(elsewhere)))
}

/// Match type and playlist, or `None` for what is not a match against people.
fn queue(
    match_type: &str,
    playlist_id: Option<i32>,
    team_size: Option<i32>,
    players_a_side: usize,
) -> Option<(&'static str, Option<&'static str>)> {
    let sized = || {
        let size = team_size.and_then(|size| usize::try_from(size).ok());
        playlist_of_size(size.unwrap_or(players_a_side))
    };
    match (match_type, playlist_id) {
        ("Offline" | "Season" | "Training", _) => None,
        // Knockout: everyone against everyone.
        (_, Some(54)) => None,
        // The size of a private lobby is how many fit, not how many played.
        ("Private" | "Lan" | "LAN", _) => Some((PRIVATE_MATCH, playlist_of_size(players_a_side))),
        // Solo Standard, retired in 2020.
        (_, Some(12)) => Some(("ranked", Some("Standard"))),
        (_, Some(id)) => Some((
            // The modes that come and go do not count for the rank.
            match_type_from_playlist_id(id).unwrap_or("casual"),
            playlist_id_to_match_label(id),
        )),
        ("Tournament", None) => Some(("tournament", Some("Tournament"))),
        // The recording could not be read: ranked or casual, no way to tell.
        _ => Some(("other", sized())),
    }
}

fn read_players(header: &Header, recording: &Recording) -> Vec<ImportedPlayer> {
    let mut recorded: Vec<&RecordedPlayer> = recording.players.iter().collect();
    let mut players: Vec<ImportedPlayer> = Vec::new();
    for row in header.rows("PlayerStats") {
        let team_num = row.int("Team").unwrap_or(0);
        // Spectators have no team.
        if row.flag("bBot") || !matches!(team_num, 0 | 1) {
            continue;
        }
        let name = row.text("Name").unwrap_or_default();
        let account = row.account();
        let seen = recorded
            .iter()
            .position(|player| match (&account, &player.account) {
                (Some(account), Some(seen)) => account == seen,
                _ => player.name == name,
            })
            .map(|index| recorded.swap_remove(index));
        let Some(account) = account.or_else(|| seen?.account.clone()) else {
            continue;
        };
        if players.iter().any(|player| player.account == account) {
            continue;
        }
        players.push(ImportedPlayer {
            account,
            name: name.to_string(),
            team_num,
            stats: PlayerStats {
                score: row.int("Score").unwrap_or(0),
                goals: row.int("Goals").unwrap_or(0),
                assists: row.int("Assists").unwrap_or(0),
                saves: row.int("Saves").unwrap_or(0),
                shots: row.int("Shots").unwrap_or(0),
                touches: seen.map_or(0, |player| player.touches),
                car_touches: seen.map_or(0, |player| player.car_touches),
                demos: seen.map_or(0, RecordedPlayer::demos),
                car: seen.and_then(|player| body_asset(player.bodies[team_num as usize])),
                ..Default::default()
            },
        });
    }
    players
}

fn read_goals(
    header: &Header,
    recording: &Recording,
    players: &[ImportedPlayer],
    start_time: DateTime<Utc>,
) -> Vec<ImportedGoal> {
    if recording.times.is_empty() {
        return Vec::new();
    }
    header
        .rows("Goals")
        .iter()
        .filter_map(|goal| {
            // The goal that ends the match can be a frame past the last one.
            let last = recording.times.len() - 1;
            let frame = usize::try_from(goal.int("frame")?).ok()?.min(last);
            let time = recording.times[frame];
            let name = goal.text("PlayerName").unwrap_or_default();
            let team_num = goal.int("PlayerTeam").unwrap_or(0);
            let kickoff = last_before(&recording.kickoffs, |at| *at <= frame);
            let clock = last_before(&recording.clock, |(at, _)| *at <= frame);
            Some(ImportedGoal {
                scorer: scorer_of(goal, players),
                scorer_name: name.to_string(),
                team_num,
                at: start_time
                    + Duration::milliseconds(
                        (f64::from(time - recording.times[0]) * 1000.0) as i64,
                    ),
                clock: clock.map(|(_, seconds)| *seconds),
                goal_time: kickoff.map_or(0, |kickoff| {
                    (time - recording.times[*kickoff]).round().max(1.0) as i32
                }),
                is_overtime: recording.overtime_frame.is_some_and(|start| frame >= start),
            })
        })
        .collect()
}

/// Position in `players` of who scored a row of `Goals`.
fn scorer_of(goal: &Header, players: &[ImportedPlayer]) -> Option<usize> {
    let name = goal.text("PlayerName")?;
    let team_num = goal.int("PlayerTeam").unwrap_or(0);
    players
        .iter()
        .position(|player| player.name == name && player.team_num == team_num)
}

fn last_before<T>(marks: &[T], is_before: impl Fn(&T) -> bool) -> Option<&T> {
    marks[..marks.partition_point(is_before)].last()
}

/// What the recording adds to the header.
#[derive(Default)]
struct Recording {
    playlist_id: Option<i32>,
    guid: Option<String>,
    no_contest: bool,
    overtime_frame: Option<usize>,
    seconds: f32,
    /// Second each frame was recorded at.
    times: Vec<f32>,
    /// Frames where the match clock changed, with its new value.
    clock: Vec<(usize, i32)>,
    /// Frames where a kickoff countdown ended.
    kickoffs: Vec<usize>,
    players: Vec<RecordedPlayer>,
}

#[derive(Clone, Default)]
struct RecordedPlayer {
    account: Option<Account>,
    name: String,
    /// Product number of the car, blue and orange.
    bodies: [u32; 2],
    touches: i32,
    car_touches: i32,
    /// `None` in replays from before the game counted them.
    demolitions: Option<i32>,
    /// Counted from the explosions. The odd one the game would not have
    /// counted gets in.
    explosions: i32,
}

impl RecordedPlayer {
    fn demos(&self) -> i32 {
        self.demolitions.unwrap_or(self.explosions)
    }

    /// Joins what was seen of a player before and after they left and came back.
    fn absorb(&mut self, other: RecordedPlayer) {
        if self.bodies == [0; 2] {
            self.bodies = other.bodies;
        }
        self.touches = self.touches.max(other.touches);
        self.car_touches = self.car_touches.max(other.car_touches);
        self.demolitions = self.demolitions.max(other.demolitions);
        self.explosions += other.explosions;
    }
}

/// The attributes worth reading out of a recording.
#[derive(Clone, Copy)]
enum Field {
    Playlist,
    MatchGuid,
    NoContest,
    Overtime,
    Clock,
    Countdown,
    PlayerName,
    PlayerAccount,
    Loadout,
    Touches,
    CarTouches,
    Demolitions,
    CarDriver,
    Explosion,
}

impl Field {
    fn named(object: &str) -> Option<Self> {
        Some(match object {
            "ProjectX.GRI_X:ReplicatedGamePlaylist" => Self::Playlist,
            "ProjectX.GRI_X:MatchGUID" | "ProjectX.GRI_X:MatchGuid" => Self::MatchGuid,
            "TAGame.GameEvent_Soccar_TA:bNoContest" => Self::NoContest,
            "TAGame.GameEvent_Soccar_TA:bOverTime" => Self::Overtime,
            "TAGame.GameEvent_Soccar_TA:SecondsRemaining" => Self::Clock,
            "TAGame.GameEvent_TA:ReplicatedRoundCountDownNumber" => Self::Countdown,
            "Engine.PlayerReplicationInfo:PlayerName" => Self::PlayerName,
            "Engine.PlayerReplicationInfo:UniqueId" => Self::PlayerAccount,
            "TAGame.PRI_TA:ClientLoadout" | "TAGame.PRI_TA:ClientLoadouts" => Self::Loadout,
            "TAGame.PRI_TA:BallTouches" => Self::Touches,
            "TAGame.PRI_TA:CarTouches" => Self::CarTouches,
            "TAGame.PRI_TA:MatchDemolishes" => Self::Demolitions,
            "Engine.Pawn:PlayerReplicationInfo" => Self::CarDriver,
            "TAGame.Car_TA:ReplicatedDemolish"
            | "TAGame.Car_TA:ReplicatedDemolish_CustomFX"
            | "TAGame.Car_TA:ReplicatedDemolishExtended" => Self::Explosion,
            _ => return None,
        })
    }
}

impl Recording {
    fn read(replay: &Replay) -> Self {
        let mut recording = Self::default();
        let Some(network) = &replay.network_frames else {
            return recording;
        };
        let fields: Vec<Option<Field>> = replay
            .objects
            .iter()
            .map(|name| Field::named(name))
            .collect();
        let mut present: HashMap<ActorId, RecordedPlayer> = HashMap::new();
        let mut gone: Vec<RecordedPlayer> = Vec::new();
        let mut drivers: HashMap<ActorId, ActorId> = HashMap::new();
        let mut exploded: HashSet<(ActorId, ActorId)> = HashSet::new();

        for (index, frame) in network.frames.iter().enumerate() {
            recording.times.push(frame.time);
            let replaced = frame.new_actors.iter().map(|actor| actor.actor_id);
            for actor in frame.deleted_actors.iter().copied().chain(replaced) {
                gone.extend(present.remove(&actor));
                drivers.remove(&actor);
                exploded.retain(|(_, victim)| *victim != actor);
            }
            for update in &frame.updated_actors {
                let Some(field) = fields.get(usize::from(update.object_id)).copied().flatten()
                else {
                    continue;
                };
                let actor = update.actor_id;
                match (field, &update.attribute) {
                    (Field::Playlist, Attribute::Int(id)) => recording.playlist_id = Some(*id),
                    (Field::MatchGuid, Attribute::String(guid)) => {
                        recording.guid = Some(guid.clone());
                    }
                    (Field::NoContest, Attribute::Boolean(on)) => recording.no_contest = *on,
                    (Field::Overtime, Attribute::Boolean(true)) => {
                        recording.overtime_frame.get_or_insert(index);
                    }
                    (Field::Clock, Attribute::Int(seconds)) => {
                        recording.clock.push((index, *seconds));
                    }
                    (Field::Countdown, Attribute::Int(0)) => recording.kickoffs.push(index),
                    (Field::PlayerName, Attribute::String(name)) => {
                        present.entry(actor).or_default().name.clone_from(name);
                    }
                    (Field::PlayerAccount, Attribute::UniqueId(id)) => {
                        present.entry(actor).or_default().account = account_of(&id.remote_id);
                    }
                    (Field::Loadout, Attribute::Loadout(worn)) => {
                        present.entry(actor).or_default().bodies = [worn.body; 2];
                    }
                    (Field::Loadout, Attribute::TeamLoadout(worn)) => {
                        present.entry(actor).or_default().bodies =
                            [worn.blue.body, worn.orange.body];
                    }
                    (Field::Touches, Attribute::Int(count)) => {
                        present.entry(actor).or_default().touches = *count;
                    }
                    (Field::CarTouches, Attribute::Int(count)) => {
                        present.entry(actor).or_default().car_touches = *count;
                    }
                    (Field::Demolitions, Attribute::Int(count)) => {
                        present.entry(actor).or_default().demolitions = Some(*count);
                    }
                    (Field::CarDriver, Attribute::ActiveActor(driver)) if driver.active => {
                        drivers.insert(actor, driver.actor);
                    }
                    (Field::Explosion, attribute) => {
                        let Some((attacker, victim)) = attacker_and_victim(attribute) else {
                            continue;
                        };
                        let driver = drivers.get(&attacker).copied();
                        let author = driver.and_then(|driver| present.get_mut(&driver));
                        // The game repeats it until the wreck disappears.
                        if let Some(author) = author.filter(|_| attacker != victim) {
                            if exploded.insert((attacker, victim)) {
                                author.explosions += 1;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }

        if let (Some(first), Some(last)) = (recording.times.first(), recording.times.last()) {
            recording.seconds = last - first;
        }
        for player in gone.into_iter().chain(present.into_values()) {
            let known = recording.players.iter_mut().find(|known| {
                known.account.is_some() && known.account == player.account
                    || known.account.is_none() && known.name == player.name
            });
            match known {
                Some(known) => known.absorb(player),
                None => recording.players.push(player),
            }
        }
        recording
    }
}

pub(super) fn account_of(id: &RemoteId) -> Option<Account> {
    Some(match id {
        RemoteId::Steam(id) => Account::new("Steam", id.to_string()),
        RemoteId::Epic(id) if !id.is_empty() => Account::new("Epic", id),
        RemoteId::PlayStation(id) => playstation(id.online_id, &id.name),
        RemoteId::Xbox(id) => Account::new("Xbox", id.to_string()),
        RemoteId::Switch(id) => Account::new("Switch", id.online_id.to_string()),
        _ => return None,
    })
}

pub(super) fn attacker_and_victim(attribute: &Attribute) -> Option<(ActorId, ActorId)> {
    match attribute {
        Attribute::Demolish(demo) if demo.attacker_flag => Some((demo.attacker, demo.victim)),
        Attribute::DemolishFx(demo) if demo.attacker_flag => Some((demo.attacker, demo.victim)),
        Attribute::DemolishExtended(demo) if demo.attacker.active => {
            Some((demo.attacker.actor, demo.victim.actor))
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::FixedOffset;

    fn time(text: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(text).unwrap().to_utc()
    }

    fn argentina() -> FixedOffset {
        FixedOffset::west_opt(3 * 3600).unwrap()
    }

    /// A ranked 2v2 that blue left with the score at 1-1.
    #[test]
    fn reads_a_match() {
        let data = include_bytes!("../../../tests/fixtures/ranked_doubles.replay");
        let found = read_replay(data, &Utc).unwrap();

        assert_eq!(found.source_id, "0F1E2D3C4B5A69788796A5B4C3D2E1F0");
        assert_eq!(
            found.guid.as_deref(),
            Some("A1B2C3D4E5F60718293A4B5C6D7E8F90")
        );
        assert_eq!(found.start_time, time("2026-06-10T21:13:44Z"));
        assert_eq!(found.end_time, time("2026-06-10T21:14:45Z"));
        assert_eq!(found.arena.as_deref(), Some("cs_day_p"));
        assert_eq!(
            (found.match_type, found.playlist),
            ("ranked", Some("Doubles"))
        );
        assert_eq!((found.score_blue, found.score_orange), (1, 1));
        assert_eq!((found.winner, found.is_overtime), (Some(1), false));

        let players: Vec<_> = found
            .players
            .iter()
            .map(|p| (p.account.primary_id(), p.name.as_str(), p.team_num))
            .collect();
        let epic = |id| format!("Epic|e{id}00000000000000000000000000000{id}|0");
        assert_eq!(
            players,
            [
                (epic(1), "Rival_One", 1),
                (epic(2), "Rival_Two_Two", 1),
                (epic(3), "Mate_Player", 0),
                ("PS4|1000000000000000004|0".into(), "Local_Player", 0),
            ]
        );
        let stats = &found.players[3].stats;
        assert_eq!((stats.score, stats.goals, stats.shots), (156, 1, 2));
        assert_eq!(stats.car.as_deref(), Some("body_octane"));

        let goals: Vec<_> = found
            .goals
            .iter()
            .map(|goal| (goal.scorer, goal.clock, goal.goal_time, goal.is_overtime))
            .collect();
        assert_eq!(
            goals,
            [
                (Some(3), Some(282), 21, false),
                (Some(1), Some(280), 4, false)
            ]
        );
    }

    #[test]
    fn tells_apart_what_is_not_a_replay() {
        assert_eq!(read_replay(b"", &Utc).unwrap_err(), Unusable::Unreadable);
        assert_eq!(
            read_replay(&[7; 4096], &Utc).unwrap_err(),
            Unusable::Unreadable
        );
    }

    #[test]
    fn times_come_from_the_local_date_and_the_exact_start() {
        let start = time("2026-06-10T21:00:00Z");
        let saved = |text| parse_date(text).unwrap();
        let times = |date, epoch: Option<DateTime<Utc>>| {
            let epoch = epoch.map(|epoch| epoch.timestamp());
            match_times(saved(date), epoch, 300, &argentina()).unwrap()
        };

        // Before late 2024 there is only the date.
        assert_eq!(
            times("2019-06-10 18-06-20", None),
            (time("2019-06-10T21:01:20Z"), time("2019-06-10T21:06:20Z"))
        );
        assert_eq!(
            times("2015-07-10:18-06", None).1,
            time("2015-07-10T21:06:00Z")
        );
        assert_eq!(
            times("2026-06-10 18-06-20", Some(start)),
            (start, time("2026-06-10T21:06:20Z"))
        );
        // Played in Spain, imported in Argentina.
        assert_eq!(
            times("2026-06-10 23-06-20", Some(start)),
            (start, time("2026-06-10T21:06:20Z"))
        );
        // A clock that is off says nothing about how long it took.
        assert_eq!(
            times("2026-06-10 23-01-00", Some(start)),
            (start, start + Duration::seconds(300))
        );
    }

    #[test]
    fn queues_become_types_and_playlists() {
        let queue = |kind, id| queue(kind, id, Some(3), 2);
        assert_eq!(queue("Online", Some(11)), Some(("ranked", Some("Doubles"))));
        assert_eq!(queue("Online", Some(3)), Some(("casual", Some("Standard"))));
        assert_eq!(
            queue("Online", Some(12)),
            Some(("ranked", Some("Standard")))
        );
        assert_eq!(
            queue("Tournament", Some(34)),
            Some(("tournament", Some("Tournament")))
        );
        assert_eq!(
            queue("Private", Some(6)),
            Some((PRIVATE_MATCH, Some("Doubles")))
        );
        // Recordings too old, or too new, to be read whole.
        assert_eq!(queue("Online", None), Some(("other", Some("Standard"))));
        for not_a_match in [
            ("Offline", None),
            ("Training", Some(9)),
            ("Online", Some(54)),
        ] {
            assert_eq!(queue(not_a_match.0, not_a_match.1), None);
        }
    }

    #[test]
    fn old_playstation_accounts_go_by_name() {
        assert_eq!(playstation(1, "Some_One").primary_id(), "PS4|some_one|0");
        assert_eq!(playstation(1983, "Some_One").primary_id(), "PS4|1983|0");
    }
}
