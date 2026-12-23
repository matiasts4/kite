use crate::persist::{is_argos_primary_agent_id, AgentProfile, ARGOS_PRIMARY_AGENT_ID};
use crate::remote::auth::{host_name, now_unix_ms};
use crate::remote::events::RemoteEventBus;
use crate::remote::hub::HubNodeDigest;
use crate::remote::rpc::{
    blocking, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};
use serde_json::{json, Value};
use std::sync::Arc;

pub const MAX_WATCH_ROSTER: usize = 6;
pub const MAX_WATCH_APPROVALS: usize = 8;
pub const MAX_APPROVAL_SUMMARY_CHARS: usize = 40;
pub const MAX_SNIPPET_CHARS: usize = 80;
pub const MAX_RECENT_MESSAGES_PER_AGENT: usize = 4;
pub const MAX_MESSAGE_TEXT_CHARS: usize = 240;
pub const MAX_WATCH_DIGEST_BYTES: usize = 4096;

pub const WATCH_RPC_REGISTRY: &[RpcMethodSpec] = &[RpcMethodSpec {
    method: "watch.digest",
    desktop_policy: RpcDesktopPolicy::DesktopAllowed,
    required_scope: RpcScopeRequirement::Observe,
}];

pub fn find_watch_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    WATCH_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub fn truncate_single_line(raw: &str, max_chars: usize) -> String {
    let collapsed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = collapsed.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() && max_chars > 1 {
        let trimmed: String = prefix.chars().take(max_chars - 1).collect();
        format!("{trimmed}…")
    } else {
        prefix
    }
}

pub fn resolve_pack_figure_id(agent: &AgentProfile) -> &'static str {
    if is_argos_primary_agent_id(&agent.id) || agent.name.trim().eq_ignore_ascii_case("argos") {
        return "argos";
    }
    let identity = format!(
        "{} {} {}",
        agent.avatar.as_deref().unwrap_or(""),
        agent.id,
        agent.name
    )
    .to_ascii_lowercase();

    // Pass 1: explicit Pack archetype / avatar identifiers take strict precedence.
    if identity.contains("hunter") || identity.contains("cazador") {
        return "hunter";
    }
    if identity.contains("sentinel") || identity.contains("centinela") {
        return "sentinel";
    }
    if identity.contains("tracker") || identity.contains("rastreador") {
        return "tracker";
    }
    if identity.contains("scout") || identity.contains("arctic") {
        return "scout";
    }
    if identity.contains("watcher") || identity.contains("vigia") {
        return "watcher";
    }
    if identity.contains("coordinator") {
        return "coordinator";
    }

    // Pass 2: infer from purpose keywords only when no explicit archetype matched.
    let purpose = agent.purpose.to_ascii_lowercase();
    if purpose.contains("security") || purpose.contains("audit") || purpose.contains("review") {
        "sentinel"
    } else if purpose.contains("explore") || purpose.contains("research") {
        "tracker"
    } else if purpose.contains("browser") || purpose.contains("qa") {
        "scout"
    } else if purpose.contains("monitor") || purpose.contains("ops") {
        "watcher"
    } else if purpose.contains("orchestr") {
        "coordinator"
    } else if purpose.contains("code") || purpose.contains("fix") || purpose.contains("implement") {
        "hunter"
    } else {
        "alpha"
    }
}

pub fn classify_approval_risk_tier(approval: &Value) -> &'static str {
    if let Some(explicit) = approval
        .get("riskTier")
        .or_else(|| approval.get("severity"))
        .and_then(Value::as_str)
    {
        let norm = explicit.trim().to_ascii_lowercase();
        if norm == "critical" {
            return "critical";
        }
        if norm == "high" {
            return "high";
        }
        if norm == "low" {
            return "low";
        }
    }

    let text = format!(
        "{} {} {} {}",
        approval.get("command").and_then(Value::as_str).unwrap_or(""),
        approval.get("tool").and_then(Value::as_str).unwrap_or(""),
        approval.get("title").and_then(Value::as_str).unwrap_or(""),
        approval
            .get("summary")
            .or_else(|| approval.get("description"))
            .and_then(Value::as_str)
            .unwrap_or("")
    )
    .to_ascii_lowercase();

    const CRITICAL_PATTERNS: &[&str] = &[
        "rm -rf",
        "force-push",
        "push --force",
        "push -f",
        "reset --hard",
        "drop table",
        "drop database",
        "format ",
        "chmod 777",
        "sudo ",
        "delete ",
        "destroy",
    ];
    if CRITICAL_PATTERNS.iter().any(|pat| text.contains(pat)) {
        return "critical";
    }

    const HIGH_PATTERNS: &[&str] = &[
        "shell",
        "exec",
        "bash",
        "powershell",
        "write",
        "edit",
        "install",
        "deploy",
        "git push",
        "commit",
        "publish",
    ];
    if HIGH_PATTERNS.iter().any(|pat| text.contains(pat)) {
        return "high";
    }
    "low"
}

fn is_top_level_active_thread(t: &Value) -> bool {
    if crate::chat::archived_at_ms(t).is_some() {
        return false;
    }
    let has_parent = t
        .get("parentThreadId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    !has_parent
}

fn thread_updated_ms(t: &Value) -> i64 {
    t.get("updatedAtUnixMs")
        .or_else(|| t.get("createdAtUnixMs"))
        .and_then(Value::as_i64)
        .unwrap_or(0)
}

fn truncate_multiline(raw: &str, max_chars: usize) -> String {
    let cleaned_lines: Vec<String> = raw
        .lines()
        .map(|l| l.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|l| !l.is_empty())
        .collect();
    let joined = cleaned_lines.join("\n");
    let mut chars = joined.chars();
    let prefix: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() && max_chars > 1 {
        let trimmed: String = prefix.chars().take(max_chars - 1).collect();
        format!("{trimmed}…")
    } else {
        prefix
    }
}

fn extract_thread_recent_messages(t: &Value, max_items: usize, max_chars: usize) -> Vec<Value> {
    let Some(items) = t.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut collected: Vec<Value> = Vec::new();
    for item in items.iter().rev() {
        if collected.len() >= max_items {
            break;
        }
        let role = item.get("role").and_then(Value::as_str).unwrap_or("");
        if role != "assistant" && role != "user" {
            continue;
        }
        let Some(raw) = item
            .get("text")
            .or_else(|| item.get("content"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let ts = item
            .get("createdAtUnixMs")
            .or_else(|| item.get("timestampMs"))
            .and_then(Value::as_i64);
        let mut msg = json!({
            "role": role,
            "text": truncate_multiline(raw, max_chars),
        });
        if let Some(ts_ms) = ts {
            msg["timestampMs"] = json!(ts_ms);
        }
        collected.push(msg);
    }
    collected.reverse();
    collected
}

fn extract_thread_last_snippet(t: &Value, max_chars: usize) -> String {
    if let Some(items) = t.get("items").and_then(Value::as_array) {
        for item in items.iter().rev() {
            let role = item.get("role").and_then(Value::as_str).unwrap_or("");
            if role != "assistant" && role != "user" {
                continue;
            }
            let text = item
                .get("text")
                .or_else(|| item.get("content"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(raw) = text {
                return truncate_single_line(raw, max_chars);
            }
        }
    }
    t.get("title")
        .and_then(Value::as_str)
        .map(|s| truncate_single_line(s, max_chars))
        .unwrap_or_default()
}

fn urgency_rank(live_state: &str) -> u8 {
    match live_state {
        "needs_you" => 0,
        "issue" => 1,
        "working" => 2,
        "done" => 3,
        "waiting" => 4,
        _ => 5,
    }
}

fn approval_summary(approval: &Value, thread_title: &str) -> String {
    let candidate = approval
        .get("summary")
        .or_else(|| approval.get("command"))
        .or_else(|| approval.get("title"))
        .or_else(|| approval.get("tool"))
        .or_else(|| approval.get("description"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(thread_title);
    truncate_single_line(candidate, MAX_APPROVAL_SUMMARY_CHARS)
}

fn trim_digest_to_budget(payload: &mut Value) {
    let fits = |v: &Value| serde_json::to_vec(v).map(|b| b.len()).unwrap_or(usize::MAX) <= MAX_WATCH_DIGEST_BYTES;
    if fits(payload) {
        return;
    }

    // Pass 1: trim older recentMessages on non-primary roster entries first, keeping 2 newest.
    if let Some(roster) = payload.get_mut("roster").and_then(Value::as_array_mut) {
        for (idx, entry) in roster.iter_mut().enumerate() {
            if idx == 0 {
                continue;
            }
            if let Some(msgs) = entry.get_mut("recentMessages").and_then(Value::as_array_mut) {
                while msgs.len() > 2 {
                    msgs.remove(0);
                }
            }
        }
    }
    if fits(payload) {
        return;
    }

    // Pass 2: shorten recentMessages text down to 120 chars, then drop non-primary message tails.
    if let Some(roster) = payload.get_mut("roster").and_then(Value::as_array_mut) {
        for entry in roster.iter_mut() {
            if let Some(msgs) = entry.get_mut("recentMessages").and_then(Value::as_array_mut) {
                for m in msgs.iter_mut() {
                    if let Some(txt) = m.get("text").and_then(Value::as_str).map(str::to_string) {
                        m["text"] = json!(truncate_multiline(&txt, 120));
                    }
                }
            }
        }
    }
    if fits(payload) {
        return;
    }

    if let Some(roster) = payload.get_mut("roster").and_then(Value::as_array_mut) {
        for (idx, entry) in roster.iter_mut().enumerate() {
            if idx > 1 {
                entry["recentMessages"] = json!([]);
            }
        }
    }
    if fits(payload) {
        return;
    }

    // Pass 3: tighten roster snippets down to 36 chars and clear remaining recentMessages if still over budget.
    if let Some(roster) = payload.get_mut("roster").and_then(Value::as_array_mut) {
        for entry in roster.iter_mut() {
            if let Some(snip) = entry.get("lastSnippet").and_then(Value::as_str).map(str::to_string) {
                entry["lastSnippet"] = json!(truncate_single_line(&snip, 36));
            }
        }
    }
    if fits(payload) {
        return;
    }

    if let Some(roster) = payload.get_mut("roster").and_then(Value::as_array_mut) {
        for entry in roster.iter_mut() {
            entry["recentMessages"] = json!([]);
            entry["lastSnippet"] = json!("");
        }
    }
    if fits(payload) {
        return;
    }

    // Pass 4: drop trailing non-primary roster entries, then trailing approvals until <= 4096 bytes.
    while !fits(payload) {
        let popped_roster = payload
            .get_mut("roster")
            .and_then(Value::as_array_mut)
            .filter(|arr| arr.len() > 1)
            .and_then(|arr| arr.pop())
            .is_some();
        if popped_roster {
            continue;
        }
        let popped_approval = payload
            .get_mut("pendingApprovals")
            .and_then(Value::as_array_mut)
            .filter(|arr| !arr.is_empty())
            .and_then(|arr| arr.pop())
            .is_some();
        if !popped_approval {
            break;
        }
    }
}

pub fn build_watch_digest_from_snapshots(
    agents: &[AgentProfile],
    threads: &[Value],
    live_runs: &[Value],
    estop_active: bool,
    latest_seq: u64,
    machine: &str,
    now_ms: i64,
) -> Value {
    let active_threads: Vec<&Value> = threads
        .iter()
        .filter(|t| is_top_level_active_thread(t))
        .collect();

    let mut pending_approvals: Vec<Value> = active_threads
        .iter()
        .flat_map(|t| {
            let Some(thread_id) = t.get("id").and_then(Value::as_str) else {
                return Vec::new();
            };
            let title = t.get("title").and_then(Value::as_str).unwrap_or("Session");
            let agent_id = t
                .get("profileId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(ARGOS_PRIMARY_AGENT_ID);
            crate::chat::runtime::approval_queue::pending_approvals_for_thread(t)
                .into_iter()
                .map(|approval| {
                    let approval_id = approval
                        .get("id")
                        .or_else(|| approval.get("requestId"))
                        .and_then(Value::as_str)
                        .unwrap_or(thread_id);
                    let created_at = approval
                        .get("createdAtUnixMs")
                        .and_then(Value::as_i64)
                        .unwrap_or_else(|| thread_updated_ms(t));
                    json!({
                        "approvalId": approval_id,
                        "threadId": thread_id,
                        "agentId": agent_id,
                        "riskTier": classify_approval_risk_tier(&approval),
                        "summary": approval_summary(&approval, title),
                        "machine": machine,
                        "createdAtUnixMs": created_at,
                    })
                })
                .collect::<Vec<Value>>()
        })
        .collect();

    pending_approvals.sort_by(|a, b| {
        let rank = |v: &Value| match v.get("riskTier").and_then(Value::as_str).unwrap_or("low") {
            "critical" => 0u8,
            "high" => 1,
            _ => 2,
        };
        rank(a).cmp(&rank(b)).then_with(|| {
            b.get("createdAtUnixMs")
                .and_then(Value::as_i64)
                .unwrap_or(0)
                .cmp(&a.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0))
        })
    });
    pending_approvals.truncate(MAX_WATCH_APPROVALS);

    // Curated roster: Argos primary + pinned agents (up to MAX_WATCH_ROSTER).
    let mut selected_agents: Vec<AgentProfile> = Vec::new();
    if let Some(argos) = agents.iter().find(|a| is_argos_primary_agent_id(&a.id)) {
        selected_agents.push(argos.clone());
    } else {
        selected_agents.push(crate::persist::default_argos_primary_agent());
    }
    for agent in agents {
        if is_argos_primary_agent_id(&agent.id) || !agent.pinned {
            continue;
        }
        selected_agents.push(agent.clone());
    }

    let mut roster_rows: Vec<(bool, u8, i32, String, Value)> = selected_agents
        .into_iter()
        .map(|agent| {
            let is_argos = is_argos_primary_agent_id(&agent.id);
            let mut matching_threads: Vec<&Value> = active_threads
                .iter()
                .copied()
                .filter(|t| {
                    let pid = t
                        .get("profileId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    match pid {
                        Some(id) => id == agent.id,
                        None => is_argos,
                    }
                })
                .collect();
            matching_threads.sort_by_key(|t| std::cmp::Reverse(thread_updated_ms(t)));
            let primary_thread = matching_threads.first().copied();
            let active_thread_id = primary_thread
                .and_then(|t| t.get("id").and_then(Value::as_str))
                .map(str::to_string);

            let has_pending = matching_threads
                .iter()
                .any(|t| t.get("pendingApproval").is_some_and(|v| !v.is_null()));
            let has_live_run = live_runs.iter().any(|r| {
                let r_profile = r.get("profileId").and_then(Value::as_str);
                let r_tid = r.get("threadId").and_then(Value::as_str);
                r_profile == Some(agent.id.as_str())
                    || (is_argos && r_profile.is_none_or(|s| s.trim().is_empty()))
                    || active_thread_id
                        .as_deref()
                        .is_some_and(|tid| r_tid == Some(tid))
            });
            let thread_status = primary_thread
                .and_then(|t| t.get("status").and_then(Value::as_str))
                .unwrap_or("idle");
            let unread_count = matching_threads
                .iter()
                .filter(|t| t.get("unread").and_then(Value::as_bool).unwrap_or(false))
                .count();

            let live_state = if has_pending {
                "needs_you"
            } else if thread_status.eq_ignore_ascii_case("error")
                || thread_status.eq_ignore_ascii_case("failed")
            {
                "issue"
            } else if has_live_run
                || thread_status.eq_ignore_ascii_case("running")
                || thread_status.eq_ignore_ascii_case("streaming")
            {
                "working"
            } else if unread_count > 0 {
                "done"
            } else {
                "waiting"
            };

            let last_snippet = primary_thread
                .map(|t| extract_thread_last_snippet(t, MAX_SNIPPET_CHARS))
                .unwrap_or_default();
            let recent_messages = primary_thread
                .map(|t| {
                    extract_thread_recent_messages(
                        t,
                        MAX_RECENT_MESSAGES_PER_AGENT,
                        MAX_MESSAGE_TEXT_CHARS,
                    )
                })
                .unwrap_or_default();

            let row = json!({
                "agentId": agent.id,
                "name": truncate_single_line(&agent.name, 24),
                "figureId": resolve_pack_figure_id(&agent),
                "liveState": live_state,
                "activeThreadId": active_thread_id,
                "machine": machine,
                "lastSnippet": last_snippet,
                "recentMessages": recent_messages,
                "unreadCount": unread_count,
            });
            (
                !is_argos,
                urgency_rank(live_state),
                agent.order,
                agent.name.to_ascii_lowercase(),
                row,
            )
        })
        .collect();

    roster_rows.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
            .then_with(|| a.3.cmp(&b.3))
    });
    let roster: Vec<Value> = roster_rows
        .into_iter()
        .take(MAX_WATCH_ROSTER)
        .map(|(_, _, _, _, row)| row)
        .collect();

    let mut payload = json!({
        "protocol": "kite-watch-digest/v1",
        "machine": machine,
        "roster": roster,
        "pendingApprovals": pending_approvals,
        "estopActive": estop_active,
        "runningCount": live_runs.len(),
        "latestSeq": latest_seq,
        "generatedAtMs": now_ms,
    });
    trim_digest_to_budget(&mut payload);
    payload
}

pub fn build_local_hub_digest_from_snapshots(
    threads: &[Value],
    live_runs: &[Value],
    workspace_count: usize,
    machine: &str,
    now_ms: i64,
) -> HubNodeDigest {
    let mut active_threads: Vec<&Value> = threads
        .iter()
        .filter(|t| is_top_level_active_thread(t))
        .collect();
    active_threads.sort_by_key(|t| std::cmp::Reverse(thread_updated_ms(t)));

    let mut approvals = Vec::new();
    let mut error_count = 0usize;

    for t in &active_threads {
        if let Some(status) = t.get("status").and_then(Value::as_str) {
            if status.eq_ignore_ascii_case("error") || status.eq_ignore_ascii_case("failed") {
                error_count += 1;
            }
        }
        for approval in crate::chat::runtime::approval_queue::pending_approvals_for_thread(t) {
            let tid = t.get("id").and_then(Value::as_str).unwrap_or("");
            let title = t.get("title").and_then(Value::as_str).unwrap_or("Session");
            let approval_id = approval
                .get("id")
                .or_else(|| approval.get("requestId"))
                .and_then(Value::as_str)
                .unwrap_or(tid);
            approvals.push(json!({
                "approvalId": approval_id,
                "threadId": tid,
                "title": title,
                "riskTier": classify_approval_risk_tier(&approval),
                "summary": approval_summary(&approval, title),
            }));
        }
    }

    let compact_threads: Vec<Value> = active_threads
        .iter()
        .take(20)
        .map(|t| {
            json!({
                "id": t.get("id").cloned().unwrap_or(Value::Null),
                "title": t.get("title").cloned().unwrap_or_else(|| json!("Chat")),
                "status": t.get("status").cloned().unwrap_or_else(|| json!("idle")),
                "profileId": t.get("profileId").cloned().unwrap_or(Value::Null),
                "workspaceId": t.get("workspaceId").cloned().unwrap_or(Value::Null),
                "updatedAtUnixMs": thread_updated_ms(t),
            })
        })
        .collect();

    HubNodeDigest {
        node_id: "self".to_string(),
        name: machine.to_string(),
        base_url: "local".to_string(),
        candidate_urls: crate::remote::current_candidate_urls(),
        host_os: Some(std::env::consts::OS.to_string()),
        reachable: true,
        last_seen_unix_ms: Some(now_ms),
        live_run_count: live_runs.len(),
        pending_approval_count: approvals.len(),
        error_count,
        workspace_count,
        threads: compact_threads,
        approvals,
    }
}

async fn collect_live_top_level_runs() -> Vec<Value> {
    let mut live_runs = crate::chat_commands::list_live_chat_runs(None).await;
    live_runs.retain(|r| {
        !r.get("parentThreadId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
    });
    live_runs
}

pub async fn build_watch_digest(events: &Arc<RemoteEventBus>) -> Result<Value, RpcError> {
    let live_runs = collect_live_top_level_runs().await;
    let latest_seq = events.latest_seq();
    let now = now_unix_ms();
    let machine = host_name();
    blocking(move || {
        let agents = crate::persist::list_agents_snapshot();
        let threads_snapshot: Vec<Value> = {
            let guard = crate::persist::threads()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.clone()
        };
        let estop_active = crate::estop::get_estop_status_snapshot().active;
        build_watch_digest_from_snapshots(
            &agents,
            &threads_snapshot,
            &live_runs,
            estop_active,
            latest_seq,
            &machine,
            now,
        )
    })
    .await
}

pub async fn collect_local_hub_digest(now_ms: i64) -> HubNodeDigest {
    let live_runs = collect_live_top_level_runs().await;
    let machine = host_name();
    blocking(move || {
        let workspace_count = crate::persist::list_workspaces_snapshot().len();
        let threads_snapshot: Vec<Value> = {
            let guard = crate::persist::threads()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            guard.clone()
        };
        build_local_hub_digest_from_snapshots(
            &threads_snapshot,
            &live_runs,
            workspace_count,
            &machine,
            now_ms,
        )
    })
    .await
    .unwrap_or_else(|_| HubNodeDigest {
        node_id: "self".to_string(),
        name: host_name(),
        base_url: "local".to_string(),
        candidate_urls: crate::remote::current_candidate_urls(),
        host_os: Some(std::env::consts::OS.to_string()),
        reachable: true,
        last_seen_unix_ms: Some(now_ms),
        live_run_count: 0,
        pending_approval_count: 0,
        error_count: 0,
        workspace_count: 0,
        threads: Vec::new(),
        approvals: Vec::new(),
    })
}

pub async fn handle_watch_rpc(
    ctx: &RpcContext,
    method: &str,
    _params: Value,
) -> Result<Value, RpcError> {
    match method {
        "watch.digest" => build_watch_digest(&ctx.events).await,
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown watch method '{method}'."),
        )),
    }
}
