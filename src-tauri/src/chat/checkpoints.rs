//! Hidden Git checkpoints captured before a turn starts.
//!
//! A checkpoint is a ref under `refs/kite/checkpoints/<thread>/<run>`. Capture
//! uses `git stash create` and `git update-ref`, so it does not commit on the
//! user's branch and does not move HEAD. File restore is refused before any
//! git command unless the provider can rewind and the thread has its own
//! isolated checkout.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Output};

pub const CHECKPOINT_REF_PREFIX: &str = "refs/kite/checkpoints";

pub const PROVIDER_CANNOT_REWIND: &str = "The provider cannot rewind this conversation.";

pub const CHECKOUT_NOT_ISOLATED: &str =
    "File restore stays off unless this thread has its own isolated checkout.";

/// `refs/kite/checkpoints/<thread>/<run>`. `/` and spaces cannot add a component.
pub fn checkpoint_ref_name(thread_id: &str, run_id: &str) -> String {
    format!(
        "{CHECKPOINT_REF_PREFIX}/{}/{}",
        sanitize_ref_component(thread_id),
        sanitize_ref_component(run_id)
    )
}

/// True only for an explicit JSON boolean `providerCanRewind: true`.
pub fn provider_can_rewind(thread: &Value) -> bool {
    thread.get("providerCanRewind").and_then(Value::as_bool) == Some(true)
}

/// True only for an explicit JSON boolean `isolatedCheckout: true`. Missing is false.
pub fn isolated_checkout(thread: &Value) -> bool {
    thread.get("isolatedCheckout").and_then(Value::as_bool) == Some(true)
}

/// The refusal, if file restore must not run. This reads JSON only.
pub fn file_restore_refusal(thread: &Value) -> Option<&'static str> {
    if !provider_can_rewind(thread) {
        return Some(PROVIDER_CANNOT_REWIND);
    }
    if !isolated_checkout(thread) {
        return Some(CHECKOUT_NOT_ISOLATED);
    }
    None
}

/// Stores `checkpointRef` on the thread value. Persistence is the caller's job.
pub fn record_checkpoint_ref(thread: &mut Value, ref_name: &str) {
    if let Some(object) = thread.as_object_mut() {
        object.insert(
            "checkpointRef".to_string(),
            Value::String(ref_name.to_string()),
        );
    }
}

/// Stores `runCheckpoints[run_id] = ref_name` on the thread value.
pub fn record_run_checkpoint_ref(thread: &mut Value, run_id: &str, ref_name: &str) {
    let rid = run_id.trim();
    if rid.is_empty() || !is_safe_checkpoint_ref(ref_name) {
        return;
    }
    if let Some(object) = thread.as_object_mut() {
        let entry = object
            .entry("runCheckpoints".to_string())
            .or_insert_with(|| json!({}));
        if !entry.is_object() {
            *entry = json!({});
        }
        if let Some(map) = entry.as_object_mut() {
            map.insert(rid.to_string(), Value::String(ref_name.to_string()));
        }
    }
}

/// Returns the stored checkpoint ref for `run_id`, when valid.
pub fn run_checkpoint_ref(thread: &Value, run_id: &str) -> Option<String> {
    let rid = run_id.trim();
    if rid.is_empty() {
        return None;
    }
    thread
        .get("runCheckpoints")
        .and_then(|v| v.get(rid))
        .and_then(Value::as_str)
        .filter(|name| is_safe_checkpoint_ref(name))
        .map(str::to_string)
}

/// Captures a checkpoint once per `(thread_id, run_id)` before the first mutating
/// action of the turn when one has not already been recorded for that run.
pub fn ensure_turn_checkpoint_for_run(
    thread: &mut Value,
    thread_id: &str,
    run_id: &str,
) -> Option<String> {
    if let Some(existing) = run_checkpoint_ref(thread, run_id) {
        if thread
            .get("checkpointRef")
            .and_then(Value::as_str)
            .is_none_or(|s| !is_safe_checkpoint_ref(s))
        {
            record_checkpoint_ref(thread, &existing);
        }
        return Some(existing);
    }
    let ref_name = capture_for_thread(thread, thread_id, run_id)?;
    record_checkpoint_ref(thread, &ref_name);
    record_run_checkpoint_ref(thread, run_id, &ref_name);
    Some(ref_name)
}

/// Ensures a checkpoint exists for `(thread_id, run_id)` on the persisted thread in
/// `persist::threads()` without holding the threads lock across git subprocesses.
pub fn ensure_turn_checkpoint_on_stored_thread(thread_id: &str, run_id: &str) -> Option<String> {
    let tid = thread_id.trim();
    let rid = run_id.trim();
    if tid.is_empty() {
        return None;
    }
    let effective_run_id = if rid.is_empty() { "turn" } else { rid };
    let snapshot = {
        let stored = crate::persist::threads().lock().ok()?;
        let thread = stored
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))?;
        if let Some(existing) = run_checkpoint_ref(thread, effective_run_id) {
            return Some(existing);
        }
        thread.clone()
    };

    let ref_name = capture_for_thread(&snapshot, tid, effective_run_id)?;
    let mut updated = false;
    if let Ok(mut stored) = crate::persist::threads().lock() {
        if let Some(thread) = stored
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
        {
            if let Some(existing) = run_checkpoint_ref(thread, effective_run_id) {
                return Some(existing);
            }
            record_checkpoint_ref(thread, &ref_name);
            record_run_checkpoint_ref(thread, effective_run_id, &ref_name);
            crate::chat::threads::touch(thread);
            updated = true;
        }
    }
    if updated {
        crate::persist::persist_async();
    }
    Some(ref_name)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutonomousActionWhy {
    pub deciding_layer: String,
    pub deciding_label: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutonomousActionLedgerEntry {
    pub id: String,
    pub thread_id: String,
    pub run_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    pub tool_name: String,
    pub action_summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    pub why: AutonomousActionWhy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_target: Option<String>,
    pub undoable: bool,
    #[serde(default)]
    pub undone: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undone_at_unix_ms: Option<i64>,
    pub created_at_unix_ms: i64,
}

pub struct AutonomousActionRecordInput<'a> {
    pub thread_id: &'a str,
    pub run_id: &'a str,
    pub item_id: Option<&'a str>,
    pub tool_name: &'a str,
    pub title: Option<&'a str>,
    pub target_path: Option<&'a str>,
    pub command: Option<&'a str>,
    pub resolution: &'a crate::autonomy::AutonomyResolution,
    pub checkpoint_ref: Option<&'a str>,
    pub undo_kind: Option<&'a str>,
    pub undo_target: Option<&'a str>,
    pub created_at_unix_ms: i64,
}

const MAX_THREAD_ACTION_LEDGER_ENTRIES: usize = 200;

fn clip_ledger_text(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

pub fn summarize_autonomous_action(
    tool_name: &str,
    title: Option<&str>,
    target_path: Option<&str>,
    command: Option<&str>,
) -> String {
    if let Some(cmd) = command.map(str::trim).filter(|s| !s.is_empty()) {
        return format!("Ran {}", clip_ledger_text(cmd, 80));
    }
    if let Some(path) = target_path.map(str::trim).filter(|s| !s.is_empty()) {
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        let verb = match canon.as_str() {
            "write_file" | "write_to_file" | "create_file" => "Wrote",
            "edit_file" | "replace_file_content" | "multi_replace_file_content" | "patch"
            | "apply_patch" => "Edited",
            "delete_file" | "remove_file" | "rm" => "Deleted",
            "mv" | "move_file" | "rename_file" => "Moved",
            _ => tool_name.trim(),
        };
        if verb.is_empty() {
            return clip_ledger_text(path, 96);
        }
        return format!("{verb} {}", clip_ledger_text(path, 80));
    }
    if let Some(t) = title.map(str::trim).filter(|s| !s.is_empty()) {
        return clip_ledger_text(t, 96);
    }
    let clean_tool = tool_name.trim();
    if clean_tool.is_empty() {
        "Autonomous action".to_string()
    } else {
        clean_tool.to_string()
    }
}

fn opt_clean_str(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn ledger_entry_matches_action(
    entry: &Value,
    run_id_clean: &str,
    tool_name: &str,
    target_path_clean: Option<&str>,
    command_clean: Option<&str>,
) -> bool {
    if entry.get("runId").and_then(Value::as_str) != Some(run_id_clean) {
        return false;
    }
    if let Some(cmd) = command_clean {
        return entry.get("command").and_then(Value::as_str) == Some(cmd);
    }
    if entry.get("command").and_then(Value::as_str).is_some() {
        return false;
    }
    let entry_tool = entry.get("toolName").and_then(Value::as_str).unwrap_or("");
    let entry_canon = crate::sensitive_guard::canonical_mcp_tool_name(entry_tool);
    let incoming_canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
    if let Some(path) = target_path_clean {
        return entry.get("targetPath").and_then(Value::as_str) == Some(path)
            && entry_canon == incoming_canon;
    }
    entry.get("targetPath").and_then(Value::as_str).is_none() && entry_canon == incoming_canon
}

/// Reconciles `actionLedger` entries when fallback tool item IDs (`t_<runId>_...`)
/// are superseded by live provider IDs (`call_...`), preventing duplicate ledger entries.
pub fn repoint_action_ledger_item_id(
    thread: &mut Value,
    old_item_id: &str,
    new_item_id: &str,
) -> bool {
    let old_id = old_item_id.trim();
    let new_id = new_item_id.trim();
    if old_id.is_empty() || new_id.is_empty() || old_id == new_id {
        return false;
    }
    let Some(arr) = thread.get_mut("actionLedger").and_then(Value::as_array_mut) else {
        return false;
    };
    let has_new = arr
        .iter()
        .any(|e| e.get("itemId").and_then(Value::as_str) == Some(new_id));
    let mut changed = false;
    if has_new {
        let mut carried_cp: Option<String> = None;
        let mut carried_undone = false;
        let mut carried_undone_at: Option<i64> = None;
        let before_len = arr.len();
        arr.retain(|e| {
            if e.get("itemId").and_then(Value::as_str) == Some(old_id) {
                if carried_cp.is_none() {
                    carried_cp = e
                        .get("checkpointRef")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }
                if e.get("undone").and_then(Value::as_bool) == Some(true) {
                    carried_undone = true;
                    carried_undone_at = e.get("undoneAtUnixMs").and_then(Value::as_i64);
                }
                false
            } else {
                true
            }
        });
        if arr.len() != before_len {
            changed = true;
            if let Some(target) = arr
                .iter_mut()
                .find(|e| e.get("itemId").and_then(Value::as_str) == Some(new_id))
            {
                if target.get("checkpointRef").is_none_or(Value::is_null) {
                    if let Some(cp) = carried_cp {
                        target["checkpointRef"] = json!(cp.clone());
                        if target.get("undoTarget").is_none_or(Value::is_null) {
                            target["undoKind"] = json!("checkpoint");
                            target["undoTarget"] = json!(cp);
                            target["undoable"] = json!(true);
                        }
                    }
                }
                if carried_undone {
                    target["undone"] = json!(true);
                    if let Some(ts) = carried_undone_at {
                        target["undoneAtUnixMs"] = json!(ts);
                    }
                }
            }
        }
    } else {
        for e in arr.iter_mut() {
            if e.get("itemId").and_then(Value::as_str) == Some(old_id) {
                e["itemId"] = json!(new_id);
                changed = true;
            }
        }
    }
    changed
}

/// Batch variant of `repoint_action_ledger_item_id` for fallback-to-live ID maps.
pub fn repoint_action_ledger_item_ids(
    thread: &mut Value,
    repointed: &std::collections::HashMap<String, String>,
) -> bool {
    let mut changed = false;
    for (old_id, new_id) in repointed {
        if repoint_action_ledger_item_id(thread, old_id, new_id) {
            changed = true;
        }
    }
    changed
}

/// Records or updates a structured D1 autonomous action ledger entry on `thread`.
pub fn record_autonomous_action_on_thread(
    thread: &mut Value,
    input: AutonomousActionRecordInput<'_>,
) -> AutonomousActionLedgerEntry {
    let run_id_clean = if input.run_id.trim().is_empty() {
        "turn"
    } else {
        input.run_id.trim()
    };
    let item_id_clean = opt_clean_str(input.item_id);
    let target_path_clean = opt_clean_str(input.target_path);
    let command_clean = opt_clean_str(input.command);

    let effective_cp = opt_clean_str(input.checkpoint_ref)
        .filter(|r| is_safe_checkpoint_ref(r))
        .or_else(|| run_checkpoint_ref(thread, run_id_clean))
        .or_else(|| {
            thread
                .get("checkpointRef")
                .and_then(Value::as_str)
                .filter(|r| is_safe_checkpoint_ref(r))
                .map(str::to_string)
        });

    let explicit_undo_kind = opt_clean_str(input.undo_kind);
    let explicit_undo_target = opt_clean_str(input.undo_target);
    let (undo_kind, undo_target) = match (explicit_undo_kind, explicit_undo_target) {
        (Some(k), Some(t)) => (Some(k), Some(t)),
        (_, _) => match effective_cp.clone() {
            Some(cp) => (Some("checkpoint".to_string()), Some(cp)),
            None => (None, None),
        },
    };
    let undoable = undo_target.is_some();
    let action_summary = summarize_autonomous_action(
        input.tool_name,
        input.title,
        target_path_clean.as_deref(),
        command_clean.as_deref(),
    );
    let why = AutonomousActionWhy {
        deciding_layer: input.resolution.deciding_layer.as_str().to_string(),
        deciding_label: input.resolution.deciding_label.clone(),
        reason: input.resolution.reason.clone(),
    };

    if !thread.get("actionLedger").is_some_and(Value::is_array) {
        thread["actionLedger"] = json!([]);
    }

    if let Some(arr) = thread.get_mut("actionLedger").and_then(Value::as_array_mut) {
        if let Some(ref iid) = item_id_clean {
            if let Some(slot) = arr.iter_mut().find(|entry| {
                entry.get("runId").and_then(Value::as_str) == Some(run_id_clean)
                    && entry.get("itemId").and_then(Value::as_str) == Some(iid.as_str())
            }) {
                if let Ok(mut existing) = serde_json::from_value::<AutonomousActionLedgerEntry>(slot.clone()) {
                    existing.action_summary = action_summary;
                    if existing.target_path.is_none() {
                        existing.target_path = target_path_clean;
                    }
                    if existing.command.is_none() {
                        existing.command = command_clean;
                    }
                    if existing.checkpoint_ref.is_none() {
                        existing.checkpoint_ref = effective_cp;
                    }
                    if existing.undo_target.is_none() {
                        existing.undo_kind = undo_kind;
                        existing.undo_target = undo_target;
                        existing.undoable = existing.undo_target.is_some();
                    }
                    if let Ok(val) = serde_json::to_value(&existing) {
                        *slot = val;
                    }
                    return existing;
                }
            }

            if let Some(slot) = arr.iter_mut().rev().find(|entry| {
                entry.get("itemId").is_none_or(Value::is_null)
                    && ledger_entry_matches_action(
                        entry,
                        run_id_clean,
                        input.tool_name.trim(),
                        target_path_clean.as_deref(),
                        command_clean.as_deref(),
                    )
            }) {
                if let Ok(mut existing) = serde_json::from_value::<AutonomousActionLedgerEntry>(slot.clone()) {
                    existing.item_id = Some(iid.clone());
                    existing.action_summary = action_summary;
                    if existing.target_path.is_none() {
                        existing.target_path = target_path_clean;
                    }
                    if existing.command.is_none() {
                        existing.command = command_clean;
                    }
                    if existing.checkpoint_ref.is_none() {
                        existing.checkpoint_ref = effective_cp;
                    }
                    if existing.undo_target.is_none() {
                        existing.undo_kind = undo_kind;
                        existing.undo_target = undo_target;
                        existing.undoable = existing.undo_target.is_some();
                    }
                    if let Ok(val) = serde_json::to_value(&existing) {
                        *slot = val;
                    }
                    return existing;
                }
            }
        } else if let Some(slot) = arr.iter_mut().rev().find(|entry| {
            entry.get("itemId").is_none_or(Value::is_null)
                && ledger_entry_matches_action(
                    entry,
                    run_id_clean,
                    input.tool_name.trim(),
                    target_path_clean.as_deref(),
                    command_clean.as_deref(),
                )
        }) {
            if let Ok(mut existing) = serde_json::from_value::<AutonomousActionLedgerEntry>(slot.clone()) {
                existing.action_summary = action_summary;
                if existing.checkpoint_ref.is_none() {
                    existing.checkpoint_ref = effective_cp;
                }
                if existing.undo_target.is_none() {
                    existing.undo_kind = undo_kind;
                    existing.undo_target = undo_target;
                    existing.undoable = existing.undo_target.is_some();
                }
                if let Ok(val) = serde_json::to_value(&existing) {
                    *slot = val;
                }
                return existing;
            }
        }
    }

    let entry = AutonomousActionLedgerEntry {
        id: format!("ledger-{}", uuid::Uuid::new_v4().simple()),
        thread_id: input.thread_id.trim().to_string(),
        run_id: run_id_clean.to_string(),
        item_id: item_id_clean,
        tool_name: input.tool_name.trim().to_string(),
        action_summary,
        target_path: target_path_clean,
        command: command_clean,
        why,
        checkpoint_ref: effective_cp,
        undo_kind,
        undo_target,
        undoable,
        undone: false,
        undone_at_unix_ms: None,
        created_at_unix_ms: input.created_at_unix_ms,
    };

    if let Some(arr) = thread.get_mut("actionLedger").and_then(Value::as_array_mut) {
        if let Ok(val) = serde_json::to_value(&entry) {
            arr.push(val);
            if arr.len() > MAX_THREAD_ACTION_LEDGER_ENTRIES {
                let drop_count = arr.len() - MAX_THREAD_ACTION_LEDGER_ENTRIES;
                arr.drain(0..drop_count);
            }
        }
    }

    entry
}

/// Persists an autonomous action ledger entry onto the stored thread in `persist::threads()`.
pub fn record_autonomous_action(
    input: AutonomousActionRecordInput<'_>,
) -> Option<AutonomousActionLedgerEntry> {
    let tid = input.thread_id.trim();
    if tid.is_empty() {
        return None;
    }
    let recorded = {
        let mut stored = crate::persist::threads().lock().ok()?;
        let thread = stored
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))?;
        let entry = record_autonomous_action_on_thread(thread, input);
        crate::chat::threads::touch(thread);
        entry
    };
    crate::persist::persist_async();
    Some(recorded)
}

/// Returns all autonomous action ledger entries stored on a thread JSON value.
pub fn list_thread_action_ledger(thread: &Value) -> Vec<AutonomousActionLedgerEntry> {
    thread
        .get("actionLedger")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| serde_json::from_value::<AutonomousActionLedgerEntry>(v.clone()).ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Clean accessor for S2 briefs: lists autonomous action ledger entries for `thread_id`.
pub fn list_thread_action_ledger_by_id(thread_id: &str) -> Vec<AutonomousActionLedgerEntry> {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return Vec::new();
    }
    let Ok(stored) = crate::persist::threads().lock() else {
        return Vec::new();
    };
    stored
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
        .map(list_thread_action_ledger)
        .unwrap_or_default()
}

/// Clean accessor for S2 briefs: returns recent autonomous actions across all threads,
/// sorted newest-first. Set `only_undoable` to keep only actions that can still be undone.
pub fn recent_autonomous_actions(
    limit: usize,
    only_undoable: bool,
) -> Vec<AutonomousActionLedgerEntry> {
    let Ok(stored) = crate::persist::threads().lock() else {
        return Vec::new();
    };
    let mut entries: Vec<AutonomousActionLedgerEntry> = stored
        .iter()
        .flat_map(list_thread_action_ledger)
        .filter(|entry| !only_undoable || (entry.undoable && !entry.undone))
        .collect();
    entries.sort_by(|a, b| b.created_at_unix_ms.cmp(&a.created_at_unix_ms));
    if limit > 0 && entries.len() > limit {
        entries.truncate(limit);
    }
    entries
}

fn thread_owns_checkpoint_ref(thread: &Value, cp_ref: &str) -> bool {
    if !is_safe_checkpoint_ref(cp_ref) {
        return false;
    }
    if thread.get("checkpointRef").and_then(Value::as_str) == Some(cp_ref) {
        return true;
    }
    if thread
        .get("runCheckpoints")
        .and_then(Value::as_object)
        .is_some_and(|map| map.values().any(|v| v.as_str() == Some(cp_ref)))
    {
        return true;
    }
    list_thread_action_ledger(thread)
        .iter()
        .any(|entry| entry.checkpoint_ref.as_deref() == Some(cp_ref))
}

fn revert_commit_in_worktree(worktree: &Path, commit_oid: &str) -> Result<(), String> {
    if !is_oid(commit_oid) {
        return Err("Invalid commit target for branch revert.".to_string());
    }
    let out = git(worktree, &["revert", "--no-edit", commit_oid.trim()])
        .map_err(|err| format!("Failed to execute git revert: {err}"))?;
    if out.status.success() {
        Ok(())
    } else {
        Err(clip_git_error(&out))
    }
}

/// Undoes an autonomous action on `thread_id` by restoring its checkpoint ref or
/// reverting its branch/commit target, then marks matching ledger entries as undone.
pub fn undo_autonomous_action(
    thread_id: &str,
    entry_id: Option<&str>,
    checkpoint_ref: Option<&str>,
) -> Result<Value, String> {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return Err("threadId is required".to_string());
    }
    crate::persist::hydrate_thread(tid);
    let thread = {
        let stored = crate::persist::threads()
            .lock()
            .map_err(|_| "Thread store lock poisoned.".to_string())?;
        stored
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
            .cloned()
    }
    .ok_or_else(|| crate::chat::threads::REWIND_THREAD_MISSING.to_string())?;

    let worktree = workspace_dir(&thread)
        .filter(|p| p.is_dir())
        .ok_or_else(|| "The workspace folder is unavailable.".to_string())?;

    let ledger = list_thread_action_ledger(&thread);
    let requested_entry_id = opt_clean_str(entry_id);
    let requested_cp = opt_clean_str(checkpoint_ref);

    let matched_entry = if let Some(ref eid) = requested_entry_id {
        let entry = ledger
            .iter()
            .find(|e| e.id == *eid)
            .cloned()
            .ok_or_else(|| "Autonomous action ledger entry not found.".to_string())?;
        if entry.undone {
            return Err("This autonomous action has already been undone.".to_string());
        }
        Some(entry)
    } else if let Some(ref cp) = requested_cp {
        ledger
            .iter()
            .rev()
            .find(|e| e.checkpoint_ref.as_deref() == Some(cp.as_str()) && !e.undone)
            .cloned()
    } else {
        ledger
            .iter()
            .rev()
            .find(|e| e.undoable && !e.undone)
            .cloned()
    };

    let (undo_kind, undo_target, resolved_entry_id) = if let Some(ref entry) = matched_entry {
        let kind = entry
            .undo_kind
            .clone()
            .unwrap_or_else(|| "checkpoint".to_string());
        let target = entry
            .undo_target
            .clone()
            .or_else(|| entry.checkpoint_ref.clone())
            .or_else(|| requested_cp.clone())
            .ok_or_else(|| "No undo target is stored for this autonomous action.".to_string())?;
        (kind, target, Some(entry.id.clone()))
    } else if let Some(cp) = requested_cp.or_else(|| {
        thread
            .get("checkpointRef")
            .and_then(Value::as_str)
            .map(str::to_string)
    }) {
        ("checkpoint".to_string(), cp, None)
    } else {
        return Err("No checkpoint or undo target is stored for this thread.".to_string());
    };

    let mut restored_checkpoint_ref: Option<String> = None;
    if matches!(undo_kind.as_str(), "branch_revert" | "commit_revert") {
        revert_commit_in_worktree(&worktree, &undo_target)?;
    } else {
        if !thread_owns_checkpoint_ref(&thread, &undo_target) {
            return Err("No valid checkpoint is stored for this thread.".to_string());
        }
        apply_checkpoint(&worktree, &undo_target)?;
        restored_checkpoint_ref = Some(undo_target.clone());
    }

    let now = crate::chat::utils::now_ms();
    let updated_thread = {
        let mut stored = crate::persist::threads()
            .lock()
            .map_err(|_| "Thread store lock poisoned.".to_string())?;
        let target_thread = stored
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
            .ok_or_else(|| crate::chat::threads::REWIND_THREAD_MISSING.to_string())?;

        let mut undone_item_ids: Vec<String> = Vec::new();
        if let Some(arr) = target_thread
            .get_mut("actionLedger")
            .and_then(Value::as_array_mut)
        {
            for slot in arr.iter_mut() {
                let slot_id = slot.get("id").and_then(Value::as_str).unwrap_or("");
                let slot_cp = slot.get("checkpointRef").and_then(Value::as_str);
                let matches_entry = resolved_entry_id
                    .as_deref()
                    .is_some_and(|eid| slot_id == eid);
                let matches_checkpoint = restored_checkpoint_ref
                    .as_deref()
                    .is_some_and(|cp| slot_cp == Some(cp));
                if matches_entry || matches_checkpoint {
                    slot["undone"] = json!(true);
                    slot["undoneAtUnixMs"] = json!(now);
                    if let Some(iid) = slot.get("itemId").and_then(Value::as_str) {
                        undone_item_ids.push(iid.to_string());
                    }
                }
            }
        }
        if let Some(items) = target_thread.get_mut("items").and_then(Value::as_array_mut) {
            for item in items.iter_mut() {
                let iid = item.get("id").and_then(Value::as_str).unwrap_or("");
                let matches_entry = resolved_entry_id.as_deref().is_some_and(|eid| {
                    item.pointer("/autonomousAction/id").and_then(Value::as_str) == Some(eid)
                });
                let matches_cp = restored_checkpoint_ref.as_deref().is_some_and(|cp| {
                    item.pointer("/autonomousAction/checkpointRef")
                        .and_then(Value::as_str)
                        == Some(cp)
                });
                if matches_entry || matches_cp || undone_item_ids.iter().any(|id| id == iid) {
                    if let Some(auto_obj) =
                        item.get_mut("autonomousAction").and_then(Value::as_object_mut)
                    {
                        auto_obj.insert("undone".to_string(), json!(true));
                        auto_obj.insert("undoneAtUnixMs".to_string(), json!(now));
                    }
                }
            }
        }
        crate::chat::threads::touch(target_thread);
        target_thread.clone()
    };
    crate::persist::persist();

    Ok(json!({
        "restored": true,
        "thread": updated_thread,
        "undoneEntryId": resolved_entry_id,
        "checkpointRef": restored_checkpoint_ref.unwrap_or(undo_target),
        "error": Value::Null,
    }))
}

/// The workspace folder for a thread, when one is registered and present.
pub fn workspace_dir(thread: &Value) -> Option<PathBuf> {
    if let Some(dir) = thread
        .get("worktreePath")
        .or_else(|| thread.get("workingDirectory"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
    {
        return Some(dir);
    }
    let id = thread
        .get("workspaceId")
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())?;
    let folder = crate::persist::workspace_path(id)?;
    let path = PathBuf::from(folder);
    if path.is_dir() {
        Some(path)
    } else {
        None
    }
}

/// Captures a checkpoint for the thread's workspace. `None` means the turn still starts.
pub fn capture_for_thread(thread: &Value, thread_id: &str, run_id: &str) -> Option<String> {
    let dir = workspace_dir(thread)?;
    capture_turn_checkpoint(&dir, thread_id, run_id)
}

fn normalize_slash_path(raw: &str) -> String {
    let stripped = raw.trim().strip_prefix(r"\\?\").unwrap_or(raw.trim());
    stripped.replace('\\', "/")
}

fn resolve_worktree_paths(
    worktree: Option<&Path>,
    raw_file_path: &str,
) -> Option<(String, PathBuf, Option<String>)> {
    let trimmed = raw_file_path.trim();
    if trimmed.is_empty() {
        return None;
    }

    let raw_norm = normalize_slash_path(trimmed);
    let raw_p = Path::new(trimmed);

    if let Some(wt) = worktree {
        let wt_norm = normalize_slash_path(&wt.to_string_lossy());
        let wt_parts: Vec<&str> = wt_norm.split('/').filter(|s| !s.is_empty()).collect();

        if raw_p.is_relative() {
            let clean_rel = raw_norm.trim_start_matches("./").to_string();
            let abs = wt.join(trimmed);
            let key = if cfg!(windows) {
                clean_rel.to_ascii_lowercase()
            } else {
                clean_rel.clone()
            };
            return Some((key, abs, Some(clean_rel)));
        }

        let target_parts: Vec<&str> = raw_norm.split('/').filter(|s| !s.is_empty()).collect();
        let same_prefix = target_parts.len() > wt_parts.len()
            && wt_parts.iter().zip(target_parts.iter()).all(|(a, b)| {
                if cfg!(windows) {
                    a.eq_ignore_ascii_case(b)
                } else {
                    a == b
                }
            });
        if same_prefix {
            let rel = target_parts[wt_parts.len()..].join("/");
            let key = if cfg!(windows) {
                rel.to_ascii_lowercase()
            } else {
                rel.clone()
            };
            return Some((key, raw_p.to_path_buf(), Some(rel)));
        }

        // Canonical fallback if symlink / short 8.3 path differs on disk.
        if let (Ok(canon_wt), Ok(canon_target)) = (std::fs::canonicalize(wt), std::fs::canonicalize(raw_p)) {
            if let Ok(stripped) = canon_target.strip_prefix(&canon_wt) {
                let rel = normalize_slash_path(&stripped.to_string_lossy());
                if !rel.is_empty() {
                    let key = if cfg!(windows) {
                        rel.to_ascii_lowercase()
                    } else {
                        rel.clone()
                    };
                    return Some((key, raw_p.to_path_buf(), Some(rel)));
                }
            }
        }
    }

    if raw_p.is_absolute() {
        let key = if cfg!(windows) {
            raw_norm.to_ascii_lowercase()
        } else {
            raw_norm
        };
        return Some((key, raw_p.to_path_buf(), None));
    }

    None
}

fn read_text_if_small(path: &Path) -> Option<String> {
    const MAX_DIFF_BYTES: u64 = 2 * 1024 * 1024;
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_DIFF_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn git_show_checkpoint_file(worktree: &Path, checkpoint_ref: &str, rel_path: &str) -> Option<String> {
    if !is_safe_checkpoint_ref(checkpoint_ref) || rel_path.is_empty() {
        return None;
    }
    let spec = format!("{checkpoint_ref}:{rel_path}");
    let out = git(worktree, &["show", &spec]).ok()?;
    if !out.status.success() || out.stdout.len() > 2 * 1024 * 1024 || out.stdout.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn git_checkpoint_exists(worktree: &Path, checkpoint_ref: &str) -> bool {
    if !is_safe_checkpoint_ref(checkpoint_ref) {
        return false;
    }
    let spec = format!("{checkpoint_ref}^{{commit}}");
    git(worktree, &["cat-file", "-e", &spec])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Computes `(added_lines, removed_lines)` for a file edit when a provider omitted
/// diff payloads, maintaining per-turn baselines across consecutive edits.
pub fn resolve_worktree_file_diff(
    worktree: Option<&Path>,
    checkpoint_ref: Option<&str>,
    baselines: &mut std::collections::HashMap<String, String>,
    raw_file_path: &str,
    is_streaming: bool,
) -> Option<(usize, usize)> {
    let (key, abs_path, rel_path) = resolve_worktree_paths(worktree, raw_file_path)?;

    if is_streaming {
        baselines.entry(key).or_insert_with(|| {
            if let (Some(wt), Some(cp), Some(rel)) = (worktree, checkpoint_ref, rel_path.as_deref()) {
                if let Some(tracked) = git_show_checkpoint_file(wt, cp, rel) {
                    return tracked;
                }
            }
            read_text_if_small(&abs_path).unwrap_or_default()
        });
        return None;
    }

    let before = if let Some(prev) = baselines.get(&key) {
        prev.clone()
    } else if let (Some(wt), Some(cp), Some(rel)) = (worktree, checkpoint_ref, rel_path.as_deref()) {
        if let Some(tracked) = git_show_checkpoint_file(wt, cp, rel) {
            tracked
        } else if git_checkpoint_exists(wt, cp) {
            String::new()
        } else {
            return None;
        }
    } else {
        return None;
    };

    let after = if abs_path.exists() {
        read_text_if_small(&abs_path)?
    } else {
        String::new()
    };

    let counts = crate::acp::diff_line_counts(&before, &after);
    baselines.insert(key, after);
    Some(counts)
}

/// Populates missing `addedLines`/`removedLines` on a file-changing tool item by diffing
/// against this turn's checkpoint (or cached pre-edit disk baseline).
fn should_compute_turn_tool_diff(item: &Value, is_streaming: bool) -> Option<String> {
    let tool_kind = item.get("toolKind").and_then(Value::as_str).unwrap_or("");
    if !matches!(tool_kind, "fileChange" | "edit" | "delete" | "move") {
        return None;
    }
    if !is_streaming {
        let status = item.get("status").and_then(Value::as_str).unwrap_or("");
        if status != "completed" {
            return None;
        }
        let has_counts = item.get("addedLines").and_then(Value::as_u64).is_some()
            && item.get("removedLines").and_then(Value::as_u64).is_some();
        if has_counts {
            return None;
        }
    }
    item.get("filePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

struct DiffJob {
    thread_id: String,
    run_id: String,
    item: Value,
    is_streaming: bool,
}

struct DiffWorkerQueue {
    jobs: std::collections::VecDeque<DiffJob>,
    active_run_id: Option<String>,
}

type DiffQueueState = (std::sync::Mutex<DiffWorkerQueue>, std::sync::Condvar);

fn diff_worker_queue() -> &'static DiffQueueState {
    static QUEUE: std::sync::OnceLock<DiffQueueState> = std::sync::OnceLock::new();
    QUEUE.get_or_init(|| {
        let state = (
            std::sync::Mutex::new(DiffWorkerQueue {
                jobs: std::collections::VecDeque::new(),
                active_run_id: None,
            }),
            std::sync::Condvar::new(),
        );
        let _ = std::thread::Builder::new()
            .name("kite-diff-worker".to_string())
            .spawn(run_diff_worker);
        state
    })
}

fn run_diff_worker() {
    let (lock, cv) = diff_worker_queue();
    loop {
        let job = {
            let mut state = lock.lock().unwrap();
            while state.jobs.is_empty() {
                state = cv.wait(state).unwrap();
            }
            let job = state.jobs.pop_front().unwrap();
            state.active_run_id = Some(job.run_id.clone());
            job
        };
        process_diff_job(job);
        {
            let mut state = lock.lock().unwrap();
            state.active_run_id = None;
            cv.notify_all();
        }
    }
}

/// Waits briefly until queued or active async diff jobs for `run_id` settle.
pub fn flush_run_diffs(run_id: &str, timeout: std::time::Duration) {
    let (lock, cv) = diff_worker_queue();
    let deadline = std::time::Instant::now() + timeout;
    let mut state = lock.lock().unwrap();
    loop {
        let pending_for_run = state.active_run_id.as_deref() == Some(run_id)
            || state.jobs.iter().any(|entry| entry.run_id == run_id);
        if !pending_for_run {
            break;
        }
        let now = std::time::Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline.saturating_duration_since(now);
        let (guard, _) = cv.wait_timeout(state, remaining).unwrap();
        state = guard;
    }
}

fn process_diff_job(job: DiffJob) {
    let mut updated = job.item.clone();
    maybe_fill_turn_tool_diff(&job.thread_id, &job.run_id, &mut updated, job.is_streaming);
    let added = updated.get("addedLines").cloned();
    let removed = updated.get("removedLines").cloned();
    if added.is_none() && removed.is_none() {
        return;
    }
    let Some(item_id) = updated.get("id").and_then(Value::as_str) else {
        return;
    };

    let mut patched_item: Option<Value> = None;
    {
        let mut all_threads = crate::persist::threads().lock().unwrap();
        if let Some(thread) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(job.thread_id.as_str()))
        {
            if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
                if let Some(target) = items
                    .iter_mut()
                    .find(|it| it.get("id").and_then(Value::as_str) == Some(item_id))
                {
                    let changed = target.get("addedLines") != added.as_ref()
                        || target.get("removedLines") != removed.as_ref();
                    if changed {
                        if let Some(ref val) = added {
                            target["addedLines"] = val.clone();
                        }
                        if let Some(ref val) = removed {
                            target["removedLines"] = val.clone();
                        }
                        patched_item = Some(target.clone());
                        crate::chat::threads::touch(thread);
                    }
                }
            }
        }
    }

    if let Some(patched) = patched_item {
        {
            let mut live = crate::chat::runtime::live_turns().lock().unwrap();
            if let Some(run) = live.runs.get_mut(&job.run_id) {
                crate::chat::runtime::push_event(
                    run,
                    serde_json::json!({ "kind": "upsert", "item": patched }),
                );
            }
        }
        crate::chat::runtime::live_cv().notify_all();
        crate::chat::subagents::sync_child_thread_to_parent(&job.thread_id);
        if !job.is_streaming {
            crate::persist::persist_async();
        }
    }
}

pub fn schedule_turn_tool_diff(thread_id: &str, run_id: &str, item: &Value, is_streaming: bool) {
    if should_compute_turn_tool_diff(item, is_streaming).is_none() {
        return;
    }
    let Some(item_id) = item.get("id").and_then(Value::as_str) else {
        return;
    };
    let (lock, cv) = diff_worker_queue();
    let mut state = lock.lock().unwrap();
    if let Some(existing) = state.jobs.iter_mut().find(|entry| {
        entry.thread_id == thread_id
            && entry.run_id == run_id
            && entry.item.get("id").and_then(Value::as_str) == Some(item_id)
    }) {
        existing.item = item.clone();
        existing.is_streaming = is_streaming;
    } else {
        state.jobs.push_back(DiffJob {
            thread_id: thread_id.to_string(),
            run_id: run_id.to_string(),
            item: item.clone(),
            is_streaming,
        });
    }
    cv.notify_all();
}

pub fn maybe_fill_turn_tool_diff(thread_id: &str, run_id: &str, item: &mut Value, is_streaming: bool) {
    let Some(file_path) = should_compute_turn_tool_diff(item, is_streaming) else {
        return;
    };

    let (raw_worktree, workspace_id, checkpoint_ref) = {
        let items = crate::persist::threads().lock().unwrap();
        let Some(thread) = items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return;
        };
        (
            thread
                .get("worktreePath")
                .or_else(|| thread.get("workingDirectory"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            thread
                .get("workspaceId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_string),
            thread
                .get("checkpointRef")
                .and_then(Value::as_str)
                .map(str::to_string),
        )
    };
    let worktree = raw_worktree
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(|| {
            workspace_id
                .as_deref()
                .and_then(crate::persist::workspace_path)
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
        });

    let Some((key, _, _)) = resolve_worktree_paths(worktree.as_deref(), &file_path) else {
        return;
    };

    let mut local_baselines = std::collections::HashMap::new();
    {
        let live = crate::chat::runtime::live_turns().lock().unwrap();
        if let Some(run) = live.runs.get(run_id) {
            if let Some(existing) = run.file_baselines.get(&key) {
                local_baselines.insert(key.clone(), existing.clone());
            }
        }
    }

    let counts = resolve_worktree_file_diff(
        worktree.as_deref(),
        checkpoint_ref.as_deref(),
        &mut local_baselines,
        &file_path,
        is_streaming,
    );

    if let Some(updated) = local_baselines.remove(&key) {
        let mut live = crate::chat::runtime::live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            if is_streaming {
                run.file_baselines.entry(key).or_insert(updated);
            } else {
                run.file_baselines.insert(key, updated);
            }
        }
    }

    if let Some((added, removed)) = counts {
        item["addedLines"] = serde_json::json!(added);
        item["removedLines"] = serde_json::json!(removed);
    }
}

/// Writes `refs/kite/checkpoints/<thread>/<run>` without moving HEAD.
///
/// A missing folder, a non-repo, and any git failure return `None`. A clean
/// tree has no stash object, so the hidden ref points at the current HEAD.
pub fn capture_turn_checkpoint(worktree: &Path, thread_id: &str, run_id: &str) -> Option<String> {
    if !worktree.is_dir() {
        return None;
    }
    let ref_name = checkpoint_ref_name(thread_id, run_id);
    if !is_safe_checkpoint_ref(&ref_name) {
        return None;
    }
    let hash = stash_or_head(worktree)?;
    update_ref(worktree, &ref_name, &hash).ok()?;
    Some(ref_name)
}

/// Restores tracked files from `checkpointRef`.
///
/// The refusal check returns before any git command. A shared checkout and a
/// provider that cannot rewind never reach a worktree write.
pub fn restore_workspace_files(thread: &Value, worktree: &Path) -> Result<(), String> {
    if let Some(reason) = file_restore_refusal(thread) {
        return Err(reason.to_string());
    }
    let checkpoint_ref = thread
        .get("checkpointRef")
        .and_then(Value::as_str)
        .filter(|name| is_safe_checkpoint_ref(name))
        .ok_or_else(|| "No checkpoint is stored for this thread.".to_string())?;
    if !worktree.is_dir() {
        return Err("The workspace folder is unavailable.".to_string());
    }
    apply_checkpoint(worktree, checkpoint_ref)
}

fn sanitize_ref_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().max(1));
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('-');
        }
    }
    while out.contains("..") {
        out = out.replace("..", "-");
    }
    if out.is_empty() {
        "checkpoint".to_string()
    } else {
        out
    }
}

fn is_safe_checkpoint_ref(name: &str) -> bool {
    let Some(rest) = name.strip_prefix(&format!("{CHECKPOINT_REF_PREFIX}/")) else {
        return false;
    };
    let mut parts = rest.split('/');
    let Some(thread) = parts.next() else {
        return false;
    };
    let Some(run) = parts.next() else {
        return false;
    };
    parts.next().is_none() && component_ok(thread) && component_ok(run)
}

fn component_ok(part: &str) -> bool {
    !part.is_empty()
        && part != "."
        && part != ".."
        && !part.ends_with(".lock")
        && part
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn is_oid(text: &str) -> bool {
    let text = text.trim();
    (text.len() == 40 || text.len() == 64) && text.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn stash_or_head(worktree: &Path) -> Option<String> {
    let output = git(worktree, &["stash", "create"]).ok()?;
    if !output.status.success() {
        return None;
    }
    if let Some(hash) = first_oid(&output.stdout) {
        return Some(hash);
    }
    // Clean tree: `stash create` prints nothing and does not move HEAD.
    let head = git(worktree, &["rev-parse", "--verify", "HEAD"]).ok()?;
    if !head.status.success() {
        return None;
    }
    first_oid(&head.stdout)
}

fn update_ref(worktree: &Path, ref_name: &str, hash: &str) -> Result<(), ()> {
    if !is_safe_checkpoint_ref(ref_name) || !is_oid(hash) {
        return Err(());
    }
    let output = git(worktree, &["update-ref", ref_name, hash]).map_err(|_| ())?;
    if output.status.success() {
        Ok(())
    } else {
        Err(())
    }
}

fn apply_checkpoint(worktree: &Path, checkpoint_ref: &str) -> Result<(), String> {
    let output = git(
        worktree,
        &[
            "restore",
            "--source",
            checkpoint_ref,
            "--worktree",
            "--staged",
            "--",
            ".",
        ],
    )
    .map_err(|err| format!("Failed to execute git: {err}"))?;
    if output.status.success() {
        return Ok(());
    }
    let fallback = git(worktree, &["read-tree", "--reset", "-u", checkpoint_ref])
        .map_err(|err| format!("Failed to execute git: {err}"))?;
    if fallback.status.success() {
        return Ok(());
    }
    Err(clip_git_error(&output))
}

fn first_oid(bytes: &[u8]) -> Option<String> {
    String::from_utf8_lossy(bytes)
        .lines()
        .map(str::trim)
        .find(|line| is_oid(line))
        .map(str::to_string)
}

fn clip_git_error(output: &Output) -> String {
    let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
    let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
    let msg = if !stderr.is_empty() { stderr } else { stdout };
    let clipped: String = msg.chars().take(400).collect();
    if clipped.is_empty() {
        "git failed".to_string()
    } else {
        clipped
    }
}

fn git(worktree: &Path, args: &[&str]) -> std::io::Result<Output> {
    let mut cmd = Command::new("git");
    cmd.arg("-C").arg(worktree);
    cmd.args(args);
    cmd.env_remove("GIT_DIR");
    cmd.env_remove("GIT_WORK_TREE");
    cmd.env_remove("GIT_INDEX_FILE");
    cmd.env("GIT_AUTHOR_NAME", "Kite");
    cmd.env("GIT_AUTHOR_EMAIL", "kite-checkpoint@localhost");
    cmd.env("GIT_COMMITTER_NAME", "Kite");
    cmd.env("GIT_COMMITTER_EMAIL", "kite-checkpoint@localhost");
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::fs;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::time::{SystemTime, UNIX_EPOCH};

    const PREFIX: &str = "refs/kite/checkpoints/";
    const PROVIDER_CANNOT_REWIND: &str = "The provider cannot rewind this conversation.";
    const CHECKOUT_NOT_ISOLATED: &str =
        "File restore stays off unless this thread has its own isolated checkout.";

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "kite-checkpoint-{label}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&path).expect("create temp dir");
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn assert_under_prefix(name: &str) {
        assert!(name.starts_with(PREFIX), "{name}");
        let rest = &name[PREFIX.len()..];
        let parts: Vec<&str> = rest.split('/').collect();
        assert_eq!(parts.len(), 2, "{name}");
        for part in parts {
            assert!(!part.is_empty(), "{name}");
            assert!(part != "." && part != "..", "{name}");
            assert!(!part.contains(' '), "{name}");
            assert!(!part.contains('\\'), "{name}");
            assert!(!part.contains(".."), "{name}");
        }
    }

    #[test]
    fn checkpoint_ref_uses_thread_and_run_and_a_slash_cannot_escape() {
        assert_eq!(
            checkpoint_ref_name("thread-1", "run-1"),
            "refs/kite/checkpoints/thread-1/run-1"
        );
        assert_under_prefix(&checkpoint_ref_name("thread-1", "run-1"));

        let escaped = checkpoint_ref_name("thread/../../outside", "run/../id");
        assert_under_prefix(&escaped);
        assert!(!escaped.contains(".."), "{escaped}");
        assert!(!escaped.contains(' '), "{escaped}");

        let spaced = checkpoint_ref_name("my thread", "my run");
        assert_under_prefix(&spaced);
        assert!(!spaced.contains(' '), "{spaced}");
        assert_eq!(spaced, "refs/kite/checkpoints/my-thread/my-run");
    }

    fn git_available() -> bool {
        hidden_git(&std::env::temp_dir(), &["--version"])
            .map(|output| output.status.success())
            .unwrap_or(false)
    }

    fn hidden_git(dir: &Path, args: &[&str]) -> std::io::Result<std::process::Output> {
        let mut cmd = Command::new("git");
        cmd.arg("-C").arg(dir).args(args);
        cmd.env_remove("GIT_DIR");
        cmd.env_remove("GIT_WORK_TREE");
        cmd.env_remove("GIT_INDEX_FILE");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000);
        }
        cmd.output()
    }

    fn git(dir: &Path, args: &[&str]) -> std::process::Output {
        hidden_git(dir, args).expect("git is on PATH")
    }

    fn skip_without_git(label: &str) -> bool {
        if git_available() {
            return false;
        }
        eprintln!("git is not on PATH; skipping git integration test: {label}");
        true
    }

    fn init_repo(dir: &Path) {
        let init = git(dir, &["init"]);
        assert!(
            init.status.success(),
            "git init: {}",
            String::from_utf8_lossy(&init.stderr)
        );
        assert!(git(dir, &["config", "user.email", "kite-tests@example.com"])
            .status
            .success());
        assert!(git(dir, &["config", "user.name", "Kite Tests"])
            .status
            .success());
        assert!(git(dir, &["config", "core.autocrlf", "false"])
            .status
            .success());
    }

    fn commit_file(dir: &Path, name: &str, contents: &str, message: &str) {
        fs::write(dir.join(name), contents).unwrap();
        assert!(git(dir, &["add", name]).status.success());
        let commit = git(dir, &["commit", "-m", message]);
        assert!(
            commit.status.success(),
            "git commit: {}",
            String::from_utf8_lossy(&commit.stderr)
        );
    }

    fn rev_parse(dir: &Path, name: &str) -> String {
        let output = git(dir, &["rev-parse", name]);
        assert!(
            output.status.success(),
            "rev-parse {name}: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    fn list_refs(dir: &Path) -> String {
        let output = git(dir, &["for-each-ref", "--format=%(refname)"]);
        assert!(output.status.success());
        String::from_utf8_lossy(&output.stdout).trim().to_string()
    }

    #[test]
    fn capture_on_a_missing_folder_does_not_fail() {
        let missing = std::env::temp_dir().join(format!(
            "kite-checkpoint-missing-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        assert!(!missing.exists());
        assert!(capture_turn_checkpoint(&missing, "thread-1", "run-1").is_none());
        assert!(!missing.exists());
    }

    #[test]
    fn a_thread_without_a_workspace_does_not_capture() {
        let thread = json!({ "id": "thread-1" });
        assert!(capture_for_thread(&thread, "thread-1", "run-1").is_none());
    }

    #[test]
    fn capture_outside_a_git_repo_does_not_fail() {
        let dir = TempDir::new("not-a-repo");
        fs::write(dir.path().join("note.txt"), "plain").unwrap();
        assert!(capture_turn_checkpoint(dir.path(), "thread-1", "run-1").is_none());
        assert_eq!(
            fs::read_to_string(dir.path().join("note.txt")).unwrap(),
            "plain"
        );
    }

    #[test]
    fn file_restore_is_refused_when_the_provider_cannot_rewind_before_any_git_write() {
        let dir = TempDir::new("refuse-rewind");
        let note = dir.path().join("note.txt");
        fs::write(&note, "keep-me").unwrap();
        let repo = if git_available() {
            init_repo(dir.path());
            commit_file(dir.path(), "note.txt", "base\n", "base");
            fs::write(&note, "dirty-and-must-stay\n").unwrap();
            true
        } else {
            eprintln!(
                "git is not on PATH; refusal still runs against a plain directory, without a git worktree proof"
            );
            false
        };
        let before = fs::read(&note).unwrap();
        let refs_before = repo.then(|| list_refs(dir.path()));
        let head_before = repo.then(|| rev_parse(dir.path(), "HEAD"));

        let thread = json!({
            "providerCanRewind": false,
            "isolatedCheckout": true,
            "checkpointRef": "refs/kite/checkpoints/thread-1/run-1"
        });
        let err = restore_workspace_files(&thread, dir.path()).expect_err("must refuse");
        assert_eq!(err, PROVIDER_CANNOT_REWIND);
        assert_eq!(
            fs::read(&note).unwrap(),
            before,
            "refused restore must not touch the worktree file"
        );
        if repo {
            assert_eq!(list_refs(dir.path()), refs_before.unwrap());
            assert_eq!(rev_parse(dir.path(), "HEAD"), head_before.unwrap());
        }

        let string_true = json!({
            "providerCanRewind": "true",
            "isolatedCheckout": true,
            "checkpointRef": "refs/kite/checkpoints/thread-1/run-1"
        });
        let err = restore_workspace_files(&string_true, dir.path())
            .expect_err("string true is not a bool");
        assert_eq!(err, PROVIDER_CANNOT_REWIND);
        assert_eq!(fs::read(&note).unwrap(), before);
    }

    #[test]
    fn file_restore_is_refused_when_the_checkout_is_not_isolated_even_if_rewind_is_true() {
        let dir = TempDir::new("refuse-shared");
        let note = dir.path().join("note.txt");
        fs::write(&note, "shared-keep").unwrap();
        let repo = if git_available() {
            init_repo(dir.path());
            commit_file(dir.path(), "note.txt", "base\n", "base");
            fs::write(&note, "shared-dirty\n").unwrap();
            true
        } else {
            eprintln!(
                "git is not on PATH; shared-checkout refusal still runs against a plain directory"
            );
            false
        };
        let before = fs::read(&note).unwrap();
        let refs_before = repo.then(|| list_refs(dir.path()));
        let head_before = repo.then(|| rev_parse(dir.path(), "HEAD"));

        for thread in [
            json!({
                "providerCanRewind": true,
                "isolatedCheckout": false,
                "checkpointRef": "refs/kite/checkpoints/thread-1/run-1"
            }),
            json!({
                "providerCanRewind": true,
                "checkpointRef": "refs/kite/checkpoints/thread-1/run-1"
            }),
        ] {
            let err = restore_workspace_files(&thread, dir.path())
                .expect_err("shared checkout must refuse");
            assert_eq!(err, CHECKOUT_NOT_ISOLATED);
            assert_eq!(
                fs::read(&note).unwrap(),
                before,
                "refused restore must not touch the worktree file"
            );
            if repo {
                assert_eq!(list_refs(dir.path()), refs_before.clone().unwrap());
                assert_eq!(rev_parse(dir.path(), "HEAD"), head_before.clone().unwrap());
            }
        }
    }

    #[test]
    fn capture_writes_the_hidden_ref_and_does_not_move_head() {
        if skip_without_git("capture writes the hidden ref") {
            return;
        }
        let dir = TempDir::new("capture");
        init_repo(dir.path());
        commit_file(dir.path(), "note.txt", "base\n", "base");
        let head_before = rev_parse(dir.path(), "HEAD");
        let branch_before = rev_parse(dir.path(), "--abbrev-ref HEAD");
        fs::write(dir.path().join("note.txt"), "dirty\n").unwrap();

        let ref_name = capture_turn_checkpoint(dir.path(), "thread-1", "run-1")
            .expect("capture in a git workspace");
        assert_eq!(ref_name, "refs/kite/checkpoints/thread-1/run-1");
        assert_eq!(rev_parse(dir.path(), "HEAD"), head_before);
        assert_eq!(rev_parse(dir.path(), "--abbrev-ref HEAD"), branch_before);
        assert_eq!(
            fs::read_to_string(dir.path().join("note.txt")).unwrap(),
            "dirty\n"
        );

        let pointed = rev_parse(dir.path(), &ref_name);
        assert_ne!(
            pointed, head_before,
            "a dirty checkpoint must not be HEAD itself"
        );
        let shown = git(dir.path(), &["show", &format!("{ref_name}:note.txt")]);
        assert!(
            shown.status.success(),
            "{}",
            String::from_utf8_lossy(&shown.stderr)
        );
        assert_eq!(String::from_utf8_lossy(&shown.stdout), "dirty\n");

        let mut thread = json!({ "id": "thread-1" });
        record_checkpoint_ref(&mut thread, &ref_name);
        assert_eq!(thread["checkpointRef"], ref_name);

        let escaped = capture_turn_checkpoint(dir.path(), "thread/../../outside", "run id")
            .expect("sanitized capture");
        assert_under_prefix(&escaped);
        assert!(rev_parse(dir.path(), &escaped).len() >= 40);
        assert_eq!(rev_parse(dir.path(), "HEAD"), head_before);
    }

    #[test]
    fn capture_of_a_clean_tree_points_at_head_without_moving_it() {
        if skip_without_git("clean capture") {
            return;
        }
        let dir = TempDir::new("capture-clean");
        init_repo(dir.path());
        commit_file(dir.path(), "note.txt", "base\n", "base");
        let head = rev_parse(dir.path(), "HEAD");
        let ref_name = capture_turn_checkpoint(dir.path(), "thread-1", "run-clean")
            .expect("clean capture");
        assert_eq!(ref_name, "refs/kite/checkpoints/thread-1/run-clean");
        assert_eq!(rev_parse(dir.path(), "HEAD"), head);
        assert_eq!(rev_parse(dir.path(), &ref_name), head);
        assert_eq!(
            fs::read_to_string(dir.path().join("note.txt")).unwrap(),
            "base\n"
        );
    }

    #[test]
    fn file_restore_in_an_isolated_checkout_rewinds_tracked_files_without_moving_head() {
        if skip_without_git("isolated file restore") {
            return;
        }
        let dir = TempDir::new("restore-ok");
        init_repo(dir.path());
        commit_file(dir.path(), "note.txt", "base\n", "base");
        fs::write(dir.path().join("note.txt"), "checkpoint\n").unwrap();
        let head = rev_parse(dir.path(), "HEAD");
        let ref_name = capture_turn_checkpoint(dir.path(), "thread-1", "run-9")
            .expect("capture before restore");
        fs::write(dir.path().join("note.txt"), "after-turn\n").unwrap();
        let thread = json!({
            "providerCanRewind": true,
            "isolatedCheckout": true,
            "checkpointRef": ref_name
        });
        restore_workspace_files(&thread, dir.path()).expect("allowed restore");
        assert_eq!(
            fs::read_to_string(dir.path().join("note.txt")).unwrap(),
            "checkpoint\n"
        );
        assert_eq!(rev_parse(dir.path(), "HEAD"), head);
    }

    #[test]
    fn worktree_file_diff_computes_agy_style_edits_consecutively_and_with_dirty_base() {
        if skip_without_git("worktree diff computation") {
            return;
        }
        let dir = TempDir::new("worktree-diff");
        init_repo(dir.path());
        commit_file(
            dir.path(),
            "README.md",
            "### Building\nCompile the standalone native Windows installer:\n\n```powershell\n",
            "initial",
        );
        // Simulate pre-existing dirty edit on disk before turn begins.
        fs::write(
            dir.path().join("README.md"),
            "### Building for Production\nCompile the standalone native Windows installer:\n\n```powershell\n",
        )
        .unwrap();

        let ref_name = capture_turn_checkpoint(dir.path(), "thread-diff", "run-1")
            .expect("checkpoint capture");
        let mut baselines = std::collections::HashMap::new();
        let abs_readme = dir.path().join("README.md").to_string_lossy().to_string();

        // 1. Streaming ACTIVE call primes baseline without returning counts yet.
        assert_eq!(
            resolve_worktree_file_diff(
                Some(dir.path()),
                Some(&ref_name),
                &mut baselines,
                &abs_readme,
                true,
            ),
            None
        );

        // 2. Edit replaces 2 lines with 2 new lines (pre-existing dirty header stays unchanged!).
        fs::write(
            dir.path().join("README.md"),
            "### Building for Production\n<!-- Thread diff test -->\nCompile the standalone native installer:\n```powershell\n",
        )
        .unwrap();
        assert_eq!(
            resolve_worktree_file_diff(
                Some(dir.path()),
                Some(&ref_name),
                &mut baselines,
                &abs_readme,
                false,
            ),
            Some((2, 2))
        );

        // 3. Second edit in the same turn adds 1 more line without double-counting the first edit.
        fs::write(
            dir.path().join("README.md"),
            "### Building for Production\n<!-- Thread diff test -->\n<!-- Extra note -->\nCompile the standalone native installer:\n```powershell\n",
        )
        .unwrap();
        assert_eq!(
            resolve_worktree_file_diff(
                Some(dir.path()),
                Some(&ref_name),
                &mut baselines,
                &abs_readme,
                false,
            ),
            Some((1, 0))
        );

        // 4. Brand-new untracked file created during turn without ACTIVE priming.
        let new_file = dir.path().join("NOTES.md");
        fs::write(&new_file, "one\ntwo\nthree\n").unwrap();
        assert_eq!(
            resolve_worktree_file_diff(
                Some(dir.path()),
                Some(&ref_name),
                &mut baselines,
                &new_file.to_string_lossy(),
                false,
            ),
            Some((3, 0))
        );
    }

    #[test]
    fn async_diff_worker_patches_inserted_item_and_flushes_before_finish() {
        if skip_without_git("async diff flush test") {
            return;
        }
        let dir = TempDir::new("async-diff-flush");
        init_repo(dir.path());
        commit_file(dir.path(), "src.txt", "line1\n", "base");
        let thread_id = format!("t-diff-{}", uuid::Uuid::new_v4().simple());
        let run_id = format!("r-diff-{}", uuid::Uuid::new_v4().simple());
        let ref_name = capture_turn_checkpoint(dir.path(), &thread_id, &run_id)
            .expect("checkpoint");
        let file_path = dir.path().join("src.txt");
        fs::write(&file_path, "line1\nline2\nline3\n").unwrap();

        let item = serde_json::json!({
            "id": "call_edit_1",
            "kind": "tool",
            "toolKind": "edit",
            "toolName": "write_file",
            "filePath": file_path.to_string_lossy().to_string(),
            "status": "completed"
        });
        crate::persist::threads().lock().unwrap().push(serde_json::json!({
            "id": thread_id,
            "workingDirectory": dir.path().to_string_lossy().to_string(),
            "checkpointRef": ref_name,
            "items": [item.clone()],
        }));

        schedule_turn_tool_diff(&thread_id, &run_id, &item, false);
        flush_run_diffs(&run_id, std::time::Duration::from_secs(3));

        let stored = crate::persist::threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == thread_id)
            .cloned()
            .unwrap();
        crate::persist::threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != thread_id);

        assert_eq!(stored["items"][0]["addedLines"], 2);
        assert_eq!(stored["items"][0]["removedLines"], 0);
    }

    #[test]
    fn full_access_turn_captures_checkpoint_once_before_first_mutating_action_and_records_ledger_why() {
        if skip_without_git("full access auto-checkpoint and undo") {
            return;
        }
        let dir = TempDir::new("full-access-auto-undo");
        init_repo(dir.path());
        commit_file(dir.path(), "app.txt", "before\n", "base");
        let head_before = rev_parse(dir.path(), "HEAD");

        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("t-auto-undo-{suffix}");
        let rid = format!("r-auto-undo-{suffix}");
        let note_path = dir.path().join("app.txt");

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "provider": "antigravity",
                "mode": "fullAccess",
                "modeSource": "user",
                "status": "running",
                "workingDirectory": dir.path().to_string_lossy().to_string(),
                "items": [],
                "pendingApproval": Value::Null,
            }));
        }

        // 1. Read-only tool snapshot does NOT trigger a checkpoint or ledger entry.
        let read_snap = crate::chat::normalize::ToolCallSnapshot {
            id: "call_read_1".into(),
            kind: "read".into(),
            title: "Read app.txt".into(),
            status: "completed".into(),
            output: "before\n".into(),
            tool_name: Some("read_file".into()),
            path: Some(note_path.to_string_lossy().to_string()),
            command: None,
            query: None,
            additions: None,
            deletions: None,
            raw_input: None,
            subagent_meta: None,
            swarm_meta: None,
            parent_tool_use_id: None,
        };
        crate::chat::runtime::pipeline::upsert_tool_snapshot(&tid, &rid, &read_snap);
        assert!(list_thread_action_ledger_by_id(&tid).is_empty());

        // 2. First mutating action captures checkpoint BEFORE mutation and writes ledger with autonomy why.
        let edit_snap_1 = crate::chat::normalize::ToolCallSnapshot {
            id: "call_edit_1".into(),
            kind: "edit".into(),
            title: "Edit app.txt".into(),
            status: "running".into(),
            output: String::new(),
            tool_name: Some("edit_file".into()),
            path: Some(note_path.to_string_lossy().to_string()),
            command: None,
            query: None,
            additions: None,
            deletions: None,
            raw_input: None,
            subagent_meta: None,
            swarm_meta: None,
            parent_tool_use_id: None,
        };
        crate::chat::runtime::pipeline::upsert_tool_snapshot(&tid, &rid, &edit_snap_1);

        // Simulate file edit on disk and a second mutating action in the same run.
        fs::write(&note_path, "after-autonomous-edit\n").unwrap();
        let edit_snap_2 = crate::chat::normalize::ToolCallSnapshot {
            id: "call_edit_2".into(),
            kind: "edit".into(),
            title: "Edit app.txt again".into(),
            status: "completed".into(),
            output: "updated".into(),
            tool_name: Some("write_file".into()),
            path: Some(note_path.to_string_lossy().to_string()),
            command: None,
            query: None,
            additions: Some(1),
            deletions: Some(1),
            raw_input: None,
            subagent_meta: None,
            swarm_meta: None,
            parent_tool_use_id: None,
        };
        crate::chat::runtime::pipeline::upsert_tool_snapshot(&tid, &rid, &edit_snap_2);

        let expected_ref = checkpoint_ref_name(&tid, &rid);
        let stored_thread = {
            let list = crate::persist::threads().lock().unwrap();
            list.iter().find(|t| t["id"] == tid).cloned().unwrap()
        };
        assert_eq!(stored_thread["checkpointRef"], json!(expected_ref));
        assert_eq!(stored_thread["runCheckpoints"][&rid], json!(expected_ref));
        assert_eq!(rev_parse(dir.path(), "HEAD"), head_before);

        let ledger = list_thread_action_ledger(&stored_thread);
        assert_eq!(ledger.len(), 2);
        assert_eq!(ledger[0].run_id, rid);
        assert_eq!(ledger[0].checkpoint_ref.as_deref(), Some(expected_ref.as_str()));
        assert_eq!(ledger[1].checkpoint_ref.as_deref(), Some(expected_ref.as_str()));
        assert_eq!(ledger[0].why.deciding_layer, "thread_explicit_mode");
        assert_eq!(ledger[0].why.deciding_label, "thread mode");
        assert!(!ledger[0].why.reason.is_empty());
        assert!(ledger[0].undoable);
        assert!(!ledger[0].undone);

        let recent_before = recent_autonomous_actions(20, true);
        assert!(recent_before.iter().any(|e| e.id == ledger[0].id));

        // 3. One-click Undo restores file contents back to pre-mutation checkpoint and marks undone.
        let undo_res = undo_autonomous_action(&tid, Some(&ledger[0].id), None)
            .expect("undo autonomous action succeeds");
        assert_eq!(undo_res["restored"], json!(true));
        assert_eq!(fs::read_to_string(&note_path).unwrap(), "before\n");
        assert_eq!(rev_parse(dir.path(), "HEAD"), head_before);

        let after_ledger = list_thread_action_ledger_by_id(&tid);
        assert!(after_ledger.iter().all(|e| e.undone));
        let recent_after = recent_autonomous_actions(20, true);
        assert!(!recent_after.iter().any(|e| e.thread_id == tid));

        crate::persist::threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != tid);
    }

    #[test]
    fn irreversible_actions_still_ask_under_full_access_without_auto_ledger_entry() {
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("t-d2-ask-{suffix}");
        let rid = format!("r-d2-ask-{suffix}");

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "provider": "antigravity",
                "mode": "fullAccess",
                "modeSource": "user",
                "status": "running",
                "items": [],
                "pendingApproval": Value::Null,
            }));
        }
        {
            let mut live = crate::chat::runtime::live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                crate::chat::runtime::TurnRun {
                    revision: "rev".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: "a1".into(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: crate::chat::utils::now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: std::collections::HashMap::new(),
                },
            );
        }

        // D2 irreversible/external command must still ask and never record an autonomous D1 ledger entry.
        crate::chat::runtime::pipeline::project_approval_with_meta(
            &tid,
            &rid,
            "req-d2-push",
            true,
            "bash",
            "Push branch",
            Some("git push origin feat/test --force"),
            Some("git push origin feat/test --force"),
            None,
            Some("command"),
            &json!({ "command": "git push origin feat/test --force" }),
            &[],
        );

        let stored = {
            let list = crate::persist::threads().lock().unwrap();
            list.iter().find(|t| t["id"] == tid).cloned().unwrap()
        };
        assert_eq!(stored["status"], json!("waiting"));
        assert_eq!(stored["pendingApproval"]["id"], json!("req-d2-push"));
        assert!(list_thread_action_ledger(&stored).is_empty());

        crate::chat::runtime::pipeline::clear_acp_approval_wire(&tid);
        {
            let mut live = crate::chat::runtime::live_turns().lock().unwrap();
            live.runs.remove(&rid);
            live.by_thread.remove(&tid);
        }
        crate::persist::threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != tid);
    }

    #[test]
    fn undo_autonomous_action_supports_branch_revert_target() {
        if skip_without_git("branch revert undo target") {
            return;
        }
        let dir = TempDir::new("branch-revert-undo");
        init_repo(dir.path());
        commit_file(dir.path(), "notes.txt", "line1\n", "base");
        commit_file(dir.path(), "notes.txt", "line1\nautonomous-line2\n", "autonomous commit");
        let commit_oid = rev_parse(dir.path(), "HEAD");

        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("t-revert-{suffix}");
        let rid = format!("r-revert-{suffix}");
        let res = crate::autonomy::AutonomyResolution {
            requested_mode: "fullAccess".into(),
            effective_mode: "fullAccess".into(),
            mode_layer: crate::autonomy::AutonomyDecisionLayer::AgentDefaultMode,
            provider_clamped: false,
            provider_clamp_notice: None,
            outcome: crate::autonomy::AutonomyOutcome::Allow,
            deciding_layer: crate::autonomy::AutonomyDecisionLayer::AgentDefaultMode,
            deciding_label: "agent mode".into(),
            reason: "Allowed under effective fullAccess.".into(),
        };

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "provider": "antigravity",
                "mode": "fullAccess",
                "status": "idle",
                "workingDirectory": dir.path().to_string_lossy().to_string(),
                "items": [],
            }));
        }

        let entry = record_autonomous_action(AutonomousActionRecordInput {
            thread_id: &tid,
            run_id: &rid,
            item_id: Some("call_commit_1"),
            tool_name: "bash",
            title: Some("Commit feature slice"),
            target_path: None,
            command: Some("git commit -m 'autonomous commit'"),
            resolution: &res,
            checkpoint_ref: None,
            undo_kind: Some("branch_revert"),
            undo_target: Some(&commit_oid),
            created_at_unix_ms: crate::chat::utils::now_ms(),
        })
        .expect("ledger entry recorded");

        assert!(entry.undoable);
        assert_eq!(entry.undo_kind.as_deref(), Some("branch_revert"));

        let outcome = undo_autonomous_action(&tid, Some(&entry.id), None)
            .expect("branch_revert undo succeeds");
        assert_eq!(outcome["restored"], json!(true));
        assert_eq!(
            fs::read_to_string(dir.path().join("notes.txt")).unwrap(),
            "line1\n"
        );
        let updated = list_thread_action_ledger_by_id(&tid);
        assert!(updated[0].undone);

        crate::persist::threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != tid);
    }

    #[test]
    fn readonly_shell_commands_do_not_record_autonomous_ledger_or_checkpoint() {
        if skip_without_git("readonly shell exclusion") {
            return;
        }
        let dir = TempDir::new("readonly-shell-ledger");
        init_repo(dir.path());
        commit_file(dir.path(), "package.json", "{\"version\":\"0.1.128\"}\n", "init");

        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("t-ro-{suffix}");
        let rid = format!("r-ro-{suffix}");

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "provider": "antigravity",
                "mode": "fullAccess",
                "modeSource": "user",
                "status": "running",
                "workingDirectory": dir.path().to_string_lossy().to_string(),
                "items": [],
            }));
        }

        for (idx, cmd) in [
            "git log --oneline -3; (Select-String -Path package.json -Pattern '\"version\"').Line",
            "Get-ChildItem src/lib/i18n/messages -File | Select-String -Pattern 'freeLane|Free'",
        ]
        .iter()
        .enumerate()
        {
            let snap = crate::chat::normalize::ToolCallSnapshot {
                id: format!("call_ro_{idx}"),
                kind: "commandExecution".into(),
                title: (*cmd).to_string(),
                status: "completed".into(),
                output: "ok".into(),
                tool_name: Some("run_command".into()),
                path: None,
                command: Some((*cmd).to_string()),
                query: None,
                additions: None,
                deletions: None,
                raw_input: None,
                subagent_meta: None,
                swarm_meta: None,
                parent_tool_use_id: None,
            };
            crate::chat::runtime::pipeline::upsert_tool_snapshot(&tid, &rid, &snap);
        }

        let stored = {
            let list = crate::persist::threads().lock().unwrap();
            list.iter().find(|t| t["id"] == tid).cloned().unwrap()
        };
        assert!(
            list_thread_action_ledger(&stored).is_empty(),
            "read-only shell commands must not create actionLedger entries"
        );
        assert!(
            stored.get("checkpointRef").is_none_or(Value::is_null),
            "read-only shell commands must not capture turn checkpoints"
        );

        crate::persist::threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != tid);
    }

    #[test]
    fn fallback_supersede_and_approval_to_tool_deduplicate_action_ledger() {
        if skip_without_git("ledger deduplication") {
            return;
        }
        let dir = TempDir::new("ledger-dedup");
        init_repo(dir.path());
        commit_file(dir.path(), "app.txt", "before\n", "init");

        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("t-dedup-{suffix}");
        let rid = format!("r-dedup-{suffix}");

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "provider": "antigravity",
                "mode": "fullAccess",
                "modeSource": "user",
                "status": "running",
                "workingDirectory": dir.path().to_string_lossy().to_string(),
                "items": [],
            }));
        }

        // 1. Antigravity fallback item `t_<runId>_0` arrives before live `call_1` for the same command.
        let fb_tool = crate::acp::AcpToolCall {
            id: format!("t_{rid}_0"),
            name: "run_command".into(),
            title: "npm run build".into(),
            detail: String::new(),
            tool_kind: "commandExecution".into(),
            server_name: None,
            command: Some("npm run build".into()),
            file_path: None,
            added_lines: None,
            removed_lines: None,
            parameters: json!({ "command": "npm run build" }),
            status: "completed".into(),
            output: Some("built".into()),
            duration_seconds: None,
            subagent_meta: None,
            swarm_meta: None,
            parent_tool_use_id: None,
        };
        crate::chat::runtime::stream_json::record_acp_tool_update(&tid, &rid, fb_tool);
        let live_snap = crate::chat::normalize::ToolCallSnapshot {
            id: "call_build_1".into(),
            kind: "commandExecution".into(),
            title: "npm run build".into(),
            status: "completed".into(),
            output: "built".into(),
            tool_name: Some("run_command".into()),
            path: None,
            command: Some("npm run build".into()),
            query: None,
            additions: None,
            deletions: None,
            raw_input: None,
            subagent_meta: None,
            swarm_meta: None,
            parent_tool_use_id: None,
        };
        crate::chat::runtime::pipeline::upsert_tool_snapshot(&tid, &rid, &live_snap);

        let ledger_after_supersede = list_thread_action_ledger_by_id(&tid);
        assert_eq!(
            ledger_after_supersede.len(),
            1,
            "fallback supersede must collapse duplicate ledger entries into one: {ledger_after_supersede:?}"
        );
        assert_eq!(
            ledger_after_supersede[0].item_id.as_deref(),
            Some("call_build_1")
        );

        // 2. Auto-approval (`item_id: None`, tool_name="run_command") followed by normalized tool snapshot
        //    (`tool_name: "shell"`, `id: "call_lint_2"`) for the same command collapses into one entry.
        let res = crate::autonomy::AutonomyResolution {
            requested_mode: "fullAccess".into(),
            effective_mode: "fullAccess".into(),
            mode_layer: crate::autonomy::AutonomyDecisionLayer::ThreadExplicitMode,
            provider_clamped: false,
            provider_clamp_notice: None,
            outcome: crate::autonomy::AutonomyOutcome::Allow,
            deciding_layer: crate::autonomy::AutonomyDecisionLayer::ThreadExplicitMode,
            deciding_label: "thread mode".into(),
            reason: "Allowed under effective fullAccess.".into(),
        };
        record_autonomous_action(AutonomousActionRecordInput {
            thread_id: &tid,
            run_id: &rid,
            item_id: None,
            tool_name: "run_command",
            title: Some("npm run lint"),
            target_path: None,
            command: Some("npm run lint"),
            resolution: &res,
            checkpoint_ref: None,
            undo_kind: None,
            undo_target: None,
            created_at_unix_ms: crate::chat::utils::now_ms(),
        });
        let lint_snap = crate::chat::normalize::ToolCallSnapshot {
            id: "call_lint_2".into(),
            kind: "commandExecution".into(),
            title: "Run command".into(),
            status: "completed".into(),
            output: "ok".into(),
            tool_name: Some("shell".into()),
            path: None,
            command: Some("npm run lint".into()),
            query: None,
            additions: None,
            deletions: None,
            raw_input: None,
            subagent_meta: None,
            swarm_meta: None,
            parent_tool_use_id: None,
        };
        crate::chat::runtime::pipeline::upsert_tool_snapshot(&tid, &rid, &lint_snap);

        let ledger_final = list_thread_action_ledger_by_id(&tid);
        assert_eq!(
            ledger_final.len(),
            2,
            "approval-to-tool transition with differing raw toolName must coalesce: {ledger_final:?}"
        );
        assert_eq!(ledger_final[1].item_id.as_deref(), Some("call_lint_2"));

        crate::persist::threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != tid);
    }
}
