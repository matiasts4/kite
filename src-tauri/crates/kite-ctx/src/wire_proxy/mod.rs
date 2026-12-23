//! Opt-in loopback HTTP/1.1 wire proxy for `kite-ctx`.
//!
//! Exposes the same in-process KV-prefix coalescing, cold-boundary compaction,
//! output steering, closed-round reasoning drop, deterministic image rescaling,
//! view latching, and Grand Ledger recording to external CLIs via explicit
//! `ANTHROPIC_BASE_URL`, `OPENAI_BASE_URL`, and `GEMINI_API_BASE_URL` overrides.
//!
//! Security invariants:
//! - Strictly loopback bind only (`127.0.0.1` or `::1`).
//! - Zero TLS MITM and zero root certificate installation.
//! - Strict upstream host allowlist with SSRF rejection.
//! - Never logs, persists, or echoes credential header values.

pub mod http;
pub mod transform;
pub mod wrap;

#[cfg(test)]
mod tests;

use std::net::{IpAddr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::ContextEngine;

pub use wrap::{build_wrap_env, run_wrapped_command, WrapCommandSpec};

pub const DEFAULT_ANTHROPIC_UPSTREAM: &str = "https://api.anthropic.com";
pub const DEFAULT_OPENAI_UPSTREAM: &str = "https://api.openai.com";
pub const DEFAULT_GEMINI_UPSTREAM: &str = "https://generativelanguage.googleapis.com";

const ALLOWED_HTTPS_HOSTS: &[&str] = &[
    "api.anthropic.com",
    "api.openai.com",
    "generativelanguage.googleapis.com",
];

/// Configuration for the opt-in loopback wire proxy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireProxyConfig {
    pub bind_host: String,
    pub port: u16,
    pub anthropic_upstream: String,
    pub openai_upstream: String,
    pub gemini_upstream: String,
    /// When `true`, additionally allows `http://127.0.0.1:<port>` or `http://[::1]:<port>`
    /// upstreams strictly for local testing with mock servers.
    pub allow_loopback_upstreams: bool,
    pub swarm_id: Option<String>,
    pub session_id: Option<String>,
    pub enable_free_ride: bool,
    pub enable_output_steering: bool,
    pub enable_reasoning_drop: bool,
    pub enable_image_rescale: bool,
    pub enable_swarm_coalescing: bool,
    pub enable_view_latch: bool,
}

impl Default for WireProxyConfig {
    fn default() -> Self {
        Self {
            bind_host: "127.0.0.1".to_string(),
            port: 0,
            anthropic_upstream: DEFAULT_ANTHROPIC_UPSTREAM.to_string(),
            openai_upstream: DEFAULT_OPENAI_UPSTREAM.to_string(),
            gemini_upstream: DEFAULT_GEMINI_UPSTREAM.to_string(),
            allow_loopback_upstreams: false,
            swarm_id: None,
            session_id: None,
            enable_free_ride: true,
            enable_output_steering: true,
            enable_reasoning_drop: true,
            enable_image_rescale: true,
            enable_swarm_coalescing: true,
            enable_view_latch: true,
        }
    }
}

impl WireProxyConfig {
    /// Validate that `bind_host` is strictly loopback and all upstream URLs pass allowlist checks.
    pub fn validate(&self) -> Result<()> {
        validate_loopback_bind_host(&self.bind_host)?;
        validate_upstream_url(&self.anthropic_upstream, self.allow_loopback_upstreams)?;
        validate_upstream_url(&self.openai_upstream, self.allow_loopback_upstreams)?;
        validate_upstream_url(&self.gemini_upstream, self.allow_loopback_upstreams)?;
        Ok(())
    }
}

/// Validate that `host` parses strictly to a loopback IP literal (`127.0.0.1` or `::1`).
pub fn validate_loopback_bind_host(host: &str) -> Result<IpAddr> {
    let trimmed = host.trim();
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    let ip: IpAddr = unbracketed.parse().map_err(|_| {
        CtxError::InvalidInput(format!(
            "wire proxy bind_host must be a loopback IP literal (127.0.0.1 or ::1), got '{trimmed}'"
        ))
    })?;
    if !ip.is_loopback() {
        return Err(CtxError::InvalidInput(format!(
            "wire proxy refuses non-loopback bind_host '{trimmed}'"
        )));
    }
    Ok(ip)
}

/// Validate an upstream base URL against the strict provider allowlist (SSRF protection).
///
/// Allows only `https://api.anthropic.com`, `https://api.openai.com`, and
/// `https://generativelanguage.googleapis.com` (with optional `:443`). When
/// `allow_loopback_override` is `true`, also permits `http://` or `https://`
/// strictly targeting loopback IP literals (`127.0.0.1` or `::1`).
pub fn validate_upstream_url(url: &str, allow_loopback_override: bool) -> Result<()> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err(CtxError::InvalidInput("upstream URL must not be empty".into()));
    }
    if trimmed.bytes().any(|b| b < 0x20 || b == 0x7f) {
        return Err(CtxError::InvalidInput("upstream URL contains control characters".into()));
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err(CtxError::InvalidInput("upstream base URL must not contain query or fragment".into()));
    }

    let (scheme, rest) = trimmed.split_once("://").ok_or_else(|| {
        CtxError::InvalidInput(format!("upstream URL missing scheme: '{trimmed}'"))
    })?;
    let scheme_lower = scheme.to_ascii_lowercase();
    if scheme_lower != "https" && scheme_lower != "http" {
        return Err(CtxError::InvalidInput(format!(
            "unsupported upstream URL scheme '{scheme_lower}'"
        )));
    }

    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err(CtxError::InvalidInput(format!("upstream URL missing host: '{trimmed}'")));
    }
    if authority.contains('@') {
        return Err(CtxError::InvalidInput(
            "upstream URL must not contain userinfo credentials".into(),
        ));
    }

    let (host, port) = split_host_port(authority)?;
    let host_lower = host.to_ascii_lowercase();

    let is_loopback_ip = host_lower.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback());
    if is_loopback_ip {
        if !allow_loopback_override {
            return Err(CtxError::InvalidInput(format!(
                "loopback upstream '{host_lower}' is disabled unless allow_loopback_upstreams is enabled"
            )));
        }
        return Ok(());
    }

    if scheme_lower != "https" {
        return Err(CtxError::InvalidInput(format!(
            "upstream URL '{trimmed}' must use https"
        )));
    }
    if let Some(p) = port {
        if p != 443 {
            return Err(CtxError::InvalidInput(format!(
                "upstream URL '{trimmed}' must use default HTTPS port 443"
            )));
        }
    }
    if !ALLOWED_HTTPS_HOSTS.contains(&host_lower.as_str()) {
        return Err(CtxError::InvalidInput(format!(
            "upstream host '{host_lower}' is not in the allowed provider list"
        )));
    }

    Ok(())
}

fn split_host_port(authority: &str) -> Result<(&str, Option<u16>)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let (host, after) = rest.split_once(']').ok_or_else(|| {
            CtxError::InvalidInput(format!("unclosed IPv6 bracket in '{authority}'"))
        })?;
        if after.is_empty() {
            return Ok((host, None));
        }
        let port_str = after.strip_prefix(':').ok_or_else(|| {
            CtxError::InvalidInput(format!("invalid authority suffix in '{authority}'"))
        })?;
        let port = port_str.parse::<u16>().map_err(|_| {
            CtxError::InvalidInput(format!("invalid port in upstream authority '{authority}'"))
        })?;
        return Ok((host, Some(port)));
    }

    if let Some((host, port_str)) = authority.rsplit_once(':') {
        if host.contains(':') {
            return Err(CtxError::InvalidInput(format!(
                "unbracketed IPv6 literal in '{authority}'"
            )));
        }
        let port = port_str.parse::<u16>().map_err(|_| {
            CtxError::InvalidInput(format!("invalid port in upstream authority '{authority}'"))
        })?;
        return Ok((host, Some(port)));
    }

    Ok((authority, None))
}

/// Live atomic metrics snapshot exported by `/health` and [`WireProxyHandle::metrics`].
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WireProxyMetrics {
    pub requests_total: u64,
    pub requests_transformed: u64,
    pub requests_passthrough: u64,
    pub sse_streams: u64,
    pub free_ride_compactions: u64,
    pub images_rescaled: u64,
    pub ledger_records: u64,
    pub upstream_errors: u64,
}

#[derive(Default)]
pub(crate) struct AtomicMetrics {
    pub requests_total: AtomicU64,
    pub requests_transformed: AtomicU64,
    pub requests_passthrough: AtomicU64,
    pub sse_streams: AtomicU64,
    pub free_ride_compactions: AtomicU64,
    pub images_rescaled: AtomicU64,
    pub ledger_records: AtomicU64,
    pub upstream_errors: AtomicU64,
}

impl AtomicMetrics {
    pub fn snapshot(&self) -> WireProxyMetrics {
        WireProxyMetrics {
            requests_total: self.requests_total.load(Ordering::Relaxed),
            requests_transformed: self.requests_transformed.load(Ordering::Relaxed),
            requests_passthrough: self.requests_passthrough.load(Ordering::Relaxed),
            sse_streams: self.sse_streams.load(Ordering::Relaxed),
            free_ride_compactions: self.free_ride_compactions.load(Ordering::Relaxed),
            images_rescaled: self.images_rescaled.load(Ordering::Relaxed),
            ledger_records: self.ledger_records.load(Ordering::Relaxed),
            upstream_errors: self.upstream_errors.load(Ordering::Relaxed),
        }
    }
}

pub(crate) struct ProxySharedState {
    pub config: WireProxyConfig,
    pub engine: ContextEngine,
    pub metrics: AtomicMetrics,
    pub client: reqwest::blocking::Client,
    pub transform_state: transform::TransformState,
}

/// Running handle for an opt-in loopback wire proxy instance.
pub struct WireProxyHandle {
    addr: SocketAddr,
    running: Arc<AtomicBool>,
    state: Arc<ProxySharedState>,
    accept_thread: Option<JoinHandle<()>>,
}

impl WireProxyHandle {
    pub fn bind_addr(&self) -> SocketAddr {
        self.addr
    }

    pub fn base_url(&self) -> String {
        match self.addr.ip() {
            IpAddr::V6(_) => format!("http://[{}]:{}", self.addr.ip(), self.addr.port()),
            IpAddr::V4(v4) => format!("http://{v4}:{}", self.addr.port()),
        }
    }

    pub fn anthropic_base_url(&self) -> String {
        format!("{}/anthropic", self.base_url())
    }

    pub fn openai_base_url(&self) -> String {
        format!("{}/openai", self.base_url())
    }

    pub fn gemini_base_url(&self) -> String {
        format!("{}/gemini", self.base_url())
    }

    pub fn metrics(&self) -> WireProxyMetrics {
        self.state.metrics.snapshot()
    }

    /// Gracefully stop the accept loop and join its background thread.
    pub fn shutdown(&mut self) {
        if !self.running.swap(false, Ordering::SeqCst) {
            return;
        }
        // Wake the non-blocking accept loop immediately via a short loopback dial.
        let _ = TcpStream::connect_timeout(&self.addr, Duration::from_millis(50));
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for WireProxyHandle {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// Validate `config`, bind a loopback HTTP/1.1 listener, and start serving requests.
pub fn start_wire_proxy(config: WireProxyConfig, engine: ContextEngine) -> Result<WireProxyHandle> {
    config.validate()?;
    let bind_ip = validate_loopback_bind_host(&config.bind_host)?;
    let listener = TcpListener::bind(SocketAddr::new(bind_ip, config.port))?;
    let addr = listener.local_addr()?;
    listener.set_nonblocking(true)?;

    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|err| CtxError::InvalidInput(format!("failed to build HTTP client: {err}")))?;

    let state = Arc::new(ProxySharedState {
        config,
        engine,
        metrics: AtomicMetrics::default(),
        client,
        transform_state: transform::TransformState::default(),
    });

    let running = Arc::new(AtomicBool::new(true));
    let accept_running = Arc::clone(&running);
    let accept_state = Arc::clone(&state);

    let accept_thread = std::thread::Builder::new()
        .name("kite-ctx-wire-proxy".to_string())
        .spawn(move || {
            http::run_accept_loop(listener, accept_running, accept_state);
        })?;

    Ok(WireProxyHandle {
        addr,
        running,
        state,
        accept_thread: Some(accept_thread),
    })
}
