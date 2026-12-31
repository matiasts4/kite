//! Daemon lifecycle, single-instance locking, and detached auto-start helpers.

use std::ffi::OsStr;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(not(windows))]
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use crate::daemon::client;
use crate::daemon::protocol::{DaemonStatusSnapshot, DAEMON_PROTOCOL_VERSION};
use crate::daemon::transport::DaemonEndpoint;
use crate::error::{CtxError, Result};

/// Set to `1` or `true` to disable daemon routing and force in-process execution.
pub const ENV_NO_DAEMON: &str = "KITE_CTX_NO_DAEMON";

/// Optional override for the daemon IPC endpoint path.
pub const ENV_DAEMON_ENDPOINT: &str = "KITE_CTX_DAEMON_ENDPOINT";

const STALE_LOCK_SECS: u64 = 30;
const BG_AUTO_START_COOLDOWN_SECS: u64 = 30;

static LAST_BG_START_ATTEMPT_SECS: AtomicU64 = AtomicU64::new(0);
static BG_START_IN_FLIGHT: AtomicBool = AtomicBool::new(false);

/// Returns `true` when `KITE_CTX_NO_DAEMON` opts out of resident daemon usage.
pub fn is_daemon_disabled() -> bool {
    let Ok(val) = std::env::var(ENV_NO_DAEMON) else {
        return false;
    };
    matches!(
        val.trim().to_ascii_lowercase().as_str(),
        "1" | "true" | "yes" | "on"
    )
}

/// Resolve the active daemon endpoint from `KITE_CTX_DAEMON_ENDPOINT` or platform default.
pub fn resolve_endpoint() -> String {
    if let Ok(raw) = std::env::var(ENV_DAEMON_ENDPOINT) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    DaemonEndpoint::default_endpoint()
}

/// Base directory for daemon lock and PID files (`~/.kite/ctx`).
pub fn default_ctx_dir() -> PathBuf {
    crate::hooks::resolve_home_dir().join(".kite").join("ctx")
}

/// Default single-instance startup lock path.
pub fn default_lock_path() -> PathBuf {
    default_ctx_dir().join("ctxd.lock")
}

/// Default daemon PID file path.
pub fn default_pid_path() -> PathBuf {
    default_ctx_dir().join("ctxd.pid")
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
        };
        const STILL_ACTIVE: u32 = 259;
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return false;
        }
        let mut code: u32 = 0;
        let ok = GetExitCodeProcess(handle, &mut code);
        CloseHandle(handle);
        ok != 0 && code == STILL_ACTIVE
    }
    #[cfg(unix)]
    {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    }
}

fn read_stale_lock_snapshot(path: &Path) -> Option<String> {
    let contents = fs::read_to_string(path).ok()?;
    let mut parts = contents.trim().split(':');
    let pid = parts.next().and_then(|s| s.parse::<u32>().ok());
    let ts = parts.next().and_then(|s| s.parse::<u64>().ok()).unwrap_or(0);
    let age = now_unix_secs().saturating_sub(ts);
    let dead_owner = pid.is_some_and(|p| !is_pid_alive(p));
    if dead_owner || age > STALE_LOCK_SECS {
        Some(contents)
    } else {
        None
    }
}

/// Atomic single-instance lock file guard preventing concurrent duplicate daemon spawns.
pub struct DaemonLockGuard {
    path: PathBuf,
}

impl DaemonLockGuard {
    pub fn try_acquire(path: impl Into<PathBuf>) -> Result<Option<Self>> {
        let path = path.into();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() && !parent.exists() {
                fs::create_dir_all(parent)?;
            }
        }

        for attempt in 0..2 {
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => {
                    let payload = format!("{}:{}\n", std::process::id(), now_unix_secs());
                    let _ = file.write_all(payload.as_bytes());
                    return Ok(Some(Self { path }));
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    if attempt == 0 {
                        if let Some(expected) = read_stale_lock_snapshot(&path) {
                            // Re-check exact lock contents immediately before unlinking to narrow TOCTOU.
                            if fs::read_to_string(&path).ok().as_deref() == Some(expected.as_str()) {
                                let _ = fs::remove_file(&path);
                                continue;
                            }
                        }
                    }
                    return Ok(None);
                }
                Err(err) => return Err(CtxError::Io(err)),
            }
        }
        Ok(None)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for DaemonLockGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
    }
}

fn default_companion_install_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    #[cfg(windows)]
    {
        if let Some(appdata) = std::env::var_os("APPDATA").filter(|v| !v.is_empty()) {
            let base = PathBuf::from(appdata).join("Kite Code");
            dirs.push(base.join("bin"));
            dirs.push(base);
        }
        if let Some(local) = std::env::var_os("LOCALAPPDATA").filter(|v| !v.is_empty()) {
            dirs.push(PathBuf::from(local).join("Kite Code"));
        }
    }
    #[cfg(not(windows))]
    {
        dirs.push(crate::hooks::resolve_home_dir().join(".local").join("bin"));
    }
    dirs
}

fn find_cli_in_dir(dir: &Path) -> Option<(PathBuf, bool)> {
    let ext = if cfg!(windows) { ".exe" } else { "" };
    let ctx_bin = dir.join(format!("kite-ctx{ext}"));
    if ctx_bin.is_file() {
        return Some((ctx_bin, false));
    }
    let kite_bin = dir.join(format!("kite{ext}"));
    if kite_bin.is_file() {
        return Some((kite_bin, true));
    }
    None
}

/// Pure resolver used by [`resolve_daemon_launch_target`] and unit tests.
///
/// Returns `Some((binary_path, needs_ctx_prefix))` when a `kite-ctx` or `kite` CLI
/// binary is found via `exe_path`, its sibling directory, `extra_dirs`, or `path_var`.
/// Returns `None` when `exe_path` is a non-CLI executable (e.g., `kite-code.exe`) and
/// no companion CLI binary exists, preventing accidental GUI self-respawns.
pub(crate) fn resolve_daemon_launch_target_with(
    exe_path: &Path,
    extra_dirs: &[PathBuf],
    path_var: Option<&OsStr>,
) -> Option<(PathBuf, bool)> {
    let stem = exe_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if stem == "kite-ctx" {
        return Some((exe_path.to_path_buf(), false));
    }
    if stem == "kite" {
        return Some((exe_path.to_path_buf(), true));
    }
    // Embedded caller (e.g. `kite-code`): prefer sibling `kite-ctx` or `kite`, then standard
    // Kite install directories, then `PATH`. Never fall back to re-launching `kite-code`.
    if let Some(dir) = exe_path.parent() {
        if let Some(found) = find_cli_in_dir(dir) {
            return Some(found);
        }
    }
    for dir in extra_dirs {
        if let Some(found) = find_cli_in_dir(dir) {
            return Some(found);
        }
    }
    if let Some(raw_path) = path_var {
        for dir in std::env::split_paths(raw_path) {
            if let Some(found) = find_cli_in_dir(&dir) {
                return Some(found);
            }
        }
    }
    None
}

/// Resolve the companion `kite-ctx` or `kite` binary to spawn `kite-ctxd`.
pub fn resolve_daemon_launch_target(exe_path: &Path) -> Option<(PathBuf, bool)> {
    let extra_dirs = default_companion_install_dirs();
    let path_var = std::env::var_os("PATH");
    resolve_daemon_launch_target_with(exe_path, &extra_dirs, path_var.as_deref())
}

#[cfg(windows)]
fn quote_win32_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| c.is_whitespace() || c == '"') {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => backslashes += 1,
            '"' => {
                for _ in 0..(backslashes * 2 + 1) {
                    out.push('\\');
                }
                out.push('"');
                backslashes = 0;
            }
            _ => {
                for _ in 0..backslashes {
                    out.push('\\');
                }
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    for _ in 0..(backslashes * 2) {
        out.push('\\');
    }
    out.push('"');
    out
}

/// Spawn `kite-ctxd` detached with zero visible console window and zero inherited handles.
pub fn spawn_detached_daemon(exe_path: &Path, endpoint: &str) -> Result<()> {
    let (target_exe, needs_ctx_prefix) = resolve_daemon_launch_target(exe_path).ok_or_else(|| {
        CtxError::Io(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!(
                "no companion kite/kite-ctx CLI found for {}",
                exe_path.display()
            ),
        ))
    })?;

    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        use std::ptr;
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            CreateProcessW, CREATE_NO_WINDOW, PROCESS_INFORMATION, STARTUPINFOW,
        };
        // Win32 ignores CREATE_NO_WINDOW when paired with DETACHED_PROCESS.
        // Pair CREATE_NO_WINDOW with CREATE_NEW_PROCESS_GROUP for a truly windowless daemon.
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;

        let mut args: Vec<String> = vec![target_exe.to_string_lossy().into_owned()];
        if needs_ctx_prefix {
            args.push("ctx".to_string());
        }
        args.extend([
            "daemon".to_string(),
            "run".to_string(),
            "--endpoint".to_string(),
            endpoint.to_string(),
        ]);
        let cmdline_str = args
            .iter()
            .map(|a| quote_win32_arg(a))
            .collect::<Vec<_>>()
            .join(" ");
        let exe_wide: Vec<u16> = OsStr::new(&target_exe)
            .encode_wide()
            .chain(Some(0))
            .collect();
        let mut cmd_wide: Vec<u16> = OsStr::new(&cmdline_str)
            .encode_wide()
            .chain(Some(0))
            .collect();

        let mut si: STARTUPINFOW = unsafe { std::mem::zeroed() };
        si.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        let mut pi: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };

        // bInheritHandles = 0 (FALSE) prevents the detached daemon from holding the caller's
        // captured stdout/stderr pipe handles open after the CLI exits.
        let ok = unsafe {
            CreateProcessW(
                exe_wide.as_ptr(),
                cmd_wide.as_mut_ptr(),
                ptr::null(),
                ptr::null(),
                0,
                CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP,
                ptr::null(),
                ptr::null(),
                &si,
                &mut pi,
            )
        };
        if ok == 0 {
            return Err(CtxError::Io(std::io::Error::last_os_error()));
        }
        unsafe {
            if !pi.hThread.is_null() {
                CloseHandle(pi.hThread);
            }
            if !pi.hProcess.is_null() {
                CloseHandle(pi.hProcess);
            }
        }
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let mut cmd = crate::hidden_command(&target_exe);
        if needs_ctx_prefix {
            cmd.arg("ctx");
        }
        cmd.args(["daemon", "run", "--endpoint", endpoint])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _child = cmd.spawn()?;
        Ok(())
    }
}

/// Returns `true` only when a running daemon matches both this binary's `CARGO_PKG_VERSION`
/// and `DAEMON_PROTOCOL_VERSION`, ensuring stale daemons from older builds are cycled cleanly.
pub(crate) fn status_matches_current(status: &DaemonStatusSnapshot) -> bool {
    status.engine_version == env!("CARGO_PKG_VERSION")
        && status.protocol_version == DAEMON_PROTOCOL_VERSION
}

/// Ensure a healthy daemon matching this binary's `CARGO_PKG_VERSION` and
/// `DAEMON_PROTOCOL_VERSION` is listening.
pub fn ensure_daemon_running(
    endpoint: &str,
    exe_override: Option<&Path>,
    wait_timeout: Duration,
) -> Result<DaemonStatusSnapshot> {
    // Fast path: already running with matching version + protocol (non-waiting probe avoids cold sleep).
    if let Ok(status) = client::status_if_running(endpoint, Duration::from_millis(500)) {
        if status_matches_current(&status) {
            return Ok(status);
        }
        // Engine or protocol mismatch: request clean shutdown and wait briefly for release.
        let _ = client::shutdown(endpoint, Duration::from_secs(2));
        let stop_deadline = Instant::now() + Duration::from_millis(1500);
        while Instant::now() < stop_deadline {
            if client::status_if_running(endpoint, Duration::from_millis(100)).is_err() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }

    let lock_path = default_lock_path();
    let deadline = Instant::now() + wait_timeout;
    let mut spawned = false;

    while Instant::now() < deadline {
        if let Ok(status) = client::status_if_running(endpoint, Duration::from_millis(500)) {
            if status_matches_current(&status) {
                return Ok(status);
            }
        }

        if !spawned {
            if let Some(_lock) = DaemonLockGuard::try_acquire(&lock_path)? {
                // Double-check after acquiring lock to prevent duplicate launch races.
                if let Ok(status) = client::status_if_running(endpoint, Duration::from_millis(500)) {
                    if status_matches_current(&status) {
                        return Ok(status);
                    }
                }
                let exe = match exe_override {
                    Some(path) => path.to_path_buf(),
                    None => std::env::current_exe()?,
                };
                spawn_detached_daemon(&exe, endpoint)?;
                spawned = true;
            }
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        std::thread::sleep(Duration::from_millis(5).min(remaining));
    }

    Err(CtxError::Io(std::io::Error::new(
        std::io::ErrorKind::TimedOut,
        format!("timed out waiting for kite-ctxd at {endpoint}"),
    )))
}

/// Fire-and-forget cooldown-gated background boot for `kite-ctxd`.
///
/// Never blocks the caller: if the daemon is offline or previously exited due to idle timeout,
/// at most one background thread per 30s attempts to start it so subsequent requests hit warm RPC.
pub fn kick_daemon_auto_start_background(exe_override: Option<PathBuf>) {
    if cfg!(test) || is_daemon_disabled() {
        return;
    }
    let now = now_unix_secs();
    let prev = LAST_BG_START_ATTEMPT_SECS.load(Ordering::Relaxed);
    if now.saturating_sub(prev) < BG_AUTO_START_COOLDOWN_SECS {
        return;
    }
    if BG_START_IN_FLIGHT
        .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    LAST_BG_START_ATTEMPT_SECS.store(now, Ordering::Relaxed);
    let _ = std::thread::Builder::new()
        .name("kite-ctxd-kick".to_string())
        .spawn(move || {
            let endpoint = resolve_endpoint();
            let _ = ensure_daemon_running(&endpoint, exe_override.as_deref(), Duration::from_secs(3));
            BG_START_IN_FLIGHT.store(false, Ordering::Release);
        });
}
