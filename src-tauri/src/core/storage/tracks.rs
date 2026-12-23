//! The movement of each match, one small file per replay next to the database.
//!
//! Outside of it on purpose: the daily backups copy the database five times
//! over, and a track can be made again from its replay.

use super::*;
use crate::core::history_import::track::Track;
use crate::core::history_import::uid_of;
use std::path::PathBuf;

/// Folder with the tracks of the profile that keeps its data in `db_path`.
pub fn tracks_folder(db_path: &Path) -> PathBuf {
    db_path.with_extension("tracks")
}

fn folder_of(conn: &rusqlite::Connection) -> Option<PathBuf> {
    let path = conn.path().filter(|path| !path.is_empty())?;
    Some(tracks_folder(Path::new(path)))
}

fn file_of(folder: &Path, source_id: &str) -> Option<PathBuf> {
    // It comes from inside a file somebody else may have written.
    let is_name = !source_id.is_empty() && source_id.bytes().all(|b| b.is_ascii_alphanumeric());
    is_name.then(|| folder.join(format!("{source_id}.track")))
}

/// Without a track it leaves an empty file, so that nobody reads the replay
/// again to look for one.
pub(super) fn save_track(
    conn: &rusqlite::Connection,
    source_id: &str,
    track: Option<&Track>,
) -> AppResult<()> {
    let Some(folder) = folder_of(conn) else {
        return Ok(());
    };
    let Some(file) = file_of(&folder, source_id) else {
        return Ok(());
    };
    let io = |error: std::io::Error| AppError::IoError(error.to_string());
    std::fs::create_dir_all(&folder).map_err(io)?;
    // Whole or not at all, also when the PC turns off halfway.
    let unfinished = file.with_extension("part");
    let data = track.map_or(Ok(Vec::new()), Track::pack).map_err(io)?;
    std::fs::write(&unfinished, data).map_err(io)?;
    std::fs::rename(&unfinished, &file).map_err(io)
}

fn read_track(folder: &Path, source_id: &str) -> Option<Track> {
    let file = file_of(folder, source_id)?;
    let data = std::fs::read(&file).ok().filter(|data| !data.is_empty())?;
    Track::unpack(&data)
        .map_err(|error| tracing::warn!(file = %file.display(), %error, "Could not read a track"))
        .ok()
}

/// The movement of a match, when somebody saved its replay.
pub fn match_track(pool: &DbPool, match_id: i64) -> AppResult<Option<Track>> {
    let conn = get_conn(pool)?;
    let Some(folder) = folder_of(&conn) else {
        return Ok(None);
    };
    let mut stmt = conn.prepare_cached(
        "SELECT source_id FROM imported_matches WHERE match_id = ?1 AND source = 'replay'",
    )?;
    let ids = stmt
        .query_map(params![match_id], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids.iter().find_map(|id| read_track(&folder, id)))
}

/// Cells of a [`PositionHeat`], along and across the pitch.
pub const HEAT_COLUMNS: usize = 52;
pub const HEAT_ROWS: usize = 42;
/// Half the pitch in game units, with some room for the goals.
const HEAT_LENGTH: f32 = 5200.0;
const HEAT_WIDTH: f32 = 4200.0;

/// Where a player spends their time, always attacking to the right.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PositionHeat {
    pub matches: usize,
    pub columns: usize,
    pub rows: usize,
    /// Seconds in each cell, row by row.
    pub seconds: Vec<f32>,
}

/// Adds up the matches with a replay among the ones that pass the filters.
pub fn position_heat(
    pool: &DbPool,
    player_ids: &[String],
    start: &str,
    end: &str,
    playlist: Option<&str>,
    match_type: Option<&str>,
) -> AppResult<PositionHeat> {
    let mut heat = PositionHeat {
        columns: HEAT_COLUMNS,
        rows: HEAT_ROWS,
        ..Default::default()
    };
    let conn = get_conn(pool)?;
    let Some(folder) = folder_of(&conn) else {
        return Ok(heat);
    };
    let (from, until) = local_day_range_utc_bounds(Some(start), Some(end));
    let mut stmt = conn.prepare(
        "SELECT m.id, i.source_id FROM matches m
         JOIN imported_matches i ON i.match_id = m.id AND i.source = 'replay'
         WHERE m.start_time >= ?1 AND m.start_time < ?2
           AND (?3 IS NULL OR m.playlist = ?3 COLLATE NOCASE)
           AND (?4 IS NULL OR m.match_type = ?4 COLLATE NOCASE)
         ORDER BY m.id",
    )?;
    let recordings = stmt
        .query_map(params![from, until, playlist, match_type], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })?
        .collect::<Result<Vec<(i64, String)>, _>>()?;
    drop(stmt);
    drop(conn);

    let me: Vec<String> = player_ids.iter().filter_map(|id| uid_of(id)).collect();
    let mut samples = vec![0f32; HEAT_COLUMNS * HEAT_ROWS];
    let mut counted = None;
    for (match_id, source_id) in recordings {
        // Two players can save the same match.
        if counted == Some(match_id) {
            continue;
        }
        let Some(track) = read_track(&folder, &source_id) else {
            continue;
        };
        let Some(player) = me.iter().find_map(|uid| track.player_with(uid)) else {
            continue;
        };
        counted = Some(match_id);
        heat.matches += 1;
        let forward = if track.players[player].team == 0 {
            1.0
        } else {
            -1.0
        };
        let second = 1.0 / track.hz as f32;
        for (x, y) in track.positions(player).flatten() {
            let column = cell(f32::from(y) * forward, HEAT_LENGTH, HEAT_COLUMNS);
            let row = cell(-f32::from(x) * forward, HEAT_WIDTH, HEAT_ROWS);
            samples[row * HEAT_COLUMNS + column] += second;
        }
    }
    heat.seconds = samples
        .iter()
        .map(|seconds| (seconds * 10.0).round() / 10.0)
        .collect();
    Ok(heat)
}

fn cell(at: f32, half: f32, cells: usize) -> usize {
    let along = (at + half) / (2.0 * half) * cells as f32;
    (along.max(0.0) as usize).min(cells - 1)
}

/// Replays of matches in the history that were read before tracks existed, or
/// whose track is gone.
pub fn replays_without_track(pool: &DbPool) -> AppResult<HashSet<String>> {
    let conn = get_conn(pool)?;
    let Some(folder) = folder_of(&conn) else {
        return Ok(HashSet::new());
    };
    let mut stmt = conn.prepare(
        "SELECT source_id FROM imported_matches WHERE source = 'replay' AND match_id IS NOT NULL",
    )?;
    let ids = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids
        .into_iter()
        .filter(|id| file_of(&folder, id).is_some_and(|file| !file.exists()))
        .collect())
}

/// Deletes the tracks whose match is no longer in the history.
pub fn remove_lost_tracks(pool: &DbPool) -> AppResult<usize> {
    let conn = get_conn(pool)?;
    let Some(folder) = folder_of(&conn) else {
        return Ok(0);
    };
    let Ok(entries) = std::fs::read_dir(&folder) else {
        return Ok(0);
    };
    let mut stmt = conn.prepare(
        "SELECT source_id FROM imported_matches WHERE source = 'replay' AND match_id IS NOT NULL",
    )?;
    let kept: HashSet<String> = stmt
        .query_map([], |row| row.get(0))?
        .collect::<Result<_, _>>()?;
    let mut removed = 0;
    for path in entries.flatten().map(|entry| entry.path()) {
        let name = path.file_stem().unwrap_or_default().to_string_lossy();
        let is_track = path
            .extension()
            .is_some_and(|extension| extension == "track");
        if !(is_track && kept.contains(name.as_ref())) && std::fs::remove_file(&path).is_ok() {
            removed += 1;
        }
    }
    if removed > 0 {
        info!(removed, "Removed tracks of deleted matches");
    }
    Ok(removed)
}
