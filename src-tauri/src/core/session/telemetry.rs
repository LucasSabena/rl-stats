//! Per-player numbers the scoreboard does not have, measured from the stream:
//! boost, speed and time in the air tick by tick, plus every hit on the ball.
//!
//! Only play counts. The countdown, the celebration after a goal and the
//! replays would add seconds standing still or somebody else's driving.

use crate::core::models::{BallHit, BallHitData, LivePlayer, PlayerTelemetry};
use chrono::{DateTime, Utc};
use std::collections::HashMap;

/// Longest gap between two readings that still counts as continuous play.
/// The stream sends 20 a second; anything longer is a pause or a dropout.
const MAX_GAP_SECONDS: f64 = 1.0;
const SMALL_PAD: i32 = 12;
/// Boost a car comes back with after a demolition.
const RESPAWN_BOOST: i32 = 33;
/// Two hits by the same player closer than this are one touch (a dribble
/// reports a contact every few frames). The stronger one is kept.
const SAME_TOUCH_MILLIS: i64 = 250;
/// Far above any real match; keeps a long Free Play from growing forever.
const MAX_HITS_PER_PLAYER: usize = 500;

/// Everything measured about one player.
#[derive(Default)]
pub struct Measured {
    pub telemetry: Option<PlayerTelemetry>,
    pub top_speed: f64,
    pub avg_boost: i32,
    pub hits: Vec<BallHit>,
}

#[derive(Default)]
pub struct TelemetryTracker {
    in_play: bool,
    /// Game clock while play is stopped. It moving again proves play resumed
    /// even if the round marker never arrived.
    stopped_clock: Option<i32>,
    cars: HashMap<String, CarTotals>,
    hits: HashMap<String, Vec<(DateTime<Utc>, BallHit)>>,
}

impl TelemetryTracker {
    pub fn start_play(&mut self) {
        self.in_play = true;
        self.stopped_clock = None;
        // Whatever changed since the last reading was not play: the kickoff
        // gives everybody a new car with new boost.
        for car in self.cars.values_mut() {
            car.last = None;
        }
    }

    pub fn stop_play(&mut self) {
        self.in_play = false;
        self.stopped_clock = None;
    }

    pub fn tick(&mut self, at: DateTime<Utc>, clock: i32, players: &HashMap<String, LivePlayer>) {
        if !self.in_play {
            let stopped = *self.stopped_clock.get_or_insert(clock);
            // One second of slack: the clock may land right after the goal.
            if (clock - stopped).abs() < 2 {
                return;
            }
            self.start_play();
        }
        for (key, player) in players {
            let (Some(speed), Some(boost)) = (player.speed, player.boost) else {
                continue;
            };
            if !self.cars.contains_key(key) {
                self.cars.insert(key.clone(), CarTotals::default());
            }
            if let Some(car) = self.cars.get_mut(key) {
                if player.demolished {
                    car.last = None;
                } else {
                    car.add(at, speed, boost, player.airborne, player.supersonic);
                }
            }
        }
    }

    pub fn hit(&mut self, at: DateTime<Utc>, key: String, clock: Option<i32>, data: &BallHitData) {
        let Some([x, y, z]) = data.location.as_deref() else {
            return;
        };
        let hit = BallHit(
            x.round() as i32,
            y.round() as i32,
            z.round() as i32,
            data.pre_speed.round() as i32,
            data.post_speed.round() as i32,
            clock,
            None,
        );
        // Nobody can hit the ball before the kickoff.
        if !self.in_play {
            self.start_play();
        }
        let hits = self.hits.entry(key).or_default();
        if let Some((since, last)) = hits.last_mut() {
            if (at - *since).num_milliseconds() < SAME_TOUCH_MILLIS {
                *since = at;
                if hit.4 > last.4 {
                    *last = hit;
                }
                return;
            }
        }
        if hits.len() < MAX_HITS_PER_PLAYER {
            hits.push((at, hit));
        }
    }

    /// The hits are timed from `start`.
    pub fn measured(&self, key: &str, start: Option<DateTime<Utc>>) -> Measured {
        let mut measured = self
            .cars
            .get(key)
            .map(CarTotals::summary)
            .unwrap_or_default();
        if let Some(hits) = self.hits.get(key) {
            measured.hits = hits
                .iter()
                .map(|(at, hit)| {
                    let mut hit = *hit;
                    hit.6 = start.map(|start| ((*at - start).num_milliseconds() / 100) as i32);
                    hit
                })
                .collect();
        }
        measured
    }
}

#[derive(Default)]
struct CarTotals {
    /// Previous reading: when, and how much boost it had.
    last: Option<(DateTime<Utc>, i32)>,
    top_speed: f64,
    seconds: f64,
    supersonic_seconds: f64,
    air_seconds: f64,
    empty_seconds: f64,
    full_seconds: f64,
    /// Integrals over time, in km/h and boost times seconds.
    speed_area: f64,
    boost_area: f64,
    boost_used: i32,
    boost_collected: i32,
}

impl CarTotals {
    fn add(&mut self, at: DateTime<Utc>, speed: f64, boost: i32, airborne: bool, supersonic: bool) {
        let Some((since, before)) = self.last.replace((at, boost)) else {
            return;
        };
        let elapsed = (at - since).num_microseconds().unwrap_or(0) as f64 / 1_000_000.0;
        if !(0.0..=MAX_GAP_SECONDS).contains(&elapsed) {
            return;
        }

        self.top_speed = self.top_speed.max(speed);
        self.seconds += elapsed;
        self.speed_area += speed * elapsed;
        self.boost_area += f64::from(boost) * elapsed;
        for (happens, seconds) in [
            (supersonic, &mut self.supersonic_seconds),
            (airborne, &mut self.air_seconds),
            (boost == 0, &mut self.empty_seconds),
            (boost == 100, &mut self.full_seconds),
        ] {
            if happens {
                *seconds += elapsed;
            }
        }

        let change = boost - before;
        if change < 0 {
            self.boost_used -= change;
        } else if change <= SMALL_PAD || boost != RESPAWN_BOOST {
            self.boost_collected += change;
        }
    }

    fn summary(&self) -> Measured {
        if self.seconds < 1.0 {
            return Measured::default();
        }
        let tenths = |value: f64| (value * 10.0).round() / 10.0;
        Measured {
            top_speed: tenths(self.top_speed),
            avg_boost: (self.boost_area / self.seconds).round() as i32,
            telemetry: Some(PlayerTelemetry {
                seconds: tenths(self.seconds),
                avg_speed: tenths(self.speed_area / self.seconds),
                // km/h times seconds to metres.
                distance: (self.speed_area / 3.6).round(),
                supersonic_seconds: tenths(self.supersonic_seconds),
                air_seconds: tenths(self.air_seconds),
                boost_used: self.boost_used,
                boost_collected: self.boost_collected,
                empty_seconds: tenths(self.empty_seconds),
                full_seconds: tenths(self.full_seconds),
            }),
            hits: Vec::new(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(millis: i64) -> DateTime<Utc> {
        DateTime::from_timestamp_millis(1_700_000_000_000 + millis).unwrap()
    }

    fn car(speed: f64, boost: i32) -> LivePlayer {
        LivePlayer {
            speed: Some(speed),
            boost: Some(boost),
            ..Default::default()
        }
    }

    fn one(player: LivePlayer) -> HashMap<String, LivePlayer> {
        HashMap::from([("me".to_string(), player)])
    }

    /// Feeds one reading every 50 ms, like the real stream.
    fn play(tracker: &mut TelemetryTracker, from: i64, readings: &[LivePlayer]) -> i64 {
        let mut now = from;
        for player in readings {
            tracker.tick(at(now), 200, &one(player.clone()));
            now += 50;
        }
        now
    }

    #[test]
    fn boost_used_and_collected_follow_the_tank() {
        let mut tracker = TelemetryTracker::default();
        tracker.start_play();
        let tank = [33, 30, 25, 37, 20, 0, 0, 100, 100, 88];
        let readings: Vec<_> = std::iter::repeat_n(33, 20)
            .chain(tank)
            .map(|boost| car(50.0, boost))
            .collect();
        play(&mut tracker, 0, &readings);

        let telemetry = tracker.measured("me", None).telemetry.unwrap();
        assert_eq!(telemetry.boost_used, 3 + 5 + 17 + 20 + 12);
        assert_eq!(telemetry.boost_collected, 12 + 100);
        assert_eq!(telemetry.empty_seconds, 0.1);
        assert_eq!(telemetry.full_seconds, 0.1);
    }

    #[test]
    fn a_respawn_is_not_a_pad() {
        let mut tracker = TelemetryTracker::default();
        tracker.start_play();
        let wreck = LivePlayer {
            demolished: true,
            ..car(0.0, 5)
        };
        let mut readings = vec![car(40.0, 5); 25];
        readings.extend(vec![wreck; 60]);
        readings.extend(vec![car(10.0, 33); 2]);
        play(&mut tracker, 0, &readings);

        let telemetry = tracker.measured("me", None).telemetry.unwrap();
        assert_eq!(telemetry.boost_collected, 0);
        // The three seconds as a wreck are not play.
        assert!(telemetry.seconds < 2.0, "{}", telemetry.seconds);
    }

    #[test]
    fn only_play_is_measured() {
        let mut tracker = TelemetryTracker::default();
        tracker.start_play();
        let now = play(&mut tracker, 0, &vec![car(72.0, 50); 41]);
        tracker.stop_play();
        // Goal: the car stands still through the replay and the countdown.
        let now = play(&mut tracker, now, &vec![car(0.0, 33); 200]);
        tracker.start_play();
        play(&mut tracker, now, &vec![car(72.0, 33); 41]);

        let measured = tracker.measured("me", None);
        let telemetry = measured.telemetry.unwrap();
        assert_eq!(telemetry.seconds, 4.0);
        assert_eq!(telemetry.avg_speed, 72.0);
        assert_eq!(telemetry.distance, 80.0);
        assert_eq!(measured.avg_boost, 42);
        // 50 to 33 happened between rounds: nobody burned it.
        assert_eq!(telemetry.boost_used, 0);
    }

    #[test]
    fn a_moving_clock_resumes_play_without_a_round_marker() {
        let mut tracker = TelemetryTracker::default();
        let players = one(car(50.0, 33));
        for (second, clock) in [300, 300, 299, 298, 297, 296].into_iter().enumerate() {
            for part in 0..10 {
                tracker.tick(at(second as i64 * 1000 + part * 100), clock, &players);
            }
        }
        // Counts from the reading that says 298 on.
        let seconds = tracker.measured("me", None).telemetry.unwrap().seconds;
        assert_eq!(seconds, 2.9);
    }

    #[test]
    fn a_player_whose_car_is_hidden_has_no_telemetry() {
        let mut tracker = TelemetryTracker::default();
        tracker.start_play();
        play(&mut tracker, 0, &vec![LivePlayer::default(); 60]);
        assert!(tracker.measured("me", None).telemetry.is_none());
    }

    #[test]
    fn a_dribble_is_one_touch_and_keeps_the_strongest_hit() {
        let hit = |speed: f64| BallHitData {
            pre_speed: 20.4,
            post_speed: speed,
            location: Some(vec![100.4, -2000.6, 93.0]),
            ..Default::default()
        };
        let mut tracker = TelemetryTracker::default();
        for (millis, speed) in [(0, 40.0), (100, 90.0), (200, 60.0), (900, 30.0)] {
            tracker.hit(at(millis), "me".into(), Some(120), &hit(speed));
        }
        assert_eq!(
            tracker.measured("me", None).hits,
            vec![
                BallHit(100, -2001, 93, 20, 90, Some(120), None),
                BallHit(100, -2001, 93, 20, 30, Some(120), None),
            ]
        );
    }
}
