use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{
    ensure_agent_id, prepare_file, request_body, require_known_agent,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const DEFAULT_JOURNAL_LIMIT: usize = 50;
const MAX_JOURNAL_LIMIT: usize = 200;

static JOURNAL_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn journal_lock() -> &'static Mutex<()> {
    JOURNAL_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentJournalEntry {
    pub month: String,
    pub line: String,
    pub item_id: Option<String>,
}

pub fn journal_dir(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("memory").join("journal")
}

pub fn journal_month_path(root: &Path, agent_id: &str, month: &str) -> PathBuf {
    journal_dir(root, agent_id).join(format!("{month}.md"))
}

/// Converts days since Unix epoch (1970-01-01) to `(year, month, day)` in the proleptic Gregorian
/// calendar (Howard Hinnant's civil-from-days algorithm). Zero external crate dependencies.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = doy - (153 * mp + 2) / 5 + 1; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 }; // [1, 12]
    let year = if m <= 2 { y + 1 } else { y };
    (year, m as u32, d as u32)
}

fn unix_ms_to_utc_parts(unix_ms: i64) -> (String, String) {
    let total_secs = unix_ms.div_euclid(1000);
    let days = total_secs.div_euclid(86_400);
    let secs_of_day = total_secs.rem_euclid(86_400);
    let hour = secs_of_day / 3600;
    let minute = (secs_of_day % 3600) / 60;
    let (year, month, day) = civil_from_days(days);
    (
        format!("{year:04}-{month:02}"),
        format!("{year:04}-{month:02}-{day:02} {hour:02}:{minute:02} UTC"),
    )
}

fn sanitize_inline(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_item_id(line: &str) -> Option<String> {
    let start = line.find("<!-- item:")?;
    let rest = &line[start + "<!-- item:".len()..];
    let end = rest.find(" -->")?;
    let inner = &rest[..end];
    let (id, _status) = inner.split_once(':')?;
    let trimmed = id.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Appends a timestamped work-item entry to `<root>/<agent_id>/memory/journal/YYYY-MM.md`.
/// Deduplicates by `<!-- item:<item_id>:<status> -->` so repeated updates never duplicate lines.
/// Returns `Ok(true)` if written, `Ok(false)` if deduplicated.
pub fn append_work_item_journal_entry_at(
    root: &Path,
    agent_id: &str,
    item_id: &str,
    title: &str,
    status: &str,
    external_url: Option<&str>,
    worktree_branch: Option<&str>,
    now_unix_ms: i64,
) -> Result<bool, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_id = sanitize_inline(item_id).replace([':', '<', '>'], "_");
    let clean_status = sanitize_inline(status).replace([':', '<', '>'], "_");
    let clean_title = sanitize_inline(title);
    if clean_id.is_empty() || clean_title.is_empty() {
        return Ok(false);
    }

    let (month, timestamp) = unix_ms_to_utc_parts(now_unix_ms);
    let marker = format!("<!-- item:{clean_id}:{clean_status} -->");
    let path = journal_month_path(root, agent_id, &month);

    let _guard = journal_lock().lock().unwrap_or_else(|e| e.into_inner());
    let existing = fs::read_to_string(&path).unwrap_or_default();
    if existing.contains(&marker) {
        return Ok(false);
    }

    prepare_file(root, &path)?;
    let needs_header = existing.trim().is_empty();
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not open monthly journal file.")
        })?;

    if needs_header {
        writeln!(file, "# Work Journal ({month})\n").map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not write monthly journal header.")
        })?;
    }

    let mut line = format!("- [{timestamp}] **{clean_status}** — {clean_title}");
    if let Some(branch) = worktree_branch.map(sanitize_inline).filter(|s| !s.is_empty()) {
        line.push_str(&format!(" (branch: `{branch}`)"));
    }
    if let Some(url) = external_url.map(sanitize_inline).filter(|s| !s.is_empty()) {
        line.push_str(&format!(" — {url}"));
    }
    line.push_str(&format!(" {marker}"));

    writeln!(file, "{line}").map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not append monthly journal entry.")
    })?;
    Ok(true)
}

/// Lists monthly work journal entries newest-first, capped at `limit`.
pub fn list_agent_journal_entries_at(
    root: &Path,
    agent_id: &str,
    limit: usize,
) -> Result<Vec<AgentJournalEntry>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if limit == 0 {
        return Ok(Vec::new());
    }
    let dir = journal_dir(root, agent_id);
    let read_dir = match fs::read_dir(&dir) {
        Ok(rd) => rd,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => {
            return Err(AgentMindError::new(
                "agent_data_unreadable",
                "Could not list monthly journal files.",
            ))
        }
    };

    let mut months: Vec<(String, PathBuf)> = Vec::new();
    for entry in read_dir.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if stem.len() == 7 && stem.as_bytes()[4] == b'-' {
            months.push((stem.to_string(), path));
        }
    }
    months.sort_by(|a, b| b.0.cmp(&a.0));

    let mut results = Vec::new();
    for (month, path) in months {
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let mut lines: Vec<&str> = content
            .lines()
            .map(str::trim)
            .filter(|l| l.starts_with("- "))
            .collect();
        lines.reverse();
        for line in lines {
            results.push(AgentJournalEntry {
                month: month.clone(),
                item_id: extract_item_id(line),
                line: line.to_string(),
            });
            if results.len() >= limit {
                return Ok(results);
            }
        }
    }
    Ok(results)
}

#[tauri::command]
pub fn list_agent_journal_entries(request: Option<Value>) -> Result<Value, String> {
    let raw = request.unwrap_or_else(|| json!({}));
    let req = request_body(&raw);
    let agent_id = req.get("agentId").and_then(Value::as_str).unwrap_or("");
    require_known_agent(agent_id).map_err(|err| err.message)?;
    let limit = req
        .get("limit")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(DEFAULT_JOURNAL_LIMIT)
        .clamp(1, MAX_JOURNAL_LIMIT);
    let entries = list_agent_journal_entries_at(&crate::agent_mind::utils::agents_root(), agent_id, limit)
        .map_err(|err| err.message)?;
    Ok(json!({
        "ok": true,
        "entries": entries,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    fn temp_agent() -> (PathBuf, String) {
        let root = std::env::temp_dir().join(format!("kite-journal-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();
        (root, aid)
    }

    #[test]
    fn utc_civil_date_handles_epoch_and_leap_year() {
        assert_eq!(
            unix_ms_to_utc_parts(0),
            ("1970-01".to_string(), "1970-01-01 00:00 UTC".to_string())
        );
        // 2024-02-29 14:30:00 UTC
        assert_eq!(
            unix_ms_to_utc_parts(1_709_217_000_000),
            ("2024-02".to_string(), "2024-02-29 14:30 UTC".to_string())
        );
        // 2026-12-19 21:35:00 UTC
        assert_eq!(
            unix_ms_to_utc_parts(1_797_716_100_000),
            ("2026-12".to_string(), "2026-12-19 21:35 UTC".to_string())
        );
    }

    #[test]
    fn append_deduplicates_same_item_and_status_but_allows_status_change() {
        let (root, aid) = temp_agent();
        let ts = 1_709_217_000_000;
        let first = append_work_item_journal_entry_at(
            &root,
            &aid,
            "item-42",
            "Fix retry backoff",
            "in_progress",
            Some("https://example.com/pr/42"),
            Some("feat/retry"),
            ts,
        )
        .unwrap();
        assert!(first);

        let dup = append_work_item_journal_entry_at(
            &root,
            &aid,
            "item-42",
            "Fix retry backoff",
            "in_progress",
            Some("https://example.com/pr/42"),
            Some("feat/retry"),
            ts + 60_000,
        )
        .unwrap();
        assert!(!dup);

        let done = append_work_item_journal_entry_at(
            &root,
            &aid,
            "item-42",
            "Fix retry backoff",
            "done",
            Some("https://example.com/pr/42"),
            Some("feat/retry"),
            ts + 120_000,
        )
        .unwrap();
        assert!(done);

        let entries = list_agent_journal_entries_at(&root, &aid, 10).unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].month, "2024-02");
        assert_eq!(entries[0].item_id.as_deref(), Some("item-42"));
        assert!(entries[0].line.contains("**done**"));
        assert!(entries[1].line.contains("**in_progress**"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn list_returns_newest_month_first_and_respects_limit() {
        let (root, aid) = temp_agent();
        append_work_item_journal_entry_at(
            &root,
            &aid,
            "a1",
            "Older task",
            "done",
            None,
            None,
            1_704_067_200_000, // 2024-01-01
        )
        .unwrap();
        append_work_item_journal_entry_at(
            &root,
            &aid,
            "b2",
            "Newer task",
            "done",
            None,
            None,
            1_709_217_000_000, // 2024-02-29
        )
        .unwrap();

        let one = list_agent_journal_entries_at(&root, &aid, 1).unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].month, "2024-02");
        assert_eq!(one[0].item_id.as_deref(), Some("b2"));
        let _ = fs::remove_dir_all(&root);
    }
}
