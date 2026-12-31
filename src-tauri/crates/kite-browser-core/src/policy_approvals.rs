//! Specificity-ranked browser domain/URL rule evaluation, canonical apex/`www.`
//! allowance, and coalesced multi-waiter interactive approval queue.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::str::FromStr;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use uuid::Uuid;

use crate::policy::{
    add_or_update_download_rule, add_or_update_rule, allow_js_eval_for_domain, is_loopback_host,
    is_sensitive_google_subdomain, load_policy_from_disk, normalize_host, parse_valid_port,
    save_policy_to_disk, ApprovalKind, ApprovalResolution, BrowserActuationPolicy, DomainRule,
    PendingBrowserApproval, PolicyDecision,
};

/// Default lifetime for an `AllowOnce` grant so an in-flight action plus its
/// immediate redirect hop (e.g. `example.com` -> `www.example.com`) completes
/// cleanly without leaking indefinitely across unrelated future runs.
pub const ALLOW_ONCE_TTL: Duration = Duration::from_secs(15);
const ALLOW_ONCE_MAX_USES: u8 = 2;

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedRulePattern {
    pub scheme: Option<String>,
    pub wildcard_all: bool,
    pub wildcard_subdomains: bool,
    pub host: String,
    pub port: Option<u16>,
}

/// Deterministic specificity key for comparing matching browser policy rules.
///
/// Higher values take precedence:
/// - `tier == 5`: exact `host:port`
/// - `tier == 4`: exact `host` (no port constraint)
/// - `tier == 3`: canonical apex <-> `www.` pair (non-loopback HTTP/HTTPS)
/// - `tier == 2`: parent domain suffix (`example.com` matching `api.example.com`)
/// - `tier == 1`: subdomain wildcard (`*.example.com` matching `api.example.com`)
/// - `tier == 0`: global wildcard (`*`)
///
/// Within the same tier, deeper DNS label count (`api.example.com` > `example.com`),
/// explicit scheme, and explicit port break ties before decision severity
/// (`Deny` > `Ask` > `Allow`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub struct RuleSpecificity {
    pub tier: u8,
    pub label_count: u8,
    pub has_scheme: bool,
    pub has_port: bool,
}

pub(crate) fn normalize_rule_pattern(pattern: &str) -> String {
    pattern.trim().trim_end_matches('/').to_ascii_lowercase()
}

pub(crate) fn parse_rule_pattern(pattern: &str) -> Option<ParsedRulePattern> {
    let mut raw = pattern.trim().to_ascii_lowercase();
    if raw.is_empty() {
        return None;
    }

    let scheme = if let Some(rest) = raw.strip_prefix("https://") {
        raw = rest.to_string();
        Some("https".to_string())
    } else if let Some(rest) = raw.strip_prefix("http://") {
        raw = rest.to_string();
        Some("http".to_string())
    } else {
        None
    };

    let authority = raw.split(['/', '?', '#']).next().unwrap_or("").trim();
    if authority.is_empty() {
        return None;
    }

    if authority == "*" || authority == "*:*" {
        return Some(ParsedRulePattern {
            scheme,
            wildcard_all: true,
            wildcard_subdomains: false,
            host: "*".to_string(),
            port: None,
        });
    }

    if let Some(port_str) = authority.strip_prefix("*:") {
        let port = parse_valid_port(port_str)?;
        return Some(ParsedRulePattern {
            scheme,
            wildcard_all: true,
            wildcard_subdomains: false,
            host: "*".to_string(),
            port: Some(port),
        });
    }

    let (wildcard_subdomains, host_port) = if let Some(rest) = authority.strip_prefix("*.") {
        (true, rest)
    } else {
        (false, authority)
    };

    let (host, port) = if let Some(after_bracket) = host_port.strip_prefix('[') {
        let close = after_bracket.find(']')?;
        let ipv6 = normalize_host(&after_bracket[..close]);
        let rem = &after_bracket[close + 1..];
        let port = if rem.is_empty() {
            None
        } else if let Some(p) = rem.strip_prefix(':') {
            Some(parse_valid_port(p)?)
        } else {
            return None;
        };
        (ipv6, port)
    } else if host_port.matches(':').count() == 1 {
        let mut parts = host_port.split(':');
        let h = normalize_host(parts.next()?);
        let p = parse_valid_port(parts.next()?)?;
        (h, Some(p))
    } else if host_port.contains(':') {
        let ipv6 = Ipv6Addr::from_str(host_port).ok()?;
        (ipv6.to_string(), None)
    } else {
        (normalize_host(host_port), None)
    };

    if host.is_empty() {
        return None;
    }

    Some(ParsedRulePattern {
        scheme,
        wildcard_all: false,
        wildcard_subdomains,
        host,
        port,
    })
}

/// Strips a leading `www.` prefix from a non-loopback, non-IP domain that has at least
/// two remaining labels (e.g. `www.example.com` -> `example.com`).
pub fn strip_www_apex(host: &str) -> Option<&str> {
    let apex = host.strip_prefix("www.")?;
    if apex.is_empty()
        || !apex.contains('.')
        || is_loopback_host(apex)
        || IpAddr::from_str(apex).is_ok()
    {
        return None;
    }
    Some(apex)
}

/// Returns `true` when `a` and `b` represent the same public domain differing only by a
/// leading `www.` prefix (`example.com` <-> `www.example.com`).
pub fn is_apex_www_pair(a: &str, b: &str) -> bool {
    if a == b {
        return false;
    }
    if let Some(apex) = strip_www_apex(a) {
        if apex == b {
            return true;
        }
    }
    if let Some(apex) = strip_www_apex(b) {
        if apex == a {
            return true;
        }
    }
    false
}

/// Canonicalizes a rule hint for `Allow Domain` persistence and approval coalescing.
///
/// - `www.example.com` -> `example.com` (covers both apex and `www.` redirects)
/// - `www.example.com:8443` -> `example.com:8443`
/// - `localhost:3000`, `127.0.0.1:3000`, `[::1]:3000` remain strictly port-scoped
/// - `blob:*` / `data:*` remain unchanged
pub fn canonical_domain_rule_hint(rule_hint: &str) -> String {
    let normalized = normalize_rule_pattern(rule_hint);
    if normalized.is_empty()
        || normalized.starts_with("blob:")
        || normalized.starts_with("data:")
    {
        return normalized;
    }
    let Some(parsed) = parse_rule_pattern(&normalized) else {
        return normalized;
    };
    if parsed.wildcard_all || parsed.wildcard_subdomains || is_loopback_host(&parsed.host) {
        return normalized;
    }
    let canonical_host = strip_www_apex(&parsed.host).unwrap_or(&parsed.host);
    let display_host = if canonical_host.contains(':') {
        format!("[{canonical_host}]")
    } else {
        canonical_host.to_string()
    };
    let mut out = String::new();
    if let Some(ref scheme) = parsed.scheme {
        out.push_str(scheme);
        out.push_str("://");
    }
    out.push_str(&display_host);
    if let Some(port) = parsed.port {
        out.push(':');
        out.push_str(&port.to_string());
    }
    out
}

fn dns_label_count(host: &str) -> u8 {
    host.split('.')
        .filter(|segment| !segment.is_empty())
        .count()
        .min(u8::MAX as usize) as u8
}

/// Computes the match specificity of `rule_pattern` against `(scheme, host, port)`.
pub fn match_rule_specificity(
    rule_pattern: &str,
    scheme: &str,
    host: &str,
    port: u16,
) -> Option<RuleSpecificity> {
    let parsed = parse_rule_pattern(rule_pattern)?;

    if let Some(ref req_scheme) = parsed.scheme {
        if req_scheme != scheme {
            return None;
        }
    }

    if let Some(req_port) = parsed.port {
        if req_port != port {
            return None;
        }
    }

    let has_scheme = parsed.scheme.is_some();
    let has_port = parsed.port.is_some();

    if parsed.wildcard_all {
        return Some(RuleSpecificity {
            tier: 0,
            label_count: 0,
            has_scheme,
            has_port,
        });
    }

    let labels = dns_label_count(&parsed.host);

    // Strict per-port / exact-host isolation for loopback hosts unless wildcarded (`*.localhost`).
    if is_loopback_host(&parsed.host) || is_loopback_host(host) {
        if parsed.wildcard_subdomains {
            if host.ends_with(&format!(".{}", parsed.host)) {
                return Some(RuleSpecificity {
                    tier: 1,
                    label_count: labels,
                    has_scheme,
                    has_port,
                });
            }
            return None;
        }
        if host == parsed.host {
            return Some(RuleSpecificity {
                tier: if has_port { 5 } else { 4 },
                label_count: labels,
                has_scheme,
                has_port,
            });
        }
        return None;
    }

    // General google.com / cloud.google.com rules must NEVER grant access to sensitive subdomains.
    let is_general_google = (parsed.host == "google.com" || parsed.host == "cloud.google.com")
        && is_sensitive_google_subdomain(host);
    if is_general_google {
        return None;
    }

    if parsed.wildcard_subdomains {
        if host.ends_with(&format!(".{}", parsed.host)) {
            return Some(RuleSpecificity {
                tier: 1,
                label_count: labels,
                has_scheme,
                has_port,
            });
        }
        return None;
    }

    if host == parsed.host {
        return Some(RuleSpecificity {
            tier: if has_port { 5 } else { 4 },
            label_count: labels,
            has_scheme,
            has_port,
        });
    }

    if is_apex_www_pair(&parsed.host, host) {
        return Some(RuleSpecificity {
            tier: 3,
            label_count: labels,
            has_scheme,
            has_port,
        });
    }

    if host.ends_with(&format!(".{}", parsed.host)) {
        return Some(RuleSpecificity {
            tier: 2,
            label_count: labels,
            has_scheme,
            has_port,
        });
    }

    None
}

pub fn rule_matches(rule_pattern: &str, scheme: &str, host: &str, port: u16) -> bool {
    match_rule_specificity(rule_pattern, scheme, host, port).is_some()
}

fn decision_tiebreak_rank(decision: &PolicyDecision) -> u8 {
    match decision {
        PolicyDecision::Deny { .. } => 3,
        PolicyDecision::Ask { .. } => 2,
        PolicyDecision::Allow => 1,
        PolicyDecision::PauseForUser { .. } => 0,
    }
}

/// Evaluates explicit rules by deterministic specificity:
/// exact `host:port` > exact `host` > apex/`www.` pair > parent domain > `*.domain` > `*`.
/// At equal specificity, `Deny` > `Ask` > `Allow`.
pub fn find_highest_priority_rule<'a>(
    rules: &'a [DomainRule],
    scheme: &str,
    host: &str,
    port: u16,
) -> Option<&'a PolicyDecision> {
    let mut best: Option<(RuleSpecificity, u8, &'a PolicyDecision)> = None;

    for rule in rules {
        if matches!(rule.decision, PolicyDecision::PauseForUser { .. }) {
            continue;
        }
        let Some(spec) = match_rule_specificity(&rule.pattern, scheme, host, port) else {
            continue;
        };
        let rank = decision_tiebreak_rank(&rule.decision);
        let is_better = match best {
            None => true,
            Some((best_spec, best_rank, _)) => (spec, rank) > (best_spec, best_rank),
        };
        if is_better {
            best = Some((spec, rank, &rule.decision));
        }
    }

    best.map(|(_, _, decision)| decision)
}

// ============================================================================
// Coalesced Multi-Waiter Interactive Approval Queue
// ============================================================================

struct PendingApprovalEntry {
    meta: PendingBrowserApproval,
    coalesce_key: (ApprovalKind, String),
    waiters: Vec<tokio::sync::oneshot::Sender<ApprovalResolution>>,
}

#[derive(Debug, Clone)]
struct AllowOnceGrant {
    expires_at: Instant,
    remaining_uses: u8,
}

#[derive(Default)]
struct BrowserApprovalRegistry {
    pending: HashMap<String, PendingApprovalEntry>,
    coalesce_index: HashMap<(ApprovalKind, String), String>,
    allow_once_grants: HashMap<(ApprovalKind, String), AllowOnceGrant>,
}

impl BrowserApprovalRegistry {
    fn purge_expired_grants(&mut self, now: Instant) {
        self.allow_once_grants
            .retain(|_, grant| grant.remaining_uses > 0 && grant.expires_at > now);
    }

    fn insert_allow_once(&mut self, kind: ApprovalKind, rule_hint: &str, ttl: Duration) {
        let now = Instant::now();
        self.purge_expired_grants(now);
        let key = (kind, canonical_domain_rule_hint(rule_hint));
        self.allow_once_grants.insert(
            key,
            AllowOnceGrant {
                expires_at: now + ttl,
                remaining_uses: ALLOW_ONCE_MAX_USES,
            },
        );
    }
}

fn approval_registry() -> &'static Mutex<BrowserApprovalRegistry> {
    static CELL: OnceLock<Mutex<BrowserApprovalRegistry>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(BrowserApprovalRegistry::default()))
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Checks if a short-lived `AllowOnce` grant is currently active for `(kind, rule_hint)`.
/// Covers canonical apex/`www.` redirect hops without leaking across ports or kinds.
pub fn is_session_approved(kind: ApprovalKind, rule_hint: &str) -> bool {
    let key = (kind, canonical_domain_rule_hint(rule_hint));
    let Ok(mut guard) = approval_registry().lock() else {
        return false;
    };
    let now = Instant::now();
    guard.purge_expired_grants(now);
    guard
        .allow_once_grants
        .get(&key)
        .is_some_and(|g| g.remaining_uses > 0 && g.expires_at > now)
}

/// Checks and consumes one use of an active `AllowOnce` grant so one-time approvals
/// cover an immediate redirect hop without lasting indefinitely across unrelated runs.
pub fn consume_session_approval(kind: ApprovalKind, rule_hint: &str) -> bool {
    let key = (kind, canonical_domain_rule_hint(rule_hint));
    let Ok(mut guard) = approval_registry().lock() else {
        return false;
    };
    let now = Instant::now();
    guard.purge_expired_grants(now);
    let Some(grant) = guard.allow_once_grants.get_mut(&key) else {
        return false;
    };
    if grant.remaining_uses == 0 || grant.expires_at <= now {
        guard.allow_once_grants.remove(&key);
        return false;
    }
    grant.remaining_uses -= 1;
    if grant.remaining_uses == 0 {
        guard.allow_once_grants.remove(&key);
    }
    true
}

/// Enqueues a pending browser approval, coalescing concurrent identical `(kind, rule_hint)`
/// requests onto a single active approval ID with multi-waiter fan-out.
///
/// Returns `(meta, rx, created_new)` where `created_new` is `false` when attached to an
/// already-pending approval of the same kind and canonical target.
pub fn enqueue_approval_coalesced(
    kind: ApprovalKind,
    url: &str,
    rule_hint: &str,
    reason: &str,
    surface_id: Option<&str>,
    thread_id: Option<&str>,
) -> (
    PendingBrowserApproval,
    tokio::sync::oneshot::Receiver<ApprovalResolution>,
    bool,
) {
    let canonical_hint = canonical_domain_rule_hint(rule_hint);
    let coalesce_key = (kind, canonical_hint.clone());
    let (tx, rx) = tokio::sync::oneshot::channel();

    if let Ok(mut guard) = approval_registry().lock() {
        if let Some(existing_id) = guard.coalesce_index.get(&coalesce_key).cloned() {
            if let Some(entry) = guard.pending.get_mut(&existing_id) {
                entry.waiters.retain(|w| !w.is_closed());
                entry.waiters.push(tx);
                return (entry.meta.clone(), rx, false);
            }
            guard.coalesce_index.remove(&coalesce_key);
        }

        let id = format!("bapr-{}", Uuid::new_v4());
        let display_hint = normalize_rule_pattern(rule_hint);
        let meta = PendingBrowserApproval {
            id: id.clone(),
            kind,
            url: url.to_string(),
            rule_hint: if display_hint.is_empty() {
                canonical_hint
            } else {
                display_hint
            },
            reason: reason.to_string(),
            surface_id: surface_id.map(str::to_string),
            thread_id: thread_id.map(str::to_string),
            created_at_ms: now_epoch_ms(),
        };
        guard.coalesce_index.insert(coalesce_key.clone(), id.clone());
        guard.pending.insert(
            id,
            PendingApprovalEntry {
                meta: meta.clone(),
                coalesce_key,
                waiters: vec![tx],
            },
        );
        return (meta, rx, true);
    }

    let id = format!("bapr-{}", Uuid::new_v4());
    let meta = PendingBrowserApproval {
        id,
        kind,
        url: url.to_string(),
        rule_hint: normalize_rule_pattern(rule_hint),
        reason: reason.to_string(),
        surface_id: surface_id.map(str::to_string),
        thread_id: thread_id.map(str::to_string),
        created_at_ms: now_epoch_ms(),
    };
    (meta, rx, true)
}

/// Registers a pending interactive browser approval (coalescing concurrent identical
/// requests onto the same approval ID) and returns `(meta, oneshot::Receiver)`.
pub fn enqueue_approval(
    kind: ApprovalKind,
    url: &str,
    rule_hint: &str,
    reason: &str,
    surface_id: Option<&str>,
    thread_id: Option<&str>,
) -> (
    PendingBrowserApproval,
    tokio::sync::oneshot::Receiver<ApprovalResolution>,
) {
    let (meta, rx, _) =
        enqueue_approval_coalesced(kind, url, rule_hint, reason, surface_id, thread_id);
    (meta, rx)
}

/// Lists currently pending browser approvals ordered oldest-first.
pub fn list_pending_approvals() -> Vec<PendingBrowserApproval> {
    let Ok(guard) = approval_registry().lock() else {
        return Vec::new();
    };
    let mut items: Vec<PendingBrowserApproval> =
        guard.pending.values().map(|e| e.meta.clone()).collect();
    items.sort_by_key(|a| a.created_at_ms);
    items
}

/// Unconditionally removes a pending approval by ID (e.g. hard cancel or test cleanup).
pub fn cancel_pending_approval(id: &str) -> Option<PendingBrowserApproval> {
    let Ok(mut guard) = approval_registry().lock() else {
        return None;
    };
    let removed = guard.pending.remove(id)?;
    if guard.coalesce_index.get(&removed.coalesce_key).map(String::as_str) == Some(id) {
        guard.coalesce_index.remove(&removed.coalesce_key);
    }
    Some(removed.meta)
}

/// Prunes dropped waiters on `id` and removes the pending entry ONLY when zero live
/// waiters remain. Call after dropping the timed-out receiver so coalesced sibling
/// waiters keep their active banner until they resolve or also expire.
pub fn cancel_pending_approval_if_orphaned(id: &str) -> Option<PendingBrowserApproval> {
    let Ok(mut guard) = approval_registry().lock() else {
        return None;
    };
    let should_remove = match guard.pending.get_mut(id) {
        Some(entry) => {
            entry.waiters.retain(|w| !w.is_closed());
            entry.waiters.is_empty()
        }
        None => return None,
    };
    if !should_remove {
        return None;
    }
    let removed = guard.pending.remove(id)?;
    if guard.coalesce_index.get(&removed.coalesce_key).map(String::as_str) == Some(id) {
        guard.coalesce_index.remove(&removed.coalesce_key);
    }
    Some(removed.meta)
}

/// Resolves a pending browser approval (`AllowOnce`, `AllowDomain`, or `Deny`),
/// atomically updating in-memory grants or `~/.kite/browser_policy.json` and waking
/// ALL coalesced waiters.
pub fn resolve_pending_approval(
    id: &str,
    decision: ApprovalResolution,
    persist_deny: bool,
) -> Result<(PendingBrowserApproval, BrowserActuationPolicy), String> {
    let entry = {
        let mut guard = approval_registry()
            .lock()
            .map_err(|_| "browser approval registry poisoned".to_string())?;
        let removed = guard
            .pending
            .remove(id)
            .ok_or_else(|| format!("browser approval `{id}` not found or already resolved"))?;
        if guard.coalesce_index.get(&removed.coalesce_key).map(String::as_str) == Some(id) {
            guard.coalesce_index.remove(&removed.coalesce_key);
        }
        if decision == ApprovalResolution::AllowOnce {
            guard.insert_allow_once(removed.meta.kind, &removed.meta.rule_hint, ALLOW_ONCE_TTL);
        }
        removed
    };

    let canonical_hint = canonical_domain_rule_hint(&entry.meta.rule_hint);
    let mut policy = load_policy_from_disk().unwrap_or_default();
    match decision {
        ApprovalResolution::AllowOnce => {}
        ApprovalResolution::AllowDomain => {
            let mut should_save = true;
            match entry.meta.kind {
                ApprovalKind::Navigation => {
                    add_or_update_rule(&mut policy, &canonical_hint, PolicyDecision::Allow);
                }
                ApprovalKind::JsEval => {
                    allow_js_eval_for_domain(&mut policy, &canonical_hint);
                }
                ApprovalKind::Download => {
                    if canonical_hint.starts_with("blob:") || canonical_hint.starts_with("data:") {
                        if let Ok(mut guard) = approval_registry().lock() {
                            guard.insert_allow_once(
                                ApprovalKind::Download,
                                &canonical_hint,
                                ALLOW_ONCE_TTL,
                            );
                        }
                        should_save = false;
                    } else {
                        add_or_update_download_rule(
                            &mut policy,
                            &canonical_hint,
                            PolicyDecision::Allow,
                        );
                    }
                }
            }
            if should_save {
                save_policy_to_disk(&policy)?;
            }
        }
        ApprovalResolution::Deny => {
            if persist_deny {
                match entry.meta.kind {
                    ApprovalKind::Navigation => {
                        add_or_update_rule(
                            &mut policy,
                            &canonical_hint,
                            PolicyDecision::Deny {
                                reason: "Denied by user".to_string(),
                            },
                        );
                        save_policy_to_disk(&policy)?;
                    }
                    ApprovalKind::Download => {
                        add_or_update_download_rule(
                            &mut policy,
                            &canonical_hint,
                            PolicyDecision::Deny {
                                reason: "Download denied by user".to_string(),
                            },
                        );
                        save_policy_to_disk(&policy)?;
                    }
                    ApprovalKind::JsEval => {}
                }
            }
        }
    }

    for sender in entry.waiters {
        let _ = sender.send(decision);
    }

    Ok((entry.meta, policy))
}

#[cfg(test)]
pub fn clear_approval_registry_for_tests() {
    if let Ok(mut guard) = approval_registry().lock() {
        guard.pending.clear();
        guard.coalesce_index.clear();
        guard.allow_once_grants.clear();
    }
}

#[cfg(test)]
pub fn expire_allow_once_for_tests(kind: ApprovalKind, rule_hint: &str) {
    let key = (kind, canonical_domain_rule_hint(rule_hint));
    if let Ok(mut guard) = approval_registry().lock() {
        if let Some(grant) = guard.allow_once_grants.get_mut(&key) {
            grant.expires_at = Instant::now() - Duration::from_secs(1);
        }
    }
}
