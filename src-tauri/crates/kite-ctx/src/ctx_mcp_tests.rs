use std::io::Cursor;

use serde_json::{json, Value};
use tempfile::TempDir;

use super::*;
use crate::economy_config::derive_canonical_repo_key;
use crate::tool_prune::ToolPruneStore;

#[test]
fn core_toolset_is_compact_and_full_extends_it() {
    let core = ctx_mcp_tool_definitions(CtxMcpToolset::Core);
    let full = ctx_mcp_tool_definitions(CtxMcpToolset::Full);
    assert_eq!(core.len(), 7);
    assert_eq!(full.len(), 13);

    let core_tokens = estimated_schema_tokens(CtxMcpToolset::Core);
    let full_tokens = estimated_schema_tokens(CtxMcpToolset::Full);
    assert!(core_tokens < full_tokens, "core ({core_tokens}) must stay leaner than full ({full_tokens})");
    assert!(core_tokens < 1200, "core MCP schema tax must stay compact (got {core_tokens} tokens)");
}

#[test]
fn stdio_handles_newline_and_content_length_framing() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();

    let newline_in = concat!(
        r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}"#, "\n",
        r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#, "\n",
        r#"{"jsonrpc":"2.0","id":2,"method":"tools/list"}"#, "\n"
    );
    let mut out = Vec::new();
    run_ctx_mcp_stdio(
        &engine,
        tmp.path(),
        CtxMcpToolset::Core,
        Cursor::new(newline_in.as_bytes()),
        &mut out,
    )
    .unwrap();
    let lines: Vec<&str> = std::str::from_utf8(&out).unwrap().lines().collect();
    assert_eq!(lines.len(), 2);
    let init: Value = serde_json::from_str(lines[0]).unwrap();
    assert_eq!(init["result"]["serverInfo"]["name"], "kite-ctx");
    let list: Value = serde_json::from_str(lines[1]).unwrap();
    assert_eq!(list["result"]["tools"].as_array().unwrap().len(), 7);

    let ping = r#"{"jsonrpc":"2.0","id":7,"method":"ping"}"#;
    let framed_in = format!("Content-Length: {}\r\n\r\n{}", ping.len(), ping);
    let mut framed_out = Vec::new();
    run_ctx_mcp_stdio(
        &engine,
        tmp.path(),
        CtxMcpToolset::Core,
        Cursor::new(framed_in.into_bytes()),
        &mut framed_out,
    )
    .unwrap();
    let framed_str = String::from_utf8(framed_out).unwrap();
    assert!(framed_str.starts_with("Content-Length: "));
    let (_, body) = framed_str.split_once("\r\n\r\n").unwrap();
    let parsed: Value = serde_json::from_str(body).unwrap();
    assert_eq!(parsed["id"], 7);
}

#[test]
fn batch_search_outline_slices_and_ccr_retrieve_work_end_to_end() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();
    std::fs::write(
        tmp.path().join("sample.rs"),
        "pub fn alpha_calc(x: i32) -> i32 {\n    x + 42\n}\n\npub struct Widget {\n    pub id: u64,\n}\n",
    )
    .unwrap();

    // 1. Batch search
    let search_req = json!({
        "jsonrpc": "2.0",
        "id": 10,
        "method": "tools/call",
        "params": {
            "name": "ctx_batch_search",
            "arguments": {
                "queries": [
                    { "type": "text", "pattern": "alpha_calc" },
                    { "type": "glob", "pattern": "*.rs" }
                ]
            }
        }
    });
    let resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Core, &search_req).unwrap();
    assert_eq!(resp["result"]["isError"], false);
    let text = resp["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("alpha_calc"));
    assert!(text.contains("sample.rs"));

    // 2. Outline
    let outline_req = json!({
        "jsonrpc": "2.0",
        "id": 11,
        "method": "tools/call",
        "params": {
            "name": "ctx_outline",
            "arguments": { "paths": ["sample.rs"] }
        }
    });
    let resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Core, &outline_req).unwrap();
    assert_eq!(resp["result"]["isError"], false);
    assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains("alpha_calc"));

    // 3. Read slices
    let slice_req = json!({
        "jsonrpc": "2.0",
        "id": 12,
        "method": "tools/call",
        "params": {
            "name": "ctx_read_slices",
            "arguments": { "lineRanges": ["sample.rs:1-3"] }
        }
    });
    let resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Core, &slice_req).unwrap();
    assert_eq!(resp["result"]["isError"], false);
    assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains("x + 42"));

    // 4. Lossless CCR retrieve
    let hash = engine
        .ccr()
        .put("line1\nneedle_secret_value\nline3\n", "preview", "test", "unit")
        .unwrap();
    let ccr_req = json!({
        "jsonrpc": "2.0",
        "id": 13,
        "method": "tools/call",
        "params": {
            "name": "ctx_retrieve",
            "arguments": { "hash": hash, "search": "needle_secret_value" }
        }
    });
    let resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Core, &ccr_req).unwrap();
    assert_eq!(resp["result"]["isError"], false);
    assert!(resp["result"]["content"][0]["text"].as_str().unwrap().contains("needle_secret_value"));
}

#[test]
fn tools_list_honors_tool_prune_and_live_call_auto_unprunes() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();
    let repo_key = derive_canonical_repo_key(tmp.path());

    // Mark ctx_stats as pruned (status='applied')
    ToolPruneStore::new(engine.store().clone())
        .mark_applied(&repo_key, CTX_MCP_SERVER_NAME, "default", "mcp", "ctx_stats", 100)
        .unwrap();

    let list_req = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" });
    let resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Full, &list_req).unwrap();
    let names: Vec<&str> = resp["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(!names.contains(&"ctx_stats"), "pruned tool should be omitted from tools/list");

    // Calling it directly still executes live and auto-unprunes it
    let call_req = json!({
        "jsonrpc": "2.0",
        "id": 2,
        "method": "tools/call",
        "params": { "name": "ctx_stats", "arguments": {} }
    });
    let call_resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Full, &call_req).unwrap();
    assert_eq!(call_resp["result"]["isError"], false);

    let list_after = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Full, &list_req).unwrap();
    let names_after: Vec<&str> = list_after["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(names_after.contains(&"ctx_stats"), "auto-unpruned tool must reappear on tools/list");
}

#[test]
fn graph_mcp_tools_capsule_explore_impact_and_affected_work() {
    let cache = TempDir::new().unwrap();
    let old_cache = std::env::var(crate::graph_pool::ENV_GRAPH_CACHE_DIR).ok();
    std::env::set_var(crate::graph_pool::ENV_GRAPH_CACHE_DIR, cache.path());

    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();
    std::fs::write(
        tmp.path().join("lib.rs"),
        "pub fn mcp_target_fn(n: i32) -> i32 {\n    n + 1\n}\n\npub fn mcp_caller_fn(n: i32) -> i32 {\n    mcp_target_fn(n)\n}\n",
    )
    .unwrap();
    std::fs::write(
        tmp.path().join("lib_test.rs"),
        "#[test]\nfn test_mcp_caller() {\n    assert_eq!(mcp_caller_fn(1), 2);\n}\n",
    )
    .unwrap();

    for (id, name, arguments) in [
        (1, "ctx_capsule", json!({ "query": "mcp_target_fn", "sessionId": "mcp-s1", "includeGitDiff": false })),
        (2, "ctx_explore", json!({ "query": "mcp_target_fn", "limit": 5 })),
        (3, "ctx_impact", json!({ "target": "mcp_target_fn", "maxDepth": 2, "limit": 10 })),
        (4, "ctx_affected", json!({ "files": ["lib.rs"], "limit": 10 })),
    ] {
        let req = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": name, "arguments": arguments }
        });
        let resp = handle_ctx_mcp_request(&engine, tmp.path(), CtxMcpToolset::Full, &req).unwrap();
        assert_eq!(resp["result"]["isError"], false, "{name} failed: {resp}");
        let text = resp["result"]["content"][0]["text"].as_str().unwrap_or("");
        assert!(!text.is_empty(), "{name} returned empty text");
    }

    match old_cache {
        Some(v) => std::env::set_var(crate::graph_pool::ENV_GRAPH_CACHE_DIR, v),
        None => std::env::remove_var(crate::graph_pool::ENV_GRAPH_CACHE_DIR),
    }
}
