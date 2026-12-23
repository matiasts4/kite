//! End-to-end loopback mock-upstream tests for the opt-in wire proxy.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use crate::cache_ledger::PriceProfile;
use crate::ContextEngine;

use super::{
    build_wrap_env, start_wire_proxy, validate_upstream_url, WireProxyConfig,
    DEFAULT_ANTHROPIC_UPSTREAM, DEFAULT_GEMINI_UPSTREAM, DEFAULT_OPENAI_UPSTREAM,
};

#[derive(Debug, Clone)]
struct CapturedRequest {
    target: String,
    headers: Vec<(String, String)>,
    body: String,
}

struct MockUpstream {
    base_url: String,
    captured: Arc<Mutex<Vec<CapturedRequest>>>,
    _thread: thread::JoinHandle<()>,
}

fn spawn_mock_upstream<F>(expected_requests: usize, handler: F) -> MockUpstream
where
    F: Fn(&CapturedRequest, &mut TcpStream) + Send + Sync + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind mock upstream");
    let addr = listener.local_addr().expect("local addr");
    let captured = Arc::new(Mutex::new(Vec::new()));
    let cap_clone = Arc::clone(&captured);
    let handler = Arc::new(handler);

    let handle = thread::spawn(move || {
        for _ in 0..expected_requests {
            let Ok((mut stream, _)) = listener.accept() else {
                break;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
            let req = read_mock_request(&mut stream);
            cap_clone.lock().unwrap().push(req.clone());
            handler(&req, &mut stream);
        }
    });

    MockUpstream {
        base_url: format!("http://127.0.0.1:{}", addr.port()),
        captured,
        _thread: handle,
    }
}

fn read_mock_request(stream: &mut TcpStream) -> CapturedRequest {
    let mut reader = BufReader::new(stream.try_clone().unwrap());
    let mut req_line = String::new();
    reader.read_line(&mut req_line).unwrap();
    let target = req_line
        .split_whitespace()
        .nth(1)
        .unwrap_or("/")
        .to_string();

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    loop {
        let mut line = String::new();
        if reader.read_line(&mut line).unwrap_or(0) == 0 {
            break;
        }
        let trimmed = line.trim_end_matches(['\r', '\n']);
        if trimmed.is_empty() {
            break;
        }
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            }
            headers.push((k.trim().to_ascii_lowercase(), v.trim().to_string()));
        }
    }

    let mut body = vec![0u8; content_length];
    if content_length > 0 {
        reader.read_exact(&mut body).unwrap();
    }
    CapturedRequest {
        target,
        headers,
        body: String::from_utf8_lossy(&body).into_owned(),
    }
}

fn write_mock_json(stream: &mut TcpStream, status: u16, json_body: &str) {
    let head = format!(
        "HTTP/1.1 {status} OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        json_body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(json_body.as_bytes());
    let _ = stream.flush();
}

#[test]
fn rejects_non_loopback_bind_and_ssrf_upstreams() {
    let engine = ContextEngine::open_in_memory().unwrap();

    for bad_host in ["0.0.0.0", "::", "192.168.1.5", "example.com"] {
        let cfg = WireProxyConfig {
            bind_host: bad_host.to_string(),
            ..Default::default()
        };
        assert!(start_wire_proxy(cfg, engine.clone()).is_err(), "expected reject for {bad_host}");
    }

    // Default provider allowlist passes with strict override off.
    assert!(validate_upstream_url(DEFAULT_ANTHROPIC_UPSTREAM, false).is_ok());
    assert!(validate_upstream_url(DEFAULT_OPENAI_UPSTREAM, false).is_ok());
    assert!(validate_upstream_url(DEFAULT_GEMINI_UPSTREAM, false).is_ok());

    // Reject SSRF targets, RFC1918, metadata, non-http schemes, userinfo, and loopback when disabled.
    for bad_url in [
        "http://127.0.0.1:8080",
        "http://169.254.169.254/latest/meta-data",
        "https://10.0.0.1/v1",
        "https://192.168.1.10/v1",
        "https://172.16.0.5/v1",
        "file:///etc/passwd",
        "http://api.anthropic.com",
        "https://user:pass@api.anthropic.com",
        "https://evil.example.com",
        "https://api.anthropic.com:8443",
    ] {
        assert!(validate_upstream_url(bad_url, false).is_err(), "expected SSRF reject for {bad_url}");
    }

    // Loopback override accepts 127.0.0.1 and ::1 only; still rejects metadata/RFC1918/external.
    assert!(validate_upstream_url("http://127.0.0.1:4321", true).is_ok());
    assert!(validate_upstream_url("http://[::1]:4321", true).is_ok());
    assert!(validate_upstream_url("http://169.254.169.254", true).is_err());
    assert!(validate_upstream_url("https://evil.example.com", true).is_err());
}

#[test]
fn anthropic_json_roundtrip_transforms_and_records_grand_ledger() {
    let mock = spawn_mock_upstream(1, |_req, stream| {
        let resp = json!({
            "id": "msg_1",
            "model": "claude-sonnet-4-20250514",
            "usage": {
                "input_tokens": 120,
                "cache_read_input_tokens": 800,
                "cache_creation_input_tokens": 80,
                "output_tokens": 50
            },
            "content": [{ "type": "text", "text": "ok" }]
        })
        .to_string();
        write_mock_json(stream, 200, &resp);
    });

    let engine = ContextEngine::open_in_memory().unwrap();
    let cfg = WireProxyConfig {
        anthropic_upstream: mock.base_url.clone(),
        allow_loopback_upstreams: true,
        swarm_id: Some("swarm-1".to_string()),
        session_id: Some("sess-anth-1".to_string()),
        ..Default::default()
    };
    let mut handle = start_wire_proxy(cfg, engine.clone()).unwrap();

    let secret = "sk-ant-super-secret-value-never-log";
    let body = json!({
        "model": "claude-sonnet-4-20250514",
        "system": "Shared system instructions",
        "tools": [
            { "name": "zeta", "description": "z" },
            { "name": "alpha", "description": "a" }
        ],
        "messages": [{ "role": "user", "content": "Say ok" }]
    });

    let client = reqwest::blocking::Client::new();
    let resp = client
        .post(format!("{}/v1/messages", handle.anthropic_base_url()))
        .header("x-api-key", secret)
        .header("anthropic-version", "2023-06-01")
        .json(&body)
        .send()
        .unwrap();
    assert_eq!(resp.status(), 200);
    let resp_json: Value = resp.json().unwrap();
    assert_eq!(resp_json["id"], "msg_1");

    // Verify upstream received transformed body and forwarded header intact.
    let captured = mock.captured.lock().unwrap();
    assert_eq!(captured.len(), 1);
    assert_eq!(captured[0].target, "/v1/messages");
    assert!(captured[0]
        .headers
        .iter()
        .any(|(k, v)| k == "x-api-key" && v == secret));

    let sent: Value = serde_json::from_str(&captured[0].body).unwrap();
    assert_eq!(sent["system"][0]["cache_control"]["type"], "ephemeral");
    assert_eq!(sent["tools"][0]["name"], "alpha");
    assert!(sent["system"]
        .to_string()
        .contains("<kite_output_steering>"));

    // Verify Grand Ledger recorded normalized Anthropic usage with zero residual.
    let report = engine
        .cache_ledger()
        .build_session_report("sess-anth-1", &PriceProfile::default())
        .unwrap();
    assert_eq!(report.total_samples, 1);
    assert_eq!(report.total_input_tokens, 1000);
    assert_eq!(report.total_cached_tokens, 800);
    assert_eq!(report.total_output_tokens, 50);
    assert_eq!(
        report.total_cached_tokens
            + report.total_new_content
            + report.total_comp_repay
            + report.total_ttl_repay,
        report.total_input_tokens
    );

    let metrics = handle.metrics();
    assert_eq!(metrics.requests_total, 1);
    assert_eq!(metrics.requests_transformed, 1);
    assert_eq!(metrics.ledger_records, 1);
    handle.shutdown();
}

#[test]
fn sse_streaming_passthrough_preserves_chunks_and_sniffs_usage() {
    let mock = spawn_mock_upstream(1, |_req, stream| {
        let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
        let _ = stream.write_all(head.as_bytes());
        let events = [
            "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"model\":\"claude-sonnet-4-20250514\",\"usage\":{\"input_tokens\":50,\"cache_read_input_tokens\":400,\"cache_creation_input_tokens\":50}}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"hello \"}}\n\n",
            "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"delta\":{\"text\":\"world\"}}\n\n",
            "event: message_delta\ndata: {\"type\":\"message_delta\",\"usage\":{\"output_tokens\":25}}\n\n",
        ];
        for ev in events {
            let _ = stream.write_all(ev.as_bytes());
            let _ = stream.flush();
        }
    });

    let engine = ContextEngine::open_in_memory().unwrap();
    let cfg = WireProxyConfig {
        anthropic_upstream: mock.base_url.clone(),
        allow_loopback_upstreams: true,
        session_id: Some("sess-sse-1".to_string()),
        ..Default::default()
    };
    let mut handle = start_wire_proxy(cfg, engine.clone()).unwrap();

    let client = reqwest::blocking::Client::new();
    let resp = client
        .post(format!("{}/v1/messages", handle.anthropic_base_url()))
        .json(&json!({ "model": "claude-sonnet-4-20250514", "stream": true, "messages": [{ "role": "user", "content": "hi" }] }))
        .send()
        .unwrap();
    assert_eq!(resp.status(), 200);
    let body = resp.text().unwrap();
    assert!(body.contains("hello "));
    assert!(body.contains("world"));
    assert!(body.contains("message_delta"));

    let metrics = handle.metrics();
    assert_eq!(metrics.sse_streams, 1);
    assert_eq!(metrics.ledger_records, 1);

    let report = engine
        .cache_ledger()
        .build_session_report("sess-sse-1", &PriceProfile::default())
        .unwrap();
    assert_eq!(report.total_input_tokens, 500);
    assert_eq!(report.total_cached_tokens, 400);
    assert_eq!(report.total_output_tokens, 25);
    handle.shutdown();
}

#[test]
fn openai_and_gemini_routes_forward_and_fail_open_on_invalid_json() {
    let mock_oai = spawn_mock_upstream(2, |_req, stream| {
        let resp = json!({
            "id": "chatcmpl_1",
            "model": "gpt-4o",
            "usage": {
                "prompt_tokens": 300,
                "completion_tokens": 40,
                "prompt_tokens_details": { "cached_tokens": 200 }
            }
        })
        .to_string();
        write_mock_json(stream, 200, &resp);
    });
    let mock_gem = spawn_mock_upstream(1, |_req, stream| {
        let resp = json!({
            "usageMetadata": {
                "promptTokenCount": 400,
                "cachedContentTokenCount": 250,
                "candidatesTokenCount": 30
            }
        })
        .to_string();
        write_mock_json(stream, 200, &resp);
    });

    let engine = ContextEngine::open_in_memory().unwrap();
    let cfg = WireProxyConfig {
        openai_upstream: mock_oai.base_url.clone(),
        gemini_upstream: mock_gem.base_url.clone(),
        allow_loopback_upstreams: true,
        session_id: Some("sess-multi".to_string()),
        ..Default::default()
    };
    let mut handle = start_wire_proxy(cfg, engine.clone()).unwrap();
    let client = reqwest::blocking::Client::new();

    // OpenAI JSON route.
    let r1 = client
        .post(format!("{}/v1/chat/completions", handle.openai_base_url()))
        .json(&json!({ "model": "gpt-4o", "messages": [{ "role": "user", "content": "hi" }] }))
        .send()
        .unwrap();
    assert_eq!(r1.status(), 200);

    // Invalid JSON must fail open as raw passthrough.
    let r2 = client
        .post(format!("{}/v1/chat/completions", handle.openai_base_url()))
        .header("content-type", "application/json")
        .body("{not valid json")
        .send()
        .unwrap();
    assert_eq!(r2.status(), 200);
    assert_eq!(mock_oai.captured.lock().unwrap()[1].body, "{not valid json");

    // Gemini route.
    let r3 = client
        .post(format!(
            "{}/v1beta/models/gemini-2.5-flash:generateContent",
            handle.gemini_base_url()
        ))
        .json(&json!({ "contents": [{ "role": "user", "parts": [{ "text": "hi" }] }] }))
        .send()
        .unwrap();
    assert_eq!(r3.status(), 200);

    let m = handle.metrics();
    assert_eq!(m.requests_total, 3);
    assert!(m.requests_passthrough >= 2);
    assert_eq!(m.ledger_records, 3);

    // Health endpoint returns 200 JSON.
    let health: Value = client
        .get(format!("{}/health", handle.base_url()))
        .send()
        .unwrap()
        .json()
        .unwrap();
    assert_eq!(health["ok"], true);
    handle.shutdown();
}

#[test]
fn wrap_env_sets_all_three_provider_base_urls_without_mitm() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let mut handle = start_wire_proxy(WireProxyConfig::default(), engine).unwrap();

    let env = build_wrap_env(&handle);
    let get = |k: &str| env.iter().find(|(ek, _)| ek == k).map(|(_, v)| v.clone());

    assert_eq!(get("ANTHROPIC_BASE_URL").as_deref(), Some(handle.anthropic_base_url().as_str()));
    assert_eq!(get("OPENAI_BASE_URL").as_deref(), Some(handle.openai_base_url().as_str()));
    assert_eq!(get("GEMINI_API_BASE_URL").as_deref(), Some(handle.gemini_base_url().as_str()));
    assert_eq!(get("KITE_CTX_WIRE_PROXY_URL").as_deref(), Some(handle.base_url().as_str()));

    for (_, val) in &env {
        assert!(val.starts_with("http://127.0.0.1:"));
    }
    handle.shutdown();
}

#[test]
fn rejects_route_prefix_authority_injection_ssrf_paths() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let mut handle = start_wire_proxy(WireProxyConfig::default(), engine).unwrap();
    let client = reqwest::blocking::Client::new();

    for bad_path in [
        "/anthropic.evil.com/v1/messages",
        "/anthropic:8443/v1/messages",
        "/anthropic@169.254.169.254/latest",
        "/openai.evil.com/v1/chat/completions",
        "/gemini@evil.com/v1beta/models",
        "/anthropic//evil.com/path",
    ] {
        let resp = client
            .get(format!("{}{bad_path}", handle.base_url()))
            .send()
            .unwrap();
        assert_eq!(resp.status(), 404, "expected 404 for {bad_path}, got {}", resp.status());
    }
    handle.shutdown();
}

#[test]
#[ignore = "manual release benchmark for ODD 3 swarm KV coalescing, free-ride compaction, and wire proxy overhead"]
fn bench_odd3_kv_plane_and_wire_proxy() {
    use crate::free_ride::{evaluate_and_apply_free_ride, FreeRideConfig, PrefixTemperature, SessionTtlClock};
    use crate::fold_engine::{FoldContentType, FoldMessage, FoldRole};
    use crate::swarm_kv::{compile_swarm_worker_prefix, KvProvider, SwarmPrefixLedger, SwarmPrefixSpec, WorkerTailSpec};
    use crate::view_latch::ViewLatchState;

    // 1. Swarm 6-worker Turn-1 KV hit & byte-identity
    let shared_capsule = "pub fn engine_core(x: u64) -> u64 { x.wrapping_mul(31) }\n".repeat(160);
    let spec = SwarmPrefixSpec {
        swarm_id: "odd3-bench-swarm".into(),
        provider: KvProvider::Anthropic,
        base_instructions: "Follow clean-room Rust modular engineering contracts.\n".repeat(40),
        repo_capsule: shared_capsule,
        active_odd_excerpt: "S1..S4 ODD spec excerpt.\n".repeat(30),
        shared_tool_schemas: vec![
            json!({"name": "z_tool", "input_schema": {"type": "object"}}),
            json!({"name": "a_tool", "input_schema": {"type": "object"}}),
        ],
    };
    let ledger = SwarmPrefixLedger::new();
    let mut hashes = Vec::new();
    let mut w2_6_hits = Vec::new();
    for i in 1..=6 {
        let compiled = compile_swarm_worker_prefix(
            &spec,
            &WorkerTailSpec {
                worker_id: format!("worker-{i}"),
                role: "backend".into(),
                assignment: format!("Implement independent slice #{i} and write unit tests."),
                extra_metadata: Default::default(),
                ambient_peer_radar: None,
            },
        );
        let reg = ledger.register_worker(&compiled, &format!("worker-{i}"));
        hashes.push(compiled.prefix_blake3.clone());
        if i >= 2 {
            assert!(reg.prefix_matched && reg.is_cache_warm);
            w2_6_hits.push(compiled.estimated_turn1_hit_pct);
        }
    }
    assert!(hashes.iter().all(|h| h == &hashes[0]));
    let swarm_t1_hit_pct = w2_6_hits.iter().sum::<f64>() / w2_6_hits.len() as f64;

    // 2. Free-Ride Cold-Boundary Compaction (comp_repay == 0, >= 60% reduction)
    let engine = ContextEngine::open_in_memory().unwrap();
    let clock = SessionTtlClock::new();
    let mut latch = ViewLatchState::default();
    let cfg = FreeRideConfig { min_tokens_to_compact: 1_000, ..FreeRideConfig::default() };
    let mut msgs = Vec::new();
    for i in 0..16 {
        msgs.push(FoldMessage {
            id: format!("r-{i}"),
            role: FoldRole::Assistant,
            content_type: FoldContentType::Reasoning,
            text: "thinking step ".repeat(260),
            tool_name: None,
            tool_call_id: None,
        });
        msgs.push(FoldMessage {
            id: format!("tc-{i}"),
            role: FoldRole::Assistant,
            content_type: FoldContentType::ToolCall,
            text: format!("call_{i}()"),
            tool_name: Some("read_file".into()),
            tool_call_id: Some(format!("cid-{i}")),
        });
        msgs.push(FoldMessage {
            id: format!("tr-{i}"),
            role: FoldRole::Tool,
            content_type: FoldContentType::ToolResult,
            text: format!("ANCHOR: src/core/mod.rs:{i}\n{}", "payload line detail ".repeat(140)),
            tool_name: Some("read_file".into()),
            tool_call_id: Some(format!("cid-{i}")),
        });
    }
    let _hot = evaluate_and_apply_free_ride(&clock, "s-bench", &msgs, &mut latch, Some(engine.ccr()), 1_000_000, &cfg);
    let cold = evaluate_and_apply_free_ride(&clock, "s-bench", &msgs, &mut latch, Some(engine.ccr()), 1_000_000 + 360_000, &cfg);
    assert_eq!(cold.temperature, PrefixTemperature::ColdBoundary);
    assert_eq!(cold.comp_repay_tokens, 0);

    // 3. Wire Proxy loopback RTT over N=20 requests
    let mock_body = json!({"id":"m1","model":"claude-sonnet-4-5","usage":{"input_tokens":50,"cache_read_input_tokens":450,"cache_creation_input_tokens":0,"output_tokens":20}}).to_string();
    let mock = spawn_mock_upstream(20, move |_req, stream| {
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            mock_body.len(),
            mock_body
        );
        let _ = stream.write_all(resp.as_bytes());
        let _ = stream.flush();
    });
    let mut pcfg = WireProxyConfig::default();
    pcfg.anthropic_upstream = mock.base_url.clone();
    pcfg.allow_loopback_upstreams = true;
    pcfg.swarm_id = Some("odd3-bench-swarm".into());
    let mut handle = start_wire_proxy(pcfg, engine).unwrap();
    let client = reqwest::blocking::Client::new();
    let url = format!("{}/v1/messages", handle.anthropic_base_url());
    let body = json!({"model":"claude-sonnet-4-5","system":"sys","messages":[{"role":"user","content":"ping"}]});
    let mut rtts = Vec::new();
    for _ in 0..20 {
        let t0 = std::time::Instant::now();
        let resp = client.post(&url).json(&body).send().unwrap();
        assert_eq!(resp.status(), 200);
        let _ = resp.text().unwrap();
        rtts.push(t0.elapsed().as_secs_f64() * 1000.0);
    }
    rtts.sort_by(|a, b| a.total_cmp(b));
    let m = handle.metrics();
    handle.shutdown();

    let summary = format!(
        "ODD3_BENCH swarm_w2_6_t1_hit_pct={:.2} swarm_byte_identical=true free_ride_reduction_pct={:.2} free_ride_comp_repay={} proxy_n=20 proxy_med_ms={:.3} proxy_p90_ms={:.3} proxy_errors={} ledger_records={}",
        swarm_t1_hit_pct,
        cold.reduction_pct,
        cold.comp_repay_tokens,
        rtts[rtts.len() / 2],
        rtts[(rtts.len() * 9) / 10],
        m.upstream_errors,
        m.ledger_records,
    );
    println!("{summary}");
    if let Ok(out) = std::env::var("ODD3_BENCH_OUT") { let _ = std::fs::write(out, format!("{summary}\n")); }
}
