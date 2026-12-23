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

/// Takes back the wins and losses of matches the game called off.
///
/// They ended with winner `-1`, a team nobody plays for, so versions up to 4.3
/// counted them as a loss.
pub fn cancel_no_contest_matches(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let match_ids: Vec<i64> = {
        let mut stmt = conn.prepare("SELECT id FROM matches WHERE winner NOT IN (0, 1)")?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    for match_id in &match_ids {
        conn.execute(
            "UPDATE matches SET winner = NULL, status = 'cancelled' WHERE id = ?1",
            params![match_id],
        )?;
        enqueue_match_upsert_conn(&conn, *match_id)?;
    }
    if !match_ids.is_empty() {
        info!(updated = match_ids.len(), "Cancelled no-contest matches");
    }
    Ok(match_ids.len())
}

/// Removes goals stored twice.
///
/// The game sends `GoalScored` again while the replay of the goal plays, and
/// versions up to 4.3 took it for another goal. The clock stops with a goal,
/// so the copy has the scorer (or none) and the clock of the goal before it.
/// Matches whose goals already add up to the score are never touched.
pub fn remove_replayed_goals(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let goals: Vec<(i64, i64, serde_json::Value)> = {
        let mut stmt = conn.prepare(
            "SELECT id, match_id, event_data FROM match_events
             WHERE event_type = 'GoalScored'
               AND match_id IN (
                   SELECT m.id FROM matches m
                   JOIN match_events e ON e.match_id = m.id
                   WHERE e.event_type = 'GoalScored'
                   GROUP BY m.id
                   HAVING COUNT(*) > m.score_blue + m.score_orange
               )
             ORDER BY match_id, occurred_at, id",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get::<_, String>(2)?))
        })?;
        rows.map(|row| {
            let (id, match_id, data) = row?;
            Ok((
                id,
                match_id,
                serde_json::from_str(&data).unwrap_or_default(),
            ))
        })
        .collect::<AppResult<_>>()?
    };

    let mut removed = 0usize;
    let mut previous: Option<(i64, i64, &serde_json::Value)> = None;
    for (id, match_id, goal) in &goals {
        let Some(clock) = goal["gameTimeRemaining"].as_i64() else {
            continue;
        };
        let scorer = &goal["scorer"];
        let repeated = previous.is_some_and(|(before_match, before_clock, before)| {
            before_match == *match_id
                && before_clock == clock
                && (scorer["name"].as_str().unwrap_or_default().is_empty()
                    || (scorer["name"] == before["name"] && scorer["teamNum"] == before["teamNum"]))
        });
        if !repeated {
            previous = Some((*match_id, clock, scorer));
            continue;
        }
        conn.execute("DELETE FROM match_events WHERE id = ?1", params![id])?;
        // Not uploaded yet: without its row it would arrive empty.
        conn.execute(
            "DELETE FROM sync_outbox
             WHERE entity_type = 'match_event' AND entity_key = ?1 AND synced_at IS NULL",
            params![id.to_string()],
        )?;
        removed += 1;
    }
    if removed > 0 {
        info!(removed, "Removed goals repeated by their replay");
    }
    Ok(removed)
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
