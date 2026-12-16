use crate::remote::terminal::extract_session_id;
use crate::remote::terminal_sanitize::{
    AdaptiveCwdPoller, ReplayRing, TerminalOutputSanitizer, CWD_MAX_INTERVAL, CWD_MIN_INTERVAL,
    MAX_CONTROL_SEQ_BYTES, REPLAY_RING_CAPACITY,
};
use serde_json::json;
use std::time::{Duration, Instant};

#[test]
fn sanitizer_strips_osc52_bel_st_and_chunk_split() {
    let mut san = TerminalOutputSanitizer::new();

    // BEL-terminated OSC 52
    let out1 = san.sanitize(b"before\x1b]52;c;SGVsbG8=\x07after");
    assert_eq!(out1, b"beforeafter");

    // ST-terminated OSC 52
    let out2 = san.sanitize(b"one\x1b]52;p;dGVzdA==\x1b\\two");
    assert_eq!(out2, b"onetwo");

    // Split across 3 chunks
    let c1 = san.sanitize(b"hi \x1b]52;");
    let c2 = san.sanitize(b"c;YWJj");
    let c3 = san.sanitize(b"\x07bye");
    let combined: Vec<u8> = [c1, c2, c3].concat();
    assert_eq!(combined, b"hi bye");
}

#[test]
fn sanitizer_strips_non_inline_kitty_apc_and_preserves_inline_and_sgr() {
    let mut san = TerminalOutputSanitizer::new();

    // Drop t=f, t=t, t=s
    assert_eq!(san.sanitize(b"a\x1b_Ga=T,t=f;L3RtcC9pbmc=\x1b\\b"), b"ab");
    assert_eq!(san.sanitize(b"a\x1b_Ga=T,t=t;L3RtcC90bXA=\x1b\\b"), b"ab");
    assert_eq!(san.sanitize(b"a\x1b_Ga=T,t=s;c2ht\x1b\\b"), b"ab");

    // Preserve inline t=d, normal SGR ANSI, and normal OSC 0 title
    let safe_inline = b"\x1b[32mok\x1b[0m \x1b_Ga=T,t=d;AAAA\x1b\\ \x1b]0;shell\x07";
    assert_eq!(san.sanitize(safe_inline), safe_inline);
}

#[test]
fn sanitizer_enforces_4096_cap_and_drains_oversized_control_sequences() {
    let mut san = TerminalOutputSanitizer::new();
    let mut payload = b"\x1b]52;c;".to_vec();
    payload.extend(std::iter::repeat_n(b'A', MAX_CONTROL_SEQ_BYTES + 128));
    payload.push(0x07);
    let out = san.sanitize(&payload);
    // Entire oversized OSC 52 payload is drained until terminator without spilling bytes.
    assert!(out.is_empty());
    assert_eq!(san.sanitize(b"normal"), b"normal");

    // Leading-zero OSC 052 is also blocked.
    assert_eq!(san.sanitize(b"pre\x1b]052;c;c2VjcmV0\x07post"), b"prepost");

    let mut apc_payload = b"\x1b_G".to_vec();
    apc_payload.extend(std::iter::repeat_n(b'B', MAX_CONTROL_SEQ_BYTES + 128));
    apc_payload.extend_from_slice(b"\x1b\\");
    let apc_out = san.sanitize(&apc_payload);
    assert!(apc_out.is_empty());
    assert_eq!(san.sanitize(b"ok"), b"ok");
}

#[test]
fn replay_ring_preserves_utf8_boundaries_skips_partial_escapes_and_caps_64k() {
    // 1. UTF-8 boundary truncation
    let mut ring = ReplayRing::new(10);
    // "abcd" (4 bytes) + "éééé" (4 * 2 = 8 bytes) = 12 bytes -> evicts 2 bytes,
    // cutting inside first 'é' if unaligned, or cleanly landing on char boundary.
    ring.push("abcdéééé".as_bytes());
    let snap = ring.snapshot_utf8();
    assert!(!snap.contains('\u{FFFD}'));
    assert!(ring.len() <= 10);

    // 2. Partial CSI escape skip
    let mut csi_ring = ReplayRing::new(14);
    csi_ring.push(b"12345\x1b[38;5;196mhello");
    // Total 21 bytes, capacity 14 -> excess 7 bytes cuts right after `\x1b[`,
    // landing inside `38;5;196m`. Must skip past `m` so partial CSI gibberish is not emitted.
    assert_eq!(csi_ring.snapshot_utf8(), "hello");

    // 3. Partial OSC escape skip
    let mut osc_ring = ReplayRing::new(12);
    osc_ring.push(b"12345\x1b]0;title\x07world");
    // Total 20 bytes, capacity 12 -> excess 8 bytes cuts inside `0;title\x07`.
    assert_eq!(osc_ring.snapshot_utf8(), "world");

    // 4. Default 64 KiB cap
    let mut big_ring = ReplayRing::default();
    let big = vec![b'x'; REPLAY_RING_CAPACITY + 4096];
    big_ring.push(&big);
    assert_eq!(big_ring.len(), REPLAY_RING_CAPACITY);
}

#[test]
fn adaptive_cwd_poller_backoff_reset_and_in_flight_guard() {
    let mut poller = AdaptiveCwdPoller::new("/srv/kite".to_string());
    let t0 = Instant::now();

    // Not dirty yet -> should not poll
    assert!(!poller.should_poll(t0));

    // Mark output -> first poll allowed immediately
    poller.mark_output();
    assert!(poller.should_poll(t0));

    // In-flight guard blocks concurrent polls
    poller.begin_poll(t0);
    poller.mark_output();
    assert!(poller.is_in_flight());
    assert!(!poller.should_poll(t0 + Duration::from_secs(60)));

    // Unchanged CWD doubles interval: 1s -> 2s -> 4s -> 8s -> 16s -> 30s (capped)
    assert!(!poller.finish_poll(Some("/srv/kite".to_string())));
    assert_eq!(poller.current_interval(), Duration::from_secs(2));

    let expected_secs = [4, 8, 16, 30, 30];
    let mut now = t0;
    for secs in expected_secs {
        let interval = poller.current_interval();
        assert!(!poller.should_poll(now + interval - Duration::from_millis(1)));
        now += interval;
        assert!(poller.should_poll(now));
        poller.begin_poll(now);
        assert!(!poller.finish_poll(None));
        assert_eq!(poller.current_interval(), Duration::from_secs(secs));
        poller.mark_output();
    }
    assert_eq!(poller.current_interval(), CWD_MAX_INTERVAL);

    // CWD change resets interval to 1s
    now += CWD_MAX_INTERVAL;
    poller.begin_poll(now);
    assert!(poller.finish_poll(Some("/srv/kite/src".to_string())));
    assert_eq!(poller.last_cwd(), "/srv/kite/src");
    assert_eq!(poller.current_interval(), CWD_MIN_INTERVAL);

    // on_focus_or_attach resets interval to 1s and marks dirty
    poller.begin_poll(now);
    poller.finish_poll(None);
    assert_eq!(poller.current_interval(), Duration::from_secs(2));
    poller.on_focus_or_attach();
    assert_eq!(poller.current_interval(), CWD_MIN_INTERVAL);
    assert!(poller.should_poll(now + CWD_MIN_INTERVAL));
}

#[test]
fn extract_session_id_accepts_both_session_id_and_terminal_id() {
    assert_eq!(
        extract_session_id(&json!({ "sessionId": "s-1" })).unwrap(),
        "s-1"
    );
    assert_eq!(
        extract_session_id(&json!({ "terminalId": "t-2" })).unwrap(),
        "t-2"
    );
    assert_eq!(
        extract_session_id(&json!({ "sessionId": "s-1", "terminalId": "t-2" })).unwrap(),
        "s-1"
    );
    assert!(extract_session_id(&json!({})).is_err());
}
