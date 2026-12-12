//! Incremental per-call spiral state, leakage-safe action digest, and normalized failure signatures.

use std::collections::BTreeMap;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::trace::{CanonicalToolKind, NormalizedToolCall};

/// Rolling cap on recent action entries retained in [`SpiralState::recent`].
pub const RECENT_CAP: usize = 40;

const MAX_CMD_SNIPPET_CHARS: usize = 96;

/// Point-in-time summary metrics derived from [`SpiralState`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SpiralSnapshot {
    pub turns: usize,
    pub edit_churn: usize,
    pub distinct_edit_files: usize,
    pub error_outputs: usize,
    pub test_runs: usize,
    pub repeated_fail_sigs: usize,
    pub stagnation: f64,
}

/// Incremental per-segment or whole-turn failure-loop state.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct SpiralState {
    pub turns: usize,
    pub edit_counts: BTreeMap<String, usize>,
    pub edit_order: Vec<String>,
    pub error_outputs: usize,
    pub test_runs: usize,
    pub fail_sigs: BTreeMap<String, usize>,
    pub repeated_fail_sigs: usize,
    pub recent: Vec<String>,
}

impl SpiralState {
    /// Total number of file edit operations recorded in this state.
    pub fn edit_churn(&self) -> usize {
        self.edit_counts.values().sum()
    }

    /// Number of distinct file basenames edited in this state.
    pub fn distinct_edit_files(&self) -> usize {
        self.edit_counts.len()
    }

    /// Fraction of observed failure signatures that are repeats (`0.0` when no failures seen).
    pub fn stagnation(&self) -> f64 {
        let total: usize = self.fail_sigs.values().sum();
        if total == 0 {
            0.0
        } else {
            self.repeated_fail_sigs as f64 / total as f64
        }
    }

    /// Produce a [`SpiralSnapshot`] of derived metrics.
    pub fn snapshot(&self) -> SpiralSnapshot {
        SpiralSnapshot {
            turns: self.turns,
            edit_churn: self.edit_churn(),
            distinct_edit_files: self.distinct_edit_files(),
            error_outputs: self.error_outputs,
            test_runs: self.test_runs,
            repeated_fail_sigs: self.repeated_fail_sigs,
            stagnation: self.stagnation(),
        }
    }

    /// Record an edit against a path or basename.
    pub fn record_edit(&mut self, path_or_name: &str) {
        let Some(base) = normalize_basename(path_or_name) else {
            return;
        };
        let count = self.edit_counts.entry(base.clone()).or_insert(0);
        if *count == 0 {
            self.edit_order.push(base);
        }
        *count += 1;
    }

    /// Record an error output and fold its normalized failure signature if present.
    pub fn record_error(&mut self, output_text: Option<&str>) -> Option<String> {
        self.error_outputs += 1;
        let sig = output_text.and_then(failure_signature);
        if let Some(ref s) = sig {
            let entry = self.fail_sigs.entry(s.clone()).or_insert(0);
            if *entry > 0 {
                self.repeated_fail_sigs += 1;
            }
            *entry += 1;
        }
        sig
    }

    /// Append a leakage-safe entry to `recent`, evicting the oldest if over [`RECENT_CAP`].
    pub fn push_recent(&mut self, entry: impl Into<String>) {
        if self.recent.len() >= RECENT_CAP {
            let overflow = self.recent.len() - RECENT_CAP + 1;
            self.recent.drain(0..overflow);
        }
        self.recent.push(entry.into());
    }

    /// Fold a normalized tool call into this state.
    ///
    /// Content tools (`Read`, `Grep`, `Glob`) NEVER record errors unless `failed == Some(true)`.
    pub fn fold_tool_call(
        &mut self,
        call: &NormalizedToolCall,
        failed: Option<bool>,
        edited_basenames: &[String],
        is_test_run: bool,
        test_failed: Option<bool>,
    ) {
        self.turns += 1;

        for base in edited_basenames {
            self.record_edit(base);
        }

        if is_test_run {
            self.test_runs += 1;
        }

        let is_content_tool = matches!(
            call.canonical_kind,
            CanonicalToolKind::Read | CanonicalToolKind::Grep | CanonicalToolKind::Glob
        );

        let is_err = if is_content_tool {
            failed == Some(true)
        } else {
            failed.unwrap_or_else(|| {
                call.is_error
                    || call.exit_code.is_some_and(|c| c != 0)
                    || test_failed == Some(true)
            })
        };

        let sig = if is_err {
            self.record_error(call.output_text.as_deref())
        } else {
            None
        };

        let recent_line = format_recent_entry(call, edited_basenames, is_test_run, is_err, sig.as_deref());
        self.push_recent(recent_line);
    }

    /// Render a strictly leakage-safe digest of the last `n` actions for judge/nudge prompts.
    ///
    /// Never includes file bodies, full paths, or raw error prose — only tool names, truncated
    /// commands/patterns, basenames, and error-signature hashes.
    pub fn recent_digest(&self, n: usize, envelope: Option<f64>) -> String {
        let mut lines = Vec::new();
        let env_str = envelope
            .map(|e| format!("{e:.1}"))
            .unwrap_or_else(|| "none".to_string());
        lines.push(format!(
            "turns={} edits={} distinct_files={} errors={} tests={} repeated_sigs={} stagnation={:.2} envelope={}",
            self.turns,
            self.edit_churn(),
            self.distinct_edit_files(),
            self.error_outputs,
            self.test_runs,
            self.repeated_fail_sigs,
            self.stagnation(),
            env_str
        ));

        let start = self.recent.len().saturating_sub(n);
        for item in &self.recent[start..] {
            lines.push(format!("- {item}"));
        }
        lines.join("\n")
    }
}

/// Normalize a file path (POSIX or Windows) into its lowercase-safe basename.
pub fn normalize_basename(path: &str) -> Option<String> {
    let trimmed = path.trim().trim_matches(|c| c == '"' || c == '\'');
    if trimmed.is_empty() {
        return None;
    }
    let normalized = trimmed.replace('\\', "/");
    let trimmed_slash = normalized.trim_end_matches('/');
    let base = trimmed_slash.rsplit('/').next().unwrap_or(trimmed_slash).trim();
    if base.is_empty() || base == "." || base == ".." {
        None
    } else {
        Some(base.to_string())
    }
}

fn format_recent_entry(
    call: &NormalizedToolCall,
    edited_basenames: &[String],
    is_test_run: bool,
    is_err: bool,
    sig: Option<&str>,
) -> String {
    let mut parts = vec![call.name.clone()];
    if let Some(cmd) = call.command.as_deref() {
        let compact = cmd.split_whitespace().collect::<Vec<_>>().join(" ");
        let snippet = truncate_chars(&compact, MAX_CMD_SNIPPET_CHARS);
        if !snippet.is_empty() {
            parts.push(format!("cmd=`{snippet}`"));
        }
    } else if !edited_basenames.is_empty() {
        parts.push(format!("files=[{}]", edited_basenames.join(",")));
    } else if !call.file_paths.is_empty() {
        let bases: Vec<String> = call
            .file_paths
            .iter()
            .filter_map(|p| normalize_basename(p))
            .take(4)
            .collect();
        if !bases.is_empty() {
            parts.push(format!("files=[{}]", bases.join(",")));
        }
    } else if !call.args_summary.is_empty() {
        let snippet = truncate_chars(&call.args_summary, 48);
        parts.push(format!("args=`{snippet}`"));
    }

    if is_test_run {
        parts.push("test".to_string());
    }
    if is_err {
        if let Some(s) = sig {
            parts.push(format!("err#{s}"));
        } else {
            parts.push("err".to_string());
        }
    } else {
        parts.push("ok".to_string());
    }
    parts.join(" ")
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in s.chars().enumerate() {
        if idx >= max_chars {
            out.push_str("...");
            break;
        }
        out.push(ch);
    }
    out
}

fn err_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:error\[E\d+\]|\b(?:error|failed|failure|exception|panic|panicked|traceback|assertion|fatal|syntaxerror|typeerror|referenceerror|importerror|modulenotfounderror|cannot find|undefined|unresolved|segmentation fault)\b|exited with code [1-9]\d*|exit code [1-9]\d*)",
        )
        .expect("valid ERR_RE")
    })
}

fn hex_addr_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"0x[0-9a-fA-F]+").expect("valid hex_addr_re"))
}

fn win_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"[A-Za-z]:\\[^\s:'"()\[\],;]+"#).expect("valid win_path_re"))
}

fn posix_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r#"(?:/[A-Za-z0-9_.\-@]+)+/?"#).expect("valid posix_path_re"))
}

fn digits_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\d+").expect("valid digits_re"))
}

/// Compute a 10-hex-character SHA-256 prefix for the first error line in `text`,
/// stripping memory addresses (`0x...`), digits, and absolute POSIX/Windows paths so
/// identical recurring failures hash identically across runs.
pub fn failure_signature(text: &str) -> Option<String> {
    let line = text.lines().find(|l| err_re().is_match(l))?;
    let s1 = hex_addr_re().replace_all(line, "<hex>");
    let s2 = win_path_re().replace_all(&s1, "<path>");
    let s3 = posix_path_re().replace_all(&s2, "<path>");
    let s4 = digits_re().replace_all(&s3, "<n>");
    let normalized = s4.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }
    let mut hasher = Sha256::new();
    hasher.update(normalized.as_bytes());
    let digest = hasher.finalize();
    Some(hex::encode(&digest[..5]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_signature_normalizes_paths_hex_and_digits() {
        let a = "thread 'main' panicked at C:\\Users\\Alice\\repo\\src\\main.rs:42:9:\nerror[E0308]: mismatched types at 0x7fff1234";
        let b = "thread 'main' panicked at /home/bob/repo/src/main.rs:108:3:\nerror[E0308]: mismatched types at 0xdeadbeef";
        let sig_a = failure_signature(a).expect("sig a");
        let sig_b = failure_signature(b).expect("sig b");
        assert_eq!(sig_a.len(), 10);
        assert_eq!(sig_a, sig_b);
    }

    #[test]
    fn content_tools_ignore_error_words_unless_explicitly_failed() {
        let mut st = SpiralState::default();
        let read_call = NormalizedToolCall {
            name: "read_file".to_string(),
            canonical_kind: CanonicalToolKind::Read,
            file_paths: vec!["src/error_handler.rs".to_string()],
            output_text: Some("assert!(err.is_some()); // Error: expected failure".to_string()),
            exit_code: Some(1),
            is_error: true,
            ..Default::default()
        };

        // Even with error-looking text and flags, Read does not record an error when failed != Some(true).
        st.fold_tool_call(&read_call, None, &[], false, None);
        assert_eq!(st.error_outputs, 0);
        assert_eq!(st.repeated_fail_sigs, 0);

        // When explicitly failed == Some(true), it does record an error.
        st.fold_tool_call(&read_call, Some(true), &[], false, None);
        assert_eq!(st.error_outputs, 1);
    }

    #[test]
    fn recent_is_capped_at_40_and_digest_is_leakage_safe() {
        let mut st = SpiralState::default();
        for i in 0..50 {
            let call = NormalizedToolCall {
                name: "run_command".to_string(),
                canonical_kind: CanonicalToolKind::Shell,
                command: Some(format!("cargo test --test t_{i}")),
                output_text: Some("SECRET_FILE_BODY_LINE\nerror: assertion failed".to_string()),
                exit_code: Some(1),
                is_error: true,
                ..Default::default()
            };
            st.fold_tool_call(&call, Some(true), &["lib.rs".to_string()], true, Some(true));
        }
        assert_eq!(st.recent.len(), RECENT_CAP);
        assert_eq!(st.turns, 50);
        assert_eq!(st.edit_churn(), 50);
        assert_eq!(st.distinct_edit_files(), 1);
        assert!(st.stagnation() > 0.9);
        let digest = st.recent_digest(5, Some(18.5));
        assert!(!digest.contains("SECRET_FILE_BODY_LINE"));
        assert!(digest.contains("envelope=18.5"));
    }
}
