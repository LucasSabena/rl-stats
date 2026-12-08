//! Player directory and player detail.

use super::*;

// ─── Insights ──────────────────────────────────────────────────────────────

// ─── Player Directory ─────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
pub struct PlayerDirectoryEntry {
    pub player_id: i64,
    pub primary_id: String,
    pub name: String,
    pub total_matches: i32,
    pub matches_as_teammate: i32,
    pub matches_as_opponent: i32,
    pub first_seen: String,
    pub last_seen: String,
    pub wins_together: i32,
    pub losses_together: i32,
    pub wins_against: i32,
    pub losses_against: i32,
    pub avg_score_teammate: f64,
    pub avg_goals_teammate: f64,
    pub avg_assists_teammate: f64,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayerDetailRecord {
    pub player_id: i64,
    pub primary_id: String,
    pub name: String,
    pub total_matches: i32,
    pub matches_as_teammate: i32,
    pub matches_as_opponent: i32,
    pub first_seen: String,
    pub last_seen: String,
    pub wins_together: i32,
    pub losses_together: i32,
    pub wins_against: i32,
    pub losses_against: i32,
    pub total_goals_together: i32,
    pub total_assists_together: i32,
    pub total_saves_together: i32,
    pub total_shots_together: i32,
    pub total_goals_against: i32,
    pub total_assists_against: i32,
    pub total_saves_against: i32,
    pub total_shots_against: i32,
    pub recent_matches: Vec<PlayerMatchEntry>,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayerMatchEntry {
    pub match_id: i64,
    pub match_guid: String,
    pub start_time: String,
    pub arena: Option<String>,
    pub playlist: Option<String>,
    pub relationship: String, // "teammate" or "opponent"
    pub goals: i32,
    pub assists: i32,
    pub saves: i32,
    pub shots: i32,
    pub score: i32,
    pub demos: i32,
}

#[derive(Clone, Debug, Serialize)]
pub struct PlayerTeammateEntry {
    pub player_id: i64,
    pub primary_id: String,
    pub name: String,
    pub total_matches: i32,
    pub wins: i32,
    pub losses: i32,
    pub win_rate: f64,
    pub avg_goals: f64,
    pub avg_assists: f64,
    pub avg_saves: f64,
    pub last_played: String,
}

/// Get the player directory — all players encountered, with aggregate stats
/// relative to the local player.
#[allow(clippy::too_many_arguments)]
pub fn get_player_directory(
    pool: &DbPool,
    local_primary_ids: &[String],
    player_names: &[String],
    search: Option<&str>,
    relationship: Option<&str>, // "teammate", "opponent", or None for all
    sort_by: Option<&str>,      // "matches", "recent", "wins_together", "wins_against"
    limit: i64,
    offset: i64,
) -> AppResult<Vec<PlayerDirectoryEntry>> {
    let conn = get_conn(pool)?;

    let local_ids = get_local_player_row_ids(&conn, local_primary_ids, player_names)?;
    if local_ids.is_empty() {
        return Ok(Vec::new());
    }

    let local_ph = vec!["?"; local_ids.len()].join(", ");
    let has_search = search.is_some();
    let search_filter = if has_search {
        "AND (LOWER(p.name) LIKE '%' || LOWER(?) || '%' ESCAPE '\\' OR LOWER(p.primary_id) LIKE '%' || LOWER(?) || '%' ESCAPE '\\')".to_string()
    } else {
        String::new()
    };

    let rel_join = if relationship == Some("opponent") {
        "AND mp_local.team_num != mp_other.team_num"
    } else if relationship == Some("teammate") {
        "AND mp_local.team_num = mp_other.team_num"
    } else {
        ""
    };

    let order = match sort_by.unwrap_or("matches") {
        "recent" => "last_seen DESC",
        "wins_together" => "wins_together DESC",
        "wins_against" => "wins_against DESC",
        _ => "total_matches DESC",
    };

    let sql = format!(
        r#"SELECT
            p.id,
            p.primary_id,
            p.name,
            COUNT(DISTINCT m.id) AS total_matches,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num THEN 1 ELSE 0 END) AS matches_as_teammate,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num THEN 1 ELSE 0 END) AS matches_as_opponent,
            MIN(m.start_time) AS first_seen,
            MAX(m.start_time) AS last_seen,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) AS wins_together,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) AS losses_together,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) AS wins_against,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) AS losses_against,
            COALESCE(AVG(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.score END), 0) AS avg_score_teammate,
            COALESCE(AVG(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.goals END), 0) AS avg_goals_teammate,
            COALESCE(AVG(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.assists END), 0) AS avg_assists_teammate
        FROM players p
        JOIN match_players mp_other ON p.id = mp_other.player_id
        JOIN matches m ON mp_other.match_id = m.id
        JOIN match_players mp_local ON m.id = mp_local.match_id AND mp_local.player_id != p.id
        WHERE mp_local.player_id IN ({local_ph})
          AND p.id NOT IN ({local_ph})
          AND LOWER(COALESCE(m.match_type, '')) != 'training'
          AND m.status != 'cancelled'
          {search_filter}
          {rel_join}
        GROUP BY p.id
        ORDER BY {order}
        LIMIT ? OFFSET ?"#,
        local_ph = local_ph,
        search_filter = search_filter,
        rel_join = rel_join,
        order = order,
    );

    let mut stmt = conn.prepare(&sql)?;

    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    for id in &local_ids {
        params.push(Box::new(*id));
    }
    for id in &local_ids {
        params.push(Box::new(*id));
    }
    if let Some(s) = search {
        let escaped = escape_like(s);
        params.push(Box::new(escaped.clone()));
        params.push(Box::new(escaped));
    }
    params.push(Box::new(limit));
    params.push(Box::new(offset));

    let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
    let iter = stmt.query_map(&*params_refs, |row| {
        Ok(PlayerDirectoryEntry {
            player_id: row.get(0)?,
            primary_id: row.get(1)?,
            name: row.get(2)?,
            total_matches: row.get(3)?,
            matches_as_teammate: row.get(4)?,
            matches_as_opponent: row.get(5)?,
            first_seen: row.get(6)?,
            last_seen: row.get(7)?,
            wins_together: row.get(8)?,
            losses_together: row.get(9)?,
            wins_against: row.get(10)?,
            losses_against: row.get(11)?,
            avg_score_teammate: row.get(12)?,
            avg_goals_teammate: row.get(13)?,
            avg_assists_teammate: row.get(14)?,
        })
    })?;

    let mut result = Vec::new();
    for entry in iter {
        result.push(entry.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}

/// Get detailed stats for a specific player, including recent matches against/with them.
pub fn get_player_detail(
    pool: &DbPool,
    target_player_id: i64,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<Option<PlayerDetailRecord>> {
    let conn = get_conn(pool)?;

    let local_ids = get_local_player_row_ids(&conn, local_primary_ids, player_names)?;
    if local_ids.is_empty() {
        return Ok(None);
    }

    let local_ph = vec!["?"; local_ids.len()].join(", ");
    let sql = format!(
        r#"SELECT
            p.id, p.primary_id, p.name,
            COUNT(DISTINCT m.id) AS total_matches,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num THEN 1 ELSE 0 END) AS matches_as_teammate,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num THEN 1 ELSE 0 END) AS matches_as_opponent,
            MIN(m.start_time) AS first_seen,
            MAX(m.start_time) AS last_seen,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) AS wins_together,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) AS losses_together,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) AS wins_against,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) AS losses_against,
            COALESCE(SUM(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.goals END), 0) AS total_goals_together,
            COALESCE(SUM(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.assists END), 0) AS total_assists_together,
            COALESCE(SUM(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.saves END), 0) AS total_saves_together,
            COALESCE(SUM(CASE WHEN mp_other.team_num = mp_local.team_num THEN mp_other.shots END), 0) AS total_shots_together,
            COALESCE(SUM(CASE WHEN mp_other.team_num != mp_local.team_num THEN mp_other.goals END), 0) AS total_goals_against,
            COALESCE(SUM(CASE WHEN mp_other.team_num != mp_local.team_num THEN mp_other.assists END), 0) AS total_assists_against,
            COALESCE(SUM(CASE WHEN mp_other.team_num != mp_local.team_num THEN mp_other.saves END), 0) AS total_saves_against,
            COALESCE(SUM(CASE WHEN mp_other.team_num != mp_local.team_num THEN mp_other.shots END), 0) AS total_shots_against
        FROM players p
        JOIN match_players mp_other ON p.id = mp_other.player_id
        JOIN matches m ON mp_other.match_id = m.id
        JOIN match_players mp_local ON m.id = mp_local.match_id AND mp_local.player_id != p.id
        WHERE p.id = ? AND mp_local.player_id IN ({local_ph})
          AND LOWER(COALESCE(m.match_type, '')) != 'training'
          AND m.status != 'cancelled'
        GROUP BY p.id"#,
        local_ph = local_ph,
    );

    let mut summary_args: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(target_player_id)];
    for id in &local_ids {
        summary_args.push(Box::new(*id));
    }
    let summary_refs: Vec<&dyn rusqlite::ToSql> = summary_args.iter().map(|a| a.as_ref()).collect();
    let summary = conn
        .query_row(&sql, &*summary_refs, |row| {
            Ok(PlayerDetailRecord {
                player_id: row.get(0)?,
                primary_id: row.get(1)?,
                name: row.get(2)?,
                total_matches: row.get(3)?,
                matches_as_teammate: row.get(4)?,
                matches_as_opponent: row.get(5)?,
                first_seen: row.get(6)?,
                last_seen: row.get(7)?,
                wins_together: row.get(8)?,
                losses_together: row.get(9)?,
                wins_against: row.get(10)?,
                losses_against: row.get(11)?,
                total_goals_together: row.get(12)?,
                total_assists_together: row.get(13)?,
                total_saves_together: row.get(14)?,
                total_shots_together: row.get(15)?,
                total_goals_against: row.get(16)?,
                total_assists_against: row.get(17)?,
                total_saves_against: row.get(18)?,
                total_shots_against: row.get(19)?,
                recent_matches: Vec::new(),
            })
        })
        .optional()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let Some(mut summary) = summary else {
        return Ok(None);
    };

    let recent_sql = format!(
        r#"SELECT
            m.id, m.guid, m.start_time, m.arena, m.playlist,
            CASE WHEN mp_other.team_num = mp_local.team_num THEN 'teammate' ELSE 'opponent' END AS relationship,
            mp_other.goals, mp_other.assists, mp_other.saves, mp_other.shots, mp_other.score, mp_other.demos
        FROM matches m
        JOIN match_players mp_other ON m.id = mp_other.match_id AND mp_other.player_id = ?
        JOIN match_players mp_local ON m.id = mp_local.match_id AND mp_local.player_id IN ({local_ph})
        WHERE LOWER(COALESCE(m.match_type, '')) != 'training'
          AND m.status != 'cancelled'
        ORDER BY m.start_time DESC
        LIMIT 50"#,
        local_ph = local_ph,
    );
    let mut stmt = conn.prepare(&recent_sql)?;

    let mut recent_args: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(target_player_id)];
    for id in &local_ids {
        recent_args.push(Box::new(*id));
    }
    let recent_refs: Vec<&dyn rusqlite::ToSql> = recent_args.iter().map(|a| a.as_ref()).collect();
    let iter = stmt.query_map(&*recent_refs, |row| {
        Ok(PlayerMatchEntry {
            match_id: row.get(0)?,
            match_guid: row.get(1)?,
            start_time: row.get(2)?,
            arena: row.get(3)?,
            playlist: row.get(4)?,
            relationship: row.get(5)?,
            goals: row.get(6)?,
            assists: row.get(7)?,
            saves: row.get(8)?,
            shots: row.get(9)?,
            score: row.get(10)?,
            demos: row.get(11)?,
        })
    })?;

    for entry in iter {
        summary
            .recent_matches
            .push(entry.map_err(|e| AppError::StorageError(e.to_string()))?);
    }

    Ok(Some(summary))
}

pub(super) fn get_player_id_by_primary_id(
    conn: &rusqlite::Connection,
    primary_id: &str,
) -> AppResult<Option<i64>> {
    conn.query_row(
        "SELECT id FROM players WHERE primary_id = ?1",
        params![primary_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| AppError::StorageError(e.to_string()))
}

pub(super) fn get_player_id_by_name(
    conn: &rusqlite::Connection,
    name: &str,
) -> AppResult<Option<i64>> {
    conn.query_row(
        "SELECT id FROM players WHERE LOWER(TRIM(name)) = LOWER(TRIM(?1)) LIMIT 1",
        params![name],
        |row| row.get(0),
    )
    .optional()
    .map_err(|e| AppError::StorageError(e.to_string()))
}

/// Resolves the local player's `players` row ids for every configured
/// platform id (canonical + linked). Falls back to the configured player
/// names when no platform id produced a row.
pub(super) fn get_local_player_row_ids(
    conn: &rusqlite::Connection,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<Vec<i64>> {
    let mut ids: Vec<i64> = Vec::new();
    for pid in local_primary_ids {
        if let Some(id) = get_player_id_by_primary_id(conn, pid)? {
            if !ids.contains(&id) {
                ids.push(id);
            }
        }
    }
    if ids.is_empty() {
        for name in player_names {
            if let Some(id) = get_player_id_by_name(conn, name)? {
                ids.push(id);
                break;
            }
        }
    }
    Ok(ids)
}
