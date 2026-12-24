pub mod autostart;
pub mod crash_and_launch;
pub mod tray;

#[cfg(test)]
mod tests;

use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;
use tauri::Emitter;

static ALLOW_EXPLICIT_QUIT: AtomicBool = AtomicBool::new(false);
static POWER_WATCHER_STARTED: AtomicBool = AtomicBool::new(false);

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum CloseBehavior {
    #[default]
    Tray,
    Quit,
    Ask,
}

impl CloseBehavior {
    pub fn parse(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "tray" => Ok(Self::Tray),
            "quit" => Ok(Self::Quit),
            "ask" => Ok(Self::Ask),
            other => Err(format!("Unsupported closeBehavior '{other}'")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppLifecycleSettings {
    #[serde(default)]
    pub close_behavior: CloseBehavior,
    #[serde(default)]
    pub launch_daemon_on_login: bool,
    #[serde(default = "default_true")]
    pub pause_on_battery: bool,
    #[serde(default = "default_true")]
    pub throttle_when_hidden: bool,
}

impl Default for AppLifecycleSettings {
    fn default() -> Self {
        Self { close_behavior: CloseBehavior::Tray, launch_daemon_on_login: false, pause_on_battery: true, throttle_when_hidden: true }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PowerState {
    Plugged,
    Battery,
    Saving,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuitSummary {
    pub continues_in_daemon_count: usize,
    pub stops_locally_count: usize,
    pub continues_in_daemon_labels: Vec<String>,
    pub stops_locally_labels: Vec<String>,
    pub should_confirm: bool,
}

pub fn settings_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("app-lifecycle.json")
}

pub fn load_settings_from(path: &Path) -> AppLifecycleSettings {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<AppLifecycleSettings>(&raw).ok())
        .unwrap_or_default()
}

pub fn save_settings_to(path: &Path, settings: &AppLifecycleSettings) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating lifecycle settings directory: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings).map_err(|e| format!("Failed serializing lifecycle settings: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json).map_err(|e| format!("Failed writing temporary lifecycle settings: {e}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(path);
        fs::rename(&tmp, path).map_err(|e| format!("Failed committing lifecycle settings ({err}): {e}"))?;
    }
    Ok(())
}

pub fn get_settings() -> AppLifecycleSettings {
    load_settings_from(&settings_path())
}

pub fn allow_explicit_quit() {
    ALLOW_EXPLICIT_QUIT.store(true, Ordering::SeqCst);
}

pub fn is_explicit_quit_allowed() -> bool {
    ALLOW_EXPLICIT_QUIT.load(Ordering::SeqCst)
}

#[cfg(windows)]
pub fn detect_power_state() -> PowerState {
    #[repr(C)]
    struct SystemPowerStatus {
        ac_line_status: u8,
        battery_flag: u8,
        battery_life_percent: u8,
        system_status_flag: u8,
        battery_life_time: u32,
        battery_full_life_time: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemPowerStatus(lp_system_power_status: *mut SystemPowerStatus) -> i32;
    }

    let mut status = SystemPowerStatus {
        ac_line_status: 255,
        battery_flag: 255,
        battery_life_percent: 255,
        system_status_flag: 0,
        battery_life_time: u32::MAX,
        battery_full_life_time: u32::MAX,
    };
    if unsafe { GetSystemPowerStatus(&mut status as *mut SystemPowerStatus) } == 0 {
        return PowerState::Plugged;
    }
    if (status.system_status_flag & 0x01) != 0 {
        PowerState::Saving
    } else if status.ac_line_status == 0 {
        PowerState::Battery
    } else {
        PowerState::Plugged
    }
}

#[cfg(target_os = "linux")]
pub fn detect_power_state() -> PowerState {
    if let Ok(profile) = fs::read_to_string("/sys/firmware/acpi/platform_profile") {
        if profile.trim().eq_ignore_ascii_case("low-power") {
            return PowerState::Saving;
        }
    }
    if let Ok(entries) = fs::read_dir("/sys/class/power_supply") {
        let mut saw_offline = false;
        for entry in entries.flatten() {
            let online_path = entry.path().join("online");
            if let Ok(raw) = fs::read_to_string(online_path) {
                match raw.trim() {
                    "1" => return PowerState::Plugged,
                    "0" => saw_offline = true,
                    _ => {}
                }
            }
        }
        if saw_offline {
            return PowerState::Battery;
        }
    }
    PowerState::Plugged
}

#[cfg(not(any(windows, target_os = "linux")))]
pub fn detect_power_state() -> PowerState {
    PowerState::Plugged
}

fn plural_label(count: usize, singular: &str, plural: &str) -> String {
    let noun = if count == 1 { singular } else { plural };
    format!("{count} {noun}")
}

pub fn build_quit_summary(
    daemon_terminals: usize,
    remote_gateway_running: bool,
    active_local_turns: usize,
    active_managed_services: usize,
) -> QuitSummary {
    let mut continues_in_daemon_labels = Vec::new();
    if daemon_terminals > 0 {
        continues_in_daemon_labels.push(plural_label(
            daemon_terminals,
            "daemon terminal",
            "daemon terminals",
        ));
    }
    if remote_gateway_running {
        continues_in_daemon_labels.push("Remote control gateway".to_string());
    }

    let mut stops_locally_labels = Vec::new();
    if active_local_turns > 0 {
        stops_locally_labels.push(plural_label(
            active_local_turns,
            "active agent turn",
            "active agent turns",
        ));
    }
    if active_managed_services > 0 {
        stops_locally_labels.push(plural_label(
            active_managed_services,
            "managed service",
            "managed services",
        ));
    }

    let continues_in_daemon_count = daemon_terminals + usize::from(remote_gateway_running);
    let stops_locally_count = active_local_turns + active_managed_services;

    QuitSummary {
        continues_in_daemon_count,
        stops_locally_count,
        continues_in_daemon_labels,
        stops_locally_labels,
        should_confirm: stops_locally_count > 0,
    }
}

pub fn collect_quit_summary() -> QuitSummary {
    let daemon_terminals = crate::core_daemon::get_client_active_session_summaries().len();
    let remote_gateway_running = crate::remote::sync_controls::is_remote_control_enabled();
    let active_local_turns = crate::chat::live_turns()
        .lock()
        .map(|live| live.runs.values().filter(|run| !run.finished).count())
        .unwrap_or(0);
    // Managed services count is workspace-scoped in services_hub_ipc; pass 0 here without cross-module edits.
    let active_managed_services = 0;

    build_quit_summary(
        daemon_terminals,
        remote_gateway_running,
        active_local_turns,
        active_managed_services,
    )
}

pub fn init_app_lifecycle_on_setup(app: &tauri::AppHandle) {
    crash_and_launch::init_running_sentinel();
    if let Err(err) = tray::init_system_tray(app) {
        crate::logger::log_trace(&format!("System tray init skipped/failed: {err}"));
    }
    start_power_state_watcher(app.clone());
    crate::context_monitor::v1::spawn_startup_daemon_bootstrap();
    crate::workspace_backend::spawn_startup_kitespace_maintenance();
}

pub fn start_power_state_watcher(app: tauri::AppHandle) {
    if POWER_WATCHER_STARTED
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-power-watcher".to_string())
        .spawn(move || {
            let mut last_state = detect_power_state();
            loop {
                std::thread::sleep(Duration::from_secs(20));
                let next_state = detect_power_state();
                if next_state != last_state {
                    last_state = next_state;
                    let _ = app.emit("kite:window-state", serde_json::json!({ "powerState": next_state }));
                }
            }
        });
}

#[tauri::command]
pub fn app_lifecycle_get_settings() -> AppLifecycleSettings { get_settings() }

#[tauri::command]
pub fn app_lifecycle_update_settings(
    close_behavior: Option<String>,
    launch_daemon_on_login: Option<bool>,
    pause_on_battery: Option<bool>,
    throttle_when_hidden: Option<bool>,
) -> Result<AppLifecycleSettings, String> {
    let mut current = get_settings();
    let prev_autostart = current.launch_daemon_on_login;
    if let Some(raw_close) = close_behavior {
        current.close_behavior = CloseBehavior::parse(&raw_close)?;
    }
    if let Some(val) = launch_daemon_on_login { current.launch_daemon_on_login = val; }
    if let Some(val) = pause_on_battery { current.pause_on_battery = val; }
    if let Some(val) = throttle_when_hidden { current.throttle_when_hidden = val; }
    if current.launch_daemon_on_login != prev_autostart {
        autostart::set_daemon_autostart(current.launch_daemon_on_login)?;
    }
    save_settings_to(&settings_path(), &current)?;
    Ok(current)
}

#[tauri::command]
pub fn app_lifecycle_quit_summary() -> QuitSummary { collect_quit_summary() }

#[tauri::command]
pub fn app_lifecycle_hide_to_tray(window: tauri::WebviewWindow) {
    let _ = window.hide();
    let _ = window.emit(
        "kite:window-state",
        serde_json::json!({ "hidden": true, "minimized": false, "focused": false, "powerState": detect_power_state() }),
    );
}

#[tauri::command]
pub fn app_lifecycle_request_quit(app: tauri::AppHandle, force: Option<bool>) -> QuitSummary {
    let summary = collect_quit_summary();
    if force == Some(true) || !summary.should_confirm {
        allow_explicit_quit();
        crash_and_launch::clear_running_sentinel();
        app.exit(0);
    } else {
        let _ = app.emit("kite:quit-guard-requested", &summary);
    }
    summary
}

#[tauri::command]
pub fn app_lifecycle_power_state() -> serde_json::Value {
    serde_json::json!({ "powerState": detect_power_state() })
}

#[tauri::command]
pub fn app_lifecycle_crash_report_get() -> Option<crash_and_launch::CrashRecoveryReport> {
    crash_and_launch::get_crash_recovery_report()
}

#[tauri::command]
pub fn app_lifecycle_crash_report_dismiss() -> serde_json::Value {
    crash_and_launch::dismiss_crash_recovery_report();
    serde_json::json!({ "dismissed": true })
}

#[tauri::command]
pub fn app_lifecycle_consume_launch_intent() -> Option<crash_and_launch::LaunchIntent> {
    crash_and_launch::consume_pending_launch_intent()
}
