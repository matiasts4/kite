//! Headless Android AVD launcher with GPU mode negotiation, RAM guardrail, and boot ownership.

use super::sdk::{
    list_adb_devices, list_avd_names, query_running_avd_name, resolve_android_user_home,
    resolve_avd_home, run_adb_text, AndroidSdkPaths,
};
use crate::hidden_exec;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

const BOOT_TIMEOUT: Duration = Duration::from_secs(90);
const POLL_INTERVAL: Duration = Duration::from_millis(1200);
const ADB_REGISTRATION_POLLS: usize = 3;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BootResult {
    pub serial: String,
    pub avd_name: Option<String>,
    pub freshly_booted: bool,
}

/// Reads `hw.gpu.mode` from `<avd_home>/<avd_name>.avd/config.ini` when present.
pub fn read_avd_config_gpu_mode(avd_home: &Path, avd_name: &str) -> Option<String> {
    let config_path = avd_home.join(format!("{avd_name}.avd")).join("config.ini");
    let content = std::fs::read_to_string(config_path).ok()?;
    parse_gpu_mode_from_ini(&content)
}

pub fn parse_gpu_mode_from_ini(content: &str) -> Option<String> {
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with(';') {
            continue;
        }
        if let Some((key, val)) = trimmed.split_once('=') {
            if key.trim().eq_ignore_ascii_case("hw.gpu.mode") {
                let mode = val.trim().to_string();
                if !mode.is_empty() {
                    return Some(mode);
                }
            }
        }
    }
    None
}

/// Computes deterministic headless emulator CLI arguments with GPU negotiation.
pub fn build_headless_emulator_args(
    avd_name: &str,
    configured_gpu_mode: Option<&str>,
    cold_boot: bool,
) -> Vec<String> {
    let mut args = vec![
        "-avd".to_string(),
        avd_name.to_string(),
        "-no-window".to_string(),
        "-no-audio".to_string(),
        "-no-boot-anim".to_string(),
    ];
    if cold_boot {
        args.push("-no-snapshot-load".to_string());
    }
    let gpu = match configured_gpu_mode.map(|s| s.trim().to_ascii_lowercase()) {
        Some(ref mode) if matches!(mode.as_str(), "host" | "angle_indirect" | "swiftshader_indirect" | "auto" | "off") => {
            mode.clone()
        }
        _ => "auto".to_string(),
    };
    args.push("-gpu".to_string());
    args.push(gpu);
    args
}

pub fn is_boot_completed_output(raw: &str) -> bool {
    raw.trim() == "1"
}

/// Ensures `device_or_avd` is online and boot-completed.
/// Reuses an existing online serial or running AVD instance; otherwise boots the AVD headless.
pub async fn ensure_android_device_ready(
    sdk: &AndroidSdkPaths,
    device_or_avd: &str,
    allow_multiple: bool,
    cold_boot: bool,
) -> Result<BootResult, String> {
    let target = device_or_avd.trim();
    if target.is_empty() {
        return Err("Target device serial or AVD name cannot be empty.".to_string());
    }

    let running = list_adb_devices(sdk).await?;
    let online: Vec<_> = running.iter().filter(|d| d.state == "device").collect();

    // 1. Direct match by online serial.
    if online.iter().any(|d| d.serial == target) {
        let avd = if target.starts_with("emulator-") {
            query_running_avd_name(sdk, target).await
        } else {
            None
        };
        return Ok(BootResult {
            serial: target.to_string(),
            avd_name: avd,
            freshly_booted: false,
        });
    }

    // 2. Match by already-running AVD name.
    for dev in &online {
        if dev.is_emulator {
            if let Some(avd) = query_running_avd_name(sdk, &dev.serial).await {
                if avd == target {
                    wait_until_boot_completed(sdk, &dev.serial, Duration::from_secs(45)).await?;
                    return Ok(BootResult {
                        serial: dev.serial.clone(),
                        avd_name: Some(avd),
                        freshly_booted: false,
                    });
                }
            }
        }
    }

    // 3. Single-emulator RAM guardrail before launching a new AVD.
    let existing_emulators: Vec<String> = online
        .iter()
        .filter(|d| d.is_emulator)
        .map(|d| d.serial.clone())
        .collect();
    if !allow_multiple && !existing_emulators.is_empty() {
        return Err(format!(
            "An Android emulator is already running ({}). Shut it down first or enable multiple emulators in Mobile Emulator settings to protect host RAM.",
            existing_emulators.join(", ")
        ));
    }

    // 4. Verify requested target is a known AVD and emulator binary exists.
    let emulator_bin = sdk.emulator.clone().ok_or_else(|| {
        format!(
            "Cannot boot AVD '{target}': Android emulator binary was not found in your Android SDK."
        )
    })?;
    let avds = list_avd_names(sdk).await;
    if !avds.iter().any(|a| a == target) {
        return Err(format!(
            "Unknown Android device or AVD '{target}'. Available AVDs: [{}].",
            avds.join(", ")
        ));
    }

    let known_serials: HashSet<String> = running.iter().map(|d| d.serial.clone()).collect();
    let avd_home = resolve_avd_home();
    let android_user_home = resolve_android_user_home();
    let configured_gpu = avd_home.as_deref().and_then(|home| read_avd_config_gpu_mode(home, target));
    let args = build_headless_emulator_args(target, configured_gpu.as_deref(), cold_boot);
    let mut child = spawn_headless_emulator(
        &emulator_bin,
        &args,
        sdk.sdk_root.as_deref(),
        avd_home.as_deref(),
        android_user_home.as_deref(),
    )?;

    let deadline = Instant::now() + BOOT_TIMEOUT;
    let mut poll_idx = 0usize;
    while Instant::now() < deadline {
        let early_exit = child
            .try_wait()
            .ok()
            .flatten()
            .filter(|status| !status.success());

        if let Ok(devices) = list_adb_devices(sdk).await {
            for dev in devices.iter().filter(|d| d.is_emulator && !known_serials.contains(&d.serial))
            {
                if dev.state == "device" {
                    let avd_match = query_running_avd_name(sdk, &dev.serial).await;
                    if avd_match.as_deref() == Some(target) || avd_match.is_none() {
                        if let Ok((0, stdout, _)) = run_adb_text(
                            sdk,
                            vec![
                                "-s".into(),
                                dev.serial.clone(),
                                "shell".into(),
                                "getprop".into(),
                                "sys.boot_completed".into(),
                            ],
                            Duration::from_secs(5),
                        )
                        .await
                        {
                            if is_boot_completed_output(&stdout) {
                                return Ok(BootResult {
                                    serial: dev.serial.clone(),
                                    avd_name: Some(target.to_string()),
                                    freshly_booted: true,
                                });
                            }
                        }
                    }
                }
            }
            if let Some(status) = early_exit {
                if poll_idx >= ADB_REGISTRATION_POLLS {
                    return Err(format!(
                        "AVD '{target}' exited before completing boot ({status}). Verify virtualization/GPU acceleration or try cold boot."
                    ));
                }
            }
        }
        poll_idx += 1;
        tokio::time::sleep(POLL_INTERVAL).await;
    }

    Err(format!(
        "Timed out waiting for AVD '{target}' to finish booting after {}s.",
        BOOT_TIMEOUT.as_secs()
    ))
}

fn spawn_headless_emulator(
    emulator_bin: &PathBuf,
    args: &[String],
    sdk_root: Option<&Path>,
    avd_home: Option<&Path>,
    android_user_home: Option<&Path>,
) -> Result<std::process::Child, String> {
    let mut cmd = hidden_exec::hidden_command(emulator_bin);
    if let Some(root) = sdk_root {
        cmd.env("ANDROID_HOME", root).env("ANDROID_SDK_ROOT", root);
    }
    if let Some(avds) = avd_home {
        cmd.env("ANDROID_AVD_HOME", avds);
    }
    if let Some(user_home) = android_user_home {
        cmd.env("ANDROID_USER_HOME", user_home);
    }
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    cmd.spawn().map_err(|e| {
        format!(
            "Failed spawning headless Android emulator '{}': {e}",
            emulator_bin.display()
        )
    })
}

async fn wait_until_boot_completed(
    sdk: &AndroidSdkPaths,
    serial: &str,
    timeout: Duration,
) -> Result<(), String> {
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        if let Ok((0, stdout, _)) = run_adb_text(
            sdk,
            vec![
                "-s".into(),
                serial.into(),
                "shell".into(),
                "getprop".into(),
                "sys.boot_completed".into(),
            ],
            Duration::from_secs(5),
        )
        .await
        {
            if is_boot_completed_output(&stdout) {
                return Ok(());
            }
        }
        tokio::time::sleep(Duration::from_millis(800)).await;
    }
    Err(format!("Device '{serial}' did not report sys.boot_completed=1."))
}

/// Gracefully powers off a running Android emulator via `adb -s <serial> emu kill`.
pub async fn shutdown_emulator_serial(sdk: &AndroidSdkPaths, serial: &str) -> Result<(), String> {
    if !serial.starts_with("emulator-") {
        return Err(format!(
            "Cannot power off physical device '{serial}'; only emulators can be shut down."
        ));
    }
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec!["-s".into(), serial.into(), "emu".into(), "kill".into()],
        Duration::from_secs(10),
    )
    .await?;
    if code != 0 && !stderr.to_ascii_lowercase().contains("not found") {
        return Err(format!("Failed shutting down emulator '{serial}': {}", stderr.trim()));
    }
    Ok(())
}

/// Best-effort synchronous emulator kill used during process exit hooks.
pub fn shutdown_emulator_serial_blocking(sdk: &AndroidSdkPaths, serial: &str) {
    if !serial.starts_with("emulator-") {
        return;
    }
    let _ = hidden_exec::run(
        &sdk.adb,
        &["-s", serial, "emu", "kill"],
        Duration::from_secs(5),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gpu_mode_from_avd_config_ini() {
        let ini = "\
AvdId = kite_pixel8
# comment
hw.gpu.enabled = yes
hw.gpu.mode = host
hw.ramSize = 2048
";
        assert_eq!(parse_gpu_mode_from_ini(ini).as_deref(), Some("host"));
        assert_eq!(parse_gpu_mode_from_ini("hw.ramSize = 2048\n"), None);
    }

    #[test]
    fn builds_headless_emulator_args_with_expected_flags() {
        let args = build_headless_emulator_args("kite_pixel8", Some("host"), false);
        assert!(args.contains(&"-avd".to_string()));
        assert!(args.contains(&"kite_pixel8".to_string()));
        assert!(args.contains(&"-no-window".to_string()));
        assert!(args.contains(&"-no-audio".to_string()));
        assert!(args.contains(&"-gpu".to_string()));
        assert!(args.contains(&"host".to_string()));
        assert!(!args.contains(&"-no-snapshot-load".to_string()));

        let cold = build_headless_emulator_args("kite_pixel8", Some("invalid_mode"), true);
        assert!(cold.contains(&"-no-snapshot-load".to_string()));
        assert!(cold.contains(&"auto".to_string()));
    }

    #[test]
    fn detects_boot_completed_output() {
        assert!(is_boot_completed_output("1\r\n"));
        assert!(is_boot_completed_output("1"));
        assert!(!is_boot_completed_output(""));
        assert!(!is_boot_completed_output("0\n"));
    }
}
