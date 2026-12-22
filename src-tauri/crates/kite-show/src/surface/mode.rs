//! Live `Agent UI` mode persistence (`proactive` | `asked` | `off`).
//!
//! Stored atomically in `<show_root>/agent_ui_mode.json` and overridable via
//! the `KITE_AGENT_UI_MODE` environment variable.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::store::default_show_root;

pub const AGENT_UI_MODE_ENV: &str = "KITE_AGENT_UI_MODE";
const MODE_FILENAME: &str = "agent_ui_mode.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentUiMode {
    #[default]
    Proactive,
    #[serde(rename = "asked", alias = "when_asked", alias = "when-asked")]
    WhenAsked,
    Off,
}

impl AgentUiMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Proactive => "proactive",
            Self::WhenAsked => "asked",
            Self::Off => "off",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "proactive" | "on" | "auto" => Some(Self::Proactive),
            "asked" | "when_asked" | "when-asked" | "on_request" | "on-request" => {
                Some(Self::WhenAsked)
            }
            "off" | "disabled" | "none" => Some(Self::Off),
            _ => None,
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedAgentUiMode {
    mode: AgentUiMode,
}

pub fn agent_ui_mode_path_in(show_root: &Path) -> PathBuf {
    show_root.join(MODE_FILENAME)
}

fn read_mode_from_disk_in(show_root: &Path) -> AgentUiMode {
    let path = agent_ui_mode_path_in(show_root);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return AgentUiMode::default();
    };
    if let Ok(parsed) = serde_json::from_str::<PersistedAgentUiMode>(&raw) {
        return parsed.mode;
    }
    if let Ok(mode) = serde_json::from_str::<AgentUiMode>(&raw) {
        return mode;
    }
    AgentUiMode::parse(&raw).unwrap_or_default()
}

pub fn read_agent_ui_mode_with_env_in(show_root: &Path, env_override: Option<&str>) -> AgentUiMode {
    if let Some(raw) = env_override {
        if let Some(mode) = AgentUiMode::parse(raw) {
            return mode;
        }
    }
    read_mode_from_disk_in(show_root)
}

pub fn read_agent_ui_mode_in(show_root: &Path) -> AgentUiMode {
    let env_override = std::env::var(AGENT_UI_MODE_ENV).ok();
    read_agent_ui_mode_with_env_in(show_root, env_override.as_deref())
}

pub fn read_agent_ui_mode() -> AgentUiMode {
    read_agent_ui_mode_in(&default_show_root())
}

pub fn write_agent_ui_mode_in(show_root: &Path, mode: AgentUiMode) -> Result<AgentUiMode, String> {
    std::fs::create_dir_all(show_root).map_err(|e| {
        format!(
            "Failed to create show directory {}: {e}",
            show_root.display()
        )
    })?;
    let path = agent_ui_mode_path_in(show_root);
    let tmp_path = show_root.join(format!(
        "{MODE_FILENAME}.tmp.{}.{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    let payload = PersistedAgentUiMode { mode };
    let serialized = serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Failed to serialize Agent UI mode: {e}"))?;
    std::fs::write(&tmp_path, serialized)
        .map_err(|e| format!("Failed to write temp mode file {}: {e}", tmp_path.display()))?;
    if let Err(rename_err) = std::fs::rename(&tmp_path, &path) {
        // Windows rename does not always replace an existing target across all FS layers.
        if path.exists() {
            let _ = std::fs::remove_file(&path);
            std::fs::rename(&tmp_path, &path).map_err(|e| {
                let _ = std::fs::remove_file(&tmp_path);
                format!(
                    "Failed to commit Agent UI mode {}: {e} (initial: {rename_err})",
                    path.display()
                )
            })?;
        } else {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(format!(
                "Failed to commit Agent UI mode {}: {rename_err}",
                path.display()
            ));
        }
    }
    Ok(mode)
}

pub fn write_agent_ui_mode(mode: AgentUiMode) -> Result<AgentUiMode, String> {
    write_agent_ui_mode_in(&default_show_root(), mode)
}
