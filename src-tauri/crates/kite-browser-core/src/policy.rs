use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::PathBuf;
use std::str::FromStr;
use std::sync::OnceLock;

pub use crate::policy_approvals::{
    cancel_pending_approval, cancel_pending_approval_if_orphaned, canonical_domain_rule_hint,
    consume_session_approval, enqueue_approval, enqueue_approval_coalesced,
    find_highest_priority_rule, is_apex_www_pair, is_session_approved, list_pending_approvals,
    match_rule_specificity, resolve_pending_approval, rule_matches, strip_www_apex,
    RuleSpecificity, ALLOW_ONCE_TTL,
};
#[cfg(test)]
pub use crate::policy_approvals::{
    clear_approval_registry_for_tests, expire_allow_once_for_tests,
};

const MAX_URL_LENGTH: usize = 2048;

const SENSITIVE_GOOGLE_SUBDOMAINS: &[&str] = &[
    "mail.google.com",
    "docs.google.com",
    "drive.google.com",
    "calendar.google.com",
    "chat.google.com",
    "contacts.google.com",
    "photos.google.com",
    "meet.google.com",
    "keep.google.com",
    "admin.google.com",
    "myaccount.google.com",
    "accounts.google.com",
    "console.cloud.google.com",
];

const IDP_DOMAINS: &[&str] = &[
    "accounts.google.com",
    "login.microsoftonline.com",
    "login.live.com",
    "appleid.apple.com",
    "auth0.com",
    "okta.com",
    "oktapreview.com",
    "onelogin.com",
    "duosecurity.com",
    "amazoncognito.com",
    "clerk.accounts.dev",
    "accounts.clerk.dev",
    "login.salesforce.com",
    "id.atlassian.com",
];

const PAYMENT_DOMAINS: &[&str] = &[
    "checkout.stripe.com",
    "pay.stripe.com",
    "buy.stripe.com",
    "js.stripe.com",
    "checkout.shopify.com",
    "shop.app",
    "pay.google.com",
    "checkout.paddle.com",
    "checkout.lemonsqueezy.com",
    "checkout.razorpay.com",
    "checkout.square.site",
    "secure.2checkout.com",
];

const CAPTCHA_DOMAINS: &[&str] = &[
    "challenges.cloudflare.com",
    "hcaptcha.com",
    "newassets.hcaptcha.com",
    "www.recaptcha.net",
    "recaptcha.net",
    "arkoselabs.com",
    "funcaptcha.com",
    "geetest.com",
];

const DANGEROUS_DOWNLOAD_EXTENSIONS: &[&str] = &[
    "exe", "msi", "bat", "cmd", "ps1", "vbs", "vbe", "js", "mjs", "jse", "hta", "scr", "com",
    "pif", "reg", "wsf", "wsh", "svg", "xhtml", "dll", "cpl", "lnk", "jar",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SensitivePageKind {
    SignIn,
    Payment,
    Captcha,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PolicyDecision {
    Allow,
    Ask {
        reason: String,
        rule_hint: String,
    },
    Deny {
        reason: String,
    },
    PauseForUser {
        kind: SensitivePageKind,
        reason: String,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum JsEvalPolicy {
    Ask,
    Allow,
    Deny,
}

impl Default for JsEvalPolicy {
    fn default() -> Self {
        Self::Ask
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DomainRule {
    pub pattern: String,
    pub decision: PolicyDecision,
}

fn default_true() -> bool {
    true
}

use crate::engine::{
    AgentBrowserEngine, BloodRuntimeConfig, BrowserEngineMode, LocalChromeConfig, TabDiscardPolicy,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserActuationPolicy {
    #[serde(default)]
    pub rules: Vec<DomainRule>,
    #[serde(default = "default_true")]
    pub auto_allow_discovered_loopback: bool,
    #[serde(default)]
    pub js_eval_policy: JsEvalPolicy,
    #[serde(default)]
    pub js_eval_allowed_domains: Vec<String>,
    #[serde(default)]
    pub allow_cross_origin_iframes: bool,
    #[serde(default)]
    pub download_rules: Vec<DomainRule>,
    #[serde(default)]
    pub download_dir: Option<String>,
    #[serde(default)]
    pub engine_mode: BrowserEngineMode,
    #[serde(default)]
    pub agent_engine: AgentBrowserEngine,
    #[serde(default)]
    pub blood_runtime: BloodRuntimeConfig,
    #[serde(default)]
    pub local_chrome: LocalChromeConfig,
    #[serde(default)]
    pub discard_policy: TabDiscardPolicy,
}

impl Default for BrowserActuationPolicy {
    fn default() -> Self {
        Self {
            rules: Vec::new(),
            auto_allow_discovered_loopback: true,
            js_eval_policy: JsEvalPolicy::Ask,
            js_eval_allowed_domains: Vec::new(),
            allow_cross_origin_iframes: false,
            download_rules: Vec::new(),
            download_dir: None,
            engine_mode: BrowserEngineMode::Webview2,
            agent_engine: AgentBrowserEngine::BuiltInIsolated,
            blood_runtime: BloodRuntimeConfig::default(),
            local_chrome: LocalChromeConfig::default(),
            discard_policy: TabDiscardPolicy::default(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalKind {
    Navigation,
    JsEval,
    Download,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalResolution {
    AllowOnce,
    AllowDomain,
    Deny,
}

impl ApprovalResolution {
    pub fn parse_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "allow_once" | "allowonce" | "once" => Some(Self::AllowOnce),
            "allow_domain" | "allowdomain" | "domain" | "always" => Some(Self::AllowDomain),
            "deny" | "reject" | "block" => Some(Self::Deny),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingBrowserApproval {
    pub id: String,
    pub kind: ApprovalKind,
    pub url: String,
    pub rule_hint: String,
    pub reason: String,
    pub surface_id: Option<String>,
    pub thread_id: Option<String>,
    pub created_at_ms: u64,
}

/// Parses an HTTP/HTTPS URL into `(scheme, normalized_host, port)`.
/// Rejects non-http(s) schemes, control/whitespace characters, userinfo (`@`), and invalid ports.
pub fn parse_origin_and_port(url: &str) -> Option<(String, String, u16)> {
    let raw = url.trim();
    if raw.is_empty()
        || raw.len() > MAX_URL_LENGTH
        || raw.chars().any(|c| c.is_control() || c.is_whitespace())
    {
        return None;
    }

    let (scheme, rest) = split_http_scheme(raw)?;
    let authority = rest.split(['/', '?', '#']).next()?;
    if authority.is_empty() || authority.contains('@') {
        return None;
    }

    let (host, port) = parse_host_and_port(authority, scheme)?;
    if host.is_empty() {
        return None;
    }
    Some((scheme.to_string(), host, port))
}

fn split_http_scheme(raw: &str) -> Option<(&'static str, &str)> {
    let idx = raw.find("://")?;
    let scheme = &raw[..idx];
    let rest = &raw[idx + 3..];
    if scheme.eq_ignore_ascii_case("https") {
        Some(("https", rest))
    } else if scheme.eq_ignore_ascii_case("http") {
        Some(("http", rest))
    } else {
        None
    }
}

fn parse_host_and_port(authority: &str, scheme: &str) -> Option<(String, u16)> {
    let default_port = if scheme == "https" { 443 } else { 80 };

    if let Some(after_bracket) = authority.strip_prefix('[') {
        let close = after_bracket.find(']')?;
        let ipv6_raw = &after_bracket[..close];
        let ipv6 = Ipv6Addr::from_str(ipv6_raw).ok()?;
        let remainder = &after_bracket[close + 1..];
        let port = if remainder.is_empty() {
            default_port
        } else if let Some(port_str) = remainder.strip_prefix(':') {
            parse_valid_port(port_str)?
        } else {
            return None;
        };
        return Some((ipv6.to_string(), port));
    }

    let mut parts = authority.split(':');
    let host_raw = parts.next()?;
    let port_opt = parts.next();
    if parts.next().is_some() {
        return None;
    }

    let port = match port_opt {
        Some(port_str) => parse_valid_port(port_str)?,
        None => default_port,
    };

    let normalized_host = normalize_host(host_raw);
    if normalized_host.is_empty() || normalized_host.contains(['[', ']']) {
        return None;
    }
    Some((normalized_host, port))
}

pub(crate) fn parse_valid_port(port_str: &str) -> Option<u16> {
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let port = port_str.parse::<u16>().ok()?;
    if port == 0 {
        return None;
    }
    Some(port)
}

pub(crate) fn normalize_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

/// Returns `true` when `host` identifies a local loopback address (`localhost`, `*.localhost`, `127.0.0.0/8`, `::1`).
pub fn is_loopback_host(host: &str) -> bool {
    let normalized = normalize_host(host);
    if normalized.is_empty() {
        return false;
    }
    if normalized == "localhost" || normalized.ends_with(".localhost") {
        return true;
    }
    if let Ok(v4) = Ipv4Addr::from_str(&normalized) {
        return v4.is_loopback();
    }
    if let Ok(v6) = Ipv6Addr::from_str(&normalized) {
        if v6.is_loopback() {
            return true;
        }
        if let Some(mapped) = v6.to_ipv4_mapped() {
            return mapped.is_loopback();
        }
    }
    false
}

/// Returns `true` for cloud metadata endpoints, link-local ranges, and unspecified addresses (`169.254.*`, `100.100.100.200`, `metadata.google.internal`, `0.0.0.0`).
pub fn is_ssrf_or_metadata_target(url: &str) -> bool {
    let raw = url.trim();
    if raw.is_empty() {
        return false;
    }

    let authority = match split_http_scheme(raw) {
        Some((_, rest)) => rest.split(['/', '?', '#']).next().unwrap_or(""),
        None => return false,
    };

    // Inspect the host even when userinfo (`@`) is present to prevent `localhost@169.254.169.254` bypasses.
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host_raw = if let Some(inner) = host_port.strip_prefix('[') {
        inner.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    let host = normalize_host(host_raw);
    if host.is_empty() {
        return false;
    }

    if host == "metadata.google.internal"
        || host.ends_with(".metadata.google.internal")
        || host == "metadata.goog"
        || host == "metadata.azure.internal"
        || host == "metadata"
        || host == "instance-data"
    {
        return true;
    }

    if let Some(v4) = parse_ipv4_flexible(&host) {
        return is_blocked_ipv4(v4);
    }

    if let Ok(v6) = Ipv6Addr::from_str(&host) {
        if v6.is_unspecified() {
            return true;
        }
        let segments = v6.segments();
        // Link-local fe80::/10
        if (segments[0] & 0xffc0) == 0xfe80 {
            return true;
        }
        // AWS IPv6 IMDS fd00:ec2::254
        if segments == [0xfd00, 0x0ec2, 0, 0, 0, 0, 0, 0x0254] {
            return true;
        }
        if let Some(mapped) = v6.to_ipv4_mapped() {
            return is_blocked_ipv4(mapped);
        }
        // Deprecated IPv4-compatible IPv6 (::a.b.c.d), excluding :: and ::1.
        if segments[0..6] == [0, 0, 0, 0, 0, 0] && !v6.is_unspecified() && !v6.is_loopback() {
            let compat = Ipv4Addr::from(((segments[6] as u32) << 16) | (segments[7] as u32));
            return is_blocked_ipv4(compat);
        }
    }

    false
}

fn is_blocked_ipv4(ip: Ipv4Addr) -> bool {
    let octets = ip.octets();
    // 169.254.0.0/16 (link-local / AWS/GCP/Azure IMDS)
    if ip.is_link_local() {
        return true;
    }
    // 100.100.100.200 (Alibaba Cloud metadata)
    if octets == [100, 100, 100, 200] {
        return true;
    }
    // 0.0.0.0/8 (unspecified network)
    if octets[0] == 0 {
        return true;
    }
    false
}

fn parse_inet_aton_part(part: &str) -> Option<u32> {
    if part.is_empty() {
        return None;
    }
    if let Some(hex) = part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
        if hex.is_empty() {
            return None;
        }
        u32::from_str_radix(hex, 16).ok()
    } else if part.len() > 1 && part.starts_with('0') {
        u32::from_str_radix(part, 8).ok()
    } else {
        part.parse::<u32>().ok()
    }
}

fn parse_ipv4_flexible(host: &str) -> Option<Ipv4Addr> {
    if let Ok(v4) = Ipv4Addr::from_str(host) {
        return Some(v4);
    }
    // Support POSIX inet_aton 1-part (a), 2-part (a.b), 3-part (a.b.c), and
    // 4-part (a.b.c.d) IPv4 forms with decimal, 0x hex, or 0 octal parts.
    let parts: Vec<&str> = host.split('.').collect();
    match parts.len() {
        1 => parse_inet_aton_part(parts[0]).map(Ipv4Addr::from),
        2 => {
            let a = parse_inet_aton_part(parts[0])?;
            let b = parse_inet_aton_part(parts[1])?;
            if a > 0xff || b > 0x00ff_ffff {
                return None;
            }
            Some(Ipv4Addr::from((a << 24) | b))
        }
        3 => {
            let a = parse_inet_aton_part(parts[0])?;
            let b = parse_inet_aton_part(parts[1])?;
            let c = parse_inet_aton_part(parts[2])?;
            if a > 0xff || b > 0xff || c > 0xffff {
                return None;
            }
            Some(Ipv4Addr::from((a << 24) | (b << 16) | c))
        }
        4 => {
            let mut octets = [0u8; 4];
            for (idx, part) in parts.iter().enumerate() {
                let val = parse_inet_aton_part(part)?;
                if val > 255 {
                    return None;
                }
                octets[idx] = val as u8;
            }
            Some(Ipv4Addr::from(octets))
        }
        _ => None,
    }
}

fn host_matches_suffix(host: &str, domain: &str) -> bool {
    host == domain || host.ends_with(&format!(".{domain}"))
}

/// Detects authentication (OAuth/SSO), payment, or CAPTCHA pages from URL, title, and AX text.
pub fn detect_sensitive_page(
    url: &str,
    title: Option<&str>,
    ax_text_hint: Option<&str>,
) -> Option<SensitivePageKind> {
    let (_, host, _) = parse_origin_and_port(url)?;
    let lower_url = url.to_ascii_lowercase();
    let lower_title = title.unwrap_or("").to_ascii_lowercase();
    let lower_ax = ax_text_hint.unwrap_or("").to_ascii_lowercase();
    let combined_text = format!("{lower_title}\n{lower_ax}");

    // 1. CAPTCHA / anti-bot gates
    if CAPTCHA_DOMAINS.iter().any(|d| host_matches_suffix(&host, d))
        || lower_url.contains("/captcha")
        || lower_url.contains("recaptcha")
        || lower_url.contains("hcaptcha")
        || lower_url.contains("turnstile")
        || combined_text.contains("verify you are human")
        || combined_text.contains("i am not a robot")
        || combined_text.contains("i'm not a robot")
        || combined_text.contains("complete the captcha")
        || combined_text.contains("cloudflare turnstile")
        || (combined_text.contains("just a moment") && combined_text.contains("cloudflare"))
    {
        return Some(SensitivePageKind::Captcha);
    }

    // 2. Payment processors & card collection
    let is_paypal_checkout =
        host_matches_suffix(&host, "paypal.com") && lower_url.contains("checkout");
    if PAYMENT_DOMAINS.iter().any(|d| host_matches_suffix(&host, d))
        || is_paypal_checkout
        || lower_url.contains("/checkout/pay")
        || lower_url.contains("/billing/payment")
        || lower_url.contains("/payment-method")
        || combined_text.contains("card number")
        || combined_text.contains("credit or debit card")
        || combined_text.contains("credit card")
        || combined_text.contains("security code") && combined_text.contains("expir")
        || combined_text.contains("cvv")
        || combined_text.contains("cvc")
    {
        return Some(SensitivePageKind::Payment);
    }

    // 3. Identity providers, OAuth/SSO, and MFA/auth gates
    let is_idp_host = IDP_DOMAINS.iter().any(|d| host_matches_suffix(&host, d))
        || host.starts_with("sso.")
        || host.starts_with("login.")
        || host.starts_with("auth.");
    let is_known_portal_auth = (host_matches_suffix(&host, "github.com")
        && (lower_url.contains("/login") || lower_url.contains("/sessions")))
        || (host_matches_suffix(&host, "gitlab.com") && lower_url.contains("/users/sign_in"))
        || (host_matches_suffix(&host, "discord.com") && lower_url.contains("/oauth2"))
        || (host_matches_suffix(&host, "slack.com") && lower_url.contains("/openid"))
        || (host_matches_suffix(&host, "paypal.com") && lower_url.contains("/signin"));
    let is_oauth_protocol = lower_url.contains("/oauth/authorize")
        || lower_url.contains("/oauth2/authorize")
        || lower_url.contains("/oauth2/v2/auth")
        || lower_url.contains("/login/oauth")
        || lower_url.contains("/openid-connect/auth")
        || lower_url.contains("/saml/sso")
        || lower_url.contains("/saml2/")
        || (lower_url.contains("client_id=") && lower_url.contains("redirect_uri="));
    let is_non_loopback_auth_path = !is_loopback_host(&host)
        && (lower_url.contains("/signin")
            || lower_url.contains("/sign-in")
            || lower_url.contains("/sso/login"));

    let has_sensitive_auth_text = !is_loopback_host(&host)
        && (combined_text.contains("sign in with google")
            || combined_text.contains("sign in with github")
            || combined_text.contains("sign in with microsoft")
            || combined_text.contains("sign in with apple")
            || combined_text.contains("continue with google")
            || combined_text.contains("single sign-on")
            || combined_text.contains("two-factor authentication")
            || combined_text.contains("multi-factor authentication")
            || combined_text.contains("one-time password")
            || combined_text.contains("enter verification code"));

    if is_idp_host
        || is_known_portal_auth
        || is_oauth_protocol
        || is_non_loopback_auth_path
        || has_sensitive_auth_text
    {
        return Some(SensitivePageKind::SignIn);
    }

    None
}

fn sensitive_pause_reason(kind: SensitivePageKind, host: &str) -> String {
    match kind {
        SensitivePageKind::SignIn => {
            format!("Paused for user sign-in / OAuth handoff on {host}")
        }
        SensitivePageKind::Payment => {
            format!("Paused for user payment verification on {host}")
        }
        SensitivePageKind::Captcha => {
            format!("Paused for user CAPTCHA / anti-bot verification on {host}")
        }
    }
}

pub(crate) fn is_sensitive_google_subdomain(host: &str) -> bool {
    SENSITIVE_GOOGLE_SUBDOMAINS.iter().any(|d| *d == host)
}

fn format_rule_hint(host: &str, port: u16, scheme: &str) -> String {
    let is_default_port = (scheme == "http" && port == 80) || (scheme == "https" && port == 443);
    let display_host = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    if is_loopback_host(host) || !is_default_port {
        format!("{display_host}:{port}")
    } else {
        display_host
    }
}

fn is_internal_kite_preview_url(url: &str, host: &str) -> bool {
    is_loopback_host(host) && url.contains("/__kite_preview/")
}

/// Evaluates whether agent navigation to `url` is allowed, needs confirmation, pauses for user auth, or is denied.
///
/// Precedence:
/// 1. SSRF / invalid scheme -> always `Deny`
/// 2. Sensitive auth/payment/CAPTCHA pages -> always `PauseForUser`
/// 3. Explicit matching rules ranked by specificity: exact `host:port` > exact `host` >
///    apex/`www.` pair > parent domain > subdomain wildcard (`*.example.com`) > global wildcard (`*`).
///    At equal specificity, `Deny` > `Ask` > `Allow`.
/// 4. Safe opt-in auto-allow for active workspace discovered dev ports (plus internal Kite preview server).
/// 5. Default `Ask` with normalized per-port/domain `rule_hint`.
pub fn evaluate_navigation_url(
    url: &str,
    policy: &BrowserActuationPolicy,
    discovered_loopback_ports: &[u16],
) -> PolicyDecision {
    if is_ssrf_or_metadata_target(url) {
        return PolicyDecision::Deny {
            reason: "Blocked SSRF, link-local, or cloud metadata target".to_string(),
        };
    }

    let Some((scheme, host, port)) = parse_origin_and_port(url) else {
        return PolicyDecision::Deny {
            reason: "Blocked invalid or non-http(s) navigation URL".to_string(),
        };
    };

    if let Some(kind) = detect_sensitive_page(url, None, None) {
        return PolicyDecision::PauseForUser {
            kind,
            reason: sensitive_pause_reason(kind, &host),
        };
    }

    if let Some(decision) = find_highest_priority_rule(&policy.rules, &scheme, &host, port) {
        return decision.clone();
    }

    if is_loopback_host(&host)
        && (policy.auto_allow_discovered_loopback
            || is_internal_kite_preview_url(url, &host))
    {
        let _ = discovered_loopback_ports;
        return PolicyDecision::Allow;
    }

    let rule_hint = format_rule_hint(&host, port, &scheme);
    PolicyDecision::Ask {
        reason: format!("Browser actuation on {rule_hint} requires approval"),
        rule_hint,
    }
}

/// Evaluates whether arbitrary JavaScript evaluation (`eval`) is allowed on `url`.
pub fn evaluate_js_eval(url: &str, policy: &BrowserActuationPolicy) -> PolicyDecision {
    if is_ssrf_or_metadata_target(url) {
        return PolicyDecision::Deny {
            reason: "Blocked JavaScript evaluation on SSRF or metadata target".to_string(),
        };
    }

    let Some((scheme, host, port)) = parse_origin_and_port(url) else {
        return PolicyDecision::Deny {
            reason: "Blocked JavaScript evaluation on invalid or non-http(s) URL".to_string(),
        };
    };

    if let Some(PolicyDecision::Deny { reason }) =
        find_highest_priority_rule(&policy.rules, &scheme, &host, port)
    {
        return PolicyDecision::Deny {
            reason: reason.clone(),
        };
    }

    if let Some(kind) = detect_sensitive_page(url, None, None) {
        return PolicyDecision::PauseForUser {
            kind,
            reason: sensitive_pause_reason(kind, &host),
        };
    }

    let rule_hint = format_rule_hint(&host, port, &scheme);
    match policy.js_eval_policy {
        JsEvalPolicy::Deny => PolicyDecision::Deny {
            reason: "JavaScript evaluation is denied by browser policy".to_string(),
        },
        JsEvalPolicy::Ask => {
            let domain_allowed = (policy.auto_allow_discovered_loopback && is_loopback_host(&host))
                || policy
                    .js_eval_allowed_domains
                    .iter()
                    .any(|pattern| rule_matches(pattern, &scheme, &host, port));
            if domain_allowed {
                if let Some(PolicyDecision::Ask { reason, rule_hint }) =
                    find_highest_priority_rule(&policy.rules, &scheme, &host, port)
                {
                    PolicyDecision::Ask {
                        reason: reason.clone(),
                        rule_hint: rule_hint.clone(),
                    }
                } else {
                    PolicyDecision::Allow
                }
            } else {
                PolicyDecision::Ask {
                    reason: format!("JavaScript evaluation on {rule_hint} requires user approval"),
                    rule_hint,
                }
            }
        }
        JsEvalPolicy::Allow => {
            if let Some(PolicyDecision::Ask { reason, rule_hint }) =
                find_highest_priority_rule(&policy.rules, &scheme, &host, port)
            {
                PolicyDecision::Ask {
                    reason: reason.clone(),
                    rule_hint: rule_hint.clone(),
                }
            } else {
                PolicyDecision::Allow
            }
        }
    }
}

/// Returns `true` when `filename` carries an executable or active-markup extension.
pub fn is_dangerous_download_filename(filename: &str) -> bool {
    let trimmed = filename.trim().trim_end_matches(['.', ' ']);
    let base = trimmed
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or(trimmed);
    let Some((_, ext)) = base.rsplit_once('.') else {
        return false;
    };
    let ext_lower = ext.trim().to_ascii_lowercase();
    DANGEROUS_DOWNLOAD_EXTENSIONS.contains(&ext_lower.as_str())
}

/// Evaluates whether a browser download should be allowed, gated for user approval, or blocked.
pub fn evaluate_download_request(
    url: &str,
    filename: &str,
    is_agent_controlled: bool,
    policy: &BrowserActuationPolicy,
) -> PolicyDecision {
    let trimmed_url = url.trim();
    let display_name = filename
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("file");

    if is_agent_controlled && is_dangerous_download_filename(display_name) {
        return PolicyDecision::Deny {
            reason: format!(
                "Blocked executable or active-markup download ({display_name}) while agent controls the tab"
            ),
        };
    }

    let lower_url = trimmed_url.to_ascii_lowercase();
    if lower_url.starts_with("blob:") || lower_url.starts_with("data:") {
        let scheme = if lower_url.starts_with("blob:") {
            "blob"
        } else {
            "data"
        };
        if is_agent_controlled {
            return PolicyDecision::Ask {
                reason: format!(
                    "Download '{display_name}' from inline {scheme}: URL requires one-time approval"
                ),
                rule_hint: format!("{scheme}:download"),
            };
        }
        return PolicyDecision::Allow;
    }

    if is_ssrf_or_metadata_target(trimmed_url) {
        return PolicyDecision::Deny {
            reason: "Blocked download from private metadata or link-local address".to_string(),
        };
    }

    let Some((scheme, host, port)) = parse_origin_and_port(trimmed_url) else {
        if is_agent_controlled {
            return PolicyDecision::Deny {
                reason: "Blocked download from invalid or unsupported URL scheme".to_string(),
            };
        }
        return PolicyDecision::Allow;
    };

    if let Some(decision) = find_highest_priority_rule(&policy.download_rules, &scheme, &host, port)
    {
        return decision.clone();
    }

    if let Some(PolicyDecision::Deny { reason }) =
        find_highest_priority_rule(&policy.rules, &scheme, &host, port)
    {
        return PolicyDecision::Deny {
            reason: reason.clone(),
        };
    }

    if is_agent_controlled {
        let rule_hint = format_rule_hint(&host, port, &scheme);
        return PolicyDecision::Ask {
            reason: format!("Agent download '{display_name}' from {rule_hint} requires user approval"),
            rule_hint,
        };
    }

    PolicyDecision::Allow
}

fn is_sensitive_header_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "authorization"
            | "proxy-authorization"
            | "cookie"
            | "set-cookie"
            | "x-api-key"
            | "api-key"
            | "x-auth-token"
            | "x-access-token"
            | "x-refresh-token"
            | "x-csrf-token"
            | "x-xsrf-token"
            | "x-session-token"
            | "x-secret-key"
            | "x-amz-security-token"
            | "x-goog-api-key"
            | "private-token"
    ) || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("token")
        || lower.contains("cookie")
        || lower.contains("api-key")
        || lower.contains("api_key")
        || lower.contains("apikey")
        || lower.contains("credential")
}

/// Redacts sensitive HTTP header values (`Authorization`, `Cookie`, API keys, tokens, etc.).
pub fn scrub_headers(
    headers: &serde_json::Map<String, serde_json::Value>,
) -> serde_json::Map<String, serde_json::Value> {
    let mut scrubbed = serde_json::Map::with_capacity(headers.len());
    for (key, value) in headers {
        if is_sensitive_header_name(key) {
            scrubbed.insert(
                key.clone(),
                serde_json::Value::String("[REDACTED]".to_string()),
            );
        } else {
            let next_value = match value {
                serde_json::Value::String(text) => {
                    serde_json::Value::String(scrub_text_secrets(text))
                }
                other => other.clone(),
            };
            scrubbed.insert(key.clone(), next_value);
        }
    }
    scrubbed
}

fn secret_patterns() -> &'static Vec<(Regex, &'static str)> {
    static PATTERNS: OnceLock<Vec<(Regex, &'static str)>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        vec![
            (
                Regex::new(r"(?i)\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}")
                    .expect("valid auth scheme regex"),
                "$1 [REDACTED]",
            ),
            (
                Regex::new(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")
                    .expect("valid jwt regex"),
                "[REDACTED]",
            ),
            (
                Regex::new(r"\b(?:sk_(?:live|test)_[A-Za-z0-9]{12,}|pk_(?:live|test)_[A-Za-z0-9]{12,}|rk_(?:live|test)_[A-Za-z0-9]{12,}|sk-(?:proj-)?[A-Za-z0-9_-]{16,}|gh[pous]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[0-9A-Za-z-]{10,})\b")
                    .expect("valid api key regex"),
                "[REDACTED]",
            ),
            (
                Regex::new(r#"(?i)("(?:password|passwd|secret|api_key|apiKey|access_token|accessToken|refresh_token|refreshToken|client_secret|clientSecret|private_key|privateKey|id_token|idToken)"\s*:\s*)"[^"]*""#)
                    .expect("valid json secret regex"),
                r#"$1"[REDACTED]""#,
            ),
            (
                Regex::new(r"(?i)\b(Authorization|Proxy-Authorization|Set-Cookie|Cookie|X-Api-Key|X-Auth-Token)\s*:\s*[^\r\n;]+")
                    .expect("valid header text regex"),
                "$1: [REDACTED]",
            ),
            (
                Regex::new(r#"(?i)([?&](?:token|access_token|refresh_token|api_key|apikey|secret|password|passwd|client_secret)=)[^&\s"'<>]+"#)
                    .expect("valid query secret regex"),
                "$1[REDACTED]",
            ),
        ]
    })
}

/// Scrubs bearer/basic credentials, JWTs, API keys, cookies, and password fields from free-form text.
pub fn scrub_text_secrets(input: &str) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = input.to_string();
    for (regex, replacement) in secret_patterns() {
        out = regex.replace_all(&out, *replacement).into_owned();
    }
    out
}

/// Returns the browser policy file path, honoring `KITE_BROWSER_POLICY_PATH` or defaulting to `~/.kite/browser_policy.json`.
pub fn policy_file_path() -> PathBuf {
    if let Ok(override_path) = std::env::var("KITE_BROWSER_POLICY_PATH") {
        let trimmed = override_path.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    match home {
        Some(dir) => PathBuf::from(dir).join(".kite").join("browser_policy.json"),
        None => PathBuf::from(".kite").join("browser_policy.json"),
    }
}

/// Loads `BrowserActuationPolicy` from disk; returns default policy if the file does not exist yet.
pub fn load_policy_from_disk() -> Result<BrowserActuationPolicy, String> {
    let path = policy_file_path();
    if !path.exists() {
        return Ok(BrowserActuationPolicy::default());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|err| format!("failed to read browser policy {}: {err}", path.display()))?;
    serde_json::from_str::<BrowserActuationPolicy>(&raw)
        .map_err(|err| format!("failed to parse browser policy {}: {err}", path.display()))
}

/// Persists `BrowserActuationPolicy` atomically to `policy_file_path()`.
pub fn save_policy_to_disk(policy: &BrowserActuationPolicy) -> Result<(), String> {
    let path = policy_file_path();
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|err| {
                format!(
                    "failed to create browser policy directory {}: {err}",
                    parent.display()
                )
            })?;
        }
    }
    let json = serde_json::to_string_pretty(policy)
        .map_err(|err| format!("failed to serialize browser policy: {err}"))?;
    let tmp_path = path.with_extension("json.tmp");
    fs::write(&tmp_path, format!("{json}\n"))
        .map_err(|err| format!("failed to write browser policy {}: {err}", tmp_path.display()))?;
    if path.exists() {
        let _ = fs::remove_file(&path);
    }
    fs::rename(&tmp_path, &path).map_err(|err| {
        let _ = fs::remove_file(&tmp_path);
        format!("failed to move browser policy into place {}: {err}", path.display())
    })?;
    Ok(())
}

fn normalize_rule_pattern(pattern: &str) -> String {
    pattern.trim().trim_end_matches('/').to_ascii_lowercase()
}

/// Inserts or updates a domain rule in place using normalized pattern matching.
pub fn add_or_update_rule(
    policy: &mut BrowserActuationPolicy,
    pattern: &str,
    decision: PolicyDecision,
) {
    let normalized = normalize_rule_pattern(pattern);
    if normalized.is_empty() {
        return;
    }
    if let Some(existing) = policy
        .rules
        .iter_mut()
        .find(|rule| normalize_rule_pattern(&rule.pattern) == normalized)
    {
        existing.pattern = normalized;
        existing.decision = decision;
    } else {
        policy.rules.push(DomainRule {
            pattern: normalized,
            decision,
        });
    }
}

pub fn allow_js_eval_for_domain(policy: &mut BrowserActuationPolicy, pattern: &str) {
    let normalized = normalize_rule_pattern(pattern);
    if normalized.is_empty() {
        return;
    }
    if !policy
        .js_eval_allowed_domains
        .iter()
        .any(|p| normalize_rule_pattern(p) == normalized)
    {
        policy.js_eval_allowed_domains.push(normalized);
    }
}

pub fn remove_rule(policy: &mut BrowserActuationPolicy, pattern: &str) {
    let normalized = normalize_rule_pattern(pattern);
    policy
        .rules
        .retain(|r| normalize_rule_pattern(&r.pattern) != normalized);
    policy
        .js_eval_allowed_domains
        .retain(|p| normalize_rule_pattern(p) != normalized);
}

pub fn remove_js_eval_domain(policy: &mut BrowserActuationPolicy, pattern: &str) {
    let normalized = normalize_rule_pattern(pattern);
    policy
        .js_eval_allowed_domains
        .retain(|p| normalize_rule_pattern(p) != normalized);
}

pub fn add_or_update_download_rule(
    policy: &mut BrowserActuationPolicy,
    pattern: &str,
    decision: PolicyDecision,
) {
    let normalized = normalize_rule_pattern(pattern);
    if normalized.is_empty()
        || normalized.starts_with("blob:")
        || normalized.starts_with("data:")
    {
        return;
    }
    if let Some(existing) = policy
        .download_rules
        .iter_mut()
        .find(|rule| normalize_rule_pattern(&rule.pattern) == normalized)
    {
        existing.pattern = normalized;
        existing.decision = decision;
    } else {
        policy.download_rules.push(DomainRule {
            pattern: normalized,
            decision,
        });
    }
}

pub fn remove_download_rule(policy: &mut BrowserActuationPolicy, pattern: &str) {
    let normalized = normalize_rule_pattern(pattern);
    policy
        .download_rules
        .retain(|r| normalize_rule_pattern(&r.pattern) != normalized);
}

#[cfg(test)]
#[path = "policy_tests.rs"]
mod tests;
