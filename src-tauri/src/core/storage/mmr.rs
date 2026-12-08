//! Tracker/RLStats/MMR caches, provider health and MMR history.

use super::*;

// ─── Tracker Network cache helpers ───────────────────────────────────────────

pub fn upsert_tracker_cache(
    pool: &DbPool,
    platform: &str,
    username: &str,
    profile_json: &str,
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    conn.execute(
        "INSERT INTO tracker_cache (platform, username, profile_json, fetched_at)
         VALUES (?1, ?2, ?3, datetime('now'))
         ON CONFLICT(platform, username) DO UPDATE SET
         profile_json = excluded.profile_json,
         fetched_at = excluded.fetched_at",
        params![platform, username, profile_json],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    sync::enqueue_upsert_conn(
        &conn,
        "tracker_cache",
        &format!("{}:{}", platform, username),
        serde_json::json!({ "platform": platform, "username": username }),
    )?;
    debug!(platform, username, "Tracker cache updated");
    Ok(())
}

pub fn get_tracker_cache(
    pool: &DbPool,
    platform: &str,
    username: &str,
) -> AppResult<Option<(String, String)>> {
    let conn = get_conn(pool)?;
    let result = conn
        .query_row(
            "SELECT profile_json, fetched_at FROM tracker_cache WHERE platform = ?1 AND username = ?2",
            params![platform, username],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(result)
}

pub fn get_rlstats_cache(
    pool: &DbPool,
    platform: &str,
    username: &str,
) -> AppResult<Option<(String, String)>> {
    let conn = get_conn(pool)?;
    let result = conn
        .query_row(
            "SELECT profile_json, fetched_at FROM rlstats_cache WHERE platform = ?1 AND username = ?2",
            params![platform, username],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(result)
}

pub fn upsert_mmr_cache(
    pool: &DbPool,
    provider: &str,
    platform: &str,
    identifier: &str,
    payload_json: &str,
    fetched_at: &str,
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    conn.execute(
        "INSERT INTO mmr_cache (provider, platform, identifier, payload_json, fetched_at)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(provider, platform, identifier) DO UPDATE SET
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at",
        params![provider, platform, identifier, payload_json, fetched_at],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    sync::enqueue_upsert_conn(
        &conn,
        "mmr_cache",
        &format!("{}:{}:{}", provider, platform, identifier),
        serde_json::json!({ "provider": provider, "platform": platform, "identifier": identifier }),
    )?;
    debug!(provider, platform, identifier, "MMR cache updated");
    Ok(())
}

pub fn get_mmr_cache(
    pool: &DbPool,
    provider: &str,
    platform: &str,
    identifier: &str,
) -> AppResult<Option<(String, String)>> {
    let conn = get_conn(pool)?;
    let result = conn
        .query_row(
            "SELECT payload_json, fetched_at FROM mmr_cache
             WHERE provider = ?1 AND platform = ?2 AND identifier = ?3",
            params![provider, platform, identifier],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(result)
}

pub fn delete_mmr_cache(
    pool: &DbPool,
    provider: &str,
    platform: &str,
    identifier: &str,
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    let entity_key = format!("{}:{}:{}", provider, platform, identifier);
    sync::enqueue_delete_conn(
        &conn,
        "mmr_cache",
        &entity_key,
        serde_json::json!({ "provider": provider, "platform": platform, "identifier": identifier }),
    )?;
    conn.execute(
        "DELETE FROM mmr_cache WHERE provider = ?1 AND platform = ?2 AND identifier = ?3",
        params![provider, platform, identifier],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

/// Persisted health snapshot for an MMR provider, surfaced in Settings.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MmrProviderHealth {
    pub provider: String,
    pub last_status: String,
    pub last_error: Option<String>,
    pub last_ok_at: Option<String>,
    pub last_attempt_at: String,
    pub latency_ms: Option<i64>,
    pub success_count: i64,
    pub failure_count: i64,
}

/// Records the outcome of a single provider attempt, upserting counters.
/// `status` is a short machine tag: `ok`, `error`, `not_configured`, `blocked`.
pub fn record_mmr_provider_attempt(
    pool: &DbPool,
    provider: &str,
    status: &str,
    error: Option<&str>,
    latency_ms: Option<i64>,
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    let now = Utc::now().to_rfc3339();
    let ok_at = if status == "ok" {
        Some(now.clone())
    } else {
        None
    };
    let success = i64::from(status == "ok");
    let failure = i64::from(status != "ok");
    conn.execute(
        "INSERT INTO mmr_provider_health
            (provider, last_status, last_error, last_ok_at, last_attempt_at, latency_ms,
             success_count, failure_count)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
         ON CONFLICT(provider) DO UPDATE SET
            last_status = excluded.last_status,
            last_error = excluded.last_error,
            last_ok_at = COALESCE(excluded.last_ok_at, mmr_provider_health.last_ok_at),
            last_attempt_at = excluded.last_attempt_at,
            latency_ms = excluded.latency_ms,
            success_count = mmr_provider_health.success_count + excluded.success_count,
            failure_count = mmr_provider_health.failure_count + excluded.failure_count",
        params![provider, status, error, ok_at, now, latency_ms, success, failure],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

pub fn list_mmr_provider_health(pool: &DbPool) -> AppResult<Vec<MmrProviderHealth>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn
        .prepare(
            "SELECT provider, last_status, last_error, last_ok_at, last_attempt_at, latency_ms,
                    success_count, failure_count
             FROM mmr_provider_health ORDER BY provider ASC",
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let rows = stmt
        .query_map([], |row| {
            Ok(MmrProviderHealth {
                provider: row.get(0)?,
                last_status: row.get(1)?,
                last_error: row.get(2)?,
                last_ok_at: row.get(3)?,
                last_attempt_at: row.get(4)?,
                latency_ms: row.get(5)?,
                success_count: row.get(6)?,
                failure_count: row.get(7)?,
            })
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let mut out = Vec::new();
    for row in rows {
        out.push(row.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(out)
}

pub fn get_latest_player_mmr_for_playlist(
    pool: &DbPool,
    primary_id: &str,
    playlist: &str,
) -> AppResult<Option<i32>> {
    let conn = get_conn(pool)?;
    conn.query_row(
        "SELECT mp.mmr
         FROM match_players mp
         JOIN players p ON p.id = mp.player_id
         JOIN matches m ON m.id = mp.match_id
         WHERE p.primary_id = ?1
           AND LOWER(COALESCE(m.playlist, '')) = LOWER(?2)
           AND mp.mmr IS NOT NULL
           AND m.status != 'cancelled'
         ORDER BY m.start_time DESC
         LIMIT 1",
        params![primary_id, playlist],
        |row| row.get::<_, i32>(0),
    )
    .optional()
    .map_err(|e| AppError::StorageError(e.to_string()))
}

/// Returns up to `limit` historical MMR values for the given player+playlist,
/// ordered most-recent first. Used to compute an average MMR delta.
pub fn get_player_mmr_history_for_playlist(
    pool: &DbPool,
    primary_id: &str,
    playlist: &str,
    limit: usize,
) -> AppResult<Vec<i32>> {
    let conn = get_conn(pool)?;
    let limit_i64 = i64::try_from(limit.max(1)).unwrap_or(i64::MAX);
    let mut stmt = conn
        .prepare(
            "SELECT mp.mmr
             FROM match_players mp
             JOIN players p ON p.id = mp.player_id
             JOIN matches m ON m.id = mp.match_id
             WHERE p.primary_id = ?1
               AND LOWER(COALESCE(m.playlist, '')) = LOWER(?2)
               AND mp.mmr IS NOT NULL
               AND m.status != 'cancelled'
             ORDER BY m.start_time DESC
             LIMIT ?3",
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let rows = stmt
        .query_map(params![primary_id, playlist, limit_i64], |row| {
            row.get::<_, i32>(0)
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut values = Vec::new();
    for row in rows {
        values.push(row.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(values)
}

/// One persisted MMR reading for the historical curve.
#[derive(Clone, Debug, Serialize)]
pub struct MmrHistoryPoint {
    pub match_id: i64,
    pub start_time: String,
    pub mmr: i32,
    pub playlist: Option<String>,
    /// Canonical ladder key (`match_type:playlist`, e.g. `ranked:Standard`,
    /// `casual:Duel`). Raw playlist labels collide across ladders — casual
    /// "Doubles" and ranked "Doubles" share a label but are different MMRs —
    /// so series must never be keyed by playlist alone.
    pub series: String,
    pub is_win: bool,
    pub overtime: bool,
}

/// Build the canonical MMR series key for one match row.
pub(crate) fn mmr_series_key(match_type: &str, playlist: &str) -> String {
    let mt = {
        let m = match_type.trim().to_ascii_lowercase();
        if m.is_empty() {
            "other".to_string()
        } else {
            m
        }
    };
    let pl = {
        let p = playlist.trim().to_ascii_lowercase();
        if p.is_empty() {
            "other".to_string()
        } else {
            p
        }
    };
    format!("{mt}:{pl}")
}

/// Parse a canonical series key back into `(match_type, playlist)` for SQL
/// filtering. Returns `None` for a malformed key.
pub(super) fn split_mmr_series_key(series: &str) -> Option<(String, String)> {
    let (mt, pl) = series.split_once(':')?;
    if mt.is_empty() || pl.is_empty() {
        return None;
    }
    Some((mt.to_string(), pl.to_string()))
}

/// MMR readings for a player over a local-date window, oldest first.
/// `series` filters by canonical ladder key (`match_type:playlist`).
pub fn get_mmr_history_points(
    pool: &DbPool,
    primary_ids: &[String],
    series: Option<&str>,
    start_date: &str,
    end_date: &str,
) -> AppResult<Vec<MmrHistoryPoint>> {
    let conn = get_conn(pool)?;
    let id_placeholders = vec!["?"; primary_ids.len().max(1)].join(", ");
    let (day_start, day_end) = local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut sql = format!(
        "SELECT m.id, m.start_time, mp.mmr, m.playlist, m.winner, m.is_overtime, mp.team_num,
                COALESCE(m.match_type, '')
         FROM match_players mp
         JOIN players p ON p.id = mp.player_id
         JOIN matches m ON m.id = mp.match_id
         WHERE p.primary_id IN ({id_placeholders})
           AND mp.mmr IS NOT NULL
           AND m.status != 'cancelled'
           AND m.start_time >= ?
           AND m.start_time < ?",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    for pid in primary_ids {
        args.push(Box::new(pid.clone()));
    }
    if primary_ids.is_empty() {
        args.push(Box::new(String::new()));
    }
    args.push(Box::new(day_start));
    args.push(Box::new(day_end));

    if let Some(series) = series.and_then(split_mmr_series_key) {
        let (mt, pl) = series;
        sql.push_str(
            " AND LOWER(COALESCE(m.match_type, '')) = ?
              AND LOWER(COALESCE(m.playlist, '')) = ?",
        );
        // 'other' stands for an absent/blank column value.
        args.push(Box::new(if mt == "other" { String::new() } else { mt }));
        args.push(Box::new(if pl == "other" { String::new() } else { pl }));
    }
    sql.push_str(" ORDER BY m.start_time ASC");
    sql.push_str(" LIMIT 5000");

    let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map(&*params_refs, |row| {
            let winner: Option<i32> = row.get(4)?;
            let team_num: i32 = row.get(6)?;
            let playlist: Option<String> = row.get(3)?;
            let match_type: String = row.get(7)?;
            Ok(MmrHistoryPoint {
                match_id: row.get(0)?,
                start_time: row.get(1)?,
                mmr: row.get(2)?,
                series: mmr_series_key(&match_type, playlist.as_deref().unwrap_or("")),
                playlist,
                is_win: winner == Some(team_num),
                overtime: row.get::<_, i32>(5)? != 0,
            })
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let mut points = Vec::new();
    for row in rows {
        points.push(row.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(points)
}

/// Distinct MMR ladders (canonical `match_type:playlist` keys) that have
/// persisted readings for a player.
pub fn get_mmr_history_playlists(pool: &DbPool, primary_ids: &[String]) -> AppResult<Vec<String>> {
    let conn = get_conn(pool)?;
    let id_placeholders = vec!["?"; primary_ids.len().max(1)].join(", ");
    let sql = format!(
        "SELECT DISTINCT COALESCE(m.match_type, ''), COALESCE(m.playlist, '')
         FROM match_players mp
         JOIN players p ON p.id = mp.player_id
         JOIN matches m ON m.id = mp.match_id
         WHERE p.primary_id IN ({id_placeholders})
           AND mp.mmr IS NOT NULL
           AND m.status != 'cancelled'
         ORDER BY 1 ASC, 2 ASC",
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    for pid in primary_ids {
        args.push(Box::new(pid.clone()));
    }
    if primary_ids.is_empty() {
        args.push(Box::new(String::new()));
    }
    let arg_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let rows = stmt
        .query_map(&*arg_refs, |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut playlists = Vec::new();
    for row in rows {
        let (mt, pl) = row.map_err(|e| AppError::StorageError(e.to_string()))?;
        playlists.push(mmr_series_key(&mt, &pl));
    }
    playlists.dedup();
    Ok(playlists)
}
