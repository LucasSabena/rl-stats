//! Resolving the local player's rows and team per match.

use super::*;

/// Keep one row per match when several linked identities appear in the same
/// match (Steam+Epic rows, or a mislinked id): the row of the identity that
/// ranks earliest in `identity_ids` (canonical first) wins. Input rows are
/// `(match_id, primary_id, payload)`; output preserves first-seen order.
pub(crate) fn dedup_local_rows<T>(rows: Vec<(i64, String, T)>, identity_ids: &[String]) -> Vec<T> {
    let rank = |pid: &str| {
        identity_ids
            .iter()
            .position(|id| id == pid)
            .unwrap_or(usize::MAX)
    };
    // match_id -> (best rank, index into out)
    let mut best: HashMap<i64, (usize, usize)> = HashMap::new();
    let mut out: Vec<Option<T>> = Vec::new();
    for (match_id, primary_id, payload) in rows {
        let r = rank(&primary_id);
        match best.get(&match_id) {
            Some(&(best_rank, index)) => {
                if r < best_rank {
                    best.insert(match_id, (r, index));
                    out[index] = Some(payload);
                }
            }
            None => {
                best.insert(match_id, (r, out.len()));
                out.push(Some(payload));
            }
        }
    }
    out.into_iter().flatten().collect()
}

/// `ORDER BY` fragment that ranks player rows by identity position —
/// canonical id first — for `LIMIT 1` "which row is the local player"
/// subqueries. The caller must bind one `?` per identity id, in order, right
/// after the params already pushed for the subquery.
pub(crate) fn identity_rank_order_by(column: &str, count: usize) -> String {
    let arms: String = (0..count).map(|i| format!(" WHEN ? THEN {i}")).collect();
    format!(" ORDER BY CASE {column}{arms} ELSE {count} END")
}

pub(super) fn get_local_team_num_from_conn(
    conn: &rusqlite::Connection,
    match_id: i64,
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<Option<i32>> {
    if !local_primary_ids.is_empty() {
        let id_placeholders = vec!["?"; local_primary_ids.len()].join(",");
        // Two linked ids can coexist in one match: rank them canonical-first
        // so the team resolution is deterministic instead of row-order luck.
        let sql = format!(
            "SELECT mp.team_num
             FROM match_players mp
             JOIN players p ON mp.player_id = p.id
             WHERE mp.match_id = ? AND p.primary_id IN ({id_placeholders})
             {}
             LIMIT 1",
            identity_rank_order_by("p.primary_id", local_primary_ids.len())
        );
        let mut id_args: Vec<Box<dyn rusqlite::ToSql>> =
            vec![Box::new(match_id) as Box<dyn rusqlite::ToSql>];
        for pid in local_primary_ids {
            id_args.push(Box::new(pid.clone()));
        }
        for pid in local_primary_ids {
            id_args.push(Box::new(pid.clone()));
        }
        let id_refs: Vec<&dyn rusqlite::ToSql> = id_args.iter().map(|a| a.as_ref()).collect();
        let team_num = conn
            .query_row(&sql, &*id_refs, |row| row.get(0))
            .optional()
            .map_err(|e| AppError::StorageError(e.to_string()))?;

        if team_num.is_some() {
            return Ok(team_num);
        }
    }

    for player_name in player_names {
        let team_num = conn
            .query_row(
                "SELECT mp.team_num
                 FROM match_players mp
                 JOIN players p ON mp.player_id = p.id
                 WHERE mp.match_id = ?1 AND LOWER(TRIM(p.name)) = LOWER(TRIM(?2))
                 LIMIT 1",
                params![match_id, player_name],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| AppError::StorageError(e.to_string()))?;

        if team_num.is_some() {
            return Ok(team_num);
        }
    }

    Ok(None)
}

pub(super) fn get_local_match_stats_from_conn(
    conn: &rusqlite::Connection,
    match_ids: &[i64],
    local_primary_ids: &[String],
    player_names: &[String],
) -> AppResult<HashMap<i64, LocalMatchStats>> {
    if match_ids.is_empty() || (local_primary_ids.is_empty() && player_names.is_empty()) {
        return Ok(HashMap::new());
    }

    // SQLite caps bound variables per statement (32k by default) and the
    // analytics/rollup paths pass the whole history here, so query in chunks.
    const MATCH_ID_CHUNK: usize = 500;

    let normalized_names: HashSet<String> = player_names
        .iter()
        .map(|name| normalize_player_name(name))
        .collect();

    let mut all_rows = Vec::new();
    for chunk in match_ids.chunks(MATCH_ID_CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT mp.match_id, mp.team_num, mp.shots, mp.saves, mp.assists, mp.demos, mp.goals, mp.score, p.primary_id, p.name, mp.kickoff_goals
             FROM match_players mp
             JOIN players p ON mp.player_id = p.id
             WHERE mp.match_id IN ({})",
            placeholders
        );

        let params_refs: Vec<&dyn rusqlite::ToSql> = chunk
            .iter()
            .map(|match_id| match_id as &dyn rusqlite::ToSql)
            .collect();

        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(&*params_refs, |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, i32>(1)?,
                row.get::<_, i32>(2)?,
                row.get::<_, i32>(3)?,
                row.get::<_, i32>(4)?,
                row.get::<_, i32>(5)?,
                row.get::<_, i32>(6)?,
                row.get::<_, i32>(7)?,
                row.get::<_, String>(8)?,
                row.get::<_, String>(9)?,
                row.get::<_, i32>(10)?,
            ))
        })?;

        for row in rows {
            all_rows.push(row.map_err(|e| AppError::StorageError(e.to_string()))?);
        }
    }

    // Resolve THE local player row per match. A match is one player, not a
    // set: several rows can satisfy the configured identity (a linked
    // Steam+Epic pair appearing together, or a stranger sharing the display
    // name), and blindly OR-ing them used to double-count stats or pick the
    // opponent's team. Resolution order is deterministic:
    //   1. any roster row whose primary_id matches a linked identity — the
    //      canonical id (earliest in `local_primary_ids`) wins ties;
    //   2. otherwise a name match only when exactly one roster row carries a
    //      configured name — two same-named players are ambiguous and skip
    //      the match instead of crediting a stranger.
    let id_rank: HashMap<&str, usize> = local_primary_ids
        .iter()
        .enumerate()
        .map(|(i, pid)| (pid.as_str(), i))
        .collect();
    let mut local_row: HashMap<i64, (usize, usize)> = HashMap::new();
    let mut name_candidates: HashMap<i64, Vec<usize>> = HashMap::new();

    for (idx, (match_id, _, _, _, _, _, _, _, primary_id, name, _)) in all_rows.iter().enumerate() {
        if let Some(&rank) = id_rank.get(primary_id.as_str()) {
            let replace = local_row
                .get(match_id)
                .map(|(_, best_rank)| rank < *best_rank)
                .unwrap_or(true);
            if replace {
                local_row.insert(*match_id, (idx, rank));
            }
        }
        if normalized_names.contains(&normalize_player_name(name)) {
            name_candidates.entry(*match_id).or_default().push(idx);
        }
    }
    for (match_id, candidates) in &name_candidates {
        if candidates.len() == 1 && !local_row.contains_key(match_id) {
            local_row.insert(*match_id, (candidates[0], usize::MAX));
        }
    }

    let mut stats_by_match: HashMap<i64, LocalMatchStats> = HashMap::new();
    for (match_id, (idx, _)) in &local_row {
        let entry = stats_by_match.entry(*match_id).or_default();
        entry.local_team_num = Some(all_rows[*idx].1);
    }

    // Second pass: aggregate stats. Personal fields come only from the
    // resolved local row; team/opponent fields span the whole roster.
    for (
        idx,
        (match_id, team_num, shots, saves, assists, demos, goals, score, _, _, kickoff_goals),
    ) in all_rows.iter().enumerate()
    {
        if let Some(entry) = stats_by_match.get_mut(match_id) {
            if local_row.get(match_id).map(|(i, _)| *i) == Some(idx) {
                entry.shots += shots;
                entry.saves += saves;
                entry.assists += assists;
                entry.demos += demos;
                entry.goals += goals;
                entry.score += score;
                entry.kickoff_goals += kickoff_goals;
            }

            if Some(*team_num) == entry.local_team_num {
                entry.team_shots += shots;
                entry.team_saves += saves;
                entry.team_assists += assists;
                entry.team_demos += demos;
                entry.team_goals += goals;
                entry.team_score += score;
                entry.team_kickoff_goals += kickoff_goals;
            } else {
                entry.opponent_kickoff_goals += kickoff_goals;
                entry.opponent_goals += goals;
            }
        }
    }

    Ok(stats_by_match)
}
