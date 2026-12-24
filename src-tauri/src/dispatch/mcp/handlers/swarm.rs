use super::super::permissions::is_readonly_swarm_allowed_action;
use super::super::{
    bounded_mcp_timeout_ms, extract_text_from_cli_output, normalize_workspace_arg, tool_result,
    McpRunner,
};
use serde_json::Value;

pub(crate) fn build_swarm_add_member_argv(
    member: &Value,
    default_override_stack: bool,
    default_fork: Option<&str>,
) -> Result<Vec<String>, String> {
    let name = member
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Swarm member requires a non-empty 'name'.".to_string())?;
    let tasks: Vec<String> = member
        .get("tasks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let brief = member
        .get("brief")
        .or_else(|| member.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if brief.is_none() && tasks.is_empty() {
        return Err(format!(
            "Swarm member '{name}' requires a non-empty 'brief' or 'tasks'."
        ));
    }

    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "swarm".to_string(),
        "add".to_string(),
        "--name".to_string(),
        name.to_string(),
    ];
    if let Some(provider) = member
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--provider".to_string());
        argv.push(provider.to_string());
    }
    if let Some(model) = member
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--model".to_string());
        argv.push(model.to_string());
    }
    if let Some(effort) = member
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--effort".to_string());
        argv.push(effort.to_string());
    }
    if let Some(workspace) = member
        .get("workspace")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--workspace".to_string());
        argv.push(normalize_workspace_arg(workspace).to_string());
    }
    if let Some(title) = member
        .get("title")
        .or_else(|| member.get("label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--title".to_string());
        argv.push(title.to_string());
    }
    if let Some(role) = member
        .get("role")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--role".to_string());
        argv.push(role.to_string());
    }
    if let Some(system_role) = member
        .get("system_role")
        .or_else(|| member.get("systemRole"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--system-role".to_string());
        argv.push(system_role.to_string());
    }
    if let Some(channel) = member
        .get("channel")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--channel".to_string());
        argv.push(channel.to_string());
    }
    if let Some(fork) = member
        .get("fork")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(default_fork)
    {
        argv.push("--fork".to_string());
        argv.push(fork.to_string());
    }
    if let Some(n) = member
        .get("n")
        .or_else(|| member.get("count"))
        .and_then(Value::as_u64)
    {
        argv.push("--n".to_string());
        argv.push(n.to_string());
    }
    for task in &tasks {
        argv.push("--task".to_string());
        argv.push(task.clone());
    }
    let override_stack = member
        .get("override_stack")
        .or_else(|| member.get("overrideStack"))
        .and_then(Value::as_bool)
        .unwrap_or(default_override_stack);
    if override_stack {
        argv.push("--override-stack".to_string());
    }
    if let Some(brief_text) = brief {
        argv.push("--brief".to_string());
        argv.push(brief_text.to_string());
    }
    Ok(argv)
}

/// Execute a `tools/call` request using an injectable CLI runner for testability.

pub(crate) fn handle_swarm(
    args: &Value,
    runner_mode: McpRunner<'_>,
    runner: &dyn Fn(&[String]) -> (i32, String),
    readonly_swarm_worker: bool,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if readonly_swarm_worker && !is_readonly_swarm_allowed_action(action) {
        return tool_result(
            format!(
                "Permission denied: read-only Swarm worker cannot execute kite_swarm action '{action}'. Allowed board actions: post, read, status, view, wait."
            ),
            true,
        );
    }
    let default_override_stack = args
        .get("override_stack")
        .or_else(|| args.get("overrideStack"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let default_fork = args
        .get("fork")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    match action {
        "title" => {
            let title = args
                .get("title")
                .or_else(|| args.get("message"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if title.is_empty() {
                return tool_result("kite_swarm action='title' requires 'title'.", true);
            }
            let argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "title".to_string(),
                title.to_string(),
            ];
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "add" => {
            if let Some(members) = args
                .get("members")
                .and_then(Value::as_array)
                .filter(|arr| !arr.is_empty())
            {
                let prepared: Vec<Result<Vec<String>, String>> = members
                    .iter()
                    .map(|member| {
                        build_swarm_add_member_argv(
                            member,
                            default_override_stack,
                            default_fork,
                        )
                    })
                    .collect();
                let results: Vec<(bool, String)> = match runner_mode {
                    McpRunner::Parallel(sync_runner)
                        if prepared.iter().filter(|r| r.is_ok()).count() > 1 =>
                    {
                        let slots: Vec<std::sync::Mutex<Option<(bool, String)>>> =
                            (0..prepared.len())
                                .map(|_| std::sync::Mutex::new(None))
                                .collect();
                        std::thread::scope(|scope| {
                            for (idx, item) in prepared.iter().enumerate() {
                                let slot = &slots[idx];
                                match item {
                                    Ok(argv) => {
                                        scope.spawn(move || {
                                            let (code, out) = sync_runner(argv);
                                            let entry = (
                                                code != 0,
                                                extract_text_from_cli_output(&out),
                                            );
                                            if let Ok(mut guard) = slot.lock() {
                                                *guard = Some(entry);
                                            }
                                        });
                                    }
                                    Err(err) => {
                                        if let Ok(mut guard) = slot.lock() {
                                            *guard = Some((true, err.clone()));
                                        }
                                    }
                                }
                            }
                        });
                        slots
                            .into_iter()
                            .map(|m| {
                                m.into_inner()
                                    .unwrap_or_else(|p| p.into_inner())
                                    .unwrap_or((true, "member spawn panicked".to_string()))
                            })
                            .collect()
                    }
                    _ => prepared
                        .into_iter()
                        .map(|item| match item {
                            Ok(argv) => {
                                let (code, out) = runner(&argv);
                                (code != 0, extract_text_from_cli_output(&out))
                            }
                            Err(err) => (true, err),
                        })
                        .collect(),
                };
                let any_error = results.iter().any(|(is_err, _)| *is_err);
                let outputs: Vec<String> =
                    results.into_iter().map(|(_, text)| text).collect();
                return tool_result(outputs.join("\n"), any_error);
            }
            match build_swarm_add_member_argv(args, default_override_stack, default_fork) {
                Ok(argv) => {
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                Err(err) => tool_result(err, true),
            }
        }
        "post" => {
            let message = args
                .get("message")
                .or_else(|| args.get("brief"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if message.is_empty() {
                return tool_result("kite_swarm action='post' requires 'message'.", true);
            }
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "post".to_string(),
            ];
            if let Some(ch) = args
                .get("channel")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--channel".to_string());
                argv.push(ch.to_string());
            }
            argv.push(message.to_string());
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "read" => {
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "read".to_string(),
            ];
            if let Some(since) = args.get("since").and_then(Value::as_u64) {
                argv.push("--since".to_string());
                argv.push(since.to_string());
            }
            if let Some(ch) = args
                .get("channel")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--channel".to_string());
                argv.push(ch.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "wait" => {
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "wait".to_string(),
            ];
            if let Some(since) = args.get("since").and_then(Value::as_u64) {
                argv.push("--since".to_string());
                argv.push(since.to_string());
            }
            if let Some(mentions_only) = args
                .get("mentions_only")
                .or_else(|| args.get("mentionsOnly"))
                .and_then(Value::as_bool)
            {
                argv.push("--mentions-only".to_string());
                argv.push(if mentions_only { "true" } else { "false" }.to_string());
            }
            if let Some(raw_wait_for) =
                args.get("wait_for").or_else(|| args.get("waitFor"))
            {
                let mut targets: Vec<String> = Vec::new();
                match raw_wait_for {
                    Value::Array(arr) => {
                        for item in arr.iter().filter_map(Value::as_str) {
                            for part in item.split(',') {
                                let m = part.trim().trim_start_matches('@').to_string();
                                if !m.is_empty() && !targets.contains(&m) {
                                    targets.push(m);
                                }
                            }
                        }
                    }
                    Value::String(s) => {
                        for part in s.split(',') {
                            let m = part.trim().trim_start_matches('@').to_string();
                            if !m.is_empty() && !targets.contains(&m) {
                                targets.push(m);
                            }
                        }
                    }
                    _ => {}
                }
                if !targets.is_empty() {
                    argv.push("--wait-for".to_string());
                    argv.push(targets.join(","));
                }
            }
            if let Some(until) = args
                .get("until")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let norm = until.to_ascii_lowercase();
                if !matches!(norm.as_str(), "any" | "all_settled") {
                    return tool_result(
                        format!(
                            "Invalid kite_swarm wait 'until' value '{until}'. Expected: any, all_settled."
                        ),
                        true,
                    );
                }
                argv.push("--until".to_string());
                argv.push(norm);
            }
            if let Some(ch) = args
                .get("channel")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--channel".to_string());
                argv.push(ch.to_string());
            }
            let timeout_ms = bounded_mcp_timeout_ms(args);
            argv.push("--timeout-ms".to_string());
            argv.push(timeout_ms.to_string());
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "status" => {
            let argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "status".to_string(),
            ];
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "model" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let model = args
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if name.is_empty() || model.is_empty() {
                return tool_result(
                    "kite_swarm action='model' requires 'name' and 'model'.",
                    true,
                );
            }
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "model".to_string(),
                "--name".to_string(),
                name.to_string(),
                "--model".to_string(),
                model.to_string(),
            ];
            if let Some(provider) = args
                .get("provider")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--provider".to_string());
                argv.push(provider.to_string());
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
            if default_override_stack {
                argv.push("--override-stack".to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "kill" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if name.is_empty() {
                return tool_result("kite_swarm action='kill' requires 'name'.", true);
            }
            let argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "kill".to_string(),
                "--name".to_string(),
                name.to_string(),
            ];
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "channel" => {
            let raw_ch = args
                .get("channel")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("list");
            let mut parts = raw_ch.split_whitespace();
            let first = parts.next().unwrap_or("list");
            let (sub_action, ch_name) = match first {
                "create" | "subscribe" | "unsubscribe" | "archive" | "list" => {
                    (first, parts.next())
                }
                other => ("create", Some(other)),
            };
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "channel".to_string(),
                sub_action.to_string(),
            ];
            if let Some(ch) = ch_name.filter(|s| !s.is_empty()) {
                argv.push("--channel".to_string());
                argv.push(ch.to_string());
            }
            if let Some(topic) = args
                .get("title")
                .or_else(|| args.get("message"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--topic".to_string());
                argv.push(topic.to_string());
            }
            if let Some(member) = args
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--name".to_string());
                argv.push(member.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "view" => {
            let view_json = args
                .get("view_json")
                .or_else(|| args.get("viewJson"))
                .or_else(|| args.get("json"))
                .and_then(|v| match v {
                    Value::String(s) => {
                        let trimmed = s.trim();
                        if trimmed.is_empty() {
                            None
                        } else {
                            Some(trimmed.to_string())
                        }
                    }
                    Value::Null => None,
                    other => serde_json::to_string(other).ok(),
                });
            let view_html = args
                .get("view_html")
                .or_else(|| args.get("viewHtml"))
                .or_else(|| args.get("html"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if view_json.is_none() && view_html.is_none() {
                return tool_result(
                    "kite_swarm action='view' requires 'view_json' and/or 'view_html'.",
                    true,
                );
            }
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "view".to_string(),
            ];
            if let Some(json_str) = view_json {
                argv.push("--json".to_string());
                argv.push(json_str);
            }
            if let Some(html_str) = view_html {
                argv.push("--html".to_string());
                argv.push(html_str);
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "merge" => {
            let name = args
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if name.is_empty() {
                return tool_result("kite_swarm action='merge' requires 'name'.", true);
            }
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "merge".to_string(),
                "--name".to_string(),
                name.to_string(),
            ];
            let cleanup = args
                .get("cleanup")
                .and_then(Value::as_bool)
                .unwrap_or(true);
            if cleanup {
                argv.push("--cleanup".to_string());
            } else {
                argv.push("--no-cleanup".to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "analytics" => {
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "analytics".to_string(),
            ];
            if let Some(min_count) = args
                .get("min_count")
                .or_else(|| args.get("minCount"))
                .and_then(Value::as_u64)
            {
                if min_count == 0 {
                    return tool_result(
                        "kite_swarm action='analytics' requires 'min_count' >= 1.",
                        true,
                    );
                }
                argv.push("--min-count".to_string());
                argv.push(min_count.to_string());
            }
            if args.get("json").and_then(Value::as_bool).unwrap_or(false) {
                argv.push("--json".to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "radar" => {
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "radar".to_string(),
            ];
            if let Some(since_seq) = args
                .get("since")
                .or_else(|| args.get("since_seq"))
                .and_then(Value::as_i64)
            {
                argv.push("--since-seq".to_string());
                argv.push(since_seq.to_string());
            }
            if let Some(max_tokens) = args
                .get("max_tokens")
                .or_else(|| args.get("maxTokens"))
                .and_then(Value::as_u64)
            {
                argv.push("--max-tokens".to_string());
                argv.push(max_tokens.to_string());
            }
            if args.get("json").and_then(Value::as_bool).unwrap_or(false) {
                argv.push("--json".to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "claim" => {
            let target = args
                .get("target")
                .or_else(|| args.get("file"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if target.is_empty() {
                return tool_result("kite_swarm action='claim' requires 'target'.", true);
            }
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "claim".to_string(),
                "--target".to_string(),
                target.to_string(),
            ];
            if let Some(kind) = args
                .get("claim_kind")
                .or_else(|| args.get("claimKind"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--kind".to_string());
                argv.push(kind.to_string());
            }
            if let Some(mode) = args
                .get("claim_mode")
                .or_else(|| args.get("claimMode"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--mode".to_string());
                argv.push(mode.to_string());
            }
            if let Some(note) = args
                .get("message")
                .or_else(|| args.get("note"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--note".to_string());
                argv.push(note.to_string());
            }
            if let Some(tx_id) = args
                .get("tx_id")
                .or_else(|| args.get("txId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--tx-id".to_string());
                argv.push(tx_id.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "inspect_peer" => {
            let tx_id = args
                .get("tx_id")
                .or_else(|| args.get("txId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if tx_id.is_empty() {
                return tool_result("kite_swarm action='inspect_peer' requires 'tx_id'.", true);
            }
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "inspect-peer".to_string(),
                "--tx-id".to_string(),
                tx_id.to_string(),
            ];
            if let Some(mode) = args
                .get("inspect_mode")
                .or_else(|| args.get("inspectMode"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--mode".to_string());
                argv.push(mode.to_string());
            }
            if let Some(file) = args
                .get("file")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--file".to_string());
                argv.push(file.to_string());
            }
            if let Some(s) = args.get("start_line").and_then(Value::as_u64) {
                argv.push("--start-line".to_string());
                argv.push(s.to_string());
            }
            if let Some(e) = args.get("end_line").and_then(Value::as_u64) {
                argv.push("--end-line".to_string());
                argv.push(e.to_string());
            }
            if let Some(b) = args.get("max_bytes").and_then(Value::as_u64) {
                argv.push("--max-bytes".to_string());
                argv.push(b.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "check_overlap" => {
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "swarm".to_string(),
                "check-overlap".to_string(),
            ];
            if let Some(tx_id) = args
                .get("tx_id")
                .or_else(|| args.get("txId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--tx-id".to_string());
                argv.push(tx_id.to_string());
            }
            if let Some(paths) = args.get("paths").and_then(Value::as_array) {
                let joined: Vec<&str> = paths
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .collect();
                if !joined.is_empty() {
                    argv.push("--paths".to_string());
                    argv.push(joined.join(","));
                }
            }
            if args.get("pre_land").and_then(Value::as_bool).unwrap_or(false) {
                argv.push("--pre-land".to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        other => tool_result(
            format!(
                "Unknown kite_swarm action '{other}'. Expected: title, add, post, read, wait, status, model, kill, channel, view, merge, analytics, radar, claim, inspect_peer, check_overlap."
            ),
            true,
        ),
    }
}
