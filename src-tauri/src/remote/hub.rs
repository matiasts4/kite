use crate::remote::auth::{host_name, now_unix_ms};
use crate::remote::rpc::{
    opt_str, req_str, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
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
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HubNodeDigest {
    pub node_id: String,
    pub name: String,
    pub base_url: String,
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
        json!({
            "isHub": guard.is_hub,
            "revision": guard.revision,
            "hostOs": host_os,
            "canHostHub": can_host_hub,
            "promotedAtMs": guard.promoted_at_ms,
            "hostMovedTo": guard.host_moved_to,
            "sharedNodeCount": guard.nodes.iter().filter(|n| !n.removed).count(),
        })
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
            let local_digest = HubNodeDigest {
                node_id: "self".to_string(),
                name: host_name(),
                base_url: "local".to_string(),
                host_os: Some(std::env::consts::OS.to_string()),
                reachable: true,
                last_seen_unix_ms: Some(now),
                live_run_count: 0,
                pending_approval_count: 0,
                error_count: 0,
                workspace_count: 0,
                threads: Vec::new(),
                approvals: Vec::new(),
            };
            let peer_nodes = crate::remote::client::remote_node_list()
                .await
                .unwrap_or_default();
            let peer_digests = peer_nodes
                .into_iter()
                .map(|node| {
                    let reachable = node.status.eq_ignore_ascii_case("connected");
                    HubNodeDigest {
                        node_id: node.id,
                        name: node.name,
                        base_url: node.base_url,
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
                    }
                })
                .collect();
            let hub_state = global_hub_store().state_snapshot();
            let mut snapshot = HubStore::build_snapshot(local_digest, peer_digests, now);
            if let Some(obj) = snapshot.as_object_mut() {
                obj.insert("isHub".to_string(), json!(hub_state.is_hub));
                obj.insert("revision".to_string(), json!(hub_state.revision));
            }
            Ok(snapshot)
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
