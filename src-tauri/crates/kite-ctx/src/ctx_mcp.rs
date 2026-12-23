//! Standalone zero-Tauri JSON-RPC 2.0 stdio MCP server for `kite-ctx` (`kite-ctx mcp`).
//!
//! Designed for minimal Turn-0 schema token overhead:
//! - `--tools core` (default): exposes the 5 high-ROI tools that shell hooks cannot provide
//!   (`ctx_batch_search`, `ctx_outline`, `ctx_read_slices`, `ctx_run_checks`, `ctx_retrieve`).
//! - `--tools full`: adds `ctx_web_fetch`, `ctx_share`, `ctx_stats`, and `ctx_cache_report`.
//!
//! Integrates `McpToolFilter` (`tool_prune`) on `tools/list` and live auto-unprune on
//! `tools/call`, and supports both newline-delimited JSON-RPC and LSP `Content-Length:` framing.

use std::collections::HashSet;
use std::io::{BufRead, Write};
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::capsule::{
    compile_context_capsule, execute_graph_affected, execute_graph_explore, execute_graph_impact,
    CapsuleRequest, GraphAffectedRequest, GraphExploreRequest, GraphImpactRequest,
};
use crate::economy_config::derive_canonical_repo_key;
use crate::error::{CtxError, Result};
use crate::graph_pool::global_graph_pool;
use crate::shared_ctx::ContextScope;
use crate::store::now_unix_secs;
use crate::tokens::estimate_tokens;
use crate::tool_prune::McpToolFilter;
use crate::tools::batch_search::{execute_batch_search, BatchSearchRequest, SearchQueryItem};
use crate::tools::outline_slices::{
    execute_outline, execute_read_slices, FileSliceSpec, OutlineRequest, ReadSlicesRequest,
};
use crate::tools::run_checks::{execute_run_checks, CheckCommandItem, RunChecksRequest};
use crate::web_fetch::{execute_web_fetch, WebFetchRequest};
use crate::ContextEngine;

pub const CTX_MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const CTX_MCP_SERVER_NAME: &str = "kite-ctx";
const MAX_FRAMED_BODY_BYTES: usize = 16 * 1024 * 1024;

/// Toolset profile controlling Turn-0 MCP schema token overhead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CtxMcpToolset {
    /// Minimal 7-tool set (`batch_search`, `outline`, `read_slices`, `run_checks`, `retrieve`, `capsule`, `explore`).
    #[default]
    Core,
    /// Complete 13-tool standalone set adding `impact`, `affected`, `web_fetch`, `share`, `stats`, and `cache_report`.
    Full,
}

impl CtxMcpToolset {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "core" | "batch" | "minimal" => Ok(Self::Core),
            "full" | "all" => Ok(Self::Full),
            other => Err(CtxError::InvalidInput(format!(
                "unknown mcp toolset '{other}' (expected core|full)"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Core => "core",
            Self::Full => "full",
        }
    }
}

/// Compact JSON-RPC MCP tool definitions for the requested [`CtxMcpToolset`].
pub fn ctx_mcp_tool_definitions(toolset: CtxMcpToolset) -> Vec<Value> {
    let mut tools = vec![
        json!({
            "name": "ctx_batch_search",
            "description": "Run up to 20 concurrent text/regex/glob/fuzzy/git queries in one call under an 8.8 KB cap with automatic CCR spillover.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "maxBytes": { "type": "integer", "minimum": 500, "maximum": 8800 },
                    "fresh": { "type": "boolean" },
                    "queries": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 20,
                        "items": {
                            "type": "object",
                            "properties": {
                                "type": { "type": "string", "enum": ["text", "regex", "glob", "fuzzy", "git", "codegraph", "graph", "explore"] },
                                "pattern": { "type": "string" },
                                "path": { "type": "string" },
                                "glob": { "type": "string" },
                                "maxResults": { "type": "integer" }
                            },
                            "required": ["type", "pattern"]
                        }
                    }
                },
                "required": ["queries"]
            }
        }),
        json!({
            "name": "ctx_outline",
            "description": "Extract compact symbol outlines (with line numbers) for 1-40 files using session read_cache deduplication.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "paths": { "type": "array", "items": { "type": "string" }, "minItems": 1 },
                    "maxBytes": { "type": "integer" },
                    "fresh": { "type": "boolean" }
                },
                "required": ["paths"]
            }
        }),
        json!({
            "name": "ctx_read_slices",
            "description": "Read targeted line ranges (and optional outlines) across files in one call with session read_cache stubs/diffs.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "lineRanges": { "type": "array", "items": { "type": "string" } },
                    "outlines": { "type": "array", "items": { "type": "string" } },
                    "slices": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" },
                                "ranges": { "type": "array", "items": { "type": "array", "items": { "type": "integer" } } }
                            },
                            "required": ["path", "ranges"]
                        }
                    },
                    "maxBytes": { "type": "integer" },
                    "fresh": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "ctx_run_checks",
            "description": "Run up to 12 build/lint/test commands with compact pass summaries and head-tail failure folding under 8.8 KB.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "commands": {
                        "type": "array",
                        "minItems": 1,
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": { "type": "string" },
                                "command": { "type": "string" },
                                "cwd": { "type": "string" },
                                "timeoutSec": { "type": "integer" }
                            },
                            "required": ["command"]
                        }
                    },
                    "concurrency": { "type": "integer" },
                    "maxBytes": { "type": "integer" },
                    "failFast": { "type": "boolean" }
                },
                "required": ["commands"]
            }
        }),
        json!({
            "name": "ctx_retrieve",
            "description": "Losslessly retrieve a <<ccr:HASH>> payload with BM25 search or exact line range.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "hash": { "type": "string" },
                    "search": { "type": "string" },
                    "lines": { "type": "string" },
                    "context": { "type": "integer" },
                    "force": { "type": "boolean" }
                },
                "required": ["hash"]
            }
        }),
        json!({
            "name": "ctx_capsule",
            "description": "Compile a budget-capped semantic context capsule with epistemic dedup stubs/diffs and affected tests.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "query": { "type": "string" },
                    "symbols": { "type": "array", "items": { "type": "string" } },
                    "files": { "type": "array", "items": { "type": "string" } },
                    "budgetTokens": { "type": "integer" },
                    "sessionId": { "type": "string" },
                    "swarmId": { "type": "string" },
                    "includeTests": { "type": "boolean" },
                    "includeGitDiff": { "type": "boolean" },
                    "fresh": { "type": "boolean" }
                },
                "required": ["query"]
            }
        }),
        json!({
            "name": "ctx_explore",
            "description": "Explore semantic code graph symbols, 1-hop neighbors, and call paths.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string" },
                    "query": { "type": "string" },
                    "limit": { "type": "integer" },
                    "budgetTokens": { "type": "integer" },
                    "fresh": { "type": "boolean" }
                },
                "required": ["query"]
            }
        }),
    ];

    if toolset == CtxMcpToolset::Full {
        tools.extend([
            json!({
                "name": "ctx_impact",
                "description": "Compute transitive blast-radius callers/callees and affected tests for a symbol or file.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "cwd": { "type": "string" },
                        "target": { "type": "string" },
                        "maxDepth": { "type": "integer" },
                        "limit": { "type": "integer" }
                    },
                    "required": ["target"]
                }
            }),
            json!({
                "name": "ctx_affected",
                "description": "List tests transitively affected by changed files (or git status when omitted).",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "cwd": { "type": "string" },
                        "files": { "type": "array", "items": { "type": "string" } },
                        "limit": { "type": "integer" }
                    }
                }
            }),
            json!({
                "name": "ctx_web_fetch",
                "description": "SSRF-hardened cached HTTPS fetch returning a structural map, BM25 query, section, or line slice.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "url": { "type": "string" },
                        "mode": { "type": "string", "enum": ["map", "query", "section", "find", "lines", "raw"] },
                        "query": { "type": "string" },
                        "section": { "type": "string" },
                        "find": { "type": "string" },
                        "lines": { "type": "string" },
                        "fresh": { "type": "boolean" },
                        "maxBytes": { "type": "integer" }
                    },
                    "required": ["url"]
                }
            }),
            json!({
                "name": "ctx_share",
                "description": "Store or retrieve compressed cross-agent context handoffs by key and scope.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "action": { "type": "string", "enum": ["put", "get"] },
                        "key": { "type": "string" },
                        "content": { "type": "string" },
                        "scope": { "type": "string", "enum": ["user", "project", "session", "agent", "turn"] },
                        "scopeId": { "type": "string" },
                        "full": { "type": "boolean" }
                    },
                    "required": ["action", "key"]
                }
            }),
            json!({
                "name": "ctx_stats",
                "description": "Return token savings, cache hit rate, and compression ledger totals.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "sessionId": { "type": "string" }
                    }
                }
            }),
            json!({
                "name": "ctx_cache_report",
                "description": "Return Grand Ledger KV-cache hit/miss attribution and fold payback report.",
                "inputSchema": {
                    "type": "object",
                    "properties": {
                        "sessionId": { "type": "string" }
                    }
                }
            }),
        ]);
    }

    tools
}

/// Estimate Turn-0 schema token cost for the given [`CtxMcpToolset`].
pub fn estimated_schema_tokens(toolset: CtxMcpToolset) -> usize {
    let serialized = serde_json::to_string(&ctx_mcp_tool_definitions(toolset)).unwrap_or_default();
    estimate_tokens(&serialized)
}

/// Dispatch one JSON-RPC 2.0 MCP request for `kite-ctx mcp`.
/// Returns `None` for notifications that do not expect a response.
pub fn handle_ctx_mcp_request(
    engine: &ContextEngine,
    default_cwd: &Path,
    toolset: CtxMcpToolset,
    request: &Value,
) -> Option<Value> {
    let id = request.get("id").cloned();
    let method = request.get("method").and_then(Value::as_str).unwrap_or("");
    let params = request.get("params").cloned().unwrap_or_else(|| json!({}));

    if method == "notifications/initialized" || method.starts_with("notifications/") {
        return None;
    }

    let req_id = id?;
    match method {
        "initialize" => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": CTX_MCP_PROTOCOL_VERSION,
                "capabilities": { "tools": { "listChanged": false } },
                "serverInfo": {
                    "name": CTX_MCP_SERVER_NAME,
                    "version": env!("CARGO_PKG_VERSION")
                }
            }
        })),
        "ping" => Some(json!({ "jsonrpc": "2.0", "id": req_id, "result": {} })),
        "tools/list" => {
            let mut tools = ctx_mcp_tool_definitions(toolset);
            let repo_key = derive_canonical_repo_key(default_cwd);
            let pinned: HashSet<&str> = HashSet::new();
            let _ = McpToolFilter::filter_tools_list_json(
                engine.store(),
                &repo_key,
                CTX_MCP_SERVER_NAME,
                "default",
                &mut tools,
                &pinned,
            );
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": { "tools": tools }
            }))
        }
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let args = params.get("arguments").cloned().unwrap_or_else(|| json!({}));
            let repo_key = derive_canonical_repo_key(default_cwd);
            let _ = McpToolFilter::on_mcp_tool_call(
                engine.store(),
                &repo_key,
                CTX_MCP_SERVER_NAME,
                "default",
                name,
                now_unix_secs(),
            );
            let (text, is_error) = dispatch_tool_call(engine, default_cwd, name, &args);
            Some(json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{ "type": "text", "text": text }],
                    "isError": is_error
                }
            }))
        }
        other => Some(json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": { "code": -32601, "message": format!("Method not found: {other}") }
        })),
    }
}

fn dispatch_tool_call(
    engine: &ContextEngine,
    default_cwd: &Path,
    name: &str,
    args: &Value,
) -> (String, bool) {
    let cwd_str = args
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| default_cwd.display().to_string());
    let session = std::env::var("KITE_SESSION_ID").unwrap_or_else(|_| "mcp-default".to_string());

    match name {
        "ctx_batch_search" => {
            let Some(raw_queries) = args.get("queries").and_then(Value::as_array) else {
                return ("ctx_batch_search requires a non-empty 'queries' array".to_string(), true);
            };
            let mut queries = Vec::with_capacity(raw_queries.len());
            for item in raw_queries {
                let q_type = item.get("type").and_then(Value::as_str).unwrap_or("text");
                let Some(pattern) = item.get("pattern").and_then(Value::as_str) else {
                    return ("each query requires 'pattern'".to_string(), true);
                };
                queries.push(SearchQueryItem {
                    query_type: q_type.to_string(),
                    pattern: pattern.to_string(),
                    path: item.get("path").and_then(Value::as_str).map(ToString::to_string),
                    glob: item.get("glob").and_then(Value::as_str).map(ToString::to_string),
                    file_type: item.get("fileType").and_then(Value::as_str).map(ToString::to_string),
                    multiline: item.get("multiline").and_then(Value::as_bool),
                    output_mode: item.get("outputMode").and_then(Value::as_str).map(ToString::to_string),
                    sort_by: item.get("sortBy").and_then(Value::as_str).map(ToString::to_string),
                    case_sensitive: item.get("caseSensitive").and_then(Value::as_bool),
                    context_lines: item.get("contextLines").and_then(Value::as_u64).map(|n| n as usize),
                    max_results: item.get("maxResults").and_then(Value::as_u64).map(|n| n as usize),
                });
            }
            let req = BatchSearchRequest {
                cwd: Some(cwd_str),
                queries,
                max_bytes: args.get("maxBytes").and_then(Value::as_u64).map(|n| n as usize),
                fresh: args.get("fresh").and_then(Value::as_bool),
                session_id: Some(session),
                agent: Some("kite-ctx-mcp".to_string()),
                provider: Some("mcp".to_string()),
                model: Some("unknown".to_string()),
            };
            let res = execute_batch_search(Some(engine), &req);
            (res.text, false)
        }
        "ctx_outline" => {
            let paths: Vec<String> = args
                .get("paths")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect())
                .unwrap_or_default();
            if paths.is_empty() {
                return ("ctx_outline requires a non-empty 'paths' array".to_string(), true);
            }
            let req = OutlineRequest {
                cwd: Some(cwd_str),
                paths,
                max_bytes: args.get("maxBytes").and_then(Value::as_u64).map(|n| n as usize),
                fresh: args.get("fresh").and_then(Value::as_bool),
                session_id: Some(session),
                agent: Some("kite-ctx-mcp".to_string()),
                provider: Some("mcp".to_string()),
                model: Some("unknown".to_string()),
                skip_read_cache_dedup: false,
            };
            let res = execute_outline(Some(engine), &req);
            (res.text, false)
        }
        "ctx_read_slices" => {
            let outlines = args
                .get("outlines")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect());
            let line_ranges = args
                .get("lineRanges")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect());
            let slices = args.get("slices").and_then(Value::as_array).map(|arr| {
                arr.iter()
                    .filter_map(|item| {
                        let path = item.get("path").and_then(Value::as_str)?.to_string();
                        let ranges = item
                            .get("ranges")
                            .and_then(Value::as_array)?
                            .iter()
                            .filter_map(|r| {
                                let pair = r.as_array()?;
                                Some([
                                    pair.first()?.as_u64()? as usize,
                                    pair.get(1)?.as_u64()? as usize,
                                ])
                            })
                            .collect();
                        Some(FileSliceSpec { path, ranges })
                    })
                    .collect()
            });
            let req = ReadSlicesRequest {
                cwd: Some(cwd_str),
                outlines,
                slices,
                line_ranges,
                max_bytes: args.get("maxBytes").and_then(Value::as_u64).map(|n| n as usize),
                fresh: args.get("fresh").and_then(Value::as_bool),
                session_id: Some(session),
                agent: Some("kite-ctx-mcp".to_string()),
                provider: Some("mcp".to_string()),
                model: Some("unknown".to_string()),
                skip_read_cache_dedup: false,
            };
            let res = execute_read_slices(Some(engine), &req);
            (res.text, false)
        }
        "ctx_run_checks" => {
            let Some(raw_cmds) = args.get("commands").and_then(Value::as_array) else {
                return ("ctx_run_checks requires a non-empty 'commands' array".to_string(), true);
            };
            let mut commands = Vec::with_capacity(raw_cmds.len());
            for item in raw_cmds {
                let Some(cmd) = item.get("command").and_then(Value::as_str) else {
                    return ("each command item requires 'command'".to_string(), true);
                };
                commands.push(CheckCommandItem {
                    id: item.get("id").and_then(Value::as_str).map(ToString::to_string),
                    name: item.get("name").and_then(Value::as_str).map(ToString::to_string),
                    command: cmd.to_string(),
                    cwd: item.get("cwd").and_then(Value::as_str).map(ToString::to_string),
                    timeout_sec: item.get("timeoutSec").and_then(Value::as_u64),
                    ..CheckCommandItem::default()
                });
            }
            let req = RunChecksRequest {
                cwd: Some(cwd_str),
                commands,
                concurrency: args.get("concurrency").and_then(Value::as_u64).map(|n| n as usize),
                max_bytes: args.get("maxBytes").and_then(Value::as_u64).map(|n| n as usize),
                fail_fast: args.get("failFast").and_then(Value::as_bool),
                session_id: Some(session),
                agent: Some("kite-ctx-mcp".to_string()),
                provider: Some("mcp".to_string()),
                model: Some("unknown".to_string()),
                ..RunChecksRequest::default()
            };
            let res = execute_run_checks(Some(engine), &req);
            (res.text, res.failed > 0)
        }
        "ctx_retrieve" => {
            let Some(hash) = args.get("hash").and_then(Value::as_str) else {
                return ("ctx_retrieve requires 'hash'".to_string(), true);
            };
            let line_range = args.get("lines").and_then(Value::as_str).and_then(parse_lines_pair);
            let search = args.get("search").and_then(Value::as_str);
            let context = args.get("context").and_then(Value::as_u64).unwrap_or(0) as usize;
            let force = args.get("force").and_then(Value::as_bool).unwrap_or(false);
            match engine.retrieve_ccr_with_options(
                hash,
                line_range,
                search,
                force,
                context,
                &session,
                "kite-ctx-mcp",
                "mcp",
                "unknown",
            ) {
                Ok(res) => (res.content, false),
                Err(err) => (err.to_string(), true),
            }
        }
        "ctx_capsule" => {
            let Some(query) = args.get("query").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
                return ("ctx_capsule requires 'query'".to_string(), true);
            };
            let req = CapsuleRequest {
                cwd: cwd_str,
                query: query.to_string(),
                symbols: args.get("symbols").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect()),
                files: args.get("files").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect()),
                budget_tokens: args.get("budgetTokens").and_then(Value::as_u64).map(|n| n as usize),
                session_id: Some(args.get("sessionId").and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(ToString::to_string).unwrap_or(session)),
                parent_session_id: None,
                swarm_id: args.get("swarmId").and_then(Value::as_str).map(ToString::to_string),
                include_tests: args.get("includeTests").and_then(Value::as_bool),
                include_git_diff: args.get("includeGitDiff").and_then(Value::as_bool),
                fresh: args.get("fresh").and_then(Value::as_bool),
            };
            match compile_context_capsule(Some(engine), global_graph_pool(), &req) {
                Ok(res) => (res.text, false),
                Err(err) => (err.to_string(), true),
            }
        }
        "ctx_explore" => {
            let Some(query) = args.get("query").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
                return ("ctx_explore requires 'query'".to_string(), true);
            };
            let req = GraphExploreRequest {
                cwd: cwd_str,
                query: query.to_string(),
                limit: args.get("limit").and_then(Value::as_u64).map(|n| n as usize),
                budget_tokens: args.get("budgetTokens").and_then(Value::as_u64).map(|n| n as usize),
                session_id: Some(session),
                swarm_id: None,
                fresh: args.get("fresh").and_then(Value::as_bool),
            };
            match execute_graph_explore(Some(engine), global_graph_pool(), &req) {
                Ok(res) => (res.text, false),
                Err(err) => (err.to_string(), true),
            }
        }
        "ctx_impact" => {
            let Some(target) = args.get("target").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else {
                return ("ctx_impact requires 'target'".to_string(), true);
            };
            let req = GraphImpactRequest {
                cwd: cwd_str,
                target: target.to_string(),
                max_depth: args.get("maxDepth").and_then(Value::as_u64).map(|n| n as usize),
                limit: args.get("limit").and_then(Value::as_u64).map(|n| n as usize),
            };
            match execute_graph_impact(global_graph_pool(), &req) {
                Ok(res) => (res.text, false),
                Err(err) => (err.to_string(), true),
            }
        }
        "ctx_affected" => {
            let req = GraphAffectedRequest {
                cwd: cwd_str,
                files: args.get("files").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(ToString::to_string).collect()),
                limit: args.get("limit").and_then(Value::as_u64).map(|n| n as usize),
            };
            match execute_graph_affected(global_graph_pool(), &req) {
                Ok(res) => (res.text, false),
                Err(err) => (err.to_string(), true),
            }
        }
        "ctx_web_fetch" => {
            let Some(url) = args.get("url").and_then(Value::as_str) else {
                return ("ctx_web_fetch requires 'url'".to_string(), true);
            };
            let req = WebFetchRequest {
                url: url.to_string(),
                mode: args.get("mode").and_then(Value::as_str).map(ToString::to_string),
                query: args.get("query").and_then(Value::as_str).map(ToString::to_string),
                section: args.get("section").and_then(Value::as_str).map(ToString::to_string),
                find: args.get("find").and_then(Value::as_str).map(ToString::to_string),
                lines: args.get("lines").and_then(Value::as_str).map(ToString::to_string),
                fresh: args.get("fresh").and_then(Value::as_bool).unwrap_or(false),
                max_bytes: args.get("maxBytes").and_then(Value::as_u64).map(|n| n as usize),
                allow_cidrs: None,
            };
            match execute_web_fetch(Some(engine), &req) {
                Ok(res) => (res.text, false),
                Err(err) => (err, true),
            }
        }
        "ctx_share" => {
            let action = args.get("action").and_then(Value::as_str).unwrap_or("");
            let Some(key) = args.get("key").and_then(Value::as_str) else {
                return ("ctx_share requires 'key'".to_string(), true);
            };
            let scope_raw = args.get("scope").and_then(Value::as_str).unwrap_or("project");
            let scope = match ContextScope::parse(scope_raw) {
                Ok(s) => s,
                Err(err) => return (err.to_string(), true),
            };
            let scope_id = args
                .get("scopeId")
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| derive_canonical_repo_key(default_cwd));
            match action {
                "put" => {
                    let content = args.get("content").and_then(Value::as_str).unwrap_or("");
                    match engine.share_put_with_telemetry(
                        scope,
                        &scope_id,
                        key,
                        content,
                        "kite-ctx-mcp",
                        "mcp",
                        None,
                        &session,
                        "unknown",
                    ) {
                        Ok(entry) => (
                            json!({
                                "stored": true,
                                "key": entry.key,
                                "ccrHash": entry.ccr_hash,
                                "originalTokens": entry.original_tokens,
                                "compressedTokens": entry.compressed_tokens
                            })
                            .to_string(),
                            false,
                        ),
                        Err(err) => (err.to_string(), true),
                    }
                }
                "get" => {
                    let full = args.get("full").and_then(Value::as_bool).unwrap_or(false);
                    match engine.share_get_with_telemetry(
                        scope,
                        &scope_id,
                        key,
                        full,
                        &session,
                        "kite-ctx-mcp",
                        "mcp",
                        "unknown",
                    ) {
                        Ok(Some(text)) => (text, false),
                        Ok(None) => (format!("shared key '{key}' not found"), true),
                        Err(err) => (err.to_string(), true),
                    }
                }
                other => (format!("unknown ctx_share action '{other}' (expected put|get)"), true),
            }
        }
        "ctx_stats" => {
            let sess = args.get("sessionId").and_then(Value::as_str);
            match engine.ledger().snapshot(sess) {
                Ok(snap) => (
                    serde_json::to_string_pretty(&snap).unwrap_or_else(|_| "{}".to_string()),
                    false,
                ),
                Err(err) => (err.to_string(), true),
            }
        }
        "ctx_cache_report" => {
            let sess = args.get("sessionId").and_then(Value::as_str);
            if let Some(sid) = sess {
                let profile = crate::cache_ledger::PriceProfile::default();
                match engine.cache_ledger().build_session_report(sid, &profile) {
                    Ok(report) => (crate::cache_ledger::format_cache_report_text(&report, false), false),
                    Err(err) => (err.to_string(), true),
                }
            } else {
                match engine.cache_ledger().build_global_summary() {
                    Ok(summary) => (
                        serde_json::to_string_pretty(&summary).unwrap_or_else(|_| "{}".to_string()),
                        false,
                    ),
                    Err(err) => (err.to_string(), true),
                }
            }
        }
        other => (format!("Unknown kite-ctx MCP tool: {other}"), true),
    }
}

fn parse_lines_pair(spec: &str) -> Option<(usize, usize)> {
    let trimmed = spec.trim();
    if let Some((a, b)) = trimmed.split_once('-') {
        let start = a.trim().parse::<usize>().ok()?;
        let end = b.trim().parse::<usize>().ok()?;
        Some((start.max(1), end.max(start.max(1))))
    } else {
        let n = trimmed.parse::<usize>().ok()?.max(1);
        Some((n, n))
    }
}

/// Run the standalone stdio MCP server loop supporting both newline JSON-RPC and `Content-Length:`.
pub fn run_ctx_mcp_stdio<R: BufRead, W: Write>(
    engine: &ContextEngine,
    default_cwd: &Path,
    toolset: CtxMcpToolset,
    mut reader: R,
    mut writer: W,
) -> Result<()> {
    let mut line = String::new();
    loop {
        line.clear();
        let bytes = reader.read_line(&mut line)?;
        if bytes == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let (payload_str, framed) = if trimmed.to_ascii_lowercase().starts_with("content-length:") {
            let len: usize = trimmed
                .split_once(':')
                .map(|(_, v)| v.trim())
                .and_then(|v| v.parse::<usize>().ok())
                .ok_or_else(|| CtxError::InvalidInput("invalid Content-Length header".to_string()))?;
            if len > MAX_FRAMED_BODY_BYTES {
                return Err(CtxError::InvalidInput("MCP framed body exceeds limit".to_string()));
            }
            loop {
                line.clear();
                let n = reader.read_line(&mut line)?;
                if n == 0 || line.trim().is_empty() {
                    break;
                }
            }
            let mut body = vec![0u8; len];
            reader.read_exact(&mut body)?;
            (
                String::from_utf8(body)
                    .map_err(|e| CtxError::InvalidInput(format!("invalid UTF-8 MCP payload: {e}")))?,
                true,
            )
        } else {
            (trimmed.to_string(), false)
        };

        let request: Value = match serde_json::from_str(&payload_str) {
            Ok(v) => v,
            Err(err) => {
                let err_resp = json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Parse error: {err}") }
                });
                write_mcp_response(&mut writer, &err_resp, framed)?;
                continue;
            }
        };

        if let Some(resp) = handle_ctx_mcp_request(engine, default_cwd, toolset, &request) {
            write_mcp_response(&mut writer, &resp, framed)?;
        }
    }
    Ok(())
}

fn write_mcp_response<W: Write>(writer: &mut W, resp: &Value, framed: bool) -> Result<()> {
    let body = serde_json::to_string(resp)?;
    if framed {
        write!(writer, "Content-Length: {}\r\n\r\n{}", body.len(), body)?;
    } else {
        writeln!(writer, "{body}")?;
    }
    writer.flush()?;
    Ok(())
}

#[cfg(test)]
#[path = "ctx_mcp_tests.rs"]
mod tests;
