use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::*;
use crate::acp::{
    build_acp_tool_call, extract_mentions, merge_subagent_meta, merge_swarm_meta, AcpStreamEvent,
    SubagentMeta, SwarmMeta,
};
use crate::chat::models::default_mode;
use crate::chat::runtime::{live_cv, live_turns, push_event};
use crate::chat::threads::{blank_thread, chat_item, touch, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::{persist, threads, workspace_path};

pub(super) fn emit_raw_event(channel: super::event_scheduler::EventChannel, payload: Value) {
    let event_name = match channel {
        super::event_scheduler::EventChannel::Subagent => "chat-subagent-event",
        super::event_scheduler::EventChannel::Swarm => "chat-swarm-event",
    };
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(event_name, payload);
    } else {
        crate::core_daemon::broadcast_daemon_ui_event(event_name, payload);
    }
}

pub fn emit_subagent_event(mut payload: Value) {
    slim_run_update_payload(&mut payload);
    super::event_scheduler::enqueue_event(super::event_scheduler::EventChannel::Subagent, payload);
}

pub fn emit_swarm_event(thread_id: &str, state: &SwarmState) {
    let payload = json!({
        "kind": "swarmStateUpdated",
        "threadId": thread_id,
        "swarmState": state,
    });
    super::event_scheduler::enqueue_event(super::event_scheduler::EventChannel::Swarm, payload);
}


/// Run updates only carry run metadata for runs whose step transcript lives in a child
/// thread or transcript file; the renderer hydrates steps from `subagentStepsUpdated`
/// deltas or `get_thread_subagent_detail`.
fn slim_run_update_payload(payload: &mut Value) {
    if payload.get("kind").and_then(Value::as_str) != Some("subagentRunUpdated") {
        return;
    }
    if let Some(run) = payload.get_mut("run") {
        strip_external_run_items(run);
    }
}

type StepFingerprints = std::collections::HashMap<String, std::collections::HashMap<String, u64>>;

#[cfg(test)]
pub(super) fn emit_slim_for_test(payload: &mut Value) {
    slim_run_update_payload(payload);
}

const STEP_FINGERPRINT_MAX_RUNS: usize = 128;

fn step_fingerprints() -> &'static Mutex<StepFingerprints> {
    static CELL: OnceLock<Mutex<StepFingerprints>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(StepFingerprints::new()))
}

/// Returns only the step items that are new or changed since the previous emission for
/// this run, so each progress event stops re-serializing the whole accumulated transcript.
/// Settled runs drop their fingerprints so the cache stays bounded.
pub(super) fn delta_step_items(
    thread_id: &str,
    subagent_id: &str,
    items: &[Value],
    settled: bool,
) -> Vec<Value> {
    let key = format!("{thread_id}:{subagent_id}");
    let mut cache = step_fingerprints().lock().unwrap();
    if cache.len() >= STEP_FINGERPRINT_MAX_RUNS && !cache.contains_key(&key) {
        cache.clear();
    }
    let seen = cache.entry(key.clone()).or_default();
    let mut delta = Vec::new();
    for (idx, item) in items.iter().enumerate() {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("#{idx}"));
        let fingerprint = super::event_scheduler::json_value_fingerprint(item);
        if seen.get(&id) != Some(&fingerprint) {
            seen.insert(id, fingerprint);
            delta.push(item.clone());
        }
    }
    if settled {
        cache.remove(&key);
    }
    delta
}

pub(super) fn build_subagent_steps_payload(
    thread_id: &str,
    subagent_id: &str,
    run: &Value,
    delta: Vec<Value>,
) -> Value {
    let mut payload = json!({
        "kind": "subagentStepsUpdated",
        "threadId": thread_id,
        "subagentId": subagent_id,
        "childThreadId": run.get("childThreadId").cloned().unwrap_or(Value::Null),
        "items": delta,
        "itemsDelta": true,
        "stepCount": run.get("stepCount").cloned().unwrap_or_else(|| json!(0)),
        "latestActivity": run.get("latestActivity").cloned().unwrap_or(Value::Null),
        "status": run.get("status").cloned().unwrap_or_else(|| json!("running")),
        "model": run.get("model").cloned().unwrap_or(Value::Null),
        "provider": run.get("provider").cloned().unwrap_or(Value::Null),
    });
    if let Some(obj) = payload.as_object_mut() {
        if let Some(recent) = run
            .get("recentSteps")
            .filter(|v| v.as_array().is_some_and(|a| !a.is_empty()))
        {
            obj.insert("recentSteps".to_string(), recent.clone());
        }
        if let Some(changed) = run
            .get("changedFilesSummary")
            .filter(|v| !v.is_null())
        {
            obj.insert("changedFilesSummary".to_string(), changed.clone());
        }
        if let Some(usage) = run.get("usage").filter(|v| !v.is_null()) {
            obj.insert("usage".to_string(), usage.clone());
        }
        if let Some(branch) = run
            .get("branchName")
            .filter(|v| v.as_str().is_some_and(|s| !s.trim().is_empty()))
        {
            obj.insert("branchName".to_string(), branch.clone());
        }
    }
    payload
}

pub(super) fn emit_subagent_steps_event(thread_id: &str, subagent_id: &str, run: &Value) {
    let settled = matches!(
        run.get("status").and_then(Value::as_str),
        Some("completed" | "failed" | "killed")
    );
    let all_items: &[Value] = run
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let delta = delta_step_items(thread_id, subagent_id, all_items, settled);
    let payload = build_subagent_steps_payload(thread_id, subagent_id, run, delta);
    emit_subagent_event(payload);
}

pub(super) fn emit_subagent_runs_removed(thread_id: &str, removed: Vec<(String, String)>) {
    for (sid, ptc) in removed {
        emit_subagent_event(json!({
            "kind": "subagentRunRemoved",
            "threadId": thread_id,
            "subagentId": (!sid.is_empty()).then_some(sid),
            "parentToolCallId": (!ptc.is_empty()).then_some(ptc),
        }));
    }
}

pub fn is_generic_tool_field(key: &str, val: &str) -> bool {
    let trimmed = val.trim();
    if trimmed.is_empty()
        || trimmed.eq_ignore_ascii_case("tool")
        || trimmed.eq_ignore_ascii_case("dynamictoolcall")
    {
        return true;
    }
    match key {
        "toolKind" => matches!(trimmed, "dynamicToolCall" | "unknown" | "other"),
        "title" => trimmed.eq_ignore_ascii_case("dynamic tool call"),
        _ => false,
    }
}

pub(super) fn upsert_nested_item(list: &mut Vec<Value>, item: &Value) {
    let mut normalized = item.clone();
    let append_delta = normalized
        .as_object_mut()
        .and_then(|obj| obj.remove("_appendDelta"))
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let kind = normalized
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    if kind == "tool" || kind == "command" {
        for prev in list.iter_mut() {
            if matches!(
                prev.get("kind").and_then(Value::as_str),
                Some("assistant" | "reasoning")
            ) && prev.get("streaming").and_then(Value::as_bool) == Some(true)
            {
                prev["streaming"] = json!(false);
            }
        }
    }

    let has_intervening_tool = |from_idx: usize| -> bool {
        list.get(from_idx + 1..)
            .unwrap_or(&[])
            .iter()
            .any(|later| {
                matches!(
                    later.get("kind").and_then(Value::as_str),
                    Some("tool" | "command")
                )
            })
    };

    if append_delta && matches!(kind.as_str(), "assistant" | "reasoning") {
        let delta = normalized.get("text").and_then(Value::as_str).unwrap_or("");
        if delta.is_empty() {
            return;
        }
        let target_id = normalized
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("");
        let seg_prefix = format!("{target_id}#seg");
        let is_unkeyed_stream = target_id.ends_with("_stream_msg")
            || target_id.ends_with("_stream_thought");
        let existing_pos = if !is_unkeyed_stream && !target_id.is_empty() {
            list.iter().rposition(|ex| {
                let ex_id = ex.get("id").and_then(Value::as_str).unwrap_or("");
                (ex_id == target_id || ex_id.starts_with(&seg_prefix))
                    && ex.get("kind").and_then(Value::as_str) == Some(kind.as_str())
                    && ex.get("streaming").and_then(Value::as_bool) == Some(true)
            })
            .filter(|&pos| !has_intervening_tool(pos))
        } else {
            list.last()
                .filter(|ex| {
                    ex.get("kind").and_then(Value::as_str) == Some(kind.as_str())
                        && ex.get("streaming").and_then(Value::as_bool) == Some(true)
                })
                .map(|_| list.len() - 1)
        };
        if let Some(pos) = existing_pos {
            let slot = &mut list[pos];
            let existing_text = slot.get("text").and_then(Value::as_str).unwrap_or("");
            slot["text"] = json!(format!("{existing_text}{delta}"));
            if let Some(streaming) = normalized.get("streaming").and_then(Value::as_bool) {
                slot["streaming"] = json!(streaming);
            }
            return;
        }
        if is_unkeyed_stream
            || (!target_id.is_empty()
                && list.iter().any(|ex| {
                    let ex_id = ex.get("id").and_then(Value::as_str).unwrap_or("");
                    ex_id == target_id || ex_id.starts_with(&seg_prefix)
                }))
        {
            normalized["id"] = json!(format!("{target_id}#seg{}", list.len()));
        }
        list.push(normalized);
        return;
    }

    let id = normalized
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let seg_prefix = format!("{id}#seg");
    if let Some(pos) = list.iter().rposition(|ex| {
        if id.is_empty() {
            return false;
        }
        let ex_id = ex.get("id").and_then(Value::as_str).unwrap_or("");
        ex_id == id || ex_id.starts_with(&seg_prefix)
    }) {
        if matches!(kind.as_str(), "assistant" | "reasoning") && has_intervening_tool(pos) {
            normalized["id"] = json!(format!("{id}#seg{}", list.len()));
            list.push(normalized);
            return;
        }
        let slot = &mut list[pos];
        if let (Some(ex_obj), Some(new_obj)) = (slot.as_object_mut(), normalized.as_object()) {
            for (k, v) in new_obj {
                if v.is_null() {
                    continue;
                }
                if let Some(new_str) = v.as_str() {
                    if is_generic_tool_field(k, new_str)
                        && ex_obj
                            .get(k)
                            .and_then(Value::as_str)
                            .is_some_and(|old| !is_generic_tool_field(k, old))
                    {
                        continue;
                    }
                }
                if k == "subagentMeta" {
                    if let (Some(old_sub), Some(new_sub)) = (
                        ex_obj
                            .get("subagentMeta")
                            .and_then(|val| serde_json::from_value::<SubagentMeta>(val.clone()).ok()),
                        serde_json::from_value::<SubagentMeta>(v.clone()).ok(),
                    ) {
                        if let Ok(merged) = serde_json::to_value(merge_subagent_meta(Some(&old_sub), new_sub)) {
                            ex_obj.insert(k.clone(), merged);
                            continue;
                        }
                    }
                }
                if k == "swarmMeta" {
                    if let (Some(old_swarm), Some(new_swarm)) = (
                        ex_obj
                            .get("swarmMeta")
                            .and_then(|val| serde_json::from_value::<SwarmMeta>(val.clone()).ok()),
                        serde_json::from_value::<SwarmMeta>(v.clone()).ok(),
                    ) {
                        if let Ok(merged) = serde_json::to_value(merge_swarm_meta(Some(&old_swarm), new_swarm)) {
                            ex_obj.insert(k.clone(), merged);
                            continue;
                        }
                    }
                }
                ex_obj.insert(k.clone(), v.clone());
            }
            return;
        }
    }

    let mut temp = json!({ "items": std::mem::take(list) });
    upsert_item(&mut temp, &normalized);
    if let Some(arr) = temp.get_mut("items").and_then(|v| v.as_array_mut()) {
        *list = std::mem::take(arr);
    }
}

pub fn acp_tool_to_chat_item(tool: &crate::acp::AcpToolCall) -> Value {
    let is_streaming = tool.status == "running" || tool.status == "pending";
    let output_str = tool.output.as_deref().unwrap_or("");
    let mut item = chat_item(&tool.id, "tool", output_str, is_streaming);
    item["title"] = json!(if tool.title.is_empty() { tool.name.clone() } else { tool.title.clone() });
    let resolved_detail = if tool.tool_kind == "subagent"
        && (tool.detail.trim_start().starts_with('$') || tool.detail.contains("kite dispatch"))
    {
        tool.subagent_meta
            .as_ref()
            .and_then(|m| m.prompt.clone())
            .unwrap_or_default()
    } else {
        tool.detail.clone()
    };
    item["detail"] = json!(resolved_detail);
    item["status"] = json!(tool.status);
    item["toolName"] = json!(tool.name);
    item["toolKind"] = json!(tool.tool_kind);
    if let Some(ref srv) = tool.server_name {
        item["serverName"] = json!(srv);
    }
    if let Some(ref cmd) = tool.command {
        item["command"] = json!(cmd);
    }
    if let Some(ref fp) = tool.file_path {
        item["filePath"] = json!(fp);
    }
    if let Some(add) = tool.added_lines {
        item["addedLines"] = json!(add);
    }
    if let Some(rem) = tool.removed_lines {
        item["removedLines"] = json!(rem);
    }
    if let Some(dur) = tool.duration_seconds {
        item["durationSeconds"] = json!(dur);
    }
    if let Some(ref meta) = tool.subagent_meta {
        if let Ok(val) = serde_json::to_value(meta) {
            item["subagentMeta"] = val;
        }
    }
    if let Some(ref meta) = tool.swarm_meta {
        if let Ok(val) = serde_json::to_value(meta) {
            item["swarmMeta"] = val;
        }
    }
    if let Some(ref meta) = tool.task_list {
        item["toolKind"] = json!("taskList");
        if let Ok(val) = serde_json::to_value(meta) {
            item["taskList"] = val;
        }
    }
    if let Some(ref pid) = tool.parent_tool_use_id {
        item["parentToolUseId"] = json!(pid);
    }
    item
}

pub fn filter_subagent_stream_items(items: &[Value], initial_prompt: Option<&str>) -> Vec<Value> {
    items
        .iter()
        .enumerate()
        .filter(|(idx, it)| {
            let kind = it.get("kind").and_then(Value::as_str).unwrap_or("");
            if kind == "notice" || kind == "note" {
                return false;
            }
            if *idx == 0 && kind == "user" {
                let text = it.get("text").and_then(Value::as_str).unwrap_or("").trim();
                if text.starts_with("[Subagent Role:")
                    || initial_prompt
                        .map(str::trim)
                        .filter(|p| !p.is_empty())
                        .is_some_and(|p| text == p)
                {
                    return false;
                }
            }
            true
        })
        .map(|(_, it)| it.clone())
        .collect()
}

pub(crate) fn summarize_run_progress(items: &[Value]) -> (usize, Option<String>) {
    let step_count = items
        .iter()
        .filter(|it| {
            matches!(
                it.get("kind").and_then(Value::as_str),
                Some("tool" | "command" | "reasoning")
            )
        })
        .count();
    let latest_activity = items.iter().rev().find_map(|it| {
        let kind = it.get("kind").and_then(Value::as_str).unwrap_or("");
        if kind == "tool" || kind == "command" {
            it.get("title")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(|s| s.trim().chars().take(120).collect())
        } else if kind == "reasoning" || kind == "assistant" {
            it.get("text")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(activity_line_for_text)
        } else {
            None
        }
    });
    (step_count, latest_activity)
}

/// First line of a message, or a readable stand-in when the message is a JSON payload.
fn activity_line_for_text(text: &str) -> String {
    if text.starts_with('{') || text.starts_with('[') {
        let findings = serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|v| v.get("findings").and_then(Value::as_array).map(Vec::len));
        return match findings {
            Some(1) => "Reported 1 finding".to_string(),
            Some(n) => format!("Reported {n} findings"),
            None => "Returned a structured report".to_string(),
        };
    }
    text.lines().next().unwrap_or(text).chars().take(120).collect()
}

fn clip_step_text(raw: &str, max_chars: usize) -> Option<String> {
    let clean = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return None;
    }
    let mut chars = clean.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        Some(format!("{}…", head.trim_end()))
    } else {
        Some(head)
    }
}

pub(crate) fn summarize_recent_steps(items: &[Value], max: usize) -> Vec<Value> {
    if max == 0 || items.is_empty() {
        return Vec::new();
    }
    let mut previews: Vec<Value> = Vec::with_capacity(max.min(items.len()));
    for (idx, item) in items.iter().enumerate().rev() {
        if previews.len() >= max {
            break;
        }
        let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
        if !matches!(kind, "tool" | "command" | "reasoning") {
            continue;
        }
        if kind == "reasoning" {
            let text = item.get("text").and_then(Value::as_str).unwrap_or("").trim();
            if text.is_empty() {
                continue;
            }
        }
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("step-{idx}"));
        let tool_kind = item
            .get("toolKind")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let status = item
            .get("status")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let streaming = item
            .get("streaming")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let title = if kind == "reasoning" {
            item.get("title")
                .and_then(Value::as_str)
                .and_then(|s| clip_step_text(s, 80))
                .or_else(|| {
                    item.get("text")
                        .and_then(Value::as_str)
                        .and_then(|t| clip_step_text(&activity_line_for_text(t), 80))
                })
                .unwrap_or_else(|| "Thinking".to_string())
        } else {
            item.get("title")
                .and_then(Value::as_str)
                .and_then(|s| clip_step_text(s, 80))
                .or_else(|| {
                    item.get("toolName")
                        .and_then(Value::as_str)
                        .and_then(|s| clip_step_text(s, 80))
                })
                .or_else(|| {
                    item.get("command")
                        .and_then(Value::as_str)
                        .and_then(|s| clip_step_text(s, 80))
                })
                .or_else(|| {
                    item.get("filePath")
                        .and_then(Value::as_str)
                        .and_then(|s| clip_step_text(s, 80))
                })
                .unwrap_or_else(|| {
                    if kind == "command" {
                        "Command".to_string()
                    } else {
                        "Tool".to_string()
                    }
                })
        };
        let target = if kind == "reasoning" {
            None
        } else {
            item.get("filePath")
                .and_then(Value::as_str)
                .and_then(|s| clip_step_text(s, 80))
                .or_else(|| {
                    item.get("command")
                        .and_then(Value::as_str)
                        .and_then(|s| clip_step_text(s, 80))
                })
                .or_else(|| {
                    item.get("query")
                        .and_then(Value::as_str)
                        .and_then(|s| clip_step_text(s, 80))
                })
                .or_else(|| {
                    item.get("detail")
                        .and_then(Value::as_str)
                        .and_then(|s| clip_step_text(s, 80))
                })
                .filter(|tgt| tgt != &title)
        };
        let preview = SubagentStepPreview {
            id,
            kind: kind.to_string(),
            tool_kind,
            title,
            target,
            status,
            streaming,
        };
        if let Ok(val) = serde_json::to_value(preview) {
            previews.push(val);
        }
    }
    previews.reverse();
    previews
}

fn strip_worktree_segment(slash_path: &str) -> String {
    let lower = slash_path.to_ascii_lowercase();
    if let Some(pos) = lower.find("/.kite/worktrees/") {
        let rest_start = pos + "/.kite/worktrees/".len();
        if let Some(next_slash) = slash_path[rest_start..].find('/') {
            let suffix = &slash_path[rest_start + next_slash + 1..];
            if !suffix.is_empty() {
                return format!("{}/{}", &slash_path[..pos], suffix);
            }
        }
    }
    if lower.starts_with(".kite/worktrees/") {
        let rest_start = ".kite/worktrees/".len();
        if let Some(next_slash) = slash_path[rest_start..].find('/') {
            let suffix = &slash_path[rest_start + next_slash + 1..];
            if !suffix.is_empty() {
                return suffix.to_string();
            }
        }
    }
    slash_path.to_string()
}

fn clean_display_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let slash = trimmed.replace('\\', "/");
    let stripped = strip_worktree_segment(&slash);
    if stripped != slash && trimmed.contains('\\') && !trimmed.contains('/') {
        stripped.replace('/', "\\")
    } else if stripped != slash {
        stripped
    } else {
        trimmed.to_string()
    }
}

fn normalize_changed_file_key(raw: &str) -> String {
    let mut cleaned = raw.trim().replace('\\', "/");
    if cleaned.len() >= 7 && cleaned[..7].eq_ignore_ascii_case("file://") {
        cleaned = cleaned[7..].to_string();
    }
    if let Some(rest) = cleaned.strip_prefix("//?/") {
        cleaned = rest.to_string();
    }
    cleaned = cleaned
        .trim_end_matches('/')
        .trim_start_matches("./")
        .to_string();
    let stripped = strip_worktree_segment(&cleaned);
    if cfg!(windows) {
        stripped.to_ascii_lowercase()
    } else {
        stripped
    }
}

fn parse_diff_git_header_path(line: &str) -> Option<String> {
    let rest = line.strip_prefix("diff --git ")?;
    if let Some((_, b_side)) = rest.rsplit_once(" b/") {
        let clean = b_side.trim();
        if !clean.is_empty() && clean != "/dev/null" {
            return Some(clean.to_string());
        }
    }
    if let Some((a_side, _)) = rest.split_once(" b/") {
        let clean = a_side.strip_prefix("a/").unwrap_or(a_side).trim();
        if !clean.is_empty() && clean != "/dev/null" {
            return Some(clean.to_string());
        }
    }
    None
}

fn extract_diff_git_paths(text: &str) -> Vec<String> {
    text.lines().filter_map(parse_diff_git_header_path).collect()
}

fn count_unified_diff_lines(text: &str) -> (usize, usize) {
    let mut added = 0usize;
    let mut removed = 0usize;
    let mut in_diff = false;
    for line in text.lines() {
        if line.starts_with("diff --git ") || line.starts_with("@@ -") {
            in_diff = true;
            continue;
        }
        if !in_diff {
            continue;
        }
        if line.starts_with("+++") || line.starts_with("---") || line.starts_with("index ") {
            continue;
        }
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
    }
    (added, removed)
}

fn extract_diff_git_sections(text: &str) -> Vec<(String, usize, usize)> {
    let mut sections: Vec<(String, usize, usize)> = Vec::new();
    let mut current_path: Option<String> = None;
    let mut added = 0usize;
    let mut removed = 0usize;
    let mut in_diff = false;

    for line in text.lines() {
        if let Some(next_path) = parse_diff_git_header_path(line) {
            if let Some(prev) = current_path.take() {
                sections.push((prev, added, removed));
            }
            current_path = Some(next_path);
            added = 0;
            removed = 0;
            in_diff = true;
            continue;
        }
        if line.starts_with("@@ -") {
            in_diff = true;
            continue;
        }
        if !in_diff {
            continue;
        }
        if line.starts_with("+++") || line.starts_with("---") || line.starts_with("index ") {
            continue;
        }
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
    }

    if let Some(prev) = current_path {
        sections.push((prev, added, removed));
    }
    sections
}

#[derive(Default)]
struct ChangedFileAccumulator {
    seen_index: HashMap<String, usize>,
    files: Vec<SubagentChangedFile>,
    total_added: usize,
    total_removed: usize,
}

impl ChangedFileAccumulator {
    fn record(&mut self, raw_path: &str, additions: usize, deletions: usize) {
        let key = normalize_changed_file_key(raw_path);
        if key.is_empty() {
            return;
        }
        let display = clean_display_path(raw_path);
        self.total_added += additions;
        self.total_removed += deletions;
        if let Some(&idx) = self.seen_index.get(&key) {
            self.files[idx].additions += additions;
            self.files[idx].deletions += deletions;
            if self.files[idx].path.to_ascii_lowercase().contains(".kite/worktrees/")
                && !display.to_ascii_lowercase().contains(".kite/worktrees/")
            {
                self.files[idx].path = display;
            }
        } else {
            let idx = self.files.len();
            self.seen_index.insert(key, idx);
            self.files.push(SubagentChangedFile {
                path: display,
                additions,
                deletions,
            });
        }
    }

    fn collect_items(&mut self, items: &[Value]) {
        const CHANGED_TOOL_KINDS: [&str; 4] = ["fileChange", "edit", "delete", "move"];
        for item in items {
            let tool_kind = item.get("toolKind").and_then(Value::as_str).unwrap_or("");
            let is_changed_kind = CHANGED_TOOL_KINDS.contains(&tool_kind);
            let explicit_added = item
                .get("addedLines")
                .or_else(|| item.pointer("/diff/additions"))
                .and_then(Value::as_u64);
            let explicit_removed = item
                .get("removedLines")
                .or_else(|| item.pointer("/diff/deletions"))
                .and_then(Value::as_u64);
            let has_explicit_counts = explicit_added.is_some() || explicit_removed.is_some();

            let diff_text = item
                .get("diff")
                .and_then(Value::as_str)
                .or_else(|| item.get("patch").and_then(Value::as_str))
                .or_else(|| {
                    item.get("text")
                        .and_then(Value::as_str)
                        .filter(|t| t.contains("diff --git") || t.contains("@@ -"))
                })
                .or_else(|| {
                    item.get("detail")
                        .and_then(Value::as_str)
                        .filter(|t| t.contains("diff --git") || t.contains("@@ -"))
                });
            let has_diff_markers = diff_text.is_some();

            if !is_changed_kind && !has_explicit_counts && !has_diff_markers {
                continue;
            }

            if let Some(fp) = item
                .get("filePath")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let (add, rem) = if has_explicit_counts {
                    (
                        explicit_added.unwrap_or(0) as usize,
                        explicit_removed.unwrap_or(0) as usize,
                    )
                } else if let Some(text) = diff_text {
                    count_unified_diff_lines(text)
                } else {
                    (0, 0)
                };
                self.record(fp, add, rem);
                continue;
            }

            if let Some(text) = diff_text {
                let sections = extract_diff_git_sections(text);
                if !sections.is_empty() {
                    let section_sum_add: usize = sections.iter().map(|s| s.1).sum();
                    let section_sum_rem: usize = sections.iter().map(|s| s.2).sum();
                    if has_explicit_counts
                        && sections.len() == 1
                        && (section_sum_add == 0 && section_sum_rem == 0)
                    {
                        self.record(
                            &sections[0].0,
                            explicit_added.unwrap_or(0) as usize,
                            explicit_removed.unwrap_or(0) as usize,
                        );
                    } else {
                        for (path, add, rem) in sections {
                            self.record(&path, add, rem);
                        }
                    }
                } else {
                    for path in extract_diff_git_paths(text) {
                        self.record(&path, 0, 0);
                    }
                }
            }
        }
    }

    fn collect_nested_runs(&mut self, nested_runs: &[Value]) {
        for run in nested_runs {
            if let Some(summary_files) = run
                .pointer("/changedFilesSummary/files")
                .and_then(Value::as_array)
                .filter(|arr| !arr.is_empty())
            {
                for file_val in summary_files {
                    if let Some(path) = file_val.get("path").and_then(Value::as_str) {
                        let add = file_val
                            .get("additions")
                            .and_then(Value::as_u64)
                            .unwrap_or(0) as usize;
                        let del = file_val
                            .get("deletions")
                            .and_then(Value::as_u64)
                            .unwrap_or(0) as usize;
                        self.record(path, add, del);
                    }
                }
                continue;
            }

            if let Some(run_items) = run
                .get("items")
                .and_then(Value::as_array)
                .filter(|arr| !arr.is_empty())
            {
                self.collect_items(run_items);
                continue;
            }

            if let Some(summary) = run.get("changedFilesSummary").filter(|v| v.is_object()) {
                let paths: Vec<&str> = summary
                    .get("paths")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().filter_map(Value::as_str).collect())
                    .unwrap_or_default();
                let add = summary
                    .get("addedLines")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                let rem = summary
                    .get("removedLines")
                    .and_then(Value::as_u64)
                    .unwrap_or(0) as usize;
                if paths.len() == 1 {
                    self.record(paths[0], add, rem);
                } else {
                    for p in paths {
                        self.record(p, 0, 0);
                    }
                    self.total_added += add;
                    self.total_removed += rem;
                }
            }
        }
    }

    fn into_summary(self) -> Option<Value> {
        if self.files.is_empty() {
            return None;
        }
        let files_count = self.files.len();
        let paths: Vec<String> = self.files.iter().take(8).map(|f| f.path.clone()).collect();
        serde_json::to_value(SubagentChangedFilesSummary {
            files_count,
            added_lines: self.total_added,
            removed_lines: self.total_removed,
            paths,
            files: self.files,
        })
        .ok()
    }
}

pub(super) fn summarize_changed_files(items: &[Value]) -> Option<Value> {
    summarize_changed_files_from_items_and_runs(items, &[])
}

pub(crate) fn summarize_changed_files_from_items_and_runs(
    items: &[Value],
    nested_runs: &[Value],
) -> Option<Value> {
    let mut acc = ChangedFileAccumulator::default();
    acc.collect_items(items);
    acc.collect_nested_runs(nested_runs);
    acc.into_summary()
}

pub(super) fn sync_run_changed_files_summary(
    run: &mut Value,
    items: &[Value],
    nested_runs: &[Value],
) {
    if let Some(summary) = summarize_changed_files_from_items_and_runs(items, nested_runs) {
        run["changedFilesSummary"] = summary;
    } else if let Some(obj) = run.as_object_mut() {
        obj.remove("changedFilesSummary");
    }
}

#[cfg(test)]
pub(crate) fn delta_step_items_for_bench(thread_id: &str, subagent_id: &str, items: &[Value], settled: bool) -> Vec<Value> {
    delta_step_items(thread_id, subagent_id, items, settled)
}

