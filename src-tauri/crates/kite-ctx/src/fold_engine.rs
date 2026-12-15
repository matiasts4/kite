use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::ccr_store::CcrStore;
use crate::error::{CtxError, Result};
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::estimate_tokens;

/// Tier-1 fold doctrine: compress raw message spans into high-signal historical summaries.
pub const DOCTRINE_T1: &str = "\
[Kite Fold Doctrine T1]
Summarize completed message spans strictly as historical fact.
Preserve verbatim: file:line paths, symbol signatures, exact error messages, \
architectural decisions with rationale, media/CCR handles, and an explicit \
'Open objectives:' carry-forward list. Never invent unverified outcomes.";

/// Tier-2 fold doctrine: consolidate multiple aged Tier-1 blocks into a cohesive milestone block.
pub const DOCTRINE_T2: &str = "\
[Kite Fold Doctrine T2]
Consolidate aged Tier-1 blocks into a higher-level milestone summary.
Retain all unresolved 'Open objectives:', active file:line references, \
contract invariants, and CCR pointers while removing superseded intermediate steps.";

/// Tier-3 fold doctrine: distill multiple aged Tier-2 milestone blocks into long-horizon session memory.
pub const DOCTRINE_T3: &str = "\
[Kite Fold Doctrine T3]
Distill aged Tier-2 milestone blocks into compact long-horizon session context.
Preserve core architecture decisions, active constraints, persistent file:line anchors, \
CCR recovery hashes, and remaining 'Open objectives:' as historical fact.";

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum FoldRole {
    System,
    User,
    Assistant,
    Tool,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum FoldContentType {
    Text,
    ToolCall,
    ToolResult,
    Reasoning,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldMessage {
    pub id: String,
    pub role: FoldRole,
    pub content_type: FoldContentType,
    pub text: String,
    pub tool_name: Option<String>,
    pub tool_call_id: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum BlockGeneration {
    Young,
    Old,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldBlock {
    pub block_id: String,
    pub run_id: String,
    pub tier: u8,
    pub topic: String,
    pub summary: String,
    pub direct_message_ids: Vec<String>,
    pub effective_message_ids: Vec<String>,
    pub direct_block_ids: Vec<String>,
    pub ccr_hash: Option<String>,
    pub created_at: i64,
    pub survived_count: usize,
    pub generation: BlockGeneration,
    pub active: bool,
    pub restored_inline: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct CompressibleRange {
    pub start_ref: String,
    pub end_ref: String,
    pub count: usize,
    pub tokens: usize,
    pub tool_pct: u8,
    pub text_pct: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldNudgeDecision {
    pub should_inject: bool,
    pub reason: String,
    pub compressible_ranges: Vec<CompressibleRange>,
    pub target_tier: Option<u8>,
    pub fast_path_skipped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FoldConfig {
    pub window_tokens: usize,
    pub fast_path_ratio: f64,
    pub min_context_ratio: f64,
    pub growth_floor_tokens: usize,
    pub preserve_recent_messages: usize,
    pub promotion_threshold: usize,
    pub tier2_trigger_blocks: usize,
    pub tier3_trigger_blocks: usize,
}

impl Default for FoldConfig {
    fn default() -> Self {
        Self {
            window_tokens: 200_000,
            fast_path_ratio: 0.35,
            min_context_ratio: 0.45,
            growth_floor_tokens: 50_000,
            preserve_recent_messages: 6,
            promotion_threshold: 3,
            tier2_trigger_blocks: 8,
            tier3_trigger_blocks: 6,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldState {
    pub blocks: Vec<FoldBlock>,
    pub ref_by_raw: BTreeMap<String, String>,
    pub raw_by_ref: BTreeMap<String, String>,
    pub next_ref_num: usize,
    pub next_block_id: usize,
    pub next_run_id: usize,
    pub baseline_tokens: usize,
    pub last_nudge_tokens: usize,
    pub tokens_compressed: usize,
    pub compression_count: usize,
}

impl Default for FoldState {
    fn default() -> Self {
        Self {
            blocks: Vec::new(),
            ref_by_raw: BTreeMap::new(),
            raw_by_ref: BTreeMap::new(),
            next_ref_num: 1,
            next_block_id: 1,
            next_run_id: 1,
            baseline_tokens: 0,
            last_nudge_tokens: 0,
            tokens_compressed: 0,
            compression_count: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldTurnOutput {
    pub messages: Vec<FoldMessage>,
    pub state: FoldState,
    pub nudge: FoldNudgeDecision,
    pub doctrine_active: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FoldRangeSpec {
    pub start_ref: String,
    pub end_ref: String,
    pub summary: String,
    pub topic: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ApplyFoldResult {
    pub state: FoldState,
    pub blocks_created: usize,
    pub tokens_compressed: usize,
    pub summary_tokens: usize,
    pub divergence_start_tokens: usize,
    pub created_block_ids: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ForkAdoptionPlan {
    pub adopted_block_ids: Vec<String>,
    pub skipped_block_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct DecompressToFileReceipt {
    pub block_id: String,
    pub path: PathBuf,
    pub line_count: usize,
    pub token_count: usize,
    pub ccr_hash: String,
}

/// Format a monotonic message reference (`m00001`..`m99999`, natural width at `>= 100_000`).
pub fn format_ref(n: usize) -> String {
    if n < 100_000 {
        format!("m{n:05}")
    } else {
        format!("m{n}")
    }
}

/// Pure, deterministic per-turn pipeline:
/// `assign_refs -> fast_path_check -> advance_generations -> prune_view -> decide_nudge`.
///
/// Performs zero I/O.
pub fn process_turn(
    messages: &[FoldMessage],
    state: &FoldState,
    config: &FoldConfig,
    token_count: usize,
) -> FoldTurnOutput {
    let mut next_state = state.clone();
    if next_state.next_ref_num == 0 {
        next_state.next_ref_num = 1;
    }
    if next_state.next_block_id == 0 {
        next_state.next_block_id = 1;
    }
    if next_state.next_run_id == 0 {
        next_state.next_run_id = 1;
    }

    // 1. Assign stable monotonic mNNNNN refs for unseen message IDs.
    for msg in messages {
        if !next_state.ref_by_raw.contains_key(&msg.id) {
            let r = format_ref(next_state.next_ref_num);
            next_state.next_ref_num += 1;
            next_state.ref_by_raw.insert(msg.id.clone(), r.clone());
            next_state.raw_by_ref.insert(r, msg.id.clone());
        }
    }

    let has_active_blocks = next_state
        .blocks
        .iter()
        .any(|b| b.active && !b.restored_inline);
    let fast_path_threshold = ((config.window_tokens as f64) * config.fast_path_ratio) as usize;

    // 2. No-compression fast-path when context fits comfortably and no active blocks exist.
    if token_count < fast_path_threshold && !has_active_blocks {
        return FoldTurnOutput {
            messages: messages.to_vec(),
            state: next_state,
            nudge: FoldNudgeDecision {
                should_inject: false,
                reason: "below fast-path threshold".to_string(),
                compressible_ranges: Vec::new(),
                target_tier: None,
                fast_path_skipped: true,
            },
            doctrine_active: false,
        };
    }

    // 3. Advance survived_count on active blocks and promote Young -> Old.
    for block in next_state.blocks.iter_mut().filter(|b| b.active) {
        block.survived_count += 1;
        if block.survived_count >= config.promotion_threshold {
            block.generation = BlockGeneration::Old;
        }
    }

    // 4. Rebuild visible view with first-user pin, protected recent zone, and pair safety.
    let (pruned, protected_indices, covered_indices) =
        prune_view(messages, &next_state, config.preserve_recent_messages);

    // 5. Decide growth-gated nudge without disclosing fill-ratio percentages.
    let nudge = decide_nudge(
        messages,
        &mut next_state,
        config,
        token_count,
        &protected_indices,
        &covered_indices,
    );

    let doctrine_active = nudge.should_inject || has_active_blocks;

    FoldTurnOutput {
        messages: pruned,
        state: next_state,
        nudge,
        doctrine_active,
    }
}

fn compute_protected_indices(
    messages: &[FoldMessage],
    preserve_recent_messages: usize,
) -> HashSet<usize> {
    let mut protected = HashSet::new();
    if messages.is_empty() {
        return protected;
    }

    // System messages are always protected.
    for (i, msg) in messages.iter().enumerate() {
        if msg.role == FoldRole::System {
            protected.insert(i);
        }
    }

    // Unconditional first-user-message pin (first User Text message).
    if let Some(first_user) = messages
        .iter()
        .position(|m| m.role == FoldRole::User && m.content_type == FoldContentType::Text)
    {
        protected.insert(first_user);
    }

    // Last user message is also protected.
    if let Some(last_user) = messages
        .iter()
        .rposition(|m| m.role == FoldRole::User && m.content_type == FoldContentType::Text)
    {
        protected.insert(last_user);
    }

    // Recent zone.
    let recent_start = messages.len().saturating_sub(preserve_recent_messages);
    for i in recent_start..messages.len() {
        protected.insert(i);
    }

    // Expand protection across any ToolCall <-> ToolResult pair boundaries.
    expand_pair_protection(messages, &mut protected);

    protected
}

fn expand_pair_protection(messages: &[FoldMessage], keep: &mut HashSet<usize>) {
    let mut by_call_id: HashMap<&str, Vec<usize>> = HashMap::new();
    for (i, msg) in messages.iter().enumerate() {
        if let Some(cid) = msg.tool_call_id.as_deref() {
            if !cid.is_empty() {
                by_call_id.entry(cid).or_default().push(i);
            }
        }
    }

    let mut changed = true;
    while changed {
        changed = false;
        for indices in by_call_id.values() {
            if indices.iter().any(|idx| keep.contains(idx)) {
                for &idx in indices {
                    if keep.insert(idx) {
                        changed = true;
                    }
                }
            }
        }
        // Positional adjacency fallback for unlabeled ToolCall -> ToolResult pairs.
        for i in 0..messages.len().saturating_sub(1) {
            if messages[i].role == FoldRole::Assistant
                && messages[i].content_type == FoldContentType::ToolCall
                && messages[i + 1].role == FoldRole::Tool
                && messages[i + 1].content_type == FoldContentType::ToolResult
            {
                let a = keep.contains(&i);
                let b = keep.contains(&(i + 1));
                if a ^ b {
                    keep.insert(i);
                    keep.insert(i + 1);
                    changed = true;
                }
            }
        }
    }
}

fn prune_view(
    messages: &[FoldMessage],
    state: &FoldState,
    preserve_recent_messages: usize,
) -> (Vec<FoldMessage>, HashSet<usize>, HashSet<usize>) {
    let protected = compute_protected_indices(messages, preserve_recent_messages);
    let mut keep: HashSet<usize> = (0..messages.len()).collect();
    let mut covered_by_block: HashMap<usize, usize> = HashMap::new();
    let mut covered_indices = HashSet::new();

    for (b_idx, block) in state.blocks.iter().enumerate() {
        if !block.active || block.restored_inline {
            continue;
        }
        let eff: HashSet<&str> = block
            .effective_message_ids
            .iter()
            .map(String::as_str)
            .collect();
        for (m_idx, msg) in messages.iter().enumerate() {
            if eff.contains(msg.id.as_str()) {
                covered_indices.insert(m_idx);
                if !protected.contains(&m_idx) {
                    keep.remove(&m_idx);
                    covered_by_block.entry(m_idx).or_insert(b_idx);
                }
            }
        }
    }

    // Ensure no ToolCall <-> ToolResult pair is ever split across a fold boundary.
    expand_pair_protection(messages, &mut keep);

    let mut out = Vec::with_capacity(messages.len());
    let mut emitted_blocks: HashSet<usize> = HashSet::new();

    for (i, msg) in messages.iter().enumerate() {
        if keep.contains(&i) {
            out.push(msg.clone());
        } else if let Some(&b_idx) = covered_by_block.get(&i) {
            if emitted_blocks.insert(b_idx) {
                let block = &state.blocks[b_idx];
                out.push(render_block_message(block, state));
            }
        }
    }

    (out, protected, covered_indices)
}

fn render_block_message(block: &FoldBlock, state: &FoldState) -> FoldMessage {
    let start_ref = block
        .effective_message_ids
        .first()
        .and_then(|id| state.ref_by_raw.get(id))
        .cloned()
        .unwrap_or_else(|| "m00000".to_string());
    let end_ref = block
        .effective_message_ids
        .last()
        .and_then(|id| state.ref_by_raw.get(id))
        .cloned()
        .unwrap_or_else(|| start_ref.clone());
    let ccr_part = match block.ccr_hash.as_deref() {
        Some(h) if !h.is_empty() => format!("<<ccr:{h}>>"),
        _ => "ccr:none".to_string(),
    };

    FoldMessage {
        id: format!("fold_{}", block.block_id),
        role: FoldRole::Assistant,
        content_type: FoldContentType::Text,
        text: format!(
            "[Folded Context Block {} | Tier {} | refs {}-{} | {}] {}",
            block.block_id, block.tier, start_ref, end_ref, ccr_part, block.summary
        ),
        tool_name: None,
        tool_call_id: None,
    }
}

fn decide_nudge(
    messages: &[FoldMessage],
    state: &mut FoldState,
    config: &FoldConfig,
    token_count: usize,
    protected_indices: &HashSet<usize>,
    covered_indices: &HashSet<usize>,
) -> FoldNudgeDecision {
    let min_floor = ((config.window_tokens as f64) * config.min_context_ratio) as usize;
    let effective_growth = config
        .growth_floor_tokens
        .min(config.window_tokens / 4)
        .max(1);
    let growth = token_count.saturating_sub(state.baseline_tokens);

    let old_t1_count = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline && b.tier == 1 && b.generation == BlockGeneration::Old)
        .count();
    let old_t2_count = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline && b.tier == 2 && b.generation == BlockGeneration::Old)
        .count();

    let compressible_ranges =
        collect_compressible_ranges(messages, state, protected_indices, covered_indices);

    let target_tier = if old_t2_count >= config.tier3_trigger_blocks {
        Some(3)
    } else if old_t1_count >= config.tier2_trigger_blocks {
        Some(2)
    } else if !compressible_ranges.is_empty() {
        Some(1)
    } else {
        None
    };

    if token_count < min_floor {
        return FoldNudgeDecision {
            should_inject: false,
            reason: "below minimum context floor".to_string(),
            compressible_ranges,
            target_tier,
            fast_path_skipped: false,
        };
    }

    if growth < effective_growth {
        return FoldNudgeDecision {
            should_inject: false,
            reason: "within growth budget".to_string(),
            compressible_ranges,
            target_tier,
            fast_path_skipped: false,
        };
    }

    let should_inject =
        !compressible_ranges.is_empty() || matches!(target_tier, Some(2) | Some(3));
    if should_inject {
        state.last_nudge_tokens = token_count;
    }

    FoldNudgeDecision {
        should_inject,
        reason: if should_inject {
            "context growth threshold reached with compressible history".to_string()
        } else {
            "no compressible ranges available".to_string()
        },
        compressible_ranges,
        target_tier,
        fast_path_skipped: false,
    }
}

fn collect_compressible_ranges(
    messages: &[FoldMessage],
    state: &FoldState,
    protected_indices: &HashSet<usize>,
    covered_indices: &HashSet<usize>,
) -> Vec<CompressibleRange> {
    let mut ranges = Vec::new();
    let mut run: Vec<usize> = Vec::new();

    for i in 0..messages.len() {
        let eligible = !protected_indices.contains(&i) && !covered_indices.contains(&i);
        if eligible {
            run.push(i);
        } else if !run.is_empty() {
            if let Some(r) = build_compressible_range(messages, state, &run) {
                ranges.push(r);
            }
            run.clear();
        }
    }
    if !run.is_empty() {
        if let Some(r) = build_compressible_range(messages, state, &run) {
            ranges.push(r);
        }
    }

    ranges
}

fn build_compressible_range(
    messages: &[FoldMessage],
    state: &FoldState,
    indices: &[usize],
) -> Option<CompressibleRange> {
    let first_idx = *indices.first()?;
    let last_idx = *indices.last()?;
    let start_ref = state.ref_by_raw.get(&messages[first_idx].id)?.clone();
    let end_ref = state.ref_by_raw.get(&messages[last_idx].id)?.clone();

    let count = indices.len();
    let mut tokens = 0usize;
    let mut tool_count = 0usize;
    for &idx in indices {
        let msg = &messages[idx];
        tokens += estimate_tokens(&msg.text);
        if msg.role == FoldRole::Tool
            || matches!(
                msg.content_type,
                FoldContentType::ToolCall | FoldContentType::ToolResult
            )
        {
            tool_count += 1;
        }
    }
    let tool_pct = ((tool_count * 100) / count.max(1)).min(100) as u8;
    let text_pct = 100u8.saturating_sub(tool_pct);

    Some(CompressibleRange {
        start_ref,
        end_ref,
        count,
        tokens,
        tool_pct,
        text_pct,
    })
}

/// Apply one or more fold range specifications, optionally persisting verbatim source
/// payloads into `CcrStore` for lossless recovery.
pub fn apply_fold(
    messages: &[FoldMessage],
    state: &FoldState,
    ranges: &[FoldRangeSpec],
    config: &FoldConfig,
    ccr: Option<&CcrStore>,
) -> ApplyFoldResult {
    let mut next_state = state.clone();
    if next_state.next_block_id == 0 {
        next_state.next_block_id = 1;
    }
    if next_state.next_run_id == 0 {
        next_state.next_run_id = 1;
    }

    let protected = compute_protected_indices(messages, config.preserve_recent_messages);
    let idx_by_id: HashMap<&str, usize> = messages
        .iter()
        .enumerate()
        .map(|(i, m)| (m.id.as_str(), i))
        .collect();

    let mut blocks_created = 0usize;
    let mut total_compressed = 0usize;
    let mut total_summary_tokens = 0usize;
    let mut earliest_start_idx: Option<usize> = None;
    let mut created_block_ids = Vec::new();
    let mut errors = Vec::new();

    for spec in ranges {
        if spec.start_ref.starts_with('b') && spec.end_ref.starts_with('b') {
            match apply_block_tier_fold(
                messages,
                &mut next_state,
                spec,
                &idx_by_id,
                ccr,
            ) {
                Ok((block_id, comp_tok, sum_tok, start_pos)) => {
                    blocks_created += 1;
                    total_compressed += comp_tok;
                    total_summary_tokens += sum_tok;
                    if let Some(pos) = start_pos {
                        earliest_start_idx = Some(
                            earliest_start_idx.map_or(pos, |cur| cur.min(pos)),
                        );
                    }
                    created_block_ids.push(block_id);
                }
                Err(e) => errors.push(e),
            }
            continue;
        }

        let Some(start_raw) = next_state.raw_by_ref.get(&spec.start_ref).cloned() else {
            errors.push(format!("unknown start_ref '{}'", spec.start_ref));
            continue;
        };
        let Some(end_raw) = next_state.raw_by_ref.get(&spec.end_ref).cloned() else {
            errors.push(format!("unknown end_ref '{}'", spec.end_ref));
            continue;
        };
        let Some(&raw_start_idx) = idx_by_id.get(start_raw.as_str()) else {
            errors.push(format!("start_ref '{}' not present in messages", spec.start_ref));
            continue;
        };
        let Some(&raw_end_idx) = idx_by_id.get(end_raw.as_str()) else {
            errors.push(format!("end_ref '{}' not present in messages", spec.end_ref));
            continue;
        };
        if raw_start_idx > raw_end_idx {
            errors.push(format!(
                "inverted range {}..{}",
                spec.start_ref, spec.end_ref
            ));
            continue;
        }

        // Adjust boundaries to avoid splitting a ToolCall <-> ToolResult pair.
        let (start_idx, end_idx) = adjust_pair_safe_span(messages, raw_start_idx, raw_end_idx);

        // Collect foldable message IDs in span (skipping protected system/first-user/recent).
        let mut direct_ids = Vec::new();
        let mut span_msgs = Vec::new();
        for idx in start_idx..=end_idx {
            if !protected.contains(&idx) {
                direct_ids.push(messages[idx].id.clone());
                span_msgs.push(messages[idx].clone());
            }
        }
        if direct_ids.is_empty() {
            errors.push(format!(
                "range {}..{} contains only protected messages",
                spec.start_ref, spec.end_ref
            ));
            continue;
        }

        // Check if any active child blocks are covered by this message span.
        let direct_set: HashSet<&str> = direct_ids.iter().map(String::as_str).collect();
        let mut child_block_ids = Vec::new();
        let mut max_child_tier = 0u8;
        let mut eff_set: HashSet<String> = direct_ids.iter().cloned().collect();

        for block in &mut next_state.blocks {
            if !block.active || block.restored_inline {
                continue;
            }
            if block
                .effective_message_ids
                .iter()
                .any(|id| direct_set.contains(id.as_str()))
            {
                block.active = false;
                max_child_tier = max_child_tier.max(block.tier);
                child_block_ids.push(block.block_id.clone());
                for id in &block.effective_message_ids {
                    eff_set.insert(id.clone());
                }
            }
        }

        let tier = if child_block_ids.is_empty() {
            1
        } else {
            (max_child_tier + 1).min(3)
        };

        let effective_ids: Vec<String> = messages
            .iter()
            .filter(|m| eff_set.contains(&m.id))
            .map(|m| m.id.clone())
            .collect();

        let verbatim = format_verbatim_source(&span_msgs);
        let raw_tokens = span_msgs
            .iter()
            .map(|m| estimate_tokens(&m.text))
            .sum::<usize>();
        let topic = spec
            .topic
            .clone()
            .unwrap_or_else(|| format!("span_{}_{}", spec.start_ref, spec.end_ref));
        let summary_text = if spec.summary.trim().is_empty() {
            build_deterministic_summary(&span_msgs, tier, &topic)
        } else {
            spec.summary.trim().to_string()
        };
        let summary_tokens = estimate_tokens(&summary_text);

        let ccr_hash = match ccr {
            Some(store) if !verbatim.is_empty() => {
                match store.put(&verbatim, &summary_text, &format!("fold_t{tier}"), "fold_engine") {
                    Ok(h) => Some(h),
                    Err(err) => {
                        errors.push(format!("CCR store error: {err}"));
                        None
                    }
                }
            }
            _ => None,
        };

        let block_id = format!("b{}", next_state.next_block_id);
        let run_id = format!("r{}", next_state.next_run_id);
        next_state.next_block_id += 1;
        next_state.next_run_id += 1;

        let block = FoldBlock {
            block_id: block_id.clone(),
            run_id,
            tier,
            topic,
            summary: summary_text,
            direct_message_ids: if child_block_ids.is_empty() {
                direct_ids
            } else {
                Vec::new()
            },
            effective_message_ids: effective_ids,
            direct_block_ids: child_block_ids,
            ccr_hash,
            created_at: now_unix_secs(),
            survived_count: 0,
            generation: BlockGeneration::Young,
            active: true,
            restored_inline: false,
        };

        next_state.blocks.push(block);
        next_state.tokens_compressed += raw_tokens;
        next_state.compression_count += 1;

        blocks_created += 1;
        total_compressed += raw_tokens;
        total_summary_tokens += summary_tokens;
        earliest_start_idx = Some(earliest_start_idx.map_or(start_idx, |cur| cur.min(start_idx)));
        created_block_ids.push(block_id);
    }

    let divergence_start_tokens = earliest_start_idx
        .map(|idx| {
            messages[..idx]
                .iter()
                .map(|m| estimate_tokens(&m.text))
                .sum()
        })
        .unwrap_or(0);

    if blocks_created > 0 {
        let (pruned, _, _) = prune_view(messages, &next_state, config.preserve_recent_messages);
        let post_tokens: usize = pruned.iter().map(|m| estimate_tokens(&m.text)).sum();
        next_state.baseline_tokens = post_tokens;
        next_state.last_nudge_tokens = post_tokens;
    }

    ApplyFoldResult {
        state: next_state,
        blocks_created,
        tokens_compressed: total_compressed,
        summary_tokens: total_summary_tokens,
        divergence_start_tokens,
        created_block_ids,
        errors,
    }
}

fn apply_block_tier_fold(
    messages: &[FoldMessage],
    state: &mut FoldState,
    spec: &FoldRangeSpec,
    idx_by_id: &HashMap<&str, usize>,
    ccr: Option<&CcrStore>,
) -> std::result::Result<(String, usize, usize, Option<usize>), String> {
    let start_pos = state
        .blocks
        .iter()
        .position(|b| b.block_id == spec.start_ref && b.active && !b.restored_inline)
        .ok_or_else(|| format!("active start block '{}' not found", spec.start_ref))?;
    let end_pos = state
        .blocks
        .iter()
        .position(|b| b.block_id == spec.end_ref && b.active && !b.restored_inline)
        .ok_or_else(|| format!("active end block '{}' not found", spec.end_ref))?;
    if start_pos > end_pos {
        return Err(format!(
            "inverted block range {}..{}",
            spec.start_ref, spec.end_ref
        ));
    }

    let mut matched_indices = Vec::new();
    let mut max_tier = 0u8;
    let mut child_ids = Vec::new();
    let mut eff_set = HashSet::new();
    let mut child_summaries = Vec::new();

    for (i, b) in state.blocks.iter().enumerate() {
        if i >= start_pos && i <= end_pos && b.active && !b.restored_inline {
            matched_indices.push(i);
            max_tier = max_tier.max(b.tier);
            child_ids.push(b.block_id.clone());
            child_summaries.push(format!("[{} T{}] {}", b.block_id, b.tier, b.summary));
            for id in &b.effective_message_ids {
                eff_set.insert(id.clone());
            }
        }
    }

    if matched_indices.is_empty() {
        return Err(format!(
            "no active blocks in range {}..{}",
            spec.start_ref, spec.end_ref
        ));
    }

    for idx in matched_indices {
        state.blocks[idx].active = false;
    }

    let tier = (max_tier + 1).min(3);
    let effective_ids: Vec<String> = if messages.is_empty() {
        eff_set.into_iter().collect()
    } else {
        messages
            .iter()
            .filter(|m| eff_set.contains(&m.id))
            .map(|m| m.id.clone())
            .collect()
    };

    let earliest_msg_idx = effective_ids
        .iter()
        .filter_map(|id| idx_by_id.get(id.as_str()).copied())
        .min();

    let combined_source = child_summaries.join("\n");
    let raw_tokens = estimate_tokens(&combined_source);
    let topic = spec
        .topic
        .clone()
        .unwrap_or_else(|| format!("tier{tier}_{}_{}", spec.start_ref, spec.end_ref));
    let summary_text = if spec.summary.trim().is_empty() {
        format!(
            "Consolidated Tier-{} ({}) across {}: {}",
            tier,
            topic,
            child_ids.join(", "),
            child_summaries.join(" | ")
        )
    } else {
        spec.summary.trim().to_string()
    };
    let summary_tokens = estimate_tokens(&summary_text);

    let ccr_hash = match ccr {
        Some(store) if !combined_source.is_empty() => {
            store
                .put(
                    &combined_source,
                    &summary_text,
                    &format!("fold_t{tier}"),
                    "fold_engine",
                )
                .ok()
        }
        _ => None,
    };

    let block_id = format!("b{}", state.next_block_id);
    let run_id = format!("r{}", state.next_run_id);
    state.next_block_id += 1;
    state.next_run_id += 1;

    state.blocks.push(FoldBlock {
        block_id: block_id.clone(),
        run_id,
        tier,
        topic,
        summary: summary_text,
        direct_message_ids: Vec::new(),
        effective_message_ids: effective_ids,
        direct_block_ids: child_ids,
        ccr_hash,
        created_at: now_unix_secs(),
        survived_count: 0,
        generation: BlockGeneration::Young,
        active: true,
        restored_inline: false,
    });
    state.tokens_compressed += raw_tokens;
    state.compression_count += 1;

    Ok((block_id, raw_tokens, summary_tokens, earliest_msg_idx))
}

fn adjust_pair_safe_span(
    messages: &[FoldMessage],
    mut start_idx: usize,
    mut end_idx: usize,
) -> (usize, usize) {
    if start_idx > 0
        && messages[start_idx].role == FoldRole::Tool
        && messages[start_idx].content_type == FoldContentType::ToolResult
        && messages[start_idx - 1].role == FoldRole::Assistant
        && messages[start_idx - 1].content_type == FoldContentType::ToolCall
    {
        start_idx -= 1;
    }
    if end_idx + 1 < messages.len()
        && messages[end_idx].role == FoldRole::Assistant
        && messages[end_idx].content_type == FoldContentType::ToolCall
        && messages[end_idx + 1].role == FoldRole::Tool
        && messages[end_idx + 1].content_type == FoldContentType::ToolResult
    {
        end_idx += 1;
    }
    (start_idx, end_idx)
}

fn format_verbatim_source(messages: &[FoldMessage]) -> String {
    let mut out = String::new();
    for msg in messages {
        let role = match msg.role {
            FoldRole::System => "system",
            FoldRole::User => "user",
            FoldRole::Assistant => "assistant",
            FoldRole::Tool => "tool",
        };
        out.push_str(&format!("[{}:{}] {}\n", msg.id, role, msg.text));
    }
    out
}

/// Structured fallback extractive summarizer preserving `file:line` paths,
/// error lines, architectural decisions, and `Open objectives:`.
pub fn build_deterministic_summary(messages: &[FoldMessage], tier: u8, topic: &str) -> String {
    let mut paths: Vec<String> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let mut decisions: Vec<String> = Vec::new();
    let mut objectives: Vec<String> = Vec::new();
    let mut seen = HashSet::new();

    for msg in messages {
        for raw_line in msg.text.lines() {
            let line = raw_line.trim();
            if line.is_empty() {
                continue;
            }
            let lower = line.to_ascii_lowercase();

            if (line.contains(':') && (line.contains('/') || line.contains('\\') || line.contains(".rs") || line.contains(".ts")))
                && seen.insert(format!("p:{line}"))
                && paths.len() < 6
            {
                paths.push(line.chars().take(160).collect());
            }

            if (lower.contains("error") || lower.contains("failed") || lower.contains("panic"))
                && seen.insert(format!("e:{line}"))
                && errors.len() < 4
            {
                errors.push(line.chars().take(180).collect());
            }

            if (lower.contains("decided") || lower.contains("decision") || lower.contains("because") || lower.contains("chosen"))
                && seen.insert(format!("d:{line}"))
                && decisions.len() < 4
            {
                decisions.push(line.chars().take(180).collect());
            }

            if (lower.contains("todo") || lower.contains("open objective") || lower.contains("next:") || lower.contains("remaining"))
                && seen.insert(format!("o:{line}"))
                && objectives.len() < 4
            {
                objectives.push(line.chars().take(160).collect());
            }
        }
    }

    let mut parts = vec![format!(
        "Historical T{tier} summary ({topic}, {} messages).",
        messages.len()
    )];
    if !paths.is_empty() {
        parts.push(format!("Anchors: {}", paths.join("; ")));
    }
    if !errors.is_empty() {
        parts.push(format!("Errors: {}", errors.join("; ")));
    }
    if !decisions.is_empty() {
        parts.push(format!("Decisions: {}", decisions.join("; ")));
    }
    if objectives.is_empty() {
        parts.push("Open objectives: none recorded.".to_string());
    } else {
        parts.push(format!("Open objectives: {}", objectives.join("; ")));
    }

    parts.join(" ")
}

/// Reactivate the original messages of a folded block inline in the conversation view.
pub fn restore_block_inline(state: &mut FoldState, block_id: &str) -> Result<FoldBlock> {
    let block = state
        .blocks
        .iter_mut()
        .find(|b| b.block_id == block_id)
        .ok_or_else(|| CtxError::NotFound(format!("fold block '{block_id}' not found")))?;
    block.restored_inline = true;
    block.active = false;
    Ok(block.clone())
}

/// Write the verbatim CCR-backed source of a folded block to `<out_dir>/kite-restore-<block_id>.txt`
/// without mutating the live KV-cache prefix.
pub fn decompress_block_to_file(
    state: &FoldState,
    block_id: &str,
    ccr: &CcrStore,
    out_dir: &Path,
) -> Result<DecompressToFileReceipt> {
    let block = state
        .blocks
        .iter()
        .find(|b| b.block_id == block_id)
        .ok_or_else(|| CtxError::NotFound(format!("fold block '{block_id}' not found")))?;
    let ccr_hash = block
        .ccr_hash
        .clone()
        .ok_or_else(|| CtxError::NotFound(format!("fold block '{block_id}' has no CCR hash")))?;

    let entry = ccr.retrieve(&ccr_hash)?;
    std::fs::create_dir_all(out_dir)?;
    let safe_bid: String = block_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(32)
        .collect();
    let safe_bid = if safe_bid.is_empty() { "block" } else { safe_bid.as_str() };
    let out_path = out_dir.join(format!("kite-restore-{safe_bid}.txt"));
    std::fs::write(&out_path, entry.original_text.as_bytes())?;

    let line_count = entry.original_text.lines().count();
    let token_count = entry.original_tokens;

    Ok(DecompressToFileReceipt {
        block_id: block_id.to_string(),
        path: out_path,
        line_count,
        token_count,
        ccr_hash,
    })
}

/// Case-insensitive substring search across fold block IDs, topics, summaries, and CCR hashes.
pub fn search_blocks<'a>(state: &'a FoldState, query: &str) -> Vec<&'a FoldBlock> {
    let needle = query.trim().to_ascii_lowercase();
    if needle.is_empty() {
        return state.blocks.iter().collect();
    }
    state
        .blocks
        .iter()
        .filter(|b| {
            b.block_id.to_ascii_lowercase().contains(&needle)
                || b.topic.to_ascii_lowercase().contains(&needle)
                || b.summary.to_ascii_lowercase().contains(&needle)
                || b.ccr_hash
                    .as_deref()
                    .is_some_and(|h| h.to_ascii_lowercase().contains(&needle))
        })
        .collect()
}

/// Format a concise status summary of the current fold state.
pub fn format_fold_status(
    state: &FoldState,
    messages: &[FoldMessage],
    config: &FoldConfig,
) -> String {
    let active: Vec<&FoldBlock> = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline)
        .collect();
    let t1 = active.iter().filter(|b| b.tier == 1).count();
    let t2 = active.iter().filter(|b| b.tier == 2).count();
    let t3 = active.iter().filter(|b| b.tier == 3).count();
    let old = active
        .iter()
        .filter(|b| b.generation == BlockGeneration::Old)
        .count();

    format!(
        "Fold status: {} active blocks (T1:{}, T2:{}, T3:{}, Old:{}), {} total blocks, {} messages, {} tokens compressed, preserve_recent={}",
        active.len(),
        t1,
        t2,
        t3,
        old,
        state.blocks.len(),
        messages.len(),
        state.tokens_compressed,
        config.preserve_recent_messages
    )
}

/// Plan which active ancestor fold blocks can be safely adopted into a forked/branched child session.
pub fn plan_fork_adoption(
    parent: &FoldState,
    child_messages: &[FoldMessage],
) -> ForkAdoptionPlan {
    let child_ids: HashSet<&str> = child_messages.iter().map(|m| m.id.as_str()).collect();
    let mut adopted_block_ids = Vec::new();
    let mut skipped_block_ids = Vec::new();

    for block in &parent.blocks {
        if !block.active || block.restored_inline {
            continue;
        }
        let fully_contained = !block.effective_message_ids.is_empty()
            && block
                .effective_message_ids
                .iter()
                .all(|id| child_ids.contains(id.as_str()));
        if fully_contained {
            adopted_block_ids.push(block.block_id.clone());
        } else {
            skipped_block_ids.push(block.block_id.clone());
        }
    }

    ForkAdoptionPlan {
        adopted_block_ids,
        skipped_block_ids,
    }
}

/// Copy planned active blocks and their reference mappings from `parent` into `child`
/// without mutating `parent`.
pub fn apply_fork_adoption(
    parent: &FoldState,
    child: &mut FoldState,
    plan: &ForkAdoptionPlan,
) {
    let wanted: HashSet<&str> = plan.adopted_block_ids.iter().map(String::as_str).collect();
    let existing: HashSet<String> = child.blocks.iter().map(|b| b.block_id.clone()).collect();

    for block in &parent.blocks {
        if wanted.contains(block.block_id.as_str()) && !existing.contains(&block.block_id) {
            child.blocks.push(block.clone());
            for raw_id in &block.effective_message_ids {
                if let Some(r) = parent.ref_by_raw.get(raw_id) {
                    child
                        .ref_by_raw
                        .entry(raw_id.clone())
                        .or_insert_with(|| r.clone());
                    child
                        .raw_by_ref
                        .entry(r.clone())
                        .or_insert_with(|| raw_id.clone());
                }
            }
        }
    }

    child.next_block_id = child.next_block_id.max(parent.next_block_id);
    child.next_run_id = child.next_run_id.max(parent.next_run_id);
    child.next_ref_num = child.next_ref_num.max(parent.next_ref_num);
}

/// Build the fold nudge directive when `decision.should_inject` is true.
/// Never discloses fill-ratio percentages.
pub fn build_nudge_directive(decision: &FoldNudgeDecision) -> Option<String> {
    if !decision.should_inject {
        return None;
    }

    let tier = decision.target_tier.unwrap_or(1);
    let doctrine = match tier {
        2 => DOCTRINE_T2,
        3 => DOCTRINE_T3,
        _ => DOCTRINE_T1,
    };

    let mut out = String::from(doctrine);
    out.push_str("\nCompressible spans (oldest-first):\n");
    for r in &decision.compressible_ranges {
        out.push_str(&format!(
            "- {}..{}: {} msgs, ~{} tokens (tool/text mix {}:{})\n",
            r.start_ref, r.end_ref, r.count, r.tokens, r.tool_pct, r.text_pct
        ));
    }
    Some(out)
}

/// Persist `FoldState` into the v8 `fold_sessions` SQLite table.
pub fn save_fold_state(
    store: &ContextStore,
    session_id: &str,
    parent_session_id: Option<&str>,
    state: &FoldState,
) -> Result<()> {
    let state_json = serde_json::to_string(state)?;
    let now = now_unix_secs();
    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO fold_sessions (session_id, state_json, parent_session_id, updated_at)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(session_id) DO UPDATE SET
                 state_json = excluded.state_json,
                 parent_session_id = COALESCE(excluded.parent_session_id, fold_sessions.parent_session_id),
                 updated_at = excluded.updated_at",
            params![session_id, state_json, parent_session_id, now],
        )?;
        Ok(())
    })
}

/// Load `FoldState` from the v8 `fold_sessions` SQLite table, returning `Ok(None)` if absent.
pub fn load_fold_state(store: &ContextStore, session_id: &str) -> Result<Option<FoldState>> {
    store.with_conn(|conn| {
        let json: Option<String> = conn
            .query_row(
                "SELECT state_json FROM fold_sessions WHERE session_id = ?1",
                params![session_id],
                |r| r.get(0),
            )
            .optional()?;
        match json {
            Some(raw) => Ok(Some(serde_json::from_str(&raw)?)),
            None => Ok(None),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    fn text_msg(id: &str, role: FoldRole, text: &str) -> FoldMessage {
        FoldMessage {
            id: id.to_string(),
            role,
            content_type: FoldContentType::Text,
            text: text.to_string(),
            tool_name: None,
            tool_call_id: None,
        }
    }

    fn tool_call(id: &str, call_id: &str, name: &str, text: &str) -> FoldMessage {
        FoldMessage {
            id: id.to_string(),
            role: FoldRole::Assistant,
            content_type: FoldContentType::ToolCall,
            text: text.to_string(),
            tool_name: Some(name.to_string()),
            tool_call_id: Some(call_id.to_string()),
        }
    }

    fn tool_result(id: &str, call_id: &str, name: &str, text: &str) -> FoldMessage {
        FoldMessage {
            id: id.to_string(),
            role: FoldRole::Tool,
            content_type: FoldContentType::ToolResult,
            text: text.to_string(),
            tool_name: Some(name.to_string()),
            tool_call_id: Some(call_id.to_string()),
        }
    }

    #[test]
    fn format_ref_pads_five_digits_and_expands_at_100k() {
        assert_eq!(format_ref(1), "m00001");
        assert_eq!(format_ref(42), "m00042");
        assert_eq!(format_ref(99_999), "m99999");
        assert_eq!(format_ref(100_000), "m100000");
    }

    #[test]
    fn fast_path_skips_when_below_threshold_and_no_active_blocks() {
        let msgs = vec![
            text_msg("u1", FoldRole::User, "first task"),
            text_msg("a1", FoldRole::Assistant, "working on it"),
        ];
        let state = FoldState::default();
        let config = FoldConfig::default(); // 200k * 0.35 = 70k
        let out = process_turn(&msgs, &state, &config, 10_000);

        assert!(out.nudge.fast_path_skipped);
        assert!(!out.nudge.should_inject);
        assert!(!out.doctrine_active);
        assert_eq!(out.messages, msgs);
        assert_eq!(out.state.ref_by_raw.get("u1").map(String::as_str), Some("m00001"));
        assert_eq!(out.state.ref_by_raw.get("a1").map(String::as_str), Some("m00002"));
    }

    #[test]
    fn first_user_message_always_survives_pruning_verbatim() {
        let mut msgs = vec![text_msg("u1", FoldRole::User, "ROOT OBJECTIVE: keep me")];
        for i in 1..=10 {
            msgs.push(text_msg(
                &format!("m{i}"),
                if i % 2 == 1 {
                    FoldRole::Assistant
                } else {
                    FoldRole::User
                },
                &format!("turn content {i}"),
            ));
        }
        let config = FoldConfig {
            preserve_recent_messages: 2,
            ..FoldConfig::default()
        };
        let t1 = process_turn(&msgs, &FoldState::default(), &config, 100_000);
        let applied = apply_fold(
            &msgs,
            &t1.state,
            &[FoldRangeSpec {
                start_ref: "m00001".to_string(),
                end_ref: "m00006".to_string(),
                summary: "Early exploration completed.".to_string(),
                topic: Some("exploration".to_string()),
            }],
            &config,
            None,
        );
        assert_eq!(applied.blocks_created, 1);

        let t2 = process_turn(&msgs, &applied.state, &config, 90_000);
        assert_eq!(t2.messages[0].id, "u1");
        assert_eq!(t2.messages[0].text, "ROOT OBJECTIVE: keep me");
        assert!(t2.messages.iter().any(|m| m.text.contains("[Folded Context Block b1 | Tier 1")));
    }

    #[test]
    fn tool_call_and_tool_result_pairs_are_never_split() {
        let msgs = vec![
            text_msg("u1", FoldRole::User, "start"),
            tool_call("tc1", "call_1", "read_file", "reading a.rs"),
            tool_result("tr1", "call_1", "read_file", "contents of a.rs"),
            text_msg("a2", FoldRole::Assistant, "done"),
            text_msg("u2", FoldRole::User, "next"),
        ];
        // preserve_recent_messages = 3 puts tr1 at the boundary; tc1 must be protected too.
        let config = FoldConfig {
            preserve_recent_messages: 3,
            ..FoldConfig::default()
        };
        let t1 = process_turn(&msgs, &FoldState::default(), &config, 120_000);
        let applied = apply_fold(
            &msgs,
            &t1.state,
            &[FoldRangeSpec {
                start_ref: "m00002".to_string(),
                end_ref: "m00002".to_string(),
                summary: "Should not split pair".to_string(),
                topic: None,
            }],
            &config,
            None,
        );
        // Because tc1..tr1 is protected by pair expansion into recent zone, it cannot be folded alone.
        assert_eq!(applied.blocks_created, 0);
        assert!(!applied.errors.is_empty());
    }

    #[test]
    fn multi_tier_t1_t2_t3_maintains_transitive_lineage_and_ccr_restore() {
        let store = ContextStore::open_in_memory().expect("in-memory store");
        let ccr = CcrStore::new(store.clone());

        let mut msgs = vec![text_msg("u0", FoldRole::User, "root task")];
        for i in 1..=24 {
            msgs.push(text_msg(
                &format!("msg_{i}"),
                FoldRole::Assistant,
                &format!("src/lib.rs:{i} fixed issue {i} because invariant"),
            ));
        }

        let config = FoldConfig {
            preserve_recent_messages: 2,
            promotion_threshold: 1,
            tier2_trigger_blocks: 2,
            tier3_trigger_blocks: 2,
            ..FoldConfig::default()
        };

        let turn = process_turn(&msgs, &FoldState::default(), &config, 120_000);
        // Create 4 Tier-1 blocks
        let r1 = apply_fold(
            &msgs,
            &turn.state,
            &[
                FoldRangeSpec {
                    start_ref: "m00002".to_string(),
                    end_ref: "m00005".to_string(),
                    summary: "T1 block A".to_string(),
                    topic: Some("part_a".to_string()),
                },
                FoldRangeSpec {
                    start_ref: "m00006".to_string(),
                    end_ref: "m00009".to_string(),
                    summary: "T1 block B".to_string(),
                    topic: Some("part_b".to_string()),
                },
                FoldRangeSpec {
                    start_ref: "m00010".to_string(),
                    end_ref: "m00013".to_string(),
                    summary: "T1 block C".to_string(),
                    topic: Some("part_c".to_string()),
                },
                FoldRangeSpec {
                    start_ref: "m00014".to_string(),
                    end_ref: "m00017".to_string(),
                    summary: "T1 block D".to_string(),
                    topic: Some("part_d".to_string()),
                },
            ],
            &config,
            Some(&ccr),
        );
        assert_eq!(r1.blocks_created, 4);

        // Fold b1..b2 and b3..b4 into Tier-2 blocks b5 and b6
        let r2 = apply_fold(
            &msgs,
            &r1.state,
            &[
                FoldRangeSpec {
                    start_ref: "b1".to_string(),
                    end_ref: "b2".to_string(),
                    summary: "T2 milestone 1".to_string(),
                    topic: Some("m1".to_string()),
                },
                FoldRangeSpec {
                    start_ref: "b3".to_string(),
                    end_ref: "b4".to_string(),
                    summary: "T2 milestone 2".to_string(),
                    topic: Some("m2".to_string()),
                },
            ],
            &config,
            Some(&ccr),
        );
        assert_eq!(r2.blocks_created, 2);

        // Fold b5..b6 into Tier-3 block b7
        let r3 = apply_fold(
            &msgs,
            &r2.state,
            &[FoldRangeSpec {
                start_ref: "b5".to_string(),
                end_ref: "b6".to_string(),
                summary: "T3 session memory".to_string(),
                topic: Some("session".to_string()),
            }],
            &config,
            Some(&ccr),
        );
        assert_eq!(r3.blocks_created, 1);

        let b7 = r3
            .state
            .blocks
            .iter()
            .find(|b| b.block_id == "b7")
            .expect("b7 exists");
        assert_eq!(b7.tier, 3);
        assert!(b7.active);
        assert_eq!(b7.direct_block_ids, vec!["b5", "b6"]);
        assert_eq!(b7.effective_message_ids.len(), 16);

        // Decompress b1 to file via CCR without touching live state
        let tmp = tempdir().expect("tempdir");
        let receipt = decompress_block_to_file(&r3.state, "b1", &ccr, tmp.path())
            .expect("decompress_block_to_file");
        assert!(receipt.path.exists());
        assert!(receipt.line_count >= 4);
        let restored_text = std::fs::read_to_string(&receipt.path).expect("read restored");
        assert!(restored_text.contains("src/lib.rs:1"));

        // SQLite round-trip
        save_fold_state(&store, "sess-1", None, &r3.state).expect("save_fold_state");
        let loaded = load_fold_state(&store, "sess-1")
            .expect("load_fold_state")
            .expect("some state");
        assert_eq!(loaded.blocks.len(), r3.state.blocks.len());
        assert!(load_fold_state(&store, "missing")
            .expect("missing")
            .is_none());
    }

    #[test]
    fn fork_adoption_copies_only_contained_blocks_without_mutating_parent() {
        let msgs = vec![
            text_msg("u0", FoldRole::User, "root"),
            text_msg("a1", FoldRole::Assistant, "step 1"),
            text_msg("a2", FoldRole::Assistant, "step 2"),
            text_msg("a3", FoldRole::Assistant, "step 3"),
            text_msg("a4", FoldRole::Assistant, "step 4"),
            text_msg("u1", FoldRole::User, "recent"),
        ];
        let config = FoldConfig {
            preserve_recent_messages: 1,
            ..FoldConfig::default()
        };
        let t1 = process_turn(&msgs, &FoldState::default(), &config, 100_000);
        let applied = apply_fold(
            &msgs,
            &t1.state,
            &[
                FoldRangeSpec {
                    start_ref: "m00002".to_string(),
                    end_ref: "m00003".to_string(),
                    summary: "early".to_string(),
                    topic: None,
                },
                FoldRangeSpec {
                    start_ref: "m00004".to_string(),
                    end_ref: "m00005".to_string(),
                    summary: "later".to_string(),
                    topic: None,
                },
            ],
            &config,
            None,
        );
        let parent_snapshot = applied.state.clone();
        // Child branch only has u0, a1, a2, u1 (b1 contained, b2 missing)
        let child_msgs = vec![
            msgs[0].clone(),
            msgs[1].clone(),
            msgs[2].clone(),
            msgs[5].clone(),
        ];

        let plan = plan_fork_adoption(&applied.state, &child_msgs);
        assert_eq!(plan.adopted_block_ids, vec!["b1"]);
        assert_eq!(plan.skipped_block_ids, vec!["b2"]);

        let mut child_state = FoldState::default();
        apply_fork_adoption(&applied.state, &mut child_state, &plan);
        assert_eq!(child_state.blocks.len(), 1);
        assert_eq!(child_state.blocks[0].block_id, "b1");
        assert_eq!(applied.state, parent_snapshot);
    }

    #[test]
    fn growth_gated_nudge_never_discloses_fill_ratio_percentage() {
        let mut msgs = vec![text_msg("u0", FoldRole::User, "root")];
        for i in 1..=10 {
            msgs.push(text_msg(&format!("a{i}"), FoldRole::Assistant, "work"));
        }
        let config = FoldConfig {
            window_tokens: 100_000,
            fast_path_ratio: 0.35,
            min_context_ratio: 0.45,
            growth_floor_tokens: 20_000,
            preserve_recent_messages: 2,
            ..FoldConfig::default()
        };
        let out = process_turn(&msgs, &FoldState::default(), &config, 50_000);
        assert!(out.nudge.should_inject);
        let directive = build_nudge_directive(&out.nudge).expect("directive");
        assert!(!directive.contains('%'));
        assert!(!out.nudge.reason.contains('%'));
    }
}
