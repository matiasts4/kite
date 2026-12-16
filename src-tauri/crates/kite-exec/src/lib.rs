//! Runs a console program attached to a *hidden* console window.
//!
//! `CREATE_NO_WINDOW` gives the child no console at all. When that child is an
//! agent CLI (for example `agy`) which in turn starts console programs (MCP
//! servers, shells, updaters), every grandchild allocates a brand new console.
//! Windows then surfaces that console as an external terminal window for a few
//! milliseconds, which is the periodic flash users see while quotas are polled
//! in the background.
//!
//! Creating the child with its own console (`CREATE_NEW_CONSOLE`) while starting
//! it with `STARTF_USESHOWWINDOW` + `SW_HIDE` keeps the whole process tree
//! attached to an invisible console, so no descendant can open a visible
//! terminal. Standard input/output/error are redirected through pipes, and on
//! Windows `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` + suspended `AssignProcessToJobObject`
//! + IOCP overlapped named pipes prevent handle leaks and orphan-pipe deadlocks.

pub mod encoding;

pub use encoding::{
    decode_bytes_smart, decode_vec_smart, fallback_preference_from_env, format_lossy_warning,
    DecodedText, FallbackPreference,
};

use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::Arc;
use std::time::Duration;

pub struct HiddenOutput {
    /// Exit code, or `None` when the process had to be killed after timeout or cancellation.
    pub code: Option<i32>,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub timed_out: bool,
    /// Number of surviving descendant helper processes reaped after primary process exit.
    pub reaped_helpers: usize,
}

impl HiddenOutput {
    pub fn success(&self) -> bool {
        self.code == Some(0)
    }

    pub fn stdout_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stdout).into_owned()
    }

    pub fn stderr_lossy(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    pub fn stdout_smart(&self) -> DecodedText {
        decode_bytes_smart(&self.stdout, fallback_preference_from_env())
    }

    pub fn stderr_smart(&self) -> DecodedText {
        decode_bytes_smart(&self.stderr, fallback_preference_from_env())
    }
}

impl std::fmt::Debug for HiddenOutput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HiddenOutput")
            .field("code", &self.code)
            .field("stdout_len", &self.stdout.len())
            .field("stderr_len", &self.stderr.len())
            .field("timed_out", &self.timed_out)
            .field("reaped_helpers", &self.reaped_helpers)
            .finish()
    }
}

pub struct HiddenChild {
    #[cfg(windows)]
    pid: u32,
    #[cfg(windows)]
    h_process: *mut std::ffi::c_void,
    #[cfg(windows)]
    h_thread: *mut std::ffi::c_void,
    #[cfg(windows)]
    h_job: *mut std::ffi::c_void,

    #[cfg(not(windows))]
    child: std::process::Child,

    pub stdin: Option<Box<dyn std::io::Write + Send>>,
    pub stdout: Option<Box<dyn std::io::Read + Send>>,
    pub stderr: Option<Box<dyn std::io::Read + Send>>,
}

unsafe impl Send for HiddenChild {}
unsafe impl Sync for HiddenChild {}

impl HiddenChild {
    pub fn id(&self) -> u32 {
        #[cfg(windows)]
        {
            self.pid
        }
        #[cfg(not(windows))]
        {
            self.child.id()
        }
    }

    /// Terminates any surviving descendant processes in this child's Job Object
    /// and closes the job handle so streaming pipe readers observe EOF
    /// immediately after the primary child exits.
    pub fn reap_descendants(&mut self) {
        #[cfg(windows)]
        {
            if !self.h_job.is_null() && self.h_job as isize != -1 {
                unsafe {
                    windows_impl::TerminateJobObject(self.h_job, 1);
                }
                windows_impl::close(self.h_job);
                self.h_job = std::ptr::null_mut();
            }
        }
    }

    pub fn kill(&mut self) -> std::io::Result<()> {
        #[cfg(windows)]
        {
            let mut killed = false;
            if !self.h_job.is_null() && self.h_job as isize != -1 {
                unsafe {
                    if windows_impl::TerminateJobObject(self.h_job, 1) != 0 {
                        killed = true;
                    }
                }
                windows_impl::close(self.h_job);
                self.h_job = std::ptr::null_mut();
            }
            if !killed && !self.h_process.is_null() && self.h_process as isize != -1 {
                unsafe {
                    if windows_impl::TerminateProcess(self.h_process, 1) != 0 {
                        return Ok(());
                    }
                }
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            self.child.kill()
        }
    }

    pub fn wait(&mut self) -> std::io::Result<i32> {
        #[cfg(windows)]
        {
            if self.h_process.is_null() || self.h_process as isize == -1 {
                return Ok(0);
            }
            unsafe {
                windows_impl::WaitForSingleObject(self.h_process, windows_impl::WAIT_INFINITE);
                let mut exit_code: u32 = 0;
                if windows_impl::GetExitCodeProcess(self.h_process, &mut exit_code) != 0 {
                    Ok(exit_code as i32)
                } else {
                    Err(std::io::Error::last_os_error())
                }
            }
        }
        #[cfg(not(windows))]
        {
            let status = self.child.wait()?;
            Ok(status.code().unwrap_or(0))
        }
    }
}

#[cfg(windows)]
impl Drop for HiddenChild {
    fn drop(&mut self) {
        windows_impl::close(self.h_job);
        windows_impl::close(self.h_thread);
        windows_impl::close(self.h_process);
    }
}

/// Runs `program` with `args` for at most `timeout`, capturing its output.
///
/// On Windows the process tree is attached to a hidden console; on every other
/// platform this degrades to a plain piped `Command`.
pub fn run(program: &Path, args: &[&str], timeout: Duration) -> std::io::Result<HiddenOutput> {
    run_in_dir(program, args, None, timeout)
}

/// Runs `program` with `args` in an optional working directory `cwd` for at
/// most `timeout`, capturing its output.
pub fn run_in_dir(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    timeout: Duration,
) -> std::io::Result<HiddenOutput> {
    run_in_dir_with_env(program, args, cwd, &[], timeout, None)
}

/// Runs `program` with `args` in an optional `cwd` and child-scoped `extra_env`
/// for at most `timeout`, supporting cooperative cancellation via `cancel`.
pub fn run_in_dir_with_env(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    extra_env: &[(&str, &str)],
    timeout: Duration,
    cancel: Option<&Arc<AtomicBool>>,
) -> std::io::Result<HiddenOutput> {
    #[cfg(windows)]
    {
        windows_impl::run_in_dir_with_env(program, args, cwd, extra_env, timeout, cancel)
    }
    #[cfg(not(windows))]
    {
        portable_impl::run_in_dir_with_env(program, args, cwd, extra_env, timeout, cancel)
    }
}

/// Runs a shell command (`cmd.exe /d /s /c "<command>"` on Windows; `sh -c <command>`
/// on non-Windows platforms) with `extra_env`, `timeout`, and optional `cancel`.
pub fn run_shell_command_with_env(
    command: &str,
    cwd: Option<&Path>,
    extra_env: &[(&str, &str)],
    timeout: Duration,
    cancel: Option<&Arc<AtomicBool>>,
) -> std::io::Result<HiddenOutput> {
    #[cfg(windows)]
    {
        windows_impl::run_shell_command_with_env(command, cwd, extra_env, timeout, cancel)
    }
    #[cfg(not(windows))]
    {
        portable_impl::run_in_dir_with_env(
            Path::new("sh"),
            &["-c", command],
            cwd,
            extra_env,
            timeout,
            cancel,
        )
    }
}

/// Detects the filesystem name (e.g., `"NTFS"`, `"ReFS"`) of the volume hosting `path`.
/// Returns `None` on non-Windows platforms or if the volume cannot be queried.
pub fn detect_volume_fs(path: &Path) -> Option<String> {
    #[cfg(windows)]
    {
        windows_impl::detect_volume_fs(path)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// Constructs a `std::process::Command` that never allocates a visible Windows console window.
#[allow(dead_code)]
pub fn hidden_command<S: AsRef<std::ffi::OsStr>>(program: S) -> std::process::Command {
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Spawns `program` with `args` attached to a hidden console on Windows,
/// returning a streaming child process with stdin, stdout, and stderr streams.
pub fn spawn_streaming(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
) -> std::io::Result<HiddenChild> {
    spawn_streaming_with_env(program, args, cwd, &[])
}

/// Spawns `program` with `args` attached to a hidden console and child-scoped
/// environment overrides without mutating the parent process environment.
pub fn spawn_streaming_with_env(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    extra_env: &[(&str, &str)],
) -> std::io::Result<HiddenChild> {
    spawn_streaming_with_env_and_strips(program, args, cwd, extra_env, &[])
}

/// Spawns `program` with `args`, child-scoped environment overrides, and
/// explicit environment variable keys removed from the inherited block.
pub fn spawn_streaming_with_env_and_strips(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    extra_env: &[(&str, &str)],
    strip_keys: &[&str],
) -> std::io::Result<HiddenChild> {
    #[cfg(windows)]
    {
        windows_impl::spawn_streaming_with_env(program, args, cwd, extra_env, strip_keys)
    }
    #[cfg(not(windows))]
    {
        portable_impl::spawn_streaming_with_env(program, args, cwd, extra_env, strip_keys)
    }
}

/// Owned-pair wrapper around [`spawn_streaming_with_env`].
pub fn spawn_streaming_with_owned_env(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    extra_env: &[(String, String)],
) -> std::io::Result<HiddenChild> {
    spawn_streaming_with_owned_env_and_strips(program, args, cwd, extra_env, &[])
}

/// Owned-pair wrapper around [`spawn_streaming_with_env_and_strips`].
pub fn spawn_streaming_with_owned_env_and_strips(
    program: &Path,
    args: &[&str],
    cwd: Option<&Path>,
    extra_env: &[(String, String)],
    strip_keys: &[&str],
) -> std::io::Result<HiddenChild> {
    let borrowed: Vec<(&str, &str)> = extra_env
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    spawn_streaming_with_env_and_strips(program, args, cwd, &borrowed, strip_keys)
}

pub(crate) fn is_python_program(program: &Path) -> bool {
    let Some(stem) = program.file_stem().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = stem.to_ascii_lowercase();
    lower == "python" || lower == "python3" || lower == "py" || lower.starts_with("python3.")
}

#[cfg(windows)]
mod windows_impl {
    use super::HiddenOutput;
    use parking_lot::RwLock;
    use std::collections::{BTreeMap, HashMap, HashSet};
    use std::ffi::{c_void, OsStr};
    use std::io;
    use std::os::windows::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::ptr::{null, null_mut};
    use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
    use std::sync::{Arc, LazyLock};
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, SetHandleInformation, ERROR_BROKEN_PIPE, ERROR_IO_PENDING,
        ERROR_NO_DATA, ERROR_OPERATION_ABORTED, ERROR_PIPE_CONNECTED, ERROR_PIPE_NOT_CONNECTED,
        GENERIC_READ, GENERIC_WRITE, HANDLE, HANDLE_FLAG_INHERIT, INVALID_HANDLE_VALUE,
        WAIT_OBJECT_0, WAIT_TIMEOUT,
    };
    use windows_sys::Win32::Security::SECURITY_ATTRIBUTES;
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, GetVolumeInformationW, GetVolumePathNameW, ReadFile, FILE_FLAG_FIRST_PIPE_INSTANCE,
        FILE_FLAG_OVERLAPPED, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, PIPE_ACCESS_INBOUND,
    };
    use windows_sys::Win32::System::IO::{
        CancelIoEx, CreateIoCompletionPort, GetOverlappedResult, GetQueuedCompletionStatus,
        OVERLAPPED,
    };
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectAssociateCompletionPortInformation,
        JobObjectExtendedLimitInformation, SetInformationJobObject,
        JOBOBJECT_ASSOCIATE_COMPLETION_PORT, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    use windows_sys::Win32::System::Pipes::{
        ConnectNamedPipe, CreateNamedPipeW, CreatePipe, PIPE_READMODE_BYTE,
        PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE, PIPE_WAIT,
    };
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, GetCurrentProcessId,
        InitializeProcThreadAttributeList, ResumeThread, UpdateProcThreadAttribute,
        CREATE_NEW_CONSOLE, CREATE_SUSPENDED, CREATE_UNICODE_ENVIRONMENT,
        EXTENDED_STARTUPINFO_PRESENT, LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION,
        PROC_THREAD_ATTRIBUTE_HANDLE_LIST, STARTF_USESHOWWINDOW, STARTF_USESTDHANDLES,
        STARTUPINFOEXW, STARTUPINFOW,
    };

    pub(super) use windows_sys::Win32::System::JobObjects::TerminateJobObject;
    pub(super) use windows_sys::Win32::System::Threading::{
        GetExitCodeProcess, TerminateProcess, WaitForSingleObject,
    };

    pub(super) const WAIT_INFINITE: u32 = windows_sys::Win32::System::Threading::INFINITE;
    const SW_HIDE: u16 = 0;

    // Job notification message IDs delivered on the Job's IOCP.
    const JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO: u32 = 4;
    const JOB_OBJECT_MSG_NEW_PROCESS: u32 = 6;
    const JOB_OBJECT_MSG_EXIT_PROCESS: u32 = 7;
    const JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS: u32 = 8;

    const STDOUT_KEY: usize = 1;
    const STDERR_KEY: usize = 2;
    const JOB_KEY: usize = 3;

    const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
    const PIPE_BUFFER_BYTES: usize = 64 * 1024;
    const PATH_CACHE_MAX_ENTRIES: usize = 512;

    static PIPE_SEQ: AtomicU64 = AtomicU64::new(0);

    #[link(name = "kernel32")]
    extern "system" {
        fn GetEnvironmentStringsW() -> *mut u16;
        fn FreeEnvironmentStringsW(penv: *mut u16) -> i32;
    }

    #[derive(Clone, Eq, PartialEq, Hash)]
    struct PathCacheKey {
        program_lower: String,
        path_env: String,
        pathext_env: String,
    }

    struct PathCacheEntry {
        resolved: Option<PathBuf>,
        checked_dirs: Vec<(PathBuf, Option<u128>)>,
    }

    static PATH_CACHE: LazyLock<RwLock<HashMap<PathCacheKey, PathCacheEntry>>> =
        LazyLock::new(|| RwLock::new(HashMap::new()));

    struct CachedEnvBlock {
        raw_fingerprint: u64,
        base_entries: Vec<(String, String, String)>,
        default_block: Vec<u16>,
    }

    static ENV_BLOCK_CACHE: LazyLock<RwLock<Option<CachedEnvBlock>>> =
        LazyLock::new(|| RwLock::new(None));

    fn wide(value: &OsStr) -> Vec<u16> {
        value.encode_wide().chain(std::iter::once(0)).collect()
    }

    fn dir_mtime_ns(dir: &Path) -> Option<u128> {
        let meta = std::fs::metadata(dir).ok()?;
        let modified = meta.modified().ok()?;
        modified
            .duration_since(UNIX_EPOCH)
            .ok()
            .map(|d| d.as_nanos())
    }

    fn lookup_env_override(extra_env: &[(&str, &str)], name: &str) -> Option<String> {
        let mut found: Option<String> = None;
        for &(k, v) in extra_env {
            if k.eq_ignore_ascii_case(name) {
                found = Some(v.to_owned());
            }
        }
        found
    }

    fn is_bare_command(program: &Path) -> bool {
        let s = program.to_string_lossy();
        !s.is_empty() && !s.contains('\\') && !s.contains('/') && !s.contains(':')
    }

    pub(super) fn resolve_program_cached(program: &Path, extra_env: &[(&str, &str)]) -> PathBuf {
        if !is_bare_command(program) {
            return program.to_path_buf();
        }
        let Some(prog_str) = program.to_str() else {
            return program.to_path_buf();
        };

        let path_env = lookup_env_override(extra_env, "PATH")
            .or_else(|| std::env::var("PATH").ok())
            .unwrap_or_default();
        if path_env.is_empty() {
            return program.to_path_buf();
        }
        let pathext_env = lookup_env_override(extra_env, "PATHEXT")
            .or_else(|| std::env::var("PATHEXT").ok())
            .unwrap_or_else(|| ".COM;.EXE;.BAT;.CMD".to_string());

        let key = PathCacheKey {
            program_lower: prog_str.to_ascii_lowercase(),
            path_env: path_env.clone(),
            pathext_env: pathext_env.clone(),
        };

        {
            let guard = PATH_CACHE.read();
            if let Some(entry) = guard.get(&key) {
                let dirs_fresh = entry
                    .checked_dirs
                    .iter()
                    .all(|(dir, expected)| dir_mtime_ns(dir) == *expected);
                let target_ok = entry
                    .resolved
                    .as_ref()
                    .map_or(true, |resolved| resolved.is_file());
                if dirs_fresh && target_ok {
                    return entry
                        .resolved
                        .clone()
                        .unwrap_or_else(|| program.to_path_buf());
                }
            }
        }

        let has_extension = program.extension().is_some();
        let exts: Vec<String> = if has_extension {
            vec![String::new()]
        } else {
            let parsed: Vec<String> = pathext_env
                .split(';')
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .map(|s| {
                    if s.starts_with('.') {
                        s.to_owned()
                    } else {
                        format!(".{s}")
                    }
                })
                .collect();
            if parsed.is_empty() {
                vec![
                    ".COM".to_string(),
                    ".EXE".to_string(),
                    ".BAT".to_string(),
                    ".CMD".to_string(),
                ]
            } else {
                parsed
            }
        };

        let mut checked_dirs = Vec::new();
        let mut resolved: Option<PathBuf> = None;

        for raw_dir in path_env.split(';') {
            let trimmed = raw_dir.trim().trim_matches('"');
            if trimmed.is_empty() {
                continue;
            }
            let dir = PathBuf::from(trimmed);
            checked_dirs.push((dir.clone(), dir_mtime_ns(&dir)));
            if !dir.is_dir() {
                continue;
            }
            for ext in &exts {
                let candidate = if ext.is_empty() {
                    dir.join(prog_str)
                } else {
                    dir.join(format!("{prog_str}{ext}"))
                };
                if candidate.is_file() {
                    resolved = Some(candidate);
                    break;
                }
            }
            if resolved.is_some() {
                break;
            }
        }

        {
            let mut guard = PATH_CACHE.write();
            if guard.len() >= PATH_CACHE_MAX_ENTRIES {
                guard.clear();
            }
            guard.insert(
                key,
                PathCacheEntry {
                    resolved: resolved.clone(),
                    checked_dirs,
                },
            );
        }

        resolved.unwrap_or_else(|| program.to_path_buf())
    }

    fn process_env_fingerprint() -> u64 {
        unsafe {
            let ptr = GetEnvironmentStringsW();
            if ptr.is_null() {
                return 0;
            }
            let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
            let mut cur = ptr;
            while *cur != 0 {
                while *cur != 0 {
                    let unit = *cur;
                    hash ^= (unit & 0xFF) as u64;
                    hash = hash.wrapping_mul(0x0100_0000_01b3);
                    hash ^= (unit >> 8) as u64;
                    hash = hash.wrapping_mul(0x0100_0000_01b3);
                    cur = cur.add(1);
                }
                hash ^= 0xFF;
                hash = hash.wrapping_mul(0x0100_0000_01b3);
                cur = cur.add(1);
            }
            FreeEnvironmentStringsW(ptr);
            hash
        }
    }

    fn encode_sorted_entries_to_utf16(merged: &BTreeMap<String, (String, String)>) -> Vec<u16> {
        let mut block = Vec::with_capacity(merged.len() * 48 + 2);
        for (_, (key, value)) in merged {
            block.extend(key.encode_utf16());
            block.push(b'=' as u16);
            block.extend(value.encode_utf16());
            block.push(0);
        }
        if block.is_empty() {
            block.push(0);
        }
        block.push(0);
        block
    }

    fn build_env_block_from_base_entries(
        base_entries: &[(String, String, String)],
        extra_env: &[(&str, &str)],
        strip_keys: &[&str],
    ) -> Vec<u16> {
        let mut merged: BTreeMap<String, (String, String)> = BTreeMap::new();
        for (upper, key, val) in base_entries {
            merged.insert(upper.clone(), (key.clone(), val.clone()));
        }
        apply_env_overrides(&mut merged, extra_env, strip_keys);
        encode_sorted_entries_to_utf16(&merged)
    }

    fn apply_env_overrides(
        merged: &mut BTreeMap<String, (String, String)>,
        extra_env: &[(&str, &str)],
        strip_keys: &[&str],
    ) {
        for &strip_key in strip_keys {
            let clean_strip: String = strip_key.chars().filter(|&ch| ch != '\0').collect();
            if !clean_strip.trim().is_empty() {
                merged.remove(&clean_strip.trim().to_uppercase());
            }
        }
        merged
            .entry("AGY_CLI_DISABLE_AUTO_UPDATE".to_string())
            .or_insert_with(|| {
                (
                    "AGY_CLI_DISABLE_AUTO_UPDATE".to_string(),
                    "true".to_string(),
                )
            });
        for &(key, value) in extra_env {
            let clean_key: String = key.chars().filter(|&ch| ch != '\0').collect();
            if clean_key.trim().is_empty() {
                continue;
            }
            let clean_val: String = value.chars().filter(|&ch| ch != '\0').collect();
            merged.insert(clean_key.to_uppercase(), (clean_key, clean_val));
        }
        for &strip_key in strip_keys {
            let clean_strip: String = strip_key.chars().filter(|&ch| ch != '\0').collect();
            if !clean_strip.trim().is_empty() {
                merged.remove(&clean_strip.trim().to_uppercase());
            }
        }
    }

    fn build_cached_env_block(extra_env: &[(&str, &str)], strip_keys: &[&str]) -> Vec<u16> {
        let fp = process_env_fingerprint();
        {
            let guard = ENV_BLOCK_CACHE.read();
            if let Some(cached) = guard.as_ref() {
                if cached.raw_fingerprint == fp {
                    if extra_env.is_empty() && strip_keys.is_empty() {
                        return cached.default_block.clone();
                    }
                    return build_env_block_from_base_entries(
                        &cached.base_entries,
                        extra_env,
                        strip_keys,
                    );
                }
            }
        }

        let mut base_map: BTreeMap<String, (String, String)> = BTreeMap::new();
        for (k, v) in std::env::vars_os() {
            let key = k.to_string_lossy();
            let clean_key: String = key.chars().filter(|&ch| ch != '\0').collect();
            if clean_key.is_empty() {
                continue;
            }
            let clean_val: String = v
                .to_string_lossy()
                .chars()
                .filter(|&ch| ch != '\0')
                .collect();
            base_map.insert(clean_key.to_uppercase(), (clean_key, clean_val));
        }
        let base_entries: Vec<(String, String, String)> = base_map
            .iter()
            .map(|(upper, (k, v))| (upper.clone(), k.clone(), v.clone()))
            .collect();

        let mut default_merged = base_map;
        apply_env_overrides(&mut default_merged, &[], &[]);
        let default_block = encode_sorted_entries_to_utf16(&default_merged);

        {
            let mut guard = ENV_BLOCK_CACHE.write();
            *guard = Some(CachedEnvBlock {
                raw_fingerprint: fp,
                base_entries: base_entries.clone(),
                default_block: default_block.clone(),
            });
        }

        if extra_env.is_empty() && strip_keys.is_empty() {
            default_block
        } else {
            build_env_block_from_base_entries(&base_entries, extra_env, strip_keys)
        }
    }

    fn with_python_utf8_defaults<'a>(
        resolved_program: &Path,
        extra_env: &'a [(&'a str, &'a str)],
        strip_keys: &[&str],
    ) -> Vec<(&'a str, &'a str)> {
        let mut out = extra_env.to_vec();
        if !super::is_python_program(resolved_program) {
            return out;
        }
        let has_var = |name: &str| -> bool {
            extra_env.iter().any(|(k, _)| k.eq_ignore_ascii_case(name))
                || std::env::var_os(name).is_some()
                || strip_keys.iter().any(|k| k.eq_ignore_ascii_case(name))
        };
        if !has_var("PYTHONUTF8") {
            out.push(("PYTHONUTF8", "1"));
        }
        if !has_var("PYTHONIOENCODING") {
            out.push(("PYTHONIOENCODING", "utf-8"));
        }
        out
    }

    /// Quotes one argument using the rules `CommandLineToArgvW` expects.
    fn quote_arg(arg: &OsStr) -> Vec<u16> {
        let text = arg.to_string_lossy();
        if !text.is_empty() && !text.contains([' ', '\t', '"']) {
            return text.encode_utf16().collect();
        }

        let mut out: Vec<u16> = Vec::with_capacity(text.len() + 2);
        out.push(b'"' as u16);
        let mut backslashes = 0usize;
        for ch in text.chars() {
            match ch {
                '\\' => backslashes += 1,
                '"' => {
                    out.extend(std::iter::repeat(b'\\' as u16).take(backslashes * 2 + 1));
                    out.push(b'"' as u16);
                    backslashes = 0;
                }
                other => {
                    if backslashes > 0 {
                        out.extend(std::iter::repeat(b'\\' as u16).take(backslashes));
                        backslashes = 0;
                    }
                    let mut buf = [0u16; 2];
                    out.extend_from_slice(other.encode_utf16(&mut buf));
                }
            }
        }
        if backslashes > 0 {
            out.extend(std::iter::repeat(b'\\' as u16).take(backslashes * 2));
        }
        out.push(b'"' as u16);
        out
    }

    pub(super) fn escape_cmd_percent(text: &str) -> String {
        if !text.contains('%') {
            return text.to_owned();
        }
        text.replace('%', "%%cd:~,%")
    }

    pub(super) fn needs_cmd_wrapper(program: &Path) -> bool {
        if program.extension().map_or(false, |ext| {
            ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")
        }) {
            return true;
        }
        if program.extension().is_none() {
            if let Some(name) = program.file_name().and_then(|n| n.to_str()) {
                return name.eq_ignore_ascii_case("npm") || name.eq_ignore_ascii_case("npx");
            }
        }
        false
    }

    pub(super) fn command_line(program: &Path, args: &[&str]) -> Vec<u16> {
        if needs_cmd_wrapper(program) {
            let escaped_prog = escape_cmd_percent(&program.to_string_lossy());
            let mut inner = quote_arg(OsStr::new(&escaped_prog));
            for arg in args {
                let escaped_arg = escape_cmd_percent(arg);
                inner.push(b' ' as u16);
                inner.extend(quote_arg(OsStr::new(&escaped_arg)));
            }
            let mut line = quote_arg(OsStr::new("cmd.exe"));
            line.push(b' ' as u16);
            line.extend(quote_arg(OsStr::new("/d")));
            line.push(b' ' as u16);
            line.extend(quote_arg(OsStr::new("/s")));
            line.push(b' ' as u16);
            line.extend(quote_arg(OsStr::new("/c")));
            line.push(b' ' as u16);
            line.push(b'"' as u16);
            line.extend(inner);
            line.push(b'"' as u16);
            line.push(0);
            return line;
        }

        let mut line = quote_arg(program.as_os_str());
        for arg in args {
            line.push(b' ' as u16);
            line.extend(quote_arg(OsStr::new(arg)));
        }
        line.push(0);
        line
    }

    fn shell_command_line(command: &str) -> Vec<u16> {
        let mut line: Vec<u16> = "cmd.exe /d /s /c \"".encode_utf16().collect();
        line.extend(command.encode_utf16());
        line.push(b'"' as u16);
        line.push(0);
        line
    }

    struct ProcThreadAttrList {
        storage: Vec<u64>,
        initialized: bool,
    }

    impl ProcThreadAttrList {
        unsafe fn with_handle_list(handles: &[HANDLE]) -> io::Result<Self> {
            let mut size: usize = 0;
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut size);
            if size == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut storage = vec![0u64; (size + 7) / 8];
            let list_ptr = storage.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
            if InitializeProcThreadAttributeList(list_ptr, 1, 0, &mut size) == 0 {
                return Err(io::Error::last_os_error());
            }
            let attr_list = Self {
                storage,
                initialized: true,
            };
            if UpdateProcThreadAttribute(
                list_ptr,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST as usize,
                handles.as_ptr() as *const c_void,
                std::mem::size_of_val(handles),
                null_mut(),
                null(),
            ) == 0
            {
                let err = io::Error::last_os_error();
                drop(attr_list);
                return Err(err);
            }
            Ok(attr_list)
        }

        fn as_mut_ptr(&mut self) -> LPPROC_THREAD_ATTRIBUTE_LIST {
            self.storage.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST
        }
    }

    impl Drop for ProcThreadAttrList {
        fn drop(&mut self) {
            if self.initialized {
                unsafe {
                    DeleteProcThreadAttributeList(self.as_mut_ptr());
                }
            }
        }
    }

    fn null_device(attributes: *mut SECURITY_ATTRIBUTES) -> HANDLE {
        let name = wide(OsStr::new("NUL"));
        unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                attributes,
                OPEN_EXISTING,
                0,
                null_mut(),
            )
        }
    }

    unsafe fn create_kill_on_close_job(iocp: Option<(HANDLE, usize)>) -> HANDLE {
        let h_job = CreateJobObjectW(null_mut(), null());
        if h_job.is_null() || h_job == INVALID_HANDLE_VALUE {
            return null_mut();
        }
        let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        if SetInformationJobObject(
            h_job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const c_void,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        ) == 0
        {
            close(h_job);
            return null_mut();
        }
        if let Some((port, key)) = iocp {
            let assoc = JOBOBJECT_ASSOCIATE_COMPLETION_PORT {
                CompletionKey: key as *mut c_void,
                CompletionPort: port,
            };
            if SetInformationJobObject(
                h_job,
                JobObjectAssociateCompletionPortInformation,
                &assoc as *const _ as *const c_void,
                std::mem::size_of::<JOBOBJECT_ASSOCIATE_COMPLETION_PORT>() as u32,
            ) == 0
            {
                close(h_job);
                return null_mut();
            }
        }
        h_job
    }

    pub(super) fn close(handle: HANDLE) {
        if !handle.is_null() && handle != INVALID_HANDLE_VALUE {
            unsafe {
                CloseHandle(handle);
            }
        }
    }

    struct PipeStream {
        handle: HANDLE,
        ov: OVERLAPPED,
        buf: Vec<u8>,
        collected: Vec<u8>,
        truncated: bool,
        closed: bool,
        pending: bool,
    }

    impl PipeStream {
        fn new(handle: HANDLE) -> Box<Self> {
            Box::new(Self {
                handle,
                ov: unsafe { std::mem::zeroed() },
                buf: vec![0u8; PIPE_BUFFER_BYTES],
                collected: Vec::new(),
                truncated: false,
                closed: false,
                pending: false,
            })
        }

        unsafe fn issue_read(&mut self) {
            if self.closed {
                return;
            }
            self.ov = std::mem::zeroed();
            let ok = ReadFile(
                self.handle,
                self.buf.as_mut_ptr(),
                self.buf.len() as u32,
                null_mut(),
                &mut self.ov,
            );
            if ok != 0 {
                self.pending = true;
            } else {
                let err = GetLastError();
                if err == ERROR_IO_PENDING {
                    self.pending = true;
                } else {
                    self.pending = false;
                    self.closed = true;
                }
            }
        }

        fn push_chunk(&mut self, chunk: &[u8]) {
            let remaining = MAX_OUTPUT_BYTES.saturating_sub(self.collected.len());
            if remaining > 0 {
                let take = chunk.len().min(remaining);
                self.collected.extend_from_slice(&chunk[..take]);
                if take < chunk.len() {
                    self.truncated = true;
                }
            } else {
                self.truncated = true;
            }
        }
    }

    unsafe fn create_overlapped_pipe_pair(
        iocp: HANDLE,
        key: usize,
        child_attrs: *mut SECURITY_ATTRIBUTES,
    ) -> io::Result<(HANDLE, HANDLE)> {
        let pid = GetCurrentProcessId();
        let seq = PIPE_SEQ.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos() as u64;
        let rand_mix = nanos ^ seq.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let pipe_name = format!(r"\\.\pipe\kite-exec-{pid}-{seq}-{rand_mix:x}");
        let pipe_wide = wide(OsStr::new(&pipe_name));

        let read_handle = CreateNamedPipeW(
            pipe_wide.as_ptr(),
            PIPE_ACCESS_INBOUND | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE,
            PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS,
            1,
            PIPE_BUFFER_BYTES as u32,
            PIPE_BUFFER_BYTES as u32,
            0,
            null_mut(),
        );
        if read_handle == INVALID_HANDLE_VALUE || read_handle.is_null() {
            return Err(io::Error::last_os_error());
        }

        let write_handle = CreateFileW(
            pipe_wide.as_ptr(),
            GENERIC_WRITE,
            0,
            child_attrs,
            OPEN_EXISTING,
            0,
            null_mut(),
        );
        if write_handle == INVALID_HANDLE_VALUE || write_handle.is_null() {
            let err = io::Error::last_os_error();
            close(read_handle);
            return Err(err);
        }

        let mut connect_ov: OVERLAPPED = std::mem::zeroed();
        if ConnectNamedPipe(read_handle, &mut connect_ov) == 0 {
            let err = GetLastError();
            if err == ERROR_IO_PENDING {
                let mut dummy = 0u32;
                let _ = GetOverlappedResult(read_handle, &connect_ov, &mut dummy, 1);
            } else if err != ERROR_PIPE_CONNECTED {
                let io_err = io::Error::from_raw_os_error(err as i32);
                close(write_handle);
                close(read_handle);
                return Err(io_err);
            }
        }

        if CreateIoCompletionPort(read_handle, iocp, key, 0).is_null() {
            let err = io::Error::last_os_error();
            close(write_handle);
            close(read_handle);
            return Err(err);
        }

        Ok((read_handle, write_handle))
    }

    pub(super) fn run_in_dir_with_env(
        program: &Path,
        args: &[&str],
        cwd: Option<&Path>,
        extra_env: &[(&str, &str)],
        timeout: Duration,
        cancel: Option<&Arc<AtomicBool>>,
    ) -> io::Result<HiddenOutput> {
        let resolved = resolve_program_cached(program, extra_env);
        let effective_env = with_python_utf8_defaults(&resolved, extra_env, &[]);
        let cmdline = command_line(&resolved, args);
        run_cmdline_with_env(cmdline, cwd, &effective_env, timeout, cancel)
    }

    pub(super) fn run_shell_command_with_env(
        command: &str,
        cwd: Option<&Path>,
        extra_env: &[(&str, &str)],
        timeout: Duration,
        cancel: Option<&Arc<AtomicBool>>,
    ) -> io::Result<HiddenOutput> {
        let cmdline = shell_command_line(command);
        run_cmdline_with_env(cmdline, cwd, extra_env, timeout, cancel)
    }

    fn run_cmdline_with_env(
        mut line: Vec<u16>,
        cwd: Option<&Path>,
        extra_env: &[(&str, &str)],
        timeout: Duration,
        cancel: Option<&Arc<AtomicBool>>,
    ) -> io::Result<HiddenOutput> {
        let mut env_block = build_cached_env_block(extra_env, &[]);

        unsafe {
            let iocp = CreateIoCompletionPort(INVALID_HANDLE_VALUE, null_mut(), 0, 1);
            if iocp.is_null() {
                return Err(io::Error::last_os_error());
            }

            let mut child_attrs = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: null_mut(),
                bInheritHandle: 1,
            };

            let (stdout_read, stdout_write) =
                match create_overlapped_pipe_pair(iocp, STDOUT_KEY, &mut child_attrs) {
                    Ok(pair) => pair,
                    Err(e) => {
                        close(iocp);
                        return Err(e);
                    }
                };
            let (stderr_read, stderr_write) =
                match create_overlapped_pipe_pair(iocp, STDERR_KEY, &mut child_attrs) {
                    Ok(pair) => pair,
                    Err(e) => {
                        close(stdout_read);
                        close(stdout_write);
                        close(iocp);
                        return Err(e);
                    }
                };

            let stdin_handle = null_device(&mut child_attrs);
            if stdin_handle.is_null() || stdin_handle == INVALID_HANDLE_VALUE {
                let err = io::Error::last_os_error();
                close(stdout_read);
                close(stdout_write);
                close(stderr_read);
                close(stderr_write);
                close(iocp);
                return Err(err);
            }

            let inherit_list = [stdin_handle, stdout_write, stderr_write];
            let mut attr_list = match ProcThreadAttrList::with_handle_list(&inherit_list) {
                Ok(list) => list,
                Err(e) => {
                    close(stdin_handle);
                    close(stdout_read);
                    close(stdout_write);
                    close(stderr_read);
                    close(stderr_write);
                    close(iocp);
                    return Err(e);
                }
            };

            let startup = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: std::mem::size_of::<STARTUPINFOEXW>() as u32,
                    dwFlags: STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES,
                    wShowWindow: SW_HIDE,
                    hStdInput: stdin_handle,
                    hStdOutput: stdout_write,
                    hStdError: stderr_write,
                    ..std::mem::zeroed()
                },
                lpAttributeList: attr_list.as_mut_ptr(),
            };

            let mut process_info: PROCESS_INFORMATION = std::mem::zeroed();
            let cwd_wide = cwd.map(|c| wide(c.as_os_str()));
            let cwd_ptr = cwd_wide.as_ref().map(|w| w.as_ptr()).unwrap_or(null());

            let created = CreateProcessW(
                null(),
                line.as_mut_ptr(),
                null_mut(),
                null_mut(),
                1,
                CREATE_NEW_CONSOLE
                    | CREATE_UNICODE_ENVIRONMENT
                    | CREATE_SUSPENDED
                    | EXTENDED_STARTUPINFO_PRESENT,
                env_block.as_mut_ptr() as *mut c_void,
                cwd_ptr,
                &startup as *const STARTUPINFOEXW as *const STARTUPINFOW,
                &mut process_info,
            );

            // Drop parent copies of the child handles immediately so pipe EOF
            // depends solely on the child process tree.
            close(stdout_write);
            close(stderr_write);
            close(stdin_handle);

            if created == 0 {
                let error = io::Error::last_os_error();
                close(stdout_read);
                close(stderr_read);
                close(iocp);
                return Err(error);
            }

            let primary_pid = process_info.dwProcessId;
            let h_job = create_kill_on_close_job(Some((iocp, JOB_KEY)));
            let job_assigned = if !h_job.is_null() {
                AssignProcessToJobObject(h_job, process_info.hProcess) != 0
            } else {
                false
            };

            ResumeThread(process_info.hThread);

            let mut stdout_stream = PipeStream::new(stdout_read);
            let mut stderr_stream = PipeStream::new(stderr_read);
            stdout_stream.issue_read();
            stderr_stream.issue_read();

            let timeout_deadline = Instant::now() + timeout;
            let mut timed_out = false;
            let mut cancelled = false;
            let mut primary_exited = false;
            let mut primary_exit_at: Option<Instant> = None;
            let mut job_empty = false;
            let mut reaped_helpers = 0usize;
            let mut live_helpers: HashSet<u32> = HashSet::new();

            loop {
                if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                    cancelled = true;
                    break;
                }

                if stdout_stream.closed && stderr_stream.closed && (primary_exited || job_empty) {
                    if !live_helpers.is_empty() && !h_job.is_null() && job_assigned {
                        reaped_helpers = live_helpers.len();
                        TerminateJobObject(h_job, 1);
                    }
                    break;
                }

                if !job_assigned
                    && !primary_exited
                    && WaitForSingleObject(process_info.hProcess, 0) == WAIT_OBJECT_0
                {
                    primary_exited = true;
                    primary_exit_at = Some(Instant::now());
                    job_empty = true;
                }

                let now = Instant::now();
                if !primary_exited && now >= timeout_deadline {
                    timed_out = true;
                    break;
                }

                if primary_exited && !job_empty && (!stdout_stream.closed || !stderr_stream.closed) {
                    let exit_at = primary_exit_at.unwrap_or(now);
                    let grace = if !live_helpers.is_empty() {
                        Duration::from_millis(15)
                    } else {
                        Duration::from_millis(50)
                    };
                    let hard_cap = Duration::from_millis(150);
                    let elapsed = now.saturating_duration_since(exit_at);
                    if elapsed >= grace.min(hard_cap) {
                        if !h_job.is_null() && job_assigned {
                            reaped_helpers = if !live_helpers.is_empty() {
                                live_helpers.len()
                            } else {
                                1
                            };
                            TerminateJobObject(h_job, 1);
                        }
                        break;
                    }
                }

                let mut wait_dur = if !primary_exited || job_empty {
                    timeout_deadline.saturating_duration_since(now)
                } else {
                    let exit_at = primary_exit_at.unwrap_or(now);
                    let grace = if !live_helpers.is_empty() {
                        Duration::from_millis(15)
                    } else {
                        Duration::from_millis(50)
                    };
                    (exit_at + grace).saturating_duration_since(now)
                };
                if cancel.is_some() {
                    wait_dur = wait_dur.min(Duration::from_millis(50));
                }
                let wait_ms = wait_dur.as_millis().clamp(1, u32::MAX as u128) as u32;

                let mut bytes: u32 = 0;
                let mut key: usize = 0;
                let mut ov_ptr: *mut OVERLAPPED = null_mut();
                let ok = GetQueuedCompletionStatus(
                    iocp,
                    &mut bytes,
                    &mut key,
                    &mut ov_ptr,
                    wait_ms,
                );

                match key {
                    STDOUT_KEY => {
                        if !ov_ptr.is_null() {
                            stdout_stream.pending = false;
                            if ok != 0 && bytes > 0 {
                                let n = bytes as usize;
                                let chunk = stdout_stream.buf[..n].to_vec();
                                stdout_stream.push_chunk(&chunk);
                                stdout_stream.issue_read();
                            } else {
                                stdout_stream.closed = true;
                            }
                        }
                    }
                    STDERR_KEY => {
                        if !ov_ptr.is_null() {
                            stderr_stream.pending = false;
                            if ok != 0 && bytes > 0 {
                                let n = bytes as usize;
                                let chunk = stderr_stream.buf[..n].to_vec();
                                stderr_stream.push_chunk(&chunk);
                                stderr_stream.issue_read();
                            } else {
                                stderr_stream.closed = true;
                            }
                        }
                    }
                    JOB_KEY => {
                        let pid = ov_ptr as usize as u32;
                        match bytes {
                            JOB_OBJECT_MSG_NEW_PROCESS => {
                                if pid != 0 && pid != primary_pid {
                                    live_helpers.insert(pid);
                                }
                            }
                            JOB_OBJECT_MSG_EXIT_PROCESS
                            | JOB_OBJECT_MSG_ABNORMAL_EXIT_PROCESS => {
                                if pid == primary_pid {
                                    primary_exited = true;
                                    primary_exit_at.get_or_insert_with(Instant::now);
                                } else {
                                    live_helpers.remove(&pid);
                                }
                            }
                            JOB_OBJECT_MSG_ACTIVE_PROCESS_ZERO => {
                                job_empty = true;
                                live_helpers.clear();
                                if !primary_exited {
                                    primary_exited = true;
                                    primary_exit_at.get_or_insert_with(Instant::now);
                                }
                            }
                            _ => {}
                        }
                    }
                    _ => {
                        if ok == 0 && ov_ptr.is_null() {
                            let err = GetLastError();
                            if err != WAIT_TIMEOUT
                                && err != ERROR_BROKEN_PIPE
                                && err != ERROR_NO_DATA
                                && err != ERROR_PIPE_NOT_CONNECTED
                                && err != ERROR_OPERATION_ABORTED
                            {
                                break;
                            }
                        }
                    }
                }
            }

            if timed_out || cancelled {
                if !h_job.is_null() && job_assigned {
                    TerminateJobObject(h_job, 1);
                } else {
                    TerminateProcess(process_info.hProcess, 1);
                }
                WaitForSingleObject(process_info.hProcess, 500);
            } else {
                WaitForSingleObject(process_info.hProcess, 500);
            }

            let mut exit_code: u32 = 1;
            GetExitCodeProcess(process_info.hProcess, &mut exit_code);

            // Drain any remaining buffered pipe completions briefly after TerminateJobObject
            // so buffered final bytes arrive before cancelling outstanding I/O.
            let drain_end = Instant::now() + Duration::from_millis(100);
            while (stdout_stream.pending || stderr_stream.pending) && Instant::now() < drain_end {
                let mut bytes: u32 = 0;
                let mut key: usize = 0;
                let mut ov_ptr: *mut OVERLAPPED = null_mut();
                let ok = GetQueuedCompletionStatus(iocp, &mut bytes, &mut key, &mut ov_ptr, 15);
                if ov_ptr.is_null() && ok == 0 {
                    break;
                }
                match key {
                    STDOUT_KEY if !ov_ptr.is_null() => {
                        stdout_stream.pending = false;
                        if ok != 0 && bytes > 0 {
                            let chunk = stdout_stream.buf[..bytes as usize].to_vec();
                            stdout_stream.push_chunk(&chunk);
                            stdout_stream.issue_read();
                        } else {
                            stdout_stream.closed = true;
                        }
                    }
                    STDERR_KEY if !ov_ptr.is_null() => {
                        stderr_stream.pending = false;
                        if ok != 0 && bytes > 0 {
                            let chunk = stderr_stream.buf[..bytes as usize].to_vec();
                            stderr_stream.push_chunk(&chunk);
                            stderr_stream.issue_read();
                        } else {
                            stderr_stream.closed = true;
                        }
                    }
                    _ => {}
                }
            }

            // Ensure no in-flight OVERLAPPED points into `PipeStream` before dropping it.
            if stdout_stream.pending {
                CancelIoEx(stdout_stream.handle, &stdout_stream.ov);
            }
            if stderr_stream.pending {
                CancelIoEx(stderr_stream.handle, &stderr_stream.ov);
            }
            let cancel_end = Instant::now() + Duration::from_millis(100);
            while (stdout_stream.pending || stderr_stream.pending) && Instant::now() < cancel_end {
                let mut bytes: u32 = 0;
                let mut key: usize = 0;
                let mut ov_ptr: *mut OVERLAPPED = null_mut();
                let _ = GetQueuedCompletionStatus(iocp, &mut bytes, &mut key, &mut ov_ptr, 10);
                if key == STDOUT_KEY && !ov_ptr.is_null() {
                    stdout_stream.pending = false;
                } else if key == STDERR_KEY && !ov_ptr.is_null() {
                    stderr_stream.pending = false;
                } else if ov_ptr.is_null() {
                    break;
                }
            }

            close(stdout_stream.handle);
            close(stderr_stream.handle);
            close(h_job);
            close(process_info.hThread);
            close(process_info.hProcess);
            close(iocp);

            if stdout_stream.truncated {
                crate::encoding::trim_truncated_utf8_tail(&mut stdout_stream.collected);
            }
            if stderr_stream.truncated {
                crate::encoding::trim_truncated_utf8_tail(&mut stderr_stream.collected);
            }

            Ok(HiddenOutput {
                code: if timed_out || cancelled {
                    None
                } else {
                    Some(exit_code as i32)
                },
                stdout: stdout_stream.collected,
                stderr: stderr_stream.collected,
                timed_out,
                reaped_helpers,
            })
        }
    }

    pub(super) fn detect_volume_fs(path: &Path) -> Option<String> {
        let probe_target = if path.exists() {
            path.to_path_buf()
        } else {
            let mut cur = Some(path);
            let mut found = None;
            while let Some(p) = cur {
                if p.exists() {
                    found = Some(p.to_path_buf());
                    break;
                }
                cur = p.parent();
            }
            found?
        };

        let wide_path = wide(probe_target.as_os_str());
        let mut volume_root = [0u16; 260];
        let mut fs_name = [0u16; 64];

        unsafe {
            if GetVolumePathNameW(
                wide_path.as_ptr(),
                volume_root.as_mut_ptr(),
                volume_root.len() as u32,
            ) == 0
            {
                return None;
            }
            if GetVolumeInformationW(
                volume_root.as_ptr(),
                null_mut(),
                0,
                null_mut(),
                null_mut(),
                null_mut(),
                fs_name.as_mut_ptr(),
                fs_name.len() as u32,
            ) == 0
            {
                return None;
            }
        }

        let len = fs_name
            .iter()
            .position(|&c| c == 0)
            .unwrap_or(fs_name.len());
        let name = String::from_utf16_lossy(&fs_name[..len]);
        if name.is_empty() {
            None
        } else {
            Some(name)
        }
    }

    #[cfg(test)]
    pub(super) fn build_windows_environment_block(
        base: Vec<(String, String)>,
        extra_env: &[(&str, &str)],
    ) -> Vec<u16> {
        build_windows_environment_block_with_strips(base, extra_env, &[])
    }

    #[cfg(test)]
    pub(super) fn build_windows_environment_block_with_strips(
        base: Vec<(String, String)>,
        extra_env: &[(&str, &str)],
        strip_keys: &[&str],
    ) -> Vec<u16> {
        let mut merged: BTreeMap<String, (String, String)> = BTreeMap::new();
        for (key, value) in base {
            let clean_key: String = key.chars().filter(|&ch| ch != '\0').collect();
            if clean_key.is_empty() {
                continue;
            }
            let clean_val: String = value.chars().filter(|&ch| ch != '\0').collect();
            merged.insert(clean_key.to_uppercase(), (clean_key, clean_val));
        }
        apply_env_overrides(&mut merged, extra_env, strip_keys);
        encode_sorted_entries_to_utf16(&merged)
    }

    pub(super) fn spawn_streaming_with_env(
        program: &Path,
        args: &[&str],
        cwd: Option<&Path>,
        extra_env: &[(&str, &str)],
        strip_keys: &[&str],
    ) -> io::Result<super::HiddenChild> {
        let resolved = resolve_program_cached(program, extra_env);
        let effective_env = with_python_utf8_defaults(&resolved, extra_env, strip_keys);
        let mut env_block = build_cached_env_block(&effective_env, strip_keys);

        unsafe {
            let mut attributes = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: null_mut(),
                bInheritHandle: 1,
            };

            let (mut stdin_read, mut stdin_write): (HANDLE, HANDLE) = (null_mut(), null_mut());
            let (mut stdout_read, mut stdout_write): (HANDLE, HANDLE) = (null_mut(), null_mut());
            let (mut stderr_read, mut stderr_write): (HANDLE, HANDLE) = (null_mut(), null_mut());

            if CreatePipe(&mut stdin_read, &mut stdin_write, &mut attributes, 0) == 0 {
                return Err(io::Error::last_os_error());
            }
            if CreatePipe(&mut stdout_read, &mut stdout_write, &mut attributes, 0) == 0 {
                close(stdin_read);
                close(stdin_write);
                return Err(io::Error::last_os_error());
            }
            if CreatePipe(&mut stderr_read, &mut stderr_write, &mut attributes, 0) == 0 {
                close(stdin_read);
                close(stdin_write);
                close(stdout_read);
                close(stdout_write);
                return Err(io::Error::last_os_error());
            }

            SetHandleInformation(stdin_write, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(stdout_read, HANDLE_FLAG_INHERIT, 0);
            SetHandleInformation(stderr_read, HANDLE_FLAG_INHERIT, 0);

            let inherit_list = [stdin_read, stdout_write, stderr_write];
            let mut attr_list = match ProcThreadAttrList::with_handle_list(&inherit_list) {
                Ok(list) => list,
                Err(e) => {
                    close(stdin_read);
                    close(stdin_write);
                    close(stdout_read);
                    close(stdout_write);
                    close(stderr_read);
                    close(stderr_write);
                    return Err(e);
                }
            };

            let startup = STARTUPINFOEXW {
                StartupInfo: STARTUPINFOW {
                    cb: std::mem::size_of::<STARTUPINFOEXW>() as u32,
                    dwFlags: STARTF_USESHOWWINDOW | STARTF_USESTDHANDLES,
                    wShowWindow: SW_HIDE,
                    hStdInput: stdin_read,
                    hStdOutput: stdout_write,
                    hStdError: stderr_write,
                    ..std::mem::zeroed()
                },
                lpAttributeList: attr_list.as_mut_ptr(),
            };

            let mut line = command_line(&resolved, args);
            let mut process_info: PROCESS_INFORMATION = std::mem::zeroed();
            let cwd_wide = cwd.map(|c| wide(c.as_os_str()));
            let cwd_ptr = cwd_wide.as_ref().map(|w| w.as_ptr()).unwrap_or(null());

            let created = CreateProcessW(
                null(),
                line.as_mut_ptr(),
                null_mut(),
                null_mut(),
                1,
                CREATE_NEW_CONSOLE
                    | CREATE_UNICODE_ENVIRONMENT
                    | CREATE_SUSPENDED
                    | EXTENDED_STARTUPINFO_PRESENT,
                env_block.as_mut_ptr() as *mut c_void,
                cwd_ptr,
                &startup as *const STARTUPINFOEXW as *const STARTUPINFOW,
                &mut process_info,
            );

            close(stdin_read);
            close(stdout_write);
            close(stderr_write);

            if created == 0 {
                let error = io::Error::last_os_error();
                close(stdin_write);
                close(stdout_read);
                close(stderr_read);
                return Err(error);
            }

            let h_job = create_kill_on_close_job(None);
            if !h_job.is_null() && AssignProcessToJobObject(h_job, process_info.hProcess) == 0 {
                close(h_job);
                ResumeThread(process_info.hThread);
                use std::os::windows::io::{FromRawHandle, RawHandle};
                return Ok(super::HiddenChild {
                    pid: process_info.dwProcessId,
                    h_process: process_info.hProcess,
                    h_thread: process_info.hThread,
                    h_job: null_mut(),
                    stdin: Some(Box::new(std::fs::File::from_raw_handle(stdin_write as RawHandle))),
                    stdout: Some(Box::new(std::fs::File::from_raw_handle(stdout_read as RawHandle))),
                    stderr: Some(Box::new(std::fs::File::from_raw_handle(stderr_read as RawHandle))),
                });
            }

            ResumeThread(process_info.hThread);

            use std::os::windows::io::{FromRawHandle, RawHandle};
            let stdin_file = std::fs::File::from_raw_handle(stdin_write as RawHandle);
            let stdout_file = std::fs::File::from_raw_handle(stdout_read as RawHandle);
            let stderr_file = std::fs::File::from_raw_handle(stderr_read as RawHandle);

            Ok(super::HiddenChild {
                pid: process_info.dwProcessId,
                h_process: process_info.hProcess,
                h_thread: process_info.hThread,
                h_job,
                stdin: Some(Box::new(stdin_file)),
                stdout: Some(Box::new(stdout_file)),
                stderr: Some(Box::new(stderr_file)),
            })
        }
    }
}

#[cfg(not(windows))]
mod portable_impl {
    use super::HiddenOutput;
    use std::io::{self, Read};
    use std::path::Path;
    use std::process::{Command, Stdio};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{Duration, Instant};

    const MAX_OUTPUT_BYTES: usize = 16 * 1024 * 1024;

    fn read_capped<R: Read>(mut reader: R) -> (Vec<u8>, bool) {
        let mut collected = Vec::new();
        let mut buf = [0u8; 8192];
        let mut truncated = false;
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let remaining = MAX_OUTPUT_BYTES.saturating_sub(collected.len());
                    if remaining > 0 {
                        let take = n.min(remaining);
                        collected.extend_from_slice(&buf[..take]);
                        if take < n {
                            truncated = true;
                        }
                    } else {
                        truncated = true;
                    }
                }
            }
        }
        (collected, truncated)
    }

    pub(super) fn run_in_dir_with_env(
        program: &Path,
        args: &[&str],
        cwd: Option<&Path>,
        extra_env: &[(&str, &str)],
        timeout: Duration,
        cancel: Option<&Arc<AtomicBool>>,
    ) -> io::Result<HiddenOutput> {
        let mut cmd = Command::new(program);
        cmd.args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }
        if std::env::var_os("AGY_CLI_DISABLE_AUTO_UPDATE").is_none() {
            cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
        }
        if super::is_python_program(program) {
            if !extra_env.iter().any(|(k, _)| k.eq_ignore_ascii_case("PYTHONUTF8"))
                && std::env::var_os("PYTHONUTF8").is_none()
            {
                cmd.env("PYTHONUTF8", "1");
            }
            if !extra_env
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("PYTHONIOENCODING"))
                && std::env::var_os("PYTHONIOENCODING").is_none()
            {
                cmd.env("PYTHONIOENCODING", "utf-8");
            }
        }
        for &(key, value) in extra_env {
            if !key.trim().is_empty() {
                cmd.env(key, value);
            }
        }
        let mut child = cmd.spawn()?;
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdout_handle = std::thread::spawn(move || {
            stdout_pipe.map(read_capped).unwrap_or_default()
        });
        let stderr_handle = std::thread::spawn(move || {
            stderr_pipe.map(read_capped).unwrap_or_default()
        });

        let started = Instant::now();
        let mut timed_out = false;
        let mut cancelled = false;
        let status = loop {
            if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
                let _ = child.kill();
                cancelled = true;
                break child.wait()?;
            }
            if let Some(st) = child.try_wait()? {
                break st;
            }
            if started.elapsed() > timeout {
                let _ = child.kill();
                timed_out = true;
                break child.wait()?;
            }
            std::thread::sleep(Duration::from_millis(25));
        };

        let (mut stdout, stdout_trunc) = stdout_handle.join().unwrap_or_default();
        let (mut stderr, stderr_trunc) = stderr_handle.join().unwrap_or_default();
        if stdout_trunc {
            crate::encoding::trim_truncated_utf8_tail(&mut stdout);
        }
        if stderr_trunc {
            crate::encoding::trim_truncated_utf8_tail(&mut stderr);
        }

        Ok(HiddenOutput {
            code: if timed_out || cancelled {
                None
            } else {
                status.code()
            },
            stdout,
            stderr,
            timed_out,
            reaped_helpers: 0,
        })
    }

    pub(super) fn spawn_streaming_with_env(
        program: &Path,
        args: &[&str],
        cwd: Option<&Path>,
        extra_env: &[(&str, &str)],
        strip_keys: &[&str],
    ) -> io::Result<super::HiddenChild> {
        let mut cmd = Command::new(program);
        cmd.args(args);
        if let Some(dir) = cwd {
            cmd.current_dir(dir);
        }
        cmd.env("AGY_CLI_DISABLE_AUTO_UPDATE", "true");
        if super::is_python_program(program) {
            if !extra_env.iter().any(|(k, _)| k.eq_ignore_ascii_case("PYTHONUTF8"))
                && !strip_keys.iter().any(|k| k.eq_ignore_ascii_case("PYTHONUTF8"))
                && std::env::var_os("PYTHONUTF8").is_none()
            {
                cmd.env("PYTHONUTF8", "1");
            }
            if !extra_env
                .iter()
                .any(|(k, _)| k.eq_ignore_ascii_case("PYTHONIOENCODING"))
                && !strip_keys
                    .iter()
                    .any(|k| k.eq_ignore_ascii_case("PYTHONIOENCODING"))
                && std::env::var_os("PYTHONIOENCODING").is_none()
            {
                cmd.env("PYTHONIOENCODING", "utf-8");
            }
        }
        for &(key, value) in extra_env {
            if !key.trim().is_empty() {
                cmd.env(key, value);
            }
        }
        for &strip_key in strip_keys {
            if !strip_key.trim().is_empty() {
                cmd.env_remove(strip_key.trim());
            }
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn()?;
        let stdin = child
            .stdin
            .take()
            .map(|s| Box::new(s) as Box<dyn std::io::Write + Send>);
        let stdout = child
            .stdout
            .take()
            .map(|s| Box::new(s) as Box<dyn std::io::Read + Send>);
        let stderr = child
            .stderr
            .take()
            .map(|s| Box::new(s) as Box<dyn std::io::Read + Send>);
        Ok(super::HiddenChild {
            child,
            stdin,
            stdout,
            stderr,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::Ordering;

    #[cfg(windows)]
    #[test]
    fn captures_stdout_and_exit_code_without_a_visible_console() {
        let out = run(
            Path::new("cmd.exe"),
            &["/c", "echo kite-hidden-exec"],
            Duration::from_secs(10),
        )
        .expect("hidden exec should start");
        assert!(out.success(), "unexpected output: {:?}", out);
        assert!(out.stdout_lossy().contains("kite-hidden-exec"));
        assert!(out.stdout_smart().text.contains("kite-hidden-exec"));
    }

    #[cfg(windows)]
    #[test]
    fn reports_non_zero_exit_codes() {
        let out = run(
            Path::new("cmd.exe"),
            &["/c", "exit 7"],
            Duration::from_secs(10),
        )
        .expect("hidden exec should start");
        assert_eq!(out.code, Some(7));
        assert!(!out.success());
    }

    #[cfg(windows)]
    #[test]
    fn kills_processes_that_run_past_the_timeout() {
        let out = run(
            Path::new("powershell.exe"),
            &["-NoProfile", "-Command", "Start-Sleep -Seconds 30"],
            Duration::from_millis(600),
        )
        .expect("hidden exec should start");
        assert!(out.timed_out);
        assert_eq!(out.code, None);
    }

    #[cfg(windows)]
    #[test]
    fn cooperative_cancel_aborts_running_process_promptly() {
        let cancel = Arc::new(AtomicBool::new(false));
        let cancel_trigger = Arc::clone(&cancel);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(150));
            cancel_trigger.store(true, Ordering::Relaxed);
        });
        let started = std::time::Instant::now();
        let out = run_in_dir_with_env(
            Path::new("powershell.exe"),
            &["-NoProfile", "-Command", "Start-Sleep -Seconds 30"],
            None,
            &[],
            Duration::from_secs(20),
            Some(&cancel),
        )
        .expect("run_in_dir_with_env should start");
        let elapsed = started.elapsed();
        assert_eq!(out.code, None);
        assert!(!out.timed_out);
        assert!(elapsed < Duration::from_secs(4), "took {elapsed:?}");
    }

    #[cfg(windows)]
    #[test]
    fn streaming_child_captures_output() {
        use std::io::Read;
        let mut child = spawn_streaming(
            Path::new("cmd.exe"),
            &["/c", "echo streaming-test-ok"],
            None,
        )
        .expect("streaming child should start");
        let mut text = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            stdout.read_to_string(&mut text).unwrap();
        }
        let code = child.wait().unwrap();
        assert_eq!(code, 0);
        assert!(text.contains("streaming-test-ok"));
    }

    #[cfg(windows)]
    #[test]
    fn streaming_reap_descendants_prevents_pipe_join_hang() {
        use std::io::Read;
        let mut child = spawn_streaming(
            Path::new("powershell.exe"),
            &[
                "-NoProfile",
                "-Command",
                "Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 20 127.0.0.1 >nul' -WindowStyle Hidden; Write-Output 'primary-done'",
            ],
            None,
        )
        .expect("streaming powershell should start");
        let mut stdout = child.stdout.take().expect("stdout");
        let reader_thread = std::thread::spawn(move || {
            let mut buf = String::new();
            let _ = stdout.read_to_string(&mut buf);
            buf
        });
        let code = child.wait().expect("wait primary");
        assert_eq!(code, 0);
        let started = std::time::Instant::now();
        child.reap_descendants();
        let text = reader_thread.join().expect("reader thread should join");
        let elapsed = started.elapsed();
        assert!(text.contains("primary-done"), "got: {text:?}");
        assert!(elapsed < Duration::from_secs(3), "join waited {elapsed:?}");
    }

    #[cfg(windows)]
    #[test]
    fn windows_environment_block_overrides_case_insensitively_and_sorts() {
        let base = vec![
            ("Path".to_string(), r"C:\Windows\System32".to_string()),
            ("FOO_BAR".to_string(), "1".to_string()),
            ("FOOBAZ".to_string(), "2".to_string()),
            ("Z_KEEP".to_string(), "1".to_string()),
        ];
        let block = super::windows_impl::build_windows_environment_block(
            base,
            &[
                ("PATH", r"C:\Kite\bin;C:\Windows\System32"),
                ("KITE_DISPATCH", "1"),
            ],
        );
        assert!(block.ends_with(&[0, 0]));
        let decoded = String::from_utf16_lossy(&block);
        let entries: Vec<&str> = decoded
            .split('\0')
            .filter(|entry| !entry.is_empty())
            .collect();
        assert_eq!(
            entries,
            vec![
                "AGY_CLI_DISABLE_AUTO_UPDATE=true",
                "FOOBAZ=2",
                "FOO_BAR=1",
                "KITE_DISPATCH=1",
                r"PATH=C:\Kite\bin;C:\Windows\System32",
                "Z_KEEP=1",
            ]
        );
    }

    #[cfg(windows)]
    #[test]
    fn spawn_streaming_with_env_injects_vars_without_mutating_parent_env() {
        use std::io::Read;
        let sentinel_key = "KITE_TEST_CHILD_ONLY_SENTINEL";
        assert!(
            std::env::var_os(sentinel_key).is_none(),
            "test expects sentinel var to be absent in parent"
        );
        let mut child = spawn_streaming_with_env(
            Path::new("cmd.exe"),
            &["/c", "echo %KITE_TEST_CHILD_ONLY_SENTINEL%"],
            None,
            &[(sentinel_key, "child-scoped-value-42")],
        )
        .expect("streaming child with env should start");
        let mut text = String::new();
        if let Some(mut stdout) = child.stdout.take() {
            stdout.read_to_string(&mut text).unwrap();
        }
        let code = child.wait().unwrap();
        assert_eq!(code, 0);
        assert!(text.contains("child-scoped-value-42"), "got stdout: {text:?}");
        assert!(
            std::env::var_os(sentinel_key).is_none(),
            "child extra_env must never mutate parent process environment"
        );
    }

    #[cfg(windows)]
    #[test]
    fn job_object_kills_descendant_process_tree_on_kill() {
        use std::io::{BufRead, BufReader};

        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut std::ffi::c_void;
        }
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;

        fn is_pid_alive(pid: u32) -> bool {
            unsafe {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if h.is_null() {
                    return false;
                }
                let mut code: u32 = 0;
                let ok = windows_impl::GetExitCodeProcess(h, &mut code);
                windows_impl::close(h);
                ok != 0 && code == STILL_ACTIVE
            }
        }

        let mut child = spawn_streaming(
            Path::new("powershell.exe"),
            &[
                "-NoProfile",
                "-Command",
                "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 30 127.0.0.1 >nul' -PassThru -WindowStyle Hidden; Write-Output ('CHILD_PID=' + $p.Id); Start-Sleep -Seconds 30",
            ],
            None,
        )
        .expect("streaming powershell should start");

        let stdout = child.stdout.take().expect("stdout pipe");
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let mut descendant_pid: Option<u32> = None;
        while reader.read_line(&mut line).unwrap_or(0) > 0 {
            if let Some(rest) = line.trim().strip_prefix("CHILD_PID=") {
                descendant_pid = rest.trim().parse::<u32>().ok();
                break;
            }
            line.clear();
        }
        let descendant_pid = descendant_pid.expect("should report spawned descendant PID");
        assert!(is_pid_alive(descendant_pid), "descendant should be alive before kill()");

        child.kill().expect("kill should succeed");
        let _ = child.wait();

        let deadline = std::time::Instant::now() + Duration::from_secs(3);
        while is_pid_alive(descendant_pid) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            !is_pid_alive(descendant_pid),
            "descendant process (pid {descendant_pid}) survived HiddenChild::kill() — Job Object cleanup missing"
        );
    }

    #[cfg(windows)]
    #[test]
    fn run_kills_leaked_descendant_holding_stdout_pipe_on_exit() {
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> *mut std::ffi::c_void;
        }
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        const STILL_ACTIVE: u32 = 259;

        fn is_pid_alive(pid: u32) -> bool {
            unsafe {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if h.is_null() {
                    return false;
                }
                let mut code: u32 = 0;
                let ok = windows_impl::GetExitCodeProcess(h, &mut code);
                windows_impl::close(h);
                ok != 0 && code == STILL_ACTIVE
            }
        }

        let started = std::time::Instant::now();
        let out = run(
            Path::new("powershell.exe"),
            &[
                "-NoProfile",
                "-Command",
                "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 10 127.0.0.1 >nul' -PassThru -WindowStyle Hidden; Write-Output ('CHILD_PID=' + $p.Id)",
            ],
            Duration::from_secs(15),
        )
        .expect("hidden_exec::run should succeed");
        let elapsed = started.elapsed();

        let stdout = out.stdout_lossy();
        let descendant_pid = stdout
            .lines()
            .find_map(|line| line.trim().strip_prefix("CHILD_PID="))
            .and_then(|v| v.trim().parse::<u32>().ok())
            .expect("should report spawned descendant PID");

        assert!(out.success(), "main powershell exited cleanly: {out:?}");
        assert!(
            out.reaped_helpers > 0,
            "expected reaped_helpers > 0, got {:?}",
            out
        );
        assert!(
            elapsed < Duration::from_secs(6),
            "hidden_exec::run waited {elapsed:?} for leaked descendant (pid {descendant_pid})"
        );
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        while is_pid_alive(descendant_pid) && std::time::Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        assert!(
            !is_pid_alive(descendant_pid),
            "leaked descendant (pid {descendant_pid}) survived hidden_exec::run()"
        );
    }

    #[cfg(windows)]
    #[test]
    fn run_in_dir_uses_requested_working_directory_and_wraps_batch_or_npm_commands() {
        let unique_suffix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "kite-hidden-cwd-{}-{}",
            std::process::id(),
            unique_suffix
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let out = run_in_dir(
            Path::new("cmd.exe"),
            &["/c", "cd"],
            Some(&dir),
            Duration::from_secs(10),
        )
        .expect("run_in_dir should succeed");
        assert!(out.success());
        let reported = out.stdout_lossy().trim().to_string();
        let canon_dir = dir.canonicalize().unwrap_or_else(|_| dir.clone());
        let canon_rep = Path::new(&reported)
            .canonicalize()
            .unwrap_or_else(|_| std::path::PathBuf::from(&reported));
        assert_eq!(canon_rep, canon_dir);
        let _ = std::fs::remove_dir_all(&dir);

        assert!(windows_impl::needs_cmd_wrapper(Path::new("npx")));
        assert!(windows_impl::needs_cmd_wrapper(Path::new("npm")));
        assert!(windows_impl::needs_cmd_wrapper(Path::new("C:\\tools\\claude.cmd")));
        assert!(windows_impl::needs_cmd_wrapper(Path::new("script.BAT")));
        assert!(!windows_impl::needs_cmd_wrapper(Path::new("git.exe")));
        assert!(!windows_impl::needs_cmd_wrapper(Path::new("cargo")));

        let cmd_utf16 = windows_impl::command_line(Path::new("npx"), &["tsc", "--noEmit"]);
        let decoded = String::from_utf16_lossy(&cmd_utf16);
        assert!(
            decoded.starts_with("cmd.exe /d /s /c \"npx tsc --noEmit\""),
            "got: {decoded}"
        );
    }

    #[cfg(windows)]
    #[test]
    fn cmd_shim_escapes_percent_vars_and_path_cache_tracks_shadowing() {
        let unique_suffix = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "kite-exec-path-cmd-{}-{}",
            std::process::id(),
            unique_suffix
        ));
        let dir_a = root.join("a");
        let dir_b = root.join("b");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();

        let cmd_b = dir_b.join("echo-raw.cmd");
        std::fs::write(&cmd_b, "@echo off\r\necho %~1\r\n").unwrap();

        let path_val = format!("{};{}", dir_a.display(), dir_b.display());
        let resolved_first = windows_impl::resolve_program_cached(
            Path::new("echo-raw"),
            &[("PATH", path_val.as_str())],
        );
        assert!(
            resolved_first
                .to_string_lossy()
                .eq_ignore_ascii_case(&cmd_b.to_string_lossy()),
            "expected {:?} to match {:?}",
            resolved_first,
            cmd_b
        );

        // Execute the .cmd shim with a literal %PATH% argument and verify it is NOT expanded.
        let out = run_in_dir_with_env(
            Path::new("echo-raw"),
            &["%PATH%"],
            Some(&root),
            &[("PATH", path_val.as_str())],
            Duration::from_secs(10),
            None,
        )
        .expect("cmd shim run should succeed");
        assert!(out.success(), "cmd shim failed: {:?}", out);
        assert_eq!(out.stdout_lossy().trim(), "%PATH%");

        // Now drop a shadowing binary in `dir_a` and verify `PATH_CACHE` invalidates via mtime.
        std::thread::sleep(Duration::from_millis(25));
        let cmd_a = dir_a.join("echo-raw.cmd");
        std::fs::write(&cmd_a, "@echo off\r\necho shadowed\r\n").unwrap();
        let resolved_second = windows_impl::resolve_program_cached(
            Path::new("echo-raw"),
            &[("PATH", path_val.as_str())],
        );
        assert!(
            resolved_second
                .to_string_lossy()
                .eq_ignore_ascii_case(&cmd_a.to_string_lossy()),
            "expected {:?} to match {:?}",
            resolved_second,
            cmd_a
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[test]
    fn detect_volume_fs_returns_filesystem_for_workspace_path() {
        let fs = detect_volume_fs(&std::env::temp_dir());
        assert!(fs.is_some(), "expected detected filesystem name on Windows");
    }

    #[cfg(windows)]
    #[test]
    fn run_shell_command_with_env_executes_and_passes_env() {
        let out = run_shell_command_with_env(
            "echo %KITE_SHELL_TEST_ENV%",
            None,
            &[("KITE_SHELL_TEST_ENV", "shell-ok-99")],
            Duration::from_secs(10),
            None,
        )
        .expect("shell command should run");
        assert!(out.success(), "unexpected output: {:?}", out);
        assert_eq!(out.stdout_lossy().trim(), "shell-ok-99");
    }
}
