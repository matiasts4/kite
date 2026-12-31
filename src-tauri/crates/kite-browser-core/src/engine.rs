//! Pluggable browser engine configuration and status contracts shared across
//! Kite Code's desktop runtime, CDP automation layer, and settings UI.

use serde::{Deserialize, Serialize};

/// Active embedded browser mode for Kite Code's human-facing browser pane.
///
/// - `Webview2`: Native isolated WebView2 (Windows) / Chromium CDP (Linux/macOS) at 60 FPS GPU.
///   Legacy persisted `"blood"` / `"hybrid"` configs deserialize cleanly as `Webview2`.
/// - `Disabled`: Embedded browser completely disabled (zero WebView2 processes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BrowserEngineMode {
    #[serde(alias = "blood", alias = "hybrid", alias = "built_in_isolated")]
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
            "webview2" | "webview" | "built_in_isolated" | "builtin" | "built-in" | "isolated"
            | "chrome" | "chromium" | "default" | "hybrid" | "blood" | "blood_browser"
            | "blood-browser" => Some(Self::Webview2),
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

/// Clean dual-mode engine selector used by AI agents (`kite_browser`).
///
/// - `BuiltInIsolated` (default): Kite's isolated WebView2 runtime with native occlusion
///   throttling, true tab discarding, background network/media blocking, and 0 RAM idle teardown.
///   Legacy persisted `"blood"`, `"hybrid"`, `"webview2"`, and `"auto"` values deserialize
///   cleanly into `BuiltInIsolated` without breaking existing configs.
/// - `LocalChrome`: Attaches directly to the user's installed Google Chrome / Chromium / Edge
///   profile over loopback CDP (`DevToolsActivePort`) — 0 MB extra browser RAM inside Kite.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentBrowserEngine {
    #[serde(
        alias = "webview2",
        alias = "auto",
        alias = "blood",
        alias = "hybrid",
        alias = "builtin"
    )]
    BuiltInIsolated,
    #[serde(alias = "chrome_profile", alias = "chrome")]
    LocalChrome,
}

impl Default for AgentBrowserEngine {
    fn default() -> Self {
        Self::BuiltInIsolated
    }
}

impl AgentBrowserEngine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::BuiltInIsolated => "built_in_isolated",
            Self::LocalChrome => "local_chrome",
        }
    }

    pub fn parse_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "built_in_isolated" | "builtin" | "built-in" | "isolated" | "webview2" | "webview"
            | "auto" | "hybrid" | "default" | "blood" | "blood_browser" | "blood-browser" => {
                Some(Self::BuiltInIsolated)
            }
            "local_chrome" | "local-chrome" | "chrome_profile" | "chrome-profile" | "chrome"
            | "chromium" => Some(Self::LocalChrome),
            _ => None,
        }
    }

    pub fn is_built_in_isolated(self) -> bool {
        matches!(self, Self::BuiltInIsolated)
    }

    pub fn is_local_chrome(self) -> bool {
        matches!(self, Self::LocalChrome)
    }

    /// Legacy compatibility shim: Blood Browser is retired.
    pub fn is_blood(self) -> bool {
        false
    }
}

/// Persisted external Chromium browser (Chrome / Brave / Edge) attach preferences inside [`crate::policy::BrowserActuationPolicy`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LocalChromeConfig {
    #[serde(default)]
    pub browser_kind: Option<String>,
    #[serde(default)]
    pub executable_path: Option<String>,
    #[serde(default)]
    pub profile_directory: Option<String>,
    #[serde(default)]
    pub user_data_dir: Option<String>,
    #[serde(default)]
    pub cdp_port: Option<u16>,
}

fn default_max_live_user_tabs() -> usize {
    3
}
fn default_max_live_agent_tabs() -> usize {
    2
}
fn default_agent_discard_idle_secs() -> u64 {
    15
}
fn default_user_discard_idle_secs() -> u64 {
    45
}
fn default_true() -> bool {
    true
}

/// Bounded live-renderer and network filter preferences for Kite's Built-in Isolated Browser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TabDiscardPolicy {
    #[serde(default = "default_max_live_user_tabs")]
    pub max_live_user_tabs: usize,
    #[serde(default = "default_max_live_agent_tabs")]
    pub max_live_agent_tabs: usize,
    #[serde(default = "default_agent_discard_idle_secs")]
    pub agent_discard_idle_secs: u64,
    #[serde(default = "default_user_discard_idle_secs")]
    pub user_discard_idle_secs: u64,
    #[serde(default = "default_true")]
    pub block_media_in_agent_tabs: bool,
    #[serde(default = "default_true")]
    pub block_trackers_in_human_tabs: bool,
}

impl Default for TabDiscardPolicy {
    fn default() -> Self {
        Self {
            max_live_user_tabs: default_max_live_user_tabs(),
            max_live_agent_tabs: default_max_live_agent_tabs(),
            agent_discard_idle_secs: default_agent_discard_idle_secs(),
            user_discard_idle_secs: default_user_discard_idle_secs(),
            block_media_in_agent_tabs: true,
            block_trackers_in_human_tabs: true,
        }
    }
}

/// Legacy transport strategy preserved for backwards-compatible JSON deserialization.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BloodTransportMode {
    Auto,
    Native,
    Wsl,
    Docker,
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

/// Legacy runtime preferences retained on `BrowserActuationPolicy` so older configs deserialize cleanly.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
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
    #[serde(default)]
    pub discarded_surfaces_count: usize,
    #[serde(default)]
    pub chrome_attach_connected: bool,
    #[serde(default)]
    pub chrome_attach_endpoint: Option<String>,
    #[serde(default)]
    pub chrome_attach_profile: Option<String>,
    #[serde(default)]
    pub chrome_attach_browser_name: Option<String>,
    #[serde(default)]
    pub local_chrome: LocalChromeConfig,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::policy::BrowserActuationPolicy;

    #[test]
    fn engine_mode_and_agent_engine_lossy_parsing() {
        assert_eq!(BrowserEngineMode::parse_lossy("webview2"), Some(BrowserEngineMode::Webview2));
        assert_eq!(
            BrowserEngineMode::parse_lossy("built_in_isolated"),
            Some(BrowserEngineMode::Webview2)
        );
        assert_eq!(BrowserEngineMode::parse_lossy("blood"), Some(BrowserEngineMode::Webview2));
        assert_eq!(BrowserEngineMode::parse_lossy("hybrid"), Some(BrowserEngineMode::Webview2));
        assert_eq!(BrowserEngineMode::parse_lossy("disabled"), Some(BrowserEngineMode::Disabled));
        assert_eq!(BrowserEngineMode::parse_lossy("off"), Some(BrowserEngineMode::Disabled));
        assert_eq!(BrowserEngineMode::parse_lossy("unknown"), None);

        assert_eq!(AgentBrowserEngine::default(), AgentBrowserEngine::BuiltInIsolated);
        assert_eq!(
            AgentBrowserEngine::parse_lossy("built_in_isolated"),
            Some(AgentBrowserEngine::BuiltInIsolated)
        );
        assert_eq!(
            AgentBrowserEngine::parse_lossy("blood"),
            Some(AgentBrowserEngine::BuiltInIsolated)
        );
        assert_eq!(
            AgentBrowserEngine::parse_lossy("hybrid"),
            Some(AgentBrowserEngine::BuiltInIsolated)
        );
        assert_eq!(
            AgentBrowserEngine::parse_lossy("webview2"),
            Some(AgentBrowserEngine::BuiltInIsolated)
        );
        assert_eq!(
            AgentBrowserEngine::parse_lossy("local_chrome"),
            Some(AgentBrowserEngine::LocalChrome)
        );
        assert_eq!(
            AgentBrowserEngine::parse_lossy("chrome_profile"),
            Some(AgentBrowserEngine::LocalChrome)
        );
        assert_eq!(AgentBrowserEngine::parse_lossy("unknown"), None);
        assert!(AgentBrowserEngine::BuiltInIsolated.is_built_in_isolated());
        assert!(!AgentBrowserEngine::BuiltInIsolated.is_blood());
        assert!(AgentBrowserEngine::LocalChrome.is_local_chrome());
    }

    #[test]
    fn legacy_policy_json_migrates_blood_and_hybrid_to_built_in_isolated() {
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
        assert_eq!(parsed.agent_engine, AgentBrowserEngine::BuiltInIsolated);
        assert_eq!(parsed.discard_policy.max_live_user_tabs, 3);
        assert_eq!(parsed.discard_policy.max_live_agent_tabs, 2);
        assert!(parsed.discard_policy.block_trackers_in_human_tabs);

        for raw in [
            r#"{ "engineMode": "blood", "agentEngine": "blood" }"#,
            r#"{ "engineMode": "hybrid", "agentEngine": "hybrid" }"#,
            r#"{ "engineMode": "webview2", "agentEngine": "webview2" }"#,
            r#"{ "agentEngine": "auto" }"#,
        ] {
            let migrated: BrowserActuationPolicy =
                serde_json::from_str(raw).expect("legacy config migrates cleanly");
            assert_eq!(migrated.engine_mode, BrowserEngineMode::Webview2);
            assert_eq!(migrated.agent_engine, AgentBrowserEngine::BuiltInIsolated);
        }
    }

    #[test]
    fn policy_roundtrips_local_chrome_and_discard_policy() {
        let mut policy = BrowserActuationPolicy::default();
        policy.agent_engine = AgentBrowserEngine::LocalChrome;
        policy.local_chrome.profile_directory = Some("Profile 1".to_string());
        policy.local_chrome.cdp_port = Some(9222);
        policy.discard_policy.max_live_user_tabs = 4;
        policy.discard_policy.max_live_agent_tabs = 2;
        policy.discard_policy.block_trackers_in_human_tabs = true;

        let json = serde_json::to_string(&policy).expect("serialize");
        let back: BrowserActuationPolicy = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(back.agent_engine, AgentBrowserEngine::LocalChrome);
        assert_eq!(back.local_chrome.profile_directory.as_deref(), Some("Profile 1"));
        assert_eq!(back.local_chrome.cdp_port, Some(9222));
        assert_eq!(back.discard_policy.max_live_user_tabs, 4);
        assert!(back.discard_policy.block_trackers_in_human_tabs);
    }
}
