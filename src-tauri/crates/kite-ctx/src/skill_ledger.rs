//! Content-addressed skill snapshot ledger and fail-closed rollback engine.
//!
//! Stores immutable SHA-256 content blobs under `<skills_dir>/.ledger/blobs/` and
//! appends audit entries to `<skills_dir>/.ledger/history.jsonl`.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::tokens::sha256_hex;

static ENTRY_SEQ: AtomicU64 = AtomicU64::new(1);

const LEDGER_DIR_NAME: &str = ".ledger";
const BLOBS_DIR_NAME: &str = "blobs";
const HISTORY_FILE_NAME: &str = "history.jsonl";
const MAX_DIFF_CHARS: usize = 4_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RollbackMode {
    /// Restore the snapshot recorded by `entry.prev_hash` (undoes that edit).
    RevertEntryChange,
    /// Restore the snapshot recorded by `entry.new_hash` (restores that version).
    RestoreEntrySnapshot,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillLedgerEntry {
    pub entry_id: String,
    pub skill_id: String,
    pub op: String,
    pub actor: String,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub prev_hash: Option<String>,
    pub new_hash: String,
    pub timestamp_ms: i64,
    #[serde(default)]
    pub diff_summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillLedgerDiff {
    pub entry: SkillLedgerEntry,
    pub before: String,
    pub after: String,
    pub unified_diff: String,
}

pub fn validate_skill_id_token(skill_id: &str) -> Result<()> {
    let valid = !skill_id.is_empty()
        && skill_id.len() <= 64
        && skill_id.as_bytes()[0].is_ascii_alphanumeric()
        && skill_id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
    if !valid {
        return Err(CtxError::InvalidInput(format!(
            "Invalid skill id '{skill_id}'"
        )));
    }
    Ok(())
}

fn validate_sha256_token(hash: &str) -> Result<()> {
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(CtxError::InvalidInput(format!(
            "Invalid SHA-256 hash '{hash}'"
        )));
    }
    Ok(())
}

fn ledger_dir(skills_dir: &Path) -> PathBuf {
    skills_dir.join(LEDGER_DIR_NAME)
}

fn blobs_dir(skills_dir: &Path) -> PathBuf {
    ledger_dir(skills_dir).join(BLOBS_DIR_NAME)
}

fn history_path(skills_dir: &Path) -> PathBuf {
    ledger_dir(skills_dir).join(HISTORY_FILE_NAME)
}

fn blob_path(skills_dir: &Path, hash: &str) -> Result<PathBuf> {
    validate_sha256_token(hash)?;
    Ok(blobs_dir(skills_dir).join(format!("{hash}.blob")))
}

/// Writes UTF-8 content into `.ledger/blobs/<sha256>.blob` atomically if absent.
pub fn write_blob(skills_dir: &Path, content: &str) -> Result<String> {
    let hash = sha256_hex(content);
    let dir = blobs_dir(skills_dir);
    fs::create_dir_all(&dir)?;
    let target = blob_path(skills_dir, &hash)?;
    if target.is_file() {
        return Ok(hash);
    }
    let tmp = dir.join(format!("{hash}.{}.tmp", std::process::id()));
    fs::write(&tmp, content.as_bytes())?;
    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        if !target.is_file() {
            return Err(CtxError::Io(err));
        }
    }
    Ok(hash)
}

/// Reads a previously stored SHA-256 blob, failing closed if missing or corrupt.
pub fn read_blob(skills_dir: &Path, hash: &str) -> Result<String> {
    let path = blob_path(skills_dir, hash)?;
    let Ok(bytes) = fs::read(&path) else {
        return Err(CtxError::NotFound(format!(
            "Missing ledger blob '{hash}'"
        )));
    };
    let text = String::from_utf8(bytes)
        .map_err(|_| CtxError::InvalidInput(format!("Blob '{hash}' is not valid UTF-8")))?;
    let actual_hash = sha256_hex(&text);
    if actual_hash != hash {
        return Err(CtxError::InvalidInput(format!(
            "Corrupt ledger blob '{hash}' (checksum mismatch)"
        )));
    }
    Ok(text)
}

/// Computes a bounded human-readable diff summary and hunk text between two versions.
pub fn compute_compact_diff(before: &str, after: &str) -> (String, String) {
    let old_lines: Vec<&str> = before.lines().collect();
    let new_lines: Vec<&str> = after.lines().collect();

    let mut prefix = 0usize;
    while prefix < old_lines.len()
        && prefix < new_lines.len()
        && old_lines[prefix] == new_lines[prefix]
    {
        prefix += 1;
    }

    let mut suffix = 0usize;
    while suffix + prefix < old_lines.len()
        && suffix + prefix < new_lines.len()
        && old_lines[old_lines.len() - 1 - suffix] == new_lines[new_lines.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let removed_slice = &old_lines[prefix..old_lines.len().saturating_sub(suffix)];
    let added_slice = &new_lines[prefix..new_lines.len().saturating_sub(suffix)];
    let summary = format!("+{} / -{} lines", added_slice.len(), removed_slice.len());

    let mut diff_lines = Vec::new();
    let context_start = prefix.saturating_sub(2);
    for line in &old_lines[context_start..prefix] {
        diff_lines.push(format!(" {line}"));
    }
    for line in removed_slice {
        diff_lines.push(format!("-{line}"));
    }
    for line in added_slice {
        diff_lines.push(format!("+{line}"));
    }
    let tail_start = old_lines.len().saturating_sub(suffix);
    let tail_end = (tail_start + 2).min(old_lines.len());
    for line in &old_lines[tail_start..tail_end] {
        diff_lines.push(format!(" {line}"));
    }

    let mut unified = diff_lines.join("\n");
    if unified.chars().count() > MAX_DIFF_CHARS {
        let mut clipped: String = unified.chars().take(MAX_DIFF_CHARS).collect();
        clipped.push_str("\n... [diff truncated]");
        unified = clipped;
    }
    (summary, unified)
}

/// Records a skill create/patch/archive/restore/rollback operation in the append-only ledger.
#[allow(clippy::too_many_arguments)]
pub fn record_skill_change(
    skills_dir: &Path,
    skill_id: &str,
    op: &str,
    actor: &str,
    reason: Option<&str>,
    before: Option<&str>,
    after: &str,
    timestamp_ms: i64,
) -> Result<SkillLedgerEntry> {
    validate_skill_id_token(skill_id)?;
    let prev_hash = match before {
        Some(prev) => Some(write_blob(skills_dir, prev)?),
        None => None,
    };
    let new_hash = write_blob(skills_dir, after)?;
    let (diff_summary, _) = compute_compact_diff(before.unwrap_or(""), after);

    let short_tag: String = new_hash.chars().take(8).collect();
    let seq = ENTRY_SEQ.fetch_add(1, Ordering::Relaxed);
    let entry = SkillLedgerEntry {
        entry_id: format!("{timestamp_ms}-{seq}-{short_tag}"),
        skill_id: skill_id.to_string(),
        op: op.to_string(),
        actor: actor.to_string(),
        reason: reason.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()),
        prev_hash,
        new_hash,
        timestamp_ms,
        diff_summary,
    };

    let dir = ledger_dir(skills_dir);
    fs::create_dir_all(&dir)?;
    let mut line = serde_json::to_string(&entry)?;
    line.push('\n');
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(history_path(skills_dir))?;
    file.write_all(line.as_bytes())?;
    Ok(entry)
}

/// Lists ledger entries in reverse-chronological order, optionally filtered by `skill_id`.
pub fn list_skill_ledger(
    skills_dir: &Path,
    skill_id: Option<&str>,
    limit: usize,
) -> Result<Vec<SkillLedgerEntry>> {
    if let Some(id) = skill_id {
        validate_skill_id_token(id)?;
    }
    let path = history_path(skills_dir);
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let raw = fs::read_to_string(&path)?;
    let mut entries: Vec<SkillLedgerEntry> = raw
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| serde_json::from_str::<SkillLedgerEntry>(l).ok())
        .filter(|e| skill_id.is_none_or(|id| e.skill_id == id))
        .collect();
    entries.reverse();
    if limit > 0 && entries.len() > limit {
        entries.truncate(limit);
    }
    Ok(entries)
}

/// Returns the before/after snapshots and compact diff for one ledger entry.
pub fn diff_ledger_entry(skills_dir: &Path, entry_id: &str) -> Result<SkillLedgerDiff> {
    let entries = list_skill_ledger(skills_dir, None, 0)?;
    let Some(entry) = entries.into_iter().find(|e| e.entry_id == entry_id) else {
        return Err(CtxError::NotFound(format!(
            "Skill ledger entry '{entry_id}' not found"
        )));
    };
    let before = match entry.prev_hash.as_deref() {
        Some(prev) => read_blob(skills_dir, prev)?,
        None => String::new(),
    };
    let after = read_blob(skills_dir, &entry.new_hash)?;
    let (_, unified_diff) = compute_compact_diff(&before, &after);
    Ok(SkillLedgerDiff {
        entry,
        before,
        after,
        unified_diff,
    })
}

/// Resolves the target content for rolling back `entry_id` fail-closed.
/// Never modifies the ledger or skill file until the target blob passes SHA-256 verification.
pub fn resolve_rollback_content(
    skills_dir: &Path,
    entry_id: &str,
    mode: RollbackMode,
) -> Result<(SkillLedgerEntry, String)> {
    let entries = list_skill_ledger(skills_dir, None, 0)?;
    let Some(entry) = entries.into_iter().find(|e| e.entry_id == entry_id) else {
        return Err(CtxError::NotFound(format!(
            "Skill ledger entry '{entry_id}' not found"
        )));
    };
    let target_hash = match mode {
        RollbackMode::RevertEntryChange => entry.prev_hash.as_deref().ok_or_else(|| {
            CtxError::InvalidInput(format!(
                "Entry '{entry_id}' has no previous snapshot to revert to"
            ))
        })?,
        RollbackMode::RestoreEntrySnapshot => entry.new_hash.as_str(),
    };
    let content = read_blob(skills_dir, target_hash)?;
    Ok((entry, content))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn ledger_records_diffs_and_rolls_back_fail_closed() {
        let tmp = TempDir::new().unwrap();
        let skills_dir = tmp.path();

        let e1 = record_skill_change(
            skills_dir,
            "deploy-check",
            "create",
            "agent",
            Some("initial capture"),
            None,
            "---\nname: Deploy Check\n---\nStep 1\n",
            1_700_000_000_000,
        )
        .unwrap();
        let e2 = record_skill_change(
            skills_dir,
            "deploy-check",
            "patch",
            "agent",
            Some("add test gate"),
            Some("---\nname: Deploy Check\n---\nStep 1\n"),
            "---\nname: Deploy Check\n---\nStep 1\nStep 2: run tests\n",
            1_700_000_001_000,
        )
        .unwrap();

        let history = list_skill_ledger(skills_dir, Some("deploy-check"), 10).unwrap();
        assert_eq!(history.len(), 2);
        assert_eq!(history[0].entry_id, e2.entry_id);
        assert_eq!(history[1].entry_id, e1.entry_id);

        let diff = diff_ledger_entry(skills_dir, &e2.entry_id).unwrap();
        assert!(diff.unified_diff.contains("+Step 2: run tests"));
        assert_eq!(diff.entry.diff_summary, "+1 / -0 lines");

        let (entry, restored) =
            resolve_rollback_content(skills_dir, &e2.entry_id, RollbackMode::RevertEntryChange)
                .unwrap();
        assert_eq!(entry.skill_id, "deploy-check");
        assert!(restored.ends_with("Step 1\n"));
        assert!(!restored.contains("Step 2"));

        // Corrupt the blob -> fail-closed checksum error
        let bad_blob = blob_path(skills_dir, &e1.new_hash).unwrap();
        fs::write(&bad_blob, b"tampered").unwrap();
        assert!(
            resolve_rollback_content(skills_dir, &e2.entry_id, RollbackMode::RevertEntryChange)
                .is_err()
        );
    }
}
