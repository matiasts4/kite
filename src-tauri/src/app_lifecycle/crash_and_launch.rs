use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

const MAX_CRASH_LOG_TAIL_BYTES: usize = 8 * 1024;

static CRASH_REPORT: Mutex<Option<CrashRecoveryReport>> = Mutex::new(None);
static PENDING_LAUNCH_INTENT: Mutex<Option<LaunchIntent>> = Mutex::new(None);

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RunningSentinel {
    pub started_at_ms: i64,
    pub version: String,
    pub pid: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashRecoveryReport {
    pub detected_at_ms: i64,
    pub previous_pid: u32,
    pub previous_version: String,
    pub previous_started_at_ms: i64,
    pub crash_log_tail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchIntent {
    pub workspace_path: Option<String>,
    pub thread_id: Option<String>,
    pub deep_link_url: Option<String>,
    pub received_at_ms: i64,
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn running_sentinel_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("running.json")
}

pub fn redact_home_paths(input: &str) -> String {
    let mut out = input.to_string();
    for key in ["USERPROFILE", "HOME"] {
        if let Ok(val) = std::env::var(key) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                out = out.replace(trimmed, "~");
                let normalized = trimmed.replace('\\', "/");
                if normalized != trimmed {
                    out = out.replace(&normalized, "~");
                }
            }
        }
    }
    out
}

fn read_crash_log_tail(path: &Path) -> String {
    let Ok(bytes) = fs::read(path) else {
        return String::new();
    };
    let start = bytes.len().saturating_sub(MAX_CRASH_LOG_TAIL_BYTES);
    let lossy = String::from_utf8_lossy(&bytes[start..]);
    redact_home_paths(lossy.trim())
}

pub fn init_running_sentinel_in(
    sentinel_path: &Path,
    crash_log_path: &Path,
    now_ms: i64,
    current_pid: u32,
    current_version: &str,
) -> Option<CrashRecoveryReport> {
    let previous_report = fs::read_to_string(sentinel_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<RunningSentinel>(&raw).ok())
        .map(|prev| CrashRecoveryReport {
            detected_at_ms: now_ms,
            previous_pid: prev.pid,
            previous_version: prev.version,
            previous_started_at_ms: prev.started_at_ms,
            crash_log_tail: read_crash_log_tail(crash_log_path),
        });

    if let Some(parent) = sentinel_path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let sentinel = RunningSentinel {
        started_at_ms: now_ms,
        version: current_version.to_string(),
        pid: current_pid,
    };
    if let Ok(json) = serde_json::to_string_pretty(&sentinel) {
        let tmp = sentinel_path.with_extension("json.tmp");
        if fs::write(&tmp, json).is_ok() && fs::rename(&tmp, sentinel_path).is_err() {
            let _ = fs::remove_file(sentinel_path);
            let _ = fs::rename(&tmp, sentinel_path);
        }
    }

    previous_report
}

pub fn init_running_sentinel() {
    let report = init_running_sentinel_in(
        &running_sentinel_path(),
        &crate::logger::crash_log_path(),
        now_unix_ms(),
        std::process::id(),
        env!("CARGO_PKG_VERSION"),
    );
    if let Ok(mut guard) = CRASH_REPORT.lock() {
        *guard = report;
    }
}

pub fn clear_running_sentinel_in(path: &Path) {
    if path.exists() {
        let _ = fs::remove_file(path);
    }
}

pub fn clear_running_sentinel() {
    clear_running_sentinel_in(&running_sentinel_path());
}

pub fn get_crash_recovery_report() -> Option<CrashRecoveryReport> {
    CRASH_REPORT.lock().ok().and_then(|guard| guard.clone())
}

pub fn dismiss_crash_recovery_report() {
    if let Ok(mut guard) = CRASH_REPORT.lock() {
        *guard = None;
    }
}

pub fn parse_single_instance_intent(
    args: &[String],
    cwd: &str,
    now_ms: i64,
) -> Option<LaunchIntent> {
    let mut workspace_path: Option<String> = None;
    let mut thread_id: Option<String> = None;
    let mut deep_link_url: Option<String> = None;

    let mut idx = 1usize;
    while idx < args.len() {
        let arg = args[idx].trim();
        if arg.is_empty() {
            idx += 1;
            continue;
        }
        if let Some(rest) = arg.strip_prefix("--thread=") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                thread_id = Some(trimmed.to_string());
            }
            idx += 1;
            continue;
        }
        if arg == "--thread" {
            if let Some(next) = args.get(idx + 1) {
                let trimmed = next.trim();
                if !trimmed.is_empty() {
                    thread_id = Some(trimmed.to_string());
                }
                idx += 2;
                continue;
            }
            idx += 1;
            continue;
        }
        if arg.starts_with("kite://") {
            deep_link_url = Some(arg.to_string());
            idx += 1;
            continue;
        }
        if arg.starts_with('-') {
            idx += 1;
            continue;
        }
        if workspace_path.is_none() {
            let candidate = Path::new(arg);
            let resolved = if candidate.is_absolute() {
                candidate.to_path_buf()
            } else if !cwd.trim().is_empty() {
                Path::new(cwd).join(candidate)
            } else {
                candidate.to_path_buf()
            };
            if resolved.is_dir() {
                let final_path = fs::canonicalize(&resolved).unwrap_or(resolved);
                workspace_path = Some(final_path.to_string_lossy().into_owned());
            }
        }
        idx += 1;
    }

    if workspace_path.is_none() && thread_id.is_none() && deep_link_url.is_none() {
        return None;
    }

    Some(LaunchIntent {
        workspace_path,
        thread_id,
        deep_link_url,
        received_at_ms: now_ms,
    })
}

pub fn record_and_emit_launch_intent(app: &tauri::AppHandle, args: &[String], cwd: &str) {
    let Some(intent) = parse_single_instance_intent(args, cwd, now_unix_ms()) else {
        return;
    };
    if let Ok(mut guard) = PENDING_LAUNCH_INTENT.lock() {
        *guard = Some(intent.clone());
    }
    let _ = app.emit("kite:launch-intent", &intent);
}

pub fn consume_pending_launch_intent() -> Option<LaunchIntent> {
    PENDING_LAUNCH_INTENT
        .lock()
        .ok()
        .and_then(|mut guard| guard.take())
}
