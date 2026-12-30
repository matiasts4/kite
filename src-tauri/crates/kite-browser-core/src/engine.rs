//! Pluggable browser engine configuration and status contracts shared across
//! Kite Code's desktop runtime, CDP automation layer, and settings UI.

use serde::{Deserialize, Serialize};

/// Active embedded browser mode for Kite Code's human-facing browser pane.
///
/// - `Webview2`: Native embedded WebView2 (Windows) / Chromium CDP (Linux/macOS) at 60 FPS GPU.
///   Legacy persisted `"blood"` configs deserialize cleanly as `Webview2` (Hybrid Mode, where
///   AI agents continue to use Blood Browser via [`AgentBrowserEngine::Blood`]).
/// - `Disabled`: Embedded browser completely disabled (zero WebView2 and zero Blood processes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserEngineMode {
    #[serde(alias = "blood", alias = "hybrid")]
    Webview2,
    Disabled,
}

impl Default for BrowserEngineMode {
    fn default() -> Self {
        Self::Webview2
    }
}

impl BrowserEngineMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Webview2 => "webview2",
            Self::Disabled => "disabled",
        }
    }

    pub fn parse_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "webview2" | "webview" | "chrome" | "chromium" | "default" | "hybrid" | "blood"
            | "blood_browser" | "blood-browser" => Some(Self::Webview2),
            "disabled" | "off" | "none" => Some(Self::Disabled),
            _ => None,
        }
    }

    pub fn is_webview2_enabled(self) -> bool {
        matches!(self, Self::Webview2)
    }

    pub fn is_disabled(self) -> bool {
        matches!(self, Self::Disabled)
    }
}

/// Engine used by AI agents (`kite_browser`) when the embedded browser is active.
///
/// - `Blood`: Upstream MIT `blood-browser` headless runtime (~31 MiB/tab, ~6x faster DOM/AXTree)
///   with live-watch streaming in the tab bar and automatic fallback to WebView2 when unavailable.
/// - `Webview2`: Native embedded WebView2 (shares human browser cookies and GPU rendering).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentBrowserEngine {
    Blood,
    Webview2,
}

impl Default for AgentBrowserEngine {
    fn default() -> Self {
        Self::Blood
    }
}

impl AgentBrowserEngine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Blood => "blood",
            Self::Webview2 => "webview2",
        }
    }

    pub fn parse_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "blood" | "blood_browser" | "blood-browser" | "auto" | "hybrid" => Some(Self::Blood),
            "webview2" | "webview" | "chrome" | "chromium" => Some(Self::Webview2),
            _ => None,
        }
    }

    pub fn is_blood(self) -> bool {
        matches!(self, Self::Blood)
    }
}

/// Transport strategy used to run the upstream `blood-browser serve --cdp` daemon.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BloodTransportMode {
    /// Automatically selects the best available host transport (`native` -> `wsl` -> `docker` -> `external`).
    Auto,
    /// Native OS binary (`blood-browser serve --cdp` on Linux/macOS, or Windows once upstream enables CDP).
    Native,
    /// Linux `blood-browser` binary executed inside an installed WSL2 Linux distribution on Windows.
    Wsl,
    /// Official Linux x64 `blood-browser` binary executed inside a local Docker container bound to `127.0.0.1`.
    Docker,
    /// User-managed external `blood-browser` CDP endpoint (`http://127.0.0.1:9222` or `ws://...`).
    External,
}

impl Default for BloodTransportMode {
    fn default() -> Self {
        Self::Auto
    }
}

impl BloodTransportMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Native => "native",
            Self::Wsl => "wsl",
            Self::Docker => "docker",
            Self::External => "external",
        }
    }

    pub fn parse_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" => Some(Self::Auto),
            "native" | "local" => Some(Self::Native),
            "wsl" | "wsl2" => Some(Self::Wsl),
            "docker" | "container" => Some(Self::Docker),
            "external" | "remote" | "cdp" => Some(Self::External),
            _ => None,
        }
    }
}

/// Persisted Blood Browser runtime preferences inside [`crate::policy::BrowserActuationPolicy`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BloodRuntimeConfig {
    #[serde(default)]
    pub transport: BloodTransportMode,
    #[serde(default)]
    pub binary_path: Option<String>,
    #[serde(default)]
    pub external_cdp_url: Option<String>,
    #[serde(default)]
    pub wsl_distro: Option<String>,
}

impl Default for BloodRuntimeConfig {
    fn default() -> Self {
        Self {
            transport: BloodTransportMode::Auto,
            binary_path: None,
            external_cdp_url: None,
            wsl_distro: None,
        }
    }
}

/// Live host/runtime status snapshot returned to `Settings -> Browser` and `BrowserView`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserEngineStatus {
    pub engine_mode: BrowserEngineMode,
    pub agent_engine: AgentBrowserEngine,
    pub blood_runtime: BloodRuntimeConfig,
    pub effective_transport: Option<BloodTransportMode>,
    pub blood_installed: bool,
    pub blood_binary_path: Option<String>,
    pub blood_version: Option<String>,
    pub blood_running: bool,
    pub blood_cdp_url: Option<String>,
    pub docker_available: bool,
    pub wsl_distros: Vec<String>,
    pub native_cdp_supported: bool,
    pub active_webview2_surfaces: usize,
    pub active_blood_surfaces: usize,
    pub last_error: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::BrowserActuationPolicy;

    #[test]
    fn engine_mode_and_agent_engine_lossy_parsing() {
        assert_eq!(BrowserEngineMode::parse_lossy("webview2"), Some(BrowserEngineMode::Webview2));
        assert_eq!(BrowserEngineMode::parse_lossy("CHROME"), Some(BrowserEngineMode::Webview2));
        assert_eq!(BrowserEngineMode::parse_lossy("blood"), Some(BrowserEngineMode::Webview2));
        assert_eq!(BrowserEngineMode::parse_lossy("hybrid"), Some(BrowserEngineMode::Webview2));
        assert_eq!(BrowserEngineMode::parse_lossy("disabled"), Some(BrowserEngineMode::Disabled));
        assert_eq!(BrowserEngineMode::parse_lossy("off"), Some(BrowserEngineMode::Disabled));
        assert_eq!(BrowserEngineMode::parse_lossy("unknown"), None);

        assert!(BrowserEngineMode::Webview2.is_webview2_enabled());
        assert!(BrowserEngineMode::Disabled.is_disabled());
        assert!(!BrowserEngineMode::Disabled.is_webview2_enabled());

        assert_eq!(AgentBrowserEngine::parse_lossy("blood"), Some(AgentBrowserEngine::Blood));
        assert_eq!(AgentBrowserEngine::parse_lossy("blood-browser"), Some(AgentBrowserEngine::Blood));
        assert_eq!(AgentBrowserEngine::parse_lossy("webview2"), Some(AgentBrowserEngine::Webview2));
        assert_eq!(AgentBrowserEngine::parse_lossy("unknown"), None);
        assert!(AgentBrowserEngine::Blood.is_blood());
        assert!(!AgentBrowserEngine::Webview2.is_blood());
    }

    #[test]
    fn blood_transport_lossy_parsing() {
        assert_eq!(BloodTransportMode::parse_lossy("auto"), Some(BloodTransportMode::Auto));
        assert_eq!(BloodTransportMode::parse_lossy("docker"), Some(BloodTransportMode::Docker));
        assert_eq!(BloodTransportMode::parse_lossy("wsl2"), Some(BloodTransportMode::Wsl));
        assert_eq!(BloodTransportMode::parse_lossy("native"), Some(BloodTransportMode::Native));
        assert_eq!(BloodTransportMode::parse_lossy("external"), Some(BloodTransportMode::External));
        assert_eq!(BloodTransportMode::parse_lossy("bogus"), None);
    }

    #[test]
    fn legacy_policy_json_defaults_and_normalizes_legacy_blood_mode() {
        let legacy_json = r#"{
            "rules": [],
            "autoAllowDiscoveredLoopback": true,
            "jsEvalPolicy": "ask",
            "jsEvalAllowedDomains": [],
            "allowCrossOriginIframes": false
        }"#;
        let parsed: BrowserActuationPolicy =
            serde_json::from_str(legacy_json).expect("legacy policy deserializes");
        assert_eq!(parsed.engine_mode, BrowserEngineMode::Webview2);
        assert_eq!(parsed.agent_engine, AgentBrowserEngine::Blood);
        assert_eq!(parsed.blood_runtime, BloodRuntimeConfig::default());

        let legacy_blood_json = r#"{ "engineMode": "blood" }"#;
        let migrated: BrowserActuationPolicy =
            serde_json::from_str(legacy_blood_json).expect("legacy blood mode migrates");
        assert_eq!(migrated.engine_mode, BrowserEngineMode::Webview2);
        assert_eq!(migrated.agent_engine, AgentBrowserEngine::Blood);
    }

    #[test]
    fn policy_roundtrips_hybrid_agent_engine_and_runtime_config() {
        let mut policy = BrowserActuationPolicy::default();
        policy.engine_mode = BrowserEngineMode::Webview2;
        policy.agent_engine = AgentBrowserEngine::Webview2;
        policy.blood_runtime.transport = BloodTransportMode::Docker;
        policy.blood_runtime.external_cdp_url = Some("http://127.0.0.1:9222".to_string());

        let json = serde_json::to_string(&policy).expect("serialize");
        let back: BrowserActuationPolicy = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.engine_mode, BrowserEngineMode::Webview2);
        assert_eq!(back.agent_engine, AgentBrowserEngine::Webview2);
        assert_eq!(back.blood_runtime.transport, BloodTransportMode::Docker);
        assert_eq!(
            back.blood_runtime.external_cdp_url.as_deref(),
            Some("http://127.0.0.1:9222")
        );
    }
}
