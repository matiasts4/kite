use crate::logger::log_trace;
use rusqlite::{params, Connection};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static COLD_COMPACTION_CURSOR: OnceLock<Mutex<Option<(i64, String)>>> = OnceLock::new();

fn cold_compaction_cursor() -> &'static Mutex<Option<(i64, String)>> {
    COLD_COMPACTION_CURSOR.get_or_init(|| Mutex::new(None))
}

/// Minimum UTF-8 byte length before a settled thread's `toolText` or `diff`
/// field is offloaded into the content-addressed `thread_blobs` table.
pub const COLD_BLOB_THRESHOLD_BYTES: usize = 65_536;

/// Lossless sentinel prefix stored in string fields (`toolText`, `diff`) once
/// their payload has been moved to `thread_blobs`.
pub const BLOB_REF_PREFIX: &str = "__kite_blob_v1__:";

/// Default bounded batch size for lazy `summary_json` backfills on legacy rows.
pub const SUMMARY_BACKFILL_BATCH_SIZE: usize = 50;

/// Minimum serialized `threads.data` length eligible for background cold-blob compaction.
const COMPACTION_MIN_DATA_BYTES: i64 = 1_048_576;

/// Fields inside thread items and subagent run items eligible for cold-blob offloading.
const BLOB_FIELDS: &[&str] = &["toolText", "diff"];

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

/// Parses a `__kite_blob_v1__:<64-char-hex>` sentinel and returns the hash slice.
pub fn parse_blob_ref(value: &str) -> Option<&str> {
    let hash = value.strip_prefix(BLOB_REF_PREFIX)?;
    if hash.len() == 64 && hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        Some(hash)
    } else {
        None
    }
}

fn is_settled_thread(thread: &Value) -> bool {
    !matches!(
        thread.get("status").and_then(Value::as_str),
        Some("running" | "streaming")
    )
}

/// Idempotently ensures the `threads.summary_json` column,
/// `idx_threads_updated_at` index, and `thread_blobs` table exist.
pub(crate) fn ensure_threads_summary_and_blobs_schema(
    conn: &Connection,
) -> Result<(), rusqlite::Error> {
    let mut has_summary_json = false;
    {
        let mut stmt = conn.prepare("PRAGMA table_info(threads)")?;
        let rows = stmt.query_map([], |row| row.get::<_, String>(1))?;
        for col in rows.flatten() {
            if col == "summary_json" {
                has_summary_json = true;
                break;
            }
        }
    }
    if !has_summary_json {
        conn.execute("ALTER TABLE threads ADD COLUMN summary_json TEXT", [])?;
    }
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_threads_updated_at ON threads(updated_at_unix_ms);
         CREATE TABLE IF NOT EXISTS thread_blobs (
             hash TEXT PRIMARY KEY,
             content BLOB NOT NULL,
             byte_len INTEGER NOT NULL,
             created_at_unix_ms INTEGER NOT NULL
         );",
    )?;
    Ok(())
}

/// Backfills up to `limit` legacy rows whose `summary_json` is NULL or empty.
/// Returns the number of rows updated.
pub(crate) fn backfill_summary_json_batch(
    conn: &Connection,
    limit: usize,
) -> Result<usize, rusqlite::Error> {
    if limit == 0 {
        return Ok(0);
    }
    let pending: Vec<(String, String)> = {
        let mut stmt = conn.prepare(
            "SELECT id, data FROM threads
             WHERE summary_json IS NULL OR summary_json = ''
             ORDER BY updated_at_unix_ms DESC
             LIMIT ?1",
        )?;
        let rows = stmt.query_map(params![limit as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        rows.flatten().collect()
    };
    if pending.is_empty() {
        return Ok(0);
    }
    let mut updated = 0usize;
    let mut update_stmt = conn.prepare(
        "UPDATE threads SET summary_json = ?1
         WHERE id = ?2 AND (summary_json IS NULL OR summary_json = '')",
    )?;
    for (id, raw_data) in pending {
        let Ok(thread_val) = serde_json::from_str::<Value>(&raw_data) else {
            continue;
        };
        if thread_val.is_null() {
            continue;
        }
        let stub = super::to_thread_stub(&thread_val);
        let Ok(summary_json) = serde_json::to_string(&stub) else {
            continue;
        };
        if let Ok(changed) = update_stmt.execute(params![summary_json, id]) {
            updated += changed;
        }
    }
    Ok(updated)
}

fn offload_item_slice_fields(
    items: &mut [Value],
    now_ms: i64,
    insert_stmt: &mut rusqlite::Statement<'_>,
) -> Result<usize, rusqlite::Error> {
    let mut offloaded = 0usize;
    for item in items.iter_mut() {
        let Some(obj) = item.as_object_mut() else {
            continue;
        };
        for &field in BLOB_FIELDS {
            let Some(text) = obj.get(field).and_then(Value::as_str) else {
                continue;
            };
            if text.len() <= COLD_BLOB_THRESHOLD_BYTES || parse_blob_ref(text).is_some() {
                continue;
            }
            let bytes = text.as_bytes();
            let hash = sha256_hex(bytes);
            insert_stmt.execute(params![hash, bytes, bytes.len() as i64, now_ms])?;
            obj.insert(
                field.to_string(),
                Value::String(format!("{BLOB_REF_PREFIX}{hash}")),
            );
            offloaded += 1;
        }
    }
    Ok(offloaded)
}

/// Losslessly offloads `items[].toolText`, `items[].diff`, and nested
/// `subagentRuns[].items[].{toolText, diff}` strings larger than 64 KB into
/// the content-addressed `thread_blobs` table for settled threads only.
pub fn offload_large_thread_blobs(
    conn: &Connection,
    thread: &mut Value,
) -> Result<usize, rusqlite::Error> {
    if !is_settled_thread(thread) {
        return Ok(0);
    }
    let now_ms = now_unix_ms();
    let mut insert_stmt = conn.prepare_cached(
        "INSERT INTO thread_blobs (hash, content, byte_len, created_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(hash) DO NOTHING",
    )?;
    let mut offloaded = 0usize;
    if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
        offloaded += offload_item_slice_fields(items, now_ms, &mut insert_stmt)?;
    }
    if let Some(runs) = thread.get_mut("subagentRuns").and_then(Value::as_array_mut) {
        for run in runs.iter_mut() {
            if let Some(run_items) = run.get_mut("items").and_then(Value::as_array_mut) {
                offloaded += offload_item_slice_fields(run_items, now_ms, &mut insert_stmt)?;
            }
        }
    }
    Ok(offloaded)
}

fn hydrate_item_slice_fields(
    conn: &Connection,
    items: &mut [Value],
    cache: &mut HashMap<String, String>,
) -> usize {
    let mut hydrated = 0usize;
    for item in items.iter_mut() {
        let Some(obj) = item.as_object_mut() else {
            continue;
        };
        for &field in BLOB_FIELDS {
            let hash = match obj.get(field).and_then(Value::as_str).and_then(parse_blob_ref) {
                Some(h) => h.to_string(),
                None => continue,
            };
            let content = if let Some(cached) = cache.get(&hash) {
                cached.clone()
            } else {
                let row: Result<Vec<u8>, _> = conn.query_row(
                    "SELECT content FROM thread_blobs WHERE hash = ?1 LIMIT 1",
                    params![hash],
                    |r| r.get(0),
                );
                match row.and_then(|bytes| {
                    String::from_utf8(bytes)
                        .map_err(|_| rusqlite::Error::InvalidColumnType(0, "content".into(), rusqlite::types::Type::Blob))
                }) {
                    Ok(text) => {
                        cache.insert(hash, text.clone());
                        text
                    }
                    Err(error) => {
                        log_trace(&format!("Missing or invalid cold blob {hash}: {error}"));
                        continue;
                    }
                }
            };
            obj.insert(field.to_string(), Value::String(content));
            hydrated += 1;
        }
    }
    hydrated
}

/// Transparently restores any `__kite_blob_v1__:<hash>` references inside a
/// loaded thread from `thread_blobs`. Never panics if a blob row is missing.
pub fn hydrate_thread_blobs(conn: &Connection, thread: &mut Value) -> usize {
    let mut cache = HashMap::new();
    let mut hydrated = 0usize;
    if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
        hydrated += hydrate_item_slice_fields(conn, items, &mut cache);
    }
    if let Some(runs) = thread.get_mut("subagentRuns").and_then(Value::as_array_mut) {
        for run in runs.iter_mut() {
            if let Some(run_items) = run.get_mut("items").and_then(Value::as_array_mut) {
                hydrated += hydrate_item_slice_fields(conn, run_items, &mut cache);
            }
        }
    }
    hydrated
}

/// Checks if a SQLite connection uses `PRAGMA auto_vacuum = 2` (INCREMENTAL)
/// and runs `PRAGMA incremental_vacuum(64)` when enabled. Safe no-op otherwise.
pub(crate) fn maybe_incremental_vacuum(conn: &Connection, pages: i64) {
    let mode: i64 = conn
        .query_row("PRAGMA auto_vacuum", [], |r| r.get(0))
        .unwrap_or(0);
    if mode == 2 && pages > 0 {
        let _ = conn.execute_batch(&format!("PRAGMA incremental_vacuum({pages});"));
    }
}

/// Compacts up to `batch_limit` large (>1 MB) settled threads by offloading
/// `>64 KB` `toolText`/`diff` fields into `thread_blobs` atomically per thread,
/// advancing a `(updated_at_unix_ms, id)` cursor so large threads with no
/// offloadable >64 KB fields never starve newer threads. Runs a bounded
/// incremental vacuum when enabled. Returns the total number of blobs offloaded.
pub fn run_background_cold_blob_compaction_on_conn(conn: &Connection, batch_limit: usize) -> usize {
    if batch_limit == 0 {
        return 0;
    }
    let cursor = cold_compaction_cursor()
        .lock()
        .ok()
        .and_then(|g| g.clone());
    let (cursor_ts, cursor_id) = cursor.unwrap_or((i64::MIN, String::new()));

    let candidates: Vec<(String, i64, String)> = {
        let Ok(mut stmt) = conn.prepare(
            "SELECT id, updated_at_unix_ms, data FROM threads
             WHERE length(data) > ?1
               AND (updated_at_unix_ms > ?2 OR (updated_at_unix_ms = ?2 AND id > ?3))
             ORDER BY updated_at_unix_ms ASC, id ASC
             LIMIT ?4",
        ) else {
            return 0;
        };
        let Ok(rows) = stmt.query_map(
            params![COMPACTION_MIN_DATA_BYTES, cursor_ts, cursor_id, batch_limit as i64],
            |row| Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?, row.get::<_, String>(2)?)),
        ) else {
            return 0;
        };
        rows.flatten().collect()
    };

    if candidates.is_empty() {
        if let Ok(mut g) = cold_compaction_cursor().lock() {
            *g = None;
        }
        return 0;
    }

    let fetched_count = candidates.len();
    let mut last_seen: Option<(i64, String)> = None;
    let mut total_offloaded = 0usize;

    for (id, updated_at, raw_data) in candidates {
        last_seen = Some((updated_at, id.clone()));
        let Ok(mut thread_val) = serde_json::from_str::<Value>(&raw_data) else {
            continue;
        };
        if !is_settled_thread(&thread_val) {
            continue;
        }
        let Ok(tx) = conn.unchecked_transaction() else {
            continue;
        };
        match offload_large_thread_blobs(&tx, &mut thread_val) {
            Ok(0) => {
                let _ = tx.rollback();
            }
            Ok(count) => {
                if let Ok(next_data) = serde_json::to_string(&thread_val) {
                    match tx.execute(
                        "UPDATE threads SET data = ?1 WHERE id = ?2 AND data = ?3",
                        params![next_data, id, raw_data],
                    ) {
                        Ok(changed) if changed > 0 => {
                            if tx.commit().is_ok() {
                                total_offloaded += count;
                            }
                        }
                        Ok(_) => {
                            let _ = tx.rollback();
                        }
                        Err(error) => {
                            let _ = tx.rollback();
                            log_trace(&format!("Cold-blob update failed for thread {id}: {error}"));
                        }
                    }
                } else {
                    let _ = tx.rollback();
                }
            }
            Err(error) => {
                let _ = tx.rollback();
                log_trace(&format!("Cold-blob offload failed for thread {id}: {error}"));
            }
        }
    }

    if let Ok(mut g) = cold_compaction_cursor().lock() {
        if fetched_count < batch_limit {
            *g = None;
        } else {
            *g = last_seen;
        }
    }

    if total_offloaded > 0 {
        maybe_incremental_vacuum(conn, 64);
    }
    total_offloaded
}

#[cfg(test)]
pub(crate) fn reset_cold_compaction_cursor_for_test() {
    if let Ok(mut g) = cold_compaction_cursor().lock() {
        *g = None;
    }
}

pub fn run_background_cold_blob_compaction(batch_limit: usize) -> usize {
    if batch_limit == 0 {
        return 0;
    }
    let Ok(conn) = super::db_connection().lock() else {
        return 0;
    };
    run_background_cold_blob_compaction_on_conn(&conn, batch_limit)
}
