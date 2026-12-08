//! Grouping matches into play sessions.

use super::*;

// ─── Session grouping ───────────────────────────────────────────────────────

/// A group of consecutive matches played within a time gap threshold.
#[derive(Clone, Debug, Serialize)]
pub struct MatchSession {
    /// 1-based sequential session number (most recent = 1).
    pub id: i32,
    /// ISO 8601 start time of the session (first match start_time).
    pub start_time: String,
    /// ISO 8601 end time of the session (last match end_time or start_time).
    pub end_time: String,
    /// Total duration from first match start to last match end, in seconds.
    pub duration_seconds: i32,
    /// Number of matches in this session.
    pub match_count: i32,
    /// Wins in this session.
    pub wins: i32,
    /// Losses in this session.
    pub losses: i32,
    /// Matches where local team could not be determined (wins+losses+unknown = match_count).
    pub unknown: i32,
    /// Goals scored by local player in this session.
    pub goals_scored: i32,
    /// Goals conceded by local player in this session.
    pub goals_conceded: i32,
    /// Total shots across all matches in this session.
    pub total_shots: i32,
    /// Total saves across all matches in this session.
    pub total_saves: i32,
    /// Total assists across all matches in this session.
    pub total_assists: i32,
    /// Total demos across all matches in this session.
    pub total_demos: i32,
    /// Kickoff goals scored in this session.
    pub kickoff_goals_scored: i32,
    /// Kickoff goals conceded in this session.
    pub kickoff_goals_conceded: i32,
}

/// Groups matches into play sessions separated by at most `gap_minutes`.
///
/// A session is defined as a sequence of matches where the gap between
/// consecutive matches (previous match end_time to next match start_time)
/// does not exceed `gap_minutes`. Matches are ordered by start_time
/// descending so session #1 is the most recent.
pub fn get_match_sessions(
    pool: &DbPool,
    gap_minutes: u32,
    playlist: Option<&str>,
    match_type: Option<&str>,
    scope: Option<&str>,
) -> AppResult<Vec<MatchSession>> {
    let conn = get_conn(pool)?;

    let mut sql = String::from(
        "SELECT id, guid, start_time, end_time, arena, score_blue, score_orange, winner,
                is_online, is_overtime, duration_seconds, match_type, playlist, mood, notes, tags_json, status
         FROM matches
         WHERE 1=1",
    );
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    // Cancelled/abandoned matches never produced a result: they are kept in
    // history but must not anchor or join a play-session grouping.
    sql.push_str(" AND status != 'cancelled'");

    if let Some(mt) = match_type {
        sql.push_str(" AND LOWER(match_type) = LOWER(?)");
        args.push(Box::new(mt.to_string()));
    } else {
        // Match analytics never include training stints unless explicitly
        // requested: solo sessions are not part of win/loss or per-match stats.
        sql.push_str(" AND LOWER(COALESCE(match_type, '')) != 'training'");
    }

    if let Some(pl) = playlist {
        sql.push_str(" AND LOWER(playlist) = LOWER(?)");
        args.push(Box::new(pl.to_string()));
    }

    sql.push_str(" ORDER BY start_time DESC");

    let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;

    let matches: Vec<Match> = stmt
        .query_map(&*params_refs, map_match_row)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    if matches.is_empty() {
        return Ok(Vec::new());
    }

    let gap = chrono::Duration::minutes(gap_minutes as i64);
    let mut sessions: Vec<Vec<&Match>> = Vec::new();
    let mut current_group: Vec<&Match> = Vec::new();

    // Matches are ordered by start_time DESC (most recent first).
    // We iterate and group: if the previous match in the group started
    // within `gap` of this match's end, they belong to the same session.
    for m in &matches {
        if let Some(last) = current_group.last() {
            // last.end_time is the previous match (more recent), m is the current (older).
            // Check if m ended close enough to last's start.
            let prev_end = last.end_time.unwrap_or(last.start_time);
            let gap_duration = prev_end - m.start_time;
            if gap_duration <= gap {
                current_group.push(m);
            } else {
                sessions.push(std::mem::take(&mut current_group));
                current_group.push(m);
            }
        } else {
            current_group.push(m);
        }
    }
    if !current_group.is_empty() {
        sessions.push(current_group);
    }

    // Build session summaries.
    let settings = crate::core::settings::get_settings(pool).unwrap_or_default();
    let player_names = identity_candidate_names(&settings);
    let local_stats_by_match = get_local_match_stats_from_conn(
        &conn,
        &matches.iter().map(|m| m.id).collect::<Vec<_>>(),
        &settings.local_identity_ids(),
        &player_names,
    )?;
    let is_individual = scope == Some("me");
    let mut result = Vec::with_capacity(sessions.len());
    for (idx, group) in sessions.iter().enumerate() {
        let first = group.last().unwrap(); // oldest match in group
        let last = group.first().unwrap(); // newest match in group
        let start_time = first.start_time;
        let end_time = last.end_time.unwrap_or(last.start_time);
        let duration_seconds = (end_time - start_time).num_seconds().max(0) as i32;

        let match_count = group.len() as i32;
        let mut wins = 0i32;
        let mut losses = 0i32;
        let mut unknown = 0i32;
        let mut goals_scored = 0i32;
        let mut goals_conceded = 0i32;
        let mut total_shots = 0i32;
        let mut total_saves = 0i32;
        let mut total_assists = 0i32;
        let mut total_demos = 0i32;
        let mut kickoff_goals_scored = 0i32;
        let mut kickoff_goals_conceded = 0i32;

        for m in group.iter() {
            let local_stats = local_stats_by_match.get(&m.id);
            let local_team = local_stats.and_then(|stats| stats.local_team_num);

            if let Some(lt) = local_team {
                // A NULL winner (training stint or an unrecorded draw) is not
                // a loss.
                match m.winner {
                    Some(winner) if winner == lt => wins += 1,
                    Some(_) => losses += 1,
                    None => unknown += 1,
                }

                if is_individual {
                    goals_scored += local_stats.map(|s| s.goals).unwrap_or(0);
                    goals_conceded += if lt == 0 {
                        m.score_orange
                    } else {
                        m.score_blue
                    };
                    kickoff_goals_scored += local_stats.map(|s| s.kickoff_goals).unwrap_or(0);
                    kickoff_goals_conceded +=
                        local_stats.map(|s| s.opponent_kickoff_goals).unwrap_or(0);
                } else {
                    goals_scored += if lt == 0 {
                        m.score_blue
                    } else {
                        m.score_orange
                    };
                    goals_conceded += if lt == 0 {
                        m.score_orange
                    } else {
                        m.score_blue
                    };
                    kickoff_goals_scored += local_stats.map(|s| s.team_kickoff_goals).unwrap_or(0);
                    kickoff_goals_conceded +=
                        local_stats.map(|s| s.opponent_kickoff_goals).unwrap_or(0);
                }
            } else {
                unknown += 1;
            }

            if let Some(local_stats) = local_stats {
                if is_individual {
                    total_shots += local_stats.shots;
                    total_saves += local_stats.saves;
                    total_assists += local_stats.assists;
                    total_demos += local_stats.demos;
                } else {
                    total_shots += local_stats.team_shots;
                    total_saves += local_stats.team_saves;
                    total_assists += local_stats.team_assists;
                    total_demos += local_stats.team_demos;
                }
            }
        }

        result.push(MatchSession {
            id: (idx + 1) as i32,
            start_time: start_time.to_rfc3339(),
            end_time: end_time.to_rfc3339(),
            duration_seconds,
            match_count,
            wins,
            losses,
            unknown,
            goals_scored,
            goals_conceded,
            total_shots,
            total_saves,
            total_assists,
            total_demos,
            kickoff_goals_scored,
            kickoff_goals_conceded,
        });
    }

    Ok(result)
}
