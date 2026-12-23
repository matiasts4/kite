//! Zero-extra-dependency HTTP/1.1 loopback server and upstream forwarder.
//!
//! Never logs or persists credential header values (`Authorization`, `x-api-key`,
//! `x-goog-api-key`, `Cookie`). Streams `text/event-stream` responses immediately
//! while sniffing usage counters for the Grand Ledger.

use std::io::{BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use reqwest::Method;

use crate::swarm_kv::KvProvider;

use super::transform::{
    extract_cred_fingerprint, extract_usage_from_json, record_usage_sample, transform_request_body,
    SseUsageAccumulator, TransformRequestMeta,
};
use super::ProxySharedState;

const MAX_HEADER_LINE_BYTES: usize = 32 * 1024;
const MAX_HEADERS: usize = 128;
const MAX_TOTAL_HEADER_BYTES: usize = 128 * 1024;
const MAX_BODY_BYTES: usize = 64 * 1024 * 1024;
const MAX_ACTIVE_CONNECTIONS: usize = 128;

const ALLOWED_FORWARD_HEADERS: &[&str] = &[
    "authorization",
    "x-api-key",
    "x-goog-api-key",
    "anthropic-version",
    "anthropic-beta",
    "content-type",
    "accept",
];

struct IncomingRequest {
    method: String,
    target: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

enum RouteTarget {
    Health,
    Upstream {
        provider: KvProvider,
        base_url: String,
        stripped_path: String,
    },
    NotFound,
}

struct ConnPermit(Arc<AtomicUsize>);
impl Drop for ConnPermit {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Non-blocking accept loop spawning a bounded worker thread per client connection.
pub(crate) fn run_accept_loop(
    listener: TcpListener,
    running: Arc<AtomicBool>,
    state: Arc<ProxySharedState>,
) {
    let active_conns = Arc::new(AtomicUsize::new(0));
    while running.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((mut stream, _peer)) => {
                if !running.load(Ordering::Relaxed) {
                    break;
                }
                let prev = active_conns.fetch_add(1, Ordering::AcqRel);
                if prev >= MAX_ACTIVE_CONNECTIONS {
                    active_conns.fetch_sub(1, Ordering::AcqRel);
                    let _ = write_json_response(
                        &mut stream,
                        503,
                        "Service Unavailable",
                        r#"{"ok":false,"error":"proxy concurrency limit reached"}"#,
                    );
                    continue;
                }
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_secs(60)));
                let _ = stream.set_write_timeout(Some(Duration::from_secs(60)));
                let conn_state = Arc::clone(&state);
                let permit = ConnPermit(Arc::clone(&active_conns));
                let _ = std::thread::Builder::new()
                    .name("kite-ctx-wire-conn".to_string())
                    .spawn(move || {
                        let _permit = permit;
                        handle_connection(stream, conn_state);
                    });
            }
            Err(err) if err.kind() == ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(_) => {
                if !running.load(Ordering::Relaxed) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

fn handle_connection(mut stream: TcpStream, state: Arc<ProxySharedState>) {
    let mut reader = match stream.try_clone() {
        Ok(cloned) => BufReader::new(cloned),
        Err(_) => return,
    };

    let req = match read_http_request(&mut reader) {
        Ok(Some(req)) => req,
        Ok(None) => return,
        Err(msg) => {
            let body = serde_json::json!({ "ok": false, "error": msg }).to_string();
            let _ = write_json_response(&mut stream, 400, "Bad Request", &body);
            return;
        }
    };

    state.metrics.requests_total.fetch_add(1, Ordering::Relaxed);

    match resolve_route(&req.target, &state) {
        RouteTarget::Health => {
            let payload = serde_json::json!({
                "ok": true,
                "proxy": "kite-ctx-wire-proxy",
                "metrics": state.metrics.snapshot(),
            })
            .to_string();
            let _ = write_json_response(&mut stream, 200, "OK", &payload);
        }
        RouteTarget::NotFound => {
            let payload = serde_json::json!({
                "ok": false,
                "error": "unknown proxy route",
                "path": req.target.split('?').next().unwrap_or(&req.target),
            })
            .to_string();
            let _ = write_json_response(&mut stream, 404, "Not Found", &payload);
        }
        RouteTarget::Upstream {
            provider,
            base_url,
            stripped_path,
        } => {
            forward_to_upstream(&mut stream, req, provider, &base_url, &stripped_path, &state);
        }
    }
}

fn strip_route_prefix<'a>(path: &'a str, prefix: &str) -> Option<&'a str> {
    let rest = path.strip_prefix(prefix)?;
    if rest.is_empty() {
        Some("/")
    } else if rest.starts_with('/') && !rest.starts_with("//") {
        Some(rest)
    } else {
        None
    }
}

fn is_safe_upstream_path(path: &str) -> bool {
    path.starts_with('/') && !path.starts_with("//") && !path.contains('@') && !path.contains('\\')
}

fn resolve_route(target: &str, state: &ProxySharedState) -> RouteTarget {
    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };
    if !is_safe_upstream_path(path) {
        return RouteTarget::NotFound;
    }
    let with_query = |p: &str| match query {
        Some(q) => format!("{p}?{q}"),
        None => p.to_string(),
    };

    if path == "/health" {
        return RouteTarget::Health;
    }
    if let Some(stripped) = strip_route_prefix(path, "/anthropic") {
        return RouteTarget::Upstream {
            provider: KvProvider::Anthropic,
            base_url: state.config.anthropic_upstream.trim_end_matches('/').to_string(),
            stripped_path: with_query(stripped),
        };
    }
    if let Some(stripped) = strip_route_prefix(path, "/openai") {
        return RouteTarget::Upstream {
            provider: KvProvider::OpenAi,
            base_url: state.config.openai_upstream.trim_end_matches('/').to_string(),
            stripped_path: with_query(stripped),
        };
    }
    if let Some(stripped) = strip_route_prefix(path, "/gemini") {
        return RouteTarget::Upstream {
            provider: KvProvider::Gemini,
            base_url: state.config.gemini_upstream.trim_end_matches('/').to_string(),
            stripped_path: with_query(stripped),
        };
    }
    if path == "/v1/messages" || path.starts_with("/v1/messages/") {
        return RouteTarget::Upstream {
            provider: KvProvider::Anthropic,
            base_url: state.config.anthropic_upstream.trim_end_matches('/').to_string(),
            stripped_path: with_query(path),
        };
    }
    if path == "/v1/chat/completions" || path == "/v1/responses" {
        return RouteTarget::Upstream {
            provider: KvProvider::OpenAi,
            base_url: state.config.openai_upstream.trim_end_matches('/').to_string(),
            stripped_path: with_query(path),
        };
    }
    RouteTarget::NotFound
}

fn forward_to_upstream(
    client_stream: &mut TcpStream,
    req: IncomingRequest,
    provider: KvProvider,
    base_url: &str,
    stripped_path: &str,
    state: &ProxySharedState,
) {
    let cred_fp = extract_cred_fingerprint(&req.headers);
    let session_id_header = header_value(&req.headers, "x-kite-session-id").map(str::to_string);
    let swarm_id_header = header_value(&req.headers, "x-kite-swarm-id").map(str::to_string);

    let meta = TransformRequestMeta {
        provider,
        path: stripped_path.to_string(),
        session_id_header,
        swarm_id_header,
        cred_fp: cred_fp.clone(),
    };

    let outcome = transform_request_body(
        &req.body,
        &meta,
        &state.config,
        &state.engine,
        &state.transform_state,
    );

    if outcome.transformed {
        state.metrics.requests_transformed.fetch_add(1, Ordering::Relaxed);
    } else {
        state.metrics.requests_passthrough.fetch_add(1, Ordering::Relaxed);
    }
    if outcome.free_ride_compacted {
        state.metrics.free_ride_compactions.fetch_add(1, Ordering::Relaxed);
    }
    if outcome.images_rescaled > 0 {
        state
            .metrics
            .images_rescaled
            .fetch_add(outcome.images_rescaled, Ordering::Relaxed);
    }

    let method = match Method::from_bytes(req.method.as_bytes()) {
        Ok(m) => m,
        Err(_) => {
            state.metrics.upstream_errors.fetch_add(1, Ordering::Relaxed);
            let _ = write_json_response(
                client_stream,
                400,
                "Bad Request",
                r#"{"ok":false,"error":"invalid HTTP method"}"#,
            );
            return;
        }
    };

    let upstream_url = format!("{base_url}{stripped_path}");
    let mut headers = HeaderMap::new();
    for (k, v) in &req.headers {
        let lower = k.to_ascii_lowercase();
        if !ALLOWED_FORWARD_HEADERS.contains(&lower.as_str()) {
            continue;
        }
        if let (Ok(name), Ok(val)) = (
            HeaderName::from_bytes(lower.as_bytes()),
            HeaderValue::from_str(v),
        ) {
            headers.insert(name, val);
        }
    }

    let mut builder = state.client.request(method, &upstream_url).headers(headers);
    if !outcome.body.is_empty() {
        builder = builder.body(outcome.body.clone());
    }

    let mut response = match builder.send() {
        Ok(resp) => resp,
        Err(err) => {
            state.metrics.upstream_errors.fetch_add(1, Ordering::Relaxed);
            let payload = serde_json::json!({
                "ok": false,
                "error": format!("upstream request failed: {}", err.without_url()),
            })
            .to_string();
            let _ = write_json_response(client_stream, 502, "Bad Gateway", &payload);
            return;
        }
    };

    let status = response.status();
    let status_code = status.as_u16();
    let reason = status.canonical_reason().unwrap_or("OK");
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/json")
        .to_string();
    let is_sse = content_type
        .to_ascii_lowercase()
        .contains("text/event-stream");

    if is_sse {
        state.metrics.sse_streams.fetch_add(1, Ordering::Relaxed);
        let head = format!(
            "HTTP/1.1 {status_code} {reason}\r\nContent-Type: {content_type}\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
        );
        if client_stream.write_all(head.as_bytes()).is_err() {
            return;
        }
        let _ = client_stream.flush();

        let mut acc = SseUsageAccumulator::new(provider);
        let mut buf = [0u8; 8192];
        loop {
            match response.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => {
                    let chunk = &buf[..n];
                    acc.push_chunk(chunk);
                    if client_stream.write_all(chunk).is_err() {
                        break;
                    }
                    let _ = client_stream.flush();
                }
                Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                Err(_) => {
                    state.metrics.upstream_errors.fetch_add(1, Ordering::Relaxed);
                    break;
                }
            }
        }
        if let Some(usage) = acc.finish() {
            if record_usage_sample(&state.engine, provider, &outcome, cred_fp, &usage) {
                state.metrics.ledger_records.fetch_add(1, Ordering::Relaxed);
            }
        }
        return;
    }

    let mut body = Vec::new();
    let max_resp = (MAX_BODY_BYTES + 1) as u64;
    if response.take(max_resp).read_to_end(&mut body).is_err() || body.len() > MAX_BODY_BYTES {
        state.metrics.upstream_errors.fetch_add(1, Ordering::Relaxed);
        let _ = write_json_response(
            client_stream,
            502,
            "Bad Gateway",
            r#"{"ok":false,"error":"upstream response failed or exceeded size limit"}"#,
        );
        return;
    }

    if let Some(usage) = extract_usage_from_json(provider, &body) {
        if record_usage_sample(&state.engine, provider, &outcome, cred_fp, &usage) {
            state.metrics.ledger_records.fetch_add(1, Ordering::Relaxed);
        }
    }

    let head = format!(
        "HTTP/1.1 {status_code} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = client_stream.write_all(head.as_bytes());
    let _ = client_stream.write_all(&body);
    let _ = client_stream.flush();
}

fn read_http_request<R: BufRead>(reader: &mut R) -> Result<Option<IncomingRequest>, String> {
    let mut request_line = String::new();
    let n = read_bounded_line(reader, &mut request_line)?;
    if n == 0 {
        return Ok(None);
    }
    let trimmed = request_line.trim_end_matches(['\r', '\n']);
    if trimmed.is_empty() {
        return Ok(None);
    }
    let mut parts = trimmed.split_whitespace();
    let method = parts.next().ok_or("missing HTTP method")?.to_string();
    let target = parts.next().ok_or("missing request target")?.to_string();
    let _version = parts.next().ok_or("missing HTTP version")?;

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    let mut is_chunked = false;
    let mut total_header_bytes = 0usize;

    loop {
        let mut line = String::new();
        let read = read_bounded_line(reader, &mut line)?;
        if read == 0 {
            break;
        }
        total_header_bytes = total_header_bytes.saturating_add(read);
        if headers.len() >= MAX_HEADERS || total_header_bytes > MAX_TOTAL_HEADER_BYTES {
            return Err("request headers exceed maximum allowed limits".to_string());
        }
        let hline = line.trim_end_matches(['\r', '\n']);
        if hline.is_empty() {
            break;
        }
        if let Some((name, val)) = hline.split_once(':') {
            let k = name.trim().to_string();
            let v = val.trim().to_string();
            let lower = k.to_ascii_lowercase();
            if lower == "content-length" {
                content_length = v
                    .parse::<usize>()
                    .map_err(|_| "invalid Content-Length header")?;
                if content_length > MAX_BODY_BYTES {
                    return Err("request body exceeds maximum allowed size".to_string());
                }
            } else if lower == "transfer-encoding" && v.to_ascii_lowercase().contains("chunked") {
                is_chunked = true;
            }
            headers.push((k, v));
        }
    }

    let body = if is_chunked {
        read_chunked_body(reader)?
    } else if content_length > 0 {
        let mut buf = vec![0u8; content_length];
        reader
            .read_exact(&mut buf)
            .map_err(|_| "incomplete request body")?;
        buf
    } else {
        Vec::new()
    };

    Ok(Some(IncomingRequest {
        method,
        target,
        headers,
        body,
    }))
}

fn read_chunked_body<R: BufRead>(reader: &mut R) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    loop {
        let mut size_line = String::new();
        let n = read_bounded_line(reader, &mut size_line)?;
        if n == 0 {
            break;
        }
        let hex_part = size_line
            .trim_end_matches(['\r', '\n'])
            .split(';')
            .next()
            .unwrap_or("")
            .trim();
        let chunk_size =
            usize::from_str_radix(hex_part, 16).map_err(|_| "invalid chunk size")?;
        if chunk_size == 0 {
            let mut trailer = String::new();
            let _ = read_bounded_line(reader, &mut trailer);
            break;
        }
        if out.len().saturating_add(chunk_size) > MAX_BODY_BYTES {
            return Err("chunked body exceeds maximum allowed size".to_string());
        }
        let mut chunk = vec![0u8; chunk_size];
        reader
            .read_exact(&mut chunk)
            .map_err(|_| "incomplete chunked body")?;
        out.extend_from_slice(&chunk);
        let mut crlf = String::new();
        let _ = read_bounded_line(reader, &mut crlf);
    }
    Ok(out)
}

fn read_bounded_line<R: BufRead>(reader: &mut R, out: &mut String) -> Result<usize, String> {
    let mut buf = Vec::new();
    loop {
        let available = reader.fill_buf().map_err(|_| "socket read error")?;
        if available.is_empty() {
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            if buf.len() + pos + 1 > MAX_HEADER_LINE_BYTES {
                return Err("HTTP header line too large".to_string());
            }
            buf.extend_from_slice(&available[..=pos]);
            reader.consume(pos + 1);
            break;
        }
        if buf.len() + available.len() > MAX_HEADER_LINE_BYTES {
            return Err("HTTP header line too large".to_string());
        }
        let len = available.len();
        buf.extend_from_slice(available);
        reader.consume(len);
    }
    let len = buf.len();
    *out = String::from_utf8_lossy(&buf).into_owned();
    Ok(len)
}

fn header_value<'a>(headers: &'a [(String, String)], name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn write_json_response(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
    body: &str,
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(head.as_bytes())?;
    stream.write_all(body.as_bytes())?;
    stream.flush()
}
