//! Analytics summaries, insights and head-to-head.

use super::*;

/// Summary of individual player stats for a date range.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndividualAnalyticsSummary {
    pub total_matches: i32,
    pub wins: i32,
    pub losses: i32,
    pub total_goals: i32,
    pub total_conceded: i32,
    pub total_shots: i32,
    pub total_saves: i32,
    pub total_assists: i32,
    pub total_demos: i32,
    pub avg_score: f64,
    pub avg_duration: f64,
    pub avg_boost: f64,
    pub peak_speed: f64,
    pub total_kickoff_goals: i32,
    pub total_kickoff_conceded: i32,
}

/// Compute analytics summary for a set of player identities across a date
/// range. A single-element slice covers the classic one-account case; the
/// local player passes its canonical id plus every linked platform id so
/// matches played on another launcher still count as "me".
pub fn get_analytics_summary_for_identity(
    pool: &DbPool,
    identity_ids: &[String],
    start_date: &str,
    end_date: &str,
    playlist: Option<&str>,
    match_type: Option<&str>,
) -> AppResult<IndividualAnalyticsSummary> {
    let conn = get_conn(pool)?;

    if identity_ids.is_empty() {
        return Ok(IndividualAnalyticsSummary::default());
    }

    let id_placeholders = vec!["?"; identity_ids.len()].join(", ");
    let mut sql = format!(
        "SELECT m.id, p.primary_id, m.winner, mp.team_num, m.score_blue, m.score_orange, m.duration_seconds,
                mp.goals, mp.shots, mp.saves, mp.assists, mp.demos, mp.score, mp.speed,
                CASE WHEN mp.telemetry_json IS NOT NULL THEN mp.boost END,
                mp.kickoff_goals,
                (SELECT COALESCE(SUM(mp2.kickoff_goals), 0)
                 FROM match_players mp2
                 WHERE mp2.match_id = m.id AND mp2.team_num != mp.team_num)
         FROM matches m
         JOIN match_players mp ON m.id = mp.match_id
         JOIN players p ON mp.player_id = p.id
         WHERE p.primary_id IN ({id_placeholders})
           AND m.status != 'cancelled'
           AND m.start_time >= ?
           AND m.start_time < ?",
    );
    let (day_start, day_end) = local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    for pid in identity_ids {
        args.push(Box::new(pid.clone()));
    }
    args.push(Box::new(day_start));
    args.push(Box::new(day_end));

    if let Some(mt) = match_type {
        sql.push_str(" AND LOWER(m.match_type) = LOWER(?)");
        args.push(Box::new(mt.to_string()));
    } else {
        sql.push_str(" AND LOWER(COALESCE(m.match_type, '')) != 'training'");
    }
    if let Some(pl) = playlist {
        sql.push_str(" AND LOWER(m.playlist) = LOWER(?)");
        args.push(Box::new(pl.to_string()));
    }

    let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let raw = stmt.query_map(&*params_refs, |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            (
                row.get::<_, Option<i32>>(2)?,
                row.get::<_, i32>(3)?,
                row.get::<_, i32>(4)?,
                row.get::<_, i32>(5)?,
                row.get::<_, i32>(6)?,
                row.get::<_, i32>(7)?,
                row.get::<_, i32>(8)?,
                row.get::<_, i32>(9)?,
                row.get::<_, i32>(10)?,
                row.get::<_, i32>(11)?,
                row.get::<_, i32>(12)?,
                row.get::<_, f64>(13)?,
                row.get::<_, Option<i32>>(14)?,
                row.get::<_, i32>(15)?,
                row.get::<_, i32>(16)?,
            ),
        ))
    })?;
    type IndividualRow = (
        Option<i32>,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        f64,
        Option<i32>,
        i32,
        i32,
    );
    let raw: Vec<(i64, String, IndividualRow)> = raw
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    // Several linked identities in one match (Steam+Epic) count it once.
    let rows = dedup_local_rows(raw, identity_ids);

    let mut summary = IndividualAnalyticsSummary::default();
    let mut measured_matches = 0i32;

    for (
        winner,
        team_num,
        score_blue,
        score_orange,
        duration,
        goals,
        shots,
        saves,
        assists,
        demos,
        score,
        speed,
        boost,
        kickoff_goals,
        opponent_kickoff_goals,
    ) in rows
    {
        summary.total_matches += 1;
        if winner == Some(team_num) {
            summary.wins += 1;
        } else if winner.is_some() {
            summary.losses += 1;
        }

        summary.total_goals += goals;
        summary.total_conceded += if team_num == 0 {
            score_orange
        } else {
            score_blue
        };
        summary.total_shots += shots;
        summary.total_saves += saves;
        summary.total_assists += assists;
        summary.total_demos += demos;
        summary.total_kickoff_goals += kickoff_goals;
        summary.total_kickoff_conceded += opponent_kickoff_goals;
        summary.avg_score += score as f64;
        summary.avg_duration += duration as f64;
        if let Some(boost) = boost {
            summary.avg_boost += boost as f64;
            measured_matches += 1;
        }
        if speed > summary.peak_speed {
            summary.peak_speed = speed;
        }
    }

    if summary.total_matches > 0 {
        summary.avg_score /= summary.total_matches as f64;
        summary.avg_duration /= summary.total_matches as f64;
    }
    if measured_matches > 0 {
        summary.avg_boost /= measured_matches as f64;
    }

    Ok(summary)
}

/// Insights are always computed from the local player's own rows.
///
/// `scope` is accepted for call-site symmetry with the other analytics
/// functions but deliberately unused: the query already joins on
/// `local_primary_id`, so per-player figures are individual by construction,
/// and everything else here (playlist / hourly win rates, overtime, close and
/// blowout records) is a match outcome that is identical whichever scope the
/// UI is showing. Wiring it up would not change a single number.
pub fn get_insights(
    pool: &DbPool,
    identity_ids: &[String],
    start_date: &str,
    end_date: &str,
    playlist: Option<&str>,
    match_type: Option<&str>,
    _scope: Option<&str>,
) -> AppResult<serde_json::Value> {
    let conn = get_conn(pool)?;

    let id_placeholders = vec!["?"; identity_ids.len().max(1)].join(", ");
    let mut sql = format!(
        "SELECT m.id, p.primary_id, m.winner, mp.team_num, m.playlist, m.start_time,
                m.is_overtime, m.score_blue, m.score_orange,
                mp.score, mp.goals, mp.assists, mp.saves, mp.shots, mp.demos,
                m.arena
         FROM matches m
         JOIN match_players mp ON m.id = mp.match_id
         JOIN players p ON mp.player_id = p.id
         WHERE p.primary_id IN ({id_placeholders})
           AND m.status != 'cancelled'
           AND m.start_time >= ?
           AND m.start_time < ?",
    );
    let (day_start, day_end) = local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    for pid in identity_ids {
        args.push(Box::new(pid.clone()));
    }
    if identity_ids.is_empty() {
        // An unconfigured identity should match nothing, not error.
        args.push(Box::new(String::new()));
    }
    args.push(Box::new(day_start));
    args.push(Box::new(day_end));

    if let Some(mt) = match_type {
        sql.push_str(" AND LOWER(m.match_type) = LOWER(?)");
        args.push(Box::new(mt.to_string()));
        // Training stints have no winner; requiring one would empty the panel
        // when the user explicitly filters by training.
        if !mt.eq_ignore_ascii_case("training") {
            sql.push_str(" AND m.winner IS NOT NULL");
        }
    } else {
        // Insights are outcome-based: training stints must never contribute a
        // playlist/win-rate/overtime datapoint.
        sql.push_str(" AND m.winner IS NOT NULL");
        sql.push_str(" AND LOWER(COALESCE(m.match_type, '')) != 'training'");
    }

    if let Some(pl) = playlist {
        sql.push_str(" AND LOWER(m.playlist) = LOWER(?)");
        args.push(Box::new(pl.to_string()));
    }

    sql.push_str(" ORDER BY m.start_time ASC");

    let params_refs: Vec<&dyn rusqlite::ToSql> = args.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;

    type MatchPlayerRow = (
        i64,
        Option<i32>,
        i32,
        Option<String>,
        String,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        i32,
        Option<String>,
    );
    let raw: Vec<(i64, String, MatchPlayerRow)> = stmt
        .query_map(&*params_refs, |row| {
            Ok((
                row.get(0)?,
                row.get(1)?,
                (
                    row.get(0)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                    row.get(6)?,
                    row.get(7)?,
                    row.get(8)?,
                    row.get(9)?,
                    row.get(10)?,
                    row.get(11)?,
                    row.get(12)?,
                    row.get(13)?,
                    row.get(14)?,
                    row.get(15)?,
                ),
            ))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    // Two linked identities in the same match must not double-count it.
    let rows = dedup_local_rows(raw, identity_ids);

    if rows.is_empty() {
        return Ok(serde_json::json!({ "available": false, "totalMatches": 0 }));
    }

    // Load every GoalScored event for the relevant matches so comebacks and
    // collapses can be reconstructed from the running score.
    let match_ids: Vec<i64> = rows.iter().map(|row| row.0).collect();
    let goal_timelines = load_goal_timelines(&conn, &match_ids)?;

    let mut by_playlist: std::collections::HashMap<String, (i32, i32)> =
        std::collections::HashMap::new();
    let mut by_hour: std::collections::HashMap<u32, (i32, i32)> = std::collections::HashMap::new();
    let mut by_weekday: std::collections::HashMap<u32, (i32, i32)> =
        std::collections::HashMap::new();
    let mut heatmap: std::collections::HashMap<(u32, u32), (i32, i32)> =
        std::collections::HashMap::new();
    let mut by_arena: std::collections::HashMap<String, (i32, i32)> =
        std::collections::HashMap::new();
    let mut ot_games = 0i32;
    let mut ot_wins = 0i32;
    let mut close_games = 0i32;
    let mut close_wins = 0i32;
    let mut blowout_games = 0i32;
    let mut blowout_wins = 0i32;
    let mut comeback_wins = 0i32;
    let mut collapse_losses = 0i32;
    let mut total_team_goals = 0i32;
    let mut total_my_goals = 0i32;
    let mut total_my_assists = 0i32;
    let mut total_my_saves = 0i32;
    let mut total_my_shots = 0i32;
    let mut total_my_demos = 0i32;

    for row in &rows {
        let (
            match_id,
            winner,
            team,
            playlist,
            start_time,
            is_overtime,
            score_blue,
            score_orange,
            _score,
            goals,
            assists,
            saves,
            shots,
            demos,
            arena,
        ) = row;
        let playlist_key = playlist.clone().unwrap_or_else(|| "Desconocido".into());
        let entry = by_playlist.entry(playlist_key).or_insert((0, 0));
        entry.0 += 1;

        if let (Some(winner), team) = (winner, team) {
            let is_win = *winner == *team;
            if is_win {
                entry.1 += 1;
            }

            // All time buckets use the machine's local timezone: the stored
            // timestamps are UTC, so bucketing on the raw hour produced the
            // "random hours" best-hour bug.
            if let Some(hour) = local_hour(start_time) {
                let he = by_hour.entry(hour).or_insert((0, 0));
                he.0 += 1;
                if is_win {
                    he.1 += 1;
                }
                if let Some(weekday) = local_weekday(start_time) {
                    let we = by_weekday.entry(weekday).or_insert((0, 0));
                    we.0 += 1;
                    if is_win {
                        we.1 += 1;
                    }
                    let cell = heatmap.entry((weekday, hour)).or_insert((0, 0));
                    cell.0 += 1;
                    if is_win {
                        cell.1 += 1;
                    }
                }
            }

            let arena_key = arena.clone().unwrap_or_else(|| "Desconocida".into());
            let ae = by_arena.entry(arena_key).or_insert((0, 0));
            ae.0 += 1;
            if is_win {
                ae.1 += 1;
            }

            if *is_overtime != 0 {
                ot_games += 1;
                if is_win {
                    ot_wins += 1;
                }
            }

            let my_score = if *team == 0 {
                *score_blue
            } else {
                *score_orange
            };
            let their_score = if *team == 0 {
                *score_orange
            } else {
                *score_blue
            };
            let diff = my_score - their_score;
            if diff.abs() == 1 {
                close_games += 1;
                if is_win {
                    close_wins += 1;
                }
            }
            if diff.abs() >= 4 {
                blowout_games += 1;
                if is_win {
                    blowout_wins += 1;
                }
            }

            // Comeback / collapse: reconstruct the running score from the goal
            // timeline of the match, translated into *my* team's perspective.
            // A comeback is a win after trailing at some point; a collapse is
            // a loss after leading at some point.
            if let Some((blue_ahead, orange_ahead)) = goal_timelines.get(match_id) {
                let (ever_behind, ever_ahead) =
                    relative_timeline_flags(*blue_ahead, *orange_ahead, *team);
                if is_win && ever_behind {
                    comeback_wins += 1;
                }
                if !is_win && ever_ahead {
                    collapse_losses += 1;
                }
            }
        }

        total_team_goals += if *team == 0 {
            *score_blue
        } else {
            *score_orange
        };
        total_my_goals += goals;
        total_my_assists += assists;
        total_my_saves += saves;
        total_my_shots += shots;
        total_my_demos += demos;
    }

    let mut team_sql = format!(
        "SELECT COALESCE(SUM(mp.assists), 0), COALESCE(SUM(mp.saves), 0),
                COALESCE(SUM(mp.shots), 0), COALESCE(SUM(mp.demos), 0)
         FROM match_players mp
         JOIN matches m ON mp.match_id = m.id
         WHERE mp.match_id IN (
                 SELECT mp2.match_id FROM match_players mp2
                 JOIN players p2 ON p2.id = mp2.player_id
                 WHERE p2.primary_id IN ({id_placeholders})
             )
           AND mp.team_num = (
                 SELECT mp3.team_num FROM match_players mp3
                 JOIN players p3 ON p3.id = mp3.player_id
                 WHERE mp3.match_id = m.id AND p3.primary_id IN ({id_placeholders})
                 LIMIT 1
             )
           AND m.status != 'cancelled'
           AND m.start_time >= ?
           AND m.start_time < ?",
    );
    let (team_day_start, team_day_end) =
        local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut team_args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    for pid in identity_ids {
        team_args.push(Box::new(pid.clone()));
    }
    if identity_ids.is_empty() {
        team_args.push(Box::new(String::new()));
    }
    for pid in identity_ids {
        team_args.push(Box::new(pid.clone()));
    }
    if identity_ids.is_empty() {
        team_args.push(Box::new(String::new()));
    }
    team_args.push(Box::new(team_day_start));
    team_args.push(Box::new(team_day_end));

    if let Some(mt) = match_type {
        team_sql.push_str(" AND LOWER(m.match_type) = LOWER(?)");
        team_args.push(Box::new(mt.to_string()));
    } else {
        team_sql.push_str(" AND LOWER(COALESCE(m.match_type, '')) != 'training'");
    }

    if let Some(pl) = playlist {
        team_sql.push_str(" AND LOWER(m.playlist) = LOWER(?)");
        team_args.push(Box::new(pl.to_string()));
    }

    let team_params_refs: Vec<&dyn rusqlite::ToSql> =
        team_args.iter().map(|a| a.as_ref()).collect();
    let mut team_stmt = conn.prepare(&team_sql)?;
    let (total_team_assists, total_team_saves, total_team_shots, total_team_demos): (
        i32,
        i32,
        i32,
        i32,
    ) = team_stmt
        .query_row(&*team_params_refs, |row| {
            Ok((
                row.get::<_, i32>(0)?,
                row.get::<_, i32>(1)?,
                row.get::<_, i32>(2)?,
                row.get::<_, i32>(3)?,
            ))
        })
        .unwrap_or((0, 0, 0, 0));

    let mut best_playlist = String::new();
    let mut best_playlist_wr = 0f64;
    let mut playlist_stats = Vec::new();
    for (name, (played, won)) in &by_playlist {
        let wr = if *played > 0 {
            (*won as f64 / *played as f64) * 100.0
        } else {
            0.0
        };
        if *played >= 3 && wr > best_playlist_wr {
            best_playlist_wr = wr;
            best_playlist = name.clone();
        }
        playlist_stats.push(serde_json::json!({
            "name": name, "played": played, "won": won,
            "winRate": wr.round() as i32,
        }));
    }
    playlist_stats.sort_by(|a, b| {
        b["played"]
            .as_i64()
            .unwrap()
            .cmp(&a["played"].as_i64().unwrap())
    });

    let mut best_hour = 0u32;
    let mut best_hour_wr = 0f64;
    let mut hour_stats = Vec::new();
    for (&hour, (played, won)) in &by_hour {
        let wr = if *played > 0 {
            (*won as f64 / *played as f64) * 100.0
        } else {
            0.0
        };
        if *played >= MIN_INSIGHT_SAMPLE && wr > best_hour_wr {
            best_hour_wr = wr;
            best_hour = hour;
        }
        hour_stats.push(serde_json::json!({
            "hour": hour, "played": played, "won": won,
            "winRate": wr.round() as i32,
        }));
    }
    hour_stats.sort_by_key(|h| h["hour"].as_u64().unwrap());

    let mut best_weekday = 0u32;
    let mut best_weekday_wr = 0f64;
    let mut weekday_stats = Vec::new();
    for (&weekday, (played, won)) in &by_weekday {
        let wr = if *played > 0 {
            (*won as f64 / *played as f64) * 100.0
        } else {
            0.0
        };
        if *played >= MIN_INSIGHT_SAMPLE && wr > best_weekday_wr {
            best_weekday_wr = wr;
            best_weekday = weekday;
        }
        weekday_stats.push(serde_json::json!({
            "weekday": weekday, "played": played, "won": won,
            "winRate": wr.round() as i32,
        }));
    }
    weekday_stats.sort_by_key(|w| w["weekday"].as_u64().unwrap());

    let mut heatmap_stats = Vec::new();
    for (&(weekday, hour), (played, won)) in &heatmap {
        let wr = if *played > 0 {
            (*won as f64 / *played as f64) * 100.0
        } else {
            0.0
        };
        heatmap_stats.push(serde_json::json!({
            "weekday": weekday, "hour": hour,
            "played": played, "won": won,
            "winRate": wr.round() as i32,
        }));
    }
    heatmap_stats.sort_by(|a, b| {
        (a["weekday"].as_u64().unwrap(), a["hour"].as_u64().unwrap())
            .cmp(&(b["weekday"].as_u64().unwrap(), b["hour"].as_u64().unwrap()))
    });

    let mut arena_stats = Vec::new();
    for (name, (played, won)) in &by_arena {
        let wr = if *played > 0 {
            (*won as f64 / *played as f64) * 100.0
        } else {
            0.0
        };
        arena_stats.push(serde_json::json!({
            "name": name, "played": played, "won": won,
            "winRate": wr.round() as i32,
        }));
    }
    arena_stats.sort_by(|a, b| {
        b["played"]
            .as_i64()
            .unwrap()
            .cmp(&a["played"].as_i64().unwrap())
    });

    let total_matches = rows.len() as i32;

    Ok(serde_json::json!({
        "available": true,
        "totalMatches": total_matches,
        "playlists": playlist_stats,
        "bestPlaylist": if best_playlist.is_empty() { "N/A" } else { &best_playlist },
        "bestPlaylistWR": best_playlist_wr.round() as i32,
        "byHour": hour_stats,
        "bestHour": best_hour,
        "bestHourWR": best_hour_wr.round() as i32,
        "byWeekday": weekday_stats,
        "bestWeekday": best_weekday,
        "bestWeekdayWR": best_weekday_wr.round() as i32,
        "heatmap": heatmap_stats,
        "byArena": arena_stats,
        "minSample": MIN_INSIGHT_SAMPLE,
        "otGames": ot_games,
        "otWins": ot_wins,
        "otLosses": ot_games - ot_wins,
        "otWinRate": if ot_games > 0 { ((ot_wins as f64 / ot_games as f64) * 100.0).round() as i32 } else { 0 },
        "closeGames": close_games,
        "closeWinRate": if close_games > 0 { ((close_wins as f64 / close_games as f64) * 100.0).round() as i32 } else { 0 },
        "blowoutGames": blowout_games,
        "blowoutWins": blowout_wins,
        "blowoutLosses": blowout_games - blowout_wins,
        "blowoutWinRate": if blowout_games > 0 { ((blowout_wins as f64 / blowout_games as f64) * 100.0).round() as i32 } else { 0 },
        "comebackWins": comeback_wins,
        "collapseLosses": collapse_losses,
        "contrib": {
            "goalsPct": if total_team_goals > 0 { ((total_my_goals as f64 / total_team_goals as f64) * 100.0).round() as i32 } else { 0 },
            "assistsPct": if total_team_assists > 0 { ((total_my_assists as f64 / total_team_assists as f64) * 100.0).round() as i32 } else { 0 },
            "savesPct": if total_team_saves > 0 { ((total_my_saves as f64 / total_team_saves as f64) * 100.0).round() as i32 } else { 0 },
            "shotsPct": if total_team_shots > 0 { ((total_my_shots as f64 / total_team_shots as f64) * 100.0).round() as i32 } else { 0 },
            "demosPct": if total_team_demos > 0 { ((total_my_demos as f64 / total_team_demos as f64) * 100.0).round() as i32 } else { 0 },
        },
    }))
}

/// Reconstructs, for every match, which color ever led during the match,
/// based on the GoalScored timeline persisted in `match_events`.
///
/// The running score is rebuilt from each goal's `scorer.teamNum` and the
/// result is `(blue_ever_ahead, orange_ever_ahead)` in absolute colors.
/// Callers translate that into the viewer's perspective with
/// [`relative_timeline_flags`]: a player on orange who wins after blue led
/// staged a comeback just as much as a blue player who wins after orange
/// led. (This used to return perspective-blind ever-behind/ever-ahead flags,
/// so every comeback/collapse involving an orange local team was missed.)
///
/// Matches without goal events simply yield `(false, false)`, so they never
/// count as comebacks or collapses — no timeline, no claim.
pub(super) fn load_goal_timelines(
    conn: &rusqlite::Connection,
    match_ids: &[i64],
) -> AppResult<HashMap<i64, (bool, bool)>> {
    if match_ids.is_empty() {
        return Ok(HashMap::new());
    }

    // Chunk the IN list: insights/player analytics pass whole periods here and
    // SQLite caps bound variables per statement (~32k).
    const MATCH_ID_CHUNK: usize = 500;

    let mut running: HashMap<i64, (i32, i32)> = HashMap::new();
    let mut flags: HashMap<i64, (bool, bool)> = HashMap::new();

    for chunk in match_ids.chunks(MATCH_ID_CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(", ");
        let sql = format!(
            "SELECT match_id, event_data
             FROM match_events
             WHERE event_type = 'GoalScored' AND match_id IN ({placeholders})
             ORDER BY occurred_at ASC, id ASC"
        );

        let mut stmt = conn.prepare(&sql)?;
        let iter = stmt.query_map(rusqlite::params_from_iter(chunk.iter().copied()), |row| {
            Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
        })?;

        for entry in iter {
            let (match_id, event_data) =
                entry.map_err(|e| AppError::StorageError(e.to_string()))?;
            let Ok(value) = serde_json::from_str::<serde_json::Value>(&event_data) else {
                continue;
            };
            let Some(team_num) = value
                .get("scorer")
                .or_else(|| value.get("Scorer"))
                .and_then(|scorer| scorer.get("teamNum").or_else(|| scorer.get("TeamNum")))
                .and_then(|team| team.as_i64())
            else {
                continue;
            };

            let scores = running.entry(match_id).or_insert((0, 0));
            if team_num == 0 {
                scores.0 += 1;
            } else {
                scores.1 += 1;
            }

            let flag = flags.entry(match_id).or_insert((false, false));
            if scores.0 > scores.1 {
                flag.0 = true; // blue ahead
            } else if scores.1 > scores.0 {
                flag.1 = true; // orange ahead
            }
        }
    }

    Ok(flags)
}

/// Translate absolute timeline flags into the perspective of `my_team`:
/// `(ever_behind, ever_ahead)` — was *my* team losing / winning at some point.
pub(super) fn relative_timeline_flags(
    blue_ahead: bool,
    orange_ahead: bool,
    my_team: i32,
) -> (bool, bool) {
    if my_team == 0 {
        (orange_ahead, blue_ahead)
    } else {
        (blue_ahead, orange_ahead)
    }
}

/// Matches played by a given player (any platform identity), with the match
/// outcome, score, overtime and situation flags (comeback / collapse) from
/// the perspective of that player's team. Used by the per-profile analytics
/// view on the Analytics page.
pub fn get_player_analytics_matches(
    pool: &DbPool,
    player_primary_id: &str,
    start_date: &str,
    end_date: &str,
    playlist: Option<&str>,
    match_type: Option<&str>,
    limit: i64,
) -> AppResult<Vec<serde_json::Value>> {
    let conn = get_conn(pool)?;

    let mut sql = String::from(
        "SELECT m.id, m.guid, m.start_time, m.end_time, m.arena,
                m.score_blue, m.score_orange, m.winner,
                m.is_online, m.is_overtime, m.duration_seconds,
                m.match_type, m.playlist,
                mp.team_num, mp.goals, mp.assists, mp.saves, mp.shots, mp.score, mp.demos,
                mp.kickoff_goals, m.mood
         FROM matches m
         JOIN match_players mp ON m.id = mp.match_id
         JOIN players p ON mp.player_id = p.id
         WHERE p.primary_id = ?1
           AND m.status != 'cancelled'
           AND m.start_time >= ?2
           AND m.start_time < ?3",
    );
    let (day_start, day_end) = local_day_range_utc_bounds(Some(start_date), Some(end_date));
    let mut args: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();
    args.push(Box::new(player_primary_id.to_string()));
    args.push(Box::new(day_start));
    args.push(Box::new(day_end));

    if let Some(mt) = match_type {
        sql.push_str(" AND LOWER(m.match_type) = LOWER(?)");
        args.push(Box::new(mt.to_string()));
        // Training stints have no winner by design; requiring one would make
        // the explicit training filter return an empty list.
        if !mt.eq_ignore_ascii_case("training") {
            sql.push_str(" AND m.winner IS NOT NULL");
        }
    } else {
        // Training stints are not analysed as matches unless the caller asks
        // for them explicitly (the old hard-coded exclusion made the
        // "training" filter return nothing at all).
        sql.push_str(
            " AND m.winner IS NOT NULL AND LOWER(COALESCE(m.match_type, '')) != 'training'",
        );
    }
    if let Some(pl) = playlist {
        sql.push_str(" AND LOWER(m.playlist) = LOWER(?)");
        args.push(Box::new(pl.to_string()));
    }

    sql.push_str(" ORDER BY m.start_time DESC LIMIT ?4");

    let mut params: Vec<Box<dyn rusqlite::ToSql>> = args;
    params.push(Box::new(limit.max(1)));
    let params_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|a| a.as_ref()).collect();
    let mut stmt = conn.prepare(&sql)?;
    let iter = stmt.query_map(&*params_refs, |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, i32>(5)?,
            row.get::<_, i32>(6)?,
            row.get::<_, Option<i32>>(7)?,
            row.get::<_, i32>(8)?,
            row.get::<_, i32>(9)?,
            row.get::<_, i32>(10)?,
            row.get::<_, Option<String>>(11)?,
            row.get::<_, Option<String>>(12)?,
            row.get::<_, i32>(13)?,
            row.get::<_, i32>(14)?,
            row.get::<_, i32>(15)?,
            row.get::<_, i32>(16)?,
            row.get::<_, i32>(17)?,
            row.get::<_, i32>(18)?,
            row.get::<_, i32>(19)?,
            row.get::<_, i32>(20)?,
            row.get::<_, Option<String>>(21).unwrap_or(None),
        ))
    })?;

    let mut match_ids = Vec::new();
    let mut rows = Vec::new();
    for entry in iter {
        let row = entry.map_err(|e| AppError::StorageError(e.to_string()))?;
        match_ids.push(row.0);
        rows.push(row);
    }

    let timelines = load_goal_timelines(&conn, &match_ids)?;

    let mut result = Vec::new();
    for row in rows {
        let (
            match_id,
            guid,
            start_time,
            end_time,
            arena,
            score_blue,
            score_orange,
            winner,
            is_online,
            is_overtime,
            duration_seconds,
            match_type,
            playlist,
            team_num,
            goals,
            assists,
            saves,
            shots,
            score,
            demos,
            kickoff_goals,
            mood,
        ) = row;

        let is_win = winner == Some(team_num);
        let my_score = if team_num == 0 {
            score_blue
        } else {
            score_orange
        };
        let their_score = if team_num == 0 {
            score_orange
        } else {
            score_blue
        };
        let (blue_ahead, orange_ahead) =
            timelines.get(&match_id).copied().unwrap_or((false, false));
        let (ever_behind, ever_ahead) = relative_timeline_flags(blue_ahead, orange_ahead, team_num);
        let was_comeback = is_win && ever_behind;
        let was_collapse = !is_win && ever_ahead;

        result.push(serde_json::json!({
            "id": match_id,
            "guid": guid,
            "start_time": start_time,
            "end_time": end_time,
            "arena": arena,
            "score_blue": score_blue,
            "score_orange": score_orange,
            "winner": winner,
            "is_online": is_online != 0,
            "is_overtime": is_overtime != 0,
            "duration_seconds": duration_seconds,
            "match_type": match_type,
            "playlist": playlist,
            "team_num": team_num,
            "is_win": is_win,
            "goal_diff": my_score - their_score,
            "goals": goals,
            "assists": assists,
            "saves": saves,
            "shots": shots,
            "score": score,
            "demos": demos,
            "kickoff_goals": kickoff_goals,
            "mood": mood,
            "was_comeback": was_comeback,
            "was_collapse": was_collapse,
        }));
    }

    Ok(result)
}

pub(crate) fn compute_head_to_head_conn(
    conn: &rusqlite::Connection,
    local_primary_ids: &[String],
    opponent_ids: &[String],
) -> AppResult<HashMap<String, HeadToHeadRecord>> {
    if opponent_ids.is_empty() || local_primary_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let placeholders: Vec<String> = opponent_ids
        .iter()
        .enumerate()
        .map(|(i, _)| format!("?{}", i + 1))
        .collect();
    let in_clause = placeholders.join(",");
    let local_placeholders: Vec<String> = local_primary_ids
        .iter()
        .enumerate()
        .map(|(i, _)| format!("?{}", opponent_ids.len() + i + 1))
        .collect();
    let local_in_clause = local_placeholders.join(",");

    let sql = format!(
        "SELECT p_other.primary_id,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) as wins_against,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) as losses_against,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) as wins_together,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) as losses_together
         FROM match_players mp_local
         JOIN players p_local ON mp_local.player_id = p_local.id
         JOIN match_players mp_other ON mp_local.match_id = mp_other.match_id
         JOIN players p_other ON mp_other.player_id = p_other.id
         JOIN matches m ON mp_local.match_id = m.id
         WHERE p_other.primary_id IN ({in_clause})
           AND p_local.primary_id IN ({local_in_clause})
           AND LOWER(COALESCE(m.match_type, '')) != 'training'
           AND m.status != 'cancelled'
         GROUP BY p_other.primary_id",
        in_clause = in_clause,
        local_in_clause = local_in_clause,
    );

    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    for id in opponent_ids {
        params.push(Box::new(id.clone()));
    }
    for id in local_primary_ids {
        params.push(Box::new(id.clone()));
    }

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|a| a.as_ref()).collect();

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let rows = stmt
        .query_map(&*param_refs, |row| {
            Ok((
                row.get::<_, String>(0)?,
                HeadToHeadRecord {
                    wins_against: row.get(1)?,
                    losses_against: row.get(2)?,
                    wins_together: row.get(3)?,
                    losses_together: row.get(4)?,
                },
            ))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let mut result = HashMap::new();
    for row in rows {
        let (id, record) = row.map_err(|e| AppError::StorageError(e.to_string()))?;
        result.insert(id, record);
    }

    Ok(result)
}

pub fn get_head_to_head_records(
    pool: &DbPool,
    local_primary_ids: &[String],
    opponent_ids: &[String],
) -> AppResult<HashMap<String, HeadToHeadRecord>> {
    if opponent_ids.is_empty() || local_primary_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let conn = get_conn(pool)?;
    let placeholders: Vec<String> = opponent_ids
        .iter()
        .enumerate()
        .map(|(i, _)| format!("?{}", i + 1))
        .collect();
    let in_clause = placeholders.join(",");
    let local_placeholders: Vec<String> = local_primary_ids
        .iter()
        .enumerate()
        .map(|(i, _)| format!("?{}", opponent_ids.len() + i + 1))
        .collect();
    let local_in_clause = local_placeholders.join(",");

    let sql = format!(
        "SELECT p_other.primary_id,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) as wins_against,
            SUM(CASE WHEN mp_other.team_num != mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) as losses_against,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner = mp_local.team_num THEN 1 ELSE 0 END) as wins_together,
            SUM(CASE WHEN mp_other.team_num = mp_local.team_num AND m.winner IS NOT NULL AND m.winner != mp_local.team_num THEN 1 ELSE 0 END) as losses_together
         FROM match_players mp_local
         JOIN players p_local ON mp_local.player_id = p_local.id
         JOIN match_players mp_other ON mp_local.match_id = mp_other.match_id
         JOIN players p_other ON mp_other.player_id = p_other.id
         JOIN matches m ON mp_local.match_id = m.id
         WHERE p_other.primary_id IN ({in_clause})
           AND p_local.primary_id IN ({local_in_clause})
           AND LOWER(COALESCE(m.match_type, '')) != 'training'
           AND m.status != 'cancelled'
         GROUP BY p_other.primary_id",
        in_clause = in_clause,
        local_in_clause = local_in_clause,
    );

    let mut params: Vec<Box<dyn rusqlite::types::ToSql>> = Vec::new();
    for id in opponent_ids {
        params.push(Box::new(id.clone()));
    }
    for id in local_primary_ids {
        params.push(Box::new(id.clone()));
    }

    let param_refs: Vec<&dyn rusqlite::types::ToSql> = params.iter().map(|a| a.as_ref()).collect();

    let mut stmt = conn
        .prepare(&sql)
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    let rows = stmt
        .query_map(&*param_refs, |row| {
            Ok((
                row.get::<_, String>(0)?,
                HeadToHeadRecord {
                    wins_against: row.get(1)?,
                    losses_against: row.get(2)?,
                    wins_together: row.get(3)?,
                    losses_together: row.get(4)?,
                },
            ))
        })
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    let mut result = HashMap::new();
    for row in rows {
        let (id, record) = row.map_err(|e| AppError::StorageError(e.to_string()))?;
        result.insert(id, record);
    }

    Ok(result)
}

// --- User Presets -----------------------------------------------------------
