//! Reusable JSONL-RPC over stdio helper for structured line-delimited transports.
//!
//! Provides bounded line framing (with recovery after oversized lines), serialized
//! single-line JSON writes, request-`id` response correlation across out-of-order
//! frames, stderr tail capture, and a bounded [`TransportEvent`] queue.

use std::collections::{HashMap, VecDeque};
use std::fmt;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::chat::runtime::bounded_notice;
use crate::chat::session::TransportEvent;
use crate::hidden_exec::{spawn_streaming_with_owned_env, HiddenChild};

use super::controls::{frame_schema, push_bounded, read_tail, tail_detail};

/// Default upper limit for a single incoming JSONL line (8 MiB).
pub const DEFAULT_MAX_LINE_BYTES: usize = 8 * 1024 * 1024;

/// Default timeout for synchronous correlated RPC commands.
pub const DEFAULT_RPC_TIMEOUT: Duration = Duration::from_secs(15);

/// Preview budget attached to oversized-line diagnostics.
pub const OVERSIZED_LINE_PREVIEW_CHARS: usize = 256;

/// Alias matching the architecture specification terminology.
pub type JsonlRpcTransport = JsonlRpcChild;

/// Configuration for [`spawn_jsonl_rpc`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonlRpcConfig {
    pub label: String,
    pub max_line_bytes: usize,
    pub default_timeout: Duration,
}

impl JsonlRpcConfig {
    pub fn new(label: impl Into<String>) -> Self {
        Self {
            label: label.into(),
            max_line_bytes: DEFAULT_MAX_LINE_BYTES,
            default_timeout: DEFAULT_RPC_TIMEOUT,
        }
    }

    pub fn with_max_line_bytes(mut self, max_line_bytes: usize) -> Self {
        self.max_line_bytes = max_line_bytes;
        self
    }

    pub fn with_default_timeout(mut self, default_timeout: Duration) -> Self {
        self.default_timeout = default_timeout;
        self
    }
}

/// Raw outcome of reading one newline-delimited frame with a byte guard.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BoundedLine {
    Eof,
    Line(String),
    Oversized {
        byte_len: usize,
        limit: usize,
        preview: String,
    },
}

/// Decoded line passed to a transport's line handler when not consumed by a
/// waiting correlated RPC request.
#[derive(Debug, Clone, PartialEq)]
pub enum IncomingLine {
    Json {
        raw: String,
        value: Value,
    },
    NonJson {
        raw: String,
    },
    Oversized {
        byte_len: usize,
        limit: usize,
        preview: String,
    },
}

/// Failure modes when awaiting a correlated RPC response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RpcWaitError {
    Timeout(Duration),
    Closed,
    NotRegistered,
    Poisoned,
}

impl fmt::Display for RpcWaitError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Timeout(duration) => {
                write!(formatter, "did not answer within {} ms", duration.as_millis())
            }
            Self::Closed => write!(formatter, "stream ended before answering"),
            Self::NotRegistered => write!(formatter, "request waiter was not registered"),
            Self::Poisoned => write!(formatter, "response correlator lock was poisoned"),
        }
    }
}

impl std::error::Error for RpcWaitError {}

/// Reads a single `\n`-delimited frame without letting an oversized payload grow
/// memory without bound. When `max_bytes` is exceeded, the remaining bytes up to
/// the next `\n` (or EOF) are drained so subsequent frames stay aligned.
pub fn read_bounded_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> io::Result<BoundedLine> {
    let mut buf = Vec::new();
    let mut total_bytes: usize = 0;
    let mut oversized = false;
    let mut saw_newline = false;

    loop {
        let available = match reader.fill_buf() {
            Ok(slice) => slice,
            Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
            Err(err) => return Err(err),
        };
        if available.is_empty() {
            break;
        }
        if let Some(nl_pos) = available.iter().position(|&byte| byte == b'\n') {
            let chunk = &available[..nl_pos];
            total_bytes = total_bytes.saturating_add(chunk.len());
            if !oversized {
                if buf.len().saturating_add(chunk.len()) > max_bytes {
                    let room = max_bytes.saturating_sub(buf.len());
                    buf.extend_from_slice(&chunk[..room]);
                    oversized = true;
                } else {
                    buf.extend_from_slice(chunk);
                }
            }
            reader.consume(nl_pos + 1);
            saw_newline = true;
            break;
        } else {
            let len = available.len();
            total_bytes = total_bytes.saturating_add(len);
            if !oversized {
                if buf.len().saturating_add(len) > max_bytes {
                    let room = max_bytes.saturating_sub(buf.len());
                    buf.extend_from_slice(&available[..room]);
                    oversized = true;
                } else {
                    buf.extend_from_slice(available);
                }
            }
            reader.consume(len);
        }
    }

    if !saw_newline && total_bytes == 0 {
        return Ok(BoundedLine::Eof);
    }
    if oversized {
        let preview: String = String::from_utf8_lossy(&buf)
            .chars()
            .take(OVERSIZED_LINE_PREVIEW_CHARS)
            .collect();
        return Ok(BoundedLine::Oversized {
            byte_len: total_bytes,
            limit: max_bytes,
            preview,
        });
    }
    if buf.last() == Some(&b'\r') {
        buf.pop();
    }
    Ok(BoundedLine::Line(
        String::from_utf8_lossy(&buf).into_owned(),
    ))
}

/// Serializes `value` as a compact single-line JSON frame and flushes it.
pub fn send_json_line<W: Write + ?Sized>(writer: &mut W, value: &Value) -> Result<(), String> {
    let encoded = serde_json::to_string(value)
        .map_err(|err| format!("could not serialize JSONL frame: {err}"))?;
    send_raw_line(writer, &encoded)
}

/// Writes one pre-serialized single-line frame followed by `\n` and flushes.
pub fn send_raw_line<W: Write + ?Sized>(writer: &mut W, line: &str) -> Result<(), String> {
    let clean = line.trim_end_matches(['\r', '\n']);
    if clean.contains(['\r', '\n']) {
        return Err("JSONL frame cannot contain embedded newlines".to_string());
    }
    writer
        .write_all(clean.as_bytes())
        .map_err(|err| format!("could not write JSONL line: {err}"))?;
    writer
        .write_all(b"\n")
        .map_err(|err| format!("could not write JSONL line terminator: {err}"))?;
    writer
        .flush()
        .map_err(|err| format!("could not flush JSONL stream: {err}"))
}

/// Extracts a scalar string/integer `"id"` into canonical string form.
pub(crate) fn value_id_as_string(id: &Value) -> Option<String> {
    if id.is_null() {
        return None;
    }
    if let Some(number) = id.as_u64() {
        return Some(number.to_string());
    }
    if let Some(number) = id.as_i64() {
        return Some(number.to_string());
    }
    let text = id.as_str()?.trim();
    if text.is_empty() {
        None
    } else {
        Some(text.to_string())
    }
}

/// Extracts the correlation `id` ONLY when `value` represents a response frame
/// (either Pi-style `{"type":"response","id":...}` or JSON-RPC result/error
/// without `method`). Server-initiated requests that also carry an `"id"` (like
/// `extension_ui_request` or `session/request_permission`) return `None` so
/// they flow to the line handler instead of being treated as RPC replies.
pub fn extract_response_id(value: &Value) -> Option<String> {
    let is_typed_response = value.get("type").and_then(Value::as_str) == Some("response");
    let is_jsonrpc_response = value.get("type").is_none()
        && value.get("method").is_none()
        && (value.get("result").is_some() || value.get("error").is_some());
    if !is_typed_response && !is_jsonrpc_response {
        return None;
    }
    value_id_as_string(value.get("id")?)
}

/// Formats a bounded diagnostic notice for unhandled or malformed incoming lines.
pub fn default_line_notice(label: &str, line: &IncomingLine) -> TransportEvent {
    let detail = match line {
        IncomingLine::Json { value, .. } => {
            format!(
                "{label} sent an unknown frame (schema={})",
                frame_schema(value)
            )
        }
        IncomingLine::NonJson { raw } => {
            format!("{label} wrote a non-JSON line (schema=non-json): {raw}")
        }
        IncomingLine::Oversized {
            byte_len,
            limit,
            preview,
        } => {
            format!(
                "{label} dropped an oversized frame ({byte_len} bytes > {limit} byte limit): {preview}"
            )
        }
    };
    TransportEvent::Notice(bounded_notice(&detail))
}

#[derive(Default)]
struct CorrelatorState {
    waiters: HashMap<String, Option<Value>>,
    closed: bool,
}

/// Thread-safe correlation map pairing outgoing request ids with incoming responses.
#[derive(Default)]
pub struct ResponseCorrelator {
    state: Mutex<CorrelatorState>,
    ready: Condvar,
}

impl fmt::Debug for ResponseCorrelator {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let count = self
            .state
            .lock()
            .map(|guard| guard.waiters.len())
            .unwrap_or(0);
        formatter
            .debug_struct("ResponseCorrelator")
            .field("pending_waiters", &count)
            .finish()
    }
}

impl ResponseCorrelator {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers a waiter slot before sending the request frame so a fast
    /// immediate reply can never race ahead of `wait`.
    pub fn register(&self, id: &str) -> Result<(), RpcWaitError> {
        let mut guard = self.state.lock().map_err(|_| RpcWaitError::Poisoned)?;
        if guard.closed {
            return Err(RpcWaitError::Closed);
        }
        guard.waiters.insert(id.to_string(), None);
        Ok(())
    }

    /// Delivers an incoming response to a waiting caller if `id` is registered.
    /// Returns `true` when consumed, or `false` if no waiter exists (for
    /// example, unsolicited, idless, or late responses).
    pub fn deliver(&self, id: &str, response: Value) -> bool {
        let Ok(mut guard) = self.state.lock() else {
            return false;
        };
        if let Some(slot) = guard.waiters.get_mut(id) {
            *slot = Some(response);
            self.ready.notify_all();
            true
        } else {
            false
        }
    }

    /// Waits up to `timeout` for the response matching `id`, removing the
    /// waiter slot on every return path so timed-out requests never leak.
    pub fn wait(&self, id: &str, timeout: Duration) -> Result<Value, RpcWaitError> {
        let deadline = Instant::now() + timeout;
        let mut guard = self.state.lock().map_err(|_| RpcWaitError::Poisoned)?;
        loop {
            match guard.waiters.get(id) {
                None => return Err(RpcWaitError::NotRegistered),
                Some(Some(_)) => {
                    return Ok(guard
                        .waiters
                        .remove(id)
                        .flatten()
                        .expect("matched response present"));
                }
                Some(None) => {}
            }
            if guard.closed {
                guard.waiters.remove(id);
                return Err(RpcWaitError::Closed);
            }
            let now = Instant::now();
            if now >= deadline {
                guard.waiters.remove(id);
                return Err(RpcWaitError::Timeout(timeout));
            }
            let (next, _) = self
                .ready
                .wait_timeout(guard, deadline - now)
                .map_err(|_| RpcWaitError::Poisoned)?;
            guard = next;
        }
    }

    /// Removes a previously registered waiter if writing the request failed.
    pub fn cancel(&self, id: &str) {
        if let Ok(mut guard) = self.state.lock() {
            guard.waiters.remove(id);
        }
    }

    /// Marks the stream closed and wakes every pending waiter immediately.
    pub fn mark_closed(&self) {
        if let Ok(mut guard) = self.state.lock() {
            guard.closed = true;
        }
        self.ready.notify_all();
    }

    #[cfg(test)]
    pub(crate) fn pending_count(&self) -> usize {
        self.state.lock().map(|g| g.waiters.len()).unwrap_or(0)
    }
}

/// Live child process communicating via newline-delimited JSON on stdin/stdout.
pub struct JsonlRpcChild {
    label: String,
    default_timeout: Duration,
    child: Option<HiddenChild>,
    stdin: Arc<Mutex<Option<Box<dyn Write + Send>>>>,
    reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    stderr_tail: Arc<Mutex<String>>,
    correlator: Arc<ResponseCorrelator>,
    eof: Arc<AtomicBool>,
    stopping: bool,
    next_id: AtomicU64,
}

impl fmt::Debug for JsonlRpcChild {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("JsonlRpcChild")
            .field("label", &self.label)
            .field("eof", &self.eof.load(Ordering::SeqCst))
            .field("stopping", &self.stopping)
            .field("has_child", &self.child.is_some())
            .field("correlator", &self.correlator)
            .finish()
    }
}

/// Spawns `program` with `args` under Kite's hidden-console runner and starts
/// stdout JSONL-RPC framing plus stderr tail capture.
pub fn spawn_jsonl_rpc<F>(
    program: &Path,
    args: &[String],
    cwd: Option<&Path>,
    extra_env: &[(String, String)],
    config: JsonlRpcConfig,
    on_line: F,
) -> Result<JsonlRpcChild, String>
where
    F: FnMut(IncomingLine) -> Vec<TransportEvent> + Send + 'static,
{
    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let mut child = spawn_streaming_with_owned_env(program, &arg_refs, cwd, extra_env).map_err(
        |err| {
            format!(
                "could not start {} session with {}: {err}",
                config.label,
                program.display()
            )
        },
    )?;

    let Some(stdout) = child.stdout.take() else {
        let _ = child.kill();
        return Err(format!(
            "{} session started without a readable stdout",
            config.label
        ));
    };
    let Some(stdin) = child.stdin.take() else {
        let _ = child.kill();
        return Err(format!(
            "{} session started without a writable stdin",
            config.label
        ));
    };
    let stderr = child.stderr.take();

    Ok(build_jsonl_rpc_child(
        Some(child),
        stdin,
        stdout,
        stderr,
        config,
        on_line,
    ))
}

#[cfg(test)]
pub(crate) fn spawn_jsonl_rpc_from_pipes<F>(
    stdin: Box<dyn Write + Send>,
    stdout: Box<dyn Read + Send>,
    stderr: Option<Box<dyn Read + Send>>,
    config: JsonlRpcConfig,
    on_line: F,
) -> JsonlRpcChild
where
    F: FnMut(IncomingLine) -> Vec<TransportEvent> + Send + 'static,
{
    build_jsonl_rpc_child(None, stdin, stdout, stderr, config, on_line)
}

fn build_jsonl_rpc_child<F>(
    child: Option<HiddenChild>,
    stdin: Box<dyn Write + Send>,
    stdout: Box<dyn Read + Send>,
    stderr: Option<Box<dyn Read + Send>>,
    config: JsonlRpcConfig,
    on_line: F,
) -> JsonlRpcChild
where
    F: FnMut(IncomingLine) -> Vec<TransportEvent> + Send + 'static,
{
    let events = Arc::new(Mutex::new(VecDeque::new()));
    let stderr_tail = Arc::new(Mutex::new(String::new()));
    let correlator = Arc::new(ResponseCorrelator::new());
    let eof = Arc::new(AtomicBool::new(false));
    let stdin_arc = Arc::new(Mutex::new(Some(stdin)));

    let stderr_reader = stderr.map(|mut pipe| {
        let tail = Arc::clone(&stderr_tail);
        std::thread::spawn(move || read_tail(&mut pipe, tail))
    });

    let max_line_bytes = config.max_line_bytes;
    let events_for_reader = Arc::clone(&events);
    let correlator_for_reader = Arc::clone(&correlator);
    let eof_for_reader = Arc::clone(&eof);
    let reader = std::thread::spawn(move || {
        read_jsonl_stream(
            stdout,
            max_line_bytes,
            events_for_reader,
            correlator_for_reader,
            eof_for_reader,
            on_line,
        );
    });

    JsonlRpcChild {
        label: config.label,
        default_timeout: config.default_timeout,
        child,
        stdin: stdin_arc,
        reader: Some(reader),
        stderr_reader,
        events,
        stderr_tail,
        correlator,
        eof,
        stopping: false,
        next_id: AtomicU64::new(1),
    }
}

fn read_jsonl_stream<F>(
    stdout: Box<dyn Read + Send>,
    max_line_bytes: usize,
    events: Arc<Mutex<VecDeque<TransportEvent>>>,
    correlator: Arc<ResponseCorrelator>,
    eof: Arc<AtomicBool>,
    mut on_line: F,
) where
    F: FnMut(IncomingLine) -> Vec<TransportEvent>,
{
    let mut reader = BufReader::new(stdout);
    loop {
        let incoming = match read_bounded_line(&mut reader, max_line_bytes) {
            Ok(BoundedLine::Eof) => break,
            Ok(BoundedLine::Line(raw)) => {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    continue;
                }
                match serde_json::from_str::<Value>(trimmed) {
                    Ok(value) => {
                        if let Some(id) = extract_response_id(&value) {
                            if correlator.deliver(&id, value.clone()) {
                                continue;
                            }
                        }
                        IncomingLine::Json {
                            raw: trimmed.to_string(),
                            value,
                        }
                    }
                    Err(_) => IncomingLine::NonJson {
                        raw: trimmed.to_string(),
                    },
                }
            }
            Ok(BoundedLine::Oversized {
                byte_len,
                limit,
                preview,
            }) => IncomingLine::Oversized {
                byte_len,
                limit,
                preview,
            },
            Err(_) => break,
        };

        let produced = on_line(incoming);
        if !produced.is_empty() {
            if let Ok(mut queue) = events.lock() {
                for event in produced {
                    push_bounded(&mut queue, event);
                }
            }
        }
    }
    eof.store(true, Ordering::SeqCst);
    correlator.mark_closed();
}

impl JsonlRpcChild {
    /// Generates a monotonic request correlation identifier (`"req-1"`, `"req-2"`, ...).
    pub fn next_request_id(&self) -> String {
        let seq = self.next_id.fetch_add(1, Ordering::SeqCst);
        format!("req-{seq}")
    }

    /// Exposes the shared stdin slot so callers (or controlled background callbacks)
    /// can hold a `Weak` handle without extending pipe lifetime past `stop()`.
    pub(crate) fn stdin_handle(&self) -> Arc<Mutex<Option<Box<dyn Write + Send>>>> {
        Arc::clone(&self.stdin)
    }

    /// Sends one JSON value as a single newline-terminated frame.
    pub fn send_json(&self, value: &Value) -> Result<(), String> {
        if self.eof.load(Ordering::SeqCst) {
            return Err(format!(
                "{} session ended before the message was written{}",
                self.label,
                self.stderr_detail()
            ));
        }
        let mut guard = self
            .stdin
            .lock()
            .map_err(|_| format!("{} session input lock was poisoned", self.label))?;
        let Some(writer) = guard.as_mut() else {
            return Err(format!("{} session has no open input", self.label));
        };
        send_json_line(writer.as_mut(), value)
            .map_err(|err| format!("{} write failed: {err}", self.label))
    }

    /// Sends one raw single-line string frame.
    pub fn send_raw(&self, frame: &str) -> Result<(), String> {
        if self.eof.load(Ordering::SeqCst) {
            return Err(format!(
                "{} session ended before the frame was written{}",
                self.label,
                self.stderr_detail()
            ));
        }
        let mut guard = self
            .stdin
            .lock()
            .map_err(|_| format!("{} session input lock was poisoned", self.label))?;
        let Some(writer) = guard.as_mut() else {
            return Err(format!("{} session has no open input", self.label));
        };
        send_raw_line(writer.as_mut(), frame)
            .map_err(|err| format!("{} write failed: {err}", self.label))
    }

    /// Sends a JSON object request, ensuring an `"id"` is attached, and waits
    /// up to `timeout` for its correlated response.
    pub fn request(&self, mut payload: Value, timeout: Duration) -> Result<Value, String> {
        let id = match payload.get("id").and_then(value_id_as_string) {
            Some(existing) => existing,
            None => {
                let Some(obj) = payload.as_object_mut() else {
                    return Err(format!(
                        "{} RPC request payload must be a JSON object",
                        self.label
                    ));
                };
                let generated = self.next_request_id();
                obj.insert("id".to_string(), Value::String(generated.clone()));
                generated
            }
        };

        self.correlator
            .register(&id)
            .map_err(|err| format!("{} request `{id}` failed: {err}{}", self.label, self.stderr_detail()))?;

        if let Err(err) = self.send_json(&payload) {
            self.correlator.cancel(&id);
            return Err(err);
        }

        self.correlator.wait(&id, timeout).map_err(|err| {
            format!(
                "{} request `{id}` {err}{}",
                self.label,
                self.stderr_detail()
            )
        })
    }

    /// Sends a correlated RPC request using `config.default_timeout`.
    pub fn request_default(&self, payload: Value) -> Result<Value, String> {
        self.request(payload, self.default_timeout)
    }

    /// Appends an event into the bounded transport queue.
    pub fn push_event(&self, event: TransportEvent) {
        if let Ok(mut queue) = self.events.lock() {
            push_bounded(&mut queue, event);
        }
    }

    /// Drains pending transport events and emits `TransportEvent::Exit` once
    /// the reader observes EOF and the child has exited unexpectedly.
    pub fn drain_events(&mut self) -> Vec<TransportEvent> {
        let mut drained: Vec<TransportEvent> = self
            .events
            .lock()
            .map(|mut queue| queue.drain(..).collect())
            .unwrap_or_default();

        let reader_finished = self.reader.as_ref().is_some_and(JoinHandle::is_finished);
        if reader_finished && !self.stopping && self.eof.load(Ordering::SeqCst) {
            if let Some(mut child) = self.child.take() {
                let code = child.wait().ok();
                let detail = self.stderr_detail();
                let error = match code {
                    Some(0) => None,
                    Some(other) => Some(format!("{} exited with code {other}{detail}", self.label)),
                    None => (!detail.is_empty()).then(|| format!("{}{detail}", self.label)),
                };
                drained.push(TransportEvent::Exit { code, error });
            }
            if let Some(reader) = self.reader.take() {
                let _ = reader.join();
            }
            if let Some(stderr_reader) = self.stderr_reader.take() {
                let _ = stderr_reader.join();
            }
            if let Ok(mut stdin_guard) = self.stdin.lock() {
                *stdin_guard = None;
            }
        }
        drained
    }

    pub fn stderr_tail(&self) -> String {
        self.stderr_tail
            .lock()
            .map(|tail| tail.clone())
            .unwrap_or_default()
    }

    pub fn stderr_detail(&self) -> String {
        tail_detail(&self.stderr_tail())
    }

    pub fn is_eof(&self) -> bool {
        self.eof.load(Ordering::SeqCst)
    }

    pub fn is_alive(&self) -> bool {
        if self.stopping || self.eof.load(Ordering::SeqCst) {
            return false;
        }
        let has_stdin = self
            .stdin
            .lock()
            .map(|guard| guard.is_some())
            .unwrap_or(false);
        let reader_alive = self
            .reader
            .as_ref()
            .is_some_and(|handle| !handle.is_finished());
        has_stdin && reader_alive
    }

    pub fn stop(&mut self) {
        self.stopping = true;
        if let Ok(mut stdin_guard) = self.stdin.lock() {
            *stdin_guard = None;
        }
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
        }
        self.correlator.mark_closed();
    }

    pub fn stop_and_join(&mut self) {
        self.stop();
        if let Some(reader) = self.reader.take() {
            let _ = reader.join();
        }
        if let Some(stderr_reader) = self.stderr_reader.take() {
            let _ = stderr_reader.join();
        }
    }

    #[cfg(test)]
    pub(crate) fn pending_waiters(&self) -> usize {
        self.correlator.pending_count()
    }
}

impl Drop for JsonlRpcChild {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
pub(crate) mod test_pipes {
    use std::collections::VecDeque;
    use std::io::{self, Read, Write};
    use std::sync::mpsc;

    pub(crate) struct PipeChannel {
        tx: Option<mpsc::Sender<Vec<u8>>>,
    }

    impl Write for PipeChannel {
        fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
            let Some(ref tx) = self.tx else {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "closed"));
            };
            tx.send(buf.to_vec())
                .map_err(|_| io::Error::new(io::ErrorKind::BrokenPipe, "receiver dropped"))?;
            Ok(buf.len())
        }

        fn flush(&mut self) -> io::Result<()> {
            Ok(())
        }
    }

    pub(crate) struct PipeReader {
        rx: mpsc::Receiver<Vec<u8>>,
        buf: VecDeque<u8>,
    }

    impl Read for PipeReader {
        fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
            if out.is_empty() {
                return Ok(0);
            }
            while self.buf.is_empty() {
                match self.rx.recv() {
                    Ok(chunk) if chunk.is_empty() => continue,
                    Ok(chunk) => self.buf.extend(chunk),
                    Err(_) => return Ok(0),
                }
            }
            let count = out.len().min(self.buf.len());
            for slot in out.iter_mut().take(count) {
                *slot = self.buf.pop_front().expect("bounded byte");
            }
            Ok(count)
        }
    }

    pub(crate) fn pipe_pair() -> (PipeChannel, PipeReader) {
        let (tx, rx) = mpsc::channel();
        (
            PipeChannel { tx: Some(tx) },
            PipeReader {
                rx,
                buf: VecDeque::new(),
            },
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::io::Cursor;

    use serde_json::json;

    use super::super::controls::MAX_PENDING_EVENTS;
    use super::test_pipes::pipe_pair;

    #[test]
    fn bounded_line_reads_normal_crlf_and_eof_without_newline() {
        let payload = b"{\"a\":1}\r\n\n{\"b\":2}";
        let mut cursor = Cursor::new(&payload[..]);

        assert_eq!(
            read_bounded_line(&mut cursor, 1024).unwrap(),
            BoundedLine::Line("{\"a\":1}".to_string())
        );
        assert_eq!(
            read_bounded_line(&mut cursor, 1024).unwrap(),
            BoundedLine::Line(String::new())
        );
        assert_eq!(
            read_bounded_line(&mut cursor, 1024).unwrap(),
            BoundedLine::Line("{\"b\":2}".to_string())
        );
        assert_eq!(read_bounded_line(&mut cursor, 1024).unwrap(), BoundedLine::Eof);
    }

    #[test]
    fn bounded_line_handles_oversized_line_and_recovers_next_frame() {
        let big = "x".repeat(48);
        let stream = format!("{{\"ok\":1}}\n{big}\n{{\"ok\":2}}\n");
        let mut cursor = Cursor::new(stream.into_bytes());

        assert_eq!(
            read_bounded_line(&mut cursor, 16).unwrap(),
            BoundedLine::Line("{\"ok\":1}".to_string())
        );
        match read_bounded_line(&mut cursor, 16).unwrap() {
            BoundedLine::Oversized {
                byte_len,
                limit,
                preview,
            } => {
                assert_eq!(byte_len, 48);
                assert_eq!(limit, 16);
                assert_eq!(preview, "x".repeat(16));
            }
            other => panic!("expected Oversized, got {other:?}"),
        }
        assert_eq!(
            read_bounded_line(&mut cursor, 16).unwrap(),
            BoundedLine::Line("{\"ok\":2}".to_string())
        );
        assert_eq!(read_bounded_line(&mut cursor, 16).unwrap(), BoundedLine::Eof);
    }

    #[test]
    fn send_json_line_escapes_newlines_and_send_raw_rejects_multiline() {
        let mut out = Vec::new();
        send_json_line(&mut out, &json!({ "type": "prompt", "message": "a\nb" })).unwrap();
        let written = String::from_utf8(out).unwrap();
        assert_eq!(written.lines().count(), 1);
        assert!(written.ends_with('\n'));
        let reparsed: Value = serde_json::from_str(written.trim()).unwrap();
        assert_eq!(reparsed["message"], "a\nb");

        let mut raw_out = Vec::new();
        let err = send_raw_line(&mut raw_out, "{\"a\":1}\n{\"b\":2}").unwrap_err();
        assert!(err.contains("embedded newlines"));
    }

    #[test]
    fn extract_response_id_matches_responses_and_skips_server_requests() {
        assert_eq!(
            extract_response_id(&json!({
                "type": "response",
                "id": "req-7",
                "command": "get_state",
                "success": true
            })),
            Some("req-7".to_string())
        );
        assert_eq!(
            extract_response_id(&json!({
                "jsonrpc": "2.0",
                "id": 42,
                "result": { "ok": true }
            })),
            Some("42".to_string())
        );
        assert_eq!(
            extract_response_id(&json!({
                "type": "response",
                "command": "prompt",
                "success": true
            })),
            None
        );
        assert_eq!(
            extract_response_id(&json!({
                "type": "extension_ui_request",
                "id": "ui-1",
                "method": "confirm"
            })),
            None
        );
        assert_eq!(
            extract_response_id(&json!({
                "jsonrpc": "2.0",
                "id": 9,
                "method": "session/request_permission",
                "params": {}
            })),
            None
        );
    }

    #[test]
    fn correlates_out_of_order_request_ids_and_forwards_unmatched_lines() {
        let (client_stdin, mut server_rx) = pipe_pair();
        let (mut server_stdout, client_stdout) = pipe_pair();

        let server_thread = std::thread::spawn(move || {
            let mut reader = BufReader::new(&mut server_rx);
            let mut line1 = String::new();
            let mut line2 = String::new();
            reader.read_line(&mut line1).unwrap();
            reader.read_line(&mut line2).unwrap();
            let req1: Value = serde_json::from_str(line1.trim()).unwrap();
            let req2: Value = serde_json::from_str(line2.trim()).unwrap();

            // Interleave an unsolicited event + oversized frame + out-of-order replies.
            send_json_line(
                &mut server_stdout,
                &json!({ "type": "agent_start" }),
            )
            .unwrap();
            send_json_line(
                &mut server_stdout,
                &json!({
                    "type": "response",
                    "id": req2["id"],
                    "command": req2["type"],
                    "success": true,
                    "data": { "order": 2 }
                }),
            )
            .unwrap();
            send_raw_line(&mut server_stdout, &format!("{{\"blob\":\"{}\"}}", "z".repeat(400))).unwrap();
            send_json_line(
                &mut server_stdout,
                &json!({
                    "type": "response",
                    "id": req1["id"],
                    "command": req1["type"],
                    "success": true,
                    "data": { "order": 1 }
                }),
            )
            .unwrap();
        });

        let config = JsonlRpcConfig::new("test-rpc")
            .with_max_line_bytes(128)
            .with_default_timeout(Duration::from_secs(2));
        let mut rpc = spawn_jsonl_rpc_from_pipes(
            Box::new(client_stdin),
            Box::new(client_stdout),
            None,
            config,
            |line| match line {
                IncomingLine::Json { value, .. }
                    if value.get("type").and_then(Value::as_str) == Some("agent_start") =>
                {
                    vec![TransportEvent::Notice("started".to_string())]
                }
                other => vec![default_line_notice("test-rpc", &other)],
            },
        );

        let id1 = "req-first".to_string();
        let id2 = "req-second".to_string();
        rpc.correlator.register(&id1).unwrap();
        rpc.correlator.register(&id2).unwrap();
        rpc.send_json(&json!({ "id": id1, "type": "get_state" })).unwrap();
        rpc.send_json(&json!({ "id": id2, "type": "get_commands" })).unwrap();

        let resp2 = rpc.correlator.wait(&id2, Duration::from_secs(2)).unwrap();
        let resp1 = rpc.correlator.wait(&id1, Duration::from_secs(2)).unwrap();
        assert_eq!(resp2["data"]["order"], 2);
        assert_eq!(resp1["data"]["order"], 1);
        assert_eq!(rpc.pending_waiters(), 0);

        server_thread.join().unwrap();
        rpc.stop_and_join();

        let events = rpc.drain_events();
        assert!(events.iter().any(|e| matches!(e, TransportEvent::Notice(m) if m == "started")));
        assert!(events
            .iter()
            .any(|e| matches!(e, TransportEvent::Notice(m) if m.contains("oversized frame"))));
    }

    #[test]
    fn request_timeout_cleans_up_waiter_and_eof_wakes_waiter_with_stderr_tail() {
        let (client_stdin, _server_rx) = pipe_pair();
        let (_server_stdout, client_stdout) = pipe_pair();
        let (mut server_stderr, client_stderr) = pipe_pair();

        server_stderr.write_all(b"fatal: auth missing\n").unwrap();
        server_stderr.flush().unwrap();

        let config = JsonlRpcConfig::new("pi-test").with_default_timeout(Duration::from_millis(40));
        let mut rpc = spawn_jsonl_rpc_from_pipes(
            Box::new(client_stdin),
            Box::new(client_stdout),
            Some(Box::new(client_stderr)),
            config,
            |line| vec![default_line_notice("pi-test", &line)],
        );

        let err = rpc
            .request(json!({ "type": "get_state" }), Duration::from_millis(35))
            .unwrap_err();
        assert!(err.contains("did not answer within"));
        assert_eq!(rpc.pending_waiters(), 0);

        drop(_server_stdout);
        drop(server_stderr);
        let eof_err = rpc
            .request(json!({ "type": "get_state" }), Duration::from_secs(1))
            .unwrap_err();
        assert!(
            eof_err.contains("stream ended") || eof_err.contains("ended before"),
            "unexpected EOF error: {eof_err}"
        );
        assert!(
            eof_err.contains("fatal: auth missing"),
            "expected stderr tail in error, got: {eof_err}"
        );
        rpc.stop_and_join();
    }

    #[test]
    fn event_queue_stays_bounded_and_preserves_terminal_events() {
        let mut queue = VecDeque::new();
        push_bounded(&mut queue, TransportEvent::TurnEnded);
        for i in 0..MAX_PENDING_EVENTS + 10 {
            push_bounded(&mut queue, TransportEvent::Text(format!("c{i}")));
        }
        assert_eq!(queue.len(), MAX_PENDING_EVENTS);
        assert!(queue
            .iter()
            .any(|ev| matches!(ev, TransportEvent::TurnEnded)));
    }
}
