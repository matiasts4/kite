use super::super::{bounded_mcp_timeout_ms, extract_text_from_cli_output, tool_result};
use serde_json::Value;

pub(crate) fn handle_bg_task(
    args: &Value,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "bg-task".to_string(),
    ];
    match action {
        "run" => {
            let command = args
                .get("command")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if command.is_empty() {
                return tool_result("kite_bg_task action='run' requires non-empty 'command'.", true);
            }
            argv.push("run".to_string());
            argv.push("--command".to_string());
            argv.push(command.to_string());
            if let Some(cwd) = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--cwd".to_string());
                argv.push(cwd.to_string());
            }
            if let Some(label) = args
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--label".to_string());
                argv.push(label.to_string());
            }
            if let Some(wake_policy) = args
                .get("wake_policy")
                .or_else(|| args.get("wakePolicy"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wake-policy".to_string());
                argv.push(wake_policy.to_string());
            }
            if let Some(batch_group) = args
                .get("batch_group")
                .or_else(|| args.get("batchGroup"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--batch-group".to_string());
                argv.push(batch_group.to_string());
            }
            if let Some(wait_for) = args
                .get("wait_for")
                .or_else(|| args.get("waitFor"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wait-for".to_string());
                argv.push(wait_for.to_string());
            }
            if let Some(wait_ms) = args
                .get("wait_ms")
                .or_else(|| args.get("waitMs"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--wait-ms".to_string());
                argv.push(wait_ms.to_string());
            }
            if let Some(timeout_ms) = args
                .get("timeout_ms")
                .or_else(|| args.get("timeoutMs"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--timeout-ms".to_string());
                argv.push(timeout_ms.to_string());
            }
            if let Some(max_chars) = args
                .get("max_chars")
                .or_else(|| args.get("maxChars"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--max-chars".to_string());
                argv.push(max_chars.to_string());
            }
        }
        "list" => {
            argv.push("list".to_string());
            if let Some(scope) = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--scope".to_string());
                argv.push(scope.to_string());
            }
        }
        "read" => {
            let task_id = args
                .get("task_id")
                .or_else(|| args.get("taskId"))
                .or_else(|| args.get("target"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if task_id.is_empty() {
                return tool_result("kite_bg_task action='read' requires non-empty 'task_id'.", true);
            }
            argv.push("read".to_string());
            argv.push("--task-id".to_string());
            argv.push(task_id.to_string());
            if let Some(max_chars) = args
                .get("max_chars")
                .or_else(|| args.get("maxChars"))
                .and_then(Value::as_u64)
            {
                argv.push("--max-chars".to_string());
                argv.push(max_chars.to_string());
            }
            if let Some(wait_for) = args
                .get("wait_for")
                .or_else(|| args.get("waitFor"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wait-for".to_string());
                argv.push(wait_for.to_string());
            }
            if let Some(wait_ms) = args
                .get("wait_ms")
                .or_else(|| args.get("waitMs"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--wait-ms".to_string());
                argv.push(wait_ms.to_string());
            }
            if let Some(timeout_ms) = args
                .get("timeout_ms")
                .or_else(|| args.get("timeoutMs"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--timeout-ms".to_string());
                argv.push(timeout_ms.to_string());
            }
        }
        "write" => {
            let task_id = args
                .get("task_id")
                .or_else(|| args.get("taskId"))
                .or_else(|| args.get("target"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if task_id.is_empty() {
                return tool_result("kite_bg_task action='write' requires non-empty 'task_id'.", true);
            }
            let input = args.get("input").and_then(Value::as_str).unwrap_or("");
            if input.is_empty() {
                return tool_result("kite_bg_task action='write' requires non-empty 'input'.", true);
            }
            argv.push("write".to_string());
            argv.push("--task-id".to_string());
            argv.push(task_id.to_string());
            argv.push("--input".to_string());
            argv.push(input.to_string());
            if let Some(wait_for) = args
                .get("wait_for")
                .or_else(|| args.get("waitFor"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wait-for".to_string());
                argv.push(wait_for.to_string());
            }
            if let Some(wait_ms) = args
                .get("wait_ms")
                .or_else(|| args.get("waitMs"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--wait-ms".to_string());
                argv.push(wait_ms.to_string());
            }
            if let Some(timeout_ms) = args
                .get("timeout_ms")
                .or_else(|| args.get("timeoutMs"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--timeout-ms".to_string());
                argv.push(timeout_ms.to_string());
            }
            if let Some(max_chars) = args
                .get("max_chars")
                .or_else(|| args.get("maxChars"))
                .and_then(Value::as_u64)
                .filter(|&n| n > 0)
            {
                argv.push("--max-chars".to_string());
                argv.push(max_chars.to_string());
            }
        }
        "stop" => {
            let task_id = args
                .get("task_id")
                .or_else(|| args.get("taskId"))
                .or_else(|| args.get("target"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if task_id.is_empty() {
                return tool_result("kite_bg_task action='stop' requires non-empty 'task_id'.", true);
            }
            argv.push("stop".to_string());
            argv.push("--task-id".to_string());
            argv.push(task_id.to_string());
            if args.get("force").and_then(Value::as_bool) == Some(true) {
                argv.push("--force".to_string());
            }
        }
        "watch" => {
            let target = args
                .get("target")
                .or_else(|| args.get("task_id"))
                .or_else(|| args.get("taskId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if target.is_empty() {
                return tool_result("kite_bg_task action='watch' requires non-empty 'target'.", true);
            }
            argv.push("watch".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            if let Some(label) = args
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--label".to_string());
                argv.push(label.to_string());
            }
            if let Some(wake_policy) = args
                .get("wake_policy")
                .or_else(|| args.get("wakePolicy"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wake-policy".to_string());
                argv.push(wake_policy.to_string());
            }
            if let Some(batch_group) = args
                .get("batch_group")
                .or_else(|| args.get("batchGroup"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--batch-group".to_string());
                argv.push(batch_group.to_string());
            }
        }
        "unwatch" => {
            let target = args
                .get("target")
                .or_else(|| args.get("task_id"))
                .or_else(|| args.get("taskId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if target.is_empty() {
                return tool_result("kite_bg_task action='unwatch' requires non-empty 'target'.", true);
            }
            argv.push("unwatch".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
        }
        other => {
            return tool_result(
                format!("Unknown kite_bg_task action '{other}'. Expected: run, list, read, write, stop, watch, unwatch."),
                true,
            );
        }
    }
    let (code, out) = runner(&argv);
    tool_result(extract_text_from_cli_output(&out), code != 0)
}
