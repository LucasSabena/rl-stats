//! Storage counters, sync backfill and wipe.

use super::*;

/// Get match count.
pub fn get_match_count(pool: &DbPool) -> AppResult<i64> {
    let conn = get_conn(pool)?;
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM matches", [], |row| row.get(0))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(count)
}

/// Enqueue all existing local rows for a one-time cloud sync backfill.
pub fn enqueue_existing_history_for_sync(pool: &DbPool) -> AppResult<i64> {
    let conn = get_conn(pool)?;
    let mut enqueued = 0;

    let match_ids = collect_i64(&conn, "SELECT id FROM matches ORDER BY id ASC")?;
    for match_id in match_ids {
        enqueue_match_upsert_conn(&conn, match_id)?;
        enqueued += 1;
    }

    let player_ids = collect_i64(&conn, "SELECT id FROM players ORDER BY id ASC")?;
    for player_id in player_ids {
        enqueue_player_upsert_conn(&conn, player_id)?;
        enqueued += 1;
    }

    let match_players = collect_i64_pairs(
        &conn,
        "SELECT match_id, player_id FROM match_players ORDER BY match_id ASC, player_id ASC",
    )?;
    for (match_id, player_id) in match_players {
        enqueue_match_player_upsert_conn(&conn, match_id, player_id)?;
        enqueued += 1;
    }

    for event_id in collect_i64(&conn, "SELECT id FROM match_events ORDER BY id ASC")? {
        sync::enqueue_upsert_conn(
            &conn,
            "match_event",
            &event_id.to_string(),
            serde_json::json!({ "local_id": event_id }),
        )?;
        enqueued += 1;
    }

    for session_id in collect_i64(&conn, "SELECT id FROM sessions ORDER BY id ASC")? {
        sync::enqueue_upsert_conn(
            &conn,
            "session",
            &session_id.to_string(),
            serde_json::json!({ "local_id": session_id }),
        )?;
        enqueued += 1;
    }

    for friend_player_id in collect_i64(
        &conn,
        "SELECT player_id FROM friends ORDER BY player_id ASC",
    )? {
        sync::enqueue_upsert_conn(
            &conn,
            "friend",
            &friend_player_id.to_string(),
            serde_json::json!({ "player_id": friend_player_id }),
        )?;
        enqueued += 1;
    }

    for preset_id in collect_i64(&conn, "SELECT id FROM user_presets ORDER BY id ASC")? {
        sync::enqueue_upsert_conn(
            &conn,
            "user_preset",
            &preset_id.to_string(),
            serde_json::json!({ "local_id": preset_id }),
        )?;
        enqueued += 1;
    }

    // Training packs created before cloud sync was enabled were never queued
    // (the outbox is a no-op until armed), so they must be backfilled here
    // too. Hydration reads the live row, so the id is enough.
    let pack_ids: Vec<String> = {
        let mut stmt = conn.prepare("SELECT id FROM training_packs ORDER BY created_at ASC")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<_, _>>()?
    };
    for pack_id in pack_ids {
        sync::enqueue_upsert_conn(
            &conn,
            training_packs::TRAINING_PACK_ENTITY,
            &pack_id,
            serde_json::json!({ "id": pack_id }),
        )?;
        enqueued += 1;
    }

    Ok(enqueued)
}

pub(super) fn collect_i64(conn: &rusqlite::Connection, sql: &str) -> AppResult<Vec<i64>> {
    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| row.get::<_, i64>(0))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut values = Vec::new();
    for row in rows {
        values.push(row.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(values)
}

pub(super) fn collect_i64_pairs(
    conn: &rusqlite::Connection,
    sql: &str,
) -> AppResult<Vec<(i64, i64)>> {
    let mut stmt = conn
        .prepare(sql)
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, i64>(0)?, row.get::<_, i64>(1)?)))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut values = Vec::new();
    for row in rows {
        values.push(row.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(values)
}

/// Get storage stats.
pub fn get_storage_stats(pool: &DbPool) -> AppResult<serde_json::Value> {
    let conn = get_conn(pool)?;
    let match_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM matches", [], |row| row.get(0))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let player_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM players", [], |row| row.get(0))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let event_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM match_events", [], |row| row.get(0))
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let database_size_bytes: i64 = conn
        .query_row(
            "SELECT page_count * page_size FROM pragma_page_count(), pragma_page_size()",
            [],
            |row| row.get(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let oldest_match_date = conn
        .query_row("SELECT MIN(start_time) FROM matches", [], |row| {
            row.get::<_, Option<String>>(0)
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?
        .and_then(|value| value.parse::<DateTime<Utc>>().ok())
        .map(|value| value.timestamp());
    let db_path = conn
        .query_row(
            "SELECT file FROM pragma_database_list WHERE name = 'main'",
            [],
            |row| row.get::<_, String>(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(serde_json::json!({
        "match_count": match_count,
        "total_matches": match_count,
        "player_count": player_count,
        "event_count": event_count,
        "total_events": event_count,
        "database_size_bytes": database_size_bytes,
        "oldest_match_date": oldest_match_date,
        "db_path": db_path,
    }))
}

/// Clear all data (destructive).
pub fn clear_all_data(pool: &DbPool) -> AppResult<()> {
    let conn = get_conn(pool)?;
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    // Cloud deletion is handled by the frontend (`wipeCurrentProfileFromCloud`,
    // which calls the `sync_wipe_profile` RPC) right after this command.
    // Enqueueing a `profile_data` entity here was pointless: the sync outbox is
    // cleared below, and neither the puller nor the server understands it.
    // Everything the user created, plus every sync bookkeeping row: keeping
    // queued upserts after a wipe would re-upload the deleted data, and
    // keeping tombstones would delete it again on the next device.
    tx.execute_batch(
        "DELETE FROM match_events;
         DELETE FROM match_players;
         DELETE FROM state_snapshots;
         DELETE FROM sessions;
         DELETE FROM daily_rollups;
         DELETE FROM matches;
         DELETE FROM imported_matches;
         DELETE FROM season_history;
         DELETE FROM rating_history;
         DELETE FROM app_settings WHERE key = 'epic_totals';
         DELETE FROM recap_archive;
         DELETE FROM recap_views;
         DELETE FROM players;
         DELETE FROM friends;
         DELETE FROM user_presets;
         DELETE FROM training_packs;
         DELETE FROM tracker_cache;
         DELETE FROM rlstats_cache;
         DELETE FROM mmr_cache;
         DELETE FROM mmr_provider_health;
         DELETE FROM sync_outbox;
         DELETE FROM sync_tombstones;
         DELETE FROM sync_entity_state;
        ",
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Reclaim the freed pages; without this the file keeps its old size.
    let _ = conn.execute_batch("VACUUM;");
    Ok(())
}
