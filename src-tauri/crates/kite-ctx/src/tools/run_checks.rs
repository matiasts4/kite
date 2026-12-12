//! Parallel build/lint/test runner (`kite_run_checks`) with Windows native exec optimizations.

use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::cmd_filters::{filter_command_output, normalize_bin_name};
use crate::ledger::LedgerEventInput;
use crate::output_budget::{
    compact_failure_output, fit_sections_to_byte_budget, slice_utf8_prefix,
    summarize_passing_output, truncate_utf8_head_tail, DEFAULT_INLINE_MAX_BYTES,
    FAILURE_HEAD_RATIO, GENERAL_HEAD_RATIO,
};
use crate::tokens::estimate_tokens;

const MAX_COMMANDS: usize = 12;
const DEFAULT_CONCURRENCY: usize = 4;
const SWARM_DEFAULT_CONCURRENCY: usize = 2;
const MAX_CONCURRENCY: usize = 8;
const DEFAULT_TIMEOUT_SEC: u64 = 60;
const MAX_TIMEOUT_SEC: u64 = 150;
const SHARED_CALL_BUDGET_SEC: u64 = 150;
const MIN_MAX_BYTES: usize = 500;
const MAX_SECTION_NAME_BYTES: usize = 120;
const HEAVY_LOCK_POLL_MS: u64 = 150;
const HEAVY_LOCK_MAX_WAIT_SEC: u64 = 120;
const HEAVY_LOCK_STALE_SEC: u64 = 600;

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const SHELL_METACHARS: &[char] = &[
    '|', '&', ';', '>', '<', '`', '$', '(', ')', '\n', '\r', '\0',
];

const SAFE_POWERSHELL_UNWRAP_BINS: &[&str] = &[
    "git",
    "rg",
    "cargo",
    "rustc",
    "rustfmt",
    "rustup",
    "clippy-driver",
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "bun",
    "node",
    "deno",
    "corepack",
    "python",
    "python3",
    "pip",
    "pip3",
    "pytest",
    "ruff",
    "mypy",
    "uv",
    "poetry",
    "flake8",
    "black",
    "isort",
    "pyright",
    "go",
    "gofmt",
    "golangci-lint",
    "tsc",
    "vitest",
    "jest",
    "eslint",
    "prettier",
    "playwright",
    "biome",
    "oxlint",
    "swc",
    "esbuild",
    "vite",
    "turbo",
    "nx",
    "docker",
    "gh",
    "kubectl",
    "helm",
    "terraform",
    "kite",
    "dotnet",
    "mvn",
    "gradle",
    "make",
    "cmake",
    "ctest",
    "ninja",
    "bazel",
    "fd",
    "bat",
    "jq",
    "just",
    "which",
    "where",
];

#[cfg(windows)]
const WINDOWS_SHIM_BINS: &[&str] = &[
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "corepack",
    "tsc",
    "vitest",
    "jest",
    "eslint",
    "prettier",
    "playwright",
    "mvn",
    "gradle",
    "where",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct CheckCommandItem {
    #[serde(default)]
    pub name: Option<String>,
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_sec: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct RunChecksRequest {
    #[serde(default)]
    pub cwd: Option<String>,
    pub commands: Vec<CheckCommandItem>,
    #[serde(default)]
    pub concurrency: Option<usize>,
    #[serde(default)]
    pub timeout_sec: Option<u64>,
    #[serde(default)]
    pub output_mode: Option<String>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
    #[serde(default)]
    pub fresh: Option<bool>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CheckCommandResult {
    pub name: String,
    pub command: String,
    pub exit_code: i32,
    pub timed_out: bool,
    pub elapsed_ms: u64,
    pub raw_bytes: usize,
    pub output: String,
    pub ccr_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RunChecksResponse {
    pub text: String,
    pub passed: usize,
    pub failed: usize,
    pub results: Vec<CheckCommandResult>,
    pub raw_bytes: usize,
    pub delivered_bytes: usize,
    pub elapsed_ms: u64,
}

fn has_shell_metacharacters(s: &str) -> bool {
    s.chars().any(|ch| SHELL_METACHARS.contains(&ch))
}

fn is_safe_allowlisted_bin(bin: &str) -> bool {
    SAFE_POWERSHELL_UNWRAP_BINS.contains(&bin)
}

/// Read the next command-line token starting after leading whitespace, returning
/// `(unquoted_token, rest_slice)`.
fn next_token_with_rest(input: &str) -> Option<(String, &str)> {
    let trimmed = input.trim_start();
    if trimmed.is_empty() {
        return None;
    }

    let bytes = trimmed.as_bytes();
    let mut token = String::new();
    let mut i = 0usize;
    let mut quote: Option<u8> = None;

    while i < bytes.len() {
        let b = bytes[i];
        match quote {
            Some(b'\'') => {
                if b == b'\'' {
                    quote = None;
                    i += 1;
                } else {
                    let ch = trimmed[i..].chars().next()?;
                    token.push(ch);
                    i += ch.len_utf8();
                }
            }
            Some(b'"') => {
                if b == b'"' {
                    quote = None;
                    i += 1;
                } else if b == b'\\' && i + 1 < bytes.len() {
                    let next = bytes[i + 1];
                    if next == b'"' || next == b'\\' {
                        token.push(next as char);
                        i += 2;
                    } else {
                        token.push('\\');
                        i += 1;
                    }
                } else {
                    let ch = trimmed[i..].chars().next()?;
                    token.push(ch);
                    i += ch.len_utf8();
                }
            }
            None => {
                let ch = trimmed[i..].chars().next()?;
                if ch.is_whitespace() {
                    break;
                }
                if b == b'"' || b == b'\'' {
                    quote = Some(b);
                    i += 1;
                } else if b == b'\\' && i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    token.push('"');
                    i += 2;
                } else {
                    token.push(ch);
                    i += ch.len_utf8();
                }
            }
            Some(_) => unreachable!(),
        }
    }

    if quote.is_some() {
        return None;
    }

    Some((token, &trimmed[i..]))
}

/// Tokenize a simple single command into `(program, args)` while preserving Windows
/// path backslashes and supporting `'...'` / `"..."` quoting.
fn split_command_tokens(input: &str) -> Option<Vec<String>> {
    let mut tokens = Vec::new();
    let mut rest = input.trim();
    while !rest.is_empty() {
        let (tok, next) = next_token_with_rest(rest)?;
        tokens.push(tok);
        rest = next.trim_start();
    }
    if tokens.is_empty() {
        None
    } else {
        Some(tokens)
    }
}

/// Unwrap one layer of outer `'...'` or `"..."` if it spans the entire string cleanly.
fn unwrap_outer_quotes(raw: &str) -> Option<String> {
    let s = raw.trim();
    if s.is_empty() {
        return None;
    }
    let bytes = s.as_bytes();
    let first = bytes[0];
    if first != b'"' && first != b'\'' {
        return Some(s.to_string());
    }
    if bytes.len() < 2 || bytes[bytes.len() - 1] != first {
        return None;
    }

    if first == b'\'' {
        let inner = &s[1..s.len() - 1];
        let mut out = String::with_capacity(inner.len());
        let mut chars = inner.chars().peekable();
        while let Some(ch) = chars.next() {
            if ch == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                } else {
                    // Unescaped single quote before the end => multiple segments.
                    return None;
                }
            } else {
                out.push(ch);
            }
        }
        let trimmed = out.trim();
        return (!trimmed.is_empty()).then(|| trimmed.to_string());
    }

    // Outer double quotes.
    let inner = &s[1..s.len() - 1];
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(&next) = chars.peek() {
                if next == '"' {
                    chars.next();
                    out.push('"');
                    continue;
                }
            }
            out.push('\\');
        } else if ch == '"' {
            if chars.peek() == Some(&'"') {
                chars.next();
                out.push('"');
            } else {
                // Unescaped double quote before the end => multiple segments.
                return None;
            }
        } else {
            out.push(ch);
        }
    }
    let trimmed = out.trim();
    (!trimmed.is_empty()).then(|| trimmed.to_string())
}

/// Unwrap trivial `powershell -Command "..."` / `pwsh -c "..."` wrappers around
/// allowlisted non-shell CLI binaries when completely free of shell metacharacters.
pub fn unwrap_trivial_windows_powershell(command: &str) -> Option<String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }

    let (prog, mut rest) = next_token_with_rest(trimmed)?;
    let bin = normalize_bin_name(&prog);
    if bin != "powershell" && bin != "pwsh" {
        return None;
    }

    let mut found_command_flag = false;
    while !rest.trim_start().is_empty() {
        let (flag, next_rest) = next_token_with_rest(rest)?;
        let lower = flag.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "-noprofile" | "-nop" | "-noninteractive" | "-noni" | "-nologo" | "-nol"
        ) {
            rest = next_rest;
            continue;
        }
        if matches!(lower.as_str(), "-command" | "-c") {
            rest = next_rest;
            found_command_flag = true;
            break;
        }
        return None;
    }

    if !found_command_flag {
        return None;
    }

    let raw_inner = rest.trim();
    if raw_inner.is_empty() || has_shell_metacharacters(raw_inner) {
        return None;
    }

    let unwrapped = unwrap_outer_quotes(raw_inner)?;
    if unwrapped.is_empty() || has_shell_metacharacters(&unwrapped) {
        return None;
    }

    let (inner_prog, _) = next_token_with_rest(&unwrapped)?;
    if inner_prog.contains('=') {
        return None;
    }
    let inner_bin = normalize_bin_name(&inner_prog);
    if !is_safe_allowlisted_bin(&inner_bin) {
        return None;
    }

    Some(unwrapped)
}

/// Parse a simple single command free of shell metacharacters whose executable is a
/// native direct-exec allowlisted binary (skipping `.cmd`/`.bat` shims on Windows).
pub fn try_parse_direct_allowlisted_exec(command: &str) -> Option<(String, Vec<String>)> {
    let trimmed = command.trim();
    if trimmed.is_empty() || has_shell_metacharacters(trimmed) {
        return None;
    }

    let mut tokens = split_command_tokens(trimmed)?;
    let prog = tokens.remove(0);
    if prog.is_empty() || prog.contains('=') {
        return None;
    }

    let lower_prog = prog.to_ascii_lowercase();
    if lower_prog.ends_with(".cmd")
        || lower_prog.ends_with(".bat")
        || lower_prog.ends_with(".ps1")
    {
        return None;
    }

    let bin = normalize_bin_name(&prog);
    if !is_safe_allowlisted_bin(&bin) {
        return None;
    }

    #[cfg(windows)]
    {
        let explicit_exe = lower_prog.ends_with(".exe");
        if !explicit_exe && WINDOWS_SHIM_BINS.contains(&bin.as_str()) {
            return None;
        }
    }

    Some((prog, tokens))
}

fn decode_console_bytes(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let decoded = match std::str::from_utf8(bytes) {
        Ok(valid) => valid.to_string(),
        Err(_) => String::from_utf8_lossy(bytes).into_owned(),
    };
    decoded.strip_prefix('\u{feff}').unwrap_or(&decoded).to_string()
}

fn kill_process_tree(child: &mut Child) {
    #[cfg(windows)]
    {
        let pid = child.id();
        let mut kill_cmd = crate::hidden_command("taskkill.exe");
        kill_cmd
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null());
        let _ = kill_cmd.status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn is_swarm_or_thread_mode_env() -> bool {
    let swarm_member = std::env::var("KITE_SWARM_MEMBER")
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false);
    let thread_mode = std::env::var("KITE_THREAD_MODE")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    swarm_member || thread_mode
}

fn resolve_default_concurrency(is_swarm_or_thread_mode: bool) -> usize {
    if is_swarm_or_thread_mode {
        SWARM_DEFAULT_CONCURRENCY
    } else {
        DEFAULT_CONCURRENCY
    }
}

fn has_command_word(haystack_lower: &str, word: &str) -> bool {
    let bytes = haystack_lower.as_bytes();
    let wlen = word.len();
    let mut start = 0;
    while let Some(pos) = haystack_lower[start..].find(word) {
        let abs = start + pos;
        let before_ok = abs == 0
            || !(bytes[abs - 1].is_ascii_alphanumeric()
                || bytes[abs - 1] == b'_'
                || bytes[abs - 1] == b'-');
        let after = abs + wlen;
        let after_ok = after >= bytes.len()
            || !(bytes[after].is_ascii_alphanumeric()
                || bytes[after] == b'_'
                || bytes[after] == b'-');
        if before_ok && after_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

/// Returns `true` when `cmd` invokes a heavy build/test/typecheck tool that should
/// serialize across concurrent worktree processes via the workspace heavy-check lock.
pub fn is_heavy_check_command(cmd: &str) -> bool {
    let lower = cmd.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return false;
    }
    lower.contains("cargo ")
        || lower == "cargo"
        || lower.contains("vitest")
        || has_command_word(&lower, "tsc")
        || lower.contains("npm run build")
        || lower.contains("npm test")
        || lower.contains("verify:gate")
        || lower.contains("verify-gate.mjs")
        || lower.contains("vite build")
        || has_command_word(&lower, "rustc")
}

fn heavy_check_lock_path(canonical_workspace_root: &str) -> PathBuf {
    let hash = crate::tokens::sha256_hex(canonical_workspace_root);
    let short = &hash[..16.min(hash.len())];
    std::env::temp_dir().join(format!("kite-ctx-heavy-{short}.lock"))
}

/// RAII guard for the cross-process workspace heavy-check serialization lock.
pub struct HeavyCheckLockGuard {
    path: Option<PathBuf>,
    waited_ms: u64,
}

impl HeavyCheckLockGuard {
    /// Returns how many milliseconds were spent waiting for another process to release the lock.
    pub fn waited_ms(&self) -> u64 {
        self.waited_ms
    }

    /// Returns the acquired lock file path, if the lock was acquired.
    pub fn lock_path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

impl Drop for HeavyCheckLockGuard {
    fn drop(&mut self) {
        if let Some(path) = self.path.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// Acquires the cross-process workspace heavy-check lock when `command` invokes a heavy
/// build/test/typecheck tool (`cargo`, `vitest`, `tsc`, `verify:gate`, etc.).
/// Returns `None` for lightweight commands or when the exact same workspace lock is already
/// held by an ancestor process (`KITE_CTX_HEAVY_LOCK_PATH`), preventing nested self-deadlock.
pub fn acquire_workspace_heavy_check_lock(
    cwd: &Path,
    command: &str,
    max_wait: Duration,
) -> Option<HeavyCheckLockGuard> {
    if !is_heavy_check_command(command) {
        return None;
    }
    let canon_ws = crate::shared_ctx::canonical_git_workspace_root(cwd);
    let canon_ws_str = crate::shared_ctx::canonical_workspace_root(&canon_ws);
    let lock_path = heavy_check_lock_path(&canon_ws_str);
    if std::env::var_os("KITE_CTX_HEAVY_LOCK_PATH")
        .is_some_and(|held| Path::new(&held) == lock_path.as_path())
    {
        return None;
    }
    Some(acquire_heavy_check_lock_with_params(
        &lock_path,
        max_wait,
        Duration::from_millis(HEAVY_LOCK_POLL_MS),
        Duration::from_secs(HEAVY_LOCK_STALE_SEC),
    ))
}

fn is_pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    if pid == std::process::id() {
        return true;
    }
    #[cfg(windows)]
    {
        let output = crate::hidden_command("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH", "/FO", "CSV"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .output();
        match output {
            Ok(out) if out.status.success() => {
                let text = String::from_utf8_lossy(&out.stdout);
                let pid_token = format!("\"{pid}\"");
                text.contains(&pid_token)
            }
            _ => true,
        }
    }
    #[cfg(not(windows))]
    {
        let proc_dir = PathBuf::from(format!("/proc/{pid}"));
        if Path::new("/proc").exists() {
            return proc_dir.exists();
        }
        crate::hidden_command("kill")
            .args(["-0", &pid.to_string()])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(true)
    }
}

fn is_lock_stale(lock_path: &Path, stale_age: Duration) -> bool {
    let Ok(meta) = std::fs::metadata(lock_path) else {
        return false;
    };
    let age = meta
        .modified()
        .ok()
        .and_then(|m| m.elapsed().ok())
        .unwrap_or(Duration::ZERO);
    if age > stale_age {
        return true;
    }
    if age >= Duration::from_secs(2) {
        if let Ok(contents) = std::fs::read_to_string(lock_path) {
            if let Some(pid) = contents
                .lines()
                .find_map(|line| line.strip_prefix("pid="))
                .and_then(|raw| raw.trim().parse::<u32>().ok())
            {
                if !is_pid_alive(pid) {
                    return true;
                }
            }
        }
    }
    false
}

fn acquire_heavy_check_lock_with_params(
    lock_path: &Path,
    max_wait: Duration,
    poll_interval: Duration,
    stale_age: Duration,
) -> HeavyCheckLockGuard {
    use std::io::Write;
    let start = Instant::now();
    loop {
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(lock_path)
        {
            Ok(mut file) => {
                let now_secs = crate::store::now_unix_secs();
                let _ = writeln!(file, "pid={}\ncreated_unix={now_secs}", std::process::id());
                let _ = file.flush();
                return HeavyCheckLockGuard {
                    path: Some(lock_path.to_path_buf()),
                    waited_ms: start.elapsed().as_millis() as u64,
                };
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                if is_lock_stale(lock_path, stale_age) {
                    let _ = std::fs::remove_file(lock_path);
                    continue;
                }
                let elapsed = start.elapsed();
                if elapsed >= max_wait {
                    return HeavyCheckLockGuard {
                        path: None,
                        waited_ms: elapsed.as_millis() as u64,
                    };
                }
                let remaining = max_wait.saturating_sub(elapsed);
                std::thread::sleep(poll_interval.min(remaining));
            }
            Err(_) => {
                return HeavyCheckLockGuard {
                    path: None,
                    waited_ms: start.elapsed().as_millis() as u64,
                };
            }
        }
    }
}

struct RawExecution {
    name: String,
    command: String,
    cmd_tokens: Vec<String>,
    exit_code: i32,
    timed_out: bool,
    elapsed_ms: u64,
    stdout: String,
    stderr: String,
    raw_full: String,
}

fn combine_raw_streams(stdout: &str, stderr: &str) -> String {
    match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout.to_string(),
        (true, false) => stderr.to_string(),
        (false, false) => format!("{}\n{}", stdout.trim_end(), stderr.trim_end()),
    }
}

fn build_command_process(effective_cmd: &str, cwd: Option<&str>) -> (Command, Vec<String>) {
    let mut cmd = if let Some((prog, args)) = try_parse_direct_allowlisted_exec(effective_cmd) {
        let mut c = crate::hidden_command(&prog);
        c.args(&args);
        let mut tokens = Vec::with_capacity(1 + args.len());
        tokens.push(prog);
        tokens.extend(args);
        (c, tokens)
    } else {
        let tokens = split_command_tokens(effective_cmd)
            .unwrap_or_else(|| vec![effective_cmd.to_string()]);
        #[cfg(windows)]
        let c = {
            use std::os::windows::process::CommandExt;
            let mut shell = crate::hidden_command("cmd");
            shell.arg("/d").arg("/s").arg("/c");
            shell.raw_arg(format!("\"{effective_cmd}\""));
            shell
        };
        #[cfg(not(windows))]
        let c = {
            let mut shell = crate::hidden_command("sh");
            shell.arg("-c").arg(effective_cmd);
            shell
        };
        (c, tokens)
    };

    cmd.0
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("NO_COLOR", "1")
        .env("AGY_CLI_DISABLE_AUTO_UPDATE", "true")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.0.creation_flags(CREATE_NO_WINDOW);
    }

    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let p = Path::new(dir);
        if p.exists() {
            cmd.0.current_dir(p);
        }
    }

    cmd
}

fn run_single_command(
    item: &CheckCommandItem,
    default_cwd: Option<&str>,
    default_timeout_sec: u64,
    shared_deadline: Instant,
) -> RawExecution {
    let start = Instant::now();
    let name = item
        .name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| item.command.trim())
        .to_string();
    let effective_cwd = item.cwd.as_deref().or(default_cwd);
    let item_timeout = item
        .timeout_sec
        .unwrap_or(default_timeout_sec)
        .clamp(1, MAX_TIMEOUT_SEC);

    let now = Instant::now();
    if now >= shared_deadline {
        let msg = "skipped: shared 150s call budget exhausted".to_string();
        return RawExecution {
            name,
            command: item.command.clone(),
            cmd_tokens: Vec::new(),
            exit_code: -1,
            timed_out: true,
            elapsed_ms: 0,
            stdout: String::new(),
            stderr: msg.clone(),
            raw_full: msg,
        };
    }

    let effective_cmd = unwrap_trivial_windows_powershell(&item.command)
        .unwrap_or_else(|| item.command.trim().to_string());

    let _heavy_lock = if is_heavy_check_command(&effective_cmd) {
        let lock_dir = effective_cwd
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
        let canon_ws = crate::shared_ctx::canonical_git_workspace_root(&lock_dir);
        let canon_ws_str = crate::shared_ctx::canonical_workspace_root(&canon_ws);
        let lock_path = heavy_check_lock_path(&canon_ws_str);
        let wait_budget = Duration::from_secs(HEAVY_LOCK_MAX_WAIT_SEC)
            .min(shared_deadline.saturating_duration_since(Instant::now()));
        Some(acquire_heavy_check_lock_with_params(
            &lock_path,
            wait_budget,
            Duration::from_millis(HEAVY_LOCK_POLL_MS),
            Duration::from_secs(HEAVY_LOCK_STALE_SEC),
        ))
    } else {
        None
    };

    let now = Instant::now();
    if now >= shared_deadline {
        let msg = "skipped: shared 150s call budget exhausted".to_string();
        return RawExecution {
            name,
            command: item.command.clone(),
            cmd_tokens: Vec::new(),
            exit_code: -1,
            timed_out: true,
            elapsed_ms: 0,
            stdout: String::new(),
            stderr: msg.clone(),
            raw_full: msg,
        };
    }

    let cmd_deadline = (now + Duration::from_secs(item_timeout)).min(shared_deadline);

    let (mut proc_cmd, cmd_tokens) = build_command_process(&effective_cmd, effective_cwd);

    let mut child = match proc_cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            let msg = format!("failed to spawn command: {err}");
            return RawExecution {
                name,
                command: item.command.clone(),
                cmd_tokens,
                exit_code: -1,
                timed_out: false,
                elapsed_ms: start.elapsed().as_millis() as u64,
                stdout: String::new(),
                stderr: msg.clone(),
                raw_full: msg,
            };
        }
    };

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stdout_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        if let Some(mut pipe) = stderr_pipe {
            let _ = pipe.read_to_end(&mut buf);
        }
        buf
    });

    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if Instant::now() >= cmd_deadline {
                    timed_out = true;
                    kill_process_tree(&mut child);
                    break -1;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                kill_process_tree(&mut child);
                break -1;
            }
        }
    };

    let stdout_bytes = stdout_handle.join().unwrap_or_default();
    let stderr_bytes = stderr_handle.join().unwrap_or_default();
    let stdout = decode_console_bytes(&stdout_bytes);
    let stderr = decode_console_bytes(&stderr_bytes);
    let raw_full = combine_raw_streams(&stdout, &stderr);

    RawExecution {
        name,
        command: item.command.clone(),
        cmd_tokens,
        exit_code,
        timed_out,
        elapsed_ms: start.elapsed().as_millis() as u64,
        stdout,
        stderr,
        raw_full,
    }
}

fn collapse_passing_to_one_line(summary: &str) -> String {
    let lines: Vec<&str> = summary
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    match lines.len() {
        0 => "ok".to_string(),
        1 => lines[0].to_string(),
        n => {
            let tail = lines[n - 1];
            let extra = n - 1;
            let suffix = format!(" (+{extra} lines)");
            let max_tail = 180usize.saturating_sub(suffix.len());
            let head = slice_utf8_prefix(tail, max_tail);
            format!("{head}{suffix}")
        }
    }
}

fn format_section_label_fields(
    name: &str,
    exit_code: i32,
    timed_out: bool,
    elapsed_ms: u64,
) -> String {
    let status = if timed_out {
        "TIMEOUT".to_string()
    } else if exit_code == 0 {
        "PASS".to_string()
    } else {
        format!("FAIL exit={exit_code}")
    };
    let short_name = slice_utf8_prefix(name, MAX_SECTION_NAME_BYTES);
    format!("[{status}] {short_name} ({elapsed_ms} ms)\n")
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedCheckCommand {
    exit_code: i32,
    raw_bytes: usize,
    raw_tokens: usize,
    output: String,
    ccr_hash: Option<String>,
}

enum CommandSlot {
    Cached {
        name: String,
        command: String,
        cached: CachedCheckCommand,
    },
    Executed(RawExecution),
}

fn is_non_deterministic_timeout_or_invalid(exec: &RawExecution) -> bool {
    if exec.timed_out || exec.exit_code < 0 || exec.cmd_tokens.is_empty() || exec.command.trim().is_empty() {
        return true;
    }
    if exec.exit_code != 0 {
        let lower = exec.raw_full.to_ascii_lowercase();
        if lower.contains("etimedout")
            || lower.contains("operation timed out")
            || lower.contains("connection timed out")
            || lower.contains("shared 150s call budget exhausted")
            || lower.contains("failed to spawn command:")
        {
            return true;
        }
    }
    false
}

/// Execute up to 12 independent non-interactive shell commands in a bounded worker pool,
/// apply `cmd_filters` + `output_budget` compression, enforce `max_bytes` UTF-8 budgeting,
/// spill oversized logs to CCR, and record `SavingsLedger` telemetry.
pub fn execute_run_checks(
    engine: Option<&crate::ContextEngine>,
    req: &RunChecksRequest,
) -> RunChecksResponse {
    let overall_start = Instant::now();
    let max_bytes = req
        .max_bytes
        .unwrap_or(DEFAULT_INLINE_MAX_BYTES)
        .clamp(MIN_MAX_BYTES, DEFAULT_INLINE_MAX_BYTES);

    if req.commands.is_empty() {
        let text = "Checks: 0 passed, 0 failed (0 total)".to_string();
        let delivered_bytes = text.len();
        return RunChecksResponse {
            text,
            passed: 0,
            failed: 0,
            results: Vec::new(),
            raw_bytes: 0,
            delivered_bytes,
            elapsed_ms: overall_start.elapsed().as_millis() as u64,
        };
    }

    let capped_len = req.commands.len().min(MAX_COMMANDS);
    let items = &req.commands[..capped_len];
    let default_concurrency = resolve_default_concurrency(is_swarm_or_thread_mode_env());
    let concurrency = req
        .concurrency
        .unwrap_or(default_concurrency)
        .clamp(1, MAX_CONCURRENCY)
        .min(items.len());
    let default_timeout_sec = req
        .timeout_sec
        .unwrap_or(DEFAULT_TIMEOUT_SEC)
        .clamp(1, MAX_TIMEOUT_SEC);
    let is_full_mode = req
        .output_mode
        .as_deref()
        .map(|m| m.trim().eq_ignore_ascii_case("full"))
        .unwrap_or(false);
    let fresh = req.fresh.unwrap_or(false);
    let default_cwd = req.cwd.as_deref();
    let shared_deadline = overall_start + Duration::from_secs(SHARED_CALL_BUDGET_SEC);

    let mut fp_memo: HashMap<PathBuf, Option<(String, String, String)>> = HashMap::new();
    let mut per_cmd_cache_ctx: Vec<Option<(String, String, String)>> = Vec::with_capacity(items.len());
    let mut cached_slots: Vec<Option<CachedCheckCommand>> = vec![None; items.len()];
    let mut miss_indices: Vec<usize> = Vec::new();
    let mut cache_hit_count = 0usize;

    for (idx, item) in items.iter().enumerate() {
        let effective_cmd = unwrap_trivial_windows_powershell(&item.command)
            .unwrap_or_else(|| item.command.trim().to_string());
        let ctx_opt = if engine.is_some() && !effective_cmd.trim().is_empty() {
            let effective_cwd = item.cwd.as_deref().or(default_cwd);
            let fp_dir = effective_cwd
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
            let fp_opt = fp_memo
                .entry(fp_dir.clone())
                .or_insert_with(|| {
                    crate::shared_ctx::resolve_workspace_tree_fingerprint(&fp_dir).map(
                        |(ws_root, fingerprint)| {
                            let norm_cwd =
                                crate::shared_ctx::normalize_cwd_relative_to_worktree(&fp_dir);
                            (ws_root, fingerprint, norm_cwd)
                        },
                    )
                })
                .clone();
            fp_opt.map(|(ws_root, fingerprint, norm_cwd)| {
                let canonical_args = crate::shared_ctx::canonical_json_string(&serde_json::json!({
                    "command": effective_cmd,
                    "cwd": norm_cwd,
                    "output_mode": if is_full_mode { "full" } else { "compact" },
                    "max_bytes": max_bytes,
                }));
                (ws_root, fingerprint, canonical_args)
            })
        } else {
            None
        };

        if !fresh {
            if let (Some(eng), Some((ws_root, fingerprint, canonical_args))) = (engine, &ctx_opt) {
                if let Ok(Some(entry)) = eng.shared().get_tool_cache(
                    ws_root,
                    fingerprint,
                    "kite_run_check",
                    canonical_args,
                ) {
                    if let Ok(cached) =
                        serde_json::from_str::<CachedCheckCommand>(&entry.compressed_output)
                    {
                        cached_slots[idx] = Some(cached);
                        cache_hit_count += 1;
                        per_cmd_cache_ctx.push(ctx_opt);
                        continue;
                    }
                }
            }
        }

        per_cmd_cache_ctx.push(ctx_opt);
        miss_indices.push(idx);
    }

    let exec_slots: Vec<Mutex<Option<RawExecution>>> =
        (0..items.len()).map(|_| Mutex::new(None)).collect();

    if !miss_indices.is_empty() {
        let next_miss = AtomicUsize::new(0);
        let worker_count = concurrency.min(miss_indices.len());
        std::thread::scope(|scope| {
            for _ in 0..worker_count {
                scope.spawn(|| loop {
                    let pos = next_miss.fetch_add(1, Ordering::Relaxed);
                    if pos >= miss_indices.len() {
                        break;
                    }
                    let idx = miss_indices[pos];
                    let exec = run_single_command(
                        &items[idx],
                        default_cwd,
                        default_timeout_sec,
                        shared_deadline,
                    );
                    if let Ok(mut guard) = exec_slots[idx].lock() {
                        *guard = Some(exec);
                    }
                });
            }
        });
    }

    let slots: Vec<CommandSlot> = cached_slots
        .into_iter()
        .zip(exec_slots)
        .enumerate()
        .map(|(i, (cached_opt, exec_mutex))| {
            if let Some(cached) = cached_opt {
                let name = items[i]
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| items[i].command.trim())
                    .to_string();
                CommandSlot::Cached {
                    name,
                    command: items[i].command.clone(),
                    cached,
                }
            } else {
                let exec = exec_mutex.into_inner().ok().flatten().unwrap_or_else(|| {
                    RawExecution {
                        name: items[i].command.clone(),
                        command: items[i].command.clone(),
                        cmd_tokens: Vec::new(),
                        exit_code: -1,
                        timed_out: false,
                        elapsed_ms: 0,
                        stdout: String::new(),
                        stderr: "worker failed".to_string(),
                        raw_full: "worker failed".to_string(),
                    }
                });
                CommandSlot::Executed(exec)
            }
        })
        .collect();

    let passed = slots
        .iter()
        .filter(|s| match s {
            CommandSlot::Cached { cached, .. } => cached.exit_code == 0,
            CommandSlot::Executed(e) => !e.timed_out && e.exit_code == 0,
        })
        .count();
    let failed = slots.len() - passed;
    let total_raw_bytes: usize = slots
        .iter()
        .map(|s| match s {
            CommandSlot::Cached { cached, .. } => cached.raw_bytes,
            CommandSlot::Executed(e) => e.raw_full.len(),
        })
        .sum();

    let mut candidates: Vec<String> = Vec::with_capacity(slots.len());
    let mut labels: Vec<String> = Vec::with_capacity(slots.len());
    let mut ccr_hashes: Vec<Option<String>> = vec![None; slots.len()];

    for (idx, slot) in slots.iter().enumerate() {
        match slot {
            CommandSlot::Cached { name, cached, .. } => {
                labels.push(format_section_label_fields(
                    name,
                    cached.exit_code,
                    false,
                    0,
                ));
                candidates.push(cached.output.clone());
                ccr_hashes[idx] = cached.ccr_hash.clone();
            }
            CommandSlot::Executed(exec) => {
                labels.push(format_section_label_fields(
                    &exec.name,
                    exec.exit_code,
                    exec.timed_out,
                    exec.elapsed_ms,
                ));
                let item_passed = !exec.timed_out && exec.exit_code == 0;
                let filtered = filter_command_output(
                    &exec.cmd_tokens,
                    &exec.stdout,
                    &exec.stderr,
                    exec.exit_code,
                );
                let source_text =
                    if filtered.text.trim().is_empty() && !exec.raw_full.trim().is_empty() {
                        exec.raw_full.as_str()
                    } else {
                        filtered.text.as_str()
                    };

                let body = if is_full_mode {
                    if exec.timed_out {
                        if source_text.trim().is_empty() {
                            "timed out".to_string()
                        } else {
                            format!("timed out\n{source_text}")
                        }
                    } else if source_text.trim().is_empty() {
                        if item_passed {
                            "ok".to_string()
                        } else {
                            format!("exit code {}", exec.exit_code)
                        }
                    } else {
                        source_text.to_string()
                    }
                } else if item_passed {
                    let summary = summarize_passing_output(source_text, max_bytes);
                    collapse_passing_to_one_line(&summary)
                } else {
                    let failure_src = if exec.timed_out {
                        if source_text.trim().is_empty() {
                            "command timed out".to_string()
                        } else {
                            format!("command timed out\n{source_text}")
                        }
                    } else if source_text.trim().is_empty() {
                        format!("exit code {}", exec.exit_code)
                    } else {
                        source_text.to_string()
                    };
                    compact_failure_output(&failure_src, max_bytes, None)
                };
                candidates.push(body);
            }
        }
    }

    let elapsed_ms = overall_start.elapsed().as_millis() as u64;
    let truncated_note = if req.commands.len() > MAX_COMMANDS {
        format!(" [capped to {MAX_COMMANDS} of {}]", req.commands.len())
    } else {
        String::new()
    };
    let header = format!(
        "Checks: {passed} passed, {failed} failed ({} total, {elapsed_ms} ms){truncated_note}\n",
        slots.len()
    );
    let sep_bytes = slots.len().saturating_sub(1);
    let sections_budget = max_bytes.saturating_sub(header.len() + sep_bytes);
    let head_ratio = if failed > 0 && !is_full_mode {
        FAILURE_HEAD_RATIO
    } else {
        GENERAL_HEAD_RATIO
    };

    let initial_pairs: Vec<(String, String)> = labels
        .iter()
        .cloned()
        .zip(candidates.iter().cloned())
        .collect();
    let initial_fitted = fit_sections_to_byte_budget(&initial_pairs, sections_budget, head_ratio);

    let mut spilled_any = false;

    if let Some(eng) = engine {
        for (idx, slot) in slots.iter().enumerate() {
            let CommandSlot::Executed(exec) = slot else {
                continue;
            };
            if exec.raw_full.trim().is_empty() {
                continue;
            }
            let fitted_body = &initial_fitted[idx].1;
            let was_truncated = fitted_body.len() < candidates[idx].len();
            let item_failed = exec.timed_out || exec.exit_code != 0;
            let substantial_loss = exec.raw_full.len() > fitted_body.len()
                && (exec.raw_full.len() > 1_024
                    || (item_failed && exec.raw_full.len() > max_bytes));

            if was_truncated || substantial_loss {
                if let Ok(hash) =
                    eng.ccr()
                        .put(&exec.raw_full, fitted_body, "run_checks", &exec.name)
                {
                    let marker = format!("<<ccr:{hash}>>");
                    if !candidates[idx].contains(&marker) {
                        if !candidates[idx].is_empty() {
                            candidates[idx].push('\n');
                        }
                        candidates[idx].push_str(&marker);
                    }
                    ccr_hashes[idx] = Some(hash);
                    spilled_any = true;
                }
            }
        }

        // Persist deterministic non-timeout command executions into shared per-command tool_cache.
        for (idx, slot) in slots.iter().enumerate() {
            let CommandSlot::Executed(exec) = slot else {
                continue;
            };
            if is_non_deterministic_timeout_or_invalid(exec) {
                continue;
            }
            if let Some((ws_root, fingerprint, canonical_args)) = &per_cmd_cache_ctx[idx] {
                let raw_bytes = exec.raw_full.len();
                let raw_tokens = raw_bytes.div_ceil(4);
                let cached_entry = CachedCheckCommand {
                    exit_code: exec.exit_code,
                    raw_bytes,
                    raw_tokens,
                    output: candidates[idx].clone(),
                    ccr_hash: ccr_hashes[idx].clone(),
                };
                if let Ok(payload) = serde_json::to_string(&cached_entry) {
                    let _ = eng.shared().put_tool_cache_prebuilt_with_ccr(
                        ws_root,
                        fingerprint,
                        "kite_run_check",
                        canonical_args,
                        &payload,
                        raw_tokens,
                        ccr_hashes[idx].as_deref(),
                    );
                }
            }
        }
    }

    let final_fitted = if spilled_any {
        let pairs: Vec<(String, String)> = labels
            .iter()
            .cloned()
            .zip(candidates.iter().cloned())
            .collect();
        fit_sections_to_byte_budget(&pairs, sections_budget, head_ratio)
    } else {
        initial_fitted
    };

    let mut rendered_sections = Vec::with_capacity(final_fitted.len());
    let mut results = Vec::with_capacity(slots.len());

    for (idx, ((label, body), slot)) in final_fitted.into_iter().zip(slots).enumerate() {
        rendered_sections.push(format!("{label}{body}"));
        match slot {
            CommandSlot::Cached {
                name,
                command,
                cached,
            } => {
                results.push(CheckCommandResult {
                    name,
                    command,
                    exit_code: cached.exit_code,
                    timed_out: false,
                    elapsed_ms: 0,
                    raw_bytes: cached.raw_bytes,
                    output: body,
                    ccr_hash: ccr_hashes[idx].clone(),
                });
            }
            CommandSlot::Executed(exec) => {
                results.push(CheckCommandResult {
                    name: exec.name,
                    command: exec.command,
                    exit_code: exec.exit_code,
                    timed_out: exec.timed_out,
                    elapsed_ms: exec.elapsed_ms,
                    raw_bytes: exec.raw_full.len(),
                    output: body,
                    ccr_hash: ccr_hashes[idx].clone(),
                });
            }
        }
    }

    let mut text = format!("{header}{}", rendered_sections.join("\n"));
    if text.len() > max_bytes {
        text = truncate_utf8_head_tail(&text, max_bytes, head_ratio, None);
    }
    let delivered_bytes = text.len();

    if let Some(eng) = engine {
        let raw_tokens: usize = results.iter().map(|r| r.raw_bytes.div_ceil(4)).sum();
        let compressed_tokens = estimate_tokens(&text);
        let session_id = req
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("default")
            .to_string();
        let agent = req
            .agent
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("kite")
            .to_string();
        let provider = req
            .provider
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("local")
            .to_string();
        let model = req
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown")
            .to_string();

        let _ = eng.ledger().record(&LedgerEventInput {
            session_id,
            agent,
            provider,
            model,
            category: "exec".to_string(),
            command_or_tool: "kite_run_checks".to_string(),
            raw_tokens,
            compressed_tokens,
            cache_hit: cache_hit_count > 0,
            overhead_ms: overall_start.elapsed().as_millis() as u64,
        });
    }

    RunChecksResponse {
        text,
        passed,
        failed,
        results,
        raw_bytes: total_raw_bytes,
        delivered_bytes,
        elapsed_ms: overall_start.elapsed().as_millis() as u64,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ContextEngine;

    #[test]
    fn unwrap_trivial_windows_powershell_handles_safe_flags_and_quotes() {
        assert_eq!(
            unwrap_trivial_windows_powershell(
                r#"powershell -NoProfile -NonInteractive -Command "git status --short""#
            ),
            Some("git status --short".to_string())
        );
        assert_eq!(
            unwrap_trivial_windows_powershell(
                r#"powershell.exe -nop -noni -nol -c 'cargo test --lib'"#
            ),
            Some("cargo test --lib".to_string())
        );
        assert_eq!(
            unwrap_trivial_windows_powershell("pwsh -NoLogo -Command rg pattern src"),
            Some("rg pattern src".to_string())
        );
        assert_eq!(
            unwrap_trivial_windows_powershell(
                r#""C:\Program Files\PowerShell\7\pwsh.exe" -NoProfile -Command "pytest -q""#
            ),
            Some("pytest -q".to_string())
        );
        assert_eq!(
            unwrap_trivial_windows_powershell(
                r#"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe -Command "npm test""#
            ),
            Some("npm test".to_string())
        );
        assert_eq!(
            unwrap_trivial_windows_powershell(
                r#"powershell -NoProfile -Command "git log --format='%h %s'""#
            ),
            Some("git log --format='%h %s'".to_string())
        );
    }

    #[test]
    fn unwrap_trivial_windows_powershell_rejects_metacharacters_cmdlets_and_unsafe_flags() {
        for bad in [
            r#"powershell -Command "git status | rg foo""#,
            r#"powershell -Command "git status && cargo test""#,
            r#"powershell -Command "git status; echo done""#,
            r#"powershell -Command "cargo test > out.txt""#,
            r#"powershell -Command "rg foo < in.txt""#,
            "powershell -Command \"git log `n\"",
            r#"powershell -Command "git log $env:BRANCH""#,
            r#"powershell -Command "$(git status)""#,
            "powershell -Command \"git status\ncargo test\"",
            "powershell -Command \"git status\rcargo test\"",
            r#"powershell -Command "git status" && echo hi"#,
            r#"powershell -NoProfile -Command "Get-ChildItem""#,
            r#"powershell -Command "Select-String -Path src -Pattern foo""#,
            r#"powershell -Command "Invoke-Expression 'echo 1'""#,
            r#"powershell -Command "cmd /c dir""#,
            r#"powershell -EncodedCommand ZQBjAGgAbwA="#,
            r#"powershell -NoExit -Command "git status""#,
            r#"powershell -File script.ps1"#,
            r#"powershell -NoProfile "git status""#,
            r#"powershell -NoProfile -Command """#,
            "git status",
        ] {
            assert_eq!(
                unwrap_trivial_windows_powershell(bad),
                None,
                "expected None for {bad:?}"
            );
        }
    }

    #[test]
    fn try_parse_direct_allowlisted_exec_parses_native_and_rejects_shims_and_metachars() {
        assert_eq!(
            try_parse_direct_allowlisted_exec("git status --short"),
            Some((
                "git".to_string(),
                vec!["status".to_string(), "--short".to_string()]
            ))
        );
        assert_eq!(
            try_parse_direct_allowlisted_exec(
                r#""C:\Program Files\Git\cmd\git.exe" log -n 3 --format="%h %s""#
            ),
            Some((
                r#"C:\Program Files\Git\cmd\git.exe"#.to_string(),
                vec![
                    "log".to_string(),
                    "-n".to_string(),
                    "3".to_string(),
                    "--format=%h %s".to_string(),
                ]
            ))
        );
        assert_eq!(
            try_parse_direct_allowlisted_exec(r#"rg "fn execute_run_checks" src-tauri\crates"#),
            Some((
                "rg".to_string(),
                vec![
                    "fn execute_run_checks".to_string(),
                    r#"src-tauri\crates"#.to_string(),
                ]
            ))
        );
        assert_eq!(
            try_parse_direct_allowlisted_exec("git status && cargo test"),
            None
        );
        assert_eq!(try_parse_direct_allowlisted_exec("git status | rg foo"), None);
        assert_eq!(try_parse_direct_allowlisted_exec("npm.cmd test"), None);
        assert_eq!(try_parse_direct_allowlisted_exec("cmd /c echo hi"), None);
        assert_eq!(
            try_parse_direct_allowlisted_exec("RUST_LOG=debug cargo test"),
            None
        );
        if cfg!(windows) {
            assert_eq!(try_parse_direct_allowlisted_exec("npm test"), None);
            assert_eq!(try_parse_direct_allowlisted_exec("npx vitest run"), None);
            assert_eq!(try_parse_direct_allowlisted_exec("pnpm build"), None);
            assert_eq!(try_parse_direct_allowlisted_exec("yarn test"), None);
        }
    }

    fn shell_print_and_exit_cmd(lines: &[&str], exit_code: i32) -> String {
        if cfg!(windows) {
            let mut parts: Vec<String> = lines
                .iter()
                .map(|l| {
                    if l.is_empty() {
                        "echo.".to_string()
                    } else {
                        format!("echo {l}")
                    }
                })
                .collect();
            parts.push(format!("exit /b {exit_code}"));
            parts.join(" & ")
        } else {
            let mut parts: Vec<String> = lines
                .iter()
                .map(|l| format!("printf '%s\\n' '{}'", l.replace('\'', "'\\''")))
                .collect();
            parts.push(format!("exit {exit_code}"));
            parts.join("; ")
        }
    }

    #[test]
    fn execute_run_checks_runs_parallel_passing_and_failing_commands() {
        let req = RunChecksRequest {
            concurrency: Some(3),
            commands: vec![
                CheckCommandItem {
                    name: Some("git-ver".to_string()),
                    command: r#"powershell -NoProfile -Command "git --version""#.to_string(),
                    ..Default::default()
                },
                CheckCommandItem {
                    name: Some("pass-echo".to_string()),
                    command: shell_print_and_exit_cmd(&["hello-pass"], 0),
                    ..Default::default()
                },
                CheckCommandItem {
                    name: Some("fail-cmd".to_string()),
                    command: shell_print_and_exit_cmd(&["error: intentional failure"], 2),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };

        let res = execute_run_checks(None, &req);
        assert_eq!(res.passed, 2);
        assert_eq!(res.failed, 1);
        assert_eq!(res.results.len(), 3);
        assert_eq!(res.results[0].name, "git-ver");
        assert_eq!(res.results[0].exit_code, 0);
        assert_eq!(res.results[1].name, "pass-echo");
        assert_eq!(res.results[1].exit_code, 0);
        assert_eq!(res.results[2].name, "fail-cmd");
        assert_eq!(res.results[2].exit_code, 2);
        assert!(res.results[2].output.contains("intentional failure"));
        assert!(res.delivered_bytes <= DEFAULT_INLINE_MAX_BYTES);
    }

    #[test]
    fn execute_run_checks_distinguishes_compact_and_full_output_modes() {
        let cmd = shell_print_and_exit_cmd(
            &[
                "line-01", "line-02", "line-03", "line-04", "line-05", "line-06",
            ],
            0,
        );
        let compact_res = execute_run_checks(
            None,
            &RunChecksRequest {
                output_mode: Some("compact".to_string()),
                commands: vec![CheckCommandItem {
                    name: Some("multi".to_string()),
                    command: cmd.clone(),
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert_eq!(compact_res.passed, 1);
        assert!(!compact_res.results[0].output.contains('\n'));

        let full_res = execute_run_checks(
            None,
            &RunChecksRequest {
                output_mode: Some("full".to_string()),
                commands: vec![CheckCommandItem {
                    name: Some("multi".to_string()),
                    command: cmd,
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert_eq!(full_res.passed, 1);
        assert!(full_res.results[0].output.contains("line-01"));
        assert!(full_res.results[0].output.contains("line-06"));
    }

    #[test]
    fn execute_run_checks_cancels_timed_out_commands_cleanly() {
        let slow_cmd = if cfg!(windows) {
            "powershell -NoProfile -Command \"Start-Sleep -Seconds 15\"".to_string()
        } else {
            "sleep 15".to_string()
        };
        let res = execute_run_checks(
            None,
            &RunChecksRequest {
                timeout_sec: Some(1),
                commands: vec![CheckCommandItem {
                    name: Some("slow".to_string()),
                    command: slow_cmd,
                    timeout_sec: Some(1),
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert_eq!(res.passed, 0);
        assert_eq!(res.failed, 1);
        assert_eq!(res.results.len(), 1);
        assert!(res.results[0].timed_out);
        assert!(res.elapsed_ms < 10_000);
    }

    #[test]
    fn execute_run_checks_enforces_byte_cap_and_spills_to_ccr() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let big_cmd = if cfg!(windows) {
            "powershell -NoProfile -Command \"1..250 | ForEach-Object { Write-Output ('ERROR row-' + $_ + ' áéíóú 🚀 payload-segment-1234567890') }; exit 1\"".to_string()
        } else {
            "i=1; while [ $i -le 250 ]; do printf 'ERROR row-%d áéíóú 🚀 payload-segment-1234567890\\n' $i; i=$((i+1)); done; exit 1".to_string()
        };
        let res = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                max_bytes: Some(2_400),
                session_id: Some("sess-run-checks".to_string()),
                commands: vec![CheckCommandItem {
                    name: Some("big-fail".to_string()),
                    command: big_cmd,
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert_eq!(res.failed, 1);
        assert!(res.raw_bytes > 5_000);
        assert!(res.text.len() <= 2_400);
        assert_eq!(res.delivered_bytes, res.text.len());
        let hash = res.results[0]
            .ccr_hash
            .as_ref()
            .expect("oversized failure should spill to CCR");
        assert!(res.text.contains(&format!("<<ccr:{hash}>>")));
        let ccr_entry = engine.ccr().retrieve(hash).unwrap();
        assert!(ccr_entry.original_text.contains("row-250"));

        let snap = engine.ledger().snapshot(Some("sess-run-checks")).unwrap();
        assert!(snap
            .features
            .iter()
            .any(|f| f.feature == "exec:kite_run_checks" && f.category == "exec"));
        assert!(snap.session.requests >= 1);
    }

    #[test]
    fn execute_run_checks_injects_non_interactive_env_and_clamps_max_bytes() {
        let env_cmd = if cfg!(windows) {
            "echo %GIT_TERMINAL_PROMPT%-%GCM_INTERACTIVE%-%NO_COLOR%".to_string()
        } else {
            "printf '%s-%s-%s\\n' \"$GIT_TERMINAL_PROMPT\" \"$GCM_INTERACTIVE\" \"$NO_COLOR\""
                .to_string()
        };
        let res = execute_run_checks(
            None,
            &RunChecksRequest {
                output_mode: Some("full".to_string()),
                max_bytes: Some(50_000),
                commands: vec![CheckCommandItem {
                    name: Some("env-check".to_string()),
                    command: env_cmd,
                    ..Default::default()
                }],
                ..Default::default()
            },
        );
        assert_eq!(res.passed, 1);
        assert_eq!(res.results[0].output.trim(), "0-never-1");
        assert!(res.delivered_bytes <= DEFAULT_INLINE_MAX_BYTES);
    }

    fn init_temp_git_repo() -> tempfile::TempDir {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path();
        for args in [
            vec!["init"],
            vec!["config", "user.name", "Kite Test"],
            vec!["config", "user.email", "kite-test@example.com"],
        ] {
            let status = crate::hidden_command("git")
                .args(&args)
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "git {:?} failed", args);
        }
        std::fs::write(root.join("lib.rs"), "pub fn check_v1() -> i32 { 1 }\n").unwrap();
        for args in [vec!["add", "."], vec!["commit", "-m", "init"]] {
            let status = crate::hidden_command("git")
                .args(&args)
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "git {:?} failed", args);
        }
        tmp
    }

    fn shell_append_print_and_exit_cmd(
        counter_path: &Path,
        tag: &str,
        lines: &[&str],
        exit_code: i32,
    ) -> String {
        let p = counter_path.to_string_lossy();
        if cfg!(windows) {
            let mut parts = vec![format!(r#"echo {tag}>>"{p}""#)];
            for l in lines {
                if l.is_empty() {
                    parts.push("echo.".to_string());
                } else {
                    parts.push(format!("echo {l}"));
                }
            }
            parts.push(format!("exit /b {exit_code}"));
            parts.join(" & ")
        } else {
            let escaped = p.replace('\'', "'\\''");
            let mut parts = vec![format!("printf '%s\\n' '{tag}' >> '{escaped}'")];
            for l in lines {
                parts.push(format!("printf '%s\\n' '{}'", l.replace('\'', "'\\''")));
            }
            parts.push(format!("exit {exit_code}"));
            parts.join("; ")
        }
    }

    #[test]
    fn execute_run_checks_caches_per_command_across_sessions_skips_timeouts_and_invalidates() {
        let parsed: RunChecksRequest =
            serde_json::from_str(r#"{"commands":[{"command":"echo ok"}],"fresh":true}"#).unwrap();
        assert_eq!(parsed.fresh, Some(true));

        let repo = init_temp_git_repo();
        let root = repo.path();
        let counter_dir = tempfile::tempdir().unwrap();
        let counter_a = counter_dir.path().join("count_a.log");
        let counter_b = counter_dir.path().join("count_b.log");
        let counter_fail = counter_dir.path().join("count_fail.log");

        let engine = ContextEngine::open_in_memory().unwrap();
        let cwd = Some(root.to_string_lossy().into_owned());

        let cmd_a = CheckCommandItem {
            name: Some("cmd-a".to_string()),
            command: shell_append_print_and_exit_cmd(
                &counter_a,
                "A",
                &[
                    "verbose passing log line 1",
                    "verbose passing log line 2",
                    "all 12 checks passed cleanly",
                ],
                0,
            ),
            ..Default::default()
        };
        let cmd_b = CheckCommandItem {
            name: Some("cmd-b".to_string()),
            command: shell_append_print_and_exit_cmd(&counter_b, "B", &["cmd-b ok"], 0),
            ..Default::default()
        };
        let cmd_fail = CheckCommandItem {
            name: Some("cmd-fail".to_string()),
            command: shell_append_print_and_exit_cmd(
                &counter_fail,
                "F",
                &["error: deterministic lint issue"],
                2,
            ),
            ..Default::default()
        };

        // 1. Session A executes [cmd_a, cmd_fail].
        let res_a = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: cwd.clone(),
                commands: vec![cmd_a.clone(), cmd_fail.clone()],
                session_id: Some("sess-a".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_a.passed, 1);
        assert_eq!(res_a.failed, 1);
        assert_eq!(res_a.results[0].exit_code, 0);
        assert_eq!(res_a.results[1].exit_code, 2);
        assert_eq!(
            std::fs::read_to_string(&counter_a).unwrap().lines().count(),
            1
        );
        assert_eq!(
            std::fs::read_to_string(&counter_fail)
                .unwrap()
                .lines()
                .count(),
            1
        );

        // 2. Session B runs overlapping batch [cmd_a, cmd_b, cmd_fail]:
        //    cmd_a and cmd_fail hit per-command tool_cache (NOT re-executed!), while cmd_b runs fresh.
        let res_b = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: cwd.clone(),
                commands: vec![cmd_a.clone(), cmd_b, cmd_fail.clone()],
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_b.passed, 2);
        assert_eq!(res_b.failed, 1);
        assert_eq!(res_b.results[0].exit_code, 0);
        assert_eq!(res_b.results[1].exit_code, 0);
        assert_eq!(res_b.results[2].exit_code, 2);
        assert!(res_b.results[2].output.contains("deterministic lint issue"));
        assert!(res_b.text.contains("[PASS] cmd-a"));
        assert!(res_b.text.contains("[FAIL exit=2] cmd-fail"));
        assert_eq!(
            std::fs::read_to_string(&counter_a).unwrap().lines().count(),
            1,
            "cmd-a should not re-execute on cross-session cache hit"
        );
        assert_eq!(
            std::fs::read_to_string(&counter_b).unwrap().lines().count(),
            1
        );
        assert_eq!(
            std::fs::read_to_string(&counter_fail)
                .unwrap()
                .lines()
                .count(),
            1,
            "deterministic non-zero cmd-fail should not re-execute on cross-session cache hit"
        );

        let snap_b = engine.ledger().snapshot(Some("sess-b")).unwrap();
        assert_eq!(snap_b.session.cache_hits, 1);

        // 3. `fresh: Some(true)` bypasses cache and re-executes cmd_a.
        let res_fresh = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: cwd.clone(),
                commands: vec![cmd_a.clone()],
                fresh: Some(true),
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_fresh.passed, 1);
        assert_eq!(
            std::fs::read_to_string(&counter_a).unwrap().lines().count(),
            2
        );

        // 4. Dirtying a file in the git repo invalidates workspace fingerprint immediately.
        std::fs::write(root.join("lib.rs"), "pub fn check_v2() -> i32 { 2 }\n").unwrap();
        let res_dirty = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: cwd.clone(),
                commands: vec![cmd_a.clone()],
                session_id: Some("sess-c".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_dirty.passed, 1);
        assert_eq!(
            std::fs::read_to_string(&counter_a).unwrap().lines().count(),
            3
        );

        // 5. Timed-out commands MUST NEVER be cached.
        let counter_timeout = counter_dir.path().join("count_timeout.log");
        let slow_cmd_str = if cfg!(windows) {
            format!(
                "powershell -NoProfile -Command \"Add-Content -Path '{}' -Value 'T'; Start-Sleep -Seconds 15\"",
                counter_timeout.display()
            )
        } else {
            format!(
                "printf 'T\\n' >> '{}'; sleep 15",
                counter_timeout.to_string_lossy().replace('\'', "'\\''")
            )
        };
        let slow_item = CheckCommandItem {
            name: Some("slow-timeout".to_string()),
            command: slow_cmd_str,
            timeout_sec: Some(1),
            ..Default::default()
        };
        let to_1 = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: cwd.clone(),
                timeout_sec: Some(1),
                commands: vec![slow_item.clone()],
                session_id: Some("sess-to-1".to_string()),
                ..Default::default()
            },
        );
        assert!(to_1.results[0].timed_out);
        let to_2 = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd,
                timeout_sec: Some(1),
                commands: vec![slow_item],
                session_id: Some("sess-to-2".to_string()),
                ..Default::default()
            },
        );
        assert!(to_2.results[0].timed_out);
        let tool_cache_timeout_count: i64 = engine
            .store()
            .with_conn(|conn| {
                let cnt = conn.query_row(
                    "SELECT COUNT(*) FROM tool_cache WHERE tool_name = 'kite_run_check' AND compressed_output LIKE '%slow-timeout%'",
                    [],
                    |r| r.get(0),
                )?;
                Ok(cnt)
            })
            .unwrap();
        assert_eq!(tool_cache_timeout_count, 0);
        // Also verify no kite_run_check cache hit happened for sess-to-2.
        let snap_to2 = engine.ledger().snapshot(Some("sess-to-2")).unwrap();
        assert_eq!(snap_to2.session.cache_hits, 0);
    }

    #[test]
    fn execute_run_checks_reuses_cache_across_clean_worktree_subdirs() {
        let repo = init_temp_git_repo();
        let main_root = repo.path();
        let main_sub = main_root.join("src-tauri");
        std::fs::create_dir_all(&main_sub).unwrap();

        let wt_parent = tempfile::tempdir().unwrap();
        let wt_path = wt_parent.path().join("wt-cache");
        let status = crate::hidden_command("git")
            .args([
                "worktree",
                "add",
                "-b",
                "wt-cache-branch",
                wt_path.to_str().unwrap(),
            ])
            .current_dir(main_root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git worktree add failed");

        let wt_sub = wt_path.join("src-tauri");
        std::fs::create_dir_all(&wt_sub).unwrap();

        let counter_dir = tempfile::tempdir().unwrap();
        let counter_file = counter_dir.path().join("wt_count.log");
        let cmd = CheckCommandItem {
            name: Some("wt-sub-check".to_string()),
            command: shell_append_print_and_exit_cmd(&counter_file, "HIT", &["sub check ok"], 0),
            ..Default::default()
        };

        let engine = ContextEngine::open_in_memory().unwrap();
        let res_main = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: Some(main_sub.to_string_lossy().into_owned()),
                commands: vec![cmd.clone()],
                session_id: Some("sess-main".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_main.passed, 1);
        assert_eq!(
            std::fs::read_to_string(&counter_file).unwrap().lines().count(),
            1
        );

        // Running the same command from `<wt_path>/src-tauri` must hit the cache populated by main!
        let res_wt = execute_run_checks(
            Some(&engine),
            &RunChecksRequest {
                cwd: Some(wt_sub.to_string_lossy().into_owned()),
                commands: vec![cmd],
                session_id: Some("sess-wt".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_wt.passed, 1);
        assert_eq!(
            std::fs::read_to_string(&counter_file).unwrap().lines().count(),
            1,
            "clean worktree subdir must reuse main repo tool_cache entry"
        );
        let snap_wt = engine.ledger().snapshot(Some("sess-wt")).unwrap();
        assert_eq!(snap_wt.session.cache_hits, 1);

        let _ = crate::hidden_command("git")
            .args(["worktree", "remove", "--force", wt_path.to_str().unwrap()])
            .current_dir(main_root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    #[test]
    fn resolve_default_concurrency_caps_at_2_for_swarm_and_thread_mode() {
        assert_eq!(resolve_default_concurrency(false), 4);
        assert_eq!(resolve_default_concurrency(true), 2);
    }

    #[test]
    fn heavy_check_command_detection_and_lock_guard_serialization() {
        for heavy in [
            "cargo test --lib",
            "cargo check",
            "npx vitest run",
            "tsc --noEmit",
            "npm run build",
            "npm test",
            "npm run verify:gate",
            "node scripts/quality/verify-gate.mjs",
            "npx vite build",
            "rustc --version",
        ] {
            assert!(
                is_heavy_check_command(heavy),
                "expected heavy=true for {heavy:?}"
            );
        }
        for light in [
            "git status --short",
            "rg pattern src",
            "echo ok",
            "node -v",
            "eslint src/",
        ] {
            assert!(
                !is_heavy_check_command(light),
                "expected heavy=false for {light:?}"
            );
        }

        let dir = tempfile::tempdir().unwrap();
        let lock_path = dir.path().join("heavy.lock");

        // Acquire, verify file exists, then drop -> RAII cleanup removes lock file.
        {
            let guard = acquire_heavy_check_lock_with_params(
                &lock_path,
                Duration::from_millis(500),
                Duration::from_millis(20),
                Duration::from_secs(600),
            );
            assert!(guard.path.is_some());
            assert!(lock_path.exists());
        }
        assert!(!lock_path.exists(), "RAII drop must remove lock file");

        // Contention serialization: second thread waits until first thread drops the guard.
        let active = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let max_concurrent = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        std::thread::scope(|s| {
            for _ in 0..2 {
                let lock_p = lock_path.clone();
                let active_c = active.clone();
                let max_c = max_concurrent.clone();
                s.spawn(move || {
                    let _guard = acquire_heavy_check_lock_with_params(
                        &lock_p,
                        Duration::from_secs(3),
                        Duration::from_millis(20),
                        Duration::from_secs(600),
                    );
                    let cur = active_c.fetch_add(1, Ordering::SeqCst) + 1;
                    max_c.fetch_max(cur, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(120));
                    active_c.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
        assert_eq!(max_concurrent.load(Ordering::SeqCst), 1);
        assert!(!lock_path.exists());

        // Dead-PID stale lock cleanup: write a lock with a non-existent PID and verify timeout=0?
        // Actually `is_lock_stale` checks PID when age >= 2s, or age > stale_age.
        // Test stale_age=0 cleanup with an existing lock file:
        std::fs::write(&lock_path, "pid=99999999\ncreated_unix=0\n").unwrap();
        std::thread::sleep(Duration::from_millis(25));
        let recovered = acquire_heavy_check_lock_with_params(
            &lock_path,
            Duration::from_millis(200),
            Duration::from_millis(20),
            Duration::from_millis(10),
        );
        assert!(recovered.path.is_some(), "stale lock should be cleaned up");
        drop(recovered);
        assert!(!lock_path.exists());
    }
}
