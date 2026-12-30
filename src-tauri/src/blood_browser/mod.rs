//! Kite-owned Hybrid Browser engine controller and upstream MIT Blood Browser
//! runtime integration (`context-dot-dev/blood-browser`).
//!
//! Human tabs always run in native WebView2 (60 FPS GPU) unless disabled (0 RAM),
//! while AI agent tabs (`kite_browser`) default to Blood Browser (~31 MiB/tab) with
//! automatic fallback to WebView2 when Blood runtime is unavailable.

pub mod config;
pub mod daemon;
pub mod installer;
pub mod ipc;
pub mod screencast;
pub mod session;

use kite_browser_core::engine::{AgentBrowserEngine, BloodRuntimeConfig, BrowserEngineMode};

/// Returns the persisted human browser mode (honoring optional `KITE_BROWSER_ENGINE` override).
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

/// Returns the persisted AI agent browser engine (`blood` default, or `webview2`).
pub fn active_agent_engine() -> AgentBrowserEngine {
    if let Ok(raw) = std::env::var("KITE_AGENT_BROWSER_ENGINE") {
        if let Some(engine) = AgentBrowserEngine::parse_lossy(&raw) {
            return engine;
        }
    }
    crate::browser_policy::load_policy_from_disk()
        .map(|p| p.agent_engine)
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

/// True when AI agents (`kite_browser`) should prefer Blood Browser (with WebView2 fallback).
pub fn should_agents_use_blood() -> bool {
    !is_browser_disabled() && active_agent_engine().is_blood()
}

/// Cleanly stops any managed Blood Browser process or Docker container (safe on exit).
pub fn shutdown_blood_browser_runtime() {
    session::close_all_blood_surfaces();
    daemon::stop_blood_daemon();
}
