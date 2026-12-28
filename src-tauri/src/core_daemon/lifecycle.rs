use std::sync::atomic::{AtomicBool, Ordering};

use crate::logger::log_trace;

static DAEMON_REMOTE_GATEWAY_STARTED: AtomicBool = AtomicBool::new(false);

/// Parses a semantic version string (e.g., `"v0.1.139"` or `"0.1.139-rc1+build.4"`)
/// into `(major, minor, patch)`. Returns `None` if any of the 3 numeric components
/// are missing or invalid.
pub fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let without_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = without_v.split(['-', '+']).next()?.trim();
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

/// Returns `true` iff `running_version` is strictly older than `client_version`.
/// Never triggers a downgrade or replacement loop on equal, newer, or unparseable versions.
pub fn is_daemon_older(running_version: &str, client_version: &str) -> bool {
    match (
        parse_semver_tuple(running_version),
        parse_semver_tuple(client_version),
    ) {
        (Some(running), Some(client)) => running < client,
        _ => false,
    }
}

/// Returns `true` when an already-running daemon should be gracefully replaced
/// by the current client's bundled version.
pub fn should_replace_running_daemon(
    running_version: Option<&str>,
    client_version: &str,
) -> bool {
    match running_version {
        Some(running) => is_daemon_older(running, client_version),
        None => false,
    }
}

/// Starts the remote gateway inside the persistent `kite-core --daemon` process.
/// Guarded by an `AtomicBool` so it executes at most once per daemon process.
pub fn start_daemon_hosted_remote_gateway() {
    if DAEMON_REMOTE_GATEWAY_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    log_trace("kite-core daemon starting hosted remote gateway (if enabled)");
    crate::remote::start_remote_gateway_if_enabled();
}

/// Returns `true` only when the desktop GUI process should host the remote gateway
/// itself (i.e., no external `kite-core --daemon` owns it, or an explicit env
/// override forces GUI hosting).
pub fn should_gui_host_remote_gateway(external_daemon_owner: bool, env_force_gui: bool) -> bool {
    !external_daemon_owner || env_force_gui
}

/// Handles `remote.gateway.sync` from the GUI so toggling Remote Control ON/OFF
/// updates the daemon-hosted remote gateway listener immediately.
pub fn handle_daemon_remote_gateway_sync(
    params: Option<&serde_json::Value>,
) -> Result<serde_json::Value, String> {
    let enabled = params
        .and_then(|p| p.get("enabled"))
        .and_then(|v| v.as_bool());
    crate::remote::sync_daemon_remote_gateway(enabled);
    Ok(serde_json::json!({ "synced": true, "enabled": enabled }))
}

/// Starts daemon-owned background services AFTER the named pipe / Unix socket
/// is bound so client handshakes complete in <50ms without triggering split-brain
/// fallbacks or loading full `PersistStores` into the daemon process.
pub(crate) fn spawn_daemon_background_services() {
    static DAEMON_BG_STARTED: AtomicBool = AtomicBool::new(false);
    if DAEMON_BG_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-core-bg-init".to_string())
        .spawn(|| {
            // Ensure lightweight SQLite schema is initialized without loading PersistStores.
            let _ = crate::persist::db_connection();
            crate::dispatch_wire::start_background();
            start_daemon_hosted_remote_gateway();
            let resource_settings = crate::native_agent::load_runtime_resource_settings();
            if super::server::should_start_mcp_http_hub_with(
                &resource_settings,
                crate::dispatch::mcp_http::mcp_hub_enabled_from_env(),
            ) && crate::dispatch::mcp_http::start_mcp_http_hub_background().is_some()
            {
                let count = crate::plugin_runtime::sync_mcp_hub_only(None);
                log_trace(&format!(
                    "kite-core synced {count} plugin(s) into SharedStdioMcpHub"
                ));
                let _ = std::thread::Builder::new()
                    .name("kite-core-mcp-reaper".to_string())
                    .spawn(|| loop {
                        std::thread::sleep(std::time::Duration::from_secs(60));
                        let reaped = crate::dispatch::mcp_hub::reap_idle_upstream_servers(
                            crate::dispatch::mcp_hub::DEFAULT_MCP_IDLE_TIMEOUT,
                        );
                        if reaped > 0 {
                            log_trace(&format!(
                                "kite-core reaped {reaped} idle MCP upstream server(s)"
                            ));
                        }
                    });
            }
        });
}

#[cfg(test)]
#[path = "lifecycle_tests.rs"]
mod tests;
