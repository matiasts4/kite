pub mod agent_cockpit_rpc;
pub mod auth;
pub mod budgets;
pub mod client;
pub mod config_sync;
pub mod context_mirror;
pub mod events;
pub mod file_preview;
pub mod gallery_sync;
pub mod host_profile;
pub mod hub;
pub mod lan;
pub mod lan_discovery;
pub mod media_detach;
pub mod memory_sync;
pub mod mobile_update;
pub mod notify;
pub mod preview_proxy;
pub mod push;
pub mod push_quota_rpc;
pub mod receipts;
pub mod relay;
pub mod relay_client;
pub mod rpc;
pub mod server;
pub mod session_lifecycle;
pub(crate) mod subagent_sync;
pub mod sync_controls;
pub mod tailscale;
pub mod terminal;
pub mod terminal_sanitize;
pub mod thread_transfer;
pub mod voice;
pub mod voice_watch_routing;
pub mod watch_digest;
pub mod ws_transport;
#[cfg(test)]
pub mod tests;
#[cfg(test)]
mod hub_tests;
#[cfg(test)]
mod media_detach_tests;
#[cfg(test)]
mod push_tests;
#[cfg(test)]
mod relay_tests;
#[cfg(test)]
mod sync_controls_tests;
#[cfg(test)]
mod terminal_tests;
#[cfg(test)]
mod watch_digest_tests;
#[cfg(test)]
mod ws_transport_tests;

pub use client::{
    remote_node_add, remote_node_bootstrap, remote_node_clone_workspace, remote_node_connect,
    remote_node_context_mirror_status, remote_node_disconnect, remote_node_fast_forward_workspace,
    remote_node_git_fetch, remote_node_git_pull, remote_node_list, remote_node_list_previews,
    remote_node_memory_sync_status, remote_node_pair, remote_node_pull_back_thread,
    remote_node_push_context_mirror, remote_node_receipts_summary, remote_node_remove,
    remote_node_rename_thread, remote_node_repo_freshness, remote_node_rpc,
    remote_node_set_auto_connect, remote_node_sync_config, remote_node_sync_memory,
    remote_node_transfer_thread, remote_node_update, schedule_context_mirror_sync_debounced,
    shutdown_remote_node_sessions, start_auto_connect_remote_nodes,
};
pub use memory_sync::schedule_memory_sync_debounced;

use auth::{AuthStore, PairedDeviceInfo, PairingInfo};
use events::RemoteEventBus;
use preview_proxy::PreviewSessionStore;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::sync::atomic::{AtomicBool, AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::watch;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteGatewayStatus {
    pub enabled: bool,
    pub running: bool,
    pub port: u16,
    pub bind_mode: String,
    pub auto_start: bool,
    pub public_url: Option<String>,
    pub tailscale_mode: String,
    pub protocol: String,
    pub host_name: String,
    pub primary_host: String,
    pub candidate_hosts: Vec<String>,
    pub candidate_urls: Vec<String>,
    pub connected_clients: usize,
    pub device_count: usize,
    pub pairing_active: bool,
    pub last_error: Option<String>,
    pub mobile_update: Value,
    pub tailscale: tailscale::TailscaleStatus,
    #[serde(default)]
    pub relay: relay_client::RemoteRelayStatus,
}

struct RunningServer {
    port: u16,
    bind_mode: String,
    shutdown_tx: watch::Sender<bool>,
    join_handle: tokio::task::JoinHandle<()>,
}

struct RemoteGatewayRuntime {
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    preview_sessions: Arc<PreviewSessionStore>,
    server_gate: tokio::sync::Mutex<Option<RunningServer>>,
    sync_shutdown: Mutex<Option<watch::Sender<bool>>>,
    actual_port: AtomicU16,
    last_error: Mutex<Option<String>>,
    realtime_bridge_installed: AtomicBool,
    headless_bridge_installed: AtomicBool,
    tauri_bridge_installed: AtomicBool,
}

static RUNTIME: OnceLock<Arc<RemoteGatewayRuntime>> = OnceLock::new();
static APP_LOCALE_IS_ES: AtomicBool = AtomicBool::new(false);
static AUTOMATIONS_DISABLED: AtomicBool = AtomicBool::new(false);

pub fn set_automations_disabled(disabled: bool) {
    AUTOMATIONS_DISABLED.store(disabled, Ordering::SeqCst);
}

pub fn is_automations_disabled() -> bool {
    if AUTOMATIONS_DISABLED.load(Ordering::SeqCst) {
        return true;
    }
    std::env::var("KITE_DISABLE_AUTOMATIONS")
        .ok()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"))
}

pub fn check_node_automations_allowed(node_id: &str) -> Result<(), String> {
    client::shared_remote_node_store().check_node_automations_allowed(node_id)
}

#[tauri::command]
pub fn remote_node_set_policy(
    node_id: String,
    allow_automations: bool,
) -> Result<client::RemoteNodeInfo, String> {
    client::shared_remote_node_store().set_node_policy(&node_id, allow_automations)
}

pub fn normalize_app_locale(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "es" => Ok("es"),
        "en" => Ok("en"),
        _ => Err(format!("Unsupported locale '{raw}'. Expected 'es' or 'en'.")),
    }
}

pub fn current_app_locale() -> String {
    if APP_LOCALE_IS_ES.load(Ordering::Relaxed) {
        "es".to_string()
    } else {
        "en".to_string()
    }
}

pub(crate) fn update_app_locale_state(locale: &str) -> Result<(String, bool), String> {
    let normalized = normalize_app_locale(locale)?;
    let next_is_es = normalized == "es";
    let prev_is_es = APP_LOCALE_IS_ES.swap(next_is_es, Ordering::SeqCst);
    Ok((normalized.to_string(), prev_is_es != next_is_es))
}

pub fn set_app_locale(locale: &str, source: &str) -> Result<String, String> {
    let (normalized, changed) = update_app_locale_state(locale)?;
    if changed {
        publish_remote_event(
            "system.locale_changed",
            json!({ "locale": normalized, "source": source }),
        );
    }
    Ok(normalized)
}

fn runtime() -> &'static Arc<RemoteGatewayRuntime> {
    RUNTIME.get_or_init(|| {
        Arc::new(RemoteGatewayRuntime {
            auth: Arc::new(AuthStore::new(AuthStore::default_path())),
            events: RemoteEventBus::new(),
            preview_sessions: Arc::new(PreviewSessionStore::new()),
            server_gate: tokio::sync::Mutex::new(None),
            sync_shutdown: Mutex::new(None),
            actual_port: AtomicU16::new(0),
            last_error: Mutex::new(None),
            realtime_bridge_installed: AtomicBool::new(false),
            headless_bridge_installed: AtomicBool::new(false),
            tauri_bridge_installed: AtomicBool::new(false),
        })
    })
}

fn map_host_event_to_remote(event_name: &str, payload: Value) -> (&'static str, Value) {
    match event_name {
        "kite:agent-campaigns-changed" => ("campaign.updated", payload),
        "kite:agent-suggestions-changed" => ("agent.suggestions_updated", payload),
        "kite:agent-items-changed" => ("agent.items_updated", payload),
        "voice:proactive-event" => ("voice.proactive_event", payload),
        "voice:realtime-status"
        | "voice:realtime-clear-audio"
        | "voice:realtime-audio-delta"
        | "voice:realtime-user-speech"
        | "voice:realtime-transcript"
        | "voice:realtime-tool-call" => (
            "voice.realtime_event",
            json!({ "eventType": event_name, "payload": payload }),
        ),
        _ => ("", payload),
    }
}

fn ensure_realtime_event_bridge(rt: &RemoteGatewayRuntime) {
    rt.headless_bridge_installed.store(true, Ordering::SeqCst);
    rt.realtime_bridge_installed.store(true, Ordering::SeqCst);
    rt.events.ensure_governance_event_bridge();

    let Some(app) = crate::get_app_handle() else {
        // Headless mode (`kite-code --server` / tests): host_events publishes directly to
        // `RemoteEventBus` via `publish_remote_event` without a Tauri `AppHandle`.
        return;
    };
    if rt.tauri_bridge_installed.swap(true, Ordering::SeqCst) {
        return;
    }
    use tauri::Listener;
    for event_name in [
        "voice:realtime-status",
        "voice:realtime-clear-audio",
        "voice:realtime-audio-delta",
        "voice:realtime-user-speech",
        "voice:realtime-transcript",
        "voice:realtime-tool-call",
    ] {
        let bus = Arc::clone(&rt.events);
        let name = event_name.to_string();
        let _id = app.listen(event_name, move |ev| {
            let payload = serde_json::from_str::<Value>(ev.payload())
                .unwrap_or_else(|_| Value::String(ev.payload().to_string()));
            bus.publish(
                "voice.realtime_event",
                json!({ "eventType": name, "payload": payload }),
            );
        });
    }
    for (tauri_event, remote_event) in [
        ("kite:agent-campaigns-changed", "campaign.updated"),
        ("kite:agent-suggestions-changed", "agent.suggestions_updated"),
        ("kite:agent-items-changed", "agent.items_updated"),
        ("voice:proactive-event", "voice.proactive_event"),
    ] {
        let bus = Arc::clone(&rt.events);
        let _id = app.listen(tauri_event, move |ev| {
            let payload = serde_json::from_str::<Value>(ev.payload())
                .unwrap_or_else(|_| Value::String(ev.payload().to_string()));
            bus.publish(remote_event, payload);
        });
    }
}

pub fn publish_remote_event(event: &str, payload: Value) {
    let rt = runtime();
    ensure_realtime_event_bridge(rt);
    if rt.events.forward_internal_governance_event(event, payload.clone()) {
        return;
    }
    let (mapped, mapped_payload) = map_host_event_to_remote(event, payload);
    if !mapped.is_empty() {
        rt.events.publish(mapped, mapped_payload);
    } else {
        rt.events.publish(event, mapped_payload);
    }
}

#[cfg(test)]
pub(crate) fn boot_headless_event_bridge_for_test() -> (Arc<RemoteEventBus>, bool) {
    let rt = runtime();
    ensure_realtime_event_bridge(rt);
    (
        Arc::clone(&rt.events),
        rt.realtime_bridge_installed.load(Ordering::SeqCst)
            && rt.headless_bridge_installed.load(Ordering::SeqCst),
    )
}

impl RemoteGatewayRuntime {
    async fn sync_server_with_config(&self) -> Result<(), String> {
        let mut guard = self.server_gate.lock().await;
        let cfg = self.auth.config_snapshot();

        let needs_stop = guard.as_ref().is_some_and(|running| {
            !cfg.enabled || running.port != cfg.port || running.bind_mode != cfg.bind_mode
        });
        if needs_stop {
            if let Some(old) = guard.take() {
                self.actual_port.store(0, Ordering::Relaxed);
                self.preview_sessions.set_gateway_port(0);
                self.preview_sessions.revoke_all();
                *self.sync_shutdown.lock().unwrap_or_else(|e| e.into_inner()) = None;
                let _ = old.shutdown_tx.send(true);
                let _ = old.join_handle.await;
            }
        }

        if cfg.enabled && guard.is_none() {
            ensure_realtime_event_bridge(self);
            let bind_addr = if cfg.bind_mode == "loopback" {
                SocketAddr::from(([127, 0, 0, 1], cfg.port))
            } else {
                SocketAddr::from(([0, 0, 0, 0], cfg.port))
            };
            match server::start_server_with_previews(
                bind_addr,
                Arc::clone(&self.auth),
                Arc::clone(&self.events),
                Arc::clone(&self.preview_sessions),
            )
            .await
            {
                Ok(handle) => {
                    let bound_port = handle.local_addr.port();
                    self.actual_port.store(bound_port, Ordering::Relaxed);
                    self.preview_sessions.set_gateway_port(bound_port);
                    *self.sync_shutdown.lock().unwrap_or_else(|e| e.into_inner()) =
                        Some(handle.shutdown_tx.clone());
                    *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
                    *guard = Some(RunningServer {
                        port: cfg.port,
                        bind_mode: cfg.bind_mode,
                        shutdown_tx: handle.shutdown_tx,
                        join_handle: handle.join_handle,
                    });
                }
                Err(err) => {
                    self.actual_port.store(0, Ordering::Relaxed);
                    *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = Some(err.clone());
                    return Err(err);
                }
            }
        } else if !cfg.enabled {
            *self.last_error.lock().unwrap_or_else(|e| e.into_inner()) = None;
        }
        Ok(())
    }

    async fn status_snapshot(&self) -> RemoteGatewayStatus {
        self.status_snapshot_with_refresh(false).await
    }

    async fn status_snapshot_with_refresh(&self, force_tailscale_refresh: bool) -> RemoteGatewayStatus {
        let cfg = self.auth.config_snapshot();
        let actual_port = self.actual_port.load(Ordering::Relaxed);
        let running = actual_port > 0;
        let effective_port = if actual_port > 0 { actual_port } else { cfg.port };
        let bind_mode_c = cfg.bind_mode.clone();
        let ts_mode_c = cfg.tailscale_mode.clone();
        let (candidate_hosts, mobile_update, ts_status) = tokio::task::spawn_blocking(move || {
            (
                auth::detect_candidate_hosts(&bind_mode_c),
                mobile_update::status_json(),
                tailscale::probe_status(
                    effective_port,
                    &bind_mode_c,
                    &ts_mode_c,
                    force_tailscale_refresh,
                ),
            )
        })
        .await
        .unwrap_or_else(|_| {
            (
                vec!["127.0.0.1".to_string()],
                json!({ "available": false }),
                tailscale::probe_status(effective_port, &cfg.bind_mode, &cfg.tailscale_mode, false),
            )
        });
        let primary_host = candidate_hosts
            .first()
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let relay_status = relay_client::current_relay_status();
        let relay_url = relay_client::active_public_relay_url();
        let effective_hosts =
            filter_hosts_for_tailscale_mode(&candidate_hosts, &cfg.tailscale_mode);
        let (effective_ts_https, effective_ts_ip) = if cfg.tailscale_mode == "off" {
            (None, None)
        } else {
            (ts_status.https_url.as_deref(), ts_status.ipv4.as_deref())
        };
        let candidate_urls = auth::build_candidate_urls_with_relay(
            &cfg.bind_mode,
            effective_port,
            &effective_hosts,
            effective_ts_https,
            cfg.public_url.as_deref(),
            relay_url.as_deref(),
            effective_ts_ip,
        );

        RemoteGatewayStatus {
            enabled: cfg.enabled,
            running,
            port: effective_port,
            bind_mode: cfg.bind_mode,
            auto_start: cfg.auto_start,
            public_url: cfg.public_url,
            tailscale_mode: cfg.tailscale_mode,
            protocol: "kite-remote/v1".to_string(),
            host_name: auth::host_name(),
            primary_host,
            candidate_hosts,
            candidate_urls,
            connected_clients: self.events.connected_clients(),
            device_count: cfg.devices.len(),
            pairing_active: self.auth.has_active_pairing(),
            last_error: self.last_error.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            mobile_update,
            tailscale: ts_status,
            relay: relay_status,
        }
    }
}

pub(crate) fn filter_hosts_for_tailscale_mode(
    hosts: &[String],
    tailscale_mode: &str,
) -> Vec<String> {
    if tailscale_mode.eq_ignore_ascii_case("off") {
        let filtered: Vec<String> = hosts
            .iter()
            .filter(|h| !auth::is_tailscale_ipv4_str(h))
            .cloned()
            .collect();
        if !filtered.is_empty() {
            return filtered;
        }
    }
    hosts.to_vec()
}

pub fn current_candidate_urls() -> Vec<String> {
    let rt = runtime();
    let cfg = rt.auth.config_snapshot();
    let actual_port = rt.actual_port.load(Ordering::Relaxed);
    let effective_port = if actual_port > 0 { actual_port } else { cfg.port };
    let candidate_hosts =
        filter_hosts_for_tailscale_mode(&auth::detect_candidate_hosts(&cfg.bind_mode), &cfg.tailscale_mode);
    let relay_url = relay_client::active_public_relay_url();
    let (ts_https, ts_ip) = if cfg.tailscale_mode == "off" {
        (None, None)
    } else {
        let ts_status =
            tailscale::probe_status(effective_port, &cfg.bind_mode, &cfg.tailscale_mode, false);
        (ts_status.https_url, ts_status.ipv4)
    };
    auth::build_candidate_urls_with_relay(
        &cfg.bind_mode,
        effective_port,
        &candidate_hosts,
        ts_https.as_deref(),
        cfg.public_url.as_deref(),
        relay_url.as_deref(),
        ts_ip.as_deref(),
    )
}

pub(crate) fn publish_local_endpoints_changed() {
    let Some(rt) = RUNTIME.get() else {
        return;
    };
    let urls = current_candidate_urls();
    rt.events.publish(
        "gateway.endpoints_changed",
        json!({
            "candidateUrls": urls,
            "relay": relay_client::current_relay_status(),
        }),
    );
}

pub fn on_relay_state_changed() {
    if crate::core_daemon::is_external_daemon_owner() {
        crate::core_daemon::remote_gateway_rpc::notify_daemon_relay_status_background(
            relay_client::current_relay_status(),
        );
    }
    publish_local_endpoints_changed();
    client::schedule_hub_peer_checkin_refresh();
}

pub fn current_port() -> u16 {
    let rt = runtime();
    let actual = rt.actual_port.load(Ordering::Relaxed);
    if actual > 0 {
        return actual;
    }
    let cfg_port = rt.auth.config_snapshot().port;
    if cfg_port > 0 {
        cfg_port
    } else {
        auth::DEFAULT_REMOTE_PORT
    }
}

fn devices_snapshot_with_connected(rt: &RemoteGatewayRuntime) -> Vec<PairedDeviceInfo> {
    let connected_ids = rt.events.connected_device_ids();
    rt.auth
        .list_devices()
        .into_iter()
        .map(|mut d| {
            d.connected = connected_ids.contains(&d.id);
            d
        })
        .collect()
}

pub fn start_remote_gateway_if_enabled() {
    if !sync_controls::is_remote_control_enabled() {
        return;
    }
    let rt = Arc::clone(runtime());
    let cfg = rt.auth.config_snapshot();
    if cfg.enabled || cfg.auto_start {
        ensure_realtime_event_bridge(&rt);
        tauri::async_runtime::spawn(async move {
            if let Err(err) = rt.sync_server_with_config().await {
                crate::logger::log_trace(&format!("remote gateway startup failed: {err}"));
            }
        });
    }
}

pub(crate) fn persist_gateway_enabled_only(enabled: bool) -> Result<(), String> {
    let rt = runtime();
    let _ = rt.auth.configure_full(Some(enabled), None, None, Some(enabled), None, None)?;
    Ok(())
}

pub fn sync_daemon_remote_gateway(enabled: Option<bool>) {
    let rt = Arc::clone(runtime());
    if let Some(flag) = enabled {
        let _ = sync_controls::global_sync_policy_store().update_local(Some(flag), None, None, None);
        let _ = rt.auth.configure_full(Some(flag), None, None, Some(flag), None, None);
    }
    if sync_controls::is_remote_control_enabled() {
        ensure_realtime_event_bridge(&rt);
    }
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async move {
            if let Err(err) = rt.sync_server_with_config().await {
                crate::logger::log_trace(&format!("daemon remote gateway sync failed: {err}"));
            }
        });
    } else {
        tauri::async_runtime::spawn(async move {
            if let Err(err) = rt.sync_server_with_config().await {
                crate::logger::log_trace(&format!("daemon remote gateway sync failed: {err}"));
            }
        });
    }
}

pub fn shutdown_remote_gateway() {
    relay_client::stop_all_relay_tunnels();
    let Some(rt) = RUNTIME.get() else {
        return;
    };
    if let Some(tx) = rt.sync_shutdown.lock().unwrap_or_else(|e| e.into_inner()).take() {
        let _ = tx.send(true);
    }
    rt.actual_port.store(0, Ordering::Relaxed);
    rt.preview_sessions.set_gateway_port(0);
    rt.preview_sessions.revoke_all();
    rt.events.disconnect_all();
}

pub(crate) async fn local_gateway_status() -> RemoteGatewayStatus {
    runtime().status_snapshot().await
}

pub(crate) async fn local_gateway_configure(
    enabled: Option<bool>,
    port: Option<u16>,
    bind_mode: Option<String>,
    auto_start: Option<bool>,
    public_url: Option<String>,
    tailscale_mode: Option<String>,
) -> Result<RemoteGatewayStatus, String> {
    let rt = runtime();
    let old_cfg = rt.auth.config_snapshot();
    let explicit_ts_mode = tailscale_mode.is_some();
    let auth = Arc::clone(&rt.auth);
    let updated_cfg = tokio::task::spawn_blocking(move || {
        auth.configure_full(enabled, port, bind_mode, auto_start, public_url, tailscale_mode)
    })
    .await
    .map_err(|e| format!("Failed updating remote gateway config: {e}"))??;
    rt.sync_server_with_config().await?;

    let actual_port = rt.actual_port.load(Ordering::Relaxed);
    let effective_port = if actual_port > 0 { actual_port } else { updated_cfg.port };
    if explicit_ts_mode || (old_cfg.port != updated_cfg.port && updated_cfg.tailscale_mode != "off") {
        let mode_c = updated_cfg.tailscale_mode.clone();
        let bind_c = updated_cfg.bind_mode.clone();
        let res = tokio::task::spawn_blocking(move || {
            tailscale::apply_tailscale_mode(&mode_c, effective_port, &bind_c)
        })
        .await
        .map_err(|e| format!("Failed applying Tailscale configuration: {e}"))?;
        if explicit_ts_mode {
            res?;
        }
    }

    let status = rt.status_snapshot_with_refresh(false).await;
    rt.events.publish(
        "gateway.endpoints_changed",
        json!({ "candidateUrls": status.candidate_urls }),
    );
    Ok(status)
}

pub(crate) async fn local_gateway_configure_tailscale(mode: String) -> Result<RemoteGatewayStatus, String> {
    let norm_mode = tailscale::normalize_tailscale_mode(&mode)?;
    let rt = runtime();
    let auth = Arc::clone(&rt.auth);
    let mode_for_cfg = norm_mode.clone();
    let cfg = tokio::task::spawn_blocking(move || {
        auth.configure_full(None, None, None, None, None, Some(mode_for_cfg))
    })
    .await
    .map_err(|e| format!("Failed saving Tailscale mode: {e}"))??;

    let actual_port = rt.actual_port.load(Ordering::Relaxed);
    let effective_port = if actual_port > 0 { actual_port } else { cfg.port };
    let bind_c = cfg.bind_mode.clone();
    let apply_res = tokio::task::spawn_blocking(move || {
        tailscale::apply_tailscale_mode(&norm_mode, effective_port, &bind_c)
    })
    .await
    .map_err(|e| format!("Failed applying Tailscale mode: {e}"))?;
    apply_res?;

    tailscale::invalidate_cache();
    let status = rt.status_snapshot_with_refresh(true).await;
    rt.events.publish(
        "gateway.endpoints_changed",
        json!({ "candidateUrls": status.candidate_urls }),
    );
    Ok(status)
}

pub(crate) async fn local_gateway_create_pairing() -> Result<PairingInfo, String> {
    let rt = runtime();
    let mut actual_port = rt.actual_port.load(Ordering::Relaxed);
    if actual_port == 0 {
        if rt.auth.config_snapshot().enabled {
            rt.sync_server_with_config().await?;
            actual_port = rt.actual_port.load(Ordering::Relaxed);
        }
        if actual_port == 0 {
            return Err("El gateway remoto está detenido. Actívalo antes de generar un código QR.".to_string());
        }
    }
    let cfg = rt.auth.config_snapshot();
    let auth = Arc::clone(&rt.auth);
    tokio::task::spawn_blocking(move || {
        let relay_url = relay_client::active_public_relay_url();
        let (ts_https, ts_ip) = if cfg.tailscale_mode == "off" {
            (None, None)
        } else {
            let ts = tailscale::probe_status(actual_port, &cfg.bind_mode, &cfg.tailscale_mode, false);
            (ts.https_url, ts.ipv4)
        };
        auth.create_pairing_with_urls_and_relay(
            Some(actual_port),
            ts_https.as_deref(),
            cfg.public_url.as_deref(),
            relay_url.as_deref(),
            ts_ip.as_deref(),
        )
    })
    .await
    .map_err(|e| format!("Failed creating pairing session: {e}"))?
}

pub(crate) fn local_gateway_list_devices() -> Vec<PairedDeviceInfo> {
    devices_snapshot_with_connected(runtime())
}

pub(crate) async fn local_gateway_revoke_device(device_id: String) -> Result<Vec<PairedDeviceInfo>, String> {
    let rt = runtime();
    let auth = Arc::clone(&rt.auth);
    let id_c = device_id.clone();
    let removed = tokio::task::spawn_blocking(move || auth.revoke_device(&id_c))
        .await
        .map_err(|e| format!("Failed revoking remote device: {e}"))??;
    if removed {
        rt.preview_sessions.revoke_device(device_id.trim());
        rt.events.disconnect_device(device_id.trim());
        rt.events.publish(
            "gateway.devices_changed",
            json!({ "count": rt.auth.device_count() }),
        );
    }
    Ok(devices_snapshot_with_connected(rt))
}

#[tauri::command]
pub async fn remote_gateway_status() -> RemoteGatewayStatus {
    if crate::core_daemon::is_external_daemon_owner() {
        if let Ok(status) = crate::core_daemon::remote_gateway_rpc::proxy_gateway_status(
            relay_client::current_relay_status(),
        )
        .await
        {
            return status;
        }
    }
    local_gateway_status().await
}

#[tauri::command]
pub async fn remote_gateway_configure(
    enabled: Option<bool>,
    port: Option<u16>,
    bind_mode: Option<String>,
    auto_start: Option<bool>,
    public_url: Option<String>,
    tailscale_mode: Option<String>,
) -> Result<RemoteGatewayStatus, String> {
    if crate::core_daemon::is_external_daemon_owner() {
        return crate::core_daemon::remote_gateway_rpc::proxy_gateway_configure(
            enabled,
            port,
            bind_mode,
            auto_start,
            public_url,
            tailscale_mode,
            relay_client::current_relay_status(),
        )
        .await;
    }
    local_gateway_configure(enabled, port, bind_mode, auto_start, public_url, tailscale_mode).await
}

#[tauri::command]
pub async fn remote_gateway_tailscale_status(refresh: Option<bool>) -> tailscale::TailscaleStatus {
    let rt = runtime();
    let cfg = rt.auth.config_snapshot();
    let actual_port = rt.actual_port.load(Ordering::Relaxed);
    let effective_port = if actual_port > 0 { actual_port } else { cfg.port };
    let bind_c = cfg.bind_mode.clone();
    let mode_c = cfg.tailscale_mode.clone();
    let force = refresh.unwrap_or(false);
    tokio::task::spawn_blocking(move || tailscale::probe_status(effective_port, &bind_c, &mode_c, force))
        .await
        .unwrap_or_else(|_| tailscale::probe_status(effective_port, &cfg.bind_mode, &cfg.tailscale_mode, false))
}

#[tauri::command]
pub async fn remote_gateway_configure_tailscale(mode: String) -> Result<RemoteGatewayStatus, String> {
    if crate::core_daemon::is_external_daemon_owner() {
        return crate::core_daemon::remote_gateway_rpc::proxy_gateway_configure_tailscale(mode).await;
    }
    local_gateway_configure_tailscale(mode).await
}

#[tauri::command]
pub async fn remote_gateway_create_pairing() -> Result<PairingInfo, String> {
    if crate::core_daemon::is_external_daemon_owner() {
        return crate::core_daemon::remote_gateway_rpc::proxy_gateway_create_pairing(
            relay_client::current_relay_status(),
        )
        .await;
    }
    local_gateway_create_pairing().await
}

#[tauri::command]
pub async fn remote_gateway_list_devices() -> Vec<PairedDeviceInfo> {
    if crate::core_daemon::is_external_daemon_owner() {
        if let Ok(devices) = crate::core_daemon::remote_gateway_rpc::proxy_gateway_list_devices().await {
            return devices;
        }
    }
    local_gateway_list_devices()
}

#[tauri::command]
pub async fn remote_gateway_revoke_device(device_id: String) -> Result<Vec<PairedDeviceInfo>, String> {
    if crate::core_daemon::is_external_daemon_owner() {
        return crate::core_daemon::remote_gateway_rpc::proxy_gateway_revoke_device(device_id).await;
    }
    local_gateway_revoke_device(device_id).await
}

#[tauri::command]
pub async fn remote_argos_turn_reply(request_id: String, payload: Value) -> Result<bool, String> {
    let id = request_id.trim();
    if id.is_empty() {
        return Err("requestId is required.".to_string());
    }
    Ok(runtime().events.resolve_argos_turn(id, payload))
}

#[tauri::command]
pub async fn remote_set_app_locale(locale: String) -> Result<String, String> {
    set_app_locale(&locale, "desktop")
}

#[tauri::command]
pub async fn remote_publish_proactive_event(payload: Value) -> Result<bool, String> {
    runtime().events.publish("voice.proactive_event", payload);
    Ok(true)
}

#[tauri::command]
pub async fn remote_proactive_resolve_reply(
    request_id: String,
    payload: Value,
) -> Result<bool, String> {
    let id = request_id.trim();
    if id.is_empty() {
        return Err("requestId is required.".to_string());
    }
    Ok(runtime().events.resolve_proactive_resolve(id, payload))
}
