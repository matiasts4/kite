//! Kite-owned pluggable browser engine controller and upstream MIT Blood Browser
//! runtime integration (`context-dot-dev/blood-browser`).
//!
//! Keeps all WebView2/Chromium code intact while allowing instant switching between
//! `webview2`, `blood`, and `disabled` (zero WebView2 child surfaces / zero browser RAM).

pub mod agent_dispatch;
pub mod config;
pub mod daemon;
pub mod installer;
pub mod ipc;
pub mod screencast;
pub mod session;

use kite_browser_core::engine::{BloodRuntimeConfig, BrowserEngineMode};

/// Returns the persisted browser engine mode (honoring optional `KITE_BROWSER_ENGINE` override).
pub fn active_engine_mode() -> BrowserEngineMode {
    if let Ok(raw) = std::env::var("KITE_BROWSER_ENGINE") {
        if let Some(mode) = BrowserEngineMode::parse_lossy(&raw) {
            return mode;
        }
    }
    crate::browser_policy::load_policy_from_disk()
        .map(|p| p.engine_mode)
        .unwrap_or_default()
}

/// Returns the persisted Blood Browser runtime configuration.
pub fn active_blood_runtime_config() -> BloodRuntimeConfig {
    let mut cfg = crate::browser_policy::load_policy_from_disk()
        .map(|p| p.blood_runtime)
        .unwrap_or_default();
    if let Ok(url) = std::env::var("KITE_BLOOD_CDP_URL") {
        let trimmed = url.trim();
        if !trimmed.is_empty() {
            cfg.external_cdp_url = Some(trimmed.to_string());
        }
    }
    cfg
}

pub fn is_browser_disabled() -> bool {
    active_engine_mode().is_disabled()
}

pub fn is_blood_engine_active() -> bool {
    active_engine_mode().is_blood_enabled()
}

/// Cleanly stops any managed Blood Browser process or Docker container (safe on exit).
pub fn shutdown_blood_browser_runtime() {
    session::close_all_blood_surfaces();
    daemon::stop_blood_daemon();
}
