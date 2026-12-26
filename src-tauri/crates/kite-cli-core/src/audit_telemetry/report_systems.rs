//! Compaction & KiteSpace/Git analytics + deterministic forensic improvement signals.

use crate::audit_telemetry::config::{
    is_audit_enabled, now_unix_ms, resolve_audit_db_path, resolve_ctx_db_path,
    resolve_kite_sqlite_paths,
};
use crate::audit_telemetry::report_ctx::read_ctx_savings_and_calibrate;
use crate::audit_telemetry::report_quota::{
    canonical_provider, effective_tokens, read_kite_consumption, round1, ThreadTurnSample,
};
use crate::audit_telemetry::report_signals::synthesize_signals;
use crate::audit_telemetry::report_types::{
    AuditReportOptions, CompactionImpactSummary, CompactionReportSummary, CompactionTimelineEntry,
    CompactionTriggerRow, DataSourcesInfo, ForensicAuditReport, SpaceBackendSummary,
    SpaceOpLatencyRow, SpaceReportSummary, SpaceTimelineEntry,
};
use crate::audit_telemetry::store::open_readonly;
use rusqlite::{params, Connection};
use std::collections::{BTreeMap, HashMap};
use std::path::Path;

const RECENT_TIMELINE_LIMIT: usize = 15;
const IMPACT_TURN_WINDOW: usize = 3;

fn percentile_u64(sorted: &[u64], pct: f64) -> Option<u64> {
    if sorted.is_empty() {
        return None;
    }
    let idx = (((sorted.len() - 1) as f64) * pct).round() as usize;
    sorted.get(idx.min(sorted.len() - 1)).copied()
}

fn median_f64(sorted: &[f64]) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let mid = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        Some(round1(sorted[mid]))
    } else {
        Some(round1((sorted[mid - 1] + sorted[mid]) / 2.0))
    }
}

pub fn build_forensic_report(opts: &AuditReportOptions) -> ForensicAuditReport {
    let now_ms = now_unix_ms();
    let since_ms = match opts.days {
        Some(d) if d > 0 => now_ms.saturating_sub((d as i64) * 86_400_000),
        _ => 0,
    };

    let (kite_db_selected, all_kite_dbs) =
        resolve_kite_sqlite_paths(opts.kite_db_override.as_deref());
    let ctx_db_path = resolve_ctx_db_path(opts.ctx_db_override.as_deref());
    let audit_db_path = opts
        .audit_db_override
        .clone()
        .unwrap_or_else(resolve_audit_db_path);

    let (kite_ok, consumption_raw) = read_kite_consumption(
        kite_db_selected.as_deref(),
        since_ms,
        opts.provider_filter.as_deref(),
    );
    let (ctx_ok, ctx_savings) = read_ctx_savings_and_calibrate(
        &ctx_db_path,
        since_ms,
        opts.provider_filter.as_deref(),
        &consumption_raw,
    );

    let (audit_ok, compactions, spaces) = read_audit_systems(
        &audit_db_path,
        since_ms,
        opts.provider_filter.as_deref(),
        &consumption_raw.turns_by_thread,
    );

    let other_kite_dbs: Vec<String> = all_kite_dbs
        .iter()
        .filter(|p| kite_db_selected.as_ref() != Some(*p))
        .map(|p| p.to_string_lossy().into_owned())
        .collect();

    let sources = DataSourcesInfo {
        recorder_enabled: is_audit_enabled(),
        kite_db_path: kite_db_selected.map(|p| p.to_string_lossy().into_owned()),
        kite_db_available: kite_ok,
        other_kite_dbs,
        ctx_db_path: ctx_db_path.to_string_lossy().into_owned(),
        ctx_db_available: ctx_ok,
        audit_db_path: audit_db_path.to_string_lossy().into_owned(),
        audit_db_available: audit_ok,
    };

    let signals = synthesize_signals(&consumption_raw.summary, &ctx_savings, &compactions, &spaces);

    ForensicAuditReport {
        generated_at_ms: now_ms,
        window_days: opts.days,
        since_unix_ms: since_ms,
        provider_filter: opts.provider_filter.clone(),
        sources,
        consumption: consumption_raw.summary,
        ctx_savings,
        compactions,
        spaces,
        signals,
    }
}

fn empty_compactions() -> CompactionReportSummary {
    CompactionReportSummary {
        total_events: 0,
        compacted: 0,
        skipped: 0,
        failed: 0,
        total_tokens_freed: 0,
        median_reduction_pct: None,
        p50_duration_ms: None,
        p95_duration_ms: None,
        breakdown: Vec::new(),
        post_turn_impact: None,
        recent: Vec::new(),
    }
}

fn empty_spaces() -> SpaceReportSummary {
    SpaceReportSummary {
        total_events: 0,
        backends: Vec::new(),
        operations: Vec::new(),
        recent: Vec::new(),
    }
}

fn read_audit_systems(
    audit_db: &Path,
    since_ms: i64,
    provider_filter: Option<&str>,
    turns_by_thread: &HashMap<String, Vec<ThreadTurnSample>>,
) -> (bool, CompactionReportSummary, SpaceReportSummary) {
    let Ok(conn) = open_readonly(audit_db) else {
        return (false, empty_compactions(), empty_spaces());
    };
    let compactions = read_compactions(&conn, since_ms, provider_filter, turns_by_thread);
    let spaces = read_spaces(&conn, since_ms);
    (true, compactions, spaces)
}

#[derive(Default)]
struct CompGroupAcc {
    compacted: u64,
    skipped: u64,
    failed: u64,
    reductions: Vec<f64>,
    durations: Vec<u64>,
}

fn read_compactions(
    conn: &Connection,
    since_ms: i64,
    provider_filter: Option<&str>,
    turns_by_thread: &HashMap<String, Vec<ThreadTurnSample>>,
) -> CompactionReportSummary {
    let filter_canon = provider_filter.map(canonical_provider);

    let mut total = 0u64;
    let mut compacted = 0u64;
    let mut skipped = 0u64;
    let mut failed = 0u64;
    let mut total_freed = 0u64;
    let mut all_reductions: Vec<f64> = Vec::new();
    let mut all_durations: Vec<u64> = Vec::new();
    let mut groups: BTreeMap<(String, String), CompGroupAcc> = BTreeMap::new();
    let mut recent: Vec<CompactionTimelineEntry> = Vec::new();
    let mut compacted_points: Vec<(String, i64)> = Vec::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT thread_id, provider, trigger, engine, outcome, tokens_before, tokens_after,
                tokens_freed, reduction_pct, post_token_source, duration_ms, created_at_ms
         FROM compaction_audit_events
         WHERE created_at_ms >= ?1
         ORDER BY created_at_ms DESC",
    ) {
        if let Ok(mut rows) = stmt.query(params![since_ms]) {
            while let Ok(Some(row)) = rows.next() {
                let thread_id: String = row.get(0).unwrap_or_default();
                let prov_raw: String = row.get(1).unwrap_or_default();
                let provider = canonical_provider(&prov_raw);
                if let Some(ref f) = filter_canon {
                    if &provider != f {
                        continue;
                    }
                }
                let trigger: String = row.get(2).unwrap_or_else(|_| "manual".to_string());
                let engine: String = row.get(3).unwrap_or_else(|_| "native".to_string());
                let outcome: String = row.get(4).unwrap_or_else(|_| "compacted".to_string());
                let before = row.get::<_, Option<i64>>(5).ok().flatten().map(|v| v.max(0) as u64);
                let after = row.get::<_, Option<i64>>(6).ok().flatten().map(|v| v.max(0) as u64);
                let freed = row.get::<_, Option<i64>>(7).ok().flatten().map(|v| v.max(0) as u64);
                let red_pct = row.get::<_, Option<f64>>(8).ok().flatten();
                let post_source: String = row.get(9).unwrap_or_else(|_| "unknown".to_string());
                let dur = row.get::<_, i64>(10).unwrap_or(0).max(0) as u64;
                let created_ms: i64 = row.get(11).unwrap_or(0);

                total += 1;
                all_durations.push(dur);

                let g = groups.entry((trigger.clone(), engine.clone())).or_default();
                g.durations.push(dur);

                match outcome.as_str() {
                    "compacted" => {
                        compacted += 1;
                        g.compacted += 1;
                        if let Some(f) = freed {
                            total_freed = total_freed.saturating_add(f);
                        }
                        if let Some(r) = red_pct.filter(|v| v.is_finite()) {
                            all_reductions.push(r);
                            g.reductions.push(r);
                        }
                        if !thread_id.is_empty() {
                            compacted_points.push((thread_id.clone(), created_ms));
                        }
                    }
                    "skipped" => {
                        skipped += 1;
                        g.skipped += 1;
                    }
                    _ => {
                        failed += 1;
                        g.failed += 1;
                    }
                }

                if recent.len() < RECENT_TIMELINE_LIMIT {
                    recent.push(CompactionTimelineEntry {
                        created_at_ms: created_ms,
                        thread_id,
                        provider,
                        trigger,
                        engine,
                        outcome,
                        tokens_before: before,
                        tokens_after: after,
                        reduction_pct: red_pct.map(round1),
                        post_token_source: post_source,
                        duration_ms: dur,
                    });
                }
            }
        }
    }

    all_reductions.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    all_durations.sort_unstable();

    let breakdown: Vec<CompactionTriggerRow> = groups
        .into_iter()
        .map(|((trigger, engine), mut g)| {
            g.reductions
                .sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            g.durations.sort_unstable();
            CompactionTriggerRow {
                trigger,
                engine,
                compacted: g.compacted,
                skipped: g.skipped,
                failed: g.failed,
                median_reduction_pct: median_f64(&g.reductions),
                p95_duration_ms: percentile_u64(&g.durations, 0.95),
            }
        })
        .collect();

    let post_turn_impact = compute_compaction_turn_impact(&compacted_points, turns_by_thread);

    CompactionReportSummary {
        total_events: total,
        compacted,
        skipped,
        failed,
        total_tokens_freed: total_freed,
        median_reduction_pct: median_f64(&all_reductions),
        p50_duration_ms: percentile_u64(&all_durations, 0.50),
        p95_duration_ms: percentile_u64(&all_durations, 0.95),
        breakdown,
        post_turn_impact,
        recent,
    }
}

fn compute_compaction_turn_impact(
    compacted_points: &[(String, i64)],
    turns_by_thread: &HashMap<String, Vec<ThreadTurnSample>>,
) -> Option<CompactionImpactSummary> {
    let mut evaluated = 0u64;
    let mut before_in_sum = 0.0f64;
    let mut after_in_sum = 0.0f64;
    let mut before_eff_sum = 0.0f64;
    let mut after_eff_sum = 0.0f64;
    let mut before_hit_sum = 0.0f64;
    let mut after_hit_sum = 0.0f64;

    for (tid, comp_ms) in compacted_points {
        let Some(turns) = turns_by_thread.get(tid) else {
            continue;
        };
        let before: Vec<&ThreadTurnSample> = turns
            .iter()
            .filter(|t| t.finished_at_unix_ms < *comp_ms)
            .rev()
            .take(IMPACT_TURN_WINDOW)
            .collect();
        let after: Vec<&ThreadTurnSample> = turns
            .iter()
            .filter(|t| t.finished_at_unix_ms > *comp_ms)
            .take(IMPACT_TURN_WINDOW)
            .collect();
        if before.is_empty() || after.is_empty() {
            continue;
        }
        evaluated += 1;

        let avg_stats = |slice: &[&ThreadTurnSample]| -> (f64, f64, f64) {
            let n = slice.len() as f64;
            let avg_in = slice.iter().map(|t| t.input_tokens as f64).sum::<f64>() / n;
            let avg_eff = slice
                .iter()
                .map(|t| effective_tokens(t.input_tokens, t.cached_tokens, t.output_tokens))
                .sum::<f64>()
                / n;
            let sum_in: u64 = slice.iter().map(|t| t.input_tokens).sum();
            let sum_cache: u64 = slice.iter().map(|t| t.cached_tokens).sum();
            let denom = sum_in.saturating_add(sum_cache);
            let hit = if denom > 0 {
                (sum_cache as f64 / denom as f64) * 100.0
            } else {
                0.0
            };
            (avg_in, avg_eff, hit)
        };

        let (bi, be, bh) = avg_stats(&before);
        let (ai, ae, ah) = avg_stats(&after);
        before_in_sum += bi;
        after_in_sum += ai;
        before_eff_sum += be;
        after_eff_sum += ae;
        before_hit_sum += bh;
        after_hit_sum += ah;
    }

    if evaluated == 0 {
        return None;
    }
    let n = evaluated as f64;
    let avg_bi = before_in_sum / n;
    let avg_ai = after_in_sum / n;
    let avg_be = before_eff_sum / n;
    let avg_ae = after_eff_sum / n;
    let in_delta = if avg_bi > 0.0 {
        round1(((avg_ai - avg_bi) / avg_bi) * 100.0)
    } else {
        0.0
    };
    let eff_delta = if avg_be > 0.0 {
        round1(((avg_ae - avg_be) / avg_be) * 100.0)
    } else {
        0.0
    };

    Some(CompactionImpactSummary {
        evaluated_compactions: evaluated,
        avg_input_before: round1(avg_bi),
        avg_input_after: round1(avg_ai),
        input_delta_pct: in_delta,
        avg_effective_before: round1(avg_be),
        avg_effective_after: round1(avg_ae),
        effective_delta_pct: eff_delta,
        avg_cache_hit_before_pct: round1(before_hit_sum / n),
        avg_cache_hit_after_pct: round1(after_hit_sum / n),
    })
}

#[derive(Default)]
struct SpaceBackendAcc {
    total_ops: u64,
    begin_count: u64,
    warm_hits: u64,
    cold_spawns: u64,
    warm_begin_ms: Vec<u64>,
    cold_begin_ms: Vec<u64>,
    land_count: u64,
    land_ok: u64,
    land_conflicts: u64,
    land_ms: Vec<u64>,
    slots_recycled: u64,
    dirty_preserved: u64,
    path_overlaps: u64,
    contract_overlaps: u64,
    symbol_conflicts: u64,
    public_deltas: u64,
}

#[derive(Default)]
struct SpaceOpAcc {
    count: u64,
    ok: u64,
    conflicts: u64,
    dirty_preserved: u64,
    errors: u64,
    durations: Vec<u64>,
}

fn read_spaces(conn: &Connection, since_ms: i64) -> SpaceReportSummary {
    let mut total = 0u64;
    let mut by_backend: BTreeMap<String, SpaceBackendAcc> = BTreeMap::new();
    let mut by_op: BTreeMap<(String, String), SpaceOpAcc> = BTreeMap::new();
    let mut recent: Vec<SpaceTimelineEntry> = Vec::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT backend, operation, origin, tx_id, duration_ms, reused_warm_slot, outcome,
                files_changed, path_overlaps, contract_overlaps, symbol_conflicts,
                public_deltas, slot_recycled, created_at_ms
         FROM space_audit_events
         WHERE created_at_ms >= ?1
         ORDER BY created_at_ms DESC",
    ) {
        if let Ok(mut rows) = stmt.query(params![since_ms]) {
            while let Ok(Some(row)) = rows.next() {
                let backend: String = row.get(0).unwrap_or_else(|_| "kite_space".to_string());
                let operation: String = row.get(1).unwrap_or_default();
                let origin: String = row.get(2).unwrap_or_else(|_| "unknown".to_string());
                let tx_id: Option<String> = row.get(3).ok().flatten();
                let dur = row.get::<_, i64>(4).unwrap_or(0).max(0) as u64;
                let warm = row.get::<_, Option<i64>>(5).ok().flatten().map(|v| v != 0);
                let outcome: String = row.get(6).unwrap_or_else(|_| "ok".to_string());
                let files_changed = row.get::<_, i64>(7).unwrap_or(0).max(0) as u64;
                let path_ov = row.get::<_, i64>(8).unwrap_or(0).max(0) as u64;
                let contract_ov = row.get::<_, i64>(9).unwrap_or(0).max(0) as u64;
                let sym_conf = row.get::<_, i64>(10).unwrap_or(0).max(0) as u64;
                let pub_deltas = row.get::<_, i64>(11).unwrap_or(0).max(0) as u64;
                let recycled = row.get::<_, Option<i64>>(12).ok().flatten().map(|v| v != 0);
                let created_ms: i64 = row.get(13).unwrap_or(0);

                total += 1;

                let b = by_backend.entry(backend.clone()).or_default();
                b.total_ops += 1;
                b.path_overlaps = b.path_overlaps.saturating_add(path_ov);
                b.contract_overlaps = b.contract_overlaps.saturating_add(contract_ov);
                b.symbol_conflicts = b.symbol_conflicts.saturating_add(sym_conf);
                b.public_deltas = b.public_deltas.saturating_add(pub_deltas);
                if recycled == Some(true) {
                    b.slots_recycled += 1;
                }
                if outcome == "dirty_preserved" {
                    b.dirty_preserved += 1;
                }
                if operation == "begin" {
                    b.begin_count += 1;
                    match warm {
                        Some(true) => {
                            b.warm_hits += 1;
                            b.warm_begin_ms.push(dur);
                        }
                        Some(false) => {
                            b.cold_spawns += 1;
                            b.cold_begin_ms.push(dur);
                        }
                        None => {}
                    }
                } else if operation == "land" {
                    b.land_count += 1;
                    b.land_ms.push(dur);
                    if outcome == "ok" {
                        b.land_ok += 1;
                    } else if outcome == "conflict" {
                        b.land_conflicts += 1;
                    }
                }

                let o = by_op.entry((backend.clone(), operation.clone())).or_default();
                o.count += 1;
                o.durations.push(dur);
                match outcome.as_str() {
                    "ok" | "noop" => o.ok += 1,
                    "conflict" => o.conflicts += 1,
                    "dirty_preserved" => o.dirty_preserved += 1,
                    _ => o.errors += 1,
                }

                if recent.len() < RECENT_TIMELINE_LIMIT {
                    recent.push(SpaceTimelineEntry {
                        created_at_ms: created_ms,
                        backend,
                        operation,
                        origin,
                        tx_id,
                        duration_ms: dur,
                        reused_warm_slot: warm,
                        outcome,
                        files_changed,
                        symbol_conflicts: sym_conf,
                    });
                }
            }
        }
    }

    let backends: Vec<SpaceBackendSummary> = by_backend
        .into_iter()
        .map(|(backend, mut b)| {
            b.warm_begin_ms.sort_unstable();
            b.cold_begin_ms.sort_unstable();
            b.land_ms.sort_unstable();
            let hit_den = b.warm_hits + b.cold_spawns;
            let warm_hit_rate_pct = if hit_den > 0 {
                Some(round1((b.warm_hits as f64 / hit_den as f64) * 100.0))
            } else {
                None
            };
            SpaceBackendSummary {
                backend,
                total_ops: b.total_ops,
                begin_count: b.begin_count,
                warm_hits: b.warm_hits,
                cold_spawns: b.cold_spawns,
                warm_hit_rate_pct,
                warm_begin_p50_ms: percentile_u64(&b.warm_begin_ms, 0.50),
                cold_begin_p50_ms: percentile_u64(&b.cold_begin_ms, 0.50),
                land_count: b.land_count,
                land_ok: b.land_ok,
                land_conflicts: b.land_conflicts,
                land_p50_ms: percentile_u64(&b.land_ms, 0.50),
                land_p95_ms: percentile_u64(&b.land_ms, 0.95),
                slots_recycled: b.slots_recycled,
                dirty_preserved: b.dirty_preserved,
                path_overlaps_caught: b.path_overlaps,
                contract_overlaps_caught: b.contract_overlaps,
                symbol_conflicts_caught: b.symbol_conflicts,
                public_deltas_emitted: b.public_deltas,
            }
        })
        .collect();

    let operations: Vec<SpaceOpLatencyRow> = by_op
        .into_iter()
        .map(|((backend, operation), mut o)| {
            o.durations.sort_unstable();
            SpaceOpLatencyRow {
                backend,
                operation,
                count: o.count,
                ok: o.ok,
                conflicts: o.conflicts,
                dirty_preserved: o.dirty_preserved,
                errors: o.errors,
                p50_ms: percentile_u64(&o.durations, 0.50).unwrap_or(0),
                p95_ms: percentile_u64(&o.durations, 0.95).unwrap_or(0),
                max_ms: o.durations.last().copied().unwrap_or(0),
            }
        })
        .collect();

    SpaceReportSummary {
        total_events: total,
        backends,
        operations,
        recent,
    }
}
