//! Match queries, edits, moods and deletion.

use super::*;

pub(super) fn map_match_row(row: &rusqlite::Row) -> rusqlite::Result<Match> {
    Ok(Match {
        id: row.get(0)?,
        guid: row.get(1)?,
        start_time: row
            .get::<_, String>(2)?
            .parse::<DateTime<Utc>>()
            .unwrap_or_else(|_| Utc::now()),
        end_time: row
            .get::<_, Option<String>>(3)?
            .and_then(|s| s.parse::<DateTime<Utc>>().ok()),
        arena: row.get(4)?,
        score_blue: row.get(5)?,
        score_orange: row.get(6)?,
        winner: row.get(7)?,
        is_online: row.get::<_, i32>(8)? != 0,
        is_overtime: row.get::<_, i32>(9)? != 0,
        duration_seconds: row.get(10)?,
        match_type: row.get(11)?,
        playlist: row.get(12)?,
        // `mood` (v22) may be missing on very old snapshots; fall back to None.
        mood: row.get::<_, Option<String>>(13).unwrap_or(None),
        notes: row.get::<_, Option<String>>(14).unwrap_or(None),
        tags: row
            .get::<_, Option<String>>(15)
            .unwrap_or(None)
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default(),
        // `status` (v31) may be missing on very old snapshots; treat those
        // rows as completed matches.
        status: row
            .get::<_, Option<String>>(16)
            .unwrap_or(None)
            .unwrap_or_else(|| crate::core::models::MATCH_STATUS_COMPLETED.to_string()),
    })
}

/// Query matches with optional filters.
pub fn get_matches(pool: &DbPool, filters: MatchQuery<'_>) -> AppResult<Vec<Match>> {
    let conn = get_conn(pool)?;
    let mut matches = Vec::new();

    let mut sql = String::from(
        "SELECT id, guid, start_time, end_time, arena, score_blue, score_orange, winner, is_online, is_overtime, duration_seconds, match_type, playlist, mood, notes, tags_json, status FROM matches WHERE 1=1"
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(arena) = filters.arena {
        sql.push_str(" AND arena = ?");
        args.push(Box::new(arena.to_string()));
    }

    if let Some(mt) = filters.match_type {
        sql.push_str(" AND LOWER(match_type) = LOWER(?)");
        args.push(Box::new(mt.to_string()));
    }

    if let Some(playlist) = filters.playlist {
        sql.push_str(" AND LOWER(playlist) = LOWER(?)");
        args.push(Box::new(playlist.to_string()));
    }

    if let Some(result) = filters.result {
        if result == "win" || result == "loss" {
            // Resolve the local player's team per match in SQL so the filter
            // applies before LIMIT/OFFSET. Mirrors get_local_team_num_from_conn:
            // the platform ids win (ranked canonical-first so two linked ids
            // in one match resolve deterministically), then the configured
            // player names.
            let mut ors: Vec<String> = Vec::new();
            for primary_id in filters.local_primary_ids {
                ors.push("p.primary_id = ?".to_string());
                args.push(Box::new(primary_id.clone()));
            }
            for name in filters.local_player_names {
                ors.push("LOWER(TRIM(p.name)) = ?".to_string());
                args.push(Box::new(normalize_player_name(name)));
            }

            if ors.is_empty() {
                // Without a local identity there is no way to tell who won.
                sql.push_str(" AND 0 = 1");
            } else {
                let team_expr = format!(
                    "(SELECT mp.team_num FROM match_players mp JOIN players p ON p.id = mp.player_id \
                     WHERE mp.match_id = matches.id AND ({}){} LIMIT 1)",
                    ors.join(" OR "),
                    identity_rank_order_by("p.primary_id", filters.local_primary_ids.len()),
                );
                // The ORDER BY params land textually after the OR params in
                // the subquery, so they bind next.
                for primary_id in filters.local_primary_ids {
                    args.push(Box::new(primary_id.clone()));
                }
                if result == "win" {
                    sql.push_str(&format!(" AND winner IS NOT NULL AND winner = {team_expr}"));
                } else {
                    sql.push_str(&format!(
                        " AND winner IS NOT NULL AND winner != {team_expr}"
                    ));
                }
            }
        } else if result == "draw" || result == "cancelled" {
            sql.push_str(" AND status = ?");
            args.push(Box::new(result.to_string()));
        }
    }

    // Date bounds are local calendar days, the same convention the analytics
    // `date(start_time,'localtime')` filters use. Converting the local
    // midnights to UTC instants keeps the predicate sargable on
    // idx_matches_start_time and — unlike the old `start_time <= 'YYYY-MM-DD'`
    // compare — actually includes matches played on the picked end day.
    if filters.date_from.is_some() || filters.date_to.is_some() {
        let (lower, upper) = local_day_range_utc_bounds(filters.date_from, filters.date_to);
        sql.push_str(" AND start_time >= ? AND start_time < ?");
        args.push(Box::new(lower));
        args.push(Box::new(upper));
    }

    if let Some(search) = filters.search {
        // Players' names plus the free-form match notes written by the user.
        sql.push_str(
            " AND (id IN (SELECT match_id FROM match_players mp JOIN players p ON mp.player_id = p.id WHERE p.name LIKE ? ESCAPE '\\')
               OR LOWER(COALESCE(notes, '')) LIKE LOWER(?) ESCAPE '\\')",
        );
        let pattern = format!("%{}%", escape_like(search));
        args.push(Box::new(pattern.clone()));
        args.push(Box::new(pattern));
    }

    sql.push_str(" ORDER BY start_time DESC LIMIT ? OFFSET ?");
    args.push(Box::new(filters.limit));
    args.push(Box::new(filters.offset));

    let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let iter = stmt.query_map(&*params_refs, map_match_row)?;
    for m in iter {
        matches.push(m.map_err(|e| AppError::StorageError(e.to_string()))?);
    }

    Ok(matches)
}

/// Get full match detail including players.
pub fn get_match_detail(pool: &DbPool, match_id: i64) -> AppResult<(Match, Vec<Player>)> {
    let conn = get_conn(pool)?;

    let m: Match = conn.query_row(
        "SELECT id, guid, start_time, end_time, arena, score_blue, score_orange, winner, is_online, is_overtime, duration_seconds, match_type, playlist, mood, notes, tags_json, status FROM matches WHERE id = ?1",
        params![match_id],
        |row| {
            Ok(Match {
                id: row.get(0)?,
                guid: row.get(1)?,
                start_time: row.get::<_, String>(2)?.parse::<DateTime<Utc>>().unwrap_or_else(|_| Utc::now()),
                end_time: row.get::<_, Option<String>>(3)?.and_then(|s| s.parse::<DateTime<Utc>>().ok()),
                arena: row.get(4)?,
                score_blue: row.get(5)?,
                score_orange: row.get(6)?,
                winner: row.get(7)?,
                is_online: row.get::<_, i32>(8)? != 0,
                is_overtime: row.get::<_, i32>(9)? != 0,
                duration_seconds: row.get(10)?,
                match_type: row.get(11)?,
                playlist: row.get(12)?,
                mood: row.get::<_, Option<String>>(13).unwrap_or(None),
                notes: row.get::<_, Option<String>>(14).unwrap_or(None),
                tags: row
                    .get::<_, Option<String>>(15)
                    .unwrap_or(None)
                    .and_then(|raw| serde_json::from_str(&raw).ok())
                    .unwrap_or_default(),
                status: row
                    .get::<_, Option<String>>(16)
                    .unwrap_or(None)
                    .unwrap_or_else(|| crate::core::models::MATCH_STATUS_COMPLETED.to_string()),
            })
        },
    ).map_err(|e| AppError::StorageError(e.to_string()))?;

    let mut stmt = conn.prepare(
        "SELECT p.id, p.primary_id, p.name, mp.team_num, mp.score, mp.goals, mp.shots, mp.assists, mp.saves, mp.touches, mp.car_touches, mp.demos, mp.speed, mp.boost, mp.mmr, mp.head_to_head_json, mp.kickoff_goals, mp.car, mp.telemetry_json, mp.hits_json
         FROM match_players mp
         JOIN players p ON mp.player_id = p.id
         WHERE mp.match_id = ?1"
    )?;

    let player_iter = stmt.query_map(params![match_id], |row| {
        let h2h_json: Option<String> = row.get(15)?;
        let h2h = h2h_json.and_then(|s| serde_json::from_str::<HeadToHeadRecord>(&s).ok());
        let telemetry: Option<String> = row.get(18)?;
        let hits: Option<String> = row.get(19)?;
        Ok(Player {
            id: row.get(0)?,
            primary_id: row.get(1)?,
            name: row.get(2)?,
            team_num: row.get(3)?,
            stats: crate::core::models::PlayerStats {
                score: row.get(4)?,
                goals: row.get(5)?,
                shots: row.get(6)?,
                assists: row.get(7)?,
                saves: row.get(8)?,
                touches: row.get(9)?,
                car_touches: row.get(10)?,
                demos: row.get(11)?,
                speed: row.get(12)?,
                boost: row.get(13)?,
                mmr: row.get(14)?,
                kickoff_goals: row.get(16)?,
                head_to_head: h2h,
                car: row.get(17)?,
                telemetry: telemetry.and_then(|json| serde_json::from_str(&json).ok()),
                hits: hits
                    .and_then(|json| serde_json::from_str(&json).ok())
                    .unwrap_or_default(),
            },
        })
    })?;

    let mut players = Vec::new();
    for p in player_iter {
        players.push(p.map_err(|e| AppError::StorageError(e.to_string()))?);
    }

    Ok((m, players))
}

pub fn get_match_events(pool: &DbPool, match_id: i64) -> AppResult<Vec<MatchEvent>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT id, match_id, event_type, event_data, occurred_at
         FROM match_events
         WHERE match_id = ?1
         ORDER BY occurred_at ASC, id ASC",
    )?;

    let iter = stmt.query_map(params![match_id], |row| {
        Ok(MatchEvent {
            id: row.get(0)?,
            match_id: row.get(1)?,
            event_type: row.get(2)?,
            event_data: row.get(3)?,
            occurred_at: row
                .get::<_, String>(4)?
                .parse::<DateTime<Utc>>()
                .unwrap_or_else(|_| Utc::now()),
        })
    })?;

    let mut events = Vec::new();
    for event in iter {
        events.push(event.map_err(|e| AppError::StorageError(e.to_string()))?);
    }

    Ok(events)
}

pub fn get_local_team_num(
    pool: &DbPool,
    match_id: i64,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<Option<i32>> {
    if local_primary_ids.is_empty() && player_names.is_empty() {
        return Ok(None);
    }

    let conn = get_conn(pool)?;
    get_local_team_num_from_conn(&conn, match_id, local_primary_ids, player_names)
}

pub fn get_local_match_stats(
    pool: &DbPool,
    match_ids: &[i64],
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<HashMap<i64, LocalMatchStats>> {
    if match_ids.is_empty() || (local_primary_ids.is_empty() && player_names.is_empty()) {
        return Ok(HashMap::new());
    }

    let conn = get_conn(pool)?;
    get_local_match_stats_from_conn(&conn, match_ids, local_primary_ids, player_names)
}

/// Update match metadata (match_type and playlist).
pub fn update_match(
    pool: &DbPool,
    match_id: i64,
    match_type: Option<&str>,
    playlist: Option<&str>,
    notes: Option<&str>,
    tags_json: Option<&str>,
) -> AppResult<()> {
    let conn = get_conn(pool)?;
    conn.execute(
        "UPDATE matches
         SET match_type = ?1,
             playlist = ?2,
             notes = COALESCE(?3, notes),
             tags_json = COALESCE(?4, tags_json)
         WHERE id = ?5",
        params![match_type, playlist, notes, tags_json, match_id],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    enqueue_match_upsert_conn(&conn, match_id)?;
    Ok(())
}

/// Post-match MMR enrichment: fills `mmr` for players of a persisted match.
///
/// Never overwrites a value that is already there (only `NULL` rows are
/// touched) and enqueues a sync upsert for every row it changes so the cloud
/// receives the enriched values too. Returns how many rows were filled.
pub fn update_match_players_mmr(
    pool: &DbPool,
    match_id: i64,
    mmr_by_primary_id: &HashMap<String, Option<i32>>,
) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let guid: Option<String> = conn
        .query_row(
            "SELECT guid FROM matches WHERE id = ?1",
            params![match_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let Some(guid) = guid else {
        return Ok(0);
    };

    let tx = conn
        .unchecked_transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let mut updated = 0usize;
    for (primary_id, mmr) in mmr_by_primary_id {
        let Some(mmr) = mmr else { continue };
        let changed = tx
            .execute(
                "UPDATE match_players
                 SET mmr = ?1
                 WHERE match_id = ?2
                   AND mmr IS NULL
                   AND player_id = (SELECT id FROM players WHERE primary_id = ?3)",
                params![mmr, match_id, primary_id],
            )
            .map_err(|e| AppError::StorageError(e.to_string()))?;
        if changed > 0 {
            sync::enqueue_upsert_conn(
                &tx,
                "match_player",
                &format!("{guid}:{primary_id}"),
                serde_json::json!({ "mmr": mmr }),
            )?;
            updated += changed;
        }
    }
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(updated)
}

/// Valid post-match mood values, ordered from most positive to most negative.
pub const MATCH_MOODS: &[&str] = &["very_happy", "happy", "neutral", "angry", "very_angry"];

/// Validate a mood value coming from the UI. `None`/empty clears the rating.
pub fn normalize_mood(mood: Option<&str>) -> AppResult<Option<String>> {
    match mood {
        None => Ok(None),
        Some(raw) => {
            let value = raw.trim().to_ascii_lowercase();
            if value.is_empty() {
                return Ok(None);
            }
            if MATCH_MOODS.contains(&value.as_str()) {
                Ok(Some(value))
            } else {
                Err(AppError::StorageError(format!("Unknown mood: {raw}")))
            }
        }
    }
}

/// Set (or clear) the self-reported mood of a match.
pub fn set_match_mood(pool: &DbPool, match_id: i64, mood: Option<&str>) -> AppResult<()> {
    let mood = normalize_mood(mood)?;
    let mut conn = get_conn(pool)?;
    let tx = conn
        .transaction()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let updated = tx
        .execute(
            "UPDATE matches SET mood = ?1 WHERE id = ?2",
            params![mood, match_id],
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    if updated == 0 {
        return Err(AppError::StorageError(format!(
            "Match {match_id} not found"
        )));
    }
    enqueue_match_upsert_conn(&tx, match_id)?;
    tx.commit()
        .map_err(|e| AppError::StorageError(e.to_string()))
}

/// Delete a match and all related data (cascade), then rebuild daily rollups.
pub fn delete_match(pool: &DbPool, match_id: i64) -> AppResult<()> {
    let conn = get_conn(pool)?;
    if let Some(guid) = match_guid_for_id_conn(&conn, match_id)? {
        sync::enqueue_delete_conn(
            &conn,
            "match",
            &guid,
            serde_json::json!({ "local_id": match_id, "guid": guid }),
        )?;
    }
    conn.execute("DELETE FROM matches WHERE id = ?1", params![match_id])
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let settings = crate::core::settings::get_settings(pool).unwrap_or_default();
    let names = identity_candidate_names(&settings);
    if let Err(e) = rebuild_daily_rollups_for_identity(pool, &settings.local_identity_ids(), &names)
    {
        tracing::warn!(error = %e, "Failed to rebuild daily rollups after match deletion");
    }
    Ok(())
}
