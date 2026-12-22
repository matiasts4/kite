//! Deterministic 4-layer thread context compactor (zero LLM calls).
//!
//! Compresses older transcript items into a bounded markdown checkpoint while preserving
//! the most recent user turns verbatim, spilling oversized tool outputs to CCR, dropping
//! closed-round reasoning blocks, and extracting user corrections and unresolved errors.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::ccr_store::CcrStore;
use crate::output_budget::{truncate_utf8_head_tail, FAILURE_HEAD_RATIO};
use crate::tokens::estimate_tokens;
use crate::trajectory_distiller::detect_user_correction;

const MAX_OBJECTIVE_CHARS: usize = 360;
const MAX_CORRECTION_CHARS: usize = 320;
const MAX_ERROR_TAIL_CHARS: usize = 320;
const MAX_RECEIPTS: usize = 24;
const MAX_TOUCHED_FILES: usize = 32;
const MAX_CORRECTIONS: usize = 12;
const MAX_ERRORS: usize = 12;
const HEAVY_TURN_MIN_ITEMS: usize = 20;
const HEAVY_TURN_FALLBACK_TAIL_ITEMS: usize = 12;
const MAX_VERBATIM_TAIL_TOKENS: usize = 48_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompactableItem {
    pub id: String,
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub tool_name: Option<String>,
    #[serde(default)]
    pub failed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadCompactionConfig {
    pub keep_recent_turns: usize,
    pub max_checkpoint_chars: usize,
    pub max_tool_preview_chars: usize,
}

impl Default for ThreadCompactionConfig {
    fn default() -> Self {
        Self { keep_recent_turns: 4, max_checkpoint_chars: 6_000, max_tool_preview_chars: 280 }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadCompactionResult {
    pub checkpoint_markdown: String,
    pub tokens_before: u64,
    pub tokens_after: u64,
    pub masked_tool_outputs: usize,
    pub dropped_reasoning_blocks: usize,
    pub preserved_corrections: usize,
    pub kept_tail_from_index: usize,
    pub ccr_hashes: Vec<String>,
}

impl ThreadCompactionResult {
    /// Returns `true` only when compaction actually split older history and achieved a net
    /// token reduction, preventing no-op compactions from resetting sessions or emitting
    /// bogus dividers.
    pub fn made_meaningful_reduction(&self) -> bool {
        self.kept_tail_from_index > 0
            && self.tokens_before > 0
            && self.tokens_after < self.tokens_before
            && (self.masked_tool_outputs > 0
                || self.dropped_reasoning_blocks > 0
                || !self.checkpoint_markdown.trim().is_empty())
    }
}

fn is_user_kind(kind: &str) -> bool {
    kind.trim().eq_ignore_ascii_case("user")
}

fn is_tool_kind(kind: &str) -> bool {
    matches!(
        kind.trim().to_ascii_lowercase().as_str(),
        "tool" | "command" | "exec" | "filechange" | "file_change"
    )
}

fn is_reasoning_kind(kind: &str) -> bool {
    matches!(kind.trim().to_ascii_lowercase().as_str(), "reasoning" | "thinking")
}

fn file_path_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[\s`'\"\(\[])([A-Za-z0-9_.\-]+(?:[\\/][A-Za-z0-9_.\-]+)+\.[A-Za-z0-9]{1,8})"#)
            .unwrap()
    })
}

fn item_label(item: &CompactableItem) -> &str {
    item.tool_name.as_deref().map(str::trim).filter(|s| !s.is_empty()).unwrap_or(item.kind.as_str())
}

fn compact_single_line(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if max_chars == 0 || collapsed.chars().count() <= max_chars {
        return collapsed;
    }
    let prefix: String = collapsed.chars().take(max_chars.saturating_sub(3)).collect();
    format!("{prefix}...")
}

fn compact_tail_preview(text: &str, max_chars: usize) -> String {
    let collapsed = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let total = collapsed.chars().count();
    if max_chars == 0 || total <= max_chars {
        return collapsed;
    }
    let tail: String = collapsed.chars().skip(total - max_chars.saturating_sub(3)).collect();
    format!("...{tail}")
}

fn collect_file_paths(text: &str, out: &mut BTreeSet<String>) {
    for cap in file_path_re().captures_iter(text) {
        if out.len() >= MAX_TOUCHED_FILES {
            break;
        }
        if let Some(m) = cap.get(1) {
            let candidate = m.as_str().replace('\\', "/");
            if !candidate.contains("://") {
                out.insert(candidate);
            }
        }
    }
}

fn sum_slice_tokens(items: &[CompactableItem]) -> usize {
    items.iter().map(|i| estimate_tokens(&i.text)).sum()
}

fn trim_tail_to_token_budget(
    items: &[CompactableItem],
    initial_start: usize,
    user_indices: &[usize],
) -> usize {
    let mut start = initial_start.min(items.len());
    if sum_slice_tokens(&items[start..]) <= MAX_VERBATIM_TAIL_TOKENS {
        return start;
    }
    // Step down retained user turns along clean human-turn boundaries before trimming intra-turn.
    for &u_idx in user_indices {
        if u_idx <= start {
            continue;
        }
        start = u_idx;
        if sum_slice_tokens(&items[start..]) <= MAX_VERBATIM_TAIL_TOKENS {
            return start;
        }
    }
    // Single heavy turn still exceeds the verbatim budget: advance past oldest items while
    // keeping at least the last 2 items verbatim.
    let max_start = items.len().saturating_sub(2);
    while start < max_start && sum_slice_tokens(&items[start..]) > MAX_VERBATIM_TAIL_TOKENS {
        start += 1;
    }
    start
}

fn find_tail_start(items: &[CompactableItem], keep_recent_turns: usize) -> usize {
    if items.is_empty() {
        return 0;
    }
    if keep_recent_turns == 0 {
        return items.len();
    }
    let user_indices: Vec<usize> = items
        .iter()
        .enumerate()
        .filter(|(_, item)| is_user_kind(&item.kind))
        .map(|(idx, _)| idx)
        .collect();
    if user_indices.is_empty() {
        let initial = if items.len() >= HEAVY_TURN_MIN_ITEMS {
            items.len().saturating_sub(HEAVY_TURN_FALLBACK_TAIL_ITEMS)
        } else {
            items.len()
        };
        return trim_tail_to_token_budget(items, initial, &user_indices);
    }
    if user_indices.len() > keep_recent_turns {
        return trim_tail_to_token_budget(
            items,
            user_indices[user_indices.len() - keep_recent_turns],
            &user_indices,
        );
    }
    // Heavy-tool threads often have <= 4 human user turns but hundreds of tool/reasoning items.
    // Step down retained turns before falling back to an intra-turn tail split so compaction
    // still frees context instead of no-oping at index 0.
    if items.len() >= HEAVY_TURN_MIN_ITEMS {
        for retained in [2usize, 1usize] {
            if user_indices.len() > retained {
                let candidate = user_indices[user_indices.len() - retained];
                if candidate >= 4 && items.len().saturating_sub(candidate) <= HEAVY_TURN_MIN_ITEMS * 3 {
                    return trim_tail_to_token_budget(items, candidate, &user_indices);
                }
            }
        }
        let fallback = items.len().saturating_sub(HEAVY_TURN_FALLBACK_TAIL_ITEMS);
        if fallback > 0 {
            return trim_tail_to_token_budget(items, fallback, &user_indices);
        }
    }
    // Short thread: keep existing user turns while compacting any pre-user items.
    user_indices[0]
}

fn push_section(sections: &mut Vec<String>, heading: &str, lines: &[String]) {
    if lines.is_empty() {
        return;
    }
    let mut block = format!("## {heading}\n");
    for line in lines {
        block.push_str(line);
        block.push('\n');
    }
    sections.push(block.trim_end().to_string());
}

/// Deterministically compacts older thread items into a bounded markdown checkpoint
/// while keeping recent turns verbatim.
pub fn compact_thread_items(
    items: &[CompactableItem],
    instructions: Option<&str>,
    config: &ThreadCompactionConfig,
    ccr: Option<&CcrStore>,
) -> ThreadCompactionResult {
    let tokens_before: u64 = items.iter().map(|i| estimate_tokens(&i.text) as u64).sum();
    let kept_tail_from_index = find_tail_start(items, config.keep_recent_turns);
    let (older, tail) = items.split_at(kept_tail_from_index);

    let mut masked_tool_outputs = 0usize;
    let mut dropped_reasoning_blocks = 0usize;
    let mut preserved_corrections = 0usize;
    let mut ccr_hashes: Vec<String> = Vec::new();
    let mut first_user: Option<&str> = None;
    let mut latest_user: Option<&str> = None;
    let mut corrections: Vec<String> = Vec::new();
    let mut touched_files: BTreeSet<String> = BTreeSet::new();
    let mut tool_receipts: Vec<String> = Vec::new();
    let mut open_errors: Vec<String> = Vec::new();

    for item in older {
        // Layer 2: Drop closed-round reasoning / thinking blocks.
        if is_reasoning_kind(&item.kind) {
            dropped_reasoning_blocks += 1;
            continue;
        }
        if is_user_kind(&item.kind) {
            let trimmed = item.text.trim();
            if !trimmed.is_empty() {
                if first_user.is_none() {
                    first_user = Some(trimmed);
                }
                latest_user = Some(trimmed);
                if detect_user_correction(trimmed) {
                    preserved_corrections += 1;
                    if corrections.len() < MAX_CORRECTIONS {
                        corrections.push(format!("- {}", compact_single_line(trimmed, MAX_CORRECTION_CHARS)));
                    }
                }
            }
            continue;
        }

        let mut spilled_marker: Option<String> = None;
        let label = item_label(item);
        // Layer 1: Observation masking + CCR spill for oversized tool/exec/fileChange outputs.
        if is_tool_kind(&item.kind) {
            collect_file_paths(&item.text, &mut touched_files);
            if item.text.chars().count() > config.max_tool_preview_chars {
                let preview = compact_single_line(&item.text, config.max_tool_preview_chars);
                let marker = ccr.and_then(|store| {
                    store.put(&item.text, &preview, "thread_compaction", label).ok().map(|hash| {
                        ccr_hashes.push(hash.clone());
                        format!("<<ccr:{hash}>>")
                    })
                });
                masked_tool_outputs += 1;
                if tool_receipts.len() < MAX_RECEIPTS {
                    let suffix = marker.as_deref().map(|m| format!(" {m}")).unwrap_or_default();
                    tool_receipts.push(format!("- [{label}] {preview}{suffix}"));
                }
                spilled_marker = marker;
            } else if !item.text.trim().is_empty() && tool_receipts.len() < MAX_RECEIPTS {
                let preview = compact_single_line(&item.text, config.max_tool_preview_chars);
                tool_receipts.push(format!("- [{label}] {preview}"));
            }
        }

        if item.failed && open_errors.len() < MAX_ERRORS {
            let tail_preview = compact_tail_preview(&item.text, MAX_ERROR_TAIL_CHARS);
            let suffix = spilled_marker.as_deref().map(|m| format!(" {m}")).unwrap_or_default();
            open_errors.push(format!("- [{label}] {tail_preview}{suffix}"));
        }
    }

    // Layer 3: Deterministic extractive state checkpoint markdown.
    let mut sections: Vec<String> = Vec::new();
    if let Some(focus) = instructions.map(str::trim).filter(|s| !s.is_empty()) {
        push_section(&mut sections, "Focus", &[format!("- {}", compact_single_line(focus, MAX_OBJECTIVE_CHARS))]);
    }
    let mut objective_lines: Vec<String> = Vec::new();
    if let Some(first) = first_user {
        objective_lines.push(format!("- Initial ask: {}", compact_single_line(first, MAX_OBJECTIVE_CHARS)));
    }
    if let (Some(first), Some(latest)) = (first_user, latest_user) {
        if first != latest {
            objective_lines.push(format!("- Latest pre-tail ask: {}", compact_single_line(latest, MAX_OBJECTIVE_CHARS)));
        }
    }
    push_section(&mut sections, "Objective", &objective_lines);
    push_section(&mut sections, "User Corrections & Constraints", &corrections);

    let mut touched_lines: Vec<String> = Vec::new();
    if !touched_files.is_empty() {
        touched_lines.push(format!("- Files: {}", touched_files.into_iter().collect::<Vec<_>>().join(", ")));
    }
    touched_lines.extend(tool_receipts);
    push_section(&mut sections, "Touched Files & Tool Receipts", &touched_lines);
    push_section(&mut sections, "Open Errors & Unresolved Issues", &open_errors);

    // Layer 4: Tail preservation + bounded checkpoint markdown.
    let raw_checkpoint = sections.join("\n\n");
    let checkpoint_markdown = if config.max_checkpoint_chars == 0 || raw_checkpoint.is_empty() {
        String::new()
    } else {
        truncate_utf8_head_tail(&raw_checkpoint, config.max_checkpoint_chars, FAILURE_HEAD_RATIO, None)
    };
    let tail_tokens: u64 = tail.iter().map(|i| estimate_tokens(&i.text) as u64).sum();
    let tokens_after = estimate_tokens(&checkpoint_markdown) as u64 + tail_tokens;

    ThreadCompactionResult {
        checkpoint_markdown,
        tokens_before,
        tokens_after,
        masked_tool_outputs,
        dropped_reasoning_blocks,
        preserved_corrections,
        kept_tail_from_index,
        ccr_hashes,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ContextStore;

    fn item(id: &str, kind: &str, text: &str, tool_name: Option<&str>, failed: bool) -> CompactableItem {
        CompactableItem { id: id.into(), kind: kind.into(), text: text.into(), tool_name: tool_name.map(Into::into), failed }
    }

    #[test]
    fn handles_empty_and_short_threads_gracefully() {
        let cfg = ThreadCompactionConfig::default();
        let empty = compact_thread_items(&[], None, &cfg, None);
        assert_eq!((empty.kept_tail_from_index, empty.tokens_before, empty.tokens_after), (0, 0, 0));
        assert!(empty.checkpoint_markdown.is_empty());

        let short = vec![item("u1", "user", "Fix the bug", None, false), item("a1", "assistant", "Done!", None, false)];
        let res = compact_thread_items(&short, None, &cfg, None);
        assert_eq!(res.kept_tail_from_index, 0);
        assert_eq!(res.tokens_after, res.tokens_before);
        assert_eq!((res.masked_tool_outputs, res.dropped_reasoning_blocks), (0, 0));
        assert!(!res.made_meaningful_reduction());
    }

    #[test]
    fn drops_reasoning_spills_ccr_and_preserves_en_es_corrections() {
        let store = ContextStore::open_in_memory().expect("in-memory store");
        let ccr = CcrStore::new(store);
        let big_log = format!(
            "Reading src/chat/runtime.rs and src/lib.rs\n{}\nFATAL: assertion failed at line 42",
            "verbose build output line ".repeat(60)
        );
        let items = vec![
            item("u1", "user", "Implement session compaction cleanly", None, false),
            item("r1", "reasoning", "Internal scratchpad reasoning that should be dropped", None, false),
            item("t1", "tool", &big_log, Some("cargo_test"), true),
            item("u2", "user", "No, actually use deterministic extraction instead of LLM", None, false),
            item("u3", "user", "En vez de borrar mensajes, mantené el historial intacto", None, false),
            item("r2", "thinking", "Another closed-round thinking block", None, false),
            item("u4", "user", "Now wire the IPC command", None, false),
            item("a4", "assistant", "Wiring it now.", None, false),
        ];
        let cfg = ThreadCompactionConfig { keep_recent_turns: 1, max_checkpoint_chars: 6_000, max_tool_preview_chars: 180 };
        let res = compact_thread_items(&items, Some("Focus on IPC"), &cfg, Some(&ccr));

        assert_eq!(res.kept_tail_from_index, 6);
        assert_eq!(res.dropped_reasoning_blocks, 2);
        assert_eq!(res.masked_tool_outputs, 1);
        assert_eq!(res.preserved_corrections, 2);
        assert_eq!(res.ccr_hashes.len(), 1);
        assert!(res.tokens_after < res.tokens_before);

        let md = &res.checkpoint_markdown;
        for heading in ["## Focus", "## Objective", "## User Corrections & Constraints", "## Touched Files & Tool Receipts", "## Open Errors & Unresolved Issues"] {
            assert!(md.contains(heading), "missing {heading}");
        }
        assert!(md.contains("src/chat/runtime.rs"));
        assert!(!md.contains("Internal scratchpad reasoning"));

        let hash = &res.ccr_hashes[0];
        assert!(md.contains(&format!("<<ccr:{hash}>>")));
        let retrieved = ccr.retrieve(hash).expect("ccr retrieve");
        assert!(retrieved.original_text.contains("FATAL: assertion failed at line 42"));
    }

    #[test]
    fn compacts_heavy_tool_threads_with_few_user_turns_instead_of_no_oping() {
        let store = ContextStore::open_in_memory().expect("in-memory store");
        let ccr = CcrStore::new(store);
        let mut items = Vec::new();
        for turn in 0..3 {
            items.push(item(
                &format!("u{turn}"),
                "user",
                &format!("Investigate voice mode issue turn {turn}"),
                None,
                false,
            ));
            for step in 0..25 {
                items.push(item(
                    &format!("r{turn}-{step}"),
                    "reasoning",
                    &format!("Verbose thinking trace {turn}-{step} {}", "analysis ".repeat(20)),
                    None,
                    false,
                ));
                items.push(item(
                    &format!("t{turn}-{step}"),
                    "tool",
                    &format!(
                        "Reading src/voice/turn_{turn}.rs\n{}",
                        "tool payload line ".repeat(40)
                    ),
                    Some("read_file"),
                    false,
                ));
            }
            items.push(item(
                &format!("a{turn}"),
                "assistant",
                &format!("Summary for turn {turn}."),
                None,
                false,
            ));
        }
        let cfg = ThreadCompactionConfig::default();
        let res = compact_thread_items(&items, None, &cfg, Some(&ccr));

        assert!(res.kept_tail_from_index > 0, "expected heavy 3-turn thread to compact earlier items");
        assert!(res.tokens_after < res.tokens_before, "expected token reduction on heavy 3-turn thread");
        assert!(res.masked_tool_outputs > 0, "expected old tool outputs to be masked");
        assert!(res.dropped_reasoning_blocks > 0, "expected old reasoning blocks to be dropped");
        assert!(!res.checkpoint_markdown.trim().is_empty(), "expected non-empty checkpoint markdown");
    }

    #[test]
    fn compacts_single_mega_turn_with_many_tool_outputs() {
        let mut items = vec![item("u0", "user", "Run full audit across repository", None, false)];
        for step in 0..40 {
            items.push(item(
                &format!("t{step}"),
                "tool",
                &format!("src/module_{step}.rs output {}", "verbose ".repeat(50)),
                Some("run_command"),
                false,
            ));
        }
        items.push(item("a0", "assistant", "Audit complete.", None, false));
        let res = compact_thread_items(&items, None, &ThreadCompactionConfig::default(), None);

        assert!(res.kept_tail_from_index > 0, "expected single mega-turn to split tail safely");
        assert!(res.tokens_after < res.tokens_before);
        assert!(res.masked_tool_outputs > 0);
        assert!(res.checkpoint_markdown.contains("Run full audit across repository"));
    }

    #[test]
    fn bounds_heavy_multi_turn_tail_below_token_budget() {
        let mut items = Vec::new();
        for turn in 0..6 {
            items.push(item(
                &format!("u{turn}"),
                "user",
                &format!("Multi-turn heavy investigation step {turn}"),
                None,
                false,
            ));
            for step in 0..12 {
                // ~2,000 tokens per tool output -> ~24,000 tokens per turn -> ~96,000 tokens across last 4 turns
                items.push(item(
                    &format!("t{turn}-{step}"),
                    "tool",
                    &format!("src/heavy/mod_{turn}_{step}.rs\n{}", "verbose_payload_chunk ".repeat(360)),
                    Some("read_file"),
                    false,
                ));
            }
            items.push(item(
                &format!("a{turn}"),
                "assistant",
                &format!("Completed turn {turn}."),
                None,
                false,
            ));
        }

        let res = compact_thread_items(&items, None, &ThreadCompactionConfig::default(), None);
        assert!(res.made_meaningful_reduction());
        assert!(
            res.tokens_after <= 52_000,
            "expected heavy multi-turn tail to step down within budget, got tokens_after={} (before={})",
            res.tokens_after,
            res.tokens_before
        );
    }
}
