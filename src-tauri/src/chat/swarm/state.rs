use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::Notify;

use super::*;
use crate::acp::extract_mentions;
use crate::chat::models::{default_mode, provider_ok};
use crate::chat::subagents::{
    emit_swarm_event, is_safe_swarm_id, provision_subagent_worktree,
    register_swarm_worker_subagent_run, remembered_provider_defaults, resolve_git_repo_root,
    sanitize_swarm_id, set_thread_effort_option, try_remove_clean_worktree, SwarmBoardPost,
    SwarmChannel, SwarmMember, SwarmState, SwarmSystemAttentionItem,
};
use crate::chat::threads::blank_thread;
use crate::chat::threads::touch;
use crate::chat::utils::{chat_log, now_ms};
use crate::dispatch::cli::{SwarmChannelAction, SwarmCommand};
use crate::dispatch::types::DispatchError;
use crate::persist::{persist_async, roaming_app_dir, threads, workspace_path};

pub type SwarmTurnLauncher<'a> = &'a dyn Fn(&str, &str) -> Result<(), String>;

pub(super) struct WaitChannel {
    pub(super) condvar: (Mutex<u64>, Condvar),
    pub(super) notify: Notify,
    pub(super) active_coordinator_waiters: AtomicUsize,
}

impl WaitChannel {
    fn new() -> Self {
        Self {
            condvar: (Mutex::new(0), Condvar::new()),
            notify: Notify::new(),
            active_coordinator_waiters: AtomicUsize::new(0),
        }
    }
}

pub(super) fn swarm_state_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

pub const MAX_WAIT_HUB_ENTRIES: usize = 256;

pub(super) fn wait_hub() -> &'static Mutex<HashMap<String, Arc<WaitChannel>>> {
    static HUB: OnceLock<Mutex<HashMap<String, Arc<WaitChannel>>>> = OnceLock::new();
    HUB.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn wait_channel_for_in(
    map: &mut HashMap<String, Arc<WaitChannel>>,
    coord_thread_id: &str,
) -> Arc<WaitChannel> {
    if let Some(existing) = map.get(coord_thread_id) {
        return Arc::clone(existing);
    }
    if map.len() >= MAX_WAIT_HUB_ENTRIES {
        let idle_keys: Vec<String> = map
            .iter()
            .filter(|(_, entry)| Arc::strong_count(entry) == 1)
            .map(|(k, _)| k.clone())
            .collect();
        for key in idle_keys {
            if map.len() < MAX_WAIT_HUB_ENTRIES {
                break;
            }
            map.remove(&key);
        }
    }
    map.entry(coord_thread_id.to_string())
        .or_insert_with(|| Arc::new(WaitChannel::new()))
        .clone()
}

pub(super) fn wait_channel_for(coord_thread_id: &str) -> Arc<WaitChannel> {
    let mut map = wait_hub().lock().unwrap_or_else(|e| e.into_inner());
    wait_channel_for_in(&mut map, coord_thread_id)
}

pub(super) fn cleanup_settled_wait_channel_in(
    map: &mut HashMap<String, Arc<WaitChannel>>,
    thread_id: &str,
) -> bool {
    if map
        .get(thread_id)
        .is_some_and(|entry| Arc::strong_count(entry) == 1)
    {
        map.remove(thread_id);
        true
    } else {
        false
    }
}

pub fn cleanup_settled_wait_channel(thread_id: &str) -> bool {
    let Ok(mut map) = wait_hub().lock() else {
        return false;
    };
    cleanup_settled_wait_channel_in(&mut map, thread_id)
}

pub(super) fn notify_swarm_waiters(coord_thread_id: &str) {
    let channel = {
        let map = wait_hub().lock().unwrap_or_else(|e| e.into_inner());
        map.get(coord_thread_id).cloned()
    };
    if let Some(channel) = channel {
        if let Ok(mut gen_guard) = channel.condvar.0.lock() {
            *gen_guard = gen_guard.wrapping_add(1);
            channel.condvar.1.notify_all();
        }
        channel.notify.notify_waiters();
    }
}

pub(super) fn valid_worker_name(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 48 {
        return false;
    }
    if matches!(trimmed, "coordinator" | "all" | "human" | "user") {
        return false;
    }
    let mut chars = trimmed.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    first.is_ascii_lowercase()
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_')
}

pub(super) fn resolve_base_dir(coord_thread_id: &str, cwd: Option<&str>) -> Option<PathBuf> {
    let thread_dirs = threads().lock().ok().and_then(|all| {
        let t = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_thread_id))?;
        Some((
            t.get("worktreePath")
                .or_else(|| t.get("workingDirectory"))
                .and_then(Value::as_str)
                .map(PathBuf::from),
            t.get("workspaceId")
                .and_then(Value::as_str)
                .map(str::to_string),
        ))
    });
    let from_thread = thread_dirs.and_then(|(direct_dir, ws_id)| {
        direct_dir.or_else(|| ws_id.as_deref().and_then(workspace_path).map(PathBuf::from))
    });
    from_thread
        .or_else(|| {
            cwd.map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
        })
        .filter(|p| !p.as_os_str().is_empty())
}

pub const MAX_OVERVIEW_BYTES: usize = 65_536;
pub const STUCK_THRESHOLD_MS: i64 = 10 * 60 * 1000;

pub(super) fn swarm_json_path(coord_thread_id: &str, swarm_id: &str, cwd: Option<&str>) -> PathBuf {
    let base = resolve_base_dir(coord_thread_id, cwd).unwrap_or_else(roaming_app_dir);
    let safe_id = sanitize_swarm_id(swarm_id, coord_thread_id);
    base.join(".kite")
        .join("chat")
        .join("swarms")
        .join(format!("{safe_id}.json"))
}

pub(super) fn swarm_overview_dir(swarm_json: &Path, swarm_id: &str) -> PathBuf {
    let fallback_stem = swarm_json
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("default");
    let safe_id = sanitize_swarm_id(swarm_id, fallback_stem);
    swarm_json
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(safe_id)
}

pub(super) fn infer_system_role(name: &str, explicit: Option<&str>) -> String {
    if let Some(sr) = explicit {
        let norm = sr.trim().to_ascii_lowercase();
        if matches!(norm.as_str(), "worker" | "narrator" | "monitor") {
            return norm;
        }
    }
    let lower = name.trim().to_ascii_lowercase();
    if lower == "narrator" || lower.starts_with("narrator-") {
        "narrator".to_string()
    } else if lower == "monitor" || lower.starts_with("monitor-") {
        "monitor".to_string()
    } else {
        "worker".to_string()
    }
}

pub(super) fn classify_failure_kind(msg: &str) -> &'static str {
    if crate::chat::turn_pipeline::is_malformed_function_call_message(msg) {
        return "error";
    }
    let lower = msg.to_ascii_lowercase();
    if lower.contains("resource_exhausted")
        || lower.contains("quota")
        || lower.contains("429")
        || lower.contains("exhausted your capacity")
        || lower.contains("rate limit")
        || lower.contains("rate_limit")
    {
        "quota"
    } else {
        "error"
    }
}

fn looks_like_failure_text(text: &str) -> bool {
    if classify_failure_kind(text) == "quota" {
        return true;
    }
    let lower = text.to_ascii_lowercase();
    lower.contains("error")
        || lower.contains("failed")
        || lower.contains("failure")
        || lower.contains("exception")
        || lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("crashed")
}

pub fn compute_system_attention(
    state: &SwarmState,
    now_unix_ms: i64,
) -> Vec<SwarmSystemAttentionItem> {
    let mut items = Vec::new();
    for m in &state.members {
        if m.state.eq_ignore_ascii_case("killed") {
            continue;
        }
        let failure_detail = m
            .failure_message
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                if m.state.eq_ignore_ascii_case("stopped") {
                    m.current_activity
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && looks_like_failure_text(s))
                } else {
                    None
                }
            });

        if let Some(detail) = failure_detail {
            let kind = m
                .failure_kind
                .as_deref()
                .filter(|k| matches!(*k, "error" | "quota"))
                .unwrap_or_else(|| classify_failure_kind(detail));
            items.push(SwarmSystemAttentionItem {
                id: format!("sys-{kind}-{}", m.name),
                kind: kind.to_string(),
                member: m.name.clone(),
                child_thread_id: m.child_thread_id.clone(),
                text: format!(
                    "@{} {}: {}",
                    m.name,
                    if kind == "quota" {
                        "hit quota limit"
                    } else {
                        "failed"
                    },
                    detail
                ),
                detail: Some(detail.to_string()),
                since_unix_ms: m.last_active_unix_ms,
            });
            continue;
        }

        if m.state.eq_ignore_ascii_case("working") {
            if let Some(last_active) = m.last_active_unix_ms {
                let elapsed = now_unix_ms.saturating_sub(last_active);
                if elapsed > STUCK_THRESHOLD_MS {
                    let mins = (elapsed / 60_000).max(10);
                    items.push(SwarmSystemAttentionItem {
                        id: format!("sys-stuck-{}", m.name),
                        kind: "stuck".to_string(),
                        member: m.name.clone(),
                        child_thread_id: m.child_thread_id.clone(),
                        text: format!("@{} inactive for {}m without updates", m.name, mins),
                        detail: m.current_activity.clone(),
                        since_unix_ms: Some(last_active),
                    });
                }
            }
        }
    }
    items
}

pub(super) fn resolve_caller_scope(from_address: &str) -> Result<(String, String), DispatchError> {
    let raw = from_address
        .trim()
        .strip_prefix("thread:")
        .unwrap_or(from_address.trim())
        .to_string();
    if raw.is_empty() {
        return Err(DispatchError::BadArgs);
    }
    let lower = raw.to_ascii_lowercase();
    if lower.starts_with("sessiondock-")
        || lower.starts_with("pty:")
        || lower.starts_with("term-")
        || lower.starts_with("terminal:")
    {
        return Err(DispatchError::UnknownAddress);
    }
    if let Ok(all) = threads().lock() {
        if let Some(caller_thread) = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(raw.as_str()))
        {
            if let (Some(parent), Some(member_name)) = (
                caller_thread
                    .get("swarmParentThreadId")
                    .and_then(Value::as_str),
                caller_thread
                    .get("swarmMemberName")
                    .and_then(Value::as_str),
            ) {
                return Ok((parent.to_string(), member_name.to_string()));
            }
        }
    }
    Ok((raw, "coordinator".to_string()))
}

pub(super) fn load_swarm_state(coord_thread_id: &str, cwd: Option<&str>) -> (SwarmState, PathBuf) {
    let (from_thread, coord_model) = threads()
        .lock()
        .ok()
        .map(|all| {
            if let Some(t) = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_thread_id))
            {
                let model = t
                    .get("model")
                    .and_then(Value::as_str)
                    .map(str::to_string);
                let state = t
                    .get("swarmState")
                    .and_then(|v| serde_json::from_value::<SwarmState>(v.clone()).ok());
                (state, model)
            } else {
                (None, None)
            }
        })
        .unwrap_or((None, None));

    let default_id = sanitize_swarm_id(&format!("swarm_{coord_thread_id}"), coord_thread_id);
    if let Some(mut state) = from_thread {
        if !is_safe_swarm_id(&state.swarm_id) {
            state.swarm_id = default_id.clone();
        }
        if state.coordinator_model.is_none() {
            state.coordinator_model = coord_model;
        }
        state.system_attention = compute_system_attention(&state, now_ms());
        let path = swarm_json_path(coord_thread_id, &state.swarm_id, cwd);
        return (state, path);
    }

    let path = swarm_json_path(coord_thread_id, &default_id, cwd);
    if let Ok(raw) = fs::read_to_string(&path) {
        if let Ok(mut state) = serde_json::from_str::<SwarmState>(&raw) {
            if !is_safe_swarm_id(&state.swarm_id) {
                state.swarm_id = default_id.clone();
            }
            if state.coordinator_model.is_none() {
                state.coordinator_model = coord_model;
            }
            state.system_attention = compute_system_attention(&state, now_ms());
            return (state, path);
        }
    }

    (SwarmState::empty_for(coord_thread_id, coord_model), path)
}

fn truncate_utf8_preview(text: &str, max_chars: usize) -> String {
    let mut count = 0usize;
    let mut end_byte = text.len();
    for (idx, _) in text.char_indices() {
        if count == max_chars {
            end_byte = idx;
            break;
        }
        count += 1;
    }
    if end_byte < text.len() {
        format!("{}… [truncated]", &text[..end_byte])
    } else {
        text.to_string()
    }
}

pub(super) fn synthesize_auto_overview(state: &SwarmState, now_unix_ms: i64) -> Value {
    let as_of_seq = state.posts.iter().map(|p| p.seq).max().unwrap_or(0);
    let active_members: Vec<&SwarmMember> = state
        .members
        .iter()
        .filter(|m| !m.state.eq_ignore_ascii_case("killed"))
        .collect();
    let total = active_members.len();
    let working_count = active_members
        .iter()
        .filter(|m| m.state.eq_ignore_ascii_case("working"))
        .count();
    let stopped_count = active_members
        .iter()
        .filter(|m| m.state.eq_ignore_ascii_case("stopped"))
        .count();
    let settled_count = total.saturating_sub(working_count);
    let progress = if total == 0 {
        0
    } else {
        (settled_count * 100) / total
    };

    let phase_name = if total == 0 {
        "Initializing"
    } else if stopped_count > 0 || !state.system_attention.is_empty() {
        "Attention Needed"
    } else if working_count > 0 {
        "Executing"
    } else {
        "Completed"
    };

    let headline = if total == 0 {
        format!("{} — waiting for workers", state.title)
    } else if working_count == 0 && stopped_count == 0 {
        format!("{} — all {} worker(s) settled", state.title, total)
    } else {
        format!(
            "{} — {}/{} settled ({} active{})",
            state.title,
            settled_count,
            total,
            working_count,
            if stopped_count > 0 {
                format!(", {stopped_count} stopped")
            } else {
                String::new()
            }
        )
    };

    let attention: Vec<Value> = state
        .system_attention
        .iter()
        .map(|item| {
            let sev = if item.kind == "stuck" { "med" } else { "high" };
            json!({
                "id": item.id,
                "kind": item.kind,
                "severity": sev,
                "title": item.text,
                "why": item.detail,
            })
        })
        .collect();

    let workstreams: Vec<Value> = state
        .members
        .iter()
        .map(|m| {
            let ws_state = match m.state.to_ascii_lowercase().as_str() {
                "working" => "active",
                "stopped" => {
                    if m.failure_message.is_some() {
                        "failed"
                    } else {
                        "blocked"
                    }
                }
                "waiting" | "killed" => "done",
                _ => "queued",
            };
            let note = m
                .failure_message
                .as_deref()
                .or(m.current_activity.as_deref())
                .or(m.brief.as_deref())
                .map(|s| truncate_utf8_preview(s.trim(), 160));
            json!({
                "id": format!("ws-{}", m.name),
                "title": format!("@{} ({})", m.name, m.role),
                "owners": [m.name],
                "state": ws_state,
                "note": note,
            })
        })
        .collect();

    let milestones: Vec<Value> = state
        .posts
        .iter()
        .filter(|p| p.text.to_ascii_lowercase().contains("[done]"))
        .rev()
        .take(10)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|p| {
            json!({
                "id": format!("ms-{}", p.seq),
                "text": format!("#{} @{}: {}", p.seq, p.author, truncate_utf8_preview(p.text.trim(), 200)),
            })
        })
        .collect();

    let mut risks: Vec<Value> = state
        .posts
        .iter()
        .filter(|p| {
            let lower = p.text.to_ascii_lowercase();
            lower.contains("[stall]") || lower.contains("[blocked]")
        })
        .rev()
        .take(10)
        .collect::<Vec<_>>()
        .into_iter()
        .rev()
        .map(|p| {
            json!({
                "id": format!("risk-post-{}", p.seq),
                "text": format!("#{} @{}: {}", p.seq, p.author, truncate_utf8_preview(p.text.trim(), 200)),
            })
        })
        .collect();
    for item in &state.system_attention {
        if risks.len() >= 12 {
            break;
        }
        risks.push(json!({
            "id": format!("risk-{}", item.id),
            "text": item.text,
        }));
    }

    json!({
        "version": 1,
        "autoGenerated": true,
        "as_of_seq": as_of_seq,
        "updated_at": now_unix_ms.to_string(),
        "headline": headline,
        "phase": {
            "name": phase_name,
            "label": phase_name,
            "progress": progress,
            "index": settled_count,
            "total": total,
        },
        "attention": attention,
        "workstreams": workstreams,
        "milestones": milestones,
        "risks": risks,
    })
}

pub(super) fn save_and_broadcast_swarm(coord_thread_id: &str, path: &Path, state: &mut SwarmState) {
    let now = now_ms();
    state.system_attention = compute_system_attention(state, now);
    let should_auto_overview = !state.members.is_empty()
        && (state.view_json.is_none()
            || state
                .view_json
                .as_ref()
                .and_then(|v| v.get("autoGenerated"))
                .and_then(Value::as_bool)
                == Some(true));
    if should_auto_overview {
        state.view_json = Some(synthesize_auto_overview(state, now));
        state.view_updated_at_unix_ms = Some(now);
    }

    if let Some(parent) = path.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            chat_log(&format!(
                "[swarm] failed to create dir {}: {err}",
                parent.display()
            ));
        }
    }
    match serde_json::to_string_pretty(state) {
        Ok(pretty) => {
            if let Err(err) = fs::write(path, pretty) {
                chat_log(&format!(
                    "[swarm] failed to write {}: {err}",
                    path.display()
                ));
            }
        }
        Err(err) => {
            chat_log(&format!("[swarm] failed to serialize swarm state: {err}"));
        }
    }
    if let Ok(mut all) = threads().lock() {
        if let Some(coord) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_thread_id))
        {
            coord["swarmId"] = json!(state.swarm_id);
            coord["swarmState"] = serde_json::to_value(&*state).unwrap_or(Value::Null);
            touch(coord);
        }
    }
    persist_async();
    emit_swarm_event(coord_thread_id, state);
    notify_swarm_waiters(coord_thread_id);
}

pub(super) fn next_seq(state: &SwarmState) -> u64 {
    state.posts.iter().map(|p| p.seq).max().unwrap_or(0) + 1
}

pub(super) fn ensure_channel(state: &mut SwarmState, channel_name: &str) -> Result<(), DispatchError> {
    let ch = channel_name.trim().trim_start_matches('#').to_ascii_lowercase();
    if ch.is_empty() {
        return Err(DispatchError::BadArgs);
    }
    if let Some(existing) = state.channels.iter().find(|c| c.name == ch) {
        if existing.archived {
            return Err(DispatchError::DestinationGone);
        }
        return Ok(());
    }
    state.channels.push(SwarmChannel {
        name: ch,
        topic: None,
        archived: false,
    });
    Ok(())
}

pub(super) fn member_matches_post(member: &SwarmMember, post: &SwarmBoardPost) -> bool {
    if member.state == "killed" || member.name.eq_ignore_ascii_case(&post.author) {
        return false;
    }
    let member_lower = member.name.to_ascii_lowercase();
    for raw_mention in &post.mentions {
        let m = raw_mention.trim().to_ascii_lowercase();
        let Some(target) = m.strip_prefix('@') else {
            continue;
        };
        if target == "all" {
            return true;
        }
        if let Some(ch) = target.strip_prefix('#') {
            if member
                .channels
                .iter()
                .any(|sub| sub.eq_ignore_ascii_case(ch))
            {
                return true;
            }
            continue;
        }
        if target == member_lower
            || member_lower
                .strip_prefix(target)
                .and_then(|rest| rest.strip_prefix('-'))
                .is_some_and(|suffix| {
                    !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit())
                })
        {
            return true;
        }
    }
    false
}

pub(super) fn coordinator_matches_post(post: &SwarmBoardPost) -> bool {
    if post.author.eq_ignore_ascii_case("coordinator") {
        return false;
    }
    let text_lower = post.text.to_ascii_lowercase();
    if text_lower.contains("[stall]")
        || text_lower.contains("[done]")
        || text_lower.contains("[blocked]")
    {
        return true;
    }
    post.mentions
        .iter()
        .any(|m| m.eq_ignore_ascii_case("@coordinator") || m.eq_ignore_ascii_case("@all"))
}

pub(super) fn is_coordinator_busy(coord_tid: &str) -> bool {
    let live_busy = crate::chat::runtime::live_turns()
        .lock()
        .ok()
        .is_some_and(|live| {
            live.by_thread
                .get(coord_tid)
                .and_then(|run_id| live.runs.get(run_id))
                .is_some_and(|run| !run.finished && !run.closing)
        });
    if live_busy {
        return true;
    }
    threads()
        .lock()
        .ok()
        .is_some_and(|all| {
            all.iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(coord_tid))
                .and_then(|t| t.get("status").and_then(Value::as_str))
                == Some("running")
        })
}

pub(super) fn swarm_context_engine() -> Option<Arc<kite_ctx::ContextEngine>> {
    if cfg!(test) && std::env::var_os(kite_ctx::ENV_DB_PATH).is_none() {
        static TEST_FALLBACK: OnceLock<Option<Arc<kite_ctx::ContextEngine>>> = OnceLock::new();
        TEST_FALLBACK
            .get_or_init(|| kite_ctx::ContextEngine::open_in_memory().ok().map(Arc::new))
            .clone()
    } else {
        crate::context_monitor::shared_context_engine().ok()
    }
}

fn store_ccr_and_marker(
    engine: Option<&kite_ctx::ContextEngine>,
    original: &str,
    strategy: &str,
) -> Option<String> {
    let eng = engine?;
    let trimmed = original.trim();
    if trimmed.is_empty() || kite_ctx::CcrStore::is_bare_marker(trimmed) {
        return None;
    }
    eng.ccr()
        .put(original, "", strategy, "runtime:swarm_board")
        .ok()
        .map(|hash| format!("<<ccr:{hash}>>"))
}

fn budget_single_post_text(
    text: &str,
    max_post_bytes: usize,
    engine: Option<&kite_ctx::ContextEngine>,
) -> (String, bool) {
    let trimmed = text.trim();
    let looks_json = (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || (trimmed.starts_with('[') && trimmed.ends_with(']'));

    let mut candidate = if looks_json && text.len() > 512 {
        if let Some(eng) = engine {
            match kite_ctx::SmartCrusher::default().crush(text, Some(eng.ccr())) {
                Ok(crushed) if crushed.output.len() < text.len() => crushed.output,
                _ => text.to_string(),
            }
        } else {
            text.to_string()
        }
    } else {
        text.to_string()
    };

    let mut changed = candidate.len() < text.len();
    if candidate.len() > max_post_bytes {
        let lower = text.to_ascii_lowercase();
        let head_ratio = if lower.contains("error")
            || lower.contains("[blocked]")
            || lower.contains("[stall]")
            || lower.contains("failed")
        {
            kite_ctx::FAILURE_HEAD_RATIO
        } else {
            kite_ctx::GENERAL_HEAD_RATIO
        };
        let marker = if candidate.contains("<<ccr:") {
            None
        } else {
            store_ccr_and_marker(engine, text, "head_tail")
        };
        candidate = kite_ctx::truncate_utf8_head_tail(
            &candidate,
            max_post_bytes,
            head_ratio,
            marker.as_deref(),
        );
        changed = true;
    }

    (candidate, changed)
}

pub(super) fn format_posts_with_engine(
    posts: &[&SwarmBoardPost],
    max_total_bytes: usize,
    engine: Option<&kite_ctx::ContextEngine>,
) -> String {
    if posts.is_empty() {
        return "(no matching swarm board posts)".to_string();
    }

    let raw_joined = posts
        .iter()
        .map(|p| format!("#{} [#{}] @{}: {}", p.seq, p.channel, p.author, p.text))
        .collect::<Vec<_>>()
        .join("\n");

    let per_post_cap = max_total_bytes.saturating_sub(256).max(512);
    let mut any_changed = false;
    let lines: Vec<String> = posts
        .iter()
        .map(|p| {
            let (budgeted_text, changed) = budget_single_post_text(&p.text, per_post_cap, engine);
            if changed {
                any_changed = true;
            }
            format!("#{} [#{}] @{}: {}", p.seq, p.channel, p.author, budgeted_text)
        })
        .collect();

    let mut joined = lines.join("\n");
    if joined.len() > max_total_bytes {
        let marker = store_ccr_and_marker(engine, &raw_joined, "head_tail");
        joined = kite_ctx::truncate_utf8_head_tail(
            &joined,
            max_total_bytes,
            kite_ctx::GENERAL_HEAD_RATIO,
            marker.as_deref(),
        );
        any_changed = true;
    }

    if any_changed {
        if let Some(eng) = engine {
            let raw_tokens = kite_ctx::estimate_tokens(&raw_joined).max(1);
            let compressed_tokens = kite_ctx::estimate_tokens(&joined).max(1);
            if compressed_tokens < raw_tokens {
                let _ = eng.ledger().record(&kite_ctx::LedgerEventInput {
                    session_id: "swarm".to_string(),
                    agent: "swarm".to_string(),
                    provider: "local".to_string(),
                    model: "default".to_string(),
                    category: "runtime".to_string(),
                    command_or_tool: "runtime:swarm_board".to_string(),
                    raw_tokens,
                    compressed_tokens,
                    cache_hit: false,
                    overhead_ms: 0,
                });
            }
        }
    }

    joined
}

pub(super) fn format_posts(posts: &[&SwarmBoardPost]) -> String {
    let engine = swarm_context_engine();
    format_posts_with_engine(posts, kite_ctx::DEFAULT_INLINE_MAX_BYTES, engine.as_deref())
}

pub(super) fn format_loop_alert_badge(
    store: Option<&kite_ctx::store::ContextStore>,
    member_session_id: Option<&str>,
) -> &'static str {
    let Some(st) = store else {
        return "";
    };
    let Some(sid) = member_session_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return "";
    };
    let lg = kite_ctx::loop_guard::LoopGuardStore::new(st.clone());
    if lg.load_turn(sid).ok().flatten().is_some_and(|g| g.aborted) {
        return " [loop-alert]";
    }
    let has_abort_event = st
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT 1 FROM loop_guard_events
                 WHERE session_id = ?1 AND kind = 'abort' AND shadow = 0
                 LIMIT 1",
            )?;
            let mut rows = stmt.query(rusqlite::params![sid])?;
            Ok(rows.next()?.is_some())
        })
        .unwrap_or(false);
    if has_abort_event {
        " [loop-alert]"
    } else {
        ""
    }
}

pub(super) fn format_status(state: &SwarmState) -> String {
    let engine = crate::context_monitor::shared_context_engine().ok();
    format_status_with_store(state, engine.as_ref().map(|e| e.store()))
}

pub(super) fn format_status_with_store(
    state: &SwarmState,
    store: Option<&kite_ctx::store::ContextStore>,
) -> String {
    let head = state.posts.iter().map(|p| p.seq).max().unwrap_or(0);
    let mut lines = vec![format!(
        "Swarm \"{}\" ({}) | head: #{} | members: {}",
        state.title,
        state.swarm_id,
        head,
        state.members.len()
    )];
    for m in &state.members {
        let sys_tag = m
            .system_role
            .as_deref()
            .filter(|sr| *sr != "worker")
            .map(|sr| format!(" role={sr}"))
            .unwrap_or_default();
        let loop_alert = format_loop_alert_badge(store, m.child_thread_id.as_deref());
        lines.push(format!(
            "  @{:<16} state={:<8}{} provider={} model={} workspace={} channels=[{}] lastReadSeq={}{}",
            m.name,
            m.state,
            sys_tag,
            m.provider.as_deref().unwrap_or("inherit"),
            m.model.as_deref().unwrap_or("default"),
            m.workspace_mode.as_deref().unwrap_or("inherit"),
            m.channels.join(","),
            m.last_read_seq,
            loop_alert,
        ));
    }
    if !state.system_attention.is_empty() {
        lines.push("System Attention:".to_string());
        for item in &state.system_attention {
            lines.push(format!("  [{}] {}", item.kind, item.text));
        }
    }
    lines.join("\n")
}

pub(super) fn build_worker_initial_prompt(
    state: &SwarmState,
    member: &SwarmMember,
    brief_post: &SwarmBoardPost,
    role_instructions: Option<(&str, &str)>,
    fork_digest: Option<&str>,
) -> String {
    let role_block = role_instructions
        .map(|(slug, body)| (slug.trim(), body.trim()))
        .filter(|(_, body)| !body.is_empty())
        .map(|(slug, body)| format!("Role Profile (`{slug}`):\n{body}\n\n"))
        .unwrap_or_default();
    let system_role_block = match member.system_role.as_deref() {
        Some("narrator") => {
            "System Role (`narrator`): Synthesize swarm activity into the Overview using MCP `kite_swarm` (`action: \"view\"`, `view_json`, optional `view_html` <= 64 KB). `view_json` must be a JSON object with `{version, as_of_seq, updated_at, headline, phase, attention, workstreams, milestones, risks, feedback_ack}`. Read board updates via `kite_swarm` (`action: \"read\"`) and never spam `@all`.\n\n"
        }
        Some("monitor") => {
            "System Role (`monitor`): Watch worker health via `kite_swarm` (`action: \"status\"` / `\"read\"`). Only post `@coordinator [stall] ...` when a worker is genuinely stalled or blocked to break stalls; avoid spamming `@all`.\n\n"
        }
        _ => "",
    };
    let read_only = crate::dispatch::role::is_read_only_role(&member.role)
        || role_instructions.is_some_and(|(slug, _)| crate::dispatch::role::is_read_only_role(slug));
    let read_only_block = if read_only {
        "Read-Only Boundary: Do NOT edit, create, or delete workspace files.\n\n"
    } else {
        "- Engineering hygiene: keep production files <= 1,000 lines; extract cohesive submodules/hooks or sibling *_tests.rs instead of growing monoliths, and never delete functionality arbitrarily.\n\n"
    };
    let fork_block = fork_digest
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|digest| format!("Forked Context Digest:\n{digest}\n\n"))
        .unwrap_or_default();
    format!(
        "[Swarm Assignment — \"{}\"]\n\
        Roster Handle: @{}\n\
        Subscribed Channels: {}\n\
        Coordination Protocol: You belong to Swarm `{}`.\n\
        - Use MCP `kite_swarm` first: `action: \"post\"` with `message: \"@coordinator [done] ...\"` (or `[stall]` / `[blocked]`), and `action: \"read\"` with `since: {}`.\n\
        - Keep board posts concise; put large outputs/dumps into `kite_ctx` (`action: \"share_put\"`) and post the `<<ccr:HASH>>` or key reference instead of wall-of-text logs.\n\
        - Stop immediately after posting `@coordinator [done] ...` (do NOT poll `read`/`wait`).\n\n\
        {}{}{}{}\
        Assignment Post #{} [#{}]:\n{}",
        state.title,
        member.name,
        member.channels.join(", "),
        state.swarm_id,
        brief_post.seq,
        role_block,
        system_role_block,
        read_only_block,
        fork_block,
        brief_post.seq,
        brief_post.channel,
        member.brief.as_deref().unwrap_or(&brief_post.text),
    )
}

pub(super) fn build_worker_wakeup_prompt(title: &str, member: &SwarmMember, posts: &[SwarmBoardPost]) -> String {
    let refs: Vec<&SwarmBoardPost> = posts.iter().collect();
    let formatted = format_posts(&refs);
    let max_seq = posts.iter().map(|p| p.seq).max().unwrap_or(member.last_read_seq);
    format!(
        "[Swarm @mention Wakeup — \"{}\" | head #{}]\n\
        You are @{}. New board messages woke you up.\n\
        - Reply concisely on the board via MCP `kite_swarm` (`action: \"post\"`, `message: \"@coordinator [done|stall] ...\"`), put large outputs into `kite_ctx` (`action: \"share_put\"`), and stop immediately when done.\n\n\
        Unread Board Posts:\n{}",
        title, max_seq, member.name, formatted
    )
}

pub(super) fn build_coordinator_wakeup_prompt(state: &SwarmState, posts: &[SwarmBoardPost]) -> String {
    let refs: Vec<&SwarmBoardPost> = posts.iter().collect();
    let formatted = format_posts(&refs);
    let max_seq = posts.iter().map(|p| p.seq).max().unwrap_or(state.last_coordinator_wake_seq);
    format!(
        "[Swarm Coordinator Wakeup — \"{}\" ({}) | head #{}]\n\
        Workers posted new updates requiring coordinator attention. Review them and use MCP `kite_swarm`: `action: \"post\"` to respond, `action: \"wait\"` (`since: {}`, `until: \"all_settled\"`) to await a wave, `action: \"merge\"` to harvest worktree edits, or `action: \"kill\"` when finished.\n\n\
        Unread Board Posts:\n{}\n\n\
        Swarm Status:\n{}",
        state.title,
        state.swarm_id,
        max_seq,
        max_seq,
        formatted,
        format_status(state),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wait_hub_caps_idle_entries_and_preserves_referenced_waiters() {
        let mut map: HashMap<String, Arc<WaitChannel>> = HashMap::new();
        let active_waiter = wait_channel_for_in(&mut map, "coord-active");
        for i in 0..(MAX_WAIT_HUB_ENTRIES + 20) {
            let _ = wait_channel_for_in(&mut map, &format!("coord-idle-{i}"));
        }
        assert_eq!(map.len(), MAX_WAIT_HUB_ENTRIES);
        assert!(
            map.contains_key("coord-active"),
            "wait channel held by an active waiter (strong_count > 1) must not be evicted"
        );
        assert!(!cleanup_settled_wait_channel_in(&mut map, "coord-active"));
        drop(active_waiter);
        assert!(cleanup_settled_wait_channel_in(&mut map, "coord-active"));
        assert!(!map.contains_key("coord-active"));
    }
}
