use super::super::permissions::ToolPermissions;
use super::super::{bounded_mcp_timeout_ms, extract_text_from_cli_output, tool_result};
use serde_json::Value;

pub(crate) fn handle_routine(
    args: &Value,
    perms: &ToolPermissions,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let agent_id = args
        .get("agent_id")
        .or_else(|| args.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(perms.agent_id.as_deref());
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "routine".to_string(),
    ];
    match action {
        "list" => {
            argv.push("list".to_string());
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "create" => {
            let name = args.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let prompt = args.get("prompt").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if name.is_empty() || prompt.is_empty() {
                return tool_result("kite_routine action='create' requires non-empty 'name' and 'prompt'.", true);
            }
            argv.push("create".to_string());
            argv.push("--name".to_string());
            argv.push(name.to_string());
            argv.push("--prompt".to_string());
            argv.push(prompt.to_string());
            if let Some(secs) = args.get("cadence_seconds").or_else(|| args.get("cadenceSeconds")).and_then(Value::as_u64) {
                argv.push("--every".to_string());
                argv.push(secs.to_string());
            }
            if args.get("once").and_then(Value::as_bool) == Some(true) {
                argv.push("--once".to_string());
            }
            if let Some(by) = args.get("deadline_unix_ms").or_else(|| args.get("deadlineUnixMs")).and_then(Value::as_i64) {
                argv.push("--by".to_string());
                argv.push(by.to_string());
            }
            if let Some(item_id) = args.get("linked_item_id").or_else(|| args.get("linkedItemId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--linked-item-id".to_string());
                argv.push(item_id.to_string());
            }
            if let Some(cron) = args.get("cron_expr").or_else(|| args.get("cronExpr")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--cron".to_string());
                argv.push(cron.to_string());
            }
            if let Some(ev) = args.get("event_kind").or_else(|| args.get("eventKind")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--event-kind".to_string());
                argv.push(ev.to_string());
            }
            if let Some(pre) = args.get("precheck_command").or_else(|| args.get("precheckCommand")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--precheck".to_string());
                argv.push(pre.to_string());
            }
            if let Some(exp) = args.get("precheck_expect").or_else(|| args.get("precheckExpect")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--precheck-expect".to_string());
                argv.push(exp.to_string());
            }
            if let Some(mode) = args.get("routine_mode").or_else(|| args.get("routineMode")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--mode".to_string());
                argv.push(mode.to_string());
            }
            if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
            if let Some(nid) = args.get("node_id").or_else(|| args.get("nodeId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--node-id".to_string());
                argv.push(nid.to_string());
            }
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "toggle" => {
            let routine_id = args.get("routine_id").or_else(|| args.get("routineId")).and_then(Value::as_str).map(str::trim).unwrap_or("");
            let enabled = args.get("enabled").and_then(Value::as_bool);
            if routine_id.is_empty() || enabled.is_none() {
                return tool_result("kite_routine action='toggle' requires 'routine_id' and boolean 'enabled'.", true);
            }
            argv.push("toggle".to_string());
            argv.push("--routine-id".to_string());
            argv.push(routine_id.to_string());
            argv.push("--enabled".to_string());
            argv.push(if enabled.unwrap_or(false) { "true" } else { "false" }.to_string());
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "run" => {
            let routine_id = args.get("routine_id").or_else(|| args.get("routineId")).and_then(Value::as_str).map(str::trim).unwrap_or("");
            if routine_id.is_empty() {
                return tool_result("kite_routine action='run' requires 'routine_id'.", true);
            }
            argv.push("run".to_string());
            argv.push("--routine-id".to_string());
            argv.push(routine_id.to_string());
            if let Some(aid) = agent_id {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "notepad_get" | "notepad_set" | "notepad_delete" | "notepad_list" => {
            let Some(aid) = agent_id else {
                return tool_result(
                    format!("kite_routine action='{action}' requires agent_id."),
                    true,
                );
            };
            let routine_id = args
                .get("routine_id")
                .or_else(|| args.get("routineId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if routine_id.is_empty() {
                return tool_result(
                    format!("kite_routine action='{action}' requires 'routine_id'."),
                    true,
                );
            }
            let root = crate::agent_mind::agents_root();
            let res = match action {
                "notepad_list" => {
                    crate::routines::routine_notepad_list_at(&root, aid, routine_id)
                }
                "notepad_get" => {
                    let key = args.get("key").and_then(Value::as_str).unwrap_or("");
                    crate::routines::routine_notepad_get_at(&root, aid, routine_id, key)
                }
                "notepad_set" => {
                    let key = args.get("key").and_then(Value::as_str).unwrap_or("");
                    let value = args.get("value").and_then(Value::as_str).unwrap_or("");
                    crate::routines::routine_notepad_set_at(
                        &root, aid, routine_id, key, value,
                    )
                }
                "notepad_delete" => {
                    let key = args.get("key").and_then(Value::as_str).unwrap_or("");
                    crate::routines::routine_notepad_delete_at(&root, aid, routine_id, key)
                }
                _ => unreachable!(),
            };
            match res {
                Ok(val) => tool_result(val.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        "watch_pr" | "list_pr_watches" | "pause_pr_watch" => {
            let root = crate::agent_mind::agents_root();
            handle_routine_pr_watch_at(&root, action, args, agent_id)
        }
        other => tool_result(
            format!("Unknown kite_routine action '{other}'. Expected: list, create, toggle, run, notepad_get, notepad_set, notepad_delete, notepad_list, watch_pr, list_pr_watches, pause_pr_watch."),
            true,
        ),
    }
}

pub(crate) fn handle_routine_pr_watch_at(
    root: &std::path::Path,
    action: &str,
    args: &Value,
    agent_id: Option<&str>,
) -> Value {
    let now_unix_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    match action {
        "list_pr_watches" => {
            let watches = crate::routines::pr_watch::list_pr_watches_at(root, agent_id);
            tool_result(serde_json::json!({ "watches": watches }).to_string(), false)
        }
        "watch_pr" => {
            let Some(aid) = agent_id else {
                return tool_result("kite_routine action='watch_pr' requires agent_id.", true);
            };
            let pr_subject = args
                .get("pr_subject")
                .or_else(|| args.get("prSubject"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if pr_subject.is_empty() {
                return tool_result("kite_routine action='watch_pr' requires 'pr_subject'.", true);
            }
            let pr_url = args
                .get("pr_url")
                .or_else(|| args.get("prUrl"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let linked_item_id = args
                .get("linked_item_id")
                .or_else(|| args.get("linkedItemId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            match crate::routines::pr_watch::register_pr_watch_at(
                root,
                aid,
                pr_subject,
                pr_url,
                linked_item_id,
                now_unix_ms,
            ) {
                Ok(watch) => tool_result(serde_json::json!({ "watch": watch }).to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        "pause_pr_watch" => {
            let Some(aid) = agent_id else {
                return tool_result(
                    "kite_routine action='pause_pr_watch' requires agent_id.",
                    true,
                );
            };
            let watch_id = args
                .get("watch_id")
                .or_else(|| args.get("watchId"))
                .or_else(|| args.get("id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if watch_id.is_empty() {
                return tool_result(
                    "kite_routine action='pause_pr_watch' requires 'watch_id'.",
                    true,
                );
            }
            let reason = args
                .get("reason")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("manual_stop");
            match crate::routines::pr_watch::pause_pr_watch_at(
                root,
                aid,
                watch_id,
                reason,
                now_unix_ms,
            ) {
                Ok(watch) => tool_result(serde_json::json!({ "watch": watch }).to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        _ => unreachable!(),
    }
}

pub(crate) fn handle_teammate(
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
        "teammate".to_string(),
    ];
    match action {
        "list" => {
            argv.push("list".to_string());
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "send" => {
            let target = args.get("target").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let message = args.get("message").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if target.is_empty() || message.is_empty() {
                return tool_result("kite_teammate action='send' requires non-empty 'target' and 'message'.", true);
            }
            argv.push("send".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            argv.push("--message".to_string());
            argv.push(message.to_string());
            if let Some(watch) = args.get("watch").and_then(Value::as_bool) {
                argv.push(if watch { "--watch" } else { "--no-watch" }.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "delegate" => {
            let target = args.get("target").and_then(Value::as_str).map(str::trim).unwrap_or("");
            let task = args.get("task").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if target.is_empty() || task.is_empty() {
                return tool_result("kite_teammate action='delegate' requires non-empty 'target' and 'task'.", true);
            }
            argv.push("delegate".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            argv.push("--task".to_string());
            argv.push(task.to_string());
            if args.get("wait").and_then(Value::as_bool).unwrap_or(false) {
                argv.push("--wait".to_string());
                let timeout_ms = bounded_mcp_timeout_ms(args);
                argv.push("--timeout-ms".to_string());
                argv.push(timeout_ms.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        other => tool_result(
            format!("Unknown kite_teammate action '{other}'. Expected: list, send, delegate."),
            true,
        ),
    }
}

pub(crate) fn handle_tasks(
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
        "tasks".to_string(),
    ];
    match action {
        "list" => {
            argv.push("list".to_string());
            if let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--state".to_string());
                argv.push(state.to_string());
            }
            if let Some(label) = args.get("label").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--label".to_string());
                argv.push(label.to_string());
            }
            if let Some(project) = args.get("project").or_else(|| args.get("projectId")).or_else(|| args.get("project_id")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--project".to_string());
                argv.push(project.to_string());
            }
            if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--odd-path".to_string());
                argv.push(odd_path.to_string());
            }
            if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                argv.push("--limit".to_string());
                argv.push(limit.to_string());
            }
        }
        "get" => {
            let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_tasks get requires non-empty 'id'.", true);
            };
            argv.push("get".to_string());
            argv.push("--id".to_string());
            argv.push(id.to_string());
        }
        "create" => {
            let Some(title) = args.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_tasks create requires non-empty 'title'.", true);
            };
            argv.push("create".to_string());
            argv.push("--title".to_string());
            argv.push(title.to_string());
            if let Some(desc) = args.get("description").and_then(Value::as_str) {
                argv.push("--description".to_string());
                argv.push(desc.to_string());
            }
            if let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--state".to_string());
                argv.push(state.to_string());
            }
            if let Some(priority) = args.get("priority").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--priority".to_string());
                argv.push(priority.to_string());
            }
            if let Some(labels) = args.get("labels").and_then(Value::as_array) {
                let csv: Vec<&str> = labels.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).collect();
                if !csv.is_empty() {
                    argv.push("--labels".to_string());
                    argv.push(csv.join(","));
                }
            }
            if let Some(project) = args.get("project").or_else(|| args.get("projectId")).or_else(|| args.get("project_id")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--project".to_string());
                argv.push(project.to_string());
            }
            if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--odd-path".to_string());
                argv.push(odd_path.to_string());
            }
            if let Some(source_agent) = args.get("source_agent").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--source-agent".to_string());
                argv.push(source_agent.to_string());
            }
            if let Some(source_thread_id) = args.get("source_thread_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--source-thread-id".to_string());
                argv.push(source_thread_id.to_string());
            }
        }
        "update" => {
            let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_tasks update requires non-empty 'id'.", true);
            };
            argv.push("update".to_string());
            argv.push("--id".to_string());
            argv.push(id.to_string());
            if let Some(title) = args.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--title".to_string());
                argv.push(title.to_string());
            }
            if let Some(desc) = args.get("description").and_then(Value::as_str) {
                argv.push("--description".to_string());
                argv.push(desc.to_string());
            }
            if let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--state".to_string());
                argv.push(state.to_string());
            }
            if let Some(priority) = args.get("priority").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--priority".to_string());
                argv.push(priority.to_string());
            }
            if let Some(labels) = args.get("labels").and_then(Value::as_array) {
                let csv: Vec<&str> = labels.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).collect();
                argv.push("--labels".to_string());
                argv.push(csv.join(","));
            }
            if let Some(project) = args.get("project").or_else(|| args.get("projectId")).or_else(|| args.get("project_id")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--project".to_string());
                argv.push(project.to_string());
            }
            if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--odd-path".to_string());
                argv.push(odd_path.to_string());
            }
        }
        "move_state" => {
            let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_tasks move_state requires non-empty 'id'.", true);
            };
            let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_tasks move_state requires non-empty 'state'.", true);
            };
            argv.push("move_state".to_string());
            argv.push("--id".to_string());
            argv.push(id.to_string());
            argv.push("--state".to_string());
            argv.push(state.to_string());
        }
        other => {
            return tool_result(
                format!("Unknown kite_tasks action '{other}'. Expected: list, get, create, update, move_state."),
                true,
            );
        }
    }
    let (code, output) = runner(&argv);
    tool_result(extract_text_from_cli_output(&output), code != 0)
}
