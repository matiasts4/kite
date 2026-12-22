use super::types::{validate_agent_id, AgentItemsRailSummary, AgentWorkItem, AgentWorkItemsStore};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(crate) fn items_file_at(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("items.json")
}

pub fn load_items_store_at(root: &Path, agent_id: &str) -> AgentWorkItemsStore {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return AgentWorkItemsStore::default();
    };
    let path = items_file_at(root, &safe_id);
    let Ok(raw) = fs::read_to_string(&path) else {
        return AgentWorkItemsStore::default();
    };
    serde_json::from_str::<AgentWorkItemsStore>(&raw).unwrap_or_default()
}

pub(crate) fn save_items_store_at(
    root: &Path,
    agent_id: &str,
    store: &AgentWorkItemsStore,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let path = items_file_at(root, &safe_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create agent items directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize agent items store: {e}"))?;
    write_atomic_json(&path, payload.as_bytes(), "agent items file")
}

pub(crate) fn write_atomic_json(path: &Path, bytes: &[u8], label: &str) -> Result<(), String> {
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, bytes).map_err(|e| format!("Failed to write {label}: {e}"))?;
    if fs::rename(&tmp, path).is_err() {
        fs::write(path, bytes).map_err(|e| format!("Failed to persist {label}: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

pub(crate) fn emit_agent_items_changed(agent_id: &str, summary: &AgentItemsRailSummary) {
    let payload = json!({
        "agentId": agent_id,
        "summary": summary,
    });
    if !crate::host_events::emit_gui_event("kite:agent-items-changed", &payload) {
        crate::remote::publish_remote_event("agent.items_updated", payload);
    }
}

pub(crate) fn resolve_agent_display_name(agent_id: &str) -> String {
    let profile = crate::agents::agent_profile_json(agent_id);
    profile
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(agent_id)
        .to_string()
}

pub(crate) fn notify_needs_you(item: &AgentWorkItem) {
    let agent_name = resolve_agent_display_name(&item.agent_id);
    crate::remote::publish_remote_event(
        "agent.needs_you",
        json!({
            "agentId": item.agent_id,
            "agentName": agent_name,
            "itemId": item.id,
            "title": item.title,
            "question": item.question,
            "linkedThreadId": item.linked_thread_id,
            "waitingForInput": true,
        }),
    );
    let notif_title = format!("{agent_name} needs your input");
    let body = item
        .question
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&item.title);
    let (_, outcome) = crate::notifications::upsert_agent_proactive_notification_with_tier_routing(
        &item.agent_id,
        &item.agent_id,
        &agent_name,
        "needsInput",
        &notif_title,
        body,
        true,
        crate::notifications::NotificationTier::Now,
        false,
    );
    if !crate::persist::is_argos_primary_agent_id(&item.agent_id) {
        let _ = crate::argos_brief::route_proactive_item_to_argos(
            crate::argos_brief::RouteProactiveItemInput {
                source_agent_id: item.agent_id.clone(),
                source_agent_name: Some(agent_name.clone()),
                kind: "needs_you".to_string(),
                dedup_key: Some(item.id.clone()),
                title: item.title.clone(),
                body: body.to_string(),
                tier: outcome.effective_tier.as_str().to_string(),
                linked_thread_id: item.linked_thread_id.clone(),
                linked_item_id: Some(item.id.clone()),
            },
        );
    }
}

pub(crate) fn notify_sensitive_approval(item: &AgentWorkItem) {
    let agent_name = resolve_agent_display_name(&item.agent_id);
    let modules_label = if item.sensitive_modules.is_empty() {
        "Sensitive module".to_string()
    } else {
        item.sensitive_modules.join(", ")
    };
    let notif_title = format!("{agent_name} needs approval ({modules_label})");
    let body = item
        .question
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&item.title);
    let dedup_key = format!("sensitive_{}", item.id);

    let _ = crate::notifications::upsert_agent_proactive_notification(
        &dedup_key,
        &item.agent_id,
        &agent_name,
        "needsInput",
        &notif_title,
        body,
        true,
    );
    crate::remote::publish_remote_event(
        "agent.sensitive_approval_required",
        json!({
            "agentId": item.agent_id,
            "agentName": agent_name,
            "itemId": item.id,
            "title": item.title,
            "question": item.question,
            "gateKind": item.gate_kind,
            "approvalRequestId": item.approval_request_id,
            "linkedThreadId": item.linked_thread_id,
            "linkedRoutineId": item.linked_routine_id,
            "sensitiveModules": item.sensitive_modules,
            "targetPaths": item.target_paths,
            "commandPreview": item.command_preview,
            "diffStat": item.diff_stat,
            "worktreeBranch": item.worktree_branch,
            "decidingLayer": item.deciding_layer,
            "decidingLabel": item.deciding_label,
            "decisionReason": item.decision_reason,
            "providerClampNotice": item.provider_clamp_notice,
            "waitingForInput": true,
        }),
    );
}

fn gate_options_for_approval(
    gate_kind: &str,
    allow_risky_commands_for_session: bool,
) -> Vec<super::types::AgentWorkItemOption> {
    use super::types::AgentWorkItemOption;
    match gate_kind {
        "live_tool_approval" => {
            let mut opts = vec![AgentWorkItemOption {
                id: "allow_once".to_string(),
                label: "Approve once".to_string(),
                description: Some("Allow this single protected operation to proceed.".to_string()),
                recommended: false,
            }];
            if allow_risky_commands_for_session {
                opts.push(AgentWorkItemOption {
                    id: "allow_risky_commands".to_string(),
                    label: "Allow all commands".to_string(),
                    description: Some("Allow risky commands in this chat without asking again.".to_string()),
                    recommended: false,
                });
            }
            opts.push(AgentWorkItemOption {
                id: "deny".to_string(),
                label: "Deny & continue".to_string(),
                description: Some("Deny this operation while keeping the turn active.".to_string()),
                recommended: false,
            });
            opts.push(AgentWorkItemOption {
                id: "deny_and_stop".to_string(),
                label: "Deny & stop".to_string(),
                description: Some("Deny this operation and halt the active run.".to_string()),
                recommended: false,
            });
            opts
        }
        "worktree_merge_approval" | "commit_approval" => vec![
            AgentWorkItemOption {
                id: "approve_and_apply".to_string(),
                label: "Approve & Apply".to_string(),
                description: Some("Re-verify hygiene checks and apply locally without pushing.".to_string()),
                recommended: false,
            },
            AgentWorkItemOption {
                id: "discard".to_string(),
                label: "Reject & Discard".to_string(),
                description: Some("Reject these changes and leave the main branch untouched.".to_string()),
                recommended: false,
            },
        ],
        _ => Vec::new(),
    }
}

fn normalize_gate_kind(raw: &str) -> Result<String, String> {
    match raw.trim() {
        "live_tool_approval" | "worktree_merge_approval" | "commit_approval" => {
            Ok(raw.trim().to_string())
        }
        other => Err(format!("Unsupported approval gateKind: {other}")),
    }
}

pub fn upsert_sensitive_approval_work_item_at(
    root: &Path,
    req: super::types::SensitiveApprovalWorkItemRequest,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_at_with_options(root, req, false)
}

pub fn upsert_sensitive_approval_work_item_at_with_options(
    root: &Path,
    req: super::types::SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_at_with_gate_meta(
        root,
        req,
        allow_risky_commands_for_session,
        None,
    )
}

pub fn upsert_sensitive_approval_work_item_at_with_gate_meta(
    root: &Path,
    req: super::types::SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
    gate_meta: Option<&super::types::ApprovalGateDecisionMeta>,
) -> Result<Value, String> {
    use super::queries::compute_rail_summary;
    use super::types::{
        clamp_optional, clamp_trimmed, clean_tid, items_lock, now_ms, MAX_DESCRIPTION_CHARS,
        MAX_ITEMS_PER_AGENT, MAX_QUESTION_CHARS, MAX_TITLE_CHARS,
    };

    let agent_id = validate_agent_id(&req.agent_id)?;
    let gate_kind = normalize_gate_kind(&req.gate_kind)?;
    let title = clamp_trimmed(&req.title, MAX_TITLE_CHARS);
    if title.is_empty() {
        return Err("title is required for sensitive approval work item.".to_string());
    }
    let options = gate_options_for_approval(&gate_kind, allow_risky_commands_for_session);
    let clean_thread = clamp_optional(req.linked_thread_id.as_deref().map(clean_tid), 128);
    let clean_req_id = clamp_optional(req.approval_request_id.as_deref(), 128);
    let clean_routine = clamp_optional(req.linked_routine_id.as_deref(), 128);
    let clean_branch = clamp_optional(req.worktree_branch.as_deref(), 160);
    let clean_wt_path = clamp_optional(req.worktree_path.as_deref(), 1024);
    let clean_deciding_layer = gate_meta.and_then(|m| clamp_optional(m.deciding_layer.as_deref(), 96));
    let clean_deciding_label = gate_meta.and_then(|m| clamp_optional(m.deciding_label.as_deref(), 160));
    let clean_decision_reason = gate_meta.and_then(|m| clamp_optional(m.decision_reason.as_deref(), 1024));
    let clean_provider_clamp_notice = gate_meta.and_then(|m| clamp_optional(m.provider_clamp_notice.as_deref(), 512));

    let mut clean_modules = Vec::new();
    for m in req.sensitive_modules {
        let trimmed = clamp_trimmed(&m, 96);
        if !trimmed.is_empty() && !clean_modules.iter().any(|x| x == &trimmed) {
            clean_modules.push(trimmed);
        }
    }
    let mut clean_paths = Vec::new();
    for p in req.target_paths {
        let trimmed = clamp_trimmed(&p, 512);
        if !trimmed.is_empty() && !clean_paths.iter().any(|x| x == &trimmed) {
            clean_paths.push(trimmed);
        }
    }

    let (item, summary, created) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();
        let existing_idx = store.items.iter().position(|existing| {
            if matches!(existing.status.as_str(), "done" | "canceled") {
                return false;
            }
            if existing.gate_kind.as_deref() != Some(gate_kind.as_str()) {
                return false;
            }
            if gate_kind == "live_tool_approval" {
                clean_thread.is_some()
                    && clean_req_id.is_some()
                    && existing.linked_thread_id.as_deref().map(clean_tid) == clean_thread.as_deref()
                    && existing.approval_request_id == clean_req_id
            } else if clean_routine.is_some() && clean_branch.is_some() {
                existing.linked_routine_id == clean_routine && existing.worktree_branch == clean_branch
            } else if clean_routine.is_some() {
                existing.linked_routine_id == clean_routine
            } else {
                false
            }
        });

        let (saved_item, created) = if let Some(idx) = existing_idx {
            let entry = &mut store.items[idx];
            entry.title = title;
            entry.description = clamp_optional(req.description.as_deref(), MAX_DESCRIPTION_CHARS);
            entry.status = "needs_you".to_string();
            entry.question = clamp_optional(req.question.as_deref(), MAX_QUESTION_CHARS);
            entry.options = options;
            entry.linked_thread_id = clean_thread;
            entry.approval_request_id = clean_req_id;
            entry.linked_routine_id = clean_routine;
            entry.sensitive_modules = clean_modules;
            entry.target_paths = clean_paths;
            entry.command_preview = clamp_optional(req.command_preview.as_deref(), 512);
            entry.diff_stat = clamp_optional(req.diff_stat.as_deref(), 512);
            entry.worktree_branch = clean_branch;
            entry.worktree_path = clean_wt_path;
            entry.deciding_layer = clean_deciding_layer;
            entry.deciding_label = clean_deciding_label;
            entry.decision_reason = clean_decision_reason;
            entry.provider_clamp_notice = clean_provider_clamp_notice;
            entry.snooze_until_unix_ms = None;
            entry.updated_at_unix_ms = now;
            entry.version += 1;
            (entry.clone(), false)
        } else {
            let new_item = AgentWorkItem {
                id: format!("item-{}", Uuid::new_v4().simple()),
                agent_id: agent_id.clone(),
                title,
                description: clamp_optional(req.description.as_deref(), MAX_DESCRIPTION_CHARS),
                status: "needs_you".to_string(),
                question: clamp_optional(req.question.as_deref(), MAX_QUESTION_CHARS),
                options,
                answer: None,
                selected_option_id: None,
                wait_note: None,
                linked_thread_id: clean_thread,
                linked_dispatch_id: None,
                external_url: None,
                snooze_until_unix_ms: None,
                gate_kind: Some(gate_kind),
                approval_request_id: clean_req_id,
                linked_routine_id: clean_routine,
                linked_campaign_id: None,
                sensitive_modules: clean_modules,
                target_paths: clean_paths,
                command_preview: clamp_optional(req.command_preview.as_deref(), 512),
                diff_stat: clamp_optional(req.diff_stat.as_deref(), 512),
                worktree_branch: clean_branch,
                worktree_path: clean_wt_path,
                deciding_layer: clean_deciding_layer,
                deciding_label: clean_deciding_label,
                decision_reason: clean_decision_reason,
                provider_clamp_notice: clean_provider_clamp_notice,
                version: 1,
                created_at_unix_ms: now,
                updated_at_unix_ms: now,
                answered_at_unix_ms: None,
            };
            store.items.insert(0, new_item.clone());
            if store.items.len() > MAX_ITEMS_PER_AGENT {
                store.items.truncate(MAX_ITEMS_PER_AGENT);
            }
            (new_item, true)
        };

        save_items_store_at(root, &agent_id, &store)?;
        (saved_item, compute_rail_summary(&store, now), created)
    };
    emit_agent_items_changed(&agent_id, &summary);
    Ok(json!({ "upserted": true, "created": created, "item": item, "summary": summary }))
}

pub fn upsert_sensitive_approval_work_item(
    req: super::types::SensitiveApprovalWorkItemRequest,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_with_options(req, false)
}

pub fn upsert_sensitive_approval_work_item_with_options(
    req: super::types::SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_with_gate_meta(req, allow_risky_commands_for_session, None)
}

pub fn upsert_sensitive_approval_work_item_with_gate_meta(
    req: super::types::SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
    gate_meta: Option<&super::types::ApprovalGateDecisionMeta>,
) -> Result<Value, String> {
    let root = crate::agent_mind::agents_root();
    let result = upsert_sensitive_approval_work_item_at_with_gate_meta(
        &root,
        req,
        allow_risky_commands_for_session,
        gate_meta,
    )?;
    if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
        if item.status == "needs_you" {
            notify_sensitive_approval(&item);
        }
    }
    Ok(result)
}

pub fn cancel_orphaned_approval_items_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
    approval_request_id: Option<&str>,
) -> Result<usize, String> {
    use super::queries::compute_rail_summary;
    use super::types::{clean_tid, items_lock, now_ms};

    let safe_id = validate_agent_id(agent_id)?;
    let target_tid = clean_tid(thread_id);
    if target_tid.is_empty() {
        return Ok(0);
    }
    let target_req = approval_request_id
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (canceled_count, summary) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &safe_id);
        if store.items.is_empty() {
            return Ok(0);
        }
        let now = now_ms();
        let mut count = 0usize;
        for item in &mut store.items {
            if item.gate_kind.as_deref() != Some("live_tool_approval") {
                continue;
            }
            if !matches!(item.status.as_str(), "needs_you" | "waiting") {
                continue;
            }
            if item.linked_thread_id.as_deref().map(clean_tid) != Some(target_tid) {
                continue;
            }
            if let Some(req_id) = target_req {
                if item.approval_request_id.as_deref() != Some(req_id) {
                    continue;
                }
            }
            item.status = "canceled".to_string();
            item.snooze_until_unix_ms = None;
            item.updated_at_unix_ms = now;
            item.version += 1;
            count += 1;
        }
        if count == 0 {
            return Ok(0);
        }
        save_items_store_at(root, &safe_id, &store)?;
        (count, compute_rail_summary(&store, now))
    };
    emit_agent_items_changed(&safe_id, &summary);
    Ok(canceled_count)
}

pub fn cancel_orphaned_approval_items(
    agent_id: &str,
    thread_id: &str,
    approval_request_id: Option<&str>,
) -> Result<usize, String> {
    let root = crate::agent_mind::agents_root();
    cancel_orphaned_approval_items_at(&root, agent_id, thread_id, approval_request_id)
}
