//! Toggle state, path resolution, and zero-overhead `AtomicBool` fast-path cache.

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

pub const ENV_AUDIT_TELEMETRY: &str = "KITE_AUDIT_TELEMETRY";
pub const ENV_AUDIT_CONFIG_PATH: &str = "KITE_AUDIT_CONFIG_PATH";
pub const ENV_AUDIT_DB_PATH: &str = "KITE_AUDIT_DB_PATH";

const CONFIG_FILENAME: &str = "audit-telemetry.json";
const DB_FILENAME: &str = "audit-telemetry.db";
const RELOAD_INTERVAL_SECS: u64 = 5;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditToggleConfig {
    pub enabled: bool,
    pub updated_at_ms: i64,
}

impl Default for AuditToggleConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            updated_at_ms: 0,
        }
    }
}

#[derive(Debug, Clone)]
struct ToggleMetaCache {
    path: PathBuf,
    mtime: Option<SystemTime>,
    enabled: bool,
}

static ENABLED_FAST_CACHE: AtomicBool = AtomicBool::new(false);
static LAST_CHECK_UNIX_SECS: AtomicU64 = AtomicU64::new(0);

fn toggle_meta_cache() -> &'static Mutex<Option<ToggleMetaCache>> {
    static CELL: OnceLock<Mutex<Option<ToggleMetaCache>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

pub fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn default_kite_dir() -> PathBuf {
    kite_ctx::resolve_home_dir().join(".kite")
}

pub fn resolve_audit_config_path() -> PathBuf {
    if let Ok(raw) = std::env::var(ENV_AUDIT_CONFIG_PATH) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    default_kite_dir().join(CONFIG_FILENAME)
}

pub fn resolve_audit_db_path() -> PathBuf {
    if let Ok(raw) = std::env::var(ENV_AUDIT_DB_PATH) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    default_kite_dir().join(DB_FILENAME)
}

pub fn resolve_ctx_db_path(explicit: Option<&Path>) -> PathBuf {
    if let Some(p) = explicit {
        return p.to_path_buf();
    }
    kite_ctx::store_split::resolved_ctx_db_path()
}

/// Discovers candidate `kite.sqlite` paths (production and dev roaming dirs) and selects
/// the primary path to read (explicit override, or existing file with most recent mtime).
pub fn resolve_kite_sqlite_paths(explicit: Option<&Path>) -> (Option<PathBuf>, Vec<PathBuf>) {
    if let Some(p) = explicit {
        let owned = p.to_path_buf();
        let existing = if owned.is_file() {
            vec![owned.clone()]
        } else {
            Vec::new()
        };
        return (Some(owned), existing);
    }

    let prod = crate::user_path::kite_app_data_dir(false).join("kite.sqlite");
    let dev = crate::user_path::kite_app_data_dir(true).join("kite.sqlite");
    let mut existing: Vec<(PathBuf, Option<SystemTime>)> = Vec::new();
    for candidate in [prod, dev] {
        if candidate.is_file() && !existing.iter().any(|(p, _)| p == &candidate) {
            let mtime = fs::metadata(&candidate).and_then(|m| m.modified()).ok();
            existing.push((candidate, mtime));
        }
    }
    existing.sort_by(|a, b| b.1.cmp(&a.1));
    let paths: Vec<PathBuf> = existing.into_iter().map(|(p, _)| p).collect();
    let selected = paths.first().cloned();
    (selected, paths)
}

fn parse_env_bool(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "1" | "true" | "on" | "yes" => Some(true),
        "0" | "false" | "off" | "no" => Some(false),
        _ => None,
    }
}

pub fn env_toggle_override() -> Option<bool> {
    std::env::var(ENV_AUDIT_TELEMETRY)
        .ok()
        .and_then(|v| parse_env_bool(&v))
}

pub fn read_audit_config_at(path: &Path) -> AuditToggleConfig {
    let Ok(raw) = fs::read_to_string(path) else {
        return AuditToggleConfig::default();
    };
    serde_json::from_str::<AuditToggleConfig>(&raw).unwrap_or_default()
}

pub fn read_audit_config() -> AuditToggleConfig {
    let path = resolve_audit_config_path();
    read_audit_config_at(&path)
}

pub fn set_audit_enabled_at(path: &Path, enabled: bool) -> Result<AuditToggleConfig, String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("failed to create audit config dir {}: {e}", parent.display()))?;
    }
    let cfg = AuditToggleConfig {
        enabled,
        updated_at_ms: now_unix_ms(),
    };
    let payload = serde_json::to_string_pretty(&cfg)
        .map_err(|e| format!("failed to serialize audit config: {e}"))?;

    let tmp_path = path.with_extension(format!("json.tmp.{}", std::process::id()));
    fs::write(&tmp_path, payload.as_bytes())
        .map_err(|e| format!("failed to write temp audit config {}: {e}", tmp_path.display()))?;
    if let Err(rename_err) = fs::rename(&tmp_path, path) {
        // Fallback overwrite on Windows if destination exists.
        let write_res = fs::write(path, payload.as_bytes());
        let _ = fs::remove_file(&tmp_path);
        write_res.map_err(|e| {
            format!(
                "failed to persist audit config {} (rename: {rename_err}, fallback: {e})",
                path.display()
            )
        })?;
    }

    if path == resolve_audit_config_path() {
        let mtime = fs::metadata(path).and_then(|m| m.modified()).ok();
        ENABLED_FAST_CACHE.store(enabled, Ordering::Release);
        LAST_CHECK_UNIX_SECS.store(now_unix_secs(), Ordering::Release);
        if let Ok(mut guard) = toggle_meta_cache().lock() {
            *guard = Some(ToggleMetaCache {
                path: path.to_path_buf(),
                mtime,
                enabled,
            });
        }
    }
    Ok(cfg)
}

pub fn set_audit_enabled(enabled: bool) -> Result<AuditToggleConfig, String> {
    let path = resolve_audit_config_path();
    set_audit_enabled_at(&path, enabled)
}

/// Invalidates the in-process toggle cache so the next `is_audit_enabled()` call
/// reads fresh state from disk/environment immediately.
pub fn invalidate_toggle_cache() {
    LAST_CHECK_UNIX_SECS.store(0, Ordering::Release);
    ENABLED_FAST_CACHE.store(false, Ordering::Release);
    if let Ok(mut guard) = toggle_meta_cache().lock() {
        *guard = None;
    }
}

/// Returns whether forensic audit recording is currently enabled.
///
/// Fast-path in production: single `AtomicU64` + `AtomicBool` load (re-validating
/// config file `mtime` at most once every 5s). When `KITE_AUDIT_CONFIG_PATH` is
/// explicitly set (e.g. isolated tests), reloads deterministically against that path.
pub fn is_audit_enabled() -> bool {
    if let Some(env_val) = env_toggle_override() {
        return env_val;
    }

    let has_custom_config_path = std::env::var_os(ENV_AUDIT_CONFIG_PATH).is_some();
    let now_s = now_unix_secs();
    if !has_custom_config_path {
        let last = LAST_CHECK_UNIX_SECS.load(Ordering::Acquire);
        if last > 0 && now_s.saturating_sub(last) < RELOAD_INTERVAL_SECS {
            return ENABLED_FAST_CACHE.load(Ordering::Acquire);
        }
    }

    let path = resolve_audit_config_path();
    let current_mtime = fs::metadata(&path).and_then(|m| m.modified()).ok();

    if let Ok(mut guard) = toggle_meta_cache().lock() {
        if let Some(ref cached) = *guard {
            if cached.path == path && cached.mtime == current_mtime {
                ENABLED_FAST_CACHE.store(cached.enabled, Ordering::Release);
                LAST_CHECK_UNIX_SECS.store(now_s, Ordering::Release);
                return cached.enabled;
            }
        }
        let enabled = if current_mtime.is_some() {
            read_audit_config_at(&path).enabled
        } else {
            false
        };
        *guard = Some(ToggleMetaCache {
            path,
            mtime: current_mtime,
            enabled,
        });
        ENABLED_FAST_CACHE.store(enabled, Ordering::Release);
        LAST_CHECK_UNIX_SECS.store(now_s, Ordering::Release);
        return enabled;
    }

    read_audit_config_at(&path).enabled
}
