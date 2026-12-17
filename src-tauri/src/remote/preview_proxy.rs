use crate::browser_discovery::{
    discover_local_servers, extract_local_urls_from_text, sniff_framework_and_title,
    DiscoveredServer, COMMON_DEV_PORTS,
};
use crate::remote::auth::{constant_time_eq, now_unix_ms, percent_decode, sha256_hex, AuthStore};
use crate::remote::rpc::{blocking, req_str, RpcContext, RpcError};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::{Read as _, Write as _};
use std::net::{SocketAddr, TcpStream as StdTcpStream};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::net::TcpStream;
use uuid::Uuid;

pub const PREVIEW_COOKIE_NAME: &str = "kite_preview_session";
pub const PREVIEW_BOOTSTRAP_PATH: &str = "/__kite_preview__/open";
pub const PREVIEW_SESSION_TTL_MS: i64 = 30 * 60 * 1000;
pub const MAX_PREVIEW_SESSIONS: usize = 8;
pub const MAX_PROXY_BODY_BYTES: usize = 16 * 1024 * 1024;

const DISCOVERED_PORT_TTL_MS: i64 = 5 * 60 * 1000;
const MAX_EXTRA_PORTS: usize = 32;
const MIN_UNPRIVILEGED_PORT: u16 = 1024;
const HTTP_PROBE_TIMEOUT_MS: u64 = 250;
const MAX_HTTP_PROBE_BYTES: usize = 8192;
const UPSTREAM_CONNECT_TIMEOUT_SECS: u64 = 5;
const UPSTREAM_REQUEST_TIMEOUT_SECS: u64 = 30;

const RESERVED_CONTROL_PREFIXES: &[&str] = &[
    "/__kite_preview__",
    "/ws",
    "/api/v1/health",
    "/api/v1/session",
    "/api/v1/pair",
    "/api/v1/mobile",
    "/api/v1/workspace",
    "/api/v1/threads",
    "/api/v1/campaigns",
    "/api/v1/marketplace",
    "/api/v1/push", "/api/v1/notify", "/api/v1/approvals",
];

#[derive(Debug, Clone)]
pub struct PreviewSession {
    pub session_id: String,
    pub token_hash: String,
    pub device_id: String,
    pub port: u16,
    pub framework_hint: Option<String>,
    pub title_hint: Option<String>,
    pub created_at_unix_ms: i64,
    pub expires_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartedPreviewSession {
    pub session_id: String,
    pub token: String,
    pub port: u16,
    pub framework_hint: Option<String>,
    pub title_hint: Option<String>,
    pub bootstrap_path: String,
    pub cookie_name: String,
    pub expires_at_unix_ms: i64,
}

pub struct PreviewSessionStore {
    gateway_port: AtomicU16,
    sessions: Mutex<Vec<PreviewSession>>,
    discovered_ports: Mutex<HashMap<u16, i64>>,
}

impl Default for PreviewSessionStore {
    fn default() -> Self {
        Self::new()
    }
}

impl PreviewSessionStore {
    pub fn new() -> Self {
        Self {
            gateway_port: AtomicU16::new(0),
            sessions: Mutex::new(Vec::new()),
            discovered_ports: Mutex::new(HashMap::new()),
        }
    }

    pub fn set_gateway_port(&self, port: u16) {
        self.gateway_port.store(port, Ordering::Relaxed);
    }

    pub fn gateway_port(&self) -> u16 {
        self.gateway_port.load(Ordering::Relaxed)
    }

    pub fn record_discovered_ports(&self, ports: &[u16]) {
        let now = now_unix_ms();
        let expires = now + DISCOVERED_PORT_TTL_MS;
        let mut guard = self.discovered_ports.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, exp| now <= *exp);
        for &port in ports {
            if port >= MIN_UNPRIVILEGED_PORT && port != self.gateway_port() {
                guard.insert(port, expires);
            }
        }
    }

    pub fn is_recently_discovered(&self, port: u16) -> bool {
        let now = now_unix_ms();
        let mut guard = self.discovered_ports.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, exp| now <= *exp);
        guard.contains_key(&port)
    }

    pub fn start_session(
        &self,
        device_id: &str,
        port: u16,
        framework_hint: Option<String>,
        title_hint: Option<String>,
    ) -> StartedPreviewSession {
        let now = now_unix_ms();
        let expires_at_unix_ms = now + PREVIEW_SESSION_TTL_MS;
        let session_id = Uuid::new_v4().to_string();
        let token = generate_preview_token_32();
        let token_hash = sha256_hex(token.as_bytes());
        let bootstrap_path = format!("{PREVIEW_BOOTSTRAP_PATH}?session={token}");

        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|s| now <= s.expires_at_unix_ms);
        while guard.len() >= MAX_PREVIEW_SESSIONS {
            if let Some((oldest_idx, _)) = guard
                .iter()
                .enumerate()
                .min_by_key(|(_, s)| s.created_at_unix_ms)
            {
                guard.remove(oldest_idx);
            } else {
                break;
            }
        }
        guard.push(PreviewSession {
            session_id: session_id.clone(),
            token_hash,
            device_id: device_id.trim().to_string(),
            port,
            framework_hint: framework_hint.clone(),
            title_hint: title_hint.clone(),
            created_at_unix_ms: now,
            expires_at_unix_ms,
        });

        StartedPreviewSession {
            session_id,
            token,
            port,
            framework_hint,
            title_hint,
            bootstrap_path,
            cookie_name: PREVIEW_COOKIE_NAME.to_string(),
            expires_at_unix_ms,
        }
    }

    pub fn stop_session(&self, device_id: &str, session_id: &str) -> bool {
        let target_sid = session_id.trim();
        let caller_dev = device_id.trim();
        if target_sid.is_empty() {
            return false;
        }
        let now = now_unix_ms();
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|s| now <= s.expires_at_unix_ms);
        let before = guard.len();
        guard.retain(|s| {
            let id_matches = s.session_id == target_sid;
            let owner_matches =
                caller_dev.is_empty() || s.device_id.is_empty() || s.device_id == caller_dev;
            !(id_matches && owner_matches)
        });
        guard.len() != before
    }

    pub fn revoke_device(&self, device_id: &str) {
        let target = device_id.trim();
        if target.is_empty() {
            return;
        }
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        guard.retain(|s| s.device_id != target);
    }

    pub fn revoke_all(&self) {
        self.sessions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.discovered_ports
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
    }

    pub fn validate_token(&self, token: &str, auth: &AuthStore) -> Option<PreviewSession> {
        let trimmed = token.trim();
        if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
            return None;
        }
        let candidate_hash = sha256_hex(trimmed.as_bytes());
        let candidate_bytes = candidate_hash.as_bytes();
        let now = now_unix_ms();

        let matched = {
            let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            guard.retain(|s| now <= s.expires_at_unix_ms);
            let mut found: Option<PreviewSession> = None;
            for sess in guard.iter() {
                if constant_time_eq(candidate_bytes, sess.token_hash.as_bytes()) && found.is_none()
                {
                    found = Some(sess.clone());
                }
            }
            found
        }?;

        if matched.port < MIN_UNPRIVILEGED_PORT || matched.port == self.gateway_port() {
            return None;
        }

        if !matched.device_id.is_empty() {
            let still_paired = auth
                .list_devices()
                .iter()
                .any(|d| d.id == matched.device_id);
            if !still_paired {
                self.revoke_device(&matched.device_id);
                return None;
            }
        }

        Some(matched)
    }

    #[cfg(test)]
    pub fn expire_session_for_test(&self, session_id: &str) {
        let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
        for sess in guard.iter_mut() {
            if sess.session_id == session_id {
                sess.expires_at_unix_ms = now_unix_ms() - 1000;
            }
        }
    }
}

fn generate_preview_token_32() -> String {
    let mut seed = [0u8; 48];
    seed[..16].copy_from_slice(Uuid::new_v4().as_bytes());
    seed[16..32].copy_from_slice(Uuid::new_v4().as_bytes());
    seed[32..48].copy_from_slice(Uuid::new_v4().as_bytes());
    sha256_hex(&seed)
}

fn extract_port_from_local_url(url: &str) -> Option<u16> {
    let rest = url
        .trim()
        .strip_prefix("https://")
        .or_else(|| url.trim().strip_prefix("http://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }
    if let Some(after_bracket) = authority.strip_prefix('[') {
        let close = after_bracket.find(']')?;
        let rem = &after_bracket[close + 1..];
        rem.strip_prefix(':')?.parse::<u16>().ok()
    } else {
        let (_, port_str) = authority.split_once(':')?;
        port_str.parse::<u16>().ok()
    }
}

fn open_browser_local_ports(open_urls: &[String]) -> HashSet<u16> {
    let mut ports = HashSet::new();
    for url in open_urls {
        for extracted in extract_local_urls_from_text(url) {
            if let Some(port) = extract_port_from_local_url(&extracted) {
                if port >= MIN_UNPRIVILEGED_PORT {
                    ports.insert(port);
                }
            }
        }
    }
    ports
}

/// Probes `127.0.0.1:<port>` strictly over IPv4 loopback and verifies it speaks HTTP (`HTTP/...`).
pub fn probe_loopback_http_ipv4(
    port: u16,
    timeout_ms: u64,
) -> Option<(Option<String>, Option<String>)> {
    if port < MIN_UNPRIVILEGED_PORT {
        return None;
    }
    let timeout = Duration::from_millis(timeout_ms.max(25));
    let started = Instant::now();
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = StdTcpStream::connect_timeout(&addr, timeout).ok()?;
    let remaining = timeout
        .saturating_sub(started.elapsed())
        .max(Duration::from_millis(40));
    let _ = stream.set_read_timeout(Some(remaining));
    let _ = stream.set_write_timeout(Some(remaining));

    let req = format!(
        "GET / HTTP/1.1\r\n\
         Host: 127.0.0.1:{port}\r\n\
         Connection: close\r\n\
         Accept: text/html,*/*;q=0.8\r\n\
         User-Agent: KiteCode-PreviewProbe/1.0\r\n\r\n"
    );
    stream.write_all(req.as_bytes()).ok()?;

    let mut buf = [0u8; MAX_HTTP_PROBE_BYTES];
    let mut total = 0usize;
    while total < buf.len() && started.elapsed() < timeout {
        match stream.read(&mut buf[total..]) {
            Ok(0) => break,
            Ok(n) => {
                total += n;
                let lower = String::from_utf8_lossy(&buf[..total]).to_ascii_lowercase();
                if lower.contains("</head>")
                    || lower.contains("</html>")
                    || (lower.contains("\r\n\r\n") && !lower.contains("text/html"))
                {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if total == 0 {
        return None;
    }
    let head = String::from_utf8_lossy(&buf[..total]);
    if !head.starts_with("HTTP/") {
        return None;
    }
    Some(sniff_framework_and_title(&head))
}

/// Discovers active local loopback HTTP dev servers via `browser_discovery::discover_local_servers`,
/// excluding privileged ports (`< 1024`) and Kite Remote's own gateway port.
pub fn discover_preview_servers(
    store: &PreviewSessionStore,
    extra_ports: &[u16],
) -> Vec<DiscoveredServer> {
    let gateway_port = store.gateway_port();
    let open_urls = crate::browser::all_open_surface_urls();

    let mut filtered_extra = Vec::new();
    let mut seen_extra = HashSet::new();
    for &port in extra_ports {
        if port >= MIN_UNPRIVILEGED_PORT
            && port != gateway_port
            && seen_extra.insert(port)
        {
            filtered_extra.push(port);
            if filtered_extra.len() >= MAX_EXTRA_PORTS {
                break;
            }
        }
    }

    let raw_servers = discover_local_servers(&filtered_extra, &[], &open_urls);
    let mut verified = Vec::new();
    let mut discovered_ports = Vec::new();

    for mut srv in raw_servers {
        if !srv.reachable || srv.port < MIN_UNPRIVILEGED_PORT || srv.port == gateway_port {
            continue;
        }
        let Some((fw, title)) = probe_loopback_http_ipv4(srv.port, HTTP_PROBE_TIMEOUT_MS) else {
            continue;
        };
        if srv.framework_hint.is_none() {
            srv.framework_hint = fw;
        }
        if srv.title_hint.is_none() {
            srv.title_hint = title;
        }
        discovered_ports.push(srv.port);
        verified.push(srv);
    }

    store.record_discovered_ports(&discovered_ports);
    verified
}

pub async fn handle_preview_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "preview.servers" => {
            let extra_ports: Vec<u16> = params
                .get("extraPorts")
                .or_else(|| params.get("ports"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_u64())
                        .filter(|&p| p <= u16::MAX as u64)
                        .map(|p| p as u16)
                        .take(MAX_EXTRA_PORTS)
                        .collect()
                })
                .unwrap_or_default();
            let store = Arc::clone(&ctx.preview_sessions);
            let servers = blocking(move || discover_preview_servers(&store, &extra_ports)).await?;
            Ok(json!({ "servers": servers }))
        }
        "preview.start" => {
            let raw_port = params
                .get("port")
                .and_then(Value::as_u64)
                .ok_or_else(|| RpcError::invalid_params("port is required."))?;
            if raw_port == 0 || raw_port > u16::MAX as u64 {
                return Err(RpcError::invalid_params(
                    "port must be between 1024 and 65535.",
                ));
            }
            let port = raw_port as u16;
            if port < MIN_UNPRIVILEGED_PORT {
                return Err(RpcError::invalid_params(
                    "Privileged ports below 1024 cannot be previewed.",
                ));
            }
            let gateway_port = ctx.preview_sessions.gateway_port();
            if gateway_port != 0 && port == gateway_port {
                return Err(RpcError::invalid_params(
                    "Cannot preview Kite Remote gateway's own port.",
                ));
            }

            let store = Arc::clone(&ctx.preview_sessions);
            let device_id = ctx.device_id.clone();
            blocking(move || {
                let open_urls = crate::browser::all_open_surface_urls();
                let open_ports = open_browser_local_ports(&open_urls);
                let is_allowed_discovered = COMMON_DEV_PORTS.contains(&port)
                    || open_ports.contains(&port)
                    || store.is_recently_discovered(port);

                if !is_allowed_discovered {
                    return Err(RpcError::invalid_params(format!(
                        "Port {port} is not a discovered local web server. Run preview.servers first."
                    )));
                }

                let Some((framework_hint, title_hint)) =
                    probe_loopback_http_ipv4(port, HTTP_PROBE_TIMEOUT_MS)
                else {
                    return Err(RpcError::new(
                        "server_unreachable",
                        format!("No active local HTTP server responded on 127.0.0.1:{port}."),
                    ));
                };

                store.record_discovered_ports(&[port]);
                let started = store.start_session(&device_id, port, framework_hint, title_hint);
                serde_json::to_value(started).map_err(|e| RpcError::internal(e.to_string()))
            })
            .await?
        }
        "preview.stop" => {
            let session_id = req_str(&params, "sessionId")?;
            let stopped = ctx
                .preview_sessions
                .stop_session(&ctx.device_id, &session_id);
            Ok(json!({
                "ok": true,
                "sessionId": session_id,
                "stopped": stopped,
            }))
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown method '{method}'."),
        )),
    }
}

fn normalize_path_for_control_check(raw_path: &str) -> String {
    let mut decoded = raw_path.to_string();
    for _ in 0..2 {
        let next = percent_decode(&decoded);
        if next == decoded {
            break;
        }
        decoded = next;
    }
    let replaced = decoded.replace('\\', "/");
    let mut parts: Vec<&str> = Vec::new();
    for seg in replaced.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                let _ = parts.pop();
            }
            other => parts.push(other),
        }
    }
    format!("/{}", parts.join("/")).to_ascii_lowercase()
}

fn matches_reserved_prefix(path_lower: &str) -> bool {
    RESERVED_CONTROL_PREFIXES.iter().any(|&prefix| {
        path_lower == prefix
            || path_lower
                .strip_prefix(prefix)
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

/// Returns `true` if `raw_path` targets any reserved Kite Remote control endpoint
/// that MUST NEVER be forwarded to a proxied dev server.
pub fn is_reserved_control_path(raw_path: &str) -> bool {
    if raw_path.contains('\0') || raw_path.chars().any(char::is_control) {
        return true;
    }
    let raw_lower = raw_path.to_ascii_lowercase();
    if matches_reserved_prefix(&raw_lower) {
        return true;
    }
    let normalized = normalize_path_for_control_check(raw_path);
    matches_reserved_prefix(&normalized)
}

/// Extracts the `kite_preview_session` cookie value from parsed HTTP headers.
pub fn extract_preview_cookie(headers: &[(String, String)]) -> Option<String> {
    for (k, v) in headers {
        if !k.eq_ignore_ascii_case("cookie") {
            continue;
        }
        for part in v.split(';') {
            if let Some((name, val)) = part.split_once('=') {
                if name.trim() == PREVIEW_COOKIE_NAME {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
    }
    None
}

/// Removes `kite_preview_session` from an incoming `Cookie` header so the preview token
/// never leaks to the upstream dev server, while keeping the app's own cookies intact.
pub fn strip_preview_cookie_from_header(raw_cookie_header: &str) -> Option<String> {
    let kept: Vec<&str> = raw_cookie_header
        .split(';')
        .map(str::trim)
        .filter(|part| {
            if part.is_empty() {
                return false;
            }
            match part.split_once('=') {
                Some((name, _)) => name.trim() != PREVIEW_COOKIE_NAME,
                None => true,
            }
        })
        .collect();
    if kept.is_empty() {
        None
    } else {
        Some(kept.join("; "))
    }
}

/// Rewrites upstream loopback `Location` redirect headers (`http://localhost:<port>/...`,
/// `http://127.0.0.1:<port>/...`, `http://[::1]:<port>/...`) back to proxy-relative `/...`.
pub fn rewrite_loopback_location(location: &str, upstream_port: u16) -> String {
    let clean: String = location
        .trim()
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .collect();
    let lower = clean.to_ascii_lowercase();
    let prefixes = [
        format!("http://127.0.0.1:{upstream_port}"),
        format!("http://localhost:{upstream_port}"),
        format!("http://[::1]:{upstream_port}"),
        format!("https://127.0.0.1:{upstream_port}"),
        format!("https://localhost:{upstream_port}"),
        format!("https://[::1]:{upstream_port}"),
    ];
    for prefix in &prefixes {
        if lower.starts_with(prefix) {
            let rest = &clean[prefix.len()..];
            if rest.is_empty() {
                return "/".to_string();
            }
            if rest.starts_with('/') {
                return rest.to_string();
            }
            if rest.starts_with('?') || rest.starts_with('#') {
                return format!("/{rest}");
            }
        }
    }
    clean
}

/// Prevents upstream apps from overwriting `kite_preview_session` and strips loopback-only `Domain=` attributes.
pub fn sanitize_upstream_set_cookie(raw: &str) -> Option<String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| !matches!(c, '\r' | '\n'))
        .collect();
    if clean.is_empty() {
        return None;
    }
    let first_pair = clean.split(';').next().unwrap_or("");
    if let Some((cookie_name, _)) = first_pair.split_once('=') {
        if cookie_name.trim().eq_ignore_ascii_case(PREVIEW_COOKIE_NAME) {
            return None;
        }
    }
    let parts: Vec<&str> = clean
        .split(';')
        .map(str::trim)
        .filter(|part| {
            if let Some((k, v)) = part.split_once('=') {
                if k.trim().eq_ignore_ascii_case("domain") {
                    let dom = v.trim().trim_start_matches('.').to_ascii_lowercase();
                    if dom == "localhost" || dom == "127.0.0.1" {
                        return false;
                    }
                }
            }
            !part.is_empty()
        })
        .collect();
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("; "))
    }
}

fn is_hop_by_hop_header(name_lower: &str) -> bool {
    matches!(
        name_lower,
        "connection"
            | "keep-alive"
            | "proxy-authenticate"
            | "proxy-authorization"
            | "proxy-connection"
            | "te"
            | "trailer"
            | "transfer-encoding"
            | "upgrade"
    )
}

fn sanitize_proxy_target(raw_target: &str) -> Result<String, &'static str> {
    if raw_target.is_empty()
        || !raw_target.starts_with('/')
        || raw_target.starts_with("//")
        || raw_target.contains('\r')
        || raw_target.contains('\n')
        || raw_target.contains('\0')
        || raw_target.chars().any(char::is_whitespace)
    {
        return Err("Invalid proxy request target.");
    }
    Ok(raw_target.to_string())
}

fn proxy_http_client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(Duration::from_secs(UPSTREAM_CONNECT_TIMEOUT_SECS))
            .timeout(Duration::from_secs(UPSTREAM_REQUEST_TIMEOUT_SECS))
            .build()
            .expect("valid loopback preview reqwest client")
    })
}

async fn write_proxy_error(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    code: &str,
    message: &str,
) {
    let body = json!({ "error": message, "code": code }).to_string();
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes()).await;
    let _ = stream.write_all(body.as_bytes()).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

/// Handles `GET /__kite_preview__/open?session=<token>`: validates active preview token,
/// sets the `HttpOnly; SameSite=Lax; Path=/` cookie (plus `Secure` when behind HTTPS proxy),
/// and redirects (`302 Found`) to `/`.
pub async fn handle_preview_bootstrap(
    stream: &mut TcpStream,
    token: Option<&str>,
    is_https: bool,
    auth: &AuthStore,
    preview_sessions: &PreviewSessionStore,
) {
    let Some(raw_tok) = token.map(str::trim).filter(|s| !s.is_empty()) else {
        write_proxy_error(
            stream,
            401,
            "Unauthorized",
            "unauthorized",
            "Missing preview session token",
        )
        .await;
        return;
    };
    if preview_sessions.validate_token(raw_tok, auth).is_none() {
        write_proxy_error(
            stream,
            401,
            "Unauthorized",
            "unauthorized",
            "Invalid or expired preview session",
        )
        .await;
        return;
    }
    let secure_attr = if is_https { "; Secure" } else { "" };
    let resp = format!(
        "HTTP/1.1 302 Found\r\n\
         Location: /\r\n\
         Set-Cookie: {PREVIEW_COOKIE_NAME}={raw_tok}; Path=/; HttpOnly; SameSite=Lax{secure_attr}\r\n\
         Cache-Control: no-store\r\n\
         Content-Length: 0\r\n\
         Connection: close\r\n\r\n"
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}

/// Proxies an authenticated HTTP request strictly to `http://127.0.0.1:<session.port><raw_target>`.
pub async fn proxy_http_request(
    stream: &mut TcpStream,
    session: &PreviewSession,
    method: &str,
    raw_target: &str,
    request_headers: &[(String, String)],
    body: Vec<u8>,
) {
    let target = match sanitize_proxy_target(raw_target) {
        Ok(t) => t,
        Err(msg) => {
            write_proxy_error(stream, 400, "Bad Request", "invalid_request", msg).await;
            return;
        }
    };

    let upstream_url_str = format!("http://127.0.0.1:{}{}", session.port, target);
    let Ok(parsed_url) = reqwest::Url::parse(&upstream_url_str) else {
        write_proxy_error(
            stream,
            400,
            "Bad Request",
            "invalid_request",
            "Malformed preview target URL",
        )
        .await;
        return;
    };
    // Strict SSRF invariant: scheme, host, port, and empty userinfo MUST match loopback target.
    if parsed_url.scheme() != "http"
        || parsed_url.host_str() != Some("127.0.0.1")
        || parsed_url.port() != Some(session.port)
        || !parsed_url.username().is_empty()
        || parsed_url.password().is_some()
    {
        write_proxy_error(
            stream,
            403,
            "Forbidden",
            "ssrf_blocked",
            "Preview proxy only allows loopback targets",
        )
        .await;
        return;
    }

    let Ok(req_method) = reqwest::Method::from_bytes(method.as_bytes()) else {
        write_proxy_error(
            stream,
            405,
            "Method Not Allowed",
            "invalid_method",
            "Unsupported HTTP method",
        )
        .await;
        return;
    };

    let mut conn_nominated: HashSet<String> = HashSet::new();
    for (k, v) in request_headers {
        if k.eq_ignore_ascii_case("connection") {
            for token in v.split(',') {
                let norm = token.trim().to_ascii_lowercase();
                if !norm.is_empty() {
                    conn_nominated.insert(norm);
                }
            }
        }
    }

    let mut builder = proxy_http_client().request(req_method.clone(), parsed_url);
    builder = builder.header("Host", format!("127.0.0.1:{}", session.port));

    let mut cleaned_cookies: Vec<String> = Vec::new();
    for (k, v) in request_headers {
        let lower = k.to_ascii_lowercase();
        if lower == "host"
            || lower == "content-length"
            || is_hop_by_hop_header(&lower)
            || conn_nominated.contains(&lower)
        {
            continue;
        }
        if lower == "cookie" {
            if let Some(remaining) = strip_preview_cookie_from_header(v) {
                cleaned_cookies.push(remaining);
            }
            continue;
        }
        if let (Ok(hname), Ok(hval)) = (
            reqwest::header::HeaderName::from_bytes(k.as_bytes()),
            reqwest::header::HeaderValue::from_str(v),
        ) {
            builder = builder.header(hname, hval);
        }
    }
    if !cleaned_cookies.is_empty() {
        builder = builder.header("Cookie", cleaned_cookies.join("; "));
    }
    if !body.is_empty() {
        builder = builder.body(body);
    }

    let mut upstream_resp = match builder.send().await {
        Ok(resp) => resp,
        Err(err) => {
            if err.is_timeout() {
                write_proxy_error(
                    stream,
                    504,
                    "Gateway Timeout",
                    "gateway_timeout",
                    "Preview server timed out",
                )
                .await;
            } else {
                write_proxy_error(
                    stream,
                    502,
                    "Bad Gateway",
                    "bad_gateway",
                    "Preview server is unreachable",
                )
                .await;
            }
            return;
        }
    };

    let status = upstream_resp.status();
    let status_u16 = status.as_u16();
    let reason = status.canonical_reason().unwrap_or("OK");

    let mut resp_conn_nominated: HashSet<String> = HashSet::new();
    for val in upstream_resp.headers().get_all("connection") {
        if let Ok(s) = val.to_str() {
            for token in s.split(',') {
                let norm = token.trim().to_ascii_lowercase();
                if !norm.is_empty() {
                    resp_conn_nominated.insert(norm);
                }
            }
        }
    }

    let upstream_content_length: Option<u64> = upstream_resp
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());

    let no_body = req_method == reqwest::Method::HEAD
        || status_u16 < 200
        || status_u16 == 204
        || status_u16 == 304;

    let mut head_out = format!("HTTP/1.1 {status_u16} {reason}\r\n");
    for (name, value) in upstream_resp.headers() {
        let lower = name.as_str().to_ascii_lowercase();
        if lower == "content-length"
            || is_hop_by_hop_header(&lower)
            || resp_conn_nominated.contains(&lower)
        {
            continue;
        }
        let Ok(val_str) = value.to_str() else {
            continue;
        };
        if name.as_str().contains(['\r', '\n']) {
            continue;
        }
        if lower == "location" {
            let rewritten = rewrite_loopback_location(val_str, session.port);
            head_out.push_str(&format!("Location: {rewritten}\r\n"));
        } else if lower == "set-cookie" {
            if let Some(sanitized) = sanitize_upstream_set_cookie(val_str) {
                head_out.push_str(&format!("Set-Cookie: {sanitized}\r\n"));
            }
        } else {
            let clean_val: String = val_str
                .chars()
                .filter(|c| !matches!(c, '\r' | '\n'))
                .collect();
            head_out.push_str(&format!("{}: {}\r\n", name.as_str(), clean_val));
        }
    }

    let use_chunked = !no_body && upstream_content_length.is_none();
    if let Some(cl) = upstream_content_length {
        if !no_body || req_method == reqwest::Method::HEAD {
            head_out.push_str(&format!("Content-Length: {cl}\r\n"));
        }
    } else if use_chunked {
        head_out.push_str("Transfer-Encoding: chunked\r\n");
    }
    head_out.push_str("Connection: close\r\n\r\n");

    if stream.write_all(head_out.as_bytes()).await.is_err() {
        return;
    }
    if no_body {
        let _ = stream.flush().await;
        let _ = stream.shutdown().await;
        return;
    }

    while let Ok(Some(chunk)) = upstream_resp.chunk().await {
        if chunk.is_empty() {
            continue;
        }
        if use_chunked {
            let frame_head = format!("{:x}\r\n", chunk.len());
            if stream.write_all(frame_head.as_bytes()).await.is_err()
                || stream.write_all(&chunk).await.is_err()
                || stream.write_all(b"\r\n").await.is_err()
            {
                return;
            }
        } else if stream.write_all(&chunk).await.is_err() {
            return;
        }
    }

    if use_chunked {
        let _ = stream.write_all(b"0\r\n\r\n").await;
    }
    let _ = stream.flush().await;
    let _ = stream.shutdown().await;
}
