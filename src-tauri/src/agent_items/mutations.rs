use super::close_guard::{
    check_github_pr_is_open_live, check_item_close_guard_at, execute_commit_approval,
    execute_worktree_discard, execute_worktree_merge_approval, format_close_guard_error,
    has_force_close_override, resolve_apply_or_discard_action, resolve_campaign_launch_action,
    resolve_live_tool_approval_decision,
};
use super::queries::{
    build_answer_display_and_meta, build_answer_resume_prompt, compute_rail_summary,
    is_positive_work_item_decision,
};
use super::store::{
    emit_agent_items_changed, load_items_store_at, notify_needs_you, save_items_store_at,
};
use super::types::{
    clamp_optional, clamp_trimmed, clean_tid, extract_agent_id, extract_expected_version,
    extract_item_id, get_field, items_lock, now_ms, parse_options, parse_string_vec,
    validate_agent_id, validate_status, version_conflict_error, AgentWorkItem, ApplyOrDiscard,
    GateExecutionOutcome, DAY_MS, MAX_ANSWER_CHARS, MAX_DESCRIPTION_CHARS, MAX_ITEMS_PER_AGENT,
    MAX_NOTE_CHARS, MAX_QUESTION_CHARS, MAX_SNOOZE_MS, MAX_TITLE_CHARS, MAX_URL_CHARS,
};
use crate::persist::body;
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

pub fn resolve_snooze_preset_until_ms(preset: &str, now_unix_ms: i64) -> Result<i64, String> {
    match preset.trim().to_ascii_lowercase().as_str() {
        "later" => Ok(now_unix_ms.saturating_add(3 * 3_600_000)),
        "tomorrow" => Ok(now_unix_ms.saturating_add(DAY_MS)),
        "week" => Ok(now_unix_ms.saturating_add(7 * DAY_MS)),
        "monday" => {
            let days_since_epoch = now_unix_ms.div_euclid(DAY_MS);
            // 1970-01-01 was a Thursday (weekday index 3 where Monday=0 .. Sunday=6).
            let weekday = (days_since_epoch + 3).rem_euclid(7);
            let mut days_until_monday = (7 - weekday).rem_euclid(7);
            let monday_nine_am = (days_since_epoch + days_until_monday) * DAY_MS + 9 * 3_600_000;
            if monday_nine_am <= now_unix_ms {
                days_until_monday += 7;
            }
            Ok((days_since_epoch + days_until_monday) * DAY_MS + 9 * 3_600_000)
        }
        other => Err(format!("Unknown snoozePreset: {other}")),
    }
}

fn clamp_snooze_until_ms(until_ms: i64, now_unix_ms: i64) -> i64 {
    until_ms.min(now_unix_ms.saturating_add(MAX_SNOOZE_MS))
}

pub fn create_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let title = req
        .get("title")
        .and_then(Value::as_str)
        .map(|s| clamp_trimmed(s, MAX_TITLE_CHARS))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "title is required.".to_string())?;

    let status = match req.get("status").and_then(Value::as_str) {
        Some(raw) if !raw.trim().is_empty() => validate_status(raw)?,
        _ => "planned".to_string(),
    };

    let now = now_ms();
    let snooze_until_unix_ms = if let Some(preset) =
        get_field(req, "snoozePreset", "snooze_preset").and_then(Value::as_str)
    {
        Some(resolve_snooze_preset_until_ms(preset, now)?)
    } else {
        get_field(req, "snoozeUntilUnixMs", "snooze_until_unix_ms")
            .and_then(Value::as_i64)
            .map(|ts| clamp_snooze_until_ms(ts, now))
    };

    let item = AgentWorkItem {
        id: format!("item-{}", Uuid::new_v4().simple()),
        agent_id: agent_id.clone(),
        title,
        description: clamp_optional(
            req.get("description").and_then(Value::as_str),
            MAX_DESCRIPTION_CHARS,
        ),
        status,
        question: clamp_optional(
            req.get("question").and_then(Value::as_str),
            MAX_QUESTION_CHARS,
        ),
        options: parse_options(req.get("options")),
        answer: clamp_optional(req.get("answer").and_then(Value::as_str), MAX_ANSWER_CHARS),
        selected_option_id: clamp_optional(
            get_field(req, "selectedOptionId", "selected_option_id").and_then(Value::as_str),
            64,
        ),
        wait_note: clamp_optional(
            get_field(req, "waitNote", "wait_note").and_then(Value::as_str),
            MAX_NOTE_CHARS,
        ),
        linked_thread_id: clamp_optional(
            get_field(req, "linkedThreadId", "linked_thread_id").and_then(Value::as_str),
            128,
        ),
        linked_dispatch_id: clamp_optional(
            get_field(req, "linkedDispatchId", "linked_dispatch_id").and_then(Value::as_str),
            128,
        ),
        external_url: clamp_optional(
            get_field(req, "externalUrl", "external_url").and_then(Value::as_str),
            MAX_URL_CHARS,
        ),
        snooze_until_unix_ms,
        gate_kind: clamp_optional(
            get_field(req, "gateKind", "gate_kind").and_then(Value::as_str),
            64,
        ),
        approval_request_id: clamp_optional(
            get_field(req, "approvalRequestId", "approval_request_id").and_then(Value::as_str),
            128,
        ),
        linked_routine_id: clamp_optional(
            get_field(req, "linkedRoutineId", "linked_routine_id").and_then(Value::as_str),
            128,
        ),
        linked_campaign_id: clamp_optional(
            get_field(req, "linkedCampaignId", "linked_campaign_id").and_then(Value::as_str),
            128,
        ),
        sensitive_modules: parse_string_vec(
            get_field(req, "sensitiveModules", "sensitive_modules"),
            24,
            96,
        ),
        target_paths: parse_string_vec(get_field(req, "targetPaths", "target_paths"), 100, 512),
        command_preview: clamp_optional(
            get_field(req, "commandPreview", "command_preview").and_then(Value::as_str),
            512,
        ),
        diff_stat: clamp_optional(
            get_field(req, "diffStat", "diff_stat").and_then(Value::as_str),
            512,
        ),
        worktree_branch: clamp_optional(
            get_field(req, "worktreeBranch", "worktree_branch").and_then(Value::as_str),
            160,
        ),
        worktree_path: clamp_optional(
            get_field(req, "worktreePath", "worktree_path").and_then(Value::as_str),
            1024,
        ),
        deciding_layer: clamp_optional(
            get_field(req, "decidingLayer", "deciding_layer").and_then(Value::as_str),
            96,
        ),
        deciding_label: clamp_optional(
            get_field(req, "decidingLabel", "deciding_label").and_then(Value::as_str),
            160,
        ),
        decision_reason: clamp_optional(
            get_field(req, "decisionReason", "decision_reason").and_then(Value::as_str),
            1024,
        ),
        provider_clamp_notice: clamp_optional(
            get_field(req, "providerClampNotice", "provider_clamp_notice").and_then(Value::as_str),
            512,
        ),
        version: 1,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
        answered_at_unix_ms: None,
    };

    let summary = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &agent_id);
        store.items.insert(0, item.clone());
        if store.items.len() > MAX_ITEMS_PER_AGENT {
            store.items.truncate(MAX_ITEMS_PER_AGENT);
        }
        save_items_store_at(root, &agent_id, &store)?;
        compute_rail_summary(&store, now)
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "created": true,
        "item": item,
        "summary": summary,
    }))
}

pub fn update_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let item_id = extract_item_id(req)?;
    let expected_version = extract_expected_version(req);

    let (updated, summary, became_needs_you, became_closed) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();

        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };
        let prev_status = item.status.clone();

        if let Some(expected) = expected_version {
            if item.version != expected {
                return Err(version_conflict_error(expected, item.version));
            }
        }

        let requested_status = match req.get("status").and_then(Value::as_str) {
            Some(raw) => Some(validate_status(raw)?),
            None => None,
        };

        if let Some(ref next_status) = requested_status {
            let transitioning_to_closed = matches!(next_status.as_str(), "done" | "canceled")
                && !matches!(prev_status.as_str(), "done" | "canceled");
            if transitioning_to_closed && !has_force_close_override(req) {
                let mut candidate = item.clone();
                if let Some(thread_val) = get_field(req, "linkedThreadId", "linked_thread_id") {
                    candidate.linked_thread_id = if thread_val.is_null() {
                        None
                    } else {
                        clamp_optional(thread_val.as_str(), 128)
                    };
                }
                if let Some(dispatch_val) = get_field(req, "linkedDispatchId", "linked_dispatch_id") {
                    candidate.linked_dispatch_id = if dispatch_val.is_null() {
                        None
                    } else {
                        clamp_optional(dispatch_val.as_str(), 128)
                    };
                }
                if let Some(url_val) = get_field(req, "externalUrl", "external_url") {
                    candidate.external_url = if url_val.is_null() {
                        None
                    } else {
                        clamp_optional(url_val.as_str(), MAX_URL_CHARS)
                    };
                }
                let guard = check_item_close_guard_at(
                    &candidate,
                    |id| if cfg!(test) { false } else { crate::chat::is_turn_running(id) },
                    crate::routines::active_once_wait_for_item,
                    |url| if cfg!(test) { false } else { check_github_pr_is_open_live(url) },
                );
                if !guard.allowed {
                    return Err(format_close_guard_error(&guard));
                }
            }
        }

        if let Some(title) = req
            .get("title")
            .and_then(Value::as_str)
            .map(|s| clamp_trimmed(s, MAX_TITLE_CHARS))
            .filter(|s| !s.is_empty())
        {
            item.title = title;
        }
        if let Some(desc_val) = req.get("description") {
            item.description = if desc_val.is_null() {
                None
            } else {
                clamp_optional(desc_val.as_str(), MAX_DESCRIPTION_CHARS)
            };
        }
        if let Some(next_status) = requested_status {
            item.status = next_status;
        }
        if let Some(q_val) = req.get("question") {
            item.question = if q_val.is_null() {
                None
            } else {
                clamp_optional(q_val.as_str(), MAX_QUESTION_CHARS)
            };
        }
        if let Some(opts_val) = req.get("options") {
            item.options = parse_options(Some(opts_val));
        }
        if let Some(note_val) = get_field(req, "waitNote", "wait_note") {
            item.wait_note = if note_val.is_null() {
                None
            } else {
                clamp_optional(note_val.as_str(), MAX_NOTE_CHARS)
            };
        }
        if let Some(thread_val) = get_field(req, "linkedThreadId", "linked_thread_id") {
            item.linked_thread_id = if thread_val.is_null() {
                None
            } else {
                clamp_optional(thread_val.as_str(), 128)
            };
        }
        if let Some(dispatch_val) = get_field(req, "linkedDispatchId", "linked_dispatch_id") {
            item.linked_dispatch_id = if dispatch_val.is_null() {
                None
            } else {
                clamp_optional(dispatch_val.as_str(), 128)
            };
        }
        if let Some(url_val) = get_field(req, "externalUrl", "external_url") {
            item.external_url = if url_val.is_null() {
                None
            } else {
                clamp_optional(url_val.as_str(), MAX_URL_CHARS)
            };
        }
        if let Some(preset_val) = get_field(req, "snoozePreset", "snooze_preset") {
            item.snooze_until_unix_ms = if preset_val.is_null() {
                None
            } else if let Some(preset) = preset_val.as_str() {
                Some(resolve_snooze_preset_until_ms(preset, now)?)
            } else {
                item.snooze_until_unix_ms
            };
        } else if let Some(snooze_val) = get_field(req, "snoozeUntilUnixMs", "snooze_until_unix_ms")
        {
            item.snooze_until_unix_ms = if snooze_val.is_null() {
                None
            } else {
                snooze_val.as_i64().map(|ts| clamp_snooze_until_ms(ts, now))
            };
        }

        item.version += 1;
        item.updated_at_unix_ms = now;
        let updated = item.clone();

        save_items_store_at(root, &agent_id, &store)?;
        let summary = compute_rail_summary(&store, now);
        let became_needs_you = prev_status != "needs_you" && updated.status == "needs_you";
        let became_closed = matches!(updated.status.as_str(), "done" | "canceled")
            && !matches!(prev_status.as_str(), "done" | "canceled");
        (updated, summary, became_needs_you, became_closed)
    };
    if became_closed {
        let _ = crate::agent_mind::journal::append_work_item_journal_entry_at(
            root,
            &updated.agent_id,
            &updated.id,
            &updated.title,
            &updated.status,
            updated.external_url.as_deref(),
            updated.worktree_branch.as_deref(),
            updated.updated_at_unix_ms,
        );
    }
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "updated": true,
        "item": updated,
        "summary": summary,
        "becameNeedsYou": became_needs_you,
    }))
}

pub fn set_usage_limit_wait_at(
    root: &Path,
    agent_id: &str,
    item_id: &str,
    reason: &str,
) -> Result<AgentWorkItem, String> {
    let safe_id = validate_agent_id(agent_id)?;
    let trimmed_reason = clamp_trimmed(reason, MAX_NOTE_CHARS.saturating_sub(16));
    let (updated, summary) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &safe_id);
        let now = now_ms();
        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };
        if item.status == "working" {
            item.status = "waiting".to_string();
        }
        item.wait_note = Some(if trimmed_reason.is_empty() {
            "usage-limit: paused awaiting quota reset".to_string()
        } else {
            format!("usage-limit: {trimmed_reason}")
        });
        item.version += 1;
        item.updated_at_unix_ms = now;
        let updated = item.clone();
        save_items_store_at(root, &safe_id, &store)?;
        (updated, compute_rail_summary(&store, now))
    };
    emit_agent_items_changed(&safe_id, &summary);
    Ok(updated)
}

pub fn clear_usage_limit_wait_at(
    root: &Path,
    agent_id: &str,
    item_id: &str,
) -> Result<Option<AgentWorkItem>, String> {
    let safe_id = validate_agent_id(agent_id)?;
    let (updated, summary) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &safe_id);
        let now = now_ms();
        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Ok(None);
        };
        let is_usage_limit_wait = item.status == "waiting"
            && item
                .wait_note
                .as_deref()
                .is_some_and(|n| n.trim_start().starts_with("usage-limit"));
        if !is_usage_limit_wait {
            return Ok(None);
        }
        item.status = "working".to_string();
        item.wait_note = None;
        item.version += 1;
        item.updated_at_unix_ms = now;
        let updated = item.clone();
        save_items_store_at(root, &safe_id, &store)?;
        (updated, compute_rail_summary(&store, now))
    };
    emit_agent_items_changed(&safe_id, &summary);
    Ok(Some(updated))
}

pub fn set_usage_limit_wait_for_thread_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
    detail: &str,
) -> usize {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return 0;
    };
    let target_tid = clean_tid(thread_id);
    if target_tid.is_empty() {
        return 0;
    }
    let item_ids: Vec<String> = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let store = load_items_store_at(root, &safe_id);
        store
            .items
            .into_iter()
            .filter(|item| {
                item.status == "working"
                    && item
                        .linked_thread_id
                        .as_deref()
                        .map(clean_tid)
                        == Some(target_tid)
            })
            .map(|item| item.id)
            .collect()
    };
    let mut updated = 0usize;
    for item_id in item_ids {
        if set_usage_limit_wait_at(root, &safe_id, &item_id, detail).is_ok() {
            updated += 1;
        }
    }
    updated
}

pub fn clear_usage_limit_wait_for_thread_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
) -> usize {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return 0;
    };
    let target_tid = clean_tid(thread_id);
    if target_tid.is_empty() {
        return 0;
    }
    let item_ids: Vec<String> = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let store = load_items_store_at(root, &safe_id);
        store
            .items
            .into_iter()
            .filter(|item| {
                item.status == "waiting"
                    && item
                        .wait_note
                        .as_deref()
                        .is_some_and(|n| n.trim_start().starts_with("usage-limit"))
                    && item
                        .linked_thread_id
                        .as_deref()
                        .map(clean_tid)
                        == Some(target_tid)
            })
            .map(|item| item.id)
            .collect()
    };
    let mut cleared = 0usize;
    for item_id in item_ids {
        if matches!(clear_usage_limit_wait_at(root, &safe_id, &item_id), Ok(Some(_))) {
            cleared += 1;
        }
    }
    cleared
}

pub fn record_wait_ended_on_item_at(
    root: &Path,
    agent_id: &str,
    item_id: &str,
    reason: &str,
    note: Option<&str>,
    now_unix_ms: i64,
) -> Result<bool, String> {
    let safe_id = validate_agent_id(agent_id)?;
    let summary = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &safe_id);
        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Ok(false);
        };
        let clean_reason = reason.trim();
        let detail = note.map(str::trim).filter(|s| !s.is_empty());
        let formatted = match detail {
            Some(extra) => format!("wait_ended ({clean_reason}): {extra}"),
            None => format!("wait_ended ({clean_reason})"),
        };
        item.wait_note = clamp_optional(Some(&formatted), MAX_NOTE_CHARS);
        item.version += 1;
        item.updated_at_unix_ms = now_unix_ms;
        save_items_store_at(root, &safe_id, &store)?;
        compute_rail_summary(&store, now_unix_ms)
    };
    emit_agent_items_changed(&safe_id, &summary);
    Ok(true)
}

pub fn answer_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let item_id = extract_item_id(req)?;
    let expected_version = extract_expected_version(req);

    let option_id = clamp_optional(
        get_field(req, "optionId", "option_id").and_then(Value::as_str),
        64,
    );
    let answer_text = clamp_optional(req.get("answer").and_then(Value::as_str), MAX_ANSWER_CHARS);
    if option_id.is_none() && answer_text.is_none() {
        return Err("Either optionId or answer is required.".to_string());
    }

    let (snapshot, resolved_answer, option_known) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let store = load_items_store_at(root, &agent_id);
        let Some(item) = store.items.iter().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };
        if let Some(expected) = expected_version {
            if item.version != expected {
                return Err(version_conflict_error(expected, item.version));
            }
        }
        let (resolved_answer, option_known) = if let Some(ref opt_id) = option_id {
            let matched = item.options.iter().find(|opt| &opt.id == opt_id);
            match (matched, answer_text.clone()) {
                (Some(opt), Some(custom)) => (format!("{}: {}", opt.label, custom), true),
                (Some(opt), None) => (opt.label.clone(), true),
                (None, Some(custom)) => (custom, false),
                (None, None) => return Err(format!("Unknown optionId: {opt_id}")),
            }
        } else {
            (answer_text.clone().unwrap_or_default(), false)
        };
        (item.clone(), resolved_answer, option_known)
    };

    let gate_kind = snapshot.gate_kind.as_deref();
    let mut gate_outcome = GateExecutionOutcome::default();
    match gate_kind {
        Some("live_tool_approval") => {
            let decision = resolve_live_tool_approval_decision(
                option_id.as_deref(),
                Some(resolved_answer.as_str()),
            );
            gate_outcome.next_status = Some(
                if decision == crate::chat::ApprovalDecision::DenyAndStop {
                    "canceled".to_string()
                } else {
                    "done".to_string()
                },
            );
            gate_outcome.live_decision = Some(decision);
        }
        Some("worktree_merge_approval") => {
            let action = resolve_apply_or_discard_action(option_id.as_deref(), option_known)?;
            if action == ApplyOrDiscard::Apply {
                let merge_sha = execute_worktree_merge_approval(&snapshot, req)?;
                gate_outcome.next_status = Some("done".to_string());
                gate_outcome.merge_sha = merge_sha;
                if crate::persist::stores_initialized() {
                    let _ = crate::agents::record_agent_trust_outcome_at(
                        &crate::agent_mind::agents_root(),
                        &snapshot.agent_id,
                        crate::autonomy_guard::TrustOutcome::CleanIntegration,
                        snapshot.linked_routine_id.as_deref(),
                    );
                }
            } else {
                execute_worktree_discard(&snapshot, req)?;
                gate_outcome.next_status = Some("canceled".to_string());
                if crate::persist::stores_initialized() {
                    let _ = crate::agents::record_agent_trust_outcome_at(
                        &crate::agent_mind::agents_root(),
                        &snapshot.agent_id,
                        crate::autonomy_guard::TrustOutcome::Discard,
                        snapshot.linked_routine_id.as_deref(),
                    );
                }
            }
        }
        Some("commit_approval") => {
            let action = resolve_apply_or_discard_action(option_id.as_deref(), option_known)?;
            if action == ApplyOrDiscard::Apply {
                let commit_sha = execute_commit_approval(&snapshot, req, answer_text.as_deref())?;
                gate_outcome.next_status = Some("done".to_string());
                gate_outcome.commit_sha = Some(commit_sha);
            } else {
                gate_outcome.next_status = Some("canceled".to_string());
            }
        }
        Some("campaign_launch_approval") => {
            let cid = snapshot
                .linked_campaign_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Work item is missing linkedCampaignId for campaign_launch_approval.".to_string()
                })?;
            match resolve_campaign_launch_action(option_id.as_deref(), &resolved_answer) {
                "approve_and_start" => {
                    crate::agent_campaigns::start_agent_campaign(Some(json!({ "campaignId": cid })))?;
                    gate_outcome.next_status = Some("done".to_string());
                    gate_outcome.campaign_started = true;
                }
                "keep_draft" => {
                    gate_outcome.next_status = Some("done".to_string());
                    gate_outcome.campaign_started = false;
                }
                _ => {
                    let is_idle = crate::persist::db_connection()
                        .lock()
                        .ok()
                        .and_then(|conn| {
                            crate::agent_campaigns::get_campaign_in_conn(&conn, cid)
                                .ok()
                                .flatten()
                        })
                        .is_some_and(|c| c.status == "idle");
                    if is_idle {
                        crate::agent_campaigns::delete_agent_campaign(Some(json!({ "campaignId": cid })))?;
                    } else {
                        crate::agent_campaigns::pause_agent_campaign(Some(json!({
                            "campaignId": cid,
                            "reason": "Discarded from launch approval gate."
                        })))?;
                    }
                    gate_outcome.next_status = Some("canceled".to_string());
                    gate_outcome.campaign_started = false;
                }
            }
        }
        Some("trust_ladder_promotion") => {
            let chosen = option_id.as_deref().unwrap_or("").trim();
            if crate::persist::stores_initialized() {
                if chosen.eq_ignore_ascii_case("promote") {
                    let _ = crate::agents::accept_agent_trust_promotion(&snapshot.agent_id);
                } else if chosen.eq_ignore_ascii_case("keep_current") {
                    let _ = crate::agents::decline_agent_trust_promotion(&snapshot.agent_id);
                }
            }
            gate_outcome.next_status = Some("done".to_string());
        }
        _ => {}
    }

    let (answered, summary) = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };
        if item.version != snapshot.version {
            return Err(version_conflict_error(snapshot.version, item.version));
        }
        if let Some(ref next_status) = gate_outcome.next_status {
            item.status = next_status.clone();
        } else if item.status == "needs_you" || item.status == "waiting" || item.status == "planned"
        {
            item.status = "working".to_string();
        }
        item.answer = Some(resolved_answer);
        item.selected_option_id = option_id;
        item.snooze_until_unix_ms = None;
        item.answered_at_unix_ms = Some(now);
        item.updated_at_unix_ms = now;
        item.version += 1;
        let answered = item.clone();
        save_items_store_at(root, &agent_id, &store)?;
        (answered, compute_rail_summary(&store, now))
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "answered": true,
        "item": answered,
        "summary": summary,
        "dispatched": false,
        "resumedThreadId": Value::Null,
        "mergeSha": gate_outcome.merge_sha,
        "commitSha": gate_outcome.commit_sha,
        "campaignStarted": gate_outcome.campaign_started,
    }))
}

pub fn delete_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let item_id = extract_item_id(req)?;
    let summary = {
        let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_items_store_at(root, &agent_id);
        let before = store.items.len();
        store.items.retain(|entry| entry.id != item_id);
        if store.items.len() == before {
            return Err("Work item not found.".to_string());
        }
        save_items_store_at(root, &agent_id, &store)?;
        compute_rail_summary(&store, now_ms())
    };
    emit_agent_items_changed(&agent_id, &summary);
    Ok(json!({ "deleted": true, "itemId": item_id, "summary": summary }))
}

#[tauri::command]
pub fn create_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let result = create_agent_work_item_at(&root, &req)?;
    if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
        if item.status == "needs_you" {
            notify_needs_you(&item);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn update_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let result = update_agent_work_item_at(&root, &req)?;
    if result.get("becameNeedsYou").and_then(Value::as_bool) == Some(true) {
        if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
            notify_needs_you(&item);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn answer_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let mut result = answer_agent_work_item_at(&root, &req)?;
    let resume_thread = get_field(&req, "resumeThread", "resume_thread")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
        if item.gate_kind.as_deref() == Some("live_tool_approval") {
            let decision = resolve_live_tool_approval_decision(
                item.selected_option_id.as_deref(),
                item.answer.as_deref(),
            );
            if let (Some(raw_tid), Some(req_id)) = (
                item.linked_thread_id.as_deref(),
                item.approval_request_id.as_deref(),
            ) {
                let tid = clean_tid(raw_tid);
                if !tid.is_empty() && !req_id.trim().is_empty() && !cfg!(test) {
                    crate::chat::respond_approval(tid, req_id.trim(), decision);
                    if let Some(obj) = result.as_object_mut() {
                        obj.insert("dispatched".to_string(), Value::Bool(true));
                        obj.insert("resumedThreadId".to_string(), Value::String(tid.to_string()));
                    }
                }
            }
            return Ok(result);
        }
        if item.gate_kind.is_none() {
            let positive = is_positive_work_item_decision(
                item.selected_option_id.as_deref(),
                item.answer.as_deref(),
            );
            if let Some(raw_tid) = item.linked_thread_id.as_deref() {
                let tid = clean_tid(raw_tid);
                if !tid.is_empty() && positive {
                    crate::chat::runtime::pipeline::grant_thread_proposal_approval(tid);
                }
                if !cfg!(test) && resume_thread && !tid.is_empty() && !crate::chat::is_turn_running(tid) {
                    let prompt = build_answer_resume_prompt(&item);
                    let (display_prompt, meta) = build_answer_display_and_meta(&item);
                    let _ = crate::chat::start_turn_with_display_prompt_and_meta(
                        tid,
                        Some(&item.agent_id),
                        &prompt,
                        Some(&display_prompt),
                        Vec::new(),
                        None,
                        None,
                        Some(meta),
                    );
                    if let Some(obj) = result.as_object_mut() {
                        obj.insert("dispatched".to_string(), Value::Bool(true));
                        obj.insert("resumedThreadId".to_string(), Value::String(tid.to_string()));
                    }
                }
            }
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn delete_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    delete_agent_work_item_at(&root, &req)
}
