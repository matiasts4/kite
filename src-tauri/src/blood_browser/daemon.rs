//! Managed lifecycle controller for `blood-browser serve --cdp` across
//! Native, WSL2, Docker Desktop, and External CDP transports.

use std::net::TcpListener;
use std::path::PathBuf;
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use kite_browser_core::engine::{BloodRuntimeConfig, BloodTransportMode};
use tauri::Emitter;
use uuid::Uuid;

use crate::hidden_exec::hidden_command;

use super::config::{
    append_query_token, blood_engines_dir, detect_docker_available, detect_wsl_linux_distros,
    managed_binary_path_for_transport, native_cdp_supported, resolve_effective_transport,
    windows_path_to_wsl,
};

const DOCKER_BASE_IMAGE: &str = "debian:bookworm-slim";
const AUTO_INSTALL_COOLDOWN: Duration = Duration::from_secs(60);
const DEFAULT_IDLE_STOP_SECS: u64 = 90;

static IDLE_SHUTDOWN_GEN: AtomicU64 = AtomicU64::new(0);

/// Serializes concurrent Blood runtime installs, cold starts, and idle teardowns across
/// parallel swarm subagents so only one binary install / daemon boot runs at a time.
pub(crate) fn bootstrap_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Connection details needed by CDP HTTP & WebSocket clients to talk to the running Blood daemon.
#[derive(Debug, Clone)]
pub struct BloodDaemonConnection {
    pub transport: BloodTransportMode,
    pub base_url: String,
    pub token: Option<String>,
}

/// Lightweight snapshot for `BrowserEngineStatus`.
#[derive(Debug, Clone, Default)]
pub struct DaemonSnapshot {
    pub running: bool,
    pub transport: Option<BloodTransportMode>,
    pub base_url: Option<String>,
    pub last_error: Option<String>,
}

struct ManagedBloodDaemon {
    transport: BloodTransportMode,
    base_url: String,
    token: Option<String>,
    child: Option<Child>,
    docker_container_name: Option<String>,
}

impl ManagedBloodDaemon {
    fn is_alive(&mut self) -> bool {
        if let Some(child) = self.child.as_mut() {
            matches!(child.try_wait(), Ok(None))
        } else {
            self.transport == BloodTransportMode::External
        }
    }
}

impl Drop for ManagedBloodDaemon {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(name) = self.docker_container_name.take() {
            let bin = if cfg!(windows) { "docker.exe" } else { "docker" };
            let _ = hidden_command(bin)
                .args(["rm", "-f", &name])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
    }
}

#[derive(Default)]
struct DaemonSlot {
    active: Option<ManagedBloodDaemon>,
    last_error: Option<String>,
    last_auto_install_failed_at: Option<Instant>,
}

fn daemon_slot() -> &'static Mutex<DaemonSlot> {
    static CELL: OnceLock<Mutex<DaemonSlot>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(DaemonSlot::default()))
}

pub fn current_daemon_snapshot() -> DaemonSnapshot {
    let Ok(mut guard) = daemon_slot().lock() else {
        return DaemonSnapshot::default();
    };
    let alive = guard.active.as_mut().is_some_and(ManagedBloodDaemon::is_alive);
    if !alive {
        guard.active = None;
    }
    match guard.active.as_ref() {
        Some(active) => DaemonSnapshot {
            running: true,
            transport: Some(active.transport),
            base_url: Some(active.base_url.clone()),
            last_error: guard.last_error.clone(),
        },
        None => DaemonSnapshot {
            running: false,
            transport: None,
            base_url: None,
            last_error: guard.last_error.clone(),
        },
    }
}

pub fn stop_blood_daemon() {
    cancel_idle_shutdown_timer();
    if let Ok(mut guard) = daemon_slot().lock() {
        let _ = guard.active.take();
        guard.last_error = None;
    }
}

fn record_daemon_error(msg: &str) {
    if let Ok(mut guard) = daemon_slot().lock() {
        guard.last_error = Some(msg.to_string());
    }
}

fn record_auto_install_failure(msg: &str) {
    if let Ok(mut guard) = daemon_slot().lock() {
        guard.last_error = Some(msg.to_string());
        guard.last_auto_install_failed_at = Some(Instant::now());
    }
}

/// Clears any temporary offline auto-install failure cooldown (called after manual actions or
/// runtime transport changes).
pub(crate) fn clear_auto_install_cooldown() {
    if let Ok(mut guard) = daemon_slot().lock() {
        guard.last_auto_install_failed_at = None;
    }
}

fn remaining_auto_install_cooldown() -> Option<(Duration, Option<String>)> {
    let guard = daemon_slot().lock().ok()?;
    let failed_at = guard.last_auto_install_failed_at?;
    let elapsed = failed_at.elapsed();
    if elapsed < AUTO_INSTALL_COOLDOWN {
        Some((AUTO_INSTALL_COOLDOWN - elapsed, guard.last_error.clone()))
    } else {
        None
    }
}

fn parse_auto_install_flag(raw: Option<&str>) -> bool {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) if matches!(v.to_ascii_lowercase().as_str(), "0" | "false" | "no" | "off") => false,
        _ => true,
    }
}

fn auto_install_enabled() -> bool {
    let raw = std::env::var("KITE_BLOOD_AUTO_INSTALL").ok();
    parse_auto_install_flag(raw.as_deref())
}

fn parse_idle_shutdown_delay(raw: Option<&str>) -> Option<Duration> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        Some(v) => match v.parse::<u64>() {
            Ok(0) => None,
            Ok(secs) => Some(Duration::from_secs(secs.clamp(1, 3600))),
            Err(_) => Some(Duration::from_secs(DEFAULT_IDLE_STOP_SECS)),
        },
        None => Some(Duration::from_secs(DEFAULT_IDLE_STOP_SECS)),
    }
}

/// Grace window before auto-stopping an idle Blood daemon once all agent Blood tabs close.
/// Controlled by `KITE_BLOOD_IDLE_STOP_SECS` (default `90`; `0` disables idle auto-stop).
pub fn blood_idle_shutdown_delay() -> Option<Duration> {
    let raw = std::env::var("KITE_BLOOD_IDLE_STOP_SECS").ok();
    parse_idle_shutdown_delay(raw.as_deref())
}

/// Cancels any pending idle auto-stop timer because an agent tab opened or daemon state changed.
pub fn cancel_idle_shutdown_timer() -> u64 {
    IDLE_SHUTDOWN_GEN.fetch_add(1, Ordering::AcqRel) + 1
}

/// Broadcasts the current engine status snapshot asynchronously to the desktop UI.
pub(crate) fn emit_engine_status_changed(app: Option<&tauri::AppHandle>) {
    let Some(handle) = app
        .cloned()
        .or_else(crate::browser::cached_app_handle)
        .or_else(|| crate::get_app_handle().cloned())
    else {
        return;
    };
    let task = async move {
        if let Ok(status) = tokio::task::spawn_blocking(super::config::collect_engine_status).await {
            let _ = handle.emit("browser:engine-changed", status);
        }
    };
    if let Ok(rt) = tokio::runtime::Handle::try_current() {
        rt.spawn(task);
    } else {
        tauri::async_runtime::spawn(task);
    }
}

fn spawn_async_task<F>(fut: F)
where
    F: std::future::Future<Output = ()> + Send + 'static,
{
    if let Ok(rt) = tokio::runtime::Handle::try_current() {
        rt.spawn(fut);
    } else {
        tauri::async_runtime::spawn(fut);
    }
}

/// Schedules an automatic daemon teardown after `delay` if zero Blood tabs remain active.
pub(crate) fn schedule_idle_shutdown_with_delay(delay: Duration, app: Option<tauri::AppHandle>) {
    if super::session::active_blood_session_count() > 0 || !current_daemon_snapshot().running {
        return;
    }
    let token = IDLE_SHUTDOWN_GEN.fetch_add(1, Ordering::AcqRel) + 1;
    spawn_async_task(async move {
        tokio::time::sleep(delay).await;
        if IDLE_SHUTDOWN_GEN.load(Ordering::Acquire) != token {
            return;
        }
        if super::session::active_blood_session_count() > 0 || !current_daemon_snapshot().running {
            return;
        }
        let _boot_guard = bootstrap_lock().lock().await;
        if IDLE_SHUTDOWN_GEN.load(Ordering::Acquire) != token
            || super::session::active_blood_session_count() > 0
            || !current_daemon_snapshot().running
        {
            return;
        }
        crate::logger::log_trace(
            "[blood-browser] idle grace window elapsed with 0 active agent tabs; stopping runtime to reclaim RAM",
        );
        let _ = tokio::task::spawn_blocking(stop_blood_daemon).await;
        emit_engine_status_changed(app.as_ref());
    });
}

/// Schedules idle auto-stop using the configured grace period once the last Blood tab closes.
pub fn schedule_idle_shutdown_if_unused(app: Option<tauri::AppHandle>) {
    let Some(delay) = blood_idle_shutdown_delay() else {
        return;
    };
    schedule_idle_shutdown_with_delay(delay, app);
}

fn allocate_loopback_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|err| format!("Failed to allocate ephemeral loopback port for Blood Browser: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("Failed to read ephemeral Blood Browser port: {err}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// Probes `GET /json/version` (with optional Bearer token) until Blood Browser responds HTTP 200.
pub async fn probe_blood_cdp_ready(base_url: &str, token: Option<&str>, timeout_ms: u64) -> Result<(), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_millis(timeout_ms.clamp(300, 5000)))
        .build()
        .map_err(|err| format!("HTTP client error: {err}"))?;
    let url = format!("{}/json/version", base_url.trim_end_matches('/'));
    let mut req = client.get(&url);
    if let Some(tok) = token.filter(|t| !t.trim().is_empty()) {
        req = req.header("Authorization", format!("Bearer {tok}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|err| format!("Blood CDP endpoint {url} unreachable: {err}"))?;
    if !resp.status().is_success() {
        return Err(format!("Blood CDP {url} returned HTTP {}", resp.status()));
    }
    Ok(())
}

/// Builds the Docker command arguments for running official Linux `blood-browser serve --cdp`.
pub fn build_docker_run_args(
    container_name: &str,
    host_port: u16,
    engines_dir: &str,
    binary_name: &str,
    token: &str,
    ca_bundle_path: Option<&str>,
    fonts_dir: Option<&str>,
) -> Vec<String> {
    let mount_spec = format!("{engines_dir}:/opt/blood:ro");
    let port_spec = format!("127.0.0.1:{host_port}:9222");
    let inner_cmd = format!(
        "cp /opt/blood/{binary_name} /tmp/blood-browser && chmod +x /tmp/blood-browser && exec /tmp/blood-browser serve --cdp --shared --allow-private-networks --host 0.0.0.0 --port 9222 --token {token} --host-resolver-rules=\"MAP localhost host.docker.internal, MAP 127.0.0.1 host.docker.internal\""
    );
    let mut args = vec![
        "run".to_string(),
        "--rm".to_string(),
        "--name".to_string(),
        container_name.to_string(),
        "--init".to_string(),
        "-p".to_string(),
        port_spec,
        "--add-host".to_string(),
        "host.docker.internal:host-gateway".to_string(),
        "-v".to_string(),
        mount_spec,
    ];
    if let Some(ca_path) = ca_bundle_path.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("-v".to_string());
        args.push(format!("{ca_path}:/etc/ssl/certs/ca-certificates.crt:ro"));
        args.push("-v".to_string());
        args.push(format!("{ca_path}:/etc/ssl/cert.pem:ro"));
        args.push("-e".to_string());
        args.push("SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt".to_string());
    }
    if let Some(fonts) = fonts_dir.map(str::trim).filter(|s| !s.is_empty()) {
        args.push("-v".to_string());
        args.push(format!("{fonts}:/usr/share/fonts:ro"));
    }
    args.extend([
        DOCKER_BASE_IMAGE.to_string(),
        "sh".to_string(),
        "-c".to_string(),
        inner_cmd,
    ]);
    args
}

async fn resolve_or_auto_install_binary_for_launch(
    cfg: &BloodRuntimeConfig,
    transport: BloodTransportMode,
) -> Result<PathBuf, String> {
    if let Some(custom) = cfg.binary_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let path = PathBuf::from(custom);
        if path.exists() {
            return Ok(path);
        }
        return Err(format!("Configured Blood Browser binary not found: {custom}"));
    }
    let managed = managed_binary_path_for_transport(transport)
        .ok_or_else(|| format!("No Blood Browser binary mapping for transport `{}`", transport.as_str()))?;
    if managed.exists() {
        return Ok(managed);
    }
    if !auto_install_enabled() {
        return Err(format!(
            "blood_not_installed: Blood Browser binary is not installed yet at {} (auto-install disabled via KITE_BLOOD_AUTO_INSTALL).",
            managed.display()
        ));
    }
    if let Some((remaining, prev_err)) = remaining_auto_install_cooldown() {
        let detail = prev_err.unwrap_or_else(|| "previous download failed".to_string());
        return Err(format!(
            "blood_auto_install_cooldown: retrying in {}s ({detail})",
            remaining.as_secs().max(1)
        ));
    }
    crate::logger::log_trace(&format!(
        "[blood-browser] managed binary missing for `{}`; auto-installing official SHA-256 verified runtime",
        transport.as_str()
    ));
    match super::installer::install_blood_browser_for_transport(transport, None).await {
        Ok(installed) => {
            clear_auto_install_cooldown();
            if let Ok(mut guard) = daemon_slot().lock() {
                guard.last_error = None;
            }
            emit_engine_status_changed(None);
            Ok(installed.binary_path)
        }
        Err(err) => {
            let msg = format!("blood_auto_install_failed: {err}");
            record_auto_install_failure(&msg);
            emit_engine_status_changed(None);
            Err(msg)
        }
    }
}

fn live_connection_if_running() -> Option<BloodDaemonConnection> {
    let mut guard = daemon_slot().lock().ok()?;
    let alive = guard.active.as_mut().is_some_and(ManagedBloodDaemon::is_alive);
    if !alive {
        guard.active = None;
        return None;
    }
    let active = guard.active.as_ref()?;
    Some(BloodDaemonConnection {
        transport: active.transport,
        base_url: active.base_url.clone(),
        token: active.token.clone(),
    })
}

/// Ensures the Blood Browser CDP daemon is installed, running, and reachable.
/// Serializes parallel swarm agent calls under a single-flight lock, auto-installs the
/// SHA-256-verified Blood binary on first run if missing, and broadcasts UI status updates.
pub async fn ensure_blood_daemon_running(
    cfg: &BloodRuntimeConfig,
) -> Result<BloodDaemonConnection, String> {
    if let Some(conn) = live_connection_if_running() {
        cancel_idle_shutdown_timer();
        return Ok(conn);
    }

    let _boot_guard = bootstrap_lock().lock().await;
    if let Some(conn) = live_connection_if_running() {
        cancel_idle_shutdown_timer();
        return Ok(conn);
    }

    let (docker_ok, wsl_distros, native_ok) = tokio::task::spawn_blocking(|| {
        (
            detect_docker_available(),
            detect_wsl_linux_distros(),
            native_cdp_supported(),
        )
    })
    .await
    .map_err(|err| format!("Host runtime detection task failed: {err}"))?;

    let transport = resolve_effective_transport(cfg, docker_ok, &wsl_distros, native_ok).ok_or_else(|| {
        let msg = "blood_runtime_unavailable: no supported Blood Browser runtime detected (install Docker Desktop, a Linux WSL2 distribution, or configure an external Blood CDP URL).";
        record_daemon_error(msg);
        emit_engine_status_changed(None);
        msg.to_string()
    })?;

    if transport == BloodTransportMode::External {
        let raw_url = cfg
            .external_cdp_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "blood_external_url_missing: set externalCdpUrl for External Blood transport".to_string())?;
        let base_url = raw_url.trim_end_matches('/').to_string();
        probe_blood_cdp_ready(&base_url, None, 2000).await.map_err(|err| {
            record_daemon_error(&err);
            emit_engine_status_changed(None);
            err
        })?;
        let conn = BloodDaemonConnection {
            transport,
            base_url: base_url.clone(),
            token: None,
        };
        if let Ok(mut guard) = daemon_slot().lock() {
            guard.active = Some(ManagedBloodDaemon {
                transport,
                base_url,
                token: None,
                child: None,
                docker_container_name: None,
            });
            guard.last_error = None;
        }
        cancel_idle_shutdown_timer();
        emit_engine_status_changed(None);
        return Ok(conn);
    }

    let binary_path = resolve_or_auto_install_binary_for_launch(cfg, transport)
        .await
        .map_err(|err| {
            record_daemon_error(&err);
            err
        })?;
    let port = allocate_loopback_port()?;
    let base_url = format!("http://127.0.0.1:{port}");
    let (child, token, container_name) = match transport {
        BloodTransportMode::Native => {
            let child = hidden_command(&binary_path)
                .args([
                    "serve",
                    "--cdp",
                    "--shared",
                    "--allow-private-networks",
                    "--host",
                    "127.0.0.1",
                    "--port",
                    &port.to_string(),
                ])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|err| format!("Failed to spawn native Blood Browser: {err}"))?;
            (child, None, None)
        }
        BloodTransportMode::Wsl => {
            let distro = cfg
                .wsl_distro
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| wsl_distros.first().cloned())
                .ok_or_else(|| "No WSL2 Linux distribution found".to_string())?;
            let wsl_bin = windows_path_to_wsl(&binary_path)
                .ok_or_else(|| format!("Cannot translate {} to WSL path", binary_path.display()))?;
            let shell_cmd = format!(
                "chmod +x '{wsl_bin}' && exec '{wsl_bin}' serve --cdp --shared --allow-private-networks --host 127.0.0.1 --port {port}"
            );
            let child = hidden_command("wsl.exe")
                .args(["-d", &distro, "--", "sh", "-c", &shell_cmd])
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|err| format!("Failed to spawn Blood Browser in WSL distro `{distro}`: {err}"))?;
            (child, None, None)
        }
        BloodTransportMode::Docker => {
            let ca_bundle = super::installer::ensure_ca_bundle()
                .await
                .map_err(|err| {
                    record_daemon_error(&err);
                    err
                })?;
            let ca_bundle_str = ca_bundle.display().to_string();
            let fonts_dir_str = tokio::task::spawn_blocking(super::installer::ensure_curated_fonts_dir)
                .await
                .ok()
                .flatten()
                .map(|p| p.display().to_string());
            let token = Uuid::new_v4().simple().to_string();
            let container = format!("kite-blood-{}", &Uuid::new_v4().simple().to_string()[..10]);
            let engines_dir = blood_engines_dir().display().to_string();
            let binary_name = binary_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("blood-browser-linux-x64");
            let args = build_docker_run_args(
                &container,
                port,
                &engines_dir,
                binary_name,
                &token,
                Some(&ca_bundle_str),
                fonts_dir_str.as_deref(),
            );
            let bin = if cfg!(windows) { "docker.exe" } else { "docker" };
            let child = hidden_command(bin)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|err| format!("Failed to start Blood Browser Docker container: {err}"))?;
            (child, Some(token), Some(container))
        }
        BloodTransportMode::Auto | BloodTransportMode::External => unreachable!(),
    };

    if let Ok(mut guard) = daemon_slot().lock() {
        guard.active = Some(ManagedBloodDaemon {
            transport,
            base_url: base_url.clone(),
            token: token.clone(),
            child: Some(child),
            docker_container_name: container_name,
        });
        guard.last_error = None;
    }

    // Wait up to 25 seconds (allows first-time `debian:bookworm-slim` pull if Docker caches cold).
    let mut last_err = String::new();
    for _ in 0..100 {
        match probe_blood_cdp_ready(&base_url, token.as_deref(), 500).await {
            Ok(()) => {
                cancel_idle_shutdown_timer();
                emit_engine_status_changed(None);
                return Ok(BloodDaemonConnection {
                    transport,
                    base_url,
                    token,
                });
            }
            Err(err) => {
                last_err = err;
                let still_alive = daemon_slot()
                    .lock()
                    .ok()
                    .and_then(|mut g| g.active.as_mut().map(ManagedBloodDaemon::is_alive))
                    .unwrap_or(false);
                if !still_alive {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
        }
    }

    stop_blood_daemon();
    let msg = format!(
        "Blood Browser daemon ({}) failed to become ready at {base_url}: {last_err}",
        transport.as_str()
    );
    record_daemon_error(&msg);
    emit_engine_status_changed(None);
    Err(msg)
}

/// Formats an authenticated WebSocket URL for the currently running Blood daemon.
pub fn authenticate_ws_url(ws_url: &str, token: Option<&str>) -> String {
    match token {
        Some(tok) if !tok.trim().is_empty() => append_query_token(ws_url, tok),
        _ => ws_url.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn docker_run_args_bind_loopback_and_enable_host_gateway_and_token() {
        let args = build_docker_run_args(
            "kite-blood-abc",
            19222,
            r"C:\kite\engines\blood-browser",
            "blood-browser-linux-x64",
            "secret123",
            Some(r"C:\kite\engines\blood-browser\ca-certificates.crt"),
            Some(r"C:\Windows\Fonts"),
        );
        assert!(args.contains(&"127.0.0.1:19222:9222".to_string()));
        assert!(args.contains(&"host.docker.internal:host-gateway".to_string()));
        assert!(args.contains(&"kite-blood-abc".to_string()));
        assert!(args.contains(&r"C:\kite\engines\blood-browser\ca-certificates.crt:/etc/ssl/certs/ca-certificates.crt:ro".to_string()));
        assert!(args.contains(&r"C:\kite\engines\blood-browser\ca-certificates.crt:/etc/ssl/cert.pem:ro".to_string()));
        assert!(args.contains(&"SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt".to_string()));
        assert!(args.contains(&r"C:\Windows\Fonts:/usr/share/fonts:ro".to_string()));
        let shell = args.last().expect("inner shell cmd");
        assert!(shell.contains("--cdp"));
        assert!(shell.contains("--shared"));
        assert!(shell.contains("--allow-private-networks"));
        assert!(shell.contains("--token secret123"));
        assert!(shell.contains("MAP localhost host.docker.internal"));
    }

    #[test]
    fn auto_install_and_idle_shutdown_flags_parse_safely() {
        assert!(parse_auto_install_flag(None));
        assert!(parse_auto_install_flag(Some("1")));
        assert!(parse_auto_install_flag(Some("true")));
        assert!(!parse_auto_install_flag(Some("0")));
        assert!(!parse_auto_install_flag(Some("false")));
        assert!(!parse_auto_install_flag(Some("OFF")));

        assert_eq!(parse_idle_shutdown_delay(None), Some(Duration::from_secs(DEFAULT_IDLE_STOP_SECS)));
        assert_eq!(parse_idle_shutdown_delay(Some("0")), None);
        assert_eq!(parse_idle_shutdown_delay(Some("15")), Some(Duration::from_secs(15)));
        assert_eq!(parse_idle_shutdown_delay(Some("99999")), Some(Duration::from_secs(3600)));
        assert_eq!(parse_idle_shutdown_delay(Some("invalid")), Some(Duration::from_secs(DEFAULT_IDLE_STOP_SECS)));
    }

    #[test]
    fn auto_install_cooldown_records_and_clears_cleanly() {
        clear_auto_install_cooldown();
        assert!(remaining_auto_install_cooldown().is_none());
        record_auto_install_failure("offline");
        let rem = remaining_auto_install_cooldown().expect("cooldown active");
        assert!(rem.0 > Duration::from_secs(0));
        assert_eq!(rem.1.as_deref(), Some("offline"));
        clear_auto_install_cooldown();
        assert!(remaining_auto_install_cooldown().is_none());
        if let Ok(mut guard) = daemon_slot().lock() {
            guard.last_error = None;
        }
    }

    #[tokio::test]
    async fn idle_shutdown_timer_stops_unused_daemon_and_respects_cancellation() {
        stop_blood_daemon();
        // Seed an active External daemon slot with 0 active Blood sessions.
        if let Ok(mut guard) = daemon_slot().lock() {
            guard.active = Some(ManagedBloodDaemon {
                transport: BloodTransportMode::External,
                base_url: "http://127.0.0.1:19999".to_string(),
                token: None,
                child: None,
                docker_container_name: None,
            });
        }
        assert!(current_daemon_snapshot().running);

        // 1. Schedule idle shutdown and cancel before it elapses -> daemon stays alive.
        schedule_idle_shutdown_with_delay(Duration::from_millis(45), None);
        cancel_idle_shutdown_timer();
        tokio::time::sleep(Duration::from_millis(80)).await;
        assert!(current_daemon_snapshot().running, "cancelled timer must not stop daemon");

        // 2. Schedule idle shutdown without cancellation -> daemon stops cleanly.
        schedule_idle_shutdown_with_delay(Duration::from_millis(40), None);
        tokio::time::sleep(Duration::from_millis(120)).await;
        assert!(!current_daemon_snapshot().running, "idle timer must stop unused daemon");
    }
}
