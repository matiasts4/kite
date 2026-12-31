//! Integration and stress tests for the resident `kite-ctxd` daemon.

use std::io::Cursor;
use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use super::client;
use super::lifecycle::ENV_NO_DAEMON;
use super::protocol::{read_frame, write_frame, MAX_FRAME_BYTES};
use super::server::{DaemonRpcExtension, DaemonServer, DaemonServerConfig};
use super::transport::DaemonEndpoint;
use crate::ContextEngine;

fn start_test_daemon(
    tag: &str,
    ext: Option<Arc<dyn DaemonRpcExtension>>,
) -> super::server::DaemonHandle {
    let endpoint = DaemonEndpoint::test_endpoint(tag);
    let engine = ContextEngine::open_in_memory().expect("in-memory ContextEngine");
    let cfg = DaemonServerConfig {
        endpoint,
        idle_timeout: None,
        max_watched_roots: 8,
    };
    let mut server = DaemonServer::new(cfg, engine);
    if let Some(e) = ext {
        server = server.with_extension(e);
    }
    server.start_in_background().expect("start daemon")
}

#[test]
fn ping_status_and_clean_shutdown() {
    let mut handle = start_test_daemon("ping-status", None);
    let ep = handle.endpoint().to_string();

    let t0 = Instant::now();
    let pong = client::ping(&ep, Duration::from_secs(2)).expect("ping ok");
    let rtt_ms = t0.elapsed().as_secs_f64() * 1000.0;
    assert!(pong.ok, "ping failed: {pong:?}");
    assert_eq!(pong.engine_version, env!("CARGO_PKG_VERSION"));
    eprintln!("[kite-ctxd test] warm ping RTT: {rtt_ms:.3} ms");

    let st = client::status(&ep, Duration::from_secs(2)).expect("status ok");
    assert_eq!(st.pid, std::process::id());
    assert_eq!(st.endpoint, ep);
    assert!(st.requests_served >= 2);

    let shut = client::shutdown(&ep, Duration::from_secs(2)).expect("shutdown ok");
    assert!(shut.ok);
    handle.stop();
}

#[test]
fn watch_root_and_batch_search_keep_workspace_cache_warm() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let src_file = tmp.path().join("sample.rs");
    std::fs::write(&src_file, "pub fn kite_ctxd_warm_marker() -> u32 { 42 }\n").unwrap();

    let mut handle = start_test_daemon("warm-cache", None);
    let ep = handle.endpoint().to_string();

    let watch_resp = client::call(
        &ep,
        "watch_root",
        json!({ "cwd": tmp.path().to_string_lossy() }),
        Duration::from_secs(3),
    )
    .expect("watch_root call");
    assert!(watch_resp.ok, "watch_root failed: {watch_resp:?}");

    let search_resp = client::call(
        &ep,
        "batch_search",
        json!({
            "cwd": tmp.path().to_string_lossy(),
            "queries": [{ "type": "text", "pattern": "kite_ctxd_warm_marker" }],
        }),
        Duration::from_secs(5),
    )
    .expect("batch_search call");
    assert!(search_resp.ok, "batch_search failed: {search_resp:?}");
    let body = search_resp.result.expect("result payload");
    let text = serde_json::to_string(&body).unwrap();
    assert!(text.contains("kite_ctxd_warm_marker"), "missing match: {text}");

    let st = client::status(&ep, Duration::from_secs(2)).expect("status ok");
    #[cfg(windows)]
    assert!(
        st.watched_roots >= 1,
        "expected watched_roots >= 1 on Windows, got {}",
        st.watched_roots
    );
    assert!(
        st.cached_trees >= 1 || st.cached_files >= 1 || st.watched_roots >= 1,
        "expected warm cache state, got {st:?}"
    );

    handle.stop();
}

#[test]
fn concurrent_client_burst_preserves_request_ids() {
    let tmp = tempfile::tempdir().expect("tempdir");
    std::fs::write(tmp.path().join("lib.rs"), "pub fn burst_token() {}\n").unwrap();

    let mut handle = start_test_daemon("concurrency", None);
    let ep = handle.endpoint().to_string();
    let cwd = tmp.path().to_string_lossy().into_owned();

    let mut threads = Vec::new();
    for i in 0..16 {
        let ep_c = ep.clone();
        let cwd_c = cwd.clone();
        threads.push(std::thread::spawn(move || {
            let p = client::ping(&ep_c, Duration::from_secs(5)).expect("concurrent ping");
            assert!(p.ok);
            let s = client::status(&ep_c, Duration::from_secs(5)).expect("concurrent status");
            assert_eq!(s.pid, std::process::id());
            if i % 2 == 0 {
                let b = client::call(
                    &ep_c,
                    "batch_search",
                    json!({
                        "cwd": cwd_c,
                        "queries": [{ "type": "text", "pattern": "burst_token" }],
                    }),
                    Duration::from_secs(5),
                )
                .expect("concurrent batch_search");
                assert!(b.ok);
            }
        }));
    }

    for t in threads {
        t.join().expect("client thread panicked");
    }

    let st = client::status(&ep, Duration::from_secs(2)).expect("final status");
    // 16 pings + 16 statuses + 8 batch_searches + 1 final status = 41
    assert!(
        st.requests_served >= 41,
        "expected >= 41 requests, got {}",
        st.requests_served
    );

    handle.stop();
}

#[test]
fn hooks_dispatch_through_daemon_rpc() {
    let tmp = tempfile::tempdir().expect("tempdir");
    std::fs::write(tmp.path().join("README.md"), "# demo\n").unwrap();

    let mut handle = start_test_daemon("hooks", None);
    let ep = handle.endpoint().to_string();

    let start_resp = client::call(
        &ep,
        "hook_session_start",
        json!({ "cwd": tmp.path().to_string_lossy() }),
        Duration::from_secs(5),
    )
    .expect("hook_session_start");
    assert!(start_resp.ok, "hook_session_start failed: {start_resp:?}");
    let start_out = start_resp.result.unwrap();
    assert!(start_out.get("output").is_some());

    let pre_resp = client::call(
        &ep,
        "hook_pre_tool_use",
        json!({
            "stdin_json": serde_json::json!({
                "tool_name": "Bash",
                "tool_input": { "command": "git status" }
            }).to_string()
        }),
        Duration::from_secs(5),
    )
    .expect("hook_pre_tool_use");
    assert!(pre_resp.ok, "hook_pre_tool_use failed: {pre_resp:?}");

    handle.stop();
}

struct MockGraphExt;

impl DaemonRpcExtension for MockGraphExt {
    fn handle(
        &self,
        method: &str,
        params: &Value,
        _engine: &ContextEngine,
    ) -> Option<crate::Result<Value>> {
        if method == "graph_explore" {
            let sym = params.get("symbol").and_then(|v| v.as_str()).unwrap_or("");
            return Some(Ok(json!({ "explored": sym, "nodes": 3 })));
        }
        None
    }
}

#[test]
fn custom_extension_handles_graph_explore() {
    let mut handle = start_test_daemon("ext", Some(Arc::new(MockGraphExt)));
    let ep = handle.endpoint().to_string();

    let resp = client::call(
        &ep,
        "graph_explore",
        json!({ "symbol": "ContextEngine" }),
        Duration::from_secs(2),
    )
    .expect("graph_explore");
    assert!(resp.ok, "graph_explore failed: {resp:?}");
    assert_eq!(
        resp.result.unwrap(),
        json!({ "explored": "ContextEngine", "nodes": 3 })
    );

    let unknown = client::call(&ep, "no_such_method", json!({}), Duration::from_secs(2))
        .expect("unknown method response");
    assert!(!unknown.ok);

    handle.stop();
}

#[test]
fn no_daemon_env_fails_open_immediately() {
    let prev = std::env::var_os(ENV_NO_DAEMON);
    std::env::set_var(ENV_NO_DAEMON, "1");

    let resp = client::try_call_default("ping", json!({}), true);
    assert!(resp.is_none(), "expected None when KITE_CTX_NO_DAEMON=1");

    match prev {
        Some(v) => std::env::set_var(ENV_NO_DAEMON, v),
        None => std::env::remove_var(ENV_NO_DAEMON),
    }
}

#[test]
fn oversized_frame_is_rejected_cleanly() {
    let mut header = [0u8; 4];
    let bad_len = (MAX_FRAME_BYTES as u32) + 1;
    header.copy_from_slice(&bad_len.to_le_bytes());
    let mut cur = Cursor::new(header);
    let err = read_frame(&mut cur).expect_err("oversized read must fail");
    assert!(err.to_string().contains("oversized"), "unexpected error: {err}");

    let big = vec![b'x'; MAX_FRAME_BYTES + 1];
    let mut sink = Vec::new();
    let err = write_frame(&mut sink, &big).expect_err("oversized write must fail");
    assert!(err.to_string().contains("exceeds limit"), "unexpected error: {err}");
}

#[test]
fn resolve_daemon_launch_target_finds_installed_cli_and_never_respawns_gui() {
    let tmp = tempfile::tempdir().expect("tempdir");
    let ext = if cfg!(windows) { ".exe" } else { "" };

    let gui_dir = tmp.path().join("local-app");
    let roaming_bin = tmp.path().join("roaming-bin");
    std::fs::create_dir_all(&gui_dir).unwrap();
    std::fs::create_dir_all(&roaming_bin).unwrap();

    let gui_exe = gui_dir.join(format!("kite-code{ext}"));
    std::fs::write(&gui_exe, b"stub").unwrap();

    // Without any companion CLI in sibling, extra install dirs, or PATH, MUST return None
    // rather than falling back to spawning `kite-code.exe daemon run`.
    let missing = super::lifecycle::resolve_daemon_launch_target_with(
        &gui_exe,
        &[roaming_bin.clone()],
        None,
    );
    assert!(
        missing.is_none(),
        "expected None when no kite/kite-ctx CLI exists, got {missing:?}"
    );

    // When `kite` exists in an install directory (e.g. %APPDATA%\Kite Code\bin\kite.exe),
    // resolves to `(kite_bin, true)` (`needs_ctx_prefix = true`).
    let installed_kite = roaming_bin.join(format!("kite{ext}"));
    std::fs::write(&installed_kite, b"stub").unwrap();
    let found = super::lifecycle::resolve_daemon_launch_target_with(
        &gui_exe,
        &[roaming_bin.clone()],
        None,
    );
    assert_eq!(found, Some((installed_kite, true)));

    // Sibling `kite-ctx` takes precedence over roaming `kite` with `needs_ctx_prefix = false`.
    let sibling_ctx = gui_dir.join(format!("kite-ctx{ext}"));
    std::fs::write(&sibling_ctx, b"stub").unwrap();
    let found_sibling = super::lifecycle::resolve_daemon_launch_target_with(
        &gui_exe,
        &[roaming_bin],
        None,
    );
    assert_eq!(found_sibling, Some((sibling_ctx, false)));
}

#[test]
fn protocol_version_v2_rejects_stale_v1_daemon_snapshot() {
    use super::protocol::{DaemonStatusSnapshot, DAEMON_PROTOCOL_VERSION};

    assert_eq!(DAEMON_PROTOCOL_VERSION, 2);
    let current = DaemonStatusSnapshot {
        pid: 1234,
        engine_version: env!("CARGO_PKG_VERSION").to_string(),
        protocol_version: DAEMON_PROTOCOL_VERSION,
        uptime_secs: 5,
        requests_served: 1,
        watched_roots: 0,
        cached_files: 0,
        cached_trees: 0,
        content_bytes: 0,
        endpoint: "test".to_string(),
    };
    assert!(super::lifecycle::status_matches_current(&current));

    let mut stale_v1 = current.clone();
    stale_v1.protocol_version = 1;
    assert!(
        !super::lifecycle::status_matches_current(&stale_v1),
        "stale v1 daemon must trigger auto-restart even when CARGO_PKG_VERSION matches"
    );

    let mut stale_ver = current;
    stale_ver.engine_version = "0.0.1-old".to_string();
    assert!(!super::lifecycle::status_matches_current(&stale_ver));
}
