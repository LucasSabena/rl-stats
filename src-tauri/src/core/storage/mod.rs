use crate::core::models::{
    CameraSettings, ControlSettings, DailyRollup, DeadzoneSettings, HardwareSettings,
    HeadToHeadRecord, Match, MatchEvent, Player, SessionSummary, UserPreset,
};
use crate::error::{AppError, AppResult};
use chrono::{DateTime, Datelike, Local, Timelike, Utc};
use r2d2::{Pool, PooledConnection};
use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::path::Path;
use tracing::{debug, info};

pub mod cloud_pull;
pub mod migrations;
pub mod sync;
pub mod training_packs;

mod analytics;
mod backup;
mod friends;
mod history_import;
mod identity;
mod maintenance;
mod matches;
mod mmr;
mod players;
mod presets;
mod recap;
mod records;
mod rollups;
mod sessions;
mod stats;
mod tracks;
mod transfer;
mod writes;

pub use analytics::*;
pub use backup::*;
pub use friends::*;
pub use history_import::*;
pub(crate) use identity::*;
pub use maintenance::*;
pub use matches::*;
pub use mmr::*;
pub use players::*;
pub use presets::*;
pub use recap::*;
pub use records::*;
pub use rollups::*;
pub use sessions::*;
pub use stats::*;
pub use tracks::*;
pub use transfer::*;
pub use writes::*;

pub type DbConnectionPool = Pool<SqliteConnectionManager>;

/// SQLite connection pool plus a per-pool settings cache.
///
/// `get_settings` is called from dozens of call sites (including the
/// live-match loop) and re-reads ~50 key/value rows on every call. The cache
/// lives on the pool itself, so two profiles (each with its own pool) can
/// never serve each other's settings, and `set_settings` refreshes it on
/// every write. Derefs to the underlying r2d2 pool, so existing `pool.get()`
/// call sites keep working unchanged.
pub struct DbPool {
    inner: DbConnectionPool,
    settings_cache: std::sync::Mutex<Option<crate::core::settings::AppSettings>>,
}

impl std::ops::Deref for DbPool {
    type Target = DbConnectionPool;

    fn deref(&self) -> &Self::Target {
        &self.inner
    }
}

impl DbPool {
    pub(crate) fn cached_settings(&self) -> Option<crate::core::settings::AppSettings> {
        self.settings_cache
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
    }

    pub(crate) fn store_settings(&self, settings: crate::core::settings::AppSettings) {
        if let Ok(mut guard) = self.settings_cache.lock() {
            *guard = Some(settings);
        }
    }

    /// Drops the cached settings so the next read hits the database. Used
    /// after a cloud pull writes settings rows from another device.
    pub(crate) fn invalidate_settings_cache(&self) {
        if let Ok(mut guard) = self.settings_cache.lock() {
            *guard = None;
        }
    }
}

pub struct FinishMatchUpdate {
    pub end_time: DateTime<Utc>,
    pub score_blue: i32,
    pub score_orange: i32,
    pub winner: Option<i32>,
    pub is_overtime: bool,
    pub duration_seconds: i32,
    /// Lifecycle outcome (`completed`/`draw`/`cancelled`), derived by the
    /// caller via `derive_match_status`.
    pub status: &'static str,
}

pub struct MatchPlayerRow {
    pub player_id: i64,
    pub team_num: i32,
    pub stats: crate::core::models::PlayerStats,
    pub head_to_head_json: Option<String>,
}

/// MMR snapshot received from the frontend to associate with match players.
#[derive(Clone, Debug, Default, Serialize)]
pub struct MatchMmrSnapshot {
    pub mmr_by_primary_id: HashMap<String, Option<i32>>,
}

#[derive(Clone, Debug, Default)]
pub struct LocalMatchStats {
    pub local_team_num: Option<i32>,
    pub shots: i32,
    pub saves: i32,
    pub assists: i32,
    pub demos: i32,
    pub goals: i32,
    pub score: i32,
    pub kickoff_goals: i32,
    pub team_shots: i32,
    pub team_saves: i32,
    pub team_assists: i32,
    pub team_demos: i32,
    pub team_goals: i32,
    pub team_score: i32,
    pub team_kickoff_goals: i32,
    pub opponent_kickoff_goals: i32,
    pub opponent_goals: i32,
}

pub struct MatchQuery<'a> {
    pub limit: i64,
    pub offset: i64,
    pub arena: Option<&'a str>,
    pub match_type: Option<&'a str>,
    pub playlist: Option<&'a str>,
    pub result: Option<&'a str>,
    pub date_from: Option<&'a str>,
    pub date_to: Option<&'a str>,
    pub search: Option<&'a str>,
    /// Local player identities (canonical + linked platform ids), needed to
    /// turn the `result` filter into SQL.
    pub local_primary_ids: &'a [String],
    pub local_player_names: &'a [String],
}

pub struct MatchUpsert<'a> {
    pub guid: &'a str,
    pub start_time: &'a str,
    pub end_time: Option<&'a str>,
    pub arena: Option<&'a str>,
    pub score_blue: i32,
    pub score_orange: i32,
    pub winner: Option<i32>,
    pub is_online: bool,
    pub is_overtime: bool,
    pub duration_seconds: i32,
    pub match_type: Option<&'a str>,
    pub playlist: Option<&'a str>,
    pub mood: Option<&'a str>,
    /// Lifecycle outcome; `None` derives it from winner/score/duration.
    pub status: Option<&'a str>,
}

/// Initialize the SQLite database pool and run versioned migrations.
pub fn init_storage<P: AsRef<Path>>(db_path: P) -> AppResult<DbPool> {
    let manager = SqliteConnectionManager::file(db_path).with_init(|connection| {
        connection.execute_batch(
            "PRAGMA foreign_keys = ON;
             PRAGMA busy_timeout = 5000;
             PRAGMA synchronous = NORMAL;
             PRAGMA wal_autocheckpoint = 1000;",
        )
    });
    let pool = Pool::builder()
        // Analytics fires a handful of concurrent read commands; every one of
        // them holds a connection for the whole query. At 5 the pool starved
        // and callers waited on the 10s checkout timeout in cascade.
        .max_size(10)
        .min_idle(Some(1))
        .connection_timeout(std::time::Duration::from_secs(10))
        .build(manager)
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let pool = DbPool {
        inner: pool,
        settings_cache: std::sync::Mutex::new(None),
    };

    let conn = pool
        .get()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Enable WAL mode for better concurrency.
    conn.execute_batch("PRAGMA journal_mode = WAL;")
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // A passive checkpoint never blocks active readers/writers during startup.
    conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);")
        .map_err(|e| AppError::StorageError(format!("WAL checkpoint failed: {e}")))?;

    // Run versioned migrations instead of ad-hoc CREATE TABLE IF NOT EXISTS.
    migrations::run_migrations(&conn)?;
    sync::ensure_local_sync_identity_conn(&conn)?;
    info!("Storage initialized successfully");
    Ok(pool)
}

pub fn get_conn(pool: &DbPool) -> AppResult<PooledConnection<SqliteConnectionManager>> {
    pool.get()
        .map_err(|e| AppError::StorageError(e.to_string()))
}

fn normalize_player_name(name: &str) -> String {
    name.trim().to_ascii_lowercase()
}

/// Escapes SQL `LIKE` wildcards so user search text matches literally:
/// player names such as `jstn_` must not treat `_` as "any character".
/// Pair with `ESCAPE '\'` in the query.
pub(crate) fn escape_like(text: &str) -> String {
    let mut escaped = String::with_capacity(text.len());
    for ch in text.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            escaped.push('\\');
        }
        escaped.push(ch);
    }
    escaped
}

// ─── Local-time analytics helpers ────────────────────────────────────────────
// Match timestamps are persisted in UTC (`Utc::now().to_rfc3339()`), but every
// user-facing time bucket (best hour, heatmaps, daily rollups) must be
// computed in the machine's local timezone. Bucketing on the raw UTC hour is
// what made "best hour" show apparently random hours (e.g. a 21:00 session in
// UTC-3 showed up as 00:00).

/// Minimum matches in a bucket before it can be highlighted as "best".
/// Backend and frontend share this value; hours/days below it are still
/// listed, just never picked as the headline.
pub const MIN_INSIGHT_SAMPLE: i32 = 3;

/// Hour of day (0-23) of an RFC3339 timestamp in local time.
pub fn local_hour(start_time: &str) -> Option<u32> {
    DateTime::parse_from_rfc3339(start_time)
        .ok()
        .map(|dt| dt.with_timezone(&Local).hour())
}

/// Local weekday of an RFC3339 timestamp, Monday = 0 … Sunday = 6.
pub fn local_weekday(start_time: &str) -> Option<u32> {
    DateTime::parse_from_rfc3339(start_time)
        .ok()
        .map(|dt| dt.with_timezone(&Local).weekday().num_days_from_monday())
}

/// Calendar date (`YYYY-MM-DD`) of an RFC3339 timestamp in local time.
/// Falls back to today's local date when the timestamp cannot be parsed.
pub fn local_date_string(start_time: &str) -> String {
    DateTime::parse_from_rfc3339(start_time)
        .map(|dt| dt.with_timezone(&Local).format("%Y-%m-%d").to_string())
        .unwrap_or_else(|_| Local::now().format("%Y-%m-%d").to_string())
}

/// Convert optional local-date bounds ('YYYY-MM-DD' or full timestamps) into
/// an inclusive UTC instant range covering whole local days. This is the
/// sargable equivalent of `date(start_time, 'localtime') BETWEEN x AND y`.
pub(crate) fn local_day_range_utc_bounds(from: Option<&str>, to: Option<&str>) -> (String, String) {
    use chrono::TimeZone;

    let local_day = |v: &str| -> Option<chrono::NaiveDate> {
        if let Ok(d) = chrono::NaiveDate::parse_from_str(v, "%Y-%m-%d") {
            return Some(d);
        }
        // A full timestamp: keep its local calendar date.
        DateTime::parse_from_rfc3339(v)
            .map(|dt| dt.with_timezone(&Local).date_naive())
            .ok()
    };
    let local_midnight_utc = |d: chrono::NaiveDate| -> Option<String> {
        let naive = d.and_hms_opt(0, 0, 0)?;
        Local
            .from_local_datetime(&naive)
            .earliest()
            .map(|dt| dt.with_timezone(&Utc).to_rfc3339())
    };
    let lower = from
        .and_then(local_day)
        .and_then(local_midnight_utc)
        .unwrap_or_else(|| "0001-01-01T00:00:00+00:00".to_string());
    let upper = to
        .and_then(local_day)
        .and_then(|d| d.checked_add_signed(chrono::TimeDelta::days(1)))
        .and_then(local_midnight_utc)
        .unwrap_or_else(|| "9999-12-31T23:59:59+00:00".to_string());
    (lower, upper)
}

fn weighted_avg_duration_sql() -> &'static str {
    "avg_duration_seconds = ((daily_rollups.avg_duration_seconds * daily_rollups.matches_played) + (excluded.avg_duration_seconds * excluded.matches_played)) / (daily_rollups.matches_played + excluded.matches_played)"
}

fn weighted_avg_score_sql() -> &'static str {
    "avg_score = ((daily_rollups.avg_score * daily_rollups.matches_played) + (excluded.avg_score * excluded.matches_played)) / (daily_rollups.matches_played + excluded.matches_played)"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escape_like_matches_wildcards_literally() {
        assert_eq!(escape_like("jstn_"), r"jstn\_");
        assert_eq!(escape_like("100%"), r"100\%");
        assert_eq!(escape_like(r"a\b"), r"a\\b");
        assert_eq!(escape_like("Ñandú"), "Ñandú");

        let conn = rusqlite::Connection::open_in_memory().unwrap();
        let hit = |name: &str, search: &str| -> bool {
            conn.query_row(
                "SELECT ?1 LIKE ?2 ESCAPE '\\'",
                params![name, format!("%{}%", escape_like(search))],
                |row| row.get::<_, bool>(0),
            )
            .unwrap()
        };
        assert!(hit("jstn_", "jstn_"));
        assert!(!hit("jstnX", "jstn_"));
        assert!(hit("50% boost", "50%"));
        assert!(!hit("50 boost", "50%"));
    }

    #[test]
    fn mood_validation_accepts_the_five_moods_and_clears_on_empty() {
        assert_eq!(
            normalize_mood(Some("very_happy")).unwrap(),
            Some("very_happy".to_string())
        );
        assert_eq!(
            normalize_mood(Some("  Angry ")).unwrap(),
            Some("angry".to_string())
        );
        assert_eq!(normalize_mood(None).unwrap(), None);
        assert_eq!(normalize_mood(Some("")).unwrap(), None);
        assert_eq!(normalize_mood(Some("   ")).unwrap(), None);
        assert!(normalize_mood(Some("tilted")).is_err());
        assert_eq!(MATCH_MOODS.len(), 5);
    }

    #[test]
    fn backup_profile_id_distinguishes_legacy_and_profile_names() {
        assert_eq!(
            backup_profile_id("auto-default-20260911-143259.sqlite").as_deref(),
            Some("default")
        );
        assert_eq!(
            backup_profile_id("auto-xmilianx-20260911-143259.sqlite").as_deref(),
            Some("xmilianx")
        );
        // Legacy naming carries no profile and must not be misread as one.
        assert_eq!(backup_profile_id("auto-20260911-143259.sqlite"), None);
        assert_eq!(backup_profile_id("pre-sync-20260911-143259.sqlite"), None);
        assert_eq!(backup_profile_id("random.sqlite"), None);
    }

    #[test]
    fn backup_helpers_read_player_and_match_count() {
        let app_dir = temp_app_dir("backup-info");
        let db = app_dir.join("auto-default-20260911-143259.sqlite");
        {
            let conn = rusqlite::Connection::open(&db).unwrap();
            conn.execute_batch(
                "CREATE TABLE matches (id INTEGER PRIMARY KEY);
                 CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 INSERT INTO matches DEFAULT VALUES;
                 INSERT INTO matches DEFAULT VALUES;
                 INSERT INTO app_settings VALUES ('player_name', 'Lucas');",
            )
            .unwrap();
        }

        assert_eq!(backup_player_name(&db).as_deref(), Some("Lucas"));
        assert_eq!(backup_match_count(&db), Some(2));
        assert_eq!(
            backup_profile_id("auto-default-20260911-143259.sqlite").as_deref(),
            Some("default")
        );

        let _ = std::fs::remove_dir_all(&app_dir);
    }

    #[test]
    fn local_date_buckets_use_local_time() {
        // Noon UTC is morning in the Americas and evening in Asia — either
        // way the helpers must parse and return a same-shaped answer.
        let ts = "2026-06-01T12:00:00+00:00";
        assert_eq!(local_date_string(ts).len(), 10);
        assert!(local_hour(ts).unwrap() <= 23);
        assert!(local_weekday(ts).unwrap() <= 6);
        assert_eq!(
            local_date_string("garbage"),
            Local::now().format("%Y-%m-%d").to_string()
        );
    }

    fn temp_app_dir(tag: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "rl-stats-restore-{tag}-{}-{}",
            std::process::id(),
            Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn temp_pool(tag: &str) -> DbPool {
        let dir = temp_app_dir(tag);
        init_storage(dir.join("test.db")).expect("init storage")
    }

    #[test]
    fn match_mmr_enrichment_only_fills_nulls_and_enqueues_sync() {
        let pool = temp_pool("mmr-enrich");
        let conn = get_conn(&pool).unwrap();
        conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, '1')
             ON CONFLICT(key) DO UPDATE SET value = '1'",
            params![sync::SYNC_OUTBOX_ARMED_KEY],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO matches (guid, start_time, score_blue, score_orange, winner, is_online, is_overtime, duration_seconds)
             VALUES ('g1', '2026-01-01T00:00:00+00:00', 1, 0, 0, 1, 0, 300)",
            [],
        )
        .unwrap();
        let match_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO players (primary_id, name) VALUES ('epic|a', 'A')",
            [],
        )
        .unwrap();
        let player_id = conn.last_insert_rowid();
        conn.execute(
            "INSERT INTO match_players (match_id, player_id, team_num, score) VALUES (?1, ?2, 0, 100)",
            params![match_id, player_id],
        )
        .unwrap();
        drop(conn);

        let mut mmr_map = HashMap::new();
        mmr_map.insert("epic|a".to_string(), Some(1200));
        mmr_map.insert("epic|missing".to_string(), Some(999));
        mmr_map.insert("epic|none".to_string(), None);

        assert_eq!(
            update_match_players_mmr(&pool, match_id, &mmr_map).unwrap(),
            1
        );

        let conn = get_conn(&pool).unwrap();
        let mmr: Option<i32> = conn
            .query_row("SELECT mmr FROM match_players", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mmr, Some(1200));

        // Never overwrites an existing value.
        assert_eq!(
            update_match_players_mmr(&pool, match_id, &mmr_map).unwrap(),
            0
        );

        let outbox: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sync_outbox
                 WHERE entity_type = 'match_player' AND entity_key = 'g1:epic|a'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(outbox, 1, "enriched MMR must be re-pushed to the cloud");
    }

    #[test]
    fn stage_restore_rejects_paths_outside_the_backups_folder() {
        let app_dir = temp_app_dir("stage");
        std::fs::create_dir_all(app_dir.join("backups")).unwrap();

        let outside = app_dir.join("not-a-backup.sqlite");
        std::fs::write(&outside, b"x").unwrap();
        assert!(stage_database_restore(&app_dir, &outside).is_err());

        let wrong_ext = app_dir.join("backups").join("fake.txt");
        std::fs::write(&wrong_ext, b"x").unwrap();
        assert!(stage_database_restore(&app_dir, &wrong_ext).is_err());

        let valid = app_dir.join("backups").join("auto-1.sqlite");
        std::fs::write(&valid, b"db").unwrap();
        stage_database_restore(&app_dir, &valid).unwrap();
        assert!(app_dir.join("restore_pending.sqlite").exists());

        let _ = std::fs::remove_dir_all(&app_dir);
    }

    #[test]
    fn apply_pending_restore_keeps_the_previous_database() {
        let app_dir = temp_app_dir("apply");
        let db_path = app_dir.join("rl_stats_default.db");
        std::fs::write(&db_path, b"current").unwrap();
        std::fs::write(app_dir.join("rl_stats_default.db-wal"), b"wal").unwrap();

        assert!(!apply_pending_restore(&app_dir, &db_path).unwrap());

        std::fs::write(app_dir.join("restore_pending.sqlite"), b"backup").unwrap();
        assert!(apply_pending_restore(&app_dir, &db_path).unwrap());

        assert_eq!(std::fs::read(&db_path).unwrap(), b"backup");
        assert!(!app_dir.join("rl_stats_default.db-wal").exists());
        assert!(!app_dir.join("restore_pending.sqlite").exists());

        let backups: Vec<_> = std::fs::read_dir(app_dir.join("backups"))
            .unwrap()
            .flatten()
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("pre-restore-"))
            .collect();
        assert_eq!(backups.len(), 1, "the previous database must be kept");

        let _ = std::fs::remove_dir_all(&app_dir);
    }
}

#[cfg(test)]
fn find_match_by_guid(conn: &rusqlite::Connection, guid: &str) -> i64 {
    conn.query_row("SELECT id FROM matches WHERE guid = ?1", [guid], |r| {
        r.get(0)
    })
    .unwrap()
}

#[cfg(test)]
mod mood_roundtrip_tests {
    use super::*;
    use crate::core::models::PlayerStats;
    use chrono::TimeZone;

    fn temp_pool(tag: &str) -> DbPool {
        let dir = std::env::temp_dir().join(format!(
            "rl-stats-mood-test-{}-{}-{}",
            tag,
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        init_storage(dir.join("test.db")).expect("init storage")
    }

    fn insert_test_match(pool: &DbPool) -> i64 {
        let conn = get_conn(pool).unwrap();
        insert_match_conn(
            &conn,
            "mood-test-guid",
            chrono::Utc.with_ymd_and_hms(2026, 9, 6, 21, 0, 0).unwrap(),
            Some("DFH Stadium"),
            true,
            Some("ranked"),
            Some("Doubles"),
        )
        .unwrap()
    }

    #[test]
    fn migrations_reach_v22_with_mood_column() {
        let pool = temp_pool("version");
        let conn = get_conn(&pool).unwrap();
        conn.prepare("SELECT mood FROM matches LIMIT 0")
            .expect("matches.mood must exist after migrations");
        let version: i32 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(version >= 22, "migrations must reach v22, got {version}");
    }

    #[test]
    fn mood_set_read_update_and_clear_roundtrip() {
        let pool = temp_pool("roundtrip");
        let match_id = insert_test_match(&pool);

        // Set every valid mood and read it back through both detail and list paths.
        for mood in MATCH_MOODS {
            set_match_mood(&pool, match_id, Some(mood)).unwrap();
            let (detail, _) = get_match_detail(&pool, match_id).unwrap();
            assert_eq!(detail.mood.as_deref(), Some(*mood));
            let listed = get_matches(
                &pool,
                MatchQuery {
                    limit: 10,
                    offset: 0,
                    arena: None,
                    match_type: None,
                    playlist: None,
                    result: None,
                    date_from: None,
                    date_to: None,
                    search: None,
                    local_primary_ids: &[],
                    local_player_names: &[],
                },
            )
            .unwrap();
            assert_eq!(listed.len(), 1);
            assert_eq!(listed[0].mood.as_deref(), Some(*mood));
        }

        // Clearing works and unknown values are rejected.
        set_match_mood(&pool, match_id, None).unwrap();
        let (detail, _) = get_match_detail(&pool, match_id).unwrap();
        assert_eq!(detail.mood, None);
        assert!(set_match_mood(&pool, 999_999, Some("happy")).is_err());
    }

    #[test]
    fn result_filter_uses_local_team_and_applies_before_pagination() {
        let pool = temp_pool("result-filter");
        let conn = get_conn(&pool).unwrap();

        // Local player is on the ORANGE team (1) in every match: a plain
        // `winner = 0` filter would return the wrong rows.
        let local_pid = upsert_player_by_primary_id(&conn, "local-1", "Kaells").unwrap();
        let outcomes = [
            (1, "2026-09-06T21:00:00Z"),
            (0, "2026-09-06T22:00:00Z"),
            (1, "2026-09-06T23:00:00Z"),
        ];

        for (i, (winner, start)) in outcomes.iter().enumerate() {
            let guid = format!("result-filter-{i}");
            let match_id = upsert_match_by_guid(
                &conn,
                MatchUpsert {
                    guid: &guid,
                    start_time: start,
                    end_time: None,
                    arena: Some("DFH Stadium"),
                    score_blue: 1,
                    score_orange: 2,
                    winner: Some(*winner),
                    is_online: true,
                    is_overtime: false,
                    duration_seconds: 300,
                    match_type: Some("ranked"),
                    playlist: Some("Doubles"),
                    mood: None,
                    status: None,
                },
            )
            .unwrap();

            upsert_match_player_row(
                &conn,
                match_id,
                MatchPlayerRow {
                    player_id: local_pid,
                    team_num: 1,
                    stats: PlayerStats::default(),
                    head_to_head_json: None,
                },
            )
            .unwrap();
        }

        let local_ids = vec!["local-1".to_string()];
        let query = |result: Option<&'static str>, limit: i64, offset: i64| MatchQuery {
            limit,
            offset,
            arena: None,
            match_type: None,
            playlist: None,
            result,
            date_from: None,
            date_to: None,
            search: None,
            local_primary_ids: &local_ids,
            local_player_names: &[],
        };

        let wins = get_matches(&pool, query(Some("win"), 10, 0)).unwrap();
        assert_eq!(wins.len(), 2, "team 1 won two matches");
        let losses = get_matches(&pool, query(Some("loss"), 10, 0)).unwrap();
        assert_eq!(losses.len(), 1, "team 1 lost one match");

        // Filtering happens in SQL: the second win must be reachable with
        // limit=1 offset=1 instead of being dropped after pagination.
        let second_page = get_matches(&pool, query(Some("win"), 1, 1)).unwrap();
        assert_eq!(second_page.len(), 1);
        assert_ne!(second_page[0].id, wins[0].id);
    }

    #[test]
    fn match_without_arena_stores_null_instead_of_unknown() {
        let pool = temp_pool("arena-null");
        let conn = get_conn(&pool).unwrap();
        let id = insert_match_conn(
            &conn,
            "arena-null-guid",
            chrono::Utc::now(),
            None,
            false,
            Some("training"),
            None,
        )
        .unwrap();

        let (m, _) = get_match_detail(&pool, id).unwrap();
        assert_eq!(m.arena, None, "missing arena must stay NULL, not 'Unknown'");
    }

    #[test]
    fn migration_v25_cleans_unknown_arena_and_backfills_training_duration() {
        let pool = temp_pool("v25");
        let conn = get_conn(&pool).unwrap();
        let start = chrono::Utc.with_ymd_and_hms(2026, 9, 10, 22, 0, 0).unwrap();
        let id = insert_match_conn(
            &conn,
            "v25-guid",
            start,
            Some("Unknown"),
            false,
            Some("training"),
            None,
        )
        .unwrap();
        // Simulate a legacy row: real end_time but a zeroed duration.
        conn.execute(
            "UPDATE matches SET end_time = ?1, duration_seconds = 0 WHERE id = ?2",
            params![(start + chrono::Duration::seconds(480)).to_rfc3339(), id],
        )
        .unwrap();

        let migration = migrations::MIGRATIONS
            .iter()
            .find(|m| m.version == 25)
            .expect("v25 migration must exist");
        conn.execute_batch(migration.sql).unwrap();

        let (arena, duration): (Option<String>, i32) = conn
            .query_row(
                "SELECT arena, duration_seconds FROM matches WHERE id = ?1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .unwrap();
        assert_eq!(arena, None);
        assert_eq!(duration, 480, "legacy training duration must be rebuilt");
    }

    #[test]
    fn training_stats_aggregate_only_training_sessions() {
        let pool = temp_pool("training");

        {
            let conn = get_conn(&pool).unwrap();
            let today = Local::now().format("%Y-%m-%d").to_string();
            let start = chrono::DateTime::parse_from_rfc3339(&format!("{today}T21:00:00Z"))
                .unwrap()
                .with_timezone(&Utc);
            insert_match_conn(
                &conn,
                "training-1",
                start,
                Some("underpass_p"),
                false,
                Some("training"),
                None,
            )
            .unwrap();
            finish_match_conn(
                &conn,
                find_match_by_guid(&conn, "training-1"),
                FinishMatchUpdate {
                    end_time: start + chrono::Duration::seconds(600),
                    score_blue: 0,
                    score_orange: 0,
                    winner: None,
                    is_overtime: false,
                    duration_seconds: 600,
                    status: "completed",
                },
            )
            .unwrap();
            insert_match_conn(
                &conn,
                "ranked-1",
                start,
                Some("DFH Stadium"),
                true,
                Some("ranked"),
                Some("Doubles"),
            )
            .unwrap();
        }

        let today = Local::now().format("%Y-%m-%d").to_string();
        let stats = get_training_stats(&pool, &today, &today).unwrap();
        assert_eq!(stats["totalSessions"], 1);
        assert_eq!(stats["totalSeconds"], 600);
        assert_eq!(stats["avgSessionSeconds"], 600);
        let days = stats["days"].as_array().unwrap();
        assert_eq!(days.len(), 1);
        assert_eq!(days[0]["sessions"], 1);
    }

    /// Training stints are not matches: session analytics, filtered rollups and
    /// per-identity summaries must ignore them unless `training` is the
    /// explicitly requested match type.
    #[test]
    fn training_is_excluded_from_match_analytics_by_default() {
        let pool = temp_pool("training-exclude");

        let today = Local::now().format("%Y-%m-%d").to_string();
        let start = chrono::DateTime::parse_from_rfc3339(&format!("{today}T21:00:00Z"))
            .unwrap()
            .with_timezone(&Utc);

        {
            let conn = get_conn(&pool).unwrap();

            let training_id = insert_match_conn(
                &conn,
                "training-a",
                start,
                Some("underpass_p"),
                false,
                Some("training"),
                None,
            )
            .unwrap();
            finish_match_conn(
                &conn,
                training_id,
                FinishMatchUpdate {
                    end_time: start + chrono::Duration::seconds(600),
                    score_blue: 0,
                    score_orange: 0,
                    winner: None,
                    is_overtime: false,
                    duration_seconds: 600,
                    status: "completed",
                },
            )
            .unwrap();

            let ranked_id = insert_match_conn(
                &conn,
                "ranked-a",
                start,
                Some("DFH Stadium"),
                true,
                Some("ranked"),
                Some("Doubles"),
            )
            .unwrap();
            finish_match_conn(
                &conn,
                ranked_id,
                FinishMatchUpdate {
                    end_time: start + chrono::Duration::seconds(300),
                    score_blue: 2,
                    score_orange: 1,
                    winner: Some(0),
                    is_overtime: false,
                    duration_seconds: 300,
                    status: "completed",
                },
            )
            .unwrap();

            for (match_id, primary_id, name) in [
                (training_id, "Steam|local", "LocalPlayer"),
                (ranked_id, "Steam|local", "LocalPlayer"),
            ] {
                let player_id = get_or_create_player_conn(&conn, primary_id, name).unwrap();
                insert_match_player_conn(
                    &conn,
                    match_id,
                    MatchPlayerRow {
                        player_id,
                        team_num: 0,
                        stats: crate::core::models::PlayerStats {
                            score: 100,
                            goals: 1,
                            shots: 3,
                            assists: 0,
                            saves: 1,
                            touches: 0,
                            car_touches: 0,
                            demos: 0,
                            speed: 0.0,
                            boost: 0,
                            mmr: None,
                            kickoff_goals: 0,
                            ..Default::default()
                        },
                        head_to_head_json: None,
                    },
                )
                .unwrap();
            }
        }

        // Make the local identity resolvable so wins are attributed.
        let mut settings = crate::core::settings::get_settings(&pool).unwrap();
        settings.local_primary_id = Some("Steam|local".into());
        crate::core::settings::set_settings(&pool, &settings).unwrap();

        // Default session analytics: only the real match.
        let sessions = get_match_sessions(&pool, 30, None, None, None).unwrap();
        assert_eq!(sessions.len(), 1);
        assert_eq!(sessions[0].match_count, 1);
        assert_eq!(sessions[0].wins, 1);
        assert_eq!(sessions[0].losses, 0);

        // Explicit training filter: only the training stint.
        let training_sessions =
            get_match_sessions(&pool, 30, None, Some("training"), None).unwrap();
        assert_eq!(training_sessions.len(), 1);
        assert_eq!(training_sessions[0].match_count, 1);

        // Filtered rollups for the local player: one match, one win.
        let rollups = get_daily_rollups_filtered(
            &pool,
            &today,
            &today,
            &["Steam|local".to_string()],
            &[],
            None,
            None,
            Some("me"),
        )
        .unwrap();
        let total_played: i32 = rollups.iter().map(|r| r.matches_played).sum();
        let total_wins: i32 = rollups.iter().map(|r| r.wins).sum();
        assert_eq!(total_played, 1, "training must not count as a played match");
        assert_eq!(total_wins, 1);

        // Per-identity summary: one match, one win, no phantom games.
        let summary = get_analytics_summary_for_identity(
            &pool,
            &["Steam|local".to_string()],
            &today,
            &today,
            None,
            None,
        )
        .unwrap();
        assert_eq!(summary.total_matches, 1);
        assert_eq!(summary.wins, 1);
        assert_eq!(summary.losses, 0);
    }

    /// The old persist path could write the same training stint twice with an
    /// identical `start_time`; the repair keeps the first row (the idle-sweep
    /// one, with the real duration) and drops the duplicate.
    #[test]
    fn duplicate_training_rows_are_removed() {
        let pool = temp_pool("training-dedup");
        let today = Local::now().format("%Y-%m-%d").to_string();
        let start = chrono::DateTime::parse_from_rfc3339(&format!("{today}T18:00:00Z"))
            .unwrap()
            .with_timezone(&Utc);

        let (original_id, duplicate_id, other_id) = {
            let conn = get_conn(&pool).unwrap();
            let insert_training = |guid: &str, started: DateTime<Utc>, duration: i32| {
                let id = insert_match_conn(
                    &conn,
                    guid,
                    started,
                    Some("underpass_p"),
                    false,
                    Some("training"),
                    None,
                )
                .unwrap();
                finish_match_conn(
                    &conn,
                    id,
                    FinishMatchUpdate {
                        end_time: started + chrono::Duration::seconds(i64::from(duration)),
                        score_blue: 0,
                        score_orange: 0,
                        winner: None,
                        is_overtime: false,
                        duration_seconds: duration,
                        status: "completed",
                    },
                )
                .unwrap();
                id
            };
            let original = insert_training("training-original", start, 300);
            let duplicate = insert_training("training-duplicate", start, 3600);
            let other = insert_training("training-other", start + chrono::Duration::hours(1), 600);
            (original, duplicate, other)
        };

        let removed = remove_duplicate_training_rows(&pool).unwrap();
        assert_eq!(removed, 1);

        let conn = get_conn(&pool).unwrap();
        let remaining: Vec<i64> = conn
            .prepare("SELECT id FROM matches WHERE match_type = 'training' ORDER BY id")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(remaining, vec![original_id, other_id]);
        assert!(!remaining.contains(&duplicate_id));

        // Idempotent: nothing left to remove.
        assert_eq!(remove_duplicate_training_rows(&pool).unwrap(), 0);
    }

    /// Legacy builds classified a party Free Play stint as a ranked match: the
    /// roster sat on one team, everything was 0–0 and there was no winner. The
    /// repair must reclassify exactly those rows and leave every genuine match
    /// (opposing teams, a score, or a winner) untouched.
    #[test]
    fn one_sided_rows_are_reclassified_as_training() {
        let pool = temp_pool("one-sided-repair");
        let today = Local::now().format("%Y-%m-%d").to_string();
        let start = chrono::DateTime::parse_from_rfc3339(&format!("{today}T18:00:00Z"))
            .unwrap()
            .with_timezone(&Utc);

        let conn = get_conn(&pool).unwrap();

        let seed = |conn: &rusqlite::Connection,
                    guid: &str,
                    teams: &[i32],
                    score_blue: i32,
                    score_orange: i32,
                    winner: Option<i32>|
         -> i64 {
            let id = insert_match_conn(
                conn,
                guid,
                start,
                Some("underpass_p"),
                false,
                Some("ranked"),
                Some("Doubles"),
            )
            .unwrap();
            finish_match_conn(
                conn,
                id,
                FinishMatchUpdate {
                    end_time: start + chrono::Duration::seconds(300),
                    score_blue,
                    score_orange,
                    winner,
                    is_overtime: false,
                    duration_seconds: 300,
                    status: crate::core::models::derive_match_status(
                        winner,
                        score_blue,
                        score_orange,
                        300,
                    ),
                },
            )
            .unwrap();
            for (index, team) in teams.iter().enumerate() {
                let player_id =
                    get_or_create_player_conn(conn, &format!("{guid}-p{index}"), "P").unwrap();
                insert_match_player_conn(
                    conn,
                    id,
                    MatchPlayerRow {
                        player_id,
                        team_num: *team,
                        stats: crate::core::models::PlayerStats::default(),
                        head_to_head_json: None,
                    },
                )
                .unwrap();
            }
            id
        };

        // The bug: two players, both on blue, 0–0, no winner.
        let party_training = seed(&conn, "one-sided", &[0, 0], 0, 0, None);
        // A genuine 1v1 (opposing teams, score).
        let duel = seed(&conn, "duel", &[0, 1], 2, 1, Some(0));
        // Degenerate but real: one team captured, score moved on both sides.
        let partial_roster = seed(&conn, "partial", &[0], 1, 3, Some(1));
        // A real match whose scoreboard never moved (0–0 regulation is rare but
        // possible with a full roster on both teams).
        let goalless = seed(&conn, "goalless", &[0, 1], 0, 0, None);

        drop(conn);

        let updated = reclassify_one_sided_training_rows(&pool).unwrap();
        assert_eq!(updated, 1);

        let conn = get_conn(&pool).unwrap();
        let match_type_of = |id: i64| -> Option<String> {
            conn.query_row(
                "SELECT match_type FROM matches WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap()
        };
        assert_eq!(match_type_of(party_training).as_deref(), Some("training"));
        assert_eq!(match_type_of(duel).as_deref(), Some("ranked"));
        assert_eq!(match_type_of(partial_roster).as_deref(), Some("ranked"));
        assert_eq!(match_type_of(goalless).as_deref(), Some("ranked"));

        // The reclassified row left the default match analytics.
        let sessions = get_match_sessions(&pool, 30, None, None, None).unwrap();
        let analysed: i32 = sessions.iter().map(|s| s.match_count).sum();
        assert_eq!(analysed, 3);

        // Idempotent.
        assert_eq!(reclassify_one_sided_training_rows(&pool).unwrap(), 0);
    }
}
