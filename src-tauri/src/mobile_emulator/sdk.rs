//! Cross-platform Android SDK discovery, ADB device inventory, and hidden subprocess execution.

use super::types::{
    MobileAvailability, MobileDeviceInfo, MobileDeviceKind, MobileDeviceState, MobilePlatformKind,
};
use crate::hidden_exec;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AndroidSdkPaths {
    pub sdk_root: Option<PathBuf>,
    pub adb: PathBuf,
    pub emulator: Option<PathBuf>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedAdbDevice {
    pub serial: String,
    pub state: String,
    pub model: Option<String>,
    pub product: Option<String>,
    pub device: Option<String>,
    pub is_emulator: bool,
}

fn adb_binary_name() -> &'static str {
    if cfg!(windows) {
        "adb.exe"
    } else {
        "adb"
    }
}

fn emulator_binary_name() -> &'static str {
    if cfg!(windows) {
        "emulator.exe"
    } else {
        "emulator"
    }
}

/// Candidate Android SDK roots in standard precedence order.
pub fn candidate_sdk_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    for env_key in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Ok(val) = std::env::var(env_key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                roots.push(PathBuf::from(trimmed));
            }
        }
    }
    if cfg!(windows) {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            roots.push(PathBuf::from(local).join("Android").join("Sdk"));
        }
        if let (Ok(drive), Ok(path)) = (std::env::var("HOMEDRIVE"), std::env::var("HOMEPATH")) {
            let real_home = PathBuf::from(format!("{drive}{path}"));
            roots.push(real_home.join("AppData").join("Local").join("Android").join("Sdk"));
        }
        if let Ok(user) = std::env::var("USERNAME") {
            roots.push(
                PathBuf::from("C:\\Users")
                    .join(user)
                    .join("AppData")
                    .join("Local")
                    .join("Android")
                    .join("Sdk"),
            );
        }
    } else if let Ok(home) = std::env::var("HOME") {
        let home_path = PathBuf::from(home);
        if cfg!(target_os = "macos") {
            roots.push(home_path.join("Library").join("Android").join("sdk"));
        }
        roots.push(home_path.join("Android").join("Sdk"));
    }
    roots
}

fn find_on_path(binary_name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(binary_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

/// Discovers Android SDK `adb` and optional `emulator` binaries without spawning shells.
pub fn discover_android_sdk() -> Option<AndroidSdkPaths> {
    let adb_name = adb_binary_name();
    let emu_name = emulator_binary_name();

    for root in candidate_sdk_roots() {
        let adb = root.join("platform-tools").join(adb_name);
        if adb.is_file() {
            let emu_candidate = root.join("emulator").join(emu_name);
            let emulator = if emu_candidate.is_file() {
                Some(emu_candidate)
            } else {
                find_on_path(emu_name)
            };
            return Some(AndroidSdkPaths {
                sdk_root: Some(root),
                adb,
                emulator,
            });
        }
    }

    // Fallback: standalone `adb` on PATH (sufficient for USB physical devices).
    let adb = find_on_path(adb_name)?;
    let emulator = find_on_path(emu_name);
    let sdk_root = adb
        .parent()
        .and_then(Path::parent)
        .filter(|p| p.join("platform-tools").is_dir())
        .map(Path::to_path_buf);

    Some(AndroidSdkPaths {
        sdk_root,
        adb,
        emulator,
    })
}

pub fn check_availability(scrcpy_cached: bool) -> MobileAvailability {
    match discover_android_sdk() {
        Some(sdk) => MobileAvailability {
            android_sdk_found: sdk.sdk_root.is_some(),
            adb_found: true,
            emulator_found: sdk.emulator.is_some(),
            scrcpy_cached,
            sdk_root: sdk.sdk_root.map(|p| p.to_string_lossy().to_string()),
            adb_path: Some(sdk.adb.to_string_lossy().to_string()),
            emulator_path: sdk.emulator.as_ref().map(|p| p.to_string_lossy().to_string()),
            message: if sdk.emulator.is_none() {
                Some(
                    "Android emulator binary not found; connected USB devices are still supported."
                        .to_string(),
                )
            } else {
                None
            },
            ios_supported: false,
        },
        None => MobileAvailability {
            android_sdk_found: false,
            adb_found: false,
            emulator_found: false,
            scrcpy_cached,
            sdk_root: None,
            adb_path: None,
            emulator_path: None,
            message: Some(
                "Android SDK not found. Install Android Studio or platform-tools and set ANDROID_HOME."
                    .to_string(),
            ),
            ios_supported: false,
        },
    }
}

pub fn adb_server_port() -> u16 {
    std::env::var("ANDROID_ADB_SERVER_PORT")
        .ok()
        .and_then(|v| v.trim().parse::<u16>().ok())
        .filter(|&p| p > 0)
        .unwrap_or(5037)
}

fn is_adb_server_listening(port: u16) -> bool {
    let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), port);
    TcpStream::connect_timeout(&addr, Duration::from_millis(120)).is_ok()
}

fn adb_start_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

/// Ensures the background `adb` server daemon is alive outside any kill-on-close Job Object.
/// Without this, `hidden_exec::run` terminates the auto-spawned `adb fork-server` on command exit.
pub async fn ensure_adb_server_running(sdk: &AndroidSdkPaths) -> Result<(), String> {
    let port = adb_server_port();
    if is_adb_server_listening(port) {
        return Ok(());
    }

    let _guard = adb_start_lock().lock().await;
    if is_adb_server_listening(port) {
        return Ok(());
    }

    let adb_bin = sdk.adb.clone();
    let sdk_root = sdk.sdk_root.clone();
    let user_home = resolve_android_user_home();
    tokio::task::spawn_blocking(move || {
        let mut cmd = hidden_exec::hidden_command(&adb_bin);
        if let Some(ref root) = sdk_root {
            cmd.env("ANDROID_HOME", root).env("ANDROID_SDK_ROOT", root);
        }
        if let Some(ref home) = user_home {
            cmd.env("ANDROID_USER_HOME", home);
        }
        cmd.arg("start-server")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let mut child = cmd.spawn().map_err(|e| {
            format!("Failed starting adb server '{}': {e}", adb_bin.display())
        })?;
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if is_adb_server_listening(port) {
                let _ = child.try_wait();
                return Ok(());
            }
            if let Ok(Some(_)) = child.try_wait() {
                if is_adb_server_listening(port) {
                    return Ok(());
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let _ = child.kill();
        if is_adb_server_listening(port) {
            Ok(())
        } else {
            Err(format!("Timed out waiting for adb server on 127.0.0.1:{port}."))
        }
    })
    .await
    .map_err(|e| format!("adb start-server task panicked: {e}"))?
}

/// Runs a binary hidden (no Windows console window) with bounded timeout.
pub async fn run_tool(
    bin: PathBuf,
    args: Vec<String>,
    timeout: Duration,
) -> Result<(i32, Vec<u8>, Vec<u8>), String> {
    tokio::task::spawn_blocking(move || {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = hidden_exec::run(&bin, &refs, timeout)
            .map_err(|e| format!("Failed executing '{}': {e}", bin.display()))?;
        if out.timed_out {
            return Err(format!(
                "Command '{} {}' timed out after {}s.",
                bin.display(),
                args.join(" "),
                timeout.as_secs()
            ));
        }
        Ok((out.code.unwrap_or(-1), out.stdout, out.stderr))
    })
    .await
    .map_err(|e| format!("Subprocess task panicked: {e}"))?
}

pub async fn run_adb_text(
    sdk: &AndroidSdkPaths,
    args: Vec<String>,
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    ensure_adb_server_running(sdk).await?;
    let (code, stdout, stderr) = run_tool(sdk.adb.clone(), args, timeout).await?;
    Ok((
        code,
        String::from_utf8_lossy(&stdout).into_owned(),
        String::from_utf8_lossy(&stderr).into_owned(),
    ))
}

/// Parses `adb devices -l` lines into structured device rows.
pub fn parse_adb_devices_long(raw: &str) -> Vec<ParsedAdbDevice> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("List of devices")
            || trimmed.starts_with('*')
        {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(serial) = parts.next() else {
            continue;
        };
        let Some(state) = parts.next() else {
            continue;
        };
        let mut model = None;
        let mut product = None;
        let mut device = None;
        for token in parts {
            if let Some((k, v)) = token.split_once(':') {
                match k {
                    "model" => model = Some(v.replace('_', " ")),
                    "product" => product = Some(v.to_string()),
                    "device" => device = Some(v.to_string()),
                    _ => {}
                }
            }
        }
        out.push(ParsedAdbDevice {
            serial: serial.to_string(),
            state: state.to_string(),
            model,
            product,
            device,
            is_emulator: serial.starts_with("emulator-"),
        });
    }
    out
}

/// Parses `emulator -list-avds` output into sorted, deduplicated AVD names.
pub fn parse_avd_names(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut names = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("INFO")
            || trimmed.starts_with("WARNING")
            || trimmed.starts_with("ERROR")
            || trimmed.contains('|')
        {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            names.push(trimmed.to_string());
        }
    }
    names
}

/// Locates the Android user config directory (`.android` containing `adbkey` and `avd/`).
pub fn resolve_android_user_home() -> Option<PathBuf> {
    if let Ok(v) = std::env::var("ANDROID_USER_HOME") {
        let p = PathBuf::from(v.trim());
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Some(avd_home) = resolve_avd_home() {
        if let Some(parent) = avd_home.parent() {
            if parent.is_dir() {
                return Some(parent.to_path_buf());
            }
        }
    }
    for candidate in [
        std::env::var_os("USERPROFILE").map(PathBuf::from),
        std::env::var("HOMEDRIVE")
            .ok()
            .zip(std::env::var("HOMEPATH").ok())
            .map(|(d, p)| PathBuf::from(format!("{d}{p}"))),
        std::env::var("USERNAME")
            .ok()
            .map(|u| PathBuf::from("C:\\Users").join(u)),
        std::env::var_os("HOME").map(PathBuf::from),
    ]
    .into_iter()
    .flatten()
    {
        let p = candidate.join(".android");
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

/// Locates the Android AVD home directory (`ANDROID_AVD_HOME`, `ANDROID_USER_HOME/avd`, or `~/.android/avd`).
pub fn resolve_avd_home() -> Option<PathBuf> {
    if let Ok(v) = std::env::var("ANDROID_AVD_HOME") {
        let p = PathBuf::from(v.trim());
        if p.is_dir() {
            return Some(p);
        }
    }
    if let Ok(v) = std::env::var("ANDROID_USER_HOME") {
        let p = PathBuf::from(v.trim()).join("avd");
        if p.is_dir() {
            return Some(p);
        }
    }
    for candidate in [
        std::env::var_os("USERPROFILE").map(PathBuf::from),
        std::env::var("HOMEDRIVE")
            .ok()
            .zip(std::env::var("HOMEPATH").ok())
            .map(|(d, p)| PathBuf::from(format!("{d}{p}"))),
        std::env::var("USERNAME")
            .ok()
            .map(|u| PathBuf::from("C:\\Users").join(u)),
        std::env::var_os("HOME").map(PathBuf::from),
    ]
    .into_iter()
    .flatten()
    {
        let p = candidate.join(".android").join("avd");
        if p.is_dir() {
            return Some(p);
        }
    }
    None
}

/// Fallback AVD discovery by scanning `<avd_home>/*.ini` files when `emulator -list-avds` is unavailable.
pub fn list_avd_names_from_disk() -> Vec<String> {
    let Some(avd_home) = resolve_avd_home() else {
        return Vec::new();
    };
    let Ok(entries) = std::fs::read_dir(avd_home) else {
        return Vec::new();
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) == Some("ini") {
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if !stem.trim().is_empty() {
                    names.push(stem.to_string());
                }
            }
        }
    }
    names.sort();
    names
}

pub async fn list_avd_names(sdk: &AndroidSdkPaths) -> Vec<String> {
    if let Some(emu) = sdk.emulator.clone() {
        if let Ok((0, stdout, _)) =
            run_tool(emu, vec!["-list-avds".into()], Duration::from_secs(6)).await
        {
            let parsed = parse_avd_names(&String::from_utf8_lossy(&stdout));
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }
    list_avd_names_from_disk()
}

pub async fn list_adb_devices(sdk: &AndroidSdkPaths) -> Result<Vec<ParsedAdbDevice>, String> {
    let (code, stdout, stderr) = run_adb_text(
        sdk,
        vec!["devices".into(), "-l".into()],
        Duration::from_secs(10),
    )
    .await?;
    if code != 0 {
        return Err(format!("adb devices failed: {}", stderr.trim()));
    }
    Ok(parse_adb_devices_long(&stdout))
}

/// Queries the AVD name for a running emulator serial via `adb -s <serial> emu avd name`.
pub async fn query_running_avd_name(sdk: &AndroidSdkPaths, serial: &str) -> Option<String> {
    if !serial.starts_with("emulator-") {
        return None;
    }
    let (code, stdout, _) = run_adb_text(
        sdk,
        vec!["-s".into(), serial.into(), "emu".into(), "avd".into(), "name".into()],
        Duration::from_secs(4),
    )
    .await
    .ok()?;
    if code != 0 {
        return None;
    }
    stdout
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty() && !line.eq_ignore_ascii_case("OK"))
        .map(str::to_string)
}

async fn query_device_props(sdk: &AndroidSdkPaths, serial: &str) -> (Option<u32>, Option<String>) {
    let (code, stdout, _) = match run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "getprop ro.build.version.sdk; echo ---; getprop ro.build.version.release".into(),
        ],
        Duration::from_secs(4),
    )
    .await
    {
        Ok(res) => res,
        Err(_) => return (None, None),
    };
    if code != 0 {
        return (None, None);
    }
    let mut parts = stdout.split("---");
    let api = parts
        .next()
        .and_then(|s| s.trim().parse::<u32>().ok());
    let release = parts
        .next()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    (api, release)
}

/// Lists all online physical/emulator ADB devices merged with shutdown AVDs.
pub async fn list_mobile_devices(
    sdk: &AndroidSdkPaths,
    owned_avds: &HashSet<String>,
) -> Result<Vec<MobileDeviceInfo>, String> {
    let (adb_res, avd_names) = tokio::join!(list_adb_devices(sdk), list_avd_names(sdk));
    let adb_devices = adb_res?;

    let mut running_avds: HashMap<String, String> = HashMap::new();
    let mut devices = Vec::new();

    for dev in adb_devices {
        let state = match dev.state.as_str() {
            "device" => MobileDeviceState::Online,
            "offline" => MobileDeviceState::Offline,
            "unauthorized" => MobileDeviceState::Unauthorized,
            _ => MobileDeviceState::Offline,
        };
        let is_online = state == MobileDeviceState::Online;
        let avd_name = if dev.is_emulator && is_online {
            query_running_avd_name(sdk, &dev.serial).await
        } else {
            None
        };
        let (api_level, android_version) = if is_online {
            query_device_props(sdk, &dev.serial).await
        } else {
            (None, None)
        };
        if let Some(ref avd) = avd_name {
            running_avds.insert(avd.clone(), dev.serial.clone());
        }
        let owned = avd_name
            .as_ref()
            .is_some_and(|name| owned_avds.contains(name))
            || owned_avds.contains(&dev.serial);
        let display_name = avd_name
            .clone()
            .or_else(|| dev.model.clone())
            .unwrap_or_else(|| dev.serial.clone());

        devices.push(MobileDeviceInfo {
            id: dev.serial.clone(),
            name: display_name,
            platform: MobilePlatformKind::Android,
            kind: if dev.is_emulator {
                MobileDeviceKind::Emulator
            } else {
                MobileDeviceKind::Physical
            },
            state,
            is_available: is_online,
            serial: Some(dev.serial),
            avd_name,
            model: dev.model,
            api_level,
            android_version,
            owned_by_kite: owned,
        });
    }

    for avd in avd_names {
        if running_avds.contains_key(&avd) {
            continue;
        }
        let can_boot = sdk.emulator.is_some();
        devices.push(MobileDeviceInfo {
            id: avd.clone(),
            name: avd.clone(),
            platform: MobilePlatformKind::Android,
            kind: MobileDeviceKind::Avd,
            state: MobileDeviceState::Shutdown,
            is_available: can_boot,
            serial: None,
            avd_name: Some(avd),
            model: None,
            api_level: None,
            android_version: None,
            owned_by_kite: false,
        });
    }

    Ok(devices)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_adb_devices_long_with_physical_and_emulator_rows() {
        let raw = "\
* daemon not running; starting now at tcp:5037
* daemon started successfully
List of devices attached
emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
R5CT12345AB            device usb:1-1 product:dm1qxxx model:SM_S911B device:dm1q transport_id:2
emulator-5556          offline
BAD_AUTH_123           unauthorized
";
        let devices = parse_adb_devices_long(raw);
        assert_eq!(devices.len(), 4);
        assert_eq!(devices[0].serial, "emulator-5554");
        assert!(devices[0].is_emulator);
        assert_eq!(devices[0].model.as_deref(), Some("sdk gphone64 x86 64"));
        assert_eq!(devices[1].serial, "R5CT12345AB");
        assert!(!devices[1].is_emulator);
        assert_eq!(devices[1].model.as_deref(), Some("SM S911B"));
        assert_eq!(devices[2].state, "offline");
        assert_eq!(devices[3].state, "unauthorized");
    }

    #[test]
    fn parses_avd_names_ignoring_emulator_diagnostic_lines() {
        let raw = "\
INFO    | Storing crashdata in: C:\\tmp
WARNING | Ignoring invalid entry
kite_pixel8
Pixel_9_API_35
kite_pixel8

";
        assert_eq!(parse_avd_names(raw), vec!["kite_pixel8", "Pixel_9_API_35"]);
    }
}
