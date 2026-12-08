//! Friends list.

use super::*;

// ─── Friends ─────────────────────────────────────────────────────────────────

#[derive(Clone, Debug, Serialize)]
pub struct FriendRecord {
    pub id: i64,
    pub player_id: i64,
    pub primary_id: String,
    pub name: String,
    pub tag: Option<String>,
    pub created_at: String,
}

pub fn add_friend(pool: &DbPool, player_id: i64, tag: Option<&str>) -> AppResult<()> {
    let conn = get_conn(pool)?;
    add_friend_conn(&conn, player_id, tag)
}

/// Connection-scoped friend insert. Used by the pool wrapper above and by the
/// transactional JSON import.
pub(crate) fn add_friend_conn(
    conn: &rusqlite::Connection,
    player_id: i64,
    tag: Option<&str>,
) -> AppResult<()> {
    conn.execute(
        "INSERT INTO friends (player_id, tag, created_at) VALUES (?1, ?2, datetime('now')) ON CONFLICT(player_id) DO UPDATE SET tag = excluded.tag",
        params![player_id, tag],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    sync::enqueue_upsert_conn(
        conn,
        "friend",
        &player_id.to_string(),
        serde_json::json!({
            "player_id": player_id,
            "player_primary_id": player_primary_id_for_id_conn(conn, player_id)?,
        }),
    )?;
    Ok(())
}

pub fn remove_friend(pool: &DbPool, player_id: i64) -> AppResult<()> {
    let conn = get_conn(pool)?;
    sync::enqueue_delete_conn(
        &conn,
        "friend",
        &player_id.to_string(),
        serde_json::json!({
            "player_id": player_id,
            "player_primary_id": player_primary_id_for_id_conn(&conn, player_id)?,
        }),
    )?;
    conn.execute(
        "DELETE FROM friends WHERE player_id = ?1",
        params![player_id],
    )
    .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(())
}

pub fn get_friends(pool: &DbPool) -> AppResult<Vec<FriendRecord>> {
    let conn = get_conn(pool)?;
    let mut stmt = conn.prepare(
        "SELECT f.id, f.player_id, p.primary_id, p.name, f.tag, f.created_at
         FROM friends f
         JOIN players p ON f.player_id = p.id
         ORDER BY p.name ASC",
    )?;
    let iter = stmt.query_map([], |row| {
        Ok(FriendRecord {
            id: row.get(0)?,
            player_id: row.get(1)?,
            primary_id: row.get(2)?,
            name: row.get(3)?,
            tag: row.get::<_, Option<String>>(4)?,
            created_at: row.get(5)?,
        })
    })?;
    let mut result = Vec::new();
    for r in iter {
        result.push(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}

pub fn is_friend(pool: &DbPool, player_id: i64) -> AppResult<bool> {
    let conn = get_conn(pool)?;
    let count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM friends WHERE player_id = ?1",
            params![player_id],
            |row| row.get(0),
        )
        .map_err(|e| AppError::StorageError(e.to_string()))?;
    Ok(count > 0)
}

/// Get primary_ids of all friends.
pub fn get_friend_primary_ids(pool: &DbPool) -> AppResult<std::collections::HashSet<String>> {
    let conn = get_conn(pool)?;
    let mut stmt =
        conn.prepare("SELECT p.primary_id FROM friends f JOIN players p ON f.player_id = p.id")?;
    let iter = stmt.query_map([], |row| row.get::<_, String>(0))?;
    let mut result = std::collections::HashSet::new();
    for r in iter {
        result.insert(r.map_err(|e| AppError::StorageError(e.to_string()))?);
    }
    Ok(result)
}
