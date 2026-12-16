use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use regex::Regex;

use crate::error::{CtxError, Result};
use crate::tokens::sha256_hex;

pub(crate) const MAX_EXTERNAL_DB_BYTES: u64 = 64 * 1024 * 1024;
pub(crate) const MAX_SEARCH_LIMIT: usize = 500;
pub(crate) const DAY_SECS: i64 = 86_400;
pub(crate) const RECOVERY_TOKEN_TTL_SECS: i64 = 15 * 60;

static SYNC_ID_SEQ: AtomicU64 = AtomicU64::new(1);

fn pem_block_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?is)-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----[\s\S]*?-----END\s+(?:[A-Z0-9 ]+\s+)?PRIVATE KEY-----")
            .unwrap()
    })
}

fn pem_header_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?im)-*BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-*[^\r\n]*(?:\r?\n[ \t]*\S[^\r\n]*)*",
        )
        .unwrap()
    })
}

fn jwt_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b").unwrap()
    })
}

fn bearer_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)\bBearer\s+[A-Za-z0-9._~+/=-]{6,}").unwrap())
}

fn token_prefix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"\b(?:sk-[A-Za-z0-9_-]{6,}|gh[pousr]_[A-Za-z0-9_]{6,}|xox[bpa]-[A-Za-z0-9-]{6,}|(?i:akia)[0-9A-Za-z]{12,}|AIza[0-9A-Za-z_-]{16,})\b",
        )
        .unwrap()
    })
}

fn sensitive_kv_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?i)(["']?\b(?:[A-Za-z0-9_-]*[-_])?(?:password|passwd|pwd|token|api[-_]?key|apikey|secret|bearer|credential)\b["']?)\s*([:=])\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;}\]]+)"#,
        )
        .unwrap()
    })
}

/// Redact API tokens, PEM private keys, bearer credentials, key=value secrets, and JWTs
/// into `[REDACTED]` before persisting memory text.
pub fn redact_sensitive_memory_text(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let s1 = pem_block_re().replace_all(raw, "[REDACTED]");
    let s2 = pem_header_re().replace_all(&s1, "[REDACTED]");
    let s3 = jwt_re().replace_all(&s2, "[REDACTED]");
    let s4 = bearer_re().replace_all(&s3, "Bearer [REDACTED]");
    let s5 = sensitive_kv_re().replace_all(&s4, |caps: &regex::Captures| {
        format!("{}{}[REDACTED]", &caps[1], &caps[2])
    });
    token_prefix_re().replace_all(&s5, "[REDACTED]").into_owned()
}

pub fn compute_content_hash(title: &str, content: &str) -> String {
    sha256_hex(&format!("{}\n{}", title.trim(), content.trim()))
}

pub(crate) fn default_decay_secs(obs_type: &str) -> i64 {
    match obs_type.trim().to_ascii_lowercase().as_str() {
        "architecture" | "decision" | "lesson" => 180 * DAY_SECS,
        "bugfix" | "pattern" => 120 * DAY_SECS,
        "config" => 90 * DAY_SECS,
        "odd_state" => 30 * DAY_SECS,
        _ => 90 * DAY_SECS,
    }
}

pub(crate) fn normalize_scope(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "personal" => "personal".to_string(),
        "global" => "global".to_string(),
        _ => "project".to_string(),
    }
}

pub(crate) fn normalize_observation_status(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "superseded" => "superseded",
        "parked" => "parked",
        "needs_review" => "needs_review",
        _ => "active",
    }
}

pub(crate) fn normalize_expected_project(expected_project_key: Option<&str>) -> Result<Option<String>> {
    match expected_project_key {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                Err(CtxError::InvalidInput(
                    "expected_project_key cannot be empty".to_string(),
                ))
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
    }
}

pub(crate) fn normalize_obs_type(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    if norm.is_empty() {
        "discovery".to_string()
    } else {
        norm
    }
}

pub(crate) fn validate_relation_kind(raw: &str) -> Result<String> {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "supersedes"
        | "fixes"
        | "conflicts_with"
        | "compatible"
        | "related"
        | "scoped"
        | "not_conflict" => Ok(norm),
        other => Err(CtxError::InvalidInput(format!(
            "invalid relation '{other}' (expected supersedes|fixes|conflicts_with|compatible|related|scoped|not_conflict)"
        ))),
    }
}

pub(crate) fn normalize_external_relation(raw: &str) -> Option<String> {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "supersedes"
        | "fixes"
        | "conflicts_with"
        | "compatible"
        | "related"
        | "scoped"
        | "not_conflict" => Some(norm),
        "contradicts" => Some("conflicts_with".to_string()),
        _ => None,
    }
}

pub(crate) fn normalize_judgment_status(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "" => "proposed".to_string(),
        "judged" | "confirmed" => "confirmed".to_string(),
        _ => norm,
    }
}

pub(crate) fn next_sync_id(
    project_key: &str,
    topic_key: Option<&str>,
    title: &str,
    now: i64,
) -> String {
    let seq = SYNC_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let seed = format!(
        "{project_key}|{}|{title}|{now}|{seq}",
        topic_key.unwrap_or("")
    );
    let hex = sha256_hex(&seed);
    format!("pm_{}", &hex[..24])
}

pub(crate) fn next_relation_sync_id(
    source_id: i64,
    target_id: i64,
    relation: &str,
    now: i64,
) -> String {
    let seq = SYNC_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let seed = format!("rel|{source_id}|{target_id}|{relation}|{now}|{seq}");
    let hex = sha256_hex(&seed);
    format!("rel-{}", &hex[..16])
}

pub(crate) fn next_prompt_sync_id(project_key: &str, content_hash: &str, now: i64) -> String {
    let seq = SYNC_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let seed = format!("prm|{project_key}|{content_hash}|{now}|{seq}");
    let hex = sha256_hex(&seed);
    format!("prm_{}", &hex[..24])
}

pub(crate) fn next_recovery_token(cwd: &str, now: i64) -> String {
    let seq = SYNC_ID_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let seed = format!("rec|{cwd}|{now}|{pid}|{seq}");
    let hex = sha256_hex(&seed);
    format!("rec-{}", &hex[..24])
}

pub(crate) fn build_summary(content: &str) -> String {
    let collapsed = content.split_whitespace().collect::<Vec<_>>().join(" ");
    clip_chars_with_ellipsis(&collapsed, 200)
}

pub(crate) fn clip_chars_with_ellipsis(text: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let count = text.chars().count();
    if count <= max_chars {
        return text.to_string();
    }
    if max_chars <= 3 {
        return text.chars().take(max_chars).collect();
    }
    let mut out: String = text.chars().take(max_chars - 3).collect();
    out.push_str("...");
    out
}

pub(crate) fn is_observation_due(status: &str, review_after: Option<i64>, now_secs: i64) -> bool {
    status == "needs_review" || (status == "active" && review_after.is_some_and(|ra| ra <= now_secs))
}

pub(crate) fn escape_like(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' | '%' | '_' => {
                out.push('\\');
                out.push(ch);
            }
            other => out.push(other),
        }
    }
    out
}

pub(crate) fn tokenize_fts_query(raw: &str) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut tokens = Vec::new();
    for tok in raw.split(|c: char| !c.is_alphanumeric() && c != '_') {
        let trimmed = tok.trim();
        if trimmed.is_empty() {
            continue;
        }
        let clean = trimmed.replace('"', "");
        if clean.is_empty() {
            continue;
        }
        let lower = clean.to_ascii_lowercase();
        if seen.insert(lower) {
            tokens.push(clean);
            if tokens.len() >= 8 {
                break;
            }
        }
    }
    tokens
}

pub(crate) fn build_fts_match_query(raw: &str) -> Option<String> {
    build_fts_match_query_with_mode(raw, "all")
}

pub(crate) fn build_fts_match_query_with_mode(raw: &str, match_mode: &str) -> Option<String> {
    let tokens = tokenize_fts_query(raw);
    if tokens.is_empty() {
        return None;
    }
    let use_any = match_mode.trim().eq_ignore_ascii_case("any");
    let last_idx = tokens.len() - 1;
    let parts: Vec<String> = tokens
        .into_iter()
        .enumerate()
        .map(|(idx, tok)| {
            if use_any || idx == last_idx {
                format!("\"{tok}\"*")
            } else {
                format!("\"{tok}\"")
            }
        })
        .collect();
    if use_any {
        Some(parts.join(" OR "))
    } else {
        Some(parts.join(" "))
    }
}
