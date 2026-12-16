//! Lightweight SSRF-hardened HTTPS fetcher with WinINET/env proxy, 1-hour cache, and smart digest.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::Read;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime};

use parking_lot::Mutex;
use reqwest::header::{CONTENT_TYPE, ETAG, IF_NONE_MATCH, LOCATION, USER_AGENT};
use reqwest::{NoProxy, Proxy, StatusCode, Url};
use serde::{Deserialize, Serialize};

use crate::output_budget::slice_utf8_prefix;
use crate::smart_digest::{
    extract_section, find_matches, html_to_markdown, query_bm25, render_structural_map,
    slice_lines, truncate_fence_safe, CachedStructure,
};
use crate::store::{default_db_path, now_unix_secs};
use crate::tokens::sha256_hex;
use crate::ContextEngine;

pub const MAX_TEXT_BODY_BYTES: usize = 2 * 1024 * 1024;
pub const CACHE_TTL_SECS: i64 = 3600;
pub const DEFAULT_FETCH_MAX_BYTES: usize = 8_800;
pub const MIN_FETCH_MAX_BYTES: usize = 500;
pub const MAX_FETCH_MAX_BYTES: usize = 16_384;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const TOTAL_TIMEOUT: Duration = Duration::from_secs(8);
const MAX_REDIRECTS: usize = 5;
const RAM_CACHE_MAX_ENTRIES: usize = 64;
const RAM_CACHE_MAX_BYTES: usize = 32 * 1024 * 1024;
const DISK_CACHE_MAX_BYTES: u64 = 64 * 1024 * 1024;
const ENV_ALLOW_CIDRS: &str = "KITE_SSRF_ALLOW_CIDRS";
const FETCH_USER_AGENT: &str = "kite-ctx/0.3 (smart-web-fetch)";

/// Retrieval mode applied to a fetched and structurally indexed web document.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum WebFetchMode {
    Map,
    Query,
    Section,
    Find,
    Lines,
    Raw,
}

impl Default for WebFetchMode {
    fn default() -> Self {
        Self::Map
    }
}

impl WebFetchMode {
    /// Parse a mode string (`map | query | section | find | lines | raw`).
    pub fn parse(s: &str) -> Result<Self, String> {
        match s.trim().to_ascii_lowercase().as_str() {
            "map" => Ok(Self::Map),
            "query" => Ok(Self::Query),
            "section" => Ok(Self::Section),
            "find" => Ok(Self::Find),
            "lines" => Ok(Self::Lines),
            "raw" => Ok(Self::Raw),
            other => Err(format!(
                "unsupported web_fetch mode '{other}' (expected map, query, section, find, lines, or raw)"
            )),
        }
    }
}

/// SSRF validation policy governing loopback and explicit CIDR allowlists.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SsrfPolicy {
    LoopbackOnly,
    Strict,
}

/// Parsed IPv4 or IPv6 CIDR block used for explicit SSRF allowlisting under [`SsrfPolicy::LoopbackOnly`].
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IpCidr {
    V4 { network: u32, mask: u32 },
    V6 { network: u128, mask: u128 },
}

impl IpCidr {
    /// Parse a CIDR string (`10.0.0.0/8` or `fd00::/8`) or bare IP address.
    pub fn parse(spec: &str) -> Result<Self, String> {
        let trimmed = spec.trim();
        if trimmed.is_empty() {
            return Err("empty CIDR entry".to_string());
        }
        let (addr_part, prefix_opt) = match trimmed.split_once('/') {
            Some((a, p)) => (a.trim(), Some(p.trim())),
            None => (trimmed, None),
        };
        let ip: IpAddr = addr_part
            .parse()
            .map_err(|e| format!("invalid CIDR IP '{addr_part}': {e}"))?;
        match ip {
            IpAddr::V4(v4) => {
                let prefix = match prefix_opt {
                    Some(p) => p
                        .parse::<u32>()
                        .map_err(|_| format!("invalid IPv4 prefix '/{p}'"))?,
                    None => 32,
                };
                if prefix > 32 {
                    return Err(format!("IPv4 prefix '/{prefix}' out of range"));
                }
                let mask = if prefix == 0 {
                    0
                } else {
                    u32::MAX << (32 - prefix)
                };
                let network = u32::from(v4) & mask;
                Ok(Self::V4 { network, mask })
            }
            IpAddr::V6(v6) => {
                let prefix = match prefix_opt {
                    Some(p) => p
                        .parse::<u32>()
                        .map_err(|_| format!("invalid IPv6 prefix '/{p}'"))?,
                    None => 128,
                };
                if prefix > 128 {
                    return Err(format!("IPv6 prefix '/{prefix}' out of range"));
                }
                let mask = if prefix == 0 {
                    0
                } else {
                    u128::MAX << (128 - prefix)
                };
                let network = u128::from(v6) & mask;
                Ok(Self::V6 { network, mask })
            }
        }
    }

    /// Return true if `ip` falls inside this CIDR range.
    pub fn contains(&self, ip: IpAddr) -> bool {
        match (self, ip) {
            (Self::V4 { network, mask }, IpAddr::V4(v4)) => (u32::from(v4) & mask) == *network,
            (Self::V6 { network, mask }, IpAddr::V6(v6)) => (u128::from(v6) & mask) == *network,
            _ => false,
        }
    }
}

/// Request payload for [`execute_web_fetch`] / [`execute_web_fetch_with_cache_dir`].
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WebFetchRequest {
    pub url: String,
    pub mode: Option<String>,
    pub query: Option<String>,
    pub section: Option<String>,
    pub find: Option<String>,
    pub lines: Option<String>,
    #[serde(default)]
    pub fresh: bool,
    pub max_bytes: Option<usize>,
    pub allow_cidrs: Option<String>,
}

/// Structured result returned by [`execute_web_fetch`] / [`execute_web_fetch_with_cache_dir`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebFetchResponse {
    pub url: String,
    pub final_url: String,
    pub status: u16,
    pub content_type: String,
    pub doc_kind: String,
    pub raw_bytes: usize,
    pub output_bytes: usize,
    pub cache_hit: bool,
    pub not_modified_304: bool,
    pub ccr_hash: Option<String>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedWebRecord {
    url: String,
    final_url: String,
    status: u16,
    content_type: String,
    etag: Option<String>,
    fetched_at_unix: i64,
    raw_bytes: usize,
    distilled_text: String,
    structure: CachedStructure,
}

#[derive(Default)]
struct RamWebCache {
    entries: HashMap<(PathBuf, String), CachedWebRecord>,
    lru: VecDeque<(PathBuf, String)>,
    total_bytes: usize,
}

impl RamWebCache {
    fn get(&mut self, cache_dir: &Path, key: &str) -> Option<CachedWebRecord> {
        let full_key = (cache_dir.to_path_buf(), key.to_string());
        let record = self.entries.get(&full_key)?.clone();
        self.touch(&full_key);
        Some(record)
    }

    fn put(&mut self, cache_dir: &Path, key: &str, record: CachedWebRecord) {
        let full_key = (cache_dir.to_path_buf(), key.to_string());
        let approx_bytes = record.distilled_text.len() + record.final_url.len() + 256;
        if approx_bytes > RAM_CACHE_MAX_BYTES {
            return;
        }
        if let Some(prev) = self.entries.remove(&full_key) {
            let prev_bytes = prev.distilled_text.len() + prev.final_url.len() + 256;
            self.total_bytes = self.total_bytes.saturating_sub(prev_bytes);
            self.lru.retain(|k| k != &full_key);
        }
        while self.entries.len() >= RAM_CACHE_MAX_ENTRIES
            || self.total_bytes + approx_bytes > RAM_CACHE_MAX_BYTES
        {
            let Some(oldest) = self.lru.pop_front() else {
                break;
            };
            if let Some(removed) = self.entries.remove(&oldest) {
                let removed_bytes = removed.distilled_text.len() + removed.final_url.len() + 256;
                self.total_bytes = self.total_bytes.saturating_sub(removed_bytes);
            }
        }
        self.total_bytes += approx_bytes;
        self.entries.insert(full_key.clone(), record);
        self.lru.push_back(full_key);
    }

    fn touch(&mut self, full_key: &(PathBuf, String)) {
        self.lru.retain(|k| k != full_key);
        self.lru.push_back(full_key.clone());
    }
}

fn global_ram_cache() -> &'static Mutex<RamWebCache> {
    static CACHE: OnceLock<Mutex<RamWebCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(RamWebCache::default()))
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ProxySettings {
    pub http: Option<String>,
    pub https: Option<String>,
    pub all: Option<String>,
    pub no_proxy: Option<String>,
}

/// Parse a Windows WinINET `ProxyServer` value (either `host:port` or `http=h:p;https=h:p;...`).
pub fn parse_wininet_proxy_server(raw: &str) -> (Option<String>, Option<String>, Option<String>) {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return (None, None, None);
    }
    if !trimmed.contains('=') {
        let normalized = ensure_http_scheme(trimmed);
        return (None, None, Some(normalized));
    }

    let mut http = None;
    let mut https = None;
    let mut all = None;
    for part in trimmed.split(';') {
        let item = part.trim();
        if item.is_empty() {
            continue;
        }
        if let Some((proto, addr)) = item.split_once('=') {
            let addr_clean = addr.trim();
            if addr_clean.is_empty() {
                continue;
            }
            match proto.trim().to_ascii_lowercase().as_str() {
                "http" => http = Some(ensure_http_scheme(addr_clean)),
                "https" => https = Some(ensure_http_scheme(addr_clean)),
                "socks" | "all" => all = Some(ensure_socks_or_http_scheme(proto.trim(), addr_clean)),
                _ => {}
            }
        }
    }
    (http, https, all)
}

/// Convert Windows WinINET `ProxyOverride` (`*.local;10.*;<local>`) into comma-separated `NO_PROXY`.
pub fn normalize_wininet_proxy_override(raw: &str) -> Option<String> {
    let mut items = Vec::new();
    for part in raw.split([';', ',']) {
        let trimmed = part.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("<local>") {
            items.push("localhost".to_string());
            items.push("127.0.0.1".to_string());
            items.push("[::1]".to_string());
        } else {
            items.push(trimmed.to_string());
        }
    }
    if items.is_empty() {
        None
    } else {
        Some(items.join(","))
    }
}

fn ensure_http_scheme(addr: &str) -> String {
    if addr.contains("://") {
        addr.to_string()
    } else {
        format!("http://{addr}")
    }
}

fn ensure_socks_or_http_scheme(proto: &str, addr: &str) -> String {
    if addr.contains("://") {
        addr.to_string()
    } else if proto.eq_ignore_ascii_case("socks") {
        format!("socks5://{addr}")
    } else {
        format!("http://{addr}")
    }
}

fn resolve_proxy_settings() -> ProxySettings {
    let env_http = env_non_empty("HTTPS_PROXY")
        .or_else(|| env_non_empty("https_proxy"))
        .map(|v| ensure_http_scheme(&v));
    let env_http_plain = env_non_empty("HTTP_PROXY")
        .or_else(|| env_non_empty("http_proxy"))
        .map(|v| ensure_http_scheme(&v));
    let env_all = env_non_empty("ALL_PROXY")
        .or_else(|| env_non_empty("all_proxy"))
        .map(|v| ensure_http_scheme(&v));
    let env_no = env_non_empty("NO_PROXY").or_else(|| env_non_empty("no_proxy"));

    if env_http.is_some() || env_http_plain.is_some() || env_all.is_some() {
        return ProxySettings {
            http: env_http_plain,
            https: env_http,
            all: env_all,
            no_proxy: env_no,
        };
    }

    #[cfg(windows)]
    {
        const INTERNET_SETTINGS: &str =
            r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
        if wininet_reg::read_hkcu_dword(INTERNET_SETTINGS, "ProxyEnable") == Some(1) {
            if let Some(server) = wininet_reg::read_hkcu_string(INTERNET_SETTINGS, "ProxyServer") {
                let (http, https, all) = parse_wininet_proxy_server(&server);
                let win_no = wininet_reg::read_hkcu_string(INTERNET_SETTINGS, "ProxyOverride")
                    .and_then(|s| normalize_wininet_proxy_override(&s));
                return ProxySettings {
                    http,
                    https,
                    all,
                    no_proxy: env_no.or(win_no),
                };
            }
        }
    }

    ProxySettings {
        no_proxy: env_no,
        ..ProxySettings::default()
    }
}

fn env_non_empty(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

#[cfg(windows)]
mod wininet_reg {
    use windows_sys::Win32::Foundation::ERROR_SUCCESS;
    use windows_sys::Win32::System::Registry::{
        RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RRF_RT_REG_SZ,
    };

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    pub fn read_hkcu_dword(subkey: &str, value_name: &str) -> Option<u32> {
        let subkey_w = to_wide_null(subkey);
        let val_w = to_wide_null(value_name);
        let mut data: u32 = 0;
        let mut size: u32 = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey_w.as_ptr(),
                val_w.as_ptr(),
                RRF_RT_REG_DWORD,
                std::ptr::null_mut(),
                (&mut data as *mut u32).cast::<core::ffi::c_void>(),
                &mut size,
            )
        };
        if status == ERROR_SUCCESS {
            Some(data)
        } else {
            None
        }
    }

    pub fn read_hkcu_string(subkey: &str, value_name: &str) -> Option<String> {
        let subkey_w = to_wide_null(subkey);
        let val_w = to_wide_null(value_name);
        let mut size: u32 = 0;
        let status = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey_w.as_ptr(),
                val_w.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                &mut size,
            )
        };
        if status != ERROR_SUCCESS || size == 0 {
            return None;
        }
        let len_u16 = (size as usize).div_ceil(2);
        let mut buf = vec![0u16; len_u16];
        let status2 = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                subkey_w.as_ptr(),
                val_w.as_ptr(),
                RRF_RT_REG_SZ,
                std::ptr::null_mut(),
                buf.as_mut_ptr().cast::<core::ffi::c_void>(),
                &mut size,
            )
        };
        if status2 != ERROR_SUCCESS {
            return None;
        }
        let actual_u16 = (size as usize) / 2;
        let slice = &buf[..actual_u16.min(buf.len())];
        let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        Some(String::from_utf16_lossy(&slice[..end]))
    }
}

fn parse_allow_cidrs(req_cidrs: Option<&str>) -> Result<Vec<IpCidr>, String> {
    let mut cidrs = Vec::new();
    if let Ok(env_val) = std::env::var(ENV_ALLOW_CIDRS) {
        for token in env_val.split([',', ';', ' ']) {
            let t = token.trim();
            if !t.is_empty() {
                cidrs.push(IpCidr::parse(t)?);
            }
        }
    }
    if let Some(req_val) = req_cidrs {
        for token in req_val.split([',', ';', ' ']) {
            let t = token.trim();
            if !t.is_empty() {
                cidrs.push(IpCidr::parse(t)?);
            }
        }
    }
    Ok(cidrs)
}

/// Validate a target URL against SSRF guardrails, returning its resolved [`SocketAddr`] list
/// (failing closed on DNS errors or blocked private/metadata/loopback addresses).
pub fn validate_url_ssrf(
    url: &Url,
    policy: SsrfPolicy,
    allow_cidrs: &[IpCidr],
) -> Result<Vec<SocketAddr>, String> {
    let scheme = url.scheme();
    if scheme != "http" && scheme != "https" {
        return Err(format!("blocked non-HTTP(S) scheme '{scheme}'"));
    }

    let raw_host = url
        .host_str()
        .ok_or_else(|| "URL has no host".to_string())?;
    let clean_host = raw_host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase();
    if clean_host.is_empty() {
        return Err("URL host is empty".to_string());
    }

    if is_blocked_hostname(&clean_host, policy) {
        return Err(format!("blocked SSRF hostname '{clean_host}'"));
    }

    let port = url
        .port_or_known_default()
        .ok_or_else(|| "URL has unknown port".to_string())?;

    let addrs: Vec<SocketAddr> = if let Ok(ip) = clean_host.parse::<IpAddr>() {
        vec![SocketAddr::new(ip, port)]
    } else {
        let resolved: Vec<SocketAddr> = (clean_host.as_str(), port)
            .to_socket_addrs()
            .map_err(|e| format!("DNS resolution failed for '{clean_host}': {e}"))?
            .collect();
        if resolved.is_empty() {
            return Err(format!("DNS resolution returned no addresses for '{clean_host}'"));
        }
        resolved
    };

    for addr in &addrs {
        validate_ip_ssrf(addr.ip(), policy, allow_cidrs)?;
    }
    Ok(addrs)
}

fn is_blocked_hostname(host: &str, policy: SsrfPolicy) -> bool {
    if host == "metadata"
        || host == "metadata.google.internal"
        || host == "local"
        || host.ends_with(".local")
        || host == "internal"
        || host.ends_with(".internal")
    {
        return true;
    }
    if policy == SsrfPolicy::Strict && (host == "localhost" || host.ends_with(".localhost")) {
        return true;
    }
    false
}

fn validate_ip_ssrf(
    ip: IpAddr,
    policy: SsrfPolicy,
    allow_cidrs: &[IpCidr],
) -> Result<(), String> {
    match ip {
        IpAddr::V4(v4) => validate_v4_ssrf(v4, policy, allow_cidrs),
        IpAddr::V6(v6) => {
            if let Some(mapped_v4) = ipv6_to_ipv4_mapped(v6) {
                return validate_v4_ssrf(mapped_v4, policy, allow_cidrs);
            }
            validate_v6_ssrf(v6, policy, allow_cidrs)
        }
    }
}

fn validate_v4_ssrf(
    v4: Ipv4Addr,
    policy: SsrfPolicy,
    allow_cidrs: &[IpCidr],
) -> Result<(), String> {
    let o = v4.octets();
    if o[0] == 127 {
        return match policy {
            SsrfPolicy::LoopbackOnly => Ok(()),
            SsrfPolicy::Strict => Err(format!("blocked loopback IPv4 {v4} under strict policy")),
        };
    }

    // Always block unspecified, link-local/IMDS, multicast, and reserved/broadcast.
    if o[0] == 0 {
        return Err(format!("blocked unspecified IPv4 {v4}"));
    }
    if o[0] == 169 && o[1] == 254 {
        return Err(format!("blocked link-local / IMDS IPv4 {v4}"));
    }
    if o[0] >= 224 {
        return Err(format!("blocked multicast/reserved IPv4 {v4}"));
    }

    if policy == SsrfPolicy::LoopbackOnly
        && allow_cidrs.iter().any(|c| c.contains(IpAddr::V4(v4)))
    {
        return Ok(());
    }

    if o[0] == 10
        || (o[0] == 100 && (o[1] & 0xC0) == 64)
        || (o[0] == 172 && (16..=31).contains(&o[1]))
        || (o[0] == 192 && o[1] == 168)
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
    {
        return Err(format!("blocked private/CGNAT IPv4 {v4}"));
    }

    Ok(())
}

fn validate_v6_ssrf(
    v6: Ipv6Addr,
    policy: SsrfPolicy,
    allow_cidrs: &[IpCidr],
) -> Result<(), String> {
    if v6.is_loopback() {
        return match policy {
            SsrfPolicy::LoopbackOnly => Ok(()),
            SsrfPolicy::Strict => Err(format!("blocked loopback IPv6 {v6} under strict policy")),
        };
    }
    if v6.is_unspecified() {
        return Err(format!("blocked unspecified IPv6 {v6}"));
    }
    let seg = v6.segments();
    if (seg[0] >> 8) == 0xff {
        return Err(format!("blocked multicast IPv6 {v6}"));
    }
    if (seg[0] & 0xffc0) == 0xfe80 {
        return Err(format!("blocked link-local IPv6 {v6}"));
    }
    if (seg[0] & 0xffc0) == 0xfec0 {
        return Err(format!("blocked site-local IPv6 {v6}"));
    }
    if seg[0] == 0x2001 && seg[1] == 0x0002 && seg[2] == 0 {
        return Err(format!("blocked benchmarking IPv6 {v6}"));
    }

    // Check embedded IPv4 transition mechanisms (NAT64, 6to4, Teredo, deprecated IPv4-compat).
    if (seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2..6] == [0, 0, 0, 0])
        || (seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2] == 0x0001)
    {
        let embedded = ipv4_from_u16_pair(seg[6], seg[7]);
        validate_v4_ssrf(embedded, policy, allow_cidrs)?;
    } else if seg[0] == 0x2002 {
        let embedded = ipv4_from_u16_pair(seg[1], seg[2]);
        validate_v4_ssrf(embedded, policy, allow_cidrs)?;
    } else if seg[0] == 0x2001 && seg[1] == 0x0000 {
        let server = ipv4_from_u16_pair(seg[2], seg[3]);
        let client = ipv4_from_u16_pair(!seg[6], !seg[7]);
        validate_v4_ssrf(server, policy, allow_cidrs)?;
        validate_v4_ssrf(client, policy, allow_cidrs)?;
    } else if seg[0..6] == [0, 0, 0, 0, 0, 0] {
        let embedded = ipv4_from_u16_pair(seg[6], seg[7]);
        validate_v4_ssrf(embedded, policy, allow_cidrs)?;
    }

    if policy == SsrfPolicy::LoopbackOnly
        && allow_cidrs.iter().any(|c| c.contains(IpAddr::V6(v6)))
    {
        return Ok(());
    }

    if (seg[0] & 0xfe00) == 0xfc00 {
        return Err(format!("blocked ULA IPv6 {v6}"));
    }

    Ok(())
}

fn ipv6_to_ipv4_mapped(v6: Ipv6Addr) -> Option<Ipv4Addr> {
    let seg = v6.segments();
    if seg[0] == 0 && seg[1] == 0 && seg[2] == 0 && seg[3] == 0 && seg[4] == 0 && seg[5] == 0xffff {
        Some(ipv4_from_u16_pair(seg[6], seg[7]))
    } else {
        None
    }
}

fn ipv4_from_u16_pair(hi: u16, lo: u16) -> Ipv4Addr {
    Ipv4Addr::new((hi >> 8) as u8, hi as u8, (lo >> 8) as u8, lo as u8)
}

fn is_loopback_target(url: &Url, resolved: &[SocketAddr]) -> bool {
    let host = url
        .host_str()
        .unwrap_or("")
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    host == "localhost"
        || host.ends_with(".localhost")
        || resolved.iter().any(|a| a.ip().is_loopback())
}

fn host_matches_no_proxy(url: &Url, no_proxy: Option<&str>) -> bool {
    let Some(list) = no_proxy else {
        return false;
    };
    let host = url
        .host_str()
        .unwrap_or("")
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    for raw_entry in list.split([',', ';']) {
        let entry = raw_entry.trim().to_ascii_lowercase();
        if entry.is_empty() {
            continue;
        }
        if entry == "*" {
            return true;
        }
        let pattern = entry.split(':').next().unwrap_or(&entry);
        let pattern_trimmed = pattern.trim_start_matches('.');
        if host == pattern_trimmed || host.ends_with(&format!(".{pattern_trimmed}")) {
            return true;
        }
    }
    false
}

fn same_origin(a: &Url, b: &Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str().map(str::to_ascii_lowercase) == b.host_str().map(str::to_ascii_lowercase)
        && a.port_or_known_default() == b.port_or_known_default()
}

fn default_web_cache_root() -> PathBuf {
    default_db_path()
        .parent()
        .map(|p| p.join("cache"))
        .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-cache"))
}

/// Fetch, validate, distill, cache, and render a web URL using the default cache directory.
pub fn execute_web_fetch(
    engine: Option<&ContextEngine>,
    req: &WebFetchRequest,
) -> Result<WebFetchResponse, String> {
    let cache_dir = default_web_cache_root();
    execute_web_fetch_with_cache_dir(engine, req, &cache_dir)
}

/// Fetch, validate, distill, cache, and render a web URL using an explicit `cache_dir`.
pub fn execute_web_fetch_with_cache_dir(
    engine: Option<&ContextEngine>,
    req: &WebFetchRequest,
    cache_dir: &Path,
) -> Result<WebFetchResponse, String> {
    let parsed_url =
        Url::parse(req.url.trim()).map_err(|e| format!("invalid URL '{}': {e}", req.url))?;
    let allow_cidrs = parse_allow_cidrs(req.allow_cidrs.as_deref())?;
    let mode = resolve_request_mode(req)?;
    let max_bytes = req
        .max_bytes
        .unwrap_or(DEFAULT_FETCH_MAX_BYTES)
        .clamp(MIN_FETCH_MAX_BYTES, MAX_FETCH_MAX_BYTES);

    let cache_key = sha256_hex(parsed_url.as_str());
    let now = now_unix_secs();

    let mut cached_entry = if !req.fresh {
        load_cached_record(cache_dir, &cache_key)
    } else {
        None
    };

    if let Some(ref mut entry) = cached_entry {
        if !entry.structure.applies_to(&entry.distilled_text) {
            entry.structure = CachedStructure::build(&entry.distilled_text, None);
        }
        if now.saturating_sub(entry.fetched_at_unix) < CACHE_TTL_SECS {
            return build_response(engine, req, mode, max_bytes, entry, true, false);
        }
    }

    let if_none_match = cached_entry.as_ref().and_then(|e| e.etag.as_deref());
    let fetch_outcome = fetch_with_redirects(&parsed_url, &allow_cidrs, if_none_match)?;

    match fetch_outcome {
        FetchOutcome::NotModified => {
            let mut entry = cached_entry.ok_or_else(|| {
                "unexpected 304 Not Modified without cached entry".to_string()
            })?;
            entry.fetched_at_unix = now;
            if !entry.structure.applies_to(&entry.distilled_text) {
                entry.structure = CachedStructure::build(&entry.distilled_text, None);
            }
            store_cached_record(cache_dir, &cache_key, &entry);
            build_response(engine, req, mode, max_bytes, &entry, true, true)
        }
        FetchOutcome::Fetched(record) => {
            store_cached_record(cache_dir, &cache_key, &record);
            build_response(engine, req, mode, max_bytes, &record, false, false)
        }
    }
}

fn resolve_request_mode(req: &WebFetchRequest) -> Result<WebFetchMode, String> {
    if let Some(ref m) = req.mode {
        return WebFetchMode::parse(m);
    }
    if req.query.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return Ok(WebFetchMode::Query);
    }
    if req.section.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return Ok(WebFetchMode::Section);
    }
    if req.find.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return Ok(WebFetchMode::Find);
    }
    if req.lines.as_deref().is_some_and(|s| !s.trim().is_empty()) {
        return Ok(WebFetchMode::Lines);
    }
    Ok(WebFetchMode::Map)
}

enum FetchOutcome {
    NotModified,
    Fetched(CachedWebRecord),
}

fn fetch_with_redirects(
    initial_url: &Url,
    allow_cidrs: &[IpCidr],
    if_none_match: Option<&str>,
) -> Result<FetchOutcome, String> {
    let proxy_cfg = resolve_proxy_settings();
    let mut current_url = initial_url.clone();
    let mut policy = SsrfPolicy::LoopbackOnly;

    for hop in 0..=MAX_REDIRECTS {
        let resolved_addrs = validate_url_ssrf(&current_url, policy, allow_cidrs)?;
        let client = build_hop_client(&current_url, &resolved_addrs, &proxy_cfg)?;

        let mut request = client
            .get(current_url.clone())
            .header(USER_AGENT, FETCH_USER_AGENT);
        if hop == 0 {
            if let Some(etag) = if_none_match {
                request = request.header(IF_NONE_MATCH, etag);
            }
        }

        let resp = request
            .send()
            .map_err(|e| format!("HTTP request failed for '{}': {e}", current_url))?;
        let status = resp.status();

        if status == StatusCode::NOT_MODIFIED && hop == 0 && if_none_match.is_some() {
            return Ok(FetchOutcome::NotModified);
        }

        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err(format!(
                    "exceeded maximum of {MAX_REDIRECTS} HTTP redirects"
                ));
            }
            let loc = resp
                .headers()
                .get(LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| format!("redirect status {status} missing Location header"))?;
            let next_url = current_url
                .join(loc)
                .map_err(|e| format!("invalid redirect Location '{loc}': {e}"))?;
            if !same_origin(&current_url, &next_url) {
                policy = SsrfPolicy::Strict;
            }
            current_url = next_url;
            continue;
        }

        if !status.is_success() {
            return Err(format!("HTTP error {status} fetching '{current_url}'"));
        }

        let content_type = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("text/plain")
            .to_string();
        let etag = resp
            .headers()
            .get(ETAG)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);

        if let Some(cl) = resp.content_length() {
            if cl as usize > MAX_TEXT_BODY_BYTES {
                return Err(format!(
                    "response Content-Length ({cl} bytes) exceeds 2 MiB limit"
                ));
            }
        }

        let mut buf = Vec::new();
        let mut reader = resp.take((MAX_TEXT_BODY_BYTES + 1) as u64);
        reader
            .read_to_end(&mut buf)
            .map_err(|e| format!("failed reading HTTP body: {e}"))?;
        if buf.len() > MAX_TEXT_BODY_BYTES {
            return Err("response body exceeds 2 MiB limit".to_string());
        }

        let raw_bytes = buf.len();
        let decoded = decode_text_payload(&buf, &content_type)?;
        let is_html = is_html_payload(&content_type, &decoded);
        let (distilled_text, kind_hint) = if is_html {
            (html_to_markdown(&decoded), Some("markdown"))
        } else {
            (decoded, Some(content_type.as_str()))
        };
        let structure = CachedStructure::build(&distilled_text, kind_hint);

        return Ok(FetchOutcome::Fetched(CachedWebRecord {
            url: initial_url.to_string(),
            final_url: current_url.to_string(),
            status: status.as_u16(),
            content_type,
            etag,
            fetched_at_unix: now_unix_secs(),
            raw_bytes,
            distilled_text,
            structure,
        }));
    }

    Err("redirect loop terminated unexpectedly".to_string())
}

fn build_hop_client(
    url: &Url,
    resolved_addrs: &[SocketAddr],
    proxy_cfg: &ProxySettings,
) -> Result<reqwest::blocking::Client, String> {
    let mut builder = reqwest::blocking::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .timeout(TOTAL_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none());

    let bypass = is_loopback_target(url, resolved_addrs)
        || host_matches_no_proxy(url, proxy_cfg.no_proxy.as_deref());

    let proxy_url_opt = if bypass {
        None
    } else {
        match url.scheme() {
            "https" => proxy_cfg.https.as_deref().or(proxy_cfg.all.as_deref()),
            _ => proxy_cfg.http.as_deref().or(proxy_cfg.all.as_deref()),
        }
    };

    if let Some(proxy_url) = proxy_url_opt {
        let mut proxy = match url.scheme() {
            "https" => Proxy::https(proxy_url),
            _ => Proxy::http(proxy_url),
        }
        .map_err(|e| format!("invalid proxy URL '{proxy_url}': {e}"))?;
        if let Some(ref np) = proxy_cfg.no_proxy {
            proxy = proxy.no_proxy(NoProxy::from_string(np));
        }
        builder = builder.proxy(proxy);
    } else {
        builder = builder.no_proxy();
        if let Some(host) = url.host_str() {
            let clean_host = host.trim_start_matches('[').trim_end_matches(']');
            if clean_host.parse::<IpAddr>().is_err() && !resolved_addrs.is_empty() {
                builder = builder.resolve_to_addrs(clean_host, resolved_addrs);
            }
        }
    }

    builder
        .build()
        .map_err(|e| format!("failed to build HTTP client: {e}"))
}

fn decode_text_payload(buf: &[u8], content_type: &str) -> Result<String, String> {
    let has_utf16_bom = buf.starts_with(&[0xFF, 0xFE]) || buf.starts_with(&[0xFE, 0xFF]);
    if !has_utf16_bom {
        let sample_len = buf.len().min(8192);
        if memchr::memchr(0, &buf[..sample_len]).is_some() {
            return Err("refusing binary payload containing NUL bytes".to_string());
        }
    }

    if let Some((enc, bom_len)) = encoding_rs::Encoding::for_bom(buf) {
        let (decoded, _, _) = enc.decode(&buf[bom_len..]);
        return Ok(decoded.into_owned());
    }

    if let Some(charset) = extract_charset(content_type) {
        if let Some(enc) = encoding_rs::Encoding::for_label(charset.as_bytes()) {
            let (decoded, _, _) = enc.decode(buf);
            return Ok(decoded.into_owned());
        }
    }

    match std::str::from_utf8(buf) {
        Ok(s) => Ok(s.to_string()),
        Err(_) => {
            let (decoded, _, _) = encoding_rs::WINDOWS_1252.decode(buf);
            Ok(decoded.into_owned())
        }
    }
}

fn extract_charset(content_type: &str) -> Option<&str> {
    for part in content_type.split(';').skip(1) {
        let trimmed = part.trim();
        if let Some((k, v)) = trimmed.split_once('=') {
            if k.trim().eq_ignore_ascii_case("charset") {
                return Some(v.trim().trim_matches('"').trim_matches('\''));
            }
        }
    }
    None
}

fn is_html_payload(content_type: &str, decoded: &str) -> bool {
    let ct = content_type.to_ascii_lowercase();
    if ct.contains("text/html") || ct.contains("application/xhtml+xml") {
        return true;
    }
    if ct.contains("json") || ct.contains("markdown") || ct.contains("javascript") {
        return false;
    }
    let head = slice_utf8_prefix(decoded.trim_start(), 256).to_ascii_lowercase();
    head.starts_with("<!doctype html") || head.starts_with("<html")
}

fn build_response(
    engine: Option<&ContextEngine>,
    req: &WebFetchRequest,
    mode: WebFetchMode,
    max_bytes: usize,
    record: &CachedWebRecord,
    cache_hit: bool,
    not_modified_304: bool,
) -> Result<WebFetchResponse, String> {
    let reserve_ccr = usize::from(engine.is_some()) * 26;
    let render_budget = max_bytes.saturating_sub(reserve_ccr).max(64);
    let rendered = render_by_mode(mode, req, record, render_budget)?;

    let mut ccr_hash = None;
    let mut final_text = rendered;

    if let Some(eng) = engine {
        let needs_ccr = !record.distilled_text.is_empty()
            && (final_text.len() < record.distilled_text.len() || mode != WebFetchMode::Raw);
        if needs_ccr {
            let preview = truncate_fence_safe(&final_text, 400);
            if let Ok(hash) = eng.ccr().put(
                &record.distilled_text,
                &preview,
                "smart_web_fetch",
                &record.final_url,
            ) {
                let marker = format!("\n<<ccr:{hash}>>");
                if final_text.len() + marker.len() <= max_bytes {
                    final_text.push_str(&marker);
                    ccr_hash = Some(hash);
                } else if max_bytes > marker.len() {
                    let trimmed = truncate_fence_safe(&final_text, max_bytes - marker.len());
                    final_text = format!("{trimmed}{marker}");
                    ccr_hash = Some(hash);
                }
            }
        }
    }

    if final_text.len() > max_bytes {
        final_text = truncate_fence_safe(&final_text, max_bytes);
    }

    Ok(WebFetchResponse {
        url: record.url.clone(),
        final_url: record.final_url.clone(),
        status: record.status,
        content_type: record.content_type.clone(),
        doc_kind: record.structure.kind.as_str().to_string(),
        raw_bytes: record.raw_bytes,
        output_bytes: final_text.len(),
        cache_hit,
        not_modified_304,
        ccr_hash,
        text: final_text,
    })
}

fn render_by_mode(
    mode: WebFetchMode,
    req: &WebFetchRequest,
    record: &CachedWebRecord,
    budget: usize,
) -> Result<String, String> {
    let text = &record.distilled_text;
    let structure = &record.structure;
    match mode {
        WebFetchMode::Map => Ok(render_structural_map(text, structure, budget)),
        WebFetchMode::Query => {
            let q = req
                .query
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "mode 'query' requires a non-empty 'query' parameter".to_string())?;
            Ok(query_bm25(text, structure, q, budget))
        }
        WebFetchMode::Section => {
            let sec = req
                .section
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "mode 'section' requires a non-empty 'section' parameter".to_string()
                })?;
            Ok(extract_section(text, structure, sec, budget))
        }
        WebFetchMode::Find => {
            let pat = req
                .find
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "mode 'find' requires a non-empty 'find' parameter".to_string())?;
            Ok(find_matches(text, structure, pat, budget))
        }
        WebFetchMode::Lines => {
            let range = req
                .lines
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "mode 'lines' requires a non-empty 'lines' parameter".to_string())?;
            slice_lines(text, range, budget)
        }
        WebFetchMode::Raw => Ok(truncate_fence_safe(text, budget)),
    }
}

fn web_cache_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("web")
}

fn load_cached_record(cache_dir: &Path, key: &str) -> Option<CachedWebRecord> {
    if let Some(hit) = global_ram_cache().lock().get(cache_dir, key) {
        return Some(hit);
    }
    let path = web_cache_dir(cache_dir).join(format!("{key}.json"));
    let bytes = fs::read(path).ok()?;
    let record: CachedWebRecord = serde_json::from_slice(&bytes).ok()?;
    global_ram_cache().lock().put(cache_dir, key, record.clone());
    Some(record)
}

fn store_cached_record(cache_dir: &Path, key: &str, record: &CachedWebRecord) {
    global_ram_cache().lock().put(cache_dir, key, record.clone());
    let dir = web_cache_dir(cache_dir);
    if fs::create_dir_all(&dir).is_err() {
        return;
    }
    let Ok(payload) = serde_json::to_vec(record) else {
        return;
    };
    let final_path = dir.join(format!("{key}.json"));
    let tmp_path = dir.join(format!("{key}.json.tmp.{}", std::process::id()));
    if fs::write(&tmp_path, &payload).is_ok() {
        if fs::rename(&tmp_path, &final_path).is_err() {
            let _ = fs::remove_file(&final_path);
            let _ = fs::rename(&tmp_path, &final_path);
        }
        gc_disk_cache(&dir);
    }
}

fn gc_disk_cache(web_dir: &Path) {
    let Ok(entries) = fs::read_dir(web_dir) else {
        return;
    };
    let mut files: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total_bytes: u64 = 0;

    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let len = meta.len();
        let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        total_bytes += len;
        files.push((path, len, mtime));
    }

    if total_bytes <= DISK_CACHE_MAX_BYTES {
        return;
    }

    files.sort_by_key(|(_, _, mtime)| *mtime);
    for (path, len, _) in files {
        if total_bytes <= DISK_CACHE_MAX_BYTES {
            break;
        }
        if fs::remove_file(path).is_ok() {
            total_bytes = total_bytes.saturating_sub(len);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use tempfile::TempDir;

    #[test]
    fn ssrf_policy_enforces_loopback_strict_and_allow_cidrs() {
        let allow = vec![IpCidr::parse("10.0.0.0/8").unwrap()];

        let loopback_ip = Url::parse("http://127.0.0.1:8080/health").unwrap();
        assert!(validate_url_ssrf(&loopback_ip, SsrfPolicy::LoopbackOnly, &[]).is_ok());
        assert!(validate_url_ssrf(&loopback_ip, SsrfPolicy::Strict, &[]).is_err());

        let imds = Url::parse("http://169.254.169.254/latest/meta-data/").unwrap();
        assert!(validate_url_ssrf(&imds, SsrfPolicy::LoopbackOnly, &allow).is_err());
        assert!(validate_url_ssrf(&imds, SsrfPolicy::Strict, &allow).is_err());

        let rfc1918 = Url::parse("http://10.0.0.1/api").unwrap();
        assert!(validate_url_ssrf(&rfc1918, SsrfPolicy::LoopbackOnly, &[]).is_err());
        assert!(validate_url_ssrf(&rfc1918, SsrfPolicy::LoopbackOnly, &allow).is_ok());
        assert!(validate_url_ssrf(&rfc1918, SsrfPolicy::Strict, &allow).is_err());

        let cgnat = Url::parse("http://100.64.0.1/").unwrap();
        assert!(validate_url_ssrf(&cgnat, SsrfPolicy::LoopbackOnly, &[]).is_err());
        assert!(validate_url_ssrf(&cgnat, SsrfPolicy::Strict, &[]).is_err());

        let mapped = Url::parse("http://[::ffff:169.254.169.254]/").unwrap();
        assert!(validate_url_ssrf(&mapped, SsrfPolicy::LoopbackOnly, &[]).is_err());
        assert!(validate_url_ssrf(&mapped, SsrfPolicy::Strict, &[]).is_err());

        let ula = Url::parse("http://[fc00::1]/").unwrap();
        assert!(validate_url_ssrf(&ula, SsrfPolicy::LoopbackOnly, &[]).is_err());
        assert!(validate_url_ssrf(&ula, SsrfPolicy::Strict, &[]).is_err());

        let internal = Url::parse("https://service.internal/config").unwrap();
        assert!(validate_url_ssrf(&internal, SsrfPolicy::LoopbackOnly, &[]).is_err());
        assert!(validate_url_ssrf(&internal, SsrfPolicy::Strict, &[]).is_err());

        let file_scheme = Url::parse("file:///etc/passwd").unwrap();
        assert!(validate_url_ssrf(&file_scheme, SsrfPolicy::LoopbackOnly, &[]).is_err());
    }

    #[test]
    fn wininet_proxy_parser_handles_single_and_per_protocol_rules() {
        let (h, s, a) = parse_wininet_proxy_server("proxy.corp.local:8080");
        assert_eq!(h, None);
        assert_eq!(s, None);
        assert_eq!(a.as_deref(), Some("http://proxy.corp.local:8080"));

        let (h2, s2, a2) =
            parse_wininet_proxy_server("http=127.0.0.1:8888;https=https://sec.proxy:8443;socks=127.0.0.1:1080");
        assert_eq!(h2.as_deref(), Some("http://127.0.0.1:8888"));
        assert_eq!(s2.as_deref(), Some("https://sec.proxy:8443"));
        assert_eq!(a2.as_deref(), Some("socks5://127.0.0.1:1080"));

        let no_proxy = normalize_wininet_proxy_override("*.internal;10.*;<local>").unwrap();
        assert!(no_proxy.contains("*.internal"));
        assert!(no_proxy.contains("localhost,127.0.0.1,[::1]"));
    }

    fn spawn_http_once(
        handler: impl FnOnce(&str, &str) -> String + Send + 'static,
    ) -> (u16, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut req_line = String::new();
            let _ = reader.read_line(&mut req_line);
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                headers.push_str(&line);
            }
            let resp = handler(&req_line, &headers);
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        });
        (port, handle)
    }

    #[test]
    fn live_http_fetch_distills_caches_revalidates_304_and_blocks_cross_origin_redirects() {
        let html_body = r#"<html><body>
          <nav>Top Nav</nav>
          <main>
            <h1>Kite Fetch Docs</h1>
            <p>Overview of structural web distillation.</p>
            <h2>Limits</h2>
            <p>Maximum payload body size is 2 MiB and cache TTL is 3600 seconds.</p>
            <h2>Examples</h2>
            <pre><code class="language-bash">kite ctx tool fetch https://example.com</code></pre>
          </main>
        </body></html>"#;

        let body_clone = html_body.to_string();
        let (port, server) = spawn_http_once(move |_, _| {
            format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nETag: \"v1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body_clone.len(),
                body_clone
            )
        });

        let tmp = TempDir::new().unwrap();
        let engine = ContextEngine::open_in_memory().unwrap();
        let url = format!("http://127.0.0.1:{port}/docs");

        // 1. Live fetch -> HTML to Markdown structural map + CCR spillover
        let map_res = execute_web_fetch_with_cache_dir(
            Some(&engine),
            &WebFetchRequest {
                url: url.clone(),
                mode: Some("map".to_string()),
                max_bytes: Some(500),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap();
        assert_eq!(map_res.status, 200);
        assert_eq!(map_res.doc_kind, "markdown");
        assert!(!map_res.cache_hit);
        assert!(!map_res.not_modified_304);
        assert!(map_res.text.contains("Kite Fetch Docs"));
        assert!(map_res.text.contains("[## Limits]"));
        assert!(map_res.output_bytes <= 500);
        let ccr_hash = map_res.ccr_hash.expect("expected CCR hash");
        assert!(map_res.text.contains(&format!("<<ccr:{ccr_hash}>>")));
        assert!(engine.ccr().retrieve(&ccr_hash).unwrap().original_text.contains("2 MiB"));

        server.join().unwrap();

        // 2. Warm cache hit for query, section, find, lines (server is dead!)
        let q_res = execute_web_fetch_with_cache_dir(
            None,
            &WebFetchRequest {
                url: url.clone(),
                mode: Some("query".to_string()),
                query: Some("3600 seconds payload".to_string()),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap();
        assert!(q_res.cache_hit);
        assert!(q_res.text.contains("2 MiB"));

        let s_res = execute_web_fetch_with_cache_dir(
            None,
            &WebFetchRequest {
                url: url.clone(),
                mode: Some("section".to_string()),
                section: Some("Examples".to_string()),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap();
        assert!(s_res.cache_hit);
        assert!(s_res.text.contains("kite ctx tool fetch"));

        let f_res = execute_web_fetch_with_cache_dir(
            None,
            &WebFetchRequest {
                url: url.clone(),
                mode: Some("find".to_string()),
                find: Some("3600".to_string()),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap();
        assert!(f_res.text.contains("[Kite Fetch Docs > Limits]"));

        let l_res = execute_web_fetch_with_cache_dir(
            None,
            &WebFetchRequest {
                url: url.clone(),
                mode: Some("lines".to_string()),
                lines: Some("1-3".to_string()),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap();
        assert!(l_res.text.contains("L1: # Kite Fetch Docs"));

        // 3. Expire cached timestamp and verify ETag If-None-Match -> 304 Not Modified
        let cache_key = sha256_hex(&url);
        let disk_path = tmp.path().join("web").join(format!("{cache_key}.json"));
        let mut disk_rec: CachedWebRecord =
            serde_json::from_slice(&fs::read(&disk_path).unwrap()).unwrap();
        disk_rec.fetched_at_unix = 1;
        fs::write(&disk_path, serde_json::to_vec(&disk_rec).unwrap()).unwrap();
        {
            let mut ram = global_ram_cache().lock();
            ram.entries.remove(&(tmp.path().to_path_buf(), cache_key));
        }

        let listener_304 = TcpListener::bind("127.0.0.1:0").unwrap();
        let port_304 = listener_304.local_addr().unwrap().port();
        // Store a fresh expired record pointing at port_304 so URL matches listener
        let url_304 = format!("http://127.0.0.1:{port_304}/docs");
        let key_304 = sha256_hex(&url_304);
        let mut rec_304 = disk_rec;
        rec_304.url = url_304.clone();
        rec_304.final_url = url_304.clone();
        fs::write(
            tmp.path().join("web").join(format!("{key_304}.json")),
            serde_json::to_vec(&rec_304).unwrap(),
        )
        .unwrap();

        let srv_304 = std::thread::spawn(move || {
            let (mut stream, _) = listener_304.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut headers = String::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" || line == "\n" {
                    break;
                }
                headers.push_str(&line);
            }
            assert!(headers.to_ascii_lowercase().contains("if-none-match: \"v1\""));
            let _ = stream.write_all(b"HTTP/1.1 304 Not Modified\r\nConnection: close\r\n\r\n");
            let _ = stream.flush();
        });

        let reval_res = execute_web_fetch_with_cache_dir(
            None,
            &WebFetchRequest {
                url: url_304,
                mode: Some("section".to_string()),
                section: Some("Limits".to_string()),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap();
        srv_304.join().unwrap();
        assert!(reval_res.cache_hit);
        assert!(reval_res.not_modified_304);
        assert!(reval_res.text.contains("3600 seconds"));

        // 4. Cross-origin redirect escalates to Strict and blocks loopback target
        let (target_port, _target_guard) = spawn_http_once(|_, _| {
            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string()
        });
        let (redir_port, redir_srv) = spawn_http_once(move |_, _| {
            format!(
                "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{target_port}/secret\r\nConnection: close\r\n\r\n"
            )
        });
        let redir_err = execute_web_fetch_with_cache_dir(
            None,
            &WebFetchRequest {
                url: format!("http://127.0.0.1:{redir_port}/start"),
                ..Default::default()
            },
            tmp.path(),
        )
        .unwrap_err();
        redir_srv.join().unwrap();
        assert!(redir_err.contains("strict policy"));
    }
}
