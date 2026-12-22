//! Yearly recap ("Resumen"): one year of matches told in numbers.
//!
//! Computed from the matches themselves every time, so editing or deleting one
//! is reflected at once. The exception is data retention: before old matches
//! are pruned, a compact row of each goes to `recap_archive`, and a year keeps
//! telling its whole story after its matches are gone.

use super::*;
use serde::Deserialize;

/// A person met in a match, as the recap needs them.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Person {
    id: String,
    name: String,
}

/// Everything the recap needs to know about one match.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct RecapRow {
    guid: String,
    /// Missing once the match only lives in the archive.
    #[serde(skip)]
    match_id: Option<i64>,
    start_time: String,
    duration: i64,
    /// `None` for a draw.
    won: Option<bool>,
    score_for: i32,
    score_against: i32,
    overtime: bool,
    arena: Option<String>,
    playlist: Option<String>,
    mood: Option<String>,
    points: i32,
    goals: i32,
    assists: i32,
    saves: i32,
    shots: i32,
    demos: i32,
    mmr: Option<i32>,
    mvp: bool,
    mates: Vec<Person>,
    rivals: Vec<Person>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapTally {
    pub key: String,
    pub matches: i32,
    pub wins: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapPerson {
    pub id: String,
    pub name: String,
    pub matches: i32,
    pub wins: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapStreak {
    pub count: i32,
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapMatch {
    /// `None` when retention already removed the match.
    pub match_id: Option<i64>,
    pub date: String,
    pub won: Option<bool>,
    pub score_for: i32,
    pub score_against: i32,
    pub overtime: bool,
    pub arena: Option<String>,
    pub points: i32,
    pub goals: i32,
    pub assists: i32,
    pub saves: i32,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapSession {
    pub date: String,
    pub matches: i32,
    pub wins: i32,
    pub seconds: i64,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecapMmr {
    pub playlist: String,
    pub start: i32,
    pub end: i32,
    pub peak: i32,
    pub peak_date: String,
    /// `(date, mmr)`, one point per day at most.
    pub points: Vec<(String, i32)>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YearRecap {
    pub year: i32,
    /// Local date of the first and last match counted.
    pub first_date: String,
    pub last_date: String,
    pub matches: i32,
    pub wins: i32,
    pub losses: i32,
    pub play_seconds: i64,
    pub training_seconds: i64,
    pub points: i32,
    pub goals: i32,
    pub assists: i32,
    pub saves: i32,
    pub shots: i32,
    pub demos: i32,
    pub goals_against: i32,
    pub mvps: i32,
    pub hat_tricks: i32,
    pub overtime_matches: i32,
    pub overtime_wins: i32,
    pub close_matches: i32,
    pub close_wins: i32,
    /// Matches started between midnight and 5 in the morning.
    pub night_matches: i32,
    pub people_met: i32,
    /// Only days with matches; the key is the local date.
    pub days: Vec<RecapTally>,
    pub longest_day_run: Option<RecapStreak>,
    /// Index = hour of the day.
    pub hours: Vec<i32>,
    /// Index = weekday, Monday first.
    pub weekdays: Vec<i32>,
    pub best_streak: Option<RecapStreak>,
    pub worst_streak: Option<RecapStreak>,
    pub best_match: Option<RecapMatch>,
    pub biggest_win: Option<RecapMatch>,
    pub longest_session: Option<RecapSession>,
    pub mates: Vec<RecapPerson>,
    pub rivals: Vec<RecapPerson>,
    pub arenas: Vec<RecapTally>,
    pub playlists: Vec<RecapTally>,
    pub moods: Vec<RecapTally>,
    pub mmr: Vec<RecapMmr>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct YearRecapEntry {
    /// The player already watched this one.
    pub seen: bool,
    pub recap: YearRecap,
}

const TOP: usize = 6;

/// Every year with matches, newest first.
pub fn get_year_recaps(
    pool: &DbPool,
    identity: &[String],
    session_gap_minutes: u32,
) -> AppResult<Vec<YearRecapEntry>> {
    let conn = get_conn(pool)?;
    let mut rows = load_rows(&conn, identity, None)?;
    let live: HashSet<String> = rows.iter().map(|row| row.guid.clone()).collect();
    rows.extend(
        load_archive(&conn)?
            .into_iter()
            .filter(|row| !live.contains(&row.guid)),
    );
    rows.sort_by(|a, b| a.start_time.cmp(&b.start_time));

    let training = load_training_seconds(&conn)?;
    let seen: HashSet<i32> = {
        let mut stmt = conn.prepare("SELECT year FROM recap_views")?;
        let years = stmt.query_map([], |row| row.get(0))?;
        years.collect::<Result<_, _>>()?
    };

    let mut by_year: std::collections::BTreeMap<i32, Vec<RecapRow>> = Default::default();
    for row in rows {
        let year = local_date_string(&row.start_time)[..4]
            .parse()
            .unwrap_or_default();
        by_year.entry(year).or_default().push(row);
    }
    Ok(by_year
        .into_iter()
        .rev()
        .map(|(year, rows)| YearRecapEntry {
            seen: seen.contains(&year),
            recap: YearRecap {
                training_seconds: training.get(&year).copied().unwrap_or(0),
                ..summarize(year, &rows, session_gap_minutes)
            },
        })
        .collect())
}

pub fn mark_recap_seen(pool: &DbPool, year: i32) -> AppResult<()> {
    get_conn(pool)?.execute(
        "INSERT OR IGNORE INTO recap_views (year, seen_at) VALUES (?1, ?2)",
        params![year, Utc::now().to_rfc3339()],
    )?;
    Ok(())
}

/// Keeps the compact row of every match older than `cutoff`. Runs in the same
/// transaction that deletes them.
pub(super) fn archive_for_recap(
    conn: &rusqlite::Connection,
    identity: &[String],
    cutoff: &str,
) -> AppResult<()> {
    let mut insert = conn.prepare(
        "INSERT INTO recap_archive (guid, start_time, row_json) VALUES (?1, ?2, ?3)
         ON CONFLICT(guid) DO UPDATE SET start_time = excluded.start_time, row_json = excluded.row_json",
    )?;
    for row in load_rows(conn, identity, Some(cutoff))? {
        insert.execute(params![
            row.guid,
            row.start_time,
            serde_json::to_string(&row)?
        ])?;
    }
    Ok(())
}

fn load_archive(conn: &rusqlite::Connection) -> AppResult<Vec<RecapRow>> {
    let mut stmt = conn.prepare("SELECT row_json FROM recap_archive")?;
    let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut out = Vec::new();
    for json in rows {
        match serde_json::from_str(&json?) {
            Ok(row) => out.push(row),
            Err(error) => tracing::warn!(%error, "Skipping an unreadable archived match"),
        }
    }
    Ok(out)
}

fn load_training_seconds(conn: &rusqlite::Connection) -> AppResult<HashMap<i32, i64>> {
    let mut stmt = conn.prepare(
        "SELECT start_time, duration_seconds FROM matches
         WHERE LOWER(COALESCE(match_type, '')) = 'training'",
    )?;
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut out = HashMap::new();
    for row in rows {
        let (start, seconds) = row?;
        let year = local_date_string(&start)[..4].parse().unwrap_or_default();
        *out.entry(year).or_insert(0) += seconds.max(0);
    }
    Ok(out)
}

/// The local player's matches, oldest first, optionally only those before
/// `cutoff`. One query over every player row: who was there matters too.
fn load_rows(
    conn: &rusqlite::Connection,
    identity: &[String],
    cutoff: Option<&str>,
) -> AppResult<Vec<RecapRow>> {
    struct Seat {
        person: Person,
        team: i32,
        points: i32,
        goals: i32,
        assists: i32,
        saves: i32,
        shots: i32,
        demos: i32,
        mmr: Option<i32>,
    }
    struct Table {
        row: RecapRow,
        winner: Option<i32>,
        scores: [i32; 2],
        seats: Vec<Seat>,
    }

    if identity.is_empty() {
        return Ok(Vec::new());
    }

    let mut stmt = conn.prepare(
        "SELECT m.id, m.guid, m.start_time, m.duration_seconds, m.winner, m.score_blue,
                m.score_orange, m.is_overtime, m.arena, m.playlist, m.mood,
                p.primary_id, p.name, mp.team_num, mp.score, mp.goals, mp.assists, mp.saves,
                mp.shots, mp.demos, mp.mmr
         FROM matches m
         JOIN match_players mp ON mp.match_id = m.id
         JOIN players p ON p.id = mp.player_id
         WHERE LOWER(COALESCE(m.match_type, '')) != 'training'
           AND m.status != 'cancelled'
           AND (?1 IS NULL OR m.start_time < ?1)
         ORDER BY m.start_time ASC, m.id ASC",
    )?;
    let mut tables: Vec<Table> = Vec::new();
    let mut rows = stmt.query(params![cutoff])?;
    while let Some(row) = rows.next()? {
        let id: i64 = row.get(0)?;
        if tables.last().and_then(|table| table.row.match_id) != Some(id) {
            tables.push(Table {
                row: RecapRow {
                    guid: row.get(1)?,
                    match_id: Some(id),
                    start_time: row.get(2)?,
                    duration: row.get(3)?,
                    won: None,
                    score_for: 0,
                    score_against: 0,
                    overtime: row.get(7)?,
                    arena: row.get(8)?,
                    playlist: row.get(9)?,
                    mood: row.get(10)?,
                    points: 0,
                    goals: 0,
                    assists: 0,
                    saves: 0,
                    shots: 0,
                    demos: 0,
                    mmr: None,
                    mvp: false,
                    mates: Vec::new(),
                    rivals: Vec::new(),
                },
                winner: row.get(4)?,
                scores: [row.get(5)?, row.get(6)?],
                seats: Vec::new(),
            });
        }
        let seat = Seat {
            person: Person {
                id: row.get(11)?,
                name: row.get(12)?,
            },
            team: row.get(13)?,
            points: row.get(14)?,
            goals: row.get(15)?,
            assists: row.get(16)?,
            saves: row.get(17)?,
            shots: row.get(18)?,
            demos: row.get(19)?,
            mmr: row.get(20)?,
        };
        if let Some(table) = tables.last_mut() {
            table.seats.push(seat);
        }
    }

    let rank = |id: &str| identity.iter().position(|own| own == id);
    Ok(tables
        .into_iter()
        .filter_map(|table| {
            let me = table
                .seats
                .iter()
                .filter_map(|seat| rank(&seat.person.id).map(|r| (r, seat)))
                .min_by_key(|(r, _)| *r)?
                .1;
            let own = usize::from(me.team == 1);
            let others = |same_team: bool| {
                table
                    .seats
                    .iter()
                    .filter(|seat| rank(&seat.person.id).is_none())
                    .filter(|seat| (seat.team == me.team) == same_team)
                    .map(|seat| seat.person.clone())
                    .collect()
            };
            let won = table.winner.map(|winner| winner == me.team);
            Some(RecapRow {
                won,
                score_for: table.scores[own],
                score_against: table.scores[1 - own],
                points: me.points,
                goals: me.goals,
                assists: me.assists,
                saves: me.saves,
                shots: me.shots,
                demos: me.demos,
                mmr: me.mmr,
                // Same rule as the game: best score of the winning team.
                mvp: won == Some(true)
                    && me.points > 0
                    && table
                        .seats
                        .iter()
                        .all(|seat| seat.team != me.team || seat.points <= me.points),
                mates: others(true),
                rivals: others(false),
                ..table.row
            })
        })
        .collect())
}

/// Counts by key, most played first (ties: more wins, then name).
#[derive(Default)]
struct Tallies(HashMap<String, (i32, i32)>);

impl Tallies {
    fn add(&mut self, key: &str, won: Option<bool>) {
        let entry = self.0.entry(key.to_string()).or_default();
        entry.0 += 1;
        entry.1 += i32::from(won == Some(true));
    }

    fn top(self, limit: usize) -> Vec<RecapTally> {
        let mut out: Vec<RecapTally> = self
            .0
            .into_iter()
            .map(|(key, (matches, wins))| RecapTally { key, matches, wins })
            .collect();
        out.sort_by(|a, b| {
            (b.matches, b.wins)
                .cmp(&(a.matches, a.wins))
                .then_with(|| a.key.cmp(&b.key))
        });
        out.truncate(limit);
        out
    }
}

#[derive(Default)]
struct People(HashMap<String, RecapPerson>);

impl People {
    fn add(&mut self, person: &Person, won: Option<bool>) {
        let entry = self
            .0
            .entry(person.id.clone())
            .or_insert_with(|| RecapPerson {
                id: person.id.clone(),
                name: person.name.clone(),
                matches: 0,
                wins: 0,
            });
        // Rows come oldest first: this leaves the latest name they used.
        entry.name.clone_from(&person.name);
        entry.matches += 1;
        entry.wins += i32::from(won == Some(true));
    }

    /// Meeting someone once says nothing: only those seen again count.
    fn top(self, limit: usize) -> Vec<RecapPerson> {
        let mut out: Vec<RecapPerson> = self.0.into_values().filter(|p| p.matches > 1).collect();
        out.sort_by(|a, b| {
            (b.matches, b.wins)
                .cmp(&(a.matches, a.wins))
                .then_with(|| a.id.cmp(&b.id))
        });
        out.truncate(limit);
        out
    }
}

/// Longest run of matches with the given outcome. Draws do not break it.
fn longest_run(rows: &[RecapRow], wanted: bool) -> Option<RecapStreak> {
    let mut best: Option<RecapStreak> = None;
    let mut current: Option<RecapStreak> = None;
    for row in rows {
        let Some(won) = row.won else { continue };
        if won != wanted {
            current = None;
            continue;
        }
        let date = local_date_string(&row.start_time);
        let run = match current.take() {
            Some(run) => RecapStreak {
                count: run.count + 1,
                to: date,
                ..run
            },
            None => RecapStreak {
                count: 1,
                from: date.clone(),
                to: date,
            },
        };
        if best.as_ref().is_none_or(|best| run.count > best.count) {
            best = Some(run.clone());
        }
        current = Some(run);
    }
    best
}

/// Longest run of consecutive days with at least one match.
fn longest_day_run(days: &[RecapTally]) -> Option<RecapStreak> {
    let parse = |date: &str| chrono::NaiveDate::parse_from_str(date, "%Y-%m-%d").ok();
    let mut best: Option<RecapStreak> = None;
    let mut current: Option<RecapStreak> = None;
    for day in days {
        let follows = current
            .as_ref()
            .and_then(|run| parse(&run.to)?.succ_opt())
            .is_some_and(|next| parse(&day.key) == Some(next));
        let run = match current.take() {
            Some(run) if follows => RecapStreak {
                count: run.count + 1,
                to: day.key.clone(),
                ..run
            },
            _ => RecapStreak {
                count: 1,
                from: day.key.clone(),
                to: day.key.clone(),
            },
        };
        if best.as_ref().is_none_or(|best| run.count > best.count) {
            best = Some(run.clone());
        }
        current = Some(run);
    }
    best
}

fn longest_session(rows: &[RecapRow], gap_minutes: u32) -> Option<RecapSession> {
    let start = |row: &RecapRow| DateTime::parse_from_rfc3339(&row.start_time).ok();
    let gap = i64::from(gap_minutes) * 60;
    let mut best: Option<RecapSession> = None;
    let mut open: Option<(DateTime<chrono::FixedOffset>, RecapSession)> = None;
    for row in rows {
        let Some(at) = start(row) else { continue };
        let wins = i32::from(row.won == Some(true));
        let (from, session) = match open.take() {
            Some((from, session)) if (at - from).num_seconds() - session.seconds <= gap => {
                let seconds = (at - from).num_seconds() + row.duration.max(0);
                let session = RecapSession {
                    matches: session.matches + 1,
                    wins: session.wins + wins,
                    seconds: seconds.max(session.seconds),
                    ..session
                };
                (from, session)
            }
            _ => (
                at,
                RecapSession {
                    date: local_date_string(&row.start_time),
                    matches: 1,
                    wins,
                    seconds: row.duration.max(0),
                },
            ),
        };
        if best.as_ref().is_none_or(|b| session.matches > b.matches) {
            best = Some(session.clone());
        }
        open = Some((from, session));
    }
    best
}

fn match_card(row: &RecapRow) -> RecapMatch {
    RecapMatch {
        match_id: row.match_id,
        date: local_date_string(&row.start_time),
        won: row.won,
        score_for: row.score_for,
        score_against: row.score_against,
        overtime: row.overtime,
        arena: row.arena.clone(),
        points: row.points,
        goals: row.goals,
        assists: row.assists,
        saves: row.saves,
    }
}

fn mmr_by_playlist(rows: &[RecapRow]) -> Vec<RecapMmr> {
    let mut out: Vec<RecapMmr> = Vec::new();
    for row in rows {
        let (Some(mmr), Some(playlist)) = (row.mmr.filter(|mmr| *mmr > 0), &row.playlist) else {
            continue;
        };
        let date = local_date_string(&row.start_time);
        let index = out
            .iter()
            .position(|line| &line.playlist == playlist)
            .unwrap_or_else(|| {
                out.push(RecapMmr {
                    playlist: playlist.clone(),
                    start: mmr,
                    end: mmr,
                    peak: mmr,
                    peak_date: date.clone(),
                    points: Vec::new(),
                });
                out.len() - 1
            });
        let line = &mut out[index];
        line.end = mmr;
        if mmr > line.peak {
            line.peak = mmr;
            line.peak_date.clone_from(&date);
        }
        match line.points.last_mut() {
            Some(last) if last.0 == date => last.1 = mmr,
            _ => line.points.push((date, mmr)),
        }
    }
    out.sort_by_key(|line| std::cmp::Reverse(line.points.len()));
    out.truncate(TOP);
    out
}

fn summarize(year: i32, rows: &[RecapRow], session_gap_minutes: u32) -> YearRecap {
    let mut recap = YearRecap {
        year,
        matches: rows.len() as i32,
        hours: vec![0; 24],
        weekdays: vec![0; 7],
        ..YearRecap::default()
    };
    let mut days: std::collections::BTreeMap<String, (i32, i32)> = Default::default();
    let (mut arenas, mut playlists, mut moods) =
        (Tallies::default(), Tallies::default(), Tallies::default());
    let (mut mates, mut rivals) = (People::default(), People::default());

    for row in rows {
        let won = row.won == Some(true);
        recap.wins += i32::from(won);
        recap.losses += i32::from(row.won == Some(false));
        recap.play_seconds += row.duration.max(0);
        recap.points += row.points;
        recap.goals += row.goals;
        recap.assists += row.assists;
        recap.saves += row.saves;
        recap.shots += row.shots;
        recap.demos += row.demos;
        recap.goals_against += row.score_against;
        recap.mvps += i32::from(row.mvp);
        recap.hat_tricks += i32::from(row.goals >= 3);
        if row.overtime {
            recap.overtime_matches += 1;
            recap.overtime_wins += i32::from(won);
        }
        if (row.score_for - row.score_against).abs() == 1 {
            recap.close_matches += 1;
            recap.close_wins += i32::from(won);
        }
        if let Some(hour) = local_hour(&row.start_time) {
            recap.hours[hour as usize] += 1;
            recap.night_matches += i32::from(hour < 5);
        }
        if let Some(day) = local_weekday(&row.start_time) {
            recap.weekdays[day as usize] += 1;
        }
        let day = days.entry(local_date_string(&row.start_time)).or_default();
        day.0 += 1;
        day.1 += i32::from(won);

        if let Some(arena) = &row.arena {
            arenas.add(arena, row.won);
        }
        if let Some(playlist) = &row.playlist {
            playlists.add(playlist, row.won);
        }
        if let Some(mood) = &row.mood {
            moods.add(mood, row.won);
        }
        for person in &row.mates {
            mates.add(person, row.won);
        }
        for person in &row.rivals {
            rivals.add(person, row.won);
        }
    }

    let met: HashSet<&String> = mates.0.keys().chain(rivals.0.keys()).collect();
    recap.people_met = met.len() as i32;
    recap.days = days
        .into_iter()
        .map(|(key, (matches, wins))| RecapTally { key, matches, wins })
        .collect();
    recap.first_date = recap
        .days
        .first()
        .map(|d| d.key.clone())
        .unwrap_or_default();
    recap.last_date = recap.days.last().map(|d| d.key.clone()).unwrap_or_default();
    recap.longest_day_run = longest_day_run(&recap.days);
    recap.best_streak = longest_run(rows, true);
    recap.worst_streak = longest_run(rows, false);
    recap.longest_session = longest_session(rows, session_gap_minutes);
    // `max_by_key` keeps the last of equals; the first time is the one to tell.
    recap.best_match = rows
        .iter()
        .rev()
        .max_by_key(|row| (row.points, row.goals))
        .filter(|row| row.points > 0)
        .map(match_card);
    recap.biggest_win = rows
        .iter()
        .rev()
        .filter(|row| row.won == Some(true))
        .max_by_key(|row| (row.score_for - row.score_against, row.score_for))
        .map(match_card);
    recap.mates = mates.top(TOP);
    recap.rivals = rivals.top(TOP);
    recap.arenas = arenas.top(12);
    recap.playlists = playlists.top(TOP);
    recap.moods = moods.top(5);
    recap.mmr = mmr_by_playlist(rows);
    recap
}

#[cfg(test)]
mod tests {
    use super::*;

    fn person(id: &str) -> Person {
        Person {
            id: id.to_string(),
            name: id.to_uppercase(),
        }
    }

    /// Noon UTC keeps the local date stable in any timezone the tests run in.
    fn row(day: &str, minute: u32, won: Option<bool>) -> RecapRow {
        RecapRow {
            guid: format!("{day}-{minute}"),
            match_id: Some(1),
            start_time: format!("{day}T12:{minute:02}:00+00:00"),
            duration: 300,
            won,
            score_for: if won == Some(true) { 3 } else { 1 },
            score_against: if won == Some(true) { 1 } else { 2 },
            overtime: false,
            arena: Some("stadium_p".to_string()),
            playlist: Some("doubles".to_string()),
            mood: None,
            points: 200,
            goals: 1,
            assists: 0,
            saves: 2,
            shots: 3,
            demos: 0,
            mmr: None,
            mvp: false,
            mates: vec![person("mate")],
            rivals: vec![person("rival"), person("other")],
        }
    }

    #[test]
    fn streaks_follow_results_and_ignore_draws() {
        let rows = [
            row("2026-03-01", 0, Some(true)),
            row("2026-03-01", 6, None),
            row("2026-03-02", 0, Some(true)),
            row("2026-03-03", 0, Some(false)),
            row("2026-03-04", 0, Some(true)),
        ];
        let recap = summarize(2026, &rows, 30);
        let best = recap.best_streak.unwrap();
        assert_eq!(
            (best.count, best.from.as_str(), best.to.as_str()),
            (2, "2026-03-01", "2026-03-02")
        );
        assert_eq!(recap.worst_streak.unwrap().count, 1);
        assert_eq!((recap.wins, recap.losses, recap.matches), (3, 1, 5));
    }

    #[test]
    fn day_runs_cross_months_and_break_on_a_day_off() {
        let rows = [
            row("2026-01-30", 0, Some(true)),
            row("2026-01-31", 0, Some(true)),
            row("2026-02-01", 0, Some(false)),
            row("2026-02-03", 0, Some(true)),
        ];
        let run = summarize(2026, &rows, 30).longest_day_run.unwrap();
        assert_eq!((run.count, run.to.as_str()), (3, "2026-02-01"));
    }

    #[test]
    fn sessions_split_on_the_gap() {
        let rows = [
            row("2026-05-05", 0, Some(true)),
            row("2026-05-05", 10, Some(false)),
            // 30 minutes after the end of the previous one, plus one second.
            row("2026-05-05", 46, Some(true)),
        ];
        let session = summarize(2026, &rows, 30).longest_session.unwrap();
        assert_eq!((session.matches, session.wins), (2, 1));
        assert_eq!(session.seconds, 900);
    }

    #[test]
    fn people_need_to_be_met_twice_to_be_ranked() {
        let mut second = row("2026-05-06", 0, Some(true));
        second.rivals = vec![person("rival"), person("new")];
        let recap = summarize(2026, &[row("2026-05-05", 0, Some(false)), second], 30);
        assert_eq!(recap.rivals.len(), 1);
        assert_eq!((recap.rivals[0].matches, recap.rivals[0].wins), (2, 1));
        assert_eq!(recap.people_met, 4);
    }

    #[test]
    fn mmr_keeps_one_point_per_day_and_the_peak() {
        let with = |day: &str, minute, mmr| RecapRow {
            mmr: Some(mmr),
            ..row(day, minute, Some(true))
        };
        let recap = summarize(
            2026,
            &[
                with("2026-01-01", 0, 900),
                with("2026-01-01", 10, 910),
                with("2026-02-01", 0, 1000),
                with("2026-03-01", 0, 950),
            ],
            30,
        );
        let line = &recap.mmr[0];
        assert_eq!((line.start, line.end, line.peak), (900, 950, 1000));
        assert_eq!(line.points.len(), 3);
        assert_eq!(line.points[0].1, 910);
    }

    fn seed_match(pool: &DbPool, guid: &str, start: &str) {
        let conn = get_conn(pool).unwrap();
        conn.execute(
            "INSERT INTO matches (guid, start_time, score_blue, score_orange, winner,
                                  duration_seconds, status, arena, playlist)
             VALUES (?1, ?2, 1, 4, 1, 320, 'completed', 'stadium_p', 'doubles')",
            params![guid, start],
        )
        .unwrap();
        let match_id = conn.last_insert_rowid();
        for (id, team, score, goals) in [
            ("steam|me", 1, 500, 3),
            ("steam|mate", 1, 300, 1),
            ("steam|rival", 0, 700, 1),
        ] {
            conn.execute(
                "INSERT OR IGNORE INTO players (primary_id, name) VALUES (?1, ?1)",
                params![id],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO match_players (match_id, player_id, team_num, score, goals)
                 VALUES (?1, (SELECT id FROM players WHERE primary_id = ?2), ?3, ?4, ?5)",
                params![match_id, id, team, score, goals],
            )
            .unwrap();
        }
    }

    #[test]
    fn a_pruned_year_still_tells_its_story() {
        let dir = std::env::temp_dir().join(format!("rl-stats-recap-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let pool = init_storage(dir.join("recap.sqlite")).unwrap();
        crate::core::settings::set_settings(
            &pool,
            &crate::core::settings::AppSettings {
                local_primary_id: Some("steam|me".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        let me = ["steam|me".to_string()];
        seed_match(&pool, "old-1", "2023-06-10T12:00:00+00:00");
        seed_match(&pool, "old-2", "2023-06-11T12:00:00+00:00");
        seed_match(&pool, "new-1", &Utc::now().to_rfc3339());

        let before = get_year_recaps(&pool, &me, 30).unwrap();
        assert_eq!(before.len(), 2);
        let year = &before[1].recap;
        assert_eq!((year.year, year.matches, year.wins), (2023, 2, 2));
        assert_eq!((year.goals, year.hat_tricks, year.mvps), (6, 2, 2));
        assert_eq!((year.goals_against, year.mates[0].matches), (2, 2));
        assert!(year.best_match.as_ref().unwrap().match_id.is_some());

        assert_eq!(apply_data_retention(&pool, 90).unwrap(), 2);
        let after = get_year_recaps(&pool, &me, 30).unwrap();
        let year = &after[1].recap;
        assert_eq!((year.year, year.matches, year.goals), (2023, 2, 6));
        assert_eq!(year.mates[0].id, "steam|mate");
        assert!(year.best_match.as_ref().unwrap().match_id.is_none());

        assert!(!after[1].seen);
        mark_recap_seen(&pool, 2023).unwrap();
        mark_recap_seen(&pool, 2023).unwrap();
        assert!(get_year_recaps(&pool, &me, 30).unwrap()[1].seen);

        drop(pool);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
