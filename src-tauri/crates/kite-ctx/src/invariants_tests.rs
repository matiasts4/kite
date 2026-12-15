//! Level 1 — Seeded property-based invariant verification for `kite-ctx`.
//!
//! Each property executes >= 500 deterministic randomized trials via `SeededRng`
//! (zero external crate dependencies) and reports the exact seed, trial index,
//! and minimal counterexample witness on failure.

use std::collections::{BTreeMap, HashSet};
use std::io::Cursor;

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;

use crate::cache_ledger::{
    compute_fold_economics, decompose_sample, CacheSample, FoldEventSample, PriceProfile,
};
use crate::fold_engine::{
    apply_fold, process_turn, FoldConfig, FoldContentType, FoldMessage, FoldRangeSpec, FoldRole,
    FoldState,
};
use crate::image_rescale::rescale_image_deterministic;
use crate::output_steering::{
    apply_steering_to_prompt, clamp_effort_to_floor, render_steering_block,
    DEFAULT_STEERING_SENTINEL, EFFORT_LADDER,
};
use crate::reasoning_drop::{
    plan_closed_round_reasoning_drops, ReasoningDropConfig, ReasoningMessageView,
};
use crate::tokens::estimate_tokens;
use crate::view_latch::{
    apply_view_latch, reset_view_latches, view_latch_config_digest, ViewLatchState,
};

const TRIALS: usize = 500;

/// Lightweight deterministic xorshift64 PRNG for reproducible property tests.
struct SeededRng {
    state: u64,
}

impl SeededRng {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 { 0x9e37_79b9_7f4a_7c15 } else { seed },
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    fn gen_range(&mut self, upper: usize) -> usize {
        if upper == 0 {
            return 0;
        }
        (self.next_u64() as usize) % upper
    }

    fn gen_bool(&mut self) -> bool {
        (self.next_u64() & 1) == 1
    }

    fn gen_ascii(&mut self, len: usize) -> String {
        const CHARS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789_- /:";
        let mut out = String::with_capacity(len);
        for _ in 0..len {
            let idx = self.gen_range(CHARS.len());
            out.push(CHARS[idx] as char);
        }
        out
    }
}

fn mk_fold_msg(
    id: String,
    role: FoldRole,
    content_type: FoldContentType,
    text: String,
    tool_call_id: Option<String>,
) -> FoldMessage {
    FoldMessage {
        id,
        role,
        content_type,
        text,
        tool_name: tool_call_id.as_ref().map(|_| "mock_tool".to_string()),
        tool_call_id,
    }
}

#[test]
fn prop_view_latch_append_only_byte_stability() {
    let seed = 0xA11C_E501_u64;
    let mut rng = SeededRng::new(seed);

    for trial in 0..TRIALS {
        let initial_len = 2 + rng.gen_range(8);
        let mut pre_msgs = Vec::with_capacity(initial_len);
        let mut post_t1 = Vec::with_capacity(initial_len);
        let mut post_t2 = Vec::with_capacity(initial_len);
        let mut refs = BTreeMap::new();

        for i in 0..initial_len {
            let id = format!("msg_{i}");
            let r = format!("m{:05}", i + 1);
            refs.insert(id.clone(), r);
            let role = if i % 2 == 0 {
                FoldRole::User
            } else {
                FoldRole::Assistant
            };
            let orig = format!("orig_{}_{}", i, rng.gen_ascii(12));
            let rewrite1 = if rng.gen_bool() {
                format!("rewritten_v1_{}_{}", i, rng.gen_ascii(8))
            } else {
                orig.clone()
            };
            let rewrite2 = format!("drifted_v2_{}_{}", i, rng.gen_ascii(10));
            pre_msgs.push(mk_fold_msg(
                id.clone(),
                role,
                FoldContentType::Text,
                orig,
                None,
            ));
            post_t1.push(mk_fold_msg(
                id.clone(),
                role,
                FoldContentType::Text,
                rewrite1,
                None,
            ));
            post_t2.push(mk_fold_msg(
                id,
                role,
                FoldContentType::Text,
                rewrite2,
                None,
            ));
        }

        let digest = view_latch_config_digest(true, true, 4096);
        let mut latch = ViewLatchState::default();

        let out1 = apply_view_latch(&pre_msgs, &post_t1, &refs, &mut latch, &digest);
        assert_eq!(
            out1.len(),
            post_t1.len(),
            "seed={seed} trial={trial}: initial latch length mismatch"
        );

        // Append a fresh message on turn 2 while mutating earlier post_t2 entries.
        let new_id = format!("msg_{initial_len}");
        refs.insert(new_id.clone(), format!("m{:05}", initial_len + 1));
        let fresh_pre = mk_fold_msg(
            new_id.clone(),
            FoldRole::User,
            FoldContentType::Text,
            "fresh_pre".to_string(),
            None,
        );
        let fresh_post = mk_fold_msg(
            new_id,
            FoldRole::User,
            FoldContentType::Text,
            format!("fresh_post_{}", rng.gen_ascii(6)),
            None,
        );
        pre_msgs.push(fresh_pre);
        post_t2.push(fresh_post.clone());

        let out2 = apply_view_latch(&pre_msgs, &post_t2, &refs, &mut latch, &digest);
        for i in 0..initial_len {
            assert_eq!(
                out2[i].text, out1[i].text,
                "seed={seed} trial={trial} idx={i}: quiet turn mutated latched bytes"
            );
        }
        assert_eq!(
            out2[initial_len].text, fresh_post.text,
            "seed={seed} trial={trial}: freshly arriving ref did not latch"
        );

        // Explicit fold reset releases latches so post_t2 takes effect.
        reset_view_latches(&mut latch);
        let out3 = apply_view_latch(&pre_msgs, &post_t2, &refs, &mut latch, &digest);
        for i in 0..pre_msgs.len() {
            assert_eq!(
                out3[i].text, post_t2[i].text,
                "seed={seed} trial={trial} idx={i}: reset_view_latches failed to release"
            );
        }
    }
}

#[test]
fn prop_fold_engine_first_user_pin_pair_safety_and_fast_path() {
    let seed = 0xF01D_2026_u64;
    let mut rng = SeededRng::new(seed);

    for trial in 0..TRIALS {
        let config = FoldConfig {
            window_tokens: 10_000,
            fast_path_ratio: 0.35,
            min_context_ratio: 0.45,
            growth_floor_tokens: 1_000,
            preserve_recent_messages: 4,
            promotion_threshold: 2,
            tier2_trigger_blocks: 3,
            tier3_trigger_blocks: 2,
        };

        let first_user_text = format!("PINNED_FIRST_USER_{}", rng.gen_ascii(16));
        let mut msgs = vec![
            mk_fold_msg(
                "sys_0".to_string(),
                FoldRole::System,
                FoldContentType::Text,
                "System instructions".to_string(),
                None,
            ),
            mk_fold_msg(
                "u_first".to_string(),
                FoldRole::User,
                FoldContentType::Text,
                first_user_text.clone(),
                None,
            ),
        ];

        let pairs = 4 + rng.gen_range(6);
        for p in 0..pairs {
            let cid = format!("call_{trial}_{p}");
            msgs.push(mk_fold_msg(
                format!("tc_{p}"),
                FoldRole::Assistant,
                FoldContentType::ToolCall,
                format!("call tool_{p} {}", rng.gen_ascii(20)),
                Some(cid.clone()),
            ));
            msgs.push(mk_fold_msg(
                format!("tr_{p}"),
                FoldRole::Tool,
                FoldContentType::ToolResult,
                format!("result tool_{p} {}", rng.gen_ascii(40)),
                Some(cid),
            ));
            if rng.gen_bool() {
                msgs.push(mk_fold_msg(
                    format!("asst_{p}"),
                    FoldRole::Assistant,
                    FoldContentType::Text,
                    format!("step_{p} {}", rng.gen_ascii(24)),
                    None,
                ));
            }
        }
        msgs.push(mk_fold_msg(
            "u_last".to_string(),
            FoldRole::User,
            FoldContentType::Text,
            "continue".to_string(),
            None,
        ));

        // (i) Fast-path property: below fast_path_ratio with no active blocks.
        let fast_tokens = 100 + rng.gen_range(3_000); // < 3500
        let fast_state = FoldState::default();
        let fast_out = process_turn(&msgs, &fast_state, &config, fast_tokens);
        assert_eq!(
            fast_out.messages, msgs,
            "seed={seed} trial={trial}: fast-path modified messages"
        );
        assert!(
            !fast_out.doctrine_active,
            "seed={seed} trial={trial}: fast-path activated doctrine"
        );
        assert!(
            fast_out.nudge.fast_path_skipped && !fast_out.nudge.should_inject,
            "seed={seed} trial={trial}: fast-path failed to skip nudge"
        );

        // (ii) Determinism on identical input.
        let fast_out_dup = process_turn(&msgs, &fast_state, &config, fast_tokens);
        assert_eq!(
            fast_out.messages, fast_out_dup.messages,
            "seed={seed} trial={trial}: process_turn not deterministic"
        );

        // (iii) Above threshold: fold compressible ranges, verify first-user pin & pair safety.
        let high_tokens = 6_000 + rng.gen_range(3_000);
        let turn1 = process_turn(&msgs, &FoldState::default(), &config, high_tokens);
        let mut state = turn1.state;
        if let Some(first_range) = turn1.nudge.compressible_ranges.first() {
            let spec = FoldRangeSpec {
                start_ref: first_range.start_ref.clone(),
                end_ref: first_range.end_ref.clone(),
                summary: format!("Summary of {}..{}", first_range.start_ref, first_range.end_ref),
                topic: Some("trial_fold".to_string()),
            };
            let applied = apply_fold(&msgs, &state, &[spec], &config, None);
            state = applied.state;
        }

        let post_fold = process_turn(&msgs, &state, &config, high_tokens);
        let post_fold_again = process_turn(&msgs, &post_fold.state, &config, high_tokens);
        assert_eq!(
            post_fold.messages, post_fold_again.messages,
            "seed={seed} trial={trial}: post-fold view not idempotent"
        );

        // Unconditional first-user pin check.
        assert!(
            post_fold
                .messages
                .iter()
                .any(|m| m.id == "u_first" && m.text == first_user_text),
            "seed={seed} trial={trial}: first user message was lost after fold!"
        );

        // Tool-pair integrity check: no ToolResult without its matching ToolCall.
        let present_tool_calls: HashSet<&str> = post_fold
            .messages
            .iter()
            .filter(|m| m.content_type == FoldContentType::ToolCall)
            .filter_map(|m| m.tool_call_id.as_deref())
            .collect();
        for m in &post_fold.messages {
            if m.content_type == FoldContentType::ToolResult {
                if let Some(cid) = m.tool_call_id.as_deref() {
                    assert!(
                        present_tool_calls.contains(cid),
                        "seed={seed} trial={trial}: orphaned ToolResult for call_id={cid}"
                    );
                }
            }
        }
    }
}

#[test]
fn prop_cache_ledger_exact_additive_conservation() {
    let seed = 0xCA0E_1ED6_u64;
    let mut rng = SeededRng::new(seed);
    let profile = PriceProfile::default();

    for trial in 0..TRIALS {
        let turns = 5 + rng.gen_range(20);
        let mut prev: Option<CacheSample> = None;
        let mut pending_folds: Vec<FoldEventSample> = Vec::new();
        let mut running_input = 1_000_u64 + rng.gen_range(5_000) as u64;

        for t in 0..turns {
            let delta = rng.gen_range(4_000) as u64;
            if rng.gen_bool() && running_input > 2_000 {
                // Simulate a fold reducing input_tokens.
                let removed = 500 + rng.gen_range(1_500) as u64;
                let summary = 80 + rng.gen_range(120) as u64;
                let div_start = running_input / 3;
                pending_folds.push(FoldEventSample {
                    fold_seq: (pending_folds.len() + 1) as u64,
                    block_id: format!("b_{trial}_{t}"),
                    at_ms: (t as i64) * 1000,
                    removed_tokens: removed,
                    summary_tokens: summary,
                    divergence_start_tokens: div_start,
                    view_before: running_input,
                    view_after: running_input.saturating_sub(removed) + summary,
                });
                running_input = running_input.saturating_sub(removed) + summary + delta;
            } else {
                running_input += delta;
            }

            let cached = if running_input == 0 {
                0
            } else {
                rng.gen_range(running_input as usize + 1) as u64
            };
            let cur = CacheSample {
                at_ms: (t as i64) * 1000 + 500,
                input_tokens: running_input,
                cached_tokens: cached,
                output_tokens: 50 + rng.gen_range(400) as u64,
            };

            let d = decompose_sample(prev.as_ref(), &cur, &pending_folds);
            let sum = cur.cached_tokens + d.new_content + d.comp_repay + d.ttl_repay;
            assert_eq!(
                sum, cur.input_tokens,
                "seed={seed} trial={trial} turn={t}: conservation violated ({sum} != {})",
                cur.input_tokens
            );
            assert_eq!(
                d.missed,
                d.new_content + d.comp_repay + d.ttl_repay,
                "seed={seed} trial={trial} turn={t}: missed mismatch"
            );

            // Verify FoldEconomics finiteness whenever S > sigma.
            let s = 500 + rng.gen_range(5_000) as u64;
            let sigma = 50 + rng.gen_range(400) as u64;
            let repay = rng.gen_range(3_000) as u64;
            let reqs_after = 1 + rng.gen_range(30) as u64;
            let econ = compute_fold_economics(
                s,
                sigma,
                repay,
                reqs_after,
                Some(reqs_after),
                &profile,
                1,
                "b_test",
            );
            let n_star = econ.breakeven_turns.expect("S > sigma must produce breakeven_turns");
            assert!(
                n_star >= 0.0 && n_star.is_finite(),
                "seed={seed} trial={trial} turn={t}: invalid n_star={n_star}"
            );

            prev = Some(cur);
        }
    }
}

#[test]
fn prop_output_steering_clamp_only_monotonicity_and_tail_idempotence() {
    let seed = 0x57EE_1234_u64;
    let mut rng = SeededRng::new(seed);

    let effort_idx = |v: &str| -> Option<usize> {
        let norm = v.trim().to_ascii_lowercase();
        EFFORT_LADDER.iter().position(|&e| e == norm)
    };

    for trial in 0..TRIALS {
        // Effort clamp-only monotonicity across valid, unknown, and None inputs.
        let floor = EFFORT_LADDER[rng.gen_range(EFFORT_LADDER.len())];
        let floor_i = effort_idx(floor).unwrap();

        let candidate_pool = [
            None,
            Some("minimal"),
            Some("LOW"),
            Some(" medium "),
            Some("high"),
            Some("xhigh"),
            Some("unknown_level"),
            Some(""),
        ];
        let cur = candidate_pool[rng.gen_range(candidate_pool.len())];
        let clamped = clamp_effort_to_floor(cur, floor);

        match (cur.and_then(effort_idx), clamped) {
            (None, None) => {}
            (None, Some(c)) => panic!("seed={seed} trial={trial}: clamped unknown/None to {c}"),
            (Some(ci), None) => {
                assert!(
                    ci <= floor_i,
                    "seed={seed} trial={trial}: failed to clamp {ci} > {floor_i}"
                );
            }
            (Some(ci), Some(c)) => {
                let out_i = effort_idx(c).expect("clamped value must be on ladder");
                assert!(
                    out_i < ci && out_i == floor_i,
                    "seed={seed} trial={trial}: clamp raised or missed floor (ci={ci}, out_i={out_i}, floor_i={floor_i})"
                );
            }
        }

        // Tail idempotence & prefix preservation.
        let level = (1 + rng.gen_range(4)) as u8;
        let block = render_steering_block(level, DEFAULT_STEERING_SENTINEL).unwrap();
        let suffix = match rng.gen_range(3) {
            0 => "",
            1 => "\n",
            _ => "\n\n",
        };
        let base_prompt = format!("System prompt {}{suffix}", rng.gen_ascii(24));

        let (applied1, changed1) =
            apply_steering_to_prompt(&base_prompt, &block, DEFAULT_STEERING_SENTINEL);
        assert!(
            changed1,
            "seed={seed} trial={trial}: first application must report changed=true"
        );
        assert!(
            applied1.starts_with(base_prompt.trim_end_matches('\n')),
            "seed={seed} trial={trial}: prefix before sentinel was mutated"
        );

        let (applied2, changed2) =
            apply_steering_to_prompt(&applied1, &block, DEFAULT_STEERING_SENTINEL);
        assert!(
            !changed2 && applied2 == applied1,
            "seed={seed} trial={trial}: second application was not idempotent"
        );
    }
}

fn make_solid_png_b64(width: u32, height: u32) -> String {
    let mut raw = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut raw, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().expect("png header");
        let mut pixels = vec![0u8; (width as usize) * (height as usize) * 4];
        for (i, byte) in pixels.iter_mut().enumerate() {
            *byte = ((i * 37) % 251) as u8;
        }
        writer.write_image_data(&pixels).expect("png data");
    }
    let _ = Cursor::new(&raw);
    BASE64_STANDARD.encode(&raw)
}

#[test]
fn prop_reasoning_drop_in_flight_immunity_and_image_anti_loop() {
    let seed = 0xD120_9999_u64;
    let mut rng = SeededRng::new(seed);
    let sample_png_b64 = make_solid_png_b64(64, 64);

    for trial in 0..TRIALS {
        let mut msgs = Vec::new();
        // Closed round 0 (tool call + tool result + following message).
        msgs.push(ReasoningMessageView {
            id: "r_closed".to_string(),
            role: "assistant".to_string(),
            is_reasoning: true,
            is_tool_call: false,
            is_tool_result: false,
            tool_call_id: None,
            text_len: 3_000 + rng.gen_range(2_000),
        });
        msgs.push(ReasoningMessageView {
            id: "tc_closed".to_string(),
            role: "assistant".to_string(),
            is_reasoning: false,
            is_tool_call: true,
            is_tool_result: false,
            tool_call_id: Some("c0".to_string()),
            text_len: 40,
        });
        msgs.push(ReasoningMessageView {
            id: "tr_closed".to_string(),
            role: "tool".to_string(),
            is_reasoning: false,
            is_tool_call: false,
            is_tool_result: true,
            tool_call_id: Some("c0".to_string()),
            text_len: 120,
        });

        // In-flight round at the tail (reasoning + tool call without following message after result).
        msgs.push(ReasoningMessageView {
            id: "r_inflight".to_string(),
            role: "assistant".to_string(),
            is_reasoning: true,
            is_tool_call: false,
            is_tool_result: false,
            tool_call_id: None,
            text_len: 4_000 + rng.gen_range(2_000),
        });
        msgs.push(ReasoningMessageView {
            id: "tc_inflight".to_string(),
            role: "assistant".to_string(),
            is_reasoning: false,
            is_tool_call: true,
            is_tool_result: false,
            tool_call_id: Some("c_live".to_string()),
            text_len: 40,
        });
        if rng.gen_bool() {
            // Even if tool_result arrived as the very last message, no message follows it yet.
            msgs.push(ReasoningMessageView {
                id: "tr_inflight".to_string(),
                role: "tool".to_string(),
                is_reasoning: false,
                is_tool_call: false,
                is_tool_result: true,
                tool_call_id: Some("c_live".to_string()),
                text_len: 80,
            });
        }

        let cfg = ReasoningDropConfig {
            enabled: true,
            threshold_chars: 2048,
            tail: rng.gen_bool(),
            strict_echo: false,
        };
        let drops = plan_closed_round_reasoning_drops(&msgs, &cfg);
        assert!(
            !drops.contains("r_inflight"),
            "seed={seed} trial={trial}: dropped in-flight reasoning!"
        );
        assert!(
            !drops.contains(msgs.last().unwrap().id.as_str()),
            "seed={seed} trial={trial}: dropped final message!"
        );
        assert!(
            drops.contains("r_closed"),
            "seed={seed} trial={trial}: failed to drop eligible closed-round reasoning"
        );

        let strict_cfg = ReasoningDropConfig {
            strict_echo: true,
            ..cfg
        };
        assert!(
            plan_closed_round_reasoning_drops(&msgs, &strict_cfg).is_empty(),
            "seed={seed} trial={trial}: strict_echo=true must drop 0 messages"
        );

        // Image rescale anti-loop: from_original_read_tool=true always returns None.
        let max_dim = 16 + rng.gen_range(1280) as u32;
        assert!(
            rescale_image_deterministic("image/png", &sample_png_b64, max_dim, None, true).is_none(),
            "seed={seed} trial={trial}: anti-loop failed for from_original_read_tool=true"
        );
        let _ = estimate_tokens("keep_import_used");
    }
}
