//! Non-destructive auxiliary primary-key index for `thread_search_fts`.
//!
//! SQLite FTS5 `UNINDEXED` columns (`thread_id`) have no B-tree index, so
//! `DELETE FROM thread_search_fts WHERE thread_id = ?1` and
//! `SELECT DISTINCT thread_id FROM thread_search_fts WHERE ...` perform full
//! sequential table scans over every indexed conversation body on every save.
//! Keeping a tiny `thread_search_fts_map(thread_id PRIMARY KEY, fts_rowid)`
//! table turns deletion and orphan pruning into O(log N) B-tree lookups.

use rusqlite::{params, Connection, Transaction};
use std::collections::HashSet;

pub const FTS_MAP_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS thread_search_fts_map (
    thread_id TEXT PRIMARY KEY,
    fts_rowid INTEGER NOT NULL
);
";

fn table_has_any_row(conn: &Connection, sql: &str) -> bool {
    conn.query_row(sql, [], |_| Ok(true)).unwrap_or(false)
}

/// Ensures `thread_search_fts_map` exists and performs a one-time backfill from
/// existing `thread_search_fts` rows on databases created before the map existed.
pub fn ensure_fts_map_ready(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(FTS_MAP_SCHEMA_SQL)?;
    let map_has_rows = table_has_any_row(conn, "SELECT 1 FROM thread_search_fts_map LIMIT 1");
    if map_has_rows {
        return Ok(());
    }
    let fts_has_rows = table_has_any_row(conn, "SELECT 1 FROM thread_search_fts LIMIT 1");
    if !fts_has_rows {
        return Ok(());
    }
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT OR REPLACE INTO thread_search_fts_map (thread_id, fts_rowid)
         SELECT thread_id, rowid FROM thread_search_fts",
        [],
    )?;
    tx.commit()?;
    Ok(())
}

/// Clears both `thread_search_fts` and its auxiliary rowid map inside a backfill tx.
pub fn clear_fts_tables_in_tx(tx: &Transaction<'_>) -> Result<(), rusqlite::Error> {
    tx.execute("DELETE FROM thread_search_fts", [])?;
    let _ = tx.execute("DELETE FROM thread_search_fts_map", []);
    Ok(())
}

/// Records the inserted FTS5 `rowid` for `thread_id` so future updates/deletes
/// hit `DELETE FROM thread_search_fts WHERE rowid = ?1` in O(log N).
pub fn record_thread_fts_rowid(
    tx: &Transaction<'_>,
    thread_id: &str,
    fts_rowid: i64,
) -> Result<(), rusqlite::Error> {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    tx.execute(
        "INSERT OR REPLACE INTO thread_search_fts_map (thread_id, fts_rowid) VALUES (?1, ?2)",
        params![trimmed, fts_rowid],
    )?;
    Ok(())
}

/// Deletes `thread_id` from `thread_search_fts` using its indexed `rowid` map,
/// avoiding full FTS5 virtual-table scans on every upsert or prune.
pub fn delete_thread_fts_indexed(
    tx: &Transaction<'_>,
    thread_id: &str,
) -> Result<(), rusqlite::Error> {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        return Ok(());
    }
    let mapped_rowid: Option<i64> = tx
        .query_row(
            "SELECT fts_rowid FROM thread_search_fts_map WHERE thread_id = ?1",
            params![trimmed],
            |row| row.get(0),
        )
        .ok();
    if let Some(rowid) = mapped_rowid {
        tx.execute(
            "DELETE FROM thread_search_fts WHERE rowid = ?1",
            params![rowid],
        )?;
        tx.execute(
            "DELETE FROM thread_search_fts_map WHERE thread_id = ?1",
            params![trimmed],
        )?;
        return Ok(());
    }
    // If the map is already populated, a miss means `thread_id` has no FTS row.
    if table_has_any_row(tx, "SELECT 1 FROM thread_search_fts_map LIMIT 1") {
        return Ok(());
    }
    // Empty map + non-empty legacy FTS table (e.g. direct raw SQLite test fixture): fall back once.
    if table_has_any_row(tx, "SELECT 1 FROM thread_search_fts LIMIT 1") {
        tx.execute(
            "DELETE FROM thread_search_fts WHERE thread_id = ?1",
            params![trimmed],
        )?;
    }
    Ok(())
}

/// Returns thread IDs present in `threads` or `thread_search_fts_map` that are no
/// longer in `live_ids_json`, without full-scanning `thread_search_fts`.
pub fn select_absent_thread_ids(
    tx: &Transaction<'_>,
    live_ids_json: &str,
) -> Result<Vec<String>, rusqlite::Error> {
    let mut absent = Vec::new();
    let mut seen = HashSet::new();

    {
        let mut stmt = tx.prepare(
            "SELECT id FROM threads WHERE id NOT IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = stmt.query_map([live_ids_json], |row| row.get::<_, String>(0))?;
        for id in rows.flatten() {
            if seen.insert(id.clone()) {
                absent.push(id);
            }
        }
    }

    let map_has_rows = table_has_any_row(tx, "SELECT 1 FROM thread_search_fts_map LIMIT 1");
    if map_has_rows {
        let mut stmt = tx.prepare(
            "SELECT thread_id FROM thread_search_fts_map
             WHERE thread_id NOT IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = stmt.query_map([live_ids_json], |row| row.get::<_, String>(0))?;
        for id in rows.flatten() {
            if seen.insert(id.clone()) {
                absent.push(id);
            }
        }
    } else if table_has_any_row(tx, "SELECT 1 FROM thread_search_fts LIMIT 1") {
        let mut stmt = tx.prepare(
            "SELECT DISTINCT thread_id FROM thread_search_fts
             WHERE thread_id NOT IN (SELECT value FROM json_each(?1))",
        )?;
        let rows = stmt.query_map([live_ids_json], |row| row.get::<_, String>(0))?;
        for id in rows.flatten() {
            if seen.insert(id.clone()) {
                absent.push(id);
            }
        }
    }

    Ok(absent)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::search_fts::{ensure_fts_schema_and_backfill, upsert_thread_fts_in_tx, FTS_SCHEMA_SQL};
    use serde_json::json;

    fn setup_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE threads (
                id TEXT PRIMARY KEY,
                data TEXT NOT NULL,
                created_at_unix_ms INTEGER NOT NULL,
                updated_at_unix_ms INTEGER NOT NULL
            );
            CREATE TABLE app_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );",
        )
        .unwrap();
        conn.execute_batch(FTS_SCHEMA_SQL).unwrap();
        conn
    }

    #[test]
    fn upsert_and_delete_use_rowid_map_and_prune_absent_ids_without_fts_scan() {
        let mut conn = setup_db();
        let t1 = json!({
            "id": "th-1",
            "title": "Alpha",
            "updatedAtUnixMs": 100,
            "items": [{ "kind": "user", "text": "needle alpha" }]
        });
        let t2 = json!({
            "id": "th-2",
            "title": "Beta",
            "updatedAtUnixMs": 200,
            "items": [{ "kind": "user", "text": "needle beta" }]
        });

        {
            let tx = conn.transaction().unwrap();
            upsert_thread_fts_in_tx(&tx, &t1).unwrap();
            upsert_thread_fts_in_tx(&tx, &t2).unwrap();
            tx.commit().unwrap();
        }

        let map_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread_search_fts_map", [], |r| r.get(0))
            .unwrap();
        assert_eq!(map_count, 2);

        // Verify SQLite plans rowid deletion as an FTS5 rowid lookup (INDEX 0:=)
        // whereas unindexed thread_id deletion plans a full virtual-table scan (INDEX 0:).
        let rowid_plan: String = conn
            .query_row(
                "EXPLAIN QUERY PLAN DELETE FROM thread_search_fts WHERE rowid = ?1",
                params![1i64],
                |r| r.get::<_, String>(3),
            )
            .unwrap();
        let unindexed_plan: String = conn
            .query_row(
                "EXPLAIN QUERY PLAN DELETE FROM thread_search_fts WHERE thread_id = ?1",
                params!["th-1"],
                |r| r.get::<_, String>(3),
            )
            .unwrap();
        assert!(
            rowid_plan.contains("INDEX 0:="),
            "expected FTS5 rowid lookup plan (INDEX 0:=), got: {rowid_plan}"
        );
        assert!(
            !unindexed_plan.contains("INDEX 0:="),
            "expected unindexed thread_id plan to scan without rowid index, got: {unindexed_plan}"
        );

        // Orphan FTS entry (deleted from threads but still in FTS map) must be caught via PK map.
        {
            let tx = conn.transaction().unwrap();
            let absent = select_absent_thread_ids(&tx, r#"["th-1"]"#).unwrap();
            assert_eq!(absent, vec!["th-2".to_string()]);
            delete_thread_fts_indexed(&tx, "th-2").unwrap();
            tx.commit().unwrap();
        }

        let remaining_fts: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread_search_fts", [], |r| r.get(0))
            .unwrap();
        let remaining_map: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread_search_fts_map", [], |r| r.get(0))
            .unwrap();
        assert_eq!(remaining_fts, 1);
        assert_eq!(remaining_map, 1);
    }

    #[test]
    fn ensure_fts_map_ready_backfills_preexisting_fts_rows_once() {
        let conn = setup_db();
        conn.execute(
            "INSERT INTO app_state (key, value) VALUES ('thread_search_fts_v1', '1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO thread_search_fts (thread_id, workspace_id, profile_id, archived, updated_at_unix_ms, title, provider_model, body)
             VALUES ('legacy-1', '', '', 0, 100, 'Legacy', 'claude', 'legacy body')",
            [],
        )
        .unwrap();
        // Map is empty before startup backfill.
        let before: i64 = conn
            .query_row("SELECT COUNT(*) FROM thread_search_fts_map", [], |r| r.get(0))
            .unwrap();
        assert_eq!(before, 0);

        ensure_fts_schema_and_backfill(&conn).unwrap();

        let mapped: i64 = conn
            .query_row(
                "SELECT fts_rowid FROM thread_search_fts_map WHERE thread_id = 'legacy-1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert!(mapped > 0);
    }
}
