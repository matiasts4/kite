use crate::remote::auth::{host_name, now_unix_ms, AuthStore};
use crate::remote::events::{active_run_cursor, RemoteEventBus};
use crate::remote::preview_proxy::PreviewSessionStore;
use crate::remote::voice::handle_voice;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
pub struct RpcError {
    pub code: String,
    pub message: String,
}

impl RpcError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self { code: code.into(), message: message.into() }
    }
    pub fn invalid_params(msg: impl Into<String>) -> Self { Self::new("invalid_params", msg) }
    pub fn internal(msg: impl Into<String>) -> Self { Self::new("internal_error", msg) }
}

pub struct RpcContext {
    pub auth: Arc<AuthStore>,
    pub events: Arc<RemoteEventBus>,
    pub subscribed_threads: Arc<Mutex<HashSet<String>>>,
    pub device_id: String,
    pub preview_sessions: Arc<PreviewSessionStore>,
}

impl RpcContext {
    pub fn subscribe_thread(&self, thread_id: &str, cursor: Option<(String, u64)>) {
        let inserted = self
            .subscribed_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(thread_id.to_string());
        if inserted {
            self.events.add_thread_subscriber(thread_id, cursor);
        } else {
            self.events.ensure_thread_watcher(thread_id.to_string());
        }
    }

    pub fn unsubscribe_thread(&self, thread_id: &str) {
        let removed = self
            .subscribed_threads
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(thread_id);
        if removed {
            self.events.remove_thread_subscriber(thread_id);
        }
    }
}

pub async fn dispatch_frame(ctx: &RpcContext, raw: &str) -> Option<String> {
    dispatch_frame_with_options(ctx, raw, false).await
}

pub async fn dispatch_frame_with_options(
    ctx: &RpcContext,
    raw: &str,
    update_only: bool,
) -> Option<String> {
    let parsed: Value = match serde_json::from_str(raw) {
        Ok(v) => v,
        Err(err) => return Some(err_frame("", RpcError::new("invalid_json", format!("Malformed JSON: {err}")))),
    };
    match parsed.get("type").and_then(Value::as_str).unwrap_or("") {
        "ping" => Some(json!({ "type": "pong", "ts": parsed.get("ts").cloned().unwrap_or_else(|| json!(now_unix_ms())) }).to_string()),
        "pong" => None,
        "req" => {
            let id = parsed.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let method = parsed.get("method").and_then(Value::as_str).unwrap_or("").trim();
            if method.is_empty() {
                return Some(err_frame(&id, RpcError::invalid_params("RPC method is required.")));
            }
            if update_only
                && !matches!(
                    method,
                    "system.ping" | "mobile.update.check"
                )
            {
                return Some(err_frame(
                    &id,
                    RpcError::new(
                        "upgrade_required",
                        "Legacy query-token session is restricted to mobile OTA updates. Update Kite Mobile to v0.6.1+ to reconnect with WS ticket auth.",
                    ),
                ));
            }
            let params = parsed.get("params").cloned().unwrap_or_else(|| json!({}));
            Some(match dispatch_method(ctx, method, params).await {
                Ok(result) => json!({ "type": "res", "id": id, "ok": true, "result": result }).to_string(),
                Err(err) => err_frame(&id, err),
            })
        }
        _ => None,
    }
}

pub fn err_frame(id: &str, err: RpcError) -> String {
    json!({ "type": "res", "id": id, "ok": false, "error": { "code": err.code, "message": err.message } }).to_string()
}

pub fn req_str(params: &Value, key: &str) -> Result<String, RpcError> {
    opt_str(params, key).ok_or_else(|| RpcError::invalid_params(format!("{key} is required.")))
}

pub fn opt_str(params: &Value, key: &str) -> Option<String> {
    params.get(key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

pub async fn blocking<F, T>(f: F) -> Result<T, RpcError>
where
    F: FnOnce() -> T + Send + 'static,
    T: Send + 'static,
{
    tokio::task::spawn_blocking(f).await.map_err(|e| RpcError::internal(e.to_string()))
}

async fn project_thread(thread: Value) -> Result<Value, RpcError> {
    blocking(move || crate::chat::subagents::project_thread_for_ipc(thread)).await
}

fn git_err<T: serde::Serialize>(res: Result<T, crate::git::GitError>) -> Result<Value, RpcError> {
    let val = res.map_err(|e| RpcError::new(e.code, e.message))?;
    serde_json::to_value(val).map_err(|e| RpcError::internal(e.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RpcDesktopPolicy {
    DesktopAllowed,
    DesktopExcluded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RpcScopeRequirement {
    Any,
    Observe,
    Steer,
    Approve,
    Admin,
}

impl RpcScopeRequirement {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Any => "any",
            Self::Observe => "observe",
            Self::Steer => "steer",
            Self::Approve => "approve",
            Self::Admin => "admin",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RpcMethodSpec {
    pub method: &'static str,
    pub desktop_policy: RpcDesktopPolicy,
    pub required_scope: RpcScopeRequirement,
}

pub const RPC_METHOD_REGISTRY: &[RpcMethodSpec] = &[
    // System & Workspace
    RpcMethodSpec { method: "system.ping", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "system.bootstrap", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "system.set_locale", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "system.appearance.get", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "system.appearance.set", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "system.estop.status", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "system.estop.activate", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Any },
    RpcMethodSpec { method: "system.estop.resume", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "system.node_update", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "system.pairing.create", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "workspace.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "workspace.branches", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "workspace.changes", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "workspace.file_diff", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "workspace.file_preview", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "workspace.git_fetch", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "workspace.git_pull", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "workspace.git_checkout_branch", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "workspace.git_clone", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    // Remote Terminal (S3)
    RpcMethodSpec { method: "terminal.start", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "terminal.write", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "terminal.resize", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "terminal.kill", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "terminal.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "terminal.attach", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    // Thread
    RpcMethodSpec { method: "thread.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "thread.load", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "thread.mark_read", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "thread.create", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.send", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.queue", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.steer", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.cancel", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.configure", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.approve", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "thread.respond_input", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "thread.subscribe", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "thread.unsubscribe", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "thread.action_ledger", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "thread.undo_action", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "thread.rename", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.export_portable", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "thread.import_portable", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },

    // Event Replay, Receipts & Budgets
    RpcMethodSpec { method: "events.replay", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "receipts.summary", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "budgets.status", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },

    // Routines
    RpcMethodSpec { method: "routine.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "routine.run", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "routine.toggle", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },

    // Agents, Subagents, Swarms
    RpcMethodSpec { method: "agent.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.playbooks.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.playbooks.run", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.suggestions.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.suggestions.accept", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.suggestions.dismiss", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.suggestions.dismiss_all", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.items.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.items.answer", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "agent.skills.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.skills.toggle", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "agent.skills.set_flags", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "agent.skills.rollback", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "agent.pending_writes.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "agent.pending_writes.approve", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "agent.pending_writes.reject", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "subagent.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "subagent.run", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "subagent.wait", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "subagent.send", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "subagent.stop", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "swarm.state", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "swarm.post", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "swarm.kill", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },

    // Campaigns
    RpcMethodSpec { method: "campaign.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "campaign.save", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.draft_from_roadmap", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.upsert_focus", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.request_launch", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.digest", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "campaign.start", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.pause", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.resume", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "campaign.proposal.approve", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "campaign.slice.accept", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "campaign.slice.accept_all", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "campaign.slice.reject", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },

    // Providers, Context, Roadmap, Memory, Config
    RpcMethodSpec { method: "provider.models", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "context.summary", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "roadmap.snapshot", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "project_memory.context", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "project_memory.search", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "config.snapshot", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "config.apply", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },

    // Mandates & Argos
    RpcMethodSpec { method: "mandates.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "mandates.create", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "mandates.approve", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "mandates.reject", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Approve },
    RpcMethodSpec { method: "mandates.update_status", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "mandates.record_spend", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "mandates.classify", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "mandates.free_budget.get", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "mandates.free_budget.set", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "argos.brief.get", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "argos.brief.batch_answer", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "argos.reminders.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "argos.reminders.create", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "argos.reminders.cancel", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "argos.reminders.evaluate", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },

    // Remote Nodes, Marketplace, Previews, Mobile
    RpcMethodSpec { method: "remote_nodes.list", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "remote_nodes.sync_config", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "remote_nodes.pair_handoff", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "context_mirror.push", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "context_mirror.status", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "context_mirror.drain_proposals", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "memory_sync.push_deltas", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "memory_sync.pull_deltas", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "memory_sync.status", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "marketplace.characters.catalog", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "marketplace.characters.install", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "marketplace.characters.uninstall", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "marketplace.wallpapers.catalog", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "marketplace.wallpapers.install", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "marketplace.wallpapers.uninstall", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "preview.servers", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "preview.start", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "preview.stop", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "mobile.update.check", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Observe },

    // Voice (mobile-only, excluded from desktop RPC allowlist)
    RpcMethodSpec { method: "voice.transcribe", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.stt.start", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.stt.chunk", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.stt.stop", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.tts", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.argos.turn", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.proactive.resolve", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.realtime.start", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.realtime.audio", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.realtime.truncate", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.realtime.stop", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.realtime.tool_result", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "voice.realtime.send_text", desktop_policy: RpcDesktopPolicy::DesktopExcluded, required_scope: RpcScopeRequirement::Steer },
];

pub fn find_rpc_method_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    RPC_METHOD_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
        .or_else(|| crate::remote::agent_cockpit_rpc::find_agent_cockpit_rpc_spec(method))
        .or_else(|| crate::remote::hub::find_hub_rpc_spec(method))
        .or_else(|| crate::remote::push_quota_rpc::find_push_quota_rpc_spec(method))
        .or_else(|| crate::remote::session_lifecycle::find_lifecycle_rpc_spec(method))
        .or_else(|| crate::remote::media_detach::find_media_detach_rpc_spec(method))
        .or_else(|| crate::remote::sync_controls::find_sync_controls_rpc_spec(method))
        .or_else(|| crate::remote::watch_digest::find_watch_rpc_spec(method))
        .or_else(|| crate::quick_notes::rpc::find_quick_notes_rpc_spec(method))
}

pub fn is_desktop_allowed_rpc_method(method: &str) -> bool {
    find_rpc_method_spec(method).is_some_and(|spec| spec.desktop_policy == RpcDesktopPolicy::DesktopAllowed)
}

pub(crate) fn enforce_device_scope(ctx: &RpcContext, method: &str, required: RpcScopeRequirement) -> Result<(), RpcError> {
    let Some(scopes) = ctx.auth.get_device_scopes(&ctx.device_id) else {
        return Err(RpcError::new("unauthorized", "Device session is no longer valid or has been revoked."));
    };
    if required == RpcScopeRequirement::Any {
        return Ok(());
    }
    let req_str = required.as_str();
    if !scopes.iter().any(|s| s == "admin" || s == req_str) {
        return Err(RpcError::new("forbidden", format!("Device lacks required '{req_str}' scope for '{method}'.")));
    }
    Ok(())
}

fn is_automation_execution_rpc(method: &str) -> bool {
    matches!(
        method,
        "campaign.start" | "campaign.resume" | "campaign.create"
            | "playbook.run" | "agent.playbooks.run"
            | "routine.run" | "routine.create" | "routine.update" | "routine.toggle"
    )
}

pub async fn dispatch_method(ctx: &RpcContext, method: &str, params: Value) -> Result<Value, RpcError> {
    ctx.events.ensure_governance_event_bridge();
    if crate::remote::is_automations_disabled() && is_automation_execution_rpc(method) {
        return Err(RpcError::new(
            "automations_disabled",
            "Background routines and autonomous campaigns are disabled on this node (on-demand mode).",
        ));
    }
    let Some(spec) = find_rpc_method_spec(method) else {
        return Err(RpcError::new("method_not_found", format!("Unknown RPC method '{method}'.")));
    };
    enforce_device_scope(ctx, method, spec.required_scope)?;
    if method.starts_with("system.") || method.starts_with("workspace.") {
        handle_system_workspace(ctx, method, params).await
    } else if method.starts_with("terminal.") {
        crate::remote::terminal::handle_terminal_rpc(ctx, method, params).await
    } else if method == "thread.media.get" {
        crate::remote::media_detach::handle_media_detach_rpc(ctx, method, params).await
    } else if method.starts_with("thread.") {
        handle_thread(ctx, method, params).await
    } else if method.starts_with("remote.sync_policy.") {
        crate::remote::sync_controls::handle_sync_controls_rpc(ctx, method, params).await
    } else if method.starts_with("provider.") {
        handle_provider(method, params).await
    } else if crate::remote::agent_cockpit_rpc::is_agent_cockpit_rpc_method(method) {
        crate::remote::agent_cockpit_rpc::handle_agent_cockpit_rpc(ctx, method, params).await
    } else if method.starts_with("agent.") || method.starts_with("subagent.") || method.starts_with("swarm.") {
        handle_agents_swarms(ctx, method, params).await
    } else if method.starts_with("routine.") {
        handle_routines_rpc(method, params).await
    } else if method.starts_with("campaign.") {
        handle_campaigns(method, params).await
    } else if method.starts_with("mandates.") {
        handle_mandates(method, params).await
    } else if method.starts_with("argos.") {
        handle_argos_brief_rpc(method, params).await
    } else if method.starts_with("voice.") {
        handle_voice(ctx, method, params).await
    } else if method.starts_with("context.") || method.starts_with("roadmap.") || method.starts_with("project_memory.") {
        handle_context_roadmap_memory(method, params).await
    } else if method.starts_with("config.") {
        handle_config_sync(method, params).await
    } else if method.starts_with("remote_nodes.") {
        handle_remote_nodes_rpc(method, params).await
    } else if method.starts_with("hub.") {
        crate::remote::hub::handle_hub_rpc(ctx, method, params).await
    } else if method.starts_with("push.") || method.starts_with("notify.") || method.starts_with("quota.") {
        crate::remote::push_quota_rpc::handle_push_quota_rpc(ctx, method, params).await
    } else if method.starts_with("watch.") {
        crate::remote::watch_digest::handle_watch_rpc(ctx, method, params).await
    } else if method.starts_with("session.") {
        crate::remote::session_lifecycle::handle_session_lifecycle_rpc(ctx, method, params).await
    } else if method.starts_with("notes.") {
        crate::quick_notes::rpc::handle_quick_notes_rpc(ctx, method, params).await
    } else if method.starts_with("marketplace.") {
        crate::remote::gallery_sync::handle_marketplace_rpc(method, params).await
    } else if method.starts_with("preview.") {
        crate::remote::preview_proxy::handle_preview_rpc(ctx, method, params).await
    } else if method.starts_with("events.") || method.starts_with("receipts.") || method.starts_with("budgets.") {
        handle_events_receipts_budgets(ctx, method, params).await
    } else if method.starts_with("context_mirror.") {
        handle_context_mirror_rpc(ctx, method, params).await
    } else if method.starts_with("memory_sync.") {
        handle_memory_sync_rpc(ctx, method, params).await
    } else if method == "mobile.update.check" || method.starts_with("mobile.") {
        crate::remote::mobile_update::handle_mobile_rpc(method, params).await
    } else {
        Err(RpcError::new("method_not_found", format!("Unknown RPC method '{method}'.")))
    }
}

fn is_child_subagent_entry(entry: &Value) -> bool {
    let side_chat = entry
        .get("sideChat")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let started_by_agent = entry
        .get("startedByAgent")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let has_parent = entry
        .get("parentThreadId")
        .and_then(Value::as_str)
        .is_some_and(|p| !p.trim().is_empty());
    side_chat || (started_by_agent && has_parent)
}

async fn handle_system_workspace(ctx: &RpcContext, method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "system.ping" => Ok(json!({ "ok": true, "serverTimeMs": now_unix_ms(), "connectedClients": ctx.events.connected_clients() })),
        "system.bootstrap" => {
            let mut live_runs = crate::chat_commands::list_live_chat_runs(None).await;
            live_runs.retain(|r| !is_child_subagent_entry(r));
            let latest_event_seq = ctx.events.latest_seq();
            blocking(move || build_bootstrap_payload(live_runs, latest_event_seq)).await
        }
        "system.set_locale" => {
            let raw_locale = req_str(&params, "locale")?;
            let (normalized, _changed) = crate::remote::update_app_locale_state(&raw_locale)
                .map_err(RpcError::invalid_params)?;
            if let Some(app) = crate::get_app_handle() {
                use tauri::Emitter;
                let _ = app.emit("remote:locale-changed", json!({ "locale": normalized }));
            }
            ctx.events.publish(
                "system.locale_changed",
                json!({ "locale": normalized, "source": "remote" }),
            );
            Ok(json!({ "ok": true, "locale": normalized }))
        }
        "system.appearance.get" => {
            blocking(|| json!({ "appearance": crate::remote::gallery_sync::current_appearance_snapshot() })).await
        }
        "system.appearance.set" => {
            let appearance = blocking(move || {
                crate::remote::gallery_sync::apply_remote_appearance_patch(&params)
                    .map_err(RpcError::invalid_params)
            })
            .await??;
            if let Some(app) = crate::get_app_handle() {
                use tauri::Emitter;
                let _ = app.emit("remote:appearance-changed", appearance.clone());
            }
            ctx.events.publish(
                "system.appearance_changed",
                json!({ "appearance": appearance, "source": "remote" }),
            );
            Ok(json!({ "ok": true, "appearance": appearance }))
        }
        "system.estop.status" => {
            blocking(|| {
                let snap = crate::estop::get_estop_status_snapshot();
                serde_json::to_value(snap).map_err(|e| RpcError::internal(e.to_string()))
            })
            .await?
        }
        "system.estop.activate" => {
            if let Some(raw_reason) = params.get("reason") {
                if !raw_reason.is_null() && !raw_reason.is_string() {
                    return Err(RpcError::invalid_params("reason must be a string."));
                }
            }
            let reason = opt_str(&params, "reason");
            let activated_by = opt_str(&params, "activatedBy")
                .or_else(|| opt_str(&params, "activated_by"))
                .or_else(|| Some("mobile".to_string()));
            let snap = blocking(move || crate::estop::activate_estop_inner(reason, activated_by)).await?;
            if crate::get_app_handle().is_none() {
                ctx.events.publish_estop_changed(&snap);
            }
            serde_json::to_value(snap).map_err(|e| RpcError::internal(e.to_string()))
        }
        "system.estop.resume" => {
            let snap = blocking(crate::estop::resume_estop_inner).await?;
            if crate::get_app_handle().is_none() {
                ctx.events.publish_estop_changed(&snap);
            }
            serde_json::to_value(snap).map_err(|e| RpcError::internal(e.to_string()))
        }
        "workspace.list" => {
            let enriched = blocking(|| {
                let list = crate::persist::list_workspaces_snapshot();
                list.into_iter()
                    .map(|ws| {
                        let mut val = serde_json::to_value(&ws).unwrap_or_else(|_| json!({}));
                        if let Some(dir_str) = crate::persist::workspace_path(&ws.id) {
                            let dir = std::path::Path::new(&dir_str);
                            if dir.is_dir() {
                                if let Some(remote_url) =
                                    crate::dispatch::execution_host::read_local_git_remote_url(dir)
                                {
                                    val["gitRemoteUrl"] = json!(remote_url);
                                }
                                if let Some(branch) =
                                    crate::dispatch::execution_host::read_local_git_branch(dir)
                                {
                                    val["gitBranch"] = json!(branch);
                                }
                            }
                        }
                        val
                    })
                    .collect::<Vec<Value>>()
            })
            .await?;
            Ok(json!({ "workspaces": enriched }))
        }
        "workspace.branches" => { let _ = req_str(&params, "workspaceId")?; git_err(crate::git::list_workspace_branches(Some(params)).await) }
        "workspace.changes" => {
            let ws_id = req_str(&params, "workspaceId")?;
            let mut val = git_err(crate::git::read_workspace_changes(Some(params)).await)?;
            if let Some(obj) = val.as_object_mut() {
                if let Ok(Some(head_sha)) = blocking(move || {
                    let dir = resolve_git_workspace_dir(Some(&ws_id))?;
                    Ok::<Option<String>, RpcError>(git_stdout_trimmed(
                        &dir,
                        &["rev-parse", "--short", "HEAD"],
                    ))
                })
                .await
                .and_then(|r| r)
                {
                    obj.insert("headSha".to_string(), Value::String(head_sha));
                }
            }
            Ok(val)
        }
        "workspace.file_diff" => {
            let _ = req_str(&params, "workspaceId")?;
            let _ = req_str(&params, "path")?;
            git_err(crate::git::read_workspace_file_diff(Some(params)).await)
        }
        "workspace.file_preview" => {
            crate::remote::file_preview::handle_workspace_file_preview(params).await
        }
        "workspace.git_fetch" => handle_workspace_git_fetch(params).await,
        "workspace.git_pull" => handle_workspace_git_pull(params).await,
        "workspace.git_checkout_branch" => handle_workspace_git_checkout_branch(params).await,
        "workspace.git_clone" => handle_workspace_git_clone(params).await,
        "system.node_update" => handle_system_node_update(params).await,
        "system.pairing.create" => {
            let auth = Arc::clone(&ctx.auth);
            let port = crate::remote::current_port();
            let pairing = blocking(move || {
                let effective_port = if port > 0 {
                    port
                } else {
                    crate::remote::auth::DEFAULT_REMOTE_PORT
                };
                auth.create_pairing(Some(effective_port))
            })
            .await?
            .map_err(RpcError::internal)?;
            Ok(json!({
                "code": pairing.code,
                "secret": pairing.secret,
                "expiresAtUnixMs": pairing.expires_at_unix_ms,
                "hostName": pairing.host_name,
                "candidateUrls": pairing.candidate_urls,
                "pairingUri": pairing.uri,
            }))
        }
        _ => Err(RpcError::new("method_not_found", format!("Unknown method '{method}'."))),
    }
}

fn resolve_git_workspace_dir(workspace_id: Option<&str>) -> Result<std::path::PathBuf, RpcError> {
    if let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(path_str) = crate::persist::workspace_path(ws_id) {
            let pb = std::path::PathBuf::from(path_str);
            if pb.is_dir() {
                return Ok(pb);
            }
        }
        return Err(RpcError::new(
            "not_a_repository",
            format!("Workspace '{ws_id}' is not registered or its directory was not found."),
        ));
    }
    std::env::current_dir()
        .map_err(|e| RpcError::internal(format!("Failed resolving current directory: {e}")))
}

fn validate_configured_git_remote(dir: &std::path::Path, remote: &str) -> Result<String, RpcError> {
    let trimmed = remote.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed.starts_with('-')
        || trimmed.contains("..")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
    {
        return Err(RpcError::invalid_params(
            "Invalid git remote name.",
        ));
    }
    let configured = git_stdout_trimmed(dir, &["remote"]).unwrap_or_default();
    if !configured.lines().any(|line| line.trim() == trimmed) {
        return Err(RpcError::invalid_params(format!(
            "Git remote '{trimmed}' is not configured in this repository."
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_git_branch_name(branch: &str) -> Result<String, RpcError> {
    let trimmed = branch.trim();
    if trimmed.is_empty()
        || trimmed.len() > 200
        || trimmed.starts_with('-')
        || trimmed.starts_with('/')
        || trimmed.ends_with('/')
        || trimmed.starts_with('.')
        || trimmed.ends_with('.')
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.contains("@{")
        || trimmed.ends_with(".lock")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '/'))
    {
        return Err(RpcError::invalid_params(
            "Invalid git branch name.",
        ));
    }
    Ok(trimmed.to_string())
}

fn git_stdout_trimmed(dir: &std::path::Path, args: &[&str]) -> Option<String> {
    let out = crate::git::run_git(dir, args).ok()?;
    if !out.status.success() {
        return None;
    }
    let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if s.is_empty() { None } else { Some(s) }
}

fn read_git_repo_status(dir: &std::path::Path) -> (String, String, bool, usize, usize) {
    let branch = git_stdout_trimmed(dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_else(|| "HEAD".to_string());
    let head_sha = git_stdout_trimmed(dir, &["rev-parse", "--short", "HEAD"])
        .unwrap_or_default();
    let dirty = git_stdout_trimmed(dir, &["status", "--porcelain"]).is_some();
    let (ahead, behind) = git_stdout_trimmed(dir, &["rev-list", "--left-right", "--count", "HEAD...@{u}"])
        .and_then(|raw| {
            let mut parts = raw.split_whitespace();
            let a = parts.next()?.parse::<usize>().ok()?;
            let b = parts.next()?.parse::<usize>().ok()?;
            Some((a, b))
        })
        .unwrap_or((0, 0));
    (branch, head_sha, dirty, ahead, behind)
}

async fn handle_workspace_git_fetch(params: Value) -> Result<Value, RpcError> {
    let ws_id = req_str(&params, "workspaceId")?;
    let remote_name = opt_str(&params, "remote");
    let prune = params.get("prune").and_then(Value::as_bool).unwrap_or(false);
    blocking(move || {
        let dir = resolve_git_workspace_dir(Some(&ws_id))?;
        let validated_remote = match remote_name {
            Some(ref r) => Some(validate_configured_git_remote(&dir, r)?),
            None => None,
        };
        let mut args: Vec<&str> = vec!["fetch"];
        if prune {
            args.push("--prune");
        }
        if let Some(ref r) = validated_remote {
            args.push("--");
            args.push(r.as_str());
        }
        let out = crate::git::run_git(&dir, &args).map_err(|e| RpcError::new(e.code, e.message))?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(RpcError::new(
                "git_fetch_failed",
                if err.is_empty() { "git fetch failed.".to_string() } else { err },
            ));
        }
        let (branch, head_sha, dirty, ahead, behind) = read_git_repo_status(&dir);
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(json!({
            "ok": true,
            "workspaceId": ws_id,
            "fetched": true,
            "branch": branch,
            "headSha": head_sha,
            "dirty": dirty,
            "ahead": ahead,
            "behind": behind,
            "output": stdout,
        }))
    })
    .await?
}

async fn handle_workspace_git_pull(params: Value) -> Result<Value, RpcError> {
    let ws_id = req_str(&params, "workspaceId")?;
    let remote_name = opt_str(&params, "remote");
    let branch_name = opt_str(&params, "branch");
    if branch_name.is_some() && remote_name.is_none() {
        return Err(RpcError::invalid_params(
            "remote is required when branch is specified.",
        ));
    }
    blocking(move || {
        let dir = resolve_git_workspace_dir(Some(&ws_id))?;
        let validated_remote = match remote_name {
            Some(ref r) => Some(validate_configured_git_remote(&dir, r)?),
            None => None,
        };
        let validated_branch = match branch_name {
            Some(ref b) => Some(validate_git_branch_name(b)?),
            None => None,
        };
        let porcelain = git_stdout_trimmed(&dir, &["status", "--porcelain"]);
        if let Some(dirty_list) = porcelain {
            let dirty_count = dirty_list.lines().count();
            return Err(RpcError::new(
                "dirty_working_tree",
                format!("Working tree has {dirty_count} uncommitted change(s); commit or stash before pulling."),
            ));
        }
        let (_, before_sha, _, _, _) = read_git_repo_status(&dir);
        let mut args: Vec<&str> = vec!["pull", "--ff-only"];
        if let Some(ref r) = validated_remote {
            args.push("--");
            args.push(r.as_str());
            if let Some(ref b) = validated_branch {
                args.push(b.as_str());
            }
        }
        let out = crate::git::run_git(&dir, &args).map_err(|e| RpcError::new(e.code, e.message))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(RpcError::new(
                "git_pull_failed",
                if msg.is_empty() { "git pull --ff-only failed.".to_string() } else { msg },
            ));
        }
        let (branch, after_sha, dirty, ahead, behind) = read_git_repo_status(&dir);
        let updated = !before_sha.is_empty() && before_sha != after_sha;
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        Ok(json!({
            "ok": true,
            "workspaceId": ws_id,
            "status": if updated { "updated" } else { "up_to_date" },
            "updated": updated,
            "branch": branch,
            "beforeSha": before_sha,
            "afterSha": after_sha,
            "dirty": dirty,
            "ahead": ahead,
            "behind": behind,
            "output": stdout,
        }))
    })
    .await?
}

fn validate_git_clone_url(raw: &str) -> Result<String, RpcError> {
    if raw.chars().any(|c| c.is_control()) {
        return Err(RpcError::invalid_params("Invalid gitUrl."));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 2048
        || trimmed.starts_with('-')
        || trimmed.contains("..")
        || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(RpcError::invalid_params("Invalid gitUrl."));
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("file://") || lower.contains("file://") {
        return Err(RpcError::invalid_params(
            "file:// git URLs are not allowed for remote clone.",
        ));
    }
    if let Some(rest) = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("ssh://"))
    {
        let Some((host, path)) = rest.split_once('/') else {
            return Err(RpcError::invalid_params(
                "gitUrl must include a host and repository path.",
            ));
        };
        if host.trim().is_empty() || path.trim().is_empty() || host.starts_with('-') {
            return Err(RpcError::invalid_params("Invalid gitUrl host or path."));
        }
        return Ok(trimmed.to_string());
    }
    if let Some(after_at) = trimmed.strip_prefix("git@") {
        let Some((host, path)) = after_at.split_once(':') else {
            return Err(RpcError::invalid_params(
                "SCP-style gitUrl must use git@<host>:<owner>/<repo> format.",
            ));
        };
        if host.trim().is_empty()
            || path.trim().is_empty()
            || host.contains('/')
            || host.contains('\\')
            || host.starts_with('-')
        {
            return Err(RpcError::invalid_params("Invalid gitUrl host or path."));
        }
        return Ok(trimmed.to_string());
    }
    Err(RpcError::invalid_params(
        "gitUrl must start with 'https://', 'ssh://', or 'git@'.",
    ))
}

fn validate_clone_directory_name(raw: &str) -> Result<String, RpcError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
        || trimmed.starts_with('.')
        || trimmed.starts_with('-')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(RpcError::invalid_params(
            "Invalid directoryName: use ASCII letters, digits, '-', '_', or '.' without path separators or '..'.",
        ));
    }
    Ok(trimmed.to_string())
}

fn derive_clone_directory_name(git_url: &str) -> Result<String, RpcError> {
    let tail = git_url
        .trim_end_matches('/')
        .rsplit(['/', ':'])
        .next()
        .unwrap_or("repo");
    let without_git = tail.strip_suffix(".git").unwrap_or(tail);
    let mut sanitized: String = without_git
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '-'
            }
        })
        .collect();
    while sanitized.starts_with('.') || sanitized.starts_with('-') {
        sanitized.remove(0);
    }
    while sanitized.ends_with('.') || sanitized.ends_with('-') {
        sanitized.pop();
    }
    if sanitized.is_empty() {
        sanitized = "repo".to_string();
    }
    validate_clone_directory_name(&sanitized)
}

fn resolve_clone_workspaces_base_dir() -> Result<std::path::PathBuf, RpcError> {
    let first_ws_parent = crate::persist::workspaces()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .find_map(|w| {
            crate::persist::workspace_path(&w.id)
                .map(std::path::PathBuf::from)
                .filter(|p| p.is_dir())
                .and_then(|p| p.parent().map(std::path::Path::to_path_buf))
        });
    let root_parent = first_ws_parent
        .or_else(|| {
            std::env::var_os("HOME")
                .filter(|v| !v.is_empty())
                .map(std::path::PathBuf::from)
        })
        .or_else(|| {
            std::env::var_os("USERPROFILE")
                .filter(|v| !v.is_empty())
                .map(std::path::PathBuf::from)
        })
        .unwrap_or_else(crate::persist::roaming_app_dir);
    Ok(root_parent.join("kite-workspaces"))
}

async fn handle_workspace_git_checkout_branch(params: Value) -> Result<Value, RpcError> {
    let ws_id = req_str(&params, "workspaceId")?;
    let raw_branch = req_str(&params, "branch")?;
    let branch = validate_git_branch_name(&raw_branch)?;
    let create_if_missing =
        opt_bool_param(&params, "createIfMissing", Some("create_if_missing"))?.unwrap_or(false);
    let create_worktree =
        opt_bool_param(&params, "createWorktree", Some("create_worktree"))?.unwrap_or(false);

    blocking(move || {
        let dir = resolve_git_workspace_dir(Some(&ws_id))?;
        let inside = crate::git::run_git(&dir, &["rev-parse", "--is-inside-work-tree"])
            .map_err(|e| RpcError::new(e.code, e.message))?;
        if !inside.status.success()
            || String::from_utf8_lossy(&inside.stdout).trim() != "true"
        {
            return Err(RpcError::new(
                "not_a_repository",
                format!("Workspace '{ws_id}' is not inside a git repository."),
            ));
        }

        if create_worktree {
            let (wt_branch, wt_path) =
                crate::remote::thread_transfer::create_port_worktree(&dir, Some(&branch), None)
                    .map_err(|e| RpcError::new("git_checkout_failed", e))?;
            return Ok(json!({
                "ok": true,
                "workspaceId": ws_id,
                "branch": wt_branch,
                "worktreeCreated": true,
                "worktreePath": wt_path.to_string_lossy().to_string(),
            }));
        }

        if let Some(dirty_list) = git_stdout_trimmed(&dir, &["status", "--porcelain"]) {
            let dirty_count = dirty_list.lines().count();
            return Err(RpcError::new(
                "dirty_working_tree",
                format!(
                    "Working tree has {dirty_count} uncommitted change(s); commit, stash, or enable createWorktree before checking out '{branch}'."
                ),
            ));
        }

        let local_ref = format!("refs/heads/{branch}");
        let local_exists = crate::git::run_git(&dir, &["show-ref", "--verify", "--quiet", &local_ref])
            .map(|o| o.status.success())
            .unwrap_or(false);
        let remote_ref = format!("refs/remotes/origin/{branch}");
        let remote_exists = if !local_exists {
            crate::git::run_git(&dir, &["show-ref", "--verify", "--quiet", &remote_ref])
                .map(|o| o.status.success())
                .unwrap_or(false)
        } else {
            false
        };

        let out = if local_exists {
            crate::git::run_git(&dir, &["checkout", &branch])
                .map_err(|e| RpcError::new(e.code, e.message))?
        } else if remote_exists {
            let origin_branch = format!("origin/{branch}");
            crate::git::run_git(&dir, &["checkout", "-b", &branch, "--track", &origin_branch])
                .map_err(|e| RpcError::new(e.code, e.message))?
        } else if create_if_missing {
            crate::git::run_git(&dir, &["checkout", "-b", &branch])
                .map_err(|e| RpcError::new(e.code, e.message))?
        } else {
            return Err(RpcError::new(
                "git_checkout_failed",
                format!("Branch '{branch}' does not exist locally or on origin."),
            ));
        };

        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(RpcError::new(
                "git_checkout_failed",
                if msg.is_empty() {
                    format!("git checkout {branch} failed.")
                } else {
                    msg
                },
            ));
        }

        let (current_branch, head_sha, dirty, ahead, behind) = read_git_repo_status(&dir);
        Ok(json!({
            "ok": true,
            "workspaceId": ws_id,
            "branch": current_branch,
            "headSha": head_sha,
            "dirty": dirty,
            "ahead": ahead,
            "behind": behind,
            "worktreeCreated": false,
        }))
    })
    .await?
}

async fn handle_workspace_git_clone(params: Value) -> Result<Value, RpcError> {
    let raw_url = params
        .get("gitUrl")
        .or_else(|| params.get("git_url"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| RpcError::invalid_params("gitUrl is required."))?;
    let git_url = validate_git_clone_url(raw_url)?;
    let dir_name = match opt_str(&params, "directoryName").or_else(|| opt_str(&params, "directory_name")) {
        Some(explicit) => validate_clone_directory_name(&explicit)?,
        None => derive_clone_directory_name(&git_url)?,
    };
    let branch = match opt_str(&params, "branch") {
        Some(raw_b) => Some(validate_git_branch_name(&raw_b)?),
        None => None,
    };

    blocking(move || {
        let base_dir = resolve_clone_workspaces_base_dir()?;
        std::fs::create_dir_all(&base_dir).map_err(|e| {
            RpcError::internal(format!(
                "Failed creating kite-workspaces directory '{}': {e}",
                base_dir.display()
            ))
        })?;
        let canon_base = base_dir
            .canonicalize()
            .map_err(|e| RpcError::internal(format!("Failed canonicalizing clone base dir: {e}")))?;
        let target_dir = canon_base.join(&dir_name);
        if target_dir.parent() != Some(canon_base.as_path()) {
            return Err(RpcError::invalid_params(
                "Invalid target clone directory.",
            ));
        }
        if target_dir.exists() {
            return Err(RpcError::new(
                "already_exists",
                format!("Workspace directory '{}' already exists.", dir_name),
            ));
        }

        let mut args: Vec<&str> = vec!["clone"];
        if let Some(ref b) = branch {
            args.push("--branch");
            args.push(b.as_str());
        }
        args.push("--");
        args.push(git_url.as_str());
        args.push(dir_name.as_str());

        let out = crate::git::run_git(&canon_base, &args)
            .map_err(|e| RpcError::new(e.code, e.message))?;
        if !out.status.success() {
            let _ = std::fs::remove_dir_all(&target_dir);
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(RpcError::new(
                "git_clone_failed",
                if msg.is_empty() {
                    "git clone failed.".to_string()
                } else {
                    msg
                },
            ));
        }

        let now = now_unix_ms();
        let workspace = crate::persist::remember_workspace(
            crate::persist::Workspace {
                id: uuid::Uuid::new_v4().to_string(),
                display_name: dir_name.clone(),
                created_at_unix_ms: now,
                last_opened_at_unix_ms: now,
                pinned: false,
                available: true,
            },
            target_dir.clone(),
        );
        let git_remote_url =
            crate::dispatch::execution_host::read_local_git_remote_url(&target_dir);
        let git_branch = crate::dispatch::execution_host::read_local_git_branch(&target_dir);

        Ok(json!({
            "ok": true,
            "workspace": workspace,
            "gitRemoteUrl": git_remote_url,
            "gitBranch": git_branch,
        }))
    })
    .await?
}

async fn handle_system_node_update(params: Value) -> Result<Value, RpcError> {
    let action = opt_str(&params, "action").unwrap_or_else(|| "status".to_string());
    if action != "status" && action != "pull_and_check" {
        return Err(RpcError::invalid_params(
            "action must be 'status' or 'pull_and_check'.",
        ));
    }
    let ws_id = opt_str(&params, "workspaceId");
    blocking(move || {
        let dir = resolve_git_workspace_dir(ws_id.as_deref())?;
        if action == "status" {
            let fetch_error = match crate::git::run_git(&dir, &["fetch", "--quiet"]) {
                Ok(out) if out.status.success() => None,
                Ok(out) => {
                    let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
                    if msg.is_empty() { None } else { Some(msg) }
                }
                Err(e) => Some(e.message),
            };
            let (branch, head_sha, dirty, ahead, behind) = read_git_repo_status(&dir);
            let pull_status = if dirty {
                "dirty_working_tree"
            } else if behind > 0 {
                "behind_upstream"
            } else {
                "up_to_date"
            };
            return Ok(json!({
                "ok": true,
                "action": "status",
                "appVersion": env!("CARGO_PKG_VERSION"),
                "branch": branch,
                "headSha": head_sha,
                "dirty": dirty,
                "ahead": ahead,
                "behind": behind,
                "updateAvailable": behind > 0,
                "pullStatus": pull_status,
                "fetchError": fetch_error,
            }));
        }

        // action == "pull_and_check"
        let (_, before_sha, dirty, _, _) = read_git_repo_status(&dir);
        if dirty {
            return Err(RpcError::new(
                "dirty_working_tree",
                "Cannot pull node repository with uncommitted changes.",
            ));
        }
        let out = crate::git::run_git(&dir, &["pull", "--ff-only"])
            .map_err(|e| RpcError::new(e.code, e.message))?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let msg = if !stderr.is_empty() { stderr } else { stdout };
            return Err(RpcError::new(
                "git_pull_failed",
                if msg.is_empty() { "git pull --ff-only failed.".to_string() } else { msg },
            ));
        }
        let (branch, after_sha, dirty_after, ahead, behind) = read_git_repo_status(&dir);
        let updated = !before_sha.is_empty() && before_sha != after_sha;
        Ok(json!({
            "ok": true,
            "action": "pull_and_check",
            "appVersion": env!("CARGO_PKG_VERSION"),
            "branch": branch,
            "beforeSha": before_sha,
            "headSha": after_sha,
            "updated": updated,
            "dirty": dirty_after,
            "ahead": ahead,
            "behind": behind,
            "pullStatus": if updated { "pulled_ff_only" } else { "up_to_date" },
            "rebuildRequired": updated,
        }))
    })
    .await?
}

pub(crate) fn sanitize_git_remote_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if let Some(scheme_idx) = trimmed.find("://") {
        let scheme = &trimmed[..scheme_idx];
        let rest = &trimmed[scheme_idx + 3..];
        let auth_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..auth_end];
        if let Some(at_idx) = authority.rfind('@') {
            let userinfo = &authority[..at_idx];
            let is_http =
                scheme.eq_ignore_ascii_case("http") || scheme.eq_ignore_ascii_case("https");
            if is_http || userinfo.contains(':') {
                let host_and_path = &rest[at_idx + 1..];
                return format!("{scheme}://{host_and_path}");
            }
        }
    }
    trimmed.to_string()
}

fn read_workspace_git_remote(dir: &std::path::Path) -> Option<String> {
    if !dir.is_dir() {
        return None;
    }
    let output = crate::git::run_git(dir, &["config", "--get", "remote.origin.url"]).ok()?;
    if !output.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let sanitized = sanitize_git_remote_url(&raw);
    if sanitized.is_empty() {
        None
    } else {
        Some(sanitized)
    }
}

fn build_bootstrap_payload(live_runs: Vec<Value>, latest_event_seq: u64) -> Value {
    let pending_approvals: Vec<Value> = {
        let items = crate::persist::threads().lock().unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .filter(|t| crate::chat::archived_at_ms(t).is_none())
            .flat_map(|t| {
                let Some(thread_id) = t.get("id").and_then(Value::as_str) else {
                    return Vec::new();
                };
                let title = t.get("title").and_then(Value::as_str).unwrap_or("Chat");
                let profile_id = t.get("profileId").cloned().unwrap_or(Value::Null);
                crate::chat::runtime::approval_queue::pending_approvals_for_thread(t)
                    .into_iter()
                    .map(|approval| {
                        json!({
                            "threadId": thread_id,
                            "title": title,
                            "profileId": profile_id.clone(),
                            "approval": approval,
                        })
                    })
                    .collect::<Vec<Value>>()
            })
            .collect()
    };
    let offline_ready = crate::voice_audio::offline_stt::probe_local_engines(None, None).iter().any(|e| e.available);
    let realtime_ready = [
        crate::voice_realtime::RealtimeProviderKind::Xai,
        crate::voice_realtime::RealtimeProviderKind::OpenAi,
        crate::voice_realtime::RealtimeProviderKind::GeminiLive,
        crate::voice_realtime::RealtimeProviderKind::ElevenLabs,
    ].iter().any(|&p| !crate::voice_realtime::resolve_realtime_api_key(p, None).is_empty());
    let grok_stt_configured = crate::remote::voice::has_grok_stt_key();
    let openai_stt_configured = crate::remote::voice::has_openai_stt_key();
    let elevenlabs_configured = crate::credentials::resolve_provider_key("elevenlabs").is_some();
    let voice_settings = crate::remote::voice::DesktopVoiceSettings::load();
    let mut provider_models = serde_json::Map::new();
    for provider in crate::chat::models::THREAD_PROVIDERS {
        let models = crate::chat::models::cached_provider_models(provider, None);
        if !models.is_empty() {
            provider_models.insert(provider.to_string(), Value::Array(models));
        }
    }

    let host_profile = crate::remote::host_profile::detect_local_host_profile();
    let workspaces: Vec<Value> = crate::persist::list_workspaces_snapshot()
        .into_iter()
        .map(|ws| {
            let git_remote = crate::persist::workspace_path(&ws.id)
                .map(std::path::PathBuf::from)
                .and_then(|dir| read_workspace_git_remote(&dir));
            let mut val = serde_json::to_value(&ws).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "gitRemote".to_string(),
                    git_remote.map(Value::String).unwrap_or(Value::Null),
                );
            }
            val
        })
        .collect();

    let mut payload = json!({
        "protocol": "kite-remote/v1",
        "locale": crate::remote::current_app_locale(),
        "hostName": host_name(),
        "appVersion": env!("CARGO_PKG_VERSION"),
        "hostProfile": host_profile,
        "hubStatus": crate::remote::hub::global_hub_store().status(),
        "latestEventSeq": latest_event_seq,
        "candidateUrls": crate::remote::current_candidate_urls(),
        "workspaces": workspaces,
        "agents": crate::persist::list_agents_snapshot(),
        "providerModels": Value::Object(provider_models),
        "liveRuns": live_runs,
        "pendingApprovals": pending_approvals,
        "estop": crate::estop::get_estop_status_snapshot(),
        "appearance": crate::remote::gallery_sync::current_appearance_snapshot(),
        "protocolVersion": 3,
        "supportsMemorySync": true,
        "capabilities": [
            "v2",
            "v3",
            "hub",
            "argosChief",
            "remoteNodes",
            "appearanceSync",
            "marketplace",
            "actionLedgerUndo",
            "hostProfile",
            "crossOsPorting",
            "eventReplay",
            "contextMirror",
            "memorySync"
        ],
        "voiceCapabilities": {
            "cloudSttConfigured": grok_stt_configured || openai_stt_configured,
            "grokSttConfigured": grok_stt_configured,
            "openaiSttConfigured": openai_stt_configured,
            "offlineSttReady": offline_ready,
            "elevenLabsTtsConfigured": elevenlabs_configured,
            "realtimeConfigured": realtime_ready,
            "realtimeProviders": ["xai", "openai", "gemini_live", "elevenlabs"],
            "defaultSttProvider": "auto",
            "defaultTtsProvider": voice_settings.default_tts_provider(),
            "elevenLabsVoiceId": voice_settings.elevenlabs_voice_id,
            "elevenLabsModel": voice_settings.elevenlabs_model,
            "sttProviders": ["auto", "grok", "openai", "offline"],
            "ttsProviders": ["auto", "elevenlabs", "device"],
            "sttStreaming": true,
            "voiceModeV2": true,
            "proactiveRadar": true,
        }
    });
    if let Some(mobile_update) = crate::remote::mobile_update::latest_manifest_wire_json() {
        payload["mobileUpdate"] = mobile_update;
    }
    payload
}

fn parse_revision_u64(val: &Value) -> Option<u64> {
    if let Some(n) = val.as_u64() {
        return Some(n);
    }
    let s = val.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    if s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit()) {
        u64::from_str_radix(s, 16).ok()
    } else {
        s.parse::<u64>().ok()
    }
}

fn revisions_match(known: &Value, current: &Value) -> bool {
    if known.is_null() || current.is_null() {
        return false;
    }
    if let (Some(a), Some(b)) = (known.as_str(), current.as_str()) {
        let a = a.trim();
        let b = b.trim();
        return !a.is_empty() && a == b;
    }
    if let (Some(a), Some(b)) = (known.as_u64(), current.as_u64()) {
        return a == b;
    }
    if let (Some(a), Some(b)) = (parse_revision_u64(known), parse_revision_u64(current)) {
        return a == b;
    }
    false
}

fn resolve_thread_workspace_id(thread_id: &str) -> Option<String> {
    let items = crate::persist::threads().lock().unwrap_or_else(|e| e.into_inner());
    items
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        .and_then(|t| t.get("workspaceId").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn normalize_thread_send_params(mut params: Value) -> Result<Value, RpcError> {
    let tid = opt_str(&params, "threadId").unwrap_or_default();
    let workspace_id = opt_str(&params, "workspaceId").or_else(|| resolve_thread_workspace_id(&tid));

    let mut has_attachments = false;

    if let Some(raw_att) = params.get("attachments").cloned() {
        if let Some(arr) = raw_att.as_array() {
            let all_strings = !arr.is_empty() && arr.iter().all(Value::is_string);
            if all_strings {
                let ids: Vec<Value> = arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(|s| json!(s))
                    .collect();
                has_attachments = !ids.is_empty();
                if let Some(obj) = params.as_object_mut() {
                    obj.remove("attachments");
                    if has_attachments {
                        obj.insert("attachmentIds".to_string(), Value::Array(ids));
                    }
                }
            } else {
                let mut normalized = Vec::with_capacity(arr.len());
                for item in arr.iter().take(64) {
                    let Some(mut item_obj) = item.as_object().cloned() else {
                        continue;
                    };
                    let rid = item_obj
                        .get("resourceId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .or_else(|| {
                            item_obj
                                .get("id")
                                .and_then(Value::as_str)
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                        })
                        .map(str::to_string);

                    let effective_rid = match rid {
                        Some(r) => {
                            item_obj.insert("resourceId".to_string(), json!(r));
                            r
                        }
                        None => {
                            let generated = format!("ref-{}", uuid::Uuid::new_v4());
                            item_obj.insert("resourceId".to_string(), json!(generated));
                            generated
                        }
                    };

                    if crate::chat_attachments::lookup_staged_attachment(&effective_rid).is_none() {
                        if let Some(raw_path) = item_obj
                            .get("path")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                        {
                            let resolved = crate::remote::file_preview::resolve_preview_file(
                                workspace_id.as_deref(),
                                &raw_path,
                                None,
                            )
                            .map_err(|_| {
                                RpcError::invalid_params(
                                    "Attachment path must be staged or inside an allowed workspace or Kite artifact directory.",
                                )
                            })?;
                            item_obj.insert(
                                "path".to_string(),
                                json!(crate::remote::file_preview::plain_path(&resolved.canon_path)),
                            );
                            if !item_obj.contains_key("mimeType") {
                                item_obj.insert("mimeType".to_string(), json!(resolved.mime_type));
                            }
                            if !item_obj.contains_key("displayName") {
                                item_obj
                                    .insert("displayName".to_string(), json!(resolved.display_name));
                            }
                        }
                    }
                    normalized.push(Value::Object(item_obj));
                }
                has_attachments = !normalized.is_empty();
                if let Some(obj) = params.as_object_mut() {
                    obj.insert("attachments".to_string(), Value::Array(normalized));
                }
            }
        }
    }

    if !has_attachments {
        has_attachments = params
            .get("attachmentIds")
            .and_then(Value::as_array)
            .is_some_and(|arr| arr.iter().any(|v| v.as_str().is_some_and(|s| !s.trim().is_empty())));
    }

    if opt_str(&params, "prompt").is_none() {
        if !has_attachments {
            return Err(RpcError::invalid_params("prompt or attachments is required."));
        }
        if let Some(obj) = params.as_object_mut() {
            obj.insert("prompt".to_string(), json!(""));
        }
    }

    if let Some(client_msg_id) = opt_str(&params, "clientMessageId") {
        if opt_str(&params, "userItemId").is_none() {
            if let Some(obj) = params.as_object_mut() {
                obj.insert("userItemId".to_string(), json!(client_msg_id));
            }
        }
    }

    Ok(params)
}

fn active_non_finished_run_id(thread_id: &str) -> Option<String> {
    let live = crate::chat::runtime::state::live_turns()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let run_id = live.by_thread.get(thread_id)?;
    let run = live.runs.get(run_id)?;
    if run.finished {
        None
    } else {
        Some(run_id.clone())
    }
}

fn has_user_item_with_id(thread_id: &str, item_id: &str) -> bool {
    let items = crate::persist::threads()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    items
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        .and_then(|t| t.get("items").and_then(Value::as_array))
        .is_some_and(|arr| {
            arr.iter().any(|item| {
                item.get("kind").and_then(Value::as_str) == Some("user")
                    && item.get("id").and_then(Value::as_str) == Some(item_id)
            })
        })
}

fn enqueue_thread_run_blocking(
    tid: &str,
    norm_params: &Value,
    client_msg_id: Option<&str>,
) -> (Value, Value) {
    let prompt_text = opt_str(norm_params, "prompt").unwrap_or_default();
    let attachments = crate::chat::parse_attachments(Some(norm_params));
    let queue_id = client_msg_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("q-{}", uuid::Uuid::new_v4()));

    let existing_queue: Vec<Value> = {
        let items = crate::persist::threads()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
            .and_then(|t| t.get("queuedRuns").and_then(Value::as_array))
            .cloned()
            .unwrap_or_default()
    };

    if let Some(existing_row) = existing_queue
        .iter()
        .find(|row| row.get("id").and_then(Value::as_str) == Some(queue_id.as_str()))
        .cloned()
    {
        let thread = crate::chat::load_thread(tid, None, "Chat Thread");
        return (existing_row, thread);
    }

    let now_unix_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let mut queued_row = json!({
        "id": queue_id,
        "text": prompt_text,
        "createdAtUnixMs": now_unix_ms,
    });
    if !attachments.is_empty() {
        queued_row["attachments"] = Value::Array(attachments);
    }

    let mut next_queue = existing_queue;
    next_queue.push(queued_row.clone());
    let patch = json!({
        "threadId": tid,
        "queuedRuns": next_queue,
    });
    let updated = crate::chat::configure_thread(tid, &patch);
    (queued_row, updated)
}

fn remove_queued_run_blocking(tid: &str, queued_run_id: &str) {
    let existing_queue: Vec<Value> = {
        let items = crate::persist::threads()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
            .and_then(|t| t.get("queuedRuns").and_then(Value::as_array))
            .cloned()
            .unwrap_or_default()
    };
    let filtered: Vec<Value> = existing_queue
        .into_iter()
        .filter(|row| row.get("id").and_then(Value::as_str) != Some(queued_run_id))
        .collect();
    let patch = json!({
        "threadId": tid,
        "queuedRuns": filtered,
    });
    let _ = crate::chat::configure_thread(tid, &patch);
}

async fn execute_thread_queue(
    ctx: &RpcContext,
    tid: String,
    norm_params: Value,
    client_msg_id: Option<String>,
) -> Result<Value, RpcError> {
    let tid_c = tid.clone();
    let cmid_c = client_msg_id.clone();
    let (queued_row, updated_thread) = blocking(move || {
        enqueue_thread_run_blocking(&tid_c, &norm_params, cmid_c.as_deref())
    })
    .await?;
    let projected = project_thread(updated_thread).await?;
    ctx.events.publish_for_thread(
        &tid,
        "thread.snapshot",
        json!({ "threadId": tid, "thread": projected }),
    );
    let tid_c2 = tid.clone();
    let cursor = blocking(move || crate::remote::events::active_run_cursor(&tid_c2)).await?;
    ctx.subscribe_thread(&tid, cursor);
    let mut res = json!({
        "ok": true,
        "queued": true,
        "queuedRun": queued_row,
        "thread": projected,
    });
    if let Some(cmid) = client_msg_id {
        res["clientMessageId"] = json!(cmid);
    }
    Ok(res)
}

async fn execute_thread_steer(
    ctx: &RpcContext,
    tid: String,
    norm_params: Value,
    client_msg_id: Option<String>,
    queued_run_id: Option<String>,
) -> Result<Value, RpcError> {
    let cancel_payload = json!({ "threadId": tid, "preserveChildren": true });
    if opt_str(&norm_params, "agentId").is_some() {
        let _ = crate::chat_commands::cancel_agent_chat_turn(Some(cancel_payload)).await;
    } else {
        let _ = crate::chat_commands::cancel_chat_turn(Some(cancel_payload)).await;
    }
    if let Some(qrid) = queued_run_id {
        let tid_c = tid.clone();
        blocking(move || remove_queued_run_blocking(&tid_c, &qrid)).await?;
    }
    let mut res = if opt_str(&norm_params, "agentId").is_some() {
        crate::chat_commands::start_agent_chat_turn(Some(norm_params)).await
    } else {
        crate::chat_commands::start_chat_turn(Some(norm_params)).await
    };
    if let Some(err) = res.get("error").and_then(Value::as_str) {
        return Err(RpcError::internal(err));
    }
    if let Some(t) = res.get("thread").cloned() {
        res["thread"] = project_thread(t).await?;
    }
    res["ok"] = json!(true);
    if let Some(cmid) = client_msg_id {
        res["clientMessageId"] = json!(cmid);
    }
    let run_id = res.get("runId").and_then(Value::as_str).map(str::to_string);
    let cursor = run_id.map(|r| (r, 0u64));
    ctx.subscribe_thread(&tid, cursor);
    Ok(res)
}

async fn handle_thread(ctx: &RpcContext, method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "thread.list" => {
            let (ws_f, ag_f) = (opt_str(&params, "workspaceId"), opt_str(&params, "agentId"));
            let all_agents = params.get("allAgents").and_then(Value::as_bool).unwrap_or(false);
            let include_archived = params.get("includeArchived").and_then(Value::as_bool).unwrap_or(false);
            let res = if let Some(ref aid) = ag_f {
                crate::chat_commands::list_agent_chat_summaries(Some(json!({ "agentId": aid }))).await
            } else if all_agents {
                crate::chat_commands::list_agent_chat_summaries(Some(json!({ "allAgents": true }))).await
            } else {
                crate::chat_commands::list_chat_summaries(None).await
            };
            let mut summaries = res.get("summaries").and_then(Value::as_array).cloned().unwrap_or_default();
            if include_archived {
                let (ws_c, ag_c) = (ws_f.clone(), ag_f.clone());
                summaries.extend(blocking(move || {
                    let items = crate::persist::threads().lock().unwrap_or_else(|e| e.into_inner());
                    items.iter().filter(|t| crate::chat::archived_at_ms(t).is_some())
                        .filter(|t| !is_child_subagent_entry(t))
                        .filter(|t| {
                            let pid = t.get("profileId").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                            match ag_c.as_deref() {
                                Some(a) => pid == Some(a),
                                None if all_agents => pid.is_some(),
                                None => pid.is_none(),
                            }
                        })
                        .filter(|t| ws_c.as_deref().is_none_or(|w| t.get("workspaceId").and_then(Value::as_str) == Some(w)))
                        .filter_map(|t| {
                            let mut s = crate::chat::summary_of(t)?;
                            s["archivedAtUnixMs"] = t["archivedAtUnixMs"].clone();
                            Some(s)
                        }).collect::<Vec<Value>>()
                }).await?);
            }
            summaries.retain(|s| !is_child_subagent_entry(s));
            if let Some(ref wid) = ws_f { summaries.retain(|s| s.get("workspaceId").and_then(Value::as_str) == Some(wid.as_str())); }
            if ag_f.is_none() {
                if all_agents {
                    summaries.retain(|s| s.get("profileId").and_then(Value::as_str).is_some_and(|p| !p.trim().is_empty()));
                } else {
                    summaries.retain(|s| s.get("profileId").and_then(Value::as_str).is_none_or(|p| p.trim().is_empty()));
                }
            }
            let mut live_runs = crate::chat_commands::list_live_chat_runs(None).await;
            live_runs.retain(|r| !is_child_subagent_entry(r));
            if let Some(ref wid) = ws_f { live_runs.retain(|r| r.get("workspaceId").and_then(Value::as_str) == Some(wid.as_str())); }
            match ag_f.as_deref() {
                Some(aid) => live_runs.retain(|r| r.get("profileId").and_then(Value::as_str) == Some(aid)),
                None if all_agents => live_runs.retain(|r| r.get("profileId").and_then(Value::as_str).is_some_and(|p| !p.trim().is_empty())),
                None => live_runs.retain(|r| r.get("profileId").and_then(Value::as_str).is_none_or(|p| p.trim().is_empty())),
            }
            Ok(json!({ "summaries": summaries, "liveRuns": live_runs }))
        }
        "thread.load" => {
            let tid = req_str(&params, "threadId")?;
            let subscribe_req = params.get("subscribe").and_then(Value::as_bool).unwrap_or(false);
            let known_revision = params.get("knownRevision").filter(|v| !v.is_null());
            let tail_items = params
                .get("tailItems")
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
                .map(|n| n as usize);
            let include_subagent_files = params.get("includeSubagentFiles").and_then(Value::as_bool);
            let detach_media = params.get("detachMedia").and_then(Value::as_bool);
            let tid_c = tid.clone();
            let (running, cursor) = blocking(move || {
                (crate::chat::is_turn_running(&tid_c), active_run_cursor(&tid_c))
            }).await?;
            let thread = if let Some(aid) = opt_str(&params, "agentId") {
                crate::chat_commands::load_agent_chat_thread(Some(json!({ "threadId": tid, "agentId": aid }))).await
            } else {
                crate::chat_commands::load_chat_thread(Some(json!({ "threadId": tid }))).await
            };
            if running || subscribe_req {
                ctx.subscribe_thread(&tid, cursor);
            }
            if let (Some(known), Some(current_rev)) = (known_revision, thread.get("revision")) {
                if revisions_match(known, current_rev) {
                    return Ok(json!({
                        "notModified": true,
                        "threadId": tid,
                        "revision": current_rev.clone(),
                    }));
                }
            }
            let mut projected = apply_thread_load_projections(thread, tail_items, include_subagent_files);
            if detach_media == Some(true) || (detach_media.is_none() && tail_items.is_some()) {
                crate::remote::media_detach::detach_heavy_thread_media(&mut projected);
            }
            if let Some(receipt_json) =
                crate::remote::receipts::build_usage_receipt_json(&projected, None)
            {
                if let Some(obj) = projected.as_object_mut() {
                    obj.insert("receipt".to_string(), receipt_json);
                }
            }
            Ok(projected)
        }
        "thread.mark_read" => {
            let tid = req_str(&params, "threadId")?;
            let res = crate::chat_commands::mark_chat_thread_read(Some(json!({ "threadId": tid }))).await;
            let tid_c = tid.clone();
            let summary = blocking(move || crate::remote::events::thread_summary_snapshot(&tid_c)).await?;
            if let Some(ref s) = summary {
                ctx.events.publish_thread_summary_updated(&tid, s.clone());
            }
            Ok(json!({
                "ok": true,
                "threadId": tid,
                "unread": false,
                "changed": res.get("changed").and_then(Value::as_bool).unwrap_or(false),
                "summary": summary.unwrap_or(Value::Null),
            }))
        }
        "thread.create" => {
            let kind = opt_str(&params, "kind").unwrap_or_else(|| if opt_str(&params, "agentId").is_some() { "agent" } else { "general" }.into());
            let created = match kind.as_str() {
                "agent" => crate::chat_commands::create_agent_chat(Some(params)).await,
                "general" => {
                    let mut thread = crate::chat_commands::create_general_chat(Some(params.clone())).await;
                    let tid = thread.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                    if !tid.is_empty() && (params.get("model").is_some() || params.get("plan").is_some() || params.get("effort").is_some()) {
                        thread = blocking(move || crate::chat::configure_thread(&tid, &params)).await?;
                    }
                    thread
                }
                other => return Err(RpcError::invalid_params(format!("Unsupported thread kind '{other}'."))),
            };
            project_thread(created).await
        }
        "thread.send" => {
            let tid = req_str(&params, "threadId")?;
            let client_msg_id = opt_str(&params, "clientMessageId");
            let when_running = opt_str(&params, "whenRunning");
            let queued_run_id = opt_str(&params, "queuedRunId");
            let params = blocking(move || normalize_thread_send_params(params)).await??;

            let tid_check = tid.clone();
            let cmid_check = client_msg_id.clone();
            let (active_run, is_dup_inflight) = blocking(move || {
                let active = active_non_finished_run_id(&tid_check);
                let dup = active.is_some()
                    && cmid_check
                        .as_deref()
                        .is_some_and(|cmid| has_user_item_with_id(&tid_check, cmid));
                (active, dup)
            })
            .await?;

            if is_dup_inflight {
                let run_id = active_run.unwrap_or_default();
                let tid_c = tid.clone();
                let raw = blocking(move || crate::chat::load_thread(&tid_c, None, "Chat Thread")).await?;
                let projected = project_thread(raw).await?;
                ctx.subscribe_thread(&tid, Some((run_id.clone(), 0u64)));
                let mut res = json!({
                    "ok": true,
                    "runId": run_id,
                    "thread": projected,
                    "deduplicated": true,
                });
                if let Some(cmid) = client_msg_id {
                    res["clientMessageId"] = json!(cmid);
                }
                return Ok(res);
            }

            if active_run.is_some() {
                if when_running.as_deref() == Some("steer") {
                    return execute_thread_steer(ctx, tid, params, client_msg_id, queued_run_id).await;
                }
                if when_running.as_deref() != Some("start") {
                    return execute_thread_queue(ctx, tid, params, client_msg_id).await;
                }
            }

            let mut res = if opt_str(&params, "agentId").is_some() {
                crate::chat_commands::start_agent_chat_turn(Some(params)).await
            } else {
                crate::chat_commands::start_chat_turn(Some(params)).await
            };
            if let Some(err) = res.get("error").and_then(Value::as_str) { return Err(RpcError::internal(err)); }
            if let Some(t) = res.get("thread").cloned() { res["thread"] = project_thread(t).await?; }
            if let Some(cmid) = client_msg_id { res["clientMessageId"] = json!(cmid); }
            let run_id = res.get("runId").and_then(Value::as_str).map(str::to_string);
            let cursor = run_id.map(|r| (r, 0u64));
            ctx.subscribe_thread(&tid, cursor);
            Ok(res)
        }
        "thread.queue" => {
            let tid = req_str(&params, "threadId")?;
            let client_msg_id = opt_str(&params, "clientMessageId");
            let params = blocking(move || normalize_thread_send_params(params)).await??;
            execute_thread_queue(ctx, tid, params, client_msg_id).await
        }
        "thread.steer" => {
            let tid = req_str(&params, "threadId")?;
            let client_msg_id = opt_str(&params, "clientMessageId");
            let queued_run_id = opt_str(&params, "queuedRunId");
            let params = blocking(move || normalize_thread_send_params(params)).await??;
            execute_thread_steer(ctx, tid, params, client_msg_id, queued_run_id).await
        }
        "thread.cancel" => {
            let tid = req_str(&params, "threadId")?;
            if opt_str(&params, "agentId").is_some() { let _ = crate::chat_commands::cancel_agent_chat_turn(Some(params)).await; }
            else { let _ = crate::chat_commands::cancel_chat_turn(Some(params)).await; }
            Ok(json!({ "ok": true, "threadId": tid }))
        }
        "thread.configure" => {
            let tid = req_str(&params, "threadId")?;
            let has_queued_runs = params.get("queuedRuns").is_some();
            let projected = project_thread(crate::chat_commands::update_chat_configuration(Some(params)).await).await?;
            if has_queued_runs {
                ctx.events.publish_for_thread(
                    &tid,
                    "thread.snapshot",
                    json!({ "threadId": tid, "thread": projected }),
                );
            }
            Ok(projected)
        }
        "thread.approve" => {
            let (tid, decision) = (req_str(&params, "threadId")?, req_str(&params, "decision")?);
            if crate::chat::approval::parse_decision(&decision).is_none() {
                return Err(RpcError::invalid_params(format!("Invalid approval decision '{decision}'.")));
            }
            let mut req_payload = params.clone();
            if opt_str(&req_payload, "requestId").is_none() {
                if let Some(aid) = opt_str(&req_payload, "approvalId") { req_payload["requestId"] = json!(aid); }
            }
            let updated = crate::chat_commands::respond_chat_approval(Some(req_payload)).await;
            let tid_c = tid.clone();
            if let Some(summary) = blocking(move || crate::remote::events::thread_summary_snapshot(&tid_c)).await? {
                ctx.events.publish_thread_summary_updated(&tid, summary);
            }
            ctx.events.ensure_thread_watcher(tid);
            project_thread(updated).await
        }
        "thread.respond_input" => {
            let tid = req_str(&params, "threadId")?;
            let answers = params.get("answers").cloned().filter(Value::is_object)
                .ok_or_else(|| RpcError::invalid_params("answers object is required."))?;
            let explicit_req_id = opt_str(&params, "requestId");
            let updated = if let Some(req_id) = explicit_req_id {
                let tid_c = tid.clone();
                blocking(move || {
                    crate::chat::runtime::pipeline::write_user_input_to_run(&tid_c, &req_id, &answers);
                    crate::chat::load_thread(&tid_c, None, "Chat")
                }).await?
            } else {
                crate::chat_commands::respond_chat_user_input(Some(params)).await
            };
            ctx.events.ensure_thread_watcher(tid);
            project_thread(updated).await
        }
        "thread.subscribe" => {
            let tid = req_str(&params, "threadId")?;
            let tid_c = tid.clone();
            let cursor = blocking(move || active_run_cursor(&tid_c)).await?;
            ctx.subscribe_thread(&tid, cursor);
            Ok(json!({ "ok": true, "threadId": tid }))
        }
        "thread.unsubscribe" => {
            let tid = req_str(&params, "threadId")?;
            ctx.unsubscribe_thread(&tid);
            Ok(json!({ "ok": true, "threadId": tid }))
        }
        "thread.action_ledger" => {
            let tid = req_str(&params, "threadId")?;
            let tid_c = tid.clone();
            let entries = blocking(move || crate::chat::checkpoints::list_thread_action_ledger_by_id(&tid_c)).await?;
            Ok(json!({ "threadId": tid, "entries": entries }))
        }
        "thread.undo_action" => {
            let tid = req_str(&params, "threadId")?;
            let res = crate::chat_commands::undo_autonomous_action(Some(params)).await;
            let restored = res.get("restored").and_then(Value::as_bool).unwrap_or(false);
            if restored {
                let tid_c = tid.clone();
                if let Some(summary) = blocking(move || crate::remote::events::thread_summary_snapshot(&tid_c)).await? {
                    ctx.events.publish_thread_summary_updated(&tid, summary);
                }
                let updated = crate::chat_commands::load_chat_thread(Some(json!({ "threadId": tid }))).await;
                if let Ok(projected) = project_thread(updated).await {
                    ctx.events.publish(
                        "thread.snapshot",
                        json!({ "threadId": tid, "thread": projected }),
                    );
                }
            }
            Ok(res)
        }
        "thread.rename" => {
            let tid = req_str(&params, "threadId")?;
            let raw_title = params
                .get("title")
                .and_then(Value::as_str)
                .ok_or_else(|| RpcError::invalid_params("title is required."))?;
            let trimmed_title = raw_title.trim();
            if trimmed_title.is_empty() {
                return Err(RpcError::invalid_params("title must not be empty."));
            }
            if trimmed_title.chars().any(char::is_control) {
                return Err(RpcError::invalid_params(
                    "title must not contain control characters.",
                ));
            }
            if trimmed_title.chars().count() > 200 {
                return Err(RpcError::invalid_params(
                    "title must be 200 characters or fewer.",
                ));
            }
            let title_owned = trimmed_title.to_string();
            let tid_c = tid.clone();
            let (final_title, summary) = blocking(move || {
                crate::persist::hydrate_thread(&tid_c);
                let updated_thread = {
                    let mut items = crate::persist::threads()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    let Some(thread) = items
                        .iter_mut()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_c.as_str()))
                    else {
                        return Err(RpcError::new(
                            "not_found",
                            format!("Thread '{tid_c}' not found."),
                        ));
                    };
                    thread["title"] = json!(title_owned);
                    thread["titleOrigin"] = json!("user");
                    crate::chat::touch(thread);
                    thread.clone()
                };
                crate::persist::persist();
                crate::chat::thread_index::index_thread(&updated_thread);
                let summary = crate::chat::summary_of(&updated_thread);
                Ok((title_owned, summary))
            })
            .await??;

            if let Some(s) = summary {
                ctx.events.publish_thread_summary_updated(&tid, s);
            }
            Ok(json!({
                "ok": true,
                "threadId": tid,
                "title": final_title,
            }))
        }
        "thread.export_portable" => {
            let tid = req_str(&params, "threadId")?;
            let include_dirty =
                opt_bool_param(&params, "includeDirty", Some("include_dirty"))?.unwrap_or(false);
            let bundle = blocking(move || {
                crate::remote::thread_transfer::export_portable_thread_bundle(&tid, include_dirty)
            })
            .await?
            .map_err(|msg| {
                if msg.contains("not found") {
                    RpcError::new("not_found", msg)
                } else {
                    RpcError::invalid_params(msg)
                }
            })?;
            let bundle_val =
                serde_json::to_value(&bundle).map_err(|e| RpcError::internal(e.to_string()))?;
            Ok(json!({
                "ok": true,
                "bundle": bundle_val,
            }))
        }
        "thread.import_portable" => {
            let bundle_val = params
                .get("bundle")
                .cloned()
                .ok_or_else(|| RpcError::invalid_params("bundle is required."))?;
            let bundle: crate::remote::thread_transfer::PortableThreadBundle =
                serde_json::from_value(bundle_val).map_err(|e| {
                    RpcError::invalid_params(format!("Invalid portable thread bundle: {e}"))
                })?;
            let workspace_id = req_str(&params, "workspaceId")?;
            let target_thread_id = opt_str(&params, "targetThreadId")
                .or_else(|| opt_str(&params, "target_thread_id"));
            let source_node_id = opt_str(&params, "sourceNodeId")
                .or_else(|| opt_str(&params, "source_node_id"));
            let create_worktree =
                opt_bool_param(&params, "createWorktree", Some("create_worktree"))?.unwrap_or(true);
            let worktree_branch = opt_str(&params, "worktreeBranch")
                .or_else(|| opt_str(&params, "worktree_branch"));
            let apply_dirty_patch =
                opt_bool_param(&params, "applyDirtyPatch", Some("apply_dirty_patch"))?
                    .unwrap_or(true);
            let port_mode = opt_str(&params, "portMode")
                .or_else(|| opt_str(&params, "port_mode"))
                .unwrap_or_else(|| "auto".to_string());
            let kickoff_prompt = opt_str(&params, "kickoffPrompt")
                .or_else(|| opt_str(&params, "kickoff_prompt"));
            let title_override = opt_str(&params, "titleOverride")
                .or_else(|| opt_str(&params, "title_override"));
            let auto_kickoff =
                opt_bool_param(&params, "autoKickoff", Some("auto_kickoff"))?.unwrap_or(false);

            let is_auto_mode = {
                let norm = port_mode.trim().to_ascii_lowercase();
                norm.is_empty() || norm == "auto"
            };
            let effective_kickoff = kickoff_prompt.clone().or_else(|| {
                (auto_kickoff && is_auto_mode).then(|| {
                    "Continue this ported thread in the current target workspace and host environment. Review <remote_transfer_context> and <host_port_manifest> first, verify local toolchain, shell, and path compatibility, and proceed.".to_string()
                })
            });

            let opts = crate::remote::thread_transfer::ImportPortableThreadOptions {
                workspace_id,
                target_thread_id,
                source_node_id,
                create_worktree,
                worktree_branch,
                apply_dirty_patch,
                port_mode,
                kickoff_prompt,
                title_override,
            };

            let (result, started_run_id, summary) = blocking(move || {
                let res = crate::remote::thread_transfer::import_portable_thread_bundle(bundle, opts)
                    .map_err(RpcError::invalid_params)?;
                let mut started_run_id: Option<String> = None;
                if let Some(ref prompt) = effective_kickoff {
                    if crate::estop::is_estop_active() {
                        return Err(RpcError::new(
                            "estop_active",
                            "Global ESTOP is active on this node; kickoff turn cannot start.",
                        ));
                    }
                    let profile_id = {
                        let items = crate::persist::threads()
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        items
                            .iter()
                            .find(|t| {
                                t.get("id").and_then(Value::as_str) == Some(res.thread_id.as_str())
                            })
                            .and_then(|t| t.get("profileId").and_then(Value::as_str))
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string)
                    };
                    let turn_res = crate::chat::start_turn(
                        &res.thread_id,
                        profile_id.as_deref(),
                        prompt,
                        Vec::new(),
                        None,
                    );
                    if let Some(err) = turn_res.get("error").and_then(Value::as_str) {
                        return Err(RpcError::internal(err));
                    }
                    started_run_id = turn_res
                        .get("runId")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }
                let summary = crate::remote::events::thread_summary_snapshot(&res.thread_id);
                Ok((res, started_run_id, summary))
            })
            .await??;

            if let Some(s) = summary {
                ctx.events.publish_thread_summary_updated(&result.thread_id, s);
            }
            let mut out =
                serde_json::to_value(&result).map_err(|e| RpcError::internal(e.to_string()))?;
            out["ok"] = json!(true);
            if let Some(run_id) = started_run_id {
                out["startedRunId"] = json!(run_id);
            }
            Ok(out)
        }
        _ => Err(RpcError::new("method_not_found", format!("Unknown method '{method}'."))),
    }
}

fn apply_thread_load_projections(
    mut thread: Value,
    tail_items: Option<usize>,
    include_subagent_files: Option<bool>,
) -> Value {
    let Some(obj) = thread.as_object_mut() else {
        return thread;
    };
    let total_items = obj
        .get("items")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let mut truncated = false;
    let mut tail_meta: Option<(Vec<Value>, Value, Value)> = None;
    if let Some(tail) = tail_items.filter(|&n| n > 0) {
        if total_items > tail {
            let start = total_items - tail;
            tail_meta = Some(crate::chat::thread_cache::extract_tail_slice_projections(obj, start));
            if let Some(items) = obj.get_mut("items").and_then(Value::as_array_mut) {
                *items = items.split_off(start);
                truncated = true;
            }
        }
    }
    obj.insert("truncated".to_string(), json!(truncated));
    obj.insert("totalItems".to_string(), json!(total_items));
    if let Some((earlier_turns, changed_files, earlier_changed)) = tail_meta {
        if !earlier_turns.is_empty() { obj.insert("earlierTurnIndex".to_string(), Value::Array(earlier_turns)); }
        obj.insert("changedFilesSummary".to_string(), changed_files);
        obj.insert("earlierChangedFilesSummary".to_string(), earlier_changed);
    }

    if !obj.contains_key("actionLedger") {
        if let Some(tid) = obj.get("id").and_then(Value::as_str) {
            let ledger = crate::chat::checkpoints::list_thread_action_ledger_by_id(tid);
            if !ledger.is_empty() {
                if let Ok(val) = serde_json::to_value(ledger) {
                    obj.insert("actionLedger".to_string(), val);
                }
            }
        }
    }

    if include_subagent_files == Some(false) {
        if let Some(runs) = obj.get_mut("subagentRuns").and_then(Value::as_array_mut) {
            for run in runs {
                if let Some(summary_obj) = run
                    .get_mut("changedFilesSummary")
                    .and_then(Value::as_object_mut)
                {
                    summary_obj.remove("files");
                }
            }
        }
    }

    thread
}

pub fn normalize_subagent_snapshot_runs(mut snap: Value, filter_tid: Option<&str>) -> Value {
    let raw_runs = snap.get("runs").and_then(Value::as_array).cloned().unwrap_or_default();
    let mut flat_runs = Vec::with_capacity(raw_runs.len());
    for entry in raw_runs {
        let entry_tid = entry.get("threadId").and_then(Value::as_str).map(str::to_string);
        if let Some(ft) = filter_tid {
            if entry_tid.as_deref() != Some(ft) { continue; }
        }
        let mut flat = match entry.get("run").and_then(Value::as_object) {
            Some(run_obj) => Value::Object(run_obj.clone()),
            None => entry.clone(),
        };
        if let Some(obj) = flat.as_object_mut() {
            if !obj.contains_key("parentThreadId") {
                if let Some(ref tid) = entry_tid { obj.insert("parentThreadId".into(), json!(tid)); }
            }
            if !obj.contains_key("threadId") {
                if let Some(tid) = entry_tid { obj.insert("threadId".into(), json!(tid)); }
            }
            for extra in ["threadTitle", "workspaceId"] {
                if !obj.contains_key(extra) {
                    if let Some(v) = entry.get(extra).filter(|v| !v.is_null()) {
                        obj.insert(extra.into(), v.clone());
                    }
                }
            }
        }
        flat_runs.push(flat);
    }
    snap["runs"] = Value::Array(flat_runs);
    snap
}

fn opt_bool_param(params: &Value, key: &str, snake_key: Option<&str>) -> Result<Option<bool>, RpcError> {
    let val = params
        .get(key)
        .or_else(|| snake_key.and_then(|sk| params.get(sk)));
    match val {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_bool()
            .map(Some)
            .ok_or_else(|| RpcError::invalid_params(format!("{key} must be a boolean."))),
    }
}

fn routine_err_to_rpc(err: crate::routines::RoutineCommandError) -> RpcError {
    if err.code == "invalid_request" {
        RpcError::invalid_params(err.message)
    } else {
        RpcError::new(err.code, err.message)
    }
}

fn resolve_routine_request_defaults(mut req: Value, routine_id: &str, with_request_id: bool) -> Value {
    let need_agent = opt_str(&req, "agentId").is_none();
    let need_rev = opt_str(&req, "expectedRevision").is_none();
    if need_agent || need_rev {
        let snap = crate::routines::list_routines_sync(None);
        let resolved_aid = opt_str(&req, "agentId").or_else(|| {
            snap.get("routines")
                .and_then(Value::as_array)
                .and_then(|arr| {
                    arr.iter()
                        .find(|r| r.get("id").and_then(Value::as_str) == Some(routine_id))
                        .and_then(|r| r.get("agentId").and_then(Value::as_str))
                        .map(str::to_string)
                })
        });
        if let Some(aid) = resolved_aid {
            if need_agent {
                req["agentId"] = json!(aid);
            }
            if need_rev {
                if let Some(rev) = snap
                    .get("agentRevisions")
                    .and_then(Value::as_array)
                    .and_then(|arr| {
                        arr.iter()
                            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
                            .and_then(|r| r.get("revision").and_then(Value::as_str))
                    })
                {
                    req["expectedRevision"] = json!(rev);
                }
            }
        }
    }
    if with_request_id && opt_str(&req, "requestId").is_none() {
        req["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    }
    req
}

async fn handle_routines_rpc(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "routine.list" => {
            let agent_filter = opt_str(&params, "agentId").or_else(|| opt_str(&params, "agent_id"));
            blocking(move || {
                let mut snap = crate::routines::list_routines_sync(Some(params));
                if let Some(ref aid) = agent_filter {
                    if let Some(arr) = snap.get_mut("routines").and_then(Value::as_array_mut) {
                        arr.retain(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()));
                    }
                }
                snap
            })
            .await
        }
        "routine.run" => {
            let routine_id = req_str(&params, "routineId")?;
            blocking(move || {
                let req = resolve_routine_request_defaults(params, &routine_id, true);
                crate::routines::run_routine_now(Some(req)).map_err(routine_err_to_rpc)
            })
            .await?
        }
        "routine.toggle" => {
            let routine_id = req_str(&params, "routineId")?;
            let enabled = params
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or_else(|| RpcError::invalid_params("enabled boolean is required."))?;
            blocking(move || {
                let mut req = resolve_routine_request_defaults(params, &routine_id, false);
                req["enabled"] = json!(enabled);
                crate::routines::set_routine_enabled(Some(req)).map_err(routine_err_to_rpc)
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_context_mirror_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "context_mirror.push" => {
            let payload_val = params.get("payload").cloned().unwrap_or(params);
            let raw_bytes = serde_json::to_vec(&payload_val).map_err(|e| {
                RpcError::invalid_params(format!("Invalid context mirror payload: {e}"))
            })?;
            if raw_bytes.len() > crate::remote::context_mirror::MAX_CONTEXT_MIRROR_PAYLOAD_BYTES {
                return Err(RpcError::invalid_params(format!(
                    "Context mirror payload exceeds {} bytes limit (got {} bytes).",
                    crate::remote::context_mirror::MAX_CONTEXT_MIRROR_PAYLOAD_BYTES,
                    raw_bytes.len()
                )));
            }
            let payload: crate::remote::context_mirror::ArgosContextMirrorPayload =
                serde_json::from_value(payload_val).map_err(|e| {
                    RpcError::invalid_params(format!("Invalid context mirror payload: {e}"))
                })?;
            if payload.schema_version
                < crate::remote::context_mirror::CONTEXT_MIRROR_MIN_SCHEMA_VERSION
                || payload.schema_version
                    > crate::remote::context_mirror::CONTEXT_MIRROR_SCHEMA_VERSION
            {
                return Err(RpcError::invalid_params(format!(
                    "Unsupported context mirror schemaVersion '{}'. Expected {}..={}.",
                    payload.schema_version,
                    crate::remote::context_mirror::CONTEXT_MIRROR_MIN_SCHEMA_VERSION,
                    crate::remote::context_mirror::CONTEXT_MIRROR_SCHEMA_VERSION
                )));
            }
            let serialized_len = serde_json::to_vec(&payload)
                .map_err(|e| {
                    RpcError::invalid_params(format!("Invalid context mirror payload: {e}"))
                })?
                .len();
            if serialized_len > crate::remote::context_mirror::MAX_CONTEXT_MIRROR_PAYLOAD_BYTES {
                return Err(RpcError::invalid_params(format!(
                    "Context mirror payload exceeds {} bytes limit (got {} bytes).",
                    crate::remote::context_mirror::MAX_CONTEXT_MIRROR_PAYLOAD_BYTES,
                    serialized_len
                )));
            }

            let (outcome, status) = blocking(move || {
                let roaming_dir = crate::persist::roaming_app_dir();
                let engine = crate::context_monitor::shared_context_engine().ok();
                let outcome = crate::remote::context_mirror::apply_incoming_context_mirror_at(
                    &roaming_dir,
                    engine.as_deref(),
                    payload,
                )
                .map_err(RpcError::internal)?;
                let status =
                    crate::remote::context_mirror::get_context_mirror_status_at(&roaming_dir);
                Ok::<_, RpcError>((outcome, status))
            })
            .await??;

            let status_val = serde_json::to_value(&status)
                .map_err(|e| RpcError::internal(e.to_string()))?;
            if outcome.updated {
                ctx.events
                    .publish("context_mirror.updated", status_val.clone());
            }
            let mut response = json!({
                "ok": true,
                "updated": outcome.updated,
                "skippedNoOp": outcome.skipped_no_op,
            });
            if let (Some(dst), Some(src)) = (response.as_object_mut(), status_val.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            }
            Ok(response)
        }
        "context_mirror.status" => {
            let status = blocking(|| {
                crate::remote::context_mirror::get_context_mirror_status_at(
                    &crate::persist::roaming_app_dir(),
                )
            })
            .await?;
            serde_json::to_value(status).map_err(|e| RpcError::internal(e.to_string()))
        }
        "context_mirror.drain_proposals" => {
            let proposals = blocking(|| {
                crate::remote::context_mirror::drain_remote_context_proposals_at(
                    &crate::persist::roaming_app_dir(),
                )
                .map_err(RpcError::internal)
            })
            .await??;
            let count = proposals.len();
            Ok(json!({
                "ok": true,
                "proposals": proposals,
                "count": count,
            }))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_memory_sync_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "memory_sync.push_deltas" => {
            let raw_bytes = serde_json::to_vec(&params).map_err(|e| {
                RpcError::invalid_params(format!("Invalid memory_sync.push_deltas payload: {e}"))
            })?;
            if raw_bytes.len() > crate::remote::memory_sync::MAX_MEMORY_SYNC_BODY_BYTES {
                return Err(RpcError::invalid_params(format!(
                    "Memory delta batch exceeds {} bytes limit (got {} bytes).",
                    crate::remote::memory_sync::MAX_MEMORY_SYNC_BODY_BYTES,
                    raw_bytes.len()
                )));
            }
            let peer_id = opt_str(&params, "peerId")
                .or_else(|| opt_str(&params, "peer_id"))
                .unwrap_or_else(|| ctx.device_id.clone());
            let batch_val = params.get("batch").cloned().unwrap_or(params);
            let batch: kite_ctx::DeltaSyncBatch = serde_json::from_value(batch_val).map_err(|e| {
                RpcError::invalid_params(format!("Invalid DeltaSyncBatch payload: {e}"))
            })?;

            let result = blocking(move || {
                let engine = crate::context_monitor::shared_context_engine()
                    .map_err(RpcError::internal)?;
                crate::remote::memory_sync::handle_push_deltas(&engine, &peer_id, batch)
                    .map_err(RpcError::internal)
            })
            .await??;

            let mutated = result.applied_observations
                + result.updated_observations
                + result.applied_relations
                + result.applied_sessions
                + result.applied_prompts;
            if mutated > 0 || result.conflict_observations > 0 {
                ctx.events.publish(
                    "memory_sync.updated",
                    json!({
                        "appliedObservations": result.applied_observations,
                        "updatedObservations": result.updated_observations,
                        "conflictObservations": result.conflict_observations,
                        "appliedRelations": result.applied_relations,
                        "appliedSessions": result.applied_sessions,
                        "appliedPrompts": result.applied_prompts,
                        "currentSeq": result.current_seq,
                        "serverNodeId": result.server_node_id,
                    }),
                );
            }
            serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))
        }
        "memory_sync.pull_deltas" => {
            let peer_id = opt_str(&params, "peerId")
                .or_else(|| opt_str(&params, "peer_id"))
                .unwrap_or_else(|| ctx.device_id.clone());
            let since_seq = params
                .get("sinceSeq")
                .or_else(|| params.get("since_seq"))
                .and_then(Value::as_i64)
                .unwrap_or(0)
                .max(0);
            let exclude_origin = opt_str(&params, "excludeOrigin")
                .or_else(|| opt_str(&params, "exclude_origin"));
            let max_bytes = params
                .get("maxBytes")
                .or_else(|| params.get("max_bytes"))
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(crate::remote::memory_sync::DEFAULT_DELTA_BATCH_BYTES)
                .min(crate::remote::memory_sync::MAX_DELTA_BATCH_BYTES);

            let result = blocking(move || {
                let engine = crate::context_monitor::shared_context_engine()
                    .map_err(RpcError::internal)?;
                crate::remote::memory_sync::handle_pull_deltas(
                    &engine,
                    &peer_id,
                    since_seq,
                    exclude_origin.as_deref(),
                    max_bytes,
                )
                .map_err(RpcError::internal)
            })
            .await??;

            serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))
        }
        "memory_sync.status" => {
            let peer_id = opt_str(&params, "peerId").or_else(|| opt_str(&params, "peer_id"));
            let status = blocking(move || {
                let engine = crate::context_monitor::shared_context_engine()
                    .map_err(RpcError::internal)?;
                crate::remote::memory_sync::get_local_memory_sync_status(
                    &engine,
                    peer_id.as_deref(),
                )
                .map_err(RpcError::internal)
            })
            .await??;
            serde_json::to_value(status).map_err(|e| RpcError::internal(e.to_string()))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_agents_swarms(ctx: &RpcContext, method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "agent.list" => blocking(|| json!({ "agents": crate::persist::list_agents_snapshot(), "availability": crate::agents::get_agent_availability(None) })).await,
        "agent.playbooks.list" => {
            let agent_filter = opt_str(&params, "agentId");
            blocking(move || {
                let mut playbooks = crate::agent_playbooks::list_agent_playbooks().get("playbooks").and_then(Value::as_array).cloned().unwrap_or_default();
                let mut runs = crate::agent_playbooks::list_playbook_runs(None).get("runs").and_then(Value::as_array).cloned().unwrap_or_default();
                if let Some(ref aid) = agent_filter {
                    playbooks.retain(|pb| pb.get("stages").and_then(Value::as_array).is_some_and(|st| st.iter().any(|s| s.get("agentProfileId").and_then(Value::as_str) == Some(aid.as_str()))));
                    let ids: HashSet<String> = playbooks.iter().filter_map(|p| p.get("id").and_then(Value::as_str).map(str::to_string)).collect();
                    runs.retain(|r| r.get("playbookId").and_then(Value::as_str).is_some_and(|id| ids.contains(id)));
                }
                json!({ "playbooks": playbooks, "runs": runs })
            }).await
        }
        "agent.playbooks.run" => {
            let _ = req_str(&params, "playbookId")?;
            blocking(move || crate::agent_playbooks::run_agent_playbook(Some(params))
                .map(|v| json!({ "ok": true, "run": v.get("run").cloned().unwrap_or(Value::Null) }))
                .map_err(|e| RpcError::new("playbook_error", e))).await?
        }
        "agent.suggestions.list" => blocking(move || crate::agent_suggestions::list_agent_suggestions_sync(Some(params)).map_err(|e| RpcError::new("agent_error", e))).await?,
        "agent.suggestions.accept" => blocking(move || crate::agent_suggestions::accept_agent_suggestion(Some(params)).map_err(|e| RpcError::new("agent_error", e))).await?,
        "agent.suggestions.dismiss" => blocking(move || crate::agent_suggestions::dismiss_agent_suggestion(Some(params)).map_err(|e| RpcError::new("agent_error", e))).await?,
        "agent.suggestions.dismiss_all" => blocking(move || crate::agent_suggestions::dismiss_all_agent_suggestions(Some(params)).map_err(|e| RpcError::new("agent_error", e))).await?,
        "agent.items.list" => blocking(move || crate::agent_items::list_agent_work_items_sync(Some(params)).map_err(|e| RpcError::new("agent_error", e))).await?,
        "agent.items.answer" => blocking(move || crate::agent_items::answer_agent_work_item(Some(params)).map_err(|e| RpcError::new("agent_error", e))).await?,
        "agent.skills.list" => {
            let agent_id = req_str(&params, "agentId")?;
            blocking(move || {
                let root = crate::agent_mind::agents_root();
                let mut result = crate::agent_mind::skills::list_agent_skills_at(&root, &agent_id)
                    .map_err(|e| RpcError::new(e.code, e.message))?;
                let skills_dir = crate::agent_mind::skills::agent_skills_dir(&root, &agent_id);
                if let Ok(entries) = kite_ctx::list_skill_ledger(&skills_dir, None, 50) {
                    if let Some(obj) = result.as_object_mut() {
                        let mut latest_by_skill: std::collections::HashMap<String, Value> =
                            std::collections::HashMap::new();
                        for entry in &entries {
                            if !latest_by_skill.contains_key(&entry.skill_id) {
                                if let Ok(val) = serde_json::to_value(entry) {
                                    latest_by_skill.insert(entry.skill_id.clone(), val);
                                }
                            }
                        }
                        if let Some(skills_arr) = obj.get_mut("skills").and_then(Value::as_array_mut) {
                            for skill in skills_arr {
                                if let Some(sid) = skill.get("id").and_then(Value::as_str).map(str::to_string) {
                                    if let Some(latest) = latest_by_skill.get(&sid) {
                                        if let Some(skill_obj) = skill.as_object_mut() {
                                            skill_obj.insert("latestLedgerEntry".to_string(), latest.clone());
                                        }
                                    }
                                }
                            }
                        }
                        if let Ok(entries_val) = serde_json::to_value(&entries) {
                            obj.insert("ledgerEntries".to_string(), entries_val);
                        }
                    }
                }
                Ok(result)
            })
            .await?
        }
        "agent.skills.toggle" => {
            let agent_id = req_str(&params, "agentId")?;
            let skill_id = req_str(&params, "skillId")?;
            let enabled = params
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or_else(|| RpcError::invalid_params("enabled boolean is required."))?;
            blocking(move || {
                crate::agent_mind::skills::set_agent_skill_enabled_at(
                    &crate::agent_mind::agents_root(),
                    &agent_id,
                    &skill_id,
                    enabled,
                )
                .map_err(|e| RpcError::new(e.code, e.message))
            })
            .await?
        }
        "agent.skills.set_flags" => {
            let agent_id = req_str(&params, "agentId")?;
            let skill_id = req_str(&params, "skillId")?;
            let locked = opt_bool_param(&params, "locked", None)?;
            let pinned = opt_bool_param(&params, "pinned", None)?;
            let always_inline = opt_bool_param(&params, "alwaysInline", Some("always_inline"))?;
            if let Some(raw_state) = params.get("state") {
                if !raw_state.is_null() && !raw_state.is_string() {
                    return Err(RpcError::invalid_params("state must be a string."));
                }
            }
            let state = opt_str(&params, "state");
            if locked.is_none() && pinned.is_none() && always_inline.is_none() && state.is_none() {
                return Err(RpcError::invalid_params(
                    "At least one flag (locked, pinned, alwaysInline, or state) is required.",
                ));
            }
            blocking(move || {
                let skill = crate::agent_mind::skills::set_skill_flags_at(
                    &crate::agent_mind::agents_root(),
                    &agent_id,
                    &skill_id,
                    locked,
                    pinned,
                    always_inline,
                    state.as_deref(),
                )
                .map_err(|e| RpcError::new(e.code, e.message))?;
                Ok(json!({ "ok": true, "agentId": agent_id, "skill": skill }))
            })
            .await?
        }
        "agent.skills.rollback" => {
            let agent_id = req_str(&params, "agentId")?;
            let entry_id = opt_str(&params, "entryId")
                .or_else(|| opt_str(&params, "entry_id"))
                .ok_or_else(|| RpcError::invalid_params("entryId is required."))?;
            if let Some(raw_mode) = params.get("mode") {
                if !raw_mode.is_null() && !raw_mode.is_string() {
                    return Err(RpcError::invalid_params("mode must be a string."));
                }
            }
            let mode = match opt_str(&params, "mode").as_deref() {
                None | Some("revert_entry_change") | Some("revert") => {
                    kite_ctx::RollbackMode::RevertEntryChange
                }
                Some("restore_entry_snapshot") | Some("snapshot") => {
                    kite_ctx::RollbackMode::RestoreEntrySnapshot
                }
                Some(other) => {
                    return Err(RpcError::invalid_params(format!(
                        "Unsupported rollback mode '{other}'."
                    )))
                }
            };
            blocking(move || {
                crate::agent_mind::skills::rollback_skill_ledger_entry_at(
                    &crate::agent_mind::agents_root(),
                    &agent_id,
                    &entry_id,
                    mode,
                    "user",
                )
                .map_err(|e| RpcError::new(e.code, e.message))
            })
            .await?
        }
        "agent.pending_writes.list" => {
            let agent_id = req_str(&params, "agentId")?;
            if let Some(raw_status) = params.get("status") {
                if !raw_status.is_null() && !raw_status.is_string() {
                    return Err(RpcError::invalid_params("status must be a string."));
                }
            }
            let status = opt_str(&params, "status");
            if let Some(ref st) = status {
                if !matches!(st.as_str(), "pending" | "approved" | "rejected") {
                    return Err(RpcError::invalid_params(format!(
                        "Unsupported pending write status '{st}'."
                    )));
                }
            }
            blocking(move || {
                let entries = crate::agent_mind::pending_writes::list_pending_writes_at(
                    &crate::agent_mind::agents_root(),
                    &agent_id,
                    status.as_deref(),
                )
                .map_err(|e| RpcError::new(e.code, e.message))?;
                let pending_count = entries.iter().filter(|e| e.status == "pending").count();
                Ok(json!({
                    "agentId": agent_id,
                    "entries": entries,
                    "pendingCount": pending_count,
                }))
            })
            .await?
        }
        "agent.pending_writes.approve" => {
            let agent_id = req_str(&params, "agentId")?;
            let write_id = opt_str(&params, "writeId")
                .or_else(|| opt_str(&params, "write_id"))
                .or_else(|| opt_str(&params, "id"))
                .ok_or_else(|| RpcError::invalid_params("writeId is required."))?;
            let agent_id_c = agent_id.clone();
            let (entry, pending_count) = blocking(move || {
                let root = crate::agent_mind::agents_root();
                let entry = crate::agent_mind::pending_writes::approve_pending_write_at(
                    &root,
                    &agent_id_c,
                    &write_id,
                )
                .map_err(|e| RpcError::new(e.code, e.message))?;
                let pending_count = crate::agent_mind::pending_writes::list_pending_writes_at(
                    &root,
                    &agent_id_c,
                    Some("pending"),
                )
                .map(|list| list.len())
                .unwrap_or(0);
                Ok::<_, RpcError>((entry, pending_count))
            })
            .await??;
            if crate::get_app_handle().is_none() {
                ctx.events
                    .publish_agent_pending_writes_changed(&agent_id, pending_count);
            }
            Ok(json!({ "ok": true, "entry": entry, "pendingCount": pending_count }))
        }
        "agent.pending_writes.reject" => {
            let agent_id = req_str(&params, "agentId")?;
            let write_id = opt_str(&params, "writeId")
                .or_else(|| opt_str(&params, "write_id"))
                .or_else(|| opt_str(&params, "id"))
                .ok_or_else(|| RpcError::invalid_params("writeId is required."))?;
            let agent_id_c = agent_id.clone();
            let (entry, pending_count) = blocking(move || {
                let root = crate::agent_mind::agents_root();
                let entry = crate::agent_mind::pending_writes::reject_pending_write_at(
                    &root,
                    &agent_id_c,
                    &write_id,
                )
                .map_err(|e| RpcError::new(e.code, e.message))?;
                let pending_count = crate::agent_mind::pending_writes::list_pending_writes_at(
                    &root,
                    &agent_id_c,
                    Some("pending"),
                )
                .map(|list| list.len())
                .unwrap_or(0);
                Ok::<_, RpcError>((entry, pending_count))
            })
            .await??;
            if crate::get_app_handle().is_none() {
                ctx.events
                    .publish_agent_pending_writes_changed(&agent_id, pending_count);
            }
            Ok(json!({ "ok": true, "entry": entry, "pendingCount": pending_count }))
        }
        "subagent.list" => {
            let (tid, sid, wid) = (opt_str(&params, "threadId"), opt_str(&params, "subagentId"), opt_str(&params, "workspaceId"));
            let limit = params.get("limit").and_then(Value::as_u64).map(|n| n as usize).unwrap_or(120);
            blocking(move || {
                if let (Some(t), Some(s)) = (tid.as_deref(), sid.as_deref()) {
                    return json!({ "detail": crate::chat::subagents::build_subagent_detail(t, s) });
                }
                let snap = crate::chat::subagents::list_all_subagent_runs_snapshot(wid.as_deref(), limit);
                normalize_subagent_snapshot_runs(snap, tid.as_deref())
            }).await
        }
        "subagent.run" => handle_subagent_run(params).await,
        "subagent.wait" => handle_subagent_wait(params).await,
        "subagent.send" => {
            let (tid, sid, msg) = (req_str(&params, "threadId")?, req_str(&params, "subagentId")?, req_str(&params, "message")?);
            blocking(move || match crate::chat::subagents::steer_subagent_thread(&tid, &sid, &msg) {
                Ok(run) => json!({ "ok": true, "run": run }),
                Err(error) => json!({ "ok": false, "error": error }),
            }).await
        }
        "subagent.stop" => {
            let (tid, sid) = (req_str(&params, "threadId")?, req_str(&params, "subagentId")?);
            blocking(move || match crate::chat::subagents::cancel_subagent_thread(&tid, &sid) {
                Ok(run) => json!({ "ok": true, "run": run }),
                Err(error) => json!({ "ok": false, "error": error }),
            }).await
        }
        "swarm.state" => { let tid = req_str(&params, "threadId")?; blocking(move || crate::chat::subagents::build_swarm_state(&tid)).await }
        "swarm.post" | "swarm.kill" => {
            let tid = req_str(&params, "threadId")?;
            let cmd = if method == "swarm.post" {
                crate::dispatch::cli::SwarmCommand::Post {
                    channel: opt_str(&params, "channel").or_else(|| opt_str(&params, "to")),
                    text: req_str(&params, "message")?,
                }
            } else {
                let name = opt_str(&params, "memberName").or_else(|| opt_str(&params, "name"))
                    .ok_or_else(|| RpcError::invalid_params("memberName is required."))?;
                crate::dispatch::cli::SwarmCommand::Kill { name }
            };
            blocking(move || match crate::chat::swarm::execute_swarm_action(&cmd, &format!("thread:{tid}"), None, None) {
                Ok(txt) => json!({
                    "ok": true,
                    "result": serde_json::from_str::<Value>(&txt).unwrap_or_else(|_| json!({ "message": txt })),
                    "swarmState": crate::chat::subagents::build_swarm_state(&tid),
                }),
                Err(err) => json!({ "ok": false, "error": err.code() }),
            }).await
        }
        _ => Err(RpcError::new("method_not_found", format!("Unknown method '{method}'."))),
    }
}

fn extract_thread_ids_from_receipt(receipt: &crate::dispatch::Receipt) -> Vec<String> {
    let mut out = Vec::new();
    let mut push_unique = |tid: &str| {
        let clean = tid
            .trim()
            .trim_end_matches(|c: char| matches!(c, ']' | ')' | ',' | '.' | ';'));
        if !clean.is_empty() && !out.iter().any(|existing| existing == clean) {
            out.push(clean.to_string());
        }
    };
    if let Some(tid) = receipt.address.trim().strip_prefix("thread:") {
        push_unique(tid);
    }
    if let Some(ref text) = receipt.text {
        for tok in text.split_whitespace() {
            let cleaned = tok.trim_matches(|c: char| {
                matches!(c, '[' | ']' | '(' | ')' | '"' | '\'' | ',')
            });
            if let Some(tid) = cleaned.strip_prefix("thread:") {
                push_unique(tid);
            }
        }
    }
    out
}

fn inspect_local_subagent_thread_state(tid: &str) -> (bool, String, String) {
    let running = crate::chat::is_turn_running(tid);
    if running {
        return (false, "working".to_string(), String::new());
    }
    let persisted_status = {
        let threads = crate::persist::threads()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        threads
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
            .map(|t| {
                t.get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("done")
                    .to_string()
            })
    };
    let Some(status_str) = persisted_status else {
        return (true, "not_found".to_string(), String::new());
    };
    if status_str == "running" || status_str == "working" {
        return (false, "working".to_string(), String::new());
    }
    let normalized = match status_str.as_str() {
        "error" | "failed" => "error",
        "canceled" | "cancelled" => "canceled",
        _ => "done",
    };
    let mut text = crate::chat::subagents::extract_final_assistant_text(tid);
    if text.is_empty() && normalized == "error" {
        text = crate::chat::subagents::extract_final_error_text(tid);
    }
    (true, normalized.to_string(), text)
}

fn build_thread_usage_receipt(thread_id: &str) -> Option<Value> {
    let thread = {
        let items = crate::persist::threads()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            .cloned()
    }
    .or_else(|| crate::persist::find_thread_direct(thread_id))?;
    crate::remote::receipts::build_usage_receipt_json(&thread, None)
}

fn build_local_subagent_thread_telemetry(thread_id: &str) -> Option<Value> {
    let thread = {
        let items = crate::persist::threads()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            .cloned()
    }
    .or_else(|| crate::persist::find_thread_direct(thread_id))?;

    let items = thread
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let (step_count, latest_activity) = crate::chat::subagents::summarize_run_progress(items);
    let recent_steps = crate::chat::subagents::summarize_recent_steps(items, 5);
    let provider = thread
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = thread
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let status = thread
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("idle");
    let started_at = thread
        .get("createdAtUnixMs")
        .and_then(Value::as_i64);
    let updated_at = thread
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64);

    let mut telemetry = json!({
        "threadId": thread_id,
        "status": status,
        "stepCount": step_count,
        "recentSteps": recent_steps,
    });
    if let Some(p) = provider {
        telemetry["provider"] = json!(p);
    }
    if let Some(m) = model {
        telemetry["model"] = json!(m);
    }
    if let Some(la) = latest_activity {
        telemetry["latestActivity"] = json!(la);
    }
    if let Some(s) = started_at {
        telemetry["startedAtUnixMs"] = json!(s);
    }
    if let Some(u) = updated_at {
        telemetry["updatedAtUnixMs"] = json!(u);
    }
    Some(telemetry)
}

fn aggregate_usage_receipts(receipts: &[&Value], primary_tid: &str) -> Option<Value> {
    if receipts.is_empty() {
        return None;
    }
    if receipts.len() == 1 {
        return Some(receipts[0].clone());
    }
    let mut input_tokens = 0_u64;
    let mut output_tokens = 0_u64;
    let mut total_tokens = 0_u64;
    let mut cost_usd = 0.0_f64;
    let mut wall_ms = 0_u64;
    for rcpt in receipts {
        input_tokens = input_tokens
            .saturating_add(rcpt.get("inputTokens").and_then(Value::as_u64).unwrap_or(0));
        output_tokens = output_tokens
            .saturating_add(rcpt.get("outputTokens").and_then(Value::as_u64).unwrap_or(0));
        total_tokens = total_tokens
            .saturating_add(rcpt.get("totalTokens").and_then(Value::as_u64).unwrap_or(0));
        cost_usd += rcpt.get("costUsd").and_then(Value::as_f64).unwrap_or(0.0);
        wall_ms = wall_ms.saturating_add(rcpt.get("wallMs").and_then(Value::as_u64).unwrap_or(0));
    }
    if total_tokens == 0 {
        total_tokens = input_tokens.saturating_add(output_tokens);
    }
    let first = receipts[0];
    Some(json!({
        "nodeId": first.get("nodeId").cloned().unwrap_or(Value::Null),
        "threadId": primary_tid,
        "runId": first.get("runId").cloned().unwrap_or(Value::Null),
        "provider": first.get("provider").cloned().unwrap_or(Value::Null),
        "model": first.get("model").cloned().unwrap_or(Value::Null),
        "inputTokens": input_tokens,
        "outputTokens": output_tokens,
        "totalTokens": total_tokens,
        "costUsd": cost_usd,
        "wallMs": wall_ms,
    }))
}

async fn wait_for_local_subagent_threads(
    thread_ids: &[String],
    timeout_ms: u64,
) -> Result<Value, RpcError> {
    let clamped_ms =
        timeout_ms.clamp(500, crate::dispatch::execution_host::MAX_REMOTE_WAIT_TOTAL_MS);
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_millis(clamped_ms);
    let ids = thread_ids.to_vec();
    loop {
        let ids_c = ids.clone();
        let states = blocking(move || {
            ids_c
                .into_iter()
                .map(|tid| {
                    let (settled, state, text) = inspect_local_subagent_thread_state(&tid);
                    let receipt = build_thread_usage_receipt(&tid);
                    let telemetry = build_local_subagent_thread_telemetry(&tid);
                    (tid, settled, state, text, receipt, telemetry)
                })
                .collect::<Vec<_>>()
        })
        .await?;

        let all_settled = states.iter().all(|(_, settled, _, _, _, _)| *settled);
        let timed_out = !all_settled && tokio::time::Instant::now() >= deadline;
        if all_settled || timed_out {
            let results: Vec<Value> = states
                .iter()
                .map(|(tid, settled, state, text, receipt, telemetry)| {
                    let mut entry = json!({
                        "threadId": tid,
                        "settled": settled,
                        "state": state,
                        "text": text,
                    });
                    if let Some(rcpt) = receipt {
                        entry["receipt"] = rcpt.clone();
                    }
                    if let Some(tel) = telemetry {
                        entry["telemetry"] = tel.clone();
                    }
                    entry
                })
                .collect();
            let first_tid = states.first().map(|(t, _, _, _, _, _)| t.as_str()).unwrap_or("");
            let first_state = states
                .first()
                .map(|(_, _, s, _, _, _)| s.as_str())
                .unwrap_or("unknown");
            let combined_text = if states.len() == 1 {
                states[0].3.clone()
            } else {
                states
                    .iter()
                    .map(|(tid, _, state, text, _, _)| format!("[thread:{tid} | {state}]\n{text}"))
                    .collect::<Vec<_>>()
                    .join("\n\n")
            };
            let item_receipts: Vec<&Value> = states
                .iter()
                .filter_map(|(_, _, _, _, r, _)| r.as_ref())
                .collect();
            let mut out = json!({
                "ok": true,
                "settled": all_settled,
                "timedOut": timed_out,
                "threadId": first_tid,
                "state": first_state,
                "text": combined_text,
                "results": results,
            });
            if let Some(top_receipt) = aggregate_usage_receipts(&item_receipts, first_tid) {
                out["receipt"] = top_receipt;
            }
            if states.len() == 1 {
                if let Some(tel) = states[0].5.as_ref() {
                    out["telemetry"] = tel.clone();
                }
            }
            return Ok(out);
        }
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    }
}

async fn handle_subagent_run(params: Value) -> Result<Value, RpcError> {
    if crate::estop::is_estop_active() {
        return Err(RpcError::new(
            "estop_active",
            "Global ESTOP is active on this node; subagent execution is halted.",
        ));
    }
    let ws_id = req_str(&params, "workspaceId")?;
    let ws_id_c = ws_id.clone();
    let ws_dir = blocking(move || resolve_git_workspace_dir(Some(&ws_id_c))).await??;

    let task = opt_str(&params, "task").or_else(|| opt_str(&params, "prompt"));
    let tasks: Vec<String> = params
        .get("tasks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .take(8)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if task.is_none() && tasks.is_empty() {
        return Err(RpcError::invalid_params(
            "subagent.run requires either 'task' or a non-empty 'tasks' array.",
        ));
    }

    let count = params
        .get("n")
        .or_else(|| params.get("count"))
        .and_then(Value::as_u64)
        .map(|n| (n.clamp(1, 8)) as usize);
    let role = opt_str(&params, "role");
    let mut titles: Vec<String> = Vec::new();
    if let Some(t) = opt_str(&params, "title") {
        titles.push(t);
    }
    if let Some(arr) = params.get("titles").and_then(Value::as_array) {
        for entry in arr {
            if let Some(t) = entry.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                titles.push(t.to_string());
            }
        }
    }
    let provider = match opt_str(&params, "provider") {
        Some(raw) => Some(
            crate::dispatch::cli::canonical_thread_provider(&raw)
                .ok_or_else(|| RpcError::invalid_params(format!("Unknown provider '{raw}'.")))?
                .to_string(),
        ),
        None => None,
    };
    let model = opt_str(&params, "model");
    let effort = match opt_str(&params, "effort") {
        Some(raw) => Some(
            crate::dispatch::cli::normalize_effort(&raw)
                .ok_or_else(|| RpcError::invalid_params(format!("Invalid effort '{raw}'.")))?,
        ),
        None => None,
    };
    let workspace_mode = match opt_str(&params, "workspace") {
        Some(raw) => Some(
            crate::dispatch::cli::normalize_workspace_mode(&raw)
                .ok_or_else(|| RpcError::invalid_params(format!("Invalid workspace mode '{raw}'.")))?,
        ),
        None => Some("inherit".to_string()),
    };
    let override_stack = params
        .get("overrideStack")
        .or_else(|| params.get("override_stack"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let wait = params.get("wait").and_then(Value::as_bool).unwrap_or(false);
    let timeout_ms = params
        .get("timeoutMs")
        .or_else(|| params.get("timeout_ms"))
        .and_then(Value::as_u64)
        .unwrap_or(crate::dispatch::execution_host::MAX_REMOTE_WAIT_SLICE_MS)
        .clamp(1_000, crate::dispatch::execution_host::MAX_REMOTE_WAIT_TOTAL_MS);

    let effective_task = task.or_else(|| tasks.first().cloned());
    let command = crate::dispatch::cli::Command::Run {
        via: crate::dispatch::Family::Thread,
        explicit_via: true,
        engine: None,
        provider,
        model,
        effort,
        workspace: workspace_mode,
        cwd: Some(ws_dir.to_string_lossy().to_string()),
        host: None,
        override_stack,
        name: None,
        explicit_name: false,
        parent: opt_str(&params, "parentThreadId"),
        outlive: false,
        explicit_role: role.is_some(),
        role,
        titles,
        file: None,
        task: effective_task,
        tasks,
        count,
        wait: false,
        timeout_ms: Some(timeout_ms),
        hidden: true,
        pane: false,
        program: None,
        words: Vec::new(),
    };
    let req_id = format!("remote-subagent-{}", uuid::Uuid::new_v4().simple());
    let dispatch_req = json!({
        "caller": "agent",
        "from": "agent",
        "workspaceId": ws_id,
    });
    let receipt = blocking(move || {
        crate::dispatch_wire::execute_remote_subagent_run_local(&dispatch_req, &command, &req_id)
    })
    .await?
    .map_err(RpcError::invalid_params)?;

    let rejected = matches!(
        receipt.status,
        crate::dispatch::ReceiptStatus::Rejected | crate::dispatch::ReceiptStatus::Failed
    );
    if rejected {
        return Err(RpcError::new(
            receipt.error.as_deref().unwrap_or("subagent_run_failed"),
            receipt
                .text
                .unwrap_or_else(|| "Remote subagent execution was rejected.".to_string()),
        ));
    }

    let thread_ids = extract_thread_ids_from_receipt(&receipt);
    let addresses: Vec<String> = thread_ids.iter().map(|t| format!("thread:{t}")).collect();
    let primary_tid = thread_ids.first().cloned().unwrap_or_default();
    let primary_addr = if !primary_tid.is_empty() {
        format!("thread:{primary_tid}")
    } else {
        receipt.address.clone()
    };

    if wait && !thread_ids.is_empty() {
        let wait_res = wait_for_local_subagent_threads(&thread_ids, timeout_ms).await?;
        let mut out = json!({
            "ok": true,
            "status": if wait_res["settled"].as_bool().unwrap_or(false) { "settled" } else { "timed_out" },
            "threadId": primary_tid,
            "address": primary_addr,
            "addresses": addresses,
            "workspaceId": ws_id,
            "settled": wait_res["settled"],
            "timedOut": wait_res["timedOut"],
            "text": wait_res["text"],
            "results": wait_res["results"],
        });
        if let Some(rcpt) = wait_res.get("receipt").cloned() {
            out["receipt"] = rcpt;
        }
        if let Some(tel) = wait_res.get("telemetry").cloned() {
            out["telemetry"] = tel;
        }
        return Ok(out);
    }

    let primary_tid_c = primary_tid.clone();
    let (usage_receipt, telemetry) = if primary_tid_c.is_empty() {
        (None, None)
    } else {
        blocking(move || {
            (
                build_thread_usage_receipt(&primary_tid_c),
                build_local_subagent_thread_telemetry(&primary_tid_c),
            )
        })
        .await?
    };

    let mut out = json!({
        "ok": true,
        "status": "submitted",
        "threadId": primary_tid,
        "address": primary_addr,
        "addresses": addresses,
        "workspaceId": ws_id,
        "settled": false,
        "timedOut": false,
        "text": receipt.text.unwrap_or_default(),
    });
    if let Some(rcpt) = usage_receipt {
        out["receipt"] = rcpt;
    }
    if let Some(tel) = telemetry {
        out["telemetry"] = tel;
    }
    Ok(out)
}

async fn handle_subagent_wait(params: Value) -> Result<Value, RpcError> {
    let mut thread_ids: Vec<String> = params
        .get("threadIds")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().strip_prefix("thread:").unwrap_or(s.trim()))
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if thread_ids.is_empty() {
        if let Some(tid) = opt_str(&params, "threadId") {
            let clean = tid.strip_prefix("thread:").unwrap_or(&tid).trim().to_string();
            if !clean.is_empty() {
                thread_ids.push(clean);
            }
        }
    }
    if thread_ids.is_empty() {
        return Err(RpcError::invalid_params(
            "subagent.wait requires 'threadId' or a non-empty 'threadIds' array.",
        ));
    }
    let timeout_ms = params
        .get("timeoutMs")
        .or_else(|| params.get("timeout_ms"))
        .and_then(Value::as_u64)
        .unwrap_or(crate::dispatch::execution_host::MAX_REMOTE_WAIT_SLICE_MS);
    wait_for_local_subagent_threads(&thread_ids, timeout_ms).await
}

async fn handle_campaigns(method: &str, params: Value) -> Result<Value, RpcError> {
    let method_owned = method.to_string();
    blocking(move || {
        let res = match method_owned.as_str() {
            "campaign.list" => crate::agent_campaigns::list_agent_campaigns_sync(Some(params)),
            "campaign.save" => crate::agent_campaigns::save_agent_campaign(Some(params)),
            "campaign.draft_from_roadmap" => {
                crate::agent_campaigns::draft_campaign_from_roadmap(Some(params))
            }
            "campaign.upsert_focus" => crate::agent_campaigns::upsert_campaign_focus(Some(params)),
            "campaign.request_launch" => {
                crate::agent_campaigns::request_campaign_launch(Some(params))
            }
            "campaign.digest" => crate::agent_campaigns::get_campaign_review_digest(Some(params)),
            "campaign.start" => crate::agent_campaigns::start_agent_campaign(Some(params)),
            "campaign.pause" => crate::agent_campaigns::pause_agent_campaign(Some(params)),
            "campaign.resume" => crate::agent_campaigns::resume_agent_campaign(Some(params)),
            "campaign.proposal.approve" => {
                crate::agent_campaigns::approve_campaign_proposal(Some(params))
            }
            "campaign.slice.accept" => crate::agent_campaigns::accept_campaign_slice(Some(params)),
            "campaign.slice.accept_all" => {
                crate::agent_campaigns::accept_all_ready_campaign_slices(Some(params))
            }
            "campaign.slice.reject" => crate::agent_campaigns::reject_campaign_slice(Some(params)),
            other => {
                return Err(RpcError::new(
                    "method_not_found",
                    format!("Unknown RPC method '{other}'."),
                ))
            }
        };
        res.map_err(|e| RpcError::new("campaign_error", e))
    })
    .await?
}

async fn handle_provider(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "provider.models" => {
            let provider = req_str(&params, "provider")?;
            if !crate::chat::provider_ok(&provider) {
                return Err(RpcError::invalid_params(format!("Unsupported provider '{provider}'.")));
            }
            Ok(crate::chat_commands::list_chat_provider_models(Some(params)).await)
        }
        _ => Err(RpcError::new("method_not_found", format!("Unknown method '{method}'."))),
    }
}

fn ensure_cwd_within_registered_workspaces(canon: &std::path::Path) -> Result<(), RpcError> {
    let registered_roots: Vec<std::path::PathBuf> = crate::persist::all_workspace_paths()
        .into_values()
        .filter_map(|p| std::fs::canonicalize(p).ok())
        .collect();
    if registered_roots.iter().any(|root| canon.starts_with(root)) {
        return Ok(());
    }
    Err(RpcError::invalid_params(format!(
        "cwd '{}' is outside registered workspaces.",
        canon.display()
    )))
}

fn resolve_rpc_workspace_root(
    workspace_id: Option<&str>,
    cwd: Option<&str>,
) -> Result<std::path::PathBuf, RpcError> {
    if let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        let ws_root = crate::ctx_bridge::resolve_workspace_root_dir(Some(ws_id))
            .map_err(RpcError::invalid_params)?;
        if let Some(raw_cwd) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
            return crate::ctx_bridge::resolve_confined_path(&ws_root, Some(raw_cwd))
                .map_err(RpcError::invalid_params);
        }
        return Ok(ws_root);
    }
    if let Some(raw_cwd) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let canon = std::fs::canonicalize(raw_cwd)
            .map_err(|e| RpcError::invalid_params(format!("Invalid cwd '{raw_cwd}': {e}")))?;
        if !canon.is_dir() {
            return Err(RpcError::invalid_params(format!(
                "cwd '{raw_cwd}' is not a directory."
            )));
        }
        ensure_cwd_within_registered_workspaces(&canon)?;
        return Ok(canon);
    }
    crate::ctx_bridge::resolve_workspace_root_dir(None).map_err(RpcError::invalid_params)
}

fn resolve_optional_memory_cwd(
    workspace_id: Option<&str>,
    cwd: Option<String>,
) -> Result<Option<String>, RpcError> {
    if cwd.as_deref().map(str::trim).is_some_and(|s| !s.is_empty())
        || workspace_id.map(str::trim).is_some_and(|s| !s.is_empty())
    {
        let root = resolve_rpc_workspace_root(workspace_id, cwd.as_deref())?;
        return Ok(Some(root.to_string_lossy().to_string()));
    }
    Ok(None)
}

async fn handle_context_roadmap_memory(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "context.summary" => {
            let ws_id = opt_str(&params, "workspaceId");
            let max_tokens = params
                .get("maxTokens")
                .and_then(Value::as_u64)
                .map(|n| n as usize);
            blocking(move || {
                let engine = crate::context_monitor::shared_context_engine()
                    .map_err(RpcError::internal)?;
                let pulse = match ws_id.as_deref() {
                    Some(id) => {
                        let root = crate::ctx_bridge::resolve_workspace_root_dir(Some(id))
                            .map_err(RpcError::invalid_params)?;
                        crate::ctx_bridge::project_pulse_in_root(&engine, &root, id, max_tokens)
                            .map_err(RpcError::internal)?
                    }
                    None => match crate::ctx_bridge::resolve_workspace_root_dir(None) {
                        Ok(root) => crate::ctx_bridge::project_pulse_in_root(
                            &engine,
                            &root,
                            "global",
                            max_tokens,
                        )
                        .unwrap_or(Value::Null),
                        Err(_) => Value::Null,
                    },
                };
                let snap = engine
                    .ledger()
                    .snapshot(None)
                    .map_err(|e| RpcError::internal(e.to_string()))?;
                let ledger = json!({
                    "totalRequests": snap.lifetime.requests,
                    "totalTokensSaved": snap.lifetime.tokens_saved,
                    "rawTokens": snap.lifetime.raw_tokens,
                    "compressedTokens": snap.lifetime.compressed_tokens,
                    "savingsPercent": snap.lifetime.savings_percent,
                    "cacheHits": snap.lifetime.cache_hits,
                    "cacheHitRate": snap.lifetime.cache_hit_rate,
                    "estimatedUsdSaved": snap.lifetime.estimated_usd_saved,
                    "activeCcrCount": snap.ccr_entries,
                    "activeToolCacheCount": snap.tool_cache_entries,
                    "sharedEntries": snap.shared_entries,
                    "readRecords": snap.read_records,
                    "savedTokens30d": snap.quota_preservation.saved_tokens_30d,
                    "proEquivalentPct": snap.quota_preservation.pro_equivalent_pct,
                    "tier5xPct": snap.quota_preservation.tier_5x_pct,
                    "tier20xPct": snap.quota_preservation.tier_20x_pct,
                });
                Ok(json!({
                    "workspaceId": ws_id,
                    "pulse": pulse,
                    "ledger": ledger,
                }))
            })
            .await?
        }
        "roadmap.snapshot" => {
            let ws_id = opt_str(&params, "workspaceId");
            let cwd = opt_str(&params, "cwd");
            let include_odds = params
                .get("includeOdds")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            blocking(move || {
                let root = resolve_rpc_workspace_root(ws_id.as_deref(), cwd.as_deref())?;
                let snap = crate::roadmap::scan_project_roadmap_at(&root);
                let mut val =
                    serde_json::to_value(&snap).map_err(|e| RpcError::internal(e.to_string()))?;
                if !include_odds {
                    if let Some(modules) = val.get_mut("modules").and_then(Value::as_array_mut) {
                        for module in modules {
                            if let Some(obj) = module.as_object_mut() {
                                obj.insert("linkedOdds".to_string(), Value::Array(Vec::new()));
                            }
                        }
                    }
                }
                if let Some(obj) = val.as_object_mut() {
                    obj.insert("includeOdds".to_string(), json!(include_odds));
                }
                Ok(val)
            })
            .await?
        }
        "project_memory.context" => {
            let ws_id = opt_str(&params, "workspaceId");
            let cwd = opt_str(&params, "cwd");
            let project_key = opt_str(&params, "projectKey");
            let max_chars = params
                .get("maxChars")
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(2000)
                .clamp(1, 16_000);
            blocking(move || {
                let effective_cwd = resolve_optional_memory_cwd(ws_id.as_deref(), cwd)?;
                let engine = crate::context_monitor::shared_context_engine()
                    .map_err(RpcError::internal)?;
                crate::ctx_bridge::project_memory_context_with_engine(
                    &engine,
                    effective_cwd,
                    project_key,
                    Some(max_chars),
                )
                .map_err(RpcError::internal)
            })
            .await?
        }
        "project_memory.search" => {
            let ws_id = opt_str(&params, "workspaceId");
            let cwd = opt_str(&params, "cwd");
            let project_key = opt_str(&params, "projectKey");
            let query = opt_str(&params, "query");
            let obs_type = opt_str(&params, "obsType");
            let status = opt_str(&params, "status");
            let include_superseded = params.get("includeSuperseded").and_then(Value::as_bool);
            let limit = params
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| (n as usize).clamp(1, 50))
                .unwrap_or(20);
            blocking(move || {
                let effective_cwd = resolve_optional_memory_cwd(ws_id.as_deref(), cwd)?;
                let engine = crate::context_monitor::shared_context_engine()
                    .map_err(RpcError::internal)?;
                crate::ctx_bridge::project_memory_search_with_engine(
                    &engine,
                    effective_cwd,
                    project_key,
                    query,
                    obs_type,
                    status,
                    include_superseded,
                    Some(limit),
                )
                .map_err(RpcError::internal)
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_config_sync(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "config.snapshot" => {
            let snapshot = blocking(crate::remote::config_sync::export_portable_config_snapshot)
                .await?
                .map_err(RpcError::internal)?;
            serde_json::to_value(snapshot).map_err(|e| RpcError::internal(e.to_string()))
        }
        "config.apply" => {
            let snapshot_val = params
                .get("snapshot")
                .cloned()
                .ok_or_else(|| RpcError::invalid_params("snapshot is required."))?;
            let snapshot: crate::remote::config_sync::PortableConfigSnapshot =
                serde_json::from_value(snapshot_val).map_err(|e| {
                    RpcError::invalid_params(format!("Invalid portable config snapshot: {e}"))
                })?;
            if snapshot.schema_version != crate::remote::config_sync::PORTABLE_CONFIG_SCHEMA_VERSION
            {
                return Err(RpcError::invalid_params(format!(
                    "Unsupported portable config schemaVersion '{}'. Expected {}.",
                    snapshot.schema_version,
                    crate::remote::config_sync::PORTABLE_CONFIG_SCHEMA_VERSION
                )));
            }
            let mode = opt_str(&params, "mode").unwrap_or_else(|| "merge".to_string());
            let mode_norm = mode.to_ascii_lowercase();
            if mode_norm != "merge" && mode_norm != "replace" {
                return Err(RpcError::invalid_params(format!(
                    "Unsupported config sync mode '{mode}'. Expected 'merge' or 'replace'."
                )));
            }
            let dry_run = params
                .get("dryRun")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let resolutions: std::collections::HashMap<
                String,
                crate::remote::config_sync::ConflictResolution,
            > = match params.get("resolutions") {
                None | Some(Value::Null) => std::collections::HashMap::new(),
                Some(raw) => serde_json::from_value(raw.clone()).map_err(|e| {
                    RpcError::invalid_params(format!("Invalid conflict resolutions map: {e}"))
                })?,
            };
            let result = blocking(move || {
                crate::remote::config_sync::apply_portable_config_snapshot_with_resolutions(
                    &snapshot,
                    &mode_norm,
                    dry_run,
                    &resolutions,
                )
            })
            .await?
            .map_err(RpcError::internal)?;
            serde_json::to_value(result).map_err(|e| RpcError::internal(e.to_string()))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_mandates(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "mandates.list" => {
            blocking(move || {
                crate::mandates::list_mandates(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.create" => {
            blocking(move || {
                crate::mandates::create_mandate(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.approve" => {
            blocking(move || {
                crate::mandates::approve_mandate(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.reject" => {
            blocking(move || {
                crate::mandates::reject_mandate(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.update_status" => {
            blocking(move || {
                crate::mandates::update_mandate_status_sync(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.record_spend" => {
            blocking(move || {
                crate::mandates::record_mandate_spend(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.classify" => {
            blocking(move || {
                crate::mandates::classify_work_lane_cmd(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.free_budget.get" => {
            blocking(move || {
                crate::mandates::get_free_lane_budget(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        "mandates.free_budget.set" => {
            blocking(move || {
                crate::mandates::set_free_lane_budget(Some(params))
                    .map_err(|e| RpcError::new("mandate_error", e))
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_argos_brief_rpc(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "argos.brief.get" => {
            blocking(move || crate::argos_brief::get_argos_brief_sync(Some(params))).await
        }
        "argos.brief.batch_answer" => {
            blocking(move || {
                crate::argos_brief::batch_answer_argos_needs_you_sync(Some(params))
                    .map_err(|e| RpcError::new("argos_brief_error", e))
            })
            .await?
        }
        "argos.reminders.list" => {
            blocking(move || {
                crate::argos_brief::list_argos_reminders_sync(Some(params))
                    .map_err(|e| RpcError::new("argos_reminder_error", e))
            })
            .await?
        }
        "argos.reminders.create" => {
            blocking(move || {
                crate::argos_brief::create_argos_reminder_sync(Some(params))
                    .map_err(|e| RpcError::new("argos_reminder_error", e))
            })
            .await?
        }
        "argos.reminders.cancel" => {
            blocking(move || {
                crate::argos_brief::cancel_argos_reminder_sync(Some(params))
                    .map_err(|e| RpcError::new("argos_reminder_error", e))
            })
            .await?
        }
        "argos.reminders.evaluate" => {
            blocking(move || {
                crate::argos_brief::evaluate_due_argos_reminders_sync(Some(params))
                    .map_err(|e| RpcError::new("argos_reminder_error", e))
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_remote_nodes_rpc(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "remote_nodes.list" => {
            let nodes = crate::remote::client::remote_node_list()
                .await
                .map_err(RpcError::internal)?;
            Ok(json!({ "nodes": nodes }))
        }
        "remote_nodes.sync_config" => {
            let node_id = req_str(&params, "nodeId")?;
            let direction = opt_str(&params, "direction").unwrap_or_else(|| "merge".to_string());
            if !matches!(direction.as_str(), "push" | "pull" | "merge") {
                return Err(RpcError::invalid_params(
                    "direction must be 'push', 'pull', or 'merge'.",
                ));
            }
            let dry_run = params.get("dryRun").and_then(Value::as_bool);
            let res = crate::remote::client::remote_node_sync_config(node_id, direction, dry_run)
                .await
                .map_err(|e| RpcError::new("remote_node_sync_error", e))?;
            serde_json::to_value(res).map_err(|e| RpcError::internal(e.to_string()))
        }
        "remote_nodes.pair_handoff" => {
            let node_id = req_str(&params, "nodeId")?;
            crate::remote::client::remote_node_pair_handoff(node_id)
                .await
                .map_err(|e| RpcError::new("remote_node_pair_handoff_error", e))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

async fn handle_events_receipts_budgets(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "events.replay" => {
            let after_seq = params
                .get("afterSeq")
                .or_else(|| params.get("after_seq"))
                .and_then(Value::as_u64)
                .ok_or_else(|| RpcError::invalid_params("afterSeq is required."))?;
            let thread_id = opt_str(&params, "threadId").or_else(|| opt_str(&params, "thread_id"));
            let limit = match params.get("limit") {
                None | Some(Value::Null) => 200usize,
                Some(v) => v
                    .as_u64()
                    .ok_or_else(|| RpcError::invalid_params("limit must be a non-negative integer."))?
                    as usize,
            };
            let page = ctx
                .events
                .replay_since(after_seq, thread_id.as_deref(), limit);
            serde_json::to_value(page).map_err(|e| RpcError::internal(e.to_string()))
        }
        "receipts.summary" => {
            let since_unix_ms = match params
                .get("sinceUnixMs")
                .or_else(|| params.get("since_unix_ms"))
            {
                None | Some(Value::Null) => None,
                Some(v) => Some(v.as_i64().ok_or_else(|| {
                    RpcError::invalid_params("sinceUnixMs must be an integer.")
                })?),
            };
            let node_id = opt_str(&params, "nodeId").or_else(|| opt_str(&params, "node_id"));
            let limit = match params.get("limit") {
                None | Some(Value::Null) => 50usize,
                Some(v) => (v.as_u64().ok_or_else(|| {
                    RpcError::invalid_params("limit must be a non-negative integer.")
                })? as usize)
                    .min(500),
            };
            blocking(move || {
                let ledger = crate::remote::receipts::shared_receipt_ledger();
                let summaries = ledger.summarize_by_node(since_unix_ms);
                let recent = ledger.list_recent(node_id.as_deref(), limit);
                json!({
                    "summaries": summaries,
                    "recent": recent,
                })
            })
            .await
        }
        "budgets.status" => {
            blocking(|| {
                let scopes = crate::remote::budgets::shared_budget_store().snapshot_all();
                json!({ "scopes": scopes })
            })
            .await
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}
