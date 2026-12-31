//! Local Chrome / Chromium / Edge real-profile attach controller over loopback CDP
//! (`DevToolsActivePort` strictly on `127.0.0.1` — 0 MB extra browser RAM inside Kite).

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kite_browser_core::chrome_profile::{
    discover_local_chrome_installations, validate_loopback_cdp_url,
    DiscoveredChromeInstallation,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::Emitter;
use uuid::Uuid;

use crate::browser_cdp::ExternalWsCdpTransport;
use crate::persist::body;

pub const DEFAULT_LOCAL_CHROME_CDP_PORT: u16 = 9222;
pub const CHROME_IDLE_DETACH_MS: u64 = 30_000;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ChromeOwnedTarget {
    pub surface_id: String,
    pub target_id: String,
    pub ws_debugger_url: String,
    pub url: String,
    pub title: String,
    pub owner_thread_id: Option<String>,
    pub last_active_ms: u64,
    pub takeover_requested: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChromeAttachStatus {
    pub connected: bool,
    pub endpoint: Option<String>,
    pub browser_ws_url: Option<String>,
    pub browser_version: Option<String>,
    pub profile_directory: Option<String>,
    pub kite_owned_tab_count: usize,
    pub last_error: Option<String>,
}

#[derive(Default)]
struct ChromeAttachRegistry {
    connected: bool,
    endpoint: Option<String>,
    browser_ws_url: Option<String>,
    browser_version: Option<String>,
    profile_directory: Option<String>,
    last_error: Option<String>,
    owned_targets: HashMap<String, ChromeOwnedTarget>,
}

fn attach_registry() -> &'static Mutex<ChromeAttachRegistry> {
    static CELL: OnceLock<Mutex<ChromeAttachRegistry>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(ChromeAttachRegistry::default()))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn is_chrome_surface(surface_id: &str) -> bool {
    surface_id.starts_with("chrome-tab-")
        || attach_registry()
            .lock()
            .ok()
            .is_some_and(|g| g.owned_targets.contains_key(surface_id))
}

pub fn current_chrome_attach_status() -> ChromeAttachStatus {
    let Ok(guard) = attach_registry().lock() else {
        return ChromeAttachStatus::default();
    };
    ChromeAttachStatus {
        connected: guard.connected,
        endpoint: guard.endpoint.clone(),
        browser_ws_url: guard.browser_ws_url.clone(),
        browser_version: guard.browser_version.clone(),
        profile_directory: guard.profile_directory.clone(),
        kite_owned_tab_count: guard.owned_targets.len(),
        last_error: guard.last_error.clone(),
    }
}

pub fn should_agents_use_local_chrome() -> bool {
    !crate::blood_browser::is_browser_disabled()
        && crate::blood_browser::active_agent_engine().is_local_chrome()
}

/// Registers a Kite-owned Chrome target (exposed for tests and open/reuse orchestration).
pub fn track_kite_owned_chrome_target(target: ChromeOwnedTarget) {
    if let Ok(mut guard) = attach_registry().lock() {
        guard
            .owned_targets
            .insert(target.surface_id.clone(), target);
    }
}

/// Finds an existing reusable Kite-owned Chrome tab for `thread_id` (skipping taken-over tabs).
pub fn find_reusable_chrome_surface_for_thread(thread_id: Option<&str>) -> Option<ChromeOwnedTarget> {
    let tid = thread_id.map(str::trim).filter(|s| !s.is_empty())?;
    let guard = attach_registry().lock().ok()?;
    guard
        .owned_targets
        .values()
        .filter(|t| !t.takeover_requested && t.owner_thread_id.as_deref() == Some(tid))
        .max_by_key(|t| t.last_active_ms)
        .cloned()
}

/// Returns ONLY Kite-owned target IDs (never user-opened Chrome tabs) eligible for cleanup.
pub fn list_kite_owned_chrome_targets() -> Vec<ChromeOwnedTarget> {
    let Ok(guard) = attach_registry().lock() else {
        return Vec::new();
    };
    guard.owned_targets.values().cloned().collect()
}

/// Marks a Kite-owned Chrome tab as yielded to the human user immediately.
pub fn yield_chrome_target_to_user(surface_id: &str) -> bool {
    let Ok(mut guard) = attach_registry().lock() else {
        return false;
    };
    if let Some(target) = guard.owned_targets.get_mut(surface_id) {
        target.takeover_requested = true;
        return true;
    }
    false
}

/// Removes a Kite-owned target record locally and returns its `(endpoint, target_id)` if tracked.
pub fn untrack_kite_owned_chrome_target(surface_id: &str) -> Option<(Option<String>, String)> {
    let mut guard = attach_registry().lock().ok()?;
    let removed = guard.owned_targets.remove(surface_id)?;
    Some((guard.endpoint.clone(), removed.target_id))
}

fn target_ws_url_for(surface_id: &str) -> Result<String, String> {
    let guard = attach_registry()
        .lock()
        .map_err(|_| "Local Chrome attach registry poisoned".to_string())?;
    let target = guard
        .owned_targets
        .get(surface_id)
        .ok_or_else(|| format!("Local Chrome surface `{surface_id}` not found"))?;
    if target.takeover_requested {
        return Err("User took over this Local Chrome tab; resume before automating.".to_string());
    }
    validate_loopback_cdp_url(&target.ws_debugger_url)
}

pub async fn call_chrome_surface_cdp(
    surface_id: &str,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    let ws_url = target_ws_url_for(surface_id)?;
    let transport = ExternalWsCdpTransport::from_ws_url(ws_url)?;
    let res = transport.call_method(method, params, timeout_ms).await;
    if let Ok(mut guard) = attach_registry().lock() {
        if let Some(t) = guard.owned_targets.get_mut(surface_id) {
            t.last_active_ms = now_epoch_ms();
        }
    }
    res
}

pub async fn call_chrome_surface_cdp_sequence(
    surface_id: &str,
    calls: Vec<(&str, Value)>,
    timeout_ms: u64,
) -> Result<Vec<Result<Value, String>>, String> {
    let ws_url = target_ws_url_for(surface_id)?;
    let transport = ExternalWsCdpTransport::from_ws_url(ws_url)?;
    let res = transport.call_sequence(calls, timeout_ms).await;
    if let Ok(mut guard) = attach_registry().lock() {
        if let Some(t) = guard.owned_targets.get_mut(surface_id) {
            t.last_active_ms = now_epoch_ms();
        }
    }
    res
}

async fn probe_loopback_chrome_version(http_base: &str) -> Result<(String, Option<String>), String> {
    let validated = validate_loopback_cdp_url(http_base)?;
    let version_url = format!("{}/json/version", validated.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(2000))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let resp = client
        .get(&version_url)
        .send()
        .await
        .map_err(|e| format!("Could not reach Local Chrome CDP at {version_url}: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Local Chrome CDP returned HTTP {}", resp.status()));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from {version_url}: {e}"))?;
    let browser = body
        .get("Browser")
        .and_then(Value::as_str)
        .unwrap_or("Chrome")
        .to_string();
    let ws = body
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .and_then(|u| validate_loopback_cdp_url(u).ok());
    Ok((browser, ws))
}

/// Discovers an active loopback Chrome CDP endpoint (via `DevToolsActivePort` or explicit port)
/// and verifies connectivity via `/json/version`.
pub async fn connect_local_chrome(
    profile_directory: Option<&str>,
    explicit_port: Option<u16>,
    custom_user_data_dir: Option<&str>,
) -> Result<(ChromeAttachStatus, Vec<DiscoveredChromeInstallation>), String> {
    let custom_dir_path = custom_user_data_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let installs = tokio::task::spawn_blocking(move || {
        discover_local_chrome_installations(custom_dir_path.as_deref())
    })
    .await
    .map_err(|e| format!("Chrome discovery failed: {e}"))?;

    let mut candidates: Vec<(String, Option<String>)> = Vec::new();
    if let Some(port) = explicit_port.filter(|p| *p > 0) {
        candidates.push((format!("http://127.0.0.1:{port}"), None));
    }
    for inst in &installs {
        if let Some(ref active) = inst.active_port {
            candidates.push((active.http_base_url.clone(), Some(active.ws_url.clone())));
        }
    }
    if candidates.is_empty() {
        candidates.push((
            format!("http://127.0.0.1:{DEFAULT_LOCAL_CHROME_CDP_PORT}"),
            None,
        ));
    }

    let mut last_err = String::new();
    for (http_base, hinted_ws) in candidates {
        match probe_loopback_chrome_version(&http_base).await {
            Ok((browser_ver, detected_ws)) => {
                let effective_ws = detected_ws.or(hinted_ws);
                let resolved_profile = profile_directory
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .or_else(|| {
                        installs
                            .first()
                            .and_then(|i| i.profiles.first())
                            .map(|p| p.directory.clone())
                    });
                if let Ok(mut guard) = attach_registry().lock() {
                    guard.connected = true;
                    guard.endpoint = Some(http_base);
                    guard.browser_ws_url = effective_ws;
                    guard.browser_version = Some(browser_ver);
                    guard.profile_directory = resolved_profile;
                    guard.last_error = None;
                }
                return Ok((current_chrome_attach_status(), installs));
            }
            Err(err) => {
                last_err = err;
            }
        }
    }

    let guided = format!(
        "No live Local Chrome remote-debugging port found on 127.0.0.1 ({last_err}). Enable remote debugging (chrome://inspect/#remote-debugging) or launch Chrome with `--remote-debugging-port=9222`."
    );
    if let Ok(mut guard) = attach_registry().lock() {
        guard.connected = false;
        guard.last_error = Some(guided.clone());
    }
    Err(guided)
}

/// Launches an installed Chrome executable with a loopback-only `--remote-debugging-port`
/// and selected `--profile-directory` without flashing any Windows console window.
pub fn launch_local_chrome_with_debug_port(
    executable_path: &str,
    profile_directory: Option<&str>,
    port: u16,
    isolated_user_data_dir: Option<&PathBuf>,
) -> Result<(), String> {
    let exe = executable_path.trim();
    if exe.is_empty() || !PathBuf::from(exe).exists() {
        return Err("Chrome executable not found on this machine".to_string());
    }
    let effective_port = if port == 0 {
        DEFAULT_LOCAL_CHROME_CDP_PORT
    } else {
        port
    };
    let mut cmd = crate::hidden_exec::hidden_command(exe);
    cmd.arg(format!("--remote-debugging-port={effective_port}"));
    cmd.arg("--remote-debugging-address=127.0.0.1");
    if let Some(dir) = isolated_user_data_dir {
        let _ = std::fs::create_dir_all(dir);
        cmd.arg(format!("--user-data-dir={}", dir.display()));
    }
    if let Some(prof) = profile_directory.map(str::trim).filter(|s| !s.is_empty()) {
        cmd.arg(format!("--profile-directory={prof}"));
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Failed to launch Local Chrome: {e}"))
}

/// Opens a new Kite-owned tab in the attached Local Chrome instance or reuses the thread's
/// existing Kite-owned tab.
pub async fn open_or_reuse_chrome_tab(
    url: &str,
    requested_surface_id: Option<&str>,
    owner_thread_id: Option<&str>,
    new_tab: bool,
) -> Result<(ChromeOwnedTarget, bool), String> {
    // Ensure connected (auto-connect from saved policy if not yet connected)
    if !current_chrome_attach_status().connected {
        let cfg = crate::browser_policy::load_policy_from_disk()
            .map(|p| p.local_chrome)
            .unwrap_or_default();
        let _ = connect_local_chrome(
            cfg.profile_directory.as_deref(),
            cfg.cdp_port,
            cfg.user_data_dir.as_deref(),
        )
        .await?;
    }

    let endpoint = current_chrome_attach_status()
        .endpoint
        .ok_or_else(|| "Local Chrome endpoint unavailable".to_string())?;

    // Check explicit or thread-reusable target
    let reuse_target = requested_surface_id
        .and_then(|sid| {
            attach_registry()
                .lock()
                .ok()
                .and_then(|g| g.owned_targets.get(sid).cloned())
        })
        .or_else(|| {
            if new_tab {
                None
            } else {
                find_reusable_chrome_surface_for_thread(owner_thread_id)
            }
        });

    if let Some(mut existing) = reuse_target {
        if !existing.takeover_requested {
            let _ = call_chrome_surface_cdp(
                &existing.surface_id,
                "Page.navigate",
                json!({ "url": url }),
                5000,
            )
            .await?;
            existing.url = url.to_string();
            existing.last_active_ms = now_epoch_ms();
            track_kite_owned_chrome_target(existing.clone());
            return Ok((existing, true));
        }
    }

    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(4000))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let create_url = format!("{}/json/new?{}", endpoint.trim_end_matches('/'), url);
    let resp = client
        .put(&create_url)
        .send()
        .await
        .map_err(|e| format!("Failed to open tab in Local Chrome: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "Local Chrome /json/new returned HTTP {}",
            resp.status()
        ));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from Local Chrome /json/new: {e}"))?;
    let target_id = body
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Local Chrome target missing `id`".to_string())?
        .to_string();
    let ws_url = body
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "Local Chrome target missing `webSocketDebuggerUrl`".to_string())?;
    let validated_ws = validate_loopback_cdp_url(ws_url)?;

    let surface_id = format!("chrome-tab-{}", Uuid::new_v4());
    let target = ChromeOwnedTarget {
        surface_id,
        target_id,
        ws_debugger_url: validated_ws,
        url: url.to_string(),
        title: body
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        owner_thread_id: owner_thread_id.map(str::to_string),
        last_active_ms: now_epoch_ms(),
        takeover_requested: false,
    };
    track_kite_owned_chrome_target(target.clone());
    Ok((target, false))
}

/// Closes ONLY a Kite-owned Chrome tab (never touches user tabs).
pub async fn close_kite_owned_chrome_tab(surface_id: &str) -> bool {
    let Some((endpoint_opt, target_id)) = untrack_kite_owned_chrome_target(surface_id) else {
        return false;
    };
    if let Some(endpoint) = endpoint_opt {
        if let Ok(validated) = validate_loopback_cdp_url(&endpoint) {
            let close_url = format!("{}/json/close/{}", validated.trim_end_matches('/'), target_id);
            if let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_millis(2000))
                .build()
            {
                let _ = client.get(&close_url).send().await;
            }
        }
    }
    true
}

/// Disconnects Local Chrome attach mode and closes ONLY Kite-owned tabs when requested.
pub async fn disconnect_local_chrome(close_owned_tabs: bool) -> ChromeAttachStatus {
    let owned_ids: Vec<String> = list_kite_owned_chrome_targets()
        .into_iter()
        .map(|t| t.surface_id)
        .collect();
    if close_owned_tabs {
        for sid in owned_ids {
            let _ = close_kite_owned_chrome_tab(&sid).await;
        }
    }
    if let Ok(mut guard) = attach_registry().lock() {
        guard.connected = false;
        guard.endpoint = None;
        guard.browser_ws_url = None;
        guard.browser_version = None;
        guard.owned_targets.clear();
        guard.last_error = None;
    }
    current_chrome_attach_status()
}

/// High-level `open` execution helper for Local Chrome Attach mode (keeps `dispatch_actions.rs` <= 1k lines).
#[allow(clippy::too_many_arguments)]
pub async fn try_execute_local_chrome_open(
    app: Option<&tauri::AppHandle>,
    url: &str,
    requested_sid: Option<&str>,
    dock_owner_thread_id: Option<&str>,
    new_tab: bool,
    background: bool,
    wait_until: &str,
    wait_timeout_ms: u64,
    include_snapshot: bool,
    request: &Value,
    policy: &crate::browser_policy::BrowserActuationPolicy,
    session_id: &str,
    agent: &str,
    provider: &str,
    model: &str,
) -> Option<Value> {
    let (chrome_tab, reused_chrome) =
        open_or_reuse_chrome_tab(url, requested_sid, dock_owner_thread_id, new_tab)
            .await
            .ok()?;
    let target = crate::browser_cdp::CdpTarget::LocalChrome(&chrome_tab.surface_id);
    let _ = crate::browser_cdp::ensure_telemetry_attached(&chrome_tab.surface_id, target).await;
    let filter_profile = crate::browser_network_filter::resolve_surface_filter_profile(
        background,
        &policy.discard_policy,
    );
    let _ = crate::browser_network_filter::apply_network_filter_profile(
        &chrome_tab.surface_id,
        target,
        filter_profile,
    )
    .await;
    let ready = crate::browser_cdp::wait_for_navigation_ready(
        target,
        &chrome_tab.surface_id,
        url,
        wait_until,
        wait_timeout_ms,
    )
    .await;
    let snapshot = if include_snapshot {
        let mode_raw = request
            .get("mode")
            .and_then(Value::as_str)
            .unwrap_or("auto");
        let filter_opts = crate::browser_cdp::SnapshotFilterOptions::from_request(request);
        crate::browser_cdp::capture_ax_snapshot_with_options(
            target,
            &chrome_tab.surface_id,
            session_id,
            kite_ctx::browser_cache::BrowserReadMode::from_str_lossy(mode_raw),
            false,
            filter_opts,
            agent,
            provider,
            model,
        )
        .await
        .ok()
    } else {
        None
    };
    crate::browser_cdp::schedule_idle_cdp_detach(app, &chrome_tab.surface_id);
    Some(json!({
        "ok": true,
        "action": "open",
        "engine": "local_chrome",
        "surfaceId": chrome_tab.surface_id,
        "reused": reused_chrome,
        "isolated": false,
        "navigatedReady": ready,
        "snapshot": snapshot,
        "hostFacts": crate::browser_cdp::build_tab_host_facts(&chrome_tab.surface_id, &chrome_tab.url)
    }))
}

// ============================================================================
// Async Tauri Commands (`no-new-sync-tauri-command` compliant)
// ============================================================================

#[tauri::command]
pub async fn discover_local_chrome_profiles(request: Option<Value>) -> Result<Value, String> {
    let custom_dir = body(&request)
        .and_then(|r| r.get("userDataDir").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let installs = tokio::task::spawn_blocking(move || {
        discover_local_chrome_installations(custom_dir.as_deref())
    })
    .await
    .map_err(|e| format!("Discovery task failed: {e}"))?;
    let status = current_chrome_attach_status();
    Ok(json!({
        "ok": true,
        "status": status,
        "installations": installs,
    }))
}

#[tauri::command]
pub async fn connect_local_chrome_browser(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let profile_dir = req
        .get("profileDirectory")
        .and_then(Value::as_str)
        .map(str::to_string);
    let user_data_dir = req
        .get("userDataDir")
        .and_then(Value::as_str)
        .map(str::to_string);
    let explicit_port = req
        .get("cdpPort")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok());
    let launch_if_needed = req
        .get("launchIfNeeded")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let connect_res = connect_local_chrome(
        profile_dir.as_deref(),
        explicit_port,
        user_data_dir.as_deref(),
    )
    .await;

    let (status, installs) = match connect_res {
        Ok(pair) => pair,
        Err(err) if launch_if_needed => {
            let installs = tokio::task::spawn_blocking(move || {
                discover_local_chrome_installations(None)
            })
            .await
            .unwrap_or_default();
            let exe = installs
                .iter()
                .find_map(|i| i.executable_path.clone())
                .ok_or(err)?;
            let port = explicit_port.unwrap_or(DEFAULT_LOCAL_CHROME_CDP_PORT);
            let isolated_dir = crate::browser_discard::isolated_browser_data_dir(&app)
                .join("local-chrome-debug-profile");
            launch_local_chrome_with_debug_port(
                &exe,
                profile_dir.as_deref(),
                port,
                Some(&isolated_dir),
            )?;
            tokio::time::sleep(Duration::from_millis(1200)).await;
            connect_local_chrome(profile_dir.as_deref(), Some(port), None).await?
        }
        Err(err) => return Err(err),
    };

    // Persist local_chrome engine selection cleanly
    let mut policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
    policy.agent_engine = kite_browser_core::engine::AgentBrowserEngine::LocalChrome;
    if profile_dir.is_some() {
        policy.local_chrome.profile_directory = profile_dir;
    }
    if explicit_port.is_some() {
        policy.local_chrome.cdp_port = explicit_port;
    }
    let _ = crate::browser_policy::save_policy_to_disk(&policy);
    crate::browser_cdp::update_cached_browser_policy(policy);

    let engine_status = crate::blood_browser::config::collect_engine_status();
    let _ = app.emit("browser:engine-changed", engine_status.clone());
    Ok(json!({
        "ok": true,
        "chromeStatus": status,
        "engineStatus": engine_status,
        "installations": installs,
    }))
}

#[tauri::command]
pub async fn disconnect_local_chrome_browser(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let close_owned = body(&request)
        .and_then(|r| r.get("closeOwnedTabs").and_then(Value::as_bool))
        .unwrap_or(true);
    let chrome_status = disconnect_local_chrome(close_owned).await;
    let engine_status = crate::blood_browser::config::collect_engine_status();
    let _ = app.emit("browser:engine-changed", engine_status.clone());
    Ok(json!({
        "ok": true,
        "chromeStatus": chrome_status,
        "engineStatus": engine_status,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tracks_reuses_yields_and_cleans_up_only_kite_owned_targets() {
        let t1 = ChromeOwnedTarget {
            surface_id: "chrome-tab-unit-1".to_string(),
            target_id: "TGT-1".to_string(),
            ws_debugger_url: "ws://127.0.0.1:9222/devtools/page/TGT-1".to_string(),
            url: "http://localhost:3000/".to_string(),
            title: "App".to_string(),
            owner_thread_id: Some("thread-chrome-a".to_string()),
            last_active_ms: 1000,
            takeover_requested: false,
        };
        let t2 = ChromeOwnedTarget {
            surface_id: "chrome-tab-unit-2".to_string(),
            target_id: "TGT-2".to_string(),
            ws_debugger_url: "ws://127.0.0.1:9222/devtools/page/TGT-2".to_string(),
            url: "http://localhost:3000/b".to_string(),
            title: "App B".to_string(),
            owner_thread_id: Some("thread-chrome-b".to_string()),
            last_active_ms: 2000,
            takeover_requested: false,
        };
        track_kite_owned_chrome_target(t1.clone());
        track_kite_owned_chrome_target(t2.clone());

        assert!(is_chrome_surface("chrome-tab-unit-1"));
        let reused = find_reusable_chrome_surface_for_thread(Some("thread-chrome-a"))
            .expect("reusable thread target");
        assert_eq!(reused.target_id, "TGT-1");

        // Yielding immediately marks takeover and stops automated reuse
        assert!(yield_chrome_target_to_user("chrome-tab-unit-1"));
        assert!(find_reusable_chrome_surface_for_thread(Some("thread-chrome-a")).is_none());
        assert!(target_ws_url_for("chrome-tab-unit-1").is_err());

        // Untracking removes only the requested Kite-owned tab, never others
        let removed = untrack_kite_owned_chrome_target("chrome-tab-unit-1");
        assert_eq!(removed.map(|(_, id)| id), Some("TGT-1".to_string()));
        assert!(untrack_kite_owned_chrome_target("user-non-kite-tab").is_none());
        assert_eq!(
            find_reusable_chrome_surface_for_thread(Some("thread-chrome-b"))
                .map(|t| t.target_id),
            Some("TGT-2".to_string())
        );

        let _ = untrack_kite_owned_chrome_target("chrome-tab-unit-2");
    }
}
