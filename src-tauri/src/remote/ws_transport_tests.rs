use super::ws_transport::{
    encode_outbound_text_message, jittered_backoff_ms, query_requests_gzip,
    should_reset_backoff_at, spawn_ws_writer, ClientLiveness, EnqueueOutcome, EventReplayCursor,
    FrameKind, OutboundQueue, HEALTHY_UPTIME_RESET, WS_COMPRESS_THRESHOLD_BYTES,
    WS_OUTBOUND_BURST_WINDOW_BYTES, WS_SILENCE_TIMEOUT,
};
use flate2::read::GzDecoder;
use futures_util::sink;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::Message;

#[test]
fn outbound_queue_enforces_message_cap_for_events_and_control() {
    let (queue, _rx) = OutboundQueue::new(2, 1024 * 1024);
    assert_eq!(
        queue.try_enqueue_text("one".to_string(), FrameKind::Event),
        EnqueueOutcome::Enqueued
    );
    assert_eq!(
        queue.try_enqueue_text("two".to_string(), FrameKind::Event),
        EnqueueOutcome::Enqueued
    );
    assert_eq!(
        queue.try_enqueue_text("three".to_string(), FrameKind::Event),
        EnqueueOutcome::Lagged
    );
    assert_eq!(
        queue.try_enqueue_text("ctrl".to_string(), FrameKind::Control),
        EnqueueOutcome::Full
    );
    assert_eq!(queue.queued_bytes(), 6);
}

#[test]
fn outbound_queue_enforces_byte_cap_and_control_burst_reserve() {
    let max_bytes = 10;
    let (queue, _rx) = OutboundQueue::new(16, max_bytes);
    assert_eq!(
        queue.try_enqueue_text("123456".to_string(), FrameKind::Event),
        EnqueueOutcome::Enqueued
    );
    assert_eq!(
        queue.try_enqueue_text("78901".to_string(), FrameKind::Event),
        EnqueueOutcome::Lagged
    );
    assert_eq!(
        queue.try_enqueue_text("ctrl".to_string(), FrameKind::Control),
        EnqueueOutcome::Enqueued
    );
    let oversized_ctrl = "x".repeat(WS_OUTBOUND_BURST_WINDOW_BYTES + 1);
    assert_eq!(
        queue.try_enqueue_text(oversized_ctrl, FrameKind::Control),
        EnqueueOutcome::Full
    );
}

#[tokio::test]
async fn spawn_ws_writer_drains_and_decrements_queued_bytes() {
    let (queue, rx) = OutboundQueue::new(8, 1024);
    let sent = Arc::new(Mutex::new(Vec::<String>::new()));
    let sent_c = Arc::clone(&sent);
    let sink = sink::unfold((), move |(), msg: Message| {
        let sent_inner = Arc::clone(&sent_c);
        async move {
            if let Message::Text(txt) = msg {
                sent_inner.lock().unwrap().push(txt);
            }
            Ok::<(), std::io::Error>(())
        }
    });

    let queued_handle = queue.queued_bytes_handle();
    let handle = spawn_ws_writer(Box::pin(sink), rx, Arc::clone(&queued_handle));
    assert_eq!(
        queue.try_enqueue_text("hello".to_string(), FrameKind::Control),
        EnqueueOutcome::Enqueued
    );
    assert_eq!(
        queue.try_enqueue_text("world".to_string(), FrameKind::Event),
        EnqueueOutcome::Enqueued
    );
    drop(queue);
    handle.await.expect("writer task should complete");

    let recorded = sent.lock().unwrap().clone();
    assert_eq!(recorded, vec!["hello".to_string(), "world".to_string()]);
    assert_eq!(queued_handle.load(std::sync::atomic::Ordering::Acquire), 0);
}

#[test]
fn jittered_backoff_ms_stays_within_25_percent_and_clamps_minimum() {
    let schedule = [2u64, 4, 8, 15, 30, 60];
    for attempt in 0..8 {
        let base_ms = schedule[attempt.min(schedule.len() - 1)] * 1000;
        let min_expected = ((base_ms as f64) * 0.75) as u64;
        let max_expected = ((base_ms as f64) * 1.25) as u64;
        for seed in [0u64, 1, 2500, 5000, 7500, 10_000, u64::MAX] {
            let actual = jittered_backoff_ms(attempt, &schedule, seed);
            assert!(actual >= 500, "backoff must clamp >= 500ms, got {actual}");
            assert!(
                actual >= min_expected && actual <= max_expected,
                "attempt={attempt} seed={seed} actual={actual} not in [{min_expected}, {max_expected}]"
            );
        }
    }
    assert_eq!(jittered_backoff_ms(0, &[0], 0), 500);
    assert_eq!(jittered_backoff_ms(0, &[], 123), 500);
}

#[test]
fn should_reset_backoff_requires_60s_healthy_uptime() {
    let base = Instant::now();
    assert!(!should_reset_backoff_at(base, base + Duration::from_secs(59)));
    assert!(should_reset_backoff_at(base, base + HEALTHY_UPTIME_RESET));
    assert!(should_reset_backoff_at(base, base + Duration::from_secs(90)));
}

#[test]
fn client_liveness_evicts_after_45s_silence_or_unanswered_ping() {
    let start = Instant::now();
    let mut liveness = ClientLiveness::new(start);
    assert!(!liveness.is_timed_out(start + Duration::from_secs(44)));
    assert!(liveness.is_timed_out(start + WS_SILENCE_TIMEOUT));

    let ping_at = start + Duration::from_secs(15);
    liveness.record_ping_sent(ping_at);
    liveness.record_heard(start + Duration::from_secs(20));
    assert!(!liveness.is_timed_out(start + Duration::from_secs(64)));

    let second_ping = start + Duration::from_secs(30);
    liveness.record_heard(second_ping);
    liveness.record_ping_sent(second_ping);
    assert!(!liveness.is_timed_out(second_ping + Duration::from_secs(44)));
    assert!(liveness.is_timed_out(second_ping + WS_SILENCE_TIMEOUT));
}

#[test]
fn event_replay_cursor_advances_monotonically_and_detects_resync() {
    let mut cursor = EventReplayCursor::new();
    assert_eq!(cursor.last_seq, 0);
    assert!(!cursor.replay_in_flight);

    cursor.record_event_seq(12);
    cursor.record_event_seq(8);
    assert_eq!(cursor.last_seq, 12);

    let req_raw = cursor.build_replay_request("replay-1");
    assert!(cursor.replay_in_flight);
    let parsed: serde_json::Value = serde_json::from_str(&req_raw).unwrap();
    assert_eq!(parsed["method"], "events.replay");
    assert_eq!(parsed["params"]["afterSeq"], 12);

    cursor.mark_replay_finished();
    assert!(!cursor.replay_in_flight);

    assert!(EventReplayCursor::needs_resync_from_event(
        "gateway.resync_required"
    ));
    assert!(!EventReplayCursor::needs_resync_from_event("thread.item"));
}

#[test]
fn query_requests_gzip_negotiates_only_explicit_gzip() {
    assert!(!query_requests_gzip(None));
    assert!(!query_requests_gzip(Some("ticket=abc")));
    assert!(!query_requests_gzip(Some("ticket=abc&compress=br")));
    assert!(query_requests_gzip(Some("ticket=abc&compress=gzip")));
    assert!(query_requests_gzip(Some("compress=br,GZIP&ticket=abc")));
}

#[test]
fn encode_outbound_text_message_compresses_heavy_json_only_when_negotiated() {
    let small = r#"{"type":"pong","ts":123}"#.to_string();
    assert!(matches!(
        encode_outbound_text_message(small.clone(), true),
        Message::Text(_)
    ));

    let heavy_thread = serde_json::json!({
        "type": "res",
        "id": "req-1",
        "ok": true,
        "result": {
            "items": (0..80).map(|i| serde_json::json!({
                "id": format!("item-{i}"),
                "role": "assistant",
                "text": "Refactoring src-tauri/src/remote/ws_transport.rs with negotiated gzip frames and LAN auto-switch verification."
            })).collect::<Vec<_>>()
        }
    })
    .to_string();
    assert!(heavy_thread.len() > WS_COMPRESS_THRESHOLD_BYTES);

    // Backwards-compatible default: plain Text when not negotiated.
    assert!(matches!(
        encode_outbound_text_message(heavy_thread.clone(), false),
        Message::Text(_)
    ));

    // Negotiated gzip: compact Binary RFC 1952 payload with huge savings on JSON.
    let encoded = encode_outbound_text_message(heavy_thread.clone(), true);
    let Message::Binary(gz_bytes) = encoded else {
        panic!("expected Message::Binary for heavy negotiated JSON payload");
    };
    assert_eq!(&gz_bytes[..2], &[0x1f, 0x8b]);
    assert!(
        gz_bytes.len() * 4 < heavy_thread.len(),
        "expected >75% gzip savings on JSON, got {} -> {} bytes",
        heavy_thread.len(),
        gz_bytes.len()
    );

    let mut decoder = GzDecoder::new(gz_bytes.as_slice());
    let mut restored = String::new();
    decoder.read_to_string(&mut restored).unwrap();
    assert_eq!(restored, heavy_thread);
}

#[tokio::test]
async fn outbound_queue_with_compression_sends_binary_gzip_for_large_frames_and_text_for_small() {
    let (queue, rx) = OutboundQueue::with_compression(8, 1024 * 1024, true);
    let recorded = Arc::new(Mutex::new(Vec::<Message>::new()));
    let recorded_c = Arc::clone(&recorded);
    let sink = sink::unfold((), move |(), msg: Message| {
        let inner = Arc::clone(&recorded_c);
        async move {
            inner.lock().unwrap().push(msg);
            Ok::<(), std::io::Error>(())
        }
    });
    let queued_handle = queue.queued_bytes_handle();
    let handle = spawn_ws_writer(Box::pin(sink), rx, Arc::clone(&queued_handle));

    assert_eq!(
        queue.try_enqueue_text(r#"{"type":"ping"}"#.to_string(), FrameKind::Control),
        EnqueueOutcome::Enqueued
    );
    let large_payload = format!(r#"{{"type":"res","body":"{}"}}"#, "kite-diff-line\n".repeat(300));
    assert_eq!(
        queue.try_enqueue_text(large_payload.clone(), FrameKind::Control),
        EnqueueOutcome::Enqueued
    );
    drop(queue);
    handle.await.unwrap();

    let frames = recorded.lock().unwrap();
    assert_eq!(frames.len(), 2);
    assert!(matches!(frames[0], Message::Text(_)));
    let Message::Binary(ref gz) = frames[1] else {
        panic!("expected compressed binary frame");
    };
    assert!(gz.len() < large_payload.len());
    assert_eq!(queued_handle.load(std::sync::atomic::Ordering::Acquire), 0);
}
