use crate::core::history_import::ballchasing::{Client, Refusal, API};
use crate::core::history_import::epic_report::{self, EpicTotals};
use crate::core::history_import::job::{
    find_replays, game_folders, ImportJob, ImportProgress, Origin,
};
use crate::core::storage::{self, ImportedTotals, MatchOrigin, SeasonHistory};
use crate::AppState;
use serde::Serialize;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, Runtime, State};

const PROGRESS_EVENT: &str = "history-import-progress";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryImportStatus {
    pub progress: ImportProgress,
    pub totals: ImportedTotals,
    /// Folders of this PC where the game saves replays.
    pub folders: Vec<PathBuf>,
    /// How many there are in them.
    pub replays: usize,
    pub has_ballchasing_key: bool,
}

#[tauri::command]
pub async fn get_history_import(
    state: State<'_, AppState>,
    job: State<'_, Arc<ImportJob>>,
) -> Result<HistoryImportStatus, String> {
    let pool = state.db_pool.clone();
    let progress = job.progress();
    tauri::async_runtime::spawn_blocking(move || {
        let folders = game_folders();
        Ok(HistoryImportStatus {
            progress,
            totals: storage::imported_totals(&pool)?,
            replays: find_replays(&folders).len(),
            folders,
            has_ballchasing_key: storage::ballchasing_key(&pool)?.is_some(),
        })
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
    .map_err(|e: crate::error::AppError| e.to_string())
}

/// Imports the replays of a folder, or of the ones the game saves to.
/// Comes back right away: `history-import-progress` tells how it goes.
#[tauri::command]
pub async fn import_replays<R: Runtime>(
    app: AppHandle<R>,
    folder: Option<PathBuf>,
) -> Result<(), String> {
    let folders = match folder {
        Some(folder) if folder.is_dir() => vec![folder],
        Some(_) => return Err("folderNotFound".into()),
        None => game_folders(),
    };
    start(app, Origin::Folders(folders));
    Ok(())
}

/// Imports from ballchasing.com with `key`, or with the one already saved.
#[tauri::command]
pub async fn import_ballchasing<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, AppState>,
    key: Option<String>,
) -> Result<(), String> {
    let new_key = key
        .map(|key| key.trim().to_string())
        .filter(|key| !key.is_empty());
    let key = match &new_key {
        Some(key) => key.clone(),
        None => storage::ballchasing_key(&state.db_pool)
            .map_err(|e| e.to_string())?
            .ok_or("invalidKey")?,
    };
    let client = Client::new(API, &key).map_err(|refusal| match refusal {
        Refusal::InvalidKey => "invalidKey",
        _ => "unreachable",
    })?;
    start(app, Origin::Ballchasing { client, new_key });
    Ok(())
}

fn start<R: Runtime>(app: AppHandle<R>, origin: Origin) {
    let pool = app.state::<AppState>().db_pool.clone();
    let job = app.state::<Arc<ImportJob>>().inner().clone();
    tauri::async_runtime::spawn(async move {
        job.run(&pool, origin, |progress| {
            let _ = app.emit(PROGRESS_EVENT, progress);
        })
        .await;
    });
}

#[tauri::command]
pub async fn stop_history_import(job: State<'_, Arc<ImportJob>>) -> Result<(), String> {
    job.stop();
    Ok(())
}

#[tauri::command]
pub async fn forget_ballchasing_key(state: State<'_, AppState>) -> Result<(), String> {
    storage::set_ballchasing_key(&state.db_pool, None).map_err(|e| e.to_string())
}

/// Takes every imported match out of the history. Returns how many there were.
#[tauri::command]
pub async fn remove_imported_matches(
    state: State<'_, AppState>,
    job: State<'_, Arc<ImportJob>>,
) -> Result<usize, String> {
    if job.progress().running {
        return Err("importRunning".into());
    }
    let pool = state.db_pool.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let removed = storage::remove_imported_matches(&pool)?;
        storage::remove_lost_tracks(&pool)?;
        Ok(removed)
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
    .map_err(|e: crate::error::AppError| e.to_string())
}

/// `None` when the app recorded the match itself.
#[tauri::command]
pub async fn get_match_origin(
    state: State<'_, AppState>,
    match_id: i64,
) -> Result<Option<MatchOrigin>, String> {
    storage::match_origin(&state.db_pool, match_id).map_err(|e| e.to_string())
}

/// The movement of a match, laid out like `Track::plain`. Empty when nobody
/// saved its replay.
#[tauri::command]
pub async fn get_match_track(
    state: State<'_, AppState>,
    match_id: i64,
) -> Result<Response, String> {
    let pool = state.db_pool.clone();
    let track = tauri::async_runtime::spawn_blocking(move || {
        let track = storage::match_track(&pool, match_id).map_err(|e| e.to_string())?;
        track.map_or(Ok(Vec::new()), |track| {
            track.plain().map_err(|e| e.to_string())
        })
    })
    .await
    .map_err(|e| format!("task join error: {e}"))??;
    Ok(Response::new(track))
}

#[tauri::command]
pub async fn get_season_histories(
    state: State<'_, AppState>,
) -> Result<Vec<SeasonHistory>, String> {
    storage::get_season_histories(&state.db_pool).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_season_history(
    state: State<'_, AppState>,
    history: SeasonHistory,
) -> Result<(), String> {
    storage::save_season_history(&state.db_pool, &history).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn delete_season_history(
    state: State<'_, AppState>,
    account: String,
) -> Result<(), String> {
    storage::delete_season_history(&state.db_pool, &account).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_epic_totals(state: State<'_, AppState>) -> Result<Option<EpicTotals>, String> {
    storage::epic_totals(&state.db_pool).map_err(|e| e.to_string())
}

/// Reads the PDF Epic sent the player and keeps its totals.
#[tauri::command]
pub async fn save_epic_report(state: State<'_, AppState>, pdf: Vec<u8>) -> Result<(), String> {
    let pool = state.db_pool.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let totals = epic_report::read(&pdf).ok_or("notAReport")?;
        storage::set_epic_totals(&pool, Some(&totals)).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub async fn delete_epic_totals(state: State<'_, AppState>) -> Result<(), String> {
    storage::set_epic_totals(&state.db_pool, None).map_err(|e| e.to_string())
}
