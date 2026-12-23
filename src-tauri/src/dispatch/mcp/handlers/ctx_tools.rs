use super::super::cwd::{env_opt_str, resolve_mcp_default_cwd_with_context};
use super::super::permissions::{McpCallContext, ToolPermissions};
use super::super::tool_result;
use super::ctx::{open_mcp_ctx_engine, resolve_mcp_telemetry_agent};
use serde_json::Value;
use std::time::Duration;

const BATCH_SEARCH_DAEMON_TIMEOUT: Duration = Duration::from_secs(30);
const RUN_CHECKS_DAEMON_TIMEOUT: Duration = Duration::from_secs(155);

fn should_probe_daemon() -> bool {
    if kite_ctx::daemon::is_daemon_disabled() {
        return false;
    }
    #[cfg(test)]
    {
        std::env::var_os(kite_ctx::daemon::ENV_DAEMON_ENDPOINT).is_some()
    }
    #[cfg(not(test))]
    {
        true
    }
}

fn try_daemon_rpc(method: &str, params: Value, timeout: Duration) -> Option<Value> {
    if !should_probe_daemon() {
        return None;
    }
    let Some(resp) = kite_ctx::daemon::client::try_call_default_with_timeout(
        method, params, false, timeout,
    ) else {
        kite_ctx::daemon::kick_daemon_auto_start_background(None);
        return None;
    };
    if resp.ok {
        resp.result
    } else {
        None
    }
}

pub(crate) fn call_kite_batch_search_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let queries_val = match args.get("queries").and_then(Value::as_array) {
        Some(arr) if !arr.is_empty() => arr,
        _ => return tool_result("kite_batch_search requires a non-empty 'queries' array.", true),
    };
    let mut queries = Vec::with_capacity(queries_val.len());
    for item in queries_val {
        let qtype = item
            .get("type")
            .or_else(|| item.get("query_type"))
            .and_then(Value::as_str)
            .unwrap_or("text")
            .to_string();
        let pattern = item
            .get("pattern")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if pattern.trim().is_empty() {
            return tool_result("kite_batch_search query item requires non-empty 'pattern'.", true);
        }
        queries.push(kite_ctx::SearchQueryItem {
            query_type: qtype,
            pattern,
            path: item.get("path").and_then(Value::as_str).map(str::to_string),
            glob: item.get("glob").and_then(Value::as_str).map(str::to_string),
            file_type: item
                .get("fileType")
                .or_else(|| item.get("file_type"))
                .and_then(Value::as_str)
                .map(str::to_string),
            multiline: item.get("multiline").and_then(Value::as_bool),
            output_mode: item
                .get("outputMode")
                .or_else(|| item.get("output_mode"))
                .and_then(Value::as_str)
                .map(str::to_string),
            sort_by: item
                .get("sortBy")
                .or_else(|| item.get("sort_by"))
                .and_then(Value::as_str)
                .map(str::to_string),
            case_sensitive: item
                .get("caseSensitive")
                .or_else(|| item.get("case_sensitive"))
                .and_then(Value::as_bool),
            context_lines: item
                .get("contextLines")
                .or_else(|| item.get("context_lines"))
                .and_then(Value::as_u64)
                .map(|v| v as usize),
            max_results: item
                .get("maxResults")
                .or_else(|| item.get("max_results"))
                .and_then(Value::as_u64)
                .map(|v| v as usize),
        });
    }
    let req = kite_ctx::BatchSearchRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        queries,
        max_bytes: args
            .get("maxBytes")
            .or_else(|| args.get("max_bytes"))
            .or_else(|| args.get("maxChars"))
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        fresh: args.get("fresh").and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
    };
    if let Ok(params) = serde_json::to_value(&req) {
        if let Some(res_val) = try_daemon_rpc("batch_search", params, BATCH_SEARCH_DAEMON_TIMEOUT) {
            if let Some(text) = res_val.get("text").and_then(Value::as_str) {
                return tool_result(text.to_string(), false);
            }
        }
    }
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_batch_search(engine.as_ref(), &req);
    tool_result(res.text, false)
}

pub(crate) fn call_kite_outline_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let paths: Vec<String> = args
        .get("paths")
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
    if paths.is_empty() {
        return tool_result("kite_outline requires a non-empty 'paths' array.", true);
    }
    let req = kite_ctx::OutlineRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        paths,
        max_bytes: args
            .get("maxBytes")
            .or_else(|| args.get("max_bytes"))
            .or_else(|| args.get("maxChars"))
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        fresh: args.get("fresh").and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
        skip_read_cache_dedup: ctx.skip_read_cache_dedup(),
    };
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_outline(engine.as_ref(), &req);
    tool_result(res.text, false)
}

pub(crate) fn call_kite_read_slices_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let outlines = args.get("outlines").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect::<Vec<_>>()
    });
    let line_ranges = args
        .get("lineRanges")
        .or_else(|| args.get("line_ranges"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        });
    let slices = args.get("slices").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(|item| {
                let path = item.get("path").and_then(Value::as_str)?.to_string();
                let ranges = item
                    .get("ranges")
                    .and_then(Value::as_array)?
                    .iter()
                    .filter_map(|pair| {
                        let a = pair.as_array()?;
                        let s = a.first()?.as_u64()? as usize;
                        let e = a.get(1)?.as_u64()? as usize;
                        Some([s, e])
                    })
                    .collect::<Vec<_>>();
                Some(kite_ctx::FileSliceSpec { path, ranges })
            })
            .collect::<Vec<_>>()
    });
    let req = kite_ctx::ReadSlicesRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        outlines,
        slices,
        line_ranges,
        max_bytes: args
            .get("maxBytes")
            .or_else(|| args.get("max_bytes"))
            .or_else(|| args.get("maxChars"))
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        fresh: args.get("fresh").and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
        skip_read_cache_dedup: ctx.skip_read_cache_dedup(),
    };
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_read_slices(engine.as_ref(), &req);
    tool_result(res.text, false)
}

pub(crate) fn call_kite_run_checks_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let cmds_val = match args
        .get("commands")
        .or_else(|| args.get("jobs"))
        .and_then(Value::as_array)
    {
        Some(arr) if !arr.is_empty() => arr,
        _ => return tool_result("kite_run_checks requires a non-empty 'commands' array.", true),
    };
    let mut commands = Vec::with_capacity(cmds_val.len());
    for item in cmds_val {
        let command = item
            .get("command")
            .or_else(|| item.get("cmd"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if command.is_empty() {
            return tool_result("kite_run_checks command item requires non-empty 'command'.", true);
        }
        let parse_dep_list = |key: &str, camel: &str| -> Vec<String> {
            item.get(key)
                .or_else(|| item.get(camel))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default()
        };
        commands.push(kite_ctx::CheckCommandItem {
            id: item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            name: item.get("name").and_then(Value::as_str).map(str::to_string),
            command,
            cwd: item.get("cwd").and_then(Value::as_str).map(str::to_string),
            timeout_sec: item
                .get("timeoutSec")
                .or_else(|| item.get("timeout_sec"))
                .and_then(Value::as_u64),
            after: parse_dep_list("after", "after"),
            after_any: parse_dep_list("after_any", "afterAny"),
            reserve_output_bytes: item
                .get("reserve_output_bytes")
                .or_else(|| item.get("reserveOutputBytes"))
                .and_then(Value::as_u64)
                .map(|v| v as usize),
        });
    }
    let max_bytes = args
        .get("maxBytes")
        .or_else(|| args.get("max_bytes"))
        .or_else(|| args.get("maxChars"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .or_else(|| Some(ctx.default_inline_mtu()));
    let req = kite_ctx::RunChecksRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        commands,
        concurrency: args
            .get("concurrency")
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        timeout_sec: args
            .get("timeoutSec")
            .or_else(|| args.get("timeout_sec"))
            .and_then(Value::as_u64),
        output_mode: args
            .get("outputMode")
            .or_else(|| args.get("output_mode"))
            .and_then(Value::as_str)
            .map(str::to_string),
        max_bytes,
        fresh: args.get("fresh").and_then(Value::as_bool),
        fail_fast: args
            .get("fail_fast")
            .or_else(|| args.get("failFast"))
            .and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
    };
    if let Ok(params) = serde_json::to_value(&req) {
        if let Some(res_val) = try_daemon_rpc("run_checks", params, RUN_CHECKS_DAEMON_TIMEOUT) {
            if let Some(text) = res_val.get("text").and_then(Value::as_str) {
                let passed = res_val.get("passed").and_then(Value::as_u64).unwrap_or(0);
                let failed = res_val.get("failed").and_then(Value::as_u64).unwrap_or(0);
                return tool_result(text.to_string(), failed > 0 && passed == 0);
            }
        }
    }
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_run_checks(engine.as_ref(), &req);
    tool_result(res.text, res.failed > 0 && res.passed == 0)
}

pub(crate) fn call_kite_web_fetch_in_process(args: &Value, ctx: &McpCallContext) -> Value {
    let url = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if url.is_empty() {
        return tool_result("kite_web_fetch requires a non-empty 'url'.", true);
    }
    let max_bytes = args
        .get("maxBytes")
        .or_else(|| args.get("max_bytes"))
        .or_else(|| args.get("maxChars"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .or_else(|| Some(ctx.default_inline_mtu()));
    let req = kite_ctx::web_fetch::WebFetchRequest {
        url,
        mode: args
            .get("mode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        query: args
            .get("query")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        section: args
            .get("section")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        find: args
            .get("find")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        lines: args
            .get("lines")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        fresh: args.get("fresh").and_then(Value::as_bool).unwrap_or(false),
        max_bytes,
        allow_cidrs: None,
    };
    let engine = open_mcp_ctx_engine();
    match kite_ctx::web_fetch::execute_web_fetch(engine.as_ref(), &req) {
        Ok(res) => tool_result(res.text, false),
        Err(err) => tool_result(err, true),
    }
}
