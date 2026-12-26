//! Read-only `ctx.db` savings aggregator & empirical per-provider quota calibration.

use crate::audit_telemetry::report_quota::{
    canonical_provider, round1, round2, KiteConsumptionRaw,
};
use crate::audit_telemetry::report_types::{
    CacheLedgerAuditSummary, CalibrationStatus, CtxSavingsSummary, CtxTechniqueRow,
    ProviderCalibrationRow,
};
use crate::audit_telemetry::store::open_readonly;
use rusqlite::{params, Connection};
use std::collections::{HashMap, HashSet};
use std::path::Path;

const CALIBRATION_MIN_DELTAS: u64 = 3;
const CALIBRATION_MIN_QUOTA_PCT: f64 = 1.0;

#[derive(Debug, Default)]
struct TechAcc {
    category: String,
    ops: u64,
    raw_tokens: u64,
    compressed_tokens: u64,
    tokens_saved: u64,
    cache_hits: u64,
    overhead_ms_sum: u64,
}

#[derive(Debug, Default)]
struct CtxProvAcc {
    gross_saved: u64,
    ccr_retrieved: u64,
    overhead: u64,
}

fn classify_technique(category: &str, command_or_tool: &str) -> String {
    let tool = command_or_tool.trim();
    if tool.is_empty() {
        return category.to_string();
    }
    let lower = tool.to_ascii_lowercase();
    if lower.starts_with("kite_batch_search") || lower.contains("batch_search") || lower == "search"
    {
        return "batch_search".to_string();
    }
    if lower.starts_with("kite_read_slices") || lower.contains("read_slices") || lower == "slice" {
        return "read_slices".to_string();
    }
    if lower.starts_with("kite_outline") || lower.contains("outline") {
        return "outline".to_string();
    }
    if lower.starts_with("kite_run_checks") || lower.contains("run_checks") || lower == "check" {
        return "run_checks".to_string();
    }
    if lower.contains("hermetic") {
        return "hermetic_cache".to_string();
    }
    if lower.contains("epistemic") || lower.contains("capsule") {
        return "epistemic_capsule".to_string();
    }
    if lower.contains("read_cache") || category == "read" {
        return "read_cache".to_string();
    }
    if category == "browser" || lower.contains("browser") {
        return "browser_ctx".to_string();
    }
    if category == "command" || lower.starts_with("exec") {
        return "exec_crusher".to_string();
    }
    if category == "share" || lower.contains("share") {
        return "shared_handoff".to_string();
    }
    let head = lower.split_whitespace().next().unwrap_or(category);
    if head.len() <= 28 {
        head.to_string()
    } else {
        category.to_string()
    }
}

pub(crate) fn read_ctx_savings_and_calibrate(
    ctx_db: &Path,
    since_ms: i64,
    provider_filter: Option<&str>,
    consumption: &KiteConsumptionRaw,
) -> (bool, CtxSavingsSummary) {
    let Ok(conn) = open_readonly(ctx_db) else {
        return (
            false,
            build_ctx_summary_from_parts(
                0,
                0,
                0,
                0,
                0,
                0,
                0,
                HashMap::new(),
                HashMap::new(),
                None,
                (0, 0, 0, 0, 0, 0),
                consumption,
            ),
        );
    };

    let since_secs = since_ms / 1000;
    let filter_canon = provider_filter.map(canonical_provider);

    let mut ops = 0u64;
    let mut raw_tokens = 0u64;
    let mut compressed_tokens = 0u64;
    let mut gross_saved = 0u64;
    let mut ccr_retrieved = 0u64;
    let mut mechanism_overhead = 0u64;
    let mut overhead_ms_sum = 0u64;
    let mut by_tech: HashMap<String, TechAcc> = HashMap::new();
    let mut by_prov: HashMap<String, CtxProvAcc> = HashMap::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT provider, category, command_or_tool, raw_tokens, compressed_tokens,
                tokens_saved, cache_hit, overhead_ms, effective_tokens
         FROM ledger_events
         WHERE created_at >= ?1",
    ) {
        if let Ok(mut rows) = stmt.query(params![since_secs]) {
            while let Ok(Some(row)) = rows.next() {
                let prov_raw: String = row.get(0).unwrap_or_default();
                let provider = canonical_provider(&prov_raw);
                if let Some(ref f) = filter_canon {
                    if &provider != f {
                        continue;
                    }
                }
                let category: String = row.get(1).unwrap_or_default();
                let tool: String = row.get(2).unwrap_or_default();
                let raw_t = row.get::<_, i64>(3).unwrap_or(0).max(0) as u64;
                let comp_t = row.get::<_, i64>(4).unwrap_or(0).max(0) as u64;
                let saved_t = row.get::<_, i64>(5).unwrap_or(0).max(0) as u64;
                let cache_hit = row.get::<_, i64>(6).unwrap_or(0) != 0;
                let ov_ms = row.get::<_, i64>(7).unwrap_or(0).max(0) as u64;
                let eff_opt: Option<f64> = row.get(8).ok().flatten();

                let p_acc = by_prov.entry(provider).or_default();

                if category == "ccr" {
                    ccr_retrieved = ccr_retrieved.saturating_add(comp_t);
                    p_acc.ccr_retrieved = p_acc.ccr_retrieved.saturating_add(comp_t);
                    continue;
                }
                if category == "overhead" {
                    let ov_tok = eff_opt
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .map(|v| v.round() as u64)
                        .unwrap_or(raw_t);
                    mechanism_overhead = mechanism_overhead.saturating_add(ov_tok);
                    p_acc.overhead = p_acc.overhead.saturating_add(ov_tok);
                    continue;
                }

                ops += 1;
                raw_tokens = raw_tokens.saturating_add(raw_t);
                compressed_tokens = compressed_tokens.saturating_add(comp_t);
                gross_saved = gross_saved.saturating_add(saved_t);
                overhead_ms_sum = overhead_ms_sum.saturating_add(ov_ms);
                p_acc.gross_saved = p_acc.gross_saved.saturating_add(saved_t);

                let tech = classify_technique(&category, &tool);
                let t_acc = by_tech.entry(tech).or_insert_with(|| TechAcc {
                    category: category.clone(),
                    ..Default::default()
                });
                t_acc.ops += 1;
                t_acc.raw_tokens = t_acc.raw_tokens.saturating_add(raw_t);
                t_acc.compressed_tokens = t_acc.compressed_tokens.saturating_add(comp_t);
                t_acc.tokens_saved = t_acc.tokens_saved.saturating_add(saved_t);
                if cache_hit {
                    t_acc.cache_hits += 1;
                }
                t_acc.overhead_ms_sum = t_acc.overhead_ms_sum.saturating_add(ov_ms);
            }
        }
    }

    let cache_ledger = read_cache_ledger_summary(&conn, since_ms);
    let extras = read_ctx_extras(&conn, since_secs);

    (
        true,
        build_ctx_summary_from_parts(
            ops,
            raw_tokens,
            compressed_tokens,
            gross_saved,
            ccr_retrieved,
            mechanism_overhead,
            overhead_ms_sum,
            by_tech,
            by_prov,
            cache_ledger,
            extras,
            consumption,
        ),
    )
}

fn read_cache_ledger_summary(conn: &Connection, since_ms: i64) -> Option<CacheLedgerAuditSummary> {
    let row = conn
        .query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(input_tokens), 0),
                    COALESCE(SUM(cached_tokens), 0),
                    COALESCE(SUM(comp_repay), 0),
                    COALESCE(SUM(ttl_repay), 0)
             FROM cache_ledger_lines
             WHERE at_ms >= ?1",
            params![since_ms],
            |r| {
                Ok((
                    r.get::<_, i64>(0).unwrap_or(0).max(0) as u64,
                    r.get::<_, i64>(1).unwrap_or(0).max(0) as u64,
                    r.get::<_, i64>(2).unwrap_or(0).max(0) as u64,
                    r.get::<_, i64>(3).unwrap_or(0).max(0) as u64,
                    r.get::<_, i64>(4).unwrap_or(0).max(0) as u64,
                ))
            },
        )
        .ok()?;
    let (samples, input_t, cached_t, comp_repay, ttl_repay) = row;
    let (fold_count, folds_paid_back) = conn
        .query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(CASE WHEN removed_tokens > summary_tokens + repay_tokens THEN 1 ELSE 0 END), 0)
             FROM cache_ledger_folds
             WHERE at_ms >= ?1",
            params![since_ms],
            |r| {
                Ok((
                    r.get::<_, i64>(0).unwrap_or(0).max(0) as u64,
                    r.get::<_, i64>(1).unwrap_or(0).max(0) as u64,
                ))
            },
        )
        .unwrap_or((0, 0));

    if samples == 0 && fold_count == 0 {
        return None;
    }

    let top_miss_cause: Option<String> = conn
        .query_row(
            "SELECT primary_cause
             FROM cache_ledger_lines
             WHERE at_ms >= ?1 AND primary_cause IS NOT NULL AND primary_cause != ''
             GROUP BY primary_cause
             ORDER BY COUNT(*) DESC, primary_cause ASC
             LIMIT 1",
            params![since_ms],
            |r| r.get(0),
        )
        .ok();

    // In cache_ledger_lines, input_tokens already includes cached_tokens (matches kite-ctx cache_ledger.rs).
    let cache_hit_pct = if input_t > 0 {
        round1(((cached_t as f64 / input_t as f64).min(1.0)) * 100.0)
    } else {
        0.0
    };
    let fold_payback_pct = if fold_count > 0 {
        round1((folds_paid_back as f64 / fold_count as f64) * 100.0)
    } else {
        0.0
    };

    Some(CacheLedgerAuditSummary {
        samples,
        input_tokens: input_t,
        cached_tokens: cached_t,
        cache_hit_pct,
        comp_repay_tokens: comp_repay,
        ttl_repay_tokens: ttl_repay,
        fold_count,
        folds_paid_back,
        fold_payback_pct,
        top_miss_cause,
    })
}

fn read_ctx_extras(conn: &Connection, since_secs: i64) -> (u64, u64, u64, u64, u64, u64) {
    let (browser_runs, browser_saved): (u64, u64) = conn
        .query_row(
            "SELECT COUNT(*), COALESCE(SUM(tokens_saved), 0)
             FROM browser_cost_runs WHERE updated_at >= ?1",
            params![since_secs],
            |r| {
                Ok((
                    r.get::<_, i64>(0).unwrap_or(0).max(0) as u64,
                    r.get::<_, i64>(1).unwrap_or(0).max(0) as u64,
                ))
            },
        )
        .unwrap_or((0, 0));
    let loop_nudges: u64 = conn
        .query_row(
            "SELECT COUNT(*) FROM loop_guard_events WHERE kind = 'nudge' AND shadow = 0 AND created_at >= ?1",
            params![since_secs],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as u64;
    let loop_aborts: u64 = conn
        .query_row(
            "SELECT COUNT(*) FROM loop_guard_events WHERE kind = 'abort' AND shadow = 0 AND created_at >= ?1",
            params![since_secs],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as u64;
    let pruned_tools: u64 = conn
        .query_row(
            "SELECT COUNT(*) FROM tool_prune_applied WHERE status = 'applied'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as u64;
    let active_env_facts: u64 = conn
        .query_row(
            "SELECT COUNT(*) FROM repo_env_facts WHERE state = 'active'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap_or(0)
        .max(0) as u64;
    (
        browser_runs,
        browser_saved,
        loop_nudges,
        loop_aborts,
        pruned_tools,
        active_env_facts,
    )
}

#[allow(clippy::too_many_arguments)]
fn build_ctx_summary_from_parts(
    ops: u64,
    raw_tokens: u64,
    compressed_tokens: u64,
    gross_saved: u64,
    ccr_retrieved: u64,
    mechanism_overhead: u64,
    overhead_ms_sum: u64,
    by_tech: HashMap<String, TechAcc>,
    by_prov: HashMap<String, CtxProvAcc>,
    cache_ledger: Option<CacheLedgerAuditSummary>,
    extras: (u64, u64, u64, u64, u64, u64),
    consumption: &KiteConsumptionRaw,
) -> CtxSavingsSummary {
    let net_saved = gross_saved.saturating_sub(ccr_retrieved.saturating_add(mechanism_overhead));
    let net_pct_raw = if raw_tokens > 0 {
        round1((net_saved as f64 / raw_tokens as f64) * 100.0)
    } else {
        0.0
    };
    let input_reduction_vs_actual = if consumption.summary.input_tokens > 0 || net_saved > 0 {
        let denom = consumption.summary.input_tokens.saturating_add(net_saved);
        if denom > 0 {
            Some(round1((net_saved as f64 / denom as f64) * 100.0))
        } else {
            None
        }
    } else {
        None
    };

    let unscoped_saved = by_prov
        .get("unknown")
        .map(|p| {
            p.gross_saved
                .saturating_sub(p.ccr_retrieved.saturating_add(p.overhead))
        })
        .unwrap_or(0);
    let unscoped_share_pct = if net_saved > 0 {
        round1((unscoped_saved as f64 / net_saved as f64) * 100.0)
    } else {
        0.0
    };

    let mut tech_rows: Vec<CtxTechniqueRow> = by_tech
        .into_iter()
        .map(|(technique, acc)| {
            let sav_pct = if acc.raw_tokens > 0 {
                round1((acc.tokens_saved as f64 / acc.raw_tokens as f64) * 100.0)
            } else {
                0.0
            };
            let hit_pct = if acc.ops > 0 {
                round1((acc.cache_hits as f64 / acc.ops as f64) * 100.0)
            } else {
                0.0
            };
            let avg_ms = if acc.ops > 0 {
                round1(acc.overhead_ms_sum as f64 / acc.ops as f64)
            } else {
                0.0
            };
            CtxTechniqueRow {
                technique,
                category: acc.category,
                ops: acc.ops,
                raw_tokens: acc.raw_tokens,
                compressed_tokens: acc.compressed_tokens,
                tokens_saved: acc.tokens_saved,
                savings_pct: sav_pct,
                cache_hit_pct: hit_pct,
                avg_overhead_ms: avg_ms,
            }
        })
        .collect();
    tech_rows.sort_by(|a, b| b.tokens_saved.cmp(&a.tokens_saved));

    // Build per-provider empirical quota calibration (zero hardcoded constants).
    let mut all_provs: HashSet<String> = consumption.calibration_inputs.keys().cloned().collect();
    for prov in by_prov.keys() {
        if prov != "unknown" {
            all_provs.insert(prov.clone());
        }
    }

    let mut calibrations: Vec<ProviderCalibrationRow> = Vec::new();
    let mut blended_eff_sum = 0.0f64;
    let mut blended_quota_sum = 0.0f64;

    let mut sorted_provs: Vec<String> = all_provs.into_iter().collect();
    sorted_provs.sort();

    for prov in sorted_provs {
        let cal = consumption
            .calibration_inputs
            .get(&prov)
            .cloned()
            .unwrap_or_default();
        let ctx_net = by_prov
            .get(&prov)
            .map(|p| {
                p.gross_saved
                    .saturating_sub(p.ccr_retrieved.saturating_add(p.overhead))
            })
            .unwrap_or(0);

        // Use full-window provider effective_tokens / attributed_quota_pct to avoid coarse
        // integer-step quantization bias (where only step-crossing turns have quota_delta_pct > 0).
        let window_effective = if cal.total_effective_tokens > 0.0 {
            cal.total_effective_tokens
        } else {
            cal.attributed_effective_tokens
        };

        let status = if cal.delta_windows >= CALIBRATION_MIN_DELTAS
            && cal.attributed_quota_pct >= CALIBRATION_MIN_QUOTA_PCT
            && window_effective > 0.0
        {
            CalibrationStatus::Calibrated
        } else if cal.attributed_quota_pct > 0.0 && window_effective > 0.0 {
            CalibrationStatus::LowSample
        } else {
            CalibrationStatus::Uncalibrated
        };

        let eff_per_1pct = if cal.attributed_quota_pct > 0.0 && window_effective > 0.0 {
            Some(round1(window_effective / cal.attributed_quota_pct))
        } else {
            None
        };

        if matches!(
            status,
            CalibrationStatus::Calibrated | CalibrationStatus::LowSample
        ) {
            blended_eff_sum += window_effective;
            blended_quota_sum += cal.attributed_quota_pct;
        }

        let (cal_saved_pct, counterfactual_pct, reduction_pct) = match eff_per_1pct {
            Some(rate) if rate > 0.0 => {
                // Conservative 1x input weight: every net token removed avoids at least 1.0 effective token.
                let saved = ctx_net as f64 / rate;
                let consumed = cal.attributed_quota_pct;
                let counter = consumed + saved;
                let red = if counter > 0.0 {
                    (saved / counter) * 100.0
                } else {
                    0.0
                };
                (Some(round2(saved)), Some(round2(counter)), Some(round1(red)))
            }
            _ => (None, None, None),
        };

        calibrations.push(ProviderCalibrationRow {
            provider: prov,
            status,
            delta_windows: cal.delta_windows,
            attributed_turns: cal.attributed_turns,
            exact_attributed_turns: cal.exact_attributed_turns,
            attributed_quota_pct: round2(cal.attributed_quota_pct),
            attributed_effective_tokens: round1(cal.attributed_effective_tokens),
            effective_tokens_per_1pct: eff_per_1pct,
            ctx_net_saved_tokens: ctx_net,
            calibrated_quota_saved_pct: cal_saved_pct,
            counterfactual_quota_pct: counterfactual_pct,
            quota_reduction_pct: reduction_pct,
        });
    }

    let blended_rate = if blended_quota_sum > 0.0 && blended_eff_sum > 0.0 {
        Some(round1(blended_eff_sum / blended_quota_sum))
    } else {
        None
    };
    let (blended_saved, blended_counter, blended_red) = match blended_rate {
        Some(rate) if rate > 0.0 && net_saved > 0 => {
            let saved = net_saved as f64 / rate;
            let consumed = consumption.summary.total_attributed_quota_pct;
            let counter = consumed + saved;
            let red = if counter > 0.0 {
                (saved / counter) * 100.0
            } else {
                0.0
            };
            (Some(round2(saved)), Some(round2(counter)), Some(round1(red)))
        }
        _ => (None, None, None),
    };

    let avg_ov = if ops > 0 {
        round1(overhead_ms_sum as f64 / ops as f64)
    } else {
        0.0
    };

    CtxSavingsSummary {
        operations: ops,
        raw_tokens,
        compressed_tokens,
        gross_tokens_saved: gross_saved,
        ccr_retrieved_tokens: ccr_retrieved,
        mechanism_overhead_tokens: mechanism_overhead,
        net_tokens_saved: net_saved,
        net_savings_pct_of_ctx_raw: net_pct_raw,
        input_reduction_pct_vs_actual: input_reduction_vs_actual,
        unscoped_provider_saved_tokens: unscoped_saved,
        unscoped_provider_share_pct: unscoped_share_pct,
        avg_overhead_ms: avg_ov,
        browser_runs: extras.0,
        browser_tokens_saved: extras.1,
        loop_nudges: extras.2,
        loop_aborts: extras.3,
        pruned_tools: extras.4,
        active_env_facts: extras.5,
        by_technique: tech_rows,
        cache_ledger,
        provider_calibrations: calibrations,
        blended_effective_tokens_per_1pct: blended_rate,
        blended_total_quota_saved_pct: blended_saved,
        blended_counterfactual_quota_pct: blended_counter,
        blended_quota_reduction_pct: blended_red,
    }
}
