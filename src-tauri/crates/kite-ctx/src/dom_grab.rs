//! Pure-Rust DOM grab payload normalizer for Design Mode and browser inspection.
//!
//! Allowlists 16 key computed CSS properties, elides noisy `<svg>`/`<style>`/`<script>`
//! subtrees, redacts common secrets (bearer tokens, API keys, passwords, optional emails),
//! caps inline `outer_html` at `1536` bytes, and optionally spills overflow to [`CcrStore`].

use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::browser_cache::redact_sensitive_browser_text;
use crate::ccr_store::CcrStore;
use crate::lossless::elide_svg_and_style_noise;
use crate::output_budget::truncate_utf8_head_tail;
use crate::tokens::estimate_tokens;

/// Default maximum byte length of normalized inline `outer_html`.
pub const DEFAULT_DOM_GRAB_MAX_HTML_BYTES: usize = 1_536;

/// Allowlisted computed CSS properties retained on normalized DOM grabs.
pub const ALLOWED_COMPUTED_STYLE_PROPS: [&str; 16] = [
    "display", "position", "width", "height",
    "margin", "padding", "gap", "flex-direction",
    "align-items", "justify-content", "grid-template-columns", "font-family",
    "font-size", "font-weight", "color", "background-color",
];

const SENSITIVE_ATTR_NAMES: &[&str] = &[
    "password", "passwd", "pwd", "secret", "token", "access-token", "access_token",
    "refresh-token", "refresh_token", "id-token", "id_token", "api-key", "api_key",
    "x-api-key", "apikey", "authorization", "auth", "cookie", "set-cookie", "session",
    "sessionid", "session_id", "credential", "private-key", "private_key",
    "client-secret", "client_secret",
];

fn script_block_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?is)<script\b[^>]*>.*?</script>").unwrap())
}

fn password_input_value_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)(<input\b[^>]*\btype\s*=\s*["']?password["']?[^>]*\bvalue\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)"#,
        )
        .unwrap()
    })
}

fn password_input_value_before_type_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?is)(<input\b[^>]*\bvalue\s*=\s*)(?:"[^"]*"|'[^']*'|[^\s>]+)([^>]*\btype\s*=\s*["']?password["']?)"#,
        )
        .unwrap()
    })
}

fn email_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b").unwrap()
    })
}

/// Configuration controlling DOM grab normalization and redaction.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DomGrabConfig {
    pub max_html_bytes: usize,
    pub redact_emails: bool,
    pub elide_scripts: bool,
}

impl Default for DomGrabConfig {
    fn default() -> Self {
        Self {
            max_html_bytes: DEFAULT_DOM_GRAB_MAX_HTML_BYTES,
            redact_emails: false,
            elide_scripts: true,
        }
    }
}

/// Raw DOM element payload captured from browser DevTools inspection.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct DomGrabInput {
    pub tag: String,
    #[serde(default)] pub selector: Option<String>,
    #[serde(default)] pub aria_name: Option<String>,
    #[serde(default)] pub text_preview: Option<String>,
    #[serde(default)] pub outer_html: String,
    #[serde(default)] pub computed_styles: BTreeMap<String, String>,
    #[serde(default)] pub attributes: BTreeMap<String, String>,
    #[serde(default)] pub ancestor_path: Vec<String>,
    #[serde(default)] pub source_location: Option<String>,
}

/// Metadata describing inline HTML truncation and optional CCR spill.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DomGrabSpill {
    pub ccr_hash: Option<String>,
    pub raw_bytes: usize,
    pub inline_bytes: usize,
    pub truncated: bool,
    pub summary: String,
}

/// Compact, secret-redacted DOM grab ready for agent prompt injection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct NormalizedDomGrab {
    pub tag: String,
    pub selector: Option<String>,
    pub aria_name: Option<String>,
    pub text_preview: Option<String>,
    pub outer_html: String,
    pub computed_styles: BTreeMap<String, String>,
    pub attributes: BTreeMap<String, String>,
    pub ancestor_path: Vec<String>,
    pub source_location: Option<String>,
    pub raw_tokens: usize,
    pub normalized_tokens: usize,
    pub spill: DomGrabSpill,
}

/// Normalize camelCase or mixed-case CSS property names into lowercase kebab-case.
pub fn normalize_css_prop_name(name: &str) -> String {
    let trimmed = name.trim();
    let mut out = String::with_capacity(trimmed.len() + 4);
    for (idx, ch) in trimmed.chars().enumerate() {
        if ch.is_ascii_uppercase() {
            if idx > 0 && !out.ends_with('-') {
                out.push('-');
            }
            out.push(ch.to_ascii_lowercase());
        } else {
            out.push(ch.to_ascii_lowercase());
        }
    }
    out
}

/// Retain only the 16 allowlisted computed CSS properties, normalized to kebab-case.
pub fn filter_computed_styles(styles: &BTreeMap<String, String>) -> BTreeMap<String, String> {
    let mut filtered = BTreeMap::new();
    for (key, value) in styles {
        let norm = normalize_css_prop_name(key);
        if ALLOWED_COMPUTED_STYLE_PROPS.contains(&norm.as_str()) {
            let clean_val = value.trim();
            if !clean_val.is_empty() {
                filtered.insert(norm, clean_val.to_string());
            }
        }
    }
    filtered
}

/// Elide noisy `<script>`, `<svg>`, `<style>`, oversized inline `style`/`d`, and base64 blobs.
pub fn elide_dom_noise(html: &str, elide_scripts: bool) -> String {
    if html.is_empty() {
        return String::new();
    }
    let stage1 = if elide_scripts {
        script_block_re()
            .replace_all(html, |caps: &regex::Captures| {
                format!("<script [elided: {} chars]/>", caps[0].len())
            })
            .into_owned()
    } else {
        html.to_string()
    };
    elide_svg_and_style_noise(&stage1)
}

/// Redact bearer tokens, API keys, password input values, sensitive kv pairs, and optional emails.
pub fn redact_dom_text(input: &str, redact_emails: bool) -> String {
    if input.is_empty() {
        return String::new();
    }
    let s1 = password_input_value_re().replace_all(input, "$1\"[REDACTED]\"");
    let s2 = password_input_value_before_type_re().replace_all(&s1, "$1\"[REDACTED]\"$2");
    let s3 = redact_sensitive_browser_text(&s2);
    if redact_emails {
        email_re().replace_all(&s3, "[REDACTED_EMAIL]").into_owned()
    } else {
        s3
    }
}

fn is_sensitive_attr(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    SENSITIVE_ATTR_NAMES.contains(&lower.as_str())
        || lower.contains("password")
        || lower.contains("secret")
        || lower.ends_with("-token")
        || lower.ends_with("_token")
        || lower.ends_with("-key")
        || lower.ends_with("_key")
}

fn redact_attributes(
    attrs: &BTreeMap<String, String>,
    redact_emails: bool,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let is_password_input = attrs
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("type") && v.trim().eq_ignore_ascii_case("password"));
    for (k, v) in attrs {
        if is_sensitive_attr(k) || (is_password_input && k.eq_ignore_ascii_case("value")) {
            out.insert(k.clone(), "[REDACTED]".to_string());
        } else {
            out.insert(k.clone(), redact_dom_text(v, redact_emails));
        }
    }
    out
}

/// Normalize a raw [`DomGrabInput`], capping inline `outer_html` and spilling redacted excess
/// to `ccr` when provided.
pub fn normalize_dom_grab(
    input: &DomGrabInput,
    config: &DomGrabConfig,
    ccr: Option<&CcrStore>,
) -> NormalizedDomGrab {
    let max_bytes = config.max_html_bytes.max(128);
    let computed_styles = filter_computed_styles(&input.computed_styles);
    let attributes = redact_attributes(&input.attributes, config.redact_emails);
    let aria_name = input.aria_name.as_deref().map(|s| redact_dom_text(s, config.redact_emails));
    let text_preview = input.text_preview.as_deref().map(|s| redact_dom_text(s, config.redact_emails));

    let raw_bytes = input.outer_html.len();
    let raw_tokens = estimate_tokens(&input.outer_html);

    let elided = elide_dom_noise(&input.outer_html, config.elide_scripts);
    let cleaned = redact_dom_text(&elided, config.redact_emails);

    let (outer_html, ccr_hash, truncated, summary) = if cleaned.len() <= max_bytes {
        let note = format!(
            "dom_grab <{}> inline ({} / {} raw bytes, {} styles kept)",
            input.tag,
            cleaned.len(),
            raw_bytes,
            computed_styles.len()
        );
        (cleaned, None, false, note)
    } else {
        let preview = truncate_utf8_head_tail(&cleaned, max_bytes, 0.65, None);
        let spilled_hash = ccr.and_then(|store| {
            store
                .put(&cleaned, &preview, "dom_grab", &format!("dom:{}", input.tag))
                .ok()
        });
        let capped = match spilled_hash.as_deref() {
            Some(hash) => {
                let marker = format!("<<ccr:{hash}>>");
                truncate_utf8_head_tail(&cleaned, max_bytes, 0.65, Some(&marker))
            }
            None => preview,
        };
        let (tag, len) = (input.tag.as_str(), computed_styles.len());
        let note = match spilled_hash.as_deref() {
            Some(hash) => format!(
                "dom_grab <{tag}> capped at {}/{raw_bytes} bytes (spilled <<ccr:{hash}>>, {len} styles kept)",
                capped.len()
            ),
            None => format!(
                "dom_grab <{tag}> capped at {}/{raw_bytes} bytes (no CCR store, {len} styles kept)",
                capped.len()
            ),
        };
        (capped, spilled_hash, true, note)
    };

    let inline_bytes = outer_html.len();
    let normalized_tokens = estimate_tokens(&outer_html);

    NormalizedDomGrab {
        tag: input.tag.clone(),
        selector: input.selector.clone(),
        aria_name,
        text_preview,
        outer_html,
        computed_styles,
        attributes,
        ancestor_path: input.ancestor_path.clone(),
        source_location: input.source_location.clone(),
        raw_tokens,
        normalized_tokens,
        spill: DomGrabSpill { ccr_hash, raw_bytes, inline_bytes, truncated, summary },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ContextStore;

    #[test]
    fn allowlists_exactly_16_css_props_and_normalizes_camel_case() {
        let input_pairs = [
            ("display", "flex"), ("flexDirection", "column"),
            ("backgroundColor", "rgb(10, 12, 16)"), ("gridTemplateColumns", "1fr 1fr"),
            ("fontSize", "14px"), ("boxShadow", "0 4px 12px black"),
            ("zIndex", "99"), ("cursor", "pointer"),
        ];
        let styles: BTreeMap<String, String> = input_pairs
            .into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        let filtered = filter_computed_styles(&styles);
        assert_eq!(ALLOWED_COMPUTED_STYLE_PROPS.len(), 16);
        for (k, v) in [
            ("display", "flex"), ("flex-direction", "column"),
            ("background-color", "rgb(10, 12, 16)"),
            ("grid-template-columns", "1fr 1fr"), ("font-size", "14px"),
        ] {
            assert_eq!(filtered.get(k).map(String::as_str), Some(v));
        }
        assert!(!filtered.contains_key("box-shadow"));
        assert!(!filtered.contains_key("z-index"));
        assert!(!filtered.contains_key("cursor"));
    }

    #[test]
    fn elides_svg_style_and_script_subtrees() {
        let html = format!(
            "<div><script>window.__INIT__ = '{}';</script><style>.x {{ color: red; padding: 12px; margin: 4px; background: #fff; }}</style><svg viewBox=\"0 0 24 24\"><path d=\"{}\"/></svg><span>Keep me</span></div>",
            "a".repeat(80),
            "M10 10 ".repeat(20)
        );
        let elided = elide_dom_noise(&html, true);
        assert!(elided.contains("<script [elided:"));
        assert!(elided.contains("<style [elided:"));
        assert!(elided.contains("<svg [elided:"));
        assert!(elided.contains("<span>Keep me</span>"));
        assert!(!elided.contains("window.__INIT__"));
    }

    #[test]
    fn redacts_secrets_passwords_and_optional_emails() {
        let attrs: BTreeMap<String, String> = [
            ("type", "password"), ("value", "hunter2-secret"),
            ("data-token", "tok_live_123456"), ("id", "login-input"),
        ].into_iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();

        let input = DomGrabInput {
            tag: "input".to_string(),
            aria_name: Some("Bearer sk-ant-api03-secretvalue1234567890".to_string()),
            text_preview: Some("Contact dev@example.com for help".to_string()),
            outer_html: "<input type=\"password\" value=\"supersecret123\" data-note=\"Bearer eyJhbGciOiJIUzI1NiJ9.abcdef.ghijkl\" />".to_string(),
            attributes: attrs,
            ..Default::default()
        };

        let keep_email = normalize_dom_grab(&input, &DomGrabConfig::default(), None);
        assert_eq!(keep_email.attributes.get("value").map(String::as_str), Some("[REDACTED]"));
        assert_eq!(keep_email.attributes.get("data-token").map(String::as_str), Some("[REDACTED]"));
        assert_eq!(keep_email.attributes.get("id").map(String::as_str), Some("login-input"));
        assert!(!keep_email.outer_html.contains("supersecret123"));
        assert!(!keep_email.outer_html.contains("eyJhbGciOiJIUzI1NiJ9"));
        assert!(keep_email.text_preview.as_deref().unwrap().contains("dev@example.com"));

        let strip_email_cfg = DomGrabConfig { redact_emails: true, ..Default::default() };
        let redacted = normalize_dom_grab(&input, &strip_email_cfg, None);
        assert_eq!(redacted.text_preview.as_deref(), Some("Contact [REDACTED_EMAIL] for help"));
    }

    #[test]
    fn caps_outer_html_at_1536_bytes_and_spills_redacted_payload_to_ccr() {
        let store = ContextStore::open_in_memory().unwrap();
        let ccr = CcrStore::new(store);
        let body = format!(
            "<section>{}</section>",
            (0..80)
                .map(|i| format!("<p>paragraph-{i:03} Bearer tok_secret_{i:04} payload content</p>"))
                .collect::<String>()
        );
        let input = DomGrabInput {
            tag: "section".to_string(),
            outer_html: body.clone(),
            ..Default::default()
        };

        let normalized = normalize_dom_grab(&input, &DomGrabConfig::default(), Some(&ccr));
        assert!(normalized.spill.truncated);
        assert!(normalized.outer_html.len() <= DEFAULT_DOM_GRAB_MAX_HTML_BYTES);
        let hash = normalized.spill.ccr_hash.expect("expected CCR hash");
        assert!(normalized.outer_html.contains(&format!("<<ccr:{hash}>>")));

        let entry = ccr.retrieve(&hash).unwrap();
        assert!(!entry.original_text.contains("tok_secret_0001"));
        assert!(entry.original_text.contains("paragraph-079"));
    }
}
