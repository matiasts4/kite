use crate::logger::log_trace;
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const THREAD_STUB_VERSION: u64 = 2;

const THREAD_STUB_ALLOWLIST_KEYS: &[&str] = &[
    "id",
    "revision",
    "profileId",
    "routineId",
    "routine_id",
    "campaignId",
    "campaignStage",
    "title",
    "titleOrigin",
    "provider",
    "model",
    "mode",
    "modeSource",
    "permissionMode",
    "effort",
    "plan",
    "providerOptions",
    "status",
    "isCompacting",
    "compactionTrigger",
    "unread",
    "pinned",
    "archived",
    "archivedAtUnixMs",
    "sessionState",
    "workspaceId",
    "workingDirectory",
    "worktreePath",
    "worktreeBranch",
    "workspaceMode",
    "connectionId",
    "providerSessionId",
    "parentThreadId",
    "parentToolCallId",
    "startedByAgent",
    "sideChat",
    "subagentRole",
    "swarmId",
    "swarmParentThreadId",
    "swarmMemberName",
    "pendingApproval",
    "pendingUserInput",
    "turnFailure",
    "changedFilesSummary",
    "usage",
    "createdAtUnixMs",
    "updatedAtUnixMs",
    "lastActiveAtUnixMs",
    "lastTurnAtUnixMs",
    "lastCompletedAtUnixMs",
];

fn clip_stub_text(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let head: String = trimmed.chars().take(max_chars).collect();
    format!("{}…", head.trim_end())
}

fn is_terminal_subagent_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "completed" | "failed" | "killed" | "canceled" | "cancelled"
    )
}

fn compact_active_subagent_run_for_stub(run: &Value) -> Value {
    let Some(obj) = run.as_object() else {
        return run.clone();
    };
    let mut compact = serde_json::Map::new();
    for key in [
        "subagentId",
        "childThreadId",
        "role",
        "typeName",
        "provider",
        "model",
        "status",
        "swarmId",
        "swarmMemberName",
        "stepCount",
        "startedAtUnixMs",
        "updatedAtUnixMs",
    ] {
        if let Some(v) = obj.get(key) {
            if !v.is_null() {
                compact.insert(key.to_string(), v.clone());
            }
        }
    }
    if let Some(prompt) = obj.get("prompt").and_then(Value::as_str) {
        let clipped = clip_stub_text(prompt, 120);
        if !clipped.is_empty() {
            compact.insert("prompt".to_string(), json!(clipped));
        }
    }
    if let Some(activity) = obj.get("latestActivity").and_then(Value::as_str) {
        let clipped = clip_stub_text(activity, 120);
        if !clipped.is_empty() {
            compact.insert("latestActivity".to_string(), json!(clipped));
        }
    }
    compact.insert("items".to_string(), json!([]));
    Value::Object(compact)
}

/// Builds an explicit allowlist v2 metadata stub (`_kiteStub: true`, `_kiteStubVersion: 2`),
/// stripping `items`, `availableCommands`, `actionLedger`, `swarmState`, `plans`, `queuedRuns`,
/// and settled `subagentRuns` while preserving exact counts and active subagent indicators.
pub(crate) fn build_thread_stub(thread: &Value) -> Value {
    let Some(src) = thread.as_object() else {
        return thread.clone();
    };
    let already_stub = super::is_thread_stub(thread);
    let existing_count = if already_stub {
        src.get("itemCount").and_then(Value::as_u64).unwrap_or(0)
    } else {
        0
    };
    let cur_len = src
        .get("items")
        .and_then(Value::as_array)
        .map(|items| items.len() as u64)
        .unwrap_or(0);
    let item_count = existing_count.max(cur_len);
    let has_content = item_count > 0
        || src.get("hasContent").and_then(Value::as_bool).unwrap_or(false);

    let mut stub = serde_json::Map::with_capacity(28);
    for &key in THREAD_STUB_ALLOWLIST_KEYS {
        if let Some(val) = src.get(key) {
            stub.insert(key.to_string(), val.clone());
        }
    }
    if let Some(ts) = crate::chat::threads::last_turn_at_unix_ms(thread) {
        stub.insert("lastTurnAtUnixMs".to_string(), json!(ts));
    }
    if let Some(ts) = crate::chat::threads::last_completed_at_unix_ms(thread) {
        stub.insert("lastCompletedAtUnixMs".to_string(), json!(ts));
    }

    let existing_subagent_count = if already_stub {
        src.get("subagentCount").and_then(Value::as_u64).unwrap_or(0) as usize
    } else {
        0
    };
    let (raw_subagent_count, active_runs) = match src.get("subagentRuns").and_then(Value::as_array)
    {
        Some(runs) if !runs.is_empty() => {
            let total = if runs.len() == 1 {
                1
            } else {
                crate::chat::subagents::dedupe_runs_for_read(runs).len()
            };
            let active: Vec<Value> = runs
                .iter()
                .filter(|run| {
                    let st = run.get("status").and_then(Value::as_str).unwrap_or("");
                    !is_terminal_subagent_status(st)
                })
                .map(compact_active_subagent_run_for_stub)
                .collect();
            (total, active)
        }
        _ => (0, Vec::new()),
    };
    let subagent_count = existing_subagent_count.max(raw_subagent_count);
    if subagent_count > 0 {
        stub.insert("subagentCount".to_string(), json!(subagent_count));
    }
    if !active_runs.is_empty() {
        stub.insert("subagentRuns".to_string(), Value::Array(active_runs));
    }

    let has_plans = src
        .get("hasPlans")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || src
            .get("plans")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());
    if has_plans {
        stub.insert("hasPlans".to_string(), json!(true));
    }
    let has_queued = src
        .get("hasQueuedRuns")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || src
            .get("queuedRuns")
            .and_then(Value::as_array)
            .is_some_and(|a| !a.is_empty());
    if has_queued {
        stub.insert("hasQueuedRuns".to_string(), json!(true));
    }
    let has_swarm = src
        .get("hasSwarmState")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || src.get("swarmState").is_some_and(|v| !v.is_null());
    if has_swarm {
        stub.insert("hasSwarmState".to_string(), json!(true));
    }

    stub.insert("items".to_string(), json!([]));
    stub.insert("_kiteStub".to_string(), json!(true));
    stub.insert("_kiteStubVersion".to_string(), json!(THREAD_STUB_VERSION));
    stub.insert("itemCount".to_string(), json!(item_count));
    if has_content {
        stub.insert("hasContent".to_string(), json!(true));
    }
    Value::Object(stub)
}

/// Loads all startup thread stubs directly from `summary_json` in a streaming pass.
/// Rows missing a v2 allowlist stub are converted one-by-one (bounding peak RAM to
/// a single thread) and batch-persisted back to `summary_json` so subsequent boots
/// skip reading `threads.data` overflow pages completely.
pub(crate) fn load_startup_thread_stubs_from_conn(conn: &mut Connection) -> Vec<Value> {
    let mut stubs: Vec<Option<Value>> = Vec::new();
    let mut missing_positions: Vec<(usize, String)> = Vec::new();
    {
        // Uses COVERING INDEX idx_threads_updated_summary so steady-state boots never
        // touch the multi-hundred-MB `threads.data` overflow pages (~13ms for 2,250 rows).
        let mut stmt = conn
            .prepare("SELECT id, summary_json FROM threads ORDER BY updated_at_unix_ms ASC")
            .expect("failed to prepare startup thread stubs query");
        let mut rows = stmt.query([]).expect("failed to query startup thread stubs");
        while let Ok(Some(row)) = rows.next() {
            let Ok(id) = row.get::<_, String>(0) else {
                continue;
            };
            let summary_opt: Option<String> = row.get(1).ok().flatten();
            if let Some(summary_str) = summary_opt {
                if summary_str.contains("\"_kiteStubVersion\":2") {
                    if let Ok(v) = serde_json::from_str::<Value>(&summary_str) {
                        if !v.is_null() {
                            stubs.push(Some(v));
                            continue;
                        }
                    }
                }
            }
            let pos = stubs.len();
            stubs.push(None);
            missing_positions.push((pos, id));
        }
    }

    let mut upgrades: Vec<(String, String)> = Vec::new();
    if !missing_positions.is_empty() {
        if let Ok(mut data_stmt) = conn.prepare("SELECT data FROM threads WHERE id = ?1 LIMIT 1") {
            for (pos, id) in missing_positions {
                if let Ok(raw_data) = data_stmt.query_row(params![&id], |r| r.get::<_, String>(0)) {
                    if let Ok(full) = serde_json::from_str::<Value>(&raw_data) {
                        if !full.is_null() {
                            let stub = build_thread_stub(&full);
                            if let Ok(serialized) = serde_json::to_string(&stub) {
                                upgrades.push((id, serialized));
                            }
                            stubs[pos] = Some(stub);
                        }
                    }
                }
            }
        }
    }

    if !upgrades.is_empty() {
        let total = upgrades.len();
        for chunk in upgrades.chunks(200) {
            if let Ok(tx) = conn.transaction() {
                if let Ok(mut update_stmt) =
                    tx.prepare("UPDATE threads SET summary_json = ?1 WHERE id = ?2")
                {
                    for (id, summary_json) in chunk {
                        let _ = update_stmt.execute(params![summary_json, id]);
                    }
                }
                let _ = tx.commit();
            }
        }
        log_trace(&format!(
            "Upgraded {total} thread summary_json row(s) to slim v{THREAD_STUB_VERSION} stubs"
        ));
    }

    stubs.into_iter().flatten().collect()
}

/// One-time idempotent migration that upgrades persisted agents, routines, idle agent/routine
/// threads, and stalled `waiting_approval` routine runs from legacy `readOnly`/`acceptEdits`/`auto`
/// defaults to `fullAccess`, guarded by `app_state` so subsequent user overrides stick.
pub(crate) fn migrate_agents_routines_full_access_v1(
    conn: &mut Connection,
) -> Result<bool, rusqlite::Error> {
    let already_migrated = conn
        .query_row(
            "SELECT value FROM app_state WHERE key = ?1",
            params![super::AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .is_some_and(|v| v == "1");
    if already_migrated {
        return Ok(false);
    }

    let mut routine_updates: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, data FROM routines")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let Ok(mut rec) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let Some(obj) = rec.as_object_mut() else {
                continue;
            };
            let current_mode = obj
                .get("permissionMode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let needs_mode_upgrade = current_mode.is_empty()
                || current_mode.eq_ignore_ascii_case("readOnly")
                || current_mode.eq_ignore_ascii_case("read-only")
                || current_mode.eq_ignore_ascii_case("read_only")
                || current_mode.eq_ignore_ascii_case("auto");
            let mut changed = false;
            if needs_mode_upgrade {
                obj.insert("permissionMode".to_string(), json!("fullAccess"));
                changed = true;
            }
            if obj
                .get("lastRunStatus")
                .and_then(Value::as_str)
                .is_some_and(|s| s == "waiting_approval")
            {
                obj.insert("lastRunStatus".to_string(), Value::Null);
                obj.insert("pendingApprovalItemId".to_string(), Value::Null);
                changed = true;
            }
            if changed {
                if let Ok(serialized) = serde_json::to_string(&rec) {
                    routine_updates.push((id, serialized));
                }
            }
        }
    }

    let mut thread_updates: Vec<(String, String)> = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, data FROM threads")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let raw: String = row.get(1)?;
            let Ok(mut thread) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let Some(obj) = thread.as_object_mut() else {
                continue;
            };
            let is_agent_or_routine = obj
                .get("profileId")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
                || obj
                    .get("routineId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
            if !is_agent_or_routine {
                continue;
            }
            let status = obj.get("status").and_then(Value::as_str).unwrap_or("");
            if matches!(status, "running" | "streaming") {
                continue;
            }
            let mode = obj.get("mode").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let needs_mode_upgrade = mode.is_empty()
                || matches!(
                    mode.to_ascii_lowercase().as_str(),
                    "default"
                        | "supervised"
                        | "readonly"
                        | "read-only"
                        | "read_only"
                        | "acceptedits"
                        | "accept-edits"
                        | "accept_edits"
                        | "auto"
                        | "plan"
                );
            if needs_mode_upgrade {
                obj.insert("mode".to_string(), json!("fullAccess"));
                if let Ok(serialized) = serde_json::to_string(&thread) {
                    thread_updates.push((id, serialized));
                }
            }
        }
    }

    let now_ms = now_unix_ms();
    let tx = conn.transaction()?;
    tx.execute(
        "UPDATE agents
         SET default_mode = 'fullAccess'
         WHERE default_mode IS NULL
            OR TRIM(default_mode) = ''
            OR LOWER(TRIM(default_mode)) IN (
                'readonly', 'read-only', 'read_only',
                'acceptedits', 'accept-edits', 'accept_edits',
                'supervised', 'default', 'plan'
            )",
        [],
    )?;
    if !routine_updates.is_empty() {
        let mut stmt = tx.prepare("UPDATE routines SET data = ?2 WHERE id = ?1")?;
        for (id, serialized) in &routine_updates {
            stmt.execute(params![id, serialized])?;
        }
    }
    if !thread_updates.is_empty() {
        let mut stmt = tx.prepare("UPDATE threads SET data = ?2 WHERE id = ?1")?;
        for (id, serialized) in &thread_updates {
            stmt.execute(params![id, serialized])?;
        }
    }
    tx.execute(
        "UPDATE routine_runs
         SET status = 'canceled',
             finished_at_unix_ms = ?1,
             error = COALESCE(NULLIF(TRIM(error), ''), 'Reset after upgrading agent/routine permissions to fullAccess')
         WHERE status = 'waiting_approval' AND finished_at_unix_ms IS NULL",
        params![now_ms],
    )?;
    tx.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![super::AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY],
    )?;
    tx.commit()?;
    Ok(true)
}

static COLD_COMPACTION_CURSOR: OnceLock<Mutex<Option<(i64, String)>>> = OnceLock::new();

fn cold_compaction_cursor() -> &'static Mutex<Option<(i64, String)>> {
    COLD_COMPACTION_CURSOR.get_or_init(|| Mutex::new(None))
}

/// Minimum UTF-8 byte length before a settled thread's large text/tool/diff
/// field is offloaded into the content-addressed `thread_blobs` table.
pub const COLD_BLOB_THRESHOLD_BYTES: usize = 8_192;

/// Lossless sentinel prefix stored in string fields once their payload has been
/// moved to `thread_blobs`.
pub const BLOB_REF_PREFIX: &str = "__kite_blob_v1__:";

/// Default bounded batch size for lazy `summary_json` backfills on legacy rows.
pub const SUMMARY_BACKFILL_BATCH_SIZE: usize = 50;

/// Minimum serialized `threads.data` length eligible for background cold-blob compaction.
const COMPACTION_MIN_DATA_BYTES: i64 = 65_536;

/// Fields inside thread items and subagent run items eligible for cold-blob offloading.
const BLOB_FIELDS: &[&str] = &["toolText", "diff", "text", "detail"];

fn compress_blob_bytes(raw: &[u8]) -> Vec<u8> {
    use std::io::Write as _;
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    if encoder.write_all(raw).is_ok() {
        if let Ok(compressed) = encoder.finish() {
            if compressed.len() < raw.len() {
                return compressed;
            }
        }
    }
    raw.to_vec()
}

fn decode_blob_bytes(stored: Vec<u8>) -> Result<String, rusqlite::Error> {
    if stored.len() >= 2 && stored[0] == 0x1f && stored[1] == 0x8b {
        use std::io::Read as _;
        let mut decoder = flate2::read::GzDecoder::new(stored.as_slice());
        let mut out = String::new();
        decoder.read_to_string(&mut out).map_err(|_| {
            rusqlite::Error::InvalidColumnType(
                0,
                "content".into(),
                rusqlite::types::Type::Blob,
            )
        })?;
        return Ok(out);
    }
    String::from_utf8(stored).map_err(|_| {
        rusqlite::Error::InvalidColumnType(0, "content".into(), rusqlite::types::Type::Blob)
    })
}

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
         CREATE INDEX IF NOT EXISTS idx_threads_updated_summary
             ON threads(updated_at_unix_ms, id, summary_json);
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
             WHERE summary_json IS NULL
                OR summary_json = ''
                OR instr(summary_json, '\"_kiteStubVersion\":2') = 0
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
         WHERE id = ?2
           AND (summary_json IS NULL
                OR summary_json = ''
                OR instr(summary_json, '\"_kiteStubVersion\":2') = 0)",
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
            let stored_bytes = compress_blob_bytes(bytes);
            insert_stmt.execute(params![hash, stored_bytes, bytes.len() as i64, now_ms])?;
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
                match row.and_then(decode_blob_bytes) {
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
