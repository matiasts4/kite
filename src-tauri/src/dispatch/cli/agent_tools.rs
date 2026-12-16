use std::path::{Path, PathBuf};
use std::time::Duration;
use kite_ctx::{ContextEngine, ContextScope, ReadMode};
use serde_json::{json, Value};
use super::AgentToolCommand;

pub(crate) fn execute_ctx_fold_status(
    engine: &ContextEngine,
    session_id: Option<&str>,
) -> Result<Value, String> {
    let sid = session_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    let state_opt = kite_ctx::load_fold_state(engine.store(), sid).map_err(|e| e.to_string())?;
    let Some(state) = state_opt else {
        return Ok(json!({
            "sessionId": sid,
            "found": false,
            "status": format!("Fold status: no fold state recorded for session '{sid}'."),
            "activeBlocks": 0,
            "totalBlocks": 0,
            "tokensCompressed": 0,
            "blocks": [],
        }));
    };
    let status = kite_ctx::format_fold_status(&state, &[], &kite_ctx::FoldConfig::default());
    let active_blocks = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline)
        .count();
    let blocks: Vec<Value> = state
        .blocks
        .iter()
        .map(|b| {
            json!({
                "blockId": b.block_id,
                "tier": b.tier,
                "topic": b.topic,
                "active": b.active,
                "restoredInline": b.restored_inline,
                "ccrHash": b.ccr_hash,
                "messageCount": b.effective_message_ids.len(),
            })
        })
        .collect();
    Ok(json!({
        "sessionId": sid,
        "found": true,
        "status": status,
        "activeBlocks": active_blocks,
        "totalBlocks": state.blocks.len(),
        "tokensCompressed": state.tokens_compressed,
        "blocks": blocks,
    }))
}

pub(crate) fn execute_ctx_fold_restore(
    engine: &ContextEngine,
    session_id: &str,
    block_id: &str,
    to_file: bool,
    out_dir: Option<&Path>,
) -> Result<Value, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Err("kite_ctx fold_restore requires non-empty 'session_id'.".to_string());
    }
    let bid = block_id.trim();
    if bid.is_empty() {
        return Err("kite_ctx fold_restore requires non-empty 'block_id'.".to_string());
    }
    let mut state = kite_ctx::load_fold_state(engine.store(), sid)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("No fold state recorded for session '{sid}'."))?;
    if to_file {
        let target_dir = out_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-restores"));
        let receipt = kite_ctx::decompress_block_to_file(&state, bid, engine.ccr(), &target_dir)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "mode": "to_file",
            "sessionId": sid,
            "blockId": receipt.block_id,
            "path": receipt.path.to_string_lossy(),
            "lineCount": receipt.line_count,
            "tokenCount": receipt.token_count,
            "ccrHash": receipt.ccr_hash,
        }))
    } else {
        let block =
            kite_ctx::restore_block_inline(&mut state, bid).map_err(|e| e.to_string())?;
        kite_ctx::save_fold_state(engine.store(), sid, None, &state)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "mode": "inline",
            "sessionId": sid,
            "blockId": block.block_id,
            "tier": block.tier,
            "topic": block.topic,
            "ccrHash": block.ccr_hash,
            "restoredInline": block.restored_inline,
        }))
    }
}

pub(crate) fn execute_ctx_cache_report(
    engine: &ContextEngine,
    session_id: Option<&str>,
    full: bool,
) -> Result<Value, String> {
    if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
        let report = engine
            .cache_ledger()
            .build_session_report(sid, &kite_ctx::PriceProfile::default())
            .map_err(|e| e.to_string())?;
        let text = kite_ctx::format_cache_report_text(&report, full);
        Ok(json!({
            "scope": "session",
            "sessionId": sid,
            "text": text,
            "report": report,
        }))
    } else {
        let summary = engine
            .cache_ledger()
            .build_global_summary()
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "scope": "global",
            "summary": summary,
        }))
    }
}

pub(crate) fn execute_ctx_read_original_image(
    engine: &ContextEngine,
    hash: &str,
    to_file: bool,
    out_dir: Option<&Path>,
) -> Result<Value, String> {
    let trimmed = hash.trim();
    if trimmed.is_empty() {
        return Err("kite_ctx read_original_image requires non-empty 'hash'.".to_string());
    }
    let entry = engine
        .ccr()
        .retrieve(trimmed)
        .map_err(|e| e.to_string())?;
    let mime = entry
        .original_text
        .strip_prefix("data:")
        .and_then(|rest| rest.split(';').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream")
        .to_string();
    if to_file {
        let target_dir = out_dir
            .map(Path::to_path_buf)
            .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-restores"));
        std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        let short_hash: String = trimmed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect();
        let safe_id = if short_hash.is_empty() { "image" } else { &short_hash };
        let out_path = target_dir.join(format!("kite-original-image-{safe_id}.txt"));
        std::fs::write(&out_path, entry.original_text.as_bytes()).map_err(|e| e.to_string())?;
        return Ok(json!({
            "mode": "to_file",
            "hash": entry.hash,
            "mime": mime,
            "bytes": entry.original_text.len(),
            "preview": entry.compressed_preview,
            "path": out_path.to_string_lossy(),
            "sourceTool": kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
        }));
    }
    Ok(json!({
        "mode": "inline",
        "hash": entry.hash,
        "mime": mime,
        "bytes": entry.original_text.len(),
        "preview": entry.compressed_preview,
        "dataUri": entry.original_text,
        "sourceTool": kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
    }))
}

pub fn tool_family_for_command(cmd: &AgentToolCommand) -> &'static str {
    match cmd {
        AgentToolCommand::TasksList { .. }
        | AgentToolCommand::TasksGet { .. }
        | AgentToolCommand::TasksCreate { .. }
        | AgentToolCommand::TasksUpdate { .. }
        | AgentToolCommand::TasksMoveState { .. } => "tasks",
        AgentToolCommand::CtxReadCompact { .. }
        | AgentToolCommand::CtxSearch { .. }
        | AgentToolCommand::CtxSharePut { .. }
        | AgentToolCommand::CtxShareGet { .. }
        | AgentToolCommand::CtxCcrRetrieve { .. } => "ctx",
        AgentToolCommand::DiffStatus { .. } | AgentToolCommand::DiffFile { .. } => "diff",
        AgentToolCommand::Browser { .. } => "browser",
        AgentToolCommand::Android { .. } => "android",
        AgentToolCommand::Show { .. } => "show",
        AgentToolCommand::MemorySaveObservation { .. }
        | AgentToolCommand::MemorySearchProject { .. }
        | AgentToolCommand::MemoryGetObservation { .. }
        | AgentToolCommand::MemoryProjectContext { .. }
        | AgentToolCommand::MemoryRelate { .. }
        | AgentToolCommand::MemoryPin { .. }
        | AgentToolCommand::MemoryReviewQueue { .. }
        | AgentToolCommand::MemoryMarkReviewed { .. }
        | AgentToolCommand::MemorySessionSummary { .. } => "memory",
    }
}

fn describe_agent_tool_command(cmd: &AgentToolCommand) -> String {
    match cmd {
        AgentToolCommand::TasksList {
            state,
            label,
            project,
            odd_path,
            ..
        } => format!(
            "kite_tasks.list (state={}, label={}, project={}, odd={})",
            state.as_deref().unwrap_or("*"),
            label.as_deref().unwrap_or("*"),
            project.as_deref().unwrap_or("*"),
            odd_path.as_deref().unwrap_or("*")
        ),
        AgentToolCommand::TasksGet { id } => format!("kite_tasks.get id={id}"),
        AgentToolCommand::TasksCreate { title, state, .. } => format!(
            "kite_tasks.create title=\"{}\" state={}",
            title.chars().take(80).collect::<String>(),
            state.as_deref().unwrap_or("To Do")
        ),
        AgentToolCommand::TasksUpdate { id, state, .. } => format!(
            "kite_tasks.update id={id} state={}",
            state.as_deref().unwrap_or("-")
        ),
        AgentToolCommand::TasksMoveState { id, state } => {
            format!("kite_tasks.move_state id={id} -> {state}")
        }
        AgentToolCommand::CtxReadCompact { path, mode } => {
            format!("kite_ctx.read path={path} mode={mode}")
        }
        AgentToolCommand::CtxSearch { query, path, .. } => format!(
            "kite_ctx.search query=\"{}\" path={}",
            query.chars().take(60).collect::<String>(),
            path.as_deref().unwrap_or(".")
        ),
        AgentToolCommand::CtxSharePut { key, scope, .. } => format!(
            "kite_ctx.share_put key={key} scope={}",
            scope.as_deref().unwrap_or("session")
        ),
        AgentToolCommand::CtxShareGet { key, scope, .. } => format!(
            "kite_ctx.share_get key={key} scope={}",
            scope.as_deref().unwrap_or("session")
        ),
        AgentToolCommand::CtxCcrRetrieve { hash, .. } => format!("kite_ctx.retrieve hash={hash}"),
        AgentToolCommand::DiffStatus { workspace_id } => format!(
            "kite_diff.status workspace={}",
            workspace_id.as_deref().unwrap_or("default")
        ),
        AgentToolCommand::DiffFile { path, staged, .. } => {
            format!("kite_diff.file path={path} staged={staged}")
        }
        AgentToolCommand::Browser { payload_json } => {
            let parsed = serde_json::from_str::<Value>(payload_json).ok();
            let act = parsed
                .as_ref()
                .and_then(|v| v.get("action"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let target = parsed
                .as_ref()
                .and_then(|v| {
                    v.get("url")
                        .or_else(|| v.get("surfaceId"))
                        .or_else(|| v.get("surface_id"))
                        .or_else(|| v.get("intent"))
                        .and_then(Value::as_str)
                })
                .unwrap_or("");
            if target.is_empty() {
                format!("kite_browser.{act}")
            } else {
                format!(
                    "kite_browser.{act} target={}",
                    target.chars().take(80).collect::<String>()
                )
            }
        }
        AgentToolCommand::Android { payload_json } => {
            let parsed = serde_json::from_str::<Value>(payload_json).ok();
            let act = parsed
                .as_ref()
                .and_then(|v| v.get("action"))
                .and_then(Value::as_str)
                .unwrap_or("unknown");
            let target = parsed
                .as_ref()
                .and_then(|v| {
                    v.get("package")
                        .or_else(|| v.get("device"))
                        .or_else(|| v.get("deviceSerial"))
                        .or_else(|| v.get("avd"))
                        .or_else(|| v.get("intent"))
                        .and_then(Value::as_str)
                })
                .unwrap_or("");
            if target.is_empty() {
                format!("kite_android.{act}")
            } else {
                format!(
                    "kite_android.{act} target={}",
                    target.chars().take(80).collect::<String>()
                )
            }
        }
        AgentToolCommand::Show { action, payload_json } => {
            let pane = serde_json::from_str::<Value>(payload_json)
                .ok()
                .and_then(|v| v.get("pane").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            if pane.is_empty() {
                format!("kite_show.{action}")
            } else {
                format!("kite_show.{action} pane={pane}")
            }
        }
        AgentToolCommand::MemorySaveObservation {
            title,
            obs_type,
            project_key,
            ..
        } => format!(
            "kite_memory.save_observation project={} type={} title=\"{}\"",
            project_key.as_deref().unwrap_or("auto"),
            obs_type.as_deref().unwrap_or("note"),
            title.as_deref().unwrap_or("(auto)").chars().take(60).collect::<String>()
        ),
        AgentToolCommand::MemorySearchProject {
            query,
            project_key,
            ..
        } => format!(
            "kite_memory.search_project project={} query=\"{}\"",
            project_key.as_deref().unwrap_or("auto"),
            query.as_deref().unwrap_or("").chars().take(60).collect::<String>()
        ),
        AgentToolCommand::MemoryGetObservation { id, project_key } => format!(
            "kite_memory.get_observation id={id} project={}",
            project_key.as_deref().unwrap_or("auto")
        ),
        AgentToolCommand::MemoryProjectContext {
            max_chars,
            project_key,
        } => format!(
            "kite_memory.project_context project={} max_chars={max_chars}",
            project_key.as_deref().unwrap_or("auto")
        ),
        AgentToolCommand::MemoryRelate {
            source_id,
            target_id,
            relation,
            ..
        } => format!("kite_memory.relate {source_id}->{target_id} ({relation})"),
        AgentToolCommand::MemoryPin { id, pinned, .. } => {
            format!("kite_memory.pin id={id} pinned={pinned}")
        }
        AgentToolCommand::MemoryReviewQueue { project_key, .. } => format!(
            "kite_memory.review_queue project={}",
            project_key.as_deref().unwrap_or("auto")
        ),
        AgentToolCommand::MemoryMarkReviewed { id, project_key } => format!(
            "kite_memory.mark_reviewed id={id} project={}",
            project_key.as_deref().unwrap_or("auto")
        ),
        AgentToolCommand::MemorySessionSummary {
            session_id,
            project_key,
            ..
        } => format!(
            "kite_memory.session_summary project={} session={}",
            project_key.as_deref().unwrap_or("auto"),
            session_id.as_deref().unwrap_or("auto")
        ),
    }
}

pub fn check_agent_tool_policy_with_context(
    agent_id: Option<&str>,
    family: &str,
    ctx: &crate::autonomy::AutonomyContext<'_>,
) -> Result<&'static str, String> {
    let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("allow");
    };
    let cfg = crate::agents::load_agent_autonomy_config(aid);
    let decision = cfg
        .tool_policies
        .get(family)
        .map(String::as_str)
        .and_then(crate::agents::normalize_tool_policy_value)
        .unwrap_or_else(|| crate::agents::default_policy_for_family(family));
    let res = crate::autonomy::resolve_effective_autonomy(
        ctx,
        &crate::autonomy::AutonomyAction::AgentToolFamily {
            family: family.to_string(),
            policy: decision.to_string(),
        },
    );
    crate::autonomy::record_autonomy_gate_event(&res, ctx.provider);
    match res.outcome {
        crate::autonomy::AutonomyOutcome::Allow => Ok("allow"),
        crate::autonomy::AutonomyOutcome::Ask => Err(format!("Policy denied: {}", res.reason)),
        crate::autonomy::AutonomyOutcome::Deny => {
            if res.reason.starts_with("Policy denied") {
                Err(res.reason)
            } else {
                Err(format!("Policy denied: {}", res.reason))
            }
        }
    }
}

pub fn check_agent_tool_policy(
    agent_id: Option<&str>,
    family: &str,
    _approved: bool,
) -> Result<&'static str, String> {
    let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("allow");
    };
    let agent_opt = crate::persist::list_agents_snapshot()
        .into_iter()
        .find(|a| a.id == aid);
    let (agent_mode_owned, agent_provider_owned) = match agent_opt {
        Some(agent) => (
            agent
                .default_mode
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty()),
            Some(agent.engine.trim().to_string()).filter(|e| !e.is_empty()),
        ),
        // Unregistered/synthetic agent IDs default to supervised (matching agent_mind/memory.rs).
        None => (Some("supervised".to_string()), None),
    };
    let global_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode()
        .to_string();
    let ctx = crate::autonomy::AutonomyContext {
        estop_active: crate::estop::is_estop_active(),
        provider: agent_provider_owned.as_deref(),
        agent_default_mode: agent_mode_owned.as_deref(),
        global_default_mode: Some(global_mode.as_str()),
        ..Default::default()
    };
    check_agent_tool_policy_with_context(Some(aid), family, &ctx)
}

fn is_read_only_agent_tool_call(tool_name: &str, detail: &str) -> bool {
    let tool = tool_name.trim().to_ascii_lowercase();
    if matches!(
        tool.as_str(),
        "kite_ctx" | "kite_batch_search" | "kite_outline" | "kite_read_slices" | "kite_diff"
    ) {
        return true;
    }
    let op = detail.trim().to_ascii_lowercase();
    let head = op.split_whitespace().next().unwrap_or("");
    let verb = head.rsplit('.').next().unwrap_or(head);
    if tool == "kite_tasks" {
        return matches!(verb, "list" | "get");
    }
    if tool == "kite_memory" {
        return matches!(
            verb,
            "read"
                | "search"
                | "search_project"
                | "project_context"
                | "get_observation"
                | "review_queue"
                | "list_topics"
                | "list_learned"
                | "current_project"
                | "timeline"
                | "list_projects"
                | "list_conflicts"
                | "pending_judgments"
                | "search_prompts"
                | "suggest_topic_key"
                | "doctor"
        );
    }
    matches!(
        verb,
        "list"
            | "read"
            | "get"
            | "status"
            | "search"
            | "read_compact"
            | "file_diff"
            | "discover"
            | "snapshot"
            | "logs"
            | "errors"
            | "view"
            | "digest"
            | "list_slices"
            | "list_topics"
    )
}

pub fn check_agent_tool_policy_interactive(
    agent_id: Option<&str>,
    thread_id: Option<&str>,
    family: &str,
    tool_name: &str,
    detail: &str,
) -> Result<&'static str, String> {
    let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok("allow");
    };
    let cfg = crate::agents::load_agent_autonomy_config(aid);
    let decision = cfg
        .tool_policies
        .get(family)
        .map(String::as_str)
        .and_then(crate::agents::normalize_tool_policy_value)
        .unwrap_or_else(|| crate::agents::default_policy_for_family(family));

    let clean_tid = thread_id
        .map(str::trim)
        .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
        .filter(|s| !s.is_empty());
    let snap = clean_tid.map(crate::chat::runtime::pipeline::load_thread_autonomy_snapshot);
    let agent_opt = crate::persist::list_agents_snapshot()
        .into_iter()
        .find(|a| a.id == aid);
    let (agent_mode_owned, agent_provider_owned) = match agent_opt {
        Some(agent) => (
            agent
                .default_mode
                .map(|m| m.trim().to_string())
                .filter(|m| !m.is_empty()),
            Some(agent.engine.trim().to_string()).filter(|e| !e.is_empty()),
        ),
        None => (Some("supervised".to_string()), None),
    };
    let global_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode()
        .to_string();
    let provider_opt = snap
        .as_ref()
        .map(|s| s.provider.trim())
        .filter(|s| !s.is_empty())
        .or(agent_provider_owned.as_deref());
    let routine_mode_opt = snap.as_ref().and_then(|s| s.routine_mode.as_deref());
    let thread_mode_opt = snap
        .as_ref()
        .map(|s| s.thread_mode.trim())
        .filter(|s| !s.is_empty());
    let thread_mode_source_opt = snap
        .as_ref()
        .and_then(|s| s.thread_mode_source.as_deref());
    let parent_thread_mode_opt = snap
        .as_ref()
        .and_then(|s| s.parent_thread_mode.as_deref());

    let ctx = crate::autonomy::AutonomyContext {
        estop_active: crate::estop::is_estop_active(),
        provider: provider_opt,
        routine_mode: routine_mode_opt,
        thread_mode: thread_mode_opt,
        thread_mode_source: thread_mode_source_opt,
        parent_thread_mode: parent_thread_mode_opt,
        agent_default_mode: agent_mode_owned.as_deref(),
        global_default_mode: Some(global_mode.as_str()),
        ..Default::default()
    };
    let res = crate::autonomy::resolve_effective_autonomy(
        &ctx,
        &crate::autonomy::AutonomyAction::AgentToolFamily {
            family: family.to_string(),
            policy: decision.to_string(),
        },
    );
    crate::autonomy::record_autonomy_gate_event(&res, ctx.provider);

    match res.outcome {
        crate::autonomy::AutonomyOutcome::Allow => Ok("allow"),
        crate::autonomy::AutonomyOutcome::Deny => {
            if res.reason.starts_with("Policy denied") {
                Err(res.reason)
            } else {
                Err(format!("Policy denied: {}", res.reason))
            }
        }
        crate::autonomy::AutonomyOutcome::Ask => {
            if clean_tid.is_some_and(crate::chat::runtime::pipeline::is_thread_proposal_approved) {
                return Ok("allow");
            }
            if is_read_only_agent_tool_call(tool_name, detail) {
                return Ok("allow");
            }
            let Some(tid) = clean_tid else {
                return Err(format!(
                    "Policy denied: tool family '{family}' is set to 'ask' for agent '{aid}', and no active thread session is available for interactive approval."
                ));
            };
            let risk = match family {
                "shell" | "filesystem_write" => "high",
                "tasks" | "routine" | "thread" | "teammate" => "medium",
                _ => "low",
            };
            let impact = format!("Run {tool_name} ({family})");
            let title = format!("Allow {tool_name}?");
            match crate::chat::runtime::pipeline::request_host_tool_approval_with_resolution(
                tid,
                Some(aid),
                tool_name,
                family,
                &title,
                detail,
                risk,
                &impact,
                Duration::from_secs(300),
                Some(&res),
            )? {
                crate::chat::session::ApprovalDecision::AllowOnce
                | crate::chat::session::ApprovalDecision::AllowForSession
                | crate::chat::session::ApprovalDecision::AllowRiskyCommandsForSession
                | crate::chat::session::ApprovalDecision::AlwaysAllow => Ok("ask"),
                crate::chat::session::ApprovalDecision::Deny => Err(format!(
                    "Policy denied: approval denied by user for '{tool_name}' ({family})."
                )),
                crate::chat::session::ApprovalDecision::DenyAndStop => Err(format!(
                    "Policy denied: turn stopped by user during approval for '{tool_name}' ({family})."
                )),
            }
        }
    }
}

fn resolve_agent_handle(agent_id: Option<&str>) -> Option<String> {
    let aid = agent_id.map(str::trim).filter(|s| !s.is_empty())?;
    let roster = crate::persist::list_agents_snapshot();
    roster
        .into_iter()
        .find(|a| a.id == aid)
        .map(|a| a.name)
        .or_else(|| Some(aid.to_string()))
}

fn collect_text_search_matches(
    root: &Path,
    query_lower: &str,
    limit: usize,
    out: &mut Vec<Value>,
) {
    if out.len() >= limit {
        return;
    }
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        if out.len() >= limit {
            break;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') || matches!(name.as_str(), "node_modules" | "target" | "dist") {
            continue;
        }
        if path.is_dir() {
            collect_text_search_matches(&path, query_lower, limit, out);
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            if meta.len() > 256 * 1024 {
                continue;
            }
        }
        let Ok(content) = std::fs::read_to_string(&path) else {
            continue;
        };
        for (idx, line) in content.lines().enumerate() {
            if line.to_ascii_lowercase().contains(query_lower) {
                out.push(json!({
                    "path": path.display().to_string(),
                    "line": idx + 1,
                    "text": line.trim().chars().take(240).collect::<String>(),
                }));
                if out.len() >= limit {
                    break;
                }
            }
        }
    }
}

fn resolve_diff_workspace_dir(
    workspace_id: Option<&str>,
    fallback_workspace: Option<&Path>,
    roots: &[PathBuf],
) -> Result<PathBuf, String> {
    let candidate = if let Some(ws_raw) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(p) = crate::persist::workspace_path(ws_raw) {
            PathBuf::from(p)
        } else {
            PathBuf::from(ws_raw)
        }
    } else if let Some(fb) = fallback_workspace {
        fb.to_path_buf()
    } else if let Some(first) = roots.first() {
        first.clone()
    } else {
        return Err("No workspace directory available for kite_diff.".to_string());
    };
    crate::agents::validate_path_within_authorized_roots(&candidate, roots)
}

pub fn execute_agent_tool(
    cmd: &AgentToolCommand,
    agent_id: Option<&str>,
    caller_from: &str,
    workspace: Option<&Path>,
    _approved: bool,
) -> Result<Value, String> {
    execute_agent_tool_with_caller(cmd, agent_id, caller_from, workspace)
}

pub fn execute_agent_tool_with_caller(
    cmd: &AgentToolCommand,
    agent_id: Option<&str>,
    caller_from: &str,
    workspace: Option<&Path>,
) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let family = tool_family_for_command(cmd);
    let tool_name = format!("kite_{family}");
    let detail = describe_agent_tool_command(cmd);
    let thread_opt = {
        let t = caller_from.trim();
        let stripped = t.strip_prefix("thread:").unwrap_or(t).trim();
        if stripped.is_empty() { None } else { Some(stripped) }
    };
    let aid_str = agent_id.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("anonymous");
    let verdict = match check_agent_tool_policy_interactive(
        agent_id,
        thread_opt,
        family,
        &tool_name,
        &detail,
    ) {
        Ok(v) => v,
        Err(err) => {
            crate::agents::record_agent_audit_event(
                aid_str,
                thread_opt,
                &tool_name,
                family,
                "denied",
                Some(&err),
                started.elapsed().as_millis() as i64,
                None,
            );
            return Err(err);
        }
    };

    let result = execute_agent_tool_inner(cmd, agent_id, caller_from, workspace);
    let verdict_label = if verdict == "ask" { "asked" } else { "allowed" };
    let reason = result.as_ref().err().map(|s| s.as_str());
    crate::agents::record_agent_audit_event(
        aid_str,
        thread_opt,
        &tool_name,
        family,
        verdict_label,
        reason,
        started.elapsed().as_millis() as i64,
        None,
    );
    result
}

fn filter_task_issues(
    issues: Vec<Value>,
    state: Option<&str>,
    label: Option<&str>,
    project: Option<&str>,
    odd_path: Option<&str>,
    limit: usize,
) -> Vec<Value> {
    let state_filter = state.map(str::trim).filter(|s| !s.is_empty());
    let label_filter = label.map(str::trim).filter(|s| !s.is_empty());
    let project_filter = project.map(str::trim).filter(|s| !s.is_empty());
    let odd_filter = odd_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.replace('\\', "/").to_ascii_lowercase());

    issues
        .into_iter()
        .filter(|issue| {
            if let Some(st) = state_filter {
                let actual = issue.get("state").and_then(Value::as_str).unwrap_or("");
                if !actual.eq_ignore_ascii_case(st) {
                    return false;
                }
            }
            if let Some(lbl) = label_filter {
                let has_lbl = issue
                    .get("labels")
                    .and_then(Value::as_array)
                    .is_some_and(|arr| {
                        arr.iter()
                            .any(|l| l.as_str().is_some_and(|s| s.eq_ignore_ascii_case(lbl)))
                    });
                if !has_lbl {
                    return false;
                }
            }
            if let Some(proj) = project_filter {
                let actual = issue
                    .get("projectId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if !actual.eq_ignore_ascii_case(proj) {
                    return false;
                }
            }
            if let Some(ref norm_odd) = odd_filter {
                let actual = issue
                    .get("oddPath")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("")
                    .replace('\\', "/")
                    .to_ascii_lowercase();
                if actual.is_empty() || (actual != *norm_odd && !actual.contains(norm_odd.as_str())) {
                    return false;
                }
            }
            true
        })
        .take(limit.clamp(1, 100))
        .collect()
}

fn execute_agent_tool_inner(
    cmd: &AgentToolCommand,
    agent_id: Option<&str>,
    caller_from: &str,
    workspace: Option<&Path>,
) -> Result<Value, String> {
    match cmd {
        AgentToolCommand::TasksList {
            state,
            label,
            project,
            odd_path,
            limit,
        } => {
            let snap = crate::tickets::ticket_snapshot();
            let issues = snap
                .get("issues")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let filtered = filter_task_issues(
                issues,
                state.as_deref(),
                label.as_deref(),
                project.as_deref(),
                odd_path.as_deref(),
                *limit,
            );
            Ok(json!({ "tasks": filtered, "count": filtered.len() }))
        }
        AgentToolCommand::TasksGet { id } => {
            let snap = crate::tickets::ticket_snapshot();
            let found = snap
                .get("issues")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter().find(|i| {
                        i.get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|s| s.eq_ignore_ascii_case(id))
                            || i.get("uuid")
                                .and_then(Value::as_str)
                                .is_some_and(|s| s.eq_ignore_ascii_case(id))
                    })
                })
                .cloned();
            match found {
                Some(task) => Ok(json!({ "task": task })),
                None => Err(format!("Task '{id}' was not found.")),
            }
        }
        AgentToolCommand::TasksCreate {
            title,
            description,
            state,
            priority,
            labels,
            project,
            odd_path,
            source_agent,
            source_thread_id,
        } => {
            let resolved_agent = source_agent
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| resolve_agent_handle(agent_id));
            let resolved_thread = source_thread_id
                .clone()
                .filter(|s| !s.trim().is_empty())
                .or_else(|| {
                    let trimmed = caller_from.trim();
                    if trimmed.is_empty() {
                        None
                    } else {
                        Some(trimmed.to_string())
                    }
                });
            let clean_project = project
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let res = crate::tickets::ticket_call(Some(json!({
                "tool": "save_issue",
                "title": title,
                "description": description,
                "state": state.as_deref().unwrap_or("To Do"),
                "priority": priority.as_deref().unwrap_or("Medium"),
                "labels": labels,
                "projectId": clean_project,
                "oddPath": odd_path,
                "sourceAgent": resolved_agent,
                "sourceThreadId": resolved_thread,
            })));
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                Ok(res)
            } else {
                Err(res
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("Failed to create task")
                    .to_string())
            }
        }
        AgentToolCommand::TasksUpdate {
            id,
            title,
            description,
            state,
            priority,
            labels,
            project,
            odd_path,
        } => {
            let mut payload = serde_json::Map::new();
            payload.insert("tool".into(), json!("save_issue"));
            payload.insert("id".into(), json!(id));
            if let Some(t) = title {
                payload.insert("title".into(), json!(t));
            }
            if let Some(d) = description {
                payload.insert("description".into(), json!(d));
            }
            if let Some(s) = state {
                payload.insert("state".into(), json!(s));
            }
            if let Some(p) = priority {
                payload.insert("priority".into(), json!(p));
            }
            if let Some(l) = labels {
                payload.insert("labels".into(), json!(l));
            }
            if let Some(proj) = project.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                payload.insert("projectId".into(), json!(proj));
            }
            if let Some(odd) = odd_path {
                payload.insert("oddPath".into(), json!(odd));
            }
            if let Some(sa) = resolve_agent_handle(agent_id) {
                payload.insert("sourceAgent".into(), json!(sa));
            }
            if !caller_from.trim().is_empty() {
                payload.insert("sourceThreadId".into(), json!(caller_from.trim()));
            }
            let res = crate::tickets::ticket_call(Some(Value::Object(payload)));
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                Ok(res)
            } else {
                Err(res
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("Failed to update task")
                    .to_string())
            }
        }
        AgentToolCommand::TasksMoveState { id, state } => {
            let mut payload = serde_json::Map::new();
            payload.insert("tool".into(), json!("save_issue"));
            payload.insert("id".into(), json!(id));
            payload.insert("state".into(), json!(state));
            if let Some(sa) = resolve_agent_handle(agent_id) {
                payload.insert("sourceAgent".into(), json!(sa));
            }
            if !caller_from.trim().is_empty() {
                payload.insert("sourceThreadId".into(), json!(caller_from.trim()));
            }
            let res = crate::tickets::ticket_call(Some(Value::Object(payload)));
            if res.get("ok").and_then(Value::as_bool) == Some(true) {
                Ok(res)
            } else {
                Err(res
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("Failed to move task state")
                    .to_string())
            }
        }
        AgentToolCommand::CtxReadCompact { path, mode } => {
            let roots = crate::agents::resolve_agent_authorized_roots(agent_id, workspace);
            let validated = crate::agents::validate_path_within_authorized_roots(Path::new(path), &roots)?;
            let parsed_mode = ReadMode::parse(mode).map_err(|e| e.to_string())?;
            let engine = ContextEngine::open_default()
                .map_err(|e| format!("Failed to open kite-ctx store: {e}"))?;
            let session_id = if caller_from.trim().is_empty() {
                "agent-ctx"
            } else {
                caller_from.trim()
            };
            let agent_label = resolve_agent_handle(agent_id).unwrap_or_else(|| "Agent".to_string());
            let res = engine
                .read_file_with_telemetry(
                    session_id,
                    &validated,
                    parsed_mode,
                    false,
                    &agent_label,
                    "kite",
                    "agent-tool",
                )
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "path": res.path,
                "mode": res.mode,
                "content": res.content,
                "rawTokens": res.raw_tokens,
                "deliveredTokens": res.delivered_tokens,
                "tokensSaved": res.tokens_saved,
                "ccrHash": res.ccr_hash,
            }))
        }
        AgentToolCommand::CtxSearch { query, path, limit } => {
            let roots = crate::agents::resolve_agent_authorized_roots(agent_id, workspace);
            let search_root = if let Some(p) = path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                crate::agents::validate_path_within_authorized_roots(Path::new(p), &roots)?
            } else if let Some(first) = roots.first() {
                first.clone()
            } else {
                return Err("No authorized root available for kite_ctx search.".to_string());
            };
            let capped = (*limit).clamp(1, 50);
            let engine = ContextEngine::open_default().ok();
            let agent_label = resolve_agent_handle(agent_id).unwrap_or_else(|| "Agent".to_string());
            let session_id = if caller_from.trim().is_empty() {
                "default"
            } else {
                caller_from.trim()
            };
            let batch_res = kite_ctx::execute_batch_search(
                engine.as_ref(),
                &kite_ctx::BatchSearchRequest {
                    cwd: Some(search_root.display().to_string()),
                    queries: vec![kite_ctx::SearchQueryItem {
                        query_type: "text".to_string(),
                        pattern: query.to_string(),
                        path: None,
                        glob: None,
                        file_type: None,
                        multiline: None,
                        output_mode: Some("content".to_string()),
                        sort_by: None,
                        case_sensitive: Some(false),
                        context_lines: Some(0),
                        max_results: Some(capped),
                    }],
                    max_bytes: Some(kite_ctx::DEFAULT_INLINE_MAX_BYTES),
                    fresh: None,
                    session_id: Some(session_id.to_string()),
                    agent: Some(agent_label),
                    provider: Some("kite".to_string()),
                    model: Some("agent-tool".to_string()),
                },
            );
            let knowledge = crate::agent_mind::knowledge::search_knowledge_packs_at(
                &crate::agent_mind::agents_root(),
                agent_id.unwrap_or(""),
                query,
                capped.min(8),
            );
            Ok(json!({
                "query": query,
                "root": search_root.display().to_string(),
                "summary": batch_res.text,
                "ccrHash": batch_res.ccr_hash,
                "knowledgeMatches": knowledge["matches"],
            }))
        }
        AgentToolCommand::CtxSharePut {
            key,
            content,
            scope,
            scope_id,
        } => {
            let engine = ContextEngine::open_default()
                .map_err(|e| format!("Failed to open kite-ctx store: {e}"))?;
            let parsed_scope = match scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(raw) => ContextScope::parse(raw).map_err(|e| e.to_string())?,
                None => {
                    if caller_from.trim().is_empty() {
                        ContextScope::Project
                    } else {
                        ContextScope::Session
                    }
                }
            };
            let sid = scope_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    if caller_from.trim().is_empty() {
                        "default"
                    } else {
                        caller_from.trim()
                    }
                });
            let agent_label = resolve_agent_handle(agent_id).unwrap_or_else(|| "Agent".to_string());
            let entry = engine
                .share_put_with_telemetry(
                    parsed_scope,
                    sid,
                    key,
                    content,
                    &agent_label,
                    "kite",
                    None,
                    sid,
                    "agent-tool",
                )
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "key": entry.key,
                "scope": entry.scope.as_str(),
                "scopeId": entry.scope_id,
                "ccrHash": entry.ccr_hash,
                "originalTokens": entry.original_tokens,
                "compressedTokens": entry.compressed_tokens,
            }))
        }
        AgentToolCommand::CtxShareGet {
            key,
            scope,
            scope_id,
            full,
        } => {
            let engine = ContextEngine::open_default()
                .map_err(|e| format!("Failed to open kite-ctx store: {e}"))?;
            let parsed_scope = match scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                Some(raw) => ContextScope::parse(raw).map_err(|e| e.to_string())?,
                None => {
                    if caller_from.trim().is_empty() {
                        ContextScope::Project
                    } else {
                        ContextScope::Session
                    }
                }
            };
            let sid = scope_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| {
                    if caller_from.trim().is_empty() {
                        "default"
                    } else {
                        caller_from.trim()
                    }
                });
            let agent_label = resolve_agent_handle(agent_id).unwrap_or_else(|| "Agent".to_string());
            let content = engine
                .share_get_with_telemetry(
                    parsed_scope,
                    sid,
                    key,
                    *full,
                    sid,
                    &agent_label,
                    "kite",
                    "agent-tool",
                )
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "found": content.is_some(),
                "key": key,
                "scope": parsed_scope.as_str(),
                "scopeId": sid,
                "content": content,
            }))
        }
        AgentToolCommand::CtxCcrRetrieve {
            hash,
            lines,
            search,
        } => {
            let engine = ContextEngine::open_default()
                .map_err(|e| format!("Failed to open kite-ctx store: {e}"))?;
            let line_range = if let Some(spec) = lines.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                let body = spec.strip_prefix("lines:").unwrap_or(spec);
                let parts: Vec<&str> = body.split('-').collect();
                if parts.len() != 2 {
                    return Err(format!("Invalid line range '{spec}' (expected N-M)."));
                }
                let start = parts[0].trim().parse::<usize>().map_err(|_| "Invalid start line".to_string())?;
                let end = parts[1].trim().parse::<usize>().map_err(|_| "Invalid end line".to_string())?;
                if start == 0 || end < start {
                    return Err("Line range must satisfy 1 <= start <= end.".to_string());
                }
                Some((start, end))
            } else {
                None
            };
            let sid = if caller_from.trim().is_empty() {
                "agent-ccr"
            } else {
                caller_from.trim()
            };
            let agent_label = resolve_agent_handle(agent_id).unwrap_or_else(|| "Agent".to_string());
            let res = engine
                .retrieve_ccr_with_telemetry(
                    hash,
                    line_range,
                    search.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    sid,
                    &agent_label,
                    "kite",
                    "agent-tool",
                )
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "hash": res.hash,
                "content": res.content,
                "totalLines": res.total_lines,
                "returnedLines": res.returned_lines,
                "strategy": res.strategy,
            }))
        }
        AgentToolCommand::DiffStatus { workspace_id } => {
            let roots = crate::agents::resolve_agent_authorized_roots(agent_id, workspace);
            let dir = resolve_diff_workspace_dir(workspace_id.as_deref(), workspace, &roots)?;
            let out = crate::git::run_git(&dir, &["status", "--porcelain=v1", "-b"])
                .map_err(|e| e.message)?;
            let text = String::from_utf8_lossy(&out.stdout).to_string();
            Ok(json!({
                "workspace": dir.display().to_string(),
                "status": text,
                "ok": out.status.success(),
            }))
        }
        AgentToolCommand::DiffFile {
            path,
            workspace_id,
            staged,
        } => {
            let roots = crate::agents::resolve_agent_authorized_roots(agent_id, workspace);
            let dir = resolve_diff_workspace_dir(workspace_id.as_deref(), workspace, &roots)?;
            let target_path = if Path::new(path).is_absolute() {
                PathBuf::from(path)
            } else {
                dir.join(path)
            };
            let validated = crate::agents::validate_path_within_authorized_roots(&target_path, &roots)?;
            let rel = validated.strip_prefix(&dir).unwrap_or(&validated);
            let rel_str = rel.to_string_lossy().to_string();
            let args = if *staged {
                vec!["diff", "--cached", "--", &rel_str]
            } else {
                vec!["diff", "--", &rel_str]
            };
            let out = crate::git::run_git(&dir, &args).map_err(|e| e.message)?;
            let diff = String::from_utf8_lossy(&out.stdout).to_string();
            Ok(json!({
                "workspace": dir.display().to_string(),
                "path": rel_str,
                "staged": staged,
                "diff": diff,
                "ok": out.status.success(),
            }))
        }
        AgentToolCommand::Browser { payload_json } => {
            let mut payload: Value = serde_json::from_str(payload_json)
                .map_err(|e| format!("Invalid kite_browser payload JSON: {e}"))?;
            if let Some(obj) = payload.as_object_mut() {
                let caller_tid = caller_from
                    .trim()
                    .strip_prefix("thread:")
                    .unwrap_or(caller_from.trim())
                    .trim();
                if !caller_tid.is_empty() {
                    obj.entry("threadId".to_string())
                        .or_insert_with(|| json!(caller_tid));
                    obj.entry("sessionId".to_string())
                        .or_insert_with(|| json!(caller_tid));
                }
                let thread_meta = if !caller_tid.is_empty() {
                    crate::persist::find_thread_direct(caller_tid)
                } else {
                    None
                };
                let resolved_provider = thread_meta
                    .as_ref()
                    .and_then(|t| t.get("provider").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        std::env::var("KITE_PROVIDER")
                            .ok()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    });
                let resolved_model = thread_meta
                    .as_ref()
                    .and_then(|t| t.get("model").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        std::env::var("KITE_MODEL")
                            .ok()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    });
                if let Some(p) = resolved_provider {
                    obj.entry("provider".to_string()).or_insert_with(|| json!(p));
                }
                if let Some(m) = resolved_model {
                    obj.entry("model".to_string()).or_insert_with(|| json!(m));
                }
                let agent_label = resolve_agent_handle(agent_id)
                    .unwrap_or_else(|| "browser-agent".to_string());
                obj.entry("agent".to_string())
                    .or_insert_with(|| json!(agent_label));
            }
            let result = if tokio::runtime::Handle::try_current().is_ok() {
                let payload_owned = payload.clone();
                std::thread::spawn(move || {
                    tauri::async_runtime::block_on(crate::browser_cdp::execute_browser_action(
                        crate::get_app_handle(),
                        &payload_owned,
                    ))
                })
                .join()
                .map_err(|_| "browser action worker thread panicked".to_string())?
            } else {
                tauri::async_runtime::block_on(crate::browser_cdp::execute_browser_action(
                    crate::get_app_handle(),
                    &payload,
                ))
            };
            let is_plain_error = result.get("ok").and_then(Value::as_bool) == Some(false)
                && result.get("pausedForUser").and_then(Value::as_bool) != Some(true)
                && result.get("requiresApproval").and_then(Value::as_bool) != Some(true)
                && result.get("blocked").and_then(Value::as_bool) != Some(true)
                && result.get("status").is_none()
                && result.get("failedStepIndex").is_none();
            if is_plain_error {
                let err = result
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("kite_browser action failed");
                return Err(err.to_string());
            }
            Ok(result)
        }
        AgentToolCommand::Android { payload_json } => {
            let mut payload: Value = serde_json::from_str(payload_json)
                .map_err(|e| format!("Invalid kite_android payload JSON: {e}"))?;
            if let Some(obj) = payload.as_object_mut() {
                let caller_tid = caller_from
                    .trim()
                    .strip_prefix("thread:")
                    .unwrap_or(caller_from.trim())
                    .trim();
                if !caller_tid.is_empty() {
                    obj.entry("threadId".to_string())
                        .or_insert_with(|| json!(caller_tid));
                    obj.entry("sessionId".to_string())
                        .or_insert_with(|| json!(caller_tid));
                }
                let thread_meta = if !caller_tid.is_empty() {
                    crate::persist::find_thread_direct(caller_tid)
                } else {
                    None
                };
                let resolved_provider = thread_meta
                    .as_ref()
                    .and_then(|t| t.get("provider").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        std::env::var("KITE_PROVIDER")
                            .ok()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    });
                let resolved_model = thread_meta
                    .as_ref()
                    .and_then(|t| t.get("model").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        std::env::var("KITE_MODEL")
                            .ok()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    });
                if let Some(p) = resolved_provider {
                    obj.entry("provider".to_string()).or_insert_with(|| json!(p));
                }
                if let Some(m) = resolved_model {
                    obj.entry("model".to_string()).or_insert_with(|| json!(m));
                }
                let agent_label = resolve_agent_handle(agent_id)
                    .unwrap_or_else(|| "android-agent".to_string());
                obj.entry("agent".to_string())
                    .or_insert_with(|| json!(agent_label));
            }
            let result = if tokio::runtime::Handle::try_current().is_ok() {
                let payload_owned = payload.clone();
                std::thread::spawn(move || {
                    tauri::async_runtime::block_on(crate::android_qa::execute_android_action(
                        crate::get_app_handle(),
                        &payload_owned,
                    ))
                })
                .join()
                .map_err(|_| "android action worker thread panicked".to_string())?
            } else {
                tauri::async_runtime::block_on(crate::android_qa::execute_android_action(
                    crate::get_app_handle(),
                    &payload,
                ))
            };
            let is_plain_error = result.get("ok").and_then(Value::as_bool) == Some(false)
                && result.get("pausedForUser").and_then(Value::as_bool) != Some(true)
                && result.get("requiresApproval").and_then(Value::as_bool) != Some(true)
                && result.get("blocked").and_then(Value::as_bool) != Some(true)
                && result.get("status").is_none()
                && result.get("failedStepIndex").is_none();
            if is_plain_error {
                let err = result
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("kite_android action failed");
                return Err(err.to_string());
            }
            Ok(result)
        }
        AgentToolCommand::Show {
            action,
            payload_json,
        } => {
            let mut payload: Value = serde_json::from_str(payload_json)
                .map_err(|e| format!("Invalid kite_show payload JSON: {e}"))?;
            let raw_caller = caller_from.trim();
            let caller_tid = if let Some(tid) = raw_caller.strip_prefix("thread:") {
                tid.trim()
            } else if !raw_caller.is_empty() && !raw_caller.contains(':') {
                raw_caller
            } else {
                ""
            };
            if let Some(obj) = payload.as_object_mut() {
                let existing_tid = obj
                    .get("threadId")
                    .or_else(|| obj.get("thread_id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let has_real_tid =
                    !existing_tid.is_empty() && !existing_tid.eq_ignore_ascii_case("default");
                if !has_real_tid {
                    let tid = if caller_tid.is_empty() {
                        "default"
                    } else {
                        caller_tid
                    };
                    obj.insert("threadId".to_string(), json!(tid));
                }
                if let Some(ws_dir) = workspace {
                    let has_cwd = obj
                        .get("cwd")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                    if !has_cwd {
                        obj.insert("cwd".to_string(), json!(ws_dir.display().to_string()));
                    }
                }
            }
            let thread_id = payload
                .get("threadId")
                .or_else(|| payload.get("thread_id"))
                .and_then(Value::as_str)
                .unwrap_or("default")
                .to_string();
            match action.as_str() {
                "upsert" | "" => {
                    let res = crate::show_canvas::store::upsert_view(&payload)?;
                    let event_action = if res.updated { "updated" } else { "created" };
                    crate::show_canvas::commands::emit_show_updated_meta(
                        &res.view.thread_id,
                        &res.view.pane,
                        event_action,
                        Some(res.view.placement.as_str()),
                        res.browser_url.as_deref(),
                    );
                    serde_json::to_value(res)
                        .map_err(|e| format!("Failed to serialize kite_show result: {e}"))
                }
                "list" => {
                    let views = crate::show_canvas::store::list_views(&thread_id)?;
                    Ok(json!({ "threadId": crate::show_canvas::store::sanitize_thread_id(&thread_id), "views": views }))
                }
                "get" => {
                    let pane = payload
                        .get("pane")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let view = crate::show_canvas::store::get_view(&thread_id, pane)?;
                    Ok(json!({ "view": view }))
                }
                "delete" => {
                    let pane = payload
                        .get("pane")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let deleted = crate::show_canvas::store::delete_view(&thread_id, pane)?;
                    if deleted {
                        crate::show_canvas::commands::emit_show_updated(
                            &crate::show_canvas::store::sanitize_thread_id(&thread_id),
                            pane.trim(),
                            "deleted",
                        );
                    }
                    Ok(json!({ "deleted": deleted, "pane": pane.trim() }))
                }
                "export" => {
                    let pane = payload
                        .get("pane")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let exported =
                        crate::show_canvas::store::export_browser_page(&thread_id, pane)?;
                    serde_json::to_value(exported)
                        .map_err(|e| format!("Failed to serialize show export result: {e}"))
                }
                other => Err(format!(
                    "Unknown kite show action '{other}'. Expected: upsert, list, get, delete, export."
                )),
            }
        }
        AgentToolCommand::MemorySaveObservation { .. }
        | AgentToolCommand::MemorySearchProject { .. }
        | AgentToolCommand::MemoryGetObservation { .. }
        | AgentToolCommand::MemoryProjectContext { .. }
        | AgentToolCommand::MemoryRelate { .. }
        | AgentToolCommand::MemoryPin { .. }
        | AgentToolCommand::MemoryReviewQueue { .. }
        | AgentToolCommand::MemoryMarkReviewed { .. }
        | AgentToolCommand::MemorySessionSummary { .. } => {
            let engine = ContextEngine::open_default()
                .map_err(|e| format!("Failed to open kite-ctx project memory store: {e}"))?;
            execute_project_memory_tool_with_engine(&engine, cmd, agent_id, caller_from, workspace)
        }
    }
}

fn resolve_cli_project_key(
    project_key: Option<&str>,
    agent_id: Option<&str>,
    workspace: Option<&Path>,
) -> Result<String, String> {
    let roots = crate::agents::resolve_agent_authorized_roots(agent_id, workspace);
    if let Some(pk) = project_key.map(str::trim).filter(|s| !s.is_empty()) {
        let norm_pk = kite_ctx::normalize_project_slug(pk);
        if !roots.is_empty()
            && !roots
                .iter()
                .any(|r| kite_ctx::derive_project_key(r) == norm_pk)
        {
            return Err(format!(
                "Permission denied: project_key '{norm_pk}' is outside the authorized agent Places."
            ));
        }
        return Ok(norm_pk);
    }
    if let Some(ws) = workspace {
        return Ok(kite_ctx::derive_project_key(ws));
    }
    if let Some(first) = roots.first() {
        return Ok(kite_ctx::derive_project_key(first));
    }
    Ok(std::env::current_dir()
        .ok()
        .as_deref()
        .map(kite_ctx::derive_project_key)
        .unwrap_or_else(|| "default-workspace".to_string()))
}

fn execute_project_memory_tool_with_engine(
    engine: &ContextEngine,
    cmd: &AgentToolCommand,
    agent_id: Option<&str>,
    caller_from: &str,
    workspace: Option<&Path>,
) -> Result<Value, String> {
    let pm = engine.project_memory();
    let caller_sid = {
        let trimmed = caller_from.trim();
        let stripped = trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim();
        if stripped.is_empty() {
            None
        } else {
            Some(stripped.to_string())
        }
    };
    match cmd {
        AgentToolCommand::MemorySaveObservation {
            title,
            content,
            obs_type,
            topic_key,
            source_ref,
            pinned,
            project_key,
            session_id,
            agent_id: explicit_agent_id,
        } => {
            let eff_aid = explicit_agent_id.as_deref().or(agent_id);
            let pk = resolve_cli_project_key(project_key.as_deref(), eff_aid, workspace)?;
            let raw_content = content.as_deref().map(str::trim).unwrap_or("");
            let raw_title = title.as_deref().map(str::trim).unwrap_or("");
            if raw_title.is_empty() && raw_content.is_empty() {
                return Err(
                    "kite_memory save_observation requires non-empty title and/or content."
                        .to_string(),
                );
            }
            let resolved_title = if raw_title.is_empty() {
                raw_content
                    .lines()
                    .next()
                    .unwrap_or("Project note")
                    .chars()
                    .take(120)
                    .collect::<String>()
            } else {
                raw_title.to_string()
            };
            let resolved_content = if raw_content.is_empty() {
                resolved_title.clone()
            } else {
                raw_content.to_string()
            };
            let resolved_obs_type = obs_type
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("note")
                .to_string();
            let resolved_topic = topic_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let resolved_ref = source_ref.as_deref().unwrap_or("").trim().to_string();
            let resolved_agent = resolve_agent_handle(eff_aid);
            let resolved_session = session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or(caller_sid);
            let outcome = pm
                .save_observation(kite_ctx::SaveObservationInput {
                    project_key: pk,
                    scope: "project".to_string(),
                    obs_type: resolved_obs_type,
                    topic_key: resolved_topic,
                    title: resolved_title,
                    content: resolved_content,
                    source_kind: "manual".to_string(),
                    source_ref: resolved_ref,
                    source_agent: resolved_agent,
                    session_id: resolved_session,
                    pinned: *pinned,
                    status: None,
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        AgentToolCommand::MemorySearchProject {
            query,
            obs_type,
            status,
            include_superseded,
            limit,
            project_key,
        } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let capped = (*limit).clamp(1, 200);
            let rows = pm
                .search_observations(
                    &pk,
                    query.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    obs_type.as_deref(),
                    status.as_deref(),
                    *include_superseded,
                    capped,
                )
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": pk,
                "count": rows.len(),
                "observations": rows,
            }))
        }
        AgentToolCommand::MemoryGetObservation { id, project_key } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let detail = pm
                .get_observation_for_project(*id, Some(&pk))
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(detail).map_err(|e| e.to_string())
        }
        AgentToolCommand::MemoryProjectContext {
            max_chars,
            project_key,
        } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let digest = pm
                .get_project_context(&pk, (*max_chars).min(32_000))
                .map_err(|e| e.to_string())?;
            serde_json::to_value(digest).map_err(|e| e.to_string())
        }
        AgentToolCommand::MemoryRelate {
            source_id,
            target_id,
            relation,
            reason,
            evidence,
            confidence_bits,
            project_key,
        } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let confidence = confidence_bits.map(f64::from_bits).unwrap_or(1.0);
            let rel = pm
                .add_relation_for_project(
                    *source_id,
                    *target_id,
                    relation,
                    reason.as_deref().unwrap_or(""),
                    evidence.as_deref().unwrap_or(""),
                    confidence,
                    "confirmed",
                    Some(&pk),
                )
                .map_err(|e| e.to_string())?;
            serde_json::to_value(rel).map_err(|e| e.to_string())
        }
        AgentToolCommand::MemoryPin {
            id,
            pinned,
            project_key,
        } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let updated = pm
                .pin_observation_for_project(*id, *pinned, Some(&pk))
                .map_err(|e| e.to_string())?;
            if !updated {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id, "pinned": pinned }))
        }
        AgentToolCommand::MemoryReviewQueue { limit, project_key } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let rows = pm
                .list_review_queue(&pk, kite_ctx::now_unix_secs(), (*limit).clamp(1, 200))
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": pk,
                "count": rows.len(),
                "observations": rows,
            }))
        }
        AgentToolCommand::MemoryMarkReviewed { id, project_key } => {
            let pk = resolve_cli_project_key(project_key.as_deref(), agent_id, workspace)?;
            let updated = pm
                .mark_reviewed_for_project(*id, Some(&pk))
                .map_err(|e| e.to_string())?;
            if !updated {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id }))
        }
        AgentToolCommand::MemorySessionSummary {
            session_id,
            title,
            content,
            project_key,
            agent_id: explicit_agent_id,
        } => {
            let eff_aid = explicit_agent_id.as_deref().or(agent_id);
            let pk = resolve_cli_project_key(project_key.as_deref(), eff_aid, workspace)?;
            let clean_title = title
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Session summary");
            let sid = session_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or(caller_sid)
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let resolved_agent = resolve_agent_handle(eff_aid);
            let saved = pm
                .save_session_summary(&sid, &pk, resolved_agent.as_deref(), clean_title, content)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        _ => Err("Unsupported command for project memory executor.".to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agents::{load_agent_autonomy_config, save_agent_autonomy_config, AgentAutonomyConfig};
    use crate::chat::runtime::pipeline::write_approval_to_run;
    use crate::persist::threads;
    use uuid::Uuid;

    #[test]
    fn approved_flag_cannot_bypass_ask_policy_and_headless_fails_closed() {
        let aid = format!("ag-no-bypass-{}", Uuid::new_v4());
        let mut cfg = AgentAutonomyConfig::default();
        cfg.tool_policies.insert("tasks".into(), "ask".into());
        save_agent_autonomy_config(&aid, &cfg).unwrap();

        let err = check_agent_tool_policy(Some(&aid), "tasks", true)
            .expect_err("approved=true must never bypass 'ask' policy");
        assert!(!err.contains("approved=true"), "self-bypass hint must be gone: {err}");
        assert!(err.contains("Policy denied"));

        let read_cmd = AgentToolCommand::TasksList {
            state: None,
            label: None,
            project: None,
            odd_path: None,
            limit: 5,
        };
        assert!(
            execute_agent_tool(&read_cmd, Some(&aid), "", None, true).is_ok(),
            "read-only kite_tasks.list must pass under 'ask' policy"
        );

        let cmd = AgentToolCommand::TasksCreate {
            title: "Policy headless check".to_string(),
            description: String::new(),
            state: None,
            priority: None,
            labels: Vec::new(),
            project: None,
            odd_path: None,
            source_agent: None,
            source_thread_id: None,
        };
        let exec_err = execute_agent_tool(&cmd, Some(&aid), "", None, true)
            .expect_err("headless execution with no thread_id must fail closed");
        assert!(exec_err.contains("no active thread session"));
    }

    #[test]
    fn interactive_policy_prompt_resolves_allow_once_deny_and_always_allow() {
        let aid = format!("ag-inter-{}", Uuid::new_v4());
        let tid = format!("th-inter-{}", Uuid::new_v4());
        let mut cfg = AgentAutonomyConfig::default();
        cfg.tool_policies.insert("tasks".into(), "ask".into());
        save_agent_autonomy_config(&aid, &cfg).unwrap();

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

        // 1. AllowOnce resolves and permits tool execution
        let tid_allow = tid.clone();
        let responder_allow = std::thread::spawn(move || {
            for _ in 0..80 {
                let pending_id = {
                    let list = threads().lock().unwrap();
                    list.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_allow.as_str()))
                        .and_then(|t| t.pointer("/pendingApproval/id").and_then(Value::as_str))
                        .map(str::to_string)
                };
                if let Some(req_id) = pending_id {
                    write_approval_to_run(&tid_allow, &req_id, "allowOnce");
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });

        let cmd = AgentToolCommand::TasksCreate {
            title: "Interactive policy test".to_string(),
            description: String::new(),
            state: None,
            priority: None,
            labels: Vec::new(),
            project: None,
            odd_path: None,
            source_agent: None,
            source_thread_id: None,
        };
        let res = execute_agent_tool(&cmd, Some(&aid), &format!("thread:{tid}"), None, false);
        responder_allow.join().unwrap();
        assert!(res.is_ok(), "allowOnce must permit tool call: {res:?}");

        // 2. Deny rejects execution
        let tid_deny = tid.clone();
        let responder_deny = std::thread::spawn(move || {
            for _ in 0..80 {
                let pending_id = {
                    let list = threads().lock().unwrap();
                    list.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_deny.as_str()))
                        .and_then(|t| t.pointer("/pendingApproval/id").and_then(Value::as_str))
                        .map(str::to_string)
                };
                if let Some(req_id) = pending_id {
                    write_approval_to_run(&tid_deny, &req_id, "deny");
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });

        let deny_err = execute_agent_tool(&cmd, Some(&aid), &tid, None, false)
            .expect_err("deny decision must fail closed");
        responder_deny.join().unwrap();
        assert!(deny_err.contains("denied by user"));

        // 3. AlwaysAllow permits execution AND persists "allow" in SQLite
        let tid_always = tid.clone();
        let responder_always = std::thread::spawn(move || {
            for _ in 0..80 {
                let pending_id = {
                    let list = threads().lock().unwrap();
                    list.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_always.as_str()))
                        .and_then(|t| t.pointer("/pendingApproval/id").and_then(Value::as_str))
                        .map(str::to_string)
                };
                if let Some(req_id) = pending_id {
                    write_approval_to_run(&tid_always, &req_id, "alwaysAllow");
                    return;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        });

        let always_res = execute_agent_tool(&cmd, Some(&aid), &tid, None, false);
        responder_always.join().unwrap();
        assert!(always_res.is_ok(), "alwaysAllow must permit tool call");

        let updated_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(
            updated_cfg.tool_policies.get("tasks").map(String::as_str),
            Some("allow"),
            "alwaysAllow must persist 'allow' to SQLite tool_policies"
        );

        // Next headless call succeeds immediately without prompting!
        assert_eq!(
            check_agent_tool_policy_interactive(Some(&aid), None, "tasks", "kite_tasks", "list")
                .unwrap(),
            "allow"
        );

        threads().lock().unwrap().retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn interactive_policy_auto_allows_full_access_approved_thread_and_read_only_while_blocking_deny() {
        let created = crate::agents::create_agent(Some(json!({
            "name": "Policy Agent",
            "engine": "antigravity",
            "brief": "Checks fullAccess & thread grant",
            "defaultMode": "fullAccess"
        })));
        let full_aid = created["id"].as_str().unwrap().to_string();
        let mut full_cfg = AgentAutonomyConfig::default();
        full_cfg.tool_policies.insert("teammate".into(), "ask".into());
        full_cfg.tool_policies.insert("shell".into(), "deny".into());
        save_agent_autonomy_config(&full_aid, &full_cfg).unwrap();

        // fullAccess bypasses "ask" even without thread_id
        assert_eq!(
            check_agent_tool_policy_interactive(
                Some(&full_aid),
                None,
                "teammate",
                "kite_teammate",
                "delegate"
            )
            .unwrap(),
            "allow"
        );
        // Explicit "deny" still blocks even in fullAccess
        let deny_err = check_agent_tool_policy_interactive(
            Some(&full_aid),
            None,
            "shell",
            "bash",
            "ls",
        )
        .unwrap_err();
        assert!(deny_err.contains("set to 'deny'"));

        // Supervised agent with thread_proposal_approved bypasses "ask" for teammate delegation
        let sup_aid = format!("ag-sup-{}", Uuid::new_v4());
        let mut sup_cfg = AgentAutonomyConfig::default();
        sup_cfg.tool_policies.insert("teammate".into(), "ask".into());
        save_agent_autonomy_config(&sup_aid, &sup_cfg).unwrap();
        let tid = format!("th-sup-{}", Uuid::new_v4());
        crate::chat::runtime::pipeline::grant_thread_proposal_approval(&tid);
        assert_eq!(
            check_agent_tool_policy_interactive(
                Some(&sup_aid),
                Some(&tid),
                "teammate",
                "kite_teammate",
                "delegate"
            )
            .unwrap(),
            "allow"
        );
        // Read-only kite_ctx bypasses "ask" even without thread_id
        assert_eq!(
            check_agent_tool_policy_interactive(
                Some(&sup_aid),
                None,
                "teammate",
                "kite_ctx",
                "read_compact"
            )
            .unwrap(),
            "allow"
        );
        crate::chat::runtime::pipeline::clear_session_auto_approved(&tid);

        crate::persist::agents().lock().unwrap().retain(|a| a.id != full_aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&full_aid));
    }

    #[test]
    fn read_only_policy_boundary_gates_tasks_and_project_memory_mutations() {
        assert!(is_read_only_agent_tool_call("kite_tasks", "list"));
        assert!(is_read_only_agent_tool_call("kite_tasks", "get"));
        assert!(!is_read_only_agent_tool_call("kite_tasks", "create"));
        assert!(!is_read_only_agent_tool_call("kite_tasks", "update"));
        assert!(!is_read_only_agent_tool_call("kite_tasks", "move_state"));

        // Prefixed describe_agent_tool_command strings (<tool>.<verb> ...)
        assert!(is_read_only_agent_tool_call(
            "kite_tasks",
            "kite_tasks.list (state=*, label=*, project=*, odd=*)"
        ));
        assert!(is_read_only_agent_tool_call(
            "kite_tasks",
            "kite_tasks.get id=KITE-1"
        ));
        assert!(!is_read_only_agent_tool_call(
            "kite_tasks",
            "kite_tasks.create title=\"New\" state=To Do"
        ));
        assert!(is_read_only_agent_tool_call(
            "kite_memory",
            "kite_memory.search_project project=kite query=\"fts\""
        ));
        assert!(!is_read_only_agent_tool_call(
            "kite_memory",
            "kite_memory.save_observation project=kite type=note title=\"x\""
        ));

        for ro in [
            "read",
            "search",
            "search_project",
            "project_context",
            "get_observation",
            "review_queue",
            "list_topics",
            "list_learned",
            "current_project",
            "timeline",
            "list_projects",
            "list_conflicts",
            "pending_judgments",
            "search_prompts",
            "suggest_topic_key",
            "doctor",
            "kite_memory.project_context project=auto max_chars=4000",
            "kite_memory.get_observation id=7 project=auto",
            "kite_memory.review_queue project=auto",
            "kite_memory.current_project cwd=/repo",
            "kite_memory.timeline id=7",
            "kite_memory.list_projects",
            "kite_memory.list_conflicts project=auto",
            "kite_memory.pending_judgments project=auto",
            "kite_memory.search_prompts query=deploy",
            "kite_memory.suggest_topic_key title=cache",
            "kite_memory.doctor project=auto",
        ] {
            assert!(
                is_read_only_agent_tool_call("kite_memory", ro),
                "expected kite_memory.{ro} to be read-only"
            );
        }

        for mutating in [
            "add",
            "save_observation",
            "update_observation",
            "delete_observation",
            "relate",
            "judge",
            "judge_many",
            "compare",
            "pin",
            "mark_reviewed",
            "consolidate",
            "merge_projects",
            "capture_passive",
            "save_prompt",
            "session_start",
            "session_summary",
            "session_end",
            "session_finalize",
            "git_sync_export",
            "git_sync_import",
            "forget_fact",
            "write_topic",
            "kite_memory.relate 1->2 (supersedes)",
            "kite_memory.pin id=1 pinned=true",
            "kite_memory.mark_reviewed id=1 project=auto",
            "kite_memory.session_summary project=auto session=s1",
            "kite_memory.update_observation id=1",
            "kite_memory.delete_observation id=1",
            "kite_memory.judge judgment_id=rel-1",
            "kite_memory.judge_many count=2",
            "kite_memory.compare 1<->2",
            "kite_memory.consolidate confirm=false",
            "kite_memory.merge_projects to=kite",
            "kite_memory.capture_passive",
            "kite_memory.save_prompt",
            "kite_memory.session_start",
            "kite_memory.session_end",
            "kite_memory.session_finalize",
            "kite_memory.git_sync_export",
            "kite_memory.git_sync_import",
        ] {
            assert!(
                !is_read_only_agent_tool_call("kite_memory", mutating),
                "expected kite_memory.{mutating} to require mutation policy check"
            );
        }
    }

    #[test]
    fn cli_project_memory_commands_round_trip_and_enforce_project_ownership() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let pk_a = "cli-proj-a";
        let pk_b = "cli-proj-b";

        let obs1 = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemorySaveObservation {
                title: Some("Old Design".to_string()),
                content: Some("Legacy flat file".to_string()),
                obs_type: Some("architecture".to_string()),
                topic_key: Some("arch/store".to_string()),
                source_ref: Some("odd/ROADMAP.md".to_string()),
                pinned: false,
                project_key: Some("CLI Proj A".to_string()),
                session_id: Some("sess-cli-1".to_string()),
                agent_id: None,
            },
            None,
            "thread:thr-1",
            None,
        )
        .unwrap();
        let id1 = obs1["observation"]["id"].as_i64().unwrap();
        assert_eq!(obs1["observation"]["projectKey"], pk_a);

        let obs2 = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemorySaveObservation {
                title: Some("New SQLite Design".to_string()),
                content: Some("FTS5 project memory".to_string()),
                obs_type: Some("decision".to_string()),
                topic_key: None,
                source_ref: None,
                pinned: true,
                project_key: Some(pk_a.to_string()),
                session_id: None,
                agent_id: None,
            },
            None,
            "",
            None,
        )
        .unwrap();
        let id2 = obs2["observation"]["id"].as_i64().unwrap();

        let rel = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemoryRelate {
                source_id: id2,
                target_id: id1,
                relation: "supersedes".to_string(),
                reason: Some("Replaced flat file".to_string()),
                evidence: Some("v6".to_string()),
                confidence_bits: Some(0.9f64.to_bits()),
                project_key: Some(pk_a.to_string()),
            },
            None,
            "",
            None,
        )
        .unwrap();
        assert_eq!(rel["relation"], "supersedes");

        let found = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemorySearchProject {
                query: Some("FTS5".to_string()),
                obs_type: None,
                status: None,
                include_superseded: false,
                limit: 10,
                project_key: Some(pk_a.to_string()),
            },
            None,
            "",
            None,
        )
        .unwrap();
        assert_eq!(found["count"], 1);
        assert_eq!(found["observations"][0]["id"], id2);

        let detail = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemoryGetObservation {
                id: id2,
                project_key: Some(pk_a.to_string()),
            },
            None,
            "",
            None,
        )
        .unwrap();
        assert_eq!(detail["observation"]["id"], id2);

        // Cross-project get/pin/mark_reviewed fail closed
        assert!(execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemoryGetObservation {
                id: id2,
                project_key: Some(pk_b.to_string()),
            },
            None,
            "",
            None,
        )
        .is_err());
        assert!(execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemoryPin {
                id: id2,
                pinned: false,
                project_key: Some(pk_b.to_string()),
            },
            None,
            "",
            None,
        )
        .is_err());

        let ctx_digest = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemoryProjectContext {
                max_chars: 2000,
                project_key: Some(pk_a.to_string()),
            },
            None,
            "",
            None,
        )
        .unwrap();
        assert!(ctx_digest["markdown"]
            .as_str()
            .unwrap()
            .contains("New SQLite Design"));

        let sess = execute_project_memory_tool_with_engine(
            &engine,
            &AgentToolCommand::MemorySessionSummary {
                session_id: None,
                title: Some("Checkpoint".to_string()),
                content: "Wrapped CLI parity".to_string(),
                project_key: Some(pk_a.to_string()),
                agent_id: None,
            },
            None,
            "thread:thr-1",
            None,
        )
        .unwrap();
        assert_eq!(sess["sessionId"], "thr-1");
    }

    #[test]
    fn filter_task_issues_matches_project_id_and_normalized_odd_path() {
        let issues = vec![
            json!({
                "id": "KITE-1",
                "state": "To Do",
                "labels": ["roadmap"],
                "projectId": "proj-Kite",
                "oddPath": "odd\\tasks\\project-memory-product-owner-and-roadmap.md"
            }),
            json!({
                "id": "KITE-2",
                "state": "To Do",
                "labels": ["roadmap"],
                "projectId": "proj-other",
                "oddPath": "odd/tasks/other.md"
            }),
            json!({
                "id": "KITE-3",
                "state": "Done",
                "labels": ["roadmap"],
                "projectId": "proj-kite"
            }),
        ];

        let by_project = filter_task_issues(
            issues.clone(),
            None,
            None,
            Some("proj-kite"),
            None,
            10,
        );
        assert_eq!(by_project.len(), 2);

        let by_odd = filter_task_issues(
            issues.clone(),
            None,
            None,
            Some("proj-kite"),
            Some("odd/tasks/project-memory-product-owner-and-roadmap.md"),
            10,
        );
        assert_eq!(by_odd.len(), 1);
        assert_eq!(by_odd[0]["id"], "KITE-1");

        let by_odd_sub = filter_task_issues(
            issues,
            None,
            None,
            None,
            Some("product-owner"),
            10,
        );
        assert_eq!(by_odd_sub.len(), 1);
        assert_eq!(by_odd_sub[0]["id"], "KITE-1");
    }

    #[test]
    fn check_agent_tool_policy_allows_ask_under_full_access_and_blocks_deny_or_read_only() {
        let full_agent = crate::agents::create_agent(Some(json!({
            "name": "Finding1 FullAccess Agent",
            "engine": "antigravity",
            "brief": "Checks headless ask auto-allow under fullAccess",
            "defaultMode": "fullAccess"
        })));
        let full_aid = full_agent["id"].as_str().unwrap().to_string();
        let mut full_cfg = AgentAutonomyConfig::default();
        full_cfg.tool_policies.insert("tasks".into(), "ask".into());
        full_cfg.tool_policies.insert("shell".into(), "deny".into());
        save_agent_autonomy_config(&full_aid, &full_cfg).unwrap();

        assert_eq!(
            check_agent_tool_policy(Some(&full_aid), "tasks", false).unwrap(),
            "allow"
        );
        let deny_err = check_agent_tool_policy(Some(&full_aid), "shell", true)
            .expect_err("explicit deny must stay blocked under fullAccess");
        assert!(deny_err.contains("set to 'deny'"));

        let ro_agent = crate::agents::create_agent(Some(json!({
            "name": "Finding1 ReadOnly Agent",
            "engine": "antigravity",
            "brief": "Checks ask remains blocked under readOnly",
            "defaultMode": "readOnly"
        })));
        let ro_aid = ro_agent["id"].as_str().unwrap().to_string();
        let mut ro_cfg = AgentAutonomyConfig::default();
        ro_cfg.tool_policies.insert("tasks".into(), "ask".into());
        save_agent_autonomy_config(&ro_aid, &ro_cfg).unwrap();

        let ro_err = check_agent_tool_policy(Some(&ro_aid), "tasks", true)
            .expect_err("ask must remain blocked under readOnly");
        assert!(ro_err.contains("Policy denied"));

        let fx_agent = crate::agents::create_agent(Some(json!({
            "name": "Finding3 FX Clamp Agent",
            "engine": "fx",
            "brief": "Checks fx provider clamp enforces ask even under fullAccess",
            "defaultMode": "fullAccess"
        })));
        let fx_aid = fx_agent["id"].as_str().unwrap().to_string();
        if let Some(profile) = crate::persist::agents()
            .lock()
            .unwrap()
            .iter_mut()
            .find(|a| a.id == fx_aid)
        {
            profile.engine = "fx".to_string();
        }
        let mut fx_cfg = AgentAutonomyConfig::default();
        fx_cfg.tool_policies.insert("tasks".into(), "ask".into());
        save_agent_autonomy_config(&fx_aid, &fx_cfg).unwrap();

        let fx_err = check_agent_tool_policy(Some(&fx_aid), "tasks", false)
            .expect_err("fx provider clamp must block ask even when agent defaultMode is fullAccess");
        assert!(fx_err.contains("fx"));

        crate::persist::agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != full_aid && a.id != ro_aid && a.id != fx_aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&full_aid));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&ro_aid));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&fx_aid));
    }

    #[test]
    fn ctx_v5_handlers_fold_status_restore_cache_report_and_read_original_image() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let sid = format!("agent-tools-ctx-{}", Uuid::new_v4().simple());

        // Empty fold_status
        let empty_status = execute_ctx_fold_status(&engine, Some(&sid)).unwrap();
        assert_eq!(empty_status["found"], false);

        // Seed fold state + CCR block
        let msgs = vec![
            kite_ctx::FoldMessage {
                id: "m1".to_string(),
                role: kite_ctx::FoldRole::User,
                content_type: kite_ctx::FoldContentType::Text,
                text: "Initial goal".to_string(),
                tool_name: None,
                tool_call_id: None,
            },
            kite_ctx::FoldMessage {
                id: "m2".to_string(),
                role: kite_ctx::FoldRole::Assistant,
                content_type: kite_ctx::FoldContentType::Text,
                text: "Detailed analysis at src/main.rs:10".to_string(),
                tool_name: None,
                tool_call_id: None,
            },
        ];
        let cfg = kite_ctx::FoldConfig {
            preserve_recent_messages: 0,
            ..kite_ctx::FoldConfig::default()
        };
        let turn = kite_ctx::process_turn(&msgs, &kite_ctx::FoldState::default(), &cfg, 500);
        let m2_ref = turn.state.ref_by_raw.get("m2").unwrap().clone();
        let folded = kite_ctx::apply_fold(
            &msgs,
            &turn.state,
            &[kite_ctx::FoldRangeSpec {
                start_ref: m2_ref.clone(),
                end_ref: m2_ref,
                summary: String::new(),
                topic: Some("analysis".to_string()),
            }],
            &cfg,
            Some(engine.ccr()),
        );
        assert_eq!(folded.blocks_created, 1);
        let block_id = folded.created_block_ids[0].clone();
        kite_ctx::save_fold_state(engine.store(), &sid, None, &folded.state).unwrap();

        let status = execute_ctx_fold_status(&engine, Some(&sid)).unwrap();
        assert_eq!(status["found"], true);
        assert_eq!(status["activeBlocks"], 1);

        // fold_restore to_file: true
        let out_dir = std::env::temp_dir().join(format!("kite-ctx-restore-{}", Uuid::new_v4().simple()));
        let restored_file =
            execute_ctx_fold_restore(&engine, &sid, &block_id, true, Some(&out_dir)).unwrap();
        assert_eq!(restored_file["mode"], "to_file");
        let restored_path = PathBuf::from(restored_file["path"].as_str().unwrap());
        assert!(restored_path.exists());
        let _ = std::fs::remove_dir_all(&out_dir);

        // fold_restore inline
        let restored_inline =
            execute_ctx_fold_restore(&engine, &sid, &block_id, false, None).unwrap();
        assert_eq!(restored_inline["mode"], "inline");
        assert_eq!(restored_inline["restoredInline"], true);

        // cache_report (session + global)
        engine
            .cache_ledger()
            .record_sample(
                &sid,
                &kite_ctx::CacheSample {
                    at_ms: 1000,
                    input_tokens: 1000,
                    cached_tokens: 800,
                    output_tokens: 100,
                },
                &kite_ctx::SampleMeta {
                    model: Some("gemini-4-hydrogen".to_string()),
                    provider: Some("antigravity".to_string()),
                    cred_fp: Some("cred1".to_string()),
                    effort_fp: Some("medium".to_string()),
                    sys_fp: Some("sys1".to_string()),
                    canon_sys_fp: Some("csys1".to_string()),
                    body_digest: Some("body1".to_string()),
                    ..Default::default()
                },
            )
            .unwrap();
        let sess_report = execute_ctx_cache_report(&engine, Some(&sid), true).unwrap();
        assert_eq!(sess_report["scope"], "session");
        assert!(sess_report["text"].as_str().unwrap().contains("GRAND LEDGER"));
        let global_report = execute_ctx_cache_report(&engine, None, false).unwrap();
        assert_eq!(global_report["scope"], "global");

        // read_original_image
        let img_hash = engine
            .ccr()
            .put(
                "data:image/png;base64,iVBORw0KGgo=",
                "[rescaled_image 640x480]",
                "image_rescale",
                kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
            )
            .unwrap();
        let img_res = execute_ctx_read_original_image(&engine, &img_hash, false, None).unwrap();
        assert_eq!(img_res["mime"], "image/png");
        assert_eq!(img_res["dataUri"], "data:image/png;base64,iVBORw0KGgo=");
    }
}
