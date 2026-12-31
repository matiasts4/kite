//! Pure-Rust local Chrome / Chromium / Edge / Brave profile discovery and
//! loopback-only `DevToolsActivePort` parsing for Kite Browser v2 Local Chrome Attach.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

use crate::policy::is_loopback_host;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChromeBrowserKind {
    Chrome,
    Edge,
    Brave,
    Chromium,
}

impl ChromeBrowserKind {
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Chrome => "Google Chrome",
            Self::Edge => "Microsoft Edge",
            Self::Brave => "Brave Browser",
            Self::Chromium => "Chromium",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChromeProfileInfo {
    pub directory: String,
    pub display_name: String,
    pub account_hint: Option<String>,
    pub is_default: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DevToolsActivePortInfo {
    pub port: u16,
    pub ws_path: String,
    pub ws_url: String,
    pub http_base_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredChromeInstallation {
    pub kind: ChromeBrowserKind,
    pub browser_name: String,
    pub user_data_dir: String,
    pub executable_path: Option<String>,
    pub active_port: Option<DevToolsActivePortInfo>,
    pub profiles: Vec<ChromeProfileInfo>,
}

/// Validates that a CDP HTTP/WebSocket endpoint points strictly to loopback (`127.0.0.1`,
/// `localhost`, or `[::1]`) with a valid port and zero userinfo or control characters.
pub fn validate_loopback_cdp_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid CDP URL: empty or contains control/whitespace characters".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("ws://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return Err(format!(
            "Local Chrome CDP endpoint must use ws:// or http:// on 127.0.0.1, got `{trimmed}`"
        ));
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err(format!("Invalid loopback CDP authority in `{trimmed}`"));
    }
    let (host, port_str) = if let Some(after_bracket) = authority.strip_prefix('[') {
        let close = after_bracket
            .find(']')
            .ok_or_else(|| format!("Malformed IPv6 host in `{trimmed}`"))?;
        let host = &after_bracket[..close];
        let rem = &after_bracket[close + 1..];
        let port = rem
            .strip_prefix(':')
            .ok_or_else(|| format!("Missing port in loopback CDP URL `{trimmed}`"))?;
        (host, port)
    } else {
        let (host, port) = authority
            .split_once(':')
            .ok_or_else(|| format!("Missing port in loopback CDP URL `{trimmed}`"))?;
        (host, port)
    };
    if !is_loopback_host(host) {
        return Err(format!(
            "Refused non-loopback CDP host `{host}`: Local Chrome attach is restricted strictly to 127.0.0.1 / localhost"
        ));
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Invalid port `{port_str}` in CDP URL `{trimmed}`"))?;
    if port == 0 {
        return Err("CDP port must be between 1 and 65535".to_string());
    }
    Ok(trimmed.to_string())
}

/// Parses Chromium's `DevToolsActivePort` two-line file into a strictly loopback-validated
/// WebSocket & HTTP endpoint (`ws://127.0.0.1:<port><ws_path>`).
pub fn parse_devtools_active_port(raw: &str) -> Result<DevToolsActivePortInfo, String> {
    let mut lines = raw
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty());
    let port_line = lines
        .next()
        .ok_or_else(|| "DevToolsActivePort file is empty".to_string())?;
    let ws_path_line = lines
        .next()
        .ok_or_else(|| "DevToolsActivePort missing WebSocket path on line 2".to_string())?;

    if !port_line.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("Invalid port `{port_line}` in DevToolsActivePort"));
    }
    let port: u16 = port_line
        .parse()
        .map_err(|_| format!("Out-of-range port `{port_line}` in DevToolsActivePort"))?;
    if port == 0 {
        return Err("DevToolsActivePort port cannot be 0".to_string());
    }

    if !ws_path_line.starts_with('/')
        || ws_path_line.contains("..")
        || ws_path_line.contains('@')
        || ws_path_line.contains("://")
        || ws_path_line.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return Err(format!(
            "Invalid WebSocket path `{ws_path_line}` in DevToolsActivePort"
        ));
    }

    let ws_url = format!("ws://127.0.0.1:{port}{ws_path_line}");
    let http_base_url = format!("http://127.0.0.1:{port}");
    validate_loopback_cdp_url(&ws_url)?;
    validate_loopback_cdp_url(&http_base_url)?;

    Ok(DevToolsActivePortInfo {
        port,
        ws_path: ws_path_line.to_string(),
        ws_url,
        http_base_url,
    })
}

/// Reads `<user_data_dir>/DevToolsActivePort` when present and valid.
pub fn read_devtools_active_port(user_data_dir: &Path) -> Option<DevToolsActivePortInfo> {
    let path = user_data_dir.join("DevToolsActivePort");
    let raw = fs::read_to_string(path).ok()?;
    parse_devtools_active_port(&raw).ok()
}

/// Parses Chromium's `Local State` JSON (`profile.info_cache`) to enumerate local profiles.
pub fn parse_chrome_local_state_profiles(json_str: &str) -> Vec<ChromeProfileInfo> {
    let Ok(root) = serde_json::from_str::<Value>(json_str) else {
        return Vec::new();
    };
    let Some(info_cache) = root
        .get("profile")
        .and_then(|p| p.get("info_cache"))
        .and_then(Value::as_object)
    else {
        return Vec::new();
    };

    let mut profiles: Vec<ChromeProfileInfo> = info_cache
        .iter()
        .filter_map(|(dir_id, entry)| {
            let trimmed_dir = dir_id.trim();
            if trimmed_dir.is_empty() {
                return None;
            }
            let obj = entry.as_object()?;
            let display_name = obj
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    obj.get("shortcut_name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                })
                .unwrap_or(trimmed_dir)
                .to_string();
            let account_hint = obj
                .get("user_name")
                .and_then(Value::as_str)
                .or_else(|| obj.get("gaia_name").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            Some(ChromeProfileInfo {
                directory: trimmed_dir.to_string(),
                display_name,
                account_hint,
                is_default: trimmed_dir.eq_ignore_ascii_case("default"),
            })
        })
        .collect();

    profiles.sort_by(|a, b| {
        b.is_default
            .cmp(&a.is_default)
            .then_with(|| a.display_name.to_ascii_lowercase().cmp(&b.display_name.to_ascii_lowercase()))
            .then_with(|| a.directory.cmp(&b.directory))
    });
    profiles
}

/// Reads `<user_data_dir>/Local State` profiles; returns a synthetic `Default` entry if the
/// directory exists without a `Local State` file.
pub fn read_profiles_from_user_data_dir(user_data_dir: &Path) -> Vec<ChromeProfileInfo> {
    let local_state = user_data_dir.join("Local State");
    if let Ok(raw) = fs::read_to_string(&local_state) {
        let parsed = parse_chrome_local_state_profiles(&raw);
        if !parsed.is_empty() {
            return parsed;
        }
    }
    if user_data_dir.join("Default").is_dir() {
        return vec![ChromeProfileInfo {
            directory: "Default".to_string(),
            display_name: "Default".to_string(),
            account_hint: None,
            is_default: true,
        }];
    }
    Vec::new()
}

/// Returns well-known OS-specific Chromium user-data directory candidates alongside
/// their typical executable paths.
pub fn default_chrome_candidates() -> Vec<(ChromeBrowserKind, PathBuf, Vec<PathBuf>)> {
    #[cfg(windows)]
    {
        let local_app_data = std::env::var("LOCALAPPDATA")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from);
        let program_files = std::env::var("ProgramFiles")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files"));
        let program_files_x86 = std::env::var("ProgramFiles(x86)")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(r"C:\Program Files (x86)"));

        let Some(lad) = local_app_data else {
            return Vec::new();
        };
        vec![
            (
                ChromeBrowserKind::Chrome,
                lad.join("Google").join("Chrome").join("User Data"),
                vec![
                    program_files.join(r"Google\Chrome\Application\chrome.exe"),
                    program_files_x86.join(r"Google\Chrome\Application\chrome.exe"),
                    lad.join(r"Google\Chrome\Application\chrome.exe"),
                ],
            ),
            (
                ChromeBrowserKind::Edge,
                lad.join("Microsoft").join("Edge").join("User Data"),
                vec![
                    program_files_x86.join(r"Microsoft\Edge\Application\msedge.exe"),
                    program_files.join(r"Microsoft\Edge\Application\msedge.exe"),
                ],
            ),
            (
                ChromeBrowserKind::Brave,
                lad.join("BraveSoftware")
                    .join("Brave-Browser")
                    .join("User Data"),
                vec![
                    program_files.join(r"BraveSoftware\Brave-Browser\Application\brave.exe"),
                    lad.join(r"BraveSoftware\Brave-Browser\Application\brave.exe"),
                ],
            ),
        ]
    }
    #[cfg(target_os = "macos")]
    {
        let Some(home) = std::env::var("HOME").ok().map(PathBuf::from) else {
            return Vec::new();
        };
        let app_support = home.join("Library").join("Application Support");
        vec![
            (
                ChromeBrowserKind::Chrome,
                app_support.join("Google").join("Chrome"),
                vec![PathBuf::from(
                    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
                )],
            ),
            (
                ChromeBrowserKind::Edge,
                app_support.join("Microsoft Edge"),
                vec![PathBuf::from(
                    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
                )],
            ),
            (
                ChromeBrowserKind::Brave,
                app_support.join("BraveSoftware").join("Brave-Browser"),
                vec![PathBuf::from(
                    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
                )],
            ),
        ]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let Some(home) = std::env::var("HOME").ok().map(PathBuf::from) else {
            return Vec::new();
        };
        let cfg = home.join(".config");
        vec![
            (
                ChromeBrowserKind::Chrome,
                cfg.join("google-chrome"),
                vec![
                    PathBuf::from("/usr/bin/google-chrome"),
                    PathBuf::from("/usr/bin/google-chrome-stable"),
                ],
            ),
            (
                ChromeBrowserKind::Chromium,
                cfg.join("chromium"),
                vec![
                    PathBuf::from("/usr/bin/chromium"),
                    PathBuf::from("/usr/bin/chromium-browser"),
                ],
            ),
            (
                ChromeBrowserKind::Brave,
                cfg.join("BraveSoftware").join("Brave-Browser"),
                vec![PathBuf::from("/usr/bin/brave-browser")],
            ),
            (
                ChromeBrowserKind::Edge,
                cfg.join("microsoft-edge"),
                vec![PathBuf::from("/usr/bin/microsoft-edge")],
            ),
        ]
    }
}

/// Discovers installed local Chromium browsers, enumerating their profiles and any live
/// loopback `DevToolsActivePort` files.
pub fn discover_local_chrome_installations(
    custom_user_data_dir: Option<&Path>,
) -> Vec<DiscoveredChromeInstallation> {
    let mut results = Vec::new();

    if let Some(custom_dir) = custom_user_data_dir {
        if custom_dir.is_dir() {
            results.push(DiscoveredChromeInstallation {
                kind: ChromeBrowserKind::Chrome,
                browser_name: "Custom Chrome Profile".to_string(),
                user_data_dir: custom_dir.display().to_string(),
                executable_path: None,
                active_port: read_devtools_active_port(custom_dir),
                profiles: read_profiles_from_user_data_dir(custom_dir),
            });
        }
    }

    for (kind, user_data_dir, exe_candidates) in default_chrome_candidates() {
        let exe_path = exe_candidates.into_iter().find(|p| p.exists());
        if !user_data_dir.is_dir() && exe_path.is_none() {
            continue;
        }
        let active_port = read_devtools_active_port(&user_data_dir);
        let profiles = read_profiles_from_user_data_dir(&user_data_dir);
        results.push(DiscoveredChromeInstallation {
            kind,
            browser_name: kind.display_name().to_string(),
            user_data_dir: user_data_dir.display().to_string(),
            executable_path: exe_path.map(|p| p.display().to_string()),
            active_port,
            profiles,
        });
    }

    results
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn parses_valid_devtools_active_port_strictly_on_loopback() {
        let raw = "9222\n/devtools/browser/abc-123-def\n";
        let info = parse_devtools_active_port(raw).expect("valid active port");
        assert_eq!(info.port, 9222);
        assert_eq!(info.ws_path, "/devtools/browser/abc-123-def");
        assert_eq!(info.ws_url, "ws://127.0.0.1:9222/devtools/browser/abc-123-def");
        assert_eq!(info.http_base_url, "http://127.0.0.1:9222");
    }

    #[test]
    fn rejects_invalid_and_non_loopback_cdp_endpoints() {
        assert!(parse_devtools_active_port("").is_err());
        assert!(parse_devtools_active_port("0\n/devtools/browser/1").is_err());
        assert!(parse_devtools_active_port("99999\n/devtools/browser/1").is_err());
        assert!(parse_devtools_active_port("9222\nhttp://evil.com/devtools").is_err());
        assert!(parse_devtools_active_port("9222\n/devtools/../secret").is_err());
        assert!(parse_devtools_active_port("9222\n").is_err());

        assert!(validate_loopback_cdp_url("http://127.0.0.1:9222").is_ok());
        assert!(validate_loopback_cdp_url("ws://localhost:9222/devtools/page/1").is_ok());
        assert!(validate_loopback_cdp_url("ws://[::1]:9222/devtools/browser/1").is_ok());
        assert!(validate_loopback_cdp_url("http://169.254.169.254:80").is_err());
        assert!(validate_loopback_cdp_url("ws://192.168.1.50:9222/devtools/browser/1").is_err());
        assert!(validate_loopback_cdp_url("ws://evil.com:9222/devtools").is_err());
        assert!(validate_loopback_cdp_url("http://0.0.0.0:9222").is_err());
        assert!(validate_loopback_cdp_url("http://user@127.0.0.1:9222").is_err());
    }

    #[test]
    fn enumerates_local_state_profiles_and_handles_missing_devtools_port() {
        let sample_local_state = r#"{
            "profile": {
                "info_cache": {
                    "Profile 2": { "name": "Work", "user_name": "dev@company.com" },
                    "Default": { "name": "Personal", "gaia_name": "Matias" },
                    "Profile 1": { "name": "QA Staging" }
                }
            }
        }"#;
        let profiles = parse_chrome_local_state_profiles(sample_local_state);
        assert_eq!(profiles.len(), 3);
        assert_eq!(profiles[0].directory, "Default");
        assert!(profiles[0].is_default);
        assert_eq!(profiles[0].display_name, "Personal");
        assert_eq!(profiles[0].account_hint.as_deref(), Some("Matias"));
        assert_eq!(profiles[1].directory, "Profile 1");
        assert_eq!(profiles[2].directory, "Profile 2");
        assert_eq!(profiles[2].account_hint.as_deref(), Some("dev@company.com"));

        // Missing DevToolsActivePort file cleanly returns None without erroring
        let tmp = std::env::temp_dir().join(format!("kite-chrome-prof-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("Local State"), sample_local_state).unwrap();
        assert!(read_devtools_active_port(&tmp).is_none());
        let from_disk = read_profiles_from_user_data_dir(&tmp);
        assert_eq!(from_disk.len(), 3);
        let _ = fs::remove_dir_all(&tmp);
    }
}
