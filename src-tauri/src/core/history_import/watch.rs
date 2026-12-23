//! Notices the replays the player saves, and completes with each one the match
//! the app had recorded. Matches it did not record are left for the import the
//! player starts.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use chrono::{DateTime, Utc};

use super::job::{find_replays, read_file};
use super::{ImportSource, ImportedMatch};
use crate::core::storage::{self, DbPool, HistoryImporter};
use crate::error::AppResult;

/// The game may still be writing a file newer than this.
const SETTLED: Duration = Duration::from_secs(2);
/// A replay can be saved before the app closes its match.
const PATIENCE: Duration = Duration::from_secs(15 * 60);

#[derive(Default)]
pub struct ReplayWatcher {
    dealt_with: HashSet<PathBuf>,
    /// Read, but their match is not in the history yet.
    waiting: HashMap<PathBuf, ImportedMatch>,
    since: Option<DateTime<Utc>>,
    /// Ids of replays of the history whose movement is missing.
    incomplete: HashSet<String>,
}

impl ReplayWatcher {
    /// Looks for new replays. Returns the matches they completed.
    pub fn scan(&mut self, pool: &DbPool, folders: &[PathBuf]) -> AppResult<Vec<i64>> {
        let since = match self.since {
            Some(since) => since,
            None => {
                self.incomplete = storage::replays_without_track(pool)?;
                *self.since.insert(storage::replays_seen_until(pool)?)
            }
        };
        let files: Vec<(PathBuf, SystemTime)> = find_replays(folders)
            .into_iter()
            .filter(|file| !self.dealt_with.contains(file))
            .filter_map(|file| {
                let modified = std::fs::metadata(&file).ok()?.modified().ok()?;
                let is_new = DateTime::<Utc>::from(modified) > since;
                (is_new || self.incomplete.contains(&id_of(&file))).then_some((file, modified))
            })
            .collect();
        if files.is_empty() {
            return Ok(Vec::new());
        }

        let known = storage::imported_ids(pool, ImportSource::Replay)?;
        let importer = HistoryImporter::new(pool)?;
        let mut completed = Vec::new();
        let mut newest = since;
        for (file, modified) in files {
            let age = modified.elapsed().unwrap_or_default();
            if age < SETTLED {
                continue;
            }
            newest = newest.max(modified.into());
            let id = id_of(&file);
            if known.contains(&id) && !self.incomplete.remove(&id) {
                self.dealt_with.insert(file);
                continue;
            }
            let found = match self.waiting.remove(&file) {
                Some(found) => found,
                None => match read_file(&file) {
                    Ok(found) => found,
                    Err(_) => {
                        self.dealt_with.insert(file);
                        continue;
                    }
                },
            };
            match importer.link(pool, &found)? {
                Some(match_id) => {
                    completed.push(match_id);
                    self.dealt_with.insert(file);
                }
                None if age < PATIENCE => {
                    self.waiting.insert(file, found);
                }
                None => {
                    self.dealt_with.insert(file);
                }
            }
        }
        // The next time the app opens, only what is newer gets read.
        if self.waiting.is_empty() && newest > since {
            storage::set_replays_seen_until(pool, newest)?;
        }
        Ok(completed)
    }
}

/// The game names each replay after its id.
fn id_of(file: &Path) -> String {
    let name = file.file_stem().unwrap_or_default();
    name.to_string_lossy().to_uppercase()
}
