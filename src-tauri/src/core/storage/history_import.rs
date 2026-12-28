//! Matches and seasons from before the app was there.

use super::*;
use crate::core::history_import::epic_report::EpicTotals;
use crate::core::history_import::{uid_of, ImportSource, ImportedMatch, ImportedPlayer};
use crate::core::models::{derive_match_status, GoalScoredData, StatfeedTarget};
use chrono::Duration;
use rusqlite::{Transaction, TransactionBehavior};
use serde::Deserialize;

/// What became of a match handed to [`HistoryImporter::save`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Saved {
    /// It is new in the history.
    Added,
    /// The history already had it.
    Linked,
    /// The local player did not play it.
    NotMine,
}

/// Puts matches in the history, each one once.
pub struct HistoryImporter {
    local_ids: Vec<String>,
    local_names: Vec<String>,
    /// Accounts of the local player, by their id within the platform.
    me: HashSet<String>,
    /// Primary id of every known player, by their id within the platform: what
    /// the game wrote wins over what the source writes.
    known: HashMap<String, String>,
    kickoff_seconds: i32,
}

impl HistoryImporter {
    pub fn new(pool: &DbPool) -> AppResult<Self> {
        let settings = crate::core::settings::get_settings(pool)?;
        let conn = get_conn(pool)?;
        let mut stmt = conn.prepare("SELECT primary_id FROM players")?;
        let known = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .filter_map(Result::ok)
            .filter_map(|primary_id| Some((uid_of(&primary_id)?, primary_id)))
            .collect();
        let local_ids = settings.local_identity_ids();
        Ok(Self {
            me: local_ids.iter().filter_map(|id| uid_of(id)).collect(),
            local_ids,
            local_names: identity_candidate_names(&settings),
            known,
            kickoff_seconds: settings.kickoff_goal_threshold_seconds,
        })
    }

    pub fn save(&mut self, pool: &DbPool, found: &ImportedMatch) -> AppResult<Saved> {
        if !self.is_mine(found) {
            return Ok(Saved::NotMine);
        }
        let conn = get_conn(pool)?;
        // Immediate: the live loop writes too, and a read that turns into a
        // write halfway through fails instead of waiting.
        let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)?;
        let (match_id, saved) = match find_same_match(&tx, found)? {
            Some(match_id) => {
                self.complete(&tx, match_id, found)?;
                (match_id, Saved::Linked)
            }
            None => (self.insert(&tx, found)?, Saved::Added),
        };
        remember(
            &tx,
            found.source,
            &found.source_id,
            Some((found, match_id, saved)),
        )?;
        tx.commit()?;
        keep_track(&conn, found);
        Ok(saved)
    }

    /// Completes the match `found` is a recording of. `None` when the history
    /// does not have it: it is not for this to decide whether to add it.
    pub fn link(&self, pool: &DbPool, found: &ImportedMatch) -> AppResult<Option<i64>> {
        if !self.is_mine(found) {
            return Ok(None);
        }
        let conn = get_conn(pool)?;
        let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)?;
        let Some(match_id) = find_same_match(&tx, found)? else {
            return Ok(None);
        };
        self.complete(&tx, match_id, found)?;
        let saved = Some((found, match_id, Saved::Linked));
        remember(&tx, found.source, &found.source_id, saved)?;
        tx.commit()?;
        keep_track(&conn, found);
        Ok(Some(match_id))
    }

    fn is_mine(&self, found: &ImportedMatch) -> bool {
        found
            .players
            .iter()
            .any(|player| self.me.contains(&player.account.uid))
    }

    fn insert(&mut self, conn: &rusqlite::Connection, found: &ImportedMatch) -> AppResult<i64> {
        let match_id = insert_match_conn(
            conn,
            &guid_of(found),
            found.start_time,
            found.arena.as_deref(),
            true,
            Some(found.match_type),
            found.playlist,
        )?;
        let duration_seconds = (found.end_time - found.start_time).num_seconds().max(0) as i32;
        finish_match_conn(
            conn,
            match_id,
            FinishMatchUpdate {
                end_time: found.end_time,
                score_blue: found.score_blue,
                score_orange: found.score_orange,
                winner: found.winner,
                is_overtime: found.is_overtime,
                duration_seconds,
                status: derive_match_status(
                    found.winner,
                    found.score_blue,
                    found.score_orange,
                    duration_seconds,
                ),
            },
        )?;
        for (index, player) in found.players.iter().enumerate() {
            let primary_id = self.primary_id(player);
            let player_id = get_or_create_player_conn(conn, &primary_id, &player.name)?;
            let mut stats = player.stats.clone();
            stats.kickoff_goals = self.kickoff_goals(found, index);
            insert_match_player_conn(
                conn,
                match_id,
                MatchPlayerRow {
                    player_id,
                    team_num: player.team_num,
                    stats,
                    head_to_head_json: None,
                },
            )?;
            self.known.insert(player.account.uid.clone(), primary_id);
        }
        self.insert_goals(conn, match_id, found)?;
        add_match_to_daily_rollups_conn(conn, match_id, &self.local_ids, &self.local_names)?;
        Ok(match_id)
    }

    /// Adds to a match already in the history what only this source has.
    /// Nothing that was there changes.
    fn complete(
        &self,
        conn: &rusqlite::Connection,
        match_id: i64,
        found: &ImportedMatch,
    ) -> AppResult<()> {
        let playlist_was_unknown = conn.execute(
            "UPDATE matches SET playlist = ?1 WHERE id = ?2 AND playlist IS NULL AND ?1 IS NOT NULL",
            params![found.playlist, match_id],
        )?;
        if playlist_was_unknown > 0 {
            enqueue_match_upsert_conn(conn, match_id)?;
        }
        let has_goals: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM match_events
                            WHERE match_id = ?1 AND event_type = 'GoalScored')",
            params![match_id],
            |row| row.get(0),
        )?;
        if !has_goals {
            self.insert_goals(conn, match_id, found)?;
        }
        for (index, player) in found.players.iter().enumerate() {
            let Some(player_id) = conn
                .query_row(
                    "SELECT id FROM players WHERE primary_id = ?1",
                    params![self.primary_id(player)],
                    |row| row.get::<_, i64>(0),
                )
                .optional()?
            else {
                continue;
            };
            let (telemetry, hits) = measured_json(&player.stats)?;
            let kickoff_goals = if has_goals {
                0
            } else {
                self.kickoff_goals(found, index)
            };
            // Speed and boost only mean something next to the telemetry.
            let changed = conn.execute(
                "UPDATE match_players SET
                    car = COALESCE(car, ?1),
                    speed = CASE WHEN telemetry_json IS NULL AND ?2 IS NOT NULL
                                 THEN ?3 ELSE speed END,
                    boost = CASE WHEN telemetry_json IS NULL AND ?2 IS NOT NULL
                                 THEN ?4 ELSE boost END,
                    telemetry_json = COALESCE(telemetry_json, ?2),
                    hits_json = COALESCE(hits_json, ?8),
                    kickoff_goals = MAX(kickoff_goals, ?5)
                 WHERE match_id = ?6 AND player_id = ?7
                   AND ((car IS NULL AND ?1 IS NOT NULL)
                        OR (telemetry_json IS NULL AND ?2 IS NOT NULL)
                        OR (hits_json IS NULL AND ?8 IS NOT NULL)
                        OR kickoff_goals < ?5)",
                params![
                    player.stats.car,
                    telemetry,
                    player.stats.speed,
                    player.stats.boost,
                    kickoff_goals,
                    match_id,
                    player_id,
                    hits
                ],
            )?;
            if changed > 0 {
                enqueue_match_player_upsert_conn(conn, match_id, player_id)?;
            }
        }
        Ok(())
    }

    fn kickoff_goals(&self, found: &ImportedMatch, scorer: usize) -> i32 {
        found
            .goals
            .iter()
            .filter(|goal| goal.scorer == Some(scorer))
            .filter(|goal| (1..=self.kickoff_seconds).contains(&goal.goal_time))
            .count() as i32
    }

    fn insert_goals(
        &self,
        conn: &rusqlite::Connection,
        match_id: i64,
        found: &ImportedMatch,
    ) -> AppResult<()> {
        for goal in &found.goals {
            let scorer = goal.scorer.map(|index| &found.players[index]);
            let mut data = serde_json::to_value(GoalScoredData {
                scorer: StatfeedTarget {
                    id: scorer.map_or_else(String::new, |player| self.primary_id(player)),
                    name: goal.scorer_name.clone(),
                    team_num: goal.team_num,
                    ..Default::default()
                },
                goal_time: goal.goal_time,
                ..Default::default()
            })?;
            data["gameTimeRemaining"] = serde_json::json!(goal.clock);
            data["isOvertime"] = serde_json::json!(goal.is_overtime);
            insert_match_event_conn(
                conn,
                match_id,
                "GoalScored",
                &data.to_string(),
                goal.at,
                goal.clock,
            )?;
        }
        Ok(())
    }

    fn primary_id(&self, player: &ImportedPlayer) -> String {
        self.known
            .get(&player.account.uid)
            .cloned()
            .unwrap_or_else(|| player.account.primary_id())
    }
}

/// The match is worth having without its movement.
fn keep_track(conn: &rusqlite::Connection, found: &ImportedMatch) {
    if found.source != ImportSource::Replay {
        return;
    }
    if let Err(error) = tracks::save_track(conn, &found.source_id, found.track.as_ref()) {
        tracing::warn!(%error, "Could not save the movement of a match");
    }
}

/// Id of the match in the `matches` table. Without the one the game gives, one
/// that comes out the same on every device, so that syncing does not repeat it.
fn guid_of(found: &ImportedMatch) -> String {
    found
        .guid
        .clone()
        .unwrap_or_else(|| format!("{}-{}", found.source.key(), found.source_id.to_lowercase()))
}

/// The match of the history that `found` is another recording of.
fn find_same_match(conn: &rusqlite::Connection, found: &ImportedMatch) -> AppResult<Option<i64>> {
    let guid = guid_of(found);
    let same = conn
        .query_row(
            "SELECT id FROM matches WHERE guid IN (?1, ?2)
             UNION ALL
             SELECT match_id FROM imported_matches
             WHERE recording_id = ?3 AND match_id IS NOT NULL",
            params![guid.to_uppercase(), guid.to_lowercase(), found.recording_id],
            |row| row.get(0),
        )
        .optional()?;
    if same.is_some() {
        return Ok(same);
    }

    // No id in common: it has to be the same score, at the same time, with the
    // same people. The game's own id tells imported matches apart for certain;
    // the ones the app recorded get the benefit of the doubt.
    let slack = if found.time_approximate { 14 * 60 } else { 3 };
    let mut stmt = conn.prepare_cached(
        "SELECT id, start_time, end_time FROM matches m
         WHERE start_time >= ?1 AND start_time <= ?2 AND score_blue = ?3 AND score_orange = ?4
           AND end_time IS NOT NULL
           AND NOT (?5 AND guid NOT LIKE '%-%' AND EXISTS (
               SELECT 1 FROM imported_matches i WHERE i.match_id = m.id AND i.created = 1))",
    )?;
    let candidates = stmt
        .query_map(
            params![
                (found.start_time - Duration::minutes(slack + 60)).to_rfc3339(),
                (found.end_time + Duration::minutes(slack)).to_rfc3339(),
                found.score_blue,
                found.score_orange,
                found.guid.is_some()
            ],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?
        .collect::<Result<Vec<(i64, String, String)>, _>>()?;
    for (match_id, start, end) in candidates {
        let at_the_same_time = [(start, found.start_time), (end, found.end_time)]
            .iter()
            .any(|(there, here)| {
                DateTime::parse_from_rfc3339(there)
                    .is_ok_and(|there| is_close(there.to_utc(), *here, found.time_approximate))
            });
        if at_the_same_time && is_same_roster(conn, match_id, found)? {
            return Ok(Some(match_id));
        }
    }
    Ok(None)
}

/// Within three minutes. A time without its zone can also be any number of
/// quarters of an hour away, which is where time zones sit.
fn is_close(there: DateTime<Utc>, here: DateTime<Utc>, any_zone: bool) -> bool {
    let apart = (there - here).num_seconds().abs();
    if any_zone {
        apart <= 14 * 3600 && (apart + 180) % 900 <= 360
    } else {
        apart <= 180
    }
}

/// Whether most players of both are the same. Half is not enough: friends who
/// queue together play one match after another against different people.
fn is_same_roster(
    conn: &rusqlite::Connection,
    match_id: i64,
    found: &ImportedMatch,
) -> AppResult<bool> {
    let mut stmt = conn.prepare_cached(
        "SELECT p.primary_id, p.name FROM match_players mp
         JOIN players p ON p.id = mp.player_id WHERE mp.match_id = ?1",
    )?;
    let there = stmt
        .query_map(params![match_id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<Vec<(String, String)>, _>>()?;
    let shared = there
        .iter()
        .filter(|(primary_id, name)| {
            let uid = uid_of(primary_id);
            // By name too: sources disagree on the ids of PlayStation accounts.
            found
                .players
                .iter()
                .any(|player| uid.as_ref() == Some(&player.account.uid) || player.name == *name)
        })
        .count();
    Ok(shared * 2 > there.len().max(found.players.len()))
}

/// Writes down that a recording was read, and what came out of it.
fn remember(
    conn: &rusqlite::Connection,
    source: ImportSource,
    source_id: &str,
    saved: Option<(&ImportedMatch, i64, Saved)>,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO imported_matches
            (source, source_id, recording_id, match_id, created, time_approximate, imported_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
         ON CONFLICT(source, source_id) DO UPDATE SET match_id = excluded.match_id",
        params![
            source.key(),
            source_id,
            saved.and_then(|(found, ..)| found.recording_id.as_deref()),
            saved.map(|(_, match_id, _)| match_id),
            saved.is_some_and(|(.., saved)| saved == Saved::Added),
            saved.is_some_and(|(found, ..)| found.time_approximate),
            Utc::now().to_rfc3339()
        ],
    )?;
    Ok(())
}

/// Marks a recording that gives no match, so nobody downloads it again.
pub fn remember_unusable(pool: &DbPool, source: ImportSource, source_id: &str) -> AppResult<()> {
    let conn = get_conn(pool)?;
    remember(&conn, source, source_id, None)
}

/// Ids of the recordings of `source` already dealt with.
pub fn imported_ids(pool: &DbPool, source: ImportSource) -> AppResult<HashSet<String>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare("SELECT source_id FROM imported_matches WHERE source = ?1")?;
    let ids = stmt
        .query_map(params![source.key()], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    Ok(ids)
}

/// What importing has put in the history so far.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportedTotals {
    /// Matches that were not there.
    pub added: i64,
    /// Matches the app had already recorded.
    pub linked: i64,
    pub oldest: Option<String>,
    pub newest: Option<String>,
}

pub fn imported_totals(pool: &DbPool) -> AppResult<ImportedTotals> {
    let conn = get_conn(pool)?;
    // A match can come from several sources: it counts once.
    let totals = conn.query_row(
        "SELECT COALESCE(SUM(created), 0), COALESCE(SUM(1 - created), 0),
                MIN(CASE WHEN created THEN start_time END),
                MAX(CASE WHEN created THEN start_time END)
         FROM (SELECT m.start_time, MAX(i.created) AS created
               FROM imported_matches i JOIN matches m ON m.id = i.match_id
               GROUP BY m.id)",
        [],
        |row| {
            Ok(ImportedTotals {
                added: row.get(0)?,
                linked: row.get(1)?,
                oldest: row.get(2)?,
                newest: row.get(3)?,
            })
        },
    )?;
    Ok(totals)
}

/// Where a match came from, for its page.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchOrigin {
    pub source: String,
    pub source_id: String,
    pub time_approximate: bool,
}

/// `None` for the matches the app recorded itself.
pub fn match_origin(pool: &DbPool, match_id: i64) -> AppResult<Option<MatchOrigin>> {
    let conn = get_conn(pool)?;
    let origin = conn
        .query_row(
            "SELECT source, source_id, time_approximate FROM imported_matches
             WHERE match_id = ?1 AND created = 1",
            params![match_id],
            |row| {
                Ok(MatchOrigin {
                    source: row.get(0)?,
                    source_id: row.get(1)?,
                    time_approximate: row.get(2)?,
                })
            },
        )
        .optional()?;
    Ok(origin)
}

/// Takes the imported matches back out of the history, and forgets they were
/// ever read. The ones the app recorded itself stay.
pub fn remove_imported_matches(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)?;
    let guids: Vec<String> = {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT m.guid FROM matches m
             JOIN imported_matches i ON i.match_id = m.id WHERE i.created = 1",
        )?;
        let rows = stmt.query_map([], |row| row.get(0))?;
        rows.collect::<Result<_, _>>()?
    };
    for guid in &guids {
        sync::enqueue_delete_conn(&tx, "match", guid, serde_json::json!({ "guid": guid }))?;
        tx.execute("DELETE FROM matches WHERE guid = ?1", params![guid])?;
    }
    tx.execute("DELETE FROM imported_matches", [])?;
    tx.execute(
        "DELETE FROM players
         WHERE id NOT IN (SELECT player_id FROM match_players)
           AND id NOT IN (SELECT player_id FROM friends)",
        [],
    )?;
    tx.commit()?;
    drop(conn);
    info!(removed = guids.len(), "Removed imported matches");

    let settings = crate::core::settings::get_settings(pool)?;
    rebuild_daily_rollups_for_identity(
        pool,
        &settings.local_identity_ids(),
        &identity_candidate_names(&settings),
    )?;
    Ok(guids.len())
}

const BALLCHASING_KEY: &str = "ballchasing_api_key";

/// The player's own ballchasing.com key. It is not part of `AppSettings`, so it
/// stays out of exports and of cloud sync.
pub fn ballchasing_key(pool: &DbPool) -> AppResult<Option<String>> {
    let conn = get_conn(pool)?;
    let key = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![BALLCHASING_KEY],
            |row| row.get(0),
        )
        .optional()?;
    Ok(key)
}

/// Saves the key, or forgets it.
pub fn set_ballchasing_key(pool: &DbPool, key: Option<&str>) -> AppResult<()> {
    let conn = get_conn(pool)?;
    match key {
        Some(key) => conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![BALLCHASING_KEY, key],
        )?,
        None => conn.execute(
            "DELETE FROM app_settings WHERE key = ?1",
            params![BALLCHASING_KEY],
        )?,
    };
    Ok(())
}

const REPLAYS_SEEN_UNTIL: &str = "replays_seen_until";

/// Replays older than this were already looked at. At first, the ones older
/// than the first match the app recorded: they cannot be of any of its own.
pub fn replays_seen_until(pool: &DbPool) -> AppResult<DateTime<Utc>> {
    let conn = get_conn(pool)?;
    let time: Option<String> = conn.query_row(
        "SELECT COALESCE(
            (SELECT value FROM app_settings WHERE key = ?1),
            (SELECT MIN(start_time) FROM matches
             WHERE id NOT IN (SELECT match_id FROM imported_matches
                              WHERE created = 1 AND match_id IS NOT NULL)))",
        params![REPLAYS_SEEN_UNTIL],
        |row| row.get(0),
    )?;
    let time = time.and_then(|time| DateTime::parse_from_rfc3339(&time).ok());
    Ok(time.map_or_else(Utc::now, |time| time.to_utc()))
}

pub fn set_replays_seen_until(pool: &DbPool, time: DateTime<Utc>) -> AppResult<()> {
    let conn = get_conn(pool)?;
    conn.execute(
        "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![REPLAYS_SEEN_UNTIL, time.to_rfc3339()],
    )?;
    Ok(())
}

/// Seasons of an account as rlstats.net shows them, with its latest ratings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SeasonHistory {
    pub account: String,
    /// The frontend writes and reads the contents; here only the number matters.
    pub seasons: Vec<SeasonRow>,
    pub ratings: Vec<RatingPoint>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SeasonRow {
    pub season: i32,
    pub data: serde_json::Value,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RatingPoint {
    pub playlist: String,
    /// RFC 3339, UTC.
    pub at: String,
    pub mmr: i32,
}

/// Adds to what was known of the account: a page only has the latest ratings.
pub fn save_season_history(pool: &DbPool, history: &SeasonHistory) -> AppResult<()> {
    let conn = get_conn(pool)?;
    let tx = Transaction::new_unchecked(&conn, TransactionBehavior::Immediate)?;
    for row in &history.seasons {
        tx.execute(
            "INSERT INTO season_history (account, season, data_json) VALUES (?1, ?2, ?3)
             ON CONFLICT(account, season) DO UPDATE SET data_json = excluded.data_json",
            params![history.account, row.season, row.data.to_string()],
        )?;
    }
    for point in &history.ratings {
        tx.execute(
            "INSERT INTO rating_history (account, playlist, rated_at, mmr)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(account, playlist, rated_at) DO UPDATE SET mmr = excluded.mmr",
            params![history.account, point.playlist, point.at, point.mmr],
        )?;
    }
    tx.commit()?;
    Ok(())
}

pub fn get_season_histories(pool: &DbPool) -> AppResult<Vec<SeasonHistory>> {
    let conn = get_conn(pool)?;
    let mut histories: Vec<SeasonHistory> = Vec::new();
    let mut seasons = conn.prepare(
        "SELECT account, season, data_json FROM season_history ORDER BY account, season DESC",
    )?;
    let mut rows = seasons.query([])?;
    while let Some(row) = rows.next()? {
        let account: String = row.get(0)?;
        if histories.last().is_none_or(|last| last.account != account) {
            histories.push(SeasonHistory {
                account,
                seasons: Vec::new(),
                ratings: Vec::new(),
            });
        }
        if let Some(history) = histories.last_mut() {
            history.seasons.push(SeasonRow {
                season: row.get(1)?,
                data: serde_json::from_str(&row.get::<_, String>(2)?)?,
            });
        }
    }
    let mut ratings = conn.prepare(
        "SELECT playlist, rated_at, mmr FROM rating_history WHERE account = ?1 ORDER BY rated_at",
    )?;
    for history in &mut histories {
        history.ratings = ratings
            .query_map(params![history.account], |row| {
                Ok(RatingPoint {
                    playlist: row.get(0)?,
                    at: row.get(1)?,
                    mmr: row.get(2)?,
                })
            })?
            .collect::<Result<_, _>>()?;
    }
    Ok(histories)
}

/// Forgets the seasons of an account.
pub fn delete_season_history(pool: &DbPool, account: &str) -> AppResult<()> {
    let conn = get_conn(pool)?;
    conn.execute(
        "DELETE FROM season_history WHERE account = ?1",
        params![account],
    )?;
    conn.execute(
        "DELETE FROM rating_history WHERE account = ?1",
        params![account],
    )?;
    Ok(())
}

const EPIC_TOTALS: &str = "epic_totals";

/// Totals of the account since it was created, from the report Epic sent.
pub fn epic_totals(pool: &DbPool) -> AppResult<Option<EpicTotals>> {
    let conn = get_conn(pool)?;
    let totals: Option<String> = conn
        .query_row(
            "SELECT value FROM app_settings WHERE key = ?1",
            params![EPIC_TOTALS],
            |row| row.get(0),
        )
        .optional()?;
    Ok(totals.map(|json| serde_json::from_str(&json)).transpose()?)
}

/// Saves the totals, or forgets them.
pub fn set_epic_totals(pool: &DbPool, totals: Option<&EpicTotals>) -> AppResult<()> {
    let conn = get_conn(pool)?;
    match totals {
        Some(totals) => conn.execute(
            "INSERT INTO app_settings (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![EPIC_TOTALS, serde_json::to_string(totals)?],
        )?,
        None => conn.execute(
            "DELETE FROM app_settings WHERE key = ?1",
            params![EPIC_TOTALS],
        )?,
    };
    Ok(())
}
