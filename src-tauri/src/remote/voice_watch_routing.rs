use crate::persist::is_argos_primary_agent_id;
use crate::remote::rpc::{blocking, opt_str, RpcContext, RpcError};
use serde_json::{json, Value};
use std::time::Instant;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct VoiceTargetRouting {
    pub agent_id: Option<String>,
    pub thread_id: Option<String>,
    pub workspace_id: Option<String>,
}

pub fn extract_voice_target_routing(params: &Value) -> VoiceTargetRouting {
    let agent_id = opt_str(params, "agentId").or_else(|| opt_str(params, "agent_id"));
    let thread_id = opt_str(params, "threadId").or_else(|| opt_str(params, "thread_id"));
    let workspace_id = opt_str(params, "workspaceId").or_else(|| opt_str(params, "workspace_id"));
    VoiceTargetRouting {
        agent_id,
        thread_id,
        workspace_id,
    }
}

pub fn attach_voice_target_fields(req_payload: &mut Value, params: &Value) {
    let routing = extract_voice_target_routing(params);
    if let Some(agent_id) = routing.agent_id {
        req_payload["agentId"] = json!(agent_id);
    }
    if let Some(thread_id) = routing.thread_id {
        req_payload["threadId"] = json!(thread_id);
    }
}

fn is_candidate_thread(t: &Value) -> bool {
    if crate::chat::archived_at_ms(t).is_some() {
        return false;
    }
    !t.get("parentThreadId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
}

fn updated_ms(t: &Value) -> i64 {
    t.get("updatedAtUnixMs")
        .or_else(|| t.get("createdAtUnixMs"))
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

/// Deterministically resolves the target thread ID for headless voice turns when Desktop GUI is detached.
pub fn resolve_headless_target_thread_id(
    routing: &VoiceTargetRouting,
    threads: &[Value],
) -> Option<String> {
    if let Some(explicit) = routing.thread_id.as_deref() {
        if threads
            .iter()
            .any(|t| t.get("id").and_then(Value::as_str) == Some(explicit))
        {
            return Some(explicit.to_string());
        }
    }

    let mut candidates: Vec<&Value> = threads
        .iter()
        .filter(|t| is_candidate_thread(t))
        .collect();
    candidates.sort_by_key(|t| std::cmp::Reverse(updated_ms(t)));

    fn thread_ws(t: &Value) -> Option<&str> {
        t.get("workspaceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
    fn thread_profile(t: &Value) -> Option<&str> {
        t.get("profileId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }

    if let Some(agent_id) = routing.agent_id.as_deref() {
        let is_argos = is_argos_primary_agent_id(agent_id);
        let matches_agent = |t: &Value| match thread_profile(t) {
            Some(pid) => pid == agent_id,
            None => is_argos,
        };
        if let Some(ws) = routing.workspace_id.as_deref() {
            if let Some(t) = candidates
                .iter()
                .copied()
                .find(|t| matches_agent(t) && thread_ws(t) == Some(ws))
            {
                return t.get("id").and_then(Value::as_str).map(str::to_string);
            }
        }
        if let Some(t) = candidates.iter().copied().find(|t| matches_agent(t)) {
            return t.get("id").and_then(Value::as_str).map(str::to_string);
        }
    }

    if let Some(ws) = routing.workspace_id.as_deref() {
        if let Some(t) = candidates.iter().copied().find(|t| thread_ws(t) == Some(ws)) {
            return t.get("id").and_then(Value::as_str).map(str::to_string);
        }
    }

    candidates
        .first()
        .and_then(|t| t.get("id").and_then(Value::as_str))
        .map(str::to_string)
}

pub fn should_use_headless_voice_fallback(params: &Value, routing: &VoiceTargetRouting) -> bool {
    routing.thread_id.is_some()
        || routing.agent_id.is_some()
        || params
            .get("allowHeadlessFallback")
            .and_then(Value::as_bool)
            .unwrap_or(false)
}

/// Dispatches a voice turn directly to a persisted session when the Desktop GUI WebView is unavailable
/// (e.g. headless daemon or always-on VPS host) AND the caller explicitly targeted an agent/thread
/// or opted into `allowHeadlessFallback: true`.
pub async fn handle_headless_voice_turn(
    ctx: &RpcContext,
    params: &Value,
    turn_id: &str,
    transcript: &str,
    stt_ms: Option<u64>,
    started: Instant,
) -> Result<Value, RpcError> {
    let routing = extract_voice_target_routing(params);
    if !should_use_headless_voice_fallback(params, &routing) {
        return Err(RpcError::new(
            "argos_unavailable",
            "Desktop GUI is not attached to handle Argos turns.",
        ));
    }
    let routing_for_lookup = routing.clone();
    let target_thread_id = blocking(move || {
        let guard = crate::persist::threads()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        resolve_headless_target_thread_id(&routing_for_lookup, &guard)
    })
    .await?;

    let Some(thread_id) = target_thread_id else {
        return Err(RpcError::new(
            "argos_unavailable",
            "Desktop GUI is not attached and no target thread exists for headless voice routing.",
        ));
    };

    let mut turn_params = json!({
        "threadId": thread_id,
        "prompt": transcript,
    });
    if let Some(ref agent_id) = routing.agent_id {
        turn_params["agentId"] = json!(agent_id);
    }
    if let Some(ref ws_id) = routing.workspace_id {
        turn_params["workspaceId"] = json!(ws_id);
    }

    let res = if routing.agent_id.is_some() {
        crate::chat_commands::start_agent_chat_turn(Some(turn_params)).await
    } else {
        crate::chat_commands::start_chat_turn(Some(turn_params)).await
    };
    if let Some(err) = res.get("error").and_then(Value::as_str) {
        return Err(RpcError::internal(err));
    }

    let run_id = res
        .get("runId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let cursor = run_id.as_ref().map(|r| (r.clone(), 0u64));
    ctx.subscribe_thread(&thread_id, cursor);
    ctx.events.ensure_thread_watcher(thread_id.clone());

    let mut out = json!({
        "ok": true,
        "headless": true,
        "turnId": turn_id,
        "transcript": transcript,
        "threadId": thread_id,
        "agentId": routing.agent_id,
        "runId": run_id,
        "reply": "Sent to active session.",
        "overallSuccess": true,
        "totalMs": started.elapsed().as_millis() as u64,
    });
    if let Some(ms) = stt_ms {
        out["sttMs"] = json!(ms);
    }
    Ok(out)
}
