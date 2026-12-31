//! Host runtime detection, managed paths, and transport resolution for Blood Browser.

use std::path::{Path, PathBuf};
use std::process::Stdio;

use kite_browser_core::engine::{
    BloodRuntimeConfig, BloodTransportMode, BrowserEngineMode, BrowserEngineStatus,
};
use serde::{Deserialize, Serialize};

use crate::hidden_exec::hidden_command;

/// Receipt persisted next to the downloaded official MIT `blood-browser` binary.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BloodInstallManifest {
    pub version: String,
    pub asset: String,
    pub sha256: String,
    pub binary_name: String,
    pub installed_at_ms: u64,
}

/// Directory storing Kite's on-demand downloaded Blood Browser runtime binaries.
pub fn blood_engines_dir() -> PathBuf {
    if let Ok(override_dir) = std::env::var("KITE_BLOOD_ENGINE_DIR") {
        let trimmed = override_dir.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    kite_cli_core::user_path::kite_app_data_dir(cfg!(debug_assertions))
        .join("engines")
        .join("blood-browser")
}

/// Release asset name for the given transport & host architecture.
pub fn release_asset_for_transport(transport: BloodTransportMode) -> Result<&'static str, String> {
    match transport {
        BloodTransportMode::Docker | BloodTransportMode::Wsl => Ok("blood-browser-linux-x64.gz"),
        BloodTransportMode::Native => {
            #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
            {
                Ok("blood-browser-linux-x64.gz")
            }
            #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
            {
                Ok("blood-browser-linux-arm64.gz")
            }
            #[cfg(all(target_os = "macos", target_arch = "aarch64"))]
            {
                Ok("blood-browser-macos-arm64.gz")
            }
            #[cfg(not(any(
                all(target_os = "linux", target_arch = "x86_64"),
                all(target_os = "linux", target_arch = "aarch64"),
                all(target_os = "macos", target_arch = "aarch64")
            )))]
            {
                Err(
                    "Native Blood Browser CDP server builds are currently published for Linux (x64/arm64) and Apple Silicon macOS. Use Docker, WSL2, or External CDP on Windows."
                        .to_string(),
                )
            }
        }
        BloodTransportMode::Auto => {
            #[cfg(windows)]
            {
                Ok("blood-browser-linux-x64.gz")
            }
            #[cfg(not(windows))]
            {
                release_asset_for_transport(BloodTransportMode::Native)
            }
        }
        BloodTransportMode::External => {
            Err("External Blood CDP mode does not require downloading a local binary.".to_string())
        }
    }
}

/// Expected extracted binary filename inside [`blood_engines_dir`].
pub fn managed_binary_filename(asset: &str) -> String {
    asset.strip_suffix(".gz").unwrap_or(asset).to_string()
}

pub fn managed_binary_path_for_transport(transport: BloodTransportMode) -> Option<PathBuf> {
    let asset = release_asset_for_transport(transport).ok()?;
    Some(blood_engines_dir().join(managed_binary_filename(asset)))
}

pub fn manifest_path() -> PathBuf {
    blood_engines_dir().join("manifest.json")
}

/// Path to the managed Mozilla CA root bundle mounted read-only into Docker Blood containers.
pub fn ca_bundle_path() -> PathBuf {
    blood_engines_dir().join("ca-certificates.crt")
}

/// Curated subset of essential Windows UI, sans, serif, monospace, and symbol fonts staged
/// into `staged_fonts_dir()` so Docker Desktop does not scan 380+ files across virtiofs on boot.
pub const CURATED_WINDOWS_FONTS: &[&str] = &[
    "segoeui.ttf",
    "segoeuib.ttf",
    "segoeuii.ttf",
    "segoeuiz.ttf",
    "segoeuil.ttf",
    "seguisb.ttf",
    "arial.ttf",
    "arialbd.ttf",
    "ariali.ttf",
    "consola.ttf",
    "consolab.ttf",
    "times.ttf",
    "timesbd.ttf",
    "seguisym.ttf",
    "seguiemj.ttf",
];

/// Managed minimal font cache directory mounted read-only into Docker Blood containers.
pub fn staged_fonts_dir() -> PathBuf {
    blood_engines_dir().join("fonts")
}

/// Host system font directory mounted read-only into Docker Blood containers for crisp text layout.
pub fn host_fonts_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".to_string());
        let fonts = PathBuf::from(windir).join("Fonts");
        fonts.is_dir().then_some(fonts)
    }
    #[cfg(target_os = "macos")]
    {
        let fonts = PathBuf::from("/System/Library/Fonts");
        fonts.is_dir().then_some(fonts)
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let fonts = PathBuf::from("/usr/share/fonts");
        fonts.is_dir().then_some(fonts)
    }
}

pub fn read_install_manifest() -> Option<BloodInstallManifest> {
    let raw = std::fs::read_to_string(manifest_path()).ok()?;
    serde_json::from_str(&raw).ok()
}

/// Whether the current OS supports running `blood-browser serve --cdp` natively.
pub fn native_cdp_supported() -> bool {
    #[cfg(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64")
    ))]
    {
        true
    }
    #[cfg(not(any(
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
        all(target_os = "macos", target_arch = "aarch64")
    )))]
    {
        false
    }
}

/// Probes whether the Docker daemon is reachable on this host without flashing a console.
pub fn detect_docker_available() -> bool {
    let bin = if cfg!(windows) { "docker.exe" } else { "docker" };
    let Ok(output) = hidden_command(bin)
        .args(["info", "--format", "{{.ServerVersion}}"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
    else {
        return false;
    };
    output.status.success() && !String::from_utf8_lossy(&output.stdout).trim().is_empty()
}

/// Decodes `wsl.exe --list --quiet` output (UTF-16LE or UTF-8) and strips Docker Desktop helper distros.
pub fn parse_wsl_distro_list(raw: &[u8]) -> Vec<String> {
    let decoded = if raw.len() >= 2 && raw.chunks_exact(2).filter(|c| c[1] == 0).count() > raw.len() / 4
    {
        let u16s: Vec<u16> = raw
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&u16s)
    } else {
        String::from_utf8_lossy(raw).into_owned()
    };

    decoded
        .lines()
        .map(|line| {
            line.trim()
                .trim_start_matches('\u{feff}')
                .trim_start_matches('*')
                .trim()
                .to_string()
        })
        .filter(|name| {
            !name.is_empty()
                && !name.eq_ignore_ascii_case("docker-desktop")
                && !name.eq_ignore_ascii_case("docker-desktop-data")
                && !name.to_ascii_lowercase().contains("windows subsystem for linux")
        })
        .collect()
}

/// Lists usable Linux WSL2 distributions installed on Windows (excluding Docker Desktop internal distros).
pub fn detect_wsl_linux_distros() -> Vec<String> {
    #[cfg(not(windows))]
    {
        Vec::new()
    }
    #[cfg(windows)]
    {
        let Ok(output) = hidden_command("wsl.exe")
            .args(["--list", "--quiet"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output()
        else {
            return Vec::new();
        };
        if !output.status.success() {
            return Vec::new();
        }
        parse_wsl_distro_list(&output.stdout)
    }
}

/// Deterministic transport selector honoring explicit user preference or automatic host ranking.
pub fn resolve_effective_transport(
    cfg: &BloodRuntimeConfig,
    docker_available: bool,
    wsl_distros: &[String],
    native_supported: bool,
) -> Option<BloodTransportMode> {
    let has_external = cfg
        .external_cdp_url
        .as_deref()
        .is_some_and(|u| !u.trim().is_empty());
    match cfg.transport {
        BloodTransportMode::External => has_external.then_some(BloodTransportMode::External),
        BloodTransportMode::Native => native_supported.then_some(BloodTransportMode::Native),
        BloodTransportMode::Wsl => (!wsl_distros.is_empty()).then_some(BloodTransportMode::Wsl),
        BloodTransportMode::Docker => docker_available.then_some(BloodTransportMode::Docker),
        BloodTransportMode::Auto => {
            if has_external {
                Some(BloodTransportMode::External)
            } else if native_supported {
                Some(BloodTransportMode::Native)
            } else if !wsl_distros.is_empty() {
                Some(BloodTransportMode::Wsl)
            } else if docker_available {
                Some(BloodTransportMode::Docker)
            } else {
                None
            }
        }
    }
}

/// Converts a Windows path like `C:\Users\me\bin` to `/mnt/c/Users/me/bin` for WSL execution.
pub fn windows_path_to_wsl(path: &Path) -> Option<String> {
    let raw = path.to_string_lossy();
    let trimmed = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        let drive = (bytes[0] as char).to_ascii_lowercase();
        let rest = trimmed[2..].replace('\\', "/");
        let rest = rest.trim_start_matches('/');
        Some(format!("/mnt/{drive}/{rest}"))
    } else {
        None
    }
}

/// Appends `?token=...` (or `&token=...`) cleanly for authenticated Blood CDP URLs.
pub fn append_query_token(url: &str, token: &str) -> String {
    if token.trim().is_empty() || url.contains("token=") {
        return url.to_string();
    }
    let sep = if url.contains('?') { '&' } else { '?' };
    format!("{url}{sep}token={token}")
}

/// Builds a live host/engine status snapshot without mutating runtime state.
pub fn collect_engine_status() -> BrowserEngineStatus {
    let engine_mode = super::active_engine_mode();
    let agent_engine = super::active_agent_engine();
    let blood_runtime = super::active_blood_runtime_config();
    // Blood Browser is retired from default operation; skip synchronous docker.exe / wsl.exe
    // probes on every Settings render so status reads complete in <5ms with zero stalls.
    let docker_available = false;
    let wsl_distros = Vec::new();
    let native_supported = native_cdp_supported();
    let effective_transport =
        resolve_effective_transport(&blood_runtime, docker_available, &wsl_distros, native_supported);

    let custom_bin = blood_runtime
        .binary_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let managed_bin = effective_transport
        .and_then(managed_binary_path_for_transport)
        .or_else(|| managed_binary_path_for_transport(BloodTransportMode::Docker));
    let resolved_bin = custom_bin
        .filter(|p| p.exists())
        .or_else(|| managed_bin.filter(|p| p.exists()));

    let manifest = read_install_manifest();
    let blood_installed = resolved_bin.is_some()
        || matches!(effective_transport, Some(BloodTransportMode::External));
    let daemon_state = super::daemon::current_daemon_snapshot();
    let (active_webview2_surfaces, active_blood_surfaces) = super::session::count_surfaces_by_engine();

    let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
    let local_chrome = policy.local_chrome;
    let discarded_surfaces_count = crate::browser::surfaces()
        .lock()
        .map(|m| m.values().filter(|r| r.discarded).count())
        .unwrap_or(0);
    let chrome_status = crate::browser_chrome_attach::current_chrome_attach_status();
    let active_last_error = if engine_mode.is_disabled() {
        None
    } else if agent_engine.is_local_chrome() {
        chrome_status.last_error
    } else {
        daemon_state.last_error
    };

    BrowserEngineStatus {
        engine_mode,
        agent_engine,
        blood_runtime,
        effective_transport,
        blood_installed,
        blood_binary_path: resolved_bin.map(|p| p.display().to_string()),
        blood_version: manifest.map(|m| m.version),
        blood_running: daemon_state.running,
        blood_cdp_url: daemon_state.base_url,
        docker_available,
        wsl_distros,
        native_cdp_supported: native_supported,
        active_webview2_surfaces,
        active_blood_surfaces,
        last_error: active_last_error,
        discarded_surfaces_count,
        chrome_attach_connected: chrome_status.connected,
        chrome_attach_endpoint: chrome_status.endpoint,
        chrome_attach_profile: chrome_status
            .profile_directory
            .or_else(|| local_chrome.profile_directory.clone()),
        chrome_attach_browser_name: chrome_status.browser_name,
        local_chrome,
    }
}

/// Ensures the requested engine mode is explicitly valid and returns a canonical status summary.
pub fn is_webview2_disabled_by_mode(mode: BrowserEngineMode) -> bool {
    !mode.is_webview2_enabled()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_wsl_distro_list_handles_utf16le_and_filters_docker_desktop() {
        let text = "\u{feff}docker-desktop\r\nUbuntu-24.04\r\ndocker-desktop-data\r\nDebian\r\n";
        let utf16: Vec<u8> = text.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
        assert_eq!(parse_wsl_distro_list(&utf16), vec!["Ubuntu-24.04", "Debian"]);
    }

    #[test]
    fn resolve_effective_transport_ranks_external_native_wsl_docker() {
        let auto = BloodRuntimeConfig::default();
        assert_eq!(
            resolve_effective_transport(&auto, true, &["Ubuntu".into()], true),
            Some(BloodTransportMode::Native)
        );
        assert_eq!(
            resolve_effective_transport(&auto, true, &["Ubuntu".into()], false),
            Some(BloodTransportMode::Wsl)
        );
        assert_eq!(
            resolve_effective_transport(&auto, true, &[], false),
            Some(BloodTransportMode::Docker)
        );
        assert_eq!(resolve_effective_transport(&auto, false, &[], false), None);

        let mut ext = BloodRuntimeConfig::default();
        ext.external_cdp_url = Some("http://127.0.0.1:9222".to_string());
        assert_eq!(
            resolve_effective_transport(&ext, true, &[], false),
            Some(BloodTransportMode::External)
        );
    }

    #[test]
    fn windows_path_to_wsl_converts_drive_and_slashes() {
        assert_eq!(
            windows_path_to_wsl(Path::new(r"C:\Users\dev\engines\blood-browser-linux-x64")).as_deref(),
            Some("/mnt/c/Users/dev/engines/blood-browser-linux-x64")
        );
        assert_eq!(
            windows_path_to_wsl(Path::new(r"\\?\D:\kite\bin\blood")).as_deref(),
            Some("/mnt/d/kite/bin/blood")
        );
    }

    #[test]
    fn append_query_token_preserves_existing_query_and_avoids_duplication() {
        assert_eq!(
            append_query_token("ws://127.0.0.1:9222/devtools/page/1", "abc"),
            "ws://127.0.0.1:9222/devtools/page/1?token=abc"
        );
        assert_eq!(
            append_query_token("ws://127.0.0.1:9222/devtools/page/1?foo=1", "abc"),
            "ws://127.0.0.1:9222/devtools/page/1?foo=1&token=abc"
        );
        assert_eq!(
            append_query_token("ws://127.0.0.1:9222/devtools/page/1?token=old", "abc"),
            "ws://127.0.0.1:9222/devtools/page/1?token=old"
        );
    }
}
