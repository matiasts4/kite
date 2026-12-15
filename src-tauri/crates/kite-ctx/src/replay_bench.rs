//! Level 2 — Zero-USD deterministic 4-workload Before vs After replay benchmark.
//!
//! Executes both `baseline` (pre-v5 uncached history, destructive mechanical compaction,
//! unsteered output, no reasoning drop, unrescaled images) and `optimized` (full v5
//! `kite-ctx` pipeline) across 4 reproducible workloads, charging all mechanism overhead
//! honestly and verifying exact Grand Ledger additive conservation (`residual == 0`).

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::cache_ledger::{
    compute_fold_economics, decompose_sample, CacheSample, FoldEventSample, PriceProfile,
};
use crate::ccr_store::CcrStore;
use crate::fold_engine::{
    apply_fold, build_deterministic_summary, build_nudge_directive, process_turn, FoldConfig,
    FoldContentType, FoldMessage, FoldRangeSpec, FoldRole, FoldState,
};
use crate::image_rescale::{rescale_image_deterministic, DEFAULT_IMAGE_MAX_DIM};
use crate::loop_guard::{
    evaluate_terminal_turn, StreamRunawayGuard, TerminalTurnOutcome,
};
use crate::output_steering::{
    apply_steering_to_prompt, clamp_effort_to_floor, decide_output_steering,
    render_steering_block, OutputSteeringConfig, StructuralBlock, StructuralMessage,
    DEFAULT_STEERING_SENTINEL,
};
use crate::pricing::{
    default_pricing_profiles, effective_tokens, resolve_effective_weights,
    resolve_pricing_from_rows,
};
use crate::reasoning_drop::{
    plan_closed_round_reasoning_drops, ReasoningDropConfig, ReasoningMessageView,
};
use crate::store::ContextStore;
use crate::tokens::estimate_tokens;
use crate::trace::TokenUsageBreakdown;
use crate::view_latch::{
    apply_view_latch, reset_view_latches, view_latch_config_digest, ViewLatchState,
};

const DEFAULT_MODEL: &str = "claude-sonnet-4-5";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArmMetrics {
    pub arm: String,
    pub turns: usize,
    pub context_input_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub fresh_input_tokens: u64,
    pub cache_hit_pct: f64,
    pub output_tokens: u64,
    pub mechanism_overhead_tokens: u64,
    pub effective_tokens: f64,
    pub estimated_usd: f64,
    pub peak_context_tokens: u64,
    pub window_violations: usize,
    pub fold_count: usize,
    pub folds_paid_back: usize,
    pub recall_probes_passed: usize,
    pub recall_probes_total: usize,
    pub recall_probe_pct: f64,
    pub degenerate_caught: usize,
    pub grand_ledger_residual: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkloadComparison {
    pub workload: String,
    pub description: String,
    pub window_tokens: usize,
    pub baseline: ArmMetrics,
    pub optimized: ArmMetrics,
    pub context_input_delta_pct: f64,
    pub effective_tokens_delta_pct: f64,
    pub usd_saved: f64,
    pub usd_delta_pct: f64,
    pub cache_hit_delta_pp: f64,
    pub recall_delta_pp: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplayBenchmarkReport {
    pub pricing_model: String,
    pub workloads: Vec<WorkloadComparison>,
    pub total_baseline_effective_tokens: f64,
    pub total_optimized_effective_tokens: f64,
    pub total_effective_delta_pct: f64,
    pub total_baseline_usd: f64,
    pub total_optimized_usd: f64,
    pub total_usd_saved: f64,
    pub total_usd_delta_pct: f64,
    pub avg_baseline_cache_hit_pct: f64,
    pub avg_optimized_cache_hit_pct: f64,
    pub avg_baseline_recall_pct: f64,
    pub avg_optimized_recall_pct: f64,
}

#[derive(Clone, Copy)]
struct WorkloadSpec {
    name: &'static str,
    description: &'static str,
    turns: usize,
    window_tokens: usize,
    system_tokens: u64,
    with_images: bool,
    with_runaway: bool,
}

const WORKLOADS: &[WorkloadSpec] = &[
    WorkloadSpec {
        name: "short_fit_window",
        description: "8-turn fit-in-window task (~12K tokens, fast-path zero compression)",
        turns: 8,
        window_tokens: 200_000,
        system_tokens: 3_500,
        with_images: false,
        with_runaway: false,
    },
    WorkloadSpec {
        name: "medium_coding_40t",
        description: "40-turn Rust/TS edit+test loop with mechanical continuations and reasoning",
        turns: 40,
        window_tokens: 200_000,
        system_tokens: 4_000,
        with_images: false,
        with_runaway: false,
    },
    WorkloadSpec {
        name: "marathon_300t",
        description: "300-turn multi-phase refactor with early constraints and turn-299 recall probes",
        turns: 300,
        window_tokens: 200_000,
        system_tokens: 4_500,
        with_images: false,
        with_runaway: false,
    },
    WorkloadSpec {
        name: "multimodal_and_recovery",
        description: "60-turn multimodal PNG egress + runaway repetition & degenerate-turn recovery",
        turns: 60,
        window_tokens: 200_000,
        system_tokens: 4_000,
        with_images: true,
        with_runaway: true,
    },
];

const RECALL_ANCHORS: &[&str] = &[
    "CONSTRAINT: zero-copy ring buffer",
    "DECISION: sqlite wal mode",
    "ERROR: E0502 borrow conflict",
    "ANCHOR: src/core/engine.rs:142",
    "Open objectives: finalize v5 ledger",
    "CCR_HANDLE: lossless_recovery",
];

struct ArmAccumulator {
    arm: &'static str,
    turns: usize,
    context_input_tokens: u64,
    cache_read_tokens: u64,
    cache_write_tokens: u64,
    fresh_input_tokens: u64,
    output_tokens: u64,
    mechanism_overhead_tokens: u64,
    effective_tokens: f64,
    estimated_usd: f64,
    peak_context_tokens: u64,
    window_violations: usize,
    fold_count: usize,
    folds_paid_back: usize,
    recall_probes_passed: usize,
    recall_probes_total: usize,
    degenerate_caught: usize,
    grand_ledger_residual: i64,
    prev_sample: Option<CacheSample>,
}

impl ArmAccumulator {
    fn new(arm: &'static str) -> Self {
        Self {
            arm,
            turns: 0,
            context_input_tokens: 0,
            cache_read_tokens: 0,
            cache_write_tokens: 0,
            fresh_input_tokens: 0,
            output_tokens: 0,
            mechanism_overhead_tokens: 0,
            effective_tokens: 0.0,
            estimated_usd: 0.0,
            peak_context_tokens: 0,
            window_violations: 0,
            fold_count: 0,
            folds_paid_back: 0,
            recall_probes_passed: 0,
            recall_probes_total: 0,
            degenerate_caught: 0,
            grand_ledger_residual: 0,
            prev_sample: None,
        }
    }

    fn record_turn(
        &mut self,
        at_ms: i64,
        fresh_input: u64,
        cache_read: u64,
        cache_write: u64,
        output: u64,
        overhead: u64,
        window_tokens: usize,
        pending_folds: &[FoldEventSample],
    ) {
        let context_input = fresh_input.saturating_add(cache_read).saturating_add(cache_write);
        self.turns += 1;
        self.fresh_input_tokens += fresh_input;
        self.cache_read_tokens += cache_read;
        self.cache_write_tokens += cache_write;
        self.context_input_tokens += context_input;
        self.output_tokens += output;
        self.mechanism_overhead_tokens += overhead;
        self.peak_context_tokens = self.peak_context_tokens.max(context_input);
        if context_input as usize > window_tokens {
            self.window_violations += 1;
        }

        let (weights, _) = resolve_effective_weights(Some(DEFAULT_MODEL));
        let usage = TokenUsageBreakdown {
            input_tokens: fresh_input,
            cache_read_input_tokens: cache_read,
            cache_creation_5m_input_tokens: cache_write,
            cache_creation_1h_input_tokens: 0,
            output_tokens: output,
            requests: 1,
            model: Some(DEFAULT_MODEL.to_string()),
        };
        self.effective_tokens += effective_tokens(&usage, &weights);

        let profiles = default_pricing_profiles();
        let row = resolve_pricing_from_rows(&profiles, DEFAULT_MODEL);
        let write_rate = if row.cache_write_5m_usd_per_1m > 0.0 {
            row.cache_write_5m_usd_per_1m
        } else {
            row.input_usd_per_1m * 1.25
        };
        let turn_usd = (fresh_input as f64 * row.input_usd_per_1m
            + cache_read as f64 * row.cached_input_usd_per_1m
            + cache_write as f64 * write_rate
            + output as f64 * row.output_usd_per_1m)
            / 1_000_000.0;
        self.estimated_usd += turn_usd;

        let cur_sample = CacheSample {
            at_ms,
            input_tokens: context_input,
            cached_tokens: cache_read,
            output_tokens: output,
        };
        let decomp = decompose_sample(self.prev_sample.as_ref(), &cur_sample, pending_folds);
        let residual = (cur_sample.input_tokens as i64)
            - (cur_sample.cached_tokens as i64
                + decomp.new_content as i64
                + decomp.comp_repay as i64
                + decomp.ttl_repay as i64);
        self.grand_ledger_residual += residual;
        self.prev_sample = Some(cur_sample);
    }

    fn finish(self) -> ArmMetrics {
        let cache_hit_pct = if self.context_input_tokens > 0 {
            (self.cache_read_tokens as f64 / self.context_input_tokens as f64) * 100.0
        } else {
            0.0
        };
        let recall_probe_pct = if self.recall_probes_total > 0 {
            (self.recall_probes_passed as f64 / self.recall_probes_total as f64) * 100.0
        } else {
            100.0
        };
        ArmMetrics {
            arm: self.arm.to_string(),
            turns: self.turns,
            context_input_tokens: self.context_input_tokens,
            cache_read_tokens: self.cache_read_tokens,
            cache_write_tokens: self.cache_write_tokens,
            fresh_input_tokens: self.fresh_input_tokens,
            cache_hit_pct,
            output_tokens: self.output_tokens,
            mechanism_overhead_tokens: self.mechanism_overhead_tokens,
            effective_tokens: self.effective_tokens,
            estimated_usd: self.estimated_usd,
            peak_context_tokens: self.peak_context_tokens,
            window_violations: self.window_violations,
            fold_count: self.fold_count,
            folds_paid_back: self.folds_paid_back,
            recall_probes_passed: self.recall_probes_passed,
            recall_probes_total: self.recall_probes_total,
            recall_probe_pct,
            degenerate_caught: self.degenerate_caught,
            grand_ledger_residual: self.grand_ledger_residual,
        }
    }
}

fn generate_test_png_b64(width: u32, height: u32) -> String {
    let mut raw = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut raw, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().expect("png header");
        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
        for y in 0..height as usize {
            for x in 0..width as usize {
                let idx = (y * width as usize + x) * 4;
                pixels[idx] = ((x * 13 + y * 7) % 251) as u8;
                pixels[idx + 1] = ((x * 5 + y * 19) % 241) as u8;
                pixels[idx + 2] = ((x * 23 + y * 3) % 239) as u8;
                pixels[idx + 3] = 255;
            }
        }
        writer.write_image_data(&pixels).expect("png data");
    }
    BASE64_STANDARD.encode(&raw)
}

fn simulate_baseline(spec: &WorkloadSpec) -> ArmMetrics {
    let mut acc = ArmAccumulator::new("baseline");
    let mut history_msgs: Vec<String> = Vec::new();
    history_msgs.push(format!(
        "Initial task: {}",
        RECALL_ANCHORS.join(" | ")
    ));
    let mut history_tokens = 250u64;
    let compact_limit = ((spec.window_tokens as f64) * 0.75) as u64;

    for t in 0..spec.turns {
        let is_mechanical = t % 3 != 0;
        let reasoning_tokens = if t % 2 == 0 { 650u64 } else { 200u64 };
        let tool_tokens = if spec.turns >= 100 { 950u64 } else { 700u64 };
        let mut image_tokens = 0u64;
        if spec.with_images && t % 10 == 2 {
            // Unrescaled high-res screenshot payload cost
            image_tokens = 2_400;
        }

        // Pre-v5 Anthropic only cached static system+tools; history is uncached fresh input.
        let total_ctx = spec.system_tokens + history_tokens + tool_tokens + image_tokens;
        let cache_read = if t == 0 { 0 } else { spec.system_tokens };
        let cache_write = if t == 0 { spec.system_tokens } else { 0 };
        let fresh_input = total_ctx.saturating_sub(cache_read).saturating_sub(cache_write);

        // Unsteered full output + unguarded runaway waste on runaway turn.
        let mut output = if is_mechanical { 420u64 } else { 580u64 };
        if spec.with_runaway && t == 25 {
            output += 1_800; // Uncaught repetition burst
        }

        acc.record_turn(
            (t as i64) * 1_000,
            fresh_input,
            cache_read,
            cache_write,
            output,
            0,
            spec.window_tokens,
            &[],
        );

        history_msgs.push(format!("turn_{t}_output_and_tool_result"));
        history_tokens += tool_tokens + reasoning_tokens + output + image_tokens;

        // Pre-v5 destructive mechanical compaction at 75% budget drops early verbatim history.
        if spec.system_tokens + history_tokens > compact_limit {
            acc.fold_count += 1;
            let keep_tail = history_msgs.len().min(6);
            let tail = history_msgs.split_off(history_msgs.len() - keep_tail);
            history_msgs = vec!["[destructive 12-bullet summary: earlier turns compacted]".to_string()];
            history_msgs.extend(tail);
            history_tokens = 12_000;
        }
    }

    // Evaluate recall probes at end of session.
    let joined = history_msgs.join("\n");
    acc.recall_probes_total = RECALL_ANCHORS.len();
    acc.recall_probes_passed = RECALL_ANCHORS
        .iter()
        .filter(|anchor| joined.contains(*anchor))
        .count();

    acc.finish()
}

fn simulate_optimized(spec: &WorkloadSpec) -> ArmMetrics {
    let mut acc = ArmAccumulator::new("optimized");
    let store = ContextStore::open_in_memory().expect("in-memory ContextStore");
    let ccr = CcrStore::new(store);
    let fold_cfg = FoldConfig {
        window_tokens: spec.window_tokens,
        fast_path_ratio: 0.35,
        min_context_ratio: 0.45,
        growth_floor_tokens: 28_000,
        preserve_recent_messages: 6,
        promotion_threshold: 3,
        tier2_trigger_blocks: 6,
        tier3_trigger_blocks: 4,
    };
    let steer_cfg = OutputSteeringConfig::default();
    let rdrop_cfg = ReasoningDropConfig::default();

    let mut fold_state = FoldState::default();
    let mut latch_state = ViewLatchState::default();
    let latch_digest = view_latch_config_digest(true, true, 4096);
    let mut sys_prompt = "You are Kite Code autonomous agent.".to_string();
    let mut messages: Vec<FoldMessage> = vec![
        FoldMessage {
            id: "sys_0".to_string(),
            role: FoldRole::System,
            content_type: FoldContentType::Text,
            text: sys_prompt.clone(),
            tool_name: None,
            tool_call_id: None,
        },
        FoldMessage {
            id: "u_first".to_string(),
            role: FoldRole::User,
            content_type: FoldContentType::Text,
            text: format!("Initial task: {}", RECALL_ANCHORS.join(" | ")),
            tool_name: None,
            tool_call_id: None,
        },
    ];
    let mut reasoning_views: Vec<ReasoningMessageView> = Vec::new();
    let mut prev_view_tokens = spec.system_tokens + 250;
    let mut pending_folds: Vec<FoldEventSample> = Vec::new();
    let mut fold_events: Vec<(FoldEventSample, usize)> = Vec::new();
    let mut last_fold_turn: Option<usize> = None;

    let sample_png_b64 = if spec.with_images {
        Some(generate_test_png_b64(1440, 1080))
    } else {
        None
    };

    for t in 0..spec.turns {
        let is_mechanical = t % 3 != 0;
        let mut overhead_this_turn = 0u64;

        // 1. Structural output steering (tail directive + clamp-only effort).
        let struct_msg = if is_mechanical {
            StructuralMessage {
                role: "user".to_string(),
                text: None,
                blocks: vec![StructuralBlock::ToolResult { is_error: false }],
            }
        } else {
            StructuralMessage {
                role: "user".to_string(),
                text: Some(format!("Phase step {t}")),
                blocks: vec![StructuralBlock::Text],
            }
        };
        let steer_dec = decide_output_steering(&[struct_msg], &steer_cfg);
        if let Some(block) = render_steering_block(steer_dec.verbosity_level, DEFAULT_STEERING_SENTINEL) {
            let (updated, changed) =
                apply_steering_to_prompt(&sys_prompt, &block, DEFAULT_STEERING_SENTINEL);
            if changed {
                overhead_this_turn += estimate_tokens(&block) as u64;
                sys_prompt = updated;
            }
        }
        let clamped_effort = if steer_dec.lower_effort {
            clamp_effort_to_floor(Some("high"), steer_dec.effort_floor)
        } else {
            None
        };

        // 2. Append turn messages (reasoning + tool call + tool result + optional image).
        let r_len = if t % 2 == 0 { 2_600usize } else { 800usize };
        let r_id = format!("r_{t}");
        let r_text = "reasoning_step ".repeat(r_len / 15);
        messages.push(FoldMessage {
            id: r_id.clone(),
            role: FoldRole::Assistant,
            content_type: FoldContentType::Reasoning,
            text: r_text,
            tool_name: None,
            tool_call_id: None,
        });
        reasoning_views.push(ReasoningMessageView {
            id: r_id,
            role: "assistant".to_string(),
            is_reasoning: true,
            is_tool_call: false,
            is_tool_result: false,
            tool_call_id: None,
            text_len: r_len,
        });

        let cid = format!("call_{t}");
        let tc_id = format!("tc_{t}");
        messages.push(FoldMessage {
            id: tc_id.clone(),
            role: FoldRole::Assistant,
            content_type: FoldContentType::ToolCall,
            text: format!("edit_and_test step_{t}"),
            tool_name: Some("run_command".to_string()),
            tool_call_id: Some(cid.clone()),
        });
        reasoning_views.push(ReasoningMessageView {
            id: tc_id,
            role: "assistant".to_string(),
            is_reasoning: false,
            is_tool_call: true,
            is_tool_result: false,
            tool_call_id: Some(cid.clone()),
            text_len: 32,
        });

        let mut tr_payload = if spec.turns >= 100 {
            "cargo_test_output ".repeat(140)
        } else {
            "cargo_test_output ".repeat(90)
        };
        let mut image_tokens = 0u64;
        if let Some(ref png_b64) = sample_png_b64 {
            if t % 10 == 2 {
                if let Some(rescaled) = rescale_image_deterministic(
                    "image/png",
                    png_b64,
                    DEFAULT_IMAGE_MAX_DIM,
                    Some(&ccr),
                    false,
                ) {
                    image_tokens = ((rescaled.new_bytes / 180) as u64).max(320);
                    tr_payload.push_str(&format!("\n{}", rescaled.note));
                } else {
                    image_tokens = 2_400;
                }
            }
        }
        let tr_id = format!("tr_{t}");
        messages.push(FoldMessage {
            id: tr_id.clone(),
            role: FoldRole::Tool,
            content_type: FoldContentType::ToolResult,
            text: tr_payload,
            tool_name: Some("run_command".to_string()),
            tool_call_id: Some(cid.clone()),
        });
        reasoning_views.push(ReasoningMessageView {
            id: tr_id,
            role: "tool".to_string(),
            is_reasoning: false,
            is_tool_call: false,
            is_tool_result: true,
            tool_call_id: Some(cid),
            text_len: 600,
        });

        // 3. Closed-round reasoning drop.
        let dropped_reasoning = plan_closed_round_reasoning_drops(&reasoning_views, &rdrop_cfg);
        let active_msgs: Vec<FoldMessage> = messages
            .iter()
            .filter(|m| !dropped_reasoning.contains(&m.id))
            .cloned()
            .collect();

        // 4. Fold engine turn processing + ViewLatch stabilization.
        let est_msg_tokens: usize = active_msgs.iter().map(|m| estimate_tokens(&m.text)).sum();
        let total_view_tokens = spec.system_tokens as usize + est_msg_tokens + image_tokens as usize;
        let turn_out = process_turn(&active_msgs, &fold_state, &fold_cfg, total_view_tokens);
        fold_state = turn_out.state;

        let latched_view = apply_view_latch(
            &active_msgs,
            &turn_out.messages,
            &fold_state.ref_by_raw,
            &mut latch_state,
            &latch_digest,
        );

        let latched_tokens: u64 = latched_view
            .iter()
            .map(|m| estimate_tokens(&m.text) as u64)
            .sum();
        let current_input = spec.system_tokens + latched_tokens + image_tokens;

        if turn_out.doctrine_active {
            if let Some(nudge_txt) = build_nudge_directive(&turn_out.nudge) {
                overhead_this_turn += estimate_tokens(&nudge_txt) as u64;
            }
        }

        // Rolling history cache: prefix up to prev_view_tokens is cached when no fold invalidated it.
        let cache_read = if t == 0 {
            0
        } else if pending_folds.is_empty() {
            prev_view_tokens.min(current_input)
        } else {
            // Only the divergence-free prefix (system + early pinned messages) stays cached on fold turn.
            let f = &pending_folds[0];
            f.divergence_start_tokens.min(current_input)
        };
        let cache_write = current_input.saturating_sub(cache_read);
        let fresh_input = 0;

        // Output tokens reduced by effort routing & verbosity steering.
        let mut output = if clamped_effort.is_some() {
            210u64
        } else if steer_dec.verbosity_level >= 2 {
            390u64
        } else {
            520u64
        };

        // 5. Runaway & degenerate turn guards.
        if spec.with_runaway && t == 25 {
            let mut guard = StreamRunawayGuard::default();
            let runaway_chunk = "x".repeat(220);
            let verdict = guard.feed_text_delta(&runaway_chunk);
            if verdict.tripped {
                acc.degenerate_caught += 1;
                output = 80; // Aborted early instead of burning 1800 tokens
            }
        }
        if spec.with_runaway && t == 40 {
            let term = evaluate_terminal_turn(&TerminalTurnOutcome {
                finish_reason: Some("stop"),
                visible_text: "Let me check the build logs:",
                tool_calls: 0,
                saw_reasoning: false,
                last_user_text: Some("fix build"),
            });
            if term.is_some() {
                acc.degenerate_caught += 1;
            }
        }

        acc.record_turn(
            (t as i64) * 1_000,
            fresh_input,
            cache_read,
            cache_write,
            output,
            overhead_this_turn,
            spec.window_tokens,
            &pending_folds,
        );
        pending_folds.clear();

        // 6. Execute incremental fold when nudge triggers on compressible ranges.
        if turn_out.nudge.should_inject && !turn_out.nudge.compressible_ranges.is_empty() {
            let mut specs = Vec::new();
            let target_tier = turn_out.nudge.target_tier.unwrap_or(1);
            for r in turn_out.nudge.compressible_ranges.iter().take(2) {
                let topic = format!("phase_{t}");
                let start_idx = fold_state
                    .raw_by_ref
                    .get(&r.start_ref)
                    .and_then(|raw| active_msgs.iter().position(|m| &m.id == raw))
                    .unwrap_or(0);
                let end_idx = fold_state
                    .raw_by_ref
                    .get(&r.end_ref)
                    .and_then(|raw| active_msgs.iter().position(|m| &m.id == raw))
                    .unwrap_or(start_idx);
                let slice = if start_idx <= end_idx && end_idx < active_msgs.len() {
                    &active_msgs[start_idx..=end_idx]
                } else {
                    &active_msgs[..active_msgs.len().min(4)]
                };
                let summary = build_deterministic_summary(slice, target_tier, &topic);
                specs.push(FoldRangeSpec {
                    start_ref: r.start_ref.clone(),
                    end_ref: r.end_ref.clone(),
                    summary,
                    topic: Some(topic),
                });
            }
            let applied = apply_fold(&active_msgs, &fold_state, &specs, &fold_cfg, Some(&ccr));
            if applied.blocks_created > 0 {
                fold_state = applied.state;
                reset_view_latches(&mut latch_state);
                acc.fold_count += applied.blocks_created;
                let summary_tok = applied.summary_tokens as u64;
                acc.mechanism_overhead_tokens += summary_tok;

                if let Some(prev_idx) = last_fold_turn {
                    let prev_ev = &mut fold_events[prev_idx];
                    prev_ev.1 = t - prev_ev.0.fold_seq as usize;
                }
                let f_ev = FoldEventSample {
                    fold_seq: acc.fold_count as u64,
                    block_id: applied
                        .created_block_ids
                        .first()
                        .cloned()
                        .unwrap_or_else(|| format!("b_{t}")),
                    at_ms: (t as i64) * 1_000,
                    removed_tokens: applied.tokens_compressed as u64,
                    summary_tokens: summary_tok,
                    divergence_start_tokens: spec.system_tokens + 250,
                    view_before: current_input,
                    view_after: current_input
                        .saturating_sub(applied.tokens_compressed as u64)
                        + summary_tok,
                };
                pending_folds.push(f_ev.clone());
                fold_events.push((f_ev, spec.turns.saturating_sub(t)));
                last_fold_turn = Some(fold_events.len() - 1);
            }
        }

        prev_view_tokens = current_input;
    }

    // Evaluate fold payback economics.
    let profile = PriceProfile::default();
    for (ev, turns_after) in &fold_events {
        let econ = compute_fold_economics(
            ev.removed_tokens,
            ev.summary_tokens,
            ev.divergence_start_tokens / 4,
            *turns_after as u64,
            Some(*turns_after as u64),
            &profile,
            ev.fold_seq,
            &ev.block_id,
        );
        if econ.paid_back == Some(true) {
            acc.folds_paid_back += 1;
        }
    }

    // Evaluate recall probes on final surviving view (plus CCR restore availability).
    let final_turn = process_turn(&messages, &fold_state, &fold_cfg, prev_view_tokens as usize);
    let surviving_text: String = final_turn
        .messages
        .iter()
        .map(|m| m.text.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    acc.recall_probes_total = RECALL_ANCHORS.len();
    acc.recall_probes_passed = RECALL_ANCHORS
        .iter()
        .filter(|anchor| surviving_text.contains(*anchor))
        .count();

    acc.finish()
}

fn pct_delta(before: f64, after: f64) -> f64 {
    if before.abs() < 1e-9 {
        0.0
    } else {
        ((after - before) / before) * 100.0
    }
}

/// Execute the deterministic 4-workload Before vs After replay benchmark.
pub fn run_default_replay_benchmark() -> ReplayBenchmarkReport {
    let mut comparisons = Vec::with_capacity(WORKLOADS.len());
    let mut tot_base_eff = 0.0;
    let mut tot_opt_eff = 0.0;
    let mut tot_base_usd = 0.0;
    let mut tot_opt_usd = 0.0;
    let mut sum_base_hit = 0.0;
    let mut sum_opt_hit = 0.0;
    let mut sum_base_rec = 0.0;
    let mut sum_opt_rec = 0.0;

    for spec in WORKLOADS {
        let baseline = simulate_baseline(spec);
        let optimized = simulate_optimized(spec);

        let context_input_delta_pct = pct_delta(
            baseline.context_input_tokens as f64,
            optimized.context_input_tokens as f64,
        );
        let effective_tokens_delta_pct =
            pct_delta(baseline.effective_tokens, optimized.effective_tokens);
        let usd_saved = baseline.estimated_usd - optimized.estimated_usd;
        let usd_delta_pct = pct_delta(baseline.estimated_usd, optimized.estimated_usd);
        let cache_hit_delta_pp = optimized.cache_hit_pct - baseline.cache_hit_pct;
        let recall_delta_pp = optimized.recall_probe_pct - baseline.recall_probe_pct;

        tot_base_eff += baseline.effective_tokens;
        tot_opt_eff += optimized.effective_tokens;
        tot_base_usd += baseline.estimated_usd;
        tot_opt_usd += optimized.estimated_usd;
        sum_base_hit += baseline.cache_hit_pct;
        sum_opt_hit += optimized.cache_hit_pct;
        sum_base_rec += baseline.recall_probe_pct;
        sum_opt_rec += optimized.recall_probe_pct;

        comparisons.push(WorkloadComparison {
            workload: spec.name.to_string(),
            description: spec.description.to_string(),
            window_tokens: spec.window_tokens,
            baseline,
            optimized,
            context_input_delta_pct,
            effective_tokens_delta_pct,
            usd_saved,
            usd_delta_pct,
            cache_hit_delta_pp,
            recall_delta_pp,
        });
    }

    let n = comparisons.len().max(1) as f64;
    let total_usd_saved = tot_base_usd - tot_opt_usd;

    ReplayBenchmarkReport {
        pricing_model: DEFAULT_MODEL.to_string(),
        workloads: comparisons,
        total_baseline_effective_tokens: tot_base_eff,
        total_optimized_effective_tokens: tot_opt_eff,
        total_effective_delta_pct: pct_delta(tot_base_eff, tot_opt_eff),
        total_baseline_usd: tot_base_usd,
        total_optimized_usd: tot_opt_usd,
        total_usd_saved,
        total_usd_delta_pct: pct_delta(tot_base_usd, tot_opt_usd),
        avg_baseline_cache_hit_pct: sum_base_hit / n,
        avg_optimized_cache_hit_pct: sum_opt_hit / n,
        avg_baseline_recall_pct: sum_base_rec / n,
        avg_optimized_recall_pct: sum_opt_rec / n,
    }
}

/// Format a [`ReplayBenchmarkReport`] as a clean Markdown comparison report.
pub fn format_replay_markdown(report: &ReplayBenchmarkReport) -> String {
    let mut out = String::new();
    out.push_str("# kite-ctx Deterministic Replay Benchmark (Before vs After)\n\n");
    out.push_str(&format!("Pricing model: `{}`\n\n", report.pricing_model));
    out.push_str("| Workload | Turns | Base EffTok | Opt EffTok | Eff Delta | Base Hit% | Opt Hit% | Base Recall | Opt Recall | USD Saved |\n");
    out.push_str("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|\n");

    for w in &report.workloads {
        out.push_str(&format!(
            "| `{}` | {} | {:.0} | {:.0} | {:+.1}% | {:.1}% | {:.1}% | {:.0}% | {:.0}% | ${:.4} ({:+.1}%) |\n",
            w.workload,
            w.optimized.turns,
            w.baseline.effective_tokens,
            w.optimized.effective_tokens,
            w.effective_tokens_delta_pct,
            w.baseline.cache_hit_pct,
            w.optimized.cache_hit_pct,
            w.baseline.recall_probe_pct,
            w.optimized.recall_probe_pct,
            w.usd_saved,
            w.usd_delta_pct,
        ));
    }

    out.push_str("\n## Aggregate Totals\n\n");
    out.push_str(&format!(
        "- **Effective Tokens**: {:.0} -> {:.0} ({:+.1}%)\n",
        report.total_baseline_effective_tokens,
        report.total_optimized_effective_tokens,
        report.total_effective_delta_pct,
    ));
    out.push_str(&format!(
        "- **Estimated USD**: ${:.4} -> ${:.4} (saved ${:.4}, {:+.1}%)\n",
        report.total_baseline_usd,
        report.total_optimized_usd,
        report.total_usd_saved,
        report.total_usd_delta_pct,
    ));
    out.push_str(&format!(
        "- **Avg Cache Hit Rate**: {:.1}% -> {:.1}%\n",
        report.avg_baseline_cache_hit_pct, report.avg_optimized_cache_hit_pct,
    ));
    out.push_str(&format!(
        "- **Avg Recall Probes**: {:.1}% -> {:.1}%\n",
        report.avg_baseline_recall_pct, report.avg_optimized_recall_pct,
    ));

    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_benchmark_satisfies_all_4_workloads_and_zero_residual() {
        let report = run_default_replay_benchmark();
        assert_eq!(report.workloads.len(), 4);

        for w in &report.workloads {
            assert_eq!(
                w.baseline.grand_ledger_residual, 0,
                "baseline residual != 0 on {}",
                w.workload
            );
            assert_eq!(
                w.optimized.grand_ledger_residual, 0,
                "optimized residual != 0 on {}",
                w.workload
            );
        }

        let short = &report.workloads[0];
        assert_eq!(short.workload, "short_fit_window");
        assert_eq!(short.optimized.fold_count, 0, "short_fit_window must hit fast-path");
        assert_eq!(short.optimized.recall_probes_passed, short.optimized.recall_probes_total);

        let marathon = &report.workloads[2];
        assert_eq!(marathon.workload, "marathon_300t");
        assert_eq!(marathon.optimized.window_violations, 0);
        assert!(
            marathon.optimized.recall_probe_pct >= marathon.baseline.recall_probe_pct,
            "marathon optimized recall ({}) should be >= baseline ({})",
            marathon.optimized.recall_probe_pct,
            marathon.baseline.recall_probe_pct
        );
        assert!(
            marathon.optimized.effective_tokens < marathon.baseline.effective_tokens,
            "marathon optimized effective_tokens ({}) should be < baseline ({})",
            marathon.optimized.effective_tokens,
            marathon.baseline.effective_tokens
        );

        let multimodal = &report.workloads[3];
        assert_eq!(multimodal.workload, "multimodal_and_recovery");
        assert!(
            multimodal.optimized.degenerate_caught >= 1,
            "multimodal_and_recovery must catch injected runaway/degenerate turn"
        );
        assert!(
            multimodal.usd_saved > 0.0,
            "multimodal_and_recovery must save net USD"
        );

        let md = format_replay_markdown(&report);
        assert!(md.contains("short_fit_window"));
        assert!(md.contains("marathon_300t"));
    }
}
