//! Local Chromium (Chrome / Brave / Edge) external-browser attach controller over loopback CDP
//! (`DevToolsActivePort` / `--remote-debugging-port` strictly on `127.0.0.1` — 0 MB extra browser RAM inside Kite).

use std::collections::HashMap;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kite_browser_core::chrome_profile::{
    discover_local_chrome_installations, read_devtools_active_port, validate_loopback_cdp_url,
    ChromeBrowserKind, DiscoveredChromeInstallation,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::browser_cdp::ExternalWsCdpTransport;

#[path = "browser_chrome_attach_ipc.rs"]
mod ipc;
pub use ipc::*;

pub const DEFAULT_LOCAL_CHROME_CDP_PORT: u16 = 9222;
pub const CHROME_IDLE_DETACH_MS: u64 = 30_000;
pub(super) const CHROME_LAUNCH_POLL_TIMEOUT_MS: u64 = 10_000;
pub(super) const CHROME_LAUNCH_POLL_STEP_MS: u64 = 250;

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
    pub browser_name: Option<String>,
    pub profile_directory: Option<String>,
    pub kite_owned_tab_count: usize,
    pub last_error: Option<String>,
}

#[derive(Default)]
pub(super) struct ChromeAttachRegistry {
    pub(super) connected: bool,
    pub(super) endpoint: Option<String>,
    pub(super) browser_ws_url: Option<String>,
    pub(super) browser_version: Option<String>,
    pub(super) browser_name: Option<String>,
    pub(super) profile_directory: Option<String>,
    pub(super) last_error: Option<String>,
    pub(super) owned_targets: HashMap<String, ChromeOwnedTarget>,
}

pub(super) fn attach_registry() -> &'static Mutex<ChromeAttachRegistry> {
    static CELL: OnceLock<Mutex<ChromeAttachRegistry>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(ChromeAttachRegistry::default()))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn clear_chrome_attach_error() {
    if let Ok(mut guard) = attach_registry().lock() {
        guard.last_error = None;
    }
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
        browser_name: guard.browser_name.clone(),
        profile_directory: guard.profile_directory.clone(),
        kite_owned_tab_count: guard.owned_targets.len(),
        last_error: guard.last_error.clone(),
    }
}

pub fn should_agents_use_local_chrome() -> bool {
    !crate::blood_browser::is_browser_disabled()
        && crate::blood_browser::active_agent_engine().is_local_chrome()
}

pub fn track_kite_owned_chrome_target(target: ChromeOwnedTarget) {
    if let Ok(mut guard) = attach_registry().lock() {
        guard
            .owned_targets
            .insert(target.surface_id.clone(), target);
    }
}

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

pub fn list_kite_owned_chrome_targets() -> Vec<ChromeOwnedTarget> {
    let Ok(guard) = attach_registry().lock() else {
        return Vec::new();
    };
    guard.owned_targets.values().cloned().collect()
}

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

pub fn untrack_kite_owned_chrome_target(
    surface_id: &str,
) -> Option<(Option<String>, Option<String>, String)> {
    let mut guard = attach_registry().lock().ok()?;
    let removed = guard.owned_targets.remove(surface_id)?;
    Some((
        guard.endpoint.clone(),
        guard.browser_ws_url.clone(),
        removed.target_id,
    ))
}

fn target_ws_url_for(surface_id: &str) -> Result<String, String> {
    let guard = attach_registry()
        .lock()
        .map_err(|_| "External browser registry unavailable".to_string())?;
    let target = guard
        .owned_targets
        .get(surface_id)
        .ok_or_else(|| format!("External browser tab `{surface_id}` not found"))?;
    if target.takeover_requested {
        return Err("You are in control of this tab; click Done to resume the agent.".to_string());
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

pub(super) fn browser_kind_slug(kind: ChromeBrowserKind) -> &'static str {
    match kind {
        ChromeBrowserKind::Chrome => "chrome",
        ChromeBrowserKind::Edge => "edge",
        ChromeBrowserKind::Brave => "brave",
        ChromeBrowserKind::Chromium => "chromium",
    }
}

pub(super) fn managed_external_profile_dir(app: &tauri::AppHandle, kind_slug: &str) -> PathBuf {
    let safe_slug: String = kind_slug
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect();
    let folder = if safe_slug.is_empty() {
        "external-browser".to_string()
    } else {
        format!("external-{safe_slug}")
    };
    crate::browser_discard::isolated_browser_data_dir(app).join(folder)
}

pub(super) fn select_matching_installation<'a>(
    installs: &'a [DiscoveredChromeInstallation],
    browser_kind: Option<&str>,
    executable_path: Option<&str>,
    user_data_dir: Option<&str>,
) -> Option<&'a DiscoveredChromeInstallation> {
    let norm_exe = executable_path.map(str::trim).filter(|s| !s.is_empty());
    if let Some(exe) = norm_exe {
        if let Some(found) = installs.iter().find(|i| {
            i.executable_path
                .as_deref()
                .is_some_and(|p| p.eq_ignore_ascii_case(exe))
        }) {
            return Some(found);
        }
    }
    let norm_kind = browser_kind.map(str::trim).filter(|s| !s.is_empty());
    if let Some(kind) = norm_kind {
        if let Some(found) = installs
            .iter()
            .find(|i| browser_kind_slug(i.kind).eq_ignore_ascii_case(kind))
        {
            return Some(found);
        }
    }
    let norm_dir = user_data_dir.map(str::trim).filter(|s| !s.is_empty());
    if let Some(dir) = norm_dir {
        if let Some(found) = installs
            .iter()
            .find(|i| i.user_data_dir.eq_ignore_ascii_case(dir))
        {
            return Some(found);
        }
    }
    installs
        .iter()
        .find(|i| i.executable_path.is_some())
        .or_else(|| installs.first())
}

pub(super) fn pick_available_loopback_port(preferred: Option<u16>) -> u16 {
    if let Some(p) = preferred.filter(|p| *p > 0) {
        return p;
    }
    if TcpListener::bind(("127.0.0.1", DEFAULT_LOCAL_CHROME_CDP_PORT)).is_ok() {
        return DEFAULT_LOCAL_CHROME_CDP_PORT;
    }
    for port in (DEFAULT_LOCAL_CHROME_CDP_PORT + 1)..=(DEFAULT_LOCAL_CHROME_CDP_PORT + 20) {
        if TcpListener::bind(("127.0.0.1", port)).is_ok() {
            return port;
        }
    }
    TcpListener::bind(("127.0.0.1", 0))
        .and_then(|l| l.local_addr().map(|a| a.port()))
        .unwrap_or(DEFAULT_LOCAL_CHROME_CDP_PORT)
}

fn friendly_browser_name_from_version(version_str: &str, fallback: Option<&str>) -> String {
    if let Some(fb) = fallback.map(str::trim).filter(|s| !s.is_empty()) {
        return fb.to_string();
    }
    let lower = version_str.to_ascii_lowercase();
    if lower.contains("edg") {
        "Microsoft Edge".to_string()
    } else if lower.contains("brave") {
        "Brave Browser".to_string()
    } else if lower.contains("chrome") {
        "Google Chrome".to_string()
    } else {
        "Chromium".to_string()
    }
}

async fn probe_loopback_chrome_version(
    http_base: &str,
    hinted_ws: Option<&str>,
) -> Result<(String, Option<String>), String> {
    let validated = validate_loopback_cdp_url(http_base)?;
    let version_url = format!("{}/json/version", validated.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(1200))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;

    let http_err = match client.get(&version_url).send().await {
        Ok(resp) if resp.status().is_success() => {
            if let Ok(body) = resp.json::<Value>().await {
                let browser = body
                    .get("Browser")
                    .and_then(Value::as_str)
                    .unwrap_or("Chromium")
                    .to_string();
                let ws = body
                    .get("webSocketDebuggerUrl")
                    .and_then(Value::as_str)
                    .and_then(|u| validate_loopback_cdp_url(u).ok())
                    .or_else(|| hinted_ws.and_then(|u| validate_loopback_cdp_url(u).ok()));
                return Ok((browser, ws));
            }
            "Invalid JSON from /json/version".to_string()
        }
        Ok(resp) => format!("HTTP {}", resp.status()),
        Err(e) => e.to_string(),
    };

    // Chromium M136+ `inspect/#remote-debugging` may expose direct browser WebSocket
    // via DevToolsActivePort without serving HTTP `/json/version`.
    if let Some(ws_raw) = hinted_ws {
        if let Ok(ws_valid) = validate_loopback_cdp_url(ws_raw) {
            if let Ok(transport) = ExternalWsCdpTransport::from_ws_url(ws_valid.clone()) {
                if let Ok(ver) = transport.call_method("Browser.getVersion", json!({}), 1500).await
                {
                    let product = ver
                        .get("product")
                        .and_then(Value::as_str)
                        .unwrap_or("Chromium")
                        .to_string();
                    return Ok((product, Some(ws_valid)));
                }
            }
        }
    }

    Err(http_err)
}

fn push_unique_candidate(
    candidates: &mut Vec<(String, Option<String>, Option<String>)>,
    http_base: String,
    ws_url: Option<String>,
    browser_name: Option<String>,
) {
    if !candidates
        .iter()
        .any(|(h, w, _)| h == &http_base && w == &ws_url)
    {
        candidates.push((http_base, ws_url, browser_name));
    }
}

/// Discovers an active loopback Chromium CDP endpoint (prioritizing the selected browser's
/// `DevToolsActivePort`, any Kite-managed external profile, or explicit port) and verifies connectivity.
pub async fn connect_local_chrome(
    profile_directory: Option<&str>,
    explicit_port: Option<u16>,
    custom_user_data_dir: Option<&str>,
    browser_kind: Option<&str>,
    executable_path: Option<&str>,
    extra_probe_dirs: &[PathBuf],
) -> Result<(ChromeAttachStatus, Vec<DiscoveredChromeInstallation>), String> {
    let custom_dir_path = custom_user_data_dir
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let installs = tokio::task::spawn_blocking(move || {
        discover_local_chrome_installations(custom_dir_path.as_deref())
    })
    .await
    .map_err(|e| format!("Could not scan installed browsers: {e}"))?;

    let selected = select_matching_installation(
        &installs,
        browser_kind,
        executable_path,
        custom_user_data_dir,
    );
    let selected_name = selected.map(|i| i.browser_name.clone());

    let mut candidates: Vec<(String, Option<String>, Option<String>)> = Vec::new();
    if let Some(port) = explicit_port.filter(|p| *p > 0) {
        push_unique_candidate(
            &mut candidates,
            format!("http://127.0.0.1:{port}"),
            None,
            selected_name.clone(),
        );
    }
    if let Some(inst) = selected {
        if let Some(ref active) = inst.active_port {
            push_unique_candidate(
                &mut candidates,
                active.http_base_url.clone(),
                Some(active.ws_url.clone()),
                Some(inst.browser_name.clone()),
            );
        }
    }
    for dir in extra_probe_dirs {
        if let Some(active) = read_devtools_active_port(dir) {
            push_unique_candidate(
                &mut candidates,
                active.http_base_url,
                Some(active.ws_url),
                selected_name.clone(),
            );
        }
    }
    for inst in &installs {
        if let Some(ref active) = inst.active_port {
            push_unique_candidate(
                &mut candidates,
                active.http_base_url.clone(),
                Some(active.ws_url.clone()),
                Some(inst.browser_name.clone()),
            );
        }
    }
    if explicit_port.is_none() {
        push_unique_candidate(
            &mut candidates,
            format!("http://127.0.0.1:{DEFAULT_LOCAL_CHROME_CDP_PORT}"),
            None,
            selected_name.clone(),
        );
    }

    for (http_base, hinted_ws, hinted_name) in candidates {
        if let Ok((browser_ver, detected_ws)) =
            probe_loopback_chrome_version(&http_base, hinted_ws.as_deref()).await
        {
            let effective_ws = detected_ws.or(hinted_ws);
            let resolved_profile = profile_directory
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    selected
                        .and_then(|i| i.profiles.first())
                        .or_else(|| installs.first().and_then(|i| i.profiles.first()))
                        .map(|p| p.directory.clone())
                });
            let resolved_name =
                friendly_browser_name_from_version(&browser_ver, hinted_name.as_deref());
            if let Ok(mut guard) = attach_registry().lock() {
                guard.connected = true;
                guard.endpoint = Some(http_base);
                guard.browser_ws_url = effective_ws;
                guard.browser_version = Some(browser_ver);
                guard.browser_name = Some(resolved_name);
                guard.profile_directory = resolved_profile;
                guard.last_error = None;
            }
            return Ok((current_chrome_attach_status(), installs));
        }
    }

    let browser_label = selected_name.unwrap_or_else(|| "Chrome / Brave / Edge".to_string());
    let guided = format!(
        "Could not find an active debugging session for {browser_label}. Click Connect to open it automatically, or enable remote debugging in your browser."
    );
    if let Ok(mut guard) = attach_registry().lock() {
        guard.connected = false;
        guard.last_error = Some(guided.clone());
    }
    Err(guided)
}

/// Launches an installed Chromium executable with a loopback-only `--remote-debugging-port`
/// and a clean dedicated user-data directory without flashing any Windows console window.
pub fn launch_local_chrome_with_debug_port(
    executable_path: &str,
    profile_directory: Option<&str>,
    port: u16,
    isolated_user_data_dir: Option<&Path>,
) -> Result<(), String> {
    let exe = executable_path.trim();
    if exe.is_empty() || !PathBuf::from(exe).exists() {
        return Err("Selected browser executable was not found on this computer.".to_string());
    }
    let effective_port = if port == 0 {
        DEFAULT_LOCAL_CHROME_CDP_PORT
    } else {
        port
    };
    let mut cmd = crate::hidden_exec::hidden_command(exe);
    cmd.arg(format!("--remote-debugging-port={effective_port}"));
    cmd.arg("--remote-debugging-address=127.0.0.1");
    cmd.arg("--no-first-run");
    cmd.arg("--no-default-browser-check");
    if let Some(dir) = isolated_user_data_dir {
        let _ = std::fs::create_dir_all(dir);
        cmd.arg(format!("--user-data-dir={}", dir.display()));
    }
    if let Some(prof) = profile_directory
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
    {
        cmd.arg(format!("--profile-directory={prof}"));
    }
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("Could not launch browser: {e}"))
}

async fn create_chrome_target_via_ws(
    browser_ws_url: &str,
    http_endpoint: &str,
    url: &str,
) -> Result<(String, String, String), String> {
    let transport = ExternalWsCdpTransport::from_ws_url(browser_ws_url.to_string())?;
    let created = transport
        .call_method("Target.createTarget", json!({ "url": url }), 4000)
        .await?;
    let target_id = created
        .get("targetId")
        .and_then(Value::as_str)
        .ok_or_else(|| "Target.createTarget returned no targetId".to_string())?
        .to_string();

    // Derive page WS URL from `/json/list` when available, else standard `/devtools/page/<id>`.
    let mut page_ws = format!(
        "ws://{}/devtools/page/{}",
        http_endpoint
            .trim_start_matches("http://")
            .trim_start_matches("https://")
            .trim_end_matches('/'),
        target_id
    );
    let mut title = String::new();
    if let Ok(client) = reqwest::Client::builder()
        .timeout(Duration::from_millis(1500))
        .build()
    {
        let list_url = format!("{}/json/list", http_endpoint.trim_end_matches('/'));
        if let Ok(resp) = client.get(&list_url).send().await {
            if let Ok(Value::Array(items)) = resp.json::<Value>().await {
                if let Some(found) = items
                    .iter()
                    .find(|i| i.get("id").and_then(Value::as_str) == Some(target_id.as_str()))
                {
                    if let Some(ws) = found.get("webSocketDebuggerUrl").and_then(Value::as_str) {
                        if let Ok(valid) = validate_loopback_cdp_url(ws) {
                            page_ws = valid;
                        }
                    }
                    title = found
                        .get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                }
            }
        }
    }
    let validated_ws = validate_loopback_cdp_url(&page_ws)?;
    Ok((target_id, validated_ws, title))
}

async fn create_chrome_target_via_http(
    endpoint: &str,
    url: &str,
) -> Result<(String, String, String), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(4000))
        .build()
        .map_err(|e| format!("HTTP client error: {e}"))?;
    let create_url = format!("{}/json/new?{}", endpoint.trim_end_matches('/'), url);
    let resp = client
        .put(&create_url)
        .send()
        .await
        .map_err(|e| format!("Failed to open tab in external browser: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!(
            "External browser /json/new returned HTTP {}",
            resp.status()
        ));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| format!("Invalid JSON from /json/new: {e}"))?;
    let target_id = body
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "External browser target missing `id`".to_string())?
        .to_string();
    let ws_url = body
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)
        .ok_or_else(|| "External browser target missing `webSocketDebuggerUrl`".to_string())?;
    let validated_ws = validate_loopback_cdp_url(ws_url)?;
    let title = body
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    Ok((target_id, validated_ws, title))
}

/// Opens a new Kite-owned tab in the attached external browser or reuses the thread's existing tab.
pub async fn open_or_reuse_chrome_tab(
    url: &str,
    requested_surface_id: Option<&str>,
    owner_thread_id: Option<&str>,
    new_tab: bool,
) -> Result<(ChromeOwnedTarget, bool), String> {
    if !current_chrome_attach_status().connected {
        let cfg = crate::browser_policy::load_policy_from_disk()
            .map(|p| p.local_chrome)
            .unwrap_or_default();
        let _ = connect_local_chrome(
            cfg.profile_directory.as_deref(),
            cfg.cdp_port,
            cfg.user_data_dir.as_deref(),
            cfg.browser_kind.as_deref(),
            cfg.executable_path.as_deref(),
            &[],
        )
        .await?;
    }

    let status_now = current_chrome_attach_status();
    let endpoint = status_now
        .endpoint
        .ok_or_else(|| "External browser endpoint unavailable".to_string())?;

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
            if call_chrome_surface_cdp(
                &existing.surface_id,
                "Page.navigate",
                json!({ "url": url }),
                5000,
            )
            .await
            .is_ok()
            {
                existing.url = url.to_string();
                existing.last_active_ms = now_epoch_ms();
                track_kite_owned_chrome_target(existing.clone());
                return Ok((existing, true));
            }
            // If the user closed the tab externally, drop stale tracking and open a fresh tab.
            let _ = untrack_kite_owned_chrome_target(&existing.surface_id);
        }
    }

    let (target_id, validated_ws, title) = if let Some(ref browser_ws) = status_now.browser_ws_url {
        match create_chrome_target_via_ws(browser_ws, &endpoint, url).await {
            Ok(res) => res,
            Err(_) => create_chrome_target_via_http(&endpoint, url).await?,
        }
    } else {
        create_chrome_target_via_http(&endpoint, url).await?
    };

    let surface_id = format!("chrome-tab-{}", Uuid::new_v4());
    let target = ChromeOwnedTarget {
        surface_id,
        target_id,
        ws_debugger_url: validated_ws,
        url: url.to_string(),
        title,
        owner_thread_id: owner_thread_id.map(str::to_string),
        last_active_ms: now_epoch_ms(),
        takeover_requested: false,
    };
    track_kite_owned_chrome_target(target.clone());
    Ok((target, false))
}

/// Closes ONLY a Kite-owned external browser tab (never touches user tabs).
pub async fn close_kite_owned_chrome_tab(surface_id: &str) -> bool {
    let Some((endpoint_opt, browser_ws_opt, target_id)) =
        untrack_kite_owned_chrome_target(surface_id)
    else {
        return false;
    };
    if let Some(browser_ws) = browser_ws_opt {
        if let Ok(transport) = ExternalWsCdpTransport::from_ws_url(browser_ws) {
            if transport
                .call_method(
                    "Target.closeTarget",
                    json!({ "targetId": target_id }),
                    2000,
                )
                .await
                .is_ok()
            {
                return true;
            }
        }
    }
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

/// Disconnects external browser attach mode and closes ONLY Kite-owned tabs when requested.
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
        guard.browser_name = None;
        guard.owned_targets.clear();
        guard.last_error = None;
    }
    current_chrome_attach_status()
}

#[cfg(test)]
#[path = "browser_chrome_attach_tests.rs"]
mod tests;
