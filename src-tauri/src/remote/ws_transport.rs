use crate::remote::events::RemoteEventBus;
use crate::remote::rpc::{dispatch_frame_with_options, err_frame, RpcContext, RpcError};
use flate2::write::GzEncoder;
use flate2::Compression;
use futures_util::{Sink, SinkExt, StreamExt};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::Write;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::net::TcpStream;
use tokio::sync::mpsc::error::TrySendError;
use tokio::sync::{mpsc, watch, Semaphore};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

pub const WS_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
pub const WS_SILENCE_TIMEOUT: Duration = Duration::from_secs(45);
pub const WS_OUTBOUND_MAX_MESSAGES: usize = 256;
pub const WS_OUTBOUND_MAX_BYTES: usize = 32 * 1024 * 1024;
pub const WS_OUTBOUND_BURST_WINDOW_BYTES: usize = 1024 * 1024;
pub const WS_COMPRESS_THRESHOLD_BYTES: usize = 2048;
pub const HEALTHY_UPTIME_RESET: Duration = Duration::from_secs(60);

pub const HTTP_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(10);
pub const HTTP_BODY_READ_TIMEOUT: Duration = Duration::from_secs(10);
pub const HTTP_MEDIA_UPLOAD_TIMEOUT: Duration = Duration::from_secs(120);
pub const HTTP_MAX_HEADER_BYTES: usize = 16 * 1024;
pub const HTTP_MAX_CONCURRENT_MEDIA_UPLOADS: usize = 2;

static MEDIA_UPLOAD_SEMAPHORE: OnceLock<Arc<Semaphore>> = OnceLock::new();

pub fn media_upload_semaphore() -> &'static Arc<Semaphore> {
    MEDIA_UPLOAD_SEMAPHORE
        .get_or_init(|| Arc::new(Semaphore::new(HTTP_MAX_CONCURRENT_MEDIA_UPLOADS)))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameKind {
    Control,
    Event,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EnqueueOutcome {
    Enqueued,
    Lagged,
    Full,
    Closed,
}

#[derive(Debug)]
pub struct WsOutboundFrame {
    pub message: Message,
    pub byte_len: usize,
    pub kind: FrameKind,
}

fn message_byte_len(msg: &Message) -> usize {
    match msg {
        Message::Text(s) => s.len(),
        Message::Binary(b) => b.len(),
        Message::Ping(b) | Message::Pong(b) => b.len(),
        Message::Close(_) | Message::Frame(_) => 0,
    }
}

pub fn query_requests_gzip(query: Option<&str>) -> bool {
    let Some(q) = query else {
        return false;
    };
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k.eq_ignore_ascii_case("compress") {
                if v.split(',').any(|part| part.trim().eq_ignore_ascii_case("gzip")) {
                    return true;
                }
            }
        }
    }
    false
}

pub fn encode_outbound_text_message(text: String, compress_gzip: bool) -> Message {
    if !compress_gzip || text.len() < WS_COMPRESS_THRESHOLD_BYTES {
        return Message::Text(text);
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    if encoder.write_all(text.as_bytes()).is_ok() {
        if let Ok(compressed) = encoder.finish() {
            if compressed.len() < text.len() {
                return Message::Binary(compressed);
            }
        }
    }
    Message::Text(text)
}

#[derive(Clone)]
pub struct OutboundQueue {
    tx: mpsc::Sender<WsOutboundFrame>,
    queued_bytes: Arc<AtomicUsize>,
    max_bytes: usize,
    compress_gzip: bool,
}

impl OutboundQueue {
    pub fn new(
        max_messages: usize,
        max_bytes: usize,
    ) -> (Self, mpsc::Receiver<WsOutboundFrame>) {
        Self::with_compression(max_messages, max_bytes, false)
    }

    pub fn with_compression(
        max_messages: usize,
        max_bytes: usize,
        compress_gzip: bool,
    ) -> (Self, mpsc::Receiver<WsOutboundFrame>) {
        let (tx, rx) = mpsc::channel(max_messages.max(1));
        (
            Self {
                tx,
                queued_bytes: Arc::new(AtomicUsize::new(0)),
                max_bytes,
                compress_gzip,
            },
            rx,
        )
    }

    pub fn with_defaults() -> (Self, mpsc::Receiver<WsOutboundFrame>) {
        Self::with_compression(WS_OUTBOUND_MAX_MESSAGES, WS_OUTBOUND_MAX_BYTES, false)
    }

    pub fn with_defaults_compressed(compress_gzip: bool) -> (Self, mpsc::Receiver<WsOutboundFrame>) {
        Self::with_compression(WS_OUTBOUND_MAX_MESSAGES, WS_OUTBOUND_MAX_BYTES, compress_gzip)
    }

    pub fn queued_bytes(&self) -> usize {
        self.queued_bytes.load(Ordering::Acquire)
    }

    pub fn queued_bytes_handle(&self) -> Arc<AtomicUsize> {
        Arc::clone(&self.queued_bytes)
    }

    pub fn try_enqueue_text(&self, text: String, kind: FrameKind) -> EnqueueOutcome {
        let msg = encode_outbound_text_message(text, self.compress_gzip);
        self.try_enqueue_message(msg, kind)
    }

    pub fn try_enqueue_message(&self, message: Message, kind: FrameKind) -> EnqueueOutcome {
        let byte_len = message_byte_len(&message);
        let limit = match kind {
            FrameKind::Event => self.max_bytes,
            FrameKind::Control => self.max_bytes.saturating_add(WS_OUTBOUND_BURST_WINDOW_BYTES),
        };
        // Reserve bytes atomically BEFORE try_send so the writer task can never
        // observe a frame and subtract byte_len before fetch_add runs (preventing underflow).
        let prev = self.queued_bytes.fetch_add(byte_len, Ordering::AcqRel);
        if prev.saturating_add(byte_len) > limit {
            self.queued_bytes.fetch_sub(byte_len, Ordering::AcqRel);
            return match kind {
                FrameKind::Event => EnqueueOutcome::Lagged,
                FrameKind::Control => EnqueueOutcome::Full,
            };
        }
        match self.tx.try_send(WsOutboundFrame {
            message,
            byte_len,
            kind,
        }) {
            Ok(()) => EnqueueOutcome::Enqueued,
            Err(TrySendError::Full(_)) => {
                self.queued_bytes.fetch_sub(byte_len, Ordering::AcqRel);
                match kind {
                    FrameKind::Event => EnqueueOutcome::Lagged,
                    FrameKind::Control => EnqueueOutcome::Full,
                }
            }
            Err(TrySendError::Closed(_)) => {
                self.queued_bytes.fetch_sub(byte_len, Ordering::AcqRel);
                EnqueueOutcome::Closed
            }
        }
    }
}

pub fn spawn_ws_writer<S, E>(
    mut ws_tx: S,
    mut rx: mpsc::Receiver<WsOutboundFrame>,
    queued_bytes: Arc<AtomicUsize>,
) -> JoinHandle<()>
where
    S: Sink<Message, Error = E> + Unpin + Send + 'static,
{
    tokio::spawn(async move {
        while let Some(frame) = rx.recv().await {
            queued_bytes.fetch_sub(frame.byte_len, Ordering::AcqRel);
            let send_res = tokio::time::timeout(WS_SILENCE_TIMEOUT, ws_tx.send(frame.message)).await;
            if send_res.is_err() || matches!(send_res, Ok(Err(_))) {
                break;
            }
        }
    })
}

fn build_resync_notice(events: &RemoteEventBus, skipped: u64) -> String {
    let (seq, ts) = events.next_seq_and_ts();
    json!({
        "type": "event",
        "event": "gateway.resync_required",
        "seq": seq,
        "ts": ts,
        "payload": { "skipped": skipped },
    })
    .to_string()
}

pub async fn run_server_ws_loop(
    ws_stream: WebSocketStream<TcpStream>,
    ctx: Arc<RpcContext>,
    events: Arc<RemoteEventBus>,
    subscribed_threads: Arc<Mutex<HashSet<String>>>,
    staged_manifest: Option<crate::remote::mobile_update::MobileUpdateManifest>,
    update_only: bool,
    kill_rx: watch::Receiver<bool>,
    shutdown_rx: watch::Receiver<bool>,
    max_in_flight_rpcs: usize,
) {
    run_server_ws_loop_with_options(
        ws_stream,
        ctx,
        events,
        subscribed_threads,
        staged_manifest,
        update_only,
        kill_rx,
        shutdown_rx,
        max_in_flight_rpcs,
        false,
    )
    .await;
}

pub async fn run_server_ws_loop_with_options(
    ws_stream: WebSocketStream<TcpStream>,
    ctx: Arc<RpcContext>,
    events: Arc<RemoteEventBus>,
    subscribed_threads: Arc<Mutex<HashSet<String>>>,
    staged_manifest: Option<crate::remote::mobile_update::MobileUpdateManifest>,
    update_only: bool,
    mut kill_rx: watch::Receiver<bool>,
    mut shutdown_rx: watch::Receiver<bool>,
    max_in_flight_rpcs: usize,
    compress_gzip: bool,
) {
    let rpc_sem = Arc::new(Semaphore::new(max_in_flight_rpcs));
    let (ws_tx, mut ws_rx) = ws_stream.split();
    let (outbound, out_rx) = OutboundQueue::with_defaults_compressed(compress_gzip);
    let writer_handle = spawn_ws_writer(ws_tx, out_rx, outbound.queued_bytes_handle());

    if let Some(manifest) = staged_manifest {
        let (seq, ts) = events.next_seq_and_ts();
        let push = crate::remote::events::RemotePushEvent {
            event: "mobile.update_available".to_string(),
            seq,
            ts,
            thread_id: None,
            payload: crate::remote::mobile_update::manifest_to_wire_json(&manifest),
        };
        if outbound.try_enqueue_text(push.to_wire_json(), FrameKind::Event) == EnqueueOutcome::Closed
        {
            return;
        }
    }

    let mut event_rx = events.subscribe_events();
    let mut keepalive = tokio::time::interval(WS_KEEPALIVE_INTERVAL);
    keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    keepalive.tick().await;
    let mut last_heard_at = Instant::now();
    let mut resync_notice_sent = false;

    loop {
        tokio::select! {
            msg = ws_rx.next() => match msg {
                Some(Ok(Message::Text(txt))) => {
                    last_heard_at = Instant::now();
                    let permit = match Arc::clone(&rpc_sem).try_acquire_owned() {
                        Ok(p) => p,
                        Err(_) => {
                            let req_id = serde_json::from_str::<Value>(&txt)
                                .ok()
                                .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
                                .unwrap_or_default();
                            let err = err_frame(
                                &req_id,
                                RpcError::new("rate_limited", "Too many concurrent RPC requests."),
                            );
                            if outbound.try_enqueue_text(err, FrameKind::Control) == EnqueueOutcome::Closed {
                                break;
                            }
                            continue;
                        }
                    };
                    let ctx_c = Arc::clone(&ctx);
                    let outbound_c = outbound.clone();
                    tokio::spawn(async move {
                        let _permit = permit;
                        if let Some(reply) = dispatch_frame_with_options(&ctx_c, &txt, update_only).await {
                            let _ = outbound_c.try_enqueue_text(reply, FrameKind::Control);
                        }
                    });
                }
                Some(Ok(Message::Binary(_))) | Some(Ok(Message::Pong(_))) => {
                    last_heard_at = Instant::now();
                }
                Some(Ok(Message::Ping(data))) => {
                    last_heard_at = Instant::now();
                    if outbound.try_enqueue_message(Message::Pong(data), FrameKind::Control) == EnqueueOutcome::Closed {
                        break;
                    }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
            ev = event_rx.recv() => match ev {
                Ok(push) => {
                    if update_only && push.event != "mobile.update_available" {
                        continue;
                    }
                    if let Some(ref tid) = push.thread_id {
                        if !subscribed_threads.lock().unwrap_or_else(|e| e.into_inner()).contains(tid) {
                            continue;
                        }
                    }
                    match outbound.try_enqueue_text(push.to_wire_json(), FrameKind::Event) {
                        EnqueueOutcome::Enqueued => {
                            resync_notice_sent = false;
                        }
                        EnqueueOutcome::Lagged => {
                            if !resync_notice_sent {
                                resync_notice_sent = true;
                                let notice = build_resync_notice(&events, 1);
                                if outbound.try_enqueue_text(notice, FrameKind::Control) == EnqueueOutcome::Closed {
                                    break;
                                }
                            }
                        }
                        EnqueueOutcome::Full => {}
                        EnqueueOutcome::Closed => break,
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    let notice = build_resync_notice(&events, skipped);
                    if outbound.try_enqueue_text(notice, FrameKind::Control) == EnqueueOutcome::Closed {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            },
            _ = kill_rx.changed() => {
                if *kill_rx.borrow() {
                    let _ = outbound.try_enqueue_message(
                        Message::Close(Some(CloseFrame {
                            code: CloseCode::Policy,
                            reason: "Device revoked".into(),
                        })),
                        FrameKind::Control,
                    );
                    break;
                }
            }
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    let _ = outbound.try_enqueue_message(
                        Message::Close(Some(CloseFrame {
                            code: CloseCode::Away,
                            reason: "Gateway shutting down".into(),
                        })),
                        FrameKind::Control,
                    );
                    break;
                }
            }
            _ = keepalive.tick() => {
                if last_heard_at.elapsed() >= WS_SILENCE_TIMEOUT {
                    break;
                }
                let ping = json!({
                    "type": "ping",
                    "ts": crate::remote::auth::now_unix_ms()
                })
                .to_string();
                if outbound.try_enqueue_text(ping, FrameKind::Control) == EnqueueOutcome::Closed {
                    break;
                }
            }
        }
    }

    drop(outbound);
    let _ = tokio::time::timeout(Duration::from_secs(2), writer_handle).await;
}

pub fn jittered_backoff_ms(attempt: usize, schedule_secs: &[u64], entropy_u64: u64) -> u64 {
    if schedule_secs.is_empty() {
        return 500;
    }
    let idx = attempt.min(schedule_secs.len() - 1);
    let base_ms = schedule_secs[idx].saturating_mul(1000);
    let unit = (entropy_u64 % 10_001) as i128;
    let signed_bps = (unit - 5_000) / 2;
    let delta = (base_ms as i128 * signed_bps) / 10_000;
    (base_ms as i128 + delta).max(500) as u64
}

pub fn should_reset_backoff(connected_at: Instant) -> bool {
    should_reset_backoff_at(connected_at, Instant::now())
}

pub fn should_reset_backoff_at(connected_at: Instant, now: Instant) -> bool {
    now.saturating_duration_since(connected_at) >= HEALTHY_UPTIME_RESET
}

#[derive(Debug, Clone)]
pub struct ClientLiveness {
    pub last_heard_at: Instant,
    pub pending_ping_sent_at: Option<Instant>,
}

impl ClientLiveness {
    pub fn new(now: Instant) -> Self {
        Self {
            last_heard_at: now,
            pending_ping_sent_at: None,
        }
    }

    pub fn record_heard(&mut self, now: Instant) {
        self.last_heard_at = now;
        self.pending_ping_sent_at = None;
    }

    pub fn record_ping_sent(&mut self, now: Instant) {
        if self.pending_ping_sent_at.is_none() {
            self.pending_ping_sent_at = Some(now);
        }
    }

    pub fn is_timed_out(&self, now: Instant) -> bool {
        now.saturating_duration_since(self.last_heard_at) >= WS_SILENCE_TIMEOUT
            || self
                .pending_ping_sent_at
                .is_some_and(|sent| now.saturating_duration_since(sent) >= WS_SILENCE_TIMEOUT)
    }
}

#[derive(Debug, Clone, Default)]
pub struct EventReplayCursor {
    pub last_seq: u64,
    pub replay_in_flight: bool,
}

impl EventReplayCursor {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn record_event_seq(&mut self, seq: u64) {
        if seq > self.last_seq {
            self.last_seq = seq;
        }
    }

    pub fn build_replay_request(&mut self, req_id: &str) -> String {
        self.replay_in_flight = true;
        json!({
            "type": "req",
            "id": req_id,
            "method": "events.replay",
            "params": { "afterSeq": self.last_seq }
        })
        .to_string()
    }

    pub fn mark_replay_finished(&mut self) {
        self.replay_in_flight = false;
    }

    pub fn needs_resync_from_event(event_name: &str) -> bool {
        event_name == "gateway.resync_required"
    }

    pub fn extract_replay_batch(
        &mut self,
        result: &Value,
    ) -> Vec<(String, Option<u64>, Option<u64>, Value)> {
        let mut out = Vec::new();
        if let Some(ev_arr) = result.get("events").and_then(Value::as_array) {
            for ev_val in ev_arr {
                let ev_name = ev_val.get("event").and_then(Value::as_str).unwrap_or("");
                let seq = ev_val.get("seq").and_then(Value::as_u64);
                if let Some(s) = seq {
                    self.record_event_seq(s);
                }
                out.push((
                    ev_name.to_string(),
                    seq,
                    ev_val.get("ts").and_then(Value::as_u64),
                    ev_val.get("payload").cloned().unwrap_or(Value::Null),
                ));
            }
        }
        if let Some(latest) = result.get("latestSeq").and_then(Value::as_u64) {
            self.record_event_seq(latest);
        }
        out
    }
}

fn find_bytes(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

pub async fn read_http_head_bounded(
    stream: &mut TcpStream,
    max_bytes: usize,
) -> Result<Option<(Vec<u8>, usize, usize)>, &'static str> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let read_fut = async {
        loop {
            let n = stream.read(&mut tmp).await.map_err(|_| false)?;
            if n == 0 {
                return Ok(None);
            }
            buf.extend_from_slice(&tmp[..n]);
            if let Some(pos) = find_bytes(&buf, b"\r\n\r\n") {
                return Ok(Some((buf, pos, 4)));
            }
            if let Some(pos) = find_bytes(&buf, b"\n\n") {
                return Ok(Some((buf, pos, 2)));
            }
            if buf.len() > max_bytes {
                return Err(true);
            }
        }
    };
    match tokio::time::timeout(HTTP_HEADER_READ_TIMEOUT, read_fut).await {
        Ok(Ok(res)) => Ok(res),
        Ok(Err(true)) => Err("Headers too large"),
        Ok(Err(false)) | Err(_) => Ok(None),
    }
}

pub async fn read_http_body_bounded(
    stream: &mut TcpStream,
    mut body: Vec<u8>,
    expected: usize,
    max_bytes: usize,
    timeout_dur: Duration,
) -> Result<Vec<u8>, i32> {
    if expected > max_bytes || body.len() > max_bytes {
        return Err(413);
    }
    let mut tmp = [0u8; 8192];
    let read_fut = async {
        while body.len() < expected {
            let n = stream.read(&mut tmp).await.map_err(|_| 400)?;
            if n == 0 {
                break;
            }
            body.extend_from_slice(&tmp[..n]);
            if body.len() > max_bytes {
                return Err(413);
            }
        }
        if expected > 0 && body.len() > expected {
            body.truncate(expected);
        }
        Ok(body)
    };
    match tokio::time::timeout(timeout_dur, read_fut).await {
        Ok(res) => res,
        Err(_) => Err(408),
    }
}
