//! Low-level match/player/event/session writes and sync outbox enqueue.

use super::*;

pub(super) fn match_guid_for_id_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT guid FROM matches WHERE id = ?1",
        params![match_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| AppError::StorageError(e.to_string()))
}

pub(super) fn player_primary_id_for_id_conn(
    conn: &rusqlite::Connection,
    player_id: i64,
) -> AppResult<Option<String>> {
    conn.query_row(
        "SELECT primary_id FROM players WHERE id = ?1",
        params![player_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| AppError::StorageError(e.to_string()))
}

pub(super) fn enqueue_match_upsert_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
) -> AppResult<()> {
    if let Some(guid) = match_guid_for_id_conn(conn, match_id)? {
        sync::enqueue_upsert_conn(
            conn,
            "match",
            &guid,
            serde_json::json!({ "local_id": match_id, "guid": guid }),
        )?;
    }
    Ok(())
}

pub(super) fn enqueue_player_upsert_conn(
    conn: &rusqlite::Connection,
    player_id: i64,
) -> AppResult<()> {
    if let Some(primary_id) = player_primary_id_for_id_conn(conn, player_id)? {
        sync::enqueue_upsert_conn(
            conn,
            "player",
            &primary_id,
            serde_json::json!({ "local_id": player_id, "primary_id": primary_id }),
        )?;
    }
    Ok(())
}

pub(super) fn enqueue_match_player_upsert_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    player_id: i64,
) -> AppResult<()> {
    let match_guid = match_guid_for_id_conn(conn, match_id)?;
    let player_primary_id = player_primary_id_for_id_conn(conn, player_id)?;
    if let (Some(match_guid), Some(player_primary_id)) = (match_guid, player_primary_id) {
        let entity_key = format!("{}:{}", match_guid, player_primary_id);
        sync::enqueue_upsert_conn(
            conn,
            "match_player",
            &entity_key,
            serde_json::json!({
                "match_id": match_id,
                "player_id": player_id,
                "match_guid": match_guid,
                "player_primary_id": player_primary_id,
            }),
        )?;
    }
    Ok(())
}

pub(crate) fn insert_match_conn(
    conn: &rusqlite::Connection,
    guid: &str,
    start_time: DateTime<Utc>,
    arena: Option<&str>,
    is_online: bool,
    match_type: Option<&str>,
    playlist: Option<&str>,
) -> AppResult<i64> {
    conn.execute(
        "INSERT INTO matches (guid, start_time, arena, is_online, match_type, playlist) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
        params![guid, start_time.to_rfc3339(), arena, is_online as i32, match_type, playlist],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;

    let id = conn.last_insert_rowid();
    sync::enqueue_upsert_conn(
        conn,
        "match",
        guid,
        serde_json::json!({ "local_id": id, "guid": guid }),
    )?;
    debug!(match_id = id, "Inserted match");
    Ok(id)
}

pub(crate) fn finish_match_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    update: FinishMatchUpdate,
) -> AppResult<()> {
    conn.execute(
        "UPDATE matches SET end_time = ?1, score_blue = ?2, score_orange = ?3, winner = ?4, is_overtime = ?5, duration_seconds = ?6, status = ?7 WHERE id = ?8",
        params![
            update.end_time.to_rfc3339(),
            update.score_blue,
            update.score_orange,
            update.winner,
            update.is_overtime as i32,
            update.duration_seconds,
            update.status,
            match_id
        ],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    enqueue_match_upsert_conn(conn, match_id)?;
    Ok(())
}

/// Resolve a player's local row id from their Rocket League PrimaryId.
/// Returns None when the player has never been recorded.
pub fn find_player_id_by_primary_id(pool: &DbPool, primary_id: &str) -> AppResult<Option<i64>> {
    let conn = get_conn(pool)?;
    conn.query_row(
        "SELECT id FROM players WHERE primary_id = ?1",
        params![primary_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| AppError::StorageError(e.to_string()))
}

pub(crate) fn get_or_create_player_conn(
    conn: &rusqlite::Connection,
    primary_id: &str,
    name: &str,
) -> AppResult<i64> {
    let existing: Option<i64> = conn
        .query_row(
            "SELECT id FROM players WHERE primary_id = ?1",
            params![primary_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    if let Some(id) = existing {
        return Ok(id);
    }

    conn.execute(
        "INSERT INTO players (primary_id, name) VALUES (?1, ?2)",
        params![primary_id, name],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;

    let id = conn.last_insert_rowid();
    enqueue_player_upsert_conn(conn, id)?;
    debug!(player_id = id, "Inserted player");
    Ok(id)
}

/// `telemetry_json` and `hits_json` of a player row, `NULL` without data.
pub(super) fn measured_json(
    stats: &crate::core::models::PlayerStats,
) -> AppResult<(Option<String>, Option<String>)> {
    let telemetry = stats
        .telemetry
        .as_ref()
        .map(serde_json::to_string)
        .transpose()?;
    let hits = (!stats.hits.is_empty())
        .then(|| serde_json::to_string(&stats.hits))
        .transpose()?;
    Ok((telemetry, hits))
}

pub(crate) fn insert_match_player_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    player: MatchPlayerRow,
) -> AppResult<()> {
    let player_id = player.player_id;
    let (telemetry, hits) = measured_json(&player.stats)?;
    conn.execute(
        "INSERT INTO match_players (match_id, player_id, team_num, score, goals, shots, assists, saves, touches, car_touches, demos, speed, boost, mmr, head_to_head_json, kickoff_goals, car, telemetry_json, hits_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
         ON CONFLICT(match_id, player_id) DO UPDATE SET
         score = excluded.score,
         goals = excluded.goals,
         shots = excluded.shots,
         assists = excluded.assists,
         saves = excluded.saves,
         touches = excluded.touches,
         car_touches = excluded.car_touches,
         demos = excluded.demos,
         speed = excluded.speed,
         boost = excluded.boost,
         mmr = excluded.mmr,
         head_to_head_json = excluded.head_to_head_json,
         kickoff_goals = excluded.kickoff_goals,
         car = excluded.car,
         telemetry_json = excluded.telemetry_json,
         hits_json = excluded.hits_json",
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
            player.stats.mmr,
            player.head_to_head_json,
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

pub(crate) fn insert_match_event_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    event_type: &str,
    event_data: &str,
    occurred_at: DateTime<Utc>,
    game_time_remaining: Option<i32>,
) -> AppResult<()> {
    // `game_time_remaining` was added in migration v21; older databases (or a
    // partially applied migration state in tests) may not have the column yet.
    let has_clock_col = conn
        .prepare("SELECT game_time_remaining FROM match_events LIMIT 0")
        .is_ok();
    if has_clock_col {
        conn.execute(
            "INSERT INTO match_events (match_id, event_type, event_data, occurred_at, game_time_remaining) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![match_id, event_type, event_data, occurred_at.to_rfc3339(), game_time_remaining],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    } else {
        conn.execute(
            "INSERT INTO match_events (match_id, event_type, event_data, occurred_at) VALUES (?1, ?2, ?3, ?4)",
            params![match_id, event_type, event_data, occurred_at.to_rfc3339()],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    }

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
            "occurred_at": occurred_at.to_rfc3339(),
        }),
    )?;
    Ok(())
}

pub(crate) fn insert_session_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    summary: &SessionSummary,
) -> AppResult<()> {
    let summary_json =
        serde_json::to_string(summary).map_err(|e| AppError::ParseError(e.to_string()))?;
    let created_at = Utc::now().to_rfc3339();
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
    Ok(())
}

pub(crate) fn upsert_daily_rollup_conn(
    conn: &rusqlite::Connection,
    rollup: &DailyRollup,
) -> AppResult<()> {
    conn.execute(
        &format!(
            "INSERT INTO daily_rollups (date, matches_played, wins, losses, goals_scored, goals_conceded, total_shots, total_saves, avg_duration_seconds, total_demos, total_assists, avg_score, kickoff_goals_scored, kickoff_goals_conceded)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
             ON CONFLICT(date) DO UPDATE SET
             matches_played = matches_played + excluded.matches_played,
             wins = wins + excluded.wins,
             losses = losses + excluded.losses,
             goals_scored = goals_scored + excluded.goals_scored,
             goals_conceded = goals_conceded + excluded.goals_conceded,
             total_shots = total_shots + excluded.total_shots,
             total_saves = total_saves + excluded.total_saves,
             total_demos = total_demos + excluded.total_demos,
             total_assists = total_assists + excluded.total_assists,
             kickoff_goals_scored = kickoff_goals_scored + excluded.kickoff_goals_scored,
             kickoff_goals_conceded = kickoff_goals_conceded + excluded.kickoff_goals_conceded,
              {},
              {}",
            weighted_avg_duration_sql(),
            weighted_avg_score_sql()
        ),
        params![
            rollup.date,
            rollup.matches_played,
            rollup.wins,
            rollup.losses,
            rollup.goals_scored,
            rollup.goals_conceded,
            rollup.total_shots,
            rollup.total_saves,
            rollup.avg_duration_seconds,
            rollup.total_demos,
            rollup.total_assists,
            rollup.avg_score,
            rollup.kickoff_goals_scored,
            rollup.kickoff_goals_conceded,
        ],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

/// Insert a new match and return its ID.
pub fn insert_match(
    pool: &DbPool,
    guid: &str,
    start_time: DateTime<Utc>,
    arena: Option<&str>,
    is_online: bool,
    match_type: Option<&str>,
    playlist: Option<&str>,
) -> AppResult<i64> {
    let conn = get_conn(pool)?;
    insert_match_conn(
        &conn, guid, start_time, arena, is_online, match_type, playlist,
    )
}

/// Update match with end-of-game data.
pub fn finish_match(pool: &DbPool, match_id: i64, update: FinishMatchUpdate) -> AppResult<()> {
    let conn = get_conn(pool)?;
    finish_match_conn(&conn, match_id, update)
}

/// Get or create a player by primary_id.
pub fn get_or_create_player(pool: &DbPool, primary_id: &str, name: &str) -> AppResult<i64> {
    let conn = get_conn(pool)?;
    get_or_create_player_conn(&conn, primary_id, name)
}

/// Link a player to a match with stats.
pub fn insert_match_player(pool: &DbPool, match_id: i64, player: MatchPlayerRow) -> AppResult<()> {
    let conn = get_conn(pool)?;
    insert_match_player_conn(&conn, match_id, player)
}

/// Insert a match event.
pub fn insert_match_event(
    pool: &DbPool,
    match_id: i64,
    event_type: &str,
    event_data: &str,
    occurred_at: DateTime<Utc>,
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    insert_match_event_conn(&conn, match_id, event_type, event_data, occurred_at, None)
}

/// Tiny key/value flag store on top of `app_settings` for one-off data
/// repairs (migration side-effects that need Rust code, not just SQL).
pub fn get_kv_flag(pool: &DbPool, key: &str) -> bool {
    let conn = match get_conn(pool) {
        Ok(conn) => conn,
        Err(_) => return false,
    };
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = ?1",
        params![key],
        |row| row.get::<_, String>(0),
    )
    .map(|value| value == "1")
    .unwrap_or(false)
}

/// Mark a one-off repair flag as done.
pub fn set_kv_flag(pool: &DbPool, key: &str) -> AppResult<()> {
    let conn = get_conn(pool)?;
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'",
        params![key],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

/// Insert a session summary.
pub fn insert_session(pool: &DbPool, match_id: i64, summary: &SessionSummary) -> AppResult<()> {
    let conn = get_conn(pool)?;
    insert_session_conn(&conn, match_id, summary)
}

/// Upsert a daily rollup row.
pub fn upsert_daily_rollup(pool: &DbPool, rollup: &DailyRollup) -> AppResult<()> {
    let conn = get_conn(pool)?;
    upsert_daily_rollup_conn(&conn, rollup)
}
