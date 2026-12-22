//! Persistent compaction preferences and pure provider background-compaction helpers.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

const COMPACTION_SETTINGS_FILENAME: &str = "compaction-settings.json";
const MIN_CODEX_ASYNC_COMPACTION: (u64, u64, u64) = (0, 163, 0);
const CODEX_ASYNC_COMPACT_THRESHOLD_PERCENT: u64 = 85;
pub const DEFAULT_AUTO_COMPACTION_ENABLED: bool = true;
pub const DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS: u64 = 200_000;
pub const DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT: u64 = 80;
pub const MIN_AUTO_COMPACTION_THRESHOLD_PERCENT: u64 = 40;
pub const MAX_AUTO_COMPACTION_THRESHOLD_PERCENT: u64 = 95;
pub const MIN_AUTO_COMPACTION_THRESHOLD_TOKENS: u64 = 32_000;
pub const DEFAULT_IDLE_COMPACTION_THRESHOLD_TOKENS: u64 = 120_000;
pub const DEFAULT_IDLE_COMPACTION_MINUTES: u64 = 15;

fn default_auto_compaction_enabled() -> bool {
    DEFAULT_AUTO_COMPACTION_ENABLED
}

fn default_auto_threshold_tokens() -> u64 {
    DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS
}

fn default_auto_threshold_percent() -> u64 {
    DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT
}

fn default_idle_threshold_tokens() -> u64 {
    DEFAULT_IDLE_COMPACTION_THRESHOLD_TOKENS
}

fn default_idle_minutes() -> u64 {
    DEFAULT_IDLE_COMPACTION_MINUTES
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactionSettings {
    #[serde(default = "default_auto_compaction_enabled")]
    pub auto_compaction_enabled: bool,
    /// Hard active-token ceiling for post-turn auto-compaction (`0` = window percentage only).
    #[serde(default = "default_auto_threshold_tokens")]
    pub auto_compaction_threshold_tokens: u64,
    /// Percentage of the active model context window (`40..=95`) used alongside the token ceiling.
    #[serde(default = "default_auto_threshold_percent")]
    pub auto_compaction_threshold_percent: u64,
    #[serde(default)]
    pub idle_compaction_enabled: bool,
    #[serde(default)]
    pub background_compaction_enabled: bool,
    #[serde(default = "default_idle_threshold_tokens")]
    pub idle_compaction_threshold_tokens: u64,
    #[serde(default = "default_idle_minutes")]
    pub idle_compaction_minutes: u64,
}

impl Default for CompactionSettings {
    fn default() -> Self {
        Self {
            auto_compaction_enabled: DEFAULT_AUTO_COMPACTION_ENABLED,
            auto_compaction_threshold_tokens: DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS,
            auto_compaction_threshold_percent: DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT,
            idle_compaction_enabled: false,
            background_compaction_enabled: false,
            idle_compaction_threshold_tokens: DEFAULT_IDLE_COMPACTION_THRESHOLD_TOKENS,
            idle_compaction_minutes: DEFAULT_IDLE_COMPACTION_MINUTES,
        }
    }
}

/// Computes the effective post-turn auto-compaction token threshold for a model context window:
/// `min(threshold_tokens, floor(window * pct / 100))` when a token cap is configured, or
/// `floor(window * pct / 100)` when `threshold_tokens == 0` (window-percentage-only mode).
pub fn effective_auto_compact_threshold(
    window_tokens: u64,
    settings: CompactionSettings,
) -> Option<u64> {
    if !settings.auto_compaction_enabled || window_tokens == 0 {
        return None;
    }
    let pct = settings.auto_compaction_threshold_percent.clamp(
        MIN_AUTO_COMPACTION_THRESHOLD_PERCENT,
        MAX_AUTO_COMPACTION_THRESHOLD_PERCENT,
    );
    let pct_limit = ((window_tokens as u128 * pct as u128) / 100) as u64;
    if pct_limit == 0 {
        return None;
    }
    if settings.auto_compaction_threshold_tokens > 0 {
        Some(pct_limit.min(settings.auto_compaction_threshold_tokens))
    } else {
        Some(pct_limit)
    }
}

static SETTINGS_CACHE: OnceLock<Mutex<Option<CompactionSettings>>> = OnceLock::new();

fn settings_cache() -> &'static Mutex<Option<CompactionSettings>> {
    SETTINGS_CACHE.get_or_init(|| Mutex::new(None))
}

fn lock_cache() -> std::sync::MutexGuard<'static, Option<CompactionSettings>> {
    settings_cache().lock().unwrap_or_else(|err| err.into_inner())
}

pub fn compaction_settings_path() -> PathBuf {
    let lifecycle = crate::app_lifecycle::settings_path();
    lifecycle
        .parent()
        .map(|dir| dir.join(COMPACTION_SETTINGS_FILENAME))
        .unwrap_or_else(|| PathBuf::from(COMPACTION_SETTINGS_FILENAME))
}

pub fn load_compaction_settings_at(path: &Path) -> CompactionSettings {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<CompactionSettings>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_compaction_settings_at(path: &Path, next: CompactionSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed creating compaction settings directory: {err}"))?;
    }
    let payload = serde_json::to_string_pretty(&next)
        .map_err(|err| format!("Failed serializing compaction settings: {err}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload)
        .map_err(|err| format!("Failed writing temporary compaction settings: {err}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(path);
        fs::rename(&tmp, path)
            .map_err(|rename_err| format!("Failed committing compaction settings ({err}): {rename_err}"))?;
    }
    Ok(())
}

pub fn current_compaction_settings() -> CompactionSettings {
    let mut guard = lock_cache();
    if let Some(cached) = *guard {
        return cached;
    }
    let loaded = load_compaction_settings_at(&compaction_settings_path());
    *guard = Some(loaded);
    loaded
}

#[tauri::command]
pub fn get_compaction_settings() -> Result<CompactionSettings, String> {
    Ok(current_compaction_settings())
}

#[tauri::command]
pub fn set_compaction_settings(
    auto_compaction_enabled: Option<bool>,
    auto_compaction_threshold_tokens: Option<u64>,
    auto_compaction_threshold_percent: Option<u64>,
    idle_compaction_enabled: Option<bool>,
    background_compaction_enabled: Option<bool>,
    idle_compaction_threshold_tokens: Option<u64>,
    idle_compaction_minutes: Option<u64>,
) -> Result<CompactionSettings, String> {
    let mut guard = lock_cache();
    let path = compaction_settings_path();
    let mut next = guard.unwrap_or_else(|| load_compaction_settings_at(&path));
    if let Some(auto) = auto_compaction_enabled {
        next.auto_compaction_enabled = auto;
    }
    if let Some(auto_tokens) = auto_compaction_threshold_tokens {
        next.auto_compaction_threshold_tokens = if auto_tokens == 0 {
            0
        } else {
            auto_tokens.max(MIN_AUTO_COMPACTION_THRESHOLD_TOKENS)
        };
    }
    if let Some(auto_pct) = auto_compaction_threshold_percent {
        next.auto_compaction_threshold_percent = auto_pct.clamp(
            MIN_AUTO_COMPACTION_THRESHOLD_PERCENT,
            MAX_AUTO_COMPACTION_THRESHOLD_PERCENT,
        );
    }
    if let Some(idle) = idle_compaction_enabled {
        next.idle_compaction_enabled = idle;
    }
    if let Some(background) = background_compaction_enabled {
        next.background_compaction_enabled = background;
    }
    if let Some(tokens) = idle_compaction_threshold_tokens {
        next.idle_compaction_threshold_tokens = tokens.max(1_000);
    }
    if let Some(minutes) = idle_compaction_minutes {
        next.idle_compaction_minutes = minutes.max(1);
    }
    save_compaction_settings_at(&path, next)?;
    *guard = Some(next);
    Ok(next)
}

fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let core = stripped.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = match parts.next() {
        Some(p) => p.parse::<u64>().ok()?,
        None => 0,
    };
    Some((major, minor, patch))
}

pub fn codex_supports_async_compaction(version: Option<&str>) -> bool {
    version
        .and_then(parse_semver)
        .is_some_and(|ver| ver >= MIN_CODEX_ASYNC_COMPACTION)
}

pub fn codex_background_compaction_config(
    enabled: bool,
    version: Option<&str>,
    has_custom_auto_compact_limit: bool,
) -> Option<Map<String, Value>> {
    if !enabled || !codex_supports_async_compaction(version) {
        return None;
    }
    let mut config = Map::new();
    config.insert("suppress_unstable_features_warning".to_string(), Value::Bool(true));
    let async_value = if has_custom_auto_compact_limit {
        Value::Bool(true)
    } else {
        json!({
            "enabled": true,
            "model_async_compact_threshold_percent": CODEX_ASYNC_COMPACT_THRESHOLD_PERCENT,
        })
    };
    config.insert("features.async_compaction".to_string(), async_value);
    Some(config)
}

pub fn claude_precompute_opted_out(settings: &Value) -> Option<bool> {
    let sources = settings.get("sources")?.as_array()?;
    let opted_out = sources.iter().any(|entry| {
        if entry.get("source").and_then(Value::as_str) == Some("flagSettings") {
            return false;
        }
        entry
            .get("settings")
            .and_then(|s| s.get("precomputeCompactionEnabled"))
            .and_then(Value::as_bool)
            == Some(false)
    });
    Some(opted_out)
}

pub fn opencode_background_compaction_config(enabled: bool) -> Value {
    json!({ "compaction": { "background": enabled } })
}

/// Returns `OPENCODE_CONFIG_CONTENT` when OpenCode background compaction is enabled in Settings.
pub fn opencode_background_compaction_env() -> Option<(String, String)> {
    current_compaction_settings()
        .background_compaction_enabled
        .then(|| {
            (
                "OPENCODE_CONFIG_CONTENT".to_string(),
                opencode_background_compaction_config(true).to_string(),
            )
        })
}

/// Returns a cloned OpenCode environment enriched with `OPENCODE_CONFIG_CONTENT` when enabled.
pub fn with_opencode_background_compaction_env(
    session_env: &[(String, String)],
) -> Vec<(String, String)> {
    let mut owned_env = session_env.to_vec();
    let has_cfg = owned_env
        .iter()
        .any(|(k, _)| k.eq_ignore_ascii_case("OPENCODE_CONFIG_CONTENT"));
    if !has_cfg {
        if let Some(entry) = opencode_background_compaction_env() {
            owned_env.push(entry);
        }
    }
    owned_env
}

/// Attaches Codex background compaction thread config to `thread/start` params when enabled.
pub fn apply_codex_background_compaction_param(params: &mut Map<String, Value>) {
    if let Some(bg_cfg) = codex_background_compaction_config(
        current_compaction_settings().background_compaction_enabled,
        Some("0.163.0"),
        false,
    ) {
        params.insert("config".to_string(), Value::Object(bg_cfg));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        std::env::temp_dir()
            .join(format!("kite-compaction-settings-{label}-{}-{nanos}", std::process::id()))
            .join(COMPACTION_SETTINGS_FILENAME)
    }

    #[test]
    fn settings_round_trip_and_missing_defaults() {
        let path = unique_test_path("round-trip");
        assert_eq!(load_compaction_settings_at(&path), CompactionSettings::default());
        assert_eq!(
            CompactionSettings::default().idle_compaction_threshold_tokens,
            DEFAULT_IDLE_COMPACTION_THRESHOLD_TOKENS
        );
        assert_eq!(
            CompactionSettings::default().idle_compaction_minutes,
            DEFAULT_IDLE_COMPACTION_MINUTES
        );

        let expected = CompactionSettings {
            auto_compaction_enabled: true,
            auto_compaction_threshold_tokens: 300_000,
            auto_compaction_threshold_percent: 75,
            idle_compaction_enabled: true,
            background_compaction_enabled: true,
            idle_compaction_threshold_tokens: 150_000,
            idle_compaction_minutes: 20,
        };
        save_compaction_settings_at(&path, expected).expect("save should succeed");
        assert_eq!(load_compaction_settings_at(&path), expected);

        let legacy_json = r#"{"idleCompactionEnabled":true,"backgroundCompactionEnabled":false}"#;
        fs::write(&path, legacy_json).expect("write legacy json");
        assert_eq!(
            load_compaction_settings_at(&path),
            CompactionSettings {
                auto_compaction_enabled: DEFAULT_AUTO_COMPACTION_ENABLED,
                auto_compaction_threshold_tokens: DEFAULT_AUTO_COMPACTION_THRESHOLD_TOKENS,
                auto_compaction_threshold_percent: DEFAULT_AUTO_COMPACTION_THRESHOLD_PERCENT,
                idle_compaction_enabled: true,
                background_compaction_enabled: false,
                idle_compaction_threshold_tokens: DEFAULT_IDLE_COMPACTION_THRESHOLD_TOKENS,
                idle_compaction_minutes: DEFAULT_IDLE_COMPACTION_MINUTES,
            }
        );

        if let Some(dir) = path.parent() {
            let _ = fs::remove_dir_all(dir);
        }
    }

    #[test]
    fn effective_auto_compact_threshold_adapts_to_window_and_cap() {
        let smart_default = CompactionSettings::default();
        assert_eq!(effective_auto_compact_threshold(1_048_576, smart_default), Some(200_000));
        assert_eq!(effective_auto_compact_threshold(200_000, smart_default), Some(160_000));
        assert_eq!(effective_auto_compact_threshold(128_000, smart_default), Some(102_400));

        let pct_only = CompactionSettings {
            auto_compaction_threshold_tokens: 0,
            ..smart_default
        };
        assert_eq!(effective_auto_compact_threshold(1_000_000, pct_only), Some(800_000));
        assert_eq!(effective_auto_compact_threshold(200_000, pct_only), Some(160_000));

        let disabled = CompactionSettings {
            auto_compaction_enabled: false,
            ..smart_default
        };
        assert_eq!(effective_auto_compact_threshold(1_000_000, disabled), None);
        assert_eq!(effective_auto_compact_threshold(0, smart_default), None);
    }

    #[test]
    fn codex_async_compaction_version_gate() {
        assert!(!codex_supports_async_compaction(None));
        assert!(!codex_supports_async_compaction(Some("")));
        assert!(!codex_supports_async_compaction(Some("0.162.9")));
        assert!(!codex_supports_async_compaction(Some("not-a-version")));
        assert!(codex_supports_async_compaction(Some("0.163.0")));
        assert!(codex_supports_async_compaction(Some("v0.163.0")));
        assert!(codex_supports_async_compaction(Some("0.163.1-alpha.1")));
        assert!(codex_supports_async_compaction(Some("1.0.0")));
    }

    #[test]
    fn codex_background_compaction_config_shapes() {
        assert_eq!(codex_background_compaction_config(false, Some("0.170.0"), false), None);
        assert_eq!(codex_background_compaction_config(true, Some("0.162.0"), false), None);

        let default_cfg = codex_background_compaction_config(true, Some("0.163.0"), false)
            .expect("config expected for supported version");
        assert_eq!(default_cfg.get("suppress_unstable_features_warning"), Some(&Value::Bool(true)));
        assert_eq!(
            default_cfg.get("features.async_compaction"),
            Some(&json!({ "enabled": true, "model_async_compact_threshold_percent": 85 }))
        );

        let custom_cfg = codex_background_compaction_config(true, Some("0.164.2"), true)
            .expect("config expected when custom limit is set");
        assert_eq!(custom_cfg.get("features.async_compaction"), Some(&Value::Bool(true)));
    }

    #[test]
    fn claude_precompute_opt_out_ignores_flag_settings() {
        assert_eq!(claude_precompute_opted_out(&json!({})), None);
        assert_eq!(
            claude_precompute_opted_out(&json!({
                "sources": [
                    { "source": "flagSettings", "settings": { "precomputeCompactionEnabled": false } },
                    { "source": "userSettings", "settings": { "precomputeCompactionEnabled": true } }
                ]
            })),
            Some(false)
        );
        assert_eq!(
            claude_precompute_opted_out(&json!({
                "sources": [
                    { "source": "projectSettings", "settings": { "precomputeCompactionEnabled": false } }
                ]
            })),
            Some(true)
        );
    }

    #[test]
    fn opencode_background_config_matches_schema() {
        assert_eq!(
            opencode_background_compaction_config(true),
            json!({ "compaction": { "background": true } })
        );
        assert_eq!(
            opencode_background_compaction_config(false),
            json!({ "compaction": { "background": false } })
        );
    }
}
