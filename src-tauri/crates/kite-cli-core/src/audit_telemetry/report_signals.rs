//! Deterministic forensic improvement signals & anomaly synthesizer.

use crate::audit_telemetry::report_quota::round2;
use crate::audit_telemetry::report_types::{
    CalibrationStatus, CompactionReportSummary, ConsumptionSummary, CtxSavingsSummary,
    ImprovementSignal, SignalSeverity, SpaceReportSummary,
};

pub(crate) fn synthesize_signals(
    consumption: &ConsumptionSummary,
    ctx: &CtxSavingsSummary,
    compactions: &CompactionReportSummary,
    spaces: &SpaceReportSummary,
) -> Vec<ImprovementSignal> {
    let mut out = Vec::new();

    // 1. Low prompt cache hit rate on real turns.
    for p in &consumption.providers {
        if p.turns >= 10 && p.cache_hit_pct < 50.0 {
            out.push(ImprovementSignal {
                severity: SignalSeverity::High,
                area: "quota_cache".to_string(),
                title: format!("Low prompt cache hit rate on {}", p.provider),
                evidence: format!(
                    "{:.1}% cache hit across {} turns (input={}, cached={})",
                    p.cache_hit_pct, p.turns, p.input_tokens, p.cached_tokens
                ),
                recommendation: "Inspect dynamic prompt prefix churn, Turn-0 rule size, or mid-session model/mode switches.".to_string(),
            });
        }
    }

    // 2. High autonomous burn share or subagent cold-start churn.
    if consumption.total_turns >= 10 && consumption.autonomous_effective_share_pct >= 60.0 {
        out.push(ImprovementSignal {
            severity: SignalSeverity::Medium,
            area: "autonomous_burn".to_string(),
            title: "Autonomous origins dominate effective token burn".to_string(),
            evidence: format!(
                "{:.1}% of effective tokens came from non-manual origins (subagent/swarm/routine/autonomous)",
                consumption.autonomous_effective_share_pct
            ),
            recommendation: "Review routine cadences, subagent reuse (`kite_subagent_send`), and default effort levels.".to_string(),
        });
    }
    for o in &consumption.origins {
        if o.origin == "subagent" && o.threads >= 5 && o.avg_turns_per_thread < 2.0 {
            out.push(ImprovementSignal {
                severity: SignalSeverity::Medium,
                area: "subagent_churn".to_string(),
                title: "Subagent cold-start churn detected".to_string(),
                evidence: format!(
                    "avg {:.2} turns/thread across {} subagent threads ({:.1}% of effective burn)",
                    o.avg_turns_per_thread, o.threads, o.share_of_effective_pct
                ),
                recommendation: "Keep 1-2 file edits inline on warm parent cache and reuse live workers via kite_subagent_send.".to_string(),
            });
        }
    }

    // 3. Uncalibrated quota providers.
    let uncal: Vec<&str> = ctx
        .provider_calibrations
        .iter()
        .filter(|c| c.status == CalibrationStatus::Uncalibrated)
        .map(|c| c.provider.as_str())
        .collect();
    if !uncal.is_empty() && consumption.total_turns > 0 {
        out.push(ImprovementSignal {
            severity: SignalSeverity::Info,
            area: "quota_calibration".to_string(),
            title: "Provider(s) awaiting real quota delta calibration".to_string(),
            evidence: format!("Uncalibrated providers: {}", uncal.join(", ")),
            recommendation: "Keep Kite quota polling active while working so quota_delta_ledger captures empirical tokens-per-1%.".to_string(),
        });
    }

    // 4. kite-ctx provider attribution gap or high CCR/overhead drag.
    if ctx.net_tokens_saved > 0 && ctx.unscoped_provider_share_pct >= 25.0 {
        out.push(ImprovementSignal {
            severity: SignalSeverity::Info,
            area: "ctx_attribution".to_string(),
            title: "Large share of kite-ctx savings lacks provider tagging".to_string(),
            evidence: format!(
                "{:.1}% ({} net tokens) recorded under provider='unknown'",
                ctx.unscoped_provider_share_pct, ctx.unscoped_provider_saved_tokens
            ),
            recommendation: "Propagate KITE_PROVIDER into standalone CLI/MCP kite-ctx callers so per-provider quota calibration is exact.".to_string(),
        });
    }
    if ctx.gross_tokens_saved > 0 {
        let drag = ctx.ccr_retrieved_tokens + ctx.mechanism_overhead_tokens;
        let drag_pct = (drag as f64 / ctx.gross_tokens_saved as f64) * 100.0;
        if drag_pct >= 20.0 {
            out.push(ImprovementSignal {
                severity: SignalSeverity::Medium,
                area: "ctx_overhead".to_string(),
                title: "High CCR retrieval / mechanism overhead drag on kite-ctx savings".to_string(),
                evidence: format!(
                    "{:.1}% of gross saved tokens paid back (ccr={}, overhead={}, gross={})",
                    drag_pct, ctx.ccr_retrieved_tokens, ctx.mechanism_overhead_tokens, ctx.gross_tokens_saved
                ),
                recommendation: "Tune spillover thresholds or summary fidelity so agents retrieve fewer CCR spill blocks.".to_string(),
            });
        }
    }

    // 5. Compaction failures or post-compaction effective-token regression.
    if compactions.total_events > 0 {
        if compactions.failed > 0 {
            out.push(ImprovementSignal {
                severity: SignalSeverity::High,
                area: "compaction".to_string(),
                title: "Compaction failures recorded".to_string(),
                evidence: format!(
                    "{} failed out of {} compaction attempts (compacted={}, skipped={})",
                    compactions.failed, compactions.total_events, compactions.compacted, compactions.skipped
                ),
                recommendation: "Inspect failed compaction triggers/providers and verify fallback to deterministic kite-ctx compactor.".to_string(),
            });
        }
        if let Some(ref impact) = compactions.post_turn_impact {
            if impact.evaluated_compactions >= 2 && impact.effective_delta_pct >= 0.0 {
                out.push(ImprovementSignal {
                    severity: SignalSeverity::High,
                    area: "compaction_impact".to_string(),
                    title: "Compactions did not reduce subsequent turn effective tokens".to_string(),
                    evidence: format!(
                        "Across {} evaluated compactions, avg effective tokens changed {:+.1}% ({:.0} -> {:.0}) and cache hit {:.1}% -> {:.1}%",
                        impact.evaluated_compactions,
                        impact.effective_delta_pct,
                        impact.avg_effective_before,
                        impact.avg_effective_after,
                        impact.avg_cache_hit_before_pct,
                        impact.avg_cache_hit_after_pct
                    ),
                    recommendation: "Review compaction threshold and prompt-cache repay cost (compacting too early or mid-TTL can erase cache savings).".to_string(),
                });
            }
        }
    }

    // 6. KiteSpace warm-pool misses, dirty preservation, or latency outliers.
    for b in &spaces.backends {
        if b.backend == "kite_space" {
            if let Some(hit) = b.warm_hit_rate_pct {
                if (b.warm_hits + b.cold_spawns) >= 3 && hit < 70.0 {
                    out.push(ImprovementSignal {
                        severity: SignalSeverity::Medium,
                        area: "kitespace_pool".to_string(),
                        title: "KiteSpace warm-pool hit rate below 70%".to_string(),
                        evidence: format!(
                            "{:.1}% warm hit ({} warm / {} cold; warm p50={}ms vs cold p50={}ms)",
                            hit,
                            b.warm_hits,
                            b.cold_spawns,
                            b.warm_begin_p50_ms.unwrap_or(0),
                            b.cold_begin_p50_ms.unwrap_or(0)
                        ),
                        recommendation: "Increase warm-pool target or ensure idle/post-land recycling replenishes warm slots asynchronously.".to_string(),
                    });
                }
            }
            if b.dirty_preserved >= 3 {
                out.push(ImprovementSignal {
                    severity: SignalSeverity::Medium,
                    area: "kitespace_lifecycle".to_string(),
                    title: "Multiple KiteSpace slots preserved dirty without landing".to_string(),
                    evidence: format!("{} dirty_preserved events recorded", b.dirty_preserved),
                    recommendation: "Inspect why workers left uncommitted changes on kill/stop and whether auto-land or cleanup defaults need tuning.".to_string(),
                });
            }
            if let Some(p95) = b.land_p95_ms {
                if b.land_count >= 3 && p95 > 5_000 {
                    out.push(ImprovementSignal {
                        severity: SignalSeverity::Medium,
                        area: "kitespace_latency".to_string(),
                        title: "Slow KiteSpace landing p95 latency".to_string(),
                        evidence: format!(
                            "land p50={}ms, p95={}ms across {} landings",
                            b.land_p50_ms.unwrap_or(0),
                            p95,
                            b.land_count
                        ),
                        recommendation: "Profile capture_transaction_tree and git index refresh overhead on large working trees.".to_string(),
                    });
                }
            }
        }
    }

    for op in &spaces.operations {
        if op.errors > 0 {
            out.push(ImprovementSignal {
                severity: SignalSeverity::High,
                area: "kitespace_errors".to_string(),
                title: format!("Errors in {}.{}", op.backend, op.operation),
                evidence: format!("{} error(s) out of {} calls", op.errors, op.count),
                recommendation: "Inspect error_code in space_audit_events to fix recurring backend failures.".to_string(),
            });
        }
    }

    if let Some(ref cl) = ctx.cache_ledger {
        let total_repay = cl.comp_repay_tokens.saturating_add(cl.ttl_repay_tokens);
        if cl.input_tokens > 0 && total_repay > 0 {
            let repay_pct = round2((total_repay as f64 / cl.input_tokens as f64) * 100.0);
            if repay_pct >= 15.0 {
                out.push(ImprovementSignal {
                    severity: SignalSeverity::Medium,
                    area: "kv_cache_repay".to_string(),
                    title: "Elevated KV-cache repay overhead".to_string(),
                    evidence: format!(
                        "{:.2}% of cache-ledger input went to repay (comp_repay={}, ttl_repay={}, top_cause={})",
                        repay_pct,
                        cl.comp_repay_tokens,
                        cl.ttl_repay_tokens,
                        cl.top_miss_cause.as_deref().unwrap_or("none")
                    ),
                    recommendation: "Align compaction cadence with TTL boundaries and stabilize pre-breakpoint prefixes.".to_string(),
                });
            }
        }
    }

    out
}
