//! Read-only multi-DB reader & real quota calibration math across `kite.sqlite` and `ctx.db`.

use crate::audit_telemetry::report_types::{
    ConsumptionSummary, OriginConsumptionRow, ProviderConsumptionRow, QuotaWindowSummary,
};
use crate::audit_telemetry::store::open_readonly;
use rusqlite::{params, Connection};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

pub fn round1(v: f64) -> f64 {
    if v.is_finite() {
        (v * 10.0).round() / 10.0
    } else {
        0.0
    }
}

pub fn round2(v: f64) -> f64 {
    if v.is_finite() {
        (v * 100.0).round() / 100.0
    } else {
        0.0
    }
}

pub fn effective_tokens(input: u64, cached: u64, output: u64) -> f64 {
    (input as f64) + (cached as f64 * 0.1) + (output as f64 * 5.0)
}

pub fn canonical_provider(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "claude" | "claude-code" | "claude_code" | "anthropic" => "claude".to_string(),
        "antigravity" | "agy" => "antigravity".to_string(),
        "codex" | "openai" => "codex".to_string(),
        "gemini" | "gemini-cli" | "google" => "gemini".to_string(),
        "cursor" => "cursor".to_string(),
        "opencode" | "open-code" | "open_code" | "opencode2" => "opencode".to_string(),
        "grok" | "xai" => "grok".to_string(),
        "droid" => "droid".to_string(),
        "copilot" | "github-copilot" => "copilot".to_string(),
        "deepseek" => "deepseek".to_string(),
        "qoder" => "qoder".to_string(),
        "" | "unknown" | "default" | "local" | "none" | "kite" | "kite-ctx" | "kite_ctx"
        | "powershell" | "pwsh" | "bash" | "cmd" | "shell" | "cli" | "runtime" | "mcp" => {
            "unknown".to_string()
        }
        other => other.to_string(),
    }
}

#[derive(Debug, Clone)]
pub(crate) struct ThreadTurnSample {
    pub finished_at_unix_ms: i64,
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
}

#[derive(Debug, Default)]
struct ProviderAcc {
    turns: u64,
    exact_turns: u64,
    estimated_turns: u64,
    threads: HashSet<String>,
    input_tokens: u64,
    cached_tokens: u64,
    output_tokens: u64,
    total_tokens: u64,
    effective_tokens: f64,
    cost_usd: f64,
    duration_ms: u64,
    attributed_quota_pct: f64,
    attributed_turns: u64,
    exact_attributed_turns: u64,
    attributed_effective_tokens: f64,
}

#[derive(Debug, Default)]
struct OriginAcc {
    turns: u64,
    threads: HashSet<String>,
    input_tokens: u64,
    cached_tokens: u64,
    total_tokens: u64,
    effective_tokens: f64,
    attributed_quota_pct: f64,
}

pub(crate) struct KiteConsumptionRaw {
    pub summary: ConsumptionSummary,
    pub calibration_inputs: HashMap<String, ProviderCalInput>,
    pub turns_by_thread: HashMap<String, Vec<ThreadTurnSample>>,
}

#[derive(Debug, Default, Clone)]
pub(crate) struct ProviderCalInput {
    pub delta_windows: u64,
    pub attributed_turns: u64,
    pub exact_attributed_turns: u64,
    pub attributed_quota_pct: f64,
    pub total_effective_tokens: f64,
    pub attributed_effective_tokens: f64,
}

pub(crate) fn empty_consumption() -> KiteConsumptionRaw {
    KiteConsumptionRaw {
        summary: ConsumptionSummary {
            total_turns: 0,
            exact_turns: 0,
            estimated_turns: 0,
            total_threads: 0,
            input_tokens: 0,
            cached_tokens: 0,
            output_tokens: 0,
            total_tokens: 0,
            effective_tokens: 0.0,
            cache_hit_pct: 0.0,
            cost_usd: 0.0,
            total_duration_ms: 0,
            total_attributed_quota_pct: 0.0,
            total_raw_quota_delta_pct: 0.0,
            autonomous_effective_share_pct: 0.0,
            providers: Vec::new(),
            origins: Vec::new(),
        },
        calibration_inputs: HashMap::new(),
        turns_by_thread: HashMap::new(),
    }
}

pub(crate) fn read_kite_consumption(
    kite_db: Option<&Path>,
    since_ms: i64,
    provider_filter: Option<&str>,
) -> (bool, KiteConsumptionRaw) {
    let Some(path) = kite_db else {
        return (false, empty_consumption());
    };
    let Ok(conn) = open_readonly(path) else {
        return (false, empty_consumption());
    };
    let raw = read_kite_consumption_from_conn(&conn, since_ms, provider_filter);
    (true, raw)
}

fn read_kite_consumption_from_conn(
    conn: &Connection,
    since_ms: i64,
    provider_filter: Option<&str>,
) -> KiteConsumptionRaw {
    let filter_canon = provider_filter.map(canonical_provider);

    let mut providers_acc: BTreeMap<String, ProviderAcc> = BTreeMap::new();
    let mut origins_acc: BTreeMap<String, OriginAcc> = BTreeMap::new();
    let mut all_threads: HashSet<String> = HashSet::new();
    let mut turns_by_thread: HashMap<String, Vec<ThreadTurnSample>> = HashMap::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT thread_id, origin, provider, input_tokens, output_tokens, cached_tokens,
                total_tokens, cost_usd, duration_ms, is_estimated, quota_delta_pct,
                finished_at_unix_ms
         FROM turn_usage_ledger
         WHERE finished_at_unix_ms >= ?1
         ORDER BY finished_at_unix_ms ASC",
    ) {
        if let Ok(mut rows) = stmt.query(params![since_ms]) {
            while let Ok(Some(row)) = rows.next() {
                let thread_id: String = row.get(0).unwrap_or_default();
                let origin_raw: String = row.get(1).unwrap_or_else(|_| "manual".to_string());
                let prov_raw: String = row.get(2).unwrap_or_else(|_| "unknown".to_string());
                let provider = canonical_provider(&prov_raw);
                if let Some(ref f) = filter_canon {
                    if &provider != f {
                        continue;
                    }
                }
                let input = row.get::<_, i64>(3).unwrap_or(0).max(0) as u64;
                let output = row.get::<_, i64>(4).unwrap_or(0).max(0) as u64;
                let cached = row.get::<_, i64>(5).unwrap_or(0).max(0) as u64;
                let total = row
                    .get::<_, i64>(6)
                    .unwrap_or(0)
                    .max(0) as u64;
                let total = if total > 0 {
                    total
                } else {
                    input.saturating_add(output).saturating_add(cached)
                };
                let cost = row.get::<_, f64>(7).unwrap_or(0.0);
                let cost = if cost.is_finite() && cost > 0.0 { cost } else { 0.0 };
                let dur = row.get::<_, i64>(8).unwrap_or(0).max(0) as u64;
                let is_est = row.get::<_, i64>(9).unwrap_or(0) != 0;
                let qdelta = row.get::<_, f64>(10).unwrap_or(0.0);
                let qdelta = if qdelta.is_finite() && qdelta > 0.0 {
                    qdelta
                } else {
                    0.0
                };
                let finished_ms: i64 = row.get(11).unwrap_or(0);
                let eff = effective_tokens(input, cached, output);

                if !thread_id.is_empty() {
                    all_threads.insert(thread_id.clone());
                    turns_by_thread
                        .entry(thread_id.clone())
                        .or_default()
                        .push(ThreadTurnSample {
                            finished_at_unix_ms: finished_ms,
                            input_tokens: input,
                            cached_tokens: cached,
                            output_tokens: output,
                        });
                }

                let p = providers_acc.entry(provider).or_default();
                p.turns += 1;
                if is_est {
                    p.estimated_turns += 1;
                } else {
                    p.exact_turns += 1;
                }
                if !thread_id.is_empty() {
                    p.threads.insert(thread_id.clone());
                }
                p.input_tokens = p.input_tokens.saturating_add(input);
                p.cached_tokens = p.cached_tokens.saturating_add(cached);
                p.output_tokens = p.output_tokens.saturating_add(output);
                p.total_tokens = p.total_tokens.saturating_add(total);
                p.effective_tokens += eff;
                p.cost_usd += cost;
                p.duration_ms = p.duration_ms.saturating_add(dur);
                if qdelta > 0.0 {
                    p.attributed_quota_pct += qdelta;
                    p.attributed_turns += 1;
                    if !is_est {
                        p.exact_attributed_turns += 1;
                    }
                    p.attributed_effective_tokens += eff;
                }

                let origin = if origin_raw.trim().is_empty() {
                    "manual".to_string()
                } else {
                    origin_raw.trim().to_ascii_lowercase()
                };
                let o = origins_acc.entry(origin).or_default();
                o.turns += 1;
                if !thread_id.is_empty() {
                    o.threads.insert(thread_id);
                }
                o.input_tokens = o.input_tokens.saturating_add(input);
                o.cached_tokens = o.cached_tokens.saturating_add(cached);
                o.total_tokens = o.total_tokens.saturating_add(total);
                o.effective_tokens += eff;
                o.attributed_quota_pct += qdelta;
            }
        }
    }

    // Read observed raw quota drops from quota_delta_ledger per (provider, window_name).
    let mut windows_by_provider: HashMap<String, BTreeMap<String, QuotaWindowSummary>> =
        HashMap::new();
    let mut raw_delta_by_provider: HashMap<String, f64> = HashMap::new();
    let mut attributed_events_by_provider: HashMap<String, u64> = HashMap::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT provider, window_name, delta_pct, attributed_runs
         FROM quota_delta_ledger
         WHERE curr_poll_ms >= ?1 AND delta_pct > 0.0",
    ) {
        if let Ok(mut rows) = stmt.query(params![since_ms]) {
            while let Ok(Some(row)) = rows.next() {
                let prov_raw: String = row.get(0).unwrap_or_default();
                let provider = canonical_provider(&prov_raw);
                if let Some(ref f) = filter_canon {
                    if &provider != f {
                        continue;
                    }
                }
                let win_name: String = row.get(1).unwrap_or_else(|_| "primary".to_string());
                let delta = row.get::<_, f64>(2).unwrap_or(0.0);
                if !delta.is_finite() || delta <= 0.0 {
                    continue;
                }
                let attr_runs = row.get::<_, i64>(3).unwrap_or(0).max(0) as u64;

                *raw_delta_by_provider.entry(provider.clone()).or_insert(0.0) += delta;
                if attr_runs > 0 {
                    *attributed_events_by_provider
                        .entry(provider.clone())
                        .or_insert(0) += 1;
                }
                let wmap = windows_by_provider.entry(provider.clone()).or_default();
                let entry = wmap.entry(win_name.clone()).or_insert(QuotaWindowSummary {
                    window_name: win_name,
                    delta_events: 0,
                    attributed_events: 0,
                    raw_delta_pct: 0.0,
                });
                entry.delta_events += 1;
                if attr_runs > 0 {
                    entry.attributed_events += 1;
                }
                entry.raw_delta_pct = round2(entry.raw_delta_pct + delta);

                providers_acc.entry(provider).or_default();
            }
        }
    }

    let mut total_turns = 0u64;
    let mut exact_turns = 0u64;
    let mut estimated_turns = 0u64;
    let mut total_input = 0u64;
    let mut total_cached = 0u64;
    let mut total_output = 0u64;
    let mut total_tokens = 0u64;
    let mut total_effective = 0.0f64;
    let mut total_cost = 0.0f64;
    let mut total_dur = 0u64;
    let mut total_attr_quota = 0.0f64;
    let mut total_raw_quota = 0.0f64;

    let mut provider_rows = Vec::with_capacity(providers_acc.len());
    let mut calibration_inputs: HashMap<String, ProviderCalInput> = HashMap::new();

    for (prov, acc) in providers_acc {
        total_turns += acc.turns;
        exact_turns += acc.exact_turns;
        estimated_turns += acc.estimated_turns;
        total_input = total_input.saturating_add(acc.input_tokens);
        total_cached = total_cached.saturating_add(acc.cached_tokens);
        total_output = total_output.saturating_add(acc.output_tokens);
        total_tokens = total_tokens.saturating_add(acc.total_tokens);
        total_effective += acc.effective_tokens;
        total_cost += acc.cost_usd;
        total_dur = total_dur.saturating_add(acc.duration_ms);
        total_attr_quota += acc.attributed_quota_pct;

        let raw_q = raw_delta_by_provider.get(&prov).copied().unwrap_or(0.0);
        total_raw_quota += raw_q;
        let unattr_q = (raw_q - acc.attributed_quota_pct).max(0.0);
        let prompt_den = acc.input_tokens.saturating_add(acc.cached_tokens);
        let cache_pct = if prompt_den > 0 {
            round1((acc.cached_tokens as f64 / prompt_den as f64) * 100.0)
        } else {
            0.0
        };
        let wins: Vec<QuotaWindowSummary> = windows_by_provider
            .remove(&prov)
            .map(|m| m.into_values().collect())
            .unwrap_or_default();

        calibration_inputs.insert(
            prov.clone(),
            ProviderCalInput {
                delta_windows: attributed_events_by_provider.get(&prov).copied().unwrap_or(0),
                attributed_turns: acc.attributed_turns,
                exact_attributed_turns: acc.exact_attributed_turns,
                attributed_quota_pct: acc.attributed_quota_pct,
                total_effective_tokens: acc.effective_tokens,
                attributed_effective_tokens: acc.attributed_effective_tokens,
            },
        );

        provider_rows.push(ProviderConsumptionRow {
            provider: prov,
            turns: acc.turns,
            exact_turns: acc.exact_turns,
            estimated_turns: acc.estimated_turns,
            threads: acc.threads.len() as u64,
            input_tokens: acc.input_tokens,
            cached_tokens: acc.cached_tokens,
            output_tokens: acc.output_tokens,
            total_tokens: acc.total_tokens,
            effective_tokens: round1(acc.effective_tokens),
            cache_hit_pct: cache_pct,
            cost_usd: round2(acc.cost_usd),
            duration_ms: acc.duration_ms,
            attributed_quota_pct: round2(acc.attributed_quota_pct),
            raw_quota_delta_pct: round2(raw_q),
            unattributed_quota_pct: round2(unattr_q),
            quota_windows: wins,
        });
    }
    provider_rows.sort_by(|a, b| {
        b.effective_tokens
            .partial_cmp(&a.effective_tokens)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let mut autonomous_eff = 0.0f64;
    let mut origin_rows = Vec::with_capacity(origins_acc.len());
    for (origin, acc) in origins_acc {
        if origin != "manual" {
            autonomous_eff += acc.effective_tokens;
        }
        let share = if total_effective > 0.0 {
            round1((acc.effective_tokens / total_effective) * 100.0)
        } else {
            0.0
        };
        let prompt_den = acc.input_tokens.saturating_add(acc.cached_tokens);
        let cache_pct = if prompt_den > 0 {
            round1((acc.cached_tokens as f64 / prompt_den as f64) * 100.0)
        } else {
            0.0
        };
        let threads_n = acc.threads.len() as u64;
        let avg_t = if threads_n > 0 {
            round2(acc.turns as f64 / threads_n as f64)
        } else {
            0.0
        };
        origin_rows.push(OriginConsumptionRow {
            origin,
            turns: acc.turns,
            threads: threads_n,
            total_tokens: acc.total_tokens,
            effective_tokens: round1(acc.effective_tokens),
            share_of_effective_pct: share,
            attributed_quota_pct: round2(acc.attributed_quota_pct),
            cache_hit_pct: cache_pct,
            avg_turns_per_thread: avg_t,
        });
    }
    origin_rows.sort_by(|a, b| {
        b.effective_tokens
            .partial_cmp(&a.effective_tokens)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let total_prompt = total_input.saturating_add(total_cached);
    let overall_cache_pct = if total_prompt > 0 {
        round1((total_cached as f64 / total_prompt as f64) * 100.0)
    } else {
        0.0
    };
    let auto_share_pct = if total_effective > 0.0 {
        round1((autonomous_eff / total_effective) * 100.0)
    } else {
        0.0
    };

    KiteConsumptionRaw {
        summary: ConsumptionSummary {
            total_turns,
            exact_turns,
            estimated_turns,
            total_threads: all_threads.len() as u64,
            input_tokens: total_input,
            cached_tokens: total_cached,
            output_tokens: total_output,
            total_tokens,
            effective_tokens: round1(total_effective),
            cache_hit_pct: overall_cache_pct,
            cost_usd: round2(total_cost),
            total_duration_ms: total_dur,
            total_attributed_quota_pct: round2(total_attr_quota),
            total_raw_quota_delta_pct: round2(total_raw_quota),
            autonomous_effective_share_pct: auto_share_pct,
            providers: provider_rows,
            origins: origin_rows,
        },
        calibration_inputs,
        turns_by_thread,
    }
}
