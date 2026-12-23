use super::super::cwd::{env_opt_str, resolve_mcp_default_cwd_with_context};
use super::super::permissions::{McpCallContext, ToolPermissions};
use super::super::{extract_text_from_cli_output, tool_result};
use serde_json::{json, Value};

pub(crate) struct PooledMcpCtxEngine {
    key: Option<std::path::PathBuf>,
    engine: kite_ctx::ContextEngine,
}

pub(crate) fn mcp_ctx_engine_pool() -> &'static std::sync::Mutex<Option<PooledMcpCtxEngine>> {
    static POOL: std::sync::OnceLock<std::sync::Mutex<Option<PooledMcpCtxEngine>>> =
        std::sync::OnceLock::new();
    POOL.get_or_init(|| std::sync::Mutex::new(None))
}

pub(crate) fn desired_mcp_ctx_db_path() -> Option<std::path::PathBuf> {
    if let Some(raw) = env_opt_str(kite_ctx::ENV_DB_PATH) {
        return Some(std::path::PathBuf::from(raw));
    }
    if cfg!(test) {
        None
    } else {
        Some(kite_ctx::default_db_path())
    }
}

pub(crate) fn open_mcp_ctx_engine() -> Option<kite_ctx::ContextEngine> {
    let desired_key = desired_mcp_ctx_db_path();
    let mut guard = mcp_ctx_engine_pool()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(cached) = guard.as_ref() {
        if cached.key == desired_key {
            return Some(cached.engine.clone());
        }
    }
    let engine = match desired_key.as_ref() {
        Some(path) => kite_ctx::ContextEngine::open(path).ok()?,
        None => kite_ctx::ContextEngine::open_in_memory().ok()?,
    };
    *guard = Some(PooledMcpCtxEngine {
        key: desired_key,
        engine: engine.clone(),
    });
    Some(engine)
}

pub(crate) fn resolve_mcp_telemetry_agent(perms: &ToolPermissions) -> Option<String> {
    env_opt_str("KITE_AGENT_NAME")
        .or_else(|| perms.agent_id.clone())
        .or_else(|| Some("mcp".to_string()))
}

pub(crate) fn resolve_kite_ctx_out_dir(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Result<std::path::PathBuf, String> {
    let cwd = resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path);
    if let Some(raw_out) = args
        .get("out_dir")
        .or_else(|| args.get("outDir"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        perms.validate_path_against_places(raw_out)?;
        let p = std::path::Path::new(raw_out);
        let resolved = if p.is_absolute() {
            p.to_path_buf()
        } else if let Some(base) = cwd.as_deref() {
            std::path::Path::new(base).join(p)
        } else if let Some(first_root) = perms.authorized_roots.first() {
            first_root.join(p)
        } else {
            std::env::current_dir()
                .map_err(|e| e.to_string())?
                .join(p)
        };
        perms.validate_path_against_places(&resolved.to_string_lossy())?;
        return Ok(resolved);
    }

    if let Some(base) = cwd.as_deref() {
        return Ok(std::path::Path::new(base)
            .join(".kite")
            .join("cache")
            .join("restores"));
    }
    if let Some(first_root) = perms.authorized_roots.first() {
        return Ok(first_root.join(".kite").join("cache").join("restores"));
    }
    Ok(std::env::temp_dir().join("kite-ctx-restores"))
}

pub(crate) fn mcp_ctx_fold_status(
    engine: &kite_ctx::ContextEngine,
    session_id: Option<&str>,
) -> Result<Value, String> {
    let sid = session_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    let state_opt = kite_ctx::load_fold_state(engine.store(), sid).map_err(|e| e.to_string())?;
    let Some(state) = state_opt else {
        return Ok(json!({
            "sessionId": sid,
            "found": false,
            "status": format!("Fold status: no fold state recorded for session '{sid}'."),
            "activeBlocks": 0,
            "totalBlocks": 0,
            "tokensCompressed": 0,
            "blocks": [],
        }));
    };
    let status = kite_ctx::format_fold_status(&state, &[], &kite_ctx::FoldConfig::default());
    let active_blocks = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline)
        .count();
    let blocks: Vec<Value> = state
        .blocks
        .iter()
        .map(|b| {
            json!({
                "blockId": b.block_id,
                "tier": b.tier,
                "topic": b.topic,
                "active": b.active,
                "restoredInline": b.restored_inline,
                "ccrHash": b.ccr_hash,
                "messageCount": b.effective_message_ids.len(),
            })
        })
        .collect();
    Ok(json!({
        "sessionId": sid,
        "found": true,
        "status": status,
        "activeBlocks": active_blocks,
        "totalBlocks": state.blocks.len(),
        "tokensCompressed": state.tokens_compressed,
        "blocks": blocks,
    }))
}

pub(crate) fn mcp_ctx_fold_restore(
    engine: &kite_ctx::ContextEngine,
    session_id: &str,
    block_id: &str,
    to_file: bool,
    out_dir: Option<&std::path::Path>,
) -> Result<Value, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Err("kite_ctx fold_restore requires non-empty 'session_id'.".to_string());
    }
    let bid = block_id.trim();
    if bid.is_empty() {
        return Err("kite_ctx fold_restore requires non-empty 'block_id'.".to_string());
    }
    let mut state = kite_ctx::load_fold_state(engine.store(), sid)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("No fold state recorded for session '{sid}'."))?;
    if to_file {
        let target_dir = out_dir
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-restores"));
        let receipt = kite_ctx::decompress_block_to_file(&state, bid, engine.ccr(), &target_dir)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "mode": "to_file",
            "sessionId": sid,
            "blockId": receipt.block_id,
            "path": receipt.path.to_string_lossy(),
            "lineCount": receipt.line_count,
            "tokenCount": receipt.token_count,
            "ccrHash": receipt.ccr_hash,
        }))
    } else {
        let block =
            kite_ctx::restore_block_inline(&mut state, bid).map_err(|e| e.to_string())?;
        kite_ctx::save_fold_state(engine.store(), sid, None, &state)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "mode": "inline",
            "sessionId": sid,
            "blockId": block.block_id,
            "tier": block.tier,
            "topic": block.topic,
            "ccrHash": block.ccr_hash,
            "restoredInline": block.restored_inline,
        }))
    }
}

pub(crate) fn mcp_ctx_cache_report(
    engine: &kite_ctx::ContextEngine,
    session_id: Option<&str>,
    full: bool,
) -> Result<Value, String> {
    if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
        let report = engine
            .cache_ledger()
            .build_session_report(sid, &kite_ctx::PriceProfile::default())
            .map_err(|e| e.to_string())?;
        let text = kite_ctx::format_cache_report_text(&report, full);
        Ok(json!({
            "scope": "session",
            "sessionId": sid,
            "text": text,
            "report": report,
        }))
    } else {
        let summary = engine
            .cache_ledger()
            .build_global_summary()
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "scope": "global",
            "summary": summary,
        }))
    }
}

pub(crate) fn mcp_ctx_read_original_image(
    engine: &kite_ctx::ContextEngine,
    hash: &str,
    to_file: bool,
    out_dir: Option<&std::path::Path>,
) -> Result<Value, String> {
    let trimmed = hash.trim();
    if trimmed.is_empty() {
        return Err("kite_ctx read_original_image requires non-empty 'hash'.".to_string());
    }
    let entry = engine
        .ccr()
        .retrieve(trimmed)
        .map_err(|e| e.to_string())?;
    let mime = entry
        .original_text
        .strip_prefix("data:")
        .and_then(|rest| rest.split(';').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream")
        .to_string();
    if to_file {
        let target_dir = out_dir
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-restores"));
        std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        let short_hash: String = trimmed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect();
        let safe_id = if short_hash.is_empty() { "image" } else { &short_hash };
        let out_path = target_dir.join(format!("kite-original-image-{safe_id}.txt"));
        std::fs::write(&out_path, entry.original_text.as_bytes()).map_err(|e| e.to_string())?;
        return Ok(json!({
            "mode": "to_file",
            "hash": entry.hash,
            "mime": mime,
            "bytes": entry.original_text.len(),
            "preview": entry.compressed_preview,
            "path": out_path.to_string_lossy(),
            "sourceTool": kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
        }));
    }
    Ok(json!({
        "mode": "inline",
        "hash": entry.hash,
        "mime": mime,
        "bytes": entry.original_text.len(),
        "preview": entry.compressed_preview,
        "dataUri": entry.original_text,
        "sourceTool": kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
    }))
}

pub(crate) fn call_kite_ctx_v5_action(
    action: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let Some(engine) = open_mcp_ctx_engine() else {
        return tool_result("Failed to open kite-ctx engine.", true);
    };
    let explicit_sid = args
        .get("session_id")
        .or_else(|| args.get("sessionId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let resolved_sid = explicit_sid.or_else(|| ctx.resolved_session_id());

    match action {
        "fold_status" => match mcp_ctx_fold_status(&engine, resolved_sid.as_deref()) {
            Ok(v) => tool_result(v.to_string(), false),
            Err(err) => tool_result(err, true),
        },
        "fold_restore" => {
            let sid = resolved_sid.as_deref().unwrap_or("");
            if sid.trim().is_empty() {
                return tool_result("kite_ctx fold_restore requires non-empty 'session_id'.", true);
            }
            let block_id = args
                .get("block_id")
                .or_else(|| args.get("blockId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if block_id.is_empty() {
                return tool_result("kite_ctx fold_restore requires non-empty 'block_id'.", true);
            }
            let to_file = args
                .get("to_file")
                .or_else(|| args.get("toFile"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let out_dir = if to_file {
                match resolve_kite_ctx_out_dir(args, perms, ctx, kite_db_path) {
                    Ok(dir) => Some(dir),
                    Err(err) => return tool_result(err, true),
                }
            } else {
                None
            };
            match mcp_ctx_fold_restore(&engine, sid, block_id, to_file, out_dir.as_deref()) {
                Ok(v) => tool_result(v.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        "cache_report" => {
            let full = args.get("full").and_then(Value::as_bool) == Some(true);
            match mcp_ctx_cache_report(&engine, resolved_sid.as_deref(), full) {
                Ok(v) => tool_result(v.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        "read_original_image" => {
            let hash = args
                .get("hash")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if hash.is_empty() {
                return tool_result(
                    "kite_ctx read_original_image requires non-empty 'hash'.",
                    true,
                );
            }
            let to_file = args
                .get("to_file")
                .or_else(|| args.get("toFile"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let out_dir = if to_file {
                match resolve_kite_ctx_out_dir(args, perms, ctx, kite_db_path) {
                    Ok(dir) => Some(dir),
                    Err(err) => return tool_result(err, true),
                }
            } else {
                None
            };
            match mcp_ctx_read_original_image(&engine, hash, to_file, out_dir.as_deref()) {
                Ok(v) => tool_result(v.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        other => tool_result(format!("Unsupported kite_ctx action '{other}'."), true),
    }
}

pub(crate) fn call_kite_ctx_offline_fallback(
    action: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Option<Value> {
    let engine = open_mcp_ctx_engine()?;
    let resolved_session_id = ctx.resolved_session_id();
    let skip_dedup = ctx.skip_read_cache_dedup();
    let agent_label = resolve_mcp_telemetry_agent(perms).unwrap_or_else(|| "mcp".to_string());
    let cwd = resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path);
    match action {
        "read_compact" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let resolved_path = {
                let p = std::path::Path::new(raw_path);
                if p.is_absolute() {
                    p.to_path_buf()
                } else if let Some(base) = cwd.as_deref() {
                    std::path::Path::new(base).join(p)
                } else if let Some(first_root) = perms.authorized_roots.first() {
                    first_root.join(p)
                } else {
                    std::env::current_dir().ok()?.join(p)
                }
            };
            if let Err(err) = perms.validate_path_against_places(&resolved_path.to_string_lossy()) {
                return Some(tool_result(err, true));
            }
            let mode_str = args
                .get("mode")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("signatures");
            let parsed_mode = match kite_ctx::ReadMode::parse(mode_str) {
                Ok(m) => m,
                Err(err) => return Some(tool_result(err.to_string(), true)),
            };
            if skip_dedup {
                let full_text = match std::fs::read_to_string(&resolved_path) {
                    Ok(t) => t,
                    Err(err) => return Some(tool_result(err.to_string(), true)),
                };
                let content = match parsed_mode {
                    kite_ctx::ReadMode::Signatures | kite_ctx::ReadMode::Map => {
                        kite_ctx::extract_file_outline(raw_path, &full_text)
                    }
                    _ => full_text.clone(),
                };
                let raw_tokens = kite_ctx::estimate_tokens(&full_text);
                let delivered_tokens = kite_ctx::estimate_tokens(&content);
                return Some(tool_result(
                    json!({
                        "path": resolved_path.to_string_lossy(),
                        "mode": parsed_mode.label(),
                        "content": content,
                        "rawTokens": raw_tokens,
                        "deliveredTokens": delivered_tokens,
                        "tokensSaved": raw_tokens.saturating_sub(delivered_tokens),
                        "ccrHash": "",
                    })
                    .to_string(),
                    false,
                ));
            }
            let sid = resolved_session_id
                .as_deref()
                .unwrap_or("agent-ctx");
            match engine.read_file_with_telemetry(
                sid,
                &resolved_path,
                parsed_mode,
                false,
                &agent_label,
                "kite",
                "mcp",
            ) {
                Ok(res) => Some(tool_result(
                    json!({
                        "path": res.path,
                        "mode": res.mode,
                        "content": res.content,
                        "rawTokens": res.raw_tokens,
                        "deliveredTokens": res.delivered_tokens,
                        "tokensSaved": res.tokens_saved,
                        "ccrHash": res.ccr_hash,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        "search" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let path = args
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|v| v.clamp(1, 50) as usize)
                .unwrap_or(20);
            let req = kite_ctx::BatchSearchRequest {
                cwd,
                queries: vec![kite_ctx::SearchQueryItem {
                    query_type: "text".to_string(),
                    pattern: query.to_string(),
                    path,
                    glob: None,
                    file_type: None,
                    multiline: None,
                    output_mode: Some("content".to_string()),
                    sort_by: None,
                    case_sensitive: Some(false),
                    context_lines: Some(0),
                    max_results: Some(limit),
                }],
                max_bytes: Some(kite_ctx::DEFAULT_INLINE_MAX_BYTES),
                fresh: args.get("fresh").and_then(Value::as_bool),
                session_id: resolved_session_id,
                agent: Some(agent_label),
                provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
                model: env_opt_str("KITE_MODEL"),
            };
            let res = kite_ctx::execute_batch_search(Some(&engine), &req);
            Some(tool_result(res.text, false))
        }
        "share_put" => {
            let key = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let content = args.get("content").and_then(Value::as_str)?;
            let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            let parsed_scope = match scope_arg {
                Some(raw) => match kite_ctx::ContextScope::parse(raw) {
                    Ok(s) => s,
                    Err(err) => return Some(tool_result(err.to_string(), true)),
                },
                None => {
                    if resolved_session_id.is_some() {
                        kite_ctx::ContextScope::Session
                    } else {
                        kite_ctx::ContextScope::Project
                    }
                }
            };
            let sid = args
                .get("scope_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(resolved_session_id.as_deref())
                .unwrap_or("default");
            let session_telemetry = resolved_session_id.as_deref().unwrap_or(sid);
            match engine.share_put_with_telemetry(
                parsed_scope,
                sid,
                key,
                content,
                &agent_label,
                "kite",
                None,
                session_telemetry,
                "mcp",
            ) {
                Ok(entry) => Some(tool_result(
                    json!({
                        "key": entry.key,
                        "scope": entry.scope.as_str(),
                        "scopeId": entry.scope_id,
                        "ccrHash": entry.ccr_hash,
                        "originalTokens": entry.original_tokens,
                        "compressedTokens": entry.compressed_tokens,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        "share_get" => {
            let key = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            let parsed_scope = match scope_arg {
                Some(raw) => match kite_ctx::ContextScope::parse(raw) {
                    Ok(s) => s,
                    Err(err) => return Some(tool_result(err.to_string(), true)),
                },
                None => {
                    if resolved_session_id.is_some() {
                        kite_ctx::ContextScope::Session
                    } else {
                        kite_ctx::ContextScope::Project
                    }
                }
            };
            let sid = args
                .get("scope_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(resolved_session_id.as_deref())
                .unwrap_or("default");
            let full = args.get("full").and_then(Value::as_bool) == Some(true);
            let session_telemetry = resolved_session_id.as_deref().unwrap_or(sid);
            match engine.share_get_with_telemetry(
                parsed_scope,
                sid,
                key,
                full,
                session_telemetry,
                &agent_label,
                "kite",
                "mcp",
            ) {
                Ok(content) => Some(tool_result(
                    json!({
                        "found": content.is_some(),
                        "key": key,
                        "scope": parsed_scope.as_str(),
                        "scopeId": sid,
                        "content": content,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        "ccr_retrieve" => {
            let hash = args.get("hash").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let line_range = match args.get("lines").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                Some(spec) => {
                    let body = spec.strip_prefix("lines:").unwrap_or(spec);
                    let parts: Vec<&str> = body.split('-').collect();
                    if parts.len() != 2 {
                        return Some(tool_result(
                            format!("Invalid line range '{spec}' (expected N-M)."),
                            true,
                        ));
                    }
                    let Ok(s) = parts[0].trim().parse::<usize>() else {
                        return Some(tool_result("Invalid start line", true));
                    };
                    let Ok(e) = parts[1].trim().parse::<usize>() else {
                        return Some(tool_result("Invalid end line", true));
                    };
                    if s == 0 || e < s {
                        return Some(tool_result("Line range must satisfy 1 <= start <= end.", true));
                    }
                    Some((s, e))
                }
                None => None,
            };
            let search = args.get("search").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            let sid = resolved_session_id.as_deref().unwrap_or("agent-ccr");
            match engine.retrieve_ccr_with_telemetry(
                hash,
                line_range,
                search,
                sid,
                &agent_label,
                "kite",
                "mcp",
            ) {
                Ok(res) => Some(tool_result(
                    json!({
                        "hash": res.hash,
                        "content": res.content,
                        "totalLines": res.total_lines,
                        "returnedLines": res.returned_lines,
                        "strategy": res.strategy,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        _ => None,
    }
}


pub(crate) fn handle_ctx(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let resolved_session_id = ctx.resolved_session_id();
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "ctx".to_string(),
    ];
    match action {
        "read_compact" => {
            let Some(path) = args.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_ctx read_compact requires non-empty 'path'.", true);
            };
            argv.push("read_compact".to_string());
            argv.push("--path".to_string());
            argv.push(path.to_string());
            if let Some(mode) = args.get("mode").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--mode".to_string());
                argv.push(mode.to_string());
            }
        }
        "search" => {
            let Some(query) = args.get("query").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_ctx search requires non-empty 'query'.", true);
            };
            argv.push("search".to_string());
            argv.push("--query".to_string());
            argv.push(query.to_string());
            if let Some(path) = args.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--path".to_string());
                argv.push(path.to_string());
            }
            if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                argv.push("--limit".to_string());
                argv.push(limit.to_string());
            }
        }
        "share_put" => {
            let Some(key) = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_ctx share_put requires non-empty 'key'.", true);
            };
            let Some(content) = args.get("content").and_then(Value::as_str) else {
                return tool_result("kite_ctx share_put requires 'content'.", true);
            };
            argv.push("share_put".to_string());
            argv.push("--key".to_string());
            argv.push(key.to_string());
            argv.push("--content".to_string());
            argv.push(content.to_string());
            let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            if let Some(scope) = scope_arg {
                argv.push("--scope".to_string());
                argv.push(scope.to_string());
            }
            if let Some(scope_id) = args.get("scope_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--scope-id".to_string());
                argv.push(scope_id.to_string());
            } else if scope_arg == Some("session") {
                if let Some(sid) = resolved_session_id.as_deref() {
                    argv.push("--scope-id".to_string());
                    argv.push(sid.to_string());
                }
            }
        }
        "share_get" => {
            let Some(key) = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_ctx share_get requires non-empty 'key'.", true);
            };
            argv.push("share_get".to_string());
            argv.push("--key".to_string());
            argv.push(key.to_string());
            let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            if let Some(scope) = scope_arg {
                argv.push("--scope".to_string());
                argv.push(scope.to_string());
            }
            if let Some(scope_id) = args.get("scope_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--scope-id".to_string());
                argv.push(scope_id.to_string());
            } else if scope_arg == Some("session") {
                if let Some(sid) = resolved_session_id.as_deref() {
                    argv.push("--scope-id".to_string());
                    argv.push(sid.to_string());
                }
            }
            if args.get("full").and_then(Value::as_bool) == Some(true) {
                argv.push("--full".to_string());
            }
        }
        "ccr_retrieve" => {
            let Some(hash) = args.get("hash").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                return tool_result("kite_ctx ccr_retrieve requires non-empty 'hash'.", true);
            };
            argv.push("ccr_retrieve".to_string());
            argv.push("--hash".to_string());
            argv.push(hash.to_string());
            if let Some(lines) = args.get("lines").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--lines".to_string());
                argv.push(lines.to_string());
            }
            if let Some(search) = args.get("search").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--search".to_string());
                argv.push(search.to_string());
            }
        }
        "fold_status" | "fold_restore" | "cache_report" | "read_original_image" => {
            return call_kite_ctx_v5_action(action, args, perms, ctx, kite_db_path);
        }
        "capsule" | "explore" | "impact" | "affected" => {
            return super::ctx_graph::call_kite_ctx_graph_action(
                action,
                args,
                perms,
                ctx,
                kite_db_path,
            );
        }
        other => {
            return tool_result(
                format!("Unknown kite_ctx action '{other}'. Expected: read_compact, search, share_put, share_get, ccr_retrieve, fold_status, fold_restore, cache_report, read_original_image, capsule, explore, impact, affected."),
                true,
            );
        }
    }
    let (code, output) = runner(&argv);
    let extracted = extract_text_from_cli_output(&output);
    if code != 0 && (extracted.contains("runtime_offline") || extracted.trim().is_empty()) {
        if let Some(fallback_res) =
            call_kite_ctx_offline_fallback(action, args, perms, ctx, kite_db_path)
        {
            return fallback_res;
        }
    }
    tool_result(extracted, code != 0)
}
