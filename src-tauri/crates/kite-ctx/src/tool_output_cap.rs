//! Universal per-tool output cap (`16_384` bytes) with auto-CCR spill.
//!
//! Enforces a consistent inline ceiling for native agent and plugin MCP tool
//! responses, optionally redacting sensitive tokens before both inline output
//! and `CcrStore` persistence.

use std::borrow::Cow;

use serde::{Deserialize, Serialize};

use crate::browser_cache::redact_sensitive_browser_text;
use crate::ccr_store::CcrStore;
use crate::output_budget::{truncate_utf8_head_tail, GENERAL_HEAD_RATIO};
use crate::tokens::estimate_tokens;

/// Default inline byte budget shared by native agent and plugin MCP tools.
pub const DEFAULT_TOOL_OUTPUT_CAP_BYTES: usize = 16_384;

/// Minimum allowed cap so head+tail framing and `<<ccr:HASH>>` markers remain valid.
const MIN_TOOL_OUTPUT_CAP_BYTES: usize = 128;

/// Configuration for [`cap_tool_output`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ToolOutputCapConfig {
    pub max_bytes: usize,
    pub head_ratio: f64,
    pub tool_name: String,
    pub redact_secrets: bool,
}

impl Default for ToolOutputCapConfig {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_TOOL_OUTPUT_CAP_BYTES,
            head_ratio: GENERAL_HEAD_RATIO,
            tool_name: "tool".to_string(),
            redact_secrets: false,
        }
    }
}

impl ToolOutputCapConfig {
    /// Build a default 16 KB cap configuration tagged with `tool_name`.
    pub fn for_tool(tool_name: impl Into<String>) -> Self {
        Self {
            tool_name: tool_name.into(),
            ..Self::default()
        }
    }
}

/// Outcome returned by [`cap_tool_output`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ToolOutputCapResult {
    pub text: String,
    pub raw_bytes: usize,
    pub capped_bytes: usize,
    pub truncated: bool,
    pub ccr_hash: Option<String>,
    pub tokens_saved: usize,
    pub summary: String,
}

/// Enforce the universal per-tool output byte cap, optionally redacting secrets
/// prior to both inline output and CCR spill storage.
pub fn cap_tool_output(
    raw: &str,
    cfg: &ToolOutputCapConfig,
    ccr: Option<&CcrStore>,
) -> ToolOutputCapResult {
    let raw_bytes = raw.len();
    let raw_tokens = estimate_tokens(raw);
    let max_bytes = cfg.max_bytes.max(MIN_TOOL_OUTPUT_CAP_BYTES);
    let tool_label = if cfg.tool_name.trim().is_empty() {
        "tool"
    } else {
        cfg.tool_name.trim()
    };

    let cleaned: Cow<'_, str> = if cfg.redact_secrets {
        Cow::Owned(redact_sensitive_browser_text(raw))
    } else {
        Cow::Borrowed(raw)
    };

    let (text, truncated, ccr_hash, summary) = if cleaned.len() <= max_bytes {
        let out = cleaned.into_owned();
        let note = if cfg.redact_secrets {
            format!("tool_output_cap({tool_label}) inline redacted ({}/{raw_bytes} bytes)", out.len())
        } else {
            format!("tool_output_cap({tool_label}) passthrough ({}/{raw_bytes} bytes)", out.len())
        };
        (out, false, None, note)
    } else {
        let preview = truncate_utf8_head_tail(&cleaned, max_bytes, cfg.head_ratio, None);
        let spilled_hash = ccr.and_then(|store| {
            store
                .put(&cleaned, &preview, "tool_output_cap", tool_label)
                .ok()
        });
        let capped = match spilled_hash.as_deref() {
            Some(hash) => {
                let marker = format!("<<ccr:{hash}>>");
                truncate_utf8_head_tail(&cleaned, max_bytes, cfg.head_ratio, Some(&marker))
            }
            None => preview,
        };
        let note = match spilled_hash.as_deref() {
            Some(hash) => format!(
                "tool_output_cap({tool_label}) capped {}/{raw_bytes} bytes (spilled <<ccr:{hash}>> — run `kite ctx retrieve {hash}`)",
                capped.len()
            ),
            None => format!(
                "tool_output_cap({tool_label}) capped {}/{raw_bytes} bytes (no CCR store)",
                capped.len()
            ),
        };
        (capped, true, spilled_hash, note)
    };

    let capped_bytes = text.len();
    let tokens_saved = raw_tokens.saturating_sub(estimate_tokens(&text));

    ToolOutputCapResult {
        text,
        raw_bytes,
        capped_bytes,
        truncated,
        ccr_hash,
        tokens_saved,
        summary,
    }
}

/// Cap tool output using the default 16 KB ceiling and head/tail ratio.
pub fn cap_tool_output_default(
    raw: &str,
    tool_name: &str,
    ccr: Option<&CcrStore>,
) -> ToolOutputCapResult {
    cap_tool_output(raw, &ToolOutputCapConfig::for_tool(tool_name), ccr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ContextStore;

    fn make_ccr() -> CcrStore {
        CcrStore::new(ContextStore::open_in_memory().unwrap())
    }

    #[test]
    fn under_cap_passes_through_unmodified() {
        let ccr = make_ccr();
        let raw = "ok: 3 checks passed\nwarning: none\n";
        let res = cap_tool_output_default(raw, "mcp_status", Some(&ccr));

        assert!(!res.truncated);
        assert_eq!(res.text, raw);
        assert_eq!(res.raw_bytes, raw.len());
        assert_eq!(res.capped_bytes, raw.len());
        assert_eq!(res.ccr_hash, None);
        assert_eq!(res.tokens_saved, 0);
        assert_eq!(ccr.len().unwrap(), 0);
    }

    #[test]
    fn over_16kb_truncates_head_tail_and_spills_full_payload_to_ccr() {
        let ccr = make_ccr();
        let mut lines = vec!["HEAD_ANCHOR: tool execution started".to_string()];
        for i in 0..420 {
            lines.push(format!(
                "row-{i:03}: verbose diagnostic payload line padding for tool output cap verification"
            ));
        }
        lines.push("TAIL_ANCHOR: tool execution complete".to_string());
        let raw = lines.join("\n");
        assert!(raw.len() > DEFAULT_TOOL_OUTPUT_CAP_BYTES * 2);

        let res = cap_tool_output_default(&raw, "mcp_search", Some(&ccr));

        assert!(res.truncated);
        assert!(res.capped_bytes <= DEFAULT_TOOL_OUTPUT_CAP_BYTES);
        assert_eq!(res.raw_bytes, raw.len());
        assert!(res.tokens_saved > 0);
        assert!(res.text.contains("HEAD_ANCHOR: tool execution started"));
        assert!(res.text.contains("TAIL_ANCHOR: tool execution complete"));

        let hash = res.ccr_hash.expect("expected CCR spill hash");
        assert!(res.text.contains(&format!("<<ccr:{hash}>>")));
        assert!(res.summary.contains(&hash));

        let stored = ccr.retrieve(&hash).unwrap();
        assert_eq!(stored.original_text, raw);
        assert_eq!(stored.tool_name, "mcp_search");
    }

    #[test]
    fn over_cap_without_ccr_store_still_enforces_byte_limit() {
        let raw = format!("start\n{}\nend", "payload-chunk-".repeat(2_000));
        let res = cap_tool_output_default(&raw, "native_exec", None);

        assert!(res.truncated);
        assert!(res.capped_bytes <= DEFAULT_TOOL_OUTPUT_CAP_BYTES);
        assert_eq!(res.ccr_hash, None);
        assert!(res.text.contains("start"));
        assert!(res.text.contains("end"));
        assert!(res.summary.contains("no CCR store"));
    }

    #[test]
    fn multibyte_utf8_boundaries_remain_valid_under_cap() {
        let raw = format!("inicio 🚀\n{}\nfin ✅", "日本語テスト出力行\n".repeat(1_200));
        let cfg = ToolOutputCapConfig {
            max_bytes: 2_048,
            head_ratio: 0.4,
            tool_name: "utf8_tool".to_string(),
            redact_secrets: false,
        };
        let res = cap_tool_output(&raw, &cfg, None);

        assert!(res.truncated);
        assert!(res.capped_bytes <= 2_048);
        assert!(res.text.contains("inicio 🚀"));
        assert!(res.text.contains("fin ✅"));
        assert!(std::str::from_utf8(res.text.as_bytes()).is_ok());
    }

    #[test]
    fn redacts_secrets_in_inline_output_and_ccr_spill_when_enabled() {
        let ccr = make_ccr();
        let secret_bearer = "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload123.sig456";
        let secret_key = "api_key=sk-testsecretkeyvalue1234567890";

        let short_raw = format!("header: {secret_bearer}\n{secret_key}\n");
        let kept = cap_tool_output(
            &short_raw,
            &ToolOutputCapConfig {
                redact_secrets: false,
                ..ToolOutputCapConfig::for_tool("unredacted")
            },
            Some(&ccr),
        );
        assert_eq!(kept.text, short_raw);

        let redacted_inline = cap_tool_output(
            &short_raw,
            &ToolOutputCapConfig {
                redact_secrets: true,
                ..ToolOutputCapConfig::for_tool("redacted_inline")
            },
            Some(&ccr),
        );
        assert!(!redacted_inline.truncated);
        assert!(!redacted_inline.text.contains("sig456"));
        assert!(!redacted_inline.text.contains("sk-testsecretkeyvalue1234567890"));
        assert!(redacted_inline.text.contains("[REDACTED]"));

        let large_raw = format!(
            "Authorization: {secret_bearer}\n{secret_key}\n{}",
            "diagnostic-line-padding-0123456789\n".repeat(600)
        );
        let spilled = cap_tool_output(
            &large_raw,
            &ToolOutputCapConfig {
                redact_secrets: true,
                ..ToolOutputCapConfig::for_tool("redacted_spill")
            },
            Some(&ccr),
        );
        assert!(spilled.truncated);
        assert!(spilled.capped_bytes <= DEFAULT_TOOL_OUTPUT_CAP_BYTES);
        assert!(!spilled.text.contains("sig456"));
        assert!(!spilled.text.contains("sk-testsecretkeyvalue1234567890"));

        let hash = spilled.ccr_hash.expect("expected CCR hash");
        let stored = ccr.retrieve(&hash).unwrap();
        assert!(!stored.original_text.contains("sig456"));
        assert!(!stored.original_text.contains("sk-testsecretkeyvalue1234567890"));
        assert!(stored.original_text.contains("[REDACTED]"));
    }

    #[test]
    fn empty_input_returns_clean_passthrough() {
        let res = cap_tool_output_default("", " ", None);
        assert!(!res.truncated);
        assert_eq!(res.text, "");
        assert_eq!(res.raw_bytes, 0);
        assert_eq!(res.capped_bytes, 0);
        assert_eq!(res.tokens_saved, 0);
        assert!(res.summary.contains("tool_output_cap(tool)"));
    }
}
