#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::types::*;
use super::cron::*;
use super::validation::*;
use super::notepad::*;
use super::prompt::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn run_precheck_command_status(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<i32, String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = crate::hidden_exec::hidden_command("cmd.exe");
        c.arg("/S").arg("/C").raw_arg(format!("\"{command}\""));
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = crate::hidden_exec::hidden_command("sh");
        c.arg("-c").arg(command);
        c
    };

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            return Err(format!("Precheck exited with code -1 (0 tokens used): {err}"));
        }
    };

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Ok(status.code().unwrap_or(-1));
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "Precheck exited with code -1 (0 tokens used): timed out after {}s",
                        timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Precheck exited with code -1 (0 tokens used): {err}"));
            }
        }
    }
}

pub(super) fn read_capped_stream<R: std::io::Read>(mut reader: R, cap: usize) -> String {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match std::io::Read::read(&mut reader, &mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() < cap {
                    let take = n.min(cap - buf.len());
                    buf.extend_from_slice(&chunk[..take]);
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

pub(super) fn run_script_only_command(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = crate::hidden_exec::hidden_command("cmd.exe");
        c.arg("/S").arg("/C").raw_arg(format!("\"{command}\""));
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = crate::hidden_exec::hidden_command("sh");
        c.arg("-c").arg(command);
        c
    };

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed to spawn script_only command: {err}"))?;

    let stdout_handle = child.stdout.take().map(|out| {
        std::thread::spawn(move || read_capped_stream(out, MAX_SCRIPT_OUTPUT_BYTES))
    });
    let stderr_handle = child.stderr.take().map(|err| {
        std::thread::spawn(move || read_capped_stream(err, MAX_SCRIPT_OUTPUT_BYTES))
    });

    let started = Instant::now();
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break -1;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.map(|h| h.join());
                let _ = stderr_handle.map(|h| h.join());
                return Err(format!("script_only wait failed: {err}"));
            }
        }
    };

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let mut stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if timed_out {
        if !stderr.is_empty() {
            stderr.push('\n');
        }
        stderr.push_str(&format!(
            "script_only command timed out after {}s",
            timeout.as_secs()
        ));
    }
    Ok((exit_code, stdout, stderr))
}

pub(super) fn should_escalate_script_result(
    exit_code: i32,
    stdout: &str,
    stderr: &str,
    escalate_on_exit_code: Option<i32>,
    escalate_pattern: Option<&str>,
) -> Option<String> {
    let code_triggered = match escalate_on_exit_code {
        None | Some(1) => exit_code != 0,
        Some(target) => exit_code == target,
    };
    if code_triggered {
        return Some(format!("exit code {exit_code}"));
    }
    if let Some(pattern) = escalate_pattern.map(str::trim).filter(|s| !s.is_empty()) {
        let combined = if stderr.is_empty() {
            stdout.to_string()
        } else if stdout.is_empty() {
            stderr.to_string()
        } else {
            format!("{stdout}\n{stderr}")
        };
        let matched = match regex::Regex::new(pattern) {
            Ok(re) => re.is_match(&combined),
            Err(_) => combined.contains(pattern),
        };
        if matched {
            return Some(format!("matched escalatePattern '{pattern}'"));
        }
    }
    None
}

pub(crate) fn run_precheck_command(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<(), (i32, String)> {
    match run_precheck_command_status(command, cwd, timeout) {
        Ok(0) => Ok(()),
        Ok(code) => Err((code, format!("Precheck exited with code {code} (0 tokens used)"))),
        Err(msg) => Err((-1, msg)),
    }
}

pub(crate) fn run_precheck_command_with_expect(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
    expect: &str,
) -> Result<(), (i32, String)> {
    match (expect, run_precheck_command_status(command, cwd, timeout)) {
        ("nonzero", Ok(0)) => Err((
            0,
            "Precheck exited with code 0 (clean, 0 tokens used)".to_string(),
        )),
        ("nonzero", Ok(_nonzero)) => Ok(()),
        ("nonzero", Err(msg)) => Err((-1, msg)),
        (_, Ok(0)) => Ok(()),
        (_, Ok(code)) => Err((code, format!("Precheck exited with code {code} (0 tokens used)"))),
        (_, Err(msg)) => Err((-1, msg)),
    }
}

pub const ARGOS_HEARTBEAT_PRECHECK_CMD: &str = "argos_heartbeat_precheck";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArgosHeartbeatPrecheckSignals {
    pub needs_you_items: usize,
    pub ready_mandates: usize,
    pub due_reminders: usize,
    pub unreviewed_completions: usize,
    pub fingerprint: String,
}

impl ArgosHeartbeatPrecheckSignals {
    pub fn total_actionable(&self) -> usize {
        self.needs_you_items
            + self.ready_mandates
            + self.due_reminders
            + self.unreviewed_completions
    }

    pub fn is_actionable(&self) -> bool {
        self.total_actionable() > 0
    }
}

pub fn evaluate_argos_heartbeat_signals_with_watermark(
    signals: &ArgosHeartbeatPrecheckSignals,
    prev_fingerprint: Option<&str>,
) -> Result<Option<String>, (i32, String)> {
    if !signals.is_actionable() {
        return Err((
            0,
            "Argos heartbeat silent: nothing actionable (0 tokens used)".to_string(),
        ));
    }
    if !signals.fingerprint.is_empty()
        && prev_fingerprint.is_some_and(|prev| !prev.is_empty() && prev == signals.fingerprint)
    {
        return Err((
            0,
            "Argos heartbeat skipped: pending items watermark unchanged (0 tokens used)"
                .to_string(),
        ));
    }
    Ok((!signals.fingerprint.is_empty()).then(|| signals.fingerprint.clone()))
}

pub fn evaluate_argos_heartbeat_signals(
    signals: &ArgosHeartbeatPrecheckSignals,
) -> Result<Option<String>, (i32, String)> {
    evaluate_argos_heartbeat_signals_with_watermark(signals, None)
}

pub fn collect_argos_heartbeat_signals_at(
    mind_root: &Path,
    db_path: &Path,
    now_unix_ms: i64,
    last_run_at_unix_ms: i64,
) -> ArgosHeartbeatPrecheckSignals {
    let mut signals = ArgosHeartbeatPrecheckSignals::default();
    let mut fp_tokens: Vec<String> = Vec::new();

    // 1. Collect agent IDs from mind_root subdirectories and active persist::agents()
    let mut agent_ids: HashSet<String> = HashSet::new();
    if let Ok(entries) = std::fs::read_dir(mind_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if !name.starts_with('.') && !name.starts_with('_') {
                        agent_ids.insert(name.to_string());
                    }
                }
            }
        }
    }
    if crate::persist::stores_initialized() {
        if let Ok(guard) = agents().lock() {
            for a in guard.iter() {
                agent_ids.insert(a.id.clone());
            }
        }
    }

    for aid in agent_ids {
        let store = crate::agent_items::load_items_store_at(mind_root, &aid);
        for item in store.items {
            if item.status == "needs_you"
                && item.snooze_until_unix_ms.is_none_or(|until| until <= now_unix_ms)
            {
                signals.needs_you_items += 1;
                fp_tokens.push(format!(
                    "ny:{}:{}:{}",
                    aid, item.id, item.updated_at_unix_ms
                ));
            } else if item.status == "done" && item.updated_at_unix_ms > last_run_at_unix_ms {
                signals.unreviewed_completions += 1;
                fp_tokens.push(format!(
                    "done:{}:{}:{}",
                    aid, item.id, item.updated_at_unix_ms
                ));
            }
        }
    }

    // 2. Check mandates & reactive reminders if db_path exists
    if db_path.is_file() {
        if let Ok(conn) = rusqlite::Connection::open(db_path) {
            if crate::mandates::ensure_mandates_schema(&conn).is_ok() {
                if let Ok(ready) = crate::mandates::list_mandates_with_conn(
                    &conn,
                    Some(crate::mandates::MandateStatus::Ready),
                ) {
                    signals.ready_mandates = ready.len();
                    for m in ready {
                        fp_tokens.push(format!("mandate:{}:{}", m.id, m.updated_at_unix_ms));
                    }
                }
            }
        }
        if let Ok(reminders) = crate::background_tasks::list_reminders_at(db_path, None, None) {
            for r in reminders {
                let is_due = (r.status == "pending"
                    && r.due_at_unix_ms.is_some_and(|due| due <= now_unix_ms))
                    || (r.status == "triggered" && r.updated_at_unix_ms > last_run_at_unix_ms);
                if is_due {
                    signals.due_reminders += 1;
                    fp_tokens.push(format!("rem:{}:{}", r.id, r.updated_at_unix_ms));
                }
            }
        }
    }

    if !fp_tokens.is_empty() {
        fp_tokens.sort();
        signals.fingerprint =
            crate::agent_mind::utils::sha256_hex(fp_tokens.join("\n").as_bytes());
    }

    signals
}

pub(crate) fn compute_pending_items_watermark_at(
    mind_root: &Path,
    agent_id: &str,
    cwd: Option<&Path>,
) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let items_store = crate::agent_items::load_items_store_at(mind_root, agent_id);
    for item in items_store.items {
        if matches!(item.status.as_str(), "needs_you" | "open" | "in_progress") {
            tokens.push(format!(
                "item:{}:{}:{}",
                item.status, item.id, item.updated_at_unix_ms
            ));
        }
    }
    let sug_store = crate::agent_suggestions::load_suggestions_store_at(mind_root, agent_id);
    for sug in sug_store.suggestions {
        if sug.status == "pending" {
            let ts = sug.updated_at_unix_ms.unwrap_or(sug.created_at_unix_ms);
            tokens.push(format!("sug:{}:{}", sug.id, ts));
        }
    }
    if let Some(dir) = cwd {
        if let Ok(head) = read_git_head_sha(dir) {
            tokens.push(format!("head:{head}"));
        }
        if let Ok(mut dirty) = crate::routines_safety::collect_repo_uncommitted_files(dir) {
            dirty.sort();
            for path in dirty {
                tokens.push(format!("dirty:{path}"));
            }
        }
    }
    tokens.sort();
    crate::agent_mind::utils::sha256_hex(tokens.join("\n").as_bytes())
}

pub(super) fn evaluate_routine_precheck(
    routine: &Value,
    agent_id: &str,
    workspace: Option<&str>,
) -> RoutineResult<Result<Option<String>, (i32, String)>> {
    let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace);
    let preset = effective_background_preset(routine);
    let precheck_cmd = validate_precheck_command(routine.get("precheckCommand"))?;
    let precheck_expect = effective_precheck_expect(routine);

    if precheck_cmd.as_deref() == Some(ARGOS_HEARTBEAT_PRECHECK_CMD)
        || routine.get("templateRoutineId").and_then(Value::as_str) == Some("argos-heartbeat")
    {
        let mind_root = crate::agent_mind::agents_root();
        let db_path = crate::persist::db_path();
        let last_run_ms = routine
            .get("lastRunAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let signals = collect_argos_heartbeat_signals_at(
            &mind_root,
            &db_path,
            now_ms(),
            last_run_ms,
        );
        let prev_fp = routine
            .get("lastPrecheckFingerprint")
            .and_then(Value::as_str);
        return Ok(evaluate_argos_heartbeat_signals_with_watermark(&signals, prev_fp));
    }

    if preset == Some("commit_safety")
        && matches!(precheck_cmd.as_deref(), None | Some("git status --porcelain"))
    {
        if let Some(dir) = cwd.as_deref() {
            let head_sha = read_git_head_sha(dir).ok();
            let dirty = crate::routines_safety::collect_repo_uncommitted_files(dir).unwrap_or_default();
            let prev_fp = routine
                .get("lastPrecheckFingerprint")
                .and_then(Value::as_str);
            if dirty.is_empty() && head_sha.is_some() && head_sha.as_deref() == prev_fp {
                return Ok(Err((
                    0,
                    "Precheck skipped: repository clean and HEAD unchanged since last audit (0 tokens used)".to_string(),
                )));
            }
            return Ok(Ok(head_sha));
        }
        return Ok(Ok(None));
    }

    if (preset == Some("daily_commits")
        && matches!(precheck_cmd.as_deref(), None | Some("git status --porcelain")))
        || (precheck_cmd.as_deref() == Some("git status --porcelain")
            && precheck_expect == "nonzero")
    {
        if let Some(dir) = cwd.as_deref() {
            return match crate::routines_safety::collect_repo_uncommitted_files(dir) {
                Ok(files) if files.is_empty() => Ok(Err((
                    0,
                    "Precheck skipped: working tree is clean (0 tokens used)".to_string(),
                ))),
                Ok(_) => Ok(Ok(None)),
                Err(err) => Ok(Err((-1, format!("Precheck skipped (0 tokens used): {err}")))),
            };
        }
        return Ok(Err((
            -1,
            "Precheck skipped: workspace directory unavailable (0 tokens used)".to_string(),
        )));
    }

    if let Some(cmd) = precheck_cmd {
        return match run_precheck_command_with_expect(
            &cmd,
            cwd.as_deref(),
            Duration::from_secs(PRECHECK_TIMEOUT_SECS),
            precheck_expect,
        ) {
            Ok(()) => Ok(Ok(None)),
            Err(err) => Ok(Err(err)),
        };
    }

    let routine_mode = effective_routine_mode(routine);
    if routine_mode == "look_around" || (routine_mode == "safe_background" && preset.is_none()) {
        let mind_root = crate::agent_mind::agents_root();
        let fp = compute_pending_items_watermark_at(&mind_root, agent_id, cwd.as_deref());
        let prev_fp = routine
            .get("lastPrecheckFingerprint")
            .and_then(Value::as_str);
        if prev_fp.is_some_and(|prev| !prev.is_empty() && prev == fp) {
            return Ok(Err((
                0,
                "Precheck skipped: pending items and workspace watermark unchanged (0 tokens used)"
                    .to_string(),
            )));
        }
        return Ok(Ok(Some(fp)));
    }

    Ok(Ok(None))
}

