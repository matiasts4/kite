//! Tauri IPC commands for Kite Code's pluggable browser engine controller.

use kite_browser_core::engine::{AgentBrowserEngine, BloodTransportMode, BrowserEngineMode};
use serde_json::{json, Value};
use tauri::Emitter;

use crate::persist::body;

use super::config::{
    collect_engine_status, detect_docker_available, detect_wsl_linux_distros, native_cdp_supported,
    resolve_effective_transport,
};
use super::daemon::{ensure_blood_daemon_running, stop_blood_daemon};
use super::installer::install_blood_browser_for_transport;
use super::session::{
    capture_blood_frame, close_all_blood_surfaces_with_app, dispatch_blood_input,
};

#[tauri::command]
pub async fn get_browser_engine_status(_request: Option<Value>) -> Result<Value, String> {
    let status = tauri::async_runtime::spawn_blocking(collect_engine_status)
        .await
        .map_err(|err| format!("Engine status task failed: {err}"))?;
    Ok(json!({ "ok": true, "status": status }))
}

#[tauri::command]
pub async fn set_browser_engine_mode(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| crate::browser::ERR_INVALID.to_string())?;
    let app_clone = app.clone();
    let (policy, status, closed_webview2) = tauri::async_runtime::spawn_blocking(move || {
        let mut policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();

        if let Some(raw_mode) = req.get("engineMode").and_then(Value::as_str) {
            policy.engine_mode = BrowserEngineMode::parse_lossy(raw_mode)
                .ok_or_else(|| format!("Invalid browser engineMode `{raw_mode}`"))?;
        }
        if let Some(raw_agent) = req.get("agentEngine").and_then(Value::as_str) {
            policy.agent_engine = AgentBrowserEngine::parse_lossy(raw_agent)
                .ok_or_else(|| format!("Invalid browser agentEngine `{raw_agent}`"))?;
        }
        if let Some(raw_transport) = req
            .get("bloodTransport")
            .or_else(|| req.get("bloodRuntime").and_then(|v| v.get("transport")))
            .and_then(Value::as_str)
        {
            policy.blood_runtime.transport = BloodTransportMode::parse_lossy(raw_transport)
                .ok_or_else(|| format!("Invalid bloodTransport `{raw_transport}`"))?;
        }
        if let Some(ext_val) = req
            .get("externalCdpUrl")
            .or_else(|| req.get("bloodRuntime").and_then(|v| v.get("externalCdpUrl")))
        {
            policy.blood_runtime.external_cdp_url = ext_val
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
        if let Some(bin_val) = req
            .get("binaryPath")
            .or_else(|| req.get("bloodRuntime").and_then(|v| v.get("binaryPath")))
        {
            policy.blood_runtime.binary_path = bin_val
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }
        if let Some(distro_val) = req
            .get("wslDistro")
            .or_else(|| req.get("bloodRuntime").and_then(|v| v.get("wslDistro")))
        {
            policy.blood_runtime.wsl_distro = distro_val
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
        }

        if let Some(lc_obj) = req.get("localChrome").and_then(Value::as_object) {
            if let Some(kind) = lc_obj.get("browserKind") {
                policy.local_chrome.browser_kind = kind
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
            if let Some(exe) = lc_obj.get("executablePath") {
                policy.local_chrome.executable_path = exe
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
            if let Some(prof) = lc_obj.get("profileDirectory") {
                policy.local_chrome.profile_directory = prof
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
            if let Some(dir) = lc_obj.get("userDataDir") {
                policy.local_chrome.user_data_dir = dir
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
            if let Some(port) = lc_obj.get("cdpPort") {
                policy.local_chrome.cdp_port = port.as_u64().and_then(|p| u16::try_from(p).ok());
            }
        }

        // Clear any stale external-browser connection error on explicit mode/config change.
        crate::browser_chrome_attach::clear_chrome_attach_error();

        crate::browser_policy::save_policy_to_disk(&policy)?;
        crate::browser_cdp::update_cached_browser_policy(policy.clone());
        super::daemon::clear_auto_install_cooldown();

        // Zero-RAM guarantee: disabling the browser immediately tears down all WebView2 child
        // HWNDs and any managed headless Chromium process without deleting WebView2 code.
        let closed_webview2 = if policy.engine_mode.is_disabled() {
            crate::browser_cdp::shutdown_managed_headless_chromium();
            super::session::teardown_all_webview2_surfaces(&app_clone)
        } else {
            0
        };

        // Turning off the browser or switching AI agents to WebView2 stops any Blood daemon.
        if policy.engine_mode.is_disabled() || !policy.agent_engine.is_blood() {
            close_all_blood_surfaces_with_app(Some(&app_clone));
            stop_blood_daemon();
        }

        let status = collect_engine_status();
        Ok::<_, String>((policy, status, closed_webview2))
    })
    .await
    .map_err(|err| format!("Engine switch task failed: {err}"))??;

    let _ = app.emit("browser:policy-updated", policy.clone());
    let _ = app.emit("browser:engine-changed", status.clone());

    Ok(json!({
        "ok": true,
        "policy": policy,
        "status": status,
        "closedWebview2Surfaces": closed_webview2,
    }))
}

#[tauri::command]
pub async fn install_blood_browser_runtime(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request);
    let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
    let requested_transport = req
        .and_then(|r| r.get("transport").and_then(Value::as_str))
        .and_then(BloodTransportMode::parse_lossy)
        .unwrap_or(policy.blood_runtime.transport);
    let pinned_version = req
        .and_then(|r| r.get("version").and_then(Value::as_str))
        .map(str::to_string);

    let docker_ok = detect_docker_available();
    let wsl_distros = detect_wsl_linux_distros();
    let native_ok = native_cdp_supported();
    let mut cfg = policy.blood_runtime.clone();
    cfg.transport = requested_transport;

    let target_transport = resolve_effective_transport(&cfg, docker_ok, &wsl_distros, native_ok)
        .unwrap_or({
            #[cfg(windows)]
            {
                BloodTransportMode::Docker
            }
            #[cfg(not(windows))]
            {
                BloodTransportMode::Native
            }
        });

    let _boot_guard = super::daemon::bootstrap_lock().lock().await;
    super::daemon::clear_auto_install_cooldown();
    let installed = install_blood_browser_for_transport(
        target_transport,
        pinned_version.as_deref(),
    )
    .await?;

    let status = collect_engine_status();
    let _ = app.emit("browser:engine-changed", status.clone());
    Ok(json!({
        "ok": true,
        "version": installed.version,
        "asset": installed.asset,
        "sha256": installed.sha256,
        "binaryPath": installed.binary_path.display().to_string(),
        "status": status,
    }))
}

#[tauri::command]
pub async fn start_blood_browser_runtime(
    app: tauri::AppHandle,
    _request: Option<Value>,
) -> Result<Value, String> {
    super::daemon::clear_auto_install_cooldown();
    let cfg = super::active_blood_runtime_config();
    let conn = ensure_blood_daemon_running(&cfg).await?;
    let status = collect_engine_status();
    let _ = app.emit("browser:engine-changed", status.clone());
    Ok(json!({
        "ok": true,
        "transport": conn.transport.as_str(),
        "baseUrl": conn.base_url,
        "status": status,
    }))
}

#[tauri::command]
pub async fn stop_blood_browser_runtime(
    app: tauri::AppHandle,
    _request: Option<Value>,
) -> Result<Value, String> {
    let app_clone = app.clone();
    let status = tauri::async_runtime::spawn_blocking(move || {
        close_all_blood_surfaces_with_app(Some(&app_clone));
        stop_blood_daemon();
        collect_engine_status()
    })
    .await
    .map_err(|err| format!("Stop Blood runtime task failed: {err}"))?;
    let _ = app.emit("browser:engine-changed", status.clone());
    Ok(json!({ "ok": true, "status": status }))
}

#[tauri::command]
pub async fn dispatch_blood_browser_input(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| crate::browser::ERR_INVALID.to_string())?;
    let surface_id = req
        .get("surfaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| crate::browser::ERR_INVALID.to_string())?;
    dispatch_blood_input(Some(&app), surface_id, &req).await
}

#[tauri::command]
pub async fn capture_blood_browser_frame(
    _app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request)
        .cloned()
        .ok_or_else(|| crate::browser::ERR_INVALID.to_string())?;
    let surface_id = req
        .get("surfaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| crate::browser::ERR_INVALID.to_string())?;
    let format = req.get("format").and_then(Value::as_str).unwrap_or("png");
    let quality = req.get("quality").and_then(Value::as_u64).unwrap_or(85) as u8;
    capture_blood_frame(surface_id, format, quality).await
}
