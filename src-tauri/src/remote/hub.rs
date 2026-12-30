use crate::remote::auth::{host_name, now_unix_ms};
use crate::remote::rpc::{
    opt_str, req_str, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

pub const PEER_STALE_AFTER_MS: i64 = 120_000;
const MAX_CHECKED_IN_PEERS: usize = 32;
const MAX_PEER_CANDIDATE_URLS: usize = 8;
const MAX_PEER_THREADS: usize = 20;
const MAX_PEER_APPROVALS: usize = 20;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SharedNodeEntry {
    pub id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_os: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub role_hint: Option<String>,
    #[serde(default)]
    pub updated_at_ms: i64,
    #[serde(default)]
    pub removed: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PeerCheckinRecord {
    pub node_id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidate_urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_os: Option<String>,
    #[serde(default)]
    pub online: bool,
    #[serde(default)]
    pub last_seen_unix_ms: i64,
    #[serde(default)]
    pub live_run_count: usize,
    #[serde(default)]
    pub pending_approval_count: usize,
    #[serde(default)]
    pub error_count: usize,
    #[serde(default)]
    pub workspace_count: usize,
    #[serde(default)]
    pub threads: Vec<Value>,
    #[serde(default)]
    pub approvals: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct HubRoleState {
    pub is_hub: bool,
    pub revision: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub promoted_at_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_moved_to: Option<String>,
    #[serde(default)]
    pub nodes: Vec<SharedNodeEntry>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub checked_in_peers: Vec<PeerCheckinRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubNodeDigest {
    pub node_id: String,
    pub name: String,
    pub base_url: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub candidate_urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub host_os: Option<String>,
    pub reachable: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_seen_unix_ms: Option<i64>,
    pub live_run_count: usize,
    pub pending_approval_count: usize,
    pub error_count: usize,
    pub workspace_count: usize,
    #[serde(default)]
    pub threads: Vec<Value>,
    #[serde(default)]
    pub approvals: Vec<Value>,
}

/// Validates whether the given host OS is eligible to serve as an always-on Hub.
/// Windows desktops sleep or sign out and cannot host an always-on Hub.
pub fn can_host_hub_on_os(os: &str) -> Result<(), &'static str> {
    if os.trim().eq_ignore_ascii_case("windows") {
        Err("windows_cannot_host_hub")
    } else {
        Ok(())
    }
}

fn entry_fields_match(a: &SharedNodeEntry, b: &SharedNodeEntry) -> bool {
    a.name == b.name
        && a.base_url == b.base_url
        && a.host_os == b.host_os
        && a.role_hint == b.role_hint
        && a.removed == b.removed
}

fn pick_winner<'a>(local: &'a SharedNodeEntry, hub: &'a SharedNodeEntry) -> &'a SharedNodeEntry {
    if local.updated_at_ms > hub.updated_at_ms {
        local
    } else {
        // Tie-break deterministically in favor of Hub.
        hub
    }
}

/// Deterministically reconciles offline shared-node edits across base, local, and hub snapshots.
pub fn merge_shared_nodes(
    base: &[SharedNodeEntry],
    local: &[SharedNodeEntry],
    hub: &[SharedNodeEntry],
) -> Vec<SharedNodeEntry> {
    let base_map: HashMap<&str, &SharedNodeEntry> =
        base.iter().map(|e| (e.id.as_str(), e)).collect();
    let local_map: HashMap<&str, &SharedNodeEntry> =
        local.iter().map(|e| (e.id.as_str(), e)).collect();
    let hub_map: HashMap<&str, &SharedNodeEntry> =
        hub.iter().map(|e| (e.id.as_str(), e)).collect();

    let mut all_ids = BTreeSet::new();
    for id in base_map.keys().chain(local_map.keys()).chain(hub_map.keys()) {
        all_ids.insert(*id);
    }

    let mut merged = Vec::new();
    for id in all_ids {
        let b = base_map.get(id).copied();
        let l = local_map.get(id).copied();
        let h = hub_map.get(id).copied();

        let chosen: Option<SharedNodeEntry> = match (b, l, h) {
            (None, Some(loc), None) => (!loc.removed).then(|| loc.clone()),
            (None, None, Some(hub_e)) => (!hub_e.removed).then(|| hub_e.clone()),
            (None, Some(loc), Some(hub_e)) => {
                let winner = pick_winner(loc, hub_e);
                (!winner.removed).then(|| winner.clone())
            }
            (Some(_), None, None) => None,
            (Some(base_e), None, Some(hub_e)) => {
                // Local removed the node. Keep only if Hub modified it concurrently.
                if entry_fields_match(hub_e, base_e) || hub_e.removed {
                    None
                } else {
                    Some(hub_e.clone())
                }
            }
            (Some(base_e), Some(loc), None) => {
                // Hub removed the node. Keep only if Local modified it concurrently.
                if entry_fields_match(loc, base_e) || loc.removed {
                    None
                } else {
                    Some(loc.clone())
                }
            }
            (Some(base_e), Some(loc), Some(hub_e)) => {
                let loc_changed = !entry_fields_match(loc, base_e);
                let hub_changed = !entry_fields_match(hub_e, base_e);
                let winner = match (loc_changed, hub_changed) {
                    (false, false) => hub_e,
                    (true, false) => loc,
                    (false, true) => hub_e,
                    (true, true) => pick_winner(loc, hub_e),
                };
                (!winner.removed).then(|| winner.clone())
            }
            (None, None, None) => None,
        };

        if let Some(entry) = chosen {
            merged.push(entry);
        }
    }
    merged
}

pub fn default_hub_state_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("hub-state.json")
}

fn load_hub_state(path: &Path) -> HubRoleState {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return HubRoleState::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_hub_state_atomic(path: &Path, state: &HubRoleState) -> Result<(), RpcError> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| RpcError::internal(format!("Failed to create hub state dir: {e}")))?;
    }
    let tmp_path = path.with_extension("json.tmp");
    let serialized = serde_json::to_string_pretty(state)
        .map_err(|e| RpcError::internal(format!("Failed to serialize hub state: {e}")))?;
    std::fs::write(&tmp_path, serialized)
        .map_err(|e| RpcError::internal(format!("Failed to write hub state temp file: {e}")))?;
    std::fs::rename(&tmp_path, path)
        .map_err(|e| RpcError::internal(format!("Failed to commit hub state file: {e}")))?;
    Ok(())
}

pub struct HubStore {
    path: PathBuf,
    state: Mutex<HubRoleState>,
}

impl HubStore {
    pub fn new(path: PathBuf) -> Self {
        let initial = load_hub_state(&path);
        Self {
            path,
            state: Mutex::new(initial),
        }
    }

    pub fn state_snapshot(&self) -> HubRoleState {
        self.state
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn status(&self) -> Value {
        let host_os = std::env::consts::OS;
        let can_host_hub = can_host_hub_on_os(host_os).is_ok();
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let active_relay_nodes = crate::remote::relay::global_relay_registry().active_node_ids();
        json!({
            "isHub": guard.is_hub,
            "revision": guard.revision,
            "hostOs": host_os,
            "canHostHub": can_host_hub,
            "promotedAtMs": guard.promoted_at_ms,
            "hostMovedTo": guard.host_moved_to,
            "sharedNodeCount": guard.nodes.iter().filter(|n| !n.removed).count(),
            "checkedInPeerCount": guard.checked_in_peers.len(),
            "activeRelayNodes": active_relay_nodes,
        })
    }

    pub fn record_peer_checkin(
        &self,
        mut record: PeerCheckinRecord,
        now_ms: i64,
    ) -> Result<HubNodeDigest, RpcError> {
        let node_id = record.node_id.trim().to_string();
        if node_id.is_empty()
            || node_id.eq_ignore_ascii_case("self")
            || node_id.eq_ignore_ascii_case("local")
            || node_id.len() > 128
        {
            return Err(RpcError::invalid_params(
                "Invalid peer nodeId for hub.peer_checkin.",
            ));
        }
        record.node_id = node_id;
        record.name = record.name.trim().chars().take(120).collect();
        if record.name.is_empty() {
            record.name = record.node_id.clone();
        }
        record.candidate_urls = sanitize_peer_urls(&record.candidate_urls);
        let clean_base = sanitize_single_peer_url(&record.base_url)
            .or_else(|| record.candidate_urls.first().cloned())
            .unwrap_or_default();
        if !clean_base.is_empty()
            && !record
                .candidate_urls
                .iter()
                .any(|u| u.eq_ignore_ascii_case(&clean_base))
        {
            record.candidate_urls.insert(0, clean_base.clone());
            record.candidate_urls.truncate(MAX_PEER_CANDIDATE_URLS);
        }
        record.base_url = clean_base;
        record.threads.truncate(MAX_PEER_THREADS);
        record.approvals.truncate(MAX_PEER_APPROVALS);
        record.last_seen_unix_ms = now_ms;

        let digest = peer_record_to_digest(&record, now_ms);
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard
            .checked_in_peers
            .iter_mut()
            .find(|p| p.node_id == record.node_id)
        {
            *existing = record;
        } else {
            guard.checked_in_peers.push(record);
            if guard.checked_in_peers.len() > MAX_CHECKED_IN_PEERS {
                guard
                    .checked_in_peers
                    .sort_by_key(|p| std::cmp::Reverse(p.last_seen_unix_ms));
                guard.checked_in_peers.truncate(MAX_CHECKED_IN_PEERS);
            }
        }
        save_hub_state_atomic(&self.path, &guard)?;
        Ok(digest)
    }

    pub fn mark_peer_offline(&self, node_id: &str, now_ms: i64) -> Result<bool, RpcError> {
        let trimmed = node_id.trim();
        if trimmed.is_empty() {
            return Err(RpcError::invalid_params("nodeId is required."));
        }
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        let Some(existing) = guard
            .checked_in_peers
            .iter_mut()
            .find(|p| p.node_id == trimmed)
        else {
            return Ok(false);
        };
        existing.online = false;
        if existing.last_seen_unix_ms <= 0 {
            existing.last_seen_unix_ms = now_ms;
        }
        save_hub_state_atomic(&self.path, &guard)?;
        Ok(true)
    }

    pub fn peer_digests_at(&self, now_ms: i64) -> Vec<HubNodeDigest> {
        let guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .checked_in_peers
            .iter()
            .map(|peer| peer_record_to_digest(peer, now_ms))
            .collect()
    }

    pub fn promote(
        &self,
        os: &str,
        initial_nodes: Option<Vec<SharedNodeEntry>>,
        now_ms: i64,
    ) -> Result<HubRoleState, RpcError> {
        if let Err(code) = can_host_hub_on_os(os) {
            return Err(RpcError::new(
                code,
                "Windows nodes cannot host an always-on Hub. Promote a Linux or macOS node instead.",
            ));
        }
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.is_hub = true;
        guard.promoted_at_ms = Some(now_ms);
        guard.host_moved_to = None;
        if let Some(incoming) = initial_nodes {
            guard.nodes = merge_shared_nodes(&[], &incoming, &guard.nodes);
        }
        guard.revision = guard.revision.saturating_add(1);
        save_hub_state_atomic(&self.path, &guard)?;
        Ok(guard.clone())
    }

    pub fn step_down(
        &self,
        moved_to: Option<String>,
        _now_ms: i64,
    ) -> Result<HubRoleState, RpcError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        guard.is_hub = false;
        guard.host_moved_to = moved_to
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        guard.revision = guard.revision.saturating_add(1);
        save_hub_state_atomic(&self.path, &guard)?;
        Ok(guard.clone())
    }

    pub fn put_nodes(
        &self,
        expected_revision: u64,
        incoming: Vec<SharedNodeEntry>,
        base: Option<Vec<SharedNodeEntry>>,
        _now_ms: i64,
    ) -> Result<HubRoleState, RpcError> {
        let mut guard = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(base_nodes) = base {
            guard.nodes = merge_shared_nodes(&base_nodes, &incoming, &guard.nodes);
        } else {
            if expected_revision != guard.revision {
                return Err(RpcError::new(
                    "revision_conflict",
                    format!(
                        "Hub revision conflict: expected {expected_revision}, current is {}.",
                        guard.revision
                    ),
                ));
            }
            guard.nodes = incoming.into_iter().filter(|n| !n.removed).collect();
        }
        guard.revision = guard.revision.saturating_add(1);
        save_hub_state_atomic(&self.path, &guard)?;
        Ok(guard.clone())
    }

    pub fn build_snapshot(
        local_digest: HubNodeDigest,
        peer_digests: Vec<HubNodeDigest>,
        now_ms: i64,
    ) -> Value {
        let mut nodes = Vec::with_capacity(1 + peer_digests.len());
        nodes.push(normalize_digest(local_digest));
        for peer in peer_digests {
            nodes.push(normalize_digest(peer));
        }

        let reachable_nodes = nodes.iter().filter(|n| n.reachable).count();
        let total_live_runs: usize = nodes.iter().map(|n| n.live_run_count).sum();
        let total_pending_approvals: usize = nodes.iter().map(|n| n.pending_approval_count).sum();
        let total_errors: usize = nodes.iter().map(|n| n.error_count).sum();
        let total_workspaces: usize = nodes.iter().map(|n| n.workspace_count).sum();

        json!({
            "generatedAtMs": now_ms,
            "generatedAtUnixMs": now_ms,
            "totalNodes": nodes.len(),
            "reachableNodes": reachable_nodes,
            "totalLiveRuns": total_live_runs,
            "totalPendingApprovals": total_pending_approvals,
            "totalErrors": total_errors,
            "totalWorkspaces": total_workspaces,
            "nodes": nodes,
        })
    }
}

fn sanitize_single_peer_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() || trimmed.len() > 256 {
        return None;
    }
    if trimmed.contains("/r/") {
        if let Ok(Some(valid_relay)) = crate::remote::relay::validate_relay_url(trimmed) {
            return Some(valid_relay);
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.starts_with("http://") || lower.starts_with("https://")) {
        return None;
    }
    // Reject embedded credentials or whitespace/control chars in peer URLs.
    if trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let after_scheme = trimmed.split_once("://")?.1;
    let authority = after_scheme.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    Some(trimmed.to_string())
}

fn sanitize_peer_urls(raw_urls: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in raw_urls {
        if out.len() >= MAX_PEER_CANDIDATE_URLS {
            break;
        }
        if let Some(clean) = sanitize_single_peer_url(raw) {
            if !out.iter().any(|u: &String| u.eq_ignore_ascii_case(&clean)) {
                out.push(clean);
            }
        }
    }
    out
}

fn peer_record_to_digest(peer: &PeerCheckinRecord, now_ms: i64) -> HubNodeDigest {
    let age_ms = now_ms.saturating_sub(peer.last_seen_unix_ms);
    let reachable = peer.online && peer.last_seen_unix_ms > 0 && age_ms <= PEER_STALE_AFTER_MS;
    normalize_digest(HubNodeDigest {
        node_id: peer.node_id.clone(),
        name: peer.name.clone(),
        base_url: peer.base_url.clone(),
        candidate_urls: peer.candidate_urls.clone(),
        host_os: peer.host_os.clone(),
        reachable,
        last_seen_unix_ms: (peer.last_seen_unix_ms > 0).then_some(peer.last_seen_unix_ms),
        live_run_count: if reachable { peer.live_run_count } else { 0 },
        pending_approval_count: peer.pending_approval_count,
        error_count: peer.error_count,
        workspace_count: peer.workspace_count,
        threads: peer.threads.clone(),
        approvals: peer.approvals.clone(),
    })
}

pub fn stable_local_peer_node_id() -> String {
    let raw = host_name();
    let slug: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '-'
            }
        })
        .collect::<String>()
        .trim_matches('-')
        .to_string();
    if slug.is_empty() {
        format!("peer-{}", std::env::consts::OS)
    } else {
        format!("peer-{slug}")
    }
}

pub async fn build_local_peer_checkin_params(online: bool) -> Value {
    let now = now_unix_ms();
    let digest = crate::remote::watch_digest::collect_local_hub_digest(now).await;
    let candidate_urls = sanitize_peer_urls(&crate::remote::current_candidate_urls());
    let preferred_base_url = candidate_urls
        .iter()
        .find(|u| {
            let l = u.to_ascii_lowercase();
            !l.starts_with("http://127.0.0.1") && !l.starts_with("http://localhost")
        })
        .or_else(|| candidate_urls.first())
        .cloned()
        .unwrap_or_default();
    let public_relay_url = crate::remote::relay_client::active_public_relay_url();
    json!({
        "nodeId": stable_local_peer_node_id(),
        "name": digest.name,
        "baseUrl": preferred_base_url,
        "candidateUrls": candidate_urls,
        "publicRelayUrl": public_relay_url,
        "hostOs": std::env::consts::OS,
        "online": online,
        "liveRunCount": digest.live_run_count,
        "pendingApprovalCount": digest.pending_approval_count,
        "errorCount": digest.error_count,
        "workspaceCount": digest.workspace_count,
        "threads": digest.threads,
        "approvals": digest.approvals,
    })
}

fn normalize_digest(mut digest: HubNodeDigest) -> HubNodeDigest {
    if !digest.reachable {
        digest.live_run_count = 0;
        for thread in &mut digest.threads {
            if let Some(obj) = thread.as_object_mut() {
                let is_live = obj
                    .get("status")
                    .and_then(Value::as_str)
                    .map(|s| {
                        matches!(
                            s.to_ascii_lowercase().as_str(),
                            "running" | "working" | "queued" | "in_progress"
                        )
                    })
                    .unwrap_or(false);
                if is_live {
                    obj.insert("status".to_string(), json!("offline"));
                }
                if !obj.contains_key("lastSeenUnixMs") {
                    if let Some(last_seen) = digest.last_seen_unix_ms {
                        obj.insert("lastSeenUnixMs".to_string(), json!(last_seen));
                    }
                }
            }
        }
    }
    digest
}

pub fn global_hub_store() -> &'static HubStore {
    static STORE: OnceLock<HubStore> = OnceLock::new();
    STORE.get_or_init(|| HubStore::new(default_hub_state_path()))
}

pub const HUB_RPC_REGISTRY: &[RpcMethodSpec] = &[
    RpcMethodSpec {
        method: "hub.status",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "hub.promote",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Admin,
    },
    RpcMethodSpec {
        method: "hub.step_down",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Admin,
    },
    RpcMethodSpec {
        method: "hub.nodes.get",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "hub.nodes.put",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Admin,
    },
    RpcMethodSpec {
        method: "hub.snapshot",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "hub.route",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "hub.peer_checkin",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
    RpcMethodSpec {
        method: "hub.peer_offline",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Steer,
    },
];

pub fn find_hub_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    HUB_RPC_REGISTRY.iter().find(|spec| spec.method == method)
}

pub async fn handle_hub_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "hub.status" => Ok(global_hub_store().status()),
        "hub.promote" => {
            let initial_nodes = params
                .get("nodes")
                .filter(|v| !v.is_null())
                .map(|v| serde_json::from_value::<Vec<SharedNodeEntry>>(v.clone()))
                .transpose()
                .map_err(|e| RpcError::invalid_params(format!("Invalid nodes payload: {e}")))?;
            let state = global_hub_store().promote(std::env::consts::OS, initial_nodes, now_unix_ms())?;
            serde_json::to_value(state).map_err(|e| RpcError::internal(e.to_string()))
        }
        "hub.step_down" => {
            let moved_to = opt_str(&params, "hostMovedTo").or_else(|| opt_str(&params, "movedTo"));
            let state = global_hub_store().step_down(moved_to, now_unix_ms())?;
            serde_json::to_value(state).map_err(|e| RpcError::internal(e.to_string()))
        }
        "hub.nodes.get" => {
            let state = global_hub_store().state_snapshot();
            Ok(json!({
                "revision": state.revision,
                "nodes": state.nodes,
            }))
        }
        "hub.nodes.put" => {
            let expected_revision = params
                .get("expectedRevision")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let incoming: Vec<SharedNodeEntry> = params
                .get("nodes")
                .cloned()
                .ok_or_else(|| RpcError::invalid_params("nodes is required."))
                .and_then(|v| {
                    serde_json::from_value(v)
                        .map_err(|e| RpcError::invalid_params(format!("Invalid nodes: {e}")))
                })?;
            let base = params
                .get("base")
                .filter(|v| !v.is_null())
                .map(|v| serde_json::from_value::<Vec<SharedNodeEntry>>(v.clone()))
                .transpose()
                .map_err(|e| RpcError::invalid_params(format!("Invalid base nodes: {e}")))?;
            let state =
                global_hub_store().put_nodes(expected_revision, incoming, base, now_unix_ms())?;
            serde_json::to_value(state).map_err(|e| RpcError::internal(e.to_string()))
        }
        "hub.snapshot" => {
            let now = now_unix_ms();
            let local_digest = crate::remote::watch_digest::collect_local_hub_digest(now).await;
            let (peer_digests, hub_state) = collect_peer_digests_with_relay(now).await;
            let mut snapshot = HubStore::build_snapshot(local_digest, peer_digests, now);
            if let Some(obj) = snapshot.as_object_mut() {
                obj.insert("isHub".to_string(), json!(hub_state.is_hub));
                obj.insert("revision".to_string(), json!(hub_state.revision));
            }
            Ok(snapshot)
        }
        "hub.peer_checkin" => {
            let node_id = req_str(&params, "nodeId")?;
            let name = opt_str(&params, "name").unwrap_or_else(|| node_id.clone());
            let base_url = opt_str(&params, "baseUrl").unwrap_or_default();
            let candidate_urls: Vec<String> = params
                .get("candidateUrls")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let host_os = opt_str(&params, "hostOs");
            let online = params
                .get("online")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let live_run_count = params
                .get("liveRunCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let pending_approval_count = params
                .get("pendingApprovalCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let error_count = params
                .get("errorCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let workspace_count = params
                .get("workspaceCount")
                .and_then(Value::as_u64)
                .unwrap_or(0) as usize;
            let threads = params
                .get("threads")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let approvals = params
                .get("approvals")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let now = now_unix_ms();
            let digest = global_hub_store().record_peer_checkin(
                PeerCheckinRecord {
                    node_id,
                    name,
                    base_url,
                    candidate_urls,
                    host_os,
                    online,
                    last_seen_unix_ms: now,
                    live_run_count,
                    pending_approval_count,
                    error_count,
                    workspace_count,
                    threads,
                    approvals,
                },
                now,
            )?;
            serde_json::to_value(digest).map_err(|e| RpcError::internal(e.to_string()))
        }
        "hub.peer_offline" => {
            let node_id = req_str(&params, "nodeId")?;
            let found = global_hub_store().mark_peer_offline(&node_id, now_unix_ms())?;
            Ok(json!({ "ok": true, "nodeId": node_id, "updated": found }))
        }
        "hub.route" => {
            let target_node_id = req_str(&params, "targetNodeId")?;
            let target_method = req_str(&params, "method")?;
            if target_method == "hub.route" || target_method.starts_with("hub.route.") {
                return Err(RpcError::invalid_params(
                    "Nested hub.route calls are not allowed.",
                ));
            }
            let target_params = params.get("params").cloned().unwrap_or_else(|| json!({}));
            if target_node_id == "self" || target_node_id == "local" {
                Box::pin(crate::remote::rpc::dispatch_method(
                    ctx,
                    &target_method,
                    target_params,
                ))
                .await
            } else {
                let Some(spec) = crate::remote::rpc::find_rpc_method_spec(&target_method) else {
                    return Err(RpcError::new(
                        "method_not_found",
                        format!("Unknown target RPC method '{target_method}'."),
                    ));
                };
                crate::remote::rpc::enforce_device_scope(ctx, &target_method, spec.required_scope)?;
                crate::remote::client::remote_node_rpc(
                    target_node_id,
                    target_method,
                    Some(target_params),
                )
                .await
                .map_err(|e| RpcError::new("route_failed", e))
            }
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown hub RPC method '{method}'."),
        )),
    }
}

pub(crate) async fn collect_peer_digests_with_relay(now: i64) -> (Vec<HubNodeDigest>, HubRoleState) {
    let mut peer_digests = global_hub_store().peer_digests_at(now);
    let peer_nodes = crate::remote::client::remote_node_list()
        .await
        .unwrap_or_default();
    for node in peer_nodes {
        let norm_url = node.base_url.trim().trim_end_matches('/').to_ascii_lowercase();
        let already_present = peer_digests.iter().any(|p| {
            p.node_id == node.id
                || (!norm_url.is_empty()
                    && p.base_url.trim().trim_end_matches('/').to_ascii_lowercase() == norm_url)
        });
        if already_present {
            continue;
        }
        let reachable = node.status.eq_ignore_ascii_case("connected");
        peer_digests.push(HubNodeDigest {
            node_id: node.id,
            name: node.name,
            base_url: node.base_url.clone(),
            candidate_urls: sanitize_peer_urls(&[node.base_url]),
            host_os: node.host_profile.map(|p| p.os),
            reachable,
            last_seen_unix_ms: node.last_connected_at_unix_ms.map(|v| v as i64),
            live_run_count: if reachable {
                node.live_run_count.unwrap_or(0)
            } else {
                0
            },
            pending_approval_count: node.pending_approval_count.unwrap_or(0),
            error_count: usize::from(node.last_error.is_some()),
            workspace_count: node.workspace_count.unwrap_or(0),
            threads: Vec::new(),
            approvals: Vec::new(),
        });
    }
    let hub_state = global_hub_store().state_snapshot();
    let hub_public_url = crate::remote::runtime().auth.config_snapshot().public_url;
    let relay_registry = crate::remote::relay::global_relay_registry();
    for peer in &mut peer_digests {
        if relay_registry.has_active_tunnel(&peer.node_id) {
            peer.reachable = true;
            if let Some(ref pub_url) = hub_public_url {
                let raw_relay = format!("{}/r/{}", pub_url.trim_end_matches('/'), peer.node_id);
                if let Ok(Some(relay_url)) = crate::remote::relay::validate_relay_url(&raw_relay) {
                    if !peer
                        .candidate_urls
                        .iter()
                        .any(|u| u.eq_ignore_ascii_case(&relay_url))
                    {
                        peer.candidate_urls.insert(0, relay_url);
                    }
                }
            }
        }
    }
    (peer_digests, hub_state)
}

pub(crate) async fn hub_peers_http_payload() -> Value {
    let now = now_unix_ms();
    let (peers, hub_state) = collect_peer_digests_with_relay(now).await;
    json!({
        "ok": true,
        "isHub": hub_state.is_hub,
        "generatedAtUnixMs": now,
        "peers": peers,
    })
}
