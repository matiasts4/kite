use super::super::permissions::{
    is_readonly_skill_allowed_action, record_mcp_policy_denial_with_thread_at, McpCallContext,
    ToolPermissions,
};
use super::super::{extract_text_from_cli_output, tool_result};
use serde_json::{json, Value};

pub(crate) fn normalize_agent_scoped_req(
    args: &Value,
    perms: &ToolPermissions,
) -> serde_json::Map<String, Value> {
    let mut map = args.as_object().cloned().unwrap_or_default();
    let has_agent_id = map
        .get("agentId")
        .or_else(|| map.get("agent_id"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if let Some(aid) = map
        .get("agentId")
        .or_else(|| map.get("agent_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            if !has_agent_id {
                perms
                    .agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            } else {
                None
            }
        })
    {
        map.insert("agentId".to_string(), Value::String(aid));
    }
    map
}

#[cfg(test)]
pub(crate) fn call_kite_agent_items_at(
    root: &std::path::Path,
    args: &Value,
    perms: &ToolPermissions,
) -> Value {
    call_kite_agent_items_with_context_at(root, args, perms, &McpCallContext::default())
}

pub(crate) fn call_kite_agent_items_with_context_at(
    root: &std::path::Path,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut map = normalize_agent_scoped_req(args, perms);
    if action == "create" {
        let has_linked_thread = map
            .get("linkedThreadId")
            .or_else(|| map.get("linked_thread_id"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_linked_thread {
            if let Some(tid) = ctx.resolved_thread_id() {
                map.insert("linkedThreadId".to_string(), Value::String(tid));
            }
        }
    }
    let req = Value::Object(map);
    let res = match action {
        "list" => crate::agent_items::list_agent_work_items_at(root, &req),
        "create" => crate::agent_items::create_agent_work_item_at(root, &req),
        "update" => crate::agent_items::update_agent_work_item_at(root, &req),
        "answer" => crate::agent_items::answer_agent_work_item_at(root, &req),
        "list_work_links" => crate::agent_items::list_agent_work_links_at(root, &req),
        "list_journal" => {
            let aid = req
                .get("agentId")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if aid.is_empty() {
                Err("kite_agent_items action='list_journal' requires agent_id.".to_string())
            } else {
                let month = req
                    .get("month")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let limit = req
                    .get("limit")
                    .and_then(Value::as_u64)
                    .map(|n| n as usize)
                    .unwrap_or(50)
                    .clamp(1, 200);
                let fetch_limit = if month.is_some() { 200 } else { limit };
                crate::agent_mind::journal::list_agent_journal_entries_at(root, aid, fetch_limit)
                    .map(|mut entries| {
                        if let Some(m) = month {
                            entries.retain(|e| e.month == m);
                            entries.truncate(limit);
                        }
                        json!({
                            "ok": true,
                            "agentId": aid,
                            "month": month,
                            "entries": entries,
                        })
                    })
                    .map_err(|err| err.message)
            }
        }
        other => Err(format!(
            "Unknown kite_agent_items action '{other}'. Expected: list, create, update, answer, list_work_links, list_journal."
        )),
    };
    match res {
        Ok(val) => tool_result(val.to_string(), false),
        Err(msg) => tool_result(msg, true),
    }
}

pub(crate) fn call_kite_agent_suggest_at(
    root: &std::path::Path,
    args: &Value,
    perms: &ToolPermissions,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut map = normalize_agent_scoped_req(args, perms);
    if map.get("suggestionId").is_none() {
        if let Some(sid) = map
            .get("suggestion_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        {
            map.insert("suggestionId".to_string(), Value::String(sid));
        }
    }
    let req = Value::Object(map);
    let res = match action {
        "list" => crate::agent_suggestions::list_agent_suggestions_at(root, &req),
        "create" => crate::agent_suggestions::create_agent_suggestion_at(root, &req),
        "update" => crate::agent_suggestions::update_agent_suggestion_at(root, &req),
        "resolve" => crate::agent_suggestions::resolve_agent_suggestion_at(root, &req),
        "delete" => crate::agent_suggestions::delete_agent_suggestion_at(root, &req),
        "dismiss" => crate::agent_suggestions::dismiss_agent_suggestion_at(root, &req),
        other => Err(format!(
            "Unknown kite_agent_suggest action '{other}'. Expected: list, create, update, resolve, delete, dismiss."
        )),
    };
    match res {
        Ok(val) => tool_result(val.to_string(), false),
        Err(msg) => tool_result(msg, true),
    }
}


pub(crate) fn handle_skill(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    readonly_role: bool,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if readonly_role && !is_readonly_skill_allowed_action(action) {
        let reason = format!(
            "Permission denied: read-only role cannot execute kite_skill action='{action}'."
        );
        if let Some(db_path) = audit_db_path {
            record_mcp_policy_denial_with_thread_at(
                db_path,
                perms,
                ctx.resolved_thread_id().as_deref(),
                "kite_skill",
                &reason,
            );
        }
        return tool_result(reason, true);
    }
    let Some(aid) = args
        .get("agent_id")
        .or_else(|| args.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(perms.agent_id.as_deref())
    else {
        return tool_result("kite_skill requires agent_id.", true);
    };
    let root = crate::agent_mind::agents_root();
    let actor = match args
        .get("actor")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("agent")
    {
        "review" => "review",
        _ => "agent",
    };
    let reason = args
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match action {
        "list" => match crate::agent_mind::skills::list_agent_skills_at(&root, aid) {
            Ok(res) => tool_result(res.to_string(), false),
            Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
        },
        "view" => {
            let skill_id = args
                .get("id")
                .or_else(|| args.get("skill_id"))
                .or_else(|| args.get("skillId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if skill_id.is_empty() {
                return tool_result("kite_skill action='view' requires 'id'.", true);
            }
            let home = kite_ctx::resolve_home_dir();
            match crate::agent_mind::skills::view_skill_at(
                &root,
                aid,
                skill_id,
                &perms.authorized_roots,
                &home,
            ) {
                Ok(res) => {
                    if let Some(tid) = ctx.resolved_thread_id() {
                        crate::agent_mind::skills::record_thread_skill_viewed(&tid, skill_id);
                    }
                    tool_result(res.to_string(), false)
                }
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "create" => {
            let skill_id = args
                .get("id")
                .or_else(|| args.get("skill_id"))
                .or_else(|| args.get("skillId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let content = args.get("content").and_then(Value::as_str).unwrap_or("");
            match crate::agent_mind::skills::create_skill_package_at(
                &root, aid, skill_id, content, actor, reason,
            ) {
                Ok(outcome) => tool_result(
                    serde_json::to_string(&outcome).unwrap_or_default(),
                    false,
                ),
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "patch" => {
            let skill_id = args
                .get("id")
                .or_else(|| args.get("skill_id"))
                .or_else(|| args.get("skillId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let content = args.get("content").and_then(Value::as_str).unwrap_or("");
            match crate::agent_mind::skills::patch_skill_package_at(
                &root, aid, skill_id, content, actor, reason,
            ) {
                Ok(outcome) => tool_result(
                    serde_json::to_string(&outcome).unwrap_or_default(),
                    false,
                ),
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "archive" => {
            let skill_id = args
                .get("id")
                .or_else(|| args.get("skill_id"))
                .or_else(|| args.get("skillId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            match crate::agent_mind::skills::archive_skill_at(
                &root, aid, skill_id, actor, reason,
            ) {
                Ok(res) => tool_result(res.to_string(), false),
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "history" => {
            let skill_id = args
                .get("id")
                .or_else(|| args.get("skill_id"))
                .or_else(|| args.get("skillId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(50);
            let dir = crate::agent_mind::skills::agent_skills_dir(&root, aid);
            match kite_ctx::list_skill_ledger(&dir, skill_id, limit) {
                Ok(entries) => tool_result(
                    json!({ "agentId": aid, "skillId": skill_id, "entries": entries })
                        .to_string(),
                    false,
                ),
                Err(err) => tool_result(err.to_string(), true),
            }
        }
        "rollback" => {
            let entry_id = args
                .get("entry_id")
                .or_else(|| args.get("entryId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let mode = match args
                .get("mode")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("revert_entry_change")
            {
                "restore_entry_snapshot" | "snapshot" => {
                    kite_ctx::RollbackMode::RestoreEntrySnapshot
                }
                _ => kite_ctx::RollbackMode::RevertEntryChange,
            };
            match crate::agent_mind::skills::rollback_skill_ledger_entry_at(
                &root, aid, entry_id, mode, actor,
            ) {
                Ok(res) => tool_result(res.to_string(), false),
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        other => tool_result(
            format!("Unknown kite_skill action '{other}'. Expected: list, view, create, patch, archive, history, rollback."),
            true,
        ),
    }
}

pub(crate) fn handle_diff(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "diff".to_string(),
    ];
    match action {
        "status" => {
            argv.push("status".to_string());
            if let Some(ws) = args.get("workspace_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
        }
        "file_diff" => {
            let Some(path) = args.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_diff file_diff requires non-empty 'path'.", true);
            };
            argv.push("file_diff".to_string());
            argv.push("--path".to_string());
            argv.push(path.to_string());
            if let Some(ws) = args.get("workspace_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
            if args.get("staged").and_then(Value::as_bool) == Some(true) {
                argv.push("--staged".to_string());
            }
        }
        other => {
            return tool_result(
                format!("Unknown kite_diff action '{other}'. Expected: status, file_diff."),
                true,
            );
        }
    }
    let (code, output) = runner(&argv);
    tool_result(extract_text_from_cli_output(&output), code != 0)
}

fn compact_show_mcp_receipt(raw_text: &str) -> String {
    let Ok(parsed) = serde_json::from_str::<Value>(raw_text) else {
        return raw_text.to_string();
    };
    let Some(obj) = parsed.as_object() else {
        return raw_text.to_string();
    };
    let Some(view) = obj.get("view").and_then(Value::as_object) else {
        return raw_text.to_string();
    };
    let mut receipt = serde_json::Map::new();
    receipt.insert("ok".to_string(), Value::Bool(true));
    for key in ["pane", "title", "threadId", "placement", "version", "versionCount"] {
        if let Some(v) = view.get(key) {
            receipt.insert(key.to_string(), v.clone());
        }
    }
    if let Some(sk) = obj.get("surfaceKind").or_else(|| view.get("surfaceKind")) {
        receipt.insert("surfaceKind".to_string(), sk.clone());
    }
    if let Some(closed) = obj.get("closed").or_else(|| view.get("closed")) {
        receipt.insert("closed".to_string(), closed.clone());
    }
    for key in ["updated", "message", "blueprintPath", "browserUrl", "liveSync", "notice"] {
        if let Some(v) = obj.get(key) {
            if !v.is_null() {
                receipt.insert(key.to_string(), v.clone());
            }
        }
    }
    serde_json::to_string_pretty(&Value::Object(receipt)).unwrap_or_else(|_| raw_text.to_string())
}

pub(crate) fn handle_show(
    args: &Value,
    ctx: &McpCallContext,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    if crate::show_canvas::store::read_agent_ui_mode()
        == kite_show::surface::mode::AgentUiMode::Off
    {
        return tool_result(
            "Inline Agent UI is turned off in Settings -> Chat (Agent UI: Off). Respond in plain text or Markdown instead.",
            true,
        );
    }
    let mut payload = match args.as_object() {
        Some(obj) => obj.clone(),
        None => {
            return tool_result("at /: kite_show arguments must be a JSON object", true);
        }
    };
    let explicit_tid = payload
        .get("thread_id")
        .or_else(|| payload.get("threadId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
        .map(str::to_string);
    let resolved_tid = explicit_tid.or_else(|| {
        ctx.resolved_thread_id()
            .filter(|s| !s.eq_ignore_ascii_case("default"))
    });
    if let Some(tid) = resolved_tid.as_deref() {
        payload.insert("threadId".to_string(), Value::String(tid.to_string()));
    } else {
        payload.remove("threadId");
        payload.remove("thread_id");
    }
    let payload_val = Value::Object(payload.clone());
    if let Err(err) = crate::show_canvas::validation::validate_view_input(&payload_val) {
        return tool_result(err, true);
    }
    let payload_str =
        serde_json::to_string(&payload_val).unwrap_or_else(|_| "{}".to_string());
    let argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "show".to_string(),
        "upsert".to_string(),
        "--payload".to_string(),
        payload_str,
    ];
    let (code, output) = runner(&argv);
    let extracted = extract_text_from_cli_output(&output);
    if code == 0 {
        return tool_result(compact_show_mcp_receipt(&extracted), false);
    }
    let is_offline = extracted.contains("runtime_offline") || extracted.trim().is_empty();
    if is_offline {
        let mut offline_payload = payload;
        offline_payload.insert(
            "threadId".to_string(),
            Value::String(resolved_tid.unwrap_or_else(|| "default".to_string())),
        );
        let offline_val = Value::Object(offline_payload);
        return match crate::show_canvas::store::upsert_view(&offline_val) {
            Ok(res) => {
                let mut val = serde_json::to_value(&res).unwrap_or_else(|_| json!({}));
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("liveSync".to_string(), Value::Bool(false));
                    obj.insert(
                        "notice".to_string(),
                        Value::String(
                            "Saved offline to surface store; live inline UI was not notified because the Kite desktop runtime is offline.".to_string(),
                        ),
                    );
                }
                let text = serde_json::to_string_pretty(&val)
                    .unwrap_or_else(|_| res.message.clone());
                tool_result(compact_show_mcp_receipt(&text), false)
            }
            Err(err) => tool_result(err, true),
        };
    }
    tool_result(extracted, true)
}
