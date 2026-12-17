use crate::remote::auth::{host_name, now_unix_ms, percent_decode};
use crate::remote::context_mirror::{
    append_remote_inbox_proposals_at, collect_local_repo_states, compute_remote_repo_freshness,
    export_argos_context_mirror_for_peer, ContextMirrorSyncStatus, RemoteContextProposal,
    RemoteRepoFreshness,
};
use crate::remote::memory_sync::{
    build_remote_mcp_snippet, get_local_memory_sync_status, BidirectionalSyncReport,
    MemorySyncPullResult, MemorySyncPushResult, DEFAULT_DELTA_BATCH_BYTES,
    MAX_SYNC_PAGES_PER_DIRECTION, MEMORY_SYNC_DEBOUNCE_SECS, MEMORY_SYNC_PERIODIC_PULL_SECS,
};
use futures_util::{SinkExt, StreamExt};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;
use crate::remote::ws_transport::{
    self, ClientLiveness, EventReplayCursor, WS_KEEPALIVE_INTERVAL,
};
use uuid::Uuid;

const HTTP_TIMEOUT: Duration = Duration::from_secs(10);
const WS_CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const WS_RPC_TIMEOUT: Duration = Duration::from_secs(15);
const DEFAULT_PAIRING_PORT: u16 = 17420;
const EVENT_REFRESH_DEBOUNCE: Duration = Duration::from_secs(2);
const RECONNECT_BACKOFF_SCHEDULE: [u64; 6] = [2, 4, 8, 15, 30, 60];

const LIVE_RPC_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_OUTBOX_PER_NODE: usize = 64;
const CONTEXT_MIRROR_DEBOUNCE: Duration = Duration::from_secs(5);
static CONTEXT_MIRROR_DEBOUNCE_GEN: AtomicU64 = AtomicU64::new(0);
const MEMORY_SYNC_DEBOUNCE: Duration = Duration::from_secs(MEMORY_SYNC_DEBOUNCE_SECS);
const MEMORY_SYNC_PERIODIC_INTERVAL: Duration = Duration::from_secs(MEMORY_SYNC_PERIODIC_PULL_SECS);
static MEMORY_SYNC_DEBOUNCE_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutboxItem {
    pub id: String,
    pub method: String,
    pub params: Value,
    pub client_message_id: String,
    pub queued_at_unix_ms: i64,
}

pub fn is_idempotent_outbox_method(method: &str) -> bool {
    matches!(
        method,
        "thread.send" | "thread.queue" | "thread.approve" | "thread.respond_input"
    )
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNodeEventEnvelope {
    pub node_id: String,
    pub event: String,
    pub seq: Option<u64>,
    pub ts: Option<u64>,
    pub payload: Value,
}

pub fn is_allowed_remote_rpc_method(method: &str) -> bool {
    crate::remote::rpc::is_desktop_allowed_rpc_method(method)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNodeInfo {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub device_id: Option<String>,
    pub host_name: Option<String>,
    pub protocol: Option<String>,
    pub app_version: Option<String>,
    pub status: String,
    pub latency_ms: Option<u64>,
    pub last_connected_at_unix_ms: Option<u64>,
    pub last_error: Option<String>,
    pub has_token: bool,
    pub auto_connect: bool,
    pub workspace_count: Option<usize>,
    pub agent_count: Option<usize>,
    pub live_run_count: Option<usize>,
    pub pending_approval_count: Option<usize>,
    pub last_synced_at_unix_ms: Option<u64>,
    #[serde(default)]
    pub estop_active: bool,
    #[serde(default)]
    pub estop_pending: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_profile: Option<crate::remote::host_profile::HostProfile>,
    #[serde(default)]
    pub pending_outbox_count: usize,
    #[serde(default)]
    pub allow_automations: bool,
    #[serde(default)]
    pub supports_memory_sync: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNodeConfigSyncResult {
    pub node_id: String,
    pub direction: String, // "push" | "pull" | "merge"
    pub dry_run: bool,
    pub synced_at_unix_ms: u64,
    pub local_applied: Option<crate::remote::config_sync::ConfigSyncCounts>,
    pub remote_applied: Option<crate::remote::config_sync::ConfigSyncCounts>,
    pub skipped_sensitive_count: usize,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteNodeBootstrapResult {
    pub node: RemoteNodeInfo,
    pub latency_ms: u64,
    pub host_name: Option<String>,
    pub app_version: Option<String>,
    pub protocol: Option<String>,
    pub workspace_count: usize,
    pub agent_count: usize,
    pub live_run_count: usize,
    pub pending_approval_count: usize,
    pub workspaces: Vec<Value>,
    pub agents: Vec<Value>,
    pub live_runs: Vec<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_profile: Option<crate::remote::host_profile::HostProfile>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedPairingUri {
    pub base_url: String,
    pub candidate_urls: Vec<String>,
    pub code: String,
    pub secret: String,
    pub name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RemoteNodeRecord {
    pub id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default)]
    pub device_id: Option<String>,
    pub device_token: String,
    #[serde(default)]
    pub host_name: Option<String>,
    #[serde(default)]
    pub protocol: Option<String>,
    #[serde(default)]
    pub app_version: Option<String>,
    #[serde(default)]
    pub last_connected_at_unix_ms: Option<u64>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub auto_connect: bool,
    #[serde(default)]
    pub last_synced_at_unix_ms: Option<u64>,
    #[serde(default)]
    pub estop_pending: bool,
    #[serde(default)]
    pub estop_pending_reason: Option<String>,
    #[serde(default)]
    pub estop_pending_by: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_profile: Option<crate::remote::host_profile::HostProfile>,
    #[serde(default)]
    pub allow_automations: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RemoteNodesFile {
    #[serde(default)]
    nodes: Vec<RemoteNodeRecord>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct RuntimeNodeState {
    status: String,
    latency_ms: Option<u64>,
    last_error: Option<String>,
    workspace_count: Option<usize>,
    agent_count: Option<usize>,
    live_run_count: Option<usize>,
    pending_approval_count: Option<usize>,
    estop_active: bool,
    supports_context_mirror: bool,
    supports_memory_sync: bool,
}

impl Default for RuntimeNodeState {
    fn default() -> Self {
        Self {
            status: "disconnected".to_string(),
            latency_ms: None,
            last_error: None,
            workspace_count: None,
            agent_count: None,
            live_run_count: None,
            pending_approval_count: None,
            estop_active: false,
            supports_context_mirror: false,
            supports_memory_sync: false,
        }
    }
}

struct PendingRpcCommand {
    method: String,
    params: Value,
    reply_tx: oneshot::Sender<Result<Value, String>>,
}

struct StoreInner {
    config_path: PathBuf,
    nodes: Vec<RemoteNodeRecord>,
    runtime: HashMap<String, RuntimeNodeState>,
    active_sessions: HashMap<String, watch::Sender<bool>>,
    active_rpc_senders: HashMap<String, mpsc::UnboundedSender<PendingRpcCommand>>,
    active_session_tokens: HashMap<String, u64>,
    next_session_token: u64,
    last_pushed_mirror_checksum: HashMap<String, String>,
}

#[derive(Clone)]
pub struct RemoteNodeStore {
    state: Arc<Mutex<StoreInner>>,
    outbox: Arc<Mutex<HashMap<String, VecDeque<OutboxItem>>>>,
    flushing_nodes: Arc<Mutex<HashSet<String>>>,
}

#[derive(Debug, Clone, Default)]
struct HealthProbeInfo {
    host_name: Option<String>,
    app_version: Option<String>,
    protocol: Option<String>,
}

static DEFAULT_STORE: OnceLock<Arc<RemoteNodeStore>> = OnceLock::new();

pub(crate) fn default_store() -> &'static Arc<RemoteNodeStore> {
    DEFAULT_STORE.get_or_init(|| Arc::new(RemoteNodeStore::new(RemoteNodeStore::default_path())))
}

pub fn shared_remote_node_store() -> &'static Arc<RemoteNodeStore> {
    default_store()
}

pub fn notify_desktop_estop_activated(reason: Option<String>, activated_by: Option<String>) {
    default_store().activate_estop_fanout(reason, activated_by);
}

pub fn reconnect_backoff_secs(attempt: u32) -> u64 {
    let idx = (attempt as usize).min(RECONNECT_BACKOFF_SCHEDULE.len() - 1);
    RECONNECT_BACKOFF_SCHEDULE[idx]
}

fn reconnect_backoff_duration(attempt: u32) -> Duration {
    let entropy = Uuid::new_v4().as_u128() as u64;
    Duration::from_millis(ws_transport::jittered_backoff_ms(
        attempt as usize,
        &RECONNECT_BACKOFF_SCHEDULE,
        entropy,
    ))
}

impl RemoteNodeStore {
    pub fn default_path() -> PathBuf {
        crate::persist::roaming_app_dir().join("remote-nodes.json")
    }

    pub fn new(config_path: PathBuf) -> Self {
        let file_data = load_nodes_from_disk(&config_path);
        let mut runtime = HashMap::new();
        for node in &file_data.nodes {
            runtime.insert(
                node.id.clone(),
                RuntimeNodeState {
                    status: if node.last_error.is_some() {
                        "error".to_string()
                    } else {
                        "disconnected".to_string()
                    },
                    latency_ms: None,
                    last_error: node.last_error.clone(),
                    workspace_count: None,
                    agent_count: None,
                    live_run_count: None,
                    pending_approval_count: None,
                    estop_active: false,
                    supports_context_mirror: false,
                    supports_memory_sync: false,
                },
            );
        }
        Self {
            state: Arc::new(Mutex::new(StoreInner {
                config_path,
                nodes: file_data.nodes,
                runtime,
                active_sessions: HashMap::new(),
                active_rpc_senders: HashMap::new(),
                active_session_tokens: HashMap::new(),
                next_session_token: 0,
                last_pushed_mirror_checksum: HashMap::new(),
            })),
            outbox: Arc::new(Mutex::new(HashMap::new())),
            flushing_nodes: Arc::new(Mutex::new(HashSet::new())),
        }
    }

    fn lock_state(&self) -> MutexGuard<'_, StoreInner> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn outbox_count(&self, node_id: &str) -> usize {
        let target = node_id.trim();
        let guard = self.outbox.lock().unwrap_or_else(|e| e.into_inner());
        guard.get(target).map_or(0, VecDeque::len)
    }

    fn outbox_counts_snapshot(&self) -> HashMap<String, usize> {
        let guard = self.outbox.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .map(|(k, v)| (k.clone(), v.len()))
            .collect()
    }

    fn emit_nodes_changed(&self) {
        let nodes = self.list_nodes();
        crate::host_events::emit_gui_event("remote:nodes-changed", &nodes);
    }

    pub fn list_nodes(&self) -> Vec<RemoteNodeInfo> {
        let outbox_counts = self.outbox_counts_snapshot();
        let guard = self.lock_state();
        guard
            .nodes
            .iter()
            .map(|rec| {
                let pending = outbox_counts.get(&rec.id).copied().unwrap_or(0);
                to_node_info_with_outbox(rec, guard.runtime.get(&rec.id), pending)
            })
            .collect()
    }

    pub fn activate_estop_fanout(&self, reason: Option<String>, activated_by: Option<String>) {
        let mut connected_targets: Vec<(String, mpsc::UnboundedSender<PendingRpcCommand>)> = Vec::new();
        let mut needs_save = false;
        {
            let mut guard = self.lock_state();
            let senders = guard.active_rpc_senders.clone();
            let connected_ids: HashSet<String> = guard
                .runtime
                .iter()
                .filter(|(_, r)| r.status == "connected")
                .map(|(id, _)| id.clone())
                .collect();
            for node in &mut guard.nodes {
                let is_connected = connected_ids.contains(&node.id);
                if is_connected {
                    if let Some(tx) = senders.get(&node.id) {
                        connected_targets.push((node.id.clone(), tx.clone()));
                        continue;
                    }
                }
                node.estop_pending = true;
                node.estop_pending_reason = reason.clone();
                node.estop_pending_by = activated_by.clone();
                needs_save = true;
            }
            if needs_save {
                let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
            }
        }

        let params = json!({
            "reason": reason,
            "activatedBy": activated_by.clone().unwrap_or_else(|| "desktop".to_string()),
        });
        for (node_id, tx) in connected_targets {
            let (reply_tx, reply_rx) = oneshot::channel();
            let cmd = PendingRpcCommand {
                method: "system.estop.activate".to_string(),
                params: params.clone(),
                reply_tx,
            };
            if tx.send(cmd).is_err() {
                self.mark_estop_pending(&node_id, reason.clone(), activated_by.clone());
                continue;
            }
            let store_c = self.clone();
            let reason_c = reason.clone();
            let by_c = activated_by.clone();
            spawn_background(async move {
                match tokio::time::timeout(WS_RPC_TIMEOUT, reply_rx).await {
                    Ok(Ok(Ok(_))) => {
                        store_c.clear_pending_estop(&node_id, true);
                        store_c.emit_nodes_changed();
                    }
                    _ => {
                        store_c.mark_estop_pending(&node_id, reason_c, by_c);
                        store_c.emit_nodes_changed();
                    }
                }
            });
        }
        self.emit_nodes_changed();
    }

    fn mark_estop_pending(
        &self,
        node_id: &str,
        reason: Option<String>,
        activated_by: Option<String>,
    ) {
        let mut guard = self.lock_state();
        if let Some(node) = guard.nodes.iter_mut().find(|n| n.id == node_id) {
            node.estop_pending = true;
            node.estop_pending_reason = reason;
            node.estop_pending_by = activated_by;
            let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
        }
    }

    fn pending_estop_params(&self, node_id: &str) -> Option<(Option<String>, Option<String>)> {
        let guard = self.lock_state();
        guard
            .nodes
            .iter()
            .find(|n| n.id == node_id && n.estop_pending)
            .map(|n| (n.estop_pending_reason.clone(), n.estop_pending_by.clone()))
    }

    fn clear_pending_estop(&self, node_id: &str, estop_active: bool) {
        let mut guard = self.lock_state();
        if let Some(node) = guard.nodes.iter_mut().find(|n| n.id == node_id) {
            if node.estop_pending {
                node.estop_pending = false;
                node.estop_pending_reason = None;
                node.estop_pending_by = None;
                let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
            }
        }
        let entry = guard.runtime.entry(node_id.to_string()).or_default();
        entry.estop_active = estop_active;
    }

    fn mark_estop_state(&self, node_id: &str, active: bool) {
        let mut guard = self.lock_state();
        if active {
            if let Some(node) = guard.nodes.iter_mut().find(|n| n.id == node_id) {
                if node.estop_pending {
                    node.estop_pending = false;
                    node.estop_pending_reason = None;
                    node.estop_pending_by = None;
                    let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
                }
            }
        }
        let entry = guard.runtime.entry(node_id.to_string()).or_default();
        entry.estop_active = active;
    }

    pub async fn add_node(
        &self,
        name: String,
        base_url: String,
        device_token: String,
    ) -> Result<RemoteNodeInfo, String> {
        let trimmed_name = validate_node_name(&name)?;
        let normalized_url = normalize_node_base_url(&base_url)?;
        let trimmed_token = device_token.trim().to_string();
        if trimmed_token.is_empty() {
            return Err("deviceToken is required.".to_string());
        }

        let client = build_http_client()?;
        let device_id = probe_session(&client, &normalized_url, &trimmed_token)
            .await
            .map_err(|err| redact_secret(&err, &trimmed_token))?;
        let health = probe_health(&client, &normalized_url)
            .await
            .map_err(|err| redact_secret(&err, &trimmed_token))?;

        let record = RemoteNodeRecord {
            id: Uuid::new_v4().to_string(),
            name: trimmed_name,
            base_url: normalized_url,
            device_id,
            device_token: trimmed_token,
            host_name: health.host_name,
            protocol: health.protocol,
            app_version: health.app_version,
            last_connected_at_unix_ms: None,
            last_error: None,
            auto_connect: false,
            last_synced_at_unix_ms: None,
            estop_pending: false,
            estop_pending_reason: None,
            estop_pending_by: None,
            host_profile: None,
            allow_automations: false,
        };

        let info = self.insert_record(record)?;
        self.emit_nodes_changed();
        Ok(info)
    }

    pub async fn pair_node(
        &self,
        name: Option<String>,
        pairing_uri: Option<String>,
        base_url: Option<String>,
        code: Option<String>,
        secret: Option<String>,
    ) -> Result<RemoteNodeInfo, String> {
        let parsed_uri = match pairing_uri
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(raw_uri) => Some(parse_pairing_uri(raw_uri)?),
            None => None,
        };

        let explicit_base = base_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(normalize_node_base_url)
            .transpose()?;
        let explicit_code = code
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let explicit_secret = secret
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let target_base_url = explicit_base
            .or_else(|| parsed_uri.as_ref().map(|p| p.base_url.clone()))
            .ok_or_else(|| "Either pairingUri or baseUrl is required.".to_string())?;
        let pair_code = explicit_code
            .or_else(|| parsed_uri.as_ref().map(|p| p.code.clone()))
            .ok_or_else(|| "Pairing code is required.".to_string())?;
        let pair_secret = explicit_secret
            .or_else(|| parsed_uri.as_ref().map(|p| p.secret.clone()))
            .ok_or_else(|| "Pairing secret is required.".to_string())?;

        let client = build_http_client()?;
        let pair_url = format!("{target_base_url}/api/v1/pair");
        let resp = client
            .post(&pair_url)
            .json(&json!({
                "code": pair_code,
                "secret": pair_secret,
                "deviceName": host_name(),
                "platform": "web",
            }))
            .send()
            .await
            .map_err(|e| format!("Failed connecting to remote node for pairing: {e}"))?;

        let status = resp.status();
        let body_text = resp
            .text()
            .await
            .map_err(|e| format!("Failed reading pairing response: {e}"))?;
        if !status.is_success() {
            return Err(format_http_error("Pairing failed", status, &body_text));
        }

        let pair_json: Value = serde_json::from_str(&body_text)
            .map_err(|e| format!("Invalid pairing JSON response: {e}"))?;
        let device_id = pair_json
            .get("deviceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| "Remote node pairing response missing deviceId.".to_string())?;
        let device_token = pair_json
            .get("deviceToken")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .ok_or_else(|| "Remote node pairing response missing deviceToken.".to_string())?;
        let resp_host_name = opt_json_str(&pair_json, "hostName");
        let resp_protocol = opt_json_str(&pair_json, "protocol");

        let health = probe_health(&client, &target_base_url)
            .await
            .unwrap_or_default();
        let effective_host_name = resp_host_name.or(health.host_name);
        let effective_protocol = resp_protocol.or(health.protocol);

        let resolved_name = name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| parsed_uri.and_then(|p| p.name))
            .or_else(|| effective_host_name.clone())
            .unwrap_or_else(|| target_base_url.clone());
        let validated_name = validate_node_name(&resolved_name)?;

        let record = RemoteNodeRecord {
            id: Uuid::new_v4().to_string(),
            name: validated_name,
            base_url: target_base_url,
            device_id: Some(device_id),
            device_token,
            host_name: effective_host_name,
            protocol: effective_protocol,
            app_version: health.app_version,
            last_connected_at_unix_ms: None,
            last_error: None,
            auto_connect: false,
            last_synced_at_unix_ms: None,
            estop_pending: false,
            estop_pending_reason: None,
            estop_pending_by: None,
            host_profile: None,
            allow_automations: false,
        };

        let info = self.insert_record(record)?;
        self.emit_nodes_changed();
        Ok(info)
    }

    pub async fn connect_node(&self, node_id: String) -> Result<RemoteNodeBootstrapResult, String> {
        let target_id = validate_node_id(&node_id)?;
        let record = self.get_record(&target_id)?;
        if record.device_token.trim().is_empty() {
            let msg = "Remote node has no stored device token.".to_string();
            let _ = self.mark_error(&target_id, &msg);
            self.emit_nodes_changed();
            return Err(msg);
        }

        let connect_token = self.mark_connecting(&target_id)?;
        self.emit_nodes_changed();

        match self.probe_and_bootstrap(&record, connect_token).await {
            Ok(outcome) => {
                let workspace_count = outcome.workspaces.len();
                let agent_count = outcome.agents.len();
                let live_run_count = outcome.live_runs.len();
                let pending_approval_count = outcome.pending_approval_count;
                let (updated_node, shutdown_rx, rpc_rx) = self
                    .complete_connect_and_register_session(
                        &target_id,
                        connect_token,
                        outcome.session_device_id,
                        outcome.host_name.clone(),
                        outcome.app_version.clone(),
                        outcome.protocol.clone(),
                        outcome.host_profile.clone(),
                        outcome.latency_ms,
                        workspace_count,
                        agent_count,
                        live_run_count,
                        pending_approval_count,
                        outcome.supports_context_mirror,
                        outcome.supports_memory_sync,
                    )?;
                let store = self.clone();
                let node_id_owned = target_id.clone();
                spawn_background(async move {
                    run_persistent_session(
                        store,
                        node_id_owned,
                        connect_token,
                        shutdown_rx,
                        rpc_rx,
                    )
                    .await;
                });
                if outcome.supports_context_mirror {
                    let store_mirror = self.clone();
                    let node_id_mirror = target_id.clone();
                    spawn_background(async move {
                        let _ = store_mirror.sync_context_mirror_on_connect(node_id_mirror).await;
                    });
                }
                if outcome.supports_memory_sync {
                    let store_mem = self.clone();
                    let node_id_mem = target_id.clone();
                    spawn_background(async move {
                        let _ = store_mem.sync_memory_bidirectional_for_node(&node_id_mem).await;
                    });
                }
                self.emit_nodes_changed();
                Ok(RemoteNodeBootstrapResult {
                    node: updated_node,
                    latency_ms: outcome.latency_ms,
                    host_name: outcome.host_name,
                    app_version: outcome.app_version,
                    protocol: outcome.protocol,
                    workspace_count,
                    agent_count,
                    live_run_count,
                    pending_approval_count,
                    workspaces: outcome.workspaces,
                    agents: outcome.agents,
                    live_runs: outcome.live_runs,
                    host_profile: outcome.host_profile,
                })
            }
            Err(err) => {
                let redacted = redact_secret(&err, &record.device_token);
                if self.mark_error_for_connect(&target_id, connect_token, &redacted) {
                    self.emit_nodes_changed();
                }
                Err(redacted)
            }
        }
    }

    pub async fn bootstrap_node(
        &self,
        node_id: String,
    ) -> Result<RemoteNodeBootstrapResult, String> {
        self.connect_node(node_id).await
    }

    pub fn disconnect_node(&self, node_id: String) -> Result<RemoteNodeInfo, String> {
        let target_id = validate_node_id(&node_id)?;
        let pending_outbox = self.outbox_count(&target_id);
        let info = {
            let mut guard = self.lock_state();
            let idx = guard
                .nodes
                .iter()
                .position(|n| n.id == target_id)
                .ok_or_else(|| format!("Remote node '{target_id}' not found."))?;
            if let Some(tx) = guard.active_sessions.remove(&target_id) {
                let _ = tx.send(true);
            }
            guard.active_rpc_senders.remove(&target_id);
            guard.active_session_tokens.remove(&target_id);
            let had_persisted_error = guard.nodes[idx].last_error.take().is_some();
            if had_persisted_error {
                save_nodes_snapshot(&guard.config_path, &guard.nodes)?;
            }
            guard
                .runtime
                .insert(target_id.clone(), RuntimeNodeState::default());
            to_node_info_with_outbox(
                &guard.nodes[idx],
                guard.runtime.get(&target_id),
                pending_outbox,
            )
        };
        self.emit_nodes_changed();
        Ok(info)
    }

    pub fn remove_node(&self, node_id: String) -> Result<Vec<RemoteNodeInfo>, String> {
        let target_id = validate_node_id(&node_id)?;
        {
            let mut outbox_guard = self.outbox.lock().unwrap_or_else(|e| e.into_inner());
            outbox_guard.remove(&target_id);
        }
        let outbox_counts = self.outbox_counts_snapshot();
        let nodes = {
            let mut guard = self.lock_state();
            let before = guard.nodes.len();
            if !guard.nodes.iter().any(|n| n.id == target_id) {
                return Err(format!("Remote node '{target_id}' not found."));
            }
            if let Some(tx) = guard.active_sessions.remove(&target_id) {
                let _ = tx.send(true);
            }
            guard.active_rpc_senders.remove(&target_id);
            guard.active_session_tokens.remove(&target_id);
            guard.nodes.retain(|n| n.id != target_id);
            debug_assert!(guard.nodes.len() < before);
            guard.runtime.remove(&target_id);
            guard.last_pushed_mirror_checksum.remove(&target_id);
            save_nodes_snapshot(&guard.config_path, &guard.nodes)?;
            guard
                .nodes
                .iter()
                .map(|rec| {
                    let pending = outbox_counts.get(&rec.id).copied().unwrap_or(0);
                    to_node_info_with_outbox(rec, guard.runtime.get(&rec.id), pending)
                })
                .collect()
        };
        self.emit_nodes_changed();
        Ok(nodes)
    }

    pub fn set_auto_connect(
        &self,
        node_id: String,
        auto_connect: bool,
    ) -> Result<RemoteNodeInfo, String> {
        let target_id = validate_node_id(&node_id)?;
        let pending_outbox = self.outbox_count(&target_id);
        let info = {
            let mut guard = self.lock_state();
            let idx = guard
                .nodes
                .iter()
                .position(|n| n.id == target_id)
                .ok_or_else(|| format!("Remote node '{target_id}' not found."))?;
            guard.nodes[idx].auto_connect = auto_connect;
            save_nodes_snapshot(&guard.config_path, &guard.nodes)?;
            to_node_info_with_outbox(
                &guard.nodes[idx],
                guard.runtime.get(&target_id),
                pending_outbox,
            )
        };
        self.emit_nodes_changed();
        Ok(info)
    }

    pub fn set_node_policy(
        &self,
        node_id: &str,
        allow_automations: bool,
    ) -> Result<RemoteNodeInfo, String> {
        let target_id = validate_node_id(node_id)?;
        let pending_outbox = self.outbox_count(&target_id);
        let info = {
            let mut guard = self.lock_state();
            let idx = guard
                .nodes
                .iter()
                .position(|n| n.id == target_id)
                .ok_or_else(|| format!("Remote node '{target_id}' not found."))?;
            guard.nodes[idx].allow_automations = allow_automations;
            save_nodes_snapshot(&guard.config_path, &guard.nodes)?;
            to_node_info_with_outbox(
                &guard.nodes[idx],
                guard.runtime.get(&target_id),
                pending_outbox,
            )
        };
        self.emit_nodes_changed();
        Ok(info)
    }

    pub fn check_node_automations_allowed(&self, node_id: &str) -> Result<(), String> {
        let trimmed = node_id.trim();
        let guard = self.lock_state();
        let Some(node) = guard.nodes.iter().find(|n| n.id == trimmed) else {
            return Err(format!("Remote node '{}' not found.", node_id));
        };
        if !node.allow_automations {
            return Err(format!(
                "Automations are disabled for remote node '{}' (on-demand only). Enable 'Allow background automations' in Settings -> Remote Control -> Remote Nodes to run routines or campaigns on this node.",
                node.name
            ));
        }
        if node
            .host_profile
            .as_ref()
            .is_some_and(|p| !p.automations_enabled)
        {
            return Err(format!(
                "Remote node '{}' is running with background automations disabled (--no-automations).",
                node.name
            ));
        }
        Ok(())
    }

    pub fn start_auto_connect_sessions(&self) {
        let auto_ids: Vec<String> = {
            let guard = self.lock_state();
            guard
                .nodes
                .iter()
                .filter(|n| n.auto_connect && !n.device_token.trim().is_empty())
                .map(|n| n.id.clone())
                .collect()
        };
        if auto_ids.is_empty() {
            return;
        }
        for node_id in auto_ids {
            let store = self.clone();
            spawn_background(async move {
                let _ = store.connect_node(node_id).await;
            });
        }
    }

    pub fn shutdown_all_sessions(&self) {
        let changed = {
            let mut guard = self.lock_state();
            let had_sessions = !guard.active_sessions.is_empty();
            for (_, tx) in guard.active_sessions.drain() {
                let _ = tx.send(true);
            }
            guard.active_rpc_senders.clear();
            guard.active_session_tokens.clear();
            let mut state_changed = false;
            for rt in guard.runtime.values_mut() {
                if rt.status != "disconnected" && rt.status != "error" {
                    *rt = RuntimeNodeState::default();
                    state_changed = true;
                }
            }
            had_sessions || state_changed
        };
        if changed {
            self.emit_nodes_changed();
        }
    }

    pub async fn sync_node_config(
        &self,
        node_id: String,
        direction: String,
        dry_run: bool,
    ) -> Result<RemoteNodeConfigSyncResult, String> {
        let target_id = validate_node_id(&node_id)?;
        let dir = direction.trim().to_ascii_lowercase();
        match dir.as_str() {
            "push" | "pull" | "merge" => {}
            _ => {
                return Err(format!(
                    "Unsupported config sync direction '{direction}'. Expected 'push', 'pull', or 'merge'."
                ));
            }
        }

        let record = self.get_record(&target_id)?;
        if record.device_token.trim().is_empty() {
            return Err("Remote node has no stored device token.".to_string());
        }

        let mut local_applied: Option<crate::remote::config_sync::ConfigSyncCounts> = None;
        let mut remote_applied: Option<crate::remote::config_sync::ConfigSyncCounts> = None;
        let mut skipped_sensitive_count: usize = 0;
        let mut warnings: Vec<String> = Vec::new();

        if dir == "pull" || dir == "merge" {
            let remote_val = call_remote_ws_rpc(&record, "config.snapshot", json!({})).await?;
            let remote_snap: crate::remote::config_sync::PortableConfigSnapshot =
                serde_json::from_value(remote_val).map_err(|e| {
                    redact_secret(
                        &format!("Invalid config.snapshot response payload: {e}"),
                        &record.device_token,
                    )
                })?;
            let apply_res = tokio::task::spawn_blocking(move || {
                IntoSyncApply::into_sync_apply(
                    crate::remote::config_sync::apply_portable_config_snapshot(
                        &remote_snap,
                        "merge",
                        dry_run,
                    ),
                )
            })
            .await
            .map_err(|e| format!("Failed applying portable config snapshot: {e}"))??;
            let apply_val = serde_json::to_value(&apply_res)
                .map_err(|e| format!("Failed serializing local config apply result: {e}"))?;
            local_applied = Some(parse_config_sync_counts(&apply_val)?);
            skipped_sensitive_count = skipped_sensitive_count
                .saturating_add(extract_usize(&apply_val, "skippedSensitiveCount"));
            warnings.extend(extract_string_vec(&apply_val, "warnings"));
        }

        if dir == "push" || dir == "merge" {
            let local_snap = tokio::task::spawn_blocking(|| {
                IntoSyncSnapshot::into_sync_snapshot(
                    crate::remote::config_sync::export_portable_config_snapshot(),
                )
            })
            .await
            .map_err(|e| format!("Failed exporting portable config snapshot: {e}"))??;
            let remote_val = call_remote_ws_rpc(
                &record,
                "config.apply",
                json!({
                    "snapshot": local_snap,
                    "mode": "merge",
                    "dryRun": dry_run,
                }),
            )
            .await?;
            remote_applied = Some(parse_config_sync_counts(&remote_val)?);
            skipped_sensitive_count = skipped_sensitive_count
                .saturating_add(extract_usize(&remote_val, "skippedSensitiveCount"));
            warnings.extend(extract_string_vec(&remote_val, "warnings"));
        }

        let synced_at_unix_ms = u64::try_from(now_unix_ms()).unwrap_or(0);
        if !dry_run {
            let mut guard = self.lock_state();
            if let Some(node) = guard.nodes.iter_mut().find(|n| n.id == target_id) {
                node.last_synced_at_unix_ms = Some(synced_at_unix_ms);
                save_nodes_snapshot(&guard.config_path, &guard.nodes)?;
            }
            drop(guard);
            self.emit_nodes_changed();
        }

        Ok(RemoteNodeConfigSyncResult {
            node_id: target_id,
            direction: dir,
            dry_run,
            synced_at_unix_ms,
            local_applied,
            remote_applied,
            skipped_sensitive_count,
            warnings,
        })
    }

    pub async fn pair_handoff(&self, node_id: String) -> Result<Value, String> {
        let trimmed_id = node_id.trim();
        if trimmed_id.is_empty() {
            return Err("nodeId is required.".to_string());
        }
        let record = self.get_record(trimmed_id)?;
        let res = call_remote_ws_rpc(&record, "system.pairing.create", json!({})).await?;
        let code = res
            .get("code")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Remote node returned invalid pairing code.".to_string())?
            .to_string();
        let secret = res
            .get("secret")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "Remote node returned invalid pairing secret.".to_string())?
            .to_string();
        let expires_at_unix_ms = res
            .get("expiresAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let host_name = res
            .get("hostName")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| record.host_name.clone())
            .unwrap_or_else(|| record.name.clone());
        let pairing_uri = res
            .get("pairingUri")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let mut candidate_urls: Vec<String> = res
            .get("candidateUrls")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let base_url = record.base_url.trim().to_string();
        if !base_url.is_empty()
            && !candidate_urls
                .iter()
                .any(|u| u.trim_end_matches('/') == base_url.trim_end_matches('/'))
        {
            candidate_urls.insert(0, base_url.clone());
        }
        Ok(json!({
            "nodeId": record.id,
            "name": record.name,
            "baseUrl": base_url,
            "candidateUrls": candidate_urls,
            "hostName": host_name,
            "code": code,
            "secret": secret,
            "expiresAtUnixMs": expires_at_unix_ms,
            "pairingUri": pairing_uri,
        }))
    }

    fn insert_record(&self, record: RemoteNodeRecord) -> Result<RemoteNodeInfo, String> {
        let node_id = record.id.clone();
        let pending_outbox = self.outbox_count(&node_id);
        let mut guard = self.lock_state();
        guard.nodes.push(record);
        if let Err(err) = save_nodes_snapshot(&guard.config_path, &guard.nodes) {
            guard.nodes.pop();
            return Err(err);
        }
        guard
            .runtime
            .insert(node_id.clone(), RuntimeNodeState::default());
        let inserted = guard
            .nodes
            .iter()
            .find(|n| n.id == node_id)
            .expect("just inserted remote node");
        Ok(to_node_info_with_outbox(
            inserted,
            guard.runtime.get(&node_id),
            pending_outbox,
        ))
    }

    fn get_record(&self, node_id: &str) -> Result<RemoteNodeRecord, String> {
        let guard = self.lock_state();
        guard
            .nodes
            .iter()
            .find(|n| n.id == node_id)
            .cloned()
            .ok_or_else(|| format!("Remote node '{node_id}' not found."))
    }

    fn mark_connecting(&self, node_id: &str) -> Result<u64, String> {
        let mut guard = self.lock_state();
        if !guard.nodes.iter().any(|n| n.id == node_id) {
            return Err(format!("Remote node '{node_id}' not found."));
        }
        if let Some(old_tx) = guard.active_sessions.remove(node_id) {
            let _ = old_tx.send(true);
        }
        guard.active_rpc_senders.remove(node_id);
        guard.next_session_token = guard.next_session_token.saturating_add(1).max(1);
        let connect_token = guard.next_session_token;
        guard
            .active_session_tokens
            .insert(node_id.to_string(), connect_token);
        let entry = guard.runtime.entry(node_id.to_string()).or_default();
        entry.status = "connecting".to_string();
        entry.last_error = None;
        Ok(connect_token)
    }

    #[allow(clippy::too_many_arguments)]
    fn complete_connect_and_register_session(
        &self,
        node_id: &str,
        connect_token: u64,
        session_device_id: Option<String>,
        host_name: Option<String>,
        app_version: Option<String>,
        protocol: Option<String>,
        host_profile: Option<crate::remote::host_profile::HostProfile>,
        latency_ms: u64,
        workspace_count: usize,
        agent_count: usize,
        live_run_count: usize,
        pending_approval_count: usize,
        supports_context_mirror: bool,
        supports_memory_sync: bool,
    ) -> Result<
        (
            RemoteNodeInfo,
            watch::Receiver<bool>,
            mpsc::UnboundedReceiver<PendingRpcCommand>,
        ),
        String,
    > {
        let pending_outbox = self.outbox_count(node_id);
        let mut guard = self.lock_state();
        if guard.active_session_tokens.get(node_id) != Some(&connect_token) {
            return Err("Remote node connection was cancelled.".to_string());
        }
        let Some(idx) = guard.nodes.iter().position(|n| n.id == node_id) else {
            guard.active_sessions.remove(node_id);
            guard.active_rpc_senders.remove(node_id);
            guard.active_session_tokens.remove(node_id);
            guard.runtime.remove(node_id);
            return Err(format!("Remote node '{node_id}' not found."));
        };
        if guard.nodes[idx].device_id.is_none() {
            guard.nodes[idx].device_id = session_device_id;
        }
        if let Some(hn) = host_name {
            guard.nodes[idx].host_name = Some(hn);
        }
        if let Some(av) = app_version {
            guard.nodes[idx].app_version = Some(av);
        }
        if let Some(proto) = protocol {
            guard.nodes[idx].protocol = Some(proto);
        }
        if let Some(hp) = host_profile {
            guard.nodes[idx].host_profile = Some(hp);
        }
        let now_ms = u64::try_from(now_unix_ms()).unwrap_or(0);
        guard.nodes[idx].last_connected_at_unix_ms = Some(now_ms);
        guard.nodes[idx].last_error = None;
        save_nodes_snapshot(&guard.config_path, &guard.nodes)?;
        guard.runtime.insert(
            node_id.to_string(),
            RuntimeNodeState {
                status: "connected".to_string(),
                latency_ms: Some(latency_ms),
                last_error: None,
                workspace_count: Some(workspace_count),
                agent_count: Some(agent_count),
                live_run_count: Some(live_run_count),
                pending_approval_count: Some(pending_approval_count),
                estop_active: false,
                supports_context_mirror,
                supports_memory_sync,
            },
        );
        if let Some(old_tx) = guard.active_sessions.remove(node_id) {
            let _ = old_tx.send(true);
        }
        guard.active_rpc_senders.remove(node_id);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let (rpc_tx, rpc_rx) = mpsc::unbounded_channel();
        guard
            .active_sessions
            .insert(node_id.to_string(), shutdown_tx);
        guard
            .active_rpc_senders
            .insert(node_id.to_string(), rpc_tx);
        guard
            .active_session_tokens
            .insert(node_id.to_string(), connect_token);
        let info = to_node_info_with_outbox(
            &guard.nodes[idx],
            guard.runtime.get(node_id),
            pending_outbox,
        );
        Ok((info, shutdown_rx, rpc_rx))
    }

    pub async fn call_node_rpc(
        &self,
        node_id: String,
        method: String,
        params: Option<Value>,
    ) -> Result<Value, String> {
        self.call_node_rpc_with_timeout(node_id, method, params, LIVE_RPC_TIMEOUT)
            .await
    }

    pub async fn call_node_rpc_with_timeout(
        &self,
        node_id: String,
        method: String,
        params: Option<Value>,
        timeout: Duration,
    ) -> Result<Value, String> {
        let target_id = validate_node_id(&node_id)?;
        let trimmed_method = method.trim();
        if !is_allowed_remote_rpc_method(trimmed_method) {
            return Err(format!(
                "Remote RPC method '{trimmed_method}' is not allowed."
            ));
        }

        let normalized_params = match params {
            None | Some(Value::Null) => json!({}),
            Some(Value::Object(map)) => Value::Object(map),
            Some(_) => {
                return Err("RPC params must be a JSON object.".to_string());
            }
        };

        let record = self.get_record(&target_id)?;
        if record.device_token.trim().is_empty() {
            return Err("Remote node has no stored device token.".to_string());
        }

        let (active_sender, runtime_status) = {
            let guard = self.lock_state();
            let sender = guard.active_rpc_senders.get(&target_id).cloned();
            let status = guard
                .runtime
                .get(&target_id)
                .map(|r| r.status.clone())
                .unwrap_or_else(|| "disconnected".to_string());
            (sender, status)
        };

        if matches!(runtime_status.as_str(), "connecting" | "reconnecting") {
            if is_idempotent_outbox_method(trimmed_method) {
                return self.enqueue_outbox_item(&target_id, trimmed_method, normalized_params);
            }
            if runtime_status == "reconnecting" {
                return Err("Remote node is currently reconnecting.".to_string());
            }
        }

        let result = if let Some(rpc_tx) = active_sender {
            let (reply_tx, reply_rx) = oneshot::channel();
            let cmd = PendingRpcCommand {
                method: trimmed_method.to_string(),
                params: normalized_params,
                reply_tx,
            };
            match rpc_tx.send(cmd) {
                Ok(()) => match tokio::time::timeout(timeout, reply_rx).await {
                    Ok(Ok(res)) => res.map_err(|e| redact_secret(&e, &record.device_token)),
                    Ok(Err(_)) => Err(
                        "Remote node WebSocket disconnected before RPC completed.".to_string(),
                    ),
                    Err(_) => Err(format!(
                        "Timed out waiting for remote RPC '{trimmed_method}'."
                    )),
                },
                Err(mpsc::error::SendError(cmd)) => {
                    call_remote_ws_rpc_with_timeout(&record, &cmd.method, cmd.params, timeout).await
                }
            }
        } else {
            call_remote_ws_rpc_with_timeout(&record, trimmed_method, normalized_params, timeout)
                .await
        }?;

        if matches!(
            trimmed_method,
            "subagent.run" | "subagent.wait" | "thread.load"
        ) {
            if let Some(receipt) =
                crate::remote::receipts::extract_receipt_from_rpc_result(&target_id, &result)
            {
                crate::remote::receipts::shared_receipt_ledger().record(receipt);
            }
        }

        Ok(result)
    }

    pub fn enqueue_outbox_item(
        &self,
        node_id: &str,
        method: &str,
        mut params: Value,
    ) -> Result<Value, String> {
        let target_id = validate_node_id(node_id)?;
        let trimmed_method = method.trim();
        if !is_idempotent_outbox_method(trimmed_method) {
            return Err(format!(
                "RPC method '{trimmed_method}' is not eligible for offline outbox queueing."
            ));
        }
        if params.is_null() {
            params = json!({});
        }
        if !params.is_object() {
            return Err("RPC params must be a JSON object.".to_string());
        }

        let existing_cmid = opt_json_str(&params, "clientMessageId")
            .or_else(|| opt_json_str(&params, "client_message_id"));

        let client_message_id = match existing_cmid {
            Some(cmid) => cmid,
            None => match trimmed_method {
                "thread.send" | "thread.queue" => {
                    let generated = format!("msg-{}", Uuid::new_v4());
                    if let Some(obj) = params.as_object_mut() {
                        obj.insert("clientMessageId".to_string(), json!(generated));
                    }
                    generated
                }
                _ => {
                    let thread_id = opt_json_str(&params, "threadId")
                        .or_else(|| opt_json_str(&params, "thread_id"))
                        .unwrap_or_default();
                    let request_id = opt_json_str(&params, "requestId")
                        .or_else(|| opt_json_str(&params, "request_id"))
                        .or_else(|| opt_json_str(&params, "approvalId"))
                        .unwrap_or_default();
                    if thread_id.is_empty() && request_id.is_empty() {
                        format!("{trimmed_method}:{}", Uuid::new_v4())
                    } else {
                        format!("{trimmed_method}:{thread_id}:{request_id}")
                    }
                }
            },
        };

        let response = {
            let mut guard = self.outbox.lock().unwrap_or_else(|e| e.into_inner());
            let queue = guard.entry(target_id).or_default();
            if let Some(existing) = queue
                .iter()
                .find(|item| item.client_message_id == client_message_id)
            {
                return Ok(json!({
                    "queued": true,
                    "deduplicated": true,
                    "outboxId": existing.id,
                    "clientMessageId": existing.client_message_id,
                    "queuedCount": queue.len(),
                }));
            }
            if queue.len() >= MAX_OUTBOX_PER_NODE {
                return Err(format!(
                    "Offline outbox limit ({MAX_OUTBOX_PER_NODE}) reached for node."
                ));
            }
            let outbox_id = format!("outbox-{}", Uuid::new_v4());
            let item = OutboxItem {
                id: outbox_id.clone(),
                method: trimmed_method.to_string(),
                params,
                client_message_id: client_message_id.clone(),
                queued_at_unix_ms: now_unix_ms(),
            };
            queue.push_back(item);
            let queued_count = queue.len();
            json!({
                "queued": true,
                "outboxId": outbox_id,
                "clientMessageId": client_message_id,
                "queuedCount": queued_count,
            })
        };

        self.emit_nodes_changed();
        Ok(response)
    }

    pub async fn flush_node_outbox(&self, node_id: &str) -> usize {
        let Ok(target_id) = validate_node_id(node_id) else {
            return 0;
        };

        {
            let mut flushing = self.flushing_nodes.lock().unwrap_or_else(|e| e.into_inner());
            if !flushing.insert(target_id.clone()) {
                return 0;
            }
        }
        struct FlushGuard {
            set: Arc<Mutex<HashSet<String>>>,
            node_id: String,
        }
        impl Drop for FlushGuard {
            fn drop(&mut self) {
                let mut guard = self.set.lock().unwrap_or_else(|e| e.into_inner());
                guard.remove(&self.node_id);
            }
        }
        let _flush_guard = FlushGuard {
            set: Arc::clone(&self.flushing_nodes),
            node_id: target_id.clone(),
        };

        let (active_sender, is_connected, token_secret) = {
            let guard = self.lock_state();
            let sender = guard.active_rpc_senders.get(&target_id).cloned();
            let connected = guard
                .runtime
                .get(&target_id)
                .is_some_and(|r| r.status == "connected");
            let secret = guard
                .nodes
                .iter()
                .find(|n| n.id == target_id)
                .map(|n| n.device_token.clone())
                .unwrap_or_default();
            (sender, connected, secret)
        };

        let Some(rpc_tx) = active_sender.filter(|_| is_connected) else {
            return 0;
        };

        let mut pending = {
            let mut guard = self.outbox.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(&target_id).unwrap_or_default()
        };
        if pending.is_empty() {
            return 0;
        }

        let mut flushed_count: usize = 0;
        while let Some(item) = pending.pop_front() {
            let (reply_tx, reply_rx) = oneshot::channel();
            let cmd = PendingRpcCommand {
                method: item.method.clone(),
                params: item.params.clone(),
                reply_tx,
            };
            let send_ok = rpc_tx.send(cmd).is_ok();
            let outcome = if send_ok {
                match tokio::time::timeout(LIVE_RPC_TIMEOUT, reply_rx).await {
                    Ok(Ok(Ok(_))) => Ok(()),
                    Ok(Ok(Err(err))) => {
                        let redacted = redact_secret(&err, &token_secret);
                        if is_transport_disconnect_error(&redacted) {
                            Err(())
                        } else {
                            // Server accepted/processed frame and returned a deterministic RPC error;
                            // do not loop-poison the outbox on non-transport errors.
                            Ok(())
                        }
                    }
                    Ok(Err(_)) | Err(_) => Err(()),
                }
            } else {
                Err(())
            };

            if outcome.is_ok() {
                flushed_count = flushed_count.saturating_add(1);
            } else {
                let mut guard = self.outbox.lock().unwrap_or_else(|e| e.into_inner());
                let queue = guard.entry(target_id.clone()).or_default();
                let newly_queued = std::mem::take(queue);
                queue.push_back(item);
                queue.extend(pending);
                queue.extend(newly_queued);
                while queue.len() > MAX_OUTBOX_PER_NODE {
                    queue.pop_back();
                }
                break;
            }
        }

        let remaining_count = self.outbox_count(&target_id);
        let envelope = RemoteNodeEventEnvelope {
            node_id: target_id.clone(),
            event: "outbox.flushed".to_string(),
            seq: None,
            ts: u64::try_from(now_unix_ms()).ok(),
            payload: json!({
                "flushedCount": flushed_count,
                "remainingCount": remaining_count,
            }),
        };
        crate::host_events::emit_gui_event("remote:node-event", &envelope);
        self.emit_nodes_changed();
        flushed_count
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn transfer_thread_to_node(
        &self,
        node_id: String,
        thread_id: String,
        target_workspace_id: Option<String>,
        include_dirty: Option<bool>,
        worktree: Option<bool>,
        port_mode: Option<String>,
        kickoff_prompt: Option<String>,
        title_override: Option<String>,
    ) -> Result<Value, String> {
        let target_id = validate_node_id(&node_id)?;
        let clean_thread_id = thread_id.trim().to_string();
        if clean_thread_id.is_empty() {
            return Err("threadId is required.".to_string());
        }
        let record = self.get_record(&target_id)?;
        let node_name = record.name.clone();
        let cached_target_os = record.host_profile.as_ref().map(|hp| hp.os.clone());

        let effective_port_mode = match port_mode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            None => "auto".to_string(),
            Some(m) if m.eq_ignore_ascii_case("auto") => "auto".to_string(),
            Some(m) if m.eq_ignore_ascii_case("raw") => "raw".to_string(),
            Some(other) => {
                return Err(format!(
                    "Unsupported portMode '{other}'. Expected 'auto' or 'raw'."
                ));
            }
        };

        let dirty_flag = include_dirty.unwrap_or(true);
        let create_wt = worktree.unwrap_or(true);
        let tid_for_export = clean_thread_id.clone();
        let bundle = tokio::task::spawn_blocking(move || {
            crate::remote::thread_transfer::export_portable_thread_bundle(
                &tid_for_export,
                dirty_flag,
            )
        })
        .await
        .map_err(|e| format!("Failed exporting portable thread bundle: {e}"))??;

        let explicit_ws_id = target_workspace_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let resolved_ws_id = match explicit_ws_id {
            Some(ws_id) => ws_id,
            None => {
                let remote_url = bundle
                    .git_remote_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| {
                        "Local workspace has no recognizable Git remote URL for cross-host matching. Select a target workspace or Clone on node."
                            .to_string()
                    })?;
                let ws_list_val = self
                    .call_node_rpc(target_id.clone(), "workspace.list".to_string(), None)
                    .await?;
                let candidates =
                    crate::dispatch::execution_host::parse_workspace_candidates_from_rpc(
                        &ws_list_val,
                    );
                let matched = crate::dispatch::execution_host::resolve_remote_workspace_match(
                    remote_url,
                    bundle.git_branch.as_deref(),
                    &candidates,
                )
                .map_err(|e| e.to_string())?;
                matched.workspace_id
            }
        };

        let kickoff_clean = kickoff_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let title_clean = title_override
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let mut import_params = serde_json::Map::new();
        import_params.insert(
            "bundle".to_string(),
            serde_json::to_value(&bundle)
                .map_err(|e| format!("Failed serializing portable thread bundle: {e}"))?,
        );
        import_params.insert("workspaceId".to_string(), json!(resolved_ws_id));
        import_params.insert("createWorktree".to_string(), json!(create_wt));
        import_params.insert("applyDirtyPatch".to_string(), json!(dirty_flag));
        import_params.insert("portMode".to_string(), json!(effective_port_mode));
        import_params.insert("autoKickoff".to_string(), json!(kickoff_clean.is_some()));
        if let Some(ref kp) = kickoff_clean {
            import_params.insert("kickoffPrompt".to_string(), json!(kp));
        }
        if let Some(ref to) = title_clean {
            import_params.insert("titleOverride".to_string(), json!(to));
        }

        let import_res = self
            .call_node_rpc_with_timeout(
                target_id.clone(),
                "thread.import_portable".to_string(),
                Some(Value::Object(import_params)),
                Duration::from_secs(60),
            )
            .await?;

        let remote_tid = opt_json_str(&import_res, "threadId").ok_or_else(|| {
            "Remote node thread.import_portable response missing threadId.".to_string()
        })?;
        let worktree_branch = opt_json_str(&import_res, "worktreeBranch");
        let dirty_patch_applied = import_res
            .get("dirtyPatchApplied")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let port_report = import_res
            .get("portReport")
            .cloned()
            .unwrap_or(Value::Null);
        let remote_target_os = port_report
            .get("targetOs")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or(cached_target_os);

        let tid_for_link = clean_thread_id.clone();
        let link_obj = json!({
            "targetNodeId": target_id,
            "targetNodeName": node_name,
            "targetThreadId": remote_tid,
            "targetOs": remote_target_os,
            "transferredAtUnixMs": now_unix_ms(),
        });
        tokio::task::spawn_blocking(move || {
            crate::persist::hydrate_thread(&tid_for_link);
            let updated = if let Ok(mut guard) = crate::persist::threads().lock() {
                if let Some(t) = guard
                    .iter_mut()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_for_link.as_str()))
                {
                    if let Some(obj) = t.as_object_mut() {
                        obj.insert("remoteTransferLink".to_string(), link_obj);
                        obj.insert("revision".to_string(), json!(crate::persist::next_revision()));
                    }
                    true
                } else {
                    false
                }
            } else {
                false
            };
            if updated {
                crate::persist::persist();
            }
        })
        .await
        .map_err(|e| format!("Failed recording local thread transfer link: {e}"))?;

        Ok(json!({
            "ok": true,
            "sourceThreadId": clean_thread_id,
            "nodeId": target_id,
            "nodeName": node_name,
            "remoteThreadId": remote_tid,
            "address": format!("remote:{target_id}:thread:{remote_tid}"),
            "workspaceId": resolved_ws_id,
            "worktreeBranch": worktree_branch,
            "dirtyPatchApplied": dirty_patch_applied,
            "portReport": port_report,
        }))
    }

    pub async fn pull_back_thread_from_node(
        &self,
        node_id: String,
        remote_thread_id: String,
        local_workspace_id: Option<String>,
        include_dirty: Option<bool>,
        create_worktree: Option<bool>,
    ) -> Result<Value, String> {
        let target_id = validate_node_id(&node_id)?;
        let clean_remote_tid = remote_thread_id.trim().to_string();
        if clean_remote_tid.is_empty() {
            return Err("remoteThreadId is required.".to_string());
        }
        let dirty_flag = include_dirty.unwrap_or(true);
        let worktree_flag = create_worktree.unwrap_or(true);

        let export_val = self
            .call_node_rpc_with_timeout(
                target_id.clone(),
                "thread.export_portable".to_string(),
                Some(json!({
                    "threadId": clean_remote_tid,
                    "includeDirty": dirty_flag,
                })),
                Duration::from_secs(60),
            )
            .await?;

        let bundle_val = export_val
            .get("bundle")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or(export_val);
        let bundle: crate::remote::thread_transfer::PortableThreadBundle =
            serde_json::from_value(bundle_val)
                .map_err(|e| format!("Invalid portable thread bundle from remote node: {e}"))?;

        let explicit_local_ws = local_workspace_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let node_id_for_import = target_id.clone();

        let import_res = tokio::task::spawn_blocking(move || {
            let resolved_ws_id = match explicit_local_ws {
                Some(ws_id) => ws_id,
                None => {
                    let remote_url = bundle
                        .git_remote_url
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .ok_or_else(|| {
                            "Remote thread bundle has no gitRemoteUrl; pass localWorkspaceId explicitly to pull back."
                                .to_string()
                        })?;
                    let candidates: Vec<crate::dispatch::execution_host::RemoteWorkspaceCandidate> =
                        crate::persist::list_workspaces_snapshot()
                            .into_iter()
                            .filter_map(|ws| {
                                let dir_str = crate::persist::workspace_path(&ws.id)?;
                                let dir = Path::new(&dir_str);
                                if !dir.is_dir() {
                                    return None;
                                }
                                Some(crate::dispatch::execution_host::RemoteWorkspaceCandidate {
                                    id: ws.id,
                                    name: ws.display_name,
                                    git_remote_url: crate::dispatch::execution_host::read_local_git_remote_url(dir),
                                    git_branch: crate::dispatch::execution_host::read_local_git_branch(dir),
                                })
                            })
                            .collect();
                    let matched = crate::dispatch::execution_host::resolve_remote_workspace_match(
                        remote_url,
                        bundle.git_branch.as_deref(),
                        &candidates,
                    )
                    .map_err(|e| e.to_string())?;
                    matched.workspace_id
                }
            };

            let opts = crate::remote::thread_transfer::ImportPortableThreadOptions {
                workspace_id: resolved_ws_id,
                target_thread_id: None,
                source_node_id: Some(node_id_for_import),
                create_worktree: worktree_flag,
                worktree_branch: None,
                apply_dirty_patch: dirty_flag,
                port_mode: "auto".to_string(),
                kickoff_prompt: None,
                title_override: None,
            };
            crate::remote::thread_transfer::import_portable_thread_bundle(bundle, opts)
        })
        .await
        .map_err(|e| format!("Failed importing pulled-back thread bundle: {e}"))??;

        Ok(json!({
            "ok": true,
            "localThreadId": import_res.thread_id,
            "workspaceId": import_res.workspace_id,
            "worktreeBranch": import_res.worktree_branch,
            "worktreePath": import_res.worktree_path,
            "dirtyPatchApplied": import_res.dirty_patch_applied,
            "portReport": import_res.port_report,
        }))
    }

    fn mark_error(&self, node_id: &str, error_msg: &str) -> Result<(), String> {
        let mut guard = self.lock_state();
        if let Some(tx) = guard.active_sessions.remove(node_id) {
            let _ = tx.send(true);
        }
        guard.active_rpc_senders.remove(node_id);
        guard.active_session_tokens.remove(node_id);
        let Some(idx) = guard.nodes.iter().position(|n| n.id == node_id) else {
            guard.runtime.remove(node_id);
            return Ok(());
        };
        let redacted = redact_secret(error_msg, &guard.nodes[idx].device_token);
        guard.nodes[idx].last_error = Some(redacted.clone());
        let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
        guard.runtime.insert(
            node_id.to_string(),
            RuntimeNodeState {
                status: "error".to_string(),
                latency_ms: None,
                last_error: Some(redacted),
                workspace_count: None,
                agent_count: None,
                live_run_count: None,
                pending_approval_count: None,
                estop_active: false,
                supports_context_mirror: false,
                supports_memory_sync: false,
            },
        );
        Ok(())
    }

    fn mark_error_for_connect(&self, node_id: &str, connect_token: u64, error_msg: &str) -> bool {
        let mut guard = self.lock_state();
        if guard.active_session_tokens.get(node_id) != Some(&connect_token) {
            return false;
        }
        if let Some(tx) = guard.active_sessions.remove(node_id) {
            let _ = tx.send(true);
        }
        guard.active_rpc_senders.remove(node_id);
        guard.active_session_tokens.remove(node_id);
        let Some(idx) = guard.nodes.iter().position(|n| n.id == node_id) else {
            guard.runtime.remove(node_id);
            return false;
        };
        let redacted = redact_secret(error_msg, &guard.nodes[idx].device_token);
        guard.nodes[idx].last_error = Some(redacted.clone());
        let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
        guard.runtime.insert(
            node_id.to_string(),
            RuntimeNodeState {
                status: "error".to_string(),
                latency_ms: None,
                last_error: Some(redacted),
                workspace_count: None,
                agent_count: None,
                live_run_count: None,
                pending_approval_count: None,
                estop_active: false,
                supports_context_mirror: false,
                supports_memory_sync: false,
            },
        );
        true
    }

    fn is_session_active(&self, node_id: &str, session_token: u64) -> bool {
        let guard = self.lock_state();
        guard
            .active_session_tokens
            .get(node_id)
            .is_some_and(|t| *t == session_token)
    }

    fn mark_reconnecting_for_session(
        &self,
        node_id: &str,
        session_token: u64,
        transient_error: Option<String>,
    ) {
        let changed = {
            let mut guard = self.lock_state();
            if guard.active_session_tokens.get(node_id) != Some(&session_token) {
                return;
            }
            let Some(token_secret) = guard
                .nodes
                .iter()
                .find(|n| n.id == node_id)
                .map(|n| n.device_token.clone())
            else {
                guard.active_sessions.remove(node_id);
                guard.active_rpc_senders.remove(node_id);
                guard.active_session_tokens.remove(node_id);
                guard.runtime.remove(node_id);
                return;
            };
            let redacted = transient_error.map(|e| redact_secret(&e, &token_secret));
            let entry = guard.runtime.entry(node_id.to_string()).or_default();
            let was_same = entry.status == "reconnecting"
                && entry.latency_ms.is_none()
                && entry.last_error == redacted;
            entry.status = "reconnecting".to_string();
            entry.latency_ms = None;
            entry.last_error = redacted;
            !was_same
        };
        if changed {
            self.emit_nodes_changed();
        }
    }

    fn mark_error_for_session(&self, node_id: &str, session_token: u64, error_msg: &str) {
        let changed = {
            let mut guard = self.lock_state();
            if guard.active_session_tokens.get(node_id) != Some(&session_token) {
                return;
            }
            guard.active_sessions.remove(node_id);
            guard.active_rpc_senders.remove(node_id);
            guard.active_session_tokens.remove(node_id);
            let Some(idx) = guard.nodes.iter().position(|n| n.id == node_id) else {
                guard.runtime.remove(node_id);
                return;
            };
            let redacted = redact_secret(error_msg, &guard.nodes[idx].device_token);
            guard.nodes[idx].last_error = Some(redacted.clone());
            let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
            guard.runtime.insert(
                node_id.to_string(),
                RuntimeNodeState {
                    status: "error".to_string(),
                    latency_ms: None,
                    last_error: Some(redacted),
                    workspace_count: None,
                    agent_count: None,
                    live_run_count: None,
                    pending_approval_count: None,
                    estop_active: false,
                    supports_context_mirror: false,
                    supports_memory_sync: false,
                },
            );
            true
        };
        if changed {
            self.emit_nodes_changed();
        }
    }

    fn update_session_latency(&self, node_id: &str, session_token: u64, latency_ms: u64) -> bool {
        let (changed, became_connected) = {
            let mut guard = self.lock_state();
            if guard.active_session_tokens.get(node_id) != Some(&session_token) {
                return false;
            }
            if !guard.nodes.iter().any(|n| n.id == node_id) {
                guard.active_sessions.remove(node_id);
                guard.active_rpc_senders.remove(node_id);
                guard.active_session_tokens.remove(node_id);
                guard.runtime.remove(node_id);
                return false;
            }
            let entry = guard.runtime.entry(node_id.to_string()).or_default();
            let became = entry.status != "connected";
            let was_same = entry.status == "connected"
                && entry.latency_ms == Some(latency_ms)
                && entry.last_error.is_none();
            entry.status = "connected".to_string();
            entry.latency_ms = Some(latency_ms);
            entry.last_error = None;
            (!was_same, became)
        };
        if changed {
            self.emit_nodes_changed();
        }
        became_connected
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_session_bootstrap(
        &self,
        node_id: &str,
        session_token: u64,
        host_name: Option<String>,
        app_version: Option<String>,
        protocol: Option<String>,
        host_profile: Option<crate::remote::host_profile::HostProfile>,
        workspace_count: usize,
        agent_count: usize,
        live_run_count: usize,
        pending_approval_count: usize,
        supports_context_mirror: bool,
        supports_memory_sync: bool,
    ) -> bool {
        let (changed, became_connected) = {
            let mut guard = self.lock_state();
            if guard.active_session_tokens.get(node_id) != Some(&session_token) {
                return false;
            }
            let Some(idx) = guard.nodes.iter().position(|n| n.id == node_id) else {
                return false;
            };
            let mut meta_changed = false;
            if let Some(hn) = host_name {
                if guard.nodes[idx].host_name.as_deref() != Some(hn.as_str()) {
                    guard.nodes[idx].host_name = Some(hn);
                    meta_changed = true;
                }
            }
            if let Some(av) = app_version {
                if guard.nodes[idx].app_version.as_deref() != Some(av.as_str()) {
                    guard.nodes[idx].app_version = Some(av);
                    meta_changed = true;
                }
            }
            if let Some(proto) = protocol {
                if guard.nodes[idx].protocol.as_deref() != Some(proto.as_str()) {
                    guard.nodes[idx].protocol = Some(proto);
                    meta_changed = true;
                }
            }
            if let Some(hp) = host_profile {
                if guard.nodes[idx].host_profile.as_ref() != Some(&hp) {
                    guard.nodes[idx].host_profile = Some(hp);
                    meta_changed = true;
                }
            }
            if guard.nodes[idx].last_error.is_some() {
                guard.nodes[idx].last_error = None;
                meta_changed = true;
            }
            if meta_changed {
                let _ = save_nodes_snapshot(&guard.config_path, &guard.nodes);
            }
            let entry = guard.runtime.entry(node_id.to_string()).or_default();
            let became = entry.status != "connected";
            let prev = entry.clone();
            entry.status = "connected".to_string();
            entry.last_error = None;
            entry.workspace_count = Some(workspace_count);
            entry.agent_count = Some(agent_count);
            entry.live_run_count = Some(live_run_count);
            entry.pending_approval_count = Some(pending_approval_count);
            entry.supports_context_mirror = supports_context_mirror;
            entry.supports_memory_sync = supports_memory_sync;
            (meta_changed || *entry != prev, became)
        };
        if changed {
            self.emit_nodes_changed();
        }
        became_connected
    }

    async fn probe_and_bootstrap(
        &self,
        record: &RemoteNodeRecord,
        connect_token: u64,
    ) -> Result<BootstrapOutcome, String> {
        let client = build_http_client()?;
        let session_device_id =
            probe_session(&client, &record.base_url, &record.device_token).await?;

        if !self.is_session_active(&record.id, connect_token) {
            return Err("Remote node connection was cancelled.".to_string());
        }

        let ws_request = build_ws_request(&record.base_url, &record.device_token)?;
        let (ws_stream, _) = tokio::time::timeout(
            WS_CONNECT_TIMEOUT,
            tokio_tungstenite::connect_async(ws_request),
        )
        .await
        .map_err(|_| "Timed out connecting to remote node WebSocket.".to_string())?
        .map_err(|e| {
            redact_secret(
                &format!("Failed connecting to remote node WebSocket: {e}"),
                &record.device_token,
            )
        })?;

        let (mut ws_tx, mut ws_rx) = ws_stream.split();

        let ping_started = Instant::now();
        let ping_req = json!({
            "type": "req",
            "id": "ping-1",
            "method": "system.ping",
            "params": {}
        })
        .to_string();
        ws_tx
            .send(Message::Text(ping_req))
            .await
            .map_err(|e| format!("Failed sending system.ping over WebSocket: {e}"))?;
        let ping_res = wait_ws_rpc_response(&mut ws_tx, &mut ws_rx, "ping-1").await?;
        if ping_res.get("ok").and_then(Value::as_bool) != Some(true) {
            let err_msg = extract_ws_rpc_error(&ping_res, "system.ping failed");
            let _ = ws_tx.close().await;
            return Err(err_msg);
        }
        let latency_ms = ping_started.elapsed().as_millis() as u64;

        let boot_req = json!({
            "type": "req",
            "id": "boot-1",
            "method": "system.bootstrap",
            "params": {}
        })
        .to_string();
        ws_tx
            .send(Message::Text(boot_req))
            .await
            .map_err(|e| format!("Failed sending system.bootstrap over WebSocket: {e}"))?;
        let boot_res = wait_ws_rpc_response(&mut ws_tx, &mut ws_rx, "boot-1").await?;
        let _ = ws_tx.close().await;

        if boot_res.get("ok").and_then(Value::as_bool) != Some(true) {
            return Err(extract_ws_rpc_error(&boot_res, "system.bootstrap failed"));
        }

        let result = boot_res
            .get("result")
            .ok_or_else(|| "system.bootstrap response missing result payload.".to_string())?;
        let workspaces = result
            .get("workspaces")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let agents = result
            .get("agents")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let live_runs = result
            .get("liveRuns")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        let pending_approval_count = result
            .get("pendingApprovals")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);

        Ok(BootstrapOutcome {
            session_device_id,
            latency_ms,
            host_name: opt_json_str(result, "hostName"),
            app_version: opt_json_str(result, "appVersion"),
            protocol: opt_json_str(result, "protocol"),
            host_profile: parse_host_profile(result),
            workspaces,
            agents,
            live_runs,
            pending_approval_count,
            supports_context_mirror: parse_supports_context_mirror(result),
            supports_memory_sync: parse_supports_memory_sync(result),
        })
    }

    fn connected_context_mirror_node_ids(&self) -> Vec<String> {
        let guard = self.lock_state();
        guard
            .runtime
            .iter()
            .filter(|(_, rt)| rt.status == "connected" && rt.supports_context_mirror)
            .map(|(id, _)| id.clone())
            .collect()
    }

    fn connected_memory_sync_node_ids(&self) -> Vec<(String, bool)> {
        let guard = self.lock_state();
        guard
            .runtime
            .iter()
            .filter(|(_, rt)| {
                rt.status == "connected" && (rt.supports_memory_sync || rt.supports_context_mirror)
            })
            .map(|(id, rt)| (id.clone(), rt.supports_memory_sync))
            .collect()
    }

    fn node_supports_memory_sync(&self, node_id: &str) -> bool {
        let guard = self.lock_state();
        guard
            .runtime
            .get(node_id)
            .is_some_and(|rt| rt.supports_memory_sync)
    }

    fn node_is_connected(&self, node_id: &str) -> bool {
        let guard = self.lock_state();
        guard
            .runtime
            .get(node_id)
            .is_some_and(|rt| rt.status == "connected")
    }

    pub async fn sync_memory_bidirectional_for_node(
        &self,
        node_id: &str,
    ) -> Result<BidirectionalSyncReport, String> {
        let target_id = validate_node_id(node_id)?;
        let _ = self.get_record(&target_id)?;

        if self.node_is_connected(&target_id) && !self.node_supports_memory_sync(&target_id) {
            let local_node_id = tokio::task::spawn_blocking(|| {
                crate::context_monitor::shared_context_engine()
                    .and_then(|e| e.project_memory().node_id().map_err(|err| err.to_string()))
            })
            .await
            .ok()
            .and_then(Result::ok)
            .unwrap_or_else(|| "local".to_string());
            return Ok(BidirectionalSyncReport {
                node_id: target_id,
                local_node_id,
                remote_node_id: None,
                supported: false,
                synced_at_unix_secs: kite_ctx::now_unix_secs(),
                status: "unsupported".to_string(),
                error: Some(
                    "Remote node does not advertise bidirectional memory sync (update remote node to enable)."
                        .to_string(),
                ),
                ..Default::default()
            });
        }

        let peer_key_init = target_id.clone();
        let (local_node_id, mut last_pulled_seq, mut last_pushed_seq) =
            tokio::task::spawn_blocking(move || -> Result<(String, i64, i64), String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let pm = engine.project_memory();
                let local_id = pm.node_id().map_err(|e| e.to_string())?;
                let pulled = pm
                    .get_sync_cursor(&peer_key_init, "pull")
                    .map_err(|e| e.to_string())?
                    .map(|c| c.last_seq)
                    .unwrap_or(0);
                let pushed = pm
                    .get_sync_cursor(&peer_key_init, "push")
                    .map_err(|e| e.to_string())?
                    .map(|c| c.last_seq)
                    .unwrap_or(0);
                Ok((local_id, pulled, pushed))
            })
            .await
            .map_err(|e| format!("Failed loading local memory sync state: {e}"))??;

        let mut report = BidirectionalSyncReport {
            node_id: target_id.clone(),
            local_node_id: local_node_id.clone(),
            remote_node_id: None,
            supported: true,
            last_pulled_seq,
            last_pushed_seq,
            synced_at_unix_secs: kite_ctx::now_unix_secs(),
            status: "ok".to_string(),
            error: None,
            ..Default::default()
        };

        // 1. PULL phase (up to 10 pages while remote reports has_more)
        for _ in 0..MAX_SYNC_PAGES_PER_DIRECTION {
            let pull_rpc = self
                .call_node_rpc(
                    target_id.clone(),
                    "memory_sync.pull_deltas".to_string(),
                    Some(json!({
                        "peerId": local_node_id,
                        "sinceSeq": last_pulled_seq,
                        "excludeOrigin": local_node_id,
                        "maxBytes": DEFAULT_DELTA_BATCH_BYTES,
                    })),
                )
                .await;
            let pull_val = match pull_rpc {
                Ok(v) => v,
                Err(err) => {
                    if err.contains("method_not_found") || err.contains("Unknown RPC method") {
                        report.supported = false;
                        report.status = "unsupported".to_string();
                        report.error = Some(
                            "Remote node does not support memory_sync.pull_deltas (older server version)."
                                .to_string(),
                        );
                        return Ok(report);
                    }
                    let peer_err = target_id.clone();
                    let err_copy = err.clone();
                    let seq_err = last_pulled_seq;
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                            let _ = engine
                                .project_memory()
                                .upsert_sync_cursor(&peer_err, "pull", seq_err, Some(&err_copy));
                        }
                    })
                    .await;
                    return Err(err);
                }
            };

            let pull_res: MemorySyncPullResult = serde_json::from_value(pull_val)
                .map_err(|e| format!("Failed parsing memory_sync.pull_deltas response: {e}"))?;
            if !pull_res.server_node_id.trim().is_empty() {
                report.remote_node_id = Some(pull_res.server_node_id.clone());
            }
            let has_more = pull_res.has_more;
            let next_pull = pull_res.next_seq.max(last_pulled_seq);
            let batch_to_apply = pull_res.batch;
            let peer_for_apply = target_id.clone();

            let apply_report = tokio::task::spawn_blocking(move || -> Result<kite_ctx::DeltaApplyReport, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let pm = engine.project_memory();
                let applied = pm.apply_deltas(batch_to_apply).map_err(|e| e.to_string())?;
                pm.upsert_sync_cursor(&peer_for_apply, "pull", next_pull, None)
                    .map_err(|e| e.to_string())?;
                Ok(applied)
            })
            .await
            .map_err(|e| format!("Failed applying pulled memory deltas: {e}"))??;

            report.pulled_observations += apply_report.applied_observations;
            report.pulled_updated_observations += apply_report.updated_observations;
            report.pulled_conflicts += apply_report.conflict_observations;
            report.pulled_relations += apply_report.applied_relations;
            report.pulled_sessions += apply_report.applied_sessions;
            report.pulled_prompts += apply_report.applied_prompts;
            report.pull_pages += 1;
            last_pulled_seq = next_pull;
            report.last_pulled_seq = last_pulled_seq;

            if !has_more {
                break;
            }
        }

        // 2. PUSH phase (up to 10 pages while local reports has_more)
        for _ in 0..MAX_SYNC_PAGES_PER_DIRECTION {
            let exclude_remote = report.remote_node_id.clone();
            let since_for_extract = last_pushed_seq;
            let (batch, seq_before) = tokio::task::spawn_blocking(move || -> Result<(kite_ctx::DeltaSyncBatch, i64), String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let pm = engine.project_memory();
                let seq_before = pm.current_change_seq().map_err(|e| e.to_string())?;
                let batch = pm
                    .extract_deltas_since(
                        since_for_extract,
                        exclude_remote.as_deref(),
                        DEFAULT_DELTA_BATCH_BYTES,
                    )
                    .map_err(|e| e.to_string())?;
                Ok((batch, seq_before))
            })
            .await
            .map_err(|e| format!("Failed extracting local memory deltas: {e}"))??;

            let is_empty = batch.observations.is_empty()
                && batch.relations.is_empty()
                && batch.sessions.is_empty()
                && batch.prompts.is_empty();
            let batch_has_more = batch.has_more;
            let next_push = if !batch_has_more {
                batch.max_seq.max(last_pushed_seq).max(seq_before)
            } else {
                batch.max_seq.max(last_pushed_seq)
            };

            if is_empty {
                last_pushed_seq = next_push;
                report.last_pushed_seq = last_pushed_seq;
                let peer_done = target_id.clone();
                let seq_done = last_pushed_seq;
                let _ = tokio::task::spawn_blocking(move || {
                    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                        let _ = engine
                            .project_memory()
                            .upsert_sync_cursor(&peer_done, "push", seq_done, None);
                    }
                })
                .await;
                break;
            }

            let push_rpc = self
                .call_node_rpc(
                    target_id.clone(),
                    "memory_sync.push_deltas".to_string(),
                    Some(json!({
                        "peerId": local_node_id,
                        "batch": batch,
                    })),
                )
                .await;
            let push_val = match push_rpc {
                Ok(v) => v,
                Err(err) => {
                    let peer_err = target_id.clone();
                    let err_copy = err.clone();
                    let seq_err = last_pushed_seq;
                    let _ = tokio::task::spawn_blocking(move || {
                        if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                            let _ = engine
                                .project_memory()
                                .upsert_sync_cursor(&peer_err, "push", seq_err, Some(&err_copy));
                        }
                    })
                    .await;
                    return Err(err);
                }
            };

            let push_res: MemorySyncPushResult = serde_json::from_value(push_val)
                .map_err(|e| format!("Failed parsing memory_sync.push_deltas response: {e}"))?;
            if report.remote_node_id.is_none() && !push_res.server_node_id.trim().is_empty() {
                report.remote_node_id = Some(push_res.server_node_id.clone());
            }

            last_pushed_seq = next_push;
            report.last_pushed_seq = last_pushed_seq;
            report.pushed_observations += push_res.applied_observations;
            report.pushed_updated_observations += push_res.updated_observations;
            report.pushed_conflicts += push_res.conflict_observations;
            report.pushed_relations += push_res.applied_relations;
            report.pushed_sessions += push_res.applied_sessions;
            report.pushed_prompts += push_res.applied_prompts;
            report.push_pages += 1;

            let peer_cur = target_id.clone();
            let seq_cur = last_pushed_seq;
            tokio::task::spawn_blocking(move || -> Result<(), String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                engine
                    .project_memory()
                    .upsert_sync_cursor(&peer_cur, "push", seq_cur, None)
                    .map_err(|e| e.to_string())?;
                Ok(())
            })
            .await
            .map_err(|e| format!("Failed persisting push memory sync cursor: {e}"))??;

            if !batch_has_more {
                break;
            }
        }

        report.synced_at_unix_secs = kite_ctx::now_unix_secs();
        crate::host_events::emit_gui_event("remote:memory-sync-updated", &report);
        Ok(report)
    }

    async fn drain_proposals_into_inbox(&self, target_id: &str) -> usize {
        let Ok(drain_val) = self
            .call_node_rpc(
                target_id.to_string(),
                "context_mirror.drain_proposals".to_string(),
                Some(json!({})),
            )
            .await
        else {
            return 0;
        };
        let proposals: Vec<RemoteContextProposal> =
            if let Some(arr) = drain_val.get("proposals").and_then(Value::as_array) {
                serde_json::from_value(Value::Array(arr.clone())).unwrap_or_default()
            } else if drain_val.is_array() {
                serde_json::from_value(drain_val).unwrap_or_default()
            } else {
                Vec::new()
            };
        let count = proposals.len();
        if count > 0 {
            let host_name = self.get_record(target_id).ok().and_then(|rec| {
                rec.host_name
                    .filter(|s| !s.trim().is_empty())
                    .or(Some(rec.name))
            });
            let _ = append_remote_inbox_proposals_at(
                &crate::persist::roaming_app_dir(),
                target_id,
                host_name.as_deref(),
                proposals,
            );
        }
        count
    }

    pub async fn sync_context_mirror_for_node(
        &self,
        node_id: String,
        force: bool,
    ) -> Result<ContextMirrorSyncStatus, String> {
        self.sync_context_mirror_inner(node_id, force, false).await
    }

    async fn sync_context_mirror_on_connect(
        &self,
        node_id: String,
    ) -> Result<ContextMirrorSyncStatus, String> {
        self.sync_context_mirror_inner(node_id, false, true).await
    }

    async fn sync_context_mirror_inner(
        &self,
        node_id: String,
        force: bool,
        drain_on_noop: bool,
    ) -> Result<ContextMirrorSyncStatus, String> {
        let target_id = validate_node_id(&node_id)?;
        let _ = self.get_record(&target_id)?;

        let peer_supports_memory_sync = self.node_supports_memory_sync(&target_id);
        let payload = tokio::task::spawn_blocking(move || {
            export_argos_context_mirror_for_peer(peer_supports_memory_sync)
        })
        .await
        .map_err(|e| format!("Failed exporting Argos context mirror: {e}"))??;

        let already_synced_checksum = if !force {
            let guard = self.lock_state();
            guard
                .last_pushed_mirror_checksum
                .get(&target_id)
                .is_some_and(|prev| prev == &payload.checksum)
        } else {
            false
        };

        if already_synced_checksum {
            let drained_count = if drain_on_noop {
                self.drain_proposals_into_inbox(&target_id).await
            } else {
                0
            };
            let status = ContextMirrorSyncStatus {
                node_id: target_id.clone(),
                synced: true,
                checksum: Some(payload.checksum),
                synced_at_unix_ms: i64::try_from(now_unix_ms()).ok(),
                source_host_name: Some(payload.source_host_name),
                source_os: Some(payload.source_os),
                workstream_count: payload.active_workstreams.len(),
                repo_count: payload.repo_states.len(),
                project_memory_count: payload.project_memory_digest.len(),
                pending_remote_proposals_count: 0,
                synced_agent_count: payload.agent_snapshots.len(),
                skipped_no_op: true,
                drained_proposals_count: drained_count,
            };
            if drained_count > 0 {
                crate::host_events::emit_gui_event("remote:context-mirror-updated", &status);
            }
            return Ok(status);
        }

        let push_res = self
            .call_node_rpc(
                target_id.clone(),
                "context_mirror.push".to_string(),
                Some(json!({ "payload": payload })),
            )
            .await?;

        {
            let mut guard = self.lock_state();
            guard
                .last_pushed_mirror_checksum
                .insert(target_id.clone(), payload.checksum.clone());
        }

        let mut status: ContextMirrorSyncStatus = serde_json::from_value(push_res)
            .map_err(|e| format!("Failed parsing context_mirror.push response: {e}"))?;

        let drained_count = self.drain_proposals_into_inbox(&target_id).await;
        status.node_id = target_id.clone();
        status.drained_proposals_count = drained_count;
        if drained_count > 0 {
            status.pending_remote_proposals_count =
                status.pending_remote_proposals_count.saturating_sub(drained_count);
        }
        if !status.skipped_no_op || drained_count > 0 {
            crate::host_events::emit_gui_event("remote:context-mirror-updated", &status);
        }
        Ok(status)
    }

    pub async fn repo_freshness(
        &self,
        node_id: String,
        workspace_id: String,
    ) -> Result<RemoteRepoFreshness, String> {
        let target_id = validate_node_id(&node_id)?;
        let ws_id = workspace_id.trim().to_string();
        if ws_id.is_empty() {
            return Err("workspace_id is required.".to_string());
        }

        let list_val = self
            .call_node_rpc(target_id.clone(), "workspace.list".to_string(), Some(json!({})))
            .await?;
        let changes_val = self
            .call_node_rpc(
                target_id.clone(),
                "workspace.changes".to_string(),
                Some(json!({ "workspaceId": ws_id })),
            )
            .await?;
        let branches_val = self
            .call_node_rpc(
                target_id.clone(),
                "workspace.branches".to_string(),
                Some(json!({ "workspaceId": ws_id })),
            )
            .await?;

        let ws_entry = list_val
            .get("workspaces")
            .and_then(Value::as_array)
            .or_else(|| list_val.as_array())
            .and_then(|arr| {
                arr.iter()
                    .find(|item| item.get("id").and_then(Value::as_str) == Some(ws_id.as_str()))
            });
        let workspace_name = ws_entry
            .and_then(|w| opt_json_str(w, "name"))
            .unwrap_or_else(|| ws_id.clone());
        let remote_git_remote = ws_entry.and_then(|w| {
            opt_json_str(w, "gitRemoteUrl").or_else(|| opt_json_str(w, "gitRemote"))
        });

        let remote_branch = opt_json_str(&changes_val, "branch")
            .or_else(|| opt_json_str(&branches_val, "current"))
            .or_else(|| ws_entry.and_then(|w| opt_json_str(w, "gitBranch")))
            .unwrap_or_default();
        let remote_head_sha = opt_json_str(&changes_val, "headSha").unwrap_or_default();
        let remote_dirty_count = changes_val
            .get("files")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        let upstream = changes_val.get("upstream");
        let remote_ahead = upstream
            .and_then(|u| u.get("ahead"))
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0);
        let remote_behind = upstream
            .and_then(|u| u.get("behind"))
            .and_then(Value::as_u64)
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(0);

        let local_repos = tokio::task::spawn_blocking(collect_local_repo_states)
            .await
            .map_err(|e| format!("Failed collecting local repo states: {e}"))?;

        Ok(compute_remote_repo_freshness(
            &target_id,
            &ws_id,
            &workspace_name,
            remote_git_remote.as_deref(),
            &remote_branch,
            &remote_head_sha,
            remote_dirty_count,
            remote_ahead,
            remote_behind,
            &local_repos,
        ))
    }

    pub async fn fast_forward_workspace(
        &self,
        node_id: String,
        workspace_id: String,
    ) -> Result<Value, String> {
        let target_id = validate_node_id(&node_id)?;
        let ws_id = workspace_id.trim().to_string();
        if ws_id.is_empty() {
            return Err("workspace_id is required.".to_string());
        }

        let changes_val = self
            .call_node_rpc(
                target_id.clone(),
                "workspace.changes".to_string(),
                Some(json!({ "workspaceId": ws_id })),
            )
            .await?;
        let dirty_files = changes_val
            .get("files")
            .and_then(Value::as_array)
            .map(|a| a.len())
            .unwrap_or(0);
        if dirty_files > 0 {
            return Err(format!(
                "Cannot fast-forward remote workspace '{ws_id}': working tree has {dirty_files} uncommitted change(s)."
            ));
        }

        let fetch_val = self
            .call_node_rpc(
                target_id.clone(),
                "workspace.git_fetch".to_string(),
                Some(json!({ "workspaceId": ws_id })),
            )
            .await?;
        if fetch_val.get("dirty").and_then(Value::as_bool) == Some(true) {
            return Err(format!(
                "Cannot fast-forward remote workspace '{ws_id}': working tree has uncommitted changes."
            ));
        }
        let ahead = fetch_val
            .get("ahead")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let behind = fetch_val
            .get("behind")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        if ahead > 0 && behind > 0 {
            return Err(format!(
                "Cannot fast-forward remote workspace '{ws_id}': branch has diverged ({ahead} ahead, {behind} behind)."
            ));
        }

        self.call_node_rpc(
            target_id,
            "workspace.git_pull".to_string(),
            Some(json!({ "workspaceId": ws_id })),
        )
        .await
    }
}

struct BootstrapOutcome {
    session_device_id: Option<String>,
    latency_ms: u64,
    host_name: Option<String>,
    app_version: Option<String>,
    protocol: Option<String>,
    host_profile: Option<crate::remote::host_profile::HostProfile>,
    workspaces: Vec<Value>,
    agents: Vec<Value>,
    live_runs: Vec<Value>,
    pending_approval_count: usize,
    supports_context_mirror: bool,
    supports_memory_sync: bool,
}

fn parse_supports_context_mirror(result: &Value) -> bool {
    result
        .get("capabilities")
        .and_then(Value::as_array)
        .is_some_and(|caps| caps.iter().any(|c| c.as_str() == Some("contextMirror")))
}

fn parse_supports_memory_sync(result: &Value) -> bool {
    result
        .get("supportsMemorySync")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || result
            .get("capabilities")
            .and_then(Value::as_array)
            .is_some_and(|caps| caps.iter().any(|c| c.as_str() == Some("memorySync")))
}

fn parse_host_profile(result: &Value) -> Option<crate::remote::host_profile::HostProfile> {
    result
        .get("hostProfile")
        .filter(|v| !v.is_null())
        .and_then(|v| serde_json::from_value(v.clone()).ok())
}

fn is_transport_disconnect_error(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("websocket")
        || lower.contains("disconnected")
        || lower.contains("reconnecting")
        || lower.contains("timed out")
        || lower.contains("connection closed")
}

#[cfg(test)]
fn to_node_info(record: &RemoteNodeRecord, runtime: Option<&RuntimeNodeState>) -> RemoteNodeInfo {
    to_node_info_with_outbox(record, runtime, 0)
}

fn to_node_info_with_outbox(
    record: &RemoteNodeRecord,
    runtime: Option<&RuntimeNodeState>,
    pending_outbox_count: usize,
) -> RemoteNodeInfo {
    let status = runtime
        .map(|r| r.status.clone())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "disconnected".to_string());
    let latency_ms = runtime.and_then(|r| r.latency_ms);
    let last_error = if status == "error" {
        runtime
            .and_then(|r| r.last_error.clone())
            .or_else(|| record.last_error.clone())
    } else if status == "reconnecting" {
        runtime.and_then(|r| r.last_error.clone())
    } else {
        None
    };

    RemoteNodeInfo {
        id: record.id.clone(),
        name: record.name.clone(),
        base_url: record.base_url.clone(),
        device_id: record.device_id.clone(),
        host_name: record.host_name.clone(),
        protocol: record.protocol.clone(),
        app_version: record.app_version.clone(),
        status,
        latency_ms,
        last_connected_at_unix_ms: record.last_connected_at_unix_ms,
        last_error,
        has_token: !record.device_token.trim().is_empty(),
        auto_connect: record.auto_connect,
        workspace_count: runtime.and_then(|r| r.workspace_count),
        agent_count: runtime.and_then(|r| r.agent_count),
        live_run_count: runtime.and_then(|r| r.live_run_count),
        pending_approval_count: runtime.and_then(|r| r.pending_approval_count),
        last_synced_at_unix_ms: record.last_synced_at_unix_ms,
        estop_active: runtime.is_some_and(|r| r.estop_active),
        estop_pending: record.estop_pending,
        host_profile: record.host_profile.clone(),
        pending_outbox_count,
        allow_automations: record.allow_automations,
        supports_memory_sync: runtime.is_some_and(|r| r.supports_memory_sync),
    }
}

fn spawn_background<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(fut);
    } else if crate::get_app_handle().is_some() {
        tauri::async_runtime::spawn(fut);
    }
}

async fn sleep_until_opt(deadline: Option<tokio::time::Instant>) {
    if let Some(target) = deadline {
        tokio::time::sleep_until(target).await;
    } else {
        std::future::pending::<()>().await;
    }
}

fn is_refresh_push_event(event_name: &str) -> bool {
    matches!(
        event_name,
        "thread.summary_updated"
            | "thread.approval_required"
            | "thread.finished"
            | "campaign.updated"
            | "approval.requested"
            | "approval.resolved"
            | "context.updated"
    )
}

fn drain_rpc_queue_with_error(
    rpc_rx: &mut mpsc::UnboundedReceiver<PendingRpcCommand>,
    error_msg: &str,
) {
    while let Ok(cmd) = rpc_rx.try_recv() {
        let _ = cmd.reply_tx.send(Err(error_msg.to_string()));
    }
}

async fn run_persistent_session(
    store: RemoteNodeStore,
    node_id: String,
    session_token: u64,
    mut shutdown_rx: watch::Receiver<bool>,
    mut rpc_rx: mpsc::UnboundedReceiver<PendingRpcCommand>,
) {
    let mut attempt: u32 = 0;
    let mut needs_bootstrap_on_connect = false;
    let mut replay_cursor = EventReplayCursor::new();

    loop {
        if *shutdown_rx.borrow() || !store.is_session_active(&node_id, session_token) {
            break;
        }
        let Ok(record) = store.get_record(&node_id) else {
            break;
        };
        if record.device_token.trim().is_empty() {
            store.mark_error_for_session(
                &node_id,
                session_token,
                "Remote node has no stored device token.",
            );
            break;
        }

        if attempt > 0 {
            drain_rpc_queue_with_error(&mut rpc_rx, "Remote node is currently reconnecting.");
            let Ok(client) = build_http_client() else {
                store.mark_error_for_session(
                    &node_id,
                    session_token,
                    "Failed creating HTTP client for remote node reconnect.",
                );
                break;
            };
            match probe_session_checked(&client, &record.base_url, &record.device_token).await {
                Ok(_) => {}
                Err(SessionProbeError::Unauthorized(msg)) => {
                    store.mark_error_for_session(&node_id, session_token, &msg);
                    break;
                }
                Err(SessionProbeError::Other(msg)) => {
                    store.mark_reconnecting_for_session(&node_id, session_token, Some(msg));
                    let delay = reconnect_backoff_duration(attempt);
                    attempt = attempt.saturating_add(1);
                    if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                        break;
                    }
                    continue;
                }
            }
        }

        let ws_request = match build_ws_request(&record.base_url, &record.device_token) {
            Ok(req) => req,
            Err(err) => {
                store.mark_error_for_session(&node_id, session_token, &err);
                break;
            }
        };

        let connect_outcome = tokio::select! {
            changed = shutdown_rx.changed() => {
                let _ = changed;
                break;
            }
            res = tokio::time::timeout(WS_CONNECT_TIMEOUT, tokio_tungstenite::connect_async(ws_request)) => res,
        };

        let ws_stream = match connect_outcome {
            Ok(Ok((stream, _))) => stream,
            Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp)))
                if resp.status()
                    == tokio_tungstenite::tungstenite::http::StatusCode::UNAUTHORIZED =>
            {
                store.mark_error_for_session(
                    &node_id,
                    session_token,
                    "Remote node rejected device token (401 Unauthorized).",
                );
                break;
            }
            Ok(Err(err)) => {
                needs_bootstrap_on_connect = true;
                store.mark_reconnecting_for_session(
                    &node_id,
                    session_token,
                    Some(format!("Remote WebSocket connection error: {err}")),
                );
                let delay = reconnect_backoff_duration(attempt);
                attempt = attempt.saturating_add(1);
                if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                    break;
                }
                continue;
            }
            Err(_) => {
                needs_bootstrap_on_connect = true;
                store.mark_reconnecting_for_session(
                    &node_id,
                    session_token,
                    Some("Timed out connecting to remote node WebSocket.".to_string()),
                );
                let delay = reconnect_backoff_duration(attempt);
                attempt = attempt.saturating_add(1);
                if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                    break;
                }
                continue;
            }
        };

        let connected_at = Instant::now();
        let (mut ws_tx, mut ws_rx) = ws_stream.split();

        if let Some((estop_reason, estop_by)) = store.pending_estop_params(&node_id) {
            let estop_id = "estop-sync-1";
            let estop_req = json!({
                "type": "req", "id": estop_id, "method": "system.estop.activate",
                "params": { "reason": estop_reason, "activatedBy": estop_by.unwrap_or_else(|| "desktop".to_string()) }
            })
            .to_string();
            if ws_tx.send(Message::Text(estop_req)).await.is_err() {
                needs_bootstrap_on_connect = true;
                let delay = reconnect_backoff_duration(attempt);
                attempt = attempt.saturating_add(1);
                store.mark_reconnecting_for_session(&node_id, session_token, None);
                if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                    break;
                }
                continue;
            }
            let estop_ack = tokio::time::timeout(WS_RPC_TIMEOUT, async {
                while let Some(frame) = ws_rx.next().await {
                    match frame {
                        Ok(Message::Text(txt)) => {
                            if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                                if val.get("type").and_then(Value::as_str) == Some("res")
                                    && val.get("id").and_then(Value::as_str) == Some(estop_id)
                                {
                                    return val.get("ok").and_then(Value::as_bool).unwrap_or(false);
                                }
                            }
                        }
                        Ok(Message::Ping(p)) => {
                            let _ = ws_tx.send(Message::Pong(p)).await;
                        }
                        Ok(Message::Close(_)) | Err(_) => return false,
                        _ => {}
                    }
                }
                false
            })
            .await
            .unwrap_or(false);
            if estop_ack {
                store.clear_pending_estop(&node_id, true);
                store.emit_nodes_changed();
            } else {
                needs_bootstrap_on_connect = true;
                let delay = reconnect_backoff_duration(attempt);
                attempt = attempt.saturating_add(1);
                store.mark_reconnecting_for_session(&node_id, session_token, None);
                if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                    break;
                }
                continue;
            }
        }

        let mut hb_interval = tokio::time::interval(WS_KEEPALIVE_INTERVAL);
        hb_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        hb_interval.tick().await;
        let mut liveness = ClientLiveness::new(Instant::now());

        let mut memory_sync_interval = tokio::time::interval(MEMORY_SYNC_PERIODIC_INTERVAL);
        memory_sync_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        memory_sync_interval.tick().await;

        let mut hb_seq: u64 = 0;
        let mut boot_seq: u64 = 0;
        let mut rpc_seq: u64 = 0;
        let mut pending_pings: HashMap<String, Instant> = HashMap::new();
        let mut pending_rpcs: HashMap<String, oneshot::Sender<Result<Value, String>>> =
            HashMap::new();
        let mut bootstrap_in_flight: Option<String> = None;
        let mut replay_in_flight_id: Option<String> = None;
        let mut last_bootstrap_sent_at: Option<Instant> = None;
        let mut pending_refresh_at: Option<tokio::time::Instant> = None;
        let mut refresh_queued_after_bootstrap = false;

        if needs_bootstrap_on_connect {
            hb_seq = hb_seq.saturating_add(1);
            let ping_id = format!("hb-{hb_seq}");
            let ping_req = json!({ "type": "req", "id": ping_id, "method": "system.ping", "params": {} }).to_string();
            pending_pings.insert(ping_id, Instant::now());
            liveness.record_ping_sent(Instant::now());
            if ws_tx.send(Message::Text(ping_req)).await.is_err() {
                needs_bootstrap_on_connect = true;
                let delay = reconnect_backoff_duration(attempt);
                attempt = attempt.saturating_add(1);
                store.mark_reconnecting_for_session(&node_id, session_token, None);
                if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                    break;
                }
                continue;
            }

            boot_seq = boot_seq.saturating_add(1);
            let sync_req = if replay_cursor.last_seq > 0 {
                let replay_id = format!("replay-sync-{boot_seq}");
                let req = replay_cursor.build_replay_request(&replay_id);
                replay_in_flight_id = Some(replay_id);
                req
            } else {
                let boot_id = format!("boot-sync-{boot_seq}");
                bootstrap_in_flight = Some(boot_id.clone());
                last_bootstrap_sent_at = Some(Instant::now());
                json!({ "type": "req", "id": boot_id, "method": "system.bootstrap", "params": {} }).to_string()
            };
            if ws_tx.send(Message::Text(sync_req)).await.is_err() {
                needs_bootstrap_on_connect = true;
                let delay = reconnect_backoff_duration(attempt);
                attempt = attempt.saturating_add(1);
                store.mark_reconnecting_for_session(&node_id, session_token, None);
                if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
                    break;
                }
                continue;
            }
        }

        if !needs_bootstrap_on_connect && store.outbox_count(&node_id) > 0 {
            let store_c = store.clone();
            let node_id_c = node_id.clone();
            spawn_background(async move {
                let _ = store_c.flush_node_outbox(&node_id_c).await;
            });
        }

        let mut disconnect_exit = false;
        loop {
            if *shutdown_rx.borrow() || !store.is_session_active(&node_id, session_token) {
                let _ = ws_tx.close().await;
                disconnect_exit = true;
                break;
            }

            tokio::select! {
                changed = shutdown_rx.changed() => {
                    let _ = changed;
                    let _ = ws_tx.close().await;
                    disconnect_exit = true;
                    break;
                }
                cmd_opt = rpc_rx.recv() => {
                    let Some(cmd) = cmd_opt else {
                        disconnect_exit = true;
                        break;
                    };
                    rpc_seq = rpc_seq.saturating_add(1);
                    let id = format!("rpc-{rpc_seq}");
                    let req_frame = json!({
                        "type": "req",
                        "id": id,
                        "method": cmd.method,
                        "params": cmd.params,
                    })
                    .to_string();
                    if let Err(err) = ws_tx.send(Message::Text(req_frame)).await {
                        let msg = redact_secret(
                            &format!("Failed sending {} over WebSocket: {err}", cmd.method),
                            &record.device_token,
                        );
                        let _ = cmd.reply_tx.send(Err(msg));
                        break;
                    }
                    pending_rpcs.retain(|_, tx| !tx.is_closed());
                    pending_rpcs.insert(id, cmd.reply_tx);
                }
                _ = hb_interval.tick() => {
                    if liveness.is_timed_out(Instant::now()) {
                        break;
                    }
                    hb_seq = hb_seq.saturating_add(1);
                    let ping_id = format!("hb-{hb_seq}");
                    let ping_req = json!({ "type": "req", "id": ping_id, "method": "system.ping", "params": {} }).to_string();
                    pending_pings.insert(ping_id, Instant::now());
                    liveness.record_ping_sent(Instant::now());
                    if ws_tx.send(Message::Text(ping_req)).await.is_err() {
                        break;
                    }
                }
                _ = memory_sync_interval.tick() => {
                    if super::sync_controls::is_background_memory_sync_enabled() && store.node_supports_memory_sync(&node_id) {
                        let store_mem = store.clone();
                        let node_id_mem = node_id.clone();
                        spawn_background(async move {
                            let _ = store_mem.sync_memory_bidirectional_for_node(&node_id_mem).await;
                        });
                    }
                }
                _ = sleep_until_opt(pending_refresh_at) => {
                    pending_refresh_at = None;
                    if bootstrap_in_flight.is_none() {
                        refresh_queued_after_bootstrap = false;
                        boot_seq = boot_seq.saturating_add(1);
                        let boot_id = format!("boot-sync-{boot_seq}");
                        let boot_req = json!({ "type": "req", "id": boot_id, "method": "system.bootstrap", "params": {} }).to_string();
                        bootstrap_in_flight = Some(boot_id);
                        last_bootstrap_sent_at = Some(Instant::now());
                        if ws_tx.send(Message::Text(boot_req)).await.is_err() {
                            break;
                        }
                    } else {
                        refresh_queued_after_bootstrap = true;
                    }
                }
                frame_opt = ws_rx.next() => {
                    let Some(frame_res) = frame_opt else {
                        break;
                    };
                    let Ok(frame) = frame_res else {
                        break;
                    };
                    match frame {
                        Message::Text(txt) => {
                            liveness.record_heard(Instant::now());
                            let Ok(val) = serde_json::from_str::<Value>(&txt) else {
                                continue;
                            };
                            match val.get("type").and_then(Value::as_str) {
                                Some("ping") => {
                                    let ts = val.get("ts").cloned().unwrap_or_else(|| json!(now_unix_ms()));
                                    let pong = json!({ "type": "pong", "ts": ts }).to_string();
                                    if ws_tx.send(Message::Text(pong)).await.is_err() {
                                        break;
                                    }
                                }
                                Some("res") => {
                                    let id = val.get("id").and_then(Value::as_str).unwrap_or("");
                                    let ok = val.get("ok").and_then(Value::as_bool) == Some(true);
                                    if let Some(started) = pending_pings.remove(id) {
                                        if ok {
                                            let latency_ms = started.elapsed().as_millis() as u64;
                                            let became_connected = store.update_session_latency(
                                                &node_id,
                                                session_token,
                                                latency_ms,
                                            );
                                            if became_connected && store.outbox_count(&node_id) > 0 {
                                                let store_c = store.clone();
                                                let node_id_c = node_id.clone();
                                                spawn_background(async move {
                                                    let _ = store_c.flush_node_outbox(&node_id_c).await;
                                                });
                                            }
                                        }
                                    } else if replay_in_flight_id.as_deref() == Some(id) {
                                        replay_in_flight_id = None;
                                        replay_cursor.mark_replay_finished();
                                        let resync = !ok || val.get("result").and_then(|r| r.get("resyncRequired")).and_then(Value::as_bool) == Some(true);
                                        if !resync {
                                            if let Some(result) = val.get("result") {
                                                for (event, seq, ts, payload) in replay_cursor.extract_replay_batch(result) {
                                                    let envelope = RemoteNodeEventEnvelope { node_id: node_id.clone(), event, seq, ts, payload };
                                                    crate::host_events::emit_gui_event("remote:node-event", &envelope);
                                                }
                                            }
                                        } else if bootstrap_in_flight.is_none() {
                                            boot_seq = boot_seq.saturating_add(1);
                                            let boot_id = format!("boot-sync-{boot_seq}");
                                            let boot_req = json!({ "type": "req", "id": boot_id, "method": "system.bootstrap", "params": {} }).to_string();
                                            bootstrap_in_flight = Some(boot_id);
                                            last_bootstrap_sent_at = Some(Instant::now());
                                            if ws_tx.send(Message::Text(boot_req)).await.is_err() { break; }
                                        }
                                    } else if bootstrap_in_flight.as_deref() == Some(id) {
                                        bootstrap_in_flight = None;
                                        if ok {
                                            if let Some(result) = val.get("result") {
                                                let arr_len = |k: &str| result.get(k).and_then(Value::as_array).map(|a| a.len()).unwrap_or(0);
                                                let workspace_count = arr_len("workspaces");
                                                let agent_count = arr_len("agents");
                                                let live_run_count = arr_len("liveRuns");
                                                let pending_approval_count = arr_len("pendingApprovals");
                                                let supports_context_mirror = parse_supports_context_mirror(result);
                                                let supports_memory_sync = parse_supports_memory_sync(result);
                                                let became_connected = store.apply_session_bootstrap(
                                                    &node_id,
                                                    session_token,
                                                    opt_json_str(result, "hostName"),
                                                    opt_json_str(result, "appVersion"),
                                                    opt_json_str(result, "protocol"),
                                                    parse_host_profile(result),
                                                    workspace_count,
                                                    agent_count,
                                                    live_run_count,
                                                    pending_approval_count,
                                                    supports_context_mirror,
                                                    supports_memory_sync,
                                                );
                                                if became_connected && store.outbox_count(&node_id) > 0 {
                                                    let (s, id) = (store.clone(), node_id.clone());
                                                    spawn_background(async move { let _ = s.flush_node_outbox(&id).await; });
                                                }
                                                if became_connected && supports_context_mirror {
                                                    let (s, id) = (store.clone(), node_id.clone());
                                                    spawn_background(async move { let _ = s.sync_context_mirror_on_connect(id).await; });
                                                }
                                                if became_connected && supports_memory_sync {
                                                    let (s, id) = (store.clone(), node_id.clone());
                                                    spawn_background(async move { let _ = s.sync_memory_bidirectional_for_node(&id).await; });
                                                }
                                            }
                                        }
                                        if refresh_queued_after_bootstrap && pending_refresh_at.is_none() {
                                            refresh_queued_after_bootstrap = false;
                                            let target = last_bootstrap_sent_at
                                                .map(|t| tokio::time::Instant::from_std(t + EVENT_REFRESH_DEBOUNCE))
                                                .unwrap_or_else(tokio::time::Instant::now);
                                            pending_refresh_at = Some(target);
                                        }
                                    } else if let Some(reply_tx) = pending_rpcs.remove(id) {
                                        let outcome = if ok {
                                            Ok(val.get("result").cloned().unwrap_or(Value::Null))
                                        } else {
                                            Err(redact_secret(
                                                &extract_ws_rpc_error(&val, "Remote RPC failed"),
                                                &record.device_token,
                                            ))
                                        };
                                        let _ = reply_tx.send(outcome);
                                    }
                                }
                                Some("event") => {
                                    let event_name = val.get("event").and_then(Value::as_str).unwrap_or("");
                                    let ev_seq = val.get("seq").and_then(Value::as_u64);
                                    if let Some(s) = ev_seq { replay_cursor.record_event_seq(s); }
                                    let envelope = RemoteNodeEventEnvelope {
                                        node_id: node_id.clone(),
                                        event: event_name.to_string(),
                                        seq: ev_seq,
                                        ts: val.get("ts").and_then(Value::as_u64),
                                        payload: val.get("payload").cloned().unwrap_or(Value::Null),
                                    };
                                    crate::host_events::emit_gui_event("remote:node-event", &envelope);
                                    if EventReplayCursor::needs_resync_from_event(event_name) && bootstrap_in_flight.is_none() {
                                        boot_seq = boot_seq.saturating_add(1);
                                        let boot_id = format!("boot-sync-{boot_seq}");
                                        let boot_req = json!({ "type": "req", "id": boot_id, "method": "system.bootstrap", "params": {} }).to_string();
                                        bootstrap_in_flight = Some(boot_id);
                                        last_bootstrap_sent_at = Some(Instant::now());
                                        if ws_tx.send(Message::Text(boot_req)).await.is_err() { break; }
                                    }
                                    if event_name == "estop_changed" {
                                        if let Some(active) = envelope.payload.get("active").and_then(Value::as_bool) {
                                            store.mark_estop_state(&node_id, active);
                                            store.emit_nodes_changed();
                                        }
                                    }
                                    if is_refresh_push_event(event_name) {
                                        let cooldown_elapsed = last_bootstrap_sent_at
                                            .is_none_or(|t| t.elapsed() >= EVENT_REFRESH_DEBOUNCE);
                                        if bootstrap_in_flight.is_none() && cooldown_elapsed {
                                            boot_seq = boot_seq.saturating_add(1);
                                            let boot_id = format!("boot-sync-{boot_seq}");
                                            let boot_req = json!({ "type": "req", "id": boot_id, "method": "system.bootstrap", "params": {} }).to_string();
                                            bootstrap_in_flight = Some(boot_id);
                                            last_bootstrap_sent_at = Some(Instant::now());
                                            pending_refresh_at = None;
                                            if ws_tx.send(Message::Text(boot_req)).await.is_err() {
                                                break;
                                            }
                                        } else if pending_refresh_at.is_none() {
                                            let target = last_bootstrap_sent_at
                                                .map(|t| tokio::time::Instant::from_std(t + EVENT_REFRESH_DEBOUNCE))
                                                .unwrap_or_else(|| tokio::time::Instant::now() + EVENT_REFRESH_DEBOUNCE);
                                            pending_refresh_at = Some(target);
                                        }
                                    }
                                }
                                _ => {}
                            }
                        }
                        Message::Ping(payload) => {
                            liveness.record_heard(Instant::now());
                            if ws_tx.send(Message::Pong(payload)).await.is_err() {
                                break;
                            }
                        }
                        Message::Binary(_) | Message::Pong(_) => {
                            liveness.record_heard(Instant::now());
                        }
                        Message::Close(_) => {
                            break;
                        }
                        _ => {}
                    }
                }
            }
        }

        for (_, reply_tx) in pending_rpcs.drain() {
            let _ = reply_tx.send(Err(
                "Remote node WebSocket disconnected before RPC completed.".to_string(),
            ));
        }

        if disconnect_exit || *shutdown_rx.borrow() || !store.is_session_active(&node_id, session_token) {
            break;
        }
        if ws_transport::should_reset_backoff(connected_at) {
            attempt = 0;
        }
        needs_bootstrap_on_connect = true;
        let delay = reconnect_backoff_duration(attempt);
        attempt = attempt.saturating_add(1);
        store.mark_reconnecting_for_session(&node_id, session_token, None);
        if wait_backoff_or_shutdown(&mut shutdown_rx, &mut rpc_rx, delay).await {
            break;
        }
    }

    drain_rpc_queue_with_error(
        &mut rpc_rx,
        "Remote node WebSocket disconnected before RPC completed.",
    );
}

async fn wait_backoff_or_shutdown(
    shutdown_rx: &mut watch::Receiver<bool>,
    rpc_rx: &mut mpsc::UnboundedReceiver<PendingRpcCommand>,
    delay: Duration,
) -> bool {
    drain_rpc_queue_with_error(rpc_rx, "Remote node is currently reconnecting.");
    if *shutdown_rx.borrow() {
        return true;
    }
    let deadline = tokio::time::Instant::now() + delay;
    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => return changed.is_err() || *shutdown_rx.borrow(),
            cmd_opt = rpc_rx.recv() => {
                match cmd_opt {
                    Some(cmd) => {
                        let _ = cmd.reply_tx.send(Err(
                            "Remote node is currently reconnecting.".to_string(),
                        ));
                    }
                    None => return true,
                }
            }
            _ = tokio::time::sleep_until(deadline) => return false,
        }
    }
}

trait IntoSyncSnapshot {
    fn into_sync_snapshot(
        self,
    ) -> Result<crate::remote::config_sync::PortableConfigSnapshot, String>;
}

impl IntoSyncSnapshot for crate::remote::config_sync::PortableConfigSnapshot {
    fn into_sync_snapshot(
        self,
    ) -> Result<crate::remote::config_sync::PortableConfigSnapshot, String> {
        Ok(self)
    }
}

impl IntoSyncSnapshot for Result<crate::remote::config_sync::PortableConfigSnapshot, String> {
    fn into_sync_snapshot(
        self,
    ) -> Result<crate::remote::config_sync::PortableConfigSnapshot, String> {
        self
    }
}

trait IntoSyncApply {
    fn into_sync_apply(self) -> Result<crate::remote::config_sync::ConfigSyncApplyResult, String>;
}

impl IntoSyncApply for crate::remote::config_sync::ConfigSyncApplyResult {
    fn into_sync_apply(self) -> Result<crate::remote::config_sync::ConfigSyncApplyResult, String> {
        Ok(self)
    }
}

impl IntoSyncApply for Result<crate::remote::config_sync::ConfigSyncApplyResult, String> {
    fn into_sync_apply(self) -> Result<crate::remote::config_sync::ConfigSyncApplyResult, String> {
        self
    }
}

fn parse_config_sync_counts(
    val: &Value,
) -> Result<crate::remote::config_sync::ConfigSyncCounts, String> {
    let counts_val = val
        .get("counts")
        .ok_or_else(|| "config.apply result missing counts payload.".to_string())?;
    serde_json::from_value(counts_val.clone())
        .map_err(|e| format!("Invalid config sync counts payload: {e}"))
}

fn extract_usize(val: &Value, key: &str) -> usize {
    val.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .unwrap_or(0)
}

fn extract_string_vec(val: &Value, key: &str) -> Vec<String> {
    val.get(key)
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default()
}

async fn call_remote_ws_rpc(
    record: &RemoteNodeRecord,
    method: &str,
    params: Value,
) -> Result<Value, String> {
    call_remote_ws_rpc_with_timeout(record, method, params, WS_RPC_TIMEOUT).await
}

async fn call_remote_ws_rpc_with_timeout(
    record: &RemoteNodeRecord,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<Value, String> {
    let ws_request = build_ws_request(&record.base_url, &record.device_token)
        .map_err(|e| redact_secret(&e, &record.device_token))?;
    let (ws_stream, _) = tokio::time::timeout(
        WS_CONNECT_TIMEOUT,
        tokio_tungstenite::connect_async(ws_request),
    )
    .await
    .map_err(|_| "Timed out connecting to remote node WebSocket.".to_string())?
    .map_err(|e| {
        redact_secret(
            &format!("Failed connecting to remote node WebSocket: {e}"),
            &record.device_token,
        )
    })?;

    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let req_id = format!("rpc-{}", Uuid::new_v4());
    let req_frame = json!({
        "type": "req",
        "id": req_id,
        "method": method,
        "params": params,
    })
    .to_string();

    if let Err(e) = ws_tx.send(Message::Text(req_frame)).await {
        let _ = ws_tx.close().await;
        return Err(redact_secret(
            &format!("Failed sending {method} over WebSocket: {e}"),
            &record.device_token,
        ));
    }

    let res = wait_ws_rpc_response_with_timeout(&mut ws_tx, &mut ws_rx, &req_id, timeout).await;
    let _ = ws_tx.close().await;
    let res = res.map_err(|e| redact_secret(&e, &record.device_token))?;
    if res.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(redact_secret(
            &extract_ws_rpc_error(&res, &format!("{method} failed")),
            &record.device_token,
        ));
    }
    Ok(res.get("result").cloned().unwrap_or(Value::Null))
}

fn validate_node_id(node_id: &str) -> Result<String, String> {
    let trimmed = node_id.trim();
    if trimmed.is_empty() {
        return Err("nodeId is required.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_node_name(name: &str) -> Result<String, String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 128 {
        return Err("name must be between 1 and 128 characters.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn normalize_node_base_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Remote node URL is required.".to_string());
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("Remote node URL must not contain whitespace.".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    let (scheme, rest) = if lower.starts_with("https://") {
        ("https", &trimmed["https://".len()..])
    } else if lower.starts_with("http://") {
        ("http", &trimmed["http://".len()..])
    } else if lower.starts_with("wss://") {
        ("https", &trimmed["wss://".len()..])
    } else if lower.starts_with("ws://") {
        ("http", &trimmed["ws://".len()..])
    } else {
        return Err("Remote node URL must use http://, https://, ws://, or wss://.".to_string());
    };

    if rest.contains('@') {
        return Err("Remote node URL must not contain credentials or '@'.".to_string());
    }
    if rest.contains('?') || rest.contains('#') {
        return Err("Remote node URL must not contain query strings or fragments.".to_string());
    }

    let authority_trimmed = rest.trim_end_matches('/');
    if authority_trimmed.contains('/') {
        return Err("Remote node URL must not include path segments.".to_string());
    }
    if authority_trimmed.is_empty() {
        return Err("Remote node URL must include a host.".to_string());
    }

    let host_part = if authority_trimmed.starts_with('[') {
        let Some(end_bracket) = authority_trimmed.find(']') else {
            return Err("Remote node URL has an unclosed IPv6 host bracket.".to_string());
        };
        let inner = &authority_trimmed[1..end_bracket];
        if inner.is_empty() {
            return Err("Remote node URL must include a non-empty IPv6 host.".to_string());
        }
        let after = &authority_trimmed[end_bracket + 1..];
        if !after.is_empty() {
            let Some(port_str) = after.strip_prefix(':') else {
                return Err("Remote node URL has an invalid authority after host.".to_string());
            };
            validate_port_str(port_str)?;
        }
        &authority_trimmed[..=end_bracket]
    } else if let Some((host, port_str)) = authority_trimmed.split_once(':') {
        if port_str.contains(':') {
            return Err("IPv6 hosts in remote node URL must be wrapped in brackets.".to_string());
        }
        validate_port_str(port_str)?;
        host
    } else {
        authority_trimmed
    };

    if host_part.is_empty() {
        return Err("Remote node URL must include a non-empty host.".to_string());
    }

    Ok(format!("{scheme}://{authority_trimmed}"))
}

fn validate_port_str(port_str: &str) -> Result<u16, String> {
    if port_str.is_empty() || !port_str.chars().all(|c| c.is_ascii_digit()) {
        return Err("Remote node URL port must be numeric.".to_string());
    }
    let port = port_str
        .parse::<u16>()
        .map_err(|_| "Remote node URL port must be between 1 and 65535.".to_string())?;
    if port == 0 {
        return Err("Remote node URL port must be between 1 and 65535.".to_string());
    }
    Ok(port)
}

fn redact_secret(text: &str, secret: &str) -> String {
    let trimmed = secret.trim();
    if trimmed.is_empty() {
        return text.to_string();
    }
    text.replace(trimmed, "[REDACTED]")
}

fn build_ws_request(
    base_url: &str,
    device_token: &str,
) -> Result<tokio_tungstenite::tungstenite::http::Request<()>, String> {
    let normalized = normalize_node_base_url(base_url)?;
    let ws_base = if let Some(rest) = normalized.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = normalized.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        return Err("Unsupported normalized base URL scheme.".to_string());
    };
    let ws_url = format!("{ws_base}/ws");
    let mut req = ws_url
        .into_client_request()
        .map_err(|e| format!("Failed building WebSocket request: {e}"))?;
    let auth_value = HeaderValue::from_str(&format!("Bearer {}", device_token.trim()))
        .map_err(|_| "Remote node device token contains invalid header characters.".to_string())?;
    req.headers_mut().insert(AUTHORIZATION, auth_value);
    Ok(req)
}

pub fn parse_pairing_uri(raw_uri: &str) -> Result<ParsedPairingUri, String> {
    let trimmed = raw_uri.trim();
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("kite-remote://pair") {
        return Err("Pairing URI must start with kite-remote://pair.".to_string());
    }

    let Some((_, query)) = trimmed.split_once('?') else {
        return Err("Pairing URI is missing query parameters.".to_string());
    };

    let mut version: Option<String> = None;
    let mut primary_host: Option<String> = None;
    let mut port: u16 = DEFAULT_PAIRING_PORT;
    let mut raw_hosts_param: Option<String> = None;
    let mut code: Option<String> = None;
    let mut secret: Option<String> = None;
    let mut name: Option<String> = None;

    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = percent_decode(k).trim().to_ascii_lowercase();
        match key.as_str() {
            "v" => version = Some(percent_decode(v).trim().to_string()),
            "host" => {
                let val = percent_decode(v).trim().to_string();
                if !val.is_empty() {
                    primary_host = Some(val);
                }
            }
            "port" => {
                let raw_port = percent_decode(v);
                port = validate_port_str(raw_port.trim())?;
            }
            "hosts" => raw_hosts_param = Some(v.to_string()),
            "code" => {
                let val = percent_decode(v).trim().to_string();
                if !val.is_empty() {
                    code = Some(val);
                }
            }
            "secret" => {
                let val = percent_decode(v).trim().to_string();
                if !val.is_empty() {
                    secret = Some(val);
                }
            }
            "name" => {
                let val = percent_decode(v).trim().to_string();
                if !val.is_empty() {
                    name = Some(val);
                }
            }
            _ => {}
        }
    }

    if let Some(ver) = version.as_deref() {
        if ver != "1" {
            return Err(format!("Unsupported pairing URI version '{ver}'."));
        }
    }

    let code = code.ok_or_else(|| "Pairing URI is missing 'code'.".to_string())?;
    let secret = secret.ok_or_else(|| "Pairing URI is missing 'secret'.".to_string())?;

    let mut candidate_urls = Vec::new();
    let mut seen = HashSet::new();

    if let Some(raw_hosts) = raw_hosts_param {
        for entry_raw in raw_hosts.split(',') {
            let entry = percent_decode(entry_raw).trim().to_string();
            if let Ok(url) = pairing_entry_to_base_url(&entry, port) {
                if seen.insert(url.clone()) {
                    candidate_urls.push(url);
                }
            }
        }
    }

    if let Some(host_entry) = primary_host {
        if let Ok(url) = pairing_entry_to_base_url(&host_entry, port) {
            if seen.insert(url.clone()) {
                candidate_urls.push(url);
            }
        }
    }

    if candidate_urls.is_empty() {
        return Err("Pairing URI did not include any valid host candidate.".to_string());
    }

    let base_url = candidate_urls
        .iter()
        .find(|u| u.starts_with("https://"))
        .cloned()
        .unwrap_or_else(|| candidate_urls[0].clone());

    Ok(ParsedPairingUri {
        base_url,
        candidate_urls,
        code,
        secret,
        name,
    })
}

fn pairing_entry_to_base_url(entry: &str, port: u16) -> Result<String, String> {
    let trimmed = entry.trim();
    if trimmed.is_empty() {
        return Err("Empty host entry.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://")
        || lower.starts_with("https://")
        || lower.starts_with("ws://")
        || lower.starts_with("wss://")
    {
        return normalize_node_base_url(trimmed);
    }
    let host_part = if trimmed.contains(':') && !trimmed.starts_with('[') {
        format!("[{trimmed}]")
    } else {
        trimmed.to_string()
    };
    normalize_node_base_url(&format!("http://{host_part}:{port}"))
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(HTTP_TIMEOUT)
        .build()
        .map_err(|e| format!("Failed creating HTTP client: {e}"))
}

enum SessionProbeError {
    Unauthorized(String),
    Other(String),
}

impl SessionProbeError {
    fn into_message(self) -> String {
        match self {
            Self::Unauthorized(msg) | Self::Other(msg) => msg,
        }
    }
}

async fn probe_session(
    client: &reqwest::Client,
    base_url: &str,
    device_token: &str,
) -> Result<Option<String>, String> {
    probe_session_checked(client, base_url, device_token)
        .await
        .map_err(SessionProbeError::into_message)
}

async fn probe_session_checked(
    client: &reqwest::Client,
    base_url: &str,
    device_token: &str,
) -> Result<Option<String>, SessionProbeError> {
    let url = format!("{base_url}/api/v1/session");
    let resp = client
        .get(&url)
        .bearer_auth(device_token.trim())
        .send()
        .await
        .map_err(|e| {
            SessionProbeError::Other(format!(
                "Failed connecting to remote node session endpoint: {e}"
            ))
        })?;

    let status = resp.status();
    let body = resp.text().await.map_err(|e| {
        SessionProbeError::Other(format!("Failed reading remote session response: {e}"))
    })?;
    if status == StatusCode::UNAUTHORIZED {
        return Err(SessionProbeError::Unauthorized(
            "Remote node rejected device token (401 Unauthorized).".to_string(),
        ));
    }
    if !status.is_success() {
        return Err(SessionProbeError::Other(format_http_error(
            "Session verification failed",
            status,
            &body,
        )));
    }

    let val: Value = serde_json::from_str(&body)
        .map_err(|e| SessionProbeError::Other(format!("Invalid session response JSON: {e}")))?;
    if val.get("ok").and_then(Value::as_bool) != Some(true) {
        return Err(SessionProbeError::Other(
            "Remote session endpoint did not return ok=true.".to_string(),
        ));
    }
    Ok(opt_json_str(&val, "deviceId"))
}

async fn probe_health(client: &reqwest::Client, base_url: &str) -> Result<HealthProbeInfo, String> {
    let url = format!("{base_url}/api/v1/health");
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed connecting to remote node health endpoint: {e}"))?;

    let status = resp.status();
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Failed reading remote health response: {e}"))?;
    if !status.is_success() {
        return Err(format_http_error("Health check failed", status, &body));
    }

    let val: Value =
        serde_json::from_str(&body).map_err(|e| format!("Invalid health response JSON: {e}"))?;
    Ok(HealthProbeInfo {
        host_name: opt_json_str(&val, "hostName"),
        app_version: opt_json_str(&val, "appVersion"),
        protocol: opt_json_str(&val, "protocol"),
    })
}

async fn wait_ws_rpc_response<S, R>(
    ws_tx: &mut S,
    ws_rx: &mut R,
    req_id: &str,
) -> Result<Value, String>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
    R: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    wait_ws_rpc_response_with_timeout(ws_tx, ws_rx, req_id, WS_RPC_TIMEOUT).await
}

async fn wait_ws_rpc_response_with_timeout<S, R>(
    ws_tx: &mut S,
    ws_rx: &mut R,
    req_id: &str,
    timeout: Duration,
) -> Result<Value, String>
where
    S: futures_util::Sink<Message, Error = tokio_tungstenite::tungstenite::Error> + Unpin,
    R: futures_util::Stream<Item = Result<Message, tokio_tungstenite::tungstenite::Error>> + Unpin,
{
    let deadline = tokio::time::Instant::now() + timeout;
    loop {
        let next = tokio::time::timeout_at(deadline, ws_rx.next())
            .await
            .map_err(|_| format!("Timed out waiting for WebSocket RPC '{req_id}'."))?;
        let Some(frame_res) = next else {
            return Err("Remote WebSocket closed before RPC response arrived.".to_string());
        };
        let frame = frame_res.map_err(|e| format!("WebSocket read error: {e}"))?;
        match frame {
            Message::Text(txt) => {
                let Ok(val) = serde_json::from_str::<Value>(&txt) else {
                    continue;
                };
                match val.get("type").and_then(Value::as_str) {
                    Some("res") if val.get("id").and_then(Value::as_str) == Some(req_id) => {
                        return Ok(val);
                    }
                    Some("ping") => {
                        let ts = val
                            .get("ts")
                            .cloned()
                            .unwrap_or_else(|| json!(now_unix_ms()));
                        let _ = ws_tx
                            .send(Message::Text(
                                json!({ "type": "pong", "ts": ts }).to_string(),
                            ))
                            .await;
                    }
                    _ => {}
                }
            }
            Message::Ping(payload) => {
                let _ = ws_tx.send(Message::Pong(payload)).await;
            }
            Message::Close(_) => {
                return Err("Remote WebSocket closed by server.".to_string());
            }
            _ => {}
        }
    }
}

fn extract_ws_rpc_error(res: &Value, fallback: &str) -> String {
    res.get("error")
        .and_then(|e| e.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|msg| format!("{fallback}: {msg}"))
        .unwrap_or_else(|| fallback.to_string())
}

fn format_http_error(prefix: &str, status: StatusCode, body: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(body) {
        if let Some(msg) = opt_json_str(&val, "error") {
            return format!("{prefix} ({}): {msg}", status.as_u16());
        }
    }
    let trimmed = body.trim();
    if trimmed.is_empty() {
        format!("{prefix} (HTTP {})", status.as_u16())
    } else {
        format!("{prefix} ({}): {trimmed}", status.as_u16())
    }
}

fn opt_json_str(val: &Value, key: &str) -> Option<String> {
    val.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn load_nodes_from_disk(path: &Path) -> RemoteNodesFile {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save_nodes_snapshot(path: &Path, nodes: &[RemoteNodeRecord]) -> Result<(), String> {
    let payload = RemoteNodesFile {
        nodes: nodes.to_vec(),
    };
    save_nodes_to_disk(path, &payload)
}

fn write_secure_file(path: &Path, content: &str) -> std::io::Result<()> {
    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .truncate(true)
            .mode(0o600)
            .open(path)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, content)
    }
}

fn save_nodes_to_disk(path: &Path, file_data: &RemoteNodesFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating remote nodes directory: {e}"))?;
    }
    let json = serde_json::to_string_pretty(file_data)
        .map_err(|e| format!("Failed serializing remote nodes: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    write_secure_file(&tmp, &json)
        .map_err(|e| format!("Failed writing temp remote nodes file: {e}"))?;
    if std::fs::rename(&tmp, path).is_err() {
        let _ = std::fs::remove_file(&tmp);
        write_secure_file(path, &json)
            .map_err(|e| format!("Failed writing remote nodes file: {e}"))?;
    }
    Ok(())
}

pub fn start_auto_connect_remote_nodes() {
    if !super::sync_controls::is_auto_connect_remote_nodes_enabled() { return; }
    default_store().start_auto_connect_sessions();
}

pub fn shutdown_remote_node_sessions() {
    if let Some(store) = DEFAULT_STORE.get() {
        store.shutdown_all_sessions();
    }
}

#[tauri::command]
pub async fn remote_node_list() -> Result<Vec<RemoteNodeInfo>, String> {
    Ok(default_store().list_nodes())
}

#[tauri::command]
pub async fn remote_node_add(
    name: String,
    base_url: String,
    device_token: String,
) -> Result<RemoteNodeInfo, String> {
    default_store().add_node(name, base_url, device_token).await
}

#[tauri::command]
pub async fn remote_node_pair(
    name: Option<String>,
    pairing_uri: Option<String>,
    base_url: Option<String>,
    code: Option<String>,
    secret: Option<String>,
) -> Result<RemoteNodeInfo, String> {
    default_store()
        .pair_node(name, pairing_uri, base_url, code, secret)
        .await
}

#[tauri::command]
pub async fn remote_node_connect(node_id: String) -> Result<RemoteNodeBootstrapResult, String> {
    default_store().connect_node(node_id).await
}

#[tauri::command]
pub async fn remote_node_disconnect(node_id: String) -> Result<RemoteNodeInfo, String> {
    default_store().disconnect_node(node_id)
}

#[tauri::command]
pub async fn remote_node_remove(node_id: String) -> Result<Vec<RemoteNodeInfo>, String> {
    default_store().remove_node(node_id)
}

#[tauri::command]
pub async fn remote_node_bootstrap(node_id: String) -> Result<RemoteNodeBootstrapResult, String> {
    default_store().bootstrap_node(node_id).await
}

#[tauri::command]
pub async fn remote_node_set_auto_connect(
    node_id: String,
    auto_connect: bool,
) -> Result<RemoteNodeInfo, String> {
    default_store().set_auto_connect(node_id, auto_connect)
}

#[tauri::command]
pub async fn remote_node_sync_config(
    node_id: String,
    direction: String,
    dry_run: Option<bool>,
) -> Result<RemoteNodeConfigSyncResult, String> {
    default_store()
        .sync_node_config(node_id, direction, dry_run.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn remote_node_rpc(
    node_id: String,
    method: String,
    params: Option<Value>,
) -> Result<Value, String> {
    default_store().call_node_rpc(node_id, method, params).await
}

#[tauri::command]
pub async fn remote_node_git_fetch(
    node_id: String,
    workspace_id: String,
    remote: Option<String>,
    prune: Option<bool>,
) -> Result<Value, String> {
    let mut params = serde_json::Map::new();
    params.insert("workspaceId".to_string(), json!(workspace_id.trim()));
    if let Some(r) = remote.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        params.insert("remote".to_string(), json!(r));
    }
    if let Some(p) = prune {
        params.insert("prune".to_string(), json!(p));
    }
    default_store()
        .call_node_rpc(
            node_id,
            "workspace.git_fetch".to_string(),
            Some(Value::Object(params)),
        )
        .await
}

#[tauri::command]
pub async fn remote_node_git_pull(
    node_id: String,
    workspace_id: String,
    remote: Option<String>,
    branch: Option<String>,
) -> Result<Value, String> {
    let mut params = serde_json::Map::new();
    params.insert("workspaceId".to_string(), json!(workspace_id.trim()));
    if let Some(r) = remote.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        params.insert("remote".to_string(), json!(r));
    }
    if let Some(b) = branch.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        params.insert("branch".to_string(), json!(b));
    }
    default_store()
        .call_node_rpc(
            node_id,
            "workspace.git_pull".to_string(),
            Some(Value::Object(params)),
        )
        .await
}

#[tauri::command]
pub async fn remote_node_update(
    node_id: String,
    action: String,
    workspace_id: Option<String>,
) -> Result<Value, String> {
    let action_norm = action.trim();
    if action_norm != "status" && action_norm != "pull_and_check" {
        return Err("action must be 'status' or 'pull_and_check'.".to_string());
    }
    let mut params = serde_json::Map::new();
    params.insert("action".to_string(), json!(action_norm));
    if let Some(ws) = workspace_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        params.insert("workspaceId".to_string(), json!(ws));
    }
    default_store()
        .call_node_rpc(
            node_id,
            "system.node_update".to_string(),
            Some(Value::Object(params)),
        )
        .await
}

pub async fn remote_node_pair_handoff(node_id: String) -> Result<Value, String> {
    default_store().pair_handoff(node_id).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn remote_node_transfer_thread(
    node_id: String,
    thread_id: String,
    target_workspace_id: Option<String>,
    include_dirty: Option<bool>,
    worktree: Option<bool>,
    port_mode: Option<String>,
    kickoff_prompt: Option<String>,
    title_override: Option<String>,
) -> Result<Value, String> {
    default_store()
        .transfer_thread_to_node(
            node_id,
            thread_id,
            target_workspace_id,
            include_dirty,
            worktree,
            port_mode,
            kickoff_prompt,
            title_override,
        )
        .await
}

#[tauri::command]
pub async fn remote_node_pull_back_thread(
    node_id: String,
    remote_thread_id: String,
    local_workspace_id: Option<String>,
    include_dirty: Option<bool>,
    create_worktree: Option<bool>,
) -> Result<Value, String> {
    default_store()
        .pull_back_thread_from_node(
            node_id,
            remote_thread_id,
            local_workspace_id,
            include_dirty,
            create_worktree,
        )
        .await
}

#[tauri::command]
pub async fn remote_node_clone_workspace(
    node_id: String,
    git_url: String,
    directory_name: Option<String>,
    branch: Option<String>,
) -> Result<Value, String> {
    let trimmed_url = git_url.trim();
    if trimmed_url.is_empty() {
        return Err("gitUrl is required.".to_string());
    }
    let mut params = serde_json::Map::new();
    params.insert("gitUrl".to_string(), json!(trimmed_url));
    if let Some(dir_name) = directory_name
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        params.insert("directoryName".to_string(), json!(dir_name));
    }
    if let Some(br) = branch
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    {
        params.insert("branch".to_string(), json!(br));
    }
    default_store()
        .call_node_rpc_with_timeout(
            node_id,
            "workspace.git_clone".to_string(),
            Some(Value::Object(params)),
            Duration::from_secs(120),
        )
        .await
}

#[tauri::command]
pub async fn remote_node_rename_thread(
    node_id: String,
    thread_id: String,
    title: String,
) -> Result<Value, String> {
    let clean_tid = thread_id.trim();
    if clean_tid.is_empty() {
        return Err("threadId is required.".to_string());
    }
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("title is required.".to_string());
    }
    default_store()
        .call_node_rpc(
            node_id,
            "thread.rename".to_string(),
            Some(json!({
                "threadId": clean_tid,
                "title": clean_title,
            })),
        )
        .await
}

#[tauri::command]
pub async fn remote_node_receipts_summary(
    node_id: Option<String>,
    since_unix_ms: Option<i64>,
) -> Result<Value, String> {
    let filter_node = node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    tokio::task::spawn_blocking(move || {
        let ledger = crate::remote::receipts::shared_receipt_ledger();
        let mut nodes = ledger.summarize_by_node(since_unix_ms);
        if let Some(ref nid) = filter_node {
            nodes.retain(|s| &s.node_id == nid);
        }
        let recent = ledger.list_recent(filter_node.as_deref(), 50);
        let total_cost_usd: f64 = nodes.iter().map(|n| n.cost_usd).sum();
        let total_tokens: u64 = nodes.iter().map(|n| n.total_tokens).sum();
        let total_runs: usize = nodes.iter().map(|n| n.run_count).sum();
        json!({
            "nodes": nodes,
            "recent": recent,
            "totalCostUsd": total_cost_usd,
            "totalTokens": total_tokens,
            "totalRuns": total_runs,
        })
    })
    .await
    .map_err(|e| format!("Failed reading remote receipts summary: {e}"))
}

#[tauri::command]
pub async fn remote_node_list_previews() -> Result<Value, String> {
    let store = shared_remote_node_store();
    let connected_nodes: Vec<RemoteNodeInfo> = store
        .list_nodes()
        .into_iter()
        .filter(|n| n.status == "connected")
        .collect();

    let futures = connected_nodes.into_iter().map(|node| async move {
        let res = store
            .call_node_rpc_with_timeout(
                node.id.clone(),
                "preview.servers".to_string(),
                None,
                Duration::from_secs(5),
            )
            .await;
        (node, res)
    });

    let results = futures_util::future::join_all(futures).await;
    let mut entries: Vec<kite_browser_core::discovery::RemotePreviewEntry> = Vec::new();
    for (node, res) in results {
        let Ok(val) = res else {
            continue;
        };
        let Some(servers) = val.get("servers").and_then(Value::as_array) else {
            continue;
        };
        for srv in servers {
            let Some(port) = srv
                .get("port")
                .and_then(Value::as_u64)
                .and_then(|p| u16::try_from(p).ok())
                .filter(|&p| p > 0)
            else {
                continue;
            };
            let proxy_path = opt_json_str(srv, "proxyPath").or_else(|| {
                opt_json_str(srv, "proxyUrl").filter(|u| u.starts_with('/'))
            });
            entries.push(kite_browser_core::discovery::RemotePreviewEntry {
                node_id: node.id.clone(),
                node_name: node.name.clone(),
                node_base_url: node.base_url.clone(),
                port,
                framework_hint: opt_json_str(srv, "frameworkHint"),
                title_hint: opt_json_str(srv, "titleHint"),
                branch: opt_json_str(srv, "branch"),
                route_name: opt_json_str(srv, "routeName"),
                proxy_path,
            });
        }
    }

    let servers =
        kite_browser_core::discovery::merge_remote_node_previews(Vec::new(), &entries);
    Ok(json!({ "servers": servers }))
}

pub fn schedule_context_mirror_sync_debounced() {
    super::memory_sync::schedule_memory_sync_debounced();
    if !super::sync_controls::is_background_context_sync_enabled() { return; }
    let Some(store) = DEFAULT_STORE.get() else {
        return;
    };
    let target_nodes = store.connected_context_mirror_node_ids();
    if target_nodes.is_empty() {
        return;
    }
    let gen = CONTEXT_MIRROR_DEBOUNCE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let store_c = Arc::clone(store);
    spawn_background(async move {
        tokio::time::sleep(CONTEXT_MIRROR_DEBOUNCE).await;
        if CONTEXT_MIRROR_DEBOUNCE_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let nodes = store_c.connected_context_mirror_node_ids();
        for node_id in nodes {
            let _ = store_c.sync_context_mirror_for_node(node_id, false).await;
        }
    });
}

#[tauri::command]
pub async fn remote_node_push_context_mirror(
    node_id: String,
    force: Option<bool>,
) -> Result<ContextMirrorSyncStatus, String> {
    default_store()
        .sync_context_mirror_for_node(node_id, force.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn remote_node_context_mirror_status(
    node_id: String,
) -> Result<ContextMirrorSyncStatus, String> {
    let target_id = validate_node_id(&node_id)?;
    let val = default_store()
        .call_node_rpc(
            target_id.clone(),
            "context_mirror.status".to_string(),
            Some(json!({})),
        )
        .await?;
    let mut status: ContextMirrorSyncStatus = serde_json::from_value(val)
        .map_err(|e| format!("Failed parsing context_mirror.status response: {e}"))?;
    if status.node_id.trim().is_empty() {
        status.node_id = target_id;
    }
    Ok(status)
}

pub(crate) fn schedule_memory_sync_debounced_inner() {
    if !super::sync_controls::is_background_memory_sync_enabled() { return; }
    let Some(store) = DEFAULT_STORE.get() else {
        return;
    };
    let target_nodes = store.connected_memory_sync_node_ids();
    if target_nodes.is_empty() {
        return;
    }
    let gen = MEMORY_SYNC_DEBOUNCE_GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let store_c = Arc::clone(store);
    spawn_background(async move {
        tokio::time::sleep(MEMORY_SYNC_DEBOUNCE).await;
        if MEMORY_SYNC_DEBOUNCE_GEN.load(Ordering::SeqCst) != gen {
            return;
        }
        let nodes = store_c.connected_memory_sync_node_ids();
        for (node_id, supports_memory_sync) in nodes {
            if supports_memory_sync {
                let _ = store_c.sync_memory_bidirectional_for_node(&node_id).await;
            } else {
                let _ = store_c.sync_context_mirror_for_node(node_id, false).await;
            }
        }
    });
}

#[tauri::command]
pub async fn remote_node_sync_memory(node_id: String) -> Result<Value, String> {
    let report = default_store()
        .sync_memory_bidirectional_for_node(&node_id)
        .await?;
    serde_json::to_value(report).map_err(|e| format!("Failed serializing memory sync report: {e}"))
}

#[tauri::command]
pub async fn remote_node_memory_sync_status(node_id: Option<String>) -> Result<Value, String> {
    let store = default_store();
    let trimmed_id = node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if let Some(raw_id) = trimmed_id {
        let target_id = validate_node_id(&raw_id)?;
        let record = store.get_record(&target_id)?;
        let supports_mem = store.node_supports_memory_sync(&target_id);
        let is_connected = store.node_is_connected(&target_id);
        let peer_for_status = target_id.clone();

        let mut status = tokio::task::spawn_blocking(move || {
            let engine = crate::context_monitor::shared_context_engine()?;
            get_local_memory_sync_status(&engine, Some(&peer_for_status))
        })
        .await
        .map_err(|e| format!("Failed reading local memory sync status: {e}"))??;

        status.supports_memory_sync = supports_mem;
        status.remote_endpoint_snippet = Some(build_remote_mcp_snippet(&record.base_url));

        let remote_status = if is_connected && supports_mem {
            store
                .call_node_rpc(
                    target_id.clone(),
                    "memory_sync.status".to_string(),
                    Some(json!({})),
                )
                .await
                .ok()
        } else {
            None
        };

        let mut val = serde_json::to_value(status)
            .map_err(|e| format!("Failed serializing memory sync status: {e}"))?;
        if let Some(obj) = val.as_object_mut() {
            obj.insert("peerId".to_string(), Value::String(target_id));
            obj.insert("connected".to_string(), Value::Bool(is_connected));
            if let Some(remote_val) = remote_status {
                obj.insert("remote".to_string(), remote_val);
            }
        }
        return Ok(val);
    }

    let local_status = tokio::task::spawn_blocking(|| {
        let engine = crate::context_monitor::shared_context_engine()?;
        get_local_memory_sync_status(&engine, None)
    })
    .await
    .map_err(|e| format!("Failed reading local memory sync status: {e}"))??;

    let nodes: Vec<Value> = store
        .list_nodes()
        .into_iter()
        .map(|node| {
            let snippet = build_remote_mcp_snippet(&node.base_url);
            json!({
                "nodeId": node.id,
                "name": node.name,
                "status": node.status,
                "supportsMemorySync": node.supports_memory_sync,
                "remoteEndpointSnippet": snippet,
            })
        })
        .collect();

    let mut val = serde_json::to_value(local_status)
        .map_err(|e| format!("Failed serializing memory sync status: {e}"))?;
    if let Some(obj) = val.as_object_mut() {
        obj.insert("nodes".to_string(), Value::Array(nodes));
    }
    Ok(val)
}

#[tauri::command]
pub async fn remote_node_repo_freshness(
    node_id: String,
    workspace_id: String,
) -> Result<RemoteRepoFreshness, String> {
    default_store().repo_freshness(node_id, workspace_id).await
}

#[tauri::command]
pub async fn remote_node_fast_forward_workspace(
    node_id: String,
    workspace_id: String,
) -> Result<Value, String> {
    default_store()
        .fast_forward_workspace(node_id, workspace_id)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::auth::AuthStore;
    use crate::remote::events::RemoteEventBus;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::{TcpListener, TcpStream};
    use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
    use tokio_tungstenite::tungstenite::http::{Response as HttpResponse, StatusCode as WsStatus};

    struct TempDirGuard(PathBuf);
    impl TempDirGuard {
        fn new() -> Self {
            let dir =
                std::env::temp_dir().join(format!("kite-remote-client-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
        fn nodes_path(&self) -> PathBuf {
            self.0.join("remote-nodes.json")
        }
        fn gateway_path(&self) -> PathBuf {
            self.0.join("remote-gateway.json")
        }
    }
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    struct MockServerState {
        live_runs: AtomicUsize,
        pending_approvals: AtomicUsize,
        active_ws_clients: AtomicUsize,
        total_ws_connections: AtomicUsize,
        stored_snapshot: Mutex<Option<Value>>,
        session_hit: Option<Arc<tokio::sync::Semaphore>>,
        session_release: Option<Arc<tokio::sync::Semaphore>>,
        rpc_hit: Option<Arc<tokio::sync::Semaphore>>,
        hold_thread_list: std::sync::atomic::AtomicBool,
        force_close_ws: tokio::sync::Notify,
        recorded_rpcs: Mutex<Vec<(String, Value)>>,
        advertise_context_mirror: std::sync::atomic::AtomicBool,
        mock_changes_files: Mutex<Vec<Value>>,
        mock_fetch_ahead: AtomicUsize,
        mock_fetch_behind: AtomicUsize,
        mock_fetch_dirty: std::sync::atomic::AtomicBool,
        mock_proposals: Mutex<Vec<Value>>,
        mirror_push_count: AtomicUsize,
        mirror_drain_count: AtomicUsize,
        mirror_push_notify: tokio::sync::Notify,
    }

    impl Default for MockServerState {
        fn default() -> Self {
            Self {
                live_runs: AtomicUsize::new(1),
                pending_approvals: AtomicUsize::new(1),
                active_ws_clients: AtomicUsize::new(0),
                total_ws_connections: AtomicUsize::new(0),
                stored_snapshot: Mutex::new(None),
                session_hit: None,
                session_release: None,
                rpc_hit: None,
                hold_thread_list: std::sync::atomic::AtomicBool::new(false),
                force_close_ws: tokio::sync::Notify::new(),
                recorded_rpcs: Mutex::new(Vec::new()),
                advertise_context_mirror: std::sync::atomic::AtomicBool::new(false),
                mock_changes_files: Mutex::new(Vec::new()),
                mock_fetch_ahead: AtomicUsize::new(0),
                mock_fetch_behind: AtomicUsize::new(0),
                mock_fetch_dirty: std::sync::atomic::AtomicBool::new(false),
                mock_proposals: Mutex::new(Vec::new()),
                mirror_push_count: AtomicUsize::new(0),
                mirror_drain_count: AtomicUsize::new(0),
                mirror_push_notify: tokio::sync::Notify::new(),
            }
        }
    }

    struct WsClientCountGuard(Arc<MockServerState>);
    impl Drop for WsClientCountGuard {
        fn drop(&mut self) {
            self.0.active_ws_clients.fetch_sub(1, Ordering::SeqCst);
        }
    }

    #[test]
    fn normalize_node_base_url_valid_and_invalid_cases() {
        assert_eq!(
            normalize_node_base_url("http://127.0.0.1:17420/").unwrap(),
            "http://127.0.0.1:17420"
        );
        assert_eq!(
            normalize_node_base_url("https://node.tailnet.ts.net/").unwrap(),
            "https://node.tailnet.ts.net"
        );
        assert_eq!(
            normalize_node_base_url("wss://node.tailnet.ts.net///").unwrap(),
            "https://node.tailnet.ts.net"
        );
        assert_eq!(
            normalize_node_base_url("WS://192.168.1.50:17420/").unwrap(),
            "http://192.168.1.50:17420"
        );
        assert_eq!(
            normalize_node_base_url("http://[::1]:17420/").unwrap(),
            "http://[::1]:17420"
        );

        assert!(normalize_node_base_url("").is_err());
        assert!(normalize_node_base_url("   ").is_err());
        assert!(normalize_node_base_url("file:///etc/passwd").is_err());
        assert!(normalize_node_base_url("ftp://example.com").is_err());
        assert!(normalize_node_base_url("http://").is_err());
        assert!(normalize_node_base_url("http://user:pass@127.0.0.1:17420").is_err());
        assert!(normalize_node_base_url("http://bad host:17420").is_err());
        assert!(normalize_node_base_url("http://127.0.0.1:0").is_err());
        assert!(normalize_node_base_url("http://127.0.0.1:17420/api/v1").is_err());
        assert!(normalize_node_base_url("http://127.0.0.1:17420?foo=bar").is_err());
    }

    #[test]
    fn parse_pairing_uri_with_lan_and_tailscale_https_candidates() {
        let uri = "kite-remote://pair?v=1&host=192.168.1.42&port=17420&hosts=192.168.1.42,https%3A%2F%2Fvps-box.tailnet.ts.net,100.88.12.5&code=482910&secret=0123456789abcdef0123456789abcdef&name=VPS%20Node";
        let parsed = parse_pairing_uri(uri).expect("parse pairing uri");
        assert_eq!(parsed.base_url, "https://vps-box.tailnet.ts.net");
        assert_eq!(
            parsed.candidate_urls,
            vec![
                "http://192.168.1.42:17420".to_string(),
                "https://vps-box.tailnet.ts.net".to_string(),
                "http://100.88.12.5:17420".to_string(),
            ]
        );
        assert_eq!(parsed.code, "482910");
        assert_eq!(parsed.secret, "0123456789abcdef0123456789abcdef");
        assert_eq!(parsed.name.as_deref(), Some("VPS Node"));

        let lan_only = "kite-remote://pair?v=1&host=192.168.1.42&port=17420&hosts=192.168.1.42&code=111222&secret=abcdef0123456789abcdef0123456789";
        let parsed_lan = parse_pairing_uri(lan_only).expect("parse lan pairing uri");
        assert_eq!(parsed_lan.base_url, "http://192.168.1.42:17420");
    }

    #[test]
    fn remote_node_info_redacts_device_token() {
        let secret_token = "super-secret-device-token-9f8e7d6c5b4a";
        let rec = RemoteNodeRecord {
            id: "node-1".to_string(),
            name: "Test Node".to_string(),
            base_url: "https://node.example.ts.net".to_string(),
            device_id: Some("dev-1".to_string()),
            device_token: secret_token.to_string(),
            host_name: Some("REMOTE-BOX".to_string()),
            protocol: Some("kite-remote/v1".to_string()),
            app_version: Some("0.1.123".to_string()),
            last_connected_at_unix_ms: Some(1_700_000_000_000),
            last_error: None,
            auto_connect: true,
            last_synced_at_unix_ms: Some(1_700_000_000_500),
            estop_pending: false,
            estop_pending_reason: None,
            estop_pending_by: None,
            host_profile: None,
            allow_automations: false,
        };
        let info = to_node_info(&rec, None);
        assert!(info.has_token);
        assert!(info.auto_connect);
        assert_eq!(info.last_synced_at_unix_ms, Some(1_700_000_000_500));
        let serialized = serde_json::to_string(&info).expect("serialize RemoteNodeInfo");
        assert!(!serialized.contains(secret_token));
        assert!(!serialized.contains("deviceToken"));
        assert!(serialized.contains("\"hasToken\":true"));
        assert!(serialized.contains("\"autoConnect\":true"));
    }

    #[test]
    fn reconnect_backoff_secs_is_bounded_and_monotonic() {
        let expected = [2, 4, 8, 15, 30, 60];
        let mut prev = 0;
        for (attempt, &val) in expected.iter().enumerate() {
            let actual = reconnect_backoff_secs(attempt as u32);
            assert_eq!(actual, val);
            assert!(actual >= prev);
            prev = actual;
        }
        assert_eq!(reconnect_backoff_secs(6), 60);
        assert_eq!(reconnect_backoff_secs(99), 60);
        assert_eq!(reconnect_backoff_secs(u32::MAX), 60);
    }

    #[test]
    fn auto_connect_persists_across_store_reload() {
        let dir = TempDirGuard::new();
        let legacy_json = json!({
            "nodes": [{
                "id": "legacy-node-1",
                "name": "Legacy VPS",
                "baseUrl": "https://legacy.tailnet.ts.net",
                "deviceId": "dev-legacy",
                "deviceToken": "tok-legacy-123"
            }]
        });
        std::fs::write(
            dir.nodes_path(),
            serde_json::to_string_pretty(&legacy_json).unwrap(),
        )
        .expect("write legacy nodes file");

        let store = RemoteNodeStore::new(dir.nodes_path());
        let initial = store.list_nodes();
        assert_eq!(initial.len(), 1);
        assert!(!initial[0].auto_connect);
        assert_eq!(initial[0].last_synced_at_unix_ms, None);

        let updated = store
            .set_auto_connect("legacy-node-1".to_string(), true)
            .expect("enable auto_connect");
        assert!(updated.auto_connect);

        let reloaded = RemoteNodeStore::new(dir.nodes_path());
        let after = reloaded.list_nodes();
        assert_eq!(after.len(), 1);
        assert!(after[0].auto_connect);

        let disabled = reloaded
            .set_auto_connect("legacy-node-1".to_string(), false)
            .expect("disable auto_connect");
        assert!(!disabled.auto_connect);

        let reloaded_again = RemoteNodeStore::new(dir.nodes_path());
        assert!(!reloaded_again.list_nodes()[0].auto_connect);
    }

    async fn spawn_mock_remote_node(
        auth: Arc<AuthStore>,
        events: Arc<RemoteEventBus>,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let state = Arc::new(MockServerState::default());
        spawn_mock_remote_node_with_state(auth, events, state).await
    }

    async fn spawn_mock_remote_node_with_state(
        auth: Arc<AuthStore>,
        events: Arc<RemoteEventBus>,
        state: Arc<MockServerState>,
    ) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock remote");
        let addr = listener.local_addr().expect("mock addr");
        let handle = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    break;
                };
                let auth_c = Arc::clone(&auth);
                let events_c = Arc::clone(&events);
                let state_c = Arc::clone(&state);
                tokio::spawn(async move {
                    handle_mock_connection(stream, auth_c, events_c, state_c).await;
                });
            }
        });
        (addr, handle)
    }

    async fn handle_mock_connection(
        mut stream: TcpStream,
        auth: Arc<AuthStore>,
        events: Arc<RemoteEventBus>,
        state: Arc<MockServerState>,
    ) {
        let mut peek_buf = vec![0u8; 8192];
        let Ok(n) = stream.peek(&mut peek_buf).await else {
            return;
        };
        let head = String::from_utf8_lossy(&peek_buf[..n]);
        let first_line = head.lines().next().unwrap_or("");
        let mut parts = first_line.split_whitespace();
        let method = parts.next().unwrap_or("");
        let target = parts.next().unwrap_or("/");
        let path = target.split('?').next().unwrap_or("/");
        let is_ws = head.lines().any(|l| {
            l.split_once(':').is_some_and(|(k, v)| {
                k.trim().eq_ignore_ascii_case("upgrade")
                    && v.to_ascii_lowercase().contains("websocket")
            })
        });

        if is_ws && path == "/ws" {
            let auth_ws = Arc::clone(&auth);
            let ws_res = tokio_tungstenite::accept_hdr_async(
                stream,
                move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                    // Enforce Authorization: Bearer header (no ?token= query string leak).
                    assert!(
                        req.uri().query().is_none(),
                        "WebSocket upgrade URI must not expose token in query string"
                    );
                    let token = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .and_then(|raw| {
                            let t = raw.trim();
                            if t.len() > 7 && t[..7].eq_ignore_ascii_case("bearer ") {
                                Some(t[7..].trim().to_string())
                            } else {
                                None
                            }
                        });
                    if let Some(tok) = token {
                        if auth_ws.verify_device_token(&tok).is_some() {
                            return Ok(resp);
                        }
                    }
                    let mut err = HttpResponse::new(Some("unauthorized".to_string()));
                    *err.status_mut() = WsStatus::UNAUTHORIZED;
                    Err(err)
                },
            )
            .await;
            let Ok(ws) = ws_res else {
                return;
            };
            state.active_ws_clients.fetch_add(1, Ordering::SeqCst);
            let _ws_guard = WsClientCountGuard(Arc::clone(&state));
            let mut event_rx = events.subscribe_events();
            state.total_ws_connections.fetch_add(1, Ordering::SeqCst);
            let (mut tx, mut rx) = ws.split();
            loop {
                tokio::select! {
                    _ = state.force_close_ws.notified() => {
                        let _ = tx.close().await;
                        break;
                    }
                    ev = event_rx.recv() => {
                        match ev {
                            Ok(push_ev) => {
                                if tx.send(Message::Text(push_ev.to_wire_json())).await.is_err() {
                                    break;
                                }
                            }
                            Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                            Err(_) => break,
                        }
                    }
                    msg_opt = rx.next() => {
                        let Some(Ok(msg)) = msg_opt else {
                            break;
                        };
                        match msg {
                            Message::Text(txt) => {
                                let Ok(val) = serde_json::from_str::<Value>(&txt) else {
                                    continue;
                                };
                                let id = val.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                                let rpc_method = val.get("method").and_then(Value::as_str).unwrap_or("");
                                let params = val.get("params").cloned().unwrap_or_else(|| json!({}));
                                if rpc_method == "thread.list"
                                    && state.hold_thread_list.load(Ordering::SeqCst)
                                {
                                    if let Some(hit) = &state.rpc_hit {
                                        hit.add_permits(1);
                                    }
                                    continue;
                                }
                                let reply = match rpc_method {
                                    "system.ping" => json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": { "ok": true, "serverTimeMs": 123456, "connectedClients": state.active_ws_clients.load(Ordering::SeqCst) }
                                    }),
                                    "workspace.list" => json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "workspaces": [{"id": "ws-1", "name": "kite"}, {"id": "ws-2", "name": "api"}],
                                            "paramsEcho": params
                                        }
                                    }),
                                    "system.bootstrap" => {
                                        let live_count = state.live_runs.load(Ordering::SeqCst);
                                        let approval_count = state.pending_approvals.load(Ordering::SeqCst);
                                        let live_runs: Vec<Value> = (0..live_count)
                                            .map(|i| json!({ "threadId": format!("th-{i}"), "status": "running" }))
                                            .collect();
                                        let pending_approvals: Vec<Value> = (0..approval_count)
                                            .map(|i| json!({ "threadId": format!("th-{i}"), "approval": {} }))
                                            .collect();
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "protocol": "kite-remote/v1",
                                                "hostName": "MOCK-VPS",
                                                "appVersion": "0.1.123",
                                                "hostProfile": {
                                                    "os": "linux",
                                                    "arch": "x86_64",
                                                    "defaultShell": "bash",
                                                    "guiCapable": false,
                                                    "toolchains": ["cargo", "git"],
                                                    "providers": ["codex"],
                                                    "mcpServers": ["kite"],
                                                    "hostName": "MOCK-VPS",
                                                    "appVersion": "0.1.123",
                                                    "detectedAtUnixMs": 1700000000000i64
                                                },
                                                "workspaces": [{"id": "ws-1", "name": "kite"}, {"id": "ws-2", "name": "api"}],
                                                "agents": [{"id": "ag-1", "name": "Sentinel"}],
                                                "liveRuns": live_runs,
                                                "pendingApprovals": pending_approvals,
                                                "capabilities": if state.advertise_context_mirror.load(Ordering::SeqCst) {
                                                    json!(["contextMirror"])
                                                } else {
                                                    json!([])
                                                }
                                            }
                                        })
                                    }
                                    "workspace.changes" => {
                                        let files = state
                                            .mock_changes_files
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner())
                                            .clone();
                                        let ahead = state.mock_fetch_ahead.load(Ordering::SeqCst);
                                        let behind = state.mock_fetch_behind.load(Ordering::SeqCst);
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "isRepo": true,
                                                "branch": "main",
                                                "files": files,
                                                "workspacePrefix": "",
                                                "upstream": {
                                                    "ahead": ahead,
                                                    "behind": behind
                                                }
                                            }
                                        })
                                    }
                                    "workspace.branches" => json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "current": "main",
                                            "branches": ["main"]
                                        }
                                    }),
                                    "workspace.git_fetch" => {
                                        state
                                            .recorded_rpcs
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner())
                                            .push((rpc_method.to_string(), params.clone()));
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "ok": true,
                                                "fetched": true,
                                                "branch": "main",
                                                "dirty": state.mock_fetch_dirty.load(Ordering::SeqCst),
                                                "ahead": state.mock_fetch_ahead.load(Ordering::SeqCst),
                                                "behind": state.mock_fetch_behind.load(Ordering::SeqCst)
                                            }
                                        })
                                    }
                                    "workspace.git_pull" => {
                                        state
                                            .recorded_rpcs
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner())
                                            .push((rpc_method.to_string(), params.clone()));
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "ok": true,
                                                "status": "updated",
                                                "updated": true,
                                                "branch": "main"
                                            }
                                        })
                                    }
                                    "context_mirror.push" => {
                                        state.mirror_push_count.fetch_add(1, Ordering::SeqCst);
                                        state
                                            .recorded_rpcs
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner())
                                            .push((rpc_method.to_string(), params.clone()));
                                        state.mirror_push_notify.notify_waiters();
                                        let checksum = params
                                            .get("payload")
                                            .and_then(|p| p.get("checksum"))
                                            .and_then(Value::as_str)
                                            .unwrap_or("mock-checksum");
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "synced": true,
                                                "checksum": checksum,
                                                "syncedAtUnixMs": 1700000000000u64,
                                                "sourceHostName": "DESKTOP-TEST",
                                                "sourceOs": "windows",
                                                "workstreamCount": 0,
                                                "repoCount": 0,
                                                "projectMemoryCount": 0,
                                                "pendingRemoteProposalsCount": 0,
                                                "syncedAgentCount": 0,
                                                "skippedNoOp": false
                                            }
                                        })
                                    }
                                    "context_mirror.status" => json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "synced": true,
                                            "checksum": "mock-checksum",
                                            "syncedAtUnixMs": 1700000000000u64,
                                            "sourceHostName": "DESKTOP-TEST",
                                            "sourceOs": "windows",
                                            "workstreamCount": 0,
                                            "repoCount": 0,
                                            "projectMemoryCount": 0,
                                            "pendingRemoteProposalsCount": 0,
                                            "syncedAgentCount": 0,
                                            "skippedNoOp": false
                                        }
                                    }),
                                    "context_mirror.drain_proposals" => {
                                        state.mirror_drain_count.fetch_add(1, Ordering::SeqCst);
                                        let mut guard = state
                                            .mock_proposals
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner());
                                        let drained: Vec<Value> = guard.drain(..).collect();
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "proposals": drained
                                            }
                                        })
                                    }
                                    "thread.send" | "thread.queue" | "thread.approve" | "thread.respond_input" => {
                                        state
                                            .recorded_rpcs
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner())
                                            .push((rpc_method.to_string(), params.clone()));
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "ok": true,
                                                "method": rpc_method,
                                                "paramsEcho": params
                                            }
                                        })
                                    }
                                    "config.snapshot" => {
                                        let snap = state
                                            .stored_snapshot
                                            .lock()
                                            .unwrap_or_else(|e| e.into_inner())
                                            .clone()
                                            .unwrap_or_else(|| {
                                                crate::remote::config_sync::export_portable_config_snapshot()
                                                    .ok()
                                                    .and_then(|s| serde_json::to_value(s).ok())
                                                    .unwrap_or_else(|| {
                                                        json!({
                                                            "schemaVersion": 1,
                                                            "exportedAtUnixMs": 1700000000000u64,
                                                            "sourceHostName": "MOCK-VPS",
                                                            "agents": [],
                                                            "playbooks": [],
                                                            "campaigns": [],
                                                            "preferences": {}
                                                        })
                                                    })
                                            });
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": snap
                                        })
                                    }
                                    "config.apply" => {
                                        let dry_run = params.get("dryRun").and_then(Value::as_bool).unwrap_or(false);
                                        if !dry_run {
                                            if let Some(snap) = params.get("snapshot").cloned() {
                                                *state
                                                    .stored_snapshot
                                                    .lock()
                                                    .unwrap_or_else(|e| e.into_inner()) = Some(snap);
                                            }
                                        }
                                        json!({
                                            "type": "res",
                                            "id": id,
                                            "ok": true,
                                            "result": {
                                                "applied": !dry_run,
                                                "dryRun": dry_run,
                                                "counts": {
                                                    "agentsAdded": 1,
                                                    "agentsUpdated": 0,
                                                    "playbooksAdded": 0,
                                                    "playbooksUpdated": 0,
                                                    "campaignsAdded": 0,
                                                    "campaignsUpdated": 0,
                                                    "preferencesUpdated": 1
                                                },
                                                "skippedSensitiveCount": 0,
                                                "warnings": []
                                            }
                                        })
                                    }
                                    _ => json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": false,
                                        "error": { "code": "method_not_found", "message": "unknown" }
                                    }),
                                };
                                if tx.send(Message::Text(reply.to_string())).await.is_err() {
                                    break;
                                }
                            }
                            Message::Close(_) => break,
                            _ => {}
                        }
                    }
                }
            }
            return;
        }

        // Plain HTTP request read
        let mut req_buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let header_end;
        loop {
            let Ok(read_n) = stream.read(&mut chunk).await else {
                return;
            };
            if read_n == 0 {
                return;
            }
            req_buf.extend_from_slice(&chunk[..read_n]);
            if let Some(pos) = req_buf.windows(4).position(|w| w == b"\r\n\r\n") {
                header_end = pos + 4;
                break;
            }
        }
        let header_str = String::from_utf8_lossy(&req_buf[..header_end]).into_owned();
        let content_len: usize = header_str
            .lines()
            .find_map(|l| {
                let (k, v) = l.split_once(':')?;
                if k.trim().eq_ignore_ascii_case("content-length") {
                    v.trim().parse().ok()
                } else {
                    None
                }
            })
            .unwrap_or(0);
        while req_buf.len() < header_end + content_len {
            let Ok(read_n) = stream.read(&mut chunk).await else {
                return;
            };
            if read_n == 0 {
                break;
            }
            req_buf.extend_from_slice(&chunk[..read_n]);
        }
        let body = &req_buf[header_end..header_end + content_len.min(req_buf.len() - header_end)];

        let auth_bearer = header_str.lines().find_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.trim().eq_ignore_ascii_case("authorization") {
                v.trim()
                    .strip_prefix("Bearer ")
                    .or_else(|| v.trim().strip_prefix("bearer "))
                    .map(str::trim)
                    .map(str::to_string)
            } else {
                None
            }
        });

        let (status_line, resp_json) = match (method, path) {
            ("GET", "/api/v1/health") => (
                "200 OK",
                json!({
                    "ok": true,
                    "protocol": "kite-remote/v1",
                    "appVersion": "0.1.123",
                    "hostName": "MOCK-VPS",
                    "pairingActive": auth.has_active_pairing(),
                }),
            ),
            ("GET", "/api/v1/session") => {
                if let Some(hit) = &state.session_hit {
                    hit.add_permits(1);
                }
                if let Some(release) = &state.session_release {
                    if let Ok(permit) = release.acquire().await {
                        permit.forget();
                    }
                }
                if let Some(dev) = auth_bearer
                    .as_deref()
                    .and_then(|t| auth.verify_device_token(t))
                {
                    ("200 OK", json!({ "ok": true, "deviceId": dev.id }))
                } else {
                    ("401 Unauthorized", json!({ "error": "unauthorized" }))
                }
            }
            ("POST", "/api/v1/pair") => {
                let parsed: Value = serde_json::from_slice(body).unwrap_or_default();
                let code = parsed.get("code").and_then(Value::as_str).unwrap_or("");
                let secret = parsed.get("secret").and_then(Value::as_str).unwrap_or("");
                let device_name = parsed
                    .get("deviceName")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let platform = parsed.get("platform").and_then(Value::as_str).unwrap_or("");
                match auth.verify_and_consume_pairing(code, secret, device_name, platform) {
                    Ok((dev, tok)) => (
                        "200 OK",
                        json!({
                            "deviceId": dev.id,
                            "deviceToken": tok,
                            "hostName": "MOCK-VPS",
                            "protocol": "kite-remote/v1",
                            "wsPath": "/ws"
                        }),
                    ),
                    Err(e) => ("401 Unauthorized", json!({ "error": format!("{e:?}") })),
                }
            }
            _ => ("404 Not Found", json!({ "error": "not found" })),
        };

        let body_str = resp_json.to_string();
        let raw_resp = format!(
            "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body_str.len(),
            body_str
        );
        let _ = stream.write_all(raw_resp.as_bytes()).await;
    }

    #[tokio::test]
    async fn persistent_session_receives_push_event_and_cancels_cleanly_on_disconnect() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let state = Arc::new(MockServerState::default());
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&state),
        )
        .await;

        let pairing = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing");
        let (_dev, valid_token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node(
                "Persistent VPS".to_string(),
                format!("http://{addr}"),
                valid_token,
            )
            .await
            .expect("add node");

        let boot = store
            .connect_node(node.id.clone())
            .await
            .expect("connect node");
        assert_eq!(boot.node.status, "connected");
        assert_eq!(boot.node.live_run_count, Some(1));
        assert_eq!(boot.node.pending_approval_count, Some(1));

        // Wait until background persistent WS session connects (connection #1 was probe_and_bootstrap)
        let wait_ws = tokio::time::timeout(Duration::from_secs(3), async {
            while state.total_ws_connections.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await;
        assert!(wait_ws.is_ok(), "persistent WS session should connect");

        // Update server-side counts and push an event frame
        state.live_runs.store(2, Ordering::SeqCst);
        state.pending_approvals.store(3, Ordering::SeqCst);
        events.publish("thread.summary_updated", json!({ "threadId": "th-1" }));

        let wait_updated = tokio::time::timeout(Duration::from_secs(3), async {
            loop {
                let nodes = store.list_nodes();
                if nodes[0].live_run_count == Some(2) && nodes[0].pending_approval_count == Some(3)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(
            wait_updated.is_ok(),
            "push event should refresh live node counters"
        );

        // Disconnecting cancels the persistent WS session cleanly
        let disconnected = store.disconnect_node(node.id.clone()).expect("disconnect");
        assert_eq!(disconnected.status, "disconnected");
        assert_eq!(disconnected.live_run_count, None);
        assert_eq!(disconnected.pending_approval_count, None);

        let wait_closed = tokio::time::timeout(Duration::from_secs(3), async {
            while state.active_ws_clients.load(Ordering::SeqCst) > 0 {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await;
        assert!(
            wait_closed.is_ok(),
            "disconnect_node should cancel background WS task"
        );

        server_task.abort();
    }

    #[tokio::test]
    async fn sync_node_config_push_pull_and_merge_round_trip() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let (addr, server_task) =
            spawn_mock_remote_node(Arc::clone(&auth), Arc::clone(&events)).await;

        let pairing = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing");
        let (_dev, valid_token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node(
                "Sync VPS".to_string(),
                format!("http://{addr}"),
                valid_token,
            )
            .await
            .expect("add node");

        let invalid = store
            .sync_node_config(node.id.clone(), "invalid".to_string(), false)
            .await
            .unwrap_err();
        assert!(invalid.contains("Unsupported config sync direction"));

        let push_res = store
            .sync_node_config(node.id.clone(), "push".to_string(), false)
            .await
            .expect("push config");
        assert_eq!(push_res.node_id, node.id);
        assert_eq!(push_res.direction, "push");
        assert!(!push_res.dry_run);
        assert!(push_res.local_applied.is_none());
        assert!(push_res.remote_applied.is_some());

        let first_synced_at = store.list_nodes()[0]
            .last_synced_at_unix_ms
            .expect("last_synced_at_unix_ms persisted after push");

        let pull_dry = store
            .sync_node_config(node.id.clone(), "pull".to_string(), true)
            .await
            .expect("pull dry_run");
        assert_eq!(pull_dry.direction, "pull");
        assert!(pull_dry.dry_run);
        assert!(pull_dry.local_applied.is_some());
        assert!(pull_dry.remote_applied.is_none());
        assert_eq!(
            store.list_nodes()[0].last_synced_at_unix_ms,
            Some(first_synced_at)
        );

        let merge_res = store
            .sync_node_config(node.id.clone(), "merge".to_string(), false)
            .await
            .expect("merge config");
        assert_eq!(merge_res.direction, "merge");
        assert!(!merge_res.dry_run);
        assert!(merge_res.local_applied.is_some());
        assert!(merge_res.remote_applied.is_some());
        assert!(store.list_nodes()[0]
            .last_synced_at_unix_ms
            .is_some_and(|ts| ts >= first_synced_at));

        server_task.abort();
    }

    #[tokio::test]
    async fn end_to_end_pair_connect_bootstrap_disconnect_remove() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let (addr, server_task) =
            spawn_mock_remote_node(Arc::clone(&auth), Arc::clone(&events)).await;

        let pairing = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing");
        let base_url = format!("http://{addr}");

        let store = RemoteNodeStore::new(dir.nodes_path());
        assert!(store.list_nodes().is_empty());

        let pairing_uri = format!(
            "kite-remote://pair?v=1&host=127.0.0.1&port={}&hosts=127.0.0.1&code={}&secret={}&name=My%20VPS",
            addr.port(),
            pairing.code,
            pairing.secret
        );

        let paired = store
            .pair_node(None, Some(pairing_uri), None, None, None)
            .await
            .expect("pair node");
        assert_eq!(paired.name, "My VPS");
        assert_eq!(paired.base_url, base_url);
        assert_eq!(paired.status, "disconnected");
        assert!(paired.has_token);
        assert_eq!(paired.host_name.as_deref(), Some("MOCK-VPS"));
        assert_eq!(paired.protocol.as_deref(), Some("kite-remote/v1"));

        // Verify persistence reloads cleanly without leaking token into DTO
        let reloaded = RemoteNodeStore::new(dir.nodes_path());
        let listed = reloaded.list_nodes();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].id, paired.id);
        assert!(listed[0].has_token);

        let boot = reloaded
            .connect_node(paired.id.clone())
            .await
            .expect("connect and bootstrap");
        assert_eq!(boot.node.status, "connected");
        assert_eq!(boot.node.latency_ms, Some(boot.latency_ms));
        assert_eq!(boot.host_name.as_deref(), Some("MOCK-VPS"));
        assert_eq!(boot.app_version.as_deref(), Some("0.1.123"));
        assert_eq!(boot.protocol.as_deref(), Some("kite-remote/v1"));
        assert_eq!(boot.workspace_count, 2);
        assert_eq!(boot.agent_count, 1);
        assert_eq!(boot.live_run_count, 1);
        assert_eq!(boot.pending_approval_count, 1);
        assert_eq!(boot.workspaces.len(), 2);
        assert_eq!(boot.agents.len(), 1);
        assert_eq!(boot.live_runs.len(), 1);

        let boot2 = reloaded
            .bootstrap_node(paired.id.clone())
            .await
            .expect("bootstrap_node");
        assert_eq!(boot2.workspace_count, 2);

        let disconnected = reloaded
            .disconnect_node(paired.id.clone())
            .expect("disconnect");
        assert_eq!(disconnected.status, "disconnected");
        assert_eq!(disconnected.latency_ms, None);

        // Revoking device on server causes connect to transition node to "error"
        let dev_id = paired.device_id.clone().expect("device id");
        assert!(auth.revoke_device(&dev_id).expect("revoke"));
        let err = reloaded.connect_node(paired.id.clone()).await.unwrap_err();
        assert!(err.contains("401"));
        let after_err = reloaded.list_nodes();
        assert_eq!(after_err[0].status, "error");
        assert!(after_err[0].last_error.is_some());

        let remaining = reloaded.remove_node(paired.id.clone()).expect("remove");
        assert!(remaining.is_empty());

        // Test remote_node_add with an invalid token fails before persisting
        let add_err = reloaded
            .add_node(
                "Bad Node".to_string(),
                base_url.clone(),
                "invalid-token".to_string(),
            )
            .await
            .unwrap_err();
        assert!(add_err.contains("401"));
        assert!(reloaded.list_nodes().is_empty());

        // Test remote_node_add with a valid paired token succeeds
        let pairing2 = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing 2");
        let (_dev2, valid_token) = auth
            .verify_and_consume_pairing(&pairing2.code, &pairing2.secret, "Desktop", "web")
            .expect("consume pairing 2");
        let added = reloaded
            .add_node("Direct Token Node".to_string(), base_url, valid_token)
            .await
            .expect("add node");
        assert_eq!(added.name, "Direct Token Node");
        assert_eq!(added.host_name.as_deref(), Some("MOCK-VPS"));
        assert!(added.has_token);

        server_task.abort();
    }

    #[tokio::test]
    async fn disconnect_and_remove_during_connect_do_not_resurrect_or_leak() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let session_hit = Arc::new(tokio::sync::Semaphore::new(0));
        let session_release = Arc::new(tokio::sync::Semaphore::new(0));
        let mock_state = Arc::new(MockServerState {
            session_hit: Some(Arc::clone(&session_hit)),
            session_release: Some(Arc::clone(&session_release)),
            ..MockServerState::default()
        });
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&mock_state),
        )
        .await;

        let base_url = format!("http://{addr}");
        let pairing = auth.create_pairing(Some(addr.port())).expect("pairing 1");
        let (dev_a, tok_a) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume 1");

        let store = RemoteNodeStore::new(dir.nodes_path());
        let node_a = store
            .insert_record(RemoteNodeRecord {
                id: "node-race-disconnect".to_string(),
                name: "Race Disconnect".to_string(),
                base_url: base_url.clone(),
                device_id: Some(dev_a.id.clone()),
                device_token: tok_a,
                host_name: Some("MOCK-VPS".to_string()),
                protocol: Some("kite-remote/v1".to_string()),
                app_version: Some("0.1.123".to_string()),
                last_connected_at_unix_ms: None,
                last_error: None,
                auto_connect: false,
                last_synced_at_unix_ms: None,
                estop_pending: false,
                estop_pending_reason: None,
                estop_pending_by: None,
                host_profile: None,
                allow_automations: false,
            })
            .expect("insert node_a");

        // Case 1: Disconnect while connect_node is mid-probe must cancel cleanly without spawning WS.
        let store_c1 = store.clone();
        let id_a = node_a.id.clone();
        let connect_task = tokio::spawn(async move { store_c1.connect_node(id_a).await });

        tokio::time::timeout(Duration::from_secs(3), session_hit.acquire())
            .await
            .expect("hit session endpoint")
            .expect("semaphore open")
            .forget();
        assert_eq!(store.list_nodes()[0].status, "connecting");

        let disc = store
            .disconnect_node(node_a.id.clone())
            .expect("disconnect during connect");
        assert_eq!(disc.status, "disconnected");

        session_release.add_permits(1);
        let connect_res = tokio::time::timeout(Duration::from_secs(5), connect_task)
            .await
            .expect("connect finishes")
            .expect("join ok");
        assert!(connect_res.is_err(), "superseded connect must return Err");
        assert_eq!(store.list_nodes()[0].status, "disconnected");
        assert_eq!(mock_state.total_ws_connections.load(Ordering::SeqCst), 0);
        assert_eq!(mock_state.active_ws_clients.load(Ordering::SeqCst), 0);
        {
            let guard = store.lock_state();
            assert!(!guard.active_sessions.contains_key(&node_a.id));
            assert!(!guard.active_rpc_senders.contains_key(&node_a.id));
            assert!(!guard.active_session_tokens.contains_key(&node_a.id));
        }

        // Case 2: Remove while connect_node is mid-probe (even if probe fails with 401) must leave zero ghost runtime entries.
        let store_c2 = store.clone();
        let id_a2 = node_a.id.clone();
        let connect_task_2 = tokio::spawn(async move { store_c2.connect_node(id_a2).await });

        tokio::time::timeout(Duration::from_secs(3), session_hit.acquire())
            .await
            .expect("hit session endpoint 2")
            .expect("semaphore open 2")
            .forget();
        assert!(auth.revoke_device(&dev_a.id).expect("revoke"));
        let remaining = store
            .remove_node(node_a.id.clone())
            .expect("remove during connect");
        assert!(remaining.is_empty());

        session_release.add_permits(1);
        let connect_res_2 = tokio::time::timeout(Duration::from_secs(5), connect_task_2)
            .await
            .expect("connect 2 finishes")
            .expect("join 2 ok");
        assert!(connect_res_2.is_err());
        assert!(store.list_nodes().is_empty());
        {
            let guard = store.lock_state();
            assert!(!guard.runtime.contains_key(&node_a.id));
            assert!(!guard.active_sessions.contains_key(&node_a.id));
            assert!(!guard.active_rpc_senders.contains_key(&node_a.id));
            assert!(!guard.active_session_tokens.contains_key(&node_a.id));
        }

        server_task.abort();
    }

    #[tokio::test]
    async fn remote_rpc_allowlist_and_param_validation() {
        let allowed = [
            "system.ping",
            "system.bootstrap",
            "workspace.list",
            "workspace.branches",
            "workspace.changes",
            "workspace.file_diff",
            "workspace.file_preview",
            "workspace.git_fetch",
            "workspace.git_pull",
            "context_mirror.push",
            "context_mirror.status",
            "context_mirror.drain_proposals",
            "system.node_update",
            "terminal.start",
            "terminal.write",
            "terminal.resize",
            "terminal.kill",
            "thread.list",
            "thread.load",
            "thread.create",
            "thread.send",
            "thread.cancel",
            "thread.configure",
            "thread.approve",
            "thread.respond_input",
            "thread.mark_read",
            "thread.subscribe",
            "thread.unsubscribe",
            "agent.list",
            "agent.playbooks.list",
            "agent.playbooks.run",
            "agent.suggestions.list",
            "agent.suggestions.accept",
            "agent.suggestions.dismiss",
            "agent.items.list",
            "agent.items.answer",
            "subagent.list",
            "subagent.send",
            "subagent.stop",
            "swarm.state",
            "swarm.post",
            "swarm.kill",
            "campaign.list",
            "campaign.digest",
            "campaign.start",
            "campaign.pause",
            "campaign.resume",
            "campaign.proposal.approve",
            "campaign.slice.accept",
            "campaign.slice.reject",
            "context.summary",
            "roadmap.snapshot",
            "project_memory.context",
            "project_memory.search",
            "provider.models",
            "config.snapshot",
            "config.apply",
        ];
        for method in allowed {
            assert!(
                is_allowed_remote_rpc_method(method),
                "expected '{method}' to be allowed"
            );
        }

        for disallowed in [
            "",
            "   ",
            " system.ping ",
            "shell.exec",
            "system.shutdown",
            "thread.delete",
            "workspace.delete",
            "unknown.method",
        ] {
            assert!(
                !is_allowed_remote_rpc_method(disallowed),
                "expected '{disallowed}' to be rejected"
            );
        }

        let dir = TempDirGuard::new();
        let store = RemoteNodeStore::new(dir.nodes_path());
        store
            .insert_record(RemoteNodeRecord {
                id: "node-empty-tok".to_string(),
                name: "No Token".to_string(),
                base_url: "http://127.0.0.1:17420".to_string(),
                device_id: None,
                device_token: "   ".to_string(),
                host_name: None,
                protocol: None,
                app_version: None,
                last_connected_at_unix_ms: None,
                last_error: None,
                auto_connect: false,
                last_synced_at_unix_ms: None,
                estop_pending: false,
                estop_pending_reason: None,
                estop_pending_by: None,
                host_profile: None,
                allow_automations: false,
            })
            .expect("insert node");

        let err_id = store
            .call_node_rpc("   ".to_string(), "system.ping".to_string(), None)
            .await
            .unwrap_err();
        assert!(err_id.contains("nodeId"));

        let err_method = store
            .call_node_rpc("node-empty-tok".to_string(), "shell.exec".to_string(), None)
            .await
            .unwrap_err();
        assert!(err_method.contains("not allowed"));

        let err_empty_method = store
            .call_node_rpc("node-empty-tok".to_string(), "   ".to_string(), None)
            .await
            .unwrap_err();
        assert!(err_empty_method.contains("not allowed"));

        for bad_param in [json!([1, 2]), json!("str"), json!(42), json!(true)] {
            let err_param = store
                .call_node_rpc(
                    "node-empty-tok".to_string(),
                    "workspace.list".to_string(),
                    Some(bad_param),
                )
                .await
                .unwrap_err();
            assert!(err_param.contains("JSON object"));
        }

        let err_missing = store
            .call_node_rpc("does-not-exist".to_string(), "workspace.list".to_string(), None)
            .await
            .unwrap_err();
        assert!(err_missing.contains("not found"));

        let err_tok = store
            .call_node_rpc("node-empty-tok".to_string(), "workspace.list".to_string(), None)
            .await
            .unwrap_err();
        assert!(err_tok.contains("no stored device token"));
    }

    #[tokio::test]
    async fn remote_node_rpc_multiplexes_over_live_persistent_ws_and_cancels_on_disconnect() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let rpc_hit = Arc::new(tokio::sync::Semaphore::new(0));
        let state = Arc::new(MockServerState {
            rpc_hit: Some(Arc::clone(&rpc_hit)),
            hold_thread_list: std::sync::atomic::AtomicBool::new(true),
            ..MockServerState::default()
        });
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&state),
        )
        .await;

        let pairing = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing");
        let (dev, valid_token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node(
                "RPC Multiplex VPS".to_string(),
                format!("http://{addr}"),
                valid_token.clone(),
            )
            .await
            .expect("add node");

        let boot = store
            .connect_node(node.id.clone())
            .await
            .expect("connect node");
        assert_eq!(boot.node.status, "connected");

        // Wait until background persistent WS session is connected (#1 probe_and_bootstrap, #2 persistent).
        tokio::time::timeout(Duration::from_secs(3), async {
            while state.total_ws_connections.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .expect("persistent WS session connected");

        let conns_before = state.total_ws_connections.load(Ordering::SeqCst);

        let ws_res = store
            .call_node_rpc(
                node.id.clone(),
                "workspace.list".to_string(),
                Some(json!({ "includeStats": true })),
            )
            .await
            .expect("workspace.list over live WS");
        assert_eq!(
            ws_res.get("workspaces").and_then(Value::as_array).map(|a| a.len()),
            Some(2)
        );
        assert_eq!(
            ws_res
                .get("paramsEcho")
                .and_then(|p| p.get("includeStats"))
                .and_then(Value::as_bool),
            Some(true)
        );

        let ping_res = store
            .call_node_rpc(node.id.clone(), "  system.ping  ".to_string(), Some(Value::Null))
            .await
            .expect("system.ping over live WS");
        assert_eq!(ping_res.get("ok").and_then(Value::as_bool), Some(true));

        let unknown_err = store
            .call_node_rpc(node.id.clone(), "agent.list".to_string(), None)
            .await
            .unwrap_err();
        assert!(unknown_err.contains("unknown"));
        assert!(!unknown_err.contains(&valid_token));

        // All live RPCs reused the existing persistent WS without opening a second socket.
        assert_eq!(state.total_ws_connections.load(Ordering::SeqCst), conns_before);

        // Server-pushed event frames (including non-refresh streaming events) forward to host_events.
        let headless_before = crate::host_events::headless_event_count();
        events.publish("thread.delta", json!({ "threadId": "th-1", "delta": "hi" }));
        tokio::time::timeout(Duration::from_secs(3), async {
            while crate::host_events::headless_event_count() <= headless_before {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .expect("non-refresh push event forwarded via host_events");

        // In-flight RPC is cancelled cleanly when disconnect_node is called.
        let store_inflight = store.clone();
        let node_id_inflight = node.id.clone();
        let inflight_task = tokio::spawn(async move {
            store_inflight
                .call_node_rpc(node_id_inflight, "thread.list".to_string(), None)
                .await
        });

        tokio::time::timeout(Duration::from_secs(3), rpc_hit.acquire())
            .await
            .expect("mock WS received held thread.list RPC")
            .expect("semaphore open")
            .forget();

        let disconnected = store
            .disconnect_node(node.id.clone())
            .expect("disconnect node");
        assert_eq!(disconnected.status, "disconnected");

        let inflight_res = tokio::time::timeout(Duration::from_secs(3), inflight_task)
            .await
            .expect("in-flight RPC resolves promptly on disconnect")
            .expect("join ok");
        let inflight_err = inflight_res.unwrap_err();
        assert!(
            inflight_err.contains("disconnected"),
            "unexpected disconnect error: {inflight_err}"
        );
        {
            let guard = store.lock_state();
            assert!(!guard.active_rpc_senders.contains_key(&node.id));
        }

        tokio::time::timeout(Duration::from_secs(3), async {
            while state.active_ws_clients.load(Ordering::SeqCst) > 0 {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .expect("persistent WS closed after disconnect");

        // When disconnected, call_node_rpc falls back cleanly to a 1-shot authenticated WS RPC.
        let fallback_res = store
            .call_node_rpc(node.id.clone(), "workspace.list".to_string(), None)
            .await
            .expect("1-shot fallback workspace.list when disconnected");
        assert_eq!(
            fallback_res
                .get("workspaces")
                .and_then(Value::as_array)
                .map(|a| a.len()),
            Some(2)
        );
        assert_eq!(
            state.total_ws_connections.load(Ordering::SeqCst),
            conns_before + 1
        );

        // Revoked token on 1-shot fallback returns redacted error.
        assert!(auth.revoke_device(&dev.id).expect("revoke"));
        let revoked_err = store
            .call_node_rpc(node.id.clone(), "workspace.list".to_string(), None)
            .await
            .unwrap_err();
        assert!(revoked_err.contains("401"));
        assert!(!revoked_err.contains(&valid_token));

        server_task.abort();
    }

    #[tokio::test]
    async fn s8_offline_outbox_enqueues_dedupes_by_client_message_id_and_fails_fast_non_idempotent() {
        assert!(is_idempotent_outbox_method("thread.send"));
        assert!(is_idempotent_outbox_method("thread.queue"));
        assert!(is_idempotent_outbox_method("thread.approve"));
        assert!(is_idempotent_outbox_method("thread.respond_input"));
        assert!(!is_idempotent_outbox_method("thread.create"));
        assert!(!is_idempotent_outbox_method("workspace.list"));
        assert!(!is_idempotent_outbox_method("workspace.git_pull"));
        assert!(!is_idempotent_outbox_method("subagent.run"));

        let dir = TempDirGuard::new();
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .insert_record(RemoteNodeRecord {
                id: "node-outbox-1".to_string(),
                name: "Outbox VPS".to_string(),
                base_url: "http://127.0.0.1:17420".to_string(),
                device_id: Some("dev-1".to_string()),
                device_token: "tok-outbox-secret".to_string(),
                host_name: None,
                protocol: None,
                app_version: None,
                last_connected_at_unix_ms: None,
                last_error: None,
                auto_connect: false,
                last_synced_at_unix_ms: None,
                estop_pending: false,
                estop_pending_reason: None,
                estop_pending_by: None,
                host_profile: None,
                allow_automations: false,
            })
            .expect("insert node");

        {
            let mut guard = store.lock_state();
            guard.runtime.entry(node.id.clone()).or_default().status = "reconnecting".to_string();
        }

        let res1 = store
            .call_node_rpc(
                node.id.clone(),
                "thread.send".to_string(),
                Some(json!({ "threadId": "th-1", "prompt": "hello", "clientMessageId": "cmid-1" })),
            )
            .await
            .expect("enqueue thread.send");
        assert_eq!(res1.get("queued").and_then(Value::as_bool), Some(true));
        assert_eq!(res1.get("clientMessageId").and_then(Value::as_str), Some("cmid-1"));
        assert_eq!(res1.get("queuedCount").and_then(Value::as_u64), Some(1));
        assert_eq!(store.outbox_count(&node.id), 1);

        // Duplicate clientMessageId must deduplicate.
        let res_dup = store
            .call_node_rpc(
                node.id.clone(),
                "thread.send".to_string(),
                Some(json!({ "threadId": "th-1", "prompt": "hello", "clientMessageId": "cmid-1" })),
            )
            .await
            .expect("dedupe thread.send");
        assert_eq!(res_dup.get("queued").and_then(Value::as_bool), Some(true));
        assert_eq!(res_dup.get("deduplicated").and_then(Value::as_bool), Some(true));
        assert_eq!(store.outbox_count(&node.id), 1);

        // thread.queue without clientMessageId auto-generates one.
        let res_q = store
            .call_node_rpc(
                node.id.clone(),
                "thread.queue".to_string(),
                Some(json!({ "threadId": "th-1", "prompt": "next" })),
            )
            .await
            .expect("enqueue thread.queue");
        assert_eq!(res_q.get("queued").and_then(Value::as_bool), Some(true));
        assert!(res_q
            .get("clientMessageId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty()));
        assert_eq!(store.outbox_count(&node.id), 2);

        // thread.approve & thread.respond_input deduce deterministic keys from threadId + requestId.
        let _ = store
            .call_node_rpc(
                node.id.clone(),
                "thread.approve".to_string(),
                Some(json!({ "threadId": "th-1", "requestId": "req-1", "decision": "allow" })),
            )
            .await
            .expect("enqueue thread.approve");
        let _ = store
            .call_node_rpc(
                node.id.clone(),
                "thread.approve".to_string(),
                Some(json!({ "threadId": "th-1", "requestId": "req-1", "decision": "allow" })),
            )
            .await
            .expect("dedupe thread.approve");
        assert_eq!(store.outbox_count(&node.id), 3);

        let _ = store
            .call_node_rpc(
                node.id.clone(),
                "thread.respond_input".to_string(),
                Some(json!({ "threadId": "th-1", "requestId": "inp-1", "answers": {} })),
            )
            .await
            .expect("enqueue thread.respond_input");
        let _ = store
            .call_node_rpc(
                node.id.clone(),
                "thread.respond_input".to_string(),
                Some(json!({ "threadId": "th-1", "requestId": "inp-1", "answers": {} })),
            )
            .await
            .expect("dedupe thread.respond_input");
        assert_eq!(store.outbox_count(&node.id), 4);
        assert_eq!(store.list_nodes()[0].pending_outbox_count, 4);

        // Non-idempotent calls MUST still fail fast while reconnecting.
        let non_idemp = store
            .call_node_rpc(node.id.clone(), "workspace.list".to_string(), None)
            .await
            .unwrap_err();
        assert!(non_idemp.contains("reconnecting"));
        assert_eq!(store.outbox_count(&node.id), 4);

        // Enforce MAX_OUTBOX_PER_NODE cap.
        for idx in 4..MAX_OUTBOX_PER_NODE {
            store
                .enqueue_outbox_item(
                    &node.id,
                    "thread.send",
                    json!({ "threadId": "th-1", "prompt": format!("msg-{idx}"), "clientMessageId": format!("cap-{idx}") }),
                )
                .expect("enqueue within limit");
        }
        assert_eq!(store.outbox_count(&node.id), MAX_OUTBOX_PER_NODE);
        let overflow = store
            .enqueue_outbox_item(
                &node.id,
                "thread.send",
                json!({ "threadId": "th-1", "prompt": "overflow", "clientMessageId": "cap-overflow" }),
            )
            .unwrap_err();
        assert!(overflow.contains("limit"));
    }

    #[tokio::test]
    async fn s8_offline_outbox_replays_in_fifo_order_on_reconnect() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let state = Arc::new(MockServerState::default());
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&state),
        )
        .await;

        let pairing = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing");
        let (_dev, valid_token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node(
                "FIFO Replay VPS".to_string(),
                format!("http://{addr}"),
                valid_token,
            )
            .await
            .expect("add node");

        store
            .connect_node(node.id.clone())
            .await
            .expect("connect node");

        tokio::time::timeout(Duration::from_secs(3), async {
            while state.total_ws_connections.load(Ordering::SeqCst) < 2 {
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .expect("persistent WS session connected");

        // Drop the persistent WS so the client transitions into "reconnecting" during backoff.
        state.force_close_ws.notify_one();

        tokio::time::timeout(Duration::from_secs(3), async {
            while store.list_nodes()[0].status != "reconnecting" {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("node entered reconnecting state");

        let q1 = store
            .call_node_rpc(
                node.id.clone(),
                "thread.send".to_string(),
                Some(json!({ "threadId": "th-1", "prompt": "first", "clientMessageId": "fifo-1" })),
            )
            .await
            .expect("queue first");
        assert_eq!(q1.get("queued").and_then(Value::as_bool), Some(true));

        let q2 = store
            .call_node_rpc(
                node.id.clone(),
                "thread.queue".to_string(),
                Some(json!({ "threadId": "th-1", "prompt": "second", "clientMessageId": "fifo-2" })),
            )
            .await
            .expect("queue second");
        assert_eq!(q2.get("queued").and_then(Value::as_bool), Some(true));

        let q3 = store
            .call_node_rpc(
                node.id.clone(),
                "thread.approve".to_string(),
                Some(json!({ "threadId": "th-1", "requestId": "req-fifo-3", "decision": "allow" })),
            )
            .await
            .expect("queue third");
        assert_eq!(q3.get("queued").and_then(Value::as_bool), Some(true));

        assert_eq!(store.outbox_count(&node.id), 3);
        assert_eq!(store.list_nodes()[0].pending_outbox_count, 3);

        // Wait for reconnect + automatic FIFO flush.
        tokio::time::timeout(Duration::from_secs(8), async {
            loop {
                let recorded_len = state
                    .recorded_rpcs
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .len();
                if store.outbox_count(&node.id) == 0 && recorded_len == 3 {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
        })
        .await
        .expect("outbox flushed on reconnect");

        let recorded = state
            .recorded_rpcs
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        assert_eq!(recorded.len(), 3);
        assert_eq!(recorded[0].0, "thread.send");
        assert_eq!(recorded[0].1.get("clientMessageId").and_then(Value::as_str), Some("fifo-1"));
        assert_eq!(recorded[1].0, "thread.queue");
        assert_eq!(recorded[1].1.get("clientMessageId").and_then(Value::as_str), Some("fifo-2"));
        assert_eq!(recorded[2].0, "thread.approve");
        assert_eq!(recorded[2].1.get("requestId").and_then(Value::as_str), Some("req-fifo-3"));
        assert_eq!(store.list_nodes()[0].pending_outbox_count, 0);

        store.shutdown_all_sessions();
        server_task.abort();
    }

    #[tokio::test]
    async fn s3_bootstrap_hydrates_host_profile_on_node_info() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let (addr, server_task) =
            spawn_mock_remote_node(Arc::clone(&auth), Arc::clone(&events)).await;

        let pairing = auth
            .create_pairing(Some(addr.port()))
            .expect("create pairing");
        let pairing_uri = format!(
            "kite-remote://pair?v=1&host=127.0.0.1&port={}&hosts=127.0.0.1&code={}&secret={}&name=Linux%20Node",
            addr.port(),
            pairing.code,
            pairing.secret
        );

        let store = RemoteNodeStore::new(dir.nodes_path());
        let paired = store
            .pair_node(None, Some(pairing_uri), None, None, None)
            .await
            .expect("pair node");
        assert!(paired.host_profile.is_none());

        let boot = store
            .connect_node(paired.id.clone())
            .await
            .expect("connect and bootstrap");

        let boot_hp = boot.host_profile.as_ref().expect("bootstrap host_profile");
        assert_eq!(boot_hp.os, "linux");
        assert_eq!(boot_hp.arch, "x86_64");
        assert_eq!(boot_hp.default_shell, "bash");
        assert!(!boot_hp.gui_capable);
        assert_eq!(boot_hp.toolchains, vec!["cargo".to_string(), "git".to_string()]);

        let node_hp = boot
            .node
            .host_profile
            .as_ref()
            .expect("node info host_profile");
        assert_eq!(node_hp, boot_hp);

        // Verify hostProfile is persisted on RemoteNodeRecord across store reload.
        let reloaded = RemoteNodeStore::new(dir.nodes_path());
        let listed = reloaded.list_nodes();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].host_profile.as_ref(), Some(boot_hp));

        store.shutdown_all_sessions();
        server_task.abort();
    }

    #[tokio::test]
    async fn fast_forward_workspace_refuses_dirty_and_diverged_trees() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let state = Arc::new(MockServerState::default());
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&state),
        )
        .await;

        let pairing = auth.create_pairing(Some(addr.port())).expect("create pairing");
        let (_dev, token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node("FF Guard VPS".to_string(), format!("http://{addr}"), token)
            .await
            .expect("add node");
        store.connect_node(node.id.clone()).await.expect("connect");

        // 1. Dirty working tree must refuse before calling git_fetch/git_pull.
        *state.mock_changes_files.lock().unwrap() = vec![json!({ "path": "src/main.rs" })];
        let dirty_err = store
            .fast_forward_workspace(node.id.clone(), "ws-1".to_string())
            .await
            .unwrap_err();
        assert!(dirty_err.contains("uncommitted change"));
        assert!(state.recorded_rpcs.lock().unwrap().is_empty());

        // 2. Diverged branch (ahead > 0 && behind > 0) must refuse after git_fetch without git_pull.
        state.mock_changes_files.lock().unwrap().clear();
        state.mock_fetch_ahead.store(2, Ordering::SeqCst);
        state.mock_fetch_behind.store(3, Ordering::SeqCst);
        let div_err = store
            .fast_forward_workspace(node.id.clone(), "ws-1".to_string())
            .await
            .unwrap_err();
        assert!(div_err.contains("diverged"));
        {
            let rpcs = state.recorded_rpcs.lock().unwrap();
            assert_eq!(rpcs.len(), 1);
            assert_eq!(rpcs[0].0, "workspace.git_fetch");
        }

        // 3. Clean fast-forwardable branch runs git_fetch then git_pull.
        state.mock_fetch_ahead.store(0, Ordering::SeqCst);
        state.mock_fetch_behind.store(1, Ordering::SeqCst);
        let ok_res = store
            .fast_forward_workspace(node.id.clone(), "ws-1".to_string())
            .await
            .expect("clean fast-forward");
        assert_eq!(ok_res.get("ok").and_then(Value::as_bool), Some(true));
        {
            let rpcs = state.recorded_rpcs.lock().unwrap();
            assert_eq!(rpcs.len(), 3);
            assert_eq!(rpcs[1].0, "workspace.git_fetch");
            assert_eq!(rpcs[2].0, "workspace.git_pull");
        }

        store.shutdown_all_sessions();
        server_task.abort();
    }

    #[tokio::test]
    async fn repo_freshness_compares_remote_against_local_states() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let state = Arc::new(MockServerState::default());
        state.mock_fetch_ahead.store(1, Ordering::SeqCst);
        state.mock_fetch_behind.store(2, Ordering::SeqCst);
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&state),
        )
        .await;

        let pairing = auth.create_pairing(Some(addr.port())).expect("create pairing");
        let (_dev, token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node("Freshness VPS".to_string(), format!("http://{addr}"), token)
            .await
            .expect("add node");
        store.connect_node(node.id.clone()).await.expect("connect");

        let freshness = store
            .repo_freshness(node.id.clone(), "ws-1".to_string())
            .await
            .expect("repo freshness");
        let serialized = serde_json::to_value(&freshness).expect("serialize freshness");
        assert_eq!(serialized.get("workspaceId").and_then(Value::as_str), Some("ws-1"));

        store.shutdown_all_sessions();
        server_task.abort();
    }

    #[tokio::test]
    async fn connect_pushes_context_mirror_and_drains_proposals_with_checksum_dedup() {
        let dir = TempDirGuard::new();
        let auth = Arc::new(AuthStore::new(dir.gateway_path()));
        let events = RemoteEventBus::new();
        let state = Arc::new(MockServerState::default());
        state.advertise_context_mirror.store(true, Ordering::SeqCst);
        *state.mock_proposals.lock().unwrap() = vec![json!({
            "threadId": "th-remote-1",
            "workspaceName": "kite",
            "branch": "main",
            "title": "Remote check",
            "summary": "Verified remote build",
            "finishedAtUnixMs": 1700000000000u64
        })];
        let (addr, server_task) = spawn_mock_remote_node_with_state(
            Arc::clone(&auth),
            Arc::clone(&events),
            Arc::clone(&state),
        )
        .await;

        let pairing = auth.create_pairing(Some(addr.port())).expect("create pairing");
        let (_dev, token) = auth
            .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
            .expect("consume pairing");
        let store = RemoteNodeStore::new(dir.nodes_path());
        let node = store
            .add_node("Mirror VPS".to_string(), format!("http://{addr}"), token)
            .await
            .expect("add node");
        store.connect_node(node.id.clone()).await.expect("connect");

        tokio::time::timeout(Duration::from_secs(5), async {
            while state.mirror_push_count.load(Ordering::SeqCst) == 0
                || state.mirror_drain_count.load(Ordering::SeqCst) == 0
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .expect("initial mirror push and proposal drain on connect");

        let pushes_after_connect = state.mirror_push_count.load(Ordering::SeqCst);
        let noop_status = store
            .sync_context_mirror_for_node(node.id.clone(), false)
            .await
            .expect("deduped non-forced sync");
        assert!(noop_status.skipped_no_op);
        assert_eq!(state.mirror_push_count.load(Ordering::SeqCst), pushes_after_connect);

        let forced_status = store
            .sync_context_mirror_for_node(node.id.clone(), true)
            .await
            .expect("forced sync");
        assert!(!forced_status.skipped_no_op);
        assert_eq!(
            state.mirror_push_count.load(Ordering::SeqCst),
            pushes_after_connect + 1
        );

        store.shutdown_all_sessions();
        server_task.abort();
    }
}
