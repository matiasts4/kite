//! Tauri IPC commands and high-level `open` execution helper for Kite Browser v2
//! External Browser Attach (Chrome / Brave / Edge over strictly loopback CDP).

use std::path::PathBuf;
use std::time::{Duration, Instant};

use kite_browser_core::chrome_profile::{
    discover_local_chrome_installations, DiscoveredChromeInstallation,
};
use serde_json::{json, Value};
use tauri::Emitter;

use crate::persist::body;

use super::{
    attach_registry, browser_kind_slug, connect_local_chrome, current_chrome_attach_status,
    disconnect_local_chrome, launch_local_chrome_with_debug_port, managed_external_profile_dir,
    open_or_reuse_chrome_tab, pick_available_loopback_port, select_matching_installation,
    ChromeAttachStatus, CHROME_LAUNCH_POLL_STEP_MS, CHROME_LAUNCH_POLL_TIMEOUT_MS,
};

/// High-level `open` execution helper for External Browser mode (keeps `dispatch_actions.rs` <= 1k lines).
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
    .map_err(|e| format!("Could not scan installed browsers: {e}"))?;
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
    let browser_kind = req
        .get("browserKind")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let executable_path = req
        .get("executablePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let profile_dir = req
        .get("profileDirectory")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let user_data_dir = req
        .get("userDataDir")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let explicit_port = req
        .get("cdpPort")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p > 0);
    // Default to 1-click launch-if-needed when connecting from the Settings UI.
    let launch_if_needed = req
        .get("launchIfNeeded")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let extra_probe_dirs: Vec<PathBuf> = ["chrome", "brave", "edge", "chromium"]
        .iter()
        .map(|slug| managed_external_profile_dir(&app, slug))
        .filter(|p| p.is_dir())
        .collect();

    let connect_res = connect_local_chrome(
        profile_dir.as_deref(),
        explicit_port,
        user_data_dir.as_deref(),
        browser_kind.as_deref(),
        executable_path.as_deref(),
        &extra_probe_dirs,
    )
    .await;

    let (status, installs, persisted_kind, persisted_exe) = match connect_res {
        Ok((st, insts)) => {
            let matched = select_matching_installation(
                &insts,
                browser_kind.as_deref(),
                executable_path.as_deref(),
                user_data_dir.as_deref(),
            );
            let kind = browser_kind
                .clone()
                .or_else(|| matched.map(|m| browser_kind_slug(m.kind).to_string()));
            let exe = executable_path
                .clone()
                .or_else(|| matched.and_then(|m| m.executable_path.clone()));
            (st, insts, kind, exe)
        }
        Err(err) if launch_if_needed => {
            let installs = tokio::task::spawn_blocking(move || {
                discover_local_chrome_installations(None)
            })
            .await
            .unwrap_or_default();
            let chosen = select_matching_installation(
                &installs,
                browser_kind.as_deref(),
                executable_path.as_deref(),
                user_data_dir.as_deref(),
            );
            let Some(exe) = executable_path
                .clone()
                .or_else(|| chosen.and_then(|i| i.executable_path.clone()))
            else {
                return Err(
                    "No compatible browser (Chrome, Brave, or Edge) was found on this computer."
                        .to_string(),
                );
            };
            let chosen_kind = browser_kind
                .clone()
                .or_else(|| chosen.map(|i| browser_kind_slug(i.kind).to_string()))
                .unwrap_or_else(|| "browser".to_string());
            let chosen_name = chosen
                .map(|i| i.browser_name.clone())
                .unwrap_or_else(|| "Browser".to_string());
            let port = pick_available_loopback_port(explicit_port);
            let managed_dir = managed_external_profile_dir(&app, &chosen_kind);

            launch_local_chrome_with_debug_port(
                &exe,
                profile_dir.as_deref(),
                port,
                Some(&managed_dir),
            )?;

            // Poll cleanly up to 10s so cold browser startup on Windows never flakes.
            let deadline = Instant::now() + Duration::from_millis(CHROME_LAUNCH_POLL_TIMEOUT_MS);
            let mut last_poll_err = err;
            let mut connected_pair: Option<(ChromeAttachStatus, Vec<DiscoveredChromeInstallation>)> =
                None;
            while Instant::now() < deadline {
                tokio::time::sleep(Duration::from_millis(CHROME_LAUNCH_POLL_STEP_MS)).await;
                match connect_local_chrome(
                    profile_dir.as_deref(),
                    Some(port),
                    None,
                    Some(&chosen_kind),
                    Some(&exe),
                    std::slice::from_ref(&managed_dir),
                )
                .await
                {
                    Ok(pair) => {
                        connected_pair = Some(pair);
                        break;
                    }
                    Err(e) => {
                        last_poll_err = e;
                    }
                }
            }
            let (mut st, insts) = connected_pair.ok_or_else(|| {
                let msg = format!(
                    "Opened {chosen_name}, but it did not answer on localhost:{port} in time. Try clicking Connect again."
                );
                if let Ok(mut guard) = attach_registry().lock() {
                    guard.connected = false;
                    guard.last_error = Some(msg.clone());
                }
                let _ = last_poll_err;
                msg
            })?;
            if st.browser_name.is_none() {
                st.browser_name = Some(chosen_name.clone());
                if let Ok(mut guard) = attach_registry().lock() {
                    guard.browser_name = Some(chosen_name);
                }
            }
            (st, insts, Some(chosen_kind), Some(exe))
        }
        Err(err) => return Err(err),
    };

    let mut policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
    policy.engine_mode = kite_browser_core::engine::BrowserEngineMode::Webview2;
    policy.agent_engine = kite_browser_core::engine::AgentBrowserEngine::LocalChrome;
    if persisted_kind.is_some() {
        policy.local_chrome.browser_kind = persisted_kind;
    }
    if persisted_exe.is_some() {
        policy.local_chrome.executable_path = persisted_exe;
    }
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
