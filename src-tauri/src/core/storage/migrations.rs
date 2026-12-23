use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection};
use tracing::{debug, info};

/// Represents a single database migration.
pub struct Migration {
    pub version: i32,
    pub name: &'static str,
    pub sql: &'static str,
}

/// All database migrations in order.
/// Keep versions sequential — new migrations must be appended at the end.
pub static MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "create_matches_table",
        sql: "CREATE TABLE IF NOT EXISTS matches (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            guid TEXT NOT NULL UNIQUE,
            start_time TEXT NOT NULL,
            end_time TEXT,
            arena TEXT,
            score_blue INTEGER NOT NULL DEFAULT 0,
            score_orange INTEGER NOT NULL DEFAULT 0,
            winner INTEGER,
            is_online INTEGER NOT NULL DEFAULT 0,
            is_overtime INTEGER NOT NULL DEFAULT 0,
            duration_seconds INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_matches_start_time ON matches(start_time);
        CREATE INDEX IF NOT EXISTS idx_matches_guid ON matches(guid);",
    },
    Migration {
        version: 2,
        name: "create_players_table",
        sql: "CREATE TABLE IF NOT EXISTS players (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            primary_id TEXT NOT NULL UNIQUE,
            name TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_players_primary_id ON players(primary_id);",
    },
    Migration {
        version: 3,
        name: "create_match_players_table",
        sql: "CREATE TABLE IF NOT EXISTS match_players (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
            player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
            team_num INTEGER NOT NULL,
            score INTEGER NOT NULL DEFAULT 0,
            goals INTEGER NOT NULL DEFAULT 0,
            shots INTEGER NOT NULL DEFAULT 0,
            assists INTEGER NOT NULL DEFAULT 0,
            saves INTEGER NOT NULL DEFAULT 0,
            touches INTEGER NOT NULL DEFAULT 0,
            car_touches INTEGER NOT NULL DEFAULT 0,
            demos INTEGER NOT NULL DEFAULT 0,
            speed REAL NOT NULL DEFAULT 0.0,
            boost INTEGER NOT NULL DEFAULT 0,
            UNIQUE(match_id, player_id)
        );",
    },
    Migration {
        version: 4,
        name: "create_match_events_table",
        sql: "CREATE TABLE IF NOT EXISTS match_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
            event_type TEXT NOT NULL,
            event_data TEXT NOT NULL DEFAULT '{}',
            occurred_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_match_events_match_id ON match_events(match_id);",
    },
    Migration {
        version: 5,
        name: "create_state_snapshots_table",
        sql: "CREATE TABLE IF NOT EXISTS state_snapshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
            snapshot_json TEXT NOT NULL,
            captured_at TEXT NOT NULL
        );",
    },
    Migration {
        version: 6,
        name: "create_daily_rollups_table",
        sql: "CREATE TABLE IF NOT EXISTS daily_rollups (
            date TEXT PRIMARY KEY,
            matches_played INTEGER NOT NULL DEFAULT 0,
            wins INTEGER NOT NULL DEFAULT 0,
            losses INTEGER NOT NULL DEFAULT 0,
            goals_scored INTEGER NOT NULL DEFAULT 0,
            goals_conceded INTEGER NOT NULL DEFAULT 0,
            total_shots INTEGER NOT NULL DEFAULT 0,
            total_saves INTEGER NOT NULL DEFAULT 0,
            avg_duration_seconds INTEGER NOT NULL DEFAULT 0
        );",
    },
    Migration {
        version: 7,
        name: "create_sessions_table",
        sql: "CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            match_id INTEGER NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
            summary_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        );",
    },
    Migration {
        version: 8,
        name: "create_app_settings_table",
        sql: "CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );",
    },
    Migration {
        version: 9,
        name: "add_total_demos_and_total_assists_to_daily_rollups",
        sql: "ALTER TABLE daily_rollups ADD COLUMN total_demos INTEGER NOT NULL DEFAULT 0;
             ALTER TABLE daily_rollups ADD COLUMN total_assists INTEGER NOT NULL DEFAULT 0;",
    },
    Migration {
        version: 10,
        name: "create_tracker_cache_table",
        sql: "CREATE TABLE IF NOT EXISTS tracker_cache (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            platform TEXT NOT NULL,
            username TEXT NOT NULL,
            profile_json TEXT NOT NULL,
            fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(platform, username)
        );",
    },
    Migration {
        version: 11,
        name: "add_match_type_and_playlist_to_matches",
        sql: "ALTER TABLE matches ADD COLUMN match_type TEXT;
             ALTER TABLE matches ADD COLUMN playlist TEXT;
             CREATE INDEX IF NOT EXISTS idx_matches_match_type ON matches(match_type);",
    },
    Migration {
        version: 12,
        name: "create_mmr_cache_table",
        sql: "CREATE TABLE IF NOT EXISTS mmr_cache (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL,
            platform TEXT NOT NULL,
            identifier TEXT NOT NULL,
            payload_json TEXT NOT NULL,
            fetched_at TEXT NOT NULL,
            UNIQUE(provider, platform, identifier)
        );

        CREATE INDEX IF NOT EXISTS idx_mmr_cache_lookup ON mmr_cache(provider, platform, identifier);",
    },
    Migration {
        version: 13,
        name: "add_mmr_to_match_players",
        sql: "ALTER TABLE match_players ADD COLUMN mmr INTEGER;",
    },
    Migration {
        version: 14,
        name: "create_rlstats_cache_table",
        sql: "CREATE TABLE IF NOT EXISTS rlstats_cache (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            platform TEXT NOT NULL,
            username TEXT NOT NULL,
            profile_json TEXT NOT NULL,
            fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
            UNIQUE(platform, username)
        );",
    },
    Migration {
        version: 15,
        name: "add_avg_score_to_daily_rollups",
        sql: "ALTER TABLE daily_rollups ADD COLUMN avg_score INTEGER NOT NULL DEFAULT 0;",
    },
    Migration {
        version: 16,
        name: "create_friends_table",
        sql: "CREATE TABLE IF NOT EXISTS friends (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            player_id INTEGER NOT NULL UNIQUE REFERENCES players(id) ON DELETE CASCADE,
            tag TEXT,
            created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_friends_player_id ON friends(player_id);",
    },
    Migration {
        version: 17,
        name: "add_head_to_head_to_match_players",
        sql: "ALTER TABLE match_players ADD COLUMN head_to_head_json TEXT;",
    },
    Migration {
        version: 18,
        name: "add_kickoff_goals",
        sql: "ALTER TABLE match_players ADD COLUMN kickoff_goals INTEGER NOT NULL DEFAULT 0;\n         ALTER TABLE daily_rollups ADD COLUMN kickoff_goals_scored INTEGER NOT NULL DEFAULT 0;\n         ALTER TABLE daily_rollups ADD COLUMN kickoff_goals_conceded INTEGER NOT NULL DEFAULT 0;",
    },
    Migration {
        version: 19,
        name: "create_user_presets_table",
        sql: "CREATE TABLE IF NOT EXISTS user_presets (\n            id INTEGER PRIMARY KEY AUTOINCREMENT,\n            name TEXT NOT NULL,\n            description TEXT,\n            camera_json TEXT,\n            controls_json TEXT,\n            deadzone_json TEXT,\n            hardware_json TEXT,\n            created_at TEXT NOT NULL,\n            updated_at TEXT NOT NULL\n        );\n        CREATE INDEX IF NOT EXISTS idx_user_presets_name ON user_presets(name);",
    },
    Migration {
        version: 20,
        name: "create_local_sync_metadata",
        sql: "CREATE TABLE IF NOT EXISTS sync_metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );

        CREATE TABLE IF NOT EXISTS sync_entity_state (
            entity_type TEXT NOT NULL,
            entity_key TEXT NOT NULL,
            cloud_id TEXT,
            payload_hash TEXT,
            server_revision INTEGER NOT NULL DEFAULT 0,
            dirty INTEGER NOT NULL DEFAULT 0,
            last_pushed_at TEXT,
            last_pulled_at TEXT,
            updated_at TEXT NOT NULL DEFAULT (datetime('now')),
            PRIMARY KEY (entity_type, entity_key)
        );

        CREATE TABLE IF NOT EXISTS sync_outbox (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entity_type TEXT NOT NULL,
            entity_key TEXT NOT NULL,
            operation TEXT NOT NULL CHECK(operation IN ('upsert', 'delete')),
            payload_json TEXT NOT NULL DEFAULT '{}',
            idempotency_key TEXT NOT NULL UNIQUE,
            created_at TEXT NOT NULL,
            available_at TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            last_error TEXT,
            locked_at TEXT,
            synced_at TEXT
        );

        CREATE TABLE IF NOT EXISTS sync_tombstones (
            entity_type TEXT NOT NULL,
            entity_key TEXT NOT NULL,
            deleted_at TEXT NOT NULL,
            payload_json TEXT NOT NULL DEFAULT '{}',
            source_outbox_id INTEGER,
            PRIMARY KEY (entity_type, entity_key)
        );

        CREATE INDEX IF NOT EXISTS idx_sync_entity_state_dirty ON sync_entity_state(dirty, updated_at);
        CREATE INDEX IF NOT EXISTS idx_sync_outbox_pending ON sync_outbox(synced_at, available_at, id);
        CREATE INDEX IF NOT EXISTS idx_sync_outbox_entity ON sync_outbox(entity_type, entity_key);
        CREATE INDEX IF NOT EXISTS idx_sync_tombstones_deleted_at ON sync_tombstones(deleted_at);",
    },
    Migration {
        version: 21,
        name: "add_game_clock_to_match_events",
        sql: "ALTER TABLE match_events ADD COLUMN game_time_remaining REAL;",
    },
    Migration {
        version: 22,
        name: "add_mood_to_matches",
        sql: "ALTER TABLE matches ADD COLUMN mood TEXT;",
    },
    Migration {
        version: 23,
        name: "create_mmr_provider_health",
        sql: "CREATE TABLE IF NOT EXISTS mmr_provider_health (
            provider TEXT PRIMARY KEY,
            last_status TEXT NOT NULL,
            last_error TEXT,
            last_ok_at TEXT,
            last_attempt_at TEXT NOT NULL,
            latency_ms INTEGER,
            success_count INTEGER NOT NULL DEFAULT 0,
            failure_count INTEGER NOT NULL DEFAULT 0
        );",
    },
    Migration {
        version: 24,
        name: "add_query_indexes",
        sql: "CREATE INDEX IF NOT EXISTS idx_match_players_player_id ON match_players(player_id);
        CREATE INDEX IF NOT EXISTS idx_match_events_event_type ON match_events(event_type);
        CREATE INDEX IF NOT EXISTS idx_sessions_match_id ON sessions(match_id);
        CREATE INDEX IF NOT EXISTS idx_players_name ON players(name);",
    },
    Migration {
        version: 25,
        name: "clean_unknown_arena_and_backfill_training_durations",
        sql: "UPDATE matches SET arena = NULL WHERE arena = 'Unknown';

        UPDATE matches
        SET duration_seconds = MAX(
            0,
            CAST(strftime('%s', end_time) AS INTEGER) - CAST(strftime('%s', start_time) AS INTEGER)
        )
        WHERE LOWER(COALESCE(match_type, '')) = 'training'
          AND COALESCE(duration_seconds, 0) = 0
          AND end_time IS NOT NULL
          AND strftime('%s', end_time) IS NOT NULL
          AND strftime('%s', start_time) IS NOT NULL;",
    },
    Migration {
        version: 26,
        name: "create_training_packs",
        // User training packs used to live only in the frontend's
        // localStorage, which meant they were invisible to backups and cloud
        // sync. They now live here and enqueue sync_outbox changes like every
        // other entity (the server stores them in `cloud_profile_entities`,
        // its generic entity table).
        sql: "CREATE TABLE IF NOT EXISTS training_packs (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            code TEXT NOT NULL,
            creator TEXT NOT NULL DEFAULT '',
            category TEXT NOT NULL DEFAULT '',
            difficulty TEXT NOT NULL DEFAULT '',
            description TEXT NOT NULL DEFAULT '',
            tags_json TEXT NOT NULL DEFAULT '[]',
            source_url TEXT,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_training_packs_created_at ON training_packs(created_at);",
    },
    Migration {
        version: 27,
        name: "match_notes_and_tags",
        // Free-form user annotations. Notes are searchable through the
        // existing `search` filter; tags are stored as a JSON array.
        sql: "ALTER TABLE matches ADD COLUMN notes TEXT;
              ALTER TABLE matches ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]';",
    },
    Migration {
        version: 28,
        name: "create_broadcast_tables",
        // Broadcast Studio storage: uploaded assets (logos/fonts/images),
        // design packs, scenes (layout + state), teams, series and the
        // role-scoped access tokens used by the local HTTP server.
        sql: "CREATE TABLE IF NOT EXISTS broadcast_assets (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL,
            name TEXT NOT NULL,
            file_name TEXT NOT NULL,
            mime TEXT NOT NULL,
            size_bytes INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS broadcast_packs (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            base_id TEXT,
            tokens_json TEXT NOT NULL DEFAULT '{}',
            layouts_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS broadcast_scenes (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            pack_id TEXT NOT NULL DEFAULT 'prime-broadcast',
            state TEXT NOT NULL DEFAULT 'live',
            layout_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS teams (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            tag TEXT NOT NULL DEFAULT '',
            color_primary TEXT NOT NULL DEFAULT '',
            color_secondary TEXT NOT NULL DEFAULT '',
            logo_asset_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS series (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL DEFAULT '',
            format INTEGER NOT NULL DEFAULT 3,
            team_a_id TEXT,
            team_b_id TEXT,
            score_a INTEGER NOT NULL DEFAULT 0,
            score_b INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL DEFAULT 'live',
            winner_team_id TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS series_games (
            id TEXT PRIMARY KEY,
            series_id TEXT NOT NULL REFERENCES series(id) ON DELETE CASCADE,
            index_no INTEGER NOT NULL,
            winner_team_id TEXT,
            score_a INTEGER NOT NULL DEFAULT 0,
            score_b INTEGER NOT NULL DEFAULT 0,
            arena TEXT,
            duration_seconds INTEGER NOT NULL DEFAULT 0,
            match_id INTEGER,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_series_games_series ON series_games(series_id, index_no);

        CREATE TABLE IF NOT EXISTS broadcast_tokens (
            id TEXT PRIMARY KEY,
            token TEXT NOT NULL UNIQUE,
            role TEXT NOT NULL DEFAULT 'viewer',
            label TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_broadcast_tokens_token ON broadcast_tokens(token);",
    },
    Migration {
        version: 29,
        name: "create_tournament_tables",
        // Tournament management: teams registered per event, the bracket /
        // schedule matches and the link to the live series a match starts.
        sql: "CREATE TABLE IF NOT EXISTS tournaments (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            format TEXT NOT NULL DEFAULT 'single_elim',
            best_of INTEGER NOT NULL DEFAULT 3,
            status TEXT NOT NULL DEFAULT 'draft',
            settings_json TEXT NOT NULL DEFAULT '{}',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS tournament_teams (
            tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
            team_id TEXT NOT NULL,
            seed INTEGER NOT NULL DEFAULT 0,
            checked_in INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (tournament_id, team_id)
        );

        CREATE TABLE IF NOT EXISTS tournament_matches (
            id TEXT PRIMARY KEY,
            tournament_id TEXT NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
            round INTEGER NOT NULL,
            position INTEGER NOT NULL,
            bracket TEXT NOT NULL DEFAULT 'winners',
            team_a_id TEXT,
            team_b_id TEXT,
            score_a INTEGER NOT NULL DEFAULT 0,
            score_b INTEGER NOT NULL DEFAULT 0,
            winner_team_id TEXT,
            series_id TEXT,
            status TEXT NOT NULL DEFAULT 'pending',
            station TEXT,
            scheduled_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_tournament_matches_event
            ON tournament_matches(tournament_id, round, position);",
    },
    Migration {
        version: 30,
        name: "create_team_roster",
        // Optional player roster per team, used for tournament registration
        // and eligibility checks. Names are free-form; `primary_id` links to
        // the Stats API identity when known.
        sql: "CREATE TABLE IF NOT EXISTS team_roster (
            id TEXT PRIMARY KEY,
            team_id TEXT NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            primary_id TEXT,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_team_roster_team ON team_roster(team_id);",
    },
    Migration {
        version: 31,
        name: "add_match_status_and_backfill",
        // Matches that never produced a result (lobby cancelled before
        // kickoff, game abandoned early) used to surface as "draws" and still
        // counted as played matches in analytics. `status` separates the real
        // outcomes: a backfilled 'draw' requires a tied scoreboard after at
        // least ~regulation wall time; every other winnerless match is
        // 'cancelled' and excluded from aggregates. The thresholds mirror
        // `derive_match_status` / `DRAW_MIN_DURATION_SECONDS`.
        sql: "ALTER TABLE matches ADD COLUMN status TEXT NOT NULL DEFAULT 'completed';
             UPDATE matches SET status = 'draw'
               WHERE winner IS NULL
                 AND LOWER(COALESCE(match_type, '')) != 'training'
                 AND score_blue = score_orange
                 AND duration_seconds >= 280;
             UPDATE matches SET status = 'cancelled'
               WHERE winner IS NULL
                 AND LOWER(COALESCE(match_type, '')) != 'training'
                 AND status = 'completed';",
    },
    Migration {
        version: 32,
        name: "create_recap_tables",
        // The archive keeps what the yearly recap needs of a match after data
        // retention removes the match itself.
        sql: "CREATE TABLE IF NOT EXISTS recap_archive (
            guid TEXT PRIMARY KEY,
            start_time TEXT NOT NULL,
            row_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS recap_views (
            year INTEGER PRIMARY KEY,
            seen_at TEXT NOT NULL
        );",
    },
    Migration {
        version: 33,
        name: "add_car_and_telemetry_to_match_players",
        // NULL is "not known", for rivals and for every older match. The hits
        // stay apart from the totals because they are by far the heaviest.
        sql: "ALTER TABLE match_players ADD COLUMN car TEXT;
             ALTER TABLE match_players ADD COLUMN telemetry_json TEXT;
             ALTER TABLE match_players ADD COLUMN hits_json TEXT;",
    },
    Migration {
        version: 34,
        name: "create_history_import_tables",
        // `imported_matches` remembers every recording already read, also the
        // ones that gave no match and the ones whose match was deleted after:
        // `match_id` is NULL and the next import skips them.
        sql: "CREATE TABLE IF NOT EXISTS imported_matches (
            source TEXT NOT NULL,
            source_id TEXT NOT NULL,
            recording_id TEXT,
            match_id INTEGER REFERENCES matches(id) ON DELETE SET NULL,
            created INTEGER NOT NULL DEFAULT 0,
            time_approximate INTEGER NOT NULL DEFAULT 0,
            imported_at TEXT NOT NULL,
            PRIMARY KEY (source, source_id)
        );
        CREATE INDEX IF NOT EXISTS idx_imported_matches_match_id
            ON imported_matches(match_id);
        CREATE INDEX IF NOT EXISTS idx_imported_matches_recording_id
            ON imported_matches(recording_id);

        CREATE TABLE IF NOT EXISTS season_history (
            account TEXT NOT NULL,
            season INTEGER NOT NULL,
            data_json TEXT NOT NULL,
            PRIMARY KEY (account, season)
        );

        CREATE TABLE IF NOT EXISTS rating_history (
            account TEXT NOT NULL,
            playlist TEXT NOT NULL,
            rated_at TEXT NOT NULL,
            mmr INTEGER NOT NULL,
            PRIMARY KEY (account, playlist, rated_at)
        );",
    },
];

/// Run all pending migrations against the given connection.
/// Creates the `schema_migrations` tracking table if it does not exist,
/// then applies each unapplied migration inside its own transaction.
pub fn run_migrations(conn: &Connection) -> AppResult<()> {
    // Ensure the tracking table exists (this is NOT a versioned migration itself).
    conn.execute(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        )",
        [],
    )
    .map_err(|e| AppError::StorageError(format!("Failed to create schema_migrations: {e}")))?;

    // Read the highest version that has already been applied.
    //
    // This used to `unwrap_or(0)`: a transient read failure (lock timeout,
    // busy connection) was interpreted as "empty database", so every
    // migration was re-applied — and `ALTER TABLE ... ADD COLUMN` fails the
    // second time, turning a hiccup into a hard startup error. Any failure
    // here must surface instead.
    let current_version: i32 = conn
        .query_row(
            "SELECT COALESCE(MAX(version), 0) FROM schema_migrations",
            [],
            |row| row.get(0),
        )
        .map_err(|e| {
            AppError::StorageError(format!("Failed to read schema_migrations version: {e}"))
        })?;

    info!(
        current_version,
        "Checking migrations ({} total defined)",
        MIGRATIONS.len()
    );

    let mut applied_count = 0u32;

    for migration in MIGRATIONS {
        if migration.version <= current_version {
            continue;
        }

        debug!(
            version = migration.version,
            name = migration.name,
            "Applying migration"
        );

        // Run the migration SQL inside a transaction.
        conn.execute("BEGIN", [])
            .map_err(|e| AppError::StorageError(format!("BEGIN failed: {e}")))?;

        let result = conn.execute_batch(migration.sql);

        match result {
            Ok(()) => {
                let now = chrono::Utc::now().to_rfc3339();
                conn.execute(
                    "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
                    params![migration.version, migration.name, now],
                )
                .map_err(|e| {
                    AppError::StorageError(format!(
                        "Failed to record migration v{}: {e}",
                        migration.version
                    ))
                })?;

                conn.execute("COMMIT", [])
                    .map_err(|e| AppError::StorageError(format!("COMMIT failed: {e}")))?;

                applied_count += 1;
                info!(
                    version = migration.version,
                    name = migration.name,
                    "Migration applied"
                );
            }
            Err(e) => {
                // Rollback on failure.
                let _ = conn.execute("ROLLBACK", []);
                return Err(AppError::StorageError(format!(
                    "Migration v{} ({}) failed: {e}",
                    migration.version, migration.name
                )));
            }
        }
    }

    if applied_count > 0 {
        info!(applied_count, "Migrations completed");
    } else {
        info!("Database is up to date — no migrations needed");
    }

    Ok(())
}
