//! Offline empirical transcript benchmark analyzer (`kite ctx benchmark`).
//!
//! Scans local session transcripts (`transcript.jsonl`) offline to quantify
//! turn batching efficiency, active-time decomposition, KV-cache hit/miss
//! attribution, multimodal >=180k exposure, and weighted billable quota cost.

use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct BenchmarkOptions {
    pub recent: Option<usize>,
    pub since_iso: Option<String>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub effective: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct CacheMissBreakdown {
    pub total_misses: usize,
    pub plan_mode_switch: usize,
    pub model_switch: usize,
    pub error_retry: usize,
    pub idle_gap_60s: usize,
    pub active_slow_gap_60s: usize,
    pub async_wakeup: usize,
    pub fast_other: usize,
    pub sustained_collapse_runs: usize,
    pub max_collapse_streak: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct SessionBenchmarkRow {
    pub session_id: String,
    pub host: String,
    pub turns: usize,
    pub context_input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
    pub cache_hit_rate: f64,
    pub effective_tokens: f64,
    pub estimated_usd: f64,
    pub new_content_tokens: u64,
    pub comp_repay_tokens: u64,
    pub ttl_repay_tokens: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PerSessionDistribution {
    pub median_effective_tokens: f64,
    pub p90_effective_tokens: f64,
    pub min_effective_tokens: f64,
    pub max_effective_tokens: f64,
    pub total_effective_tokens: f64,
    pub median_usd: f64,
    pub total_usd: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct BenchmarkSummary {
    pub sessions: usize,
    pub llm_turns: usize,
    pub tool_calls: usize,
    pub logical_ops: usize,
    pub turns_per_10_logical_ops: f64,
    pub avg_batch_packing: f64,
    pub active_time_sec: f64,
    pub llm_wait_decode_sec: f64,
    pub stream_buffer_wait_sec: f64,
    pub tool_exec_sec: f64,
    pub effective_tps: f64,
    pub avg_context_tokens: usize,
    pub turn1_median_tokens: usize,
    pub turns_ge_150k_pct: f64,
    pub multimodal_180k_turns: usize,
    pub avg_cache_hit_rate: f64,
    pub prefix_alignment_pct: f64,
    pub cache_misses: CacheMissBreakdown,
    pub top_cache_miss_cause: String,
    pub long_sse_60s_turns: usize,
    pub long_sse_120s_turns: usize,
    pub redundant_edit_ratio: f64,
    pub readonly_search_shell_ratio: f64,
    pub solo_ui_turns: usize,
    pub weighted_billable_quota_per_op: f64,
    #[serde(default)]
    pub effective_tokens: f64,
    #[serde(default)]
    pub fallback_priced_sessions: usize,
    #[serde(default)]
    pub host_breakdown: BTreeMap<String, usize>,
    #[serde(default)]
    pub grand_ledger_new_content: u64,
    #[serde(default)]
    pub grand_ledger_comp_repay: u64,
    #[serde(default)]
    pub grand_ledger_ttl_repay: u64,
    #[serde(default)]
    pub grand_ledger_residual: i64,
    #[serde(default)]
    pub per_session: PerSessionDistribution,
    #[serde(default)]
    pub session_rows: Vec<SessionBenchmarkRow>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct BenchmarkComparison {
    pub before: BenchmarkSummary,
    pub after: BenchmarkSummary,
    pub turns_per_10_ops_delta_pct: f64,
    pub quota_per_op_delta_pct: f64,
    pub cache_hit_delta_pp: f64,
    pub effective_tps_delta_pct: f64,
    pub multimodal_180k_delta_pct: f64,
    #[serde(default)]
    pub effective_tokens_delta_pct: f64,
    #[serde(default)]
    pub total_usd_saved: f64,
    #[serde(default)]
    pub median_session_usd_delta_pct: f64,
}

#[derive(Default)]
struct AggregateStats {
    sessions: usize,
    llm_turns: usize,
    tool_calls: usize,
    logical_ops: usize,
    llm_wait_decode_sec: f64,
    stream_buffer_wait_sec: f64,
    tool_exec_sec: f64,
    total_uncached_input: u64,
    total_cached_input: u64,
    total_output_tokens: u64,
    total_context_tokens: u64,
    turns_with_usage: usize,
    turns_ge_150k: usize,
    multimodal_180k_turns: usize,
    turn1_tokens: Vec<usize>,
    warm_prefix_cached_sum: u64,
    warm_prefix_expected_sum: u64,
    cache_misses: CacheMissBreakdown,
    long_sse_60s_turns: usize,
    long_sse_120s_turns: usize,
    total_edit_calls: usize,
    redundant_edit_calls: usize,
    readonly_search_shell_calls: usize,
    solo_ui_turns: usize,
    effective_tokens: f64,
    fallback_priced_sessions: usize,
    host_breakdown: BTreeMap<String, usize>,
    use_effective_quota: bool,
    grand_ledger_missed: u64,
    grand_ledger_new_content: u64,
    grand_ledger_comp_repay: u64,
    grand_ledger_ttl_repay: u64,
    session_rows: Vec<SessionBenchmarkRow>,
}

/// Discover local Antigravity `transcript.jsonl` files under `.gemini/antigravity-cli/brain`
/// and `.gemini/antigravity/brain`, skipping `transcript_full.jsonl`, sorted newest-first.
pub fn discover_local_transcript_files(home: &Path, recent: Option<usize>) -> Vec<PathBuf> {
    let mut found: Vec<(std::time::SystemTime, PathBuf)> = Vec::new();
    let brain_dirs = [
        home.join(".gemini").join("antigravity-cli").join("brain"),
        home.join(".gemini").join("antigravity").join("brain"),
    ];

    for brain_dir in &brain_dirs {
        if !brain_dir.is_dir() {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(brain_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let session_dir = entry.path();
            if !session_dir.is_dir() {
                continue;
            }
            let logs_dir = session_dir.join(".system_generated").join("logs");
            let candidate = logs_dir.join("transcript.jsonl");
            if let Ok(meta) = std::fs::metadata(&candidate) {
                if meta.is_file() {
                    let modified = meta.modified().unwrap_or(UNIX_EPOCH);
                    found.push((modified, candidate));
                }
            }
        }
    }

    found.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let limit = recent.unwrap_or(usize::MAX);
    found
        .into_iter()
        .filter(|(_, p)| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.eq_ignore_ascii_case("transcript.jsonl"))
        })
        .take(limit)
        .map(|(_, p)| p)
        .collect()
}

/// Analyze a list of `transcript.jsonl` paths and produce an aggregate [`BenchmarkSummary`].
pub fn analyze_transcript_files(paths: &[PathBuf], opts: &BenchmarkOptions) -> BenchmarkSummary {
    let since_ms = opts.since_iso.as_deref().and_then(parse_iso8601_to_unix_ms);
    let mut agg = AggregateStats::default();

    let limit = opts.recent.unwrap_or(paths.len());
    for path in paths.iter().take(limit) {
        if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case("transcript_full.jsonl"))
        {
            continue;
        }
        analyze_single_transcript(path, since_ms, &mut agg);
    }

    finalize_summary(agg)
}

/// Discover and analyze local transcripts under `home`.
///
/// Preserves byte-exact Antigravity behavior when `opts.host` is `None` or `"antigravity"`,
/// and delegates to [`analyze_multi_host_transcripts`] for `"all"` or any other host.
pub fn analyze_local_transcripts(home: &Path, opts: &BenchmarkOptions) -> BenchmarkSummary {
    if let Some(ref raw_host) = opts.host {
        let trimmed = raw_host.trim();
        if !trimmed.is_empty()
            && !matches!(
                crate::trace::AgentHost::parse(trimmed),
                Some(crate::trace::AgentHost::Antigravity)
            )
        {
            return analyze_multi_host_transcripts(home, opts);
        }
    }
    let files = discover_local_transcript_files(home, opts.recent);
    analyze_transcript_files(&files, opts)
}

/// Discover and analyze normalized session traces across all supported hosts under `home`.
pub fn analyze_multi_host_transcripts(home: &Path, opts: &BenchmarkOptions) -> BenchmarkSummary {
    let filter = opts
        .host
        .as_deref()
        .and_then(crate::trace::HostFilter::parse)
        .unwrap_or(crate::trace::HostFilter::All);
    let since_ms = opts.since_iso.as_deref().and_then(parse_iso8601_to_unix_ms);
    let discovered = crate::trace::discover_host_sessions(home, filter, opts.recent);

    let mut agg = AggregateStats {
        use_effective_quota: opts.effective,
        ..AggregateStats::default()
    };

    for item in discovered {
        if let Some(cutoff) = since_ms {
            if item.modified_unix_secs > 0
                && (item.modified_unix_secs as i64).saturating_mul(1000) < cutoff
            {
                continue;
            }
        }
        let Ok(trace) = crate::trace::parse_session_trace(item.host, &item.path) else {
            continue;
        };

        agg.sessions += 1;
        *agg.host_breakdown
            .entry(trace.host.as_str().to_string())
            .or_insert(0) += 1;

        let turns = trace
            .usage
            .as_ref()
            .map(|u| u.requests)
            .filter(|&r| r > 0)
            .unwrap_or_else(|| {
                if trace.prompts > 0 {
                    trace.prompts
                } else if !trace.tool_calls.is_empty() {
                    1
                } else {
                    0
                }
            });
        agg.llm_turns += turns;
        agg.tool_calls += trace.tool_calls.len();
        agg.logical_ops += trace.tool_calls.len();

        let mut prev_single_edit: Option<String> = None;
        for call in &trace.tool_calls {
            match call.canonical_kind {
                crate::trace::CanonicalToolKind::Edit
                | crate::trace::CanonicalToolKind::Write => {
                    agg.total_edit_calls += 1;
                    let cur = call
                        .file_paths
                        .first()
                        .map(|p| p.replace('\\', "/").to_ascii_lowercase());
                    if let (Some(prev), Some(c)) = (&prev_single_edit, &cur) {
                        if prev == c {
                            agg.redundant_edit_calls += 1;
                        }
                    }
                    prev_single_edit = cur;
                }
                crate::trace::CanonicalToolKind::Shell => {
                    prev_single_edit = None;
                    if let Some(cmd) = call.command.as_deref() {
                        let args = serde_json::json!({ "CommandLine": cmd });
                        if is_readonly_search_shell("run_command", &args) {
                            agg.readonly_search_shell_calls += 1;
                        }
                    }
                }
                _ => {
                    prev_single_edit = None;
                }
            }
        }

        if let Some(ref usage) = trace.usage {
            let model_ref = usage.model.as_deref().or(trace.model.as_deref());
            let (weights, priced_by) = crate::pricing::resolve_effective_weights(model_ref);
            if priced_by == crate::pricing::PricedBy::Fallback {
                agg.fallback_priced_sessions += 1;
            }
            let session_eff = crate::pricing::effective_tokens(usage, &weights);
            agg.effective_tokens += session_eff;

            let uncached = usage
                .input_tokens
                .saturating_add(usage.cache_creation_5m_input_tokens)
                .saturating_add(usage.cache_creation_1h_input_tokens);
            let cached = usage.cache_read_input_tokens;
            let ctx = uncached.saturating_add(cached);
            agg.total_uncached_input = agg.total_uncached_input.saturating_add(uncached);
            agg.total_cached_input = agg.total_cached_input.saturating_add(cached);
            agg.total_output_tokens = agg.total_output_tokens.saturating_add(usage.output_tokens);
            agg.total_context_tokens = agg.total_context_tokens.saturating_add(ctx);
            let reqs = usage.requests.max(1);
            agg.turns_with_usage += reqs;
            if ctx >= 150_000 {
                agg.turns_ge_150k += 1;
            }

            let sample = crate::cache_ledger::CacheSample {
                at_ms: 0,
                input_tokens: ctx,
                cached_tokens: cached,
                output_tokens: usage.output_tokens,
            };
            let decomp = crate::cache_ledger::decompose_sample(None, &sample, &[]);
            agg.grand_ledger_missed = agg.grand_ledger_missed.saturating_add(decomp.missed);
            agg.grand_ledger_new_content =
                agg.grand_ledger_new_content.saturating_add(decomp.new_content);
            agg.grand_ledger_comp_repay =
                agg.grand_ledger_comp_repay.saturating_add(decomp.comp_repay);
            agg.grand_ledger_ttl_repay =
                agg.grand_ledger_ttl_repay.saturating_add(decomp.ttl_repay);

            let session_usd = estimate_usage_usd(usage, model_ref);
            let hit_rate = if ctx > 0 {
                round2((cached as f64 / ctx as f64) * 100.0)
            } else {
                0.0
            };
            agg.session_rows.push(SessionBenchmarkRow {
                session_id: trace.session_id.clone(),
                host: trace.host.as_str().to_string(),
                turns,
                context_input_tokens: ctx,
                cached_tokens: cached,
                output_tokens: usage.output_tokens,
                cache_hit_rate: hit_rate,
                effective_tokens: round2(session_eff),
                estimated_usd: round4(session_usd),
                new_content_tokens: decomp.new_content,
                comp_repay_tokens: decomp.comp_repay,
                ttl_repay_tokens: decomp.ttl_repay,
            });
        } else {
            agg.fallback_priced_sessions += 1;
        }
    }

    finalize_summary(agg)
}

/// Compute A/B percentage and percentage-point deltas between two [`BenchmarkSummary`] snapshots.
pub fn compare_benchmarks(
    before: &BenchmarkSummary,
    after: &BenchmarkSummary,
) -> BenchmarkComparison {
    let before_eff = if before.per_session.total_effective_tokens > 0.0 {
        before.per_session.total_effective_tokens
    } else {
        before.effective_tokens
    };
    let after_eff = if after.per_session.total_effective_tokens > 0.0 {
        after.per_session.total_effective_tokens
    } else {
        after.effective_tokens
    };
    BenchmarkComparison {
        before: before.clone(),
        after: after.clone(),
        turns_per_10_ops_delta_pct: pct_delta(
            before.turns_per_10_logical_ops,
            after.turns_per_10_logical_ops,
        ),
        quota_per_op_delta_pct: pct_delta(
            before.weighted_billable_quota_per_op,
            after.weighted_billable_quota_per_op,
        ),
        cache_hit_delta_pp: round2(after.avg_cache_hit_rate - before.avg_cache_hit_rate),
        effective_tps_delta_pct: pct_delta(before.effective_tps, after.effective_tps),
        multimodal_180k_delta_pct: pct_delta(
            before.multimodal_180k_turns as f64,
            after.multimodal_180k_turns as f64,
        ),
        effective_tokens_delta_pct: pct_delta(before_eff, after_eff),
        total_usd_saved: round4(before.per_session.total_usd - after.per_session.total_usd),
        median_session_usd_delta_pct: pct_delta(
            before.per_session.median_usd,
            after.per_session.median_usd,
        ),
    }
}

/// Render a human-readable Markdown report for a single [`BenchmarkSummary`].
pub fn format_benchmark_markdown(summary: &BenchmarkSummary) -> String {
    let m = &summary.cache_misses;
    let p = &summary.per_session;
    let mut md = format!(
        "## Kite Context Benchmark\n\
         \n\
         | Metric | Value |\n\
         | :--- | :--- |\n\
         | Sessions | {} |\n\
         | LLM Turns | {} |\n\
         | Tool Calls / Logical Ops | {} / {} |\n\
         | Turns / 10 Logical Ops | {:.2} |\n\
         | Avg Batch Packing | {:.2} ops/turn |\n\
         | Active Time (LLM / Stream / Tools) | {:.1}s ({:.1}s / {:.1}s / {:.1}s) |\n\
         | Effective Throughput | {:.1} tok/s |\n\
         | Avg Context / Turn-1 Median | {} / {} tok |\n\
         | Turns >= 150k / Multimodal >= 180k | {:.1}% / {} |\n\
         | Cache Hit Rate / Prefix Alignment | {:.1}% / {:.1}% |\n\
         | Cache Misses (Total / Collapses / Max Streak) | {} / {} / {} |\n\
         | Top Cache Miss Cause | {} |\n\
         | Long SSE (>=60s / >=120s) | {} / {} |\n\
         | Redundant Edit Ratio | {:.1}% |\n\
         | Read-Only Search Shell Ratio | {:.1}% |\n\
         | Solo UI Turns | {} |\n\
         | Weighted Billable Quota / Op | {:.1} |\n\
         | Effective Tokens | {:.1} |\n\
         | Fallback-Priced Sessions | {} |\n\
         | Per-Session Effective Tokens (Median / P90 / Min–Max / Total) | {:.1} / {:.1} / {:.1}–{:.1} / {:.1} |\n\
         | Per-Session USD (Median / Total) | ${:.4} / ${:.4} |\n\
         | Grand Ledger (New / Comp Repay / TTL Repay / Residual) | {} / {} / {} / {} |\n\
         \n\
         ### Cache Miss Attribution\n\
         - model_switch: {}\n\
         - plan_mode_switch: {}\n\
         - error_retry: {}\n\
         - idle_gap_60s: {}\n\
         - active_slow_gap_60s: {}\n\
         - async_wakeup: {}\n\
         - fast_other: {}\n",
        summary.sessions,
        summary.llm_turns,
        summary.tool_calls,
        summary.logical_ops,
        summary.turns_per_10_logical_ops,
        summary.avg_batch_packing,
        summary.active_time_sec,
        summary.llm_wait_decode_sec,
        summary.stream_buffer_wait_sec,
        summary.tool_exec_sec,
        summary.effective_tps,
        summary.avg_context_tokens,
        summary.turn1_median_tokens,
        summary.turns_ge_150k_pct,
        summary.multimodal_180k_turns,
        summary.avg_cache_hit_rate,
        summary.prefix_alignment_pct,
        m.total_misses,
        m.sustained_collapse_runs,
        m.max_collapse_streak,
        summary.top_cache_miss_cause,
        summary.long_sse_60s_turns,
        summary.long_sse_120s_turns,
        summary.redundant_edit_ratio * 100.0,
        summary.readonly_search_shell_ratio * 100.0,
        summary.solo_ui_turns,
        summary.weighted_billable_quota_per_op,
        summary.effective_tokens,
        summary.fallback_priced_sessions,
        p.median_effective_tokens,
        p.p90_effective_tokens,
        p.min_effective_tokens,
        p.max_effective_tokens,
        p.total_effective_tokens,
        p.median_usd,
        p.total_usd,
        summary.grand_ledger_new_content,
        summary.grand_ledger_comp_repay,
        summary.grand_ledger_ttl_repay,
        summary.grand_ledger_residual,
        m.model_switch,
        m.plan_mode_switch,
        m.error_retry,
        m.idle_gap_60s,
        m.active_slow_gap_60s,
        m.async_wakeup,
        m.fast_other,
    );
    if !summary.host_breakdown.is_empty() {
        md.push_str("\n### Host Breakdown\n");
        for (host, count) in &summary.host_breakdown {
            md.push_str(&format!("- {host}: {count}\n"));
        }
    }
    md
}

/// Render a Markdown Before/After comparison table for [`BenchmarkComparison`].
pub fn format_comparison_markdown(cmp: &BenchmarkComparison) -> String {
    format!(
        "## Kite Context Benchmark Comparison (Before vs After)\n\
         \n\
         | Metric | Before | After | Delta |\n\
         | :--- | :--- | :--- | :--- |\n\
         | Turns / 10 Logical Ops | {:.2} | {:.2} | {:+.1}% |\n\
         | Weighted Billable Quota / Op | {:.1} | {:.1} | {:+.1}% |\n\
         | Avg Cache Hit Rate | {:.1}% | {:.1}% | {:+.1} pp |\n\
         | Effective TPS | {:.1} | {:.1} | {:+.1}% |\n\
         | Multimodal >= 180k Turns | {} | {} | {:+.1}% |\n\
         | Total Effective Tokens | {:.1} | {:.1} | {:+.1}% |\n\
         | Median Session Effective Tokens | {:.1} | {:.1} | {:+.1}% |\n\
         | P90 Session Effective Tokens | {:.1} | {:.1} | {:+.1}% |\n\
         | Total Estimated USD | ${:.4} | ${:.4} | saved ${:.4} |\n\
         | Median Session USD | ${:.4} | ${:.4} | {:+.1}% |\n\
         | Grand Ledger Residual | {} | {} | 0 |\n",
        cmp.before.turns_per_10_logical_ops,
        cmp.after.turns_per_10_logical_ops,
        cmp.turns_per_10_ops_delta_pct,
        cmp.before.weighted_billable_quota_per_op,
        cmp.after.weighted_billable_quota_per_op,
        cmp.quota_per_op_delta_pct,
        cmp.before.avg_cache_hit_rate,
        cmp.after.avg_cache_hit_rate,
        cmp.cache_hit_delta_pp,
        cmp.before.effective_tps,
        cmp.after.effective_tps,
        cmp.effective_tps_delta_pct,
        cmp.before.multimodal_180k_turns,
        cmp.after.multimodal_180k_turns,
        cmp.multimodal_180k_delta_pct,
        cmp.before.per_session.total_effective_tokens,
        cmp.after.per_session.total_effective_tokens,
        cmp.effective_tokens_delta_pct,
        cmp.before.per_session.median_effective_tokens,
        cmp.after.per_session.median_effective_tokens,
        pct_delta(
            cmp.before.per_session.median_effective_tokens,
            cmp.after.per_session.median_effective_tokens,
        ),
        cmp.before.per_session.p90_effective_tokens,
        cmp.after.per_session.p90_effective_tokens,
        pct_delta(
            cmp.before.per_session.p90_effective_tokens,
            cmp.after.per_session.p90_effective_tokens,
        ),
        cmp.before.per_session.total_usd,
        cmp.after.per_session.total_usd,
        cmp.total_usd_saved,
        cmp.before.per_session.median_usd,
        cmp.after.per_session.median_usd,
        cmp.median_session_usd_delta_pct,
        cmp.before.grand_ledger_residual,
        cmp.after.grand_ledger_residual,
    )
}

#[derive(Clone, Copy)]
enum LastStepKind {
    None,
    UserInput,
    SystemMessage,
    PlannerResponse { had_tools: bool },
    ToolResult,
}

fn analyze_single_transcript(path: &Path, since_ms: Option<i64>, agg: &mut AggregateStats) {
    let Ok(file) = File::open(path) else {
        return;
    };
    let reader = BufReader::new(file);

    let mut steps: Vec<Value> = Vec::new();
    let mut max_ts_ms: Option<i64> = None;

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            continue;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if let Some(ts) = extract_timestamp_ms(&val) {
            max_ts_ms = Some(max_ts_ms.map_or(ts, |m| m.max(ts)));
        }
        steps.push(val);
    }

    if let Some(cutoff) = since_ms {
        let session_ts = max_ts_ms.or_else(|| {
            std::fs::metadata(path)
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64)
        });
        if let Some(ts) = session_ts {
            if ts < cutoff {
                return;
            }
        }
    }

    let mut session_turns = 0usize;
    let mut session_uncached_in: u64 = 0;
    let mut session_cached_in: u64 = 0;
    let mut session_output_tok: u64 = 0;
    let mut session_new_content: u64 = 0;
    let mut session_comp_repay: u64 = 0;
    let mut session_ttl_repay: u64 = 0;
    let mut prev_cache_sample: Option<crate::cache_ledger::CacheSample> = None;
    let mut prev_model: Option<String> = None;
    let mut prev_plan_mode: Option<bool> = None;
    let mut current_plan_mode: Option<bool> = None;
    let mut prev_ctx: usize = 0;
    let mut prev_planner_ts: Option<i64> = None;
    let mut prev_planner_had_tools = false;
    let mut last_step_kind = LastStepKind::None;
    let mut last_step_ts: Option<i64> = None;
    let mut saw_user_input_since_planner = false;
    let mut saw_error_since_planner = false;
    let mut saw_async_wakeup_since_planner = false;
    let mut saw_plan_switch_since_planner = false;
    let mut saw_media_since_planner = false;
    let mut prev_turn_edit_only_path: Option<String> = None;
    let mut miss_streak = 0usize;

    for val in &steps {
        let step_type = val
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_uppercase();
        let ts_ms = extract_timestamp_ms(val);

        // Detect plan mode changes on any step metadata or text.
        if let Some(pm) = detect_plan_mode(val) {
            if current_plan_mode.is_some_and(|prev| prev != pm) {
                saw_plan_switch_since_planner = true;
            }
            current_plan_mode = Some(pm);
        }

        if step_has_media_payload(val) {
            saw_media_since_planner = true;
        }

        if step_type == "USER_INPUT" {
            saw_user_input_since_planner = true;
            last_step_kind = LastStepKind::UserInput;
            last_step_ts = ts_ms.or(last_step_ts);
            continue;
        }

        if step_type == "SYSTEM_MESSAGE" {
            if is_async_wakeup_step(val) {
                saw_async_wakeup_since_planner = true;
            }
            if is_error_step(val) {
                saw_error_since_planner = true;
            }
            if matches!(last_step_kind, LastStepKind::PlannerResponse { .. }) {
                // Async system notification arriving after planner yielded.
                last_step_kind = LastStepKind::SystemMessage;
                last_step_ts = ts_ms.or(last_step_ts);
            } else {
                // Keep UserInput timestamp if SYSTEM_MESSAGE immediately precedes turn 1.
                if !matches!(last_step_kind, LastStepKind::UserInput) {
                    last_step_kind = LastStepKind::SystemMessage;
                    last_step_ts = ts_ms.or(last_step_ts);
                }
            }
            continue;
        }

        if step_type == "GENERIC" || step_type == "TOOL_RESULT" {
            if is_error_step(val) {
                saw_error_since_planner = true;
            }
            if let (Some(prev_ts), Some(cur_ts)) = (last_step_ts, ts_ms) {
                if matches!(
                    last_step_kind,
                    LastStepKind::PlannerResponse { .. } | LastStepKind::ToolResult
                ) {
                    let delta = ((cur_ts - prev_ts).max(0) as f64) / 1000.0;
                    if delta <= 600.0 {
                        agg.tool_exec_sec += delta;
                    }
                }
            }
            last_step_kind = LastStepKind::ToolResult;
            last_step_ts = ts_ms.or(last_step_ts);
            continue;
        }

        let has_usage = extract_turn_usage(val).is_some();
        let is_planner = step_type == "PLANNER_RESPONSE" || (step_type.is_empty() && has_usage);
        if !is_planner {
            continue;
        }

        session_turns += 1;
        agg.llm_turns += 1;

        // Time decomposition for this LLM turn.
        let explicit_wait_sec = extract_explicit_stream_wait_sec(val);
        if let (Some(prev_ts), Some(cur_ts)) = (last_step_ts, ts_ms) {
            let delta = ((cur_ts - prev_ts).max(0) as f64) / 1000.0;
            let count_as_active = match last_step_kind {
                LastStepKind::UserInput | LastStepKind::ToolResult | LastStepKind::SystemMessage => {
                    delta <= 600.0
                }
                LastStepKind::PlannerResponse { had_tools } => {
                    (had_tools || delta < 60.0) && delta <= 600.0
                }
                LastStepKind::None => false,
            };
            if count_as_active {
                let buf_wait = explicit_wait_sec.min(delta);
                let decode_wait = (delta - buf_wait).max(0.0);
                agg.stream_buffer_wait_sec += buf_wait;
                agg.llm_wait_decode_sec += decode_wait;
                if delta >= 60.0 {
                    agg.long_sse_60s_turns += 1;
                }
                if delta >= 120.0 {
                    agg.long_sse_120s_turns += 1;
                }
            }
        } else if explicit_wait_sec > 0.0 {
            agg.stream_buffer_wait_sec += explicit_wait_sec;
        }

        let usage = extract_turn_usage(val).unwrap_or_default();
        let total_ctx = usage.uncached_in + usage.cached_in;
        if usage.present {
            agg.turns_with_usage += 1;
            agg.total_uncached_input += usage.uncached_in as u64;
            agg.total_cached_input += usage.cached_in as u64;
            agg.total_output_tokens += usage.output as u64;
            agg.total_context_tokens += total_ctx as u64;

            session_uncached_in = session_uncached_in.saturating_add(usage.uncached_in as u64);
            session_cached_in = session_cached_in.saturating_add(usage.cached_in as u64);
            session_output_tok = session_output_tok.saturating_add(usage.output as u64);

            let cur_sample = crate::cache_ledger::CacheSample {
                at_ms: ts_ms.unwrap_or(0),
                input_tokens: total_ctx as u64,
                cached_tokens: usage.cached_in as u64,
                output_tokens: usage.output as u64,
            };
            let decomp =
                crate::cache_ledger::decompose_sample(prev_cache_sample.as_ref(), &cur_sample, &[]);
            session_new_content = session_new_content.saturating_add(decomp.new_content);
            session_comp_repay = session_comp_repay.saturating_add(decomp.comp_repay);
            session_ttl_repay = session_ttl_repay.saturating_add(decomp.ttl_repay);
            agg.grand_ledger_missed = agg.grand_ledger_missed.saturating_add(decomp.missed);
            agg.grand_ledger_new_content =
                agg.grand_ledger_new_content.saturating_add(decomp.new_content);
            agg.grand_ledger_comp_repay =
                agg.grand_ledger_comp_repay.saturating_add(decomp.comp_repay);
            agg.grand_ledger_ttl_repay =
                agg.grand_ledger_ttl_repay.saturating_add(decomp.ttl_repay);
            prev_cache_sample = Some(cur_sample);

            if session_turns == 1 && total_ctx > 0 {
                agg.turn1_tokens.push(total_ctx);
            }
            if total_ctx >= 150_000 {
                agg.turns_ge_150k += 1;
            }
        }

        let model = val
            .get("model")
            .or_else(|| val.pointer("/message/model"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty());

        // Tool-call inspection & logical-op packing.
        let tool_calls = val
            .get("tool_calls")
            .and_then(Value::as_array)
            .map(Vec::as_slice)
            .unwrap_or(&[]);

        let mut turn_has_media_tool = false;
        let mut turn_edit_paths: HashSet<String> = HashSet::new();
        let mut turn_single_edit_path: Option<String> = None;
        let mut turn_non_edit_non_ui_tools = 0usize;
        let mut turn_ui_tools = 0usize;

        for tc in tool_calls {
            agg.tool_calls += 1;
            let raw_name = tc
                .get("name")
                .or_else(|| tc.get("tool_name"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let norm_name = raw_name.trim().to_ascii_lowercase();
            let args = extract_tool_args(tc);

            let ops = count_logical_ops(&norm_name, args);
            agg.logical_ops += ops;

            if is_media_tool(&norm_name, args) {
                turn_has_media_tool = true;
            }
            if norm_name == "enter_plan_mode" || norm_name == "exit_plan_mode" {
                saw_plan_switch_since_planner = true;
            }

            if matches!(norm_name.as_str(), "update_steps" | "update_focus") {
                turn_ui_tools += 1;
            } else if norm_name == "edit_file" || norm_name == "replace_file_content" {
                agg.total_edit_calls += 1;
                if let Some(edit_path) = extract_edit_path(args) {
                    if !turn_edit_paths.insert(edit_path.clone()) {
                        agg.redundant_edit_calls += 1;
                    } else if turn_edit_paths.len() == 1 && tool_calls.len() == 1 {
                        turn_single_edit_path = Some(edit_path);
                    }
                }
            } else {
                turn_non_edit_non_ui_tools += 1;
                if is_readonly_search_shell(&norm_name, args) {
                    agg.readonly_search_shell_calls += 1;
                }
            }
        }

        if let (Some(prev_p), Some(cur_p)) = (&prev_turn_edit_only_path, &turn_single_edit_path) {
            if prev_p == cur_p && !saw_error_since_planner && !saw_user_input_since_planner {
                agg.redundant_edit_calls += 1;
            }
        }
        prev_turn_edit_only_path = if turn_non_edit_non_ui_tools == 0 && turn_edit_paths.len() == 1
        {
            turn_single_edit_path
        } else {
            None
        };

        if !tool_calls.is_empty() && turn_ui_tools == tool_calls.len() {
            agg.solo_ui_turns += 1;
        }

        if total_ctx >= 180_000 && (saw_media_since_planner || turn_has_media_tool) {
            agg.multimodal_180k_turns += 1;
        }

        // KV-cache hit/miss & prefix alignment analysis for turns >= 2.
        if session_turns >= 2 && prev_ctx > 0 && total_ctx > 0 && usage.present {
            let is_compaction = (total_ctx as f64) < (prev_ctx as f64) * 0.78;
            let expected_prefix = prev_ctx.min(total_ctx);
            if !is_compaction {
                agg.warm_prefix_expected_sum += expected_prefix as u64;
                agg.warm_prefix_cached_sum += usage.cached_in.min(expected_prefix) as u64;
            }

            let is_miss =
                usage.cached_in == 0 || (usage.cached_in as f64) < (expected_prefix as f64) * 0.5;
            if is_miss {
                agg.cache_misses.total_misses += 1;
                miss_streak += 1;
                agg.cache_misses.max_collapse_streak =
                    agg.cache_misses.max_collapse_streak.max(miss_streak);
                if miss_streak == 3 {
                    agg.cache_misses.sustained_collapse_runs += 1;
                }

                let model_switched = match (&prev_model, &model) {
                    (Some(a), Some(b)) => a != b,
                    _ => false,
                };
                let plan_switched = saw_plan_switch_since_planner
                    || match (prev_plan_mode, current_plan_mode) {
                        (Some(a), Some(b)) => a != b,
                        _ => false,
                    };
                let gap_sec = match (prev_planner_ts, ts_ms) {
                    (Some(p), Some(c)) => ((c - p).max(0) as f64) / 1000.0,
                    _ => 0.0,
                };

                if model_switched {
                    agg.cache_misses.model_switch += 1;
                } else if plan_switched {
                    agg.cache_misses.plan_mode_switch += 1;
                } else if saw_error_since_planner || is_error_step(val) {
                    agg.cache_misses.error_retry += 1;
                } else if saw_async_wakeup_since_planner {
                    agg.cache_misses.async_wakeup += 1;
                } else if gap_sec >= 60.0 {
                    if saw_user_input_since_planner || !prev_planner_had_tools {
                        agg.cache_misses.idle_gap_60s += 1;
                    } else {
                        agg.cache_misses.active_slow_gap_60s += 1;
                    }
                } else {
                    agg.cache_misses.fast_other += 1;
                }
            } else {
                miss_streak = 0;
            }
        } else if usage.cached_in > 0 {
            miss_streak = 0;
        }

        if usage.present {
            prev_ctx = total_ctx;
        }
        if model.is_some() {
            prev_model = model;
        }
        prev_plan_mode = current_plan_mode;
        prev_planner_ts = ts_ms.or(prev_planner_ts);
        prev_planner_had_tools = !tool_calls.is_empty();
        last_step_kind = LastStepKind::PlannerResponse {
            had_tools: !tool_calls.is_empty(),
        };
        last_step_ts = ts_ms.or(last_step_ts);

        saw_user_input_since_planner = false;
        saw_error_since_planner = false;
        saw_async_wakeup_since_planner = false;
        saw_plan_switch_since_planner = false;
        saw_media_since_planner = false;
    }

    if session_turns > 0 {
        agg.sessions += 1;
        let session_ctx = session_uncached_in.saturating_add(session_cached_in);
        let usage_breakdown = crate::trace::TokenUsageBreakdown {
            input_tokens: session_uncached_in,
            cache_read_input_tokens: session_cached_in,
            cache_creation_5m_input_tokens: 0,
            cache_creation_1h_input_tokens: 0,
            output_tokens: session_output_tok,
            requests: session_turns,
            model: prev_model.clone(),
        };
        let (weights, _) = crate::pricing::resolve_effective_weights(prev_model.as_deref());
        let session_eff = crate::pricing::effective_tokens(&usage_breakdown, &weights);
        let session_usd = estimate_usage_usd(&usage_breakdown, prev_model.as_deref());
        agg.effective_tokens += session_eff;
        let hit_rate = if session_ctx > 0 {
            round2((session_cached_in as f64 / session_ctx as f64) * 100.0)
        } else {
            0.0
        };
        agg.session_rows.push(SessionBenchmarkRow {
            session_id: extract_session_id_from_path(path),
            host: "antigravity".to_string(),
            turns: session_turns,
            context_input_tokens: session_ctx,
            cached_tokens: session_cached_in,
            output_tokens: session_output_tok,
            cache_hit_rate: hit_rate,
            effective_tokens: round2(session_eff),
            estimated_usd: round4(session_usd),
            new_content_tokens: session_new_content,
            comp_repay_tokens: session_comp_repay,
            ttl_repay_tokens: session_ttl_repay,
        });
    }
}

#[derive(Default)]
struct TurnUsage {
    present: bool,
    uncached_in: usize,
    cached_in: usize,
    output: usize,
}

fn extract_turn_usage(val: &Value) -> Option<TurnUsage> {
    let usage_obj = val
        .get("usage")
        .or_else(|| val.pointer("/message/usage"))
        .or_else(|| val.get("token_usage"));

    let (uncached, cached, output, found) = if let Some(u) = usage_obj {
        let cached = read_u64(
            u,
            &[
                "cache_read_input_tokens",
                "cache_read_tokens",
                "cached_tokens",
            ],
        )
        .or_else(|| {
            u.pointer("/prompt_tokens_details/cached_tokens")
                .and_then(Value::as_u64)
        })
        .unwrap_or(0);
        let cache_create =
            read_u64(u, &["cache_creation_input_tokens", "cache_creation_tokens"]).unwrap_or(0);
        let out = read_u64(u, &["output_tokens", "completion_tokens"]).unwrap_or(0);

        if let Some(inp) = u.get("input_tokens").and_then(Value::as_u64) {
            (inp + cache_create, cached, out, true)
        } else if let Some(prompt_tok) = u.get("prompt_tokens").and_then(Value::as_u64) {
            (prompt_tok.saturating_sub(cached), cached, out, true)
        } else {
            (0, cached, out, cached > 0 || out > 0)
        }
    } else {
        let inp = val.get("input_tokens").and_then(Value::as_u64);
        let cached = read_u64(
            val,
            &[
                "cache_read_tokens",
                "cache_read_input_tokens",
                "cached_tokens",
            ],
        );
        let cache_create = read_u64(
            val,
            &["cache_creation_tokens", "cache_creation_input_tokens"],
        )
        .unwrap_or(0);
        let out = read_u64(val, &["output_tokens", "completion_tokens"]);
        if inp.is_some() || cached.is_some() || out.is_some() {
            (
                inp.unwrap_or(0) + cache_create,
                cached.unwrap_or(0),
                out.unwrap_or(0),
                true,
            )
        } else {
            (0, 0, 0, false)
        }
    };

    if !found {
        return None;
    }

    Some(TurnUsage {
        present: true,
        uncached_in: uncached as usize,
        cached_in: cached as usize,
        output: output as usize,
    })
}

fn read_u64(obj: &Value, keys: &[&str]) -> Option<u64> {
    for k in keys {
        if let Some(v) = obj.get(*k).and_then(Value::as_u64) {
            return Some(v);
        }
    }
    None
}

fn extract_explicit_stream_wait_sec(val: &Value) -> f64 {
    for key in ["stream_buffer_wait_ms", "ttft_ms", "first_token_latency_ms"] {
        if let Some(ms) = val.get(key).and_then(Value::as_f64) {
            if ms > 0.0 {
                return ms / 1000.0;
            }
        }
    }
    if let Some(s) = val.get("stream_buffer_wait_sec").and_then(Value::as_f64) {
        if s > 0.0 {
            return s;
        }
    }
    0.0
}

fn extract_tool_args(tc: &Value) -> &Value {
    tc.get("args")
        .or_else(|| tc.get("arguments"))
        .or_else(|| tc.get("parameters"))
        .or_else(|| tc.get("input"))
        .unwrap_or(&Value::Null)
}

fn count_logical_ops(norm_name: &str, args: &Value) -> usize {
    match norm_name {
        "edit_file" => {
            if let Some(arr) = args
                .get("Edits")
                .or_else(|| args.get("edits"))
                .and_then(parse_array_or_json_string)
            {
                return arr.len().max(1);
            }
            1
        }
        "kite_batch_search" | "batch_search" => args
            .get("queries")
            .and_then(parse_array_or_json_string)
            .map(|a| a.len().max(1))
            .unwrap_or(1),
        "kite_outline" | "outline" => args
            .get("paths")
            .and_then(parse_array_or_json_string)
            .map(|a| a.len().max(1))
            .unwrap_or(1),
        "kite_read_slices" | "read_slices" => {
            let outlines = args
                .get("outlines")
                .and_then(parse_array_or_json_string)
                .map(|a| a.len())
                .unwrap_or(0);
            let slices = args
                .get("slices")
                .and_then(parse_array_or_json_string)
                .map(|a| a.len())
                .unwrap_or(0);
            let ranges = args
                .get("line_ranges")
                .and_then(parse_array_or_json_string)
                .map(|a| a.len())
                .unwrap_or(0);
            (outlines + slices + ranges).max(1)
        }
        "kite_run_checks" | "run_checks" => args
            .get("commands")
            .and_then(parse_array_or_json_string)
            .map(|a| a.len().max(1))
            .unwrap_or(1),
        _ => 1,
    }
}

fn parse_array_or_json_string(val: &Value) -> Option<Vec<Value>> {
    if let Some(arr) = val.as_array() {
        return Some(arr.clone());
    }
    if let Some(s) = val.as_str() {
        if let Ok(Value::Array(arr)) = serde_json::from_str::<Value>(s) {
            return Some(arr);
        }
    }
    None
}

fn extract_edit_path(args: &Value) -> Option<String> {
    let raw = args
        .get("Path")
        .or_else(|| args.get("path"))
        .or_else(|| args.get("file_path"))
        .or_else(|| args.get("TargetFile"))
        .and_then(Value::as_str)?;
    let cleaned = unquote_json_string(raw)
        .replace('\\', "/")
        .to_ascii_lowercase();
    (!cleaned.is_empty()).then_some(cleaned)
}

fn is_readonly_search_shell(norm_name: &str, args: &Value) -> bool {
    if !matches!(
        norm_name,
        "run_command" | "bash" | "shell" | "powershell" | "run_shell_command"
    ) {
        return false;
    }
    let Some(raw_cmd) = args
        .get("CommandLine")
        .or_else(|| args.get("command"))
        .or_else(|| args.get("cmd"))
        .and_then(Value::as_str)
    else {
        return false;
    };
    let cmd = unquote_json_string(raw_cmd);
    let trimmed = cmd.trim();
    if trimmed.is_empty()
        || trimmed.contains("kite ctx exec")
        || trimmed.contains('>')
        || trimmed.contains("sed -i")
    {
        return false;
    }

    let first_seg = trimmed
        .split("&&")
        .next()
        .unwrap_or(trimmed)
        .split(';')
        .next()
        .unwrap_or(trimmed)
        .trim();
    let lower = first_seg.to_ascii_lowercase();
    let first_word = lower.split_whitespace().next().unwrap_or("");
    let bin = Path::new(first_word)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(first_word);

    if matches!(
        bin,
        "rg" | "grep" | "egrep" | "fgrep" | "find" | "fd" | "ag" | "ack" | "select-string"
            | "get-childitem" | "gci" | "dir" | "ls" | "tree" | "get-content"
    ) {
        return true;
    }
    if bin == "git" && lower.contains(" git grep") || lower.starts_with("git grep") {
        return true;
    }
    false
}

fn is_media_tool(norm_name: &str, args: &Value) -> bool {
    if matches!(
        norm_name,
        "view_image" | "capture_screenshot" | "screenshot" | "generate_image"
    ) {
        return true;
    }
    if norm_name == "kite_browser" {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        return action.contains("screenshot") || action.contains("snapshot_image");
    }
    false
}

fn step_has_media_payload(val: &Value) -> bool {
    let serialized = val.to_string().to_ascii_lowercase();
    serialized.contains("inline_data")
        || serialized.contains("image_url")
        || serialized.contains("data:image/")
        || serialized.contains("image/png")
        || serialized.contains("image/jpeg")
        || serialized.contains("image/webp")
        || serialized.contains("\"type\":\"image\"")
        || serialized.contains("\"images\":[")
}

fn detect_plan_mode(val: &Value) -> Option<bool> {
    if let Some(pm) = val.get("plan_mode").and_then(Value::as_bool) {
        return Some(pm);
    }
    if let Some(mode) = val
        .get("mode")
        .or_else(|| val.get("planner_mode"))
        .and_then(Value::as_str)
    {
        let m = mode.trim().to_ascii_lowercase();
        if m == "plan" || m == "planning" {
            return Some(true);
        }
        if m == "exec" || m == "build" || m == "default" || m == "fast" || m == "code" {
            return Some(false);
        }
    }
    if let Some(content) = val.get("content").and_then(Value::as_str) {
        let lower = content.to_ascii_lowercase();
        if lower.contains("entered plan mode") || lower.contains("planning mode enabled") {
            return Some(true);
        }
        if lower.contains("exited plan mode") || lower.contains("plan mode disabled") {
            return Some(false);
        }
    }
    None
}

fn is_error_step(val: &Value) -> bool {
    if val.get("error").is_some_and(|v| !v.is_null()) {
        return true;
    }
    if let Some(status) = val.get("status").and_then(Value::as_str) {
        let s = status.trim().to_ascii_uppercase();
        if s == "ERROR" || s == "FAILED" {
            return true;
        }
    }
    if let Some(content) = val.get("content").and_then(Value::as_str) {
        let lower = content.to_ascii_lowercase();
        if lower.contains("rate limit")
            || lower.contains("http 429")
            || lower.contains("429")
            || lower.contains("http 500")
            || lower.contains("http 502")
            || lower.contains("http 503")
            || lower.contains("retrying")
            || lower.starts_with("error:")
            || lower.contains("\nerror:")
        {
            return true;
        }
        if let Some(pos) = lower.find("command exited with code ") {
            let after = &lower[pos + "command exited with code ".len()..];
            if let Some(code_str) = after.split(|c: char| !c.is_ascii_digit()).next() {
                if let Ok(code) = code_str.parse::<i32>() {
                    if code != 0 {
                        return true;
                    }
                }
            }
        }
    }
    false
}

fn is_async_wakeup_step(val: &Value) -> bool {
    let source = val
        .get("source")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_uppercase();
    let content = val.get("content").and_then(Value::as_str).unwrap_or("");
    let lower = content.to_ascii_lowercase();
    (source == "SYSTEM_SDK" || source == "BACKGROUND_TASK" || source == "SUBAGENT")
        && (lower.contains("[message]")
            || lower.contains("task id")
            || lower.contains("background task")
            || lower.contains("subagent")
            || lower.contains("timer")
            || lower.contains("cron"))
}

fn unquote_json_string(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        if let Ok(s) = serde_json::from_str::<String>(trimmed) {
            return s;
        }
        return trimmed[1..trimmed.len() - 1].to_string();
    }
    trimmed.to_string()
}

fn finalize_summary(mut agg: AggregateStats) -> BenchmarkSummary {
    let active_time_sec =
        round2(agg.llm_wait_decode_sec + agg.stream_buffer_wait_sec + agg.tool_exec_sec);
    let turns_per_10_logical_ops = if agg.logical_ops > 0 {
        round2((agg.llm_turns as f64 / agg.logical_ops as f64) * 10.0)
    } else {
        0.0
    };
    let avg_batch_packing = if agg.llm_turns > 0 {
        round2(agg.logical_ops as f64 / agg.llm_turns as f64)
    } else {
        0.0
    };
    let effective_tps = if active_time_sec > 0.0 {
        round2(agg.total_output_tokens as f64 / active_time_sec)
    } else {
        0.0
    };
    let avg_context_tokens = if agg.turns_with_usage > 0 {
        (agg.total_context_tokens / agg.turns_with_usage as u64) as usize
    } else {
        0
    };

    agg.turn1_tokens.sort_unstable();
    let turn1_median_tokens = if agg.turn1_tokens.is_empty() {
        0
    } else {
        let n = agg.turn1_tokens.len();
        if n % 2 == 1 {
            agg.turn1_tokens[n / 2]
        } else {
            (agg.turn1_tokens[n / 2 - 1] + agg.turn1_tokens[n / 2]) / 2
        }
    };

    let turns_ge_150k_pct = if agg.turns_with_usage > 0 {
        round2((agg.turns_ge_150k as f64 / agg.turns_with_usage as f64) * 100.0)
    } else {
        0.0
    };

    let avg_cache_hit_rate = if agg.total_context_tokens > 0 {
        round2((agg.total_cached_input as f64 / agg.total_context_tokens as f64) * 100.0)
    } else {
        0.0
    };

    let prefix_alignment_pct = if agg.warm_prefix_expected_sum > 0 {
        round2(
            ((agg.warm_prefix_cached_sum as f64 / agg.warm_prefix_expected_sum as f64) * 100.0)
                .clamp(0.0, 100.0),
        )
    } else {
        0.0
    };

    let top_cache_miss_cause = pick_top_miss_cause(&agg.cache_misses);

    let redundant_edit_ratio = if agg.total_edit_calls > 0 {
        round4(agg.redundant_edit_calls as f64 / agg.total_edit_calls as f64)
    } else {
        0.0
    };
    let readonly_search_shell_ratio = if agg.tool_calls > 0 {
        round4(agg.readonly_search_shell_calls as f64 / agg.tool_calls as f64)
    } else {
        0.0
    };

    let weighted_billable_quota_per_op = if agg.logical_ops > 0 {
        if agg.use_effective_quota {
            round2(agg.effective_tokens / agg.logical_ops as f64)
        } else {
            let weighted = (agg.total_uncached_input as f64)
                + 0.1 * (agg.total_cached_input as f64)
                + 5.0 * (agg.total_output_tokens as f64);
            round2(weighted / agg.logical_ops as f64)
        }
    } else {
        0.0
    };

    let grand_ledger_residual = (agg.grand_ledger_missed as i64)
        - ((agg.grand_ledger_new_content + agg.grand_ledger_comp_repay + agg.grand_ledger_ttl_repay)
            as i64);
    let per_session = compute_per_session_distribution(&agg.session_rows);
    let mut session_rows = agg.session_rows;
    session_rows.truncate(50);

    BenchmarkSummary {
        sessions: agg.sessions,
        llm_turns: agg.llm_turns,
        tool_calls: agg.tool_calls,
        logical_ops: agg.logical_ops,
        turns_per_10_logical_ops,
        avg_batch_packing,
        active_time_sec,
        llm_wait_decode_sec: round2(agg.llm_wait_decode_sec),
        stream_buffer_wait_sec: round2(agg.stream_buffer_wait_sec),
        tool_exec_sec: round2(agg.tool_exec_sec),
        effective_tps,
        avg_context_tokens,
        turn1_median_tokens,
        turns_ge_150k_pct,
        multimodal_180k_turns: agg.multimodal_180k_turns,
        avg_cache_hit_rate,
        prefix_alignment_pct,
        cache_misses: agg.cache_misses,
        top_cache_miss_cause,
        long_sse_60s_turns: agg.long_sse_60s_turns,
        long_sse_120s_turns: agg.long_sse_120s_turns,
        redundant_edit_ratio,
        readonly_search_shell_ratio,
        solo_ui_turns: agg.solo_ui_turns,
        weighted_billable_quota_per_op,
        effective_tokens: round2(agg.effective_tokens),
        fallback_priced_sessions: agg.fallback_priced_sessions,
        host_breakdown: agg.host_breakdown,
        grand_ledger_new_content: agg.grand_ledger_new_content,
        grand_ledger_comp_repay: agg.grand_ledger_comp_repay,
        grand_ledger_ttl_repay: agg.grand_ledger_ttl_repay,
        grand_ledger_residual,
        per_session,
        session_rows,
    }
}

fn estimate_usage_usd(usage: &crate::trace::TokenUsageBreakdown, model: Option<&str>) -> f64 {
    let profiles = crate::pricing::default_pricing_profiles();
    let row = crate::pricing::resolve_pricing_from_rows(&profiles, model.unwrap_or("default"));
    let w5m = if row.cache_write_5m_usd_per_1m > 0.0 {
        row.cache_write_5m_usd_per_1m
    } else {
        row.input_usd_per_1m
    };
    let w1h = if row.cache_write_1h_usd_per_1m > 0.0 {
        row.cache_write_1h_usd_per_1m
    } else {
        w5m
    };
    ((usage.input_tokens as f64) * row.input_usd_per_1m
        + (usage.cache_read_input_tokens as f64) * row.cached_input_usd_per_1m
        + (usage.cache_creation_5m_input_tokens as f64) * w5m
        + (usage.cache_creation_1h_input_tokens as f64) * w1h
        + (usage.output_tokens as f64) * row.output_usd_per_1m)
        / 1_000_000.0
}

fn extract_session_id_from_path(path: &Path) -> String {
    if let Some(logs_dir) = path.parent() {
        if logs_dir
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n == "logs")
        {
            if let Some(sys_gen) = logs_dir.parent() {
                if let Some(sess_dir) = sys_gen.parent() {
                    if let Some(name) = sess_dir.file_name().and_then(|n| n.to_str()) {
                        return name.to_string();
                    }
                }
            }
        }
    }
    path.file_stem()
        .and_then(|n| n.to_str())
        .unwrap_or("unknown")
        .to_string()
}

fn compute_per_session_distribution(rows: &[SessionBenchmarkRow]) -> PerSessionDistribution {
    if rows.is_empty() {
        return PerSessionDistribution::default();
    }
    let mut effs: Vec<f64> = rows.iter().map(|r| r.effective_tokens).collect();
    effs.sort_by(|a, b| a.total_cmp(b));
    let mut usds: Vec<f64> = rows.iter().map(|r| r.estimated_usd).collect();
    usds.sort_by(|a, b| a.total_cmp(b));

    let total_effective_tokens: f64 = effs.iter().sum();
    let total_usd: f64 = usds.iter().sum();
    let n = effs.len();
    let p90_idx = ((n as f64 * 0.9).ceil() as usize)
        .saturating_sub(1)
        .min(n - 1);

    PerSessionDistribution {
        median_effective_tokens: round2(median_f64(&effs)),
        p90_effective_tokens: round2(effs[p90_idx]),
        min_effective_tokens: round2(effs[0]),
        max_effective_tokens: round2(effs[n - 1]),
        total_effective_tokens: round2(total_effective_tokens),
        median_usd: round4(median_f64(&usds)),
        total_usd: round4(total_usd),
    }
}

fn median_f64(sorted: &[f64]) -> f64 {
    let n = sorted.len();
    if n == 0 {
        0.0
    } else if n % 2 == 1 {
        sorted[n / 2]
    } else {
        (sorted[n / 2 - 1] + sorted[n / 2]) / 2.0
    }
}

fn pick_top_miss_cause(m: &CacheMissBreakdown) -> String {
    if m.total_misses == 0 {
        return "none".to_string();
    }
    let buckets = [
        ("model_switch", m.model_switch),
        ("plan_mode_switch", m.plan_mode_switch),
        ("error_retry", m.error_retry),
        ("idle_gap_60s", m.idle_gap_60s),
        ("active_slow_gap_60s", m.active_slow_gap_60s),
        ("async_wakeup", m.async_wakeup),
        ("fast_other", m.fast_other),
    ];
    let mut best_name = "none";
    let mut best_count = 0usize;
    for (name, count) in buckets {
        if count > best_count {
            best_count = count;
            best_name = name;
        }
    }
    best_name.to_string()
}

fn pct_delta(before: f64, after: f64) -> f64 {
    if before.abs() < f64::EPSILON {
        if after.abs() < f64::EPSILON {
            0.0
        } else {
            100.0
        }
    } else {
        round2(((after - before) / before) * 100.0)
    }
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

fn round4(v: f64) -> f64 {
    (v * 10_000.0).round() / 10_000.0
}

fn extract_timestamp_ms(val: &Value) -> Option<i64> {
    let raw = val
        .get("created_at")
        .or_else(|| val.get("timestamp"))
        .or_else(|| val.get("ts"))?;
    if let Some(n) = raw.as_i64() {
        return Some(if n.abs() < 100_000_000_000 {
            n * 1000
        } else {
            n
        });
    }
    if let Some(s) = raw.as_str() {
        return parse_iso8601_to_unix_ms(s);
    }
    None
}

/// Pure-Rust ISO-8601 parser (`YYYY-MM-DD`, `YYYY-MM-DDTHH:MM:SS[.fff][Z|+HH:MM|-HH:MM]`).
pub(crate) fn parse_iso8601_to_unix_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 10 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year: i64 = s[0..4].parse().ok()?;
    let month: i64 = s[5..7].parse().ok()?;
    let day: i64 = s[8..10].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let days = days_from_civil(year, month, day);
    if s.len() == 10 {
        return Some(days * 86_400_000);
    }
    if bytes[10] != b'T' && bytes[10] != b't' && bytes[10] != b' ' {
        return None;
    }
    let rest = &s[11..];
    if rest.len() < 8 {
        return None;
    }
    let rb = rest.as_bytes();
    if rb[2] != b':' || rb[5] != b':' {
        return None;
    }
    let hour: i64 = rest[0..2].parse().ok()?;
    let min: i64 = rest[3..5].parse().ok()?;
    let sec: i64 = rest[6..8].parse().ok()?;

    let mut idx = 8usize;
    let mut millis: i64 = 0;
    if idx < rb.len() && rb[idx] == b'.' {
        idx += 1;
        let frac_start = idx;
        while idx < rb.len() && rb[idx].is_ascii_digit() {
            idx += 1;
        }
        let frac = &rest[frac_start..idx];
        if !frac.is_empty() {
            let padded = format!("{frac:0<3}");
            millis = padded[..3].parse().unwrap_or(0);
        }
    }

    let mut offset_sec: i64 = 0;
    if idx < rb.len() {
        let tz = &rest[idx..];
        if tz == "Z" || tz == "z" {
            offset_sec = 0;
        } else if tz.len() >= 5 && (tz.starts_with('+') || tz.starts_with('-')) {
            let sign = if tz.starts_with('-') { -1 } else { 1 };
            let clean: String = tz[1..].chars().filter(|c| c.is_ascii_digit()).collect();
            if clean.len() >= 4 {
                let oh: i64 = clean[0..2].parse().ok()?;
                let om: i64 = clean[2..4].parse().ok()?;
                offset_sec = sign * (oh * 3600 + om * 60);
            }
        }
    }

    let total_sec = days * 86_400 + hour * 3600 + min * 60 + sec - offset_sec;
    Some(total_sec * 1000 + millis)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Helper used by tests and `BTreeMap` diagnostics if callers need sorted breakdown entries.
#[allow(dead_code)]
fn _miss_map(m: &CacheMissBreakdown) -> BTreeMap<&'static str, usize> {
    BTreeMap::from([
        ("model_switch", m.model_switch),
        ("plan_mode_switch", m.plan_mode_switch),
        ("error_retry", m.error_retry),
        ("idle_gap_60s", m.idle_gap_60s),
        ("active_slow_gap_60s", m.active_slow_gap_60s),
        ("async_wakeup", m.async_wakeup),
        ("fast_other", m.fast_other),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread::sleep;
    use std::time::Duration;

    fn write_session(brain_root: &Path, session_id: &str, lines: &[&str]) -> PathBuf {
        let log_dir = brain_root
            .join(session_id)
            .join(".system_generated")
            .join("logs");
        std::fs::create_dir_all(&log_dir).unwrap();
        let path = log_dir.join("transcript.jsonl");
        std::fs::write(&path, lines.join("\n") + "\n").unwrap();
        std::fs::write(log_dir.join("transcript_full.jsonl"), "{}\n").unwrap();
        path
    }

    #[test]
    fn discovers_local_transcripts_newest_first_skipping_full_logs() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let agy_cli_brain = home.join(".gemini").join("antigravity-cli").join("brain");
        let agy_brain = home.join(".gemini").join("antigravity").join("brain");

        let p1 = write_session(&agy_cli_brain, "sess-old", &["{}"]);
        sleep(Duration::from_millis(25));
        let p2 = write_session(&agy_brain, "sess-mid", &["{}"]);
        sleep(Duration::from_millis(25));
        let p3 = write_session(&agy_cli_brain, "sess-new", &["{}"]);

        let all = discover_local_transcript_files(home, None);
        assert_eq!(all.len(), 3);
        assert_eq!(all[0], p3);
        assert_eq!(all[1], p2);
        assert_eq!(all[2], p1);
        assert!(all.iter().all(|p| p.file_name().unwrap() == "transcript.jsonl"));

        let top2 = discover_local_transcript_files(home, Some(2));
        assert_eq!(top2, vec![p3, p2]);
    }

    #[test]
    fn analyzes_logical_ops_packing_cache_metrics_and_weighted_quota() {
        let tmp = tempfile::tempdir().unwrap();
        let brain = tmp.path().join(".gemini").join("antigravity-cli").join("brain");

        let lines = [
            "NOT VALID JSON LINE",
            r#"{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","created_at":"2026-12-03T10:00:00Z","content":"Refactor and test"}"#,
            r#"{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:05Z","model":"model-a","input_tokens":40000,"cache_read_tokens":0,"output_tokens":1000,"tool_calls":[{"name":"kite_batch_search","args":{"queries":["a","b","c"]}},{"name":"kite_outline","args":{"paths":["x.rs","y.rs"]}}]}"#,
            r#"{"step_index":2,"source":"MODEL","type":"GENERIC","created_at":"2026-12-03T10:00:10Z","content":"ok"}"#,
            r#"{"step_index":3,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:15Z","model":"model-a","input_tokens":5000,"cache_read_tokens":40000,"output_tokens":500,"tool_calls":[{"name":"edit_file","args":{"Path":"x.rs","Edits":[{"Target":"a","Replacement":"b"},{"Target":"c","Replacement":"d"},{"Target":"e","Replacement":"f"}]}},{"name":"kite_run_checks","args":{"commands":["cargo test","npm test"]}}]}"#,
            r#"{"step_index":4,"source":"MODEL","type":"GENERIC","created_at":"2026-12-03T10:00:20Z","content":"ok"}"#,
            r#"{"step_index":5,"source":"MODEL","type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:22Z","model":"model-a","input_tokens":1000,"cache_read_tokens":45000,"output_tokens":100,"tool_calls":[{"name":"update_steps","args":{"steps":[]}}]}"#,
        ];
        let p = write_session(&brain, "s1", &lines);

        let summary = analyze_transcript_files(&[p], &BenchmarkOptions::default());
        assert_eq!(summary.sessions, 1);
        assert_eq!(summary.llm_turns, 3);
        assert_eq!(summary.tool_calls, 5);
        assert_eq!(summary.logical_ops, 11);
        assert!((summary.turns_per_10_logical_ops - (30.0 / 11.0)).abs() < 0.02);
        assert!((summary.avg_batch_packing - (11.0 / 3.0)).abs() < 0.02);
        assert_eq!(summary.solo_ui_turns, 1);
        assert_eq!(summary.turn1_median_tokens, 40_000);
        assert!((summary.avg_context_tokens as isize - 43_666).abs() <= 1);
        assert!((summary.avg_cache_hit_rate - 64.89).abs() < 0.2);
        assert!((summary.prefix_alignment_pct - 100.0).abs() < 0.1);
        assert_eq!(summary.cache_misses.total_misses, 0);
        assert_eq!(summary.top_cache_miss_cause, "none");
        assert!((summary.weighted_billable_quota_per_op - 5681.82).abs() < 1.0);
        assert!(summary.active_time_sec > 0.0);
        assert!(summary.effective_tps > 0.0);
    }

    #[test]
    fn attributes_all_seven_cache_miss_buckets_and_sustained_collapse() {
        let tmp = tempfile::tempdir().unwrap();
        let brain = tmp.path().join(".gemini").join("antigravity-cli").join("brain");

        let lines = [
            r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T10:00:00Z","content":"Go"}"#,
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:02Z","model":"m1","mode":"exec","input_tokens":20000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[{"name":"run_command","args":{"CommandLine":"rg foo src"}}]}"#,
            r#"{"step_index":2,"type":"GENERIC","created_at":"2026-12-03T10:00:04Z","content":"match"}"#,
            // Miss 1: model_switch (m1 -> m2)
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:06Z","model":"m2","mode":"exec","input_tokens":22000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[{"name":"edit_file","args":{"Path":"a.rs","Target":"1","Replacement":"2"}},{"name":"edit_file","args":{"Path":"a.rs","Target":"3","Replacement":"4"}}]}"#,
            r#"{"step_index":4,"type":"GENERIC","created_at":"2026-12-03T10:00:08Z","content":"edited"}"#,
            // Miss 2: plan_mode_switch (exec -> plan)
            r#"{"step_index":5,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:10Z","model":"m2","mode":"plan","input_tokens":24000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[]}"#,
            // Miss 3: error_retry (completes 3-miss sustained collapse run #1)
            r#"{"step_index":6,"type":"GENERIC","created_at":"2026-12-03T10:00:11Z","content":"Error: rate limit 429"}"#,
            r#"{"step_index":7,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:12Z","model":"m2","mode":"plan","input_tokens":25000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[]}"#,
            // Hit breaks streak
            r#"{"step_index":8,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:14Z","model":"m2","mode":"plan","input_tokens":1000,"cache_read_tokens":25000,"output_tokens":100,"tool_calls":[]}"#,
            // Miss 4: idle_gap_60s
            r#"{"step_index":9,"type":"USER_INPUT","created_at":"2026-12-03T10:01:44Z","content":"Continue"}"#,
            r#"{"step_index":10,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:01:46Z","model":"m2","mode":"plan","input_tokens":27000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[{"name":"run_command","args":{"CommandLine":"cargo test"}}]}"#,
            // Miss 5: active_slow_gap_60s
            r#"{"step_index":11,"type":"GENERIC","created_at":"2026-12-03T10:03:01Z","content":"test ok"}"#,
            r#"{"step_index":12,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:03:03Z","model":"m2","mode":"plan","input_tokens":28000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[]}"#,
            // Miss 6: async_wakeup (completes 3-miss sustained collapse run #2)
            r#"{"step_index":13,"source":"SYSTEM_SDK","type":"SYSTEM_MESSAGE","created_at":"2026-12-03T10:03:10Z","content":"[Message] Task id sub-1 finished"}"#,
            r#"{"step_index":14,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:03:12Z","model":"m2","mode":"plan","input_tokens":29000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[]}"#,
            // Miss 7: fast_other (streak 4)
            r#"{"step_index":15,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:03:15Z","model":"m2","mode":"plan","input_tokens":30000,"cache_read_tokens":0,"output_tokens":200,"tool_calls":[]}"#,
        ];

        let p = write_session(&brain, "s-misses", &lines);
        let summary = analyze_transcript_files(&[p], &BenchmarkOptions::default());

        assert_eq!(summary.cache_misses.total_misses, 7);
        assert_eq!(summary.cache_misses.model_switch, 1);
        assert_eq!(summary.cache_misses.plan_mode_switch, 1);
        assert_eq!(summary.cache_misses.error_retry, 1);
        assert_eq!(summary.cache_misses.idle_gap_60s, 1);
        assert_eq!(summary.cache_misses.active_slow_gap_60s, 1);
        assert_eq!(summary.cache_misses.async_wakeup, 1);
        assert_eq!(summary.cache_misses.fast_other, 1);
        assert_eq!(summary.cache_misses.sustained_collapse_runs, 2);
        assert_eq!(summary.cache_misses.max_collapse_streak, 4);
        assert!((summary.redundant_edit_ratio - 0.5).abs() < 0.01);
        assert!((summary.readonly_search_shell_ratio - 0.25).abs() < 0.01);
    }

    #[test]
    fn tracks_multimodal_180k_compaction_since_filter_and_ab_comparison() {
        let tmp = tempfile::tempdir().unwrap();
        let brain = tmp.path().join(".gemini").join("antigravity-cli").join("brain");

        let before_lines = [
            r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T10:00:00Z","content":"Check UI"}"#,
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:01:05Z","model":"m1","input_tokens":190000,"cache_read_tokens":0,"output_tokens":400,"tool_calls":[{"name":"kite_browser","args":{"action":"screenshot"}}]}"#,
            r#"{"step_index":2,"type":"GENERIC","created_at":"2026-12-03T10:01:08Z","content":"{\"inline_data\":{\"mime_type\":\"image/png\",\"data\":\"abc\"}}"}"#,
            r#"{"step_index":3,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:03:15Z","model":"m1","input_tokens":195000,"cache_read_tokens":0,"output_tokens":400,"tool_calls":[]}"#,
            // Compaction drop (< 0.78 * 195k) with warm cache on compacted prefix
            r#"{"step_index":4,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:03:20Z","model":"m1","input_tokens":5000,"cache_read_tokens":55000,"output_tokens":200,"tool_calls":[]}"#,
        ];
        let p_before = write_session(&brain, "before", &before_lines);
        let before = analyze_transcript_files(&[p_before], &BenchmarkOptions::default());

        assert_eq!(before.multimodal_180k_turns, 2);
        assert_eq!(before.long_sse_60s_turns, 2);
        assert_eq!(before.long_sse_120s_turns, 1);
        assert!((before.turns_ge_150k_pct - 66.67).abs() < 0.2);
        assert_eq!(before.cache_misses.active_slow_gap_60s, 1);

        let after_lines = [
            r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T11:00:00Z","content":"Check UI"}"#,
            r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T11:00:03Z","model":"m1","input_tokens":30000,"cache_read_tokens":0,"output_tokens":400,"tool_calls":[{"name":"kite_batch_search","args":{"queries":["a","b","c","d"]}}]}"#,
            r#"{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T11:00:05Z","model":"m1","input_tokens":2000,"cache_read_tokens":30000,"output_tokens":400,"tool_calls":[{"name":"kite_read_slices","args":{"slices":["a.rs:1-10","b.rs:1-10"]}}]}"#,
        ];
        let _p_after = write_session(&brain, "after", &after_lines);

        // Verify since_iso filters out the 10:00 session and keeps only the 11:00 session.
        let after = analyze_local_transcripts(
            tmp.path(),
            &BenchmarkOptions {
                recent: None,
                since_iso: Some("2026-12-03T10:30:00Z".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(after.sessions, 1);
        assert_eq!(after.llm_turns, 2);

        let cmp = compare_benchmarks(&before, &after);
        assert!(cmp.turns_per_10_ops_delta_pct < 0.0);
        assert!(cmp.quota_per_op_delta_pct < 0.0);
        assert!(cmp.cache_hit_delta_pp > 0.0);
        assert!(cmp.effective_tps_delta_pct > 0.0);
        assert_eq!(cmp.multimodal_180k_delta_pct, -100.0);

        let md = format_benchmark_markdown(&after);
        assert!(md.contains("Turns / 10 Logical Ops"));
        let cmp_md = format_comparison_markdown(&cmp);
        assert!(cmp_md.contains("Before"));
        assert!(cmp_md.contains("After"));
    }

    #[test]
    fn analyzes_multi_host_traces_and_effective_tokens() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();

        // 1. Claude session with known model + 5m/1h cache writes
        let claude_dir = home.join(".claude").join("projects").join("proj-a");
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::fs::write(
            claude_dir.join("claude-sess-1.jsonl"),
            concat!(
                r#"{"type":"user","message":{"role":"user","content":"Fix tests"}}"#, "\n",
                r#"{"type":"assistant","message":{"model":"claude-fable-5","usage":{"input_tokens":1000,"cache_read_input_tokens":20000,"cache_creation":{"ephemeral_5m_input_tokens":1000,"ephemeral_1h_input_tokens":500},"output_tokens":200},"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"rg foo src"}}]}}"#, "\n",
                r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok","is_error":false}]}}"#, "\n"
            ),
        )
        .unwrap();

        // 2. Codex session with unknown model -> counts as fallback_priced_sessions
        let codex_dir = home.join(".codex").join("sessions").join("2026").join("12").join("10");
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::write(
            codex_dir.join("rollout-codex-1.jsonl"),
            concat!(
                r#"{"type":"session_meta","payload":{"id":"codex-1","model":"local-unknown-model"}}"#, "\n",
                r#"{"type":"item.completed","item":{"type":"command_execution","command":"cargo test","exit_code":0,"aggregated_output":"ok"}}"#, "\n",
                r#"{"type":"token_count","info":{"total_token_usage":{"input_tokens":500,"cached_input_tokens":1000,"output_tokens":100}}}"#, "\n"
            ),
        )
        .unwrap();

        let summary = analyze_local_transcripts(
            home,
            &BenchmarkOptions {
                host: Some("all".to_string()),
                effective: true,
                ..Default::default()
            },
        );
        assert_eq!(summary.sessions, 2);
        assert_eq!(summary.tool_calls, 2);
        assert_eq!(summary.fallback_priced_sessions, 1);
        assert!(summary.effective_tokens > 0.0);
        assert_eq!(summary.host_breakdown.get("claude"), Some(&1));
        assert_eq!(summary.host_breakdown.get("codex"), Some(&1));
        assert!((summary.weighted_billable_quota_per_op - (summary.effective_tokens / 2.0)).abs() < 0.05);

        let claude_only = analyze_multi_host_transcripts(
            home,
            &BenchmarkOptions {
                host: Some("claude".to_string()),
                effective: true,
                ..Default::default()
            },
        );
        assert_eq!(claude_only.sessions, 1);
        assert_eq!(claude_only.fallback_priced_sessions, 0);
        assert_eq!(claude_only.host_breakdown.get("claude"), Some(&1));
        assert_eq!(claude_only.host_breakdown.get("codex"), None);

        let md = format_benchmark_markdown(&summary);
        assert!(md.contains("Effective Tokens"));
        assert!(md.contains("Fallback-Priced Sessions"));
        assert!(md.contains("Host Breakdown"));
        assert!(md.contains("Grand Ledger"));
    }

    #[test]
    fn grand_ledger_additive_closure_per_session_distribution_and_usd_savings() {
        let tmp = tempfile::tempdir().unwrap();
        let brain = tmp.path().join(".gemini").join("antigravity-cli").join("brain");

        let p_s1 = write_session(
            &brain,
            "s-dist-1",
            &[
                r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T10:00:00Z","content":"A"}"#,
                r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:02Z","model":"default","input_tokens":10000,"cache_read_tokens":0,"output_tokens":500,"tool_calls":[]}"#,
                r#"{"step_index":2,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:00:04Z","model":"default","input_tokens":2000,"cache_read_tokens":10000,"output_tokens":500,"tool_calls":[]}"#,
            ],
        );
        let p_s2 = write_session(
            &brain,
            "s-dist-2",
            &[
                r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T10:05:00Z","content":"B"}"#,
                r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:05:02Z","model":"default","input_tokens":30000,"cache_read_tokens":0,"output_tokens":1000,"tool_calls":[]}"#,
            ],
        );
        let p_s3 = write_session(
            &brain,
            "s-dist-3",
            &[
                r#"{"step_index":0,"type":"USER_INPUT","created_at":"2026-12-03T10:10:00Z","content":"C"}"#,
                r#"{"step_index":1,"type":"PLANNER_RESPONSE","created_at":"2026-12-03T10:10:02Z","model":"default","input_tokens":50000,"cache_read_tokens":0,"output_tokens":2000,"tool_calls":[]}"#,
            ],
        );

        let before = analyze_transcript_files(&[p_s1.clone(), p_s2, p_s3], &BenchmarkOptions::default());
        assert_eq!(before.sessions, 3);
        assert_eq!(before.session_rows.len(), 3);
        assert_eq!(before.grand_ledger_residual, 0);
        assert_eq!(
            before.grand_ledger_new_content + before.grand_ledger_comp_repay + before.grand_ledger_ttl_repay,
            10000 + 2000 + 30000 + 50000
        );
        assert!(before.per_session.min_effective_tokens < before.per_session.median_effective_tokens);
        assert!(before.per_session.median_effective_tokens <= before.per_session.p90_effective_tokens);
        assert!(before.per_session.p90_effective_tokens <= before.per_session.max_effective_tokens);
        assert!(before.per_session.total_usd > 0.0);

        let after = analyze_transcript_files(&[p_s1], &BenchmarkOptions::default());
        let cmp = compare_benchmarks(&before, &after);
        assert!(cmp.effective_tokens_delta_pct < 0.0);
        assert!(cmp.total_usd_saved > 0.0);
        assert!((cmp.total_usd_saved - (before.per_session.total_usd - after.per_session.total_usd)).abs() < 1e-4);

        let cmp_md = format_comparison_markdown(&cmp);
        assert!(cmp_md.contains("Total Estimated USD"));
        assert!(cmp_md.contains("Grand Ledger Residual"));
    }
}
