use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::*;
use crate::acp::{
    build_acp_tool_call, extract_mentions, merge_subagent_meta, AcpStreamEvent, SubagentMeta,
    SwarmMeta,
};
use crate::chat::models::default_mode;
use crate::chat::runtime::{live_cv, live_turns, push_event};
use crate::chat::threads::{blank_thread, chat_item, touch, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::{persist, threads, workspace_path};

fn lock_hydrated_threads(
    thread_ids: &[&str],
) -> Result<std::sync::MutexGuard<'static, Vec<Value>>, String> {
    for &id in thread_ids {
        if !id.trim().is_empty() {
            crate::persist::hydrate_thread(id);
        }
    }
    for _ in 0..4 {
        let guard = threads()
            .lock()
            .map_err(|_| "threads lock poisoned".to_string())?;
        let stub_id = thread_ids
            .iter()
            .copied()
            .filter(|id| !id.trim().is_empty())
            .find(|id| {
                guard
                    .iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(*id))
                    .is_some_and(crate::persist::is_thread_stub)
            })
            .map(str::to_string);
        let Some(id) = stub_id else {
            return Ok(guard);
        };
        drop(guard);
        crate::persist::hydrate_thread(&id);
    }
    threads()
        .lock()
        .map_err(|_| "threads lock poisoned".to_string())
}

fn sync_matching_subagent_items(
    parent: &mut Value,
    subagent_id: &str,
    matched_call_id: Option<&str>,
    child_thread_id: Option<&str>,
    tool_status: &str,
    meta_status: &str,
    streaming: bool,
    step_count: Option<usize>,
    latest_activity: Option<&str>,
    model: Option<&str>,
    provider: Option<&str>,
) -> Vec<Value> {
    let mut updated = Vec::new();
    let synth_id = format!("sub_{subagent_id}");
    let Some(items) = parent.get_mut("items").and_then(Value::as_array_mut) else {
        return updated;
    };
    for target in items.iter_mut() {
        let has_subagent_shape = target.get("toolKind").and_then(Value::as_str) == Some("subagent")
            || target.get("subagentMeta").is_some();
        if !has_subagent_shape {
            continue;
        }
        if streaming || matches!(meta_status, "running" | "waiting") {
            let (srv, clean_name) = super::record::resolve_item_clean_tool_name(target);
            if crate::acp::is_non_delegating_subagent_tool(&clean_name) {
                continue;
            }
            let tid = target.get("id").and_then(Value::as_str).unwrap_or("");
            let is_legacy_untyped_kite_ctrl = !super::record::is_spawn_subagent_item(target)
                && (srv.as_deref() == Some("kite-dispatch")
                    || target
                        .get("toolName")
                        .and_then(Value::as_str)
                        .is_some_and(|n| n.eq_ignore_ascii_case("call_mcp_tool")))
                && target.get("title").and_then(Value::as_str) == Some("Subagent · Subagent")
                && target
                    .pointer("/subagentMeta/workspaceMode")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.trim().is_empty())
                && !super::dedup::contains_started_subagent_receipt(
                    target.get("text").and_then(Value::as_str).unwrap_or(""),
                )
                && !super::dedup::contains_started_subagent_receipt(
                    target.get("detail").and_then(Value::as_str).unwrap_or(""),
                )
                && (target
                    .pointer("/subagentMeta/childThreadId")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.trim().is_empty())
                    || matched_call_id.is_some_and(|cid| !cid.is_empty() && cid != tid));
            if is_legacy_untyped_kite_ctrl {
                continue;
            }
        }
        let tid = target.get("id").and_then(Value::as_str).unwrap_or("");
        let meta_sid = target
            .pointer("/subagentMeta/subagentId")
            .and_then(Value::as_str)
            .unwrap_or("");
        let meta_ctid = target
            .pointer("/subagentMeta/childThreadId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let text_started_cid = target
            .get("text")
            .and_then(Value::as_str)
            .and_then(super::dedup::extract_started_thread_id_from_text);
        let has_conflicting_child = child_thread_id
            .filter(|s| !s.is_empty())
            .is_some_and(|ctid| {
                meta_ctid.is_some_and(|mc| mc != ctid)
                    || text_started_cid.as_deref().is_some_and(|tc| tc != ctid)
            });
        if has_conflicting_child {
            continue;
        }
        let matches = tid == synth_id
            || meta_sid == subagent_id
            || text_started_cid
                .as_deref()
                .is_some_and(|tc| Some(tc) == child_thread_id || tc == subagent_id)
            || matched_call_id.is_some_and(|cid| !cid.is_empty() && tid == cid)
            || child_thread_id.is_some_and(|ctid| {
                !ctid.is_empty() && (meta_ctid == Some(ctid) || meta_sid == ctid)
            });
        if !matches {
            continue;
        }
        let failed_only_from_wait_timeout =
            target.get("status").and_then(Value::as_str) == Some("failed")
                && target
                    .get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|t| crate::acp::is_wait_timeout_receipt(Some(t)));
        let is_primary_or_non_failed = target.get("status").and_then(Value::as_str) != Some("failed")
            || tool_status == "completed"
            || failed_only_from_wait_timeout;
        if is_primary_or_non_failed {
            target["status"] = json!(tool_status);
        }
        target["streaming"] = json!(streaming);
        if let Some(meta) = target
            .get_mut("subagentMeta")
            .and_then(Value::as_object_mut)
        {
            meta.insert("subagentId".to_string(), json!(subagent_id));
            if let Some(ctid) = child_thread_id {
                meta.insert("childThreadId".to_string(), json!(ctid));
            }
            meta.insert("status".to_string(), json!(meta_status));
            if let Some(steps) = step_count {
                meta.insert("stepCount".to_string(), json!(steps));
            }
            if let Some(latest) = latest_activity {
                meta.insert("latestActivity".to_string(), json!(latest));
            } else if failed_only_from_wait_timeout
                && meta
                    .get("latestActivity")
                    .and_then(Value::as_str)
                    .is_some_and(|la| crate::acp::is_wait_timeout_receipt(Some(la)))
            {
                meta.remove("latestActivity");
            }
            if let Some(m) = model {
                meta.insert("model".to_string(), json!(m));
            }
            if let Some(p) = provider {
                meta.insert("provider".to_string(), json!(p));
            }
        }
        updated.push(target.clone());
    }
    updated
}

pub fn sync_child_thread_to_parent(child_thread_id: &str) {
    let mut visited = HashSet::new();
    sync_child_thread_to_parent_inner(child_thread_id, 0, &mut visited);
}

#[derive(Debug, Clone, Default)]
pub struct RemoteSubagentSyncPatch {
    pub parent_thread_id: String,
    pub remote_address: String,
    pub remote_host: String,
    pub remote_host_name: Option<String>,
    pub role: Option<String>,
    pub prompt: Option<String>,
    pub workspace_mode: Option<String>,
    pub status: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub step_count: Option<usize>,
    pub recent_steps: Vec<Value>,
    pub latest_activity: Option<String>,
    pub usage: Option<Value>,
    pub items: Vec<Value>,
    pub final_text: Option<String>,
    pub wall_ms: Option<u64>,
    pub settled: bool,
    pub allow_reopen: bool,
}

fn normalize_remote_run_status(raw: &str, settled: bool) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "completed" | "done" | "ok" | "idle" => {
            if settled {
                "completed"
            } else {
                "running"
            }
        }
        "failed" | "error" => "failed",
        "killed" | "canceled" | "cancelled" | "stopped" => "killed",
        "waiting" | "blocked" | "needsinput" | "pendingapproval" => "waiting",
        _ => {
            if settled {
                "completed"
            } else {
                "running"
            }
        }
    }
}

/// Synchronizes remote subagent lifecycle state and telemetry into the local parent
/// thread's `subagentRuns` and matching `tool` item without holding any lock across RPCs.
pub fn sync_remote_subagent_to_parent(patch: RemoteSubagentSyncPatch) {
    let parent_tid = patch.parent_thread_id.trim().to_string();
    let remote_addr = patch.remote_address.trim().to_string();
    let remote_host = patch.remote_host.trim().to_string();
    if parent_tid.is_empty() || remote_addr.is_empty() || remote_host.is_empty() {
        return;
    }

    let remote_tid = crate::acp::parse_remote_subagent_address(&remote_addr)
        .map(|(_, _, tid)| tid)
        .unwrap_or_else(|| remote_addr.clone());
    let normalized_status = normalize_remote_run_status(&patch.status, patch.settled);
    let patch_is_terminal = matches!(normalized_status, "completed" | "failed" | "killed");
    let now = now_ms();

    let clean_provider = patch
        .provider
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit") && !s.eq_ignore_ascii_case("auto"))
        .map(str::to_string);
    let clean_model = patch
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit") && !s.eq_ignore_ascii_case("auto"))
        .map(str::to_string);
    let clean_role = patch
        .role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_prompt = patch
        .prompt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_workspace_mode = patch
        .workspace_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_host_name = patch
        .remote_host_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_final_text = patch
        .final_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_latest = patch
        .latest_activity
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !crate::acp::is_wait_timeout_receipt(Some(s)))
        .map(str::to_string)
        .or_else(|| {
            clean_final_text.as_deref().and_then(|t| {
                t.lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .map(|l| l.chars().take(160).collect())
            })
        });

    let mut bounded_items: Vec<Value> = if patch.items.len() > 80 {
        patch.items[patch.items.len() - 80..].to_vec()
    } else {
        patch.items
    };
    if bounded_items.is_empty() && patch_is_terminal {
        if let Some(ref text) = clean_final_text {
            let kind = if normalized_status == "failed" {
                "error"
            } else {
                "assistant"
            };
            bounded_items.push(json!({
                "id": format!("remote-reply-{remote_tid}"),
                "kind": kind,
                "text": text,
                "status": if normalized_status == "failed" { "error" } else { "completed" },
                "createdAtUnixMs": now,
            }));
        }
    }

    let mut emitted_run: Option<Value> = None;
    let mut item_upserts: Vec<Value> = Vec::new();

    crate::persist::hydrate_thread(&parent_tid);
    {
        let Ok(mut all_threads) = threads().lock() else {
            return;
        };
        let Some(parent) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_tid.as_str()))
        else {
            return;
        };

        if parent.get("subagentRuns").and_then(Value::as_array).is_none() {
            parent["subagentRuns"] = Value::Array(Vec::new());
        }
        let runs = parent["subagentRuns"].as_array_mut().unwrap();
        let pos = runs
            .iter()
            .position(|r| {
                r.get("subagentId").and_then(Value::as_str) == Some(remote_addr.as_str())
            })
            .or_else(|| {
                runs.iter().rposition(|r| {
                    let has_local_cid = r
                        .get("childThreadId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                    if has_local_cid {
                        return false;
                    }
                    let r_sid = r.get("subagentId").and_then(Value::as_str).unwrap_or("");
                    let r_ptc = r.get("parentToolCallId").and_then(Value::as_str).unwrap_or("");
                    let is_unbound_placeholder = !r_sid.starts_with("remote:")
                        && (r_sid == r_ptc
                            || r_sid.starts_with("call_")
                            || r_sid.starts_with("t_"));
                    if !is_unbound_placeholder {
                        return false;
                    }
                    let r_host = r.get("remoteHost").and_then(Value::as_str).map(str::trim);
                    if let Some(rh) = r_host {
                        if !rh.is_empty() && rh != remote_host.as_str() {
                            return false;
                        }
                    }
                    let r_prompt = r
                        .get("prompt")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if let (Some(rp), Some(pp)) = (r_prompt, clean_prompt.as_deref()) {
                        if rp != pp {
                            return false;
                        }
                    }
                    let r_role = r.get("role").and_then(Value::as_str).map(str::trim);
                    let role_match = match (r_role, clean_role.as_deref()) {
                        (Some(rr), Some(pr)) if !rr.is_empty() => rr.eq_ignore_ascii_case(pr),
                        _ => r_prompt.is_some() && clean_prompt.is_some(),
                    };
                    role_match || r_host == Some(remote_host.as_str())
                })
            });

        let synced_parent_call_id: String;
        let effective_status: String;
        let effective_steps: usize;
        let effective_model: Option<String>;
        let effective_provider: Option<String>;
        let effective_latest: Option<String>;

        if let Some(idx) = pos {
            let run = &mut runs[idx];
            run["subagentId"] = json!(remote_addr);
            run["remoteHost"] = json!(remote_host);
            if let Some(ref hn) = clean_host_name {
                run["remoteHostName"] = json!(hn);
            }
            if let Some(ref r) = clean_role {
                let existing_role = run.get("role").and_then(Value::as_str).unwrap_or("").trim();
                if existing_role.is_empty() || existing_role.eq_ignore_ascii_case("subagent") {
                    run["role"] = json!(r);
                }
            }
            if let Some(ref pr) = clean_prompt {
                if run
                    .get("prompt")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.trim().is_empty())
                {
                    run["prompt"] = json!(pr);
                }
            }
            if let Some(ref wm) = clean_workspace_mode {
                if run
                    .get("workspaceMode")
                    .and_then(Value::as_str)
                    .is_none_or(|s| s.trim().is_empty())
                {
                    run["workspaceMode"] = json!(wm);
                }
            }
            if let Some(ref p) = clean_provider {
                run["provider"] = json!(p);
            }
            if let Some(ref m) = clean_model {
                run["model"] = json!(m);
            }

            let cur_status = run.get("status").and_then(Value::as_str).unwrap_or("");
            let cur_is_terminal = matches!(cur_status, "completed" | "failed" | "killed");
            if patch_is_terminal || patch.allow_reopen || !cur_is_terminal {
                run["status"] = json!(normalized_status);
            }
            let next_status = run
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or(normalized_status)
                .to_string();
            let next_is_terminal = matches!(next_status.as_str(), "completed" | "failed" | "killed");
            if next_is_terminal {
                let started_ms = run
                    .get("startedAtUnixMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(0);
                if started_ms <= 0 {
                    let backdated = patch
                        .wall_ms
                        .map(|w| now.saturating_sub(w as i64))
                        .unwrap_or(now);
                    run["startedAtUnixMs"] = json!(backdated);
                }
                if !cur_is_terminal || run.get("completedAtUnixMs").is_none_or(Value::is_null) {
                    run["completedAtUnixMs"] = json!(now);
                }
            } else if let Some(obj) = run.as_object_mut() {
                obj.remove("completedAtUnixMs");
            }

            let existing_steps = run.get("stepCount").and_then(Value::as_u64).unwrap_or(0) as usize;
            let next_steps = existing_steps.max(patch.step_count.unwrap_or(0));
            run["stepCount"] = json!(next_steps);
            if !patch.recent_steps.is_empty() {
                run["recentSteps"] = Value::Array(patch.recent_steps);
            }
            if let Some(ref la) = clean_latest {
                run["latestActivity"] = json!(la);
            }
            if let Some(usage) = patch.usage {
                run["usage"] = usage;
            }
            if !bounded_items.is_empty() {
                let existing_items_len = run
                    .get("items")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                if bounded_items.len() >= existing_items_len {
                    run["items"] = Value::Array(bounded_items);
                }
            }
            run["updatedAtUnixMs"] = json!(now);

            synced_parent_call_id = run
                .get("parentToolCallId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            effective_status = next_status;
            effective_steps = next_steps;
            effective_model = run.get("model").and_then(Value::as_str).map(str::to_string);
            effective_provider = run.get("provider").and_then(Value::as_str).map(str::to_string);
            effective_latest = run
                .get("latestActivity")
                .and_then(Value::as_str)
                .map(str::to_string);
            emitted_run = Some(run.clone());
        } else {
            let started_at = if patch_is_terminal {
                patch
                    .wall_ms
                    .map(|w| now.saturating_sub(w as i64))
                    .unwrap_or(now)
            } else {
                now
            };
            let ptc = format!("dispatch-subagent-{remote_tid}");
            let mut val = json!({
                "subagentId": remote_addr,
                "parentThreadId": parent_tid,
                "parentToolCallId": ptc,
                "role": clean_role.unwrap_or_else(|| "Subagent".to_string()),
                "provider": clean_provider,
                "model": clean_model,
                "workspaceMode": clean_workspace_mode,
                "prompt": clean_prompt,
                "status": normalized_status,
                "remoteHost": remote_host,
                "remoteHostName": clean_host_name,
                "latestActivity": clean_latest,
                "stepCount": patch.step_count.unwrap_or(0),
                "recentSteps": patch.recent_steps,
                "items": bounded_items,
                "startedAtUnixMs": started_at,
                "updatedAtUnixMs": now,
            });
            if patch_is_terminal {
                val["completedAtUnixMs"] = json!(now);
            }
            if let Some(usage) = patch.usage {
                val["usage"] = usage;
            }
            if let Some(obj) = val.as_object_mut() {
                obj.retain(|_, v| !v.is_null());
            }
            runs.push(val.clone());

            synced_parent_call_id = ptc;
            effective_status = normalized_status.to_string();
            effective_steps = patch.step_count.unwrap_or(0);
            effective_model = val.get("model").and_then(Value::as_str).map(str::to_string);
            effective_provider = val.get("provider").and_then(Value::as_str).map(str::to_string);
            effective_latest = val
                .get("latestActivity")
                .and_then(Value::as_str)
                .map(str::to_string);
            emitted_run = Some(val);
        }

        let desired_item_status = match effective_status.as_str() {
            "running" | "waiting" => "running",
            "completed" => "completed",
            "failed" => "failed",
            "killed" => "error",
            _ => "running",
        };
        if let Some(items) = parent.get_mut("items").and_then(Value::as_array_mut) {
            for it in items.iter_mut() {
                if it.get("toolKind").and_then(Value::as_str) != Some("subagent") {
                    continue;
                }
                let it_id = it.get("id").and_then(Value::as_str).unwrap_or("");
                let it_sid = it
                    .pointer("/subagentMeta/subagentId")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let it_has_addr = it
                    .get("text")
                    .and_then(Value::as_str)
                    .is_some_and(|t| t.contains(remote_addr.as_str()));
                let matches_call = !synced_parent_call_id.is_empty()
                    && !synced_parent_call_id.starts_with("dispatch-subagent-")
                    && it_id == synced_parent_call_id.as_str();
                if it_sid != remote_addr.as_str() && !it_has_addr && !matches_call {
                    continue;
                }
                let mut changed = false;
                if it.get("status").and_then(Value::as_str) != Some(desired_item_status) {
                    it["status"] = json!(desired_item_status);
                    changed = true;
                }
                if it.get("streaming").and_then(Value::as_bool) == Some(true)
                    && matches!(desired_item_status, "completed" | "failed" | "error")
                {
                    it["streaming"] = json!(false);
                    changed = true;
                }
                if let Some(meta_obj) = it.get_mut("subagentMeta").and_then(Value::as_object_mut) {
                    if meta_obj.get("subagentId").and_then(Value::as_str) != Some(remote_addr.as_str()) {
                        meta_obj.insert("subagentId".into(), json!(remote_addr));
                        changed = true;
                    }
                    if meta_obj.get("remoteHost").and_then(Value::as_str) != Some(remote_host.as_str()) {
                        meta_obj.insert("remoteHost".into(), json!(remote_host));
                        changed = true;
                    }
                    if meta_obj.get("status").and_then(Value::as_str) != Some(effective_status.as_str()) {
                        meta_obj.insert("status".into(), json!(effective_status));
                        changed = true;
                    }
                    if let Some(ref m) = effective_model {
                        if meta_obj.get("model").and_then(Value::as_str) != Some(m.as_str()) {
                            meta_obj.insert("model".into(), json!(m));
                            changed = true;
                        }
                    }
                    if let Some(ref p) = effective_provider {
                        if meta_obj.get("provider").and_then(Value::as_str) != Some(p.as_str()) {
                            meta_obj.insert("provider".into(), json!(p));
                            changed = true;
                        }
                    }
                    if effective_steps > 0
                        && meta_obj.get("stepCount").and_then(Value::as_u64).unwrap_or(0)
                            < effective_steps as u64
                    {
                        meta_obj.insert("stepCount".into(), json!(effective_steps));
                        changed = true;
                    }
                    if let Some(ref la) = effective_latest {
                        if meta_obj.get("latestActivity").and_then(Value::as_str) != Some(la.as_str()) {
                            meta_obj.insert("latestActivity".into(), json!(la));
                            changed = true;
                        }
                    }
                }
                if changed {
                    item_upserts.push(it.clone());
                }
            }
        }

        reconcile_duplicate_subagent_state(parent);
        touch(parent);
    }

    if !item_upserts.is_empty() {
        if let Ok(mut live) = live_turns().lock() {
            if let Some(rid) = live.by_thread.get(&parent_tid).cloned() {
                if let Some(run) = live.runs.get_mut(&rid) {
                    for it in &item_upserts {
                        push_event(run, json!({ "kind": "upsert", "item": it }));
                    }
                }
            }
        }
        live_cv().notify_all();
    }

    if let Some(run) = emitted_run {
        emit_subagent_event(json!({
            "kind": "subagentRunUpdated",
            "threadId": parent_tid,
            "subagentId": run.get("subagentId"),
            "run": run,
        }));
        crate::persist::persist();
    }
}

fn sync_child_thread_to_parent_inner(
    child_thread_id: &str,
    depth: usize,
    visited: &mut HashSet<String>,
) {
    if depth >= 8 || !visited.insert(child_thread_id.to_string()) {
        return;
    }
    let standalone_events = {
        let Ok(all_threads) = lock_hydrated_threads(&[child_thread_id]) else {
            return;
        };
        let Some(child) = all_threads
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))
        else {
            return;
        };
        let has_parent = child
            .get("parentThreadId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_parent && is_standalone_subagent_thread(child) {
            let run = build_standalone_subagent_run(child);
            let prompt = run
                .get("prompt")
                .and_then(Value::as_str)
                .map(str::to_string);
            let raw_items = child
                .get("items")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let filtered_items = filter_subagent_stream_items(&raw_items, prompt.as_deref());
            let mut steps_run = run.clone();
            steps_run["items"] = Value::Array(filtered_items);
            Some((run, steps_run))
        } else {
            None
        }
    };
    if let Some((run, steps_run)) = standalone_events {
        emit_subagent_event(json!({
            "kind": "subagentRunUpdated",
            "threadId": child_thread_id,
            "subagentId": child_thread_id,
            "childThreadId": child_thread_id,
            "run": run,
        }));
        emit_subagent_steps_event(child_thread_id, child_thread_id, &steps_run);
        return;
    }

    let snapshot = {
        let Ok(all_threads) = lock_hydrated_threads(&[child_thread_id]) else {
            return;
        };
        let Some(child) = all_threads
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))
        else {
            return;
        };
        let Some(parent_tid) = child
            .get("parentThreadId")
            .and_then(Value::as_str)
            .map(str::to_string)
        else {
            return;
        };
        let child_status = child
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("idle")
            .to_string();
        let child_items = child
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let child_subagent_runs = child
            .get("subagentRuns")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let child_model = child.get("model").and_then(Value::as_str).map(str::to_string);
        let child_provider = child
            .get("provider")
            .and_then(Value::as_str)
            .map(str::to_string);
        let child_failure = child
            .pointer("/turnFailure/message")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let child_usage = child.get("usage").and_then(|u| {
            let input_tokens = u
                .get("inputTokens")
                .or_else(|| u.get("input_tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let output_tokens = u
                .get("outputTokens")
                .or_else(|| u.get("output_tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let cost_usd = u
                .get("costUsd")
                .or_else(|| u.get("cost_usd"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            if input_tokens > 0 || output_tokens > 0 || cost_usd > 0.0 {
                serde_json::to_value(SubagentRunUsage {
                    input_tokens,
                    output_tokens,
                    cost_usd,
                })
                .ok()
            } else {
                None
            }
        });
        let child_git_branch = child
            .get("gitBranch")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let child_workspace_mode = child
            .get("workspaceMode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let child_worktree_path = child.get("worktreePath").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
        let child_subagent_title = child
            .get("subagentTitle")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let child_stall = crate::chat::runtime::subagent_supervisor::ChildStallSnapshot::from_thread(child);
        let child_updated_at = child.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
        (parent_tid, child_status, child_items, child_subagent_runs, child_model, child_provider, child_failure, child_usage, child_git_branch, child_workspace_mode, child_worktree_path, child_subagent_title, child_stall, child_updated_at)
    };

    let (parent_tid, child_status, child_items, child_subagent_runs, child_model, child_provider, child_failure, child_usage, child_git_branch, child_workspace_mode, child_worktree_path, child_subagent_title, child_stall, child_updated_at) = snapshot;
    let is_killed = crate::chat::kill_registry::is_thread_killed(child_thread_id);
    let run_status = if is_killed {
        "killed"
    } else {
        match child_status.as_str() {
            "running" => "running",
            "waiting" => "waiting",
            "error" => "failed",
            _ => "completed",
        }
    };
    let tool_status = match run_status {
        "running" | "waiting" => "running",
        "failed" | "killed" => "error",
        _ => "completed",
    };
    let is_terminal = matches!(run_status, "completed" | "failed" | "killed");
    let now = now_ms();

    let mut emitted_run: Option<Value> = None;
    let mut emitted_step_items: Option<Vec<Value>> = None;
    let mut updated_tool_items: Vec<Value> = Vec::new();
    let mut should_persist = is_terminal;
    let mut parent_has_parent = false;

    {
        let Ok(mut all_threads) = lock_hydrated_threads(&[parent_tid.as_str()]) else {
            return;
        };
        if let Some(parent) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_tid.as_str()))
        {
            let mut matched_sub_id: Option<String> = None;
            let mut matched_call_id: Option<String> = None;
            let mut synced_step_count = 0usize;
            let mut synced_latest_activity: Option<String> = None;
            if let Some(runs) = parent.get_mut("subagentRuns").and_then(Value::as_array_mut) {
                for run in runs.iter_mut() {
                    let matches_run = run.get("childThreadId").and_then(Value::as_str)
                        == Some(child_thread_id)
                        || run.get("subagentId").and_then(Value::as_str) == Some(child_thread_id);
                    if !matches_run {
                        continue;
                    }
                    let initial_prompt = run.get("prompt").and_then(Value::as_str).map(str::to_string);
                    let mut filtered_items =
                        filter_subagent_stream_items(&child_items, initial_prompt.as_deref());
                    if run_status == "failed" {
                        if let Some(ref failure_msg) = child_failure {
                            let already_shown = filtered_items.iter().any(|it| {
                                it.get("text")
                                    .and_then(Value::as_str)
                                    .is_some_and(|t| t.contains(failure_msg.as_str()))
                                    || it
                                        .get("detail")
                                        .and_then(Value::as_str)
                                        .is_some_and(|d| d.contains(failure_msg.as_str()))
                            });
                            if !already_shown {
                                filtered_items.push(json!({
                                    "id": format!("subagent-error-{child_thread_id}"),
                                    "kind": "error",
                                    "title": "Subagent error",
                                    "text": failure_msg,
                                    "detail": failure_msg,
                                    "status": "error",
                                    "timestamp": now,
                                }));
                            }
                        }
                    }
                    let (step_count, computed_latest) = summarize_run_progress(&filtered_items);
                    let recent_steps = summarize_recent_steps(&filtered_items, 3);
                    let changed_files_summary = summarize_changed_files_from_items_and_runs(
                        &filtered_items,
                        &child_subagent_runs,
                    );
                    let resolved_branch = child_git_branch.clone().or_else(|| {
                        let ws_mode = child_workspace_mode
                            .as_deref()
                            .or_else(|| run.get("workspaceMode").and_then(Value::as_str))
                            .map(str::trim)
                            .unwrap_or("");
                        if !ws_mode.eq_ignore_ascii_case("branch") {
                            return None;
                        }
                        let wt = child_worktree_path.as_deref()?;
                        let leaf = wt
                            .trim_end_matches(['/', '\\'])
                            .rsplit(['/', '\\'])
                            .next()
                            .map(str::trim)
                            .unwrap_or("");
                        leaf.strip_prefix("subagent-")
                            .filter(|short_id| !short_id.is_empty())
                            .map(|short_id| format!("kite/subagent-{short_id}"))
                    });
                    let prev_status = run
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    if prev_status != run_status {
                        should_persist = true;
                    }
                    let latest_activity = if is_killed {
                        Some("Stopped by user".to_string())
                    } else if run_status == "failed" {
                        child_failure.clone().or(computed_latest)
                    } else {
                        computed_latest
                    };
                    synced_step_count = step_count;
                    synced_latest_activity = latest_activity.clone();

                    if matched_sub_id.is_none() {
                        matched_sub_id = run
                            .get("subagentId")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                    }
                    let run_call_id = run
                        .get("parentToolCallId")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    if matched_call_id.is_none()
                        || matched_call_id
                            .as_deref()
                            .is_some_and(|c| c.starts_with("dispatch-subagent-"))
                    {
                        if run_call_id.is_some() {
                            matched_call_id = run_call_id;
                        }
                    }
                    let has_child_thread = run
                        .get("childThreadId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                    let has_transcript_uri = run
                        .get("transcriptUri")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                    let keep_inline_items = !has_child_thread && !has_transcript_uri;
                    if keep_inline_items {
                        run["items"] = Value::Array(filtered_items.clone());
                    } else {
                        run["items"] = Value::Array(Vec::new());
                    }
                    run["status"] = json!(run_status);
                    run["stepCount"] = json!(step_count);
                    if recent_steps.is_empty() {
                        if let Some(obj) = run.as_object_mut() {
                            obj.remove("recentSteps");
                        }
                    } else {
                        run["recentSteps"] = Value::Array(recent_steps);
                    }
                    if let Some(ref summary) = changed_files_summary {
                        run["changedFilesSummary"] = summary.clone();
                    } else if let Some(obj) = run.as_object_mut() {
                        obj.remove("changedFilesSummary");
                    }
                    if let Some(ref usage_val) = child_usage {
                        run["usage"] = usage_val.clone();
                    } else if let Some(obj) = run.as_object_mut() {
                        obj.remove("usage");
                    }
                    if let Some(ref branch) = resolved_branch {
                        run["branchName"] = json!(branch);
                    } else if let Some(obj) = run.as_object_mut() {
                        obj.remove("branchName");
                    }
                    if let Some(ref latest) = latest_activity {
                        run["latestActivity"] = json!(latest);
                    }
                    if let Some(ref m) = child_model {
                        run["model"] = json!(m);
                    }
                    if let Some(ref p) = child_provider {
                        run["provider"] = json!(p);
                    }
                    if run
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("")
                        .is_empty()
                    {
                        if let Some(ref st) = child_subagent_title {
                            run["title"] = json!(st);
                        }
                    }
                    child_stall.apply_to_run(run, is_terminal);
                    run["updatedAtUnixMs"] = json!(if child_stall.stalled && !is_terminal && child_updated_at > 0 { child_updated_at } else { now });
                    if is_terminal {
                        if run.get("completedAtUnixMs").is_none_or(Value::is_null) {
                            run["completedAtUnixMs"] = json!(now);
                        }
                    } else if let Some(obj) = run.as_object_mut() {
                        obj.remove("completedAtUnixMs");
                    }
                    if emitted_run.is_none()
                        || !run
                            .get("parentToolCallId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .starts_with("dispatch-subagent-")
                    {
                        emitted_run = Some(run.clone());
                        emitted_step_items = Some(filtered_items);
                    }
                }
            }
            if matched_sub_id.is_none() {
                let (_, fallback_latest) = summarize_run_progress(&child_items);
                synced_latest_activity = fallback_latest;
                synced_step_count = summarize_run_progress(&child_items).0;
            }
            updated_tool_items = sync_matching_subagent_items(
                parent,
                matched_sub_id.as_deref().unwrap_or(child_thread_id),
                matched_call_id.as_deref(),
                Some(child_thread_id),
                tool_status,
                run_status,
                !is_terminal,
                Some(synced_step_count),
                synced_latest_activity.as_deref(),
                child_model.as_deref(),
                child_provider.as_deref(),
            );
            reconcile_duplicate_subagent_state(parent);
            parent_has_parent = parent
                .get("parentThreadId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
            touch(parent);
        }
    }

    if !updated_tool_items.is_empty() {
        let mut pushed_to_live_turn = false;
        if let Ok(mut live) = live_turns().lock() {
            if let Some(run_id) = live.by_thread.get(&parent_tid).cloned() {
                if let Some(run) = live.runs.get_mut(&run_id) {
                    for tool_item in &updated_tool_items {
                        push_event(run, json!({ "kind": "upsert", "item": tool_item }));
                    }
                    pushed_to_live_turn = true;
                }
            }
        }
        live_cv().notify_all();
        if !pushed_to_live_turn && is_terminal {
            for tool_item in &updated_tool_items {
                emit_subagent_event(json!({
                    "kind": "subagentItemUpserted",
                    "threadId": parent_tid,
                    "item": tool_item,
                }));
            }
        }
    }

    if let Some(run) = emitted_run {
        let sub_id = run
            .get("subagentId")
            .and_then(Value::as_str)
            .unwrap_or(child_thread_id)
            .to_string();
        emit_subagent_event(json!({
            "kind": "subagentRunUpdated",
            "threadId": parent_tid,
            "subagentId": sub_id,
            "run": run,
        }));
        let mut steps_run = run;
        if let Some(step_items) = emitted_step_items {
            steps_run["items"] = Value::Array(step_items);
        }
        emit_subagent_steps_event(&parent_tid, &sub_id, &steps_run);
    }
    if should_persist {
        persist();
    }
    if is_terminal {
        crate::agent_items::complete_work_link_for_subagent(child_thread_id);
        crate::workspace_backend::finalize_subagent_workspace_on_terminal(child_thread_id);
    }
    if parent_has_parent {
        sync_child_thread_to_parent_inner(&parent_tid, depth + 1, visited);
    }
}

fn extract_final_item_text_by_kind(thread_id: &str, target_kind: &str) -> String {
    let extract_text = |thread: &Value| -> String {
        let Some(items) = thread.get("items").and_then(Value::as_array) else {
            return String::new();
        };
        items
            .iter()
            .rev()
            .find(|item| {
                item.get("kind").and_then(Value::as_str) == Some(target_kind)
                    && !item
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .is_empty()
            })
            .and_then(|item| item.get("text").and_then(Value::as_str))
            .map(|s| s.trim().to_string())
            .unwrap_or_default()
    };
    if crate::persist::is_daemon_process() {
        let in_mem = threads().lock().ok().and_then(|all_threads| {
            all_threads
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .filter(|t| !crate::persist::is_thread_stub(t))
                .map(|t| {
                    (
                        t.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0),
                        extract_text(t),
                    )
                })
        });
        let from_db = crate::persist::find_thread_direct(thread_id).map(|t| {
            (
                t.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0),
                extract_text(&t),
            )
        });
        return match (in_mem, from_db) {
            (Some((mem_ts, mem_text)), Some((db_ts, db_text))) => {
                if !mem_text.is_empty() && (mem_ts >= db_ts || db_text.is_empty()) {
                    mem_text
                } else if !db_text.is_empty() {
                    db_text
                } else {
                    mem_text
                }
            }
            (Some((_, mem_text)), None) => mem_text,
            (None, Some((_, db_text))) => db_text,
            (None, None) => String::new(),
        };
    }
    crate::persist::hydrate_thread(thread_id);
    let Ok(all_threads) = threads().lock() else {
        return String::new();
    };
    let Some(thread) = all_threads
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
    else {
        return String::new();
    };
    extract_text(thread)
}

pub fn extract_final_assistant_text(thread_id: &str) -> String {
    extract_final_item_text_by_kind(thread_id, "assistant")
}

pub fn extract_final_error_text(thread_id: &str) -> String {
    extract_final_item_text_by_kind(thread_id, "error")
}

pub use crate::dispatch::cli_wire::format_subagent_wait_output;

pub fn send_subagent_message_with_launcher(
    thread_id: &str,
    subagent_id: &str,
    message: &str,
    launcher: Option<&dyn Fn(&str, &str) -> Result<(), String>>,
) -> Result<Value, String> {
    let trimmed = message.trim();
    if trimmed.is_empty() {
        return Err("message is required".to_string());
    }

    let (child_tid, emitted_run, updated_items) = {
        let mut all = lock_hydrated_threads(&[thread_id])?;
        let Some(parent) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return Err("Parent thread not found".to_string());
        };

        let mut matched_child: Option<String> = None;
        let mut matched_tool_call: Option<String> = None;
        let mut matched_sid = subagent_id.to_string();
        let mut updated_run: Option<Value> = None;
        if let Some(runs) = parent.get_mut("subagentRuns").and_then(Value::as_array_mut) {
            if let Some(run) = runs.iter_mut().find(|r| {
                r.get("subagentId").and_then(Value::as_str) == Some(subagent_id)
                    || r.get("parentToolCallId").and_then(Value::as_str) == Some(subagent_id)
                    || r.get("childThreadId").and_then(Value::as_str) == Some(subagent_id)
            }) {
                matched_child = run
                    .get("childThreadId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                matched_tool_call = run
                    .get("parentToolCallId")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                if let Some(sid) = run.get("subagentId").and_then(Value::as_str) {
                    if !sid.is_empty() {
                        matched_sid = sid.to_string();
                    }
                }
                if matched_child.is_some() {
                    run["status"] = json!("running");
                    run["latestActivity"] = json!("Sending follow-up message...");
                    run["updatedAtUnixMs"] = json!(now_ms());
                    if let Some(obj) = run.as_object_mut() {
                        obj.remove("completedAtUnixMs");
                    }
                    updated_run = Some(run.clone());
                }
            }
        }

        let Some(cid) = matched_child else {
            return Err("This subagent run has no interactive child thread".to_string());
        };
        let synced_items = sync_matching_subagent_items(
            parent,
            &matched_sid,
            matched_tool_call.as_deref(),
            Some(&cid),
            "running",
            "running",
            true,
            None,
            Some("Running follow-up task..."),
            None,
            None,
        );
        touch(parent);
        let child_needs_hydration = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(cid.as_str()))
            .is_some_and(crate::persist::is_thread_stub);
        if !child_needs_hydration {
            if let Some(child) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(cid.as_str()))
            {
                child["status"] = json!("running");
                touch(child);
            }
        }
        drop(all);
        if child_needs_hydration {
            crate::persist::hydrate_thread(&cid);
            if let Ok(mut all) = threads().lock() {
                if let Some(child) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(cid.as_str()))
                {
                    child["status"] = json!("running");
                    touch(child);
                }
            }
        }
        (cid, updated_run, synced_items)
    };

    persist();
    if !updated_items.is_empty() {
        if let Ok(mut live) = live_turns().lock() {
            if let Some(rid) = live.by_thread.get(thread_id).cloned() {
                if let Some(run) = live.runs.get_mut(&rid) {
                    for it in &updated_items {
                        push_event(run, json!({ "kind": "upsert", "item": it }));
                    }
                }
            }
        }
        live_cv().notify_all();
    }
    if let Some(ref run) = emitted_run {
        emit_subagent_event(json!({
            "kind": "subagentRunUpdated",
            "threadId": thread_id,
            "subagentId": run.get("subagentId"),
            "run": run,
        }));
    }

    crate::chat::kill_registry::clear_thread_killed(&child_tid);
    let launch_res = match launcher {
        Some(f) => f(&child_tid, trimmed),
        None => crate::chat::kill_registry::resume_child_thread_turn(&child_tid, trimmed),
    };
    if let Err(err) = launch_res {
        crate::persist::hydrate_thread(thread_id);
        if let Ok(mut all) = threads().lock() {
            if let Some(parent) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            {
                if let Some(runs) = parent.get_mut("subagentRuns").and_then(Value::as_array_mut) {
                    if let Some(run) = runs.iter_mut().find(|r| {
                        r.get("childThreadId").and_then(Value::as_str) == Some(child_tid.as_str())
                    }) {
                        run["status"] = json!("failed");
                        run["latestActivity"] = json!(err.clone());
                        run["updatedAtUnixMs"] = json!(now_ms());
                        run["completedAtUnixMs"] = json!(now_ms());
                    }
                }
            }
        }
        persist();
        sync_child_thread_to_parent(&child_tid);
        return Err(err);
    }

    sync_child_thread_to_parent(&child_tid);
    Ok(build_subagent_detail(thread_id, subagent_id)
        .or(emitted_run)
        .unwrap_or(Value::Null))
}

pub fn steer_subagent_thread(
    thread_id: &str,
    subagent_id: &str,
    message: &str,
) -> Result<Value, String> {
    send_subagent_message_with_launcher(thread_id, subagent_id, message, None)
}

fn cancel_standalone_subagent_thread(cid: &str) -> Result<Value, String> {
    let outcome = crate::chat::kill_registry::try_mark_thread_killed(cid);
    if outcome == crate::chat::kill_registry::MarkKillOutcome::AlreadySettled {
        return Ok(build_subagent_detail(cid, cid).unwrap_or(Value::Null));
    }

    crate::chat::cancel_turn(cid);
    if let Ok(mut manager) = crate::chat::session_manager().lock() {
        let already_closed = manager
            .status(cid)
            .is_some_and(|r| r.state == crate::chat::SessionState::Closed);
        if !already_closed {
            let _ = manager.stop(cid);
        }
    }

    let now = now_ms();
    let mut updated_run: Option<Value> = None;
    let mut should_clear_killed = false;
    {
        let mut all = lock_hydrated_threads(&[cid])?;
        if let Some(child) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(cid))
        {
            let cur_status = child
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("idle");
            let settled_non_killed = cur_status == "error"
                || child
                    .get("subagentTerminalStatus")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s == "completed" || s == "failed");
            if settled_non_killed {
                should_clear_killed = true;
                updated_run = Some(build_standalone_subagent_run(child));
            } else {
                child["status"] = json!("idle");
                child["subagentTerminalStatus"] = json!("killed");
                touch(child);
                let mut run = build_standalone_subagent_run(child);
                run["status"] = json!("killed");
                run["latestActivity"] = json!("Stopped by user");
                run["updatedAtUnixMs"] = json!(now);
                run["completedAtUnixMs"] = json!(now);
                updated_run = Some(run);
            }
        }
    }

    if should_clear_killed {
        crate::chat::kill_registry::clear_thread_killed(cid);
    } else {
        let _ = crate::workspace_backend::try_release_clean_workspace_for_thread(cid);
        persist();
        if let Some(ref run) = updated_run {
            let mut list_run = run.clone();
            list_run["items"] = json!([]);
            emit_subagent_event(json!({ "kind": "subagentRunUpdated", "threadId": cid, "subagentId": cid, "childThreadId": cid, "run": list_run }));
            emit_subagent_steps_event(cid, cid, run);
        }
    }

    Ok(build_subagent_detail(cid, cid)
        .or(updated_run)
        .unwrap_or(Value::Null))
}

pub fn cancel_subagent_thread(thread_id: &str, subagent_id: &str) -> Result<Value, String> {
    let standalone_cid = {
        let all = lock_hydrated_threads(&[thread_id, subagent_id])?;
        let parent_has_run = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            .and_then(|parent| parent.get("subagentRuns").and_then(Value::as_array))
            .is_some_and(|runs| {
                runs.iter().any(|r| {
                    r.get("subagentId").and_then(Value::as_str) == Some(subagent_id)
                        || r.get("parentToolCallId").and_then(Value::as_str) == Some(subagent_id)
                        || r.get("childThreadId").and_then(Value::as_str) == Some(subagent_id)
                })
            });
        if parent_has_run {
            None
        } else {
            all.iter()
                .find(|t| {
                    let tid = t.get("id").and_then(Value::as_str);
                    (tid == Some(subagent_id) || tid == Some(thread_id))
                        && is_standalone_subagent_thread(t)
                })
                .and_then(|t| t.get("id").and_then(Value::as_str))
                .map(str::to_string)
        }
    };
    if let Some(cid) = standalone_cid {
        return cancel_standalone_subagent_thread(&cid);
    }

    let mut did_kill = false;
    let (child_tid, existing_status, settled_detail, already_settled_nat) = {
        let all = lock_hydrated_threads(&[thread_id])?;
        let Some(parent) = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return Err("Parent thread not found".to_string());
        };
        let Some(run) = parent
            .get("subagentRuns")
            .and_then(Value::as_array)
            .and_then(|runs| {
                runs.iter().find(|r| {
                    r.get("subagentId").and_then(Value::as_str) == Some(subagent_id)
                        || r.get("parentToolCallId").and_then(Value::as_str) == Some(subagent_id)
                        || r.get("childThreadId").and_then(Value::as_str) == Some(subagent_id)
                })
            })
        else {
            return Err("Subagent run not found".to_string());
        };
        let status = run
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("running")
            .to_string();
        let detail = if matches!(status.as_str(), "completed" | "failed" | "killed") {
            Some(run.clone())
        } else {
            None
        };
        let cid = run
            .get("childThreadId")
            .and_then(Value::as_str)
            .map(str::to_string);
        let settled_naturally = if matches!(status.as_str(), "completed" | "failed" | "killed") {
            false
        } else if let Some(ref child_id) = cid {
            let outcome = crate::chat::kill_registry::try_mark_thread_killed(child_id);
            if outcome == crate::chat::kill_registry::MarkKillOutcome::AlreadySettled {
                true
            } else {
                did_kill = true;
                false
            }
        } else {
            false
        };
        (cid, status, detail, settled_naturally)
    };

    if already_settled_nat {
        if let Some(ref cid) = child_tid {
            sync_child_thread_to_parent(cid);
        }
        return Ok(build_subagent_detail(thread_id, subagent_id)
            .or(settled_detail)
            .unwrap_or(Value::Null));
    }

    // Never clobber an already-settled subagent run with "killed" / "Stopped by user".
    if matches!(existing_status.as_str(), "completed" | "failed" | "killed") {
        return Ok(build_subagent_detail(thread_id, subagent_id)
            .or(settled_detail)
            .unwrap_or(Value::Null));
    }

    if let Some(ref cid) = child_tid {
        crate::chat::cancel_turn(cid);
        if let Ok(mut manager) = crate::chat::session_manager().lock() {
            let already_closed = manager
                .status(cid)
                .is_some_and(|r| r.state == crate::chat::SessionState::Closed);
            if !already_closed {
                let _ = manager.stop(cid);
            }
        }
    }

    let now = now_ms();
    let mut updated_run: Option<Value> = None;
    let mut already_settled_in_race = false;
    let mut should_clear_killed = false;
    let mut updated_items: Vec<Value> = Vec::new();
    {
        let mut all = match child_tid.as_deref() {
            Some(cid) => lock_hydrated_threads(&[thread_id, cid])?,
            None => lock_hydrated_threads(&[thread_id])?,
        };
        if let Some(parent) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            let mut matched_call: Option<String> = None;
            let mut matched_sid = subagent_id.to_string();
            if let Some(runs) = parent.get_mut("subagentRuns").and_then(Value::as_array_mut) {
                if let Some(run) = runs.iter_mut().find(|r| {
                    r.get("subagentId").and_then(Value::as_str) == Some(subagent_id)
                        || r.get("parentToolCallId").and_then(Value::as_str) == Some(subagent_id)
                        || r.get("childThreadId").and_then(Value::as_str) == Some(subagent_id)
                }) {
                    let current_status = run
                        .get("status")
                        .and_then(Value::as_str)
                        .unwrap_or("running");
                    if matches!(current_status, "completed" | "failed")
                        || (!did_kill && current_status == "killed")
                    {
                        already_settled_in_race = true;
                        should_clear_killed = current_status != "killed";
                        updated_run = Some(run.clone());
                    } else {
                        matched_call = run
                            .get("parentToolCallId")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        if let Some(sid) = run.get("subagentId").and_then(Value::as_str) {
                            if !sid.is_empty() {
                                matched_sid = sid.to_string();
                            }
                        }
                        run["status"] = json!("killed");
                        run["latestActivity"] = json!("Stopped by user");
                        crate::chat::runtime::subagent_supervisor::clear_stall_fields(run);
                        run["updatedAtUnixMs"] = json!(now);
                        run["completedAtUnixMs"] = json!(now);
                        updated_run = Some(run.clone());
                    }
                }
            }
            if !already_settled_in_race {
                updated_items = sync_matching_subagent_items(
                    parent,
                    &matched_sid,
                    matched_call.as_deref(),
                    child_tid.as_deref(),
                    "error",
                    "killed",
                    false,
                    None,
                    Some("Stopped by user"),
                    None,
                    None,
                );
                touch(parent);
            }
        }
        if !already_settled_in_race {
            if let Some(ref cid) = child_tid {
                if let Some(child) = all
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(cid.as_str()))
                {
                    child["status"] = json!("idle");
                    touch(child);
                }
            }
        }
    }

    if should_clear_killed {
        if let Some(ref cid) = child_tid {
            crate::chat::kill_registry::clear_thread_killed(cid);
        }
    }

    if !already_settled_in_race {
        if let Some(ref cid) = child_tid {
            let _ = crate::workspace_backend::try_release_clean_workspace_for_thread(cid);
        }
        persist();
        if !updated_items.is_empty() {
            if let Ok(mut live) = live_turns().lock() {
                if let Some(rid) = live.by_thread.get(thread_id).cloned() {
                    if let Some(run) = live.runs.get_mut(&rid) {
                        for it in &updated_items {
                            push_event(run, json!({ "kind": "upsert", "item": it }));
                        }
                    }
                }
            }
            live_cv().notify_all();
        }
        if let Some(ref cid) = child_tid {
            crate::agent_items::complete_work_link_for_subagent(cid);
            sync_child_thread_to_parent(cid);
        } else if let Some(ref run) = updated_run {
            let sid = run
                .get("subagentId")
                .and_then(Value::as_str)
                .unwrap_or(subagent_id);
            emit_subagent_event(json!({
                "kind": "subagentRunUpdated",
                "threadId": thread_id,
                "subagentId": sid,
                "run": run,
            }));
            emit_subagent_steps_event(thread_id, sid, run);
        }
    }
    Ok(build_subagent_detail(thread_id, subagent_id)
        .or(updated_run)
        .unwrap_or(Value::Null))
}

#[cfg(test)]
mod unit_tests {
    use super::*;

    struct CleanupThread(String);
    impl Drop for CleanupThread {
        fn drop(&mut self) {
            if !threads().is_poisoned() && !std::thread::panicking() {
                crate::chat::threads::remove_thread(&self.0);
            } else if let Ok(mut list) = threads().lock() {
                list.retain(|t| t.get("id").and_then(Value::as_str) != Some(self.0.as_str()));
            }
        }
    }

    #[test]
    fn sync_child_thread_to_parent_keeps_parent_run_items_empty_for_child_backed_runs() {
        let parent_id = format!("dedup-parent-{}", uuid::Uuid::new_v4().simple());
        let child_id = format!("dedup-child-{}", uuid::Uuid::new_v4().simple());
        let _c1 = CleanupThread(parent_id.clone());
        let _c2 = CleanupThread(child_id.clone());

        let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
        parent["subagentRuns"] = json!([{
            "subagentId": "sub_dedup_1",
            "parentThreadId": parent_id,
            "parentToolCallId": "call_dedup_1",
            "childThreadId": child_id,
            "role": "Explorer",
            "status": "running",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100
        }]);

        let mut child = blank_thread(&child_id, None, "Child", "grok", None);
        child["startedByAgent"] = json!(true);
        child["parentThreadId"] = json!(parent_id);
        child["status"] = json!("idle");
        child["items"] = json!([
            { "id": "u-1", "kind": "user", "text": "Inspect auth" },
            { "id": "t-1", "kind": "tool", "title": "Read auth.rs", "status": "completed" },
            { "id": "a-1", "kind": "assistant", "text": "Auth looks clean." }
        ]);

        {
            let mut guard = threads().lock().unwrap();
            guard.push(parent);
            guard.push(child);
        }

        sync_child_thread_to_parent(&child_id);

        {
            let guard = threads().lock().unwrap();
            let updated = guard
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
                .unwrap();
            let run = &updated["subagentRuns"][0];
            assert_eq!(run["status"], "completed");
            assert_eq!(run["stepCount"], 1);
            assert_eq!(run["latestActivity"], "Auth looks clean.");
            assert_eq!(
                run["items"].as_array().unwrap().len(),
                0,
                "child-backed parent subagentRun must not duplicate child items in parent RAM/SQLite"
            );
        }

        let detail = build_subagent_detail(&parent_id, "sub_dedup_1").expect("detail");
        let detail_items = detail["items"].as_array().expect("detail items");
        assert_eq!(detail_items.len(), 3);
        assert_eq!(detail_items[0]["id"], "u-1");
        assert_eq!(detail_items[1]["id"], "t-1");
        assert_eq!(detail_items[2]["id"], "a-1");
    }

    #[test]
    fn build_subagent_detail_surfaces_child_turn_failure_without_parent_items() {
        let parent_id = format!("err-parent-{}", uuid::Uuid::new_v4().simple());
        let child_id = format!("err-child-{}", uuid::Uuid::new_v4().simple());
        let _c1 = CleanupThread(parent_id.clone());
        let _c2 = CleanupThread(child_id.clone());

        let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
        parent["subagentRuns"] = json!([{
            "subagentId": "sub_err_1",
            "parentThreadId": parent_id,
            "childThreadId": child_id,
            "role": "Worker",
            "status": "running",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100
        }]);

        let mut child = blank_thread(&child_id, None, "Child", "grok", None);
        child["startedByAgent"] = json!(true);
        child["parentThreadId"] = json!(parent_id);
        child["status"] = json!("error");
        child["turnFailure"] = json!({ "message": "Rate limit hit" });
        child["items"] = json!([
            { "id": "u-1", "kind": "user", "text": "Run check" }
        ]);

        {
            let mut guard = threads().lock().unwrap();
            guard.push(parent);
            guard.push(child);
        }

        sync_child_thread_to_parent(&child_id);

        {
            let guard = threads().lock().unwrap();
            let updated = guard
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
                .unwrap();
            let run = &updated["subagentRuns"][0];
            assert_eq!(run["status"], "failed");
            assert_eq!(run["latestActivity"], "Rate limit hit");
            assert_eq!(run["items"].as_array().unwrap().len(), 0);
        }

        let detail = build_subagent_detail(&parent_id, "sub_err_1").expect("detail");
        let detail_items = detail["items"].as_array().expect("detail items");
        assert!(detail_items.iter().any(|it| {
            it.get("kind").and_then(Value::as_str) == Some("error")
                && it.get("text").and_then(Value::as_str) == Some("Rate limit hit")
        }));
    }
}

