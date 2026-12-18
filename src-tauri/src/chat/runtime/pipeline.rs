use crate::chat::approval::{parse_decision, ApprovalDecision};
use crate::chat::normalize::{
    automatic_approval_decision, effective_permission_mode, should_auto_approve,
    DeltaCoalescer, ProviderTurnEvent, ToolCallSnapshot, ToolCallTracker,
};
use crate::chat::threads::{chat_item, touch, upsert_item};
use crate::chat::utils::{chat_log, now_ms};
use crate::persist::{notifications, persist_async, threads};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{mpsc, Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};
use uuid::Uuid;

use super::settle::finish_run;
use super::state::{emit_notice_item, live_cv, live_turns, session_manager};
use super::stream_json::{
    emit_deltas, read_pipe, read_stderr_ring, record_turn_failure, take_run_stderr,
};
use super::turn::{push_event, write_session_frame};

pub struct HostApprovalWaiter {
    pub tx: mpsc::SyncSender<ApprovalDecision>,
    pub thread_id: String,
    pub agent_id: Option<String>,
    pub tool_family: String,
}

static HOST_APPROVAL_WAITERS: OnceLock<Mutex<HashMap<String, HostApprovalWaiter>>> =
    OnceLock::new();

fn host_approval_waiters() -> &'static Mutex<HashMap<String, HostApprovalWaiter>> {
    HOST_APPROVAL_WAITERS.get_or_init(|| Mutex::new(HashMap::new()))
}

type AcpWireMetadata = (bool, Vec<crate::acp::AcpApprovalOption>);

static PENDING_ACP_APPROVAL_WIRE: OnceLock<Mutex<HashMap<(String, String), AcpWireMetadata>>> =
    OnceLock::new();

fn pending_acp_approval_wire() -> &'static Mutex<HashMap<(String, String), AcpWireMetadata>> {
    PENDING_ACP_APPROVAL_WIRE.get_or_init(|| Mutex::new(HashMap::new()))
}

static PENDING_CLAUDE_CONTROL_SUBTYPE: OnceLock<Mutex<HashMap<(String, String), String>>> =
    OnceLock::new();

fn pending_claude_control_subtype() -> &'static Mutex<HashMap<(String, String), String>> {
    PENDING_CLAUDE_CONTROL_SUBTYPE.get_or_init(|| Mutex::new(HashMap::new()))
}

static SESSION_AUTO_APPROVED_THREADS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn session_auto_approved_threads() -> &'static Mutex<HashSet<String>> {
    SESSION_AUTO_APPROVED_THREADS.get_or_init(|| Mutex::new(HashSet::new()))
}

static RISKY_COMMANDS_APPROVED_THREADS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn risky_commands_approved_threads() -> &'static Mutex<HashSet<String>> {
    RISKY_COMMANDS_APPROVED_THREADS.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(crate) fn clear_acp_approval_wire(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    if let Ok(mut wire) = pending_acp_approval_wire().lock() {
        wire.retain(|(stored_tid, _), _| stored_tid != tid && stored_tid != thread_id);
    }
    if let Ok(mut subtypes) = pending_claude_control_subtype().lock() {
        subtypes.retain(|(stored_tid, _), _| stored_tid != tid && stored_tid != thread_id);
    }
}

pub(crate) fn clear_session_auto_approved(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    if let Ok(mut approved) = session_auto_approved_threads().lock() {
        approved.remove(tid);
        approved.remove(thread_id);
    }
    if tid.is_empty() {
        return;
    }
    let mut mutated = false;
    if let Ok(mut items) = threads().lock() {
        if let Some(thread) = items.iter_mut().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(tid)
        }) {
            if thread.get("proposalApproved").is_some_and(|v| !v.is_null()) {
                thread["proposalApproved"] = Value::Null;
                touch(thread);
                mutated = true;
            }
        }
    }
    if mutated {
        crate::persist::persist();
    }
}

#[cfg(test)]
pub(crate) fn clear_ram_proposal_approval_for_test(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    if let Ok(mut approved) = session_auto_approved_threads().lock() {
        approved.remove(tid);
        approved.remove(thread_id.trim());
    }
}

pub(crate) fn clear_thread_risky_commands_approval_ram(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    if let Ok(mut approved) = risky_commands_approved_threads().lock() {
        approved.remove(tid);
        approved.remove(thread_id.trim());
    }
}

pub fn clear_thread_risky_commands_approval(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    clear_thread_risky_commands_approval_ram(thread_id);
    if tid.is_empty() {
        return;
    }
    let mut mutated = false;
    if let Ok(mut items) = threads().lock() {
        if let Some(thread) = items.iter_mut().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(tid)
        }) {
            if thread
                .get("riskyCommandsApproved")
                .is_some_and(|v| !v.is_null())
            {
                thread["riskyCommandsApproved"] = Value::Null;
                touch(thread);
                mutated = true;
            }
        }
    }
    if mutated {
        crate::persist::persist();
    }
}

/// Grants chat-scoped bypass for risky/sensitive shell commands ONLY when the thread is
/// currently an interactive (non-routine) `fullAccess` chat. Fails closed otherwise.
pub fn grant_thread_risky_commands_approval(thread_id: &str) -> bool {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return false;
    }
    let snapshot = {
        let Ok(items) = threads().lock() else {
            return false;
        };
        if resolve_thread_routine_id_from_list(&items, tid).is_some() {
            return false;
        }
        items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(tid))
            .map(|thread| {
                (
                    thread
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    thread
                        .get("mode")
                        .and_then(Value::as_str)
                        .unwrap_or("supervised")
                        .to_string(),
                    thread
                        .get("profileId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                )
            })
    };
    let Some((provider, mode, profile_id)) = snapshot else {
        return false;
    };
    let (effective_mode, auto_shell, _) = {
        let snap = load_thread_autonomy_snapshot(tid);
        resolve_live_agent_tool_decision(
            profile_id.as_deref(),
            &mode,
            snap.thread_mode_source.as_deref(),
            snap.parent_thread_mode.as_deref(),
            &provider,
            "bash",
            false,
            snap.routine_id.as_deref(),
            snap.routine_mode.as_deref(),
        )
    };
    if effective_mode != "fullAccess" || !auto_shell {
        return false;
    }

    if let Ok(mut approved) = risky_commands_approved_threads().lock() {
        approved.insert(tid.to_string());
    }
    let mut mutated = false;
    if let Ok(mut items) = threads().lock() {
        if let Some(thread) = items.iter_mut().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(tid)
        }) {
            if thread.get("riskyCommandsApproved").and_then(Value::as_bool) != Some(true) {
                thread["riskyCommandsApproved"] = json!(true);
                touch(thread);
                mutated = true;
            }
        }
    }
    if mutated {
        crate::persist::persist();
    }
    true
}

pub fn is_thread_risky_commands_approved(thread_id: &str) -> bool {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return false;
    }

    let mut candidate_ids: Vec<String> = Vec::with_capacity(4);
    if let Ok(items) = threads().lock() {
        let mut visited: HashSet<String> = HashSet::new();
        let mut current = tid.to_string();
        for _hop in 0..=3 {
            if current.is_empty() || !visited.insert(current.clone()) {
                break;
            }
            candidate_ids.push(current.clone());
            let Some(thread) = items.iter().find(|t| {
                t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(current.as_str())
            }) else {
                break;
            };
            if thread.get("riskyCommandsApproved").and_then(Value::as_bool) == Some(true) {
                return true;
            }
            let Some(parent_raw) = thread.get("parentThreadId").and_then(Value::as_str) else {
                break;
            };
            let parent_clean = clean_thread_id(parent_raw);
            if parent_clean.is_empty() {
                break;
            }
            current = parent_clean.to_string();
        }
    } else {
        candidate_ids.push(tid.to_string());
    }

    risky_commands_approved_threads()
        .lock()
        .is_ok_and(|approved| {
            approved.contains(thread_id.trim())
                || candidate_ids.iter().any(|id| approved.contains(id.as_str()))
        })
}

pub fn grant_thread_proposal_approval(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return;
    }
    if let Ok(mut approved) = session_auto_approved_threads().lock() {
        approved.insert(tid.to_string());
    }
    let mut mutated = false;
    if let Ok(mut items) = threads().lock() {
        if let Some(thread) = items.iter_mut().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(tid)
        }) {
            if thread.get("proposalApproved").and_then(Value::as_bool) != Some(true) {
                thread["proposalApproved"] = json!(true);
                touch(thread);
                mutated = true;
            }
        }
    }
    if mutated {
        crate::persist::persist();
    }
}

pub fn is_thread_proposal_approved(thread_id: &str) -> bool {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return false;
    }

    let mut candidate_ids: Vec<String> = Vec::with_capacity(4);
    if let Ok(items) = threads().lock() {
        let mut visited: HashSet<String> = HashSet::new();
        let mut current = tid.to_string();
        for _hop in 0..=3 {
            if current.is_empty() || !visited.insert(current.clone()) {
                break;
            }
            candidate_ids.push(current.clone());
            let Some(thread) = items.iter().find(|t| {
                t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(current.as_str())
            }) else {
                break;
            };
            if thread.get("proposalApproved").and_then(Value::as_bool) == Some(true) {
                return true;
            }
            let Some(parent_raw) = thread.get("parentThreadId").and_then(Value::as_str) else {
                break;
            };
            let parent_clean = clean_thread_id(parent_raw);
            if parent_clean.is_empty() {
                break;
            }
            current = parent_clean.to_string();
        }
    } else {
        candidate_ids.push(tid.to_string());
    }

    session_auto_approved_threads().lock().is_ok_and(|approved| {
        approved.contains(thread_id.trim())
            || candidate_ids.iter().any(|id| approved.contains(id.as_str()))
    })
}

pub fn resolve_thread_routine_id_from_list(items: &[Value], thread_id: &str) -> Option<String> {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return None;
    }
    let mut visited: HashSet<String> = HashSet::new();
    let mut current = tid.to_string();
    for _hop in 0..=3 {
        if current.is_empty() || !visited.insert(current.clone()) {
            break;
        }
        let Some(thread) = items.iter().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(current.as_str())
        }) else {
            break;
        };
        if let Some(rid) = thread
            .get("routineId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(rid.to_string());
        }
        let parent_clean = thread
            .get("parentThreadId")
            .and_then(Value::as_str)
            .map(clean_thread_id)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                thread
                    .get("swarmParentThreadId")
                    .and_then(Value::as_str)
                    .map(clean_thread_id)
                    .filter(|s| !s.is_empty())
            });
        let Some(next_parent) = parent_clean else {
            break;
        };
        current = next_parent.to_string();
    }
    None
}

pub fn is_read_only_tool_name(tool_name: &str) -> bool {
    let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
    matches!(
        canon.as_str(),
        "read_file"
            | "view_file"
            | "view_file_outline"
            | "view_code_item"
            | "list_dir"
            | "grep_search"
            | "find_by_name"
            | "glob"
            | "read_terminal"
            | "command_status"
            | "read_url_content"
            | "search_web"
            | "kite_ctx"
            | "kite_batch_search"
            | "kite_outline"
            | "kite_read_slices"
            | "kite_diff"
            | "kite_agent_items"
            | "kite_agent_suggest"
            | "codegraph_explore"
            | "mem_current_project"
            | "mem_context"
            | "mem_search"
            | "mem_get_observation"
            | "mem_list_projects"
    )
}

fn tool_family_for_approval(tool_name: &str) -> &'static str {
    let lower = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
    if matches!(
        lower.as_str(),
        "bash" | "shell" | "run_command" | "command" | "terminal" | "exec" | "execute_command"
    ) || lower.contains("bash")
        || lower.contains("shell")
        || lower.contains("terminal")
    {
        return "shell";
    }
    if matches!(
        lower.as_str(),
        "write_file"
            | "write_to_file"
            | "edit_file"
            | "replace_file_content"
            | "multi_replace_file_content"
            | "patch"
            | "delete_file"
            | "remove_file"
    ) || lower.starts_with("write")
        || lower.starts_with("edit")
        || lower.starts_with("patch")
        || lower.starts_with("delete")
    {
        return "filesystem_write";
    }
    crate::dispatch::mcp::ToolPermissions::tool_family_for_name(lower.as_str())
}

/// Returns true when a tool call can mutate workspace files or run non-read-only commands.
pub fn is_mutating_tool_action(
    tool_name: &str,
    tool_kind: Option<&str>,
    command: Option<&str>,
) -> bool {
    is_mutating_tool_action_in_cwd(tool_name, tool_kind, command, None)
}

/// Cwd-aware variant of `is_mutating_tool_action` that excludes strictly read-only shell commands.
pub fn is_mutating_tool_action_in_cwd(
    tool_name: &str,
    tool_kind: Option<&str>,
    command: Option<&str>,
    cwd: Option<&str>,
) -> bool {
    let kind = tool_kind.map(str::trim).unwrap_or("");
    if matches!(kind, "fileChange" | "edit" | "delete" | "move") {
        return true;
    }
    let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
    if is_read_only_tool_name(tool_name) || is_read_only_tool_name(&canon) {
        return false;
    }
    if matches!(
        kind,
        "read" | "search" | "webSearch" | "planUpdate" | "think" | "reasoning" | "subagent" | "swarm"
    ) {
        return false;
    }
    if let Some(cmd) = command.map(str::trim).filter(|c| !c.is_empty()) {
        if crate::sensitive_guard::is_read_only_shell_command(cmd, cwd) {
            return false;
        }
        return true;
    }
    if kind == "commandExecution" {
        return true;
    }
    let family = tool_family_for_approval(tool_name);
    if matches!(family, "shell" | "filesystem_write") {
        return true;
    }
    matches!(
        canon.as_str(),
        "apply_patch" | "create_file" | "mkdir" | "rm" | "mv" | "cp" | "rename_file" | "move_file"
    )
}

#[allow(clippy::too_many_arguments)]
fn record_d1_autonomous_action_if_full_access(
    thread_id: &str,
    run_id: &str,
    item_id: Option<&str>,
    tool_name: &str,
    title: Option<&str>,
    target_path: Option<&str>,
    command: Option<&str>,
    effective_mode: &str,
    resolution: &crate::autonomy::AutonomyResolution,
) -> Option<crate::chat::checkpoints::AutonomousActionLedgerEntry> {
    if effective_mode != "fullAccess"
        || resolution.outcome != crate::autonomy::AutonomyOutcome::Allow
    {
        return None;
    }
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return None;
    }
    let effective_run_id = if run_id.trim().is_empty() {
        "turn"
    } else {
        run_id.trim()
    };
    let cp_ref = crate::chat::checkpoints::ensure_turn_checkpoint_on_stored_thread(
        tid,
        effective_run_id,
    );
    crate::chat::checkpoints::record_autonomous_action(
        crate::chat::checkpoints::AutonomousActionRecordInput {
            thread_id: tid,
            run_id: effective_run_id,
            item_id,
            tool_name,
            title,
            target_path,
            command,
            resolution,
            checkpoint_ref: cp_ref.as_deref(),
            undo_kind: None,
            undo_target: None,
            created_at_unix_ms: now_ms(),
        },
    )
}

/// Captures a turn checkpoint (if not already captured) and attaches D1 autonomous
/// action ledger metadata onto `item` when the tool executes under effective fullAccess.
pub(crate) fn maybe_record_autonomous_tool_item(thread_id: &str, run_id: &str, item: &mut Value) {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return;
    }
    let status = item.get("status").and_then(Value::as_str).unwrap_or("");
    if matches!(status, "declined" | "denied" | "cancelled") {
        return;
    }
    let tool_name = item
        .get("toolName")
        .and_then(Value::as_str)
        .or_else(|| item.get("title").and_then(Value::as_str))
        .unwrap_or("");
    let tool_kind = item.get("toolKind").and_then(Value::as_str);
    let item_kind = item.get("kind").and_then(Value::as_str);
    let title = item.get("title").and_then(Value::as_str);
    let command = item
        .get("command")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            if item_kind == Some("command") {
                title.filter(|s| !s.trim().is_empty())
            } else {
                None
            }
        });
    let file_path = item.get("filePath").and_then(Value::as_str);
    let item_id = item.get("id").and_then(Value::as_str);
    if !is_mutating_tool_action(tool_name, tool_kind, command) {
        return;
    }

    let snap = load_thread_autonomy_snapshot(tid);
    let session_auto = is_thread_proposal_approved(thread_id);
    let (effective_mode, auto_approve, decision_res) = resolve_live_agent_tool_decision(
        snap.profile_id.as_deref(),
        &snap.thread_mode,
        snap.thread_mode_source.as_deref(),
        snap.parent_thread_mode.as_deref(),
        &snap.provider,
        tool_name,
        session_auto,
        snap.routine_id.as_deref(),
        snap.routine_mode.as_deref(),
    );
    if effective_mode != "fullAccess"
        || !auto_approve
        || decision_res.outcome != crate::autonomy::AutonomyOutcome::Allow
    {
        return;
    }

    let thread_cwd = snap.raw_cwd.or_else(|| {
        snap.workspace_id
            .as_deref()
            .and_then(crate::persist::workspace_path)
    });
    let custom_agent_rules = snap
        .profile_id
        .as_deref()
        .map(|pid| crate::agents::load_agent_autonomy_config(pid).sensitive_path_rules)
        .unwrap_or_default();
    let sensitive_eval = crate::sensitive_guard::evaluate_sensitive_action(
        tool_name,
        file_path,
        command,
        &Value::Null,
        thread_cwd.as_deref(),
        &custom_agent_rules,
    );
    let is_attended_full_or_approved = effective_mode == "fullAccess" || session_auto;
    let can_bypass_risky_commands = sensitive_eval.as_ref().is_some_and(|ev| {
        let is_cmd = is_command_approval_action(tool_name, command, None, &Value::Null, ev);
        can_bypass_risky_command_in_chat(
            &effective_mode,
            snap.routine_id.is_some(),
            is_cmd,
            ev,
        )
    });
    let risky_commands_bypassed =
        can_bypass_risky_commands && is_thread_risky_commands_approved(tid);
    let sensitive_veto = !risky_commands_bypassed
        && sensitive_eval.as_ref().is_some_and(|ev| {
            should_veto_sensitive_action_with_worktree(
                ev,
                snap.is_autonomous_or_routine,
                snap.routine_id.is_some(),
                is_attended_full_or_approved,
                snap.is_isolated_worktree,
            )
        });
    if sensitive_veto {
        return;
    }

    // Skip recording failed calls that never started under autonomous D1.
    if status == "failed" && item.get("autonomousAction").is_none() {
        let already_recorded = crate::chat::checkpoints::list_thread_action_ledger_by_id(tid)
            .iter()
            .any(|e| {
                e.run_id == if run_id.trim().is_empty() { "turn" } else { run_id.trim() }
                    && e.item_id.as_deref() == item_id
            });
        if !already_recorded {
            return;
        }
    }

    if let Some(entry) = record_d1_autonomous_action_if_full_access(
        tid,
        run_id,
        item_id,
        tool_name,
        title,
        file_path,
        command,
        &effective_mode,
        &decision_res,
    ) {
        if let Ok(val) = serde_json::to_value(&entry) {
            item["autonomousAction"] = val;
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ThreadAutonomySnapshot {
    pub provider: String,
    pub thread_mode: String,
    pub thread_mode_source: Option<String>,
    pub parent_thread_mode: Option<String>,
    pub profile_id: Option<String>,
    pub routine_id: Option<String>,
    pub routine_mode: Option<String>,
    pub is_autonomous_or_routine: bool,
    pub raw_cwd: Option<String>,
    pub workspace_id: Option<String>,
    pub is_isolated_worktree: bool,
}

fn resolve_parent_thread_mode_from_list(items: &[Value], thread: &Value) -> Option<String> {
    let mut visited: HashSet<String> = HashSet::new();
    if let Some(self_id) = thread.get("id").and_then(Value::as_str).map(clean_thread_id) {
        if !self_id.is_empty() {
            visited.insert(self_id.to_string());
        }
    }
    let mut current = thread
        .get("parentThreadId")
        .and_then(Value::as_str)
        .map(clean_thread_id)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            thread
                .get("swarmParentThreadId")
                .and_then(Value::as_str)
                .map(clean_thread_id)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("")
        .to_string();

    for _hop in 0..3 {
        if current.is_empty() || !visited.insert(current.clone()) {
            break;
        }
        let Some(ancestor) = items.iter().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(current.as_str())
        }) else {
            break;
        };
        let is_user_source = ancestor
            .get("modeSource")
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|s| s.eq_ignore_ascii_case("user"));
        if is_user_source {
            if let Some(m) = ancestor
                .get("mode")
                .and_then(Value::as_str)
                .and_then(crate::autonomy::canonical_autonomy_mode)
            {
                return Some(m.to_string());
            }
        }
        let next = ancestor
            .get("parentThreadId")
            .and_then(Value::as_str)
            .map(clean_thread_id)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                ancestor
                    .get("swarmParentThreadId")
                    .and_then(Value::as_str)
                    .map(clean_thread_id)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("")
            .to_string();
        current = next;
    }
    None
}

fn resolve_routine_mode_by_id(routine_id: &str) -> Option<String> {
    let rid = routine_id.trim();
    if rid.is_empty() {
        return None;
    }
    crate::persist::routines().lock().ok().and_then(|list| {
        list.iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(rid))
            .and_then(|r| r.get("permissionMode").and_then(Value::as_str))
            .and_then(crate::routines_safety::normalize_routine_autonomy_mode)
            .map(str::to_string)
    })
}

pub(crate) fn load_thread_autonomy_snapshot(tid: &str) -> ThreadAutonomySnapshot {
    let clean = clean_thread_id(tid);
    let mut snap = {
        let items = threads().lock().unwrap();
        let thread = items.iter().find(|t| {
            t.get("id").and_then(Value::as_str).map(clean_thread_id) == Some(clean)
        });
        let provider = thread
            .and_then(|t| t.get("provider"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let thread_mode = thread
            .and_then(|t| t.get("mode"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let thread_mode_source = thread
            .and_then(|t| t.get("modeSource"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let parent_thread_mode = thread.and_then(|t| resolve_parent_thread_mode_from_list(&items, t));
        let profile_id = thread
            .and_then(|t| t.get("profileId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let routine_id = resolve_thread_routine_id_from_list(&items, clean);
        let started_by_agent = thread
            .and_then(|t| t.get("startedByAgent"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let raw_cwd = thread
            .and_then(|t| t.get("worktreePath").or_else(|| t.get("workingDirectory")))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let workspace_id = thread
            .and_then(|t| t.get("workspaceId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let is_autonomous_or_routine =
            profile_id.is_some() || routine_id.is_some() || started_by_agent;
        let workspace_mode = thread
            .and_then(|t| t.get("workspaceMode"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let worktree_path = thread
            .and_then(|t| t.get("worktreePath"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        let normalized_wt = worktree_path.replace('\\', "/");
        let has_parent_traversal = normalized_wt.split('/').any(|seg| seg == "..");
        let has_valid_worktree_path = !normalized_wt.is_empty()
            && !has_parent_traversal
            && (normalized_wt.contains("/.kite/worktrees/")
                || normalized_wt.starts_with(".kite/worktrees/"));
        let is_isolated_worktree = has_valid_worktree_path
            && (workspace_mode.is_empty() || workspace_mode.eq_ignore_ascii_case("branch"));
        ThreadAutonomySnapshot {
            provider,
            thread_mode,
            thread_mode_source,
            parent_thread_mode,
            profile_id,
            routine_id,
            routine_mode: None,
            is_autonomous_or_routine,
            raw_cwd,
            workspace_id,
            is_isolated_worktree,
        }
    };
    if let Some(ref rid) = snap.routine_id {
        snap.routine_mode = resolve_routine_mode_by_id(rid);
    }
    snap
}

fn attach_autonomy_decision_meta(
    approval_val: &mut Value,
    resolution: &crate::autonomy::AutonomyResolution,
) {
    approval_val["decidingLayer"] = json!(resolution.deciding_layer.as_str());
    approval_val["decidingLabel"] = json!(resolution.deciding_label);
    approval_val["decisionReason"] = json!(resolution.reason);
    if resolution.provider_clamped {
        if let Some(ref notice) = resolution.provider_clamp_notice {
            approval_val["providerClampNotice"] = json!(notice);
        }
    }
}

fn normalize_routine_mode_for_autonomy(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.eq_ignore_ascii_case("auto") {
        return Some("acceptEdits".to_string());
    }
    crate::autonomy::canonical_autonomy_mode(trimmed).map(str::to_string)
}

#[allow(clippy::too_many_arguments)]
pub fn resolve_live_agent_tool_decision(
    profile_id: Option<&str>,
    thread_mode: &str,
    thread_mode_source: Option<&str>,
    parent_thread_mode: Option<&str>,
    provider: &str,
    tool_name: &str,
    thread_proposal_approved: bool,
    thread_routine_id: Option<&str>,
    routine_mode: Option<&str>,
) -> (String, bool, crate::autonomy::AutonomyResolution) {
    let clean_pid = profile_id.map(str::trim).filter(|s| !s.is_empty());
    let has_routine = thread_routine_id
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    let live_agent_mode = clean_pid.and_then(|pid| {
        crate::persist::list_agents_snapshot()
            .into_iter()
            .find(|a| a.id == pid)
            .and_then(|a| a.default_mode)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    });
    let global_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode();
    let effective_routine_mode = if has_routine {
        routine_mode
            .and_then(normalize_routine_mode_for_autonomy)
            .or_else(|| normalize_routine_mode_for_autonomy(thread_mode))
    } else {
        None
    };
    let clean_thread_mode = thread_mode.trim();
    let clean_provider = provider.trim();
    let ctx = crate::autonomy::AutonomyContext {
        estop_active: crate::estop::is_estop_active(),
        provider: if clean_provider.is_empty() {
            None
        } else {
            Some(clean_provider)
        },
        routine_mode: effective_routine_mode.as_deref(),
        thread_mode: if clean_thread_mode.is_empty() {
            None
        } else {
            Some(clean_thread_mode)
        },
        thread_mode_source,
        parent_thread_mode,
        agent_default_mode: live_agent_mode.as_deref(),
        global_default_mode: Some(global_mode),
        ..Default::default()
    };

    let mut general_res =
        crate::autonomy::resolve_effective_autonomy(&ctx, &crate::autonomy::AutonomyAction::GeneralTool);
    if ctx.estop_active {
        return (general_res.effective_mode.clone(), false, general_res);
    }

    let effective_str = general_res.effective_mode.clone();
    let family = tool_family_for_approval(tool_name);
    let lower_tool = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
    let is_mutating_write_or_shell = matches!(family, "shell" | "filesystem_write")
        || matches!(
            lower_tool.as_str(),
            "apply_patch" | "create_file" | "mkdir" | "rm" | "mv" | "cp"
        );
    let is_read_only = is_read_only_tool_name(tool_name);

    // Layer 1 hard veto (`deny`) MUST run before `readOnly` mode early returns so
    // explicit `deny` always reports `HardVetoToolDeny`.
    let explicit_family_policy = clean_pid.and_then(|pid| {
        let cfg = crate::agents::load_agent_autonomy_config(pid);
        cfg.tool_policies
            .get(family)
            .map(String::as_str)
            .and_then(crate::agents::normalize_tool_policy_value)
    });

    if explicit_family_policy == Some("deny") {
        let deny_res = crate::autonomy::resolve_effective_autonomy(
            &ctx,
            &crate::autonomy::AutonomyAction::AgentToolFamily {
                family: family.to_string(),
                policy: "deny".to_string(),
            },
        );
        return (effective_str, false, deny_res);
    }

    if effective_str == "readOnly" && is_mutating_write_or_shell {
        return (effective_str, false, general_res);
    }

    if let Some(policy) = explicit_family_policy {
        match policy {
            // `allow` on mutating shell/write families means "not policy-blocked";
            // the thread's permission mode (`readOnly`, `supervised`, `auto`, `acceptEdits`,
            // `fullAccess`) remains the ceiling for auto-approving shell/write actions.
            "allow" if !is_mutating_write_or_shell => {
                let allow_res = crate::autonomy::resolve_effective_autonomy(
                    &ctx,
                    &crate::autonomy::AutonomyAction::AgentToolFamily {
                        family: family.to_string(),
                        policy: "allow".to_string(),
                    },
                );
                return (effective_str, true, allow_res);
            }
            "ask" if !is_read_only && !thread_proposal_approved => {
                let ask_res = crate::autonomy::resolve_effective_autonomy(
                    &ctx,
                    &crate::autonomy::AutonomyAction::AgentToolFamily {
                        family: family.to_string(),
                        policy: "ask".to_string(),
                    },
                );
                if ask_res.outcome != crate::autonomy::AutonomyOutcome::Allow {
                    return (effective_str, false, ask_res);
                }
            }
            _ => {}
        }
    }

    if is_read_only {
        general_res.outcome = crate::autonomy::AutonomyOutcome::Allow;
        general_res.deciding_layer = general_res.mode_layer;
        general_res.deciding_label = general_res.mode_layer.display_label().to_string();
        general_res.reason = format!("Read-only tool '{tool_name}' is auto-allowed.");
        return (effective_str, true, general_res);
    }

    if thread_proposal_approved || effective_str == "fullAccess" {
        general_res.outcome = crate::autonomy::AutonomyOutcome::Allow;
        return (effective_str, true, general_res);
    }

    let auto = should_auto_approve(&effective_str, tool_name);
    if auto {
        general_res.outcome = crate::autonomy::AutonomyOutcome::Allow;
        general_res.reason =
            format!("Tool '{tool_name}' auto-allowed under effective '{effective_str}'.");
    }
    (effective_str, auto, general_res)
}

pub fn resolve_live_agent_tool_auto_approve(
    profile_id: Option<&str>,
    thread_mode: &str,
    provider: &str,
    tool_name: &str,
    thread_proposal_approved: bool,
    thread_routine_id: Option<&str>,
) -> (String, bool) {
    let thread_mode_trimmed = thread_mode.trim();
    let has_routine = thread_routine_id
        .map(str::trim)
        .is_some_and(|s| !s.is_empty());
    // Preserve legacy literal "auto" PermissionMode semantics for existing 6-arg callers.
    if thread_mode_trimmed.eq_ignore_ascii_case("auto") && !has_routine {
        let effective = effective_permission_mode(provider, thread_mode_trimmed);
        let effective_str = effective.effective.as_str().to_string();
        let family = tool_family_for_approval(tool_name);
        let lower_tool = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        let is_mutating_write_or_shell = matches!(family, "shell" | "filesystem_write")
            || matches!(
                lower_tool.as_str(),
                "apply_patch" | "create_file" | "mkdir" | "rm" | "mv" | "cp"
            );
        if let Some(pid) = profile_id.map(str::trim).filter(|s| !s.is_empty()) {
            let cfg = crate::agents::load_agent_autonomy_config(pid);
            if let Some(policy) = cfg
                .tool_policies
                .get(family)
                .map(String::as_str)
                .and_then(crate::agents::normalize_tool_policy_value)
            {
                match policy {
                    "deny" => return (effective_str, false),
                    "allow" if !is_mutating_write_or_shell => return (effective_str, true),
                    _ => {}
                }
            }
        }
        if is_read_only_tool_name(tool_name) || thread_proposal_approved {
            return (effective_str, true);
        }
        let auto = should_auto_approve(&effective_str, tool_name);
        return (effective_str, auto);
    }

    let inferred_source = if has_routine
        || matches!(
            thread_mode_trimmed.to_ascii_lowercase().as_str(),
            "" | "default" | "supervised"
        ) {
        Some("inherited")
    } else {
        Some("user")
    };
    let (eff, auto, _) = resolve_live_agent_tool_decision(
        profile_id,
        thread_mode,
        inferred_source,
        None,
        provider,
        tool_name,
        thread_proposal_approved,
        thread_routine_id,
        if has_routine {
            Some(thread_mode)
        } else {
            None
        },
    );
    (eff, auto)
}

pub(crate) fn should_veto_sensitive_action(
    ev: &crate::sensitive_guard::SensitiveEvaluation,
    is_autonomous_or_routine: bool,
    has_routine_id: bool,
    is_attended_full_or_approved: bool,
) -> bool {
    should_veto_sensitive_action_with_worktree(
        ev,
        is_autonomous_or_routine,
        has_routine_id,
        is_attended_full_or_approved,
        false,
    )
}

pub(crate) fn should_veto_sensitive_action_with_worktree(
    ev: &crate::sensitive_guard::SensitiveEvaluation,
    is_autonomous_or_routine: bool,
    has_routine_id: bool,
    is_attended_full_or_approved: bool,
    is_isolated_worktree: bool,
) -> bool {
    let is_hard_safety_invariant = ev.is_dangerous_command
        || ev.matched_modules.iter().any(|m| {
            m.eq_ignore_ascii_case("Protected Shell")
                || m.eq_ignore_ascii_case("Sensitive Paths")
        });
    if is_hard_safety_invariant {
        return true;
    }
    if is_isolated_worktree {
        return false;
    }
    let is_hard_protected = ev.matched_modules.iter().any(|m| {
        m.eq_ignore_ascii_case("Core Runtime & Security") || m.eq_ignore_ascii_case("Swarm")
    });
    if is_hard_protected {
        true
    } else if is_attended_full_or_approved {
        false
    } else if has_routine_id {
        true
    } else {
        is_autonomous_or_routine || ev.is_built_in_locked
    }
}

fn is_protected_shell_eval(ev: &crate::sensitive_guard::SensitiveEvaluation) -> bool {
    ev.matched_modules
        .iter()
        .any(|m| m.eq_ignore_ascii_case("Protected Shell"))
}

fn is_command_approval_action(
    tool_name: &str,
    command: Option<&str>,
    risk: Option<&str>,
    parameters: &Value,
    ev: &crate::sensitive_guard::SensitiveEvaluation,
) -> bool {
    ev.is_dangerous_command
        || risk.is_some_and(|r| r.eq_ignore_ascii_case("command"))
        || command.is_some_and(|c| !c.trim().is_empty())
        || tool_family_for_approval(tool_name) == "shell"
        || crate::sensitive_guard::has_command_in_parameters(parameters)
}

pub(crate) fn can_bypass_risky_command_in_chat(
    effective_mode: &str,
    has_routine_id: bool,
    is_command_action: bool,
    ev: &crate::sensitive_guard::SensitiveEvaluation,
) -> bool {
    effective_mode == "fullAccess"
        && !has_routine_id
        && is_command_action
        && !is_protected_shell_eval(ev)
}

fn is_risky_commands_session_decision(decision: &str) -> bool {
    matches!(
        crate::chat::approval::normalized_token(decision).as_str(),
        "allowriskycommandsforsession" | "allowallriskycommands" | "allowallcommands"
    )
}

fn is_session_auto_approve_decision(decision: &str) -> bool {
    matches!(
        decision.trim().to_ascii_lowercase().as_str(),
        "allowforsession"
            | "allow_for_session"
            | "accept_for_session"
            | "acceptforsession"
            | "allow_always"
            | "allowalways"
            | "always_allow"
            | "alwaysallow"
    )
}

fn clean_thread_id(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim()
}

fn settle_host_approval_thread_state(
    thread_id: &str,
    request_id: &str,
    decision_str: &str,
    restore_running: bool,
    resolution: &str,
) {
    {
        let mut live = live_turns().lock().unwrap();
        let run_id = live.by_thread.get(thread_id).cloned();
        if let Some(ref rid) = run_id {
            if let Some(run) = live.runs.get_mut(rid) {
                push_event(
                    run,
                    json!({
                        "kind": "approvalResolved",
                        "requestId": request_id,
                        "decision": decision_str
                    }),
                );
                if restore_running && !run.finished && !run.closing {
                    push_event(run, json!({ "kind": "status", "status": "running" }));
                }
            }
        }
    }
    live_cv().notify_all();

    let has_active_run = live_turns()
        .lock()
        .ok()
        .is_some_and(|live| {
            live.by_thread
                .get(thread_id)
                .and_then(|rid| live.runs.get(rid))
                .is_some_and(|run| !run.finished && !run.closing)
        });

    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            let matches_pending = thread
                .pointer("/pendingApproval/id")
                .and_then(Value::as_str)
                .is_none_or(|id| id == request_id);
            if matches_pending {
                thread["pendingApproval"] = Value::Null;
                if restore_running {
                    let target_status = if has_active_run { "running" } else { "idle" };
                    if thread.get("status").and_then(Value::as_str) == Some("waiting") {
                        thread["status"] = json!(target_status);
                    }
                }
                touch(thread);
            }
        }
    }
    {
        let mut notifs = notifications().lock().unwrap();
        if let Some(item) = notifs
            .iter_mut()
            .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(request_id))
        {
            item["isWaitingForInput"] = json!(false);
            item["resolution"] = json!(resolution);
            item["isRead"] = json!(true);
        }
    }
    crate::chat::subagents::sync_child_thread_to_parent(thread_id);
    persist_async();
    crate::notifications::emit_notifications_updated();
    crate::background_tasks::on_thread_state_changed(thread_id);
}

#[allow(clippy::too_many_arguments)]
pub fn request_host_tool_approval(
    thread_id: &str,
    agent_id: Option<&str>,
    tool_name: &str,
    tool_family: &str,
    title: &str,
    detail: &str,
    risk: &str,
    impact: &str,
    timeout: Duration,
) -> Result<ApprovalDecision, String> {
    request_host_tool_approval_with_resolution(
        thread_id,
        agent_id,
        tool_name,
        tool_family,
        title,
        detail,
        risk,
        impact,
        timeout,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn request_host_tool_approval_with_resolution(
    thread_id: &str,
    agent_id: Option<&str>,
    tool_name: &str,
    tool_family: &str,
    title: &str,
    detail: &str,
    risk: &str,
    impact: &str,
    timeout: Duration,
    precomputed_resolution: Option<&crate::autonomy::AutonomyResolution>,
) -> Result<ApprovalDecision, String> {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return Err("thread_id is required for host interactive approval.".to_string());
    }
    let clean_aid = agent_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let request_id = format!("host-req-{}", Uuid::new_v4());
    let (tx, rx) = mpsc::sync_channel::<ApprovalDecision>(1);

    {
        let mut waiters = host_approval_waiters().lock().unwrap();
        waiters.insert(
            request_id.clone(),
            HostApprovalWaiter {
                tx,
                thread_id: tid.to_string(),
                agent_id: clean_aid.clone(),
                tool_family: tool_family.trim().to_ascii_lowercase(),
            },
        );
    }

    let resolved_why = if let Some(existing) = precomputed_resolution {
        existing.clone()
    } else {
        let snap = load_thread_autonomy_snapshot(tid);
        let eff_pid = clean_aid.as_deref().or(snap.profile_id.as_deref());
        let agent_mode = eff_pid.and_then(|pid| {
            crate::persist::list_agents_snapshot()
                .into_iter()
                .find(|a| a.id == pid)
                .and_then(|a| a.default_mode)
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty())
        });
        let global_mode = crate::subagent_settings::get_subagent_settings()
            .effective_default_access_mode();
        let ctx = crate::autonomy::AutonomyContext {
            estop_active: crate::estop::is_estop_active(),
            provider: if snap.provider.trim().is_empty() {
                None
            } else {
                Some(snap.provider.as_str())
            },
            routine_mode: snap.routine_mode.as_deref(),
            thread_mode: if snap.thread_mode.trim().is_empty() {
                None
            } else {
                Some(snap.thread_mode.as_str())
            },
            thread_mode_source: snap.thread_mode_source.as_deref(),
            parent_thread_mode: snap.parent_thread_mode.as_deref(),
            agent_default_mode: agent_mode.as_deref(),
            global_default_mode: Some(global_mode),
            ..Default::default()
        };
        let computed = crate::autonomy::resolve_effective_autonomy(
            &ctx,
            &crate::autonomy::AutonomyAction::AgentToolFamily {
                family: tool_family.to_string(),
                policy: "ask".to_string(),
            },
        );
        crate::autonomy::record_autonomy_gate_event(&computed, ctx.provider);
        computed
    };

    let mut approval_val = json!({
        "id": request_id,
        "toolName": tool_name,
        "toolFamily": tool_family,
        "title": title,
        "detail": detail,
        "risk": risk,
        "impact": impact,
        "text": detail,
        "tool": tool_name,
        "status": "pending",
        "supportsAlwaysAllow": true,
    });
    attach_autonomy_decision_meta(&mut approval_val, &resolved_why);

    let active_run_id = {
        let mut live = live_turns().lock().unwrap();
        let rid = live.by_thread.get(tid).cloned();
        if let Some(ref r_id) = rid {
            if let Some(run) = live.runs.get_mut(r_id) {
                push_event(
                    run,
                    json!({ "kind": "approvalOpened", "approval": approval_val.clone() }),
                );
                push_event(run, json!({ "kind": "status", "status": "waiting" }));
            }
        }
        rid
    };
    live_cv().notify_all();

    let thread_profile_id = {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(tid))
        {
            thread["pendingApproval"] = approval_val;
            thread["status"] = json!("waiting");
            touch(thread);
            thread
                .get("profileId")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or(clean_aid)
        } else {
            clean_aid
        }
    };
    crate::background_tasks::on_thread_state_changed(tid);

    let meta = crate::notifications::resolve_notification_context(
        Some(tid),
        thread_profile_id.as_deref(),
        None,
    );

    {
        let source = if thread_profile_id.is_some() {
            "agentChat"
        } else {
            "codeThread"
        };
        let module = if thread_profile_id.is_some() {
            "agent"
        } else {
            "chat"
        };
        let notice = json!({
            "id": request_id,
            "runId": active_run_id,
            "target": { "source": source, "id": tid },
            "profileId": thread_profile_id,
            "routineId": Value::Null,
            "actorName": meta.actor_name,
            "threadTitle": meta.thread_title,
            "workspaceId": meta.workspace_id,
            "module": module,
            "kind": { "kind": "needsInput", "requestKind": "toolApproval" },
            "resolution": Value::Null,
            "createdAtUnixMs": now_ms(),
            "isRead": false,
            "isWaitingForInput": true
        });
        let mut notifs = notifications().lock().unwrap();
        if let Some(pos) = notifs
            .iter()
            .position(|n| n.get("id").and_then(|v| v.as_str()) == Some(&request_id))
        {
            notifs[pos] = notice;
        } else {
            notifs.insert(0, notice);
            if notifs.len() > 100 {
                notifs.truncate(100);
            }
        }
    }
    crate::chat::subagents::sync_child_thread_to_parent(tid);
    persist_async();
    crate::notifications::emit_notifications_updated();

    match rx.recv_timeout(timeout) {
        Ok(decision) => Ok(decision),
        Err(mpsc::RecvTimeoutError::Timeout) => {
            let removed = {
                let mut waiters = host_approval_waiters().lock().unwrap();
                waiters.remove(&request_id)
            };
            if removed.is_some() {
                settle_host_approval_thread_state(tid, &request_id, "deny", true, "timeout");
            }
            Ok(ApprovalDecision::Deny)
        }
        Err(mpsc::RecvTimeoutError::Disconnected) => {
            let removed = {
                let mut waiters = host_approval_waiters().lock().unwrap();
                waiters.remove(&request_id)
            };
            if removed.is_some() {
                settle_host_approval_thread_state(tid, &request_id, "deny", true, "cancelled");
            }
            Ok(ApprovalDecision::Deny)
        }
    }
}

pub fn cancel_host_approvals_for_thread(thread_id: &str) {
    let tid = clean_thread_id(thread_id);
    if tid.is_empty() {
        return;
    }
    let drained: Vec<(String, HostApprovalWaiter)> = {
        let mut waiters = host_approval_waiters().lock().unwrap();
        let keys: Vec<String> = waiters
            .iter()
            .filter(|(_, w)| w.thread_id == tid)
            .map(|(k, _)| k.clone())
            .collect();
        keys.into_iter()
            .filter_map(|k| waiters.remove(&k).map(|w| (k, w)))
            .collect()
    };
    for (req_id, waiter) in drained {
        let _ = waiter.tx.try_send(ApprovalDecision::DenyAndStop);
        settle_host_approval_thread_state(tid, &req_id, "denyAndStop", false, "cancelled");
    }
}

fn active_session_driver(thread_id: &str) -> Option<String> {
    if let Some(driver) = crate::chat::runtime::session_manager()
        .lock()
        .ok()
        .and_then(|mgr| mgr.status(thread_id).map(|rec| rec.driver))
    {
        return Some(driver);
    }
    threads().lock().ok().and_then(|items| {
        items
            .iter()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
            .and_then(|t| t.get("provider").and_then(|v| v.as_str()))
            .map(str::to_string)
    })
}

fn json_rpc_id_from_request(request_id: &str, wire_id_is_string: Option<bool>) -> Value {
    match wire_id_is_string {
        Some(true) => json!(request_id),
        Some(false) => request_id
            .parse::<i64>()
            .map(|n| json!(n))
            .unwrap_or_else(|_| json!(request_id)),
        None => request_id
            .parse::<i64>()
            .map(|n| json!(n))
            .unwrap_or_else(|_| json!(request_id)),
    }
}

fn settle_prompt_ui_state(thread_id: &str, request_id: &str, decision: &str) {
    {
        let mut live = live_turns().lock().unwrap();
        let run_id = live.by_thread.get(thread_id).cloned();
        if let Some(ref rid) = run_id {
            if let Some(run) = live.runs.get_mut(rid) {
                push_event(
                    run,
                    json!({
                        "kind": "approvalResolved",
                        "requestId": request_id,
                        "decision": decision
                    }),
                );
                if decision != "denyAndStop" {
                    push_event(run, json!({ "kind": "status", "status": "running" }));
                }
            }
        }
    }
    live_cv().notify_all();

    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            thread["pendingApproval"] = Value::Null;
            if decision != "denyAndStop" {
                thread["status"] = json!("running");
            }
            touch(thread);
        }
    }
    {
        let mut notifs = notifications().lock().unwrap();
        if let Some(item) = notifs
            .iter_mut()
            .find(|n| n.get("id").and_then(|v| v.as_str()) == Some(request_id))
        {
            item["isWaitingForInput"] = json!(false);
            item["resolution"] = json!("attended");
            item["isRead"] = json!(true);
        }
    }
    persist_async();
    crate::notifications::emit_notifications_updated();
    crate::background_tasks::on_thread_state_changed(thread_id);
}

pub(crate) fn format_user_input_reply_line(
    driver: Option<&str>,
    request_id: &str,
    wire_id_is_string: Option<bool>,
    answers: &Value,
) -> String {
    match driver {
        Some("codex") => {
            let rpc_id = json_rpc_id_from_request(request_id, wire_id_is_string);
            crate::chat::persistent::codex_user_input_reply(&rpc_id, answers.clone())
                .map(|body| format!("{body}\n"))
                .unwrap_or_else(|_| {
                    format!(
                        "{}\n",
                        json!({
                            "jsonrpc": "2.0",
                            "id": rpc_id,
                            "result": { "answers": answers }
                        })
                    )
                })
        }
        Some("claude") => format!(
            "{}\n",
            crate::chat::persistent::claude_elicitation_response_line(
                request_id,
                "accept",
                Some(answers.clone()),
            )
        ),
        _ => {
            let rpc_id = json_rpc_id_from_request(
                request_id,
                Some(wire_id_is_string.unwrap_or(true)),
            );
            format!(
                "{}\n",
                json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "result": { "answers": answers }
                })
            )
        }
    }
}

pub(crate) fn format_approval_reply_line(
    driver: Option<&str>,
    claude_subtype: Option<&str>,
    request_id: &str,
    decision: &str,
    wire_id_is_string: Option<bool>,
    wire_options: &[crate::acp::AcpApprovalOption],
) -> String {
    match driver {
        Some("claude") => {
            let deny = decision.eq_ignore_ascii_case("deny")
                || decision.eq_ignore_ascii_case("denyOnce")
                || decision.eq_ignore_ascii_case("denyAndStop")
                || decision.eq_ignore_ascii_case("reject_once");
            let formatted = if claude_subtype == Some("elicitation") {
                crate::chat::persistent::claude_elicitation_response_line(
                    request_id,
                    if deny { "decline" } else { "accept" },
                    None,
                )
            } else if deny {
                crate::chat::persistent::claude_can_use_tool_deny_line(
                    request_id,
                    "Denied by user",
                    decision.eq_ignore_ascii_case("denyAndStop"),
                )
            } else {
                crate::chat::persistent::claude_can_use_tool_allow_line(request_id, None, None)
            };
            format!("{formatted}\n")
        }
        Some("codex") => {
            let rpc_id = json_rpc_id_from_request(request_id, wire_id_is_string);
            match crate::chat::persistent::codex_approval_reply(&rpc_id, decision) {
                Ok(formatted) => format!("{formatted}\n"),
                Err(_) => crate::acp::format_acp_approval_response_with_wire(
                    request_id,
                    decision,
                    wire_id_is_string,
                    wire_options,
                ),
            }
        }
        _ => crate::acp::format_acp_approval_response_with_wire(
            request_id,
            decision,
            wire_id_is_string,
            wire_options,
        ),
    }
}

pub fn write_user_input_to_run(thread_id: &str, request_id: &str, answers: &Value) {
    let tid = clean_thread_id(thread_id);
    let wire_id_is_string = pending_acp_approval_wire().lock().ok().and_then(|mut wire| {
        wire.remove(&(tid.to_string(), request_id.to_string()))
            .or_else(|| wire.remove(&(thread_id.to_string(), request_id.to_string())))
            .map(|(is_str, _)| is_str)
    });
    if let Ok(mut subtypes) = pending_claude_control_subtype().lock() {
        subtypes.remove(&(tid.to_string(), request_id.to_string()));
        subtypes.remove(&(thread_id.to_string(), request_id.to_string()));
    }
    let driver = active_session_driver(thread_id);
    let line = format_user_input_reply_line(
        driver.as_deref(),
        request_id,
        wire_id_is_string,
        answers,
    );
    settle_prompt_ui_state(thread_id, request_id, "allowOnce");
    let _ = write_session_frame(thread_id, &line);
    set_thread_field(thread_id, "pendingUserInput", Value::Null);
    crate::background_tasks::on_thread_state_changed(thread_id);
}

pub fn respond_approval(thread_id: &str, request_id: &str, decision: ApprovalDecision) {
    let decision_str = decision.as_str();
    write_approval_to_run(thread_id, request_id, decision_str);
    if decision == ApprovalDecision::DenyAndStop {
        clear_thread_risky_commands_approval(thread_id);
        cancel_host_approvals_for_thread(thread_id);
        super::turn::cancel_turn(thread_id);
    }
    let mut touched = false;
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            let matches_pending = thread
                .pointer("/pendingApproval/id")
                .and_then(Value::as_str)
                .is_none_or(|id| request_id.trim().is_empty() || id == request_id.trim());
            if matches_pending && thread.get("pendingApproval").is_some_and(|v| !v.is_null()) {
                thread["pendingApproval"] = Value::Null;
                if decision != ApprovalDecision::DenyAndStop
                    && thread.get("status").and_then(Value::as_str) == Some("waiting")
                {
                    thread["status"] = json!("running");
                }
                touch(thread);
                touched = true;
            }
        }
    }
    if touched {
        persist_async();
    }
    crate::background_tasks::on_thread_state_changed(thread_id);
}

pub fn write_approval_to_run(thread_id: &str, request_id: &str, decision: &str) {
    let tid = clean_thread_id(thread_id);
    let matched_host: Option<(String, HostApprovalWaiter)> = {
        let mut waiters = host_approval_waiters().lock().unwrap();
        let trimmed_req = request_id.trim();
        if !trimmed_req.is_empty() {
            if let Some(w) = waiters.remove(trimmed_req) {
                Some((trimmed_req.to_string(), w))
            } else {
                None
            }
        } else {
            let fallback_key = waiters
                .iter()
                .find(|(_, w)| w.thread_id == tid)
                .map(|(k, _)| k.clone());
            fallback_key.and_then(|k| waiters.remove(&k).map(|w| (k, w)))
        }
    };

    if let Some((host_req_id, waiter)) = matched_host {
        let parsed_decision = parse_decision(decision).unwrap_or(ApprovalDecision::Deny);
        if parsed_decision == ApprovalDecision::AlwaysAllow {
            if let Some(ref aid) = waiter.agent_id {
                let _ = crate::agents::set_agent_tool_policy_allow(aid, &waiter.tool_family);
            }
        }
        let restore_running = parsed_decision != ApprovalDecision::DenyAndStop;
        let _ = waiter.tx.try_send(parsed_decision);
        settle_host_approval_thread_state(
            tid,
            &host_req_id,
            parsed_decision.as_str(),
            restore_running,
            "attended",
        );
        if parsed_decision == ApprovalDecision::DenyAndStop {
            cancel_host_approvals_for_thread(tid);
        }
        return;
    }

    settle_prompt_ui_state(thread_id, request_id, decision);

    let is_risky_commands_session = is_risky_commands_session_decision(decision);
    if is_risky_commands_session {
        let _ = grant_thread_risky_commands_approval(tid);
    } else if is_session_auto_approve_decision(decision) {
        if let Ok(mut approved) = session_auto_approved_threads().lock() {
            approved.insert(tid.to_string());
        }
    } else if parse_decision(decision) == Some(ApprovalDecision::DenyAndStop) {
        clear_thread_risky_commands_approval(tid);
    }

    let wire_meta = pending_acp_approval_wire().lock().ok().and_then(|mut wire| {
        wire.remove(&(tid.to_string(), request_id.to_string()))
            .or_else(|| wire.remove(&(thread_id.to_string(), request_id.to_string())))
    });
    let (wire_id_is_string, wire_options) = match wire_meta {
        Some((is_str, opts)) => (Some(is_str), opts),
        None => (None, Vec::new()),
    };
    let claude_subtype = pending_claude_control_subtype()
        .lock()
        .ok()
        .and_then(|mut subtypes| {
            subtypes
                .remove(&(tid.to_string(), request_id.to_string()))
                .or_else(|| subtypes.remove(&(thread_id.to_string(), request_id.to_string())))
        });

    let driver = active_session_driver(thread_id);
    // Keep provider wire replies single-request (`allowOnce`) for chat-scoped risky-command
    // grants so multiplexed provider servers never widen other threads.
    let wire_decision = if is_risky_commands_session {
        "allowOnce"
    } else {
        decision
    };
    let line = format_approval_reply_line(
        driver.as_deref(),
        claude_subtype.as_deref(),
        request_id,
        wire_decision,
        wire_id_is_string,
        &wire_options,
    );
    let _ = write_session_frame(thread_id, &line);

    if !cfg!(test) {
        let profile_id = threads().lock().ok().and_then(|items| {
            items
                .iter()
                .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
                .and_then(|t| t.get("profileId").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
        if let Some(pid) = profile_id {
            let _ = crate::agent_items::cancel_orphaned_approval_items(
                &pid,
                tid,
                Some(request_id),
            );
        }
    }
}

pub fn stream_child(thread_id: String, run_id: String, assistant_id: String, mut child: crate::hidden_exec::HiddenChild) {
    let pid = child.id();
    chat_log(&format!("stream_child: started for run_id={}, pid={}", run_id, pid));
    // Drop the stdin write pipe immediately so child processes (like `opencode run` and `codex exec`,
    // which check if stdin is a pipe and wait for EOF) receive EOF and do not hang.
    drop(child.stdin.take());
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let shared = Arc::new(Mutex::new(child));
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(&run_id) {
            run.child = Some(Arc::clone(&shared));
            run.stdin = None;
        }
    }
    let out_run = run_id.clone();
    let out_id = assistant_id.clone();
    let err_run = run_id.clone();
    let out_thread = thread_id.clone();
    let stdout_thread = std::thread::spawn(move || {
        if let Some(stdout) = stdout {
            read_pipe(stdout, &out_thread, &out_run, &out_id);
        }
    });
    let stderr_thread = std::thread::spawn(move || {
        if let Some(stderr) = stderr {
            read_stderr_ring(stderr, &err_run);
        }
    });
    let _ = stdout_thread.join();
    let _ = stderr_thread.join();
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(&run_id) {
            run.stdin = None;
        }
    }
    let status = shared.lock().ok().and_then(|mut child| child.wait().ok());
    let exit_code = status.map(|code| code as i32);
    let result_failure = super::stream_json::take_result_failure(&run_id);
    let ok = exit_code.unwrap_or(1) == 0 && result_failure.is_none();
    chat_log(&format!("stream_child: process exited for run_id={}, pid={}, ok={}", run_id, pid, ok));
    let stderr_text = take_run_stderr(&run_id);
    let failure_detail = match (stderr_text.trim().is_empty(), result_failure.as_deref()) {
        (false, Some(res)) if !stderr_text.contains(res) => format!("{stderr_text}\n{res}"),
        (false, _) => stderr_text,
        (true, Some(res)) => res.to_string(),
        (true, None) => String::new(),
    };
    let effective_exit = if ok {
        Some(0)
    } else {
        exit_code.filter(|&c| c != 0).or(Some(1))
    };
    let provider = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
        .and_then(|thread| thread.get("provider").and_then(|value| value.as_str()))
        .unwrap_or("")
        .to_string();
    let projected = crate::chat::normalize::project_process_failure(
        effective_exit,
        &failure_detail,
        &provider,
        &[],
    );
    cancel_host_approvals_for_thread(&thread_id);
    if let Some(failure) = projected.failure {
        record_turn_failure(&thread_id, &failure);
        finish_run(&run_id, false, false, "");
    } else {
        let message = if ok {
            String::new()
        } else {
            "The provider command exited with an error.".into()
        };
        finish_run(&run_id, ok, false, &message);
    }
}

#[derive(Default)]
struct DeltaScheduleState {
    pending: HashMap<String, (String, String, Instant)>,
    stopped: bool,
}

struct DeltaFlushScheduler;

impl DeltaFlushScheduler {
    fn run_loop<F>(shared: Arc<(Mutex<DeltaScheduleState>, Condvar)>, flush_fn: F)
    where
        F: Fn(&str, &str, &str),
    {
        let (lock, cvar) = &*shared;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            let next_deadline = state.pending.values().map(|(_, _, deadline)| *deadline).min();
            let Some(earliest) = next_deadline else {
                if state.stopped {
                    break;
                }
                state = cvar.wait(state).unwrap_or_else(|e| e.into_inner());
                continue;
            };
            let now = Instant::now();
            if earliest <= now {
                let due_keys: Vec<String> = state
                    .pending
                    .iter()
                    .filter(|(_, (_, _, deadline))| *deadline <= now)
                    .map(|(run_id, _)| run_id.clone())
                    .collect();
                let mut due = Vec::with_capacity(due_keys.len());
                for run_id in due_keys {
                    if let Some((thread_id, assistant_id, _)) = state.pending.remove(&run_id) {
                        due.push((thread_id, run_id, assistant_id));
                    }
                }
                drop(state);
                for (thread_id, run_id, assistant_id) in due {
                    flush_fn(&thread_id, &run_id, &assistant_id);
                }
                state = lock.lock().unwrap_or_else(|e| e.into_inner());
                if state.stopped && state.pending.is_empty() {
                    break;
                }
            } else {
                if state.stopped {
                    break;
                }
                let wait_for = earliest.saturating_duration_since(now);
                let (next_state, _) = cvar
                    .wait_timeout(state, wait_for)
                    .unwrap_or_else(|e| e.into_inner());
                state = next_state;
            }
        }
    }

    fn schedule_in(
        shared: &Arc<(Mutex<DeltaScheduleState>, Condvar)>,
        thread_id: &str,
        run_id: &str,
        assistant_id: &str,
        deadline: Instant,
    ) {
        let (lock, cvar) = &**shared;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        let should_notify = match state.pending.get_mut(run_id) {
            Some((existing_thread, existing_assistant, existing_deadline)) => {
                *existing_thread = thread_id.to_string();
                *existing_assistant = assistant_id.to_string();
                if deadline < *existing_deadline {
                    *existing_deadline = deadline;
                    true
                } else {
                    false
                }
            }
            None => {
                let prev_min = state.pending.values().map(|(_, _, d)| *d).min();
                state.pending.insert(
                    run_id.to_string(),
                    (thread_id.to_string(), assistant_id.to_string(), deadline),
                );
                prev_min.is_none_or(|min| deadline < min)
            }
        };
        if should_notify {
            cvar.notify_one();
        }
    }

    fn clear_in(shared: &Arc<(Mutex<DeltaScheduleState>, Condvar)>, run_id: &str) {
        let (lock, _) = &**shared;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        state.pending.remove(run_id);
    }
}

static DELTA_FLUSH_SCHEDULER: OnceLock<Arc<(Mutex<DeltaScheduleState>, Condvar)>> = OnceLock::new();

fn delta_flush_scheduler() -> &'static Arc<(Mutex<DeltaScheduleState>, Condvar)> {
    DELTA_FLUSH_SCHEDULER.get_or_init(|| {
        let shared = Arc::new((Mutex::new(DeltaScheduleState::default()), Condvar::new()));
        let worker_shared = Arc::clone(&shared);
        if let Err(err) = std::thread::Builder::new()
            .name("kite-delta-flush".to_string())
            .spawn(move || DeltaFlushScheduler::run_loop(worker_shared, flush_pipeline_deltas))
        {
            chat_log(&format!("kite-delta-flush spawn failed: {err}"));
        }
        shared
    })
}

pub fn schedule_delta_flush(thread_id: &str, run_id: &str, assistant_id: &str, delay: Duration) {
    let deadline = Instant::now() + delay;
    DeltaFlushScheduler::schedule_in(
        delta_flush_scheduler(),
        thread_id,
        run_id,
        assistant_id,
        deadline,
    );
}

pub fn clear_pending_delta_flush(run_id: &str) {
    if let Some(shared) = DELTA_FLUSH_SCHEDULER.get() {
        DeltaFlushScheduler::clear_in(shared, run_id);
    }
}

pub fn pipeline_runs() -> &'static Mutex<HashMap<String, (ToolCallTracker, DeltaCoalescer)>> {
    static RUNS: std::sync::OnceLock<Mutex<HashMap<String, (ToolCallTracker, DeltaCoalescer)>>> =
        std::sync::OnceLock::new();
    RUNS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn apply_known_turn_pipeline(thread_id: &str, run_id: &str, assistant_id: &str, frame: &Value) -> bool {
    let now = Instant::now();
    let (events, message, reasoning, holding) = {
        let mut runs = pipeline_runs().lock().unwrap();
        let (tools, deltas) = runs
            .entry(run_id.to_string())
            .or_insert_with(|| (ToolCallTracker::default(), DeltaCoalescer::default()));
        let events = tools.ingest(frame);
        if events.is_empty() {
            if ToolCallTracker::is_recognized_benign_frame(frame) {
                return true;
            }
            return false;
        }
        if events.len() == 1
            && matches!(
                events.first(),
                Some(ProviderTurnEvent::Notice { code, .. }) if code == "unknownFrame"
            )
        {
            return false;
        }
        let mut message = None;
        let mut reasoning = None;
        for event in &events {
            match event {
                ProviderTurnEvent::MessageDelta { text } => {
                    if let Some(flushed) = deltas.push_message(text, false, now) {
                        message = Some(flushed);
                    }
                }
                ProviderTurnEvent::ReasoningDelta { text } => {
                    if let Some(flushed) = deltas.push_reasoning(text, false, now) {
                        reasoning = Some(flushed);
                    }
                }
                _ => {}
            }
        }
        let (due_message, due_reasoning) = deltas.poll_split(now);
        if message.is_none() {
            message = due_message;
        }
        if reasoning.is_none() {
            reasoning = due_reasoning;
        }
        let holding = deltas.pending();
        (events, message, reasoning, holding)
    };
    if let Some(text) = message {
        emit_deltas(thread_id, run_id, assistant_id, &text);
    }
    if let Some(text) = reasoning {
        append_reasoning_delta(thread_id, run_id, &text);
    }
    for event in events {
        match event {
            ProviderTurnEvent::MessageDelta { .. } | ProviderTurnEvent::ReasoningDelta { .. } => {}
            ProviderTurnEvent::ToolCallUpdated { tool } => {
                if let Some(ref parent_id) = tool.parent_tool_use_id {
                    if crate::chat::subagents::ingest_nested_subagent_frame(
                        thread_id,
                        run_id,
                        parent_id,
                        frame,
                    ) {
                        continue;
                    }
                }
                upsert_tool_snapshot(thread_id, run_id, &tool);
            }
            ProviderTurnEvent::ApprovalRequested {
                request_id,
                rpc_id_is_string,
                tool_name,
                title,
                detail,
                command,
                path,
                risk,
                parameters,
                options,
            } => {
                if frame.get("type").and_then(Value::as_str) == Some("control_request") {
                    if let Some(subtype) = frame
                        .pointer("/request/subtype")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        if let Ok(mut subtypes) = pending_claude_control_subtype().lock() {
                            subtypes.insert(
                                (clean_thread_id(thread_id).to_string(), request_id.clone()),
                                subtype.to_string(),
                            );
                        }
                    }
                }
                project_approval_with_meta(
                    thread_id,
                    run_id,
                    &request_id,
                    rpc_id_is_string,
                    &tool_name,
                    &title,
                    detail.as_deref(),
                    command.as_deref(),
                    path.as_deref(),
                    risk.as_deref(),
                    &parameters,
                    &options,
                )
            }
            ProviderTurnEvent::UserInputRequested { request } => {
                let value = serde_json::to_value(&request).unwrap_or(Value::Null);
                set_thread_field(thread_id, "pendingUserInput", value);
                set_thread_field(thread_id, "status", json!("waiting"));
            }
            ProviderTurnEvent::PlanUpdated { title, status, body } => {
                project_plan(thread_id, run_id, &title, &status, &body);
                if matches!(
                    frame.get("method").and_then(Value::as_str),
                    Some("x.ai/exit_plan_mode") | Some("_x.ai/exit_plan_mode")
                ) {
                    if let Some(id) = frame
                        .get("id")
                        .and_then(|value| value.as_i64().map(|number| number.to_string()).or_else(|| value.as_str().map(str::to_string)))
                    {
                        let _ = write_session_frame(
                            thread_id,
                            &crate::chat::persistent::plan_request_ack(&id),
                        );
                    }
                }
            }
            ProviderTurnEvent::UsageUpdated { usage } => {
                if let Ok(value) = serde_json::to_value(&usage) {
                    crate::usage_ledger::capture_live_run_usage(run_id, &value);
                    set_thread_field(thread_id, "usage", value);
                }
            }
            ProviderTurnEvent::TurnTerminal { failure } => {
                if let Some(failure) = failure {
                    record_turn_failure(thread_id, &failure);
                }
            }
            ProviderTurnEvent::SessionStarted { provider_session_id } => {
                if let Some(id) = provider_session_id {
                    if !id.is_empty() {
                        set_thread_field(thread_id, "providerSessionId", json!(id));
                    }
                }
            }
            ProviderTurnEvent::Notice { message, .. } => emit_notice_item(thread_id, run_id, &message),
            ProviderTurnEvent::AvailableCommands { commands } => {
                super::turn::record_thread_available_commands(thread_id, run_id, &commands);
            }
        }
    }
    if holding {
        schedule_delta_flush(
            thread_id,
            run_id,
            assistant_id,
            crate::chat::normalize::DELTA_WINDOW,
        );
    }
    true
}

pub fn flush_pipeline_deltas(thread_id: &str, run_id: &str, assistant_id: &str) {
    let (message, reasoning) = {
        let mut runs = pipeline_runs().lock().unwrap();
        let Some((_, deltas)) = runs.get_mut(run_id) else {
            return;
        };
        deltas.flush_split()
    };
    if let Some(text) = message {
        emit_deltas(thread_id, run_id, assistant_id, &text);
    }
    if let Some(text) = reasoning {
        append_reasoning_delta(thread_id, run_id, &text);
    }
}

pub fn set_thread_field(thread_id: &str, field: &str, value: Value) {
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items
        .iter_mut()
        .find(|thread| thread.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        thread[field] = value;
        touch(thread);
    }
    drop(items);
    persist_async();
}

pub fn append_reasoning_delta(thread_id: &str, run_id: &str, text: &str) {
    if text.is_empty() {
        return;
    }
    let thought_id = format!("r_{run_id}_live");
    let combined = {
        let items = threads().lock().unwrap();
        items
            .iter()
            .find(|thread| thread.get("id").and_then(|v| v.as_str()) == Some(thread_id))
            .and_then(|thread| thread.get("items"))
            .and_then(|v| v.as_array())
            .and_then(|list| list.iter().find(|it| it.get("id").and_then(|v| v.as_str()) == Some(thought_id.as_str())))
            .and_then(|it| it.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string()
    } + text;
    let item = chat_item(&thought_id, "reasoning", &combined, true);
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            push_event(run, json!({ "kind": "upsert", "item": item.clone() }));
        }
    }
    live_cv().notify_all();
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items
        .iter_mut()
        .find(|thread| thread.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        upsert_item(thread, &item);
    }
}

fn unwrap_mcp_arguments(raw_input: Option<&Value>) -> Option<Value> {
    let raw_owned;
    let raw = match raw_input? {
        Value::String(s) => {
            raw_owned = serde_json::from_str::<Value>(s.trim()).ok()?;
            &raw_owned
        }
        other => other,
    };
    let args = raw.get("Arguments").or_else(|| raw.get("arguments"));
    match args {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s.trim())
            .ok()
            .or_else(|| Some(raw.clone())),
        Some(other) if !other.is_null() => Some(other.clone()),
        _ => Some(raw.clone()),
    }
}

fn first_non_empty_str_field(val: Option<&Value>, keys: &[&str]) -> Option<String> {
    let v = val?;
    for key in keys {
        if let Some(s) = v
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    None
}

fn register_or_finish_in_flight_dispatch(
    thread_id: &str,
    snap: &ToolCallSnapshot,
    item: &Value,
    streaming: bool,
) {
    let raw_name = item
        .get("toolName")
        .and_then(Value::as_str)
        .or(snap.tool_name.as_deref())
        .unwrap_or("");
    let raw_input = snap.raw_input.as_ref();
    let (_, mut clean_name) =
        crate::acp::strip_mcp_prefix(raw_name, raw_input.unwrap_or(item));
    if clean_name.trim().is_empty()
        || clean_name.eq_ignore_ascii_case("call_mcp_tool")
        || clean_name.eq_ignore_ascii_case("mcp_tool")
    {
        let (_, from_item) = crate::acp::strip_mcp_prefix(raw_name, item);
        if !from_item.trim().is_empty()
            && !from_item.eq_ignore_ascii_case("call_mcp_tool")
            && !from_item.eq_ignore_ascii_case("mcp_tool")
        {
            clean_name = from_item;
        } else if let Some(from_title) =
            crate::chat::normalize::normalize_acp_tool_name(&snap.title)
                .or_else(|| crate::chat::normalize::normalize_acp_tool_name(raw_name))
        {
            let (_, stripped_title) =
                crate::acp::strip_mcp_prefix(&from_title, raw_input.unwrap_or(item));
            clean_name = if stripped_title.trim().is_empty() {
                from_title
            } else {
                stripped_title
            };
        }
    }
    let lower = clean_name.trim().to_ascii_lowercase();
    let command = snap
        .command
        .as_deref()
        .or_else(|| item.get("command").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let is_dispatch_shell = command
        .as_deref()
        .is_some_and(|c| c.to_ascii_lowercase().contains("kite dispatch"));
    let is_dispatch_tool = matches!(
        lower.as_str(),
        "kite_subagent_run"
            | "kite_subagent_send"
            | "kite_subagent_wait"
            | "kite_subagent_read" | "kite_subagent_stop"
            | "kite_swarm"
            | "kite_thread"
            | "kite_memory"
            | "kite_routine"
            | "kite_teammate"
            | "kite_tasks"
            | "kite_ctx"
            | "kite_diff"
            | "kite_browser"
            | "kite_agent_items"
            | "kite_agent_suggest"
    ) || is_dispatch_shell;
    if !is_dispatch_tool {
        return;
    }
    if !streaming {
        super::state::finish_in_flight_dispatch_call(thread_id, &snap.id);
        return;
    }
    let args_owned = unwrap_mcp_arguments(raw_input);
    let args_val = args_owned.as_ref().or(raw_input);
    let first_member = args_val
        .and_then(|v| v.get("members"))
        .and_then(Value::as_array)
        .and_then(|arr| arr.first());

    let role = snap
        .subagent_meta
        .as_ref()
        .map(|m| m.role.clone())
        .filter(|r| !r.trim().is_empty() && !r.eq_ignore_ascii_case("subagent"))
        .or_else(|| first_non_empty_str_field(args_val, &["role", "Role"]))
        .or_else(|| first_non_empty_str_field(first_member, &["role", "Role"]))
        .or_else(|| first_non_empty_str_field(raw_input, &["role", "Role"]));
    let prompt = snap
        .subagent_meta
        .as_ref()
        .and_then(|m| m.prompt.clone())
        .filter(|p| !p.trim().is_empty())
        .or_else(|| {
            first_non_empty_str_field(
                args_val,
                &["task", "Task", "prompt", "Prompt", "message", "Message", "brief", "Brief"],
            )
        })
        .or_else(|| first_non_empty_str_field(first_member, &["brief", "Brief", "message", "task"]))
        .or_else(|| {
            first_non_empty_str_field(
                raw_input,
                &["task", "Task", "prompt", "Prompt", "message", "Message", "brief", "Brief"],
            )
        });
    let tasks: Vec<String> = args_val
        .and_then(|v| v.get("tasks").or_else(|| v.get("Tasks")))
        .or_else(|| raw_input.and_then(|v| v.get("tasks").or_else(|| v.get("Tasks"))))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|entry| {
                    entry.as_str().map(str::to_string).or_else(|| {
                        first_non_empty_str_field(
                            Some(entry),
                            &["task", "Task", "prompt", "Prompt", "brief", "Brief", "message"],
                        )
                    })
                })
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let swarm_action = snap
        .swarm_meta
        .as_ref()
        .map(|m| m.action.clone())
        .or_else(|| first_non_empty_str_field(args_val, &["action", "Action"]))
        .or_else(|| first_non_empty_str_field(raw_input, &["action", "Action"]));
    let swarm_member = snap
        .swarm_meta
        .as_ref()
        .and_then(|m| m.member_name.clone())
        .or_else(|| first_non_empty_str_field(args_val, &["name", "Name"]))
        .or_else(|| first_non_empty_str_field(first_member, &["name", "Name"]))
        .or_else(|| first_non_empty_str_field(raw_input, &["name", "Name"]));
    let swarm_title = snap
        .swarm_meta
        .as_ref()
        .and_then(|m| m.swarm_title.clone())
        .or_else(|| first_non_empty_str_field(args_val, &["title", "Title"]))
        .or_else(|| first_non_empty_str_field(raw_input, &["title", "Title"]));
    super::state::register_in_flight_dispatch_call(super::state::InFlightDispatchCall {
        thread_id: thread_id.to_string(),
        tool_call_id: snap.id.clone(),
        tool_name: if lower.is_empty() && is_dispatch_shell {
            "run_command".to_string()
        } else {
            lower
        },
        role,
        prompt,
        tasks,
        command,
        swarm_action,
        swarm_member,
        swarm_title,
        created_at_ms: now_ms(),
        claimed: false,
    });
}

pub fn upsert_tool_snapshot(thread_id: &str, run_id: &str, snap: &ToolCallSnapshot) {
    let snap_is_wait_timeout = crate::acp::is_wait_timeout_receipt(Some(snap.output.as_str()));
    let mut resolved_status = snap.status.clone();
    if resolved_status != "killed"
        && !snap_is_wait_timeout
        && crate::acp::response_indicates_failure(
            &resolved_status,
            None,
            None,
            Some(snap.output.as_str()),
        )
    {
        resolved_status = "failed".to_string();
    }
    let mut streaming = matches!(
        resolved_status.as_str(),
        "inProgress" | "running" | "pending" | "in_progress"
    );
    let mut item = chat_item(&snap.id, "tool", &snap.output, streaming);
    let title = if snap.title.is_empty() {
        snap.kind.clone()
    } else {
        snap.title.clone()
    };
    item["title"] = json!(title);
    item["status"] = json!(resolved_status);
    item["toolKind"] = json!(snap.kind);
    if let Some(tool_name) = snap
        .tool_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        item["toolName"] = json!(tool_name);
    }
    if let Some(path) = &snap.path {
        item["filePath"] = json!(path);
    }
    if let Some(command) = &snap.command {
        item["command"] = json!(command);
    }
    if let Some(query) = &snap.query {
        item["query"] = json!(query);
    }
    if let Some(additions) = snap.additions {
        item["addedLines"] = json!(additions);
    }
    if let Some(deletions) = snap.deletions {
        item["removedLines"] = json!(deletions);
    }
    let runtime_active = super::state::is_thread_runtime_active(thread_id);
    let mut sub_meta = snap.subagent_meta.clone();
    let mut swarm_meta = snap.swarm_meta.clone();
    let mut thread_active = false;
    {
        let items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter()
            .find(|thread| thread.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            thread_active = matches!(
                thread.get("status").and_then(Value::as_str),
                Some("running" | "waiting")
            );
            if let Some(existing) = thread
                .get("items")
                .and_then(|v| v.as_array())
                .and_then(|list| {
                    list.iter()
                        .find(|it| it.get("id").and_then(|v| v.as_str()) == Some(snap.id.as_str()))
                })
            {
            if snap.output.is_empty() {
                if let Some(text) = existing.get("text") {
                    item["text"] = text.clone();
                }
            }
            if let Some(ex_sub) = existing
                .get("subagentMeta")
                .and_then(|v| serde_json::from_value::<crate::acp::SubagentMeta>(v.clone()).ok())
            {
                sub_meta = Some(match sub_meta.take() {
                    Some(m) => crate::acp::merge_subagent_meta(Some(&ex_sub), m),
                    None => ex_sub,
                });
            }
            if let Some(ex_swarm) = existing
                .get("swarmMeta")
                .and_then(|v| serde_json::from_value::<crate::acp::SwarmMeta>(v.clone()).ok())
            {
                swarm_meta = Some(match swarm_meta.take() {
                    Some(m) => crate::acp::merge_swarm_meta(Some(&ex_swarm), m),
                    None => ex_swarm,
                });
            }
            for key in ["toolName", "toolKind", "title", "detail"] {
                let incoming_generic = item
                    .get(key)
                    .and_then(Value::as_str)
                    .is_none_or(|s| crate::chat::subagents::is_generic_tool_field(key, s));
                if incoming_generic {
                    if let Some(prev_val) = existing
                        .get(key)
                        .and_then(Value::as_str)
                        .filter(|s| !crate::chat::subagents::is_generic_tool_field(key, s))
                    {
                        item[key] = json!(prev_val);
                    }
                }
            }
            if let Some(prev_ts) = existing
                .get("createdAtUnixMs")
                .and_then(Value::as_i64)
                .filter(|&ts| ts > 0)
            {
                item["createdAtUnixMs"] = json!(prev_ts);
            }
            for key in [
                "serverName",
                "query",
                "filePath",
                "addedLines",
                "removedLines",
                "command",
            ] {
                if item.get(key).is_none() {
                    if let Some(value) = existing.get(key) {
                        item[key] = value.clone();
                    }
                }
            }
            }
        }
    }
    let parent_active = runtime_active || thread_active;
    let item_tool_name = item
        .get("toolName")
        .and_then(Value::as_str)
        .unwrap_or(&snap.title);
    let has_started_thread_receipt = item
        .get("text")
        .and_then(Value::as_str)
        .is_some_and(|t| t.contains("started thread:"));
    if let Some(ref mut meta) = sub_meta {
        if parent_active
            && (crate::chat::subagents::is_invoke_subagent_tool_name(item_tool_name)
                || has_started_thread_receipt)
            && resolved_status == "completed"
            && !crate::chat::subagents::child_transcript_ended_with_final_response(
                meta.transcript_uri.as_deref(),
            )
        {
            meta.status = "running".to_string();
            item["status"] = json!("running");
            streaming = false;
            item["streaming"] = json!(false);
        } else if snap.subagent_meta.is_none()
            && matches!(
                resolved_status.as_str(),
                "completed" | "failed" | "cancelled" | "killed"
            )
        {
            meta.status = if resolved_status == "cancelled" {
                "killed".to_string()
            } else {
                resolved_status.clone()
            };
        }
    }
    let item_text_is_wait_timeout = snap_is_wait_timeout
        || item
            .get("text")
            .and_then(Value::as_str)
            .is_some_and(|t| crate::acp::is_wait_timeout_receipt(Some(t)));
    if item_text_is_wait_timeout && sub_meta.is_some() {
        let timeout_cid = item
            .get("text")
            .and_then(Value::as_str)
            .and_then(crate::chat::subagents::extract_started_thread_id_from_text);
        if let Some(ref mut m) = sub_meta {
            if m.child_thread_id.is_none() {
                if let Some(cid) = timeout_cid {
                    m.child_thread_id = Some(cid.clone());
                    if m.subagent_id.is_empty() || m.subagent_id == snap.id {
                        m.subagent_id = cid;
                    }
                }
            }
            if m.status != "killed" && m.status != "completed" {
                m.status = "running".to_string();
            }
            if m.latest_activity
                .as_deref()
                .is_some_and(|la| crate::acp::is_wait_timeout_receipt(Some(la)))
            {
                m.latest_activity = None;
            }
        }
        if resolved_status == "failed" || resolved_status == "completed" {
            item["status"] = json!("running");
            streaming = false;
            item["streaming"] = json!(false);
        }
    } else if let Some(text) = item.get("text").and_then(|v| v.as_str()) {
        if resolved_status != "killed"
            && crate::acp::response_indicates_failure(&resolved_status, None, None, Some(text))
        {
            streaming = false;
            item["status"] = json!("failed");
            item["streaming"] = json!(false);
            if let Some(ref mut m) = sub_meta {
                m.status = "failed".to_string();
            }
        }
    }
    if let Some(ref m) = sub_meta {
        item["toolKind"] = json!("subagent");
        if let Ok(v) = serde_json::to_value(m) {
            item["subagentMeta"] = v;
        }
    }
    if let Some(ref m) = swarm_meta {
        item["toolKind"] = json!("swarm");
        if let Ok(v) = serde_json::to_value(m) {
            item["swarmMeta"] = v;
        }
    }
    register_or_finish_in_flight_dispatch(thread_id, snap, &item, streaming);
    maybe_record_autonomous_tool_item(thread_id, run_id, &mut item);
    let mut superseded_fallback_id: Option<String> = None;
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|thread| thread.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            if snap.id.starts_with("call_") && !run_id.is_empty() {
                let run_prefix = format!("t_{run_id}_");
                let live_ts = item
                    .get("createdAtUnixMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                let matched_fb_idx = thread
                    .get("items")
                    .and_then(Value::as_array)
                    .and_then(|list| {
                        list.iter()
                            .enumerate()
                            .filter(|(_, fb)| {
                                fb.get("id")
                                    .and_then(Value::as_str)
                                    .is_some_and(|id| id.starts_with(&run_prefix))
                                    && crate::chat::subagents::items_match_as_provider_tool_twin(
                                        fb, &item,
                                    )
                            })
                            .filter_map(|(idx, fb)| {
                                let fb_ts = fb
                                    .get("createdAtUnixMs")
                                    .and_then(Value::as_i64)
                                    .unwrap_or(0);
                                let dt = if fb_ts > 0 && live_ts > 0 {
                                    let diff = (fb_ts - live_ts).abs();
                                    if diff > crate::chat::subagents::TWIN_PAIR_WINDOW_MS {
                                        return None;
                                    }
                                    diff
                                } else {
                                    0
                                };
                                Some((idx, dt))
                            })
                            .min_by_key(|&(_, dt)| dt)
                            .map(|(idx, _)| idx)
                    });
                if let Some(fb_idx) = matched_fb_idx {
                    if let Some(list) = thread.get_mut("items").and_then(Value::as_array_mut) {
                        let fb_item = list.remove(fb_idx);
                        if let Some(fb_id) = fb_item
                            .get("id")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            crate::chat::subagents::fold_superseded_fallback_into_live_item(
                                &fb_item, &mut item,
                            );
                            superseded_fallback_id = Some(fb_id.to_string());
                        }
                    }
                    if let Some(ref fb_id) = superseded_fallback_id {
                        let mut repointed = std::collections::HashMap::new();
                        repointed.insert(fb_id.clone(), snap.id.clone());
                        crate::chat::subagents::repoint_subagent_run_call_ids(thread, &repointed);
                    }
                }
            }
            upsert_item(thread, &item);
            touch(thread);
        }
    }
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            if let Some(ref fb_id) = superseded_fallback_id {
                push_event(run, json!({ "kind": "remove", "itemId": fb_id }));
            }
            push_event(run, json!({ "kind": "upsert", "item": item.clone() }));
        }
    }
    live_cv().notify_all();
    // Schedule diff calculation only after thread["items"] holds the item so kite-diff-worker can patch it reliably.
    crate::chat::checkpoints::schedule_turn_tool_diff(thread_id, run_id, &item, streaming);
    if item.get("subagentMeta").is_some() {
        crate::chat::subagents::record_subagent_tool_call(thread_id, &item);
    }
    if item.get("swarmMeta").is_some() {
        crate::chat::subagents::record_swarm_tool_call(thread_id, &item);
    }
    crate::chat::subagents::sync_child_thread_to_parent(thread_id);
    if !streaming
        && (item.get("toolKind").and_then(Value::as_str) == Some("subagent")
            || item
                .get("toolName")
                .and_then(Value::as_str)
                .is_some_and(|n| {
                    let (_, clean) = crate::acp::strip_mcp_prefix(n, &Value::Null);
                    crate::chat::subagents::is_invoke_subagent_tool_name(&clean)
                        || clean.eq_ignore_ascii_case("manage_subagents")
                }))
    {
        crate::chat::subagents::reconcile_antigravity_subagents_for_thread(thread_id, Some(run_id));
    }
    if !streaming || superseded_fallback_id.is_some() {
        crate::persist::persist_async();
    }
}

#[allow(clippy::too_many_arguments)]
pub fn project_approval_with_meta(
    thread_id: &str,
    run_id: &str,
    request_id: &str,
    rpc_id_is_string: bool,
    tool_name: &str,
    title: &str,
    detail: Option<&str>,
    command: Option<&str>,
    path: Option<&str>,
    risk: Option<&str>,
    parameters: &Value,
    options: &[crate::acp::AcpApprovalOption],
) {
    let tid = clean_thread_id(thread_id);
    if let Ok(mut wire) = pending_acp_approval_wire().lock() {
        wire.insert(
            (tid.to_string(), request_id.to_string()),
            (rpc_id_is_string, options.to_vec()),
        );
    }

    let snap = load_thread_autonomy_snapshot(tid);
    let provider = snap.provider;
    let mode = snap.thread_mode;
    let thread_mode_source = snap.thread_mode_source;
    let parent_thread_mode = snap.parent_thread_mode;
    let thread_profile_id = snap.profile_id;
    let thread_routine_id = snap.routine_id;
    let routine_mode = snap.routine_mode;
    let is_autonomous_or_routine = snap.is_autonomous_or_routine;
    let raw_cwd = snap.raw_cwd;
    let workspace_id = snap.workspace_id;
    let is_isolated_worktree = snap.is_isolated_worktree;
    let thread_cwd = raw_cwd.or_else(|| {
        workspace_id
            .as_deref()
            .and_then(crate::persist::workspace_path)
    });
    let custom_agent_rules = thread_profile_id
        .as_deref()
        .map(|pid| crate::agents::load_agent_autonomy_config(pid).sensitive_path_rules)
        .unwrap_or_default();
    let sensitive_eval = crate::sensitive_guard::evaluate_sensitive_action(
        tool_name,
        path,
        command,
        parameters,
        thread_cwd.as_deref(),
        &custom_agent_rules,
    );
    let session_auto = is_thread_proposal_approved(thread_id);
    let (effective_mode, auto_approve, decision_res) = resolve_live_agent_tool_decision(
        thread_profile_id.as_deref(),
        &mode,
        thread_mode_source.as_deref(),
        parent_thread_mode.as_deref(),
        &provider,
        tool_name,
        session_auto,
        thread_routine_id.as_deref(),
        routine_mode.as_deref(),
    );
    let is_attended_full_or_approved = effective_mode == "fullAccess" || session_auto;
    let can_bypass_risky_commands = auto_approve
        && sensitive_eval.as_ref().is_some_and(|ev| {
            let is_cmd = is_command_approval_action(tool_name, command, risk, parameters, ev);
            can_bypass_risky_command_in_chat(
                &effective_mode,
                thread_routine_id.is_some(),
                is_cmd,
                ev,
            )
        });
    let risky_commands_bypassed =
        can_bypass_risky_commands && is_thread_risky_commands_approved(tid);
    let sensitive_veto = !risky_commands_bypassed
        && sensitive_eval.as_ref().is_some_and(|ev| {
            should_veto_sensitive_action_with_worktree(
                ev,
                is_autonomous_or_routine,
                thread_routine_id.is_some(),
                is_attended_full_or_approved,
                is_isolated_worktree,
            )
        });

    let gate_resolution = if sensitive_veto {
        if let Some(ref ev) = sensitive_eval {
            let touches_protected_shell = is_protected_shell_eval(ev);
            let touches_sensitive_path = ev
                .matched_modules
                .iter()
                .any(|m| m.eq_ignore_ascii_case("Sensitive Paths"));
            if ev.is_dangerous_command || touches_protected_shell || touches_sensitive_path {
                let agent_mode = thread_profile_id.as_deref().and_then(|pid| {
                    crate::persist::list_agents_snapshot()
                        .into_iter()
                        .find(|a| a.id == pid)
                        .and_then(|a| a.default_mode)
                        .map(|m| m.trim().to_string())
                        .filter(|m| !m.is_empty())
                });
                let global_mode = crate::subagent_settings::get_subagent_settings()
                    .effective_default_access_mode();
                let eff_routine = if thread_routine_id.is_some() {
                    routine_mode
                        .as_deref()
                        .and_then(normalize_routine_mode_for_autonomy)
                        .or_else(|| normalize_routine_mode_for_autonomy(&mode))
                } else {
                    None
                };
                let ctx = crate::autonomy::AutonomyContext {
                    estop_active: crate::estop::is_estop_active(),
                    provider: if provider.trim().is_empty() {
                        None
                    } else {
                        Some(provider.as_str())
                    },
                    routine_mode: eff_routine.as_deref(),
                    thread_mode: if mode.trim().is_empty() {
                        None
                    } else {
                        Some(mode.trim())
                    },
                    thread_mode_source: thread_mode_source.as_deref(),
                    parent_thread_mode: parent_thread_mode.as_deref(),
                    agent_default_mode: agent_mode.as_deref(),
                    global_default_mode: Some(global_mode),
                    ..Default::default()
                };
                crate::autonomy::resolve_effective_autonomy(
                    &ctx,
                    &crate::autonomy::AutonomyAction::CommandExecution {
                        is_dangerous: ev.is_dangerous_command,
                        touches_protected_shell,
                        touches_sensitive_path,
                        risky_commands_approved: risky_commands_bypassed,
                    },
                )
            } else {
                let is_hard_protected = ev.matched_modules.iter().any(|m| {
                    m.eq_ignore_ascii_case("Core Runtime & Security")
                        || m.eq_ignore_ascii_case("Swarm")
                });
                let layer = if is_hard_protected {
                    crate::autonomy::AutonomyDecisionLayer::HardVetoSensitivePath
                } else if thread_routine_id.is_some() {
                    crate::autonomy::AutonomyDecisionLayer::RoutinePolicy
                } else {
                    crate::autonomy::AutonomyDecisionLayer::HardVetoSensitivePath
                };
                let mut res = decision_res.clone();
                res.outcome = crate::autonomy::AutonomyOutcome::Ask;
                res.deciding_layer = layer;
                res.deciding_label = layer.display_label().to_string();
                res.reason = ev.reason.clone();
                res
            }
        } else {
            decision_res.clone()
        }
    } else {
        decision_res.clone()
    };

    let prov_opt = if provider.trim().is_empty() {
        None
    } else {
        Some(provider.as_str())
    };
    crate::autonomy::record_autonomy_gate_event(&gate_resolution, prov_opt);

    if !sensitive_veto && auto_approve {
        if is_mutating_tool_action_in_cwd(tool_name, None, command, thread_cwd.as_deref()) {
            let _ = record_d1_autonomous_action_if_full_access(
                tid,
                run_id,
                None,
                tool_name,
                Some(title),
                path,
                command,
                &effective_mode,
                &gate_resolution,
            );
        }
        let decision = automatic_approval_decision().as_str();
        let _ = session_manager()
            .lock()
            .unwrap()
            .respond_approval(thread_id, request_id, automatic_approval_decision());
        write_approval_to_run(thread_id, request_id, decision);
        return;
    }

    let resolved_detail = detail
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| command.map(str::trim).filter(|s| !s.is_empty()))
        .or_else(|| path.map(str::trim).filter(|s| !s.is_empty()))
        .unwrap_or(title);
    let mut approval_val = json!({
        "id": request_id,
        "toolName": tool_name,
        "title": title,
        "detail": resolved_detail,
        "risk": risk.unwrap_or("tool"),
        "command": command,
        "path": path,
        "parameters": parameters,
        "supportsAlwaysAllow": false,
        "status": "pending"
    });
    attach_autonomy_decision_meta(&mut approval_val, &gate_resolution);
    if let Some(ref ev) = sensitive_eval {
        if sensitive_veto || is_autonomous_or_routine {
            approval_val["sensitiveGate"] = json!({
                "matchedModules": ev.matched_modules,
                "matchedPaths": ev.matched_paths,
                "reason": ev.reason,
                "severity": ev.severity,
                "allowRiskyCommandsForSession": can_bypass_risky_commands,
            });
        }
    }
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            push_event(run, json!({ "kind": "approvalOpened", "approval": approval_val.clone() }));
            push_event(run, json!({ "kind": "status", "status": "waiting" }));
        }
    }
    live_cv().notify_all();

    let thread_profile_id = {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|thread| {
                thread
                    .get("id")
                    .and_then(Value::as_str)
                    .map(clean_thread_id)
                    == Some(tid)
            })
        {
            thread["pendingApproval"] = approval_val;
            thread["status"] = json!("waiting");
            touch(thread);
            thread
                .get("profileId")
                .and_then(|v| v.as_str())
                .map(str::to_string)
        } else {
            None
        }
    };
    crate::background_tasks::on_thread_state_changed(tid);

    let meta = crate::notifications::resolve_notification_context(
        Some(tid),
        thread_profile_id.as_deref(),
        thread_routine_id.as_deref(),
    );
    {
        let source = if thread_profile_id.is_some() {
            "agentChat"
        } else {
            "codeThread"
        };
        let module = if thread_profile_id.is_some() {
            "agent"
        } else {
            "chat"
        };
        let notice = json!({
            "id": request_id,
            "runId": run_id,
            "target": { "source": source, "id": tid },
            "profileId": thread_profile_id,
            "routineId": thread_routine_id.clone(),
            "actorName": meta.actor_name,
            "threadTitle": meta.thread_title,
            "workspaceId": meta.workspace_id,
            "module": module,
            "kind": { "kind": "needsInput", "requestKind": "toolApproval" },
            "resolution": Value::Null,
            "createdAtUnixMs": now_ms(),
            "isRead": false,
            "isWaitingForInput": true
        });
        let mut notifs = notifications().lock().unwrap();
        if let Some(pos) = notifs
            .iter()
            .position(|n| n.get("id").and_then(|v| v.as_str()) == Some(request_id))
        {
            notifs[pos] = notice;
        } else {
            notifs.insert(0, notice);
            if notifs.len() > 100 {
                notifs.truncate(100);
            }
        }
    }
    persist_async();
    crate::notifications::emit_notifications_updated();
    crate::chat::subagents::sync_child_thread_to_parent(thread_id);

    if !cfg!(test) {
        if let (Some(pid), Some(ev)) = (thread_profile_id.as_deref(), sensitive_eval.as_ref()) {
            let target_summary = if ev.matched_paths.is_empty() {
                resolved_detail.to_string()
            } else {
                ev.matched_paths.join(", ")
            };
            let gate_meta = crate::agent_items::ApprovalGateDecisionMeta::from_resolution(&gate_resolution);
            let _ = crate::agent_items::upsert_sensitive_approval_work_item_with_gate_meta(
                crate::agent_items::SensitiveApprovalWorkItemRequest {
                    agent_id: pid.to_string(),
                    gate_kind: "live_tool_approval".to_string(),
                    title: format!("Approval required: {}", ev.matched_modules.join(", ")),
                    description: Some(ev.reason.clone()),
                    question: Some(format!("Allow {tool_name} on {target_summary}?")),
                    linked_thread_id: Some(tid.to_string()),
                    approval_request_id: Some(request_id.to_string()),
                    linked_routine_id: thread_routine_id,
                    sensitive_modules: ev.matched_modules.clone(),
                    target_paths: ev.matched_paths.clone(),
                    command_preview: command.map(str::to_string),
                    diff_stat: None,
                    worktree_branch: None,
                    worktree_path: None,
                },
                can_bypass_risky_commands,
                Some(&gate_meta),
            );
        }
    }
}

pub fn project_approval(thread_id: &str, run_id: &str, request_id: &str, tool_name: &str, title: &str) {
    project_approval_with_meta(
        thread_id,
        run_id,
        request_id,
        true,
        tool_name,
        title,
        None,
        None,
        None,
        None,
        &Value::Null,
        &[],
    );
}

pub fn project_plan(thread_id: &str, run_id: &str, title: &str, status: &str, body: &str) {
    let plan_item_id = format!("plan_{run_id}");
    let streaming = status == "running" || status == "pending";
    let mut plan_item = chat_item(&plan_item_id, "tool", body, streaming);
    plan_item["title"] = json!(format!("Plan · {title}"));
    plan_item["status"] = json!(status);
    plan_item["toolKind"] = json!("planUpdate");
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            push_event(run, json!({ "kind": "upsert", "item": plan_item.clone() }));
        }
    }
    live_cv().notify_all();
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items
        .iter_mut()
        .find(|thread| thread.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        upsert_item(thread, &plan_item);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn host_approval_broker_handles_always_allow_timeout_and_cancellation() {
        let aid = format!("ag-pipe-{}", Uuid::new_v4());
        let tid = format!("th-pipe-{}", Uuid::new_v4());
        let rid = format!("run-pipe-{}", Uuid::new_v4());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "status": "running",
                "profileId": aid,
                "items": [],
                "pendingApproval": Value::Null,
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                super::super::state::TurnRun {
                    revision: "rev".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: "a1".into(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        // 1. Timeout returns Deny and clears pendingApproval
        let timed_out = request_host_tool_approval(
            &tid,
            Some(&aid),
            "kite_tasks",
            "tasks",
            "Allow kite_tasks?",
            "create task",
            "medium",
            "Write task",
            Duration::from_millis(25),
        )
        .unwrap();
        assert_eq!(timed_out, ApprovalDecision::Deny);
        {
            let list = threads().lock().unwrap();
            let t = list
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                .unwrap();
            assert!(t["pendingApproval"].is_null());
            assert_eq!(t["status"], "running");
        }

        // 2. AlwaysAllow updates SQLite policy to "allow" and does NOT send ACP frame
        let tid_clone = tid.clone();
        let responder = std::thread::spawn(move || {
            for _ in 0..80 {
                let req_id = {
                    let list = threads().lock().unwrap();
                    list.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_clone.as_str()))
                        .and_then(|t| t.pointer("/pendingApproval/id").and_then(Value::as_str))
                        .map(str::to_string)
                };
                if let Some(id) = req_id {
                    assert!(id.starts_with("host-req-"));
                    write_approval_to_run(&tid_clone, &id, "alwaysAllow");
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });

        let decision = request_host_tool_approval(
            &tid,
            Some(&aid),
            "kite_diff",
            "diff",
            "Allow kite_diff?",
            "inspect diff",
            "low",
            "Read diff",
            Duration::from_secs(2),
        )
        .unwrap();
        responder.join().unwrap();
        assert_eq!(decision, ApprovalDecision::AlwaysAllow);
        let cfg = crate::agents::load_agent_autonomy_config(&aid);
        assert_eq!(
            cfg.tool_policies.get("diff").map(String::as_str),
            Some("allow")
        );

        // 3. Cancellation unblocks pending waiter with DenyAndStop
        let tid_cancel = tid.clone();
        let canceller = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            cancel_host_approvals_for_thread(&tid_cancel);
        });
        let cancelled = request_host_tool_approval(
            &tid,
            Some(&aid),
            "kite_tasks",
            "tasks",
            "Allow kite_tasks?",
            "update task",
            "medium",
            "Write task",
            Duration::from_secs(2),
        )
        .unwrap();
        canceller.join().unwrap();
        assert_eq!(cancelled, ApprovalDecision::DenyAndStop);

        {
            let mut live = live_turns().lock().unwrap();
            live.runs.remove(&rid);
            live.by_thread.remove(&tid);
        }
        threads()
            .lock()
            .unwrap()
            .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn delta_flush_scheduler_flushes_on_single_worker_thread_and_keeps_earliest_deadline() {
        use std::collections::HashSet;
        use std::thread::ThreadId;

        struct TestScheduler {
            shared: Arc<(Mutex<DeltaScheduleState>, Condvar)>,
            worker: Option<std::thread::JoinHandle<()>>,
        }
        impl Drop for TestScheduler {
            fn drop(&mut self) {
                let (lock, cvar) = &*self.shared;
                if let Ok(mut state) = lock.lock() {
                    state.stopped = true;
                    cvar.notify_all();
                }
                if let Some(handle) = self.worker.take() {
                    let _ = handle.join();
                }
            }
        }

        let shared = Arc::new((Mutex::new(DeltaScheduleState::default()), Condvar::new()));
        let flushed: Arc<Mutex<Vec<(String, String, String, ThreadId, Option<String>)>>> =
            Arc::new(Mutex::new(Vec::new()));
        let worker_shared = Arc::clone(&shared);
        let worker_flushed = Arc::clone(&flushed);
        let worker = std::thread::Builder::new()
            .name("kite-delta-flush-test".to_string())
            .spawn(move || {
                DeltaFlushScheduler::run_loop(worker_shared, move |tid, rid, aid| {
                    let current = std::thread::current();
                    worker_flushed.lock().unwrap().push((
                        tid.to_string(),
                        rid.to_string(),
                        aid.to_string(),
                        current.id(),
                        current.name().map(str::to_string),
                    ));
                });
            })
            .unwrap();
        let _guard = TestScheduler {
            shared: Arc::clone(&shared),
            worker: Some(worker),
        };

        let now = Instant::now();
        let d_early = now + Duration::from_millis(25);
        let d_later = now + Duration::from_millis(400);
        // Repeatedly scheduling the same run_id must keep the earliest deadline (d_early), not push out to d_later.
        DeltaFlushScheduler::schedule_in(&shared, "t-1", "r-1", "a-1", d_early);
        DeltaFlushScheduler::schedule_in(&shared, "t-1", "r-1", "a-1", d_later);
        // Schedule a second run and a third that gets cleared before due.
        DeltaFlushScheduler::schedule_in(&shared, "t-2", "r-2", "a-2", now + Duration::from_millis(35));
        DeltaFlushScheduler::schedule_in(&shared, "t-3", "r-3", "a-3", now + Duration::from_millis(20));
        DeltaFlushScheduler::clear_in(&shared, "r-3");

        let wait_deadline = Instant::now() + Duration::from_millis(250);
        loop {
            if flushed.lock().unwrap().len() >= 2 || Instant::now() >= wait_deadline {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        let calls = flushed.lock().unwrap();
        assert_eq!(calls.len(), 2, "r-1 and r-2 must flush without waiting 400ms; r-3 cleared");
        let thread_ids: HashSet<ThreadId> = calls.iter().map(|c| c.3).collect();
        assert_eq!(thread_ids.len(), 1, "all delta flushes must run on one thread");
        assert_eq!(calls[0].4.as_deref(), Some("kite-delta-flush-test"));
        let run_ids: HashSet<&str> = calls.iter().map(|c| c.1.as_str()).collect();
        assert!(run_ids.contains("r-1"));
        assert!(run_ids.contains("r-2"));
        assert!(!run_ids.contains("r-3"));
    }

    #[test]
    fn singleton_delta_flush_scheduler_flushes_held_delta_to_live_run() {
        let tid = format!("th-delta-sched-{}", Uuid::new_v4());
        let rid = format!("run-delta-sched-{}", Uuid::new_v4());
        let aid = "asst-delta-1";

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "status": "running",
                "items": [],
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                super::super::state::TurnRun {
                    revision: "rev".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: aid.into(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        // First delta flushes immediately; second delta within DELTA_WINDOW is held and scheduled on singleton thread.
        let frame1 = json!({
            "params": {
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "text": "hello " }
                }
            }
        });
        let frame2 = json!({
            "params": {
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": { "text": "world" }
                }
            }
        });
        assert!(apply_known_turn_pipeline(&tid, &rid, aid, &frame1));
        assert!(apply_known_turn_pipeline(&tid, &rid, aid, &frame2));

        let wait_deadline = Instant::now() + Duration::from_secs(1);
        loop {
            let text = live_turns()
                .lock()
                .unwrap()
                .runs
                .get(&rid)
                .map(|r| r.assistant_text.clone())
                .unwrap_or_default();
            if text == "hello world" || Instant::now() >= wait_deadline {
                assert_eq!(text, "hello world");
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }

        clear_pending_delta_flush(&rid);
        pipeline_runs().lock().unwrap().remove(&rid);
        {
            let mut live = live_turns().lock().unwrap();
            live.runs.remove(&rid);
            live.by_thread.remove(&tid);
        }
        threads()
            .lock()
            .unwrap()
            .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn live_agent_tool_auto_approve_respects_full_access_proposal_grant_read_only_and_deny() {
        let created = crate::agents::create_agent(Some(json!({
            "name": "Macro Approval Agent",
            "engine": "antigravity",
            "brief": "Tests live permission resolution",
            "defaultMode": "fullAccess"
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        // 1. Live fullAccess agent auto-approves routine shell/teammate even if thread mode is stale "supervised"
        let (eff_mode, auto_shell) = resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "supervised",
            "antigravity",
            "bash",
            false,
            None,
        );
        assert_eq!(eff_mode, "fullAccess");
        assert!(auto_shell);

        let (_, auto_teammate) = resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "supervised",
            "antigravity",
            "kite_teammate",
            false,
            None,
        );
        assert!(auto_teammate);

        // 2. Explicit "deny" in tool_policies overrides fullAccess and thread_proposal_approved
        let mut cfg = crate::agents::load_agent_autonomy_config(&aid);
        cfg.tool_policies.insert("shell".into(), "deny".into());
        crate::agents::save_agent_autonomy_config(&aid, &cfg).unwrap();
        let (_, denied_shell) = resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "fullAccess",
            "antigravity",
            "bash",
            true,
            None,
        );
        assert!(!denied_shell, "explicit deny must never auto-approve");

        // 3. Safe read-only tools auto-approve even in supervised mode without proposal grant
        let (_, auto_read) = resolve_live_agent_tool_auto_approve(
            None,
            "supervised",
            "antigravity",
            "kite_ctx",
            false,
            None,
        );
        assert!(auto_read);

        // 4. Thread-scoped proposal approval grant auto-approves routine writes
        let tid = format!("th-grant-{}", Uuid::new_v4());
        assert!(!is_thread_proposal_approved(&tid));
        grant_thread_proposal_approval(&format!("thread:{tid}"));
        assert!(is_thread_proposal_approved(&tid));
        let (_, auto_write_after_grant) = resolve_live_agent_tool_auto_approve(
            None,
            "supervised",
            "antigravity",
            "write_file",
            is_thread_proposal_approved(&tid),
            None,
        );
        assert!(auto_write_after_grant);
        clear_session_auto_approved(&tid);

        // 5. Sensitive veto ALWAYS enforces Protected Shell, Sensitive Paths, and dangerous commands,
        // while allowing fullAccess / proposal-approved threads (including fullAccess routines)
        // outside those hard-protected zones.
        let routine_edit_eval = crate::sensitive_guard::SensitiveEvaluation {
            severity: "medium".to_string(),
            matched_modules: vec!["Chat".to_string()],
            matched_paths: vec!["src/components/Foo.tsx".to_string()],
            matches: vec![],
            reason: "feature edit".to_string(),
            is_built_in_locked: true,
            is_dangerous_command: false,
        };
        assert!(!should_veto_sensitive_action(
            &routine_edit_eval,
            true,
            false,
            true
        ));
        assert!(!should_veto_sensitive_action(
            &routine_edit_eval,
            true,
            true,
            true
        ));
        assert!(should_veto_sensitive_action(
            &routine_edit_eval,
            true,
            true,
            false
        ));

        let sensitive_paths_eval = crate::sensitive_guard::SensitiveEvaluation {
            severity: "high".to_string(),
            matched_modules: vec!["Sensitive Paths".to_string()],
            matched_paths: vec![".env.local".to_string()],
            matches: vec![],
            reason: "sensitive paths".to_string(),
            is_built_in_locked: true,
            is_dangerous_command: false,
        };
        assert!(should_veto_sensitive_action(
            &sensitive_paths_eval,
            true,
            true,
            true
        ));

        let protected_shell_eval = crate::sensitive_guard::SensitiveEvaluation {
            severity: "high".to_string(),
            matched_modules: vec!["Protected Shell".to_string()],
            matched_paths: vec!["src/components/TitleBar.tsx".to_string()],
            matches: vec![],
            reason: "protected shell".to_string(),
            is_built_in_locked: true,
            is_dangerous_command: false,
        };
        assert!(should_veto_sensitive_action(
            &protected_shell_eval,
            true,
            false,
            true
        ));

        let dangerous_cmd_eval = crate::sensitive_guard::SensitiveEvaluation {
            severity: "high".to_string(),
            matched_modules: vec!["Dangerous Command".to_string()],
            matched_paths: vec![],
            matches: vec![],
            reason: "git push".to_string(),
            is_built_in_locked: true,
            is_dangerous_command: true,
        };
        assert!(should_veto_sensitive_action(
            &dangerous_cmd_eval,
            true,
            false,
            true
        ));

        // Worktree trust: isolated worktrees allow Swarm, Chat, and Core Runtime & Security
        // edits without mid-turn stalls, while still strictly vetoing hard safety invariants.
        for module in ["Swarm", "Chat", "Core Runtime & Security"] {
            let worktree_ok_eval = crate::sensitive_guard::SensitiveEvaluation {
                severity: "medium".to_string(),
                matched_modules: vec![module.to_string()],
                matched_paths: vec!["src-tauri/src/dispatch/mcp.rs".to_string()],
                matches: vec![],
                reason: "isolated worktree edit".to_string(),
                is_built_in_locked: true,
                is_dangerous_command: false,
            };
            assert!(
                !should_veto_sensitive_action_with_worktree(
                    &worktree_ok_eval,
                    true,
                    true,
                    false,
                    true
                ),
                "isolated worktree should allow {module}"
            );
        }

        let kite_internal_eval = crate::sensitive_guard::SensitiveEvaluation {
            severity: "high".to_string(),
            matched_modules: vec!["Sensitive Paths".to_string()],
            matched_paths: vec![".kite/tasks/secret.md".to_string()],
            matches: vec![],
            reason: "sensitive paths".to_string(),
            is_built_in_locked: true,
            is_dangerous_command: false,
        };
        assert!(should_veto_sensitive_action_with_worktree(
            &sensitive_paths_eval,
            true,
            true,
            true,
            true
        ));
        assert!(should_veto_sensitive_action_with_worktree(
            &kite_internal_eval,
            true,
            true,
            true,
            true
        ));
        assert!(should_veto_sensitive_action_with_worktree(
            &protected_shell_eval,
            true,
            false,
            true,
            true
        ));
        assert!(should_veto_sensitive_action_with_worktree(
            &dangerous_cmd_eval,
            true,
            false,
            true,
            true
        ));

        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn stale_inherited_thread_follows_live_agent_full_access_while_user_explicit_wins() {
        let created = crate::agents::create_agent(Some(json!({
            "name": "Live FullAccess Agent",
            "engine": "antigravity",
            "brief": "Checks Finding 2 live override",
            "defaultMode": "fullAccess"
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        // Stale inherited acceptEdits thread (explicit "inherited" or missing modeSource) follows live fullAccess
        for source in [None, Some("inherited")] {
            let (eff, auto, res) = resolve_live_agent_tool_decision(
                Some(&aid),
                "acceptEdits",
                source,
                None,
                "antigravity",
                "bash",
                false,
                None,
                None,
            );
            assert_eq!(eff, "fullAccess");
            assert!(auto);
            assert_eq!(res.outcome, crate::autonomy::AutonomyOutcome::Allow);
        }

        // User-selected readOnly thread mode is strictly respected
        let (eff_user, auto_user, res_user) = resolve_live_agent_tool_decision(
            Some(&aid),
            "readOnly",
            Some("user"),
            None,
            "antigravity",
            "write_file",
            false,
            None,
            None,
        );
        assert_eq!(eff_user, "readOnly");
        assert!(!auto_user);
        assert_eq!(
            res_user.deciding_layer,
            crate::autonomy::AutonomyDecisionLayer::ThreadExplicitMode
        );

        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn project_approval_emits_why_metadata_for_fx_clamp_and_hard_veto_regressions() {
        crate::autonomy::reset_autonomy_gate_diagnostics_for_test();
        let suffix = Uuid::new_v4().simple().to_string();
        let created = crate::agents::create_agent(Some(json!({
            "name": format!("FX Clamp Agent {suffix}"),
            "engine": "antigravity",
            "brief": "Checks Finding 5 + hard vetoes",
            "defaultMode": "fullAccess"
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        // 1. Provider clamp (fx) populates providerClampNotice + decidingLayer == "provider_clamp"
        let fx_tid = format!("th-fx-{suffix}");
        let fx_rid = format!("run-fx-{suffix}");
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": fx_tid,
                "provider": "fx",
                "mode": "fullAccess",
                "modeSource": "inherited",
                "profileId": aid,
                "status": "running",
                "items": [],
                "pendingApproval": Value::Null,
            }));
        }
        clear_acp_approval_wire(&fx_tid);
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(fx_tid.clone(), fx_rid.clone());
            live.runs.insert(
                fx_rid.clone(),
                super::super::state::TurnRun {
                    revision: "rev".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: aid.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        project_approval_with_meta(
            &fx_tid,
            &fx_rid,
            "req-fx-1",
            true,
            "bash",
            "Run ls",
            Some("ls"),
            Some("ls"),
            None,
            Some("command"),
            &json!({ "command": "ls" }),
            &[],
        );

        {
            let list = threads().lock().unwrap();
            let t = list.iter().find(|t| t["id"] == fx_tid).unwrap();
            assert_eq!(t["pendingApproval"]["decidingLayer"], json!("provider_clamp"));
            assert_eq!(t["pendingApproval"]["decidingLabel"], json!("provider clamp"));
            assert!(t["pendingApproval"]["decisionReason"]
                .as_str()
                .unwrap()
                .contains("fx"));
            assert!(t["pendingApproval"]["providerClampNotice"]
                .as_str()
                .unwrap()
                .contains("clamped"));
        }

        // 2. Hard vetoes (TitleBar.tsx, .env*, dangerous command) still require approval under fullAccess
        let full_tid = format!("th-veto-{suffix}");
        let full_rid = format!("run-veto-{suffix}");
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": full_tid,
                "provider": "antigravity",
                "mode": "fullAccess",
                "modeSource": "user",
                "profileId": aid,
                "status": "running",
                "items": [],
                "pendingApproval": Value::Null,
            }));
        }
        clear_acp_approval_wire(&fx_tid);
        clear_acp_approval_wire(&full_tid);
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(full_tid.clone(), full_rid.clone());
            live.runs.insert(
                full_rid.clone(),
                super::super::state::TurnRun {
                    revision: "rev".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: aid.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        for (req_id, tool, cmd, path, expected_layer) in [
            (
                "req-veto-shell",
                "write_file",
                None,
                Some("src/components/TitleBar.tsx"),
                "hard_veto_protected_shell",
            ),
            (
                "req-veto-env",
                "bash",
                Some("cat .env.local"),
                None,
                "hard_veto_sensitive_path",
            ),
            (
                "req-veto-danger",
                "bash",
                Some("git push --force"),
                None,
                "hard_veto_dangerous_command",
            ),
        ] {
            project_approval_with_meta(
                &full_tid,
                &full_rid,
                req_id,
                true,
                tool,
                "Protected action",
                cmd.or(path),
                cmd,
                path,
                None,
                &json!({}),
                &[],
            );
            let list = threads().lock().unwrap();
            let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
            assert_eq!(t["status"], json!("waiting"), "expected waiting for {req_id}");
            assert_eq!(t["pendingApproval"]["id"], json!(req_id));
            assert_eq!(
                t["pendingApproval"]["decidingLayer"],
                json!(expected_layer),
                "wrong decidingLayer for {req_id}"
            );
        }

        let diag = crate::autonomy::snapshot_autonomy_gate_diagnostics();
        assert!(diag.asks_by_layer.get("provider_clamp").copied().unwrap_or(0) >= 1);
        assert!(diag.provider_clamps_by_provider.get("fx").copied().unwrap_or(0) >= 1);

        clear_acp_approval_wire(&fx_tid);
        clear_acp_approval_wire(&full_tid);
        {
            let mut live = live_turns().lock().unwrap();
            live.runs.remove(&fx_rid);
            live.runs.remove(&full_rid);
            live.by_thread.remove(&fx_tid);
            live.by_thread.remove(&full_tid);
        }
        threads()
            .lock()
            .unwrap()
            .retain(|t| t["id"] != fx_tid && t["id"] != full_tid);
        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }
}
