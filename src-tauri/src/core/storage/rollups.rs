//! Training stats and daily rollups.

use super::*;

/// Aggregated training-session stats for a local-date window.
/// Sessions are the matches rows with `match_type = 'training'` (solo game
/// detected by the Stats API stream); time buckets use the machine's local
/// timezone so "today" matches the player's day, not UTC.
pub fn get_training_stats(
    pool: &DbPool,
    start_date: &str,
    end_date: &str,
) -> AppResult<serde_json::Value> {
    let conn = get_conn(pool)?;

    // Per-local-day training totals (sessions = rows, time = summed duration).
    // Bucketing happens in Rust via `local_date_string` because SQLite has no
    // access to the local-timezone helpers. The window bounds are UTC instants
    // covering the whole local days — a plain `date()`/midnight compare used
    // to drop stints near local midnight.
    let (day_start, day_end) = local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut daily_stmt = conn.prepare(
        "SELECT m.start_time, COALESCE(m.duration_seconds, 0)
         FROM matches m
         WHERE m.match_type = 'training'
           AND m.start_time >= ?1
           AND m.start_time < ?2
         ORDER BY m.start_time ASC",
    )?;

    let mut day_rows: Vec<(String, i64)> = Vec::new();
    let mut rows = daily_stmt.query(params![day_start, day_end])?;
    while let Some(row) = rows.next()? {
        day_rows.push((row.get(0)?, row.get(1)?));
    }
    drop(rows);
    drop(daily_stmt);

    #[derive(serde::Serialize)]
    struct TrainingDay {
        date: String,
        sessions: i64,
        total_seconds: i64,
    }

    let mut ordered_days: Vec<TrainingDay> = Vec::new();
    for (start_time, seconds) in day_rows {
        let date = local_date_string(&start_time);
        match ordered_days.last_mut() {
            Some(day) if day.date == date => {
                day.sessions += 1;
                day.total_seconds += seconds;
            }
            _ => ordered_days.push(TrainingDay {
                date,
                sessions: 1,
                total_seconds: seconds,
            }),
        }
    }
    let days: Vec<TrainingDay> = ordered_days;

    // Hour-of-day distribution (local time) for the heatmap-style panel.
    let mut hour_stmt = conn.prepare(
        "SELECT m.start_time, COALESCE(m.duration_seconds, 0)
         FROM matches m
         WHERE m.match_type = 'training'
           AND m.start_time >= ?1
           AND m.start_time < ?2",
    )?;
    let mut by_hour: Vec<serde_json::Value> = Vec::new();
    {
        let mut buckets: HashMap<u32, (i64, i64)> = HashMap::new();
        let mut hour_rows = hour_stmt.query(params![day_start, day_end])?;
        while let Some(row) = hour_rows.next()? {
            let start_time: String = row.get(0)?;
            if let Some(hour) = local_hour(&start_time) {
                let entry = buckets.entry(hour).or_insert((0, 0));
                entry.0 += 1;
                entry.1 += row.get::<_, i64>(1)?;
            }
        }
        drop(hour_rows);
        by_hour.extend(
            {
                let mut hours: Vec<u32> = buckets.keys().copied().collect();
                hours.sort_unstable();
                hours
            }
            .into_iter()
            .map(|hour| {
                let (sessions, total_seconds) = buckets[&hour];
                serde_json::json!({
                    "hour": hour,
                    "sessions": sessions,
                    "totalSeconds": total_seconds,
                })
            }),
        );
    }
    drop(hour_stmt);

    let total_sessions: i64 = days.iter().map(|d| d.sessions).sum();
    let total_seconds: i64 = days.iter().map(|d| d.total_seconds).sum();
    let avg_session_seconds: i64 = if total_sessions > 0 {
        total_seconds / total_sessions
    } else {
        0
    };

    Ok(serde_json::json!({
        "totalSessions": total_sessions,
        "totalSeconds": total_seconds,
        "avgSessionSeconds": avg_session_seconds,
        "days": days,
        "byHour": by_hour,
    }))
}

/// Get daily rollups for a date range.
pub fn get_daily_rollups(
    pool: &DbPool,
    start_date: &str,
    end_date: &str,
) -> AppResult<Vec<DailyRollup>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT date, matches_played, wins, losses, goals_scored, goals_conceded, total_shots, total_saves, avg_duration_seconds, total_demos, total_assists, avg_score, kickoff_goals_scored, kickoff_goals_conceded
         FROM daily_rollups
         WHERE date >= ?1 AND date <= ?2
         ORDER BY date ASC"
    )?;

    let iter = stmt.query_map(params![start_date, end_date], |row| {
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
    })?;

    let mut rollups = Vec::new();
    for r in iter {
        rollups.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(rollups)
}

/// Compute daily rollups from matches with optional playlist/match_type filters.
/// Used when the pre-aggregated daily_rollups table cannot satisfy filter requirements.
#[allow(clippy::too_many_arguments)]
pub fn get_daily_rollups_filtered(
    pool: &DbPool,
    start_date: &str,
    end_date: &str,
    local_primary_ids: &[String],
    player_names: &[String],
    playlist: Option<&str>,
    match_type: Option<&str>,
    scope: Option<&str>,
) -> AppResult<Vec<DailyRollup>> {
    let conn = get_conn(pool)?;

    // Sargable UTC bounds covering the local-date window (same semantics as
    // `date(start_time,'localtime') BETWEEN start AND end`, index-friendly).
    let (day_start, day_end) = local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut sql = String::from(
        "SELECT id, start_time, score_blue, score_orange, winner, duration_seconds
         FROM matches
         WHERE start_time >= ?1 AND start_time < ?2
           AND status != 'cancelled'",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    args.push(Box::new(day_start));
    args.push(Box::new(day_end));

    if let Some(mt) = match_type {
        sql.push_str(" AND LOWER(match_type) = LOWER(?)");
        args.push(Box::new(mt.to_string()));
    } else {
        sql.push_str(" AND LOWER(COALESCE(match_type, '')) != 'training'");
    }
    if let Some(pl) = playlist {
        sql.push_str(" AND LOWER(playlist) = LOWER(?)");
        args.push(Box::new(pl.to_string()));
    }
    sql.push_str(" ORDER BY start_time ASC");

    let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(&*params_refs, |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, i32>(2)?,
            row.get::<_, i32>(3)?,
            row.get::<_, Option<i32>>(4)?,
            row.get::<_, i32>(5)?,
        ))
    })?;

    let mut rollups_by_date: HashMap<String, DailyRollup> = HashMap::new();
    let is_individual = scope == Some("me");

    let rows: Vec<(i64, String, i32, i32, Option<i32>, i32)> = rows
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Prefetch every match's local stats in one query instead of running two
    // queries per match (the old shape was O(matches) round-trips).
    let match_ids: Vec<i64> = rows.iter().map(|row| row.0).collect();
    let stats_by_match =
        get_local_match_stats_from_conn(&conn, &match_ids, local_primary_ids, player_names)?;

    for (match_id, start_time, score_blue, score_orange, winner, duration_seconds) in rows {
        let Some(stats) = stats_by_match.get(&match_id) else {
            continue;
        };
        let Some(my_team) = stats.local_team_num else {
            continue;
        };

        let date = local_date_string(&start_time);

        let rollup = rollups_by_date.entry(date.clone()).or_insert(DailyRollup {
            date,
            matches_played: 0,
            wins: 0,
            losses: 0,
            goals_scored: 0,
            goals_conceded: 0,
            total_shots: 0,
            total_saves: 0,
            avg_duration_seconds: 0,
            total_demos: 0,
            total_assists: 0,
            avg_score: 0,
            kickoff_goals_scored: 0,
            kickoff_goals_conceded: 0,
        });

        let prev_count = rollup.matches_played;
        rollup.matches_played += 1;
        rollup.wins += if winner == Some(my_team) { 1 } else { 0 };
        rollup.losses += if winner.is_some() && winner != Some(my_team) {
            1
        } else {
            0
        };

        if is_individual {
            let their_goals = if my_team == 0 {
                score_orange
            } else {
                score_blue
            };

            rollup.goals_scored += stats.goals;
            rollup.goals_conceded += their_goals;
            rollup.total_shots += stats.shots;
            rollup.total_saves += stats.saves;
            rollup.total_demos += stats.demos;
            rollup.total_assists += stats.assists;
            rollup.kickoff_goals_scored += stats.kickoff_goals;
            rollup.kickoff_goals_conceded += stats.opponent_kickoff_goals;
            rollup.avg_duration_seconds = ((rollup.avg_duration_seconds * prev_count)
                + duration_seconds)
                / rollup.matches_played;
            rollup.avg_score =
                ((rollup.avg_score * prev_count) + stats.score) / rollup.matches_played;
        } else {
            // Team goals come from the scoreboard, the same source the session
            // list and match detail use. Summing player rows diverges whenever
            // the roster snapshot is incomplete (late connect, player left) or
            // an own goal credits a player while moving the opposite score.
            let team_scored = if my_team == 0 {
                score_blue
            } else {
                score_orange
            };
            let team_conceded = if my_team == 0 {
                score_orange
            } else {
                score_blue
            };

            rollup.goals_scored += team_scored;
            rollup.goals_conceded += team_conceded;
            rollup.total_shots += stats.team_shots;
            rollup.total_saves += stats.team_saves;
            rollup.total_demos += stats.team_demos;
            rollup.total_assists += stats.team_assists;
            rollup.kickoff_goals_scored += stats.team_kickoff_goals;
            rollup.kickoff_goals_conceded += stats.opponent_kickoff_goals;
            rollup.avg_duration_seconds = ((rollup.avg_duration_seconds * prev_count)
                + duration_seconds)
                / rollup.matches_played;
            rollup.avg_score =
                ((rollup.avg_score * prev_count) + stats.team_score) / rollup.matches_played;
        }
    }

    let mut rollups: Vec<DailyRollup> = rollups_by_date.into_values().collect();
    rollups.sort_by(|a, b| a.date.cmp(&b.date));
    Ok(rollups)
}

pub fn rebuild_daily_rollups_for_identity(
    pool: &DbPool,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    let rollups = match_rollups_conn(&conn, i64::MIN..=i64::MAX, local_primary_ids, player_names)?;

    // DELETE + inserts must land together: a crash used to leave rollups empty.
    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    tx.execute("DELETE FROM daily_rollups", [])
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    for rollup in rollups {
        upsert_daily_rollup_conn(&tx, &rollup)
            .map_err(|e| AppError::StorageError(e.to_string()))?;
    }
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

/// Adds a match that was not counted yet to the totals of its day.
pub(super) fn add_match_to_daily_rollups_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<()> {
    for rollup in match_rollups_conn(conn, match_id..=match_id, local_primary_ids, player_names)? {
        upsert_daily_rollup_conn(conn, &rollup)
            .map_err(|e| AppError::StorageError(e.to_string()))?;
    }
    Ok(())
}

/// What each match of a range of ids adds to the totals of its day.
fn match_rollups_conn(
    conn: &rusqlite::Connection,
    ids: std::ops::RangeInclusive<i64>,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<Vec<DailyRollup>> {
    let rows: Vec<(i64, String, i32, i32, Option<i32>, i32)> = {
        let mut stmt = conn.prepare(
            "SELECT id, start_time, score_blue, score_orange, winner, duration_seconds
             FROM matches
             WHERE id BETWEEN ?1 AND ?2
               AND LOWER(COALESCE(match_type, '')) != 'training'
               AND status != 'cancelled'
             ORDER BY start_time ASC",
        )?;

        let iter = stmt.query_map(params![ids.start(), ids.end()], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i32>(2)?,
                row.get::<_, i32>(3)?,
                row.get::<_, Option<i32>>(4)?,
                row.get::<_, i32>(5)?,
            ))
        })?;

        iter.collect::<Result<Vec<_>, _>>()
            .map_err(|e| AppError::StorageError(e.to_string()))?
    };

    // One bulk stats query instead of two per match (settings saves and match
    // deletions rebuild the whole table, so this ran thousands of queries).
    let match_ids: Vec<i64> = rows.iter().map(|row| row.0).collect();
    let stats_by_match =
        get_local_match_stats_from_conn(conn, &match_ids, local_primary_ids, player_names)?;

    let mut rollups = Vec::with_capacity(rows.len());
    for (match_id, start_time, score_blue, score_orange, winner, duration_seconds) in rows {
        let Some(stats) = stats_by_match.get(&match_id) else {
            continue;
        };
        let Some(my_team) = stats.local_team_num else {
            continue;
        };

        // Scoreboard is the team-goal source of truth (see
        // get_daily_rollups_filtered): full `matches` rows always carry both
        // scores, while player sums can miss goals or include own goals.
        let team_scored = if my_team == 0 {
            score_blue
        } else {
            score_orange
        };
        let team_conceded = if my_team == 0 {
            score_orange
        } else {
            score_blue
        };

        rollups.push(DailyRollup {
            date: local_date_string(&start_time),
            matches_played: 1,
            wins: if winner == Some(my_team) { 1 } else { 0 },
            losses: if winner.is_some() && winner != Some(my_team) {
                1
            } else {
                0
            },
            goals_scored: team_scored,
            goals_conceded: team_conceded,
            total_shots: stats.team_shots,
            total_saves: stats.team_saves,
            avg_duration_seconds: duration_seconds,
            total_demos: stats.team_demos,
            total_assists: stats.team_assists,
            avg_score: stats.team_score,
            kickoff_goals_scored: stats.team_kickoff_goals,
            kickoff_goals_conceded: stats.opponent_kickoff_goals,
        });
    }
    Ok(rollups)
}
