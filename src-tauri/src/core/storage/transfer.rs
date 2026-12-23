//! Export and import helpers.

use super::*;

// ─── Export helpers ──────────────────────────────────────────────────────────

/// Export all players (for backup/restore).
pub fn get_all_players(pool: &DbPool) -> AppResult<Vec<serde_json::Value>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare("SELECT id, primary_id, name FROM players")?;
    let rows = stmt
        .query_map([], |row| {
            Ok(serde_json::json!({
                "id": row.get::<_, i64>(0)?,
                "primary_id": row.get::<_, String>(1)?,
                "name": row.get::<_, String>(2)?,
            }))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}

/// Export all match_players rows.
pub fn get_all_match_players(pool: &DbPool) -> AppResult<Vec<serde_json::Value>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT mp.match_id, mp.player_id, mp.team_num, mp.score, mp.goals, mp.shots,
                mp.assists, mp.saves, mp.touches, mp.car_touches, mp.demos, mp.speed, mp.boost,
                mp.kickoff_goals, m.guid, p.primary_id, mp.car, mp.telemetry_json, mp.hits_json
         FROM match_players mp
         JOIN matches m ON mp.match_id = m.id
         JOIN players p ON mp.player_id = p.id",
    )?;
    let json = |text: Option<String>| -> Option<serde_json::Value> {
        text.and_then(|text| serde_json::from_str(&text).ok())
    };
    let rows = stmt
        .query_map([], |row| {
            Ok(serde_json::json!({
                "match_guid": row.get::<_, String>(14)?,
                "player_primary_id": row.get::<_, String>(15)?,
                "player_id": row.get::<_, i64>(1)?,
                "team_num": row.get::<_, i32>(2)?,
                "score": row.get::<_, i32>(3)?,
                "goals": row.get::<_, i32>(4)?,
                "shots": row.get::<_, i32>(5)?,
                "assists": row.get::<_, i32>(6)?,
                "saves": row.get::<_, i32>(7)?,
                "touches": row.get::<_, i32>(8)?,
                "car_touches": row.get::<_, i32>(9)?,
                "demos": row.get::<_, i32>(10)?,
                "speed": row.get::<_, f64>(11)?,
                "boost": row.get::<_, i32>(12)?,
                "kickoff_goals": row.get::<_, i32>(13)?,
                "car": row.get::<_, Option<String>>(16)?,
                "telemetry": json(row.get(17)?),
                "hits": json(row.get(18)?),
            }))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}

/// Export all match_events.
pub fn get_all_match_events(pool: &DbPool) -> AppResult<Vec<serde_json::Value>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT me.id, me.match_id, me.event_type, me.event_data, me.occurred_at, m.guid
         FROM match_events me
         JOIN matches m ON me.match_id = m.id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(serde_json::json!({
                "match_guid": row.get::<_, String>(5)?,
                "event_type": row.get::<_, String>(2)?,
                "event_data": row.get::<_, String>(3)?,
                "occurred_at": row.get::<_, String>(4)?,
            }))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}

/// Export all sessions.
pub fn get_all_sessions(pool: &DbPool) -> AppResult<Vec<serde_json::Value>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT s.id, s.match_id, s.summary_json, s.created_at, m.guid
         FROM sessions s
         JOIN matches m ON s.match_id = m.id",
    )?;
    let rows = stmt
        .query_map([], |row| {
            Ok(serde_json::json!({
                "match_guid": row.get::<_, String>(4)?,
                "summary_json": row.get::<_, String>(2)?,
                "created_at": row.get::<_, String>(3)?,
            }))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut result = Vec::new();
    for r in rows {
        result.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}

/// Export all daily_rollups.
pub fn get_all_daily_rollups_all(pool: &DbPool) -> AppResult<Vec<DailyRollup>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT date, matches_played, wins, losses, goals_scored, goals_conceded, total_shots, total_saves, avg_duration_seconds, total_demos, total_assists, avg_score, kickoff_goals_scored, kickoff_goals_conceded
         FROM daily_rollups
         ORDER BY date ASC",
    )?;
    let iter = stmt
        .query_map([], |row| {
            Ok(DailyRollup {
                date: row.get(0)?,
                matches_played: row.get(1)?,
                wins: row.get(2)?,
                losses: row.get(3)?,
                goals_scored: row.get(4)?,
                goals_conceded: row.get(5)?,
                total_shots: row.get(6)?,
                total_saves: row.get(7)?,
                avg_duration_seconds: row.get(8)?,
                total_demos: row.get(9)?,
                total_assists: row.get(10)?,
                avg_score: row.get(11)?,
                kickoff_goals_scored: row.get(12)?,
                kickoff_goals_conceded: row.get(13)?,
            })
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut rollups = Vec::new();
    for r in iter {
        rollups.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(rollups)
}

// ─── Import helpers ──────────────────────────────────────────────────────────

/// Upsert a match by its GUID. Returns the row id.
pub fn upsert_match_by_guid(
    conn: &rusqlite::Connection,
    mut record: MatchUpsert<'_>,
) -> AppResult<i64> {
    if crate::core::models::is_no_contest(record.winner.map(i64::from)) {
        record.winner = None;
        record.status = Some(crate::core::models::MATCH_STATUS_CANCELLED);
    }
    let status = record.status.unwrap_or_else(|| {
        crate::core::models::derive_match_status(
            record.winner,
            record.score_blue,
            record.score_orange,
            record.duration_seconds,
        )
    });
    conn.execute(
        "INSERT INTO matches (guid, start_time, end_time, arena, score_blue, score_orange, winner, is_online, is_overtime, duration_seconds, match_type, playlist, mood, status)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
         ON CONFLICT(guid) DO UPDATE SET
            start_time = excluded.start_time,
            end_time = coalesce(excluded.end_time, matches.end_time),
            arena = coalesce(excluded.arena, matches.arena),
            score_blue = excluded.score_blue,
            score_orange = excluded.score_orange,
            winner = excluded.winner,
            is_online = excluded.is_online,
            is_overtime = excluded.is_overtime,
            duration_seconds = excluded.duration_seconds,
            match_type = coalesce(excluded.match_type, matches.match_type),
            playlist = coalesce(excluded.playlist, matches.playlist),
            mood = coalesce(excluded.mood, matches.mood),
            status = excluded.status",
        params![
            record.guid,
            record.start_time,
            record.end_time,
            record.arena,
            record.score_blue,
            record.score_orange,
            record.winner,
            record.is_online as i32,
            record.is_overtime as i32,
            record.duration_seconds,
            record.match_type,
            record.playlist,
            record.mood,
            status,
        ],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Retrieve the actual id (inserted or existing).
    let id: i64 = conn
        .query_row(
            "SELECT id FROM matches WHERE guid = ?1",
            params![record.guid],
            |row| row.get(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    sync::enqueue_upsert_conn(
        conn,
        "match",
        record.guid,
        serde_json::json!({ "local_id": id, "guid": record.guid }),
    )?;
    Ok(id)
}

/// Upsert a player by primary_id. Returns the row id.
pub fn upsert_player_by_primary_id(
    conn: &rusqlite::Connection,
    primary_id: &str,
    name: &str,
) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO players (primary_id, name) VALUES (?1, ?2)
         ON CONFLICT(primary_id) DO UPDATE SET name = excluded.name",
        params![primary_id, name],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;

    let id: i64 = conn
        .query_row(
            "SELECT id FROM players WHERE primary_id = ?1",
            params![primary_id],
            |row| row.get(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    enqueue_player_upsert_conn(conn, id)?;
    Ok(id)
}

/// Insert a match_player row (upsert semantics on match_id, player_id).
pub fn upsert_match_player_row(
    conn: &rusqlite::Connection,
    match_id: i64,
    player: MatchPlayerRow,
) -> AppResult<()> {
    let player_id = player.player_id;
    let (telemetry, hits) = measured_json(&player.stats)?;
    // Backups made by older versions know nothing of cars or telemetry:
    // restoring one keeps what is here.
    conn.execute(
        "INSERT INTO match_players (match_id, player_id, team_num, score, goals, shots, assists, saves, touches, car_touches, demos, speed, boost, kickoff_goals, car, telemetry_json, hits_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
         ON CONFLICT(match_id, player_id) DO UPDATE SET
            team_num = excluded.team_num,
            score = excluded.score,
            goals = excluded.goals,
            shots = excluded.shots,
            assists = excluded.assists,
            saves = excluded.saves,
            touches = excluded.touches,
            car_touches = excluded.car_touches,
            demos = excluded.demos,
            speed = CASE WHEN excluded.telemetry_json IS NULL AND match_players.telemetry_json IS NOT NULL
                         THEN match_players.speed ELSE excluded.speed END,
            boost = CASE WHEN excluded.telemetry_json IS NULL AND match_players.telemetry_json IS NOT NULL
                         THEN match_players.boost ELSE excluded.boost END,
            kickoff_goals = excluded.kickoff_goals,
            car = COALESCE(excluded.car, match_players.car),
            telemetry_json = COALESCE(excluded.telemetry_json, match_players.telemetry_json),
            hits_json = COALESCE(excluded.hits_json, match_players.hits_json)",
        params![
            match_id,
            player_id,
            player.team_num,
            player.stats.score,
            player.stats.goals,
            player.stats.shots,
            player.stats.assists,
            player.stats.saves,
            player.stats.touches,
            player.stats.car_touches,
            player.stats.demos,
            player.stats.speed,
            player.stats.boost,
            player.stats.kickoff_goals,
            player.stats.car,
            telemetry,
            hits,
        ],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    enqueue_match_player_upsert_conn(conn, match_id, player_id)?;
    Ok(())
}

/// Insert a match_event row only if no duplicate exists (by match_id, event_type, event_data, occurred_at).
pub fn insert_match_event_if_not_exists(
    conn: &rusqlite::Connection,
    match_id: i64,
    event_type: &str,
    event_data: &str,
    occurred_at: &str,
) -> AppResult<()> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM match_events
             WHERE match_id = ?1 AND event_type = ?2 AND event_data = ?3 AND occurred_at = ?4",
            params![match_id, event_type, event_data, occurred_at],
            |row| row.get(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    if !exists {
        conn.execute(
            "INSERT INTO match_events (match_id, event_type, event_data, occurred_at) VALUES (?1, ?2, ?3, ?4)",
            params![match_id, event_type, event_data, occurred_at],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
        let id = conn.last_insert_rowid();
        sync::enqueue_upsert_conn(
            conn,
            "match_event",
            &id.to_string(),
            serde_json::json!({
                "local_id": id,
                "match_id": match_id,
                "match_guid": match_guid_for_id_conn(conn, match_id)?,
                "event_type": event_type,
                "occurred_at": occurred_at,
            }),
        )?;
    }
    Ok(())
}

/// Insert a session row if not already present for this match_id.
pub fn insert_session_if_not_exists(
    conn: &rusqlite::Connection,
    match_id: i64,
    summary_json: &str,
    created_at: &str,
) -> AppResult<()> {
    let exists: bool = conn
        .query_row(
            "SELECT COUNT(*) > 0 FROM sessions WHERE match_id = ?1",
            params![match_id],
            |row| row.get(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    if !exists {
        conn.execute(
            "INSERT INTO sessions (match_id, summary_json, created_at) VALUES (?1, ?2, ?3)",
            params![match_id, summary_json, created_at],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
        let id = conn.last_insert_rowid();
        sync::enqueue_upsert_conn(
            conn,
            "session",
            &id.to_string(),
            serde_json::json!({
                "local_id": id,
                "match_id": match_id,
                "match_guid": match_guid_for_id_conn(conn, match_id)?,
                "created_at": created_at,
            }),
        )?;
    }
    Ok(())
}
