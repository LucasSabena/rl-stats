//! From a replay saved in the game to the movement its match shows.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};
use rl_stats_lib::core::history_import::replay::read_replay;
use rl_stats_lib::core::history_import::track::{Moment, Track};
use rl_stats_lib::core::history_import::watch::ReplayWatcher;
use rl_stats_lib::core::models::{BallHit, PlayerStats, PlayerTelemetry};
use rl_stats_lib::core::settings::{get_settings, set_settings};
use rl_stats_lib::core::storage::{
    self, init_storage, DbPool, FinishMatchUpdate, HistoryImporter, MatchPlayerRow,
};

const REPLAY: &[u8] = include_bytes!("fixtures/ranked_doubles.replay");
const ID: &str = "0F1E2D3C4B5A69788796A5B4C3D2E1F0";
const GUID: &str = "A1B2C3D4E5F60718293A4B5C6D7E8F90";
const ME: &str = "PS4|1000000000000000004|0";
const RIVAL: &str = "Epic|e1000000000000000000000000000001|0";

struct Pc {
    folder: PathBuf,
    pool: DbPool,
}

impl Pc {
    fn new() -> Self {
        let folder = std::env::temp_dir().join(format!("rl_track_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(folder.join("Demos")).unwrap();
        let pool = init_storage(folder.join("test.db")).unwrap();
        let mut settings = get_settings(&pool).unwrap();
        settings.local_primary_id = Some(ME.into());
        set_settings(&pool, &settings).unwrap();
        Self { folder, pool }
    }

    fn demos(&self) -> Vec<PathBuf> {
        vec![self.folder.join("Demos")]
    }

    /// The match of the replay, as the app records it live.
    fn play(&self) -> i64 {
        let time = |text| DateTime::parse_from_rfc3339(text).unwrap().to_utc();
        let start = time("2026-06-10T21:13:44Z");
        let id = storage::insert_match(&self.pool, GUID, start, None, true, Some("ranked"), None);
        let id = id.unwrap();
        let update = FinishMatchUpdate {
            end_time: time("2026-06-10T21:14:45Z"),
            score_blue: 1,
            score_orange: 1,
            winner: Some(1),
            is_overtime: false,
            duration_seconds: 61,
            status: "completed",
        };
        storage::finish_match(&self.pool, id, update).unwrap();
        for (primary_id, team_num) in [(ME, 0), (RIVAL, 1)] {
            let mine = primary_id == ME;
            let row = MatchPlayerRow {
                player_id: storage::get_or_create_player(&self.pool, primary_id, "x").unwrap(),
                team_num,
                stats: PlayerStats {
                    speed: if mine { 77.0 } else { 0.0 },
                    telemetry: mine.then(|| PlayerTelemetry {
                        seconds: 50.0,
                        ..Default::default()
                    }),
                    ..Default::default()
                },
                head_to_head_json: None,
            };
            storage::insert_match_player(&self.pool, id, row).unwrap();
        }
        id
    }

    fn save_replay(&self, age: Duration) {
        let file = self.folder.join("Demos").join(format!("{ID}.replay"));
        std::fs::write(&file, REPLAY).unwrap();
        let file = std::fs::File::options().write(true).open(file).unwrap();
        file.set_modified(SystemTime::now() - age).unwrap();
    }

    fn track_file(&self) -> PathBuf {
        storage::tracks_folder(&self.folder.join("test.db")).join(format!("{ID}.track"))
    }

    fn stats(&self, match_id: i64, primary_id: &str) -> PlayerStats {
        let (_, players) = storage::get_match_detail(&self.pool, match_id).unwrap();
        let player = players.into_iter().find(|p| p.primary_id == primary_id);
        player.unwrap().stats
    }
}

impl Drop for Pc {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.folder);
    }
}

const MINUTE: Duration = Duration::from_secs(60);

#[test]
fn a_track_has_the_whole_match() {
    let found = read_replay(REPLAY, &Utc).unwrap();
    let track = found.track.unwrap();
    // Two rounds: blue left after the second goal.
    assert_eq!(track.cuts.len(), 2);
    let seconds = track.samples as f64 / track.hz;
    assert!((20.0..61.0).contains(&seconds), "{seconds}");
    assert_eq!(track.channels.len(), track.samples * (4 + 9 * 4));

    let channel = |index: usize| &track.channels[index * track.samples..][..track.samples];
    let goals: Vec<_> = track
        .events
        .iter()
        .filter(|event| event.kind == Moment::Goal)
        // Blue scores where y grows. The ball stays by the line it crossed.
        .map(|goal| (goal.team, goal.player, channel(2)[goal.at] > 5000))
        .collect();
    assert_eq!(goals, [(0, Some(3), true), (1, Some(1), false)]);
    assert!(channel(1).iter().all(|x| x.abs() <= 4100));
    for player in 0..4 {
        let boost = channel(4 + 9 * player + 7);
        assert!(boost.iter().all(|boost| (-1..=100).contains(boost)));
        assert!(track.positions(player).flatten().count() > track.samples / 2);
    }

    let telemetry = found.players[3].stats.telemetry.as_ref().unwrap();
    assert!((20.0..60.0).contains(&telemetry.seconds), "{telemetry:?}");
    assert!((10.0..83.0).contains(&telemetry.avg_speed), "{telemetry:?}");
    assert!(found.players[3].stats.speed <= 83.0);

    let packed = track.pack().unwrap();
    assert!(packed.len() * 5 < REPLAY.len(), "{}", packed.len());
    assert_eq!(Track::unpack(&packed).unwrap(), track);
}

#[test]
fn a_saved_replay_completes_its_match() {
    let pc = Pc::new();
    let match_id = pc.play();
    assert_eq!(storage::match_track(&pc.pool, match_id).unwrap(), None);

    let mut watcher = ReplayWatcher::default();
    assert!(watcher.scan(&pc.pool, &pc.demos()).unwrap().is_empty());
    // Still being written.
    pc.save_replay(Duration::ZERO);
    assert!(watcher.scan(&pc.pool, &pc.demos()).unwrap().is_empty());
    pc.save_replay(MINUTE);
    assert_eq!(watcher.scan(&pc.pool, &pc.demos()).unwrap(), [match_id]);
    assert!(watcher.scan(&pc.pool, &pc.demos()).unwrap().is_empty());
    let mut reopened = ReplayWatcher::default();
    assert!(reopened.scan(&pc.pool, &pc.demos()).unwrap().is_empty());

    assert!(storage::match_track(&pc.pool, match_id).unwrap().is_some());
    // What the game told live stays; what it hides of the rivals comes in.
    let mine = pc.stats(match_id, ME);
    assert_eq!((mine.speed, mine.telemetry.unwrap().seconds), (77.0, 50.0));
    let rival = pc.stats(match_id, RIVAL);
    assert!(rival.speed > 20.0 && rival.telemetry.is_some());

    let heat = |pid: &str| {
        let ids = [pid.to_string()];
        storage::position_heat(&pc.pool, &ids, "2026-06-01", "2026-06-30", None, None).unwrap()
    };
    let mine = heat(ME);
    assert_eq!(
        (mine.matches, mine.seconds.len()),
        (1, mine.columns * mine.rows)
    );
    assert!((20.0..61.0).contains(&mine.seconds.iter().sum::<f32>()));
    assert_eq!(heat("Steam|404|0").matches, 0);

    storage::delete_match(&pc.pool, match_id).unwrap();
    assert!(pc.track_file().exists());
    assert_eq!(storage::remove_lost_tracks(&pc.pool).unwrap(), 1);
    assert!(!pc.track_file().exists());
    // Deleted by the player: the replay does not bring it back.
    let mut reopened = ReplayWatcher::default();
    assert!(reopened.scan(&pc.pool, &pc.demos()).unwrap().is_empty());
}

#[test]
fn a_replay_waits_for_its_match_and_adds_none() {
    let pc = Pc::new();
    let mut watcher = ReplayWatcher::default();
    assert!(watcher.scan(&pc.pool, &pc.demos()).unwrap().is_empty());
    storage::set_replays_seen_until(&pc.pool, Utc::now() - chrono::Duration::hours(1)).unwrap();
    let mut watcher = ReplayWatcher::default();
    pc.save_replay(MINUTE);
    assert!(watcher.scan(&pc.pool, &pc.demos()).unwrap().is_empty());
    assert!(!pc.track_file().exists());

    let match_id = pc.play();
    assert_eq!(watcher.scan(&pc.pool, &pc.demos()).unwrap(), [match_id]);
}

#[test]
fn replays_read_before_get_their_track() {
    let pc = Pc::new();
    pc.save_replay(MINUTE);
    let found = read_replay(REPLAY, &Utc).unwrap();
    let mut importer = HistoryImporter::new(&pc.pool).unwrap();
    importer.save(&pc.pool, &found).unwrap();
    assert!(pc.track_file().exists());
    std::fs::remove_file(pc.track_file()).unwrap();
    storage::set_replays_seen_until(&pc.pool, Utc::now()).unwrap();

    let scan = || ReplayWatcher::default().scan(&pc.pool, &pc.demos());
    assert_eq!(scan().unwrap().len(), 1);
    assert!(pc.track_file().exists());
    assert!(scan().unwrap().is_empty());
}

#[test]
fn hits_without_a_time_are_still_read() {
    let old: BallHit = serde_json::from_str("[1,2,3,4,5,null]").unwrap();
    assert_eq!(old, BallHit(1, 2, 3, 4, 5, None, None));
    let new: BallHit = serde_json::from_str("[1,2,3,4,5,9,70]").unwrap();
    assert_eq!(new, BallHit(1, 2, 3, 4, 5, Some(9), Some(70)));
}

#[test]
fn a_track_never_leaves_its_folder() {
    let pc = Pc::new();
    let mut found = read_replay(REPLAY, &Utc).unwrap();
    found.source_id = "../evil".into();
    let mut importer = HistoryImporter::new(&pc.pool).unwrap();
    importer.save(&pc.pool, &found).unwrap();
    assert!(!Path::new(&pc.folder).join("evil.track").exists());
}
