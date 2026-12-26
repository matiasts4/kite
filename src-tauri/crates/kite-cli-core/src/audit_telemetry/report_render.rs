//! Markdown and JSON rendering for `ForensicAuditReport`.

use crate::audit_telemetry::report_types::ForensicAuditReport;
use std::fmt::Write;

fn fmt_tok(n: u64) -> String {
    if n >= 1_000_000_000 {
        format!("{:.2}B", n as f64 / 1_000_000_000.0)
    } else if n >= 1_000_000 {
        format!("{:.2}M", n as f64 / 1_000_000.0)
    } else if n >= 1_000 {
        format!("{:.1}k", n as f64 / 1_000.0)
    } else {
        n.to_string()
    }
}

fn fmt_tok_f(v: f64) -> String {
    if !v.is_finite() || v <= 0.0 {
        return "0".to_string();
    }
    fmt_tok(v.round() as u64)
}

fn fmt_opt_pct(v: Option<f64>) -> String {
    match v {
        Some(n) => format!("{n:.2}%"),
        None => "N/A".to_string(),
    }
}

fn fmt_opt_ms(v: Option<u64>) -> String {
    match v {
        Some(n) => format!("{n}ms"),
        None => "—".to_string(),
    }
}

fn fmt_utc_short(unix_ms: i64) -> String {
    let secs = unix_ms / 1000;
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02} {hh:02}:{mm:02}Z")
}

pub fn render_report_json(report: &ForensicAuditReport) -> Result<String, String> {
    serde_json::to_string_pretty(report)
        .map_err(|e| format!("failed to serialize audit report JSON: {e}"))
}

pub fn render_report_markdown(r: &ForensicAuditReport) -> String {
    let mut out = String::with_capacity(4096);
    let win_label = match r.window_days {
        Some(d) => format!("last {d}d"),
        None => "all time".to_string(),
    };
    let _ = writeln!(out, "# Kite Forensic Telemetry Report ({win_label})");
    let _ = writeln!(
        out,
        "- **Generated**: {} | **Recorder**: {} | **Provider Filter**: {}",
        fmt_utc_short(r.generated_at_ms),
        if r.sources.recorder_enabled {
            "ON"
        } else {
            "OFF"
        },
        r.provider_filter.as_deref().unwrap_or("all")
    );
    let _ = writeln!(
        out,
        "- **kite.sqlite**: {} ({})",
        r.sources.kite_db_path.as_deref().unwrap_or("none"),
        if r.sources.kite_db_available {
            "read-only OK"
        } else {
            "unavailable"
        }
    );
    if !r.sources.other_kite_dbs.is_empty() {
        let _ = writeln!(
            out,
            "  - *Other local kite.sqlite detected*: {}",
            r.sources.other_kite_dbs.join(", ")
        );
    }
    let _ = writeln!(
        out,
        "- **ctx.db**: {} ({})",
        r.sources.ctx_db_path,
        if r.sources.ctx_db_available {
            "read-only OK"
        } else {
            "unavailable"
        }
    );
    let _ = writeln!(
        out,
        "- **audit-telemetry.db**: {} ({})",
        r.sources.audit_db_path,
        if r.sources.audit_db_available {
            "read-only OK"
        } else {
            "not created yet"
        }
    );

    // 1. Real Consumption
    let c = &r.consumption;
    let _ = writeln!(out, "\n## 1. Real Consumption [MEASURED from kite.sqlite]");
    if c.total_turns == 0 && c.total_raw_quota_delta_pct == 0.0 {
        let _ = writeln!(out, "_No recorded turns or quota deltas in this window._");
    } else {
        let _ = writeln!(
            out,
            "- **Turns**: {} ({} exact / {} estimated) across **{} threads**",
            c.total_turns, c.exact_turns, c.estimated_turns, c.total_threads
        );
        let _ = writeln!(
            out,
            "- **Tokens**: total={} (input={}, cached={}, output={}) | **Effective**: {} | **Cache hit**: {:.1}%",
            fmt_tok(c.total_tokens),
            fmt_tok(c.input_tokens),
            fmt_tok(c.cached_tokens),
            fmt_tok(c.output_tokens),
            fmt_tok_f(c.effective_tokens),
            c.cache_hit_pct
        );
        let _ = writeln!(
            out,
            "- **Observed Subscription Quota Burn**: attributed={:.2}% | raw_polls={:.2}% | autonomous_share={:.1}% | api_cost=${:.2}",
            c.total_attributed_quota_pct,
            c.total_raw_quota_delta_pct,
            c.autonomous_effective_share_pct,
            c.cost_usd
        );

        if !c.providers.is_empty() {
            let _ = writeln!(
                out,
                "\n| Provider | Turns (exact) | Input | Cached | Output | Effective | Cache% | Attr Quota% | Raw Quota% |"
            );
            let _ = writeln!(
                out,
                "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
            );
            for p in &c.providers {
                let _ = writeln!(
                    out,
                    "| {} | {} ({}) | {} | {} | {} | {} | {:.1}% | {:.2}% | {:.2}% |",
                    p.provider,
                    p.turns,
                    p.exact_turns,
                    fmt_tok(p.input_tokens),
                    fmt_tok(p.cached_tokens),
                    fmt_tok(p.output_tokens),
                    fmt_tok_f(p.effective_tokens),
                    p.cache_hit_pct,
                    p.attributed_quota_pct,
                    p.raw_quota_delta_pct
                );
            }
        }

        if !c.origins.is_empty() {
            let _ = writeln!(
                out,
                "\n| Origin | Turns | Threads | Turns/Thread | Effective | Share% | Cache% | Attr Quota% |"
            );
            let _ = writeln!(
                out,
                "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
            );
            for o in &c.origins {
                let _ = writeln!(
                    out,
                    "| {} | {} | {} | {:.2} | {} | {:.1}% | {:.1}% | {:.2}% |",
                    o.origin,
                    o.turns,
                    o.threads,
                    o.avg_turns_per_thread,
                    fmt_tok_f(o.effective_tokens),
                    o.share_of_effective_pct,
                    o.cache_hit_pct,
                    o.attributed_quota_pct
                );
            }
        }
    }

    // 2. Real Calibrated Quota Savings & kite-ctx
    let k = &r.ctx_savings;
    let _ = writeln!(
        out,
        "\n## 2. kite-ctx Savings & Empirical Real Quota Calibration [NO hardcoded 5M]"
    );
    let _ = writeln!(
        out,
        "- **Net Saved**: **{}** (gross={} - ccr_retrieved={} - overhead={}) across **{} ops** (avg {:.1}ms/op)",
        fmt_tok(k.net_tokens_saved),
        fmt_tok(k.gross_tokens_saved),
        fmt_tok(k.ccr_retrieved_tokens),
        fmt_tok(k.mechanism_overhead_tokens),
        k.operations,
        k.avg_overhead_ms
    );
    if let Some(red) = k.input_reduction_pct_vs_actual {
        let _ = writeln!(
            out,
            "- **Input Token Reduction (net_saved / (actual_input + net_saved))**: {:.1}%",
            red
        );
    }
    if let Some(rate) = k.blended_effective_tokens_per_1pct {
        let _ = writeln!(
            out,
            "- **Blended Empirical Quota Saved (conservative 1x input)**: **{}** (rate={} eff tok / 1% quota | counterfactual={} | quota reduction={})",
            fmt_opt_pct(k.blended_total_quota_saved_pct),
            fmt_tok_f(rate),
            fmt_opt_pct(k.blended_counterfactual_quota_pct),
            fmt_opt_pct(k.blended_quota_reduction_pct)
        );
        if k.unscoped_provider_share_pct > 0.0 {
            let _ = writeln!(
                out,
                "  - *Attribution note*: {:.1}% ({}) of kite-ctx net savings had `provider=unknown` (included in blended estimate above).",
                k.unscoped_provider_share_pct,
                fmt_tok(k.unscoped_provider_saved_tokens)
            );
        }
    } else {
        let _ = writeln!(
            out,
            "- **Empirical Quota Saved**: N/A (UNCALIBRATED — no attributed quota_delta_ledger windows in range)"
        );
    }

    if !k.provider_calibrations.is_empty() {
        let _ = writeln!(
            out,
            "\n| Provider | Status | Windows | Eff Tok / 1% Quota | Attr Consumed% | Ctx Net Saved | Real Quota Saved% | Quota Reduction% |"
        );
        let _ = writeln!(
            out,
            "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |"
        );
        for cal in &k.provider_calibrations {
            let rate_s = cal
                .effective_tokens_per_1pct
                .map(fmt_tok_f)
                .unwrap_or_else(|| "N/A".to_string());
            let _ = writeln!(
                out,
                "| {} | {} | {} | {} | {:.2}% | {} | {} | {} |",
                cal.provider,
                cal.status.as_str(),
                cal.delta_windows,
                rate_s,
                cal.attributed_quota_pct,
                fmt_tok(cal.ctx_net_saved_tokens),
                fmt_opt_pct(cal.calibrated_quota_saved_pct),
                fmt_opt_pct(cal.quota_reduction_pct)
            );
        }
    }

    if !k.by_technique.is_empty() {
        let _ = writeln!(
            out,
            "\n### Breakdown by Technique\n| Technique | Ops | Raw | Delivered | Saved | Sav% | Cache% | Avg ms |"
        );
        let _ = writeln!(
            out,
            "| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
        );
        for t in k.by_technique.iter().take(12) {
            let _ = writeln!(
                out,
                "| {} | {} | {} | {} | {} | {:.1}% | {:.1}% | {:.1} |",
                t.technique,
                t.ops,
                fmt_tok(t.raw_tokens),
                fmt_tok(t.compressed_tokens),
                fmt_tok(t.tokens_saved),
                t.savings_pct,
                t.cache_hit_pct,
                t.avg_overhead_ms
            );
        }
    }

    if let Some(ref cl) = k.cache_ledger {
        let _ = writeln!(
            out,
            "\n- **KV-Cache Grand Ledger**: {} samples | hit={:.1}% ({}/{}) | comp_repay={} | ttl_repay={} | folds={}/{} paid back ({:.1}%) | top_cause={}",
            cl.samples,
            cl.cache_hit_pct,
            fmt_tok(cl.cached_tokens),
            fmt_tok(cl.input_tokens),
            fmt_tok(cl.comp_repay_tokens),
            fmt_tok(cl.ttl_repay_tokens),
            cl.folds_paid_back,
            cl.fold_count,
            cl.fold_payback_pct,
            cl.top_miss_cause.as_deref().unwrap_or("none")
        );
    }
    if k.browser_runs > 0 || k.loop_nudges > 0 || k.loop_aborts > 0 || k.pruned_tools > 0 {
        let _ = writeln!(
            out,
            "- **Economy Aux**: browser_runs={} (saved={}) | loop_guard={} nudges / {} aborts | pruned_tools={} | active_env_facts={}",
            k.browser_runs,
            fmt_tok(k.browser_tokens_saved),
            k.loop_nudges,
            k.loop_aborts,
            k.pruned_tools,
            k.active_env_facts
        );
    }

    // 3. Compactions
    let cp = &r.compactions;
    let _ = writeln!(
        out,
        "\n## 3. Compactions Lifecycle & Effectiveness [audit-telemetry.db]"
    );
    if cp.total_events == 0 {
        let _ = writeln!(
            out,
            "_No compaction events recorded in this window (ensure `kite audit on` is enabled)._"
        );
    } else {
        let _ = writeln!(
            out,
            "- **Total**: {} (compacted={}, skipped={}, failed={}) | **Tokens Freed**: {} | **Median Reduction**: {} | **Duration**: p50={} / p95={}",
            cp.total_events,
            cp.compacted,
            cp.skipped,
            cp.failed,
            fmt_tok(cp.total_tokens_freed),
            fmt_opt_pct(cp.median_reduction_pct),
            fmt_opt_ms(cp.p50_duration_ms),
            fmt_opt_ms(cp.p95_duration_ms)
        );
        if let Some(ref imp) = cp.post_turn_impact {
            let _ = writeln!(
                out,
                "- **Post-Compaction 3-Turn Impact** ({} evaluated): input {} -> {} ({:+.1}%) | effective {} -> {} ({:+.1}%) | cache hit {:.1}% -> {:.1}%",
                imp.evaluated_compactions,
                fmt_tok_f(imp.avg_input_before),
                fmt_tok_f(imp.avg_input_after),
                imp.input_delta_pct,
                fmt_tok_f(imp.avg_effective_before),
                fmt_tok_f(imp.avg_effective_after),
                imp.effective_delta_pct,
                imp.avg_cache_hit_before_pct,
                imp.avg_cache_hit_after_pct
            );
        }
        if !cp.breakdown.is_empty() {
            let _ = writeln!(
                out,
                "\n| Trigger | Engine | Compacted | Skipped | Failed | Median Red% | p95 ms |"
            );
            let _ = writeln!(out, "| :--- | :--- | ---: | ---: | ---: | ---: | ---: |");
            for row in &cp.breakdown {
                let _ = writeln!(
                    out,
                    "| {} | {} | {} | {} | {} | {} | {} |",
                    row.trigger,
                    row.engine,
                    row.compacted,
                    row.skipped,
                    row.failed,
                    fmt_opt_pct(row.median_reduction_pct),
                    fmt_opt_ms(row.p95_duration_ms)
                );
            }
        }
        if !cp.recent.is_empty() {
            let _ = writeln!(
                out,
                "\n### Recent Compactions\n| Time (UTC) | Provider | Trigger | Engine | Outcome | Before -> After | Source | ms |"
            );
            let _ = writeln!(
                out,
                "| :--- | :--- | :--- | :--- | :--- | ---: | :--- | ---: |"
            );
            for item in &cp.recent {
                let before_s = item.tokens_before.map(fmt_tok).unwrap_or_else(|| "—".to_string());
                let after_s = item.tokens_after.map(fmt_tok).unwrap_or_else(|| "—".to_string());
                let _ = writeln!(
                    out,
                    "| {} | {} | {} | {} | {} | {} -> {} | {} | {} |",
                    fmt_utc_short(item.created_at_ms),
                    item.provider,
                    item.trigger,
                    item.engine,
                    item.outcome,
                    before_s,
                    after_s,
                    item.post_token_source,
                    item.duration_ms
                );
            }
        }
    }

    // 4. KiteSpace vs Native Git
    let sp = &r.spaces;
    let _ = writeln!(
        out,
        "\n## 4. KiteSpace & Workspace Backend Performance [audit-telemetry.db]"
    );
    if sp.total_events == 0 {
        let _ = writeln!(
            out,
            "_No workspace/KiteSpace events recorded in this window (ensure `kite audit on` is enabled)._"
        );
    } else {
        for b in &sp.backends {
            let _ = writeln!(
                out,
                "- **{}**: {} ops | begins={} (warm={}, cold={}, hit={}) | begin p50 warm={} vs cold={} | lands={}/{} ok (conflicts={}, p50={}, p95={}) | recycled={} | dirty_preserved={} | early catches: path_ov={}, contract_ov={}, symbol_conflicts={}, public_deltas={}",
                b.backend,
                b.total_ops,
                b.begin_count,
                b.warm_hits,
                b.cold_spawns,
                fmt_opt_pct(b.warm_hit_rate_pct),
                fmt_opt_ms(b.warm_begin_p50_ms),
                fmt_opt_ms(b.cold_begin_p50_ms),
                b.land_ok,
                b.land_count,
                b.land_conflicts,
                fmt_opt_ms(b.land_p50_ms),
                fmt_opt_ms(b.land_p95_ms),
                b.slots_recycled,
                b.dirty_preserved,
                b.path_overlaps_caught,
                b.contract_overlaps_caught,
                b.symbol_conflicts_caught,
                b.public_deltas_emitted
            );
        }
        if !sp.operations.is_empty() {
            let _ = writeln!(
                out,
                "\n| Backend | Operation | Count | OK | Conflicts | Dirty | Err | p50 ms | p95 ms | Max ms |"
            );
            let _ = writeln!(
                out,
                "| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |"
            );
            for op in &sp.operations {
                let _ = writeln!(
                    out,
                    "| {} | {} | {} | {} | {} | {} | {} | {} | {} | {} |",
                    op.backend,
                    op.operation,
                    op.count,
                    op.ok,
                    op.conflicts,
                    op.dirty_preserved,
                    op.errors,
                    op.p50_ms,
                    op.p95_ms,
                    op.max_ms
                );
            }
        }
        if !sp.recent.is_empty() {
            let _ = writeln!(
                out,
                "\n### Recent Space Operations\n| Time (UTC) | Backend | Op | Origin | Warm | Outcome | Files | SymConf | ms |"
            );
            let _ = writeln!(
                out,
                "| :--- | :--- | :--- | :--- | :--- | :--- | ---: | ---: | ---: |"
            );
            for item in &sp.recent {
                let warm_s = match item.reused_warm_slot {
                    Some(true) => "warm",
                    Some(false) => "cold",
                    None => "—",
                };
                let _ = writeln!(
                    out,
                    "| {} | {} | {} | {} | {} | {} | {} | {} | {} |",
                    fmt_utc_short(item.created_at_ms),
                    item.backend,
                    item.operation,
                    item.origin,
                    warm_s,
                    item.outcome,
                    item.files_changed,
                    item.symbol_conflicts,
                    item.duration_ms
                );
            }
        }
    }

    // 5. Improvement Signals
    let _ = writeln!(out, "\n## 5. Improvement Signals & Anomalies");
    if r.signals.is_empty() {
        let _ = writeln!(out, "_No anomalies flagged in this window._");
    } else {
        for sig in &r.signals {
            let _ = writeln!(
                out,
                "- **[{}] `{}` — {}**: {} -> *Action*: {}",
                sig.severity.as_str(),
                sig.area,
                sig.title,
                sig.evidence,
                sig.recommendation
            );
        }
    }

    out
}
