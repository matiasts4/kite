use super::super::{
    bounded_mcp_timeout_ms, extract_text_from_cli_output, normalize_thread_target,
    normalize_workspace_arg, tool_result, truncate_tail_chars, MAX_MCP_READ_CHARS,
};
use serde_json::{json, Value};

pub(crate) fn extract_timeout_address(raw: &str) -> Option<String> {
    let val = serde_json::from_str::<Value>(raw.trim()).ok()?;
    let receipt = val.get("receipt").unwrap_or(&val);
    let addr = receipt
        .get("address")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some(normalize_thread_target(addr))
}

pub(crate) fn is_timeout_output(raw: &str) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(raw.trim()) else {
        return false;
    };
    let receipt = val.get("receipt").unwrap_or(&val);
    receipt
        .get("error")
        .and_then(Value::as_str)
        .is_some_and(|e| e.trim().eq_ignore_ascii_case("timeout"))
}

pub(crate) fn detect_worker_stall_signal(excerpt: &str) -> Option<&'static str> {
    let lower = excerpt.to_ascii_lowercase();
    if lower.contains("vcvars64") || lower.contains("vcvarsall") {
        Some("vcvars64 cache thrash")
    } else if lower.contains("--target-dir") || lower.contains("scratch\\cargo-target") || lower.contains("scratch/cargo-target") {
        Some("cold CARGO_TARGET_DIR override")
    } else if lower.contains("os error 5") || lower.contains("acceso denegado") || lower.contains("0xc0000142") || lower.contains("kernel32.lib") {
        Some("Windows sandbox denial — send BypassSandbox:true tip")
    } else if lower.contains("enotfound") && lower.contains("registry.npmjs.org") {
        Some("missing node_modules junction in worktree")
    } else if lower.contains("blocking waiting for file lock") {
        Some("Cargo build-directory lock contention")
    } else if lower.contains("terminated by signal") {
        Some("repeatedly canceled command")
    } else {
        None
    }
}

pub(crate) fn format_active_subagent_wait_diagnostics<'a>(
    targets: &[String],
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> String {
    let mut lines = Vec::new();
    for target in targets.iter().take(6) {
        let read_argv = vec![
            "kite".to_string(),
            "dispatch".to_string(),
            "read".to_string(),
            target.clone(),
            "--last".to_string(),
        ];
        let (code, raw_out) = runner(&read_argv);
        if code != 0 || raw_out.trim().is_empty() {
            continue;
        }
        let extracted = extract_text_from_cli_output(&raw_out);
        let collapsed: String = extracted
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if collapsed.is_empty() {
            continue;
        }
        let has_live_stall_banner = collapsed.contains("[STALL WARNING:");
        let stall = if has_live_stall_banner {
            None
        } else {
            detect_worker_stall_signal(&collapsed)
        };
        let cap = if has_live_stall_banner { 260 } else { 160 };
        let excerpt: String = collapsed.chars().take(cap).collect();
        let suffix = if collapsed.chars().count() > cap { "..." } else { "" };
        if let Some(signal) = stall {
            lines.push(format!(
                "- {target} [STALL WARNING: {signal}] — {excerpt}{suffix}"
            ));
        } else {
            lines.push(format!("- {target}: {excerpt}{suffix}"));
        }
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!("\nLive worker snapshot:\n{}", lines.join("\n"))
    }
}

pub(crate) fn read_and_format_settled_subagent<'a>(
    target: &str,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> String {
    let read_argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "read".to_string(),
        target.to_string(),
        "--last".to_string(),
    ];
    let (_read_code, read_out) = runner(&read_argv);
    let text = truncate_tail_chars(
        &extract_text_from_cli_output(&read_out),
        MAX_MCP_READ_CHARS,
    );
    let child_id = target.strip_prefix("thread:").unwrap_or(target);
    super::super::host::format_subagent_wait_output(&text, child_id)
}

pub fn build_subagent_run_argv(args: &Value) -> Result<Vec<String>, String> {
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "run".to_string(),
        "--via".to_string(),
        "thread".to_string(),
    ];

    if let Some(title) = args
        .get("title")
        .or_else(|| args.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--title".to_string());
        argv.push(title.to_string());
    }
    if let Some(titles) = args.get("titles").and_then(Value::as_array) {
        for entry in titles {
            if let Some(t) = entry.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--title".to_string());
                argv.push(t.to_string());
            }
        }
    }
    if let Some(role) = args
        .get("role")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--role".to_string());
        argv.push(role.to_string());
    }
    if let Some(provider) = args
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--provider".to_string());
        argv.push(provider.to_string());
    }
    if let Some(model) = args
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--model".to_string());
        argv.push(model.to_string());
    }
    if let Some(effort) = args
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--effort".to_string());
        argv.push(effort.to_string());
    }
    if let Some(workspace) = args
        .get("workspace")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--workspace".to_string());
        argv.push(normalize_workspace_arg(workspace).to_string());
    }
    if let Some(ws_path) = args
        .get("workspace_path")
        .or_else(|| args.get("workspacePath"))
        .or_else(|| args.get("cwd"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--cwd".to_string());
        argv.push(ws_path.to_string());
    }
    if let Some(host) = args
        .get("host")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--host".to_string());
        argv.push(host.to_string());
    }
    if let Some(parent_raw) = args
        .get("parent_thread_id")
        .or_else(|| args.get("parentThreadId"))
        .or_else(|| args.get("from_thread"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let normalized = normalize_thread_target(parent_raw);
        if !normalized.is_empty() {
            argv.push("--parent".to_string());
            argv.push(normalized);
        }
    }
    if args
        .get("override_stack")
        .or_else(|| args.get("overrideStack"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        argv.push("--override-stack".to_string());
    }
    let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(true);
    if wait {
        argv.push("--wait".to_string());
    }
    let timeout_ms = bounded_mcp_timeout_ms(args);
    argv.push("--timeout-ms".to_string());
    argv.push(timeout_ms.to_string());

    let mut task_count = 0usize;
    if let Some(tasks) = args.get("tasks").and_then(Value::as_array) {
        for entry in tasks {
            if let Some(t) = entry.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--task".to_string());
                argv.push(t.to_string());
                task_count += 1;
            }
        }
    }

    if let Some(n) = args.get("n").and_then(Value::as_u64) {
        let clamped = n.clamp(1, 8);
        if clamped > 1 {
            argv.push("--count".to_string());
            argv.push(clamped.to_string());
        }
    }

    let single_task = args
        .get("task")
        .or_else(|| args.get("prompt"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(t) = single_task {
        argv.push(t.to_string());
        task_count += 1;
    }

    if task_count == 0 {
        return Err(
            "kite_subagent_run requires either 'task' (string) or a non-empty 'tasks' array."
                .to_string(),
        );
    }

    Ok(argv)
}


pub(crate) fn handle_subagent_run(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    match build_subagent_run_argv(args) {
            Ok(argv) => {
                let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(true);
                let timeout_ms = bounded_mcp_timeout_ms(args);
                let (code, output) = runner(&argv);
                if wait && code != 0 && is_timeout_output(&output) {
                    let msg = if let Some(addr) = extract_timeout_address(&output) {
                        let tag_addr = if addr.contains(':') {
                            addr.clone()
                        } else {
                            format!("thread:{addr}")
                        };
                        format!(
                            "Subagent {addr} is still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` with targets=[\"{addr}\"] to continue waiting rather than polling `kite_subagent_read`.\n\n[subagent_id: {tag_addr}]"
                        )
                    } else {
                        format!(
                            "Subagent is still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` with children=\"all\" to continue waiting."
                        )
                    };
                    return tool_result(msg, false);
                }
                tool_result(extract_text_from_cli_output(&output), code != 0)
            }
            Err(err) => tool_result(err, true),
        }
}

pub(crate) fn handle_subagent_send(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let target_raw = args
        .get("target")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let target = normalize_thread_target(target_raw);
    let message = args
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if target.is_empty() || message.is_empty() {
        return tool_result(
            "kite_subagent_send requires non-empty 'target' and 'message'.",
            true,
        );
    }
    let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(true);
    let timeout_ms = bounded_mcp_timeout_ms(args);
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "send".to_string(),
        target.clone(),
        message.to_string(),
    ];
    if wait {
        argv.push("--wait".to_string());
        argv.push("--timeout-ms".to_string());
        argv.push(timeout_ms.to_string());
    }
    let (code, output) = runner(&argv);
    if wait && code != 0 && is_timeout_output(&output) {
        return tool_result(
            format!(
                "Follow-up message delivered to {target}; subagent is still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` with targets=[\"{target}\"] to continue waiting rather than polling `kite_subagent_read`."
            ),
            false,
        );
    }
    tool_result(extract_text_from_cli_output(&output), code != 0)
}

pub(crate) fn handle_subagent_wait(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let timeout_ms = bounded_mcp_timeout_ms(args);
    let targets: Vec<String> = args
        .get("targets")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(normalize_thread_target)
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    if !targets.is_empty() {
        let started = std::time::Instant::now();
        let budget = std::time::Duration::from_millis(timeout_ms);
        let mut sections = Vec::with_capacity(targets.len());
        let mut still_running = Vec::new();
        let mut any_error = false;
        for (idx, target) in targets.iter().enumerate() {
            let remaining_ms = budget.saturating_sub(started.elapsed()).as_millis() as u64;
            let wait_argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "wait".to_string(),
                target.clone(),
                "--until".to_string(),
                "done,error,gone,blocked".to_string(),
                "--timeout-ms".to_string(),
                remaining_ms.to_string(),
            ];
            let (wait_code, wait_out) = runner(&wait_argv);
            if wait_code != 0 {
                if is_timeout_output(&wait_out) {
                    still_running.push(target.clone());
                } else {
                    any_error = true;
                    sections.push(format!(
                        "=== Subagent {} ({target}) ===\n{}",
                        idx + 1,
                        extract_text_from_cli_output(&wait_out)
                    ));
                }
                continue;
            }
            let formatted = read_and_format_settled_subagent(target, runner);
            if targets.len() == 1 && still_running.is_empty() && !any_error {
                sections.push(formatted);
            } else {
                sections.push(format!(
                    "=== Subagent {} ({target}) ===\n{formatted}",
                    idx + 1
                ));
            }
        }
        if !still_running.is_empty() {
            let wait_targets_json = serde_json::to_string(&still_running)
                .unwrap_or_else(|_| format!("{still_running:?}"));
            let diag = format_active_subagent_wait_diagnostics(&still_running, runner);
            let stall_hint = if diag.contains("[STALL WARNING:") {
                " One or more workers triggered a stall warning above — steer them via `kite_subagent_send` or terminate hung workers cleanly via `kite_subagent_stop` instead of waiting blindly."
            } else {
                ""
            };
            sections.push(format!(
                "Subagent(s) still running after {timeout_ms}ms wait slice: {}.{diag}\nCall `kite_subagent_wait` again with targets={wait_targets_json} to continue waiting; do NOT poll `kite_subagent_read` while they are active.{stall_hint}",
                still_running.join(", ")
            ));
        }
        return tool_result(sections.join("\n\n"), any_error);
    }

    let children_mode = args
        .get("children")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|m| matches!(*m, "all" | "any"))
        .unwrap_or("all");
    let wait_argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "wait".to_string(),
        "--children".to_string(),
        children_mode.to_string(),
        "--timeout-ms".to_string(),
        timeout_ms.to_string(),
    ];
    let (wait_code, wait_out) = runner(&wait_argv);
    if wait_code != 0 {
        if is_timeout_output(&wait_out) {
            return tool_result(
                format!(
                    "Child subagents (children=\"{children_mode}\") are still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` again with children=\"{children_mode}\" to continue waiting; do NOT poll `kite_subagent_read` while they are active."
                ),
                false,
            );
        }
        return tool_result(extract_text_from_cli_output(&wait_out), true);
    }
    let settled_targets = serde_json::from_str::<Value>(wait_out.trim())
        .ok()
        .map(|v| super::super::host::extract_spawned_thread_addresses(&v))
        .unwrap_or_default();
    if settled_targets.is_empty() {
        return tool_result(extract_text_from_cli_output(&wait_out), false);
    }
    let mut sections = Vec::with_capacity(settled_targets.len());
    for (idx, target) in settled_targets.iter().enumerate() {
        let formatted = read_and_format_settled_subagent(target, runner);
        if settled_targets.len() == 1 {
            sections.push(formatted);
        } else {
            sections.push(format!(
                "=== Subagent {} ({target}) ===\n{formatted}",
                idx + 1
            ));
        }
    }
    tool_result(sections.join("\n\n"), false)
}

pub(crate) fn handle_subagent_read(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let target_raw = args
        .get("target")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let target = normalize_thread_target(target_raw);
    if target.is_empty() {
        return tool_result("kite_subagent_read requires a non-empty 'target'.", true);
    }
    let last = args.get("last").and_then(Value::as_bool).unwrap_or(true);
    let lines = args.get("lines").and_then(Value::as_u64).unwrap_or(80);
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "read".to_string(),
        target,
        "--lines".to_string(),
        lines.to_string(),
    ];
    if last {
        argv.push("--last".to_string());
    }
    let (code, output) = runner(&argv);
    let bounded = truncate_tail_chars(&extract_text_from_cli_output(&output), MAX_MCP_READ_CHARS);
    tool_result(bounded, code != 0)
}

pub(crate) fn handle_subagent_stop(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let target_raw = args
        .get("target")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let target = normalize_thread_target(target_raw);
    if target.is_empty() {
        return tool_result("kite_subagent_stop requires a non-empty 'target'.", true);
    }
    let reason = args
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "kill".to_string(),
        target.clone(),
    ];
    let (code, output) = runner(&argv);
    if code != 0 {
        return tool_result(extract_text_from_cli_output(&output), true);
    }
    let msg = match reason {
        Some(r) => format!("Stopped subagent {target} ({r})."),
        None => format!("Stopped subagent {target}."),
    };
    tool_result(msg, false)
}
