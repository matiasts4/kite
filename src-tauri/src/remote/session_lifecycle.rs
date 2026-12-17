use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::remote::auth::now_unix_ms;
use crate::remote::rpc::{
    req_str, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};

pub const DEFAULT_UNDO_CLOSE_SECS: u64 = 300;
pub const MAX_UNDO_CLOSE_SECS: u64 = 600;
pub const DEFAULT_IDLE_TIMEOUT_SECS: u64 = 1800;
pub const MIN_IDLE_TIMEOUT_SECS: u64 = 300;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum SleepState {
    Awake,
    Hibernated { hibernated_at_ms: i64 },
    Waking { started_at_ms: i64 },
}

impl SleepState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Awake => "awake",
            Self::Hibernated { .. } => "hibernated",
            Self::Waking { .. } => "waking",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AttachmentState {
    Attached,
    Deferred,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "disposition", rename_all = "camelCase")]
pub enum CloseDisposition {
    #[serde(rename_all = "camelCase")]
    PendingUndo {
        session_id: String,
        deadline_ms: i64,
        undo_secs: u64,
    },
    #[serde(rename_all = "camelCase")]
    DetachedOtherClients {
        session_id: String,
        remaining_clients: usize,
    },
    #[serde(rename_all = "camelCase")]
    ClosedImmediately { session_id: String },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SweepReport {
    pub expired_closes: Vec<String>,
    pub newly_hibernated: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionRecord {
    pub session_id: String,
    pub attached_clients: HashSet<String>,
    pub sleep_state: SleepState,
    pub pending_close_deadline_ms: Option<i64>,
    pub last_activity_ms: i64,
    pub idle_timeout_secs: u64,
    pub has_active_turn: bool,
}

impl SessionRecord {
    fn new(session_id: &str, now_ms: i64) -> Self {
        Self {
            session_id: session_id.to_string(),
            attached_clients: HashSet::new(),
            sleep_state: SleepState::Awake,
            pending_close_deadline_ms: None,
            last_activity_ms: now_ms,
            idle_timeout_secs: DEFAULT_IDLE_TIMEOUT_SECS,
            has_active_turn: false,
        }
    }
}

#[derive(Default)]
pub struct SessionLifecycleStore {
    sessions: Mutex<HashMap<String, SessionRecord>>,
}

static GLOBAL_SESSION_LIFECYCLE: OnceLock<SessionLifecycleStore> = OnceLock::new();

pub fn global_session_lifecycle() -> &'static SessionLifecycleStore {
    GLOBAL_SESSION_LIFECYCLE.get_or_init(SessionLifecycleStore::new)
}

impl SessionLifecycleStore {
    pub fn new() -> Self {
        Self {
            sessions: Mutex::new(HashMap::new()),
        }
    }

    pub fn register_or_touch(&self, session_id: &str, now_ms: i64) {
        if session_id.trim().is_empty() {
            return;
        }
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let rec = guard
            .entry(session_id.to_string())
            .or_insert_with(|| SessionRecord::new(session_id, now_ms));
        rec.last_activity_ms = now_ms;
        if matches!(rec.sleep_state, SleepState::Hibernated { .. }) {
            rec.sleep_state = SleepState::Awake;
        }
    }

    pub fn set_active_turn(&self, session_id: &str, active: bool, now_ms: i64) {
        if session_id.trim().is_empty() {
            return;
        }
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let rec = guard
            .entry(session_id.to_string())
            .or_insert_with(|| SessionRecord::new(session_id, now_ms));
        rec.has_active_turn = active;
        rec.last_activity_ms = now_ms;
    }

    pub fn set_idle_timeout(&self, session_id: &str, timeout_secs: u64, now_ms: i64) -> u64 {
        let clamped = timeout_secs.max(MIN_IDLE_TIMEOUT_SECS);
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let rec = guard
            .entry(session_id.to_string())
            .or_insert_with(|| SessionRecord::new(session_id, now_ms));
        rec.idle_timeout_secs = clamped;
        clamped
    }

    pub fn attach_client(&self, session_id: &str, client_id: &str, now_ms: i64) -> AttachmentState {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let rec = guard
            .entry(session_id.to_string())
            .or_insert_with(|| SessionRecord::new(session_id, now_ms));
        if !client_id.trim().is_empty() {
            rec.attached_clients.insert(client_id.to_string());
        }
        rec.pending_close_deadline_ms = None;
        if matches!(rec.sleep_state, SleepState::Hibernated { .. }) {
            return AttachmentState::Deferred;
        }
        rec.last_activity_ms = now_ms;
        AttachmentState::Attached
    }

    pub fn wake_session(&self, session_id: &str, now_ms: i64) -> SleepState {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let rec = guard
            .entry(session_id.to_string())
            .or_insert_with(|| SessionRecord::new(session_id, now_ms));
        if matches!(rec.sleep_state, SleepState::Hibernated { .. }) {
            rec.sleep_state = SleepState::Waking {
                started_at_ms: now_ms,
            };
        }
        rec.sleep_state = SleepState::Awake;
        rec.pending_close_deadline_ms = None;
        rec.last_activity_ms = now_ms;
        rec.sleep_state
    }

    pub fn close_session(
        &self,
        session_id: &str,
        client_id: &str,
        undo_secs: Option<u64>,
        now_ms: i64,
    ) -> CloseDisposition {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        if undo_secs.is_none() {
            if let Some(rec) = guard.get_mut(session_id) {
                rec.attached_clients.remove(client_id);
                if !rec.attached_clients.is_empty() {
                    return CloseDisposition::DetachedOtherClients {
                        session_id: session_id.to_string(),
                        remaining_clients: rec.attached_clients.len(),
                    };
                }
            }
            guard.remove(session_id);
            return CloseDisposition::ClosedImmediately {
                session_id: session_id.to_string(),
            };
        }

        let requested = undo_secs.unwrap_or(DEFAULT_UNDO_CLOSE_SECS);
        let rec = guard
            .entry(session_id.to_string())
            .or_insert_with(|| SessionRecord::new(session_id, now_ms));
        rec.attached_clients.remove(client_id);
        if !rec.attached_clients.is_empty() {
            return CloseDisposition::DetachedOtherClients {
                session_id: session_id.to_string(),
                remaining_clients: rec.attached_clients.len(),
            };
        }
        let clamped = requested.clamp(1, MAX_UNDO_CLOSE_SECS);
        let deadline_ms = now_ms.saturating_add((clamped as i64).saturating_mul(1000));
        rec.pending_close_deadline_ms = Some(deadline_ms);
        CloseDisposition::PendingUndo {
            session_id: session_id.to_string(),
            deadline_ms,
            undo_secs: clamped,
        }
    }

    pub fn sweep_due(&self, now_ms: i64) -> SweepReport {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let mut expired_closes: Vec<String> = guard
            .iter()
            .filter_map(|(sid, rec)| {
                rec.pending_close_deadline_ms
                    .filter(|&deadline| deadline <= now_ms)
                    .map(|_| sid.clone())
            })
            .collect();
        expired_closes.sort();
        for sid in &expired_closes {
            guard.remove(sid);
        }

        let mut newly_hibernated = Vec::new();
        for rec in guard.values_mut() {
            if !matches!(rec.sleep_state, SleepState::Awake)
                || rec.has_active_turn
                || rec.pending_close_deadline_ms.is_some()
            {
                continue;
            }
            let idle_ms = (rec.idle_timeout_secs as i64).saturating_mul(1000);
            if now_ms.saturating_sub(rec.last_activity_ms) >= idle_ms {
                rec.sleep_state = SleepState::Hibernated {
                    hibernated_at_ms: now_ms,
                };
                newly_hibernated.push(rec.session_id.clone());
            }
        }
        newly_hibernated.sort();

        SweepReport {
            expired_closes,
            newly_hibernated,
        }
    }

    pub fn is_hidden_from_listing(&self, session_id: &str) -> bool {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(session_id)
            .is_some_and(|rec| rec.pending_close_deadline_ms.is_some())
    }

    pub fn list_visible_states(&self) -> Vec<Value> {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        let mut records: Vec<&SessionRecord> = guard
            .values()
            .filter(|rec| rec.pending_close_deadline_ms.is_none())
            .collect();
        records.sort_by(|a, b| a.session_id.cmp(&b.session_id));
        records
            .into_iter()
            .map(|rec| {
                json!({
                    "sessionId": rec.session_id,
                    "sleepState": rec.sleep_state.as_str(),
                    "attachedCount": rec.attached_clients.len(),
                    "idleTimeoutSecs": rec.idle_timeout_secs,
                    "lastActivityMs": rec.last_activity_ms,
                    "hasActiveTurn": rec.has_active_turn,
                })
            })
            .collect()
    }

    pub fn get_record(&self, session_id: &str) -> Option<SessionRecord> {
        let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(session_id).cloned()
    }
}

pub const LIFECYCLE_RPC_REGISTRY: &[RpcMethodSpec] = &[
    RpcMethodSpec {
        method: "session.lifecycle.list",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "session.close",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "session.reattach",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "session.wake",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "session.idle_timeout.set",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Admin,
    },
];

pub fn find_lifecycle_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    LIFECYCLE_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub async fn handle_session_lifecycle_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    let store = global_session_lifecycle();
    let now_ms = now_unix_ms();
    let client_id = if ctx.device_id.trim().is_empty() {
        "desktop"
    } else {
        ctx.device_id.trim()
    };

    match method {
        "session.lifecycle.list" => Ok(json!({
            "sessions": store.list_visible_states(),
        })),
        "session.close" => {
            let session_id = req_str(&params, "sessionId")?;
            let immediate = params
                .get("immediate")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let undo_secs = if immediate {
                None
            } else {
                match params.get("undoSecs") {
                    None => Some(DEFAULT_UNDO_CLOSE_SECS),
                    Some(Value::Null) => None,
                    Some(v) => match v.as_u64() {
                        Some(0) => None,
                        Some(n) => Some(n),
                        None => {
                            return Err(RpcError::invalid_params(
                                "undoSecs must be a non-negative integer or null.",
                            ))
                        }
                    },
                }
            };
            let disposition = store.close_session(&session_id, client_id, undo_secs, now_ms);
            serde_json::to_value(disposition).map_err(|e| RpcError::internal(e.to_string()))
        }
        "session.reattach" => {
            let session_id = req_str(&params, "sessionId")?;
            let state = store.attach_client(&session_id, client_id, now_ms);
            Ok(json!({
                "sessionId": session_id,
                "attachmentState": state,
            }))
        }
        "session.wake" => {
            let session_id = req_str(&params, "sessionId")?;
            let sleep_state = store.wake_session(&session_id, now_ms);
            Ok(json!({
                "sessionId": session_id,
                "sleepState": sleep_state.as_str(),
            }))
        }
        "session.idle_timeout.set" => {
            let session_id = req_str(&params, "sessionId")?;
            let timeout_secs = params
                .get("idleTimeoutSecs")
                .or_else(|| params.get("timeoutSecs"))
                .and_then(Value::as_u64)
                .ok_or_else(|| {
                    RpcError::invalid_params("idleTimeoutSecs must be a positive integer.")
                })?;
            let applied = store.set_idle_timeout(&session_id, timeout_secs, now_ms);
            Ok(json!({
                "sessionId": session_id,
                "idleTimeoutSecs": applied,
            }))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown lifecycle RPC method: {method}"),
        )),
    }
}

#[cfg(test)]
#[path = "session_lifecycle_tests.rs"]
mod tests;
