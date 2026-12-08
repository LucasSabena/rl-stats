//! Daily database backups and restore staging.

use super::*;

/// Creates a consistent database snapshot if the newest backup is older than
/// `min_age_hours`. Returns the created file path, if any.
pub fn ensure_daily_backup(
    pool: &DbPool,
    app_dir: &Path,
    profile_id: &str,
    min_age_hours: i64,
) -> AppResult<Option<std::path::PathBuf>> {
    let dir = app_dir.join("backups");
    std::fs::create_dir_all(&dir).map_err(|e| AppError::IoError(e.to_string()))?;

    // Per-profile: a shared "newest file" check meant the second profile
    // never got its own backup (the first profile's fresh snapshot blocked
    // it), which is exactly what made the 2.16.0 retention incident worse.
    let prefix = format!("auto-{profile_id}-");
    let is_this_profile = |path: &std::path::Path| {
        path.file_name()
            .map(|name| name.to_string_lossy().starts_with(&prefix))
            .unwrap_or(false)
    };

    let newest = std::fs::read_dir(&dir)
        .map_err(|e| AppError::IoError(e.to_string()))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "sqlite"))
        .filter(|path| is_this_profile(path))
        .filter_map(|path| {
            let modified = std::fs::metadata(&path).ok()?.modified().ok()?;
            Some((modified, path))
        })
        .max_by_key(|(modified, _)| *modified);

    if let Some((modified, _)) = &newest {
        let age = std::time::SystemTime::now()
            .duration_since(*modified)
            .unwrap_or_default();
        if age < std::time::Duration::from_secs((min_age_hours.max(1) as u64) * 3600) {
            return Ok(None);
        }
    }

    let file = dir.join(format!(
        "{}{}.sqlite",
        prefix,
        Utc::now().format("%Y%m%d-%H%M%S")
    ));
    let conn = get_conn(pool)?;
    conn.execute("VACUUM INTO ?1", params![file.to_string_lossy()])
        .map_err(|e| AppError::StorageError(e.to_string()))?;

    // Keep the five most recent backups OF THIS PROFILE; other profiles'
    // snapshots are untouched.
    let mut backups: Vec<std::path::PathBuf> = std::fs::read_dir(&dir)
        .map_err(|e| AppError::IoError(e.to_string()))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "sqlite"))
        .filter(|path| is_this_profile(path))
        .collect();
    backups.sort();
    while backups.len() > 5 {
        let oldest = backups.remove(0);
        let _ = std::fs::remove_file(oldest);
    }

    info!(path = %file.display(), "Daily database backup created");
    Ok(Some(file))
}

/// One database backup file offered for restore.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseBackupInfo {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_at: Option<String>,
    /// Profile the snapshot belongs to, when the filename carries it
    /// (`None` for backups created before 2.16.2).
    pub profile_id: Option<String>,
    /// Player name stored inside the snapshot, so the user can tell which
    /// account it holds before restoring.
    pub player_name: Option<String>,
    /// How many matches the snapshot holds. The whole point of restoring is
    /// recovering deleted rows, so show the size of the prize up front.
    pub match_count: Option<i64>,
}

/// Reads the player name stored in a backup without migrating or locking it.
pub(super) fn backup_player_name(path: &std::path::Path) -> Option<String> {
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(path, flags).ok()?;
    conn.query_row(
        "SELECT value FROM app_settings WHERE key = 'player_name'",
        [],
        |row| row.get::<_, String>(0),
    )
    .ok()
    .filter(|name| !name.trim().is_empty())
}

/// Counts the matches stored in a backup (read-only).
pub(super) fn backup_match_count(path: &std::path::Path) -> Option<i64> {
    let flags =
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(path, flags).ok()?;
    conn.query_row("SELECT COUNT(*) FROM matches", [], |row| row.get(0))
        .ok()
}

/// Parses `auto-<profile>-<YYYYMMDD>-<HHMMSS>.sqlite` into its profile id.
///
/// Legacy names (`auto-<YYYYMMDD>-<HHMMSS>.sqlite`) carry no profile: the
/// trailing date/time pair distinguishes them so `auto-20260911-...` is not
/// mistaken for profile `20260911`.
pub(crate) fn backup_profile_id(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".sqlite")?;
    let rest = stem.strip_prefix("auto-")?;
    let segments: Vec<&str> = rest.split('-').collect();
    let is_date = |s: &str| s.len() == 8 && s.chars().all(|c| c.is_ascii_digit());
    let is_time = |s: &str| s.len() == 6 && s.chars().all(|c| c.is_ascii_digit());
    if segments.len() >= 3 {
        let tail = &segments[segments.len() - 2..];
        if is_date(tail[0]) && is_time(tail[1]) {
            let profile = segments[..segments.len() - 2].join("-");
            if !profile.is_empty() {
                return Some(profile);
            }
        }
    }
    None
}

/// Lists `*.sqlite` backups (newest first, capped at 20).
pub fn list_database_backups(app_dir: &Path) -> AppResult<Vec<DatabaseBackupInfo>> {
    let dir = app_dir.join("backups");
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut backups: Vec<DatabaseBackupInfo> = std::fs::read_dir(&dir)
        .map_err(|e| AppError::IoError(e.to_string()))?
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| path.extension().is_some_and(|ext| ext == "sqlite"))
        .filter_map(|path| {
            let metadata = std::fs::metadata(&path).ok()?;
            let name = path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default();
            let modified = metadata
                .modified()
                .ok()
                .map(chrono::DateTime::<Utc>::from)
                .map(|dt| dt.to_rfc3339());
            Some(DatabaseBackupInfo {
                profile_id: backup_profile_id(&name),
                player_name: backup_player_name(&path),
                match_count: backup_match_count(&path),
                name,
                path: path.to_string_lossy().into_owned(),
                size_bytes: metadata.len(),
                modified_at: modified,
            })
        })
        .collect();
    backups.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
    backups.truncate(20);
    Ok(backups)
}

/// Copies a backup into place for the next launch.
///
/// Replacing the live SQLite file while the connection pool is open is unsafe,
/// so the swap happens at startup: this only stages `restore_pending.sqlite`.
pub fn stage_database_restore(app_dir: &Path, backup_path: &Path) -> AppResult<()> {
    let backups_dir = app_dir.join("backups");
    let canonical_backups = std::fs::canonicalize(&backups_dir)
        .map_err(|e| AppError::IoError(format!("No se pudo abrir la carpeta de copias: {e}")))?;
    let canonical_backup = std::fs::canonicalize(backup_path)
        .map_err(|e| AppError::IoError(format!("No se encontró la copia: {e}")))?;
    if !canonical_backup.starts_with(&canonical_backups) {
        return Err(AppError::ConfigError(
            "La copia debe estar dentro de la carpeta de backups.".into(),
        ));
    }
    if canonical_backup
        .extension()
        .is_none_or(|ext| ext != "sqlite")
    {
        return Err(AppError::ConfigError(
            "El archivo seleccionado no es una copia de la base de datos.".into(),
        ));
    }

    std::fs::copy(&canonical_backup, app_dir.join("restore_pending.sqlite"))
        .map_err(|e| AppError::IoError(e.to_string()))?;
    Ok(())
}

/// Applies a staged restore, if any. Called before the pool opens.
///
/// The previous database is moved into `backups/pre-restore-*.sqlite`, never
/// deleted, so a restore can itself be undone.
pub fn apply_pending_restore(app_dir: &Path, db_path: &Path) -> AppResult<bool> {
    let pending = app_dir.join("restore_pending.sqlite");
    if !pending.exists() {
        return Ok(false);
    }

    let backups_dir = app_dir.join("backups");
    std::fs::create_dir_all(&backups_dir).map_err(|e| AppError::IoError(e.to_string()))?;

    if db_path.exists() {
        let stamp = Utc::now().format("%Y%m%d-%H%M%S");
        let previous = backups_dir.join(format!("pre-restore-{stamp}.sqlite"));
        std::fs::rename(db_path, &previous).map_err(|e| AppError::IoError(e.to_string()))?;
    }
    for suffix in ["-wal", "-shm"] {
        let sidecar = std::path::PathBuf::from(format!("{}{}", db_path.display(), suffix));
        if sidecar.exists() {
            let _ = std::fs::remove_file(sidecar);
        }
    }
    std::fs::rename(&pending, db_path).map_err(|e| AppError::IoError(e.to_string()))?;
    info!(db_path = %db_path.display(), "Restored database from backup");
    Ok(true)
}
