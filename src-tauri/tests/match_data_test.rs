//! What ends up in the database when the game sends what it really sends:
//! wire messages go through the parser and the session, and the assertions
//! read SQLite back.

use chrono::{DateTime, Duration, Utc};
use rl_stats_lib::core::models::{BallHit, PlayerStats};
use rl_stats_lib::core::parser::parse_event;
use rl_stats_lib::core::session::{MatchPhase, SessionManager};
use rl_stats_lib::core::settings::{get_settings, set_settings};
use rl_stats_lib::core::storage::cloud_pull::{apply_remote_changes, RemoteChange};
use rl_stats_lib::core::storage::{self, init_storage, sync, DbPool};
use serde_json::{json, Value};

const ME: &str = "Steam|111|0";
const RIVAL: &str = "Epic|222|0";

struct Game {
    session: SessionManager,
    now: DateTime<Utc>,
    clock: i32,
    score: [i32; 2],
    replay: bool,
    /// Somebody won: the final state is what the game keeps sending.
    over: bool,
    /// Only matches played on a server have one.
    guid: Option<&'static str>,
    boost: i32,
}

impl Game {
    fn new() -> Self {
        Self {
            session: SessionManager::new(5),
            now: DateTime::from_timestamp(1_790_000_000, 0).unwrap(),
            clock: 300,
            score: [0, 0],
            replay: false,
            over: false,
            guid: Some("A1B2"),
            boost: 33,
        }
    }

    /// The game sends `Data` as a string with JSON inside.
    fn send(&mut self, event: &str, data: Value) {
        let line = json!({ "Event": event, "Data": data.to_string() }).to_string();
        self.session
            .handle_event_at(parse_event(&line).unwrap(), self.now);
    }

    fn tick(&mut self) {
        let score = self.score;
        let mut me = json!({
            "Name": "Yo", "PrimaryId": ME, "Shortcut": 1, "TeamNum": 0,
            "Score": 100, "Goals": score[0], "Shots": 1, "Assists": 0, "Saves": 0,
            "Touches": 5, "CarTouches": 1, "Demos": 0,
            "Loadout": ["None", "body_grain", "None"],
            "bHasCar": true, "bOnGround": true, "Speed": 72.0,
        });
        // An empty tank is not sent.
        if self.boost > 0 {
            me["Boost"] = json!(self.boost);
        }
        let mut data = json!({
            "Players": [me, {
                "Name": "Rival", "PrimaryId": RIVAL, "Shortcut": 5, "TeamNum": 1,
                "Score": 90, "Goals": score[1], "Shots": 1, "Assists": 0, "Saves": 0,
                "Touches": 4, "CarTouches": 1, "Demos": 0,
                "Loadout": ["Body_Octane", "None"],
            }],
            "Game": {
                "Teams": [
                    { "Name": "Blue", "TeamNum": 0, "Score": score[0] },
                    { "Name": "Orange", "TeamNum": 1, "Score": score[1] },
                ],
                "PlaylistId": 10, "TimeSeconds": self.clock, "bOvertime": false,
                "Ball": { "Speed": 10.0, "TeamNum": 0 }, "bReplay": self.replay,
                "bHasWinner": self.over, "Winner": "", "Arena": "Stadium_P", "bHasTarget": false,
            },
        });
        if let Some(guid) = self.guid {
            data["MatchGuid"] = json!(guid);
        }
        self.send("UpdateState", data);
    }

    fn play(&mut self, seconds: i32) {
        self.run(seconds, !self.replay);
    }

    /// Time goes by with the game clock stopped.
    fn wait(&mut self, seconds: i32) {
        self.run(seconds, false);
    }

    /// At the 20 snapshots a second the app asks for.
    fn run(&mut self, seconds: i32, clock_moves: bool) {
        for _ in 0..seconds {
            for _ in 0..20 {
                self.now += Duration::milliseconds(50);
                self.tick();
            }
            if clock_moves {
                self.clock -= 1;
            }
        }
    }

    fn start(&mut self) {
        self.send("MatchCreated", json!({}));
        self.send("MatchInitialized", json!({}));
        self.tick();
        self.send("CountdownBegin", json!({}));
        self.send("RoundStarted", json!({}));
    }

    fn hit(&mut self, name: &str, shortcut: i32, team: i32, speed: f64) {
        self.send(
            "BallHit",
            json!({
                "Players": [{ "Name": name, "Shortcut": shortcut, "TeamNum": team }],
                "Ball": {
                    "PreHitSpeed": 20.2, "PostHitSpeed": speed,
                    "Location": { "X": -1446.9, "Y": 4513.8, "Z": 93.2 },
                },
            }),
        );
    }

    fn goal(&mut self) {
        self.send(
            "GoalScored",
            json!({
                "GoalSpeed": 92.4, "GoalTime": 27,
                "ImpactLocation": { "X": -242.9, "Y": 5218.5, "Z": 134.7 },
                "Scorer": { "Name": "Yo", "Shortcut": 1, "TeamNum": 0 },
                "BallLastTouch": {
                    "Player": { "Name": "Rival", "Shortcut": 5, "TeamNum": 1 },
                    "Speed": 65.2,
                },
            }),
        );
    }

    fn save(&mut self, pool: &DbPool) -> i64 {
        self.session.persist_finished_match(pool).unwrap().match_id
    }
}

fn database() -> DbPool {
    let dir = std::env::temp_dir().join("rl_test_dbs");
    std::fs::create_dir_all(&dir).unwrap();
    let pool = init_storage(dir.join(format!("data_{}.db", uuid::Uuid::new_v4()))).unwrap();
    let mut settings = get_settings(&pool).unwrap();
    settings.local_primary_id = Some(ME.into());
    set_settings(&pool, &settings).unwrap();
    pool
}

fn events_of(pool: &DbPool, match_id: i64, kind: &str) -> Vec<Value> {
    storage::get_match_events(pool, match_id)
        .unwrap()
        .into_iter()
        .filter(|event| event.event_type == kind)
        .map(|event| serde_json::from_str(&event.event_data).unwrap())
        .collect()
}

fn stats_of(pool: &DbPool, match_id: i64, primary_id: &str) -> PlayerStats {
    let (_, players) = storage::get_match_detail(pool, match_id).unwrap();
    let player = players.into_iter().find(|p| p.primary_id == primary_id);
    player.unwrap().stats
}

#[test]
fn a_match_keeps_cars_boost_goals_and_touches() {
    let pool = database();
    let mut game = Game::new();
    game.start();
    game.play(10);
    game.boost = 0;
    game.play(10);
    game.boost = 100;
    game.play(10);
    game.hit("Rival", 5, 1, 105.4);
    game.now += Duration::seconds(1);
    game.hit("Yo", 1, 0, 116.2);
    game.send(
        "CrossbarHit",
        json!({
            "BallLocation": { "X": 880.0, "Y": 5120.0, "Z": 640.0 }, "BallSpeed": 101.5,
            "BallLastTouch": { "Player": { "Name": "Yo", "Shortcut": 1, "TeamNum": 0 } },
        }),
    );
    game.score = [1, 0];
    game.goal();
    game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
    let match_id = game.save(&pool);

    let (stored, _) = storage::get_match_detail(&pool, match_id).unwrap();
    assert_eq!(
        (stored.winner, stored.status.as_str()),
        (Some(0), "completed")
    );

    let mine = stats_of(&pool, match_id, ME);
    assert_eq!(mine.car.as_deref(), Some("body_grain"));
    assert_eq!(mine.speed, 72.0);
    // 33, 0 and 100 for ten seconds each.
    assert_eq!(mine.boost, 44);
    assert_eq!(
        mine.hits,
        vec![BallHit(-1447, 4514, 93, 20, 116, Some(271), Some(310))]
    );
    let telemetry = mine.telemetry.unwrap();
    assert!((29.9..=30.1).contains(&telemetry.seconds), "{telemetry:?}");
    assert_eq!(telemetry.avg_speed, 72.0);
    assert_eq!(telemetry.boost_used, 33);
    assert_eq!(telemetry.boost_collected, 100);
    assert_eq!(telemetry.empty_seconds, 10.0);
    assert_eq!(telemetry.full_seconds, 10.0);
    assert_eq!(telemetry.air_seconds, 0.0);

    // The game shows the car a rival picked, but not what it does with it.
    let rival = stats_of(&pool, match_id, RIVAL);
    assert_eq!(rival.car.as_deref(), Some("body_octane"));
    assert_eq!((rival.speed, rival.boost), (0.0, 0));
    assert!(rival.telemetry.is_none());
    assert_eq!(rival.hits.len(), 1);

    let goals = events_of(&pool, match_id, "GoalScored");
    assert_eq!(goals.len(), 1);
    assert_eq!(goals[0]["ballSpeed"], 92.4);
    assert_eq!(goals[0]["location"], json!([-242.9, 5218.5, 134.7]));
    assert_eq!(goals[0]["lastTouch"]["name"], "Rival");
    let crossbars = events_of(&pool, match_id, "CrossbarHit");
    assert_eq!(crossbars[0]["player"]["name"], "Yo");
    assert_eq!(crossbars[0]["ballSpeed"], 101.5);
}

#[test]
fn the_replay_of_a_goal_adds_nothing() {
    let pool = database();
    let mut game = Game::new();
    game.start();
    game.play(20);
    game.score = [1, 0];
    game.tick();
    game.goal();
    game.replay = true;
    game.boost = 100;
    game.play(6);
    game.hit("Yo", 1, 0, 90.0);
    game.goal();
    // The copy can also land once the replay is over.
    game.replay = false;
    game.boost = 33;
    game.tick();
    game.goal();
    game.send("CountdownBegin", json!({}));
    game.wait(3);
    game.send("RoundStarted", json!({}));
    game.play(5);
    game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
    let match_id = game.save(&pool);

    assert_eq!(events_of(&pool, match_id, "GoalScored").len(), 1);
    let mine = stats_of(&pool, match_id, ME);
    assert!(mine.hits.is_empty());
    let telemetry = mine.telemetry.unwrap();
    assert!((24.8..=25.1).contains(&telemetry.seconds), "{telemetry:?}");
    assert_eq!(telemetry.boost_collected, 0);
}

#[test]
fn every_goal_counts_when_the_clock_never_moves() {
    let pool = database();
    let mut game = Game::new();
    game.start();
    for goals in 1..=3 {
        game.wait(8);
        game.score = [goals, 0];
        game.tick();
        game.goal();
        game.send("CountdownBegin", json!({}));
        game.wait(3);
        game.send("RoundStarted", json!({}));
    }
    game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
    let match_id = game.save(&pool);
    assert_eq!(events_of(&pool, match_id, "GoalScored").len(), 3);
}

#[test]
fn watching_a_saved_replay_is_not_a_match() {
    let pool = database();
    // Announced, or only recognisable because nothing in it is live.
    for announced in [true, false] {
        let mut game = Game::new();
        if announced {
            game.send("ReplayCreated", json!({}));
        }
        game.send("MatchCreated", json!({}));
        game.replay = true;
        game.play(10);
        assert!(game.session.is_saved_replay());
        assert!(game.session.live_state().is_replay);
        assert!(!game.session.is_real_match());
        assert!(!game.session.force_finalize_for_exit());
        game.score = [1, 0];
        game.goal();
        game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
        assert_eq!(game.session.phase(), &MatchPhase::Waiting);
        assert!(game.session.persist_finished_match(&pool).is_err());

        // The next real match starts clean.
        game.replay = false;
        game.start();
        game.play(2);
        assert!(!game.session.is_saved_replay());
        assert!(game.session.is_real_match());
    }
    assert_eq!(storage::get_match_count(&pool).unwrap(), 0);
}

#[test]
fn the_podium_is_not_another_match() {
    let pool = database();
    let mut game = Game::new();
    game.guid = None;
    for played in 1..=2 {
        game.over = false;
        game.start();
        game.play(5);
        game.score = [1, 0];
        game.over = true;
        game.tick();
        game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
        game.save(&pool);

        // Saved while the scoreboard is still up.
        game.wait(5);
        game.send("PodiumStart", json!({}));
        game.wait(5);
        game.send("MatchDestroyed", json!({}));
        assert_eq!(game.session.phase(), &MatchPhase::Waiting);
        let conn = pool.get().unwrap();
        let stored: i64 = conn
            .query_row("SELECT COUNT(*) FROM matches", [], |row| row.get(0))
            .unwrap();
        assert_eq!(stored, played);
    }
}

#[test]
fn a_match_is_recorded_even_if_its_start_was_missed() {
    let pool = database();
    let mut game = Game::new();
    game.guid = None;
    game.start();
    game.score = [1, 0];
    game.over = true;
    game.play(5);
    game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
    let first = game.save(&pool);
    game.wait(5);

    // The connection dropped on the podium and came back during the next one.
    game.over = false;
    game.score = [0, 2];
    game.play(60);
    game.send("MatchEnded", json!({ "WinnerTeamNum": 1 }));
    let second = game.save(&pool);

    assert_ne!(first, second);
    let (stored, _) = storage::get_match_detail(&pool, second).unwrap();
    assert_eq!((stored.score_blue, stored.score_orange), (0, 2));
    let seconds = stats_of(&pool, second, ME).telemetry.unwrap().seconds;
    assert!((57.0..=60.0).contains(&seconds), "{seconds}");
}

#[test]
fn connecting_during_a_goal_replay_still_records_the_match() {
    let pool = database();
    let mut game = Game::new();
    game.replay = true;
    game.play(3);
    game.replay = false;
    game.play(3);
    game.score = [0, 1];
    game.tick();
    game.send("MatchEnded", json!({ "WinnerTeamNum": 1 }));
    game.save(&pool);
    assert_eq!(storage::get_match_count(&pool).unwrap(), 1);
}

#[test]
fn a_match_the_game_calls_off_counts_for_nobody() {
    let pool = database();
    // Even with a score, and even after a whole match worth of time.
    for score in [[0, 0], [2, 1]] {
        let mut game = Game::new();
        game.start();
        game.play(30);
        game.score = score;
        game.tick();
        game.now += Duration::seconds(400);
        game.send("MatchEnded", json!({ "WinnerTeamNum": -1 }));
        assert!(game.session.is_real_match());
        let match_id = game.save(&pool);

        let (stored, _) = storage::get_match_detail(&pool, match_id).unwrap();
        assert_eq!((stored.winner, stored.status.as_str()), (None, "cancelled"));
        storage::delete_match(&pool, match_id).unwrap();
    }
    let rollups = storage::get_daily_rollups(&pool, "2000-01-01", "2100-01-01").unwrap();
    assert!(rollups.iter().all(|day| day.matches_played == 0));
}

#[test]
fn another_device_gets_everything_that_was_measured() {
    let (here, there) = (database(), database());
    sync::arm_sync_outbox(&here).unwrap();
    let mut game = Game::new();
    game.start();
    game.play(5);
    game.hit("Yo", 1, 0, 80.0);
    game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
    let match_id = game.save(&here);
    let mut changes: Vec<RemoteChange> = sync::get_pending_hydrated_changes(&here, 500)
        .unwrap()
        .into_iter()
        .map(|change| RemoteChange {
            server_revision: change.id,
            entity_type: change.entity_type,
            entity_key: change.entity_key,
            operation: "upsert".into(),
            payload_json: change.payload_json,
        })
        .collect();

    let same_match = |changes: &[RemoteChange]| {
        apply_remote_changes(&there.get().unwrap(), changes).unwrap();
        let mine = stats_of(&there, 1, ME);
        let original = stats_of(&here, match_id, ME);
        assert!(original.telemetry.is_some() && original.hits.len() == 1);
        assert_eq!(mine.car, original.car);
        assert_eq!(mine.telemetry, original.telemetry);
        assert_eq!(mine.hits, original.hits);
        assert_eq!((mine.speed, mine.boost), (original.speed, original.boost));
    };
    same_match(&changes);

    // A device still on 4.3 sends the row back with what it knows of it.
    for change in &mut changes {
        let row = change.payload_json.as_object_mut().unwrap();
        for field in ["car", "telemetry_json", "hits_json"] {
            row.remove(field);
        }
        row.insert("boost".into(), json!(7));
    }
    same_match(&changes);
}

#[test]
fn matches_stored_wrong_by_older_versions_are_repaired() {
    let pool = database();
    let mut game = Game::new();
    game.start();
    game.play(5);
    game.score = [1, 0];
    game.goal();
    game.send("MatchEnded", json!({ "WinnerTeamNum": 0 }));
    let match_id = game.save(&pool);

    // What 4.3 left behind: the goal again, and the winner of a no contest.
    let goal = storage::get_match_events(&pool, match_id)
        .unwrap()
        .into_iter()
        .find(|event| event.event_type == "GoalScored")
        .unwrap();
    let mut ghost: Value = serde_json::from_str(&goal.event_data).unwrap();
    ghost["scorer"]["name"] = json!("");
    for data in [goal.event_data.clone(), ghost.to_string()] {
        let later = goal.occurred_at + Duration::seconds(9);
        storage::insert_match_event(&pool, match_id, "GoalScored", &data, later).unwrap();
    }
    let conn = pool.get().unwrap();
    conn.execute("UPDATE matches SET winner = -1", []).unwrap();
    drop(conn);

    assert_eq!(storage::remove_replayed_goals(&pool).unwrap(), 2);
    assert_eq!(storage::cancel_no_contest_matches(&pool).unwrap(), 1);
    assert_eq!(events_of(&pool, match_id, "GoalScored").len(), 1);
    let (stored, _) = storage::get_match_detail(&pool, match_id).unwrap();
    assert_eq!((stored.winner, stored.status.as_str()), (None, "cancelled"));

    // Nothing left to repair.
    assert_eq!(storage::remove_replayed_goals(&pool).unwrap(), 0);
    assert_eq!(storage::cancel_no_contest_matches(&pool).unwrap(), 0);
}
