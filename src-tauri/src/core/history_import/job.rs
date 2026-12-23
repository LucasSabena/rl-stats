//! The import itself, which runs in the background: thousands of matches from
//! ballchasing.com take hours, because the site limits the calls per hour.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use chrono::{DateTime, Local, Utc};
use serde::Serialize;
use tokio::sync::Notify;
use tokio::task::spawn_blocking;
use tokio::time::sleep;
use tracing::{info, warn};

use super::ballchasing::{search_id, Client, Refusal};
use super::replay::read_replay;
use super::{ImportSource, ImportedMatch, Unusable};
use crate::core::settings::get_settings;
use crate::core::storage::{self, DbPool, HistoryImporter, Saved};
use crate::error::AppError;

/// Replays the site fails to give in a row before giving up on it.
const FAILURES_IN_A_ROW: u32 = 3;
const SHOW_EVERY: Duration = Duration::from_millis(200);

pub enum Origin {
    /// Folders with replays, searched all the way down.
    Folders(Vec<PathBuf>),
    Ballchasing {
        client: Client,
        /// To remember once the site accepts it.
        new_key: Option<String>,
    },
}

/// How the import is going, or how the last one went.
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub source: Option<ImportSource>,
    pub running: bool,
    /// New recordings found, and how many were read.
    pub total: usize,
    pub done: usize,
    pub added: usize,
    /// Matches the history already had.
    pub linked: usize,
    /// Training, bots, matches left halfway, damaged files.
    pub unusable: usize,
    /// None of the player's accounts is in them.
    pub not_mine: usize,
    /// Accounts that may be the player's too, most likely first.
    pub other_accounts: Vec<OtherAccount>,
    /// The site asked to stop calling until then.
    pub waiting_until: Option<DateTime<Utc>>,
    pub error: Option<ImportError>,
}

/// Who recorded matches the player is not in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OtherAccount {
    pub primary_id: String,
    pub name: String,
    /// `0` for the owner of the ballchasing.com key.
    pub matches: usize,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ImportError {
    InvalidKey,
    /// The site restricted the account.
    Blocked,
    Unreachable,
    Storage,
}

impl From<AppError> for ImportError {
    fn from(error: AppError) -> Self {
        warn!(%error, "Could not save an imported match");
        Self::Storage
    }
}

impl From<Refusal> for ImportError {
    fn from(refusal: Refusal) -> Self {
        warn!(?refusal, "ballchasing.com did not answer");
        match refusal {
            Refusal::InvalidKey => Self::InvalidKey,
            Refusal::Blocked => Self::Blocked,
            _ => Self::Unreachable,
        }
    }
}

/// One at a time.
#[derive(Default)]
pub struct ImportJob {
    progress: Mutex<ImportProgress>,
    stop: Notify,
}

impl ImportJob {
    pub fn progress(&self) -> ImportProgress {
        self.lock().clone()
    }

    /// What was saved stays, and the next import goes on from there.
    pub fn stop(&self) {
        self.stop.notify_waiters();
    }

    /// Runs an import to its end. `show` gets each step of it.
    /// Does nothing when there is another one running.
    pub async fn run(
        &self,
        pool: &DbPool,
        origin: Origin,
        show: impl Fn(ImportProgress) + Send + Sync,
    ) {
        {
            let mut progress = self.lock();
            if progress.running {
                return;
            }
            *progress = ImportProgress {
                source: Some(match origin {
                    Origin::Folders(_) => ImportSource::Replay,
                    Origin::Ballchasing { .. } => ImportSource::Ballchasing,
                }),
                running: true,
                ..Default::default()
            };
        }
        let mut run = Run {
            job: self,
            pool,
            show: &show,
            shown: None,
            others: HashMap::new(),
        };
        run.update(|_| {});
        let result = tokio::select! {
            result = run.import(origin) => result,
            () = self.stop.notified() => Ok(()),
        };
        run.update(|progress| {
            progress.running = false;
            progress.waiting_until = None;
            progress.error = result.err();
        });
        info!(
            added = self.progress().added,
            ?result,
            "Import of past matches ended"
        );
    }

    fn lock(&self) -> MutexGuard<'_, ImportProgress> {
        self.progress.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

struct Run<'a> {
    job: &'a ImportJob,
    pool: &'a DbPool,
    show: &'a (dyn Fn(ImportProgress) + Send + Sync),
    shown: Option<Instant>,
    others: HashMap<String, OtherAccount>,
}

impl Run<'_> {
    /// Changes the progress. Whoever watches does not get every match, only
    /// what the eye can follow.
    fn update(&mut self, change: impl FnOnce(&mut ImportProgress)) {
        let progress = {
            let mut progress = self.job.lock();
            change(&mut progress);
            progress.clone()
        };
        let just_shown = self.shown.is_some_and(|at| at.elapsed() < SHOW_EVERY);
        if !just_shown || !progress.running || progress.waiting_until.is_some() {
            self.shown = Some(Instant::now());
            (self.show)(progress);
        }
    }

    async fn import(&mut self, origin: Origin) -> Result<(), ImportError> {
        match origin {
            Origin::Folders(folders) => self.import_folders(folders).await,
            Origin::Ballchasing { client, new_key } => {
                self.import_ballchasing(&client, new_key).await
            }
        }
    }

    async fn import_folders(&mut self, folders: Vec<PathBuf>) -> Result<(), ImportError> {
        let mut known = storage::imported_ids(self.pool, ImportSource::Replay)?;
        let mut importer = HistoryImporter::new(self.pool)?;
        let mut files = spawn_blocking(move || find_replays(&folders))
            .await
            .unwrap_or_default();
        // The game names each replay after its id.
        files.retain(|file| {
            let name = file.file_stem().unwrap_or_default();
            !known.contains(&name.to_string_lossy().to_uppercase())
        });
        self.update(|progress| progress.total = files.len());
        for file in files {
            let read = spawn_blocking(move || read_file(&file))
                .await
                .unwrap_or(Err(Unusable::Unreadable));
            match read {
                Ok(found) if !known.insert(found.source_id.clone()) => {}
                Ok(found) => self.save(&mut importer, &found)?,
                Err(_) => self.update(|progress| progress.unusable += 1),
            }
            self.update(|progress| progress.done += 1);
        }
        Ok(())
    }

    async fn import_ballchasing(
        &mut self,
        client: &Client,
        new_key: Option<String>,
    ) -> Result<(), ImportError> {
        let owner = self.call(client, || client.owner()).await?;
        if new_key.is_some() {
            storage::set_ballchasing_key(self.pool, new_key.as_deref())?;
        }
        let accounts = get_settings(self.pool)?.local_identity_ids();
        let owner = OtherAccount {
            primary_id: format!("Steam|{}|0", owner.steam_id),
            name: owner.name,
            matches: 0,
        };
        if !accounts.contains(&owner.primary_id) {
            self.suggest(owner);
        }

        let mut known = storage::imported_ids(self.pool, ImportSource::Ballchasing)?;
        let mut ids = Vec::new();
        for account in accounts.iter().filter_map(|account| search_id(account)) {
            let mut next = Some(client.search(&account));
            while let Some(url) = next {
                let page = self.call(client, || client.page(&url)).await?;
                ids.extend(
                    page.list
                        .into_iter()
                        .map(|listed| listed.id)
                        .filter(|id| known.insert(id.clone())),
                );
                next = page.next;
                self.update(|progress| progress.total = ids.len());
            }
        }

        let mut importer = HistoryImporter::new(self.pool)?;
        let mut failures = 0;
        for id in ids {
            match self.call(client, || client.replay(&id)).await {
                Ok(replay) if replay.is_pending() => {}
                Ok(replay) => match replay.read(&Local) {
                    Ok(found) => self.save(&mut importer, &found)?,
                    Err(_) => {
                        storage::remember_unusable(self.pool, ImportSource::Ballchasing, &id)?;
                        self.update(|progress| progress.unusable += 1);
                    }
                },
                Err(Refusal::Gone) => {}
                // One broken replay must not leave out all the older ones.
                Err(Refusal::Unreachable(why)) if failures + 1 < FAILURES_IN_A_ROW => {
                    warn!(id, why, "Skipped a replay of ballchasing.com");
                    failures += 1;
                    self.update(|progress| progress.done += 1);
                    continue;
                }
                Err(refusal) => return Err(refusal.into()),
            }
            failures = 0;
            self.update(|progress| progress.done += 1);
        }
        Ok(())
    }

    /// Asks the site something, at the pace it allows.
    async fn call<T, F>(&mut self, client: &Client, ask: impl Fn() -> F) -> Result<T, Refusal>
    where
        F: Future<Output = Result<T, Refusal>>,
    {
        let mut attempt = 1;
        loop {
            sleep(client.pause).await;
            match ask().await {
                Err(Refusal::TooMany(wait)) => {
                    self.update(|progress| progress.waiting_until = Some(Utc::now() + wait));
                    sleep(wait).await;
                    self.update(|progress| progress.waiting_until = None);
                }
                Err(Refusal::Unreachable(_)) if attempt < 3 => {
                    sleep(client.pause * 5 * attempt).await;
                    attempt += 1;
                }
                answer => return answer,
            }
        }
    }

    fn save(
        &mut self,
        importer: &mut HistoryImporter,
        found: &ImportedMatch,
    ) -> Result<(), ImportError> {
        match importer.save(self.pool, found)? {
            Saved::Added => self.update(|progress| progress.added += 1),
            Saved::Linked => self.update(|progress| progress.linked += 1),
            Saved::NotMine => {
                self.update(|progress| progress.not_mine += 1);
                let recorder = found
                    .players
                    .iter()
                    .find(|player| found.recorder.as_deref() == Some(player.name.as_str()));
                if let Some(player) = recorder {
                    self.suggest(OtherAccount {
                        primary_id: player.account.primary_id(),
                        name: player.name.clone(),
                        matches: 1,
                    });
                }
            }
        }
        Ok(())
    }

    fn suggest(&mut self, account: OtherAccount) {
        match self.others.get_mut(&account.primary_id) {
            Some(known) => known.matches += account.matches,
            None => {
                self.others.insert(account.primary_id.clone(), account);
            }
        }
        let mut others: Vec<OtherAccount> = self.others.values().cloned().collect();
        others.sort_by_key(|other| std::cmp::Reverse(other.matches));
        others.truncate(5);
        self.update(|progress| progress.other_accounts = others);
    }
}

pub(super) fn read_file(file: &Path) -> Result<ImportedMatch, Unusable> {
    let data = std::fs::read(file).map_err(|error| {
        warn!(file = %file.display(), %error, "Could not open a replay");
        Unusable::Unreadable
    })?;
    read_replay(&data, &Local)
}

pub fn find_replays(folders: &[PathBuf]) -> Vec<PathBuf> {
    let mut pending = folders.to_vec();
    let mut files = Vec::new();
    while let Some(folder) = pending.pop() {
        let Ok(entries) = std::fs::read_dir(&folder) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            // Links are neither: following them could go round in circles.
            match entry.file_type() {
                Ok(kind) if kind.is_dir() => pending.push(path),
                Ok(kind) if kind.is_file() && has_replay_extension(&path) => files.push(path),
                _ => {}
            }
        }
    }
    files.sort();
    files
}

fn has_replay_extension(path: &Path) -> bool {
    path.extension()
        .is_some_and(|extension| extension.eq_ignore_ascii_case("replay"))
}

/// Folders where the game saves replays, one per store. Only the ones there are.
pub fn game_folders() -> Vec<PathBuf> {
    let Some(documents) = dirs::document_dir() else {
        return Vec::new();
    };
    let saves = documents.join("My Games/Rocket League/TAGame");
    ["Demos", "DemosEpic"]
        .iter()
        .map(|folder| saves.join(folder))
        .filter(|folder| folder.is_dir())
        .collect()
}
