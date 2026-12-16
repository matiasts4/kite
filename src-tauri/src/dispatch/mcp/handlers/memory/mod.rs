mod project;
mod project_write;

use super::super::cwd::resolve_mcp_default_cwd_with_context;
use super::super::handlers::ctx::open_mcp_ctx_engine;
use super::super::permissions::{
    canonicalize_or_lexical, is_mutating_project_memory_action, is_project_memory_action,
    is_readonly_memory_allowed_action, lexical_normalize_path, lookup_workspace_place_in_sqlite,
    record_mcp_policy_denial_with_thread_at, McpCallContext, ToolPermissions,
};
use super::super::{extract_text_from_cli_output, tool_result};
use serde_json::{json, Value};

pub(crate) use project::{
    execute_kite_memory_project_action_with_perms,
};
#[cfg(test)]
pub(crate) use project::execute_kite_memory_project_action;

pub(crate) fn validate_mcp_project_key_against_places(
    perms: &ToolPermissions,
    norm_pk: &str,
    cwd: Option<&str>,
) -> Result<(), String> {
    if perms.fail_closed_places {
        return Err(
            "Project rejected: unable to verify authorized agent Places for this session."
                .to_string(),
        );
    }
    if perms.authorized_roots.is_empty() {
        return Ok(());
    }
    let matches_root = perms
        .authorized_roots
        .iter()
        .any(|r| kite_ctx::derive_project_key(r) == norm_pk);
    let matches_cwd = cwd.is_some_and(|dir| {
        perms.validate_path_against_places(dir).is_ok()
            && kite_ctx::derive_project_key(std::path::Path::new(dir)) == norm_pk
    });
    if matches_root || matches_cwd {
        Ok(())
    } else {
        Err(format!(
            "Permission denied: project_key '{norm_pk}' is outside the authorized agent Places."
        ))
    }
}

pub(crate) fn resolve_mcp_project_key(args: &Value, perms: &ToolPermissions, ctx: &McpCallContext) -> String {
    if let Some(pk) = args
        .get("project_key")
        .or_else(|| args.get("projectKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return kite_ctx::normalize_project_slug(pk);
    }
    if let Some(root) = perms.authorized_roots.first() {
        return kite_ctx::derive_project_key(root);
    }
    if let Some(ws_path) = ctx
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return kite_ctx::derive_project_key(std::path::Path::new(ws_path));
    }
    std::env::current_dir()
        .ok()
        .as_deref()
        .map(kite_ctx::derive_project_key)
        .unwrap_or_else(|| "default-workspace".to_string())
}

pub(crate) fn resolve_mcp_project_key_checked(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
) -> Result<String, String> {
    if perms.fail_closed_places {
        return Err(
            "Project rejected: unable to verify authorized agent Places for this session."
                .to_string(),
        );
    }
    let cwd_opt = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(cwd) = cwd_opt {
        perms.validate_path_against_places(cwd)?;
    }
    if let Some(pk) = args
        .get("project_key")
        .or_else(|| args.get("projectKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let norm_pk = kite_ctx::normalize_project_slug(pk);
        validate_mcp_project_key_against_places(perms, &norm_pk, cwd_opt)?;
        return Ok(norm_pk);
    }
    if let Some(cwd) = cwd_opt {
        return Ok(kite_ctx::derive_project_key(std::path::Path::new(cwd)));
    }
    Ok(resolve_mcp_project_key(args, perms, ctx))
}

pub(crate) fn parse_mcp_judge_input(
    item: &Value,
    project_key: &str,
    agent_id: Option<&str>,
) -> Result<kite_ctx::JudgeRelationInput, String> {
    let judgment_id = item
        .get("judgment_id")
        .or_else(|| item.get("judgmentId"))
        .and_then(|v| {
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| v.as_i64().filter(|&n| n > 0).map(|n| n.to_string()))
        })
        .ok_or_else(|| "kite_memory judge requires non-empty 'judgment_id'.".to_string())?;
    let relation = item
        .get("relation")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "kite_memory judge requires non-empty 'relation'.".to_string())?
        .to_string();
    let reason = item
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let evidence = item
        .get("evidence")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let confidence = item.get("confidence").and_then(Value::as_f64);
    let actor = item
        .get("actor")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| agent_id.map(str::to_string));
    let model_provenance = item
        .get("model_provenance")
        .or_else(|| item.get("modelProvenance"))
        .or_else(|| item.get("model"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok(kite_ctx::JudgeRelationInput {
        judgment_id,
        relation,
        reason,
        evidence,
        confidence,
        actor,
        model_provenance,
        expected_project_key: Some(project_key.to_string()),
    })
}

pub(crate) fn authorized_mcp_project_keys(
    perms: &ToolPermissions,
    project_key: &str,
    cwd: Option<&str>,
) -> Result<Option<std::collections::HashSet<String>>, String> {
    if perms.fail_closed_places {
        return Err(
            "Project rejected: unable to verify authorized agent Places for this session."
                .to_string(),
        );
    }
    if perms.authorized_roots.is_empty() {
        return Ok(None);
    }
    let mut allowed: std::collections::HashSet<String> = perms
        .authorized_roots
        .iter()
        .map(|root| kite_ctx::derive_project_key(root))
        .collect();
    let norm_pk = kite_ctx::normalize_project_slug(project_key);
    if validate_mcp_project_key_against_places(perms, &norm_pk, cwd).is_ok() {
        allowed.insert(norm_pk);
    }
    Ok(Some(allowed))
}

pub(crate) fn verify_mcp_session_project(
    pm: &kite_ctx::ProjectMemoryStore,
    session_id: &str,
    expected_project_key: &str,
) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let sid = session_id.trim();
    if sid.is_empty() {
        return Ok(());
    }
    let owner: Option<String> = pm
        .store()
        .with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT project_key FROM pm_sessions WHERE session_id = ?1",
                    rusqlite::params![sid],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(row)
        })
        .map_err(|e| e.to_string())?;
    if let Some(owner_pk) = owner {
        if owner_pk != expected_project_key {
            return Err(format!(
                "Permission denied: session '{sid}' belongs to project '{owner_pk}', not '{expected_project_key}'."
            ));
        }
    }
    Ok(())
}


pub(crate) fn handle_memory(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    runner: &dyn Fn(&[String]) -> (i32, String),
    readonly_role: bool,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let target = args
        .get("target")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("agent");
    let agent_id = args
        .get("agent_id")
        .or_else(|| args.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(perms.agent_id.as_deref());

    if readonly_role && !is_readonly_memory_allowed_action(action) {
        let reason = format!(
            "Permission denied: read-only role cannot execute kite_memory action='{action}'."
        );
        if let Some(db_path) = audit_db_path {
            record_mcp_policy_denial_with_thread_at(
                db_path,
                perms,
                ctx.resolved_thread_id().as_deref(),
                "kite_memory",
                &reason,
            );
        }
        return tool_result(reason, true);
    }

    let is_project_memory_op =
        is_project_memory_action(action) || target.eq_ignore_ascii_case("project");
    if is_project_memory_op {
        let is_mutating_project_op = is_mutating_project_memory_action(action, target);
        if is_mutating_project_op {
            if perms.policy_for_tool("kite_memory").eq_ignore_ascii_case("ask") {
                let err = "Policy denied: tool family 'memory' is set to 'ask', and no interactive approval is available for mutating project memory actions.".to_string();
                if let Some(db_path) = audit_db_path {
                    record_mcp_policy_denial_with_thread_at(
                        db_path,
                        perms,
                        ctx.resolved_thread_id().as_deref(),
                        "kite_memory",
                        &err,
                    );
                }
                return tool_result(err, true);
            }
        }
        let pk = match resolve_mcp_project_key_checked(args, perms, ctx) {
            Ok(pk) => pk,
            Err(reason) => {
                if let Some(db_path) = audit_db_path {
                    record_mcp_policy_denial_with_thread_at(
                        db_path,
                        perms,
                        ctx.resolved_thread_id().as_deref(),
                        "kite_memory",
                        &reason,
                    );
                }
                return tool_result(reason, true);
            }
        };
        let Some(engine) = open_mcp_ctx_engine() else {
            return tool_result("Failed to open kite-ctx project memory store.", true);
        };
        let session_id = ctx.resolved_session_id();
        let effective_args = if matches!(
            action,
            "current_project" | "git_sync_export" | "git_sync_import"
        ) && args
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::trim)
            .is_none_or(str::is_empty)
        {
            let fallback_cwd = perms
                .authorized_roots
                .first()
                .map(|p| p.to_string_lossy().into_owned())
                .or_else(|| {
                    ctx.workspace_path
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
            if let Some(cwd_val) = fallback_cwd {
                let mut cloned = args.clone();
                if let Some(obj) = cloned.as_object_mut() {
                    obj.insert("cwd".to_string(), Value::String(cwd_val));
                }
                std::borrow::Cow::Owned(cloned)
            } else {
                std::borrow::Cow::Borrowed(args)
            }
        } else {
            std::borrow::Cow::Borrowed(args)
        };
        return match execute_kite_memory_project_action_with_perms(
            engine.project_memory(),
            action,
            effective_args.as_ref(),
            &pk,
            agent_id,
            session_id.as_deref(),
            perms,
        ) {
            Ok(val) => {
                if is_mutating_project_op {
                    crate::remote::schedule_context_mirror_sync_debounced();
                }
                tool_result(serde_json::to_string(&val).unwrap_or_default(), false)
            }
            Err(err) => tool_result(err, true),
        };
    }

    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "memory".to_string(),
    ];
    match action {
        "read" => {
            argv.push("read".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "add" => {
            let text = args.get("text").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if text.is_empty() {
                return tool_result("kite_memory action='add' requires non-empty 'text'.", true);
            }
            argv.push("add".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            argv.push("--text".to_string());
            argv.push(text.to_string());
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "search" => {
            let query = args.get("query").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if query.is_empty() {
                return tool_result("kite_memory action='search' requires non-empty 'query'.", true);
            }
            argv.push("search".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            argv.push("--query".to_string());
            argv.push(query.to_string());
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                argv.push("--limit".to_string());
                argv.push(limit.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "forget_fact" => {
            let Some(aid) = agent_id else {
                return tool_result("kite_memory action='forget_fact' requires agent_id.", true);
            };
            let query = args
                .get("fact_query")
                .or_else(|| args.get("factQuery"))
                .or_else(|| args.get("query"))
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            match crate::agent_mind::home::forget_memory_fact_at(
                &crate::agent_mind::agents_root(),
                aid,
                query,
            ) {
                Ok(res) => tool_result(serde_json::to_string(&res).unwrap_or_default(), false),
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "write_topic" => {
            let Some(aid) = agent_id else {
                return tool_result("kite_memory action='write_topic' requires agent_id.", true);
            };
            let slug = args
                .get("slug")
                .or_else(|| args.get("topic"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            match crate::agent_mind::home::write_agent_memory_topic_from_agent_at(
                &crate::agent_mind::agents_root(),
                aid,
                slug,
                content,
            ) {
                Ok(crate::agent_mind::home::AgentTopicWriteOutcome::Committed(doc)) => {
                    tool_result(serde_json::to_string(&doc).unwrap_or_default(), false)
                }
                Ok(crate::agent_mind::home::AgentTopicWriteOutcome::Staged(pending)) => {
                    tool_result(
                        json!({
                            "staged": true,
                            "pendingWriteId": pending.id,
                            "summary": pending.summary,
                        })
                        .to_string(),
                        false,
                    )
                }
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "list_topics" => {
            let Some(aid) = agent_id else {
                return tool_result("kite_memory action='list_topics' requires agent_id.", true);
            };
            match crate::agent_mind::home::list_agent_memory_topics_at(
                &crate::agent_mind::agents_root(),
                aid,
            ) {
                Ok(topics) => tool_result(
                    json!({ "agentId": aid, "topics": topics }).to_string(),
                    false,
                ),
                Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
            }
        }
        "list_learned" => {
            let Some(aid) = agent_id else {
                return tool_result("kite_memory action='list_learned' requires agent_id.", true);
            };
            let clean_aid = aid.trim();
            if clean_aid.is_empty()
                || clean_aid.len() > 128
                || clean_aid == "."
                || clean_aid == ".."
                || clean_aid.contains("..")
                || clean_aid.contains('/')
                || clean_aid.contains('\\')
                || clean_aid.contains(':')
            {
                return tool_result("agent_data_unsafe: Invalid agent_id for list_learned.", true);
            }
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize);
            let path = crate::agent_mind::agents_root()
                .join(clean_aid)
                .join("learned.json");
            let store_val: Value = match std::fs::symlink_metadata(&path) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => json!({}),
                Err(err) => {
                    return tool_result(format!("agent_data_unreadable: {err}"), true);
                }
                Ok(meta) if !meta.file_type().is_file() => {
                    return tool_result("agent_data_unsafe: learned.json is not a regular file.", true);
                }
                Ok(_) => match std::fs::read_to_string(&path) {
                    Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|_| json!({})),
                    Err(err) => {
                        return tool_result(format!("agent_data_unreadable: {err}"), true);
                    }
                },
            };
            let mut entries = store_val
                .get("entries")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            entries.sort_by(|a, b| {
                let ap = a.get("pinned").and_then(Value::as_bool).unwrap_or(false);
                let bp = b.get("pinned").and_then(Value::as_bool).unwrap_or(false);
                let al = a.get("lastSeenAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
                let bl = b.get("lastSeenAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
                bp.cmp(&ap).then_with(|| bl.cmp(&al))
            });
            let mut active_count = 0usize;
            let mut pending_review_count = 0usize;
            let mut dismissed_count = 0usize;
            let mut from_odd_count = 0usize;
            let mut from_prompt_count = 0usize;
            let mut from_manual_count = 0usize;
            let mut pinned_count = 0usize;
            let mut recent_entries: Vec<Value> = Vec::new();
            for entry in &entries {
                let status = entry.get("status").and_then(Value::as_str).unwrap_or("");
                match status {
                    "active" => {
                        active_count += 1;
                        if recent_entries.len() < 3 {
                            recent_entries.push(entry.clone());
                        }
                    }
                    "pending_review" => pending_review_count += 1,
                    "dismissed" => dismissed_count += 1,
                    _ => {}
                }
                if status != "dismissed" {
                    match entry.get("sourceKind").and_then(Value::as_str).unwrap_or("") {
                        "odd" => from_odd_count += 1,
                        "prompt" => from_prompt_count += 1,
                        "manual" => from_manual_count += 1,
                        _ => {}
                    }
                    if entry.get("pinned").and_then(Value::as_bool).unwrap_or(false) {
                        pinned_count += 1;
                    }
                }
            }
            let summary = json!({
                "agentId": clean_aid,
                "activeCount": active_count,
                "pendingReviewCount": pending_review_count,
                "dismissedCount": dismissed_count,
                "fromOddCount": from_odd_count,
                "fromPromptCount": from_prompt_count,
                "fromManualCount": from_manual_count,
                "pinnedCount": pinned_count,
                "lastOddSyncUnixMs": store_val.get("lastOddSyncUnixMs").cloned().unwrap_or(Value::Null),
                "recentEntries": recent_entries,
            });
            if let Some(max) = limit {
                entries.truncate(max);
            }
            tool_result(
                json!({ "agentId": clean_aid, "entries": entries, "summary": summary }).to_string(),
                false,
            )
        }
        other => tool_result(
            format!("Unknown kite_memory action '{other}'. Expected: read, add, search, forget_fact, write_topic, list_topics, list_learned, save_observation, search_project, get_observation, project_context, relate, pin, review_queue, mark_reviewed, session_summary."),
            true,
        ),
    }
}
