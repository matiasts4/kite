use crate::remote::auth::RemoteGatewayConfig;
use crate::remote::push::write_private_json_atomic;
use crate::remote::rpc::{
    RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec, RpcScopeRequirement,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteSyncPolicy {
    #[serde(default)]
    pub remote_control_enabled: bool,
    #[serde(default = "default_true")]
    pub auto_connect_remote_nodes: bool,
    #[serde(default = "default_true")]
    pub background_context_sync: bool,
    #[serde(default = "default_true")]
    pub background_memory_sync: bool,
    #[serde(default)]
    pub migrated_from_existing: bool,
}

impl Default for RemoteSyncPolicy {
    fn default() -> Self {
        Self {
            remote_control_enabled: false,
            auto_connect_remote_nodes: true,
            background_context_sync: true,
            background_memory_sync: true,
            migrated_from_existing: false,
        }
    }
}

pub fn default_policy_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("remote-sync-policy.json")
}

pub fn save_policy(path: &Path, policy: &RemoteSyncPolicy) -> Result<(), String> {
    write_private_json_atomic(path, policy)
}

/// Loads an existing sync policy or runs the one-time always-on preservation migration.
pub fn load_or_migrate_policy(
    path: &Path,
    existing_gateway_enabled: bool,
    existing_has_paired_nodes: bool,
) -> RemoteSyncPolicy {
    if path.exists() {
        if let Ok(raw) = std::fs::read_to_string(path) {
            if let Ok(parsed) = serde_json::from_str::<RemoteSyncPolicy>(&raw) {
                return parsed;
            }
        }
        return RemoteSyncPolicy::default();
    }

    let policy = if existing_gateway_enabled || existing_has_paired_nodes {
        RemoteSyncPolicy {
            remote_control_enabled: true,
            auto_connect_remote_nodes: true,
            background_context_sync: true,
            background_memory_sync: true,
            migrated_from_existing: true,
        }
    } else {
        RemoteSyncPolicy::default()
    };
    let _ = save_policy(path, &policy);
    policy
}

pub struct RemoteSyncPolicyStore {
    path: PathBuf,
    policy: Mutex<RemoteSyncPolicy>,
    remote_control_enabled: AtomicBool,
    auto_connect_remote_nodes: AtomicBool,
    background_context_sync: AtomicBool,
    background_memory_sync: AtomicBool,
}

impl RemoteSyncPolicyStore {
    pub fn new(path: PathBuf, initial: RemoteSyncPolicy) -> Self {
        Self {
            path,
            remote_control_enabled: AtomicBool::new(initial.remote_control_enabled),
            auto_connect_remote_nodes: AtomicBool::new(initial.auto_connect_remote_nodes),
            background_context_sync: AtomicBool::new(initial.background_context_sync),
            background_memory_sync: AtomicBool::new(initial.background_memory_sync),
            policy: Mutex::new(initial),
        }
    }

    fn refresh_atomics(&self, policy: &RemoteSyncPolicy) {
        self.remote_control_enabled
            .store(policy.remote_control_enabled, Ordering::SeqCst);
        self.auto_connect_remote_nodes
            .store(policy.auto_connect_remote_nodes, Ordering::SeqCst);
        self.background_context_sync
            .store(policy.background_context_sync, Ordering::SeqCst);
        self.background_memory_sync
            .store(policy.background_memory_sync, Ordering::SeqCst);
    }

    pub fn snapshot(&self) -> RemoteSyncPolicy {
        self.policy
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn update_local(
        &self,
        remote_control_enabled: Option<bool>,
        auto_connect_remote_nodes: Option<bool>,
        background_context_sync: Option<bool>,
        background_memory_sync: Option<bool>,
    ) -> Result<(RemoteSyncPolicy, RemoteSyncPolicy), String> {
        let mut guard = self.policy.lock().unwrap_or_else(|e| e.into_inner());
        let prev = guard.clone();
        let mut next = prev.clone();
        if let Some(v) = remote_control_enabled {
            next.remote_control_enabled = v;
        }
        if let Some(v) = auto_connect_remote_nodes {
            next.auto_connect_remote_nodes = v;
        }
        if let Some(v) = background_context_sync {
            next.background_context_sync = v;
        }
        if let Some(v) = background_memory_sync {
            next.background_memory_sync = v;
        }
        if next != prev {
            save_policy(&self.path, &next)?;
            *guard = next.clone();
            self.refresh_atomics(&next);
        }
        Ok((prev, next))
    }

    pub fn is_remote_control_enabled(&self) -> bool {
        self.remote_control_enabled.load(Ordering::Relaxed)
    }

    pub fn is_auto_connect_remote_nodes_enabled(&self) -> bool {
        self.is_remote_control_enabled() && self.auto_connect_remote_nodes.load(Ordering::Relaxed)
    }

    pub fn is_background_context_sync_enabled(&self) -> bool {
        self.is_remote_control_enabled() && self.background_context_sync.load(Ordering::Relaxed)
    }

    pub fn is_background_memory_sync_enabled(&self) -> bool {
        self.is_remote_control_enabled() && self.background_memory_sync.load(Ordering::Relaxed)
    }
}

static SYNC_POLICY_STORE: OnceLock<RemoteSyncPolicyStore> = OnceLock::new();

fn detect_existing_gateway_enabled() -> bool {
    let gateway_path = crate::persist::roaming_app_dir().join("remote-gateway.json");
    std::fs::read_to_string(gateway_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<RemoteGatewayConfig>(&raw).ok())
        .is_some_and(|cfg| cfg.enabled)
}

fn detect_existing_has_paired_nodes() -> bool {
    !crate::remote::client::shared_remote_node_store()
        .list_nodes()
        .is_empty()
}

pub fn global_sync_policy_store() -> &'static RemoteSyncPolicyStore {
    SYNC_POLICY_STORE.get_or_init(|| {
        let path = default_policy_path();
        let initial = load_or_migrate_policy(
            &path,
            detect_existing_gateway_enabled(),
            detect_existing_has_paired_nodes(),
        );
        RemoteSyncPolicyStore::new(path, initial)
    })
}

pub fn is_remote_control_enabled() -> bool {
    global_sync_policy_store().is_remote_control_enabled()
}

pub fn is_auto_connect_remote_nodes_enabled() -> bool {
    global_sync_policy_store().is_auto_connect_remote_nodes_enabled()
}

pub fn is_background_context_sync_enabled() -> bool {
    global_sync_policy_store().is_background_context_sync_enabled()
}

pub fn is_background_memory_sync_enabled() -> bool {
    global_sync_policy_store().is_background_memory_sync_enabled()
}

async fn apply_side_effects(prev: &RemoteSyncPolicy, next: &RemoteSyncPolicy) {
    if next.remote_control_enabled != prev.remote_control_enabled {
        let enabled = next.remote_control_enabled;
        let daemon_synced = tokio::task::spawn_blocking(move || {
            crate::core_daemon::send_core_daemon_rpc(
                "remote.gateway.sync",
                Some(json!({ "enabled": enabled })),
            )
            .is_ok()
        })
        .await
        .unwrap_or(false);

        if daemon_synced {
            let _ = crate::remote::persist_gateway_enabled_only(enabled);
        } else if let Err(err) = crate::remote::remote_gateway_configure(
            Some(enabled),
            None,
            None,
            Some(enabled),
            None,
            None,
        )
        .await
        {
            crate::logger::log_trace(&format!(
                "remote_sync_policy: remote_gateway_configure({enabled}) failed: {err}"
            ));
        }

        if enabled {
            if next.auto_connect_remote_nodes {
                crate::remote::start_auto_connect_remote_nodes();
            }
        } else {
            crate::remote::shutdown_remote_node_sessions();
        }
        if let Some(app) = crate::get_app_handle() {
            use tauri::Emitter;
            let _ = app.emit(
                "kite:remote-control-changed",
                json!({ "remoteControlEnabled": enabled }),
            );
        }
    } else if next.auto_connect_remote_nodes != prev.auto_connect_remote_nodes {
        if next.auto_connect_remote_nodes {
            if next.remote_control_enabled {
                crate::remote::start_auto_connect_remote_nodes();
            }
        } else {
            crate::remote::shutdown_remote_node_sessions();
        }
    }
}

pub async fn apply_policy_change(
    remote_control_enabled: Option<bool>,
    auto_connect_remote_nodes: Option<bool>,
    background_context_sync: Option<bool>,
    background_memory_sync: Option<bool>,
) -> Result<RemoteSyncPolicy, String> {
    let store = global_sync_policy_store();
    let (prev, next) = store.update_local(
        remote_control_enabled,
        auto_connect_remote_nodes,
        background_context_sync,
        background_memory_sync,
    )?;
    apply_side_effects(&prev, &next).await;
    Ok(next)
}

#[tauri::command]
pub async fn remote_sync_policy_get() -> RemoteSyncPolicy {
    global_sync_policy_store().snapshot()
}

#[tauri::command]
pub async fn remote_sync_policy_set(
    remote_control_enabled: Option<bool>,
    auto_connect_remote_nodes: Option<bool>,
    background_context_sync: Option<bool>,
    background_memory_sync: Option<bool>,
) -> Result<RemoteSyncPolicy, String> {
    apply_policy_change(
        remote_control_enabled,
        auto_connect_remote_nodes,
        background_context_sync,
        background_memory_sync,
    )
    .await
}

pub fn toggle_remote_control_from_tray() -> Result<bool, String> {
    let store = global_sync_policy_store();
    let next_enabled = !store.is_remote_control_enabled();
    if tokio::runtime::Handle::try_current().is_ok() {
        let (prev, next) = store.update_local(Some(next_enabled), None, None, None)?;
        let enabled = next.remote_control_enabled;
        tauri::async_runtime::spawn(async move {
            apply_side_effects(&prev, &next).await;
        });
        Ok(enabled)
    } else {
        let policy = tauri::async_runtime::block_on(apply_policy_change(
            Some(next_enabled),
            None,
            None,
            None,
        ))?;
        Ok(policy.remote_control_enabled)
    }
}

pub const SYNC_CONTROLS_RPC_REGISTRY: &[RpcMethodSpec] = &[
    RpcMethodSpec {
        method: "remote.sync_policy.get",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Observe,
    },
    RpcMethodSpec {
        method: "remote.sync_policy.set",
        desktop_policy: RpcDesktopPolicy::DesktopAllowed,
        required_scope: RpcScopeRequirement::Admin,
    },
];

pub fn find_sync_controls_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    SYNC_CONTROLS_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub async fn handle_sync_controls_rpc(
    _ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "remote.sync_policy.get" => {
            let policy = remote_sync_policy_get().await;
            serde_json::to_value(policy).map_err(|e| RpcError::internal(e.to_string()))
        }
        "remote.sync_policy.set" => {
            let remote_control_enabled = params.get("remoteControlEnabled").and_then(Value::as_bool);
            let auto_connect_remote_nodes = params
                .get("autoConnectRemoteNodes")
                .and_then(Value::as_bool);
            let background_context_sync =
                params.get("backgroundContextSync").and_then(Value::as_bool);
            let background_memory_sync =
                params.get("backgroundMemorySync").and_then(Value::as_bool);
            let (prev, next) = global_sync_policy_store()
                .update_local(
                    remote_control_enabled,
                    auto_connect_remote_nodes,
                    background_context_sync,
                    background_memory_sync,
                )
                .map_err(RpcError::internal)?;
            let next_for_bg = next.clone();
            std::thread::spawn(move || {
                tauri::async_runtime::block_on(apply_side_effects(&prev, &next_for_bg));
            });
            serde_json::to_value(next).map_err(|e| RpcError::internal(e.to_string()))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown sync controls RPC method: {method}"),
        )),
    }
}
