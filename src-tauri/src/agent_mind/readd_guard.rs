use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{
    ensure_agent_id, prepare_file, request_body, require_known_agent,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const MAX_REMOVED_FACT_RECORDS: usize = 256;
pub const MEMORY_REMOVALS_FILENAME: &str = "memory-removals.json";
const ARCHIVE_BLOCK_NOTE: &str = "Blocked from re-adding previously removed memory fact";

static READD_GUARD_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn readd_guard_lock() -> &'static Mutex<()> {
    READD_GUARD_LOCK.get_or_init(|| Mutex::new(()))
}

fn default_schema_version() -> u32 {
    1
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemovedFactRecord {
    pub normalized_key: String,
    pub original_line: String,
    pub source: String,
    pub removed_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RemovedFactsState {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    records: Vec<RemovedFactRecord>,
}

pub fn memory_removals_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join(MEMORY_REMOVALS_FILENAME)
}

pub fn memory_archive_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("memory").join("archive.md")
}

/// Normalizes a memory fact line for reliable removal/re-add matching:
/// trim, strip leading list bullets (`-`, `*`, `•`, `·`, `–`, `—`), collapse whitespace, lowercase.
pub fn normalize_fact_line(line: &str) -> String {
    let mut s = line.trim();
    loop {
        if let Some(rest) = s
            .strip_prefix("- ")
            .or_else(|| s.strip_prefix("* "))
            .or_else(|| s.strip_prefix("• "))
            .or_else(|| s.strip_prefix("· "))
            .or_else(|| s.strip_prefix("– "))
            .or_else(|| s.strip_prefix("— "))
        {
            s = rest.trim_start();
            continue;
        }
        if let Some(rest) = s
            .strip_prefix('•')
            .or_else(|| s.strip_prefix('·'))
        {
            s = rest.trim_start();
            continue;
        }
        break;
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

fn normalize_source(source: &str) -> &'static str {
    match source.trim() {
        "owner_editor" => "owner_editor",
        "consolidation" => "consolidation",
        _ => "forget",
    }
}

fn load_state(root: &Path, agent_id: &str) -> RemovedFactsState {
    let path = memory_removals_path(root, agent_id);
    let Ok(raw) = fs::read_to_string(path) else {
        return RemovedFactsState {
            schema_version: 1,
            records: Vec::new(),
        };
    };
    serde_json::from_str::<RemovedFactsState>(&raw).unwrap_or_else(|_| RemovedFactsState {
        schema_version: 1,
        records: Vec::new(),
    })
}

fn save_state(
    root: &Path,
    agent_id: &str,
    state: &RemovedFactsState,
) -> Result<(), AgentMindError> {
    let path = memory_removals_path(root, agent_id);
    prepare_file(root, &path)?;
    let body = serde_json::to_string_pretty(state).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize memory removals state.")
    })?;
    fs::write(&path, body).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not store memory removals state.")
    })
}

fn append_blocked_to_archive(
    root: &Path,
    agent_id: &str,
    blocked: &[String],
) -> Result<(), AgentMindError> {
    if blocked.is_empty() {
        return Ok(());
    }
    let path = memory_archive_path(root, agent_id);
    prepare_file(root, &path)?;
    let needs_header = !path.is_file() || fs::metadata(&path).map(|m| m.len() == 0).unwrap_or(true);
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not open memory archive.md.")
        })?;
    if needs_header {
        let _ = writeln!(file, "# Memory Archive\n");
    }
    let ts = now_unix_ms();
    for line in blocked {
        let clean = line.trim().replace('\r', "");
        if clean.is_empty() {
            continue;
        }
        writeln!(file, "- [{ts}] ({ARCHIVE_BLOCK_NOTE}) {clean}").map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not append to memory archive.md.")
        })?;
    }
    Ok(())
}

/// Records removed fact lines into `<root>/<agent_id>/memory-removals.json` using a bounded
/// ring buffer (`MAX_REMOVED_FACT_RECORDS = 256`).
pub fn record_forgotten_lines_at(
    root: &Path,
    agent_id: &str,
    lines: &[String],
    source: &str,
) -> Result<usize, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_source = normalize_source(source);
    let now = now_unix_ms();
    let _guard = readd_guard_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_state(root, agent_id);
    let mut recorded = 0usize;

    for raw in lines {
        let original = raw.trim_end_matches('\r').trim();
        let key = normalize_fact_line(original);
        if key.is_empty() {
            continue;
        }
        state.records.retain(|rec| rec.normalized_key != key);
        state.records.push(RemovedFactRecord {
            normalized_key: key,
            original_line: original.to_string(),
            source: clean_source.to_string(),
            removed_at_unix_ms: now,
        });
        recorded += 1;
    }

    if state.records.len() > MAX_REMOVED_FACT_RECORDS {
        let excess = state.records.len() - MAX_REMOVED_FACT_RECORDS;
        state.records.drain(0..excess);
    }

    if recorded > 0 {
        state.schema_version = 1;
        save_state(root, agent_id, &state)?;
    }
    Ok(recorded)
}

/// Computes removed non-empty fact lines between `before` and `after`, records them with source
/// `"owner_editor"`, and refreshes the mind hashes snapshot cleanly.
pub fn record_owner_memory_edit_at(
    root: &Path,
    agent_id: &str,
    before: &str,
    after: &str,
) -> Result<usize, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let mut after_counts: BTreeMap<String, usize> = BTreeMap::new();
    for line in after.lines() {
        let key = normalize_fact_line(line);
        if !key.is_empty() {
            *after_counts.entry(key).or_insert(0) += 1;
        }
    }

    let mut removed = Vec::new();
    for line in before.lines() {
        let trimmed = line.trim_end_matches('\r').trim();
        let key = normalize_fact_line(trimmed);
        if key.is_empty() {
            continue;
        }
        let count = after_counts.entry(key).or_insert(0);
        if *count > 0 {
            *count -= 1;
        } else {
            removed.push(trimmed.to_string());
        }
    }

    let recorded = if removed.is_empty() {
        0
    } else {
        record_forgotten_lines_at(root, agent_id, &removed, "owner_editor")?
    };
    let _ = crate::agent_mind::home::refresh_mind_hashes_snapshot_at(root, agent_id);
    Ok(recorded)
}

/// Splits `candidate_lines` into `(allowed_lines, blocked_lines)` against recorded removals.
/// Any blocked lines are appended to `<root>/<agent_id>/memory/archive.md` so nothing is lost.
pub fn filter_readded_lines_at(
    root: &Path,
    agent_id: &str,
    candidate_lines: &[String],
) -> Result<(Vec<String>, Vec<String>), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _guard = readd_guard_lock().lock().unwrap_or_else(|e| e.into_inner());
    let state = load_state(root, agent_id);
    if state.records.is_empty() {
        return Ok((candidate_lines.to_vec(), Vec::new()));
    }

    let mut allowed = Vec::new();
    let mut blocked = Vec::new();
    for line in candidate_lines {
        let key = normalize_fact_line(line);
        if !key.is_empty() && state.records.iter().any(|rec| rec.normalized_key == key) {
            blocked.push(line.clone());
        } else {
            allowed.push(line.clone());
        }
    }

    if !blocked.is_empty() {
        append_blocked_to_archive(root, agent_id, &blocked)?;
    }
    Ok((allowed, blocked))
}

/// Convenience wrapper for single-line memory write hooks.
pub(crate) fn filter_readded_text_at(
    root: &Path,
    agent_id: &str,
    text: &str,
) -> Result<String, AgentMindError> {
    let lines: Vec<String> = text
        .lines()
        .map(|l| l.trim_end_matches('\r').to_string())
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return Ok(String::new());
    }
    let (allowed, _blocked) = filter_readded_lines_at(root, agent_id, &lines)?;
    Ok(allowed.join("\n"))
}

/// If `saved_path` points to an agent's `MEMORY.md` or `memory.txt` inside `agents_root()`,
/// records owner-deleted lines with Re-Add Guard so subsequent turns never resurrect them.
pub fn maybe_record_editor_save_for_path(saved_path: &Path, before: &str, after: &str) {
    let root = crate::agent_mind::utils::agents_root();
    let canon_root = root.canonicalize().unwrap_or_else(|_| root.clone());
    let canon_saved = saved_path.canonicalize().unwrap_or_else(|_| saved_path.to_path_buf());
    let Ok(rel) = canon_saved.strip_prefix(&canon_root) else {
        return;
    };
    let mut comps = rel.components();
    let Some(std::path::Component::Normal(agent_os)) = comps.next() else {
        return;
    };
    let Some(std::path::Component::Normal(file_os)) = comps.next() else {
        return;
    };
    if comps.next().is_some() {
        return;
    }
    let file_name = file_os.to_string_lossy();
    if !file_name.eq_ignore_ascii_case("MEMORY.md") && !file_name.eq_ignore_ascii_case("memory.txt") {
        return;
    }
    if let Some(agent_id) = agent_os.to_str() {
        let _ = record_owner_memory_edit_at(&canon_root, agent_id, before, after);
    }
}

#[tauri::command]
pub fn record_agent_memory_editor_save(request: Option<Value>) -> Result<Value, String> {
    let raw = request.unwrap_or_else(|| json!({}));
    let req = request_body(&raw);
    let agent_id = req.get("agentId").and_then(Value::as_str).unwrap_or("");
    require_known_agent(agent_id).map_err(|err| err.message)?;
    let before = req.get("before").and_then(Value::as_str).unwrap_or("");
    let after = req.get("after").and_then(Value::as_str).unwrap_or("");
    let recorded = record_owner_memory_edit_at(&crate::agent_mind::utils::agents_root(), agent_id, before, after)
        .map_err(|err| err.message)?;
    Ok(json!({
        "ok": true,
        "recordedRemovals": recorded,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_agent() -> (PathBuf, String) {
        let root = std::env::temp_dir().join(format!("kite-readd-guard-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();
        (root, aid)
    }

    #[test]
    fn normalize_fact_line_strips_bullets_and_collapses_whitespace() {
        assert_eq!(normalize_fact_line("  -  Use   pnpm  "), "use pnpm");
        assert_eq!(normalize_fact_line("* Keep PRs   small"), "keep prs small");
        assert_eq!(normalize_fact_line("• Never force push"), "never force push");
        assert_eq!(normalize_fact_line("   "), "");
    }

    #[test]
    fn ring_buffer_evicts_oldest_records_at_cap() {
        let (root, aid) = temp_agent();
        let lines: Vec<String> = (0..(MAX_REMOVED_FACT_RECORDS + 20))
            .map(|i| format!("- fact number {i}"))
            .collect();
        let count = record_forgotten_lines_at(&root, &aid, &lines, "forget").unwrap();
        assert_eq!(count, MAX_REMOVED_FACT_RECORDS + 20);

        let state = load_state(&root, &aid);
        assert_eq!(state.records.len(), MAX_REMOVED_FACT_RECORDS);
        assert_eq!(state.records.first().unwrap().normalized_key, "fact number 20");
        assert_eq!(
            state.records.last().unwrap().normalized_key,
            format!("fact number {}", MAX_REMOVED_FACT_RECORDS + 19)
        );
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn filter_readded_lines_blocks_forgotten_and_archives_them() {
        let (root, aid) = temp_agent();
        record_forgotten_lines_at(
            &root,
            &aid,
            &["- Prefer dark theme".to_string()],
            "forget",
        )
        .unwrap();

        let candidates = vec![
            "*  prefer   DARK theme ".to_string(),
            "- Run focused unit tests".to_string(),
        ];
        let (allowed, blocked) = filter_readded_lines_at(&root, &aid, &candidates).unwrap();
        assert_eq!(allowed, vec!["- Run focused unit tests".to_string()]);
        assert_eq!(blocked, vec!["*  prefer   DARK theme ".to_string()]);

        let archive = fs::read_to_string(memory_archive_path(&root, &aid)).unwrap();
        assert!(archive.contains(ARCHIVE_BLOCK_NOTE));
        assert!(archive.contains("prefer   DARK theme"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn owner_editor_save_records_only_removed_lines() {
        let (root, aid) = temp_agent();
        let before = "- Fact A\n- Fact B\n- Fact C\n";
        let after = "- Fact A\n- Fact C\n- Fact D\n";
        let recorded = record_owner_memory_edit_at(&root, &aid, before, after).unwrap();
        assert_eq!(recorded, 1);

        let state = load_state(&root, &aid);
        assert_eq!(state.records.len(), 1);
        assert_eq!(state.records[0].normalized_key, "fact b");
        assert_eq!(state.records[0].source, "owner_editor");

        let (allowed, blocked) = filter_readded_lines_at(
            &root,
            &aid,
            &["Fact B".to_string(), "Fact D".to_string()],
        )
        .unwrap();
        assert_eq!(allowed, vec!["Fact D".to_string()]);
        assert_eq!(blocked, vec!["Fact B".to_string()]);
        let _ = fs::remove_dir_all(&root);
    }
}
