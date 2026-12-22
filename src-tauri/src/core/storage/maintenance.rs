//! Data retention and history clean-up passes.

use super::*;

/// What a retention run would delete, shown before the user confirms.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RetentionPreview {
    pub count: i64,
    pub oldest_start_time: Option<String>,
    pub newest_start_time: Option<String>,
    pub cutoff: String,
}

/// Counts the matches a retention run would delete. Read-only.
pub fn preview_data_retention(pool: &DbPool, retention_days: i64) -> AppResult<RetentionPreview> {
    let conn = get_conn(pool)?;
    let cutoff = (Utc::now() - chrono::Duration::days(retention_days.max(0))).to_rfc3339();

    let (count, oldest, newest): (i64, Option<String>, Option<String>) = conn
        .query_row(
            "SELECT COUNT(*), MIN(start_time), MAX(start_time)
             FROM matches WHERE start_time < ?1",
            params![cutoff],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    Ok(RetentionPreview {
        count,
        oldest_start_time: oldest,
        newest_start_time: newest,
        cutoff,
    })
}

/// Deletes matches older than `retention_days` and their orphan players.
///
/// `0` (or negative) keeps everything. The setting existed since the first
/// release but was never enforced. Deletions are tombstoned for the cloud so
/// the pruned history does not come back on the next pull.
pub fn apply_data_retention(pool: &DbPool, retention_days: i64) -> AppResult<usize> {
    if retention_days <= 0 {
        return Ok(0);
    }

    let conn = get_conn(pool)?;
    let cutoff = (Utc::now() - chrono::Duration::days(retention_days)).to_rfc3339();

    let expired: Vec<String> = {
        let mut stmt = conn
            .prepare("SELECT guid FROM matches WHERE start_time < ?1")
            .map_err(|e| AppError::StorageError(e.to_string()))?;
        let rows = stmt
            .query_map(params![cutoff], |row| row.get::<_, String>(0))
            .map_err(|e| AppError::StorageError(e.to_string()))?;
        rows.collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::StorageError(e.to_string()))?
    };
    if expired.is_empty() {
        return Ok(0);
    }

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    for guid in &expired {
        sync::enqueue_delete_conn(
            &tx,
            "match",
            guid,
            serde_json::json!({ "guid": guid, "retention": retention_days }),
        )?;
    }
    let settings = crate::core::settings::get_settings(pool).unwrap_or_default();
    let identity = settings.local_identity_ids();
    recap::archive_for_recap(&tx, &identity, &cutoff)?;
    tx.execute("DELETE FROM matches WHERE start_time < ?1", params![cutoff])
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    // Players with no remaining matches are dead weight; friends keep theirs.
    tx.execute(
        "DELETE FROM players
         WHERE id NOT IN (SELECT DISTINCT player_id FROM match_players)
           AND id NOT IN (SELECT player_id FROM friends)",
        [],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let names = identity_candidate_names(&settings);
    if let Err(e) = rebuild_daily_rollups_for_identity(pool, &identity, &names) {
        tracing::warn!(error = %e, "Failed to rebuild rollups after retention prune");
    }

    info!(
        deleted = expired.len(),
        retention_days, "Applied data retention"
    );
    Ok(expired.len())
}

/// Remove training rows that were persisted twice by the old
/// persist-on-every-MatchCreated bug.
///
/// A duplicate reused the original stint's `start_time` verbatim (the session
/// was never reset after the first save), so identical timestamps identify
/// them exactly; two genuine stints can never share a timestamp. The lowest id
/// is the idle-sweep row, which carries the real duration.
pub fn remove_duplicate_training_rows(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let duplicate_ids: Vec<i64> = {
        let mut stmt = conn.prepare(
            "SELECT id FROM matches
             WHERE LOWER(COALESCE(match_type, '')) = 'training'
               AND id NOT IN (
                   SELECT MIN(id) FROM matches
                   WHERE LOWER(COALESCE(match_type, '')) = 'training'
                   GROUP BY start_time
               )",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, i64>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let mut deleted = 0usize;
    for match_id in duplicate_ids {
        if let Some(guid) = match_guid_for_id_conn(&conn, match_id)? {
            sync::enqueue_delete_conn(
                &conn,
                "match",
                &guid,
                serde_json::json!({ "local_id": match_id, "guid": guid }),
            )?;
        }
        deleted += conn.execute("DELETE FROM matches WHERE id = ?1", params![match_id])?;
    }
    if deleted > 0 {
        info!(deleted, "Removed duplicate training rows");
    }
    Ok(deleted)
}

/// Reclassify legacy one-sided rows as training.
///
/// Older builds classified a session as training only when it had at most one
/// player, so Free Play with a party (every player on the local team, 0–0, no
/// winner) was persisted as a real match with the roster on a single team and
/// an empty opponent side. History and analytics then counted it as a played
/// match. The predicate is deliberately narrow — offline only (an online guid
/// means a real server lobby, i.e. a cancelled game rather than Free Play),
/// no score, no winner and a single team across every recorded player — so no
/// genuine match can match it. A user who edited such a row intentionally can
/// edit it back.
pub fn reclassify_one_sided_training_rows(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let match_ids: Vec<i64> = {
        let mut stmt = conn.prepare(
            "SELECT mp.match_id
             FROM match_players mp
             JOIN matches m ON m.id = mp.match_id
             WHERE LOWER(COALESCE(m.match_type, '')) != 'training'
               AND m.is_online = 0
               AND m.winner IS NULL
               AND m.score_blue = 0
               AND m.score_orange = 0
             GROUP BY mp.match_id
             HAVING COUNT(DISTINCT mp.team_num) <= 1",
        )?;
        let rows = stmt.query_map([], |row| row.get::<_, i64>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };

    let mut updated = 0usize;
    for match_id in match_ids {
        conn.execute(
            "UPDATE matches SET match_type = 'training', playlist = NULL WHERE id = ?1",
            params![match_id],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
        enqueue_match_upsert_conn(&conn, match_id)?;
        updated += 1;
    }
    if updated > 0 {
        info!(updated, "Reclassified one-sided rows as training");
    }
    Ok(updated)
}

/// Mark rows stuck mid-flight as cancelled.
///
/// A match row is created when the session starts and only filled in when the
/// match ends. If the app closes or the event stream drops first, the row
/// stays a 'completed' shell (no end_time, no winner) that every analytics
/// query counted as a played match. Two hours after start no live match can
/// still be running, so cancelling is safe; the row stays visible in history.
pub fn cancel_stale_unfinished_matches(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let cutoff = (Utc::now() - chrono::Duration::hours(2)).to_rfc3339();
    let updated = conn
        .execute(
            "UPDATE matches SET status = 'cancelled'
             WHERE status = 'completed'
               AND end_time IS NULL
               AND winner IS NULL
               AND start_time < ?1",
            params![cutoff],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    if updated > 0 {
        info!(updated, "Cancelled stale unfinished matches");
    }
    Ok(updated)
}

pub fn identity_candidate_names(settings: &crate::core::settings::AppSettings) -> Vec<String> {
    let mut names = Vec::new();
    if !settings.player_name.trim().is_empty() {
        names.push(settings.player_name.trim().to_string());
    }
    if let Some(ref u) = settings.tracker_username {
        let u = u.trim();
        if !u.is_empty() && !names.iter().any(|n| n.eq_ignore_ascii_case(u)) {
            names.push(u.to_string());
        }
    }
    names
}
