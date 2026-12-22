use std::io::Cursor;

use tempfile::TempDir;

use super::*;

fn send_stdio(engine: &ContextEngine, cwd: &Path, requests: &[Value]) -> Vec<Value> {
    let mut input = String::new();
    for req in requests {
        input.push_str(&serde_json::to_string(req).unwrap());
        input.push('\n');
    }
    let reader = Cursor::new(input.into_bytes());
    let mut out = Vec::new();
    run_memory_mcp_stdio(engine, cwd, reader, &mut out).unwrap();
    let text = String::from_utf8(out).unwrap();
    text.lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str::<Value>(l).unwrap())
        .collect()
}

fn call_tool_json(engine: &ContextEngine, cwd: &Path, name: &str, args: Value) -> (Value, bool) {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/call",
        "params": {
            "name": name,
            "arguments": args
        }
    });
    let resp = handle_memory_mcp_request(engine, cwd, &req).expect("response expected");
    assert!(resp.get("error").is_none(), "unexpected RPC error: {resp}");
    let result = &resp["result"];
    let is_err = result["isError"].as_bool().unwrap_or(false);
    let text = result["content"][0]["text"].as_str().unwrap();
    let payload: Value = serde_json::from_str(text).unwrap();
    (payload, is_err)
}

#[test]
fn initialize_tools_list_and_content_length_framing() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("alpha-repo");
    std::fs::create_dir_all(repo.join(".git")).unwrap();

    // 1. Newline-delimited JSON-RPC pipe
    let resps = send_stdio(
        &engine,
        &repo,
        &[
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}),
            json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
            json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
            json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
        ],
    );
    // Notification must emit zero response -> exactly 3 responses.
    assert_eq!(resps.len(), 3);
    assert_eq!(resps[0]["result"]["protocolVersion"], "2024-11-05");
    assert_eq!(resps[0]["result"]["serverInfo"]["name"], "kite-memory");
    assert_eq!(resps[1]["id"], 2);
    let tools = resps[2]["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 24);

    let tool_names: Vec<&str> = tools
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect();
    for expected in [
        "mem_current_project",
        "mem_context",
        "mem_search",
        "mem_get_observation",
        "mem_timeline",
        "mem_list_projects",
        "mem_doctor",
        "mem_save",
        "mem_update",
        "mem_pin",
        "mem_unpin",
        "mem_suggest_topic_key",
        "mem_consolidate",
        "mem_judge",
        "mem_judge_many",
        "mem_compare",
        "mem_review",
        "mem_capture_passive",
        "mem_save_prompt",
        "mem_search_prompts",
        "mem_session_start",
        "mem_session_summary",
        "mem_session_end",
        "mem_session_finalize",
    ] {
        assert!(
            tool_names.contains(&expected),
            "missing expected MCP tool '{expected}'"
        );
    }

    let mem_judge = tools.iter().find(|t| t["name"] == "mem_judge").unwrap();
    let mem_judge_many = tools.iter().find(|t| t["name"] == "mem_judge_many").unwrap();
    assert_eq!(
        mem_judge_many["inputSchema"]["properties"]["verdicts"]["items"]["properties"]["relation"]["enum"],
        mem_judge["inputSchema"]["properties"]["relation"]["enum"],
        "mem_judge_many relation enum must match mem_judge"
    );
    assert!(
        mem_judge_many["description"]
            .as_str()
            .unwrap_or("")
            .contains("mem_judge"),
        "mem_judge_many description must guide callers toward singular mem_judge"
    );

    // 2. Content-Length LSP-style framing
    let ping_body = r#"{"jsonrpc":"2.0","id":99,"method":"ping"}"#;
    let framed_in = format!("Content-Length: {}\r\n\r\n{}", ping_body.len(), ping_body);
    let mut out = Vec::new();
    run_memory_mcp_stdio(&engine, &repo, Cursor::new(framed_in.into_bytes()), &mut out)
        .unwrap();
    let out_str = String::from_utf8(out).unwrap();
    assert!(out_str.starts_with("Content-Length: "));
    let (_, json_part) = out_str.split_once("\r\n\r\n").unwrap();
    let parsed: Value = serde_json::from_str(json_part).unwrap();
    assert_eq!(parsed["id"], 99);
}

#[test]
fn current_project_auto_create_and_ambiguity_fail_closed() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();

    // Brand-new non-git folder auto-creates on save
    let brand_new = tmp.path().join("Brand New App");
    std::fs::create_dir_all(&brand_new).unwrap();
    let (cur, is_err) = call_tool_json(&engine, &brand_new, "mem_current_project", json!({}));
    assert!(!is_err);
    assert_eq!(cur["project"], "brand-new-app");
    assert_eq!(cur["project_source"], "dir_basename");
    assert_eq!(cur["known_in_db"], false);

    let (saved, is_err) = call_tool_json(
        &engine,
        &brand_new,
        "mem_save",
        json!({
            "title": "Initial architecture",
            "content": "Uses WAL SQLite for local memory",
            "type": "architecture"
        }),
    );
    assert!(!is_err, "auto-create save failed: {saved}");
    assert_eq!(saved["project"], "brand-new-app");
    assert_eq!(saved["created"], true);

    // Multi-repo parent directory fails closed on ambiguity and recovers with token
    let parent = tmp.path().join("workspace-root");
    std::fs::create_dir_all(parent.join("repo-one").join(".git")).unwrap();
    std::fs::create_dir_all(parent.join("repo-two").join(".git")).unwrap();

    let (ambig, is_err) = call_tool_json(&engine, &parent, "mem_current_project", json!({}));
    assert!(!is_err);
    assert_eq!(ambig["project_source"], "ambiguous");
    assert!(ambig["project"].is_null());
    let token = ambig["recovery_token"].as_str().unwrap().to_string();
    assert!(!token.is_empty());

    // Write without token fails closed
    let (blocked, is_err) = call_tool_json(
        &engine,
        &parent,
        "mem_save",
        json!({
            "title": "Should fail",
            "content": "Unresolved ambiguity"
        }),
    );
    assert!(is_err);
    assert_eq!(blocked["error"], "ambiguous_project");

    // Session start on ambiguous dir also fails closed
    let (sess_err, is_err) = call_tool_json(
        &engine,
        &parent,
        "mem_session_start",
        json!({ "session_id": "s-ambig" }),
    );
    assert!(is_err);
    assert_eq!(sess_err["error"], "ambiguous_project");

    // Write WITH valid recovery_token + required reason succeeds
    let (recovered, is_err) = call_tool_json(
        &engine,
        &parent,
        "mem_save",
        json!({
            "title": "Recovered decision",
            "content": "Explicitly selected repo-one after ambiguity prompt",
            "project": "repo-one",
            "project_choice_reason": USER_SELECTED_AMBIGUOUS_REASON,
            "recovery_token": token
        }),
    );
    assert!(!is_err, "recovery save failed: {recovered}");
    assert_eq!(recovered["project"], "repo-one");
}

#[test]
fn full_memory_mcp_stdio_roundtrip() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();
    let repo = tmp.path().join("kite-mcp-e2e");
    std::fs::create_dir_all(repo.join(".git")).unwrap();

    // 1. Start session and save prompt
    let (s_start, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_session_start",
        json!({ "session_id": "sess-1", "title": "MCP Roundtrip" }),
    );
    assert!(!is_err, "{s_start}");
    assert_eq!(s_start["session"]["status"], "active");

    let (prm, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_save_prompt",
        json!({ "session_id": "sess-1", "content": "How should we cache SQLite WAL connections?" }),
    );
    assert!(!is_err, "{prm}");

    // 2. Save two overlapping observations so pending judgment candidate is proposed
    let (obs1_res, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_save",
        json!({
            "title": "SQLite WAL connection pool strategy",
            "content": "Use WAL mode with 5s busy_timeout for concurrent SQLite access across hosts.",
            "type": "architecture",
            "session_id": "sess-1"
        }),
    );
    assert!(!is_err, "{obs1_res}");
    let id1 = obs1_res["observation"]["id"].as_i64().unwrap();

    let (obs2_res, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_save",
        json!({
            "title": "SQLite WAL connection busy timeout update",
            "content": "Keep SQLite WAL busy_timeout at 5000ms and run single-writer IMMEDIATE transactions.",
            "type": "decision",
            "session_id": "sess-1"
        }),
    );
    assert!(!is_err, "{obs2_res}");
    let id2 = obs2_res["observation"]["id"].as_i64().unwrap();
    assert_eq!(obs2_res["judgment_required"], true);
    let jid = obs2_res["candidates"][0]["judgment_id"]
        .as_str()
        .unwrap()
        .to_string();

    // 3. Judge pending relation as compatible
    let (judged, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_judge",
        json!({
            "judgment_id": jid,
            "relation": "compatible",
            "reason": "Complementary WAL settings",
            "evidence": "Both apply to store.db"
        }),
    );
    assert!(!is_err, "{judged}");
    assert_eq!(judged["applied"], true);

    // 4. Search + timeline + pin + update
    let (searched, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_search",
        json!({ "query": "SQLite WAL", "response_format": "compact" }),
    );
    assert!(!is_err, "{searched}");
    assert!(searched["count"].as_u64().unwrap() >= 2);

    let (tl, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_timeline",
        json!({ "observation_id": id2, "before": 5, "after": 5 }),
    );
    assert!(!is_err, "{tl}");
    assert_eq!(tl["focus"]["id"], id2);
    assert_eq!(tl["before"].as_array().unwrap().len(), 1);
    assert_eq!(tl["before"][0]["id"], id1);

    let (_, is_err) = call_tool_json(&engine, &repo, "mem_pin", json!({ "id": id1 }));
    assert!(!is_err);
    let (upd, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_update",
        json!({ "id": id1, "title": "SQLite WAL connection pool strategy v2" }),
    );
    assert!(!is_err, "{upd}");
    assert_eq!(upd["observation"]["revisionCount"], 2);

    // 5. Consolidate preview -> confirm round-trip
    let (preview, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_consolidate",
        json!({
            "ids_to_delete": [id1, id2],
            "new_title": "Unified SQLite WAL Policy",
            "new_content": "Always use WAL mode, 5000ms busy_timeout, and IMMEDIATE write transactions.",
            "type": "architecture"
        }),
    );
    assert!(!is_err, "{preview}");
    assert_eq!(preview["applied"], false);
    let fp = preview["fingerprint"].as_str().unwrap().to_string();

    let (committed, is_err) = call_tool_json(
        &engine,
        &repo,
        "mem_consolidate",
        json!({
            "ids_to_delete": [id1, id2],
            "new_title": "Unified SQLite WAL Policy",
            "new_content": "Always use WAL mode, 5000ms busy_timeout, and IMMEDIATE write transactions.",
            "type": "architecture",
            "confirm": true,
            "fingerprint": fp
        }),
    );
    assert!(!is_err, "{committed}");
    assert_eq!(committed["applied"], true);
    assert!(committed["survivorId"].as_i64().is_some());

    // 6. Passive capture, prompt search, context, session close, doctor over stdio pipe
    let pipe_resps = send_stdio(
        &engine,
        &repo,
        &[
            json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "mem_capture_passive",
                    "arguments": {
                        "content": "## Key Learnings:\n- Always verify FTS5 parity via mem_doctor.\n"
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "mem_search_prompts",
                    "arguments": { "query": "WAL" }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "mem_session_summary",
                    "arguments": {
                        "session_id": "sess-1",
                        "title": "Done",
                        "content": "Completed MCP memory roundtrip verification."
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {
                    "name": "mem_session_finalize",
                    "arguments": {
                        "session_id": "sess-1",
                        "summary": "Finalized cleanly."
                    }
                }
            }),
            json!({
                "jsonrpc": "2.0",
                "id": 14,
                "method": "tools/call",
                "params": {
                    "name": "mem_doctor",
                    "arguments": {}
                }
            }),
        ],
    );
    assert_eq!(pipe_resps.len(), 5);
    for resp in &pipe_resps {
        assert_eq!(
            resp["result"]["isError"], false,
            "unexpected tool error in pipe: {resp}"
        );
    }
    let doctor_payload: Value =
        serde_json::from_str(pipe_resps[4]["result"]["content"][0]["text"].as_str().unwrap())
            .unwrap();
    assert_eq!(doctor_payload["healthy"], true);
}

#[test]
fn get_observation_and_timeline_enforce_project_isolation_unless_all_projects() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let tmp = TempDir::new().unwrap();
    let repo_a = tmp.path().join("project-alpha");
    let repo_b = tmp.path().join("project-beta");
    std::fs::create_dir_all(repo_a.join(".git")).unwrap();
    std::fs::create_dir_all(repo_b.join(".git")).unwrap();

    let (saved_a, is_err) = call_tool_json(
        &engine,
        &repo_a,
        "mem_save",
        json!({
            "title": "Alpha secret note",
            "content": "Private alpha architectural decision"
        }),
    );
    assert!(!is_err, "{saved_a}");
    let id_a = saved_a["observation"]["id"].as_i64().unwrap();

    let (saved_b, is_err_b) = call_tool_json(
        &engine,
        &repo_b,
        "mem_save",
        json!({
            "title": "Beta note",
            "content": "Seed project beta so it resolves cleanly"
        }),
    );
    assert!(!is_err_b, "{saved_b}");

    // Reading from repo_b without all_projects=true must be blocked with invalid_input.
    let (get_b, is_err_get) = call_tool_json(
        &engine,
        &repo_b,
        "mem_get_observation",
        json!({ "id": id_a }),
    );
    assert!(is_err_get, "cross-project mem_get_observation must be blocked: {get_b}");
    assert_eq!(get_b["error"], "invalid_input");
    assert!(get_b.get("observation").is_none());

    let (tl_b, is_err_tl) = call_tool_json(
        &engine,
        &repo_b,
        "mem_timeline",
        json!({ "observation_id": id_a }),
    );
    assert!(is_err_tl, "cross-project mem_timeline must be blocked: {tl_b}");
    assert_eq!(tl_b["error"], "invalid_input");

    // Explicit all_projects=true permits cross-project read.
    let (get_all, is_err_all) = call_tool_json(
        &engine,
        &repo_b,
        "mem_get_observation",
        json!({ "id": id_a, "all_projects": true }),
    );
    assert!(!is_err_all, "{get_all}");
    assert_eq!(get_all["observation"]["id"], id_a);
}
