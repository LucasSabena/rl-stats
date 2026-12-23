//! Where everything was during a match, out of a replay: the ball and every
//! car, fifteen times a second and only while there was something to see.
//!
//! A track is a few dozen kilobytes next to the megabytes of its replay, so it
//! outlives the file the player saved.

use std::collections::{HashMap, HashSet};
use std::io::{Read, Write};

use boxcars::{ActorId, Attribute, Quaternion, Replay, Vector3f};
use chrono::{DateTime, Utc};
use flate2::{read::ZlibDecoder, write::ZlibEncoder, Compression};
use serde::{Deserialize, Serialize};

use super::replay::{account_of, attacker_and_victim};
use super::ImportedPlayer;
use crate::core::models::{BallHit, LivePlayer};
use crate::core::session::telemetry::{Measured, TelemetryTracker};

const HZ: f64 = 15.0;
/// First bytes of a file. The number changes with the format.
const MAGIC: &[u8; 4] = b"RLT1";
/// Seconds shown before a kickoff, with everybody waiting.
const LEAD: f64 = 1.0;
/// Seconds shown after a goal.
const CELEBRATION: f64 = 2.0;
/// Without news for longer than this, a body was resting.
const LONGEST_STEP: f64 = 0.3;
/// Raw boost, 0 to 255, a car burns in a second.
const BURN: f32 = 85.0;
const SUPERSONIC: f32 = 2200.0;
/// Game units a second to km/h.
const KMH: f32 = 0.036;

/// Channels: the clock, the ball (x, y, z), and nine for each player.
const SHARED: usize = 4;
const PER_PLAYER: usize = 9;
/// Quaternions go from -1 to 1.
const TURN: f32 = 256.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Moment {
    Goal,
    Shot,
    Save,
    EpicSave,
    Assist,
    Demo,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrackEvent {
    pub kind: Moment,
    /// Sample it happened at.
    pub at: usize,
    /// Position in [`Track::players`].
    pub player: Option<usize>,
    pub team: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrackPlayer {
    pub id: String,
    pub name: String,
    pub team: i32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Track {
    /// Samples a second.
    pub hz: f64,
    pub samples: usize,
    /// Samples where a round starts: what came before is another moment.
    pub cuts: Vec<usize>,
    /// Sample the overtime started at.
    pub overtime: Option<usize>,
    pub players: Vec<TrackPlayer>,
    pub events: Vec<TrackEvent>,
    /// One after another: every sample of a channel, then the next one.
    #[serde(skip)]
    pub channels: Vec<i16>,
}

impl Track {
    fn channel_count(&self) -> usize {
        SHARED + PER_PLAYER * self.players.len()
    }

    fn channel(&self, index: usize) -> &[i16] {
        &self.channels[index * self.samples..(index + 1) * self.samples]
    }

    /// Index among the players of the one with this id within its platform.
    pub fn player_with(&self, uid: &str) -> Option<usize> {
        self.players
            .iter()
            .position(|player| super::uid_of(&player.id).as_deref() == Some(uid))
    }

    /// Where a player was in each sample, `None` while they had no car.
    pub fn positions(&self, player: usize) -> impl Iterator<Item = Option<(i16, i16)>> + '_ {
        let first = SHARED + player * PER_PLAYER;
        let (x, y) = (self.channel(first), self.channel(first + 1));
        let boost = self.channel(first + 7);
        (0..self.samples).map(move |at| (boost[at] >= 0).then_some((x[at], y[at])))
    }

    /// For disk.
    pub fn pack(&self) -> std::io::Result<Vec<u8>> {
        let mut out = ZlibEncoder::new(MAGIC.to_vec(), Compression::best());
        out.write_all(&self.header(1)?)?;
        let mut bytes = Vec::with_capacity(self.channels.len());
        for index in 0..self.channel_count() {
            // What moves keeps its speed, so what changes is close to nothing.
            let (mut last, mut step) = (0i32, 0i32);
            for value in self.channel(index) {
                let value = i32::from(*value);
                let change = value - last;
                put(
                    &mut bytes,
                    if is_position(index) {
                        change - step
                    } else {
                        change
                    },
                );
                (last, step) = (value, change);
            }
        }
        out.write_all(&bytes)?;
        out.finish()
    }

    pub fn unpack(data: &[u8]) -> std::io::Result<Self> {
        let damaged = || std::io::Error::from(std::io::ErrorKind::InvalidData);
        let packed = data.strip_prefix(MAGIC).ok_or_else(damaged)?;
        let mut raw = Vec::new();
        ZlibDecoder::new(packed).read_to_end(&mut raw)?;
        let (length, rest) = raw.split_first_chunk::<4>().ok_or_else(damaged)?;
        let length = u32::from_le_bytes(*length) as usize;
        let header = rest.get(..length).ok_or_else(damaged)?;
        let mut track: Track = serde_json::from_slice(header)?;
        let mut bytes = rest[length..].iter();
        let total = track
            .samples
            .checked_mul(track.channel_count())
            // Every value takes a byte or more.
            .filter(|total| *total <= bytes.len())
            .ok_or_else(damaged)?;
        track.channels.reserve_exact(total);
        for index in 0..track.channel_count() {
            let (mut last, mut step) = (0i32, 0i32);
            for _ in 0..track.samples {
                let read = take(&mut bytes).ok_or_else(damaged)?;
                step = if is_position(index) {
                    step.wrapping_add(read)
                } else {
                    read
                };
                last = last.wrapping_add(step);
                track.channels.push(last as i16);
            }
        }
        Ok(track)
    }

    /// For the page: the length of the header, the header, and the channels as
    /// little endian numbers a typed array can sit on.
    pub fn plain(&self) -> std::io::Result<Vec<u8>> {
        let mut out = self.header(2)?;
        out.reserve_exact(self.channels.len() * 2);
        out.extend(self.channels.iter().flat_map(|value| value.to_le_bytes()));
        Ok(out)
    }

    fn header(&self, align: usize) -> std::io::Result<Vec<u8>> {
        let mut json = serde_json::to_vec(self)?;
        while json.len() % align != 0 {
            json.push(b' ');
        }
        let mut out = (json.len() as u32).to_le_bytes().to_vec();
        out.append(&mut json);
        Ok(out)
    }
}

fn is_position(channel: usize) -> bool {
    match channel.checked_sub(SHARED) {
        None => channel > 0,
        Some(channel) => channel % PER_PLAYER < 3,
    }
}

/// Small numbers, of either sign, in few bytes.
fn put(out: &mut Vec<u8>, value: i32) {
    let mut left = ((value << 1) ^ (value >> 31)) as u32;
    while left >= 0x80 {
        out.push(left as u8 | 0x80);
        left >>= 7;
    }
    out.push(left as u8);
}

fn take(bytes: &mut std::slice::Iter<u8>) -> Option<i32> {
    let mut value = 0u32;
    for shift in (0..35).step_by(7) {
        let byte = *bytes.next()?;
        value |= u32::from(byte & 0x7f) << shift;
        if byte < 0x80 {
            return Some((value >> 1) as i32 ^ -((value & 1) as i32));
        }
    }
    None
}

/// What the recording says beyond the header of the replay.
pub struct Recorded {
    pub track: Track,
    /// One for each player, in the same order.
    pub measured: Vec<Measured>,
}

/// `goals` are the frame, the scorer and the team of each one.
pub fn read_track(
    replay: &Replay,
    players: &[ImportedPlayer],
    goals: &[(usize, Option<usize>, i32)],
) -> Option<Recorded> {
    let tape = Tape::read(replay, players)?;
    let rounds = tape.rounds();
    if rounds.is_empty() || tape.ball.is_empty() {
        return None;
    }
    Some(tape.cut(&rounds, players, goals))
}

/// One reading of the ball or of a car.
struct Reading {
    time: f64,
    place: [f32; 3],
    turn: [f32; 4],
    speed: f32,
}

#[derive(Clone, Copy, Default)]
struct Status {
    has_car: bool,
    boost: f32,
    boosting: bool,
}

struct Round {
    start: f64,
    kickoff: f64,
    /// When it stopped being played.
    over: f64,
    end: f64,
}

/// The recording, by who instead of by frame.
#[derive(Default)]
struct Tape {
    times: Vec<f64>,
    clock: Vec<i32>,
    states: Vec<(f64, State)>,
    overtime: Option<f64>,
    ball: Vec<Reading>,
    cars: Vec<Vec<Reading>>,
    /// Of each player, frame by frame.
    status: Vec<Vec<Status>>,
    moments: Vec<(f64, Moment, usize)>,
    touches: Vec<(f64, usize)>,
}

#[derive(Clone, Copy, PartialEq)]
enum State {
    Playing,
    Goal,
    Other,
}

#[derive(Clone, Copy)]
enum Field {
    State,
    Clock,
    Overtime,
    PlayerName,
    PlayerAccount,
    CarDriver,
    ComponentCar,
    ComponentActive,
    Boost,
    Body,
    Explosion,
    Touches,
    Count(Moment),
}

impl Field {
    fn named(object: &str) -> Option<Self> {
        Some(match object {
            "TAGame.GameEvent_TA:ReplicatedStateName" => Self::State,
            "TAGame.GameEvent_Soccar_TA:SecondsRemaining" => Self::Clock,
            "TAGame.GameEvent_Soccar_TA:bOverTime" => Self::Overtime,
            "Engine.PlayerReplicationInfo:PlayerName" => Self::PlayerName,
            "Engine.PlayerReplicationInfo:UniqueId" => Self::PlayerAccount,
            "Engine.Pawn:PlayerReplicationInfo" => Self::CarDriver,
            "TAGame.CarComponent_TA:Vehicle" => Self::ComponentCar,
            "TAGame.CarComponent_TA:ReplicatedActive" => Self::ComponentActive,
            "TAGame.CarComponent_Boost_TA:ReplicatedBoost"
            | "TAGame.CarComponent_Boost_TA:ReplicatedBoostAmount" => Self::Boost,
            "TAGame.RBActor_TA:ReplicatedRBState" => Self::Body,
            "TAGame.Car_TA:ReplicatedDemolish"
            | "TAGame.Car_TA:ReplicatedDemolish_CustomFX"
            | "TAGame.Car_TA:ReplicatedDemolishExtended" => Self::Explosion,
            "TAGame.PRI_TA:BallTouches" => Self::Touches,
            "TAGame.PRI_TA:MatchShots" => Self::Count(Moment::Shot),
            "TAGame.PRI_TA:MatchSaves" => Self::Count(Moment::Save),
            "TAGame.PRI_TA:MatchEpicSaves" => Self::Count(Moment::EpicSave),
            "TAGame.PRI_TA:MatchAssists" => Self::Count(Moment::Assist),
            "TAGame.PRI_TA:MatchDemolishes" => Self::Count(Moment::Demo),
            _ => return None,
        })
    }
}

/// What an actor of the recording is.
#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Ball,
    Car,
    Boost,
}

impl Tape {
    fn read(replay: &Replay, players: &[ImportedPlayer]) -> Option<Self> {
        let network = replay.network_frames.as_ref()?;
        let fields: Vec<_> = replay.objects.iter().map(|o| Field::named(o)).collect();
        let kinds: Vec<_> = replay
            .objects
            .iter()
            .map(|object| {
                if object.starts_with("Archetypes.Ball.") {
                    Some(Kind::Ball)
                } else if object.starts_with("Archetypes.Car.") {
                    Some(Kind::Car)
                } else if object.starts_with("Archetypes.CarComponents.CarComponent_Boost") {
                    Some(Kind::Boost)
                } else {
                    None
                }
            })
            .collect();

        let mut tape = Self {
            cars: players.iter().map(|_| Vec::new()).collect(),
            status: players.iter().map(|_| Vec::new()).collect(),
            ..Default::default()
        };
        let mut actors: HashMap<ActorId, Kind> = HashMap::new();
        // Links between actors: player, car of a component, driver of a car.
        let mut people: HashMap<ActorId, usize> = HashMap::new();
        let mut mounted: HashMap<ActorId, ActorId> = HashMap::new();
        let mut drivers: HashMap<ActorId, ActorId> = HashMap::new();
        let mut burning: HashSet<ActorId> = HashSet::new();
        let mut wrecks: HashSet<ActorId> = HashSet::new();
        let mut now = vec![Status::default(); players.len()];
        let mut counted: HashMap<(usize, u8), i32> = HashMap::new();
        let mut clock = 300;

        // Kept across frames only to reuse the memory.
        let mut bodies = Vec::new();
        let mut tanks = Vec::new();
        let mut counts = Vec::new();

        for frame in &network.frames {
            let time = f64::from(frame.time);
            let step = tape.times.last().map_or(0.0, |last| time - last);
            for player in now.iter_mut().filter(|player| player.boosting) {
                player.boost = (player.boost - BURN * step as f32).max(0.0);
            }
            let replaced = frame.new_actors.iter().map(|actor| actor.actor_id);
            for actor in frame.deleted_actors.iter().copied().chain(replaced) {
                actors.remove(&actor);
                people.remove(&actor);
                mounted.remove(&actor);
                drivers.remove(&actor);
                burning.remove(&actor);
                wrecks.remove(&actor);
            }
            for actor in &frame.new_actors {
                if let Some(kind) = kinds.get(usize::from(actor.object_id)).copied().flatten() {
                    actors.insert(actor.actor_id, kind);
                }
            }

            for update in &frame.updated_actors {
                let Some(field) = fields.get(usize::from(update.object_id)).copied().flatten()
                else {
                    continue;
                };
                let actor = update.actor_id;
                match (field, &update.attribute) {
                    (Field::State, Attribute::Int(name)) => {
                        let name = usize::try_from(*name)
                            .ok()
                            .and_then(|n| replay.names.get(n));
                        let state = match name.map(String::as_str) {
                            Some("Active") => State::Playing,
                            Some("PostGoalScored") => State::Goal,
                            _ => State::Other,
                        };
                        if tape.states.last().map(|(_, last)| *last) != Some(state) {
                            tape.states.push((time, state));
                        }
                    }
                    (Field::Clock, Attribute::Int(seconds)) => clock = *seconds,
                    (Field::Overtime, Attribute::Boolean(true)) => {
                        tape.overtime.get_or_insert(time);
                    }
                    (Field::PlayerAccount, Attribute::UniqueId(id)) => {
                        let account = account_of(&id.remote_id);
                        let found = players
                            .iter()
                            .position(|player| Some(&player.account) == account.as_ref());
                        if let Some(index) = found {
                            people.insert(actor, index);
                        }
                    }
                    // The accounts some headers write are not those in here.
                    (Field::PlayerName, Attribute::String(name)) => {
                        let found = players.iter().position(|player| player.name == *name);
                        if let Some(index) = found {
                            people.entry(actor).or_insert(index);
                        }
                    }
                    (Field::CarDriver, Attribute::ActiveActor(driver)) if driver.active => {
                        drivers.insert(actor, driver.actor);
                    }
                    (Field::ComponentCar, Attribute::ActiveActor(car)) if car.active => {
                        mounted.insert(actor, car.actor);
                    }
                    (Field::ComponentActive, Attribute::Byte(count)) => {
                        // Odd while it is on.
                        if count % 2 == 1 {
                            burning.insert(actor);
                        } else {
                            burning.remove(&actor);
                        }
                    }
                    (Field::Boost, Attribute::ReplicatedBoost(tank)) => {
                        tanks.push((actor, tank.boost_amount));
                    }
                    (Field::Boost, Attribute::Byte(amount)) => tanks.push((actor, *amount)),
                    (Field::Body, Attribute::RigidBody(body)) => bodies.push((actor, *body)),
                    (Field::Explosion, attribute) => {
                        wrecks.extend(attacker_and_victim(attribute).map(|(_, victim)| victim));
                    }
                    (Field::Touches, Attribute::Int(count)) => counts.push((actor, None, *count)),
                    (Field::Count(moment), Attribute::Int(count)) => {
                        counts.push((actor, Some(moment), *count));
                    }
                    _ => {}
                }
            }

            // Only now: in the same frame, a car can come before its driver.
            let driver_of = |car: &ActorId| people.get(drivers.get(car)?).copied();
            for (actor, body) in bodies.drain(..) {
                let reading = Reading {
                    time,
                    place: place(body.location),
                    turn: turn(body.rotation),
                    speed: body.linear_velocity.map_or(0.0, length),
                };
                match actors.get(&actor) {
                    Some(Kind::Ball) => tape.ball.push(reading),
                    Some(Kind::Car) if !wrecks.contains(&actor) => {
                        if let Some(player) = driver_of(&actor) {
                            tape.cars[player].push(reading);
                        }
                    }
                    _ => {}
                }
            }
            for (tank, amount) in tanks.drain(..) {
                if let Some(player) = mounted.get(&tank).and_then(driver_of) {
                    now[player].boost = f32::from(amount);
                }
            }
            for player in &mut now {
                (player.has_car, player.boosting) = (false, false);
            }
            for (actor, kind) in &actors {
                match kind {
                    Kind::Car if !wrecks.contains(actor) => {
                        if let Some(player) = driver_of(actor) {
                            now[player].has_car = true;
                        }
                    }
                    Kind::Boost if burning.contains(actor) => {
                        if let Some(player) = mounted.get(actor).and_then(driver_of) {
                            now[player].boosting = true;
                        }
                    }
                    _ => {}
                }
            }
            for (actor, moment, count) in counts.drain(..) {
                let Some(player) = people.get(&actor).copied() else {
                    continue;
                };
                let key = (
                    player,
                    moment.map_or(u8::MAX, |moment: Moment| moment as u8),
                );
                // The recording repeats every count now and then.
                if count > counted.insert(key, count).unwrap_or(0) {
                    match moment {
                        Some(moment) => tape.moments.push((time, moment, player)),
                        None => tape.touches.push((time, player)),
                    }
                }
            }
            for (player, status) in now.iter().enumerate() {
                tape.status[player].push(*status);
            }
            tape.times.push(time);
            tape.clock.push(clock);
        }
        Some(tape)
    }

    fn rounds(&self) -> Vec<Round> {
        let Some(last) = self.times.last().copied() else {
            return Vec::new();
        };
        let first = self.times[0];
        let mut rounds: Vec<Round> = Vec::new();
        for (index, (kickoff, state)) in self.states.iter().enumerate() {
            if *state != State::Playing {
                continue;
            }
            let next = self.states.get(index + 1);
            let over = next.map_or(last, |(time, _)| *time);
            let after = self.states.get(index + 2).map_or(last, |(time, _)| *time);
            let end = match next {
                Some((_, State::Goal)) => (over + CELEBRATION).min(after),
                _ => over,
            };
            let free = rounds.last().map_or(first, |round| round.end);
            rounds.push(Round {
                start: (kickoff - LEAD).max(free),
                kickoff: *kickoff,
                over,
                end,
            });
        }
        rounds
    }

    fn frame_at(&self, time: f64) -> usize {
        self.times
            .partition_point(|frame| *frame <= time)
            .saturating_sub(1)
    }

    fn cut(
        &self,
        rounds: &[Round],
        players: &[ImportedPlayer],
        goals: &[(usize, Option<usize>, i32)],
    ) -> Recorded {
        let mut times = Vec::new();
        let mut cuts = Vec::new();
        for round in rounds {
            cuts.push(times.len());
            let count = ((round.end - round.start) * HZ).max(0.0) as usize + 1;
            times.extend((0..count).map(|index| round.start + index as f64 / HZ));
        }
        // The first sample not before a moment.
        let sample_at = |time: f64| times.partition_point(|at| *at < time).min(times.len() - 1);

        let mut channels = Vec::with_capacity(times.len() * (SHARED + PER_PLAYER * players.len()));
        channels.extend(times.iter().map(|at| self.clock[self.frame_at(*at)] as i16));
        put_places(&mut channels, &sampled(&self.ball, &times));

        let mut measuring = Measuring::new(players);
        for (index, readings) in self.cars.iter().enumerate() {
            let bodies = sampled(readings, &times);
            put_places(&mut channels, &bodies);
            for axis in 0..4 {
                channels.extend(
                    bodies
                        .iter()
                        .map(|body| (body.turn[axis] * TURN).round() as i16),
                );
            }
            let status: Vec<Status> = times
                .iter()
                .map(|at| {
                    let mut status = self.status[index][self.frame_at(*at)];
                    status.has_car &= !readings.is_empty();
                    status
                })
                .collect();
            let percent = |boost: f32| (boost / 2.55).round() as i16;
            channels.extend(
                status
                    .iter()
                    .map(|s| if s.has_car { percent(s.boost) } else { -1 }),
            );
            channels.extend(status.iter().map(|s| i16::from(s.boosting)));
            measuring
                .cars
                .push(bodies.into_iter().zip(status).collect());
        }

        let mut events: Vec<TrackEvent> = goals
            .iter()
            .filter_map(|(frame, scorer, team)| {
                let time = self.times.get(*frame).or(self.times.last())?;
                Some(TrackEvent {
                    kind: Moment::Goal,
                    at: sample_at(*time),
                    player: *scorer,
                    team: *team,
                })
            })
            .chain(self.moments.iter().map(|(time, kind, player)| TrackEvent {
                kind: *kind,
                at: sample_at(*time),
                player: Some(*player),
                team: players[*player].team_num,
            }))
            .collect();
        events.sort_by_key(|event| event.at);

        let mut measured = measuring.run(&times, rounds, &channels[..times.len()]);
        for (time, player) in &self.touches {
            measured[*player].hits.extend(self.hit(*time));
        }
        Recorded {
            track: Track {
                hz: HZ,
                samples: times.len(),
                cuts,
                overtime: self
                    .overtime
                    .and_then(|start| rounds.iter().position(|round| round.kickoff >= start))
                    .map(|round| sample_at(rounds[round].start)),
                players: players
                    .iter()
                    .map(|player| TrackPlayer {
                        id: player.account.primary_id(),
                        name: player.name.clone(),
                        team: player.team_num,
                    })
                    .collect(),
                events,
                channels,
            },
            measured,
        }
    }

    /// The ball around the moment somebody touched it.
    fn hit(&self, time: f64) -> Option<BallHit> {
        let near = |time: f64| {
            let index = self.ball.partition_point(|reading| reading.time <= time);
            self.ball.get(index.saturating_sub(1))
        };
        let ball = near(time)?;
        let kmh = |reading: &Reading| (reading.speed * KMH).round() as i32;
        let overtime = self.overtime.is_some_and(|start| time >= start);
        let [x, y, z] = ball.place.map(|axis| axis.round() as i32);
        Some(BallHit(
            x,
            y,
            z,
            // The count arrives a couple of frames after the ball moved.
            near(time - 0.12).map_or(0, kmh),
            kmh(ball),
            (!overtime).then(|| self.clock[self.frame_at(time)]),
            Some(((time - self.times[0]) * 10.0).round() as i32),
        ))
    }
}

/// Everybody's driving, measured like in a live match.
struct Measuring {
    keys: Vec<String>,
    cars: Vec<Vec<(Body, Status)>>,
}

impl Measuring {
    fn new(players: &[ImportedPlayer]) -> Self {
        Self {
            keys: (0..players.len()).map(|index| index.to_string()).collect(),
            cars: Vec::new(),
        }
    }

    fn run(&self, times: &[f64], rounds: &[Round], clock: &[i16]) -> Vec<Measured> {
        let mut tracker = TelemetryTracker::default();
        let mut cars: HashMap<String, LivePlayer> = self
            .keys
            .iter()
            .map(|key| (key.clone(), LivePlayer::default()))
            .collect();
        let mut rounds = rounds.iter().peekable();
        let mut playing: Option<&Round> = None;
        for (at, time) in times.iter().enumerate() {
            if let Some(round) = rounds.next_if(|round| *time >= round.kickoff) {
                tracker.start_play();
                playing = Some(round);
            }
            if !playing.is_some_and(|round| *time <= round.over) {
                continue;
            }
            for (key, car) in self.keys.iter().zip(&self.cars) {
                let (Some(player), (body, status)) = (cars.get_mut(key), &car[at]) else {
                    continue;
                };
                player.speed = status.has_car.then(|| f64::from(body.speed * KMH));
                player.boost = status.has_car.then(|| (status.boost / 2.55).round() as i32);
                player.supersonic = body.speed >= SUPERSONIC;
                player.airborne = is_airborne(body.place);
            }
            let moment = (time * 1000.0) as i64;
            tracker.tick(
                DateTime::<Utc>::from_timestamp_millis(moment).unwrap_or_default(),
                i32::from(clock[at]),
                &cars,
            );
        }
        self.keys
            .iter()
            .map(|key| tracker.measured(key, None))
            .collect()
    }
}

/// Neither on the floor nor on a wall, the ceiling or the curves between them.
fn is_airborne([x, y, z]: [f32; 3]) -> bool {
    const NEAR: f32 = 60.0;
    const CURVE: f32 = 260.0;
    let (x, y) = (x.abs(), y.abs());
    let corner = (8064.0 - x - y) / std::f32::consts::SQRT_2;
    let wall = (4096.0 - x).min(5120.0 - y).min(corner);
    let floor = z.min(2044.0 - z);
    wall > NEAR && floor > NEAR && (wall > CURVE || floor > CURVE || wall + floor > CURVE)
}

#[derive(Clone, Copy, Default)]
struct Body {
    place: [f32; 3],
    turn: [f32; 4],
    speed: f32,
}

/// The readings, brought to the times asked for.
fn sampled(readings: &[Reading], times: &[f64]) -> Vec<Body> {
    let mut next = 0;
    let mut upright = [0.0f32, 0.0, 0.0, 1.0];
    times
        .iter()
        .map(|time| {
            while readings
                .get(next)
                .is_some_and(|reading| reading.time <= *time)
            {
                next += 1;
            }
            let before = next.checked_sub(1).map(|index| &readings[index]);
            let mut body = match (before, readings.get(next)) {
                (Some(a), Some(b)) if b.time - a.time <= LONGEST_STEP => {
                    let along = ((time - a.time) / (b.time - a.time)) as f32;
                    let mix = |a: f32, b: f32| a + (b - a) * along;
                    let same = dot(a.turn, b.turn) >= 0.0;
                    Body {
                        place: std::array::from_fn(|i| mix(a.place[i], b.place[i])),
                        turn: unit(std::array::from_fn(|i| {
                            mix(a.turn[i], if same { b.turn[i] } else { -b.turn[i] })
                        })),
                        speed: mix(a.speed, b.speed),
                    }
                }
                (Some(a), _) => Body {
                    place: a.place,
                    turn: a.turn,
                    speed: a.speed,
                },
                (None, Some(b)) => Body {
                    place: b.place,
                    turn: b.turn,
                    speed: 0.0,
                },
                (None, None) => Body::default(),
            };
            // A turn and its opposite are the same: no jumps between them.
            if dot(body.turn, upright) < 0.0 {
                body.turn = body.turn.map(|part| -part);
            }
            upright = body.turn;
            body
        })
        .collect()
}

fn put_places(channels: &mut Vec<i16>, bodies: &[Body]) {
    for axis in 0..3 {
        channels.extend(bodies.iter().map(|body| body.place[axis].round() as i16));
    }
}

fn place(at: Vector3f) -> [f32; 3] {
    [at.x, at.y, at.z]
}

fn turn(q: Quaternion) -> [f32; 4] {
    unit([q.x, q.y, q.z, q.w])
}

fn length(v: Vector3f) -> f32 {
    (v.x * v.x + v.y * v.y + v.z * v.z).sqrt()
}

fn dot(a: [f32; 4], b: [f32; 4]) -> f32 {
    a.iter().zip(b).map(|(a, b)| a * b).sum()
}

fn unit(q: [f32; 4]) -> [f32; 4] {
    let size = dot(q, q).sqrt();
    if size < 1e-6 {
        [0.0, 0.0, 0.0, 1.0]
    } else {
        q.map(|part| part / size)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn track(samples: usize) -> Track {
        let players = vec![TrackPlayer {
            id: "Steam|1|0".into(),
            name: "Ñandú ツ".into(),
            team: 0,
        }];
        let count = (SHARED + PER_PLAYER) * samples;
        Track {
            hz: HZ,
            samples,
            cuts: vec![0],
            overtime: None,
            players,
            events: vec![TrackEvent {
                kind: Moment::EpicSave,
                at: 3,
                player: Some(0),
                team: 0,
            }],
            channels: (0..count)
                .map(|i| match i % 7 {
                    0 => i16::MIN,
                    1 => i16::MAX,
                    _ => (i * 37 % 9000) as i16 - 4500,
                })
                .collect(),
        }
    }

    #[test]
    fn comes_back_from_disk_the_same() {
        let track = track(50);
        assert_eq!(Track::unpack(&track.pack().unwrap()).unwrap(), track);
    }

    #[test]
    fn a_damaged_file_is_an_error() {
        let packed = track(50).pack().unwrap();
        assert!(Track::unpack(&packed[..packed.len() / 2]).is_err());
        assert!(Track::unpack(b"RLT1").is_err());
        assert!(Track::unpack(b"something else").is_err());
        let mut lying = track(50);
        lying.samples = usize::MAX;
        let mut out = ZlibEncoder::new(MAGIC.to_vec(), Compression::fast());
        out.write_all(&lying.header(1).unwrap()).unwrap();
        assert!(Track::unpack(&out.finish().unwrap()).is_err());
    }

    #[test]
    fn the_page_gets_aligned_numbers() {
        let track = track(5);
        let plain = track.plain().unwrap();
        let length = u32::from_le_bytes(plain[..4].try_into().unwrap()) as usize;
        assert_eq!(length % 2, 0);
        assert_eq!(plain.len(), 4 + length + track.channels.len() * 2);
        assert_eq!(plain[4 + length..6 + length], i16::MIN.to_le_bytes());
    }

    #[test]
    fn a_wall_is_not_the_air() {
        assert!(!is_airborne([0.0, 0.0, 17.0]));
        assert!(!is_airborne([4079.0, 0.0, 900.0]));
        assert!(!is_airborne([4000.0, 0.0, 90.0]));
        assert!(!is_airborne([3400.0, 4640.0, 700.0]));
        assert!(!is_airborne([0.0, 0.0, 2027.0]));
        assert!(is_airborne([0.0, 0.0, 300.0]));
        assert!(is_airborne([3000.0, 0.0, 900.0]));
    }

    #[test]
    fn a_body_at_rest_does_not_creep() {
        let reading = |time, x| Reading {
            time,
            place: [x, 0.0, 0.0],
            turn: [0.0, 0.0, 0.0, 1.0],
            speed: 0.0,
        };
        let readings = [reading(0.0, 0.0), reading(2.0, 10.0), reading(2.1, 20.0)];
        let x: Vec<f32> = sampled(&readings, &[0.0, 1.9, 2.05, 3.0])
            .iter()
            .map(|body| body.place[0].round())
            .collect();
        assert_eq!(x, [0.0, 0.0, 15.0, 20.0]);
    }
}
