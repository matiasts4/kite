//! Pure-Rust terminal context normalizer for copy-to-chat and quick-command handoffs.
//!
//! Strips ANSI/OSC/CSI escape sequences, collapses redundant carriage-return and
//! spinner progress lines, caps inline output at `6144` bytes with head+tail
//! preservation, and optionally spills overflow to [`CcrStore`].

use serde::{Deserialize, Serialize};

use crate::ccr_store::CcrStore;
use crate::lossless::strip_ansi;
use crate::output_budget::truncate_utf8_head_tail;
use crate::tokens::estimate_tokens;

/// Default inline byte budget for normalized terminal transcripts.
pub const DEFAULT_TERMINAL_CONTEXT_MAX_BYTES: usize = 6_144;

/// Default head share when truncating terminal output (biased toward recent tail output).
pub const DEFAULT_TERMINAL_HEAD_RATIO: f64 = 0.35;

const BRAILLE_SPINNER_CHARS: &[char] = &['⠋', '⠙', '⠹', '⠸', '⠼', '⠴', '⠦', '⠧', '⠇', '⠏'];

/// Configuration for [`normalize_terminal_context`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TerminalContextConfig {
    pub max_bytes: usize,
    pub head_ratio: f64,
    pub label: String,
}

impl Default for TerminalContextConfig {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_TERMINAL_CONTEXT_MAX_BYTES,
            head_ratio: DEFAULT_TERMINAL_HEAD_RATIO,
            label: "terminal_context".to_string(),
        }
    }
}

/// Normalized terminal transcript ready for inline chat context injection.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TerminalContextResult {
    pub text: String,
    pub raw_bytes: usize,
    pub normalized_bytes: usize,
    pub raw_tokens: usize,
    pub normalized_tokens: usize,
    pub truncated: bool,
    pub ccr_hash: Option<String>,
    pub collapsed_lines: usize,
    pub summary: String,
}

/// Strip ANSI CSI, OSC, DCS, ISO-2022 escape sequences, BEL characters, and
/// `\r`-overwritten progress frames while preserving clean `\n` line endings.
pub fn strip_terminal_escapes(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    let stripped = strip_ansi(raw);
    let mut out = String::with_capacity(stripped.len());
    for line in stripped.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        for ch in line.chars() {
            if ch != '\x07' {
                out.push(ch);
            }
        }
        out.push('\n');
    }
    out.pop();
    out
}

/// Extract a canonical signature for transient spinner/progress lines so consecutive
/// status updates collapse cleanly down to their final state.
fn progress_signature(line: &str) -> Option<&str> {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return None;
    }

    // Braille spinner prefix (e.g. "⠋ Installing packages...")
    if let Some(first) = trimmed.chars().next() {
        if BRAILLE_SPINNER_CHARS.contains(&first) {
            let rest = trimmed[first.len_utf8()..].trim_start();
            return Some(rest);
        }
    }

    // ASCII spinner prefix (e.g. "| Building...", "/ Building...", "- Building...")
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2
        && matches!(bytes[0], b'-' | b'\\' | b'|' | b'/')
        && bytes[1].is_ascii_whitespace()
    {
        return Some(trimmed[1..].trim_start());
    }

    // Progress bar / percentage line (e.g. "Downloading crate 42%", "Build [=====>  ] 80%")
    if let Some(pct_idx) = trimmed.rfind('%') {
        let prefix_bytes = &trimmed.as_bytes()[..pct_idx];
        let mut digit_start = pct_idx;
        while digit_start > 0 && prefix_bytes[digit_start - 1].is_ascii_digit() {
            digit_start -= 1;
        }
        if digit_start < pct_idx {
            let mut label_end = digit_start;
            while label_end > 0
                && matches!(
                    prefix_bytes[label_end - 1],
                    b' ' | b'\t' | b'[' | b']' | b'=' | b'-' | b'>' | b'#' | b'.' | b':'
                )
            {
                label_end -= 1;
            }
            if label_end >= 3 {
                return Some(trimmed[..label_end].trim_end());
            }
        }
    }

    None
}

/// Collapse consecutive duplicate spinner/progress lines (retaining the final line of each run)
/// and fold runs of more than two blank lines down to a single blank line.
pub fn collapse_progress_lines(cleaned: &str) -> (String, usize) {
    if cleaned.is_empty() {
        return (String::new(), 0);
    }
    let had_trailing_nl = cleaned.ends_with('\n');
    let mut out: Vec<&str> = Vec::new();
    let mut collapsed = 0usize;
    let mut prev_sig: Option<&str> = None;
    let mut blank_run = 0usize;

    for line in cleaned.split('\n') {
        if had_trailing_nl && line.is_empty() && out.last().is_none() && cleaned == "\n" {
            return ("\n".to_string(), 0);
        }
        if line.trim().is_empty() {
            prev_sig = None;
            blank_run += 1;
            if blank_run == 1 {
                out.push("");
            } else {
                collapsed += 1;
            }
            continue;
        }
        blank_run = 0;

        let sig = progress_signature(line);
        if let (Some(prev), Some(curr)) = (prev_sig, sig) {
            if prev.eq_ignore_ascii_case(curr) {
                if let Some(last) = out.last_mut() {
                    *last = line;
                }
                collapsed += 1;
                continue;
            }
        }

        prev_sig = sig;
        out.push(line);
    }

    let mut joined = out.join("\n");
    if had_trailing_nl && !joined.ends_with('\n') {
        joined.push('\n');
    }
    (joined, collapsed)
}

/// Normalize terminal output using [`TerminalContextConfig`], capping inline text with
/// head+tail preservation and spilling overflow into `ccr` when supplied.
pub fn normalize_terminal_context(
    raw: &str,
    config: &TerminalContextConfig,
    ccr: Option<&CcrStore>,
) -> TerminalContextResult {
    let max_bytes = config.max_bytes.max(128);
    let raw_bytes = raw.len();
    let raw_tokens = estimate_tokens(raw);

    let stripped = strip_terminal_escapes(raw);
    let (collapsed_text, collapsed_lines) = collapse_progress_lines(&stripped);

    let (text, ccr_hash, truncated, summary) = if collapsed_text.len() <= max_bytes {
        let note = format!(
            "terminal_context inline ({}/{} raw bytes, {} spinner/blank lines collapsed)",
            collapsed_text.len(),
            raw_bytes,
            collapsed_lines
        );
        (collapsed_text, None, false, note)
    } else {
        let preview = truncate_utf8_head_tail(&collapsed_text, max_bytes, config.head_ratio, None);
        let spilled_hash = ccr.and_then(|store| {
            store
                .put(&collapsed_text, &preview, "terminal_context", &config.label)
                .ok()
        });
        let capped = match spilled_hash.as_deref() {
            Some(hash) => {
                let marker = format!("<<ccr:{hash}>>");
                truncate_utf8_head_tail(
                    &collapsed_text,
                    max_bytes,
                    config.head_ratio,
                    Some(&marker),
                )
            }
            None => preview,
        };
        let note = match spilled_hash.as_deref() {
            Some(hash) => format!(
                "terminal_context capped at {}/{} bytes (spilled <<ccr:{hash}>>, {} lines collapsed)",
                capped.len(),
                raw_bytes,
                collapsed_lines
            ),
            None => format!(
                "terminal_context capped at {}/{} bytes (no CCR store, {} lines collapsed)",
                capped.len(),
                raw_bytes,
                collapsed_lines
            ),
        };
        (capped, spilled_hash, true, note)
    };

    let normalized_bytes = text.len();
    let normalized_tokens = estimate_tokens(&text);

    TerminalContextResult {
        text,
        raw_bytes,
        normalized_bytes,
        raw_tokens,
        normalized_tokens,
        truncated,
        ccr_hash,
        collapsed_lines,
        summary,
    }
}

/// Normalize terminal output using [`TerminalContextConfig::default()`].
pub fn normalize_terminal_context_default(
    raw: &str,
    ccr: Option<&CcrStore>,
) -> TerminalContextResult {
    normalize_terminal_context(raw, &TerminalContextConfig::default(), ccr)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ContextStore;

    #[test]
    fn strips_ansi_osc_csi_and_bel_sequences() {
        let raw = "\x1b]0;build-window\x07\x1b[32mPASS\x1b[0m \x1b[1;34msrc/lib.rs\x1b[0m\r\n\x1b]8;;https://example.com\x1b\\link\x1b]8;;\x1b\\\x07\n";
        let cleaned = strip_terminal_escapes(raw);
        assert_eq!(cleaned, "PASS src/lib.rs\nlink\n");
    }

    #[test]
    fn collapses_cr_progress_and_spinner_runs_keeping_final_frame() {
        let raw = "Downloading 10%\rDownloading 50%\rDownloading 100%\n\
                   ⠋ Compiling crate\n\
                   ⠙ Compiling crate\n\
                   ⠹ Compiling crate\n\
                   Downloading [=>   ] 20%\n\
                   Downloading [==>  ] 60%\n\
                   Downloading [====>] 100%\n\n\n\nDone!";
        let res = normalize_terminal_context_default(raw, None);
        assert!(!res.truncated);
        assert_eq!(
            res.text,
            "Downloading 100%\n⠹ Compiling crate\nDownloading [====>] 100%\n\nDone!"
        );
        assert!(res.collapsed_lines >= 6);
    }

    #[test]
    fn caps_at_6144_bytes_with_head_tail_preservation_and_ccr_spill() {
        let store = ContextStore::open_in_memory().unwrap();
        let ccr = CcrStore::new(store);
        let mut lines = vec!["HEAD_MARKER: cargo build --release".to_string()];
        for i in 0..220 {
            lines.push(format!(
                "step-{i:03}: compiling module payload segment with diagnostic details padding"
            ));
        }
        lines.push("TAIL_MARKER: error[E0599] method not found in ContextEngine".to_string());
        let raw = lines.join("\n");
        assert!(raw.len() > DEFAULT_TERMINAL_CONTEXT_MAX_BYTES * 2);

        let res = normalize_terminal_context_default(&raw, Some(&ccr));
        assert!(res.truncated);
        assert!(res.normalized_bytes <= DEFAULT_TERMINAL_CONTEXT_MAX_BYTES);
        assert!(res.text.contains("HEAD_MARKER: cargo build --release"));
        assert!(res
            .text
            .contains("TAIL_MARKER: error[E0599] method not found in ContextEngine"));

        let hash = res.ccr_hash.expect("expected CCR hash for overflow");
        assert!(res.text.contains(&format!("<<ccr:{hash}>>")));
        let stored = ccr.retrieve(&hash).unwrap();
        assert!(stored.original_text.contains("step-110:"));
    }

    #[test]
    fn handles_empty_and_multibyte_utf8_boundaries_safely() {
        let empty = normalize_terminal_context_default("", None);
        assert_eq!(empty.text, "");
        assert!(!empty.truncated);
        assert_eq!(empty.ccr_hash, None);

        let unicode = format!("start 🚀\n{}\nend ✅", "日本語テストログ行\n".repeat(400));
        let res = normalize_terminal_context_default(&unicode, None);
        assert!(res.truncated);
        assert!(res.normalized_bytes <= DEFAULT_TERMINAL_CONTEXT_MAX_BYTES);
        assert!(res.text.contains("start 🚀"));
        assert!(res.text.contains("end ✅"));
    }
}
