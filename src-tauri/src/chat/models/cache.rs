use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use crate::chat::normalize::catalog_cache_key;
use crate::chat::utils::{binary_exists, resolve_bin};
use super::*;

/// `missing-binary` when the launcher is absent, `signed-out` when a known
/// auth file is absent, otherwise `ready`. An unknown sign-in signal stays
/// `ready` so the picker does not invent a signed-out state.
pub fn classify_catalog_availability(binary_present: bool, signed_in: Option<bool>) -> &'static str {
    if !binary_present {
        "missing-binary"
    } else if signed_in == Some(false) {
        "signed-out"
    } else {
        "ready"
    }
}

pub(super) fn provider_binary_present(canon: &str) -> bool {
    match canon {
        "antigravity" => crate::chat::utils::resolve_agy_bin().is_some() || binary_exists("antigravity"),
        "codex" => binary_exists("codex"),
        "cursor" => binary_exists("cursor-agent") || binary_exists("cursor") || binary_exists("agent"),
        "grok" => binary_exists("grok"),
        "opencode" => binary_exists("opencode"),
        "claude" => binary_exists("claude"),
        "gemini" => binary_exists("gemini"),
        "pi" => binary_exists("pi"),
        other => crate::chat::acp_engine::acp_spec(other)
            .map(|spec| binary_exists(spec.command))
            .unwrap_or(false),
    }
}

pub(super) fn provider_signed_in(canon: &str) -> Option<bool> {
    let home = crate::quota::utils::user_home_dir();
    match canon {
        "grok" => Some(
            home.join(".grok").join("auth.json").exists()
                || home.join(".grok").join("models_cache.json").exists(),
        ),
        "antigravity" => Some(crate::account_switcher::probe_live_provider_identity("agy").is_some()),
        "codex" => Some(home.join(".codex").join("auth.json").exists()),
        "claude" => Some(
            home.join(".claude.json").exists()
                || home.join(".claude").join(".credentials.json").exists(),
        ),
        "gemini" => Some(
            home.join(".gemini").join("oauth_creds.json").exists()
                || home.join(".gemini").join("google_accounts.json").exists(),
        ),
        _ => None,
    }
}

pub(super) fn provider_program_path(canon: &str) -> Option<std::path::PathBuf> {
    let cmd = match canon {
        "antigravity" => return crate::chat::utils::resolve_agy_bin().or_else(|| resolve_bin("antigravity", &[])),
        "codex" => "codex",
        "cursor" => {
            return resolve_bin("cursor-agent", &[])
                .or_else(|| resolve_bin("cursor", &[]))
                .or_else(|| resolve_bin("agent", &[]));
        }
        "claude" => "claude",
        "gemini" => "gemini",
        "pi" => "pi",
        other => crate::chat::acp_engine::acp_spec(other)?.command,
    };
    resolve_bin(cmd, &[])
}

pub fn classify_catalog_availability_with_version(
    binary_present: bool,
    version_ok: Option<bool>,
    signed_in: Option<bool>,
) -> &'static str {
    if !binary_present {
        "missing-binary"
    } else if version_ok == Some(false) {
        "too-old"
    } else if signed_in == Some(false) {
        "signed-out"
    } else {
        "ready"
    }
}

pub(super) fn catalog_payload(canon: &str, models: &[Value], cached: bool) -> Value {
    catalog_payload_with_stale(canon, models, cached, false)
}

pub(super) fn catalog_payload_with_stale(
    canon: &str,
    models: &[Value],
    cached: bool,
    stale: bool,
) -> Value {
    let state = if models.is_empty() {
        let binary_present = provider_binary_present(canon);
        let (_, _, _, min_version, _, _) = provider_metadata_tuple(canon);
        let (_, version_ok) = if binary_present {
            probe_provider_version_cached(canon, min_version)
        } else {
            (None, None)
        };
        classify_catalog_availability_with_version(
            binary_present,
            version_ok,
            provider_signed_in(canon),
        )
    } else {
        "ready"
    };
    let mut payload = json!({
        "provider": canon,
        "models": models,
        "cached": cached,
        "catalogState": state,
    });
    if stale {
        payload["stale"] = json!(true);
    }
    if canon == "antigravity" {
        payload["orchestratorConfig"] = antigravity_orchestrator_config(models);
    }
    payload
}

pub(crate) struct CachedProviderModels {
    pub(crate) models: Vec<Value>,
    pub(crate) cached_at: Instant,
}

static MODEL_CACHE: std::sync::OnceLock<Mutex<HashMap<String, CachedProviderModels>>> =
    std::sync::OnceLock::new();

pub(crate) fn model_cache() -> &'static Mutex<HashMap<String, CachedProviderModels>> {
    MODEL_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) const MODEL_CACHE_TTL: Duration = Duration::from_secs(900); // 15 minutes in-memory TTL
pub(crate) const DISK_CACHE_TTL_MS: i64 = 4 * 3600 * 1000; // 4 hours disk TTL
/// Bump whenever catalog parsing semantics change so stale disk entries refresh automatically.
pub(crate) const DISK_CACHE_SCHEMA_VERSION: u64 = 2;

pub(super) fn models_cache_path() -> std::path::PathBuf {
    crate::persist::roaming_app_dir().join("provider_models_cache.json")
}

pub(super) fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) fn load_provider_models_from_disk_at(
    path: &std::path::Path,
    provider: &str,
) -> Option<Vec<Value>> {
    load_provider_models_from_disk_with_age_at(path, provider).map(|(models, _)| models)
}

/// Loads a disk cache entry together with its age so promoting it into the
/// in-memory cache does not make hours-old data look fresh.
pub(super) fn load_provider_models_from_disk_with_age_at(
    path: &std::path::Path,
    provider: &str,
) -> Option<(Vec<Value>, Duration)> {
    let bytes = std::fs::read(path).ok()?;
    let val: Value = serde_json::from_slice(&bytes).ok()?;
    let entry = val.get(provider)?;
    if entry.get("schemaVersion").and_then(|v| v.as_u64()) != Some(DISK_CACHE_SCHEMA_VERSION) {
        return None;
    }
    let cached_at = entry.get("cachedAtUnixMs").and_then(|v| v.as_i64())?;
    let age_ms = now_unix_ms().saturating_sub(cached_at);
    if age_ms > DISK_CACHE_TTL_MS {
        return None;
    }
    let models = entry.get("models")?.as_array()?.clone();
    if models.is_empty() {
        return None;
    }
    Some((models, Duration::from_millis(age_ms.max(0) as u64)))
}

pub(super) fn load_provider_models_from_disk_with_age(provider: &str) -> Option<(Vec<Value>, Duration)> {
    load_provider_models_from_disk_with_age_at(&models_cache_path(), provider)
}

/// Loads a valid-schema disk cache entry regardless of `DISK_CACHE_TTL_MS` so
/// restarts and offline cold boots can serve saved models immediately while
/// revalidating in the background.
pub(super) fn load_provider_models_stale_from_disk_with_age_at(
    path: &std::path::Path,
    provider: &str,
) -> Option<(Vec<Value>, Duration)> {
    let bytes = std::fs::read(path).ok()?;
    let val: Value = serde_json::from_slice(&bytes).ok()?;
    let entry = val.get(provider)?;
    if entry.get("schemaVersion").and_then(|v| v.as_u64()) != Some(DISK_CACHE_SCHEMA_VERSION) {
        return None;
    }
    let cached_at = entry.get("cachedAtUnixMs").and_then(|v| v.as_i64())?;
    let age_ms = now_unix_ms().saturating_sub(cached_at);
    let models = entry.get("models")?.as_array()?.clone();
    if models.is_empty() {
        return None;
    }
    Some((models, Duration::from_millis(age_ms.max(0) as u64)))
}

pub(super) fn load_provider_models_stale_from_disk_with_age(
    provider: &str,
) -> Option<(Vec<Value>, Duration)> {
    load_provider_models_stale_from_disk_with_age_at(&models_cache_path(), provider)
}

/// Promotes a valid-schema disk cache entry into the in-memory cache keeping its
/// original age, and returns a stale-while-revalidate payload when installed.
pub(super) fn stale_disk_fallback_payload(canon: &str, cache_key: &str) -> Option<Value> {
    if !provider_binary_present(canon) {
        return None;
    }
    let (stale_models, age) = load_provider_models_stale_from_disk_with_age(cache_key)?;
    if let Ok(mut cache) = model_cache().lock() {
        cache.insert(
            cache_key.to_string(),
            CachedProviderModels {
                models: stale_models.clone(),
                cached_at: cached_instant_for_age(age),
            },
        );
    }
    Some(catalog_payload_with_stale(canon, &stale_models, true, true))
}

/// In-memory `cached_at` for an entry that is already `age` old. When the
/// monotonic clock cannot go back that far, the entry is treated as expired.
pub(crate) fn cached_instant_for_age(age: Duration) -> Instant {
    let now = Instant::now();
    now.checked_sub(age)
        .or_else(|| now.checked_sub(MODEL_CACHE_TTL))
        .unwrap_or(now)
}

pub(super) fn load_provider_models_from_disk(provider: &str) -> Option<Vec<Value>> {
    load_provider_models_from_disk_at(&models_cache_path(), provider)
}

pub(super) fn save_provider_models_to_disk_at(
    path: &std::path::Path,
    provider: &str,
    models: &[Value],
) {
    if models.is_empty() {
        return;
    }
    let mut root: Value = std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_else(|| json!({}));

    if let Some(obj) = root.as_object_mut() {
        obj.insert(
            provider.to_string(),
            json!({
                "schemaVersion": DISK_CACHE_SCHEMA_VERSION,
                "models": models,
                "cachedAtUnixMs": now_unix_ms(),
            }),
        );
        if let Ok(serialized) = serde_json::to_vec_pretty(&root) {
            if let Some(parent) = path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            let _ = std::fs::write(path, serialized);
        }
    }
}

pub(super) fn save_provider_models_to_disk(provider: &str, models: &[Value]) {
    save_provider_models_to_disk_at(&models_cache_path(), provider, models);
}


/// Returns true when a cache key (plain provider, `"provider:suffix"`, or `"provider|conn"` from
/// `catalog_cache_key`) belongs to `provider`, normalizing `"agy"` <-> `"antigravity"` aliases.
pub(crate) fn provider_cache_key_matches(key: &str, provider: &str) -> bool {
    let k = key.trim().to_ascii_lowercase();
    let target = provider.trim().to_ascii_lowercase();
    let matches_single = |canon: &str| {
        k == canon
            || k.starts_with(&format!("{canon}:"))
            || k.starts_with(&format!("{canon}|"))
    };
    if target == "agy" || target == "antigravity" {
        matches_single("agy") || matches_single("antigravity")
    } else {
        matches_single(&target)
    }
}

/// Clears cached model catalogs for `provider` (including `"agy"` <-> `"antigravity"` aliases)
/// from memory and the given disk cache file so a newly activated account's models are discovered cleanly.
pub(crate) fn invalidate_provider_model_cache_in(path: &std::path::Path, provider: &str) {
    if let Ok(mut guard) = model_cache().lock() {
        guard.retain(|k, _| !provider_cache_key_matches(k, provider));
    }

    if let Ok(bytes) = std::fs::read(path) {
        if let Ok(mut root) = serde_json::from_slice::<Value>(&bytes) {
            if let Some(obj) = root.as_object_mut() {
                let before = obj.len();
                obj.retain(|k, _| !provider_cache_key_matches(k, provider));
                if obj.len() != before {
                    if let Ok(serialized) = serde_json::to_vec_pretty(&root) {
                        let _ = std::fs::write(path, serialized);
                    }
                }
            }
        }
    }
}

/// Clears cached model catalogs for `provider` (including `"agy"` <-> `"antigravity"` aliases)
/// from memory and disk so a newly activated account's models are discovered cleanly.
pub(crate) fn invalidate_provider_model_cache(provider: &str) {
    let path = models_cache_path();
    invalidate_provider_model_cache_in(&path, provider);
}

