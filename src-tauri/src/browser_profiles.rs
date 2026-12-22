//! Named WebView2 browser profile registry, ID sanitization, and domain-scoped cookie matching.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::{Mutex, OnceLock};

use serde::{Deserialize, Serialize};

const DEFAULT_PROFILE_ID: &str = "default";
const DEFAULT_WEBVIEW_PROFILE_NAME: &str = "Default";
const EPHEMERAL_FALLBACK_ID: &str = "ephemeral";
const MAX_PROFILE_ID_LEN: usize = 48;
const WEBVIEW_PROFILE_PREFIX: &str = "kite-profile-";
const PROFILES_BASE_DIR: &str = "browser_profiles";

const RESERVED_WINDOWS_NAMES: &[&str] = &[
    "con", "prn", "aux", "nul", "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8",
    "com9", "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BrowserProfileKind { Default, Persistent, Ephemeral }

impl BrowserProfileKind {
    pub const fn as_str(self) -> &'static str {
        match self { Self::Default => "default", Self::Persistent => "persistent", Self::Ephemeral => "ephemeral" }
    }
}

impl fmt::Display for BrowserProfileKind {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { f.write_str(self.as_str()) }
}

fn parse_profile_kind(raw: &str) -> Result<BrowserProfileKind, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "default" => Ok(BrowserProfileKind::Default),
        "persistent" => Ok(BrowserProfileKind::Persistent),
        "ephemeral" => Ok(BrowserProfileKind::Ephemeral),
        other => Err(format!(
            "Unknown browser profile kind '{other}'. Expected 'default', 'persistent', or 'ephemeral'."
        )),
    }
}

static BROWSER_PROFILE_REGISTRY: OnceLock<Mutex<BrowserProfileRegistry>> = OnceLock::new();

fn browser_profile_registry() -> &'static Mutex<BrowserProfileRegistry> {
    BROWSER_PROFILE_REGISTRY.get_or_init(|| Mutex::new(BrowserProfileRegistry::new()))
}

fn lock_browser_profile_registry() -> Result<std::sync::MutexGuard<'static, BrowserProfileRegistry>, String> {
    browser_profile_registry()
        .lock()
        .map_err(|_| "Browser profile registry lock is poisoned.".to_string())
}

#[tauri::command]
pub fn list_browser_profiles() -> Result<Vec<BrowserProfileSpec>, String> {
    let guard = lock_browser_profile_registry()?;
    Ok(guard.list())
}

#[tauri::command]
pub fn register_browser_profile(
    profile_id: String,
    display_name: String,
    kind: String,
) -> Result<BrowserProfileSpec, String> {
    let parsed_kind = parse_profile_kind(&kind)?;
    let mut guard = lock_browser_profile_registry()?;
    guard.register(&profile_id, &display_name, parsed_kind)
}

#[tauri::command]
pub fn resolve_browser_profile(
    profile_id: Option<String>,
    isolated: bool,
    display_name: Option<String>,
) -> Result<BrowserProfileSpec, String> {
    let mut guard = lock_browser_profile_registry()?;
    guard.resolve_or_register(profile_id.as_deref(), isolated, display_name.as_deref())
}

#[tauri::command]
pub fn remove_browser_profile(profile_id: String) -> Result<bool, String> {
    let mut guard = lock_browser_profile_registry()?;
    guard.remove(&profile_id)
}

/// Canonical metadata describing a named WebView2 browser profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserProfileSpec {
    pub profile_id: String,
    pub display_name: String,
    pub kind: BrowserProfileKind,
    pub webview_profile_name: String,
    pub data_dir_relative: String,
}

/// Domain-scoped selective cookie matching rule (`"example.com"` or `".example.com"`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CookieFilterSpec {
    pub domain: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path_prefix: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default)]
    pub secure_only: bool,
}

impl CookieFilterSpec {
    pub fn matches_cookie(
        &self,
        cookie_domain: &str,
        cookie_path: &str,
        cookie_name: &str,
        cookie_secure: bool,
    ) -> bool {
        cookie_matches_domain_filter(cookie_domain, cookie_path, cookie_name, cookie_secure, self)
    }
}

/// Sanitizes a profile ID to lowercase ASCII `[a-z0-9_-]` (1..=48 chars),
/// rejecting path traversal and reserved Windows device names.
pub fn sanitize_profile_id(raw: &str) -> Result<String, String> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return Err("Profile ID must not be empty.".to_string());
    }
    if normalized.len() > MAX_PROFILE_ID_LEN {
        return Err(format!("Profile ID exceeds max length of {MAX_PROFILE_ID_LEN} characters."));
    }
    if normalized.contains("..") || normalized.contains('/') || normalized.contains('\\') {
        return Err(format!("Profile ID '{normalized}' must not contain path traversal characters."));
    }
    if !normalized
        .chars()
        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '_' | '-'))
    {
        return Err(format!("Profile ID '{normalized}' may only contain [a-z0-9_-]."));
    }
    if RESERVED_WINDOWS_NAMES.contains(&normalized.as_str()) {
        return Err(format!("Profile ID '{normalized}' is a reserved Windows device name."));
    }
    Ok(normalized)
}

/// Maps a sanitized profile ID and kind to WebView2 `SetProfileName`.
pub fn map_webview_profile_name(sanitized_id: &str, kind: BrowserProfileKind) -> String {
    if kind == BrowserProfileKind::Default || sanitized_id == DEFAULT_PROFILE_ID {
        DEFAULT_WEBVIEW_PROFILE_NAME.to_string()
    } else {
        format!("{WEBVIEW_PROFILE_PREFIX}{sanitized_id}")
    }
}

fn is_valid_host_label_chars(host: &str) -> bool {
    !host.is_empty()
        && host.len() <= 255
        && !host.starts_with('.')
        && !host.contains("..")
        && host
            .split('.')
            .all(|l| !l.is_empty() && !l.starts_with('-') && !l.ends_with('-'))
        && host
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c, '.' | '-'))
}

fn normalize_cookie_domain(raw: &str) -> Option<String> {
    let lower = raw.trim().to_ascii_lowercase();
    let trimmed = lower.trim_end_matches('.');
    let host = trimmed.strip_prefix('.').unwrap_or(trimmed);
    is_valid_host_label_chars(host).then(|| host.to_string())
}

/// Matches a cookie against a domain-scoped filter without suffix spoofing (`evil-example.com`).
pub fn cookie_matches_domain_filter(
    cookie_domain: &str,
    cookie_path: &str,
    cookie_name: &str,
    cookie_secure: bool,
    filter: &CookieFilterSpec,
) -> bool {
    if filter.secure_only && !cookie_secure {
        return false;
    }
    if let Some(expected_name) = filter.name.as_deref() {
        if cookie_name != expected_name {
            return false;
        }
    }
    if let Some(prefix) = filter.path_prefix.as_deref() {
        let boundary_ok = prefix.is_empty()
            || cookie_path == prefix
            || (cookie_path.starts_with(prefix)
                && (prefix.ends_with('/') || cookie_path.as_bytes().get(prefix.len()) == Some(&b'/')));
        if !boundary_ok {
            return false;
        }
    }

    let Some(cookie_host) = normalize_cookie_domain(cookie_domain) else {
        return false;
    };
    let raw_filter = filter.domain.trim().to_ascii_lowercase();
    let trimmed_filter = raw_filter.trim_end_matches('.');
    if let Some(base) = trimmed_filter.strip_prefix('.') {
        is_valid_host_label_chars(base)
            && (cookie_host == base
                || cookie_host.strip_suffix(base).is_some_and(|p| p.ends_with('.')))
    } else {
        is_valid_host_label_chars(trimmed_filter) && cookie_host == trimmed_filter
    }
}

/// In-memory registry managing named persistent and ephemeral browser profiles.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserProfileRegistry {
    profiles: BTreeMap<String, BrowserProfileSpec>,
}

impl Default for BrowserProfileRegistry {
    fn default() -> Self { Self::new() }
}

impl BrowserProfileRegistry {
    pub fn new() -> Self {
        let mut profiles = BTreeMap::new();
        profiles.insert(
            DEFAULT_PROFILE_ID.to_string(),
            build_profile_spec(DEFAULT_PROFILE_ID.into(), "Default".into(), BrowserProfileKind::Default),
        );
        Self { profiles }
    }

    pub fn register(
        &mut self,
        profile_id: &str,
        display_name: &str,
        kind: BrowserProfileKind,
    ) -> Result<BrowserProfileSpec, String> {
        let id = sanitize_profile_id(profile_id)?;
        if id == DEFAULT_PROFILE_ID && kind != BrowserProfileKind::Default {
            return Err("The 'default' profile ID cannot be reassigned to another kind.".to_string());
        }
        if kind == BrowserProfileKind::Default && id != DEFAULT_PROFILE_ID {
            return Err("Only profile ID 'default' may use kind 'default'.".to_string());
        }
        let label = display_name.trim();
        let resolved_name = if label.is_empty() { id.clone() } else { label.to_string() };
        let spec = build_profile_spec(id.clone(), resolved_name, kind);
        self.profiles.insert(id, spec.clone());
        Ok(spec)
    }

    /// Resolves an existing profile or registers it, honoring legacy `isolated: bool`.
    pub fn resolve_or_register(
        &mut self,
        profile_id: Option<&str>,
        isolated: bool,
        display_name: Option<&str>,
    ) -> Result<BrowserProfileSpec, String> {
        match profile_id.map(str::trim).filter(|s| !s.is_empty()) {
            None if isolated => match self.profiles.get(EPHEMERAL_FALLBACK_ID) {
                Some(existing) => Ok(existing.clone()),
                None => self.register(
                    EPHEMERAL_FALLBACK_ID,
                    display_name.unwrap_or("Incognito"),
                    BrowserProfileKind::Ephemeral,
                ),
            },
            None => Ok(self.profiles[DEFAULT_PROFILE_ID].clone()),
            Some(raw_id) => {
                let id = sanitize_profile_id(raw_id)?;
                if let Some(existing) = self.profiles.get(&id) {
                    return Ok(existing.clone());
                }
                let kind = if isolated { BrowserProfileKind::Ephemeral } else { BrowserProfileKind::Persistent };
                self.register(&id, display_name.unwrap_or(&id), kind)
            }
        }
    }

    pub fn get(&self, profile_id: &str) -> Option<&BrowserProfileSpec> { self.profiles.get(&sanitize_profile_id(profile_id).ok()?) }
    pub fn list(&self) -> Vec<BrowserProfileSpec> { self.profiles.values().cloned().collect() }

    pub fn remove(&mut self, profile_id: &str) -> Result<bool, String> {
        let id = sanitize_profile_id(profile_id)?;
        if id == DEFAULT_PROFILE_ID {
            return Err("Cannot remove the built-in 'default' profile.".to_string());
        }
        Ok(self.profiles.remove(&id).is_some())
    }
}

fn build_profile_spec(profile_id: String, display_name: String, kind: BrowserProfileKind) -> BrowserProfileSpec {
    let webview_profile_name = map_webview_profile_name(&profile_id, kind);
    let data_dir_relative = format!("{PROFILES_BASE_DIR}/{profile_id}");
    BrowserProfileSpec { profile_id, display_name, kind, webview_profile_name, data_dir_relative }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_accepts_valid_ids_and_rejects_bad_or_reserved() {
        assert_eq!(sanitize_profile_id("  QA_Staging-01 ").unwrap(), "qa_staging-01");
        assert_eq!(sanitize_profile_id(&"x".repeat(48)).unwrap().len(), 48);
        for bad in ["", "  ", "../secret", "a/b", "a\\b", "foo.bar", "a b", "con", "NUL", "aux", "PRN", "com1", "lpt9"] {
            assert!(sanitize_profile_id(bad).is_err(), "expected err for {bad:?}");
        }
        assert!(sanitize_profile_id(&"x".repeat(49)).is_err());
    }

    #[test]
    fn webview_profile_name_mapping_is_deterministic() {
        assert_eq!(map_webview_profile_name("default", BrowserProfileKind::Default), "Default");
        assert_eq!(map_webview_profile_name("qa-staging", BrowserProfileKind::Persistent), "kite-profile-qa-staging");
        assert_eq!(map_webview_profile_name("ephemeral", BrowserProfileKind::Ephemeral), "kite-profile-ephemeral");
    }

    #[test]
    fn cookie_domain_matching_blocks_suffix_spoofing() {
        let exact = CookieFilterSpec { domain: "example.com".into(), path_prefix: None, name: None, secure_only: false };
        assert!(cookie_matches_domain_filter("example.com", "/", "sid", true, &exact));
        assert!(cookie_matches_domain_filter(".EXAMPLE.COM.", "/", "sid", true, &exact));
        assert!(!cookie_matches_domain_filter("app.example.com", "/", "sid", true, &exact));
        assert!(!cookie_matches_domain_filter("evil-example.com", "/", "sid", true, &exact));

        let wild = CookieFilterSpec { domain: ".example.com".into(), path_prefix: None, name: None, secure_only: false };
        assert!(cookie_matches_domain_filter("example.com", "/", "sid", true, &wild));
        assert!(cookie_matches_domain_filter("a.b.example.com", "/", "sid", true, &wild));
        assert!(!cookie_matches_domain_filter("evil-example.com", "/", "sid", true, &wild));
        assert!(!cookie_matches_domain_filter("notexample.com", "/", "sid", true, &wild));
    }

    #[test]
    fn cookie_filter_enforces_path_boundary_name_and_secure() {
        let filter = CookieFilterSpec {
            domain: ".kite.dev".into(),
            path_prefix: Some("/api".into()),
            name: Some("session".into()),
            secure_only: true,
        };
        assert!(filter.matches_cookie("app.kite.dev", "/api", "session", true));
        assert!(filter.matches_cookie("app.kite.dev", "/api/v1/me", "session", true));
        assert!(!filter.matches_cookie("app.kite.dev", "/apiv2", "session", true));
        assert!(!filter.matches_cookie("app.kite.dev", "/api/v1", "other", true));
        assert!(!filter.matches_cookie("app.kite.dev", "/api/v1", "session", false));
    }

    #[test]
    fn cookie_filter_rejects_malformed_domains() {
        for domain in ["", ".", "..example.com", "-bad.com"] {
            let filter = CookieFilterSpec { domain: domain.into(), path_prefix: None, name: None, secure_only: false };
            assert!(!filter.matches_cookie("example.com", "/", "a", true), "expected reject for {domain:?}");
        }
    }

    #[test]
    fn registry_lifecycle_and_default_invariants() {
        let mut reg = BrowserProfileRegistry::new();
        assert_eq!(reg.list().len(), 1);
        assert_eq!(reg.get("default").unwrap().webview_profile_name, "Default");

        let eph = reg.resolve_or_register(None, true, None).unwrap();
        assert_eq!(eph.kind, BrowserProfileKind::Ephemeral);
        assert_eq!(eph.webview_profile_name, "kite-profile-ephemeral");

        let work = reg.resolve_or_register(Some("Work"), false, Some("Work Account")).unwrap();
        assert_eq!(work.kind, BrowserProfileKind::Persistent);
        assert_eq!(work.data_dir_relative, "browser_profiles/work");

        assert!(reg.register("default", "Bad", BrowserProfileKind::Persistent).is_err());
        assert!(reg.register("other", "Bad", BrowserProfileKind::Default).is_err());
        assert!(reg.remove("default").is_err());
        assert!(reg.remove("work").unwrap());
        assert!(reg.get("work").is_none());
    }

    #[test]
    fn tauri_commands_register_list_resolve_and_remove() {
        let id = format!("cmd-test-{}", uuid::Uuid::new_v4().simple().to_string().chars().take(12).collect::<String>());
        let eph_id = format!("eph-test-{}", uuid::Uuid::new_v4().simple().to_string().chars().take(12).collect::<String>());

        let created = register_browser_profile(id.clone(), "Cmd Test".into(), "Persistent".into()).unwrap();
        assert_eq!(created.profile_id, id);
        assert_eq!(created.kind, BrowserProfileKind::Persistent);
        assert!(list_browser_profiles().unwrap().iter().any(|p| p.profile_id == id));

        let resolved = resolve_browser_profile(Some(id.clone()), false, None).unwrap();
        assert_eq!(resolved, created);

        let eph = resolve_browser_profile(Some(eph_id.clone()), true, Some("Temp".into())).unwrap();
        assert_eq!(eph.kind, BrowserProfileKind::Ephemeral);

        assert!(register_browser_profile("bad-kind".into(), "Bad".into(), "invalid".into()).is_err());
        assert!(remove_browser_profile("default".into()).is_err());
        assert!(remove_browser_profile(id.clone()).unwrap());
        assert!(!remove_browser_profile(id).unwrap());
        assert!(remove_browser_profile(eph_id).unwrap());
    }
}
