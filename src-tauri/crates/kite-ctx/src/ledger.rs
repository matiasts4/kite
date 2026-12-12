use std::collections::BTreeMap;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::store::{now_unix_secs, ContextStore};

/// Mechanism overhead category for internal `kite-ctx` LLM/control invocations.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MechanismOverheadKind {
    Proposer,
    LoopJudge,
    NudgeWriter,
}

impl MechanismOverheadKind {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Proposer => "proposer",
            Self::LoopJudge => "loop_judge",
            Self::NudgeWriter => "nudge_writer",
        }
    }
}

/// Input record captured whenever `kite-ctx` compresses, deduplicates, or reuses context.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LedgerEventInput {
    pub session_id: String,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub category: String,
    pub command_or_tool: String,
    pub raw_tokens: usize,
    pub compressed_tokens: usize,
    pub cache_hit: bool,
    pub overhead_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct TotalsSummary {
    pub requests: usize,
    pub raw_tokens: usize,
    pub compressed_tokens: usize,
    pub tokens_saved: usize,
    pub savings_percent: f64,
    pub cache_hits: usize,
    pub cache_hit_rate: f64,
    pub estimated_usd_saved: f64,
    #[serde(default)]
    pub weighted_usd_saved: f64,
    #[serde(default)]
    pub gross_tokens_saved: usize,
    #[serde(default)]
    pub ccr_retrieved_tokens: usize,
    #[serde(default)]
    pub ccr_retrieve_calls: usize,
    #[serde(default)]
    pub effective_tokens: f64,
    #[serde(default)]
    pub mechanism_overhead_tokens: usize,
    #[serde(default)]
    pub mechanism_overhead_frac: f64,
    #[serde(default)]
    pub fallback_priced_sessions: usize,
    #[serde(default)]
    pub overhead_by_kind: BTreeMap<String, usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct AgentBreakdown {
    pub agent: String,
    pub requests: usize,
    pub tokens_saved: usize,
    pub savings_percent: f64,
    pub cache_hits: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ModelBreakdown {
    pub model: String,
    pub requests: usize,
    pub tokens_saved: usize,
    pub savings_usd: f64,
    pub savings_percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CategoryBreakdown {
    pub category: String,
    pub requests: usize,
    pub tokens_saved: usize,
    pub savings_percent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FeatureBreakdown {
    pub feature: String,
    pub category: String,
    pub requests: usize,
    pub raw_tokens: usize,
    pub compressed_tokens: usize,
    pub tokens_saved: usize,
    pub savings_percent: f64,
    pub cache_hits: usize,
    pub avg_overhead_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct QuotaPreservation {
    pub saved_tokens_30d: usize,
    pub pro_equivalent_pct: f64,
    pub tier_5x_pct: f64,
    pub tier_20x_pct: f64,
}

/// Complete telemetry snapshot consumed by both `kite ctx stats --json` and Kite Desktop UI.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct MonitorSnapshot {
    pub ok: bool,
    pub engine_version: String,
    pub db_path: Option<String>,
    pub active_session_id: Option<String>,
    pub lifetime: TotalsSummary,
    pub session: TotalsSummary,
    pub agents: Vec<AgentBreakdown>,
    pub models: Vec<ModelBreakdown>,
    pub categories: Vec<CategoryBreakdown>,
    #[serde(default)]
    pub features: Vec<FeatureBreakdown>,
    #[serde(default)]
    pub discovery: crate::discover::DiscoverySummary,
    pub recent_sparkline: Vec<usize>,
    pub avg_overhead_ms: f64,
    pub ccr_entries: usize,
    pub shared_entries: usize,
    pub read_records: usize,
    #[serde(default)]
    pub ccr_retrieve_calls: usize,
    #[serde(default)]
    pub ccr_retrieve_tokens: usize,
    #[serde(default)]
    pub kv_sessions: usize,
    #[serde(default)]
    pub kv_prefix_hits: usize,
    #[serde(default)]
    pub tool_cache_entries: usize,
    #[serde(default)]
    pub audit: crate::audit::PromptAuditSummary,
    #[serde(default)]
    pub benchmark: crate::benchmark::BenchmarkSummary,
    #[serde(default)]
    pub browser_cost: crate::browser_cost::BrowserCostSummary,
    pub quota_preservation: QuotaPreservation,
}

/// Persistent SQLite token-savings & quota telemetry ledger.
#[derive(Clone)]
pub struct SavingsLedger {
    store: ContextStore,
}

impl SavingsLedger {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    /// Record a single context optimization or cache-reuse event.
    pub fn record(&self, event: &LedgerEventInput) -> Result<()> {
        let tokens_saved = event.raw_tokens.saturating_sub(event.compressed_tokens);
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO ledger_events (
                    session_id, agent, provider, model, category, command_or_tool,
                    raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                params![
                    event.session_id,
                    event.agent,
                    event.provider,
                    event.model,
                    event.category,
                    event.command_or_tool,
                    event.raw_tokens as i64,
                    event.compressed_tokens as i64,
                    tokens_saved as i64,
                    i64::from(event.cache_hit),
                    event.overhead_ms as i64,
                    now
                ],
            )?;
            Ok(())
        })?;
        self.store.notify_savings_recorded();
        Ok(())
    }

    /// Record mechanism overhead (e.g. proposer, loop judge, nudge writer) so net savings stay honest.
    #[allow(clippy::too_many_arguments)]
    pub fn record_mechanism_overhead(
        &self,
        session_id: &str,
        agent: &str,
        provider: &str,
        model: &str,
        kind: MechanismOverheadKind,
        effective_tokens: f64,
        raw_tokens: usize,
        overhead_ms: u64,
    ) -> Result<()> {
        let now = now_unix_secs();
        let kind_str = kind.as_str();
        let command_or_tool = format!("overhead:{kind_str}");
        let safe_effective = if effective_tokens.is_finite() && effective_tokens >= 0.0 {
            effective_tokens
        } else {
            0.0
        };
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO ledger_events (
                    session_id, agent, provider, model, category, command_or_tool,
                    raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms,
                    effective_tokens, overhead_kind, created_at
                ) VALUES (?1, ?2, ?3, ?4, 'overhead', ?5, ?6, ?7, 0, 0, ?8, ?9, ?10, ?11)",
                params![
                    session_id,
                    agent,
                    provider,
                    model,
                    command_or_tool,
                    raw_tokens as i64,
                    raw_tokens as i64,
                    overhead_ms as i64,
                    safe_effective,
                    kind_str,
                    now
                ],
            )?;
            Ok(())
        })?;
        self.store.notify_savings_recorded();
        Ok(())
    }

    pub fn reset(&self) -> Result<()> {
        self.store.with_conn(|conn| {
            conn.execute("DELETE FROM ledger_events", [])?;
            conn.execute("DELETE FROM browser_cost_runs", [])?;
            Ok(())
        })?;
        self.store.notify_savings_recorded();
        Ok(())
    }

    /// Build a complete telemetry snapshot across lifetime and active session.
    pub fn snapshot(&self, session_filter: Option<&str>) -> Result<MonitorSnapshot> {
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            let resolved_session: Option<String> = match session_filter {
                Some(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
                _ => conn
                    .query_row(
                        "SELECT session_id FROM ledger_events ORDER BY id DESC LIMIT 1",
                        [],
                        |r| r.get(0),
                    )
                    .ok(),
            };

            let lifetime = query_totals(conn, None)?;
            let session = match resolved_session.as_deref() {
                Some(sid) => query_totals(conn, Some(sid))?,
                None => empty_totals(),
            };

            let agents = query_agents(conn, resolved_session.as_deref())?;
            let models = query_models(conn)?;
            let categories = query_categories(conn)?;
            let features = query_features(conn)?;

            let mut spark_stmt = conn.prepare(
                "SELECT CASE WHEN category IN ('ccr', 'overhead') THEN 0 ELSE tokens_saved END
                 FROM ledger_events ORDER BY id DESC LIMIT 24",
            )?;
            let mut spark_rows = spark_stmt.query([])?;
            let mut recent_sparkline = Vec::new();
            while let Some(r) = spark_rows.next()? {
                recent_sparkline.push(r.get::<_, i64>(0)?.max(0) as usize);
            }
            recent_sparkline.reverse();

            let avg_overhead_ms: f64 = conn.query_row(
                "SELECT COALESCE(AVG(overhead_ms), 0.0) FROM ledger_events",
                [],
                |r| r.get(0),
            )?;

            let ccr_entries: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM ccr_entries WHERE expires_at > ?1",
                    params![now],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0) as usize;
            let shared_entries: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM shared_entries WHERE expires_at > ?1",
                    params![now],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0) as usize;
            let read_records: usize = conn
                .query_row("SELECT COUNT(*) FROM read_records", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0) as usize;
            let kv_sessions: usize = conn
                .query_row("SELECT COUNT(*) FROM kv_sessions", [], |r| {
                    r.get::<_, i64>(0)
                })
                .unwrap_or(0) as usize;
            let kv_prefix_hits: usize = conn
                .query_row(
                    "SELECT COALESCE(SUM(prefix_hits), 0) FROM kv_sessions",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0)
                .max(0) as usize;
            let tool_cache_entries: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM tool_cache WHERE expires_at > ?1",
                    params![now],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0) as usize;

            let window_start = now - (30 * 86_400);
            let gross_30d: usize = conn
                .query_row(
                    "SELECT COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN tokens_saved ELSE 0 END), 0)
                     FROM ledger_events WHERE created_at >= ?1",
                    params![window_start],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0)
                .max(0) as usize;
            let ccr_cost_30d: usize = conn
                .query_row(
                    "SELECT COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0)
                     FROM ledger_events WHERE created_at >= ?1",
                    params![window_start],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0)
                .max(0) as usize;
            let overhead_cost_30d: usize = conn
                .query_row(
                    "SELECT COALESCE(SUM(CASE WHEN category = 'overhead' THEN CAST(ROUND(COALESCE(effective_tokens, CAST(raw_tokens AS REAL))) AS INTEGER) ELSE 0 END), 0)
                     FROM ledger_events WHERE created_at >= ?1",
                    params![window_start],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(0)
                .max(0) as usize;
            let saved_tokens_30d = gross_30d.saturating_sub(ccr_cost_30d + overhead_cost_30d);

            // Approximate monthly token quota capacity benchmarks per tier (in tokens).
            let quota_preservation = QuotaPreservation {
                saved_tokens_30d,
                pro_equivalent_pct: ((saved_tokens_30d as f64 / 5_000_000.0) * 100.0).min(100.0),
                tier_5x_pct: ((saved_tokens_30d as f64 / 25_000_000.0) * 100.0).min(100.0),
                tier_20x_pct: ((saved_tokens_30d as f64 / 100_000_000.0) * 100.0).min(100.0),
            };

            let browser_cost =
                crate::browser_cost::summary_with_conn(conn, resolved_session.as_deref(), 20)?;

            Ok(MonitorSnapshot {
                ok: true,
                engine_version: env!("CARGO_PKG_VERSION").to_string(),
                db_path: self
                    .store
                    .db_path()
                    .map(|p| p.to_string_lossy().into_owned()),
                active_session_id: resolved_session,
                ccr_retrieve_calls: lifetime.ccr_retrieve_calls,
                ccr_retrieve_tokens: lifetime.ccr_retrieved_tokens,
                lifetime,
                session,
                agents,
                models,
                categories,
                features,
                discovery: crate::discover::DiscoverySummary::default(),
                recent_sparkline,
                avg_overhead_ms,
                ccr_entries,
                shared_entries,
                read_records,
                kv_sessions,
                kv_prefix_hits,
                tool_cache_entries,
                audit: crate::audit::PromptAuditSummary::default(),
                benchmark: crate::benchmark::BenchmarkSummary::default(),
                browser_cost,
                quota_preservation,
            })
        })
    }
}

fn empty_totals() -> TotalsSummary {
    TotalsSummary {
        requests: 0,
        raw_tokens: 0,
        compressed_tokens: 0,
        tokens_saved: 0,
        savings_percent: 0.0,
        cache_hits: 0,
        cache_hit_rate: 0.0,
        estimated_usd_saved: 0.0,
        weighted_usd_saved: 0.0,
        gross_tokens_saved: 0,
        ccr_retrieved_tokens: 0,
        ccr_retrieve_calls: 0,
        effective_tokens: 0.0,
        mechanism_overhead_tokens: 0,
        mechanism_overhead_frac: 0.0,
        fallback_priced_sessions: 0,
        overhead_by_kind: BTreeMap::new(),
    }
}

fn estimate_usd_per_token_with_conn(conn: &rusqlite::Connection, model: &str) -> f64 {
    crate::pricing::resolve_input_usd_rates_with_conn(conn, model).0
}

fn query_totals(conn: &rusqlite::Connection, session_id: Option<&str>) -> Result<TotalsSummary> {
    let (sql, param_val): (&str, Option<&str>) = match session_id {
        Some(sid) => (
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN raw_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'overhead' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') AND cache_hit != 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'overhead' THEN COALESCE(effective_tokens, CAST(raw_tokens AS REAL)) ELSE 0.0 END), 0.0),
                COALESCE(SUM(COALESCE(effective_tokens, 0.0)), 0.0)
             FROM ledger_events WHERE session_id = ?1",
            Some(sid),
        ),
        None => (
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN raw_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'overhead' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') AND cache_hit != 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'overhead' THEN COALESCE(effective_tokens, CAST(raw_tokens AS REAL)) ELSE 0.0 END), 0.0),
                COALESCE(SUM(COALESCE(effective_tokens, 0.0)), 0.0)
             FROM ledger_events",
            None,
        ),
    };

    let row_mapper = |r: &rusqlite::Row| {
        Ok((
            r.get::<_, i64>(0)?.max(0) as usize,
            r.get::<_, i64>(1)?.max(0) as usize,
            r.get::<_, i64>(2)?.max(0) as usize,
            r.get::<_, i64>(3)?.max(0) as usize,
            r.get::<_, i64>(4)?.max(0) as usize,
            r.get::<_, i64>(5)?.max(0) as usize,
            r.get::<_, i64>(6)?.max(0) as usize,
            r.get::<_, i64>(7)?.max(0) as usize,
            r.get::<_, f64>(8)?.max(0.0).round() as usize,
            r.get::<_, f64>(9)?.max(0.0),
        ))
    };

    let (
        requests,
        requests_non_ccr,
        raw_tokens,
        compressed_tokens,
        gross_tokens_saved,
        cache_hits,
        ccr_retrieve_calls,
        ccr_retrieved_tokens,
        mechanism_overhead_tokens,
        ledger_effective_tokens,
    ) = match param_val {
        Some(sid) => conn.query_row(sql, params![sid], row_mapper)?,
        None => conn.query_row(sql, [], row_mapper)?,
    };

    let (folded_effective_tokens, fallback_priced_sessions): (f64, usize) = match param_val {
        Some(sid) => conn
            .query_row(
                "SELECT
                    COALESCE(SUM(COALESCE(effective_tokens, 0.0)), 0.0),
                    COALESCE(SUM(CASE WHEN priced_by = 'fallback' THEN 1 ELSE 0 END), 0)
                 FROM folded_sessions WHERE session_id = ?1",
                params![sid],
                |r| Ok((r.get::<_, f64>(0)?.max(0.0), r.get::<_, i64>(1)?.max(0) as usize)),
            )
            .unwrap_or((0.0, 0)),
        None => conn
            .query_row(
                "SELECT
                    COALESCE(SUM(COALESCE(effective_tokens, 0.0)), 0.0),
                    COALESCE(SUM(CASE WHEN priced_by = 'fallback' THEN 1 ELSE 0 END), 0)
                 FROM folded_sessions",
                [],
                |r| Ok((r.get::<_, f64>(0)?.max(0.0), r.get::<_, i64>(1)?.max(0) as usize)),
            )
            .unwrap_or((0.0, 0)),
    };

    let mut overhead_by_kind: BTreeMap<String, usize> = BTreeMap::new();
    let kind_sql = if session_id.is_some() {
        "SELECT COALESCE(overhead_kind, 'unknown'),
                COALESCE(SUM(COALESCE(effective_tokens, CAST(raw_tokens AS REAL))), 0.0)
         FROM ledger_events
         WHERE category = 'overhead' AND session_id = ?1
         GROUP BY COALESCE(overhead_kind, 'unknown')"
    } else {
        "SELECT COALESCE(overhead_kind, 'unknown'),
                COALESCE(SUM(COALESCE(effective_tokens, CAST(raw_tokens AS REAL))), 0.0)
         FROM ledger_events
         WHERE category = 'overhead'
         GROUP BY COALESCE(overhead_kind, 'unknown')"
    };
    if let Ok(mut kind_stmt) = conn.prepare(kind_sql) {
        let mut kind_rows = match param_val {
            Some(sid) => kind_stmt.query(params![sid])?,
            None => kind_stmt.query([])?,
        };
        while let Some(r) = kind_rows.next()? {
            let kind: String = r.get(0)?;
            let toks = r.get::<_, f64>(1)?.max(0.0).round() as usize;
            if toks > 0 {
                overhead_by_kind.insert(kind, toks);
            }
        }
    }

    let tokens_saved =
        gross_tokens_saved.saturating_sub(ccr_retrieved_tokens + mechanism_overhead_tokens);
    let effective_tokens = ledger_effective_tokens + folded_effective_tokens;
    let mechanism_overhead_frac = if gross_tokens_saved > 0 {
        mechanism_overhead_tokens as f64 / gross_tokens_saved as f64
    } else if mechanism_overhead_tokens > 0 {
        1.0
    } else {
        0.0
    };

    // Estimate net USD per model cleanly (gross savings minus CCR retrieval & mechanism overhead cost).
    let model_sql = if session_id.is_some() {
        "SELECT model,
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'overhead' THEN CAST(ROUND(COALESCE(effective_tokens, CAST(raw_tokens AS REAL))) AS INTEGER) ELSE 0 END), 0)
         FROM ledger_events WHERE session_id = ?1 GROUP BY model"
    } else {
        "SELECT model,
                COALESCE(SUM(CASE WHEN category NOT IN ('ccr', 'overhead') THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'overhead' THEN CAST(ROUND(COALESCE(effective_tokens, CAST(raw_tokens AS REAL))) AS INTEGER) ELSE 0 END), 0)
         FROM ledger_events GROUP BY model"
    };
    let mut stmt = conn.prepare(model_sql)?;
    let mut usd = 0.0;
    let mut weighted_usd = 0.0;
    let mut rows = match param_val {
        Some(sid) => stmt.query(params![sid])?,
        None => stmt.query([])?,
    };
    while let Some(r) = rows.next()? {
        let model: String = r.get(0)?;
        let gross: i64 = r.get(1)?;
        let ccr_cost: i64 = r.get(2)?;
        let overhead_cost: i64 = r.get(3)?;
        let net = (gross - ccr_cost - overhead_cost).max(0) as f64;
        let (uncached_rate, weighted_rate) =
            crate::pricing::resolve_input_usd_rates_with_conn(conn, &model);
        usd += net * uncached_rate;
        weighted_usd += net * weighted_rate;
    }

    let savings_percent = if raw_tokens > 0 {
        (tokens_saved as f64 / raw_tokens as f64) * 100.0
    } else {
        0.0
    };
    let cache_hit_rate = if requests_non_ccr > 0 {
        (cache_hits as f64 / requests_non_ccr as f64) * 100.0
    } else {
        0.0
    };

    Ok(TotalsSummary {
        requests,
        raw_tokens,
        compressed_tokens,
        tokens_saved,
        savings_percent,
        cache_hits,
        cache_hit_rate,
        estimated_usd_saved: usd,
        weighted_usd_saved: weighted_usd,
        gross_tokens_saved,
        ccr_retrieved_tokens,
        ccr_retrieve_calls,
        effective_tokens,
        mechanism_overhead_tokens,
        mechanism_overhead_frac,
        fallback_priced_sessions,
        overhead_by_kind,
    })
}

fn query_agents(
    conn: &rusqlite::Connection,
    session_id: Option<&str>,
) -> Result<Vec<AgentBreakdown>> {
    let sql = if session_id.is_some() {
        "SELECT agent, COUNT(*),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN raw_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'ccr' AND cache_hit != 0 THEN 1 ELSE 0 END), 0)
         FROM ledger_events WHERE session_id = ?1 GROUP BY agent
         ORDER BY (COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0)) DESC"
    } else {
        "SELECT agent, COUNT(*),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN raw_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'ccr' AND cache_hit != 0 THEN 1 ELSE 0 END), 0)
         FROM ledger_events GROUP BY agent
         ORDER BY (COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0)) DESC"
    };
    let mut stmt = conn.prepare(sql)?;
    let mut rows = match session_id {
        Some(sid) => stmt.query(params![sid])?,
        None => stmt.query([])?,
    };
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let agent: String = r.get(0)?;
        let requests = r.get::<_, i64>(1)?.max(0) as usize;
        let raw = r.get::<_, i64>(2)?.max(0) as usize;
        let gross = r.get::<_, i64>(3)?.max(0) as usize;
        let ccr_cost = r.get::<_, i64>(4)?.max(0) as usize;
        let saved = gross.saturating_sub(ccr_cost);
        let cache_hits = r.get::<_, i64>(5)?.max(0) as usize;
        let savings_percent = if raw > 0 {
            (saved as f64 / raw as f64) * 100.0
        } else {
            0.0
        };
        out.push(AgentBreakdown {
            agent,
            requests,
            tokens_saved: saved,
            savings_percent,
            cache_hits,
        });
    }
    Ok(out)
}

fn query_models(conn: &rusqlite::Connection) -> Result<Vec<ModelBreakdown>> {
    let mut stmt = conn.prepare(
        "SELECT model, COUNT(*),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN raw_tokens ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0)
         FROM ledger_events GROUP BY model
         ORDER BY (COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0) - COALESCE(SUM(CASE WHEN category = 'ccr' THEN compressed_tokens ELSE 0 END), 0)) DESC",
    )?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let model: String = r.get(0)?;
        let requests = r.get::<_, i64>(1)?.max(0) as usize;
        let raw = r.get::<_, i64>(2)?.max(0) as usize;
        let gross = r.get::<_, i64>(3)?.max(0) as usize;
        let ccr_cost = r.get::<_, i64>(4)?.max(0) as usize;
        let saved = gross.saturating_sub(ccr_cost);
        let savings_usd = (saved as f64) * estimate_usd_per_token_with_conn(conn, &model);
        let savings_percent = if raw > 0 {
            (saved as f64 / raw as f64) * 100.0
        } else {
            0.0
        };
        out.push(ModelBreakdown {
            model,
            requests,
            tokens_saved: saved,
            savings_usd,
            savings_percent,
        });
    }
    Ok(out)
}

fn query_categories(conn: &rusqlite::Connection) -> Result<Vec<CategoryBreakdown>> {
    let mut stmt = conn.prepare(
        "SELECT category, COUNT(*),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN raw_tokens ELSE compressed_tokens END), 0),
                COALESCE(SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END), 0)
         FROM ledger_events GROUP BY category
         ORDER BY SUM(CASE WHEN category != 'ccr' THEN tokens_saved ELSE 0 END) DESC",
    )?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let category: String = r.get(0)?;
        let requests = r.get::<_, i64>(1)?.max(0) as usize;
        let raw = r.get::<_, i64>(2)?.max(0) as usize;
        let saved = r.get::<_, i64>(3)?.max(0) as usize;
        let savings_percent = if raw > 0 {
            (saved as f64 / raw as f64) * 100.0
        } else {
            0.0
        };
        out.push(CategoryBreakdown {
            category,
            requests,
            tokens_saved: saved,
            savings_percent,
        });
    }
    Ok(out)
}

pub fn normalize_feature_name(category: &str, command_or_tool: &str) -> String {
    let cat = category.trim();
    let tool = command_or_tool.trim();
    match cat {
        "read" => {
            if tool == "read:stub" {
                "read:dedup".to_string()
            } else if tool.starts_with("read:lines:") {
                "read:lines".to_string()
            } else if tool.is_empty() {
                "read:auto".to_string()
            } else {
                tool.to_string()
            }
        }
        "exec" | "cmd" => {
            if tool.is_empty() {
                "exec:generic".to_string()
            } else if tool.starts_with("exec:") {
                tool.to_string()
            } else {
                format!("exec:{tool}")
            }
        }
        "compress" => {
            if tool.is_empty() {
                "compress:auto".to_string()
            } else {
                tool.to_string()
            }
        }
        "share" => {
            if tool.is_empty() {
                "share:put".to_string()
            } else {
                tool.to_string()
            }
        }
        "ccr" => {
            if tool.is_empty() {
                "ccr:retrieve".to_string()
            } else {
                tool.to_string()
            }
        }
        "mcp" => {
            if tool.is_empty() {
                "mcp:stdio".to_string()
            } else if tool.starts_with("mcp:") {
                tool.to_string()
            } else {
                format!("mcp:{tool}")
            }
        }
        "runtime" => {
            if tool.is_empty() {
                "runtime:thread_history".to_string()
            } else if tool.starts_with("runtime:") {
                tool.to_string()
            } else {
                format!("runtime:{tool}")
            }
        }
        "browser" => {
            if tool.is_empty() {
                "browser:snapshot".to_string()
            } else if tool.starts_with("browser:") {
                tool.to_string()
            } else {
                format!("browser:{tool}")
            }
        }
        other => {
            if tool.starts_with("browser:") {
                tool.to_string()
            } else if tool.is_empty() {
                other.to_string()
            } else {
                format!("{other}:{tool}")
            }
        }
    }
}

fn query_features(conn: &rusqlite::Connection) -> Result<Vec<FeatureBreakdown>> {
    #[derive(Default)]
    struct Accum {
        category: String,
        requests: usize,
        raw_tokens: usize,
        compressed_tokens: usize,
        tokens_saved: usize,
        cache_hits: usize,
        overhead_sum_ms: u64,
    }

    let mut stmt = conn.prepare(
        "SELECT category, command_or_tool, raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms
         FROM ledger_events",
    )?;
    let mut rows = stmt.query([])?;
    let mut grouped: std::collections::BTreeMap<String, Accum> = std::collections::BTreeMap::new();

    while let Some(r) = rows.next()? {
        let category: String = r.get(0)?;
        let command_or_tool: String = r.get(1)?;
        let raw = r.get::<_, i64>(2)?.max(0) as usize;
        let compressed = r.get::<_, i64>(3)?.max(0) as usize;
        let saved = r.get::<_, i64>(4)?.max(0) as usize;
        let cache_hit = r.get::<_, i64>(5)? > 0;
        let overhead_ms = r.get::<_, i64>(6)?.max(0) as u64;

        let is_cost_only = category == "ccr" || category == "overhead";
        let effective_raw = if is_cost_only { compressed } else { raw };
        let effective_saved = if is_cost_only { 0 } else { saved };
        let effective_hit = !is_cost_only && cache_hit;

        let feature = normalize_feature_name(&category, &command_or_tool);
        let entry = grouped.entry(feature).or_default();
        if entry.category.is_empty() {
            entry.category = category;
        }
        entry.requests += 1;
        entry.raw_tokens += effective_raw;
        entry.compressed_tokens += compressed;
        entry.tokens_saved += effective_saved;
        if effective_hit {
            entry.cache_hits += 1;
        }
        entry.overhead_sum_ms += overhead_ms;
    }

    let mut out: Vec<FeatureBreakdown> = grouped
        .into_iter()
        .map(|(feature, acc)| {
            let savings_percent = if acc.raw_tokens > 0 {
                (acc.tokens_saved as f64 / acc.raw_tokens as f64) * 100.0
            } else {
                0.0
            };
            let avg_overhead_ms = if acc.requests > 0 {
                acc.overhead_sum_ms as f64 / acc.requests as f64
            } else {
                0.0
            };
            FeatureBreakdown {
                feature,
                category: acc.category,
                requests: acc.requests,
                raw_tokens: acc.raw_tokens,
                compressed_tokens: acc.compressed_tokens,
                tokens_saved: acc.tokens_saved,
                savings_percent,
                cache_hits: acc.cache_hits,
                avg_overhead_ms,
            }
        })
        .collect();

    out.sort_by(|a, b| {
        b.tokens_saved
            .cmp(&a.tokens_saved)
            .then_with(|| b.requests.cmp(&a.requests))
            .then_with(|| a.feature.cmp(&b.feature))
    });
    out.truncate(20);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_and_aggregates_lifetime_and_session_breakdowns() {
        let store = ContextStore::open_in_memory().unwrap();
        let ledger = SavingsLedger::new(store);

        ledger
            .record(&LedgerEventInput {
                session_id: "s-alpha".to_string(),
                agent: "Orion".to_string(),
                provider: "anthropic".to_string(),
                model: "claude-sonnet-4-5".to_string(),
                category: "cmd".to_string(),
                command_or_tool: "cargo test".to_string(),
                raw_tokens: 10_000,
                compressed_tokens: 500,
                cache_hit: false,
                overhead_ms: 4,
            })
            .unwrap();

        ledger
            .record(&LedgerEventInput {
                session_id: "s-beta".to_string(),
                agent: "Nova".to_string(),
                provider: "google".to_string(),
                model: "gemini-2.5-pro".to_string(),
                category: "read".to_string(),
                command_or_tool: "kite ctx read".to_string(),
                raw_tokens: 4_000,
                compressed_tokens: 20,
                cache_hit: true,
                overhead_ms: 1,
            })
            .unwrap();

        let snap = ledger.snapshot(Some("s-beta")).unwrap();
        assert!(snap.ok);
        assert_eq!(snap.lifetime.requests, 2);
        assert_eq!(snap.lifetime.tokens_saved, 13_480);
        assert_eq!(snap.lifetime.cache_hits, 1);
        assert_eq!(snap.session.requests, 1);
        assert_eq!(snap.session.tokens_saved, 3_980);
        assert_eq!(snap.agents.len(), 1);
        assert_eq!(snap.agents[0].agent, "Nova");
        assert_eq!(snap.models.len(), 2);
        assert!(
            snap.features.iter().any(|f| f.feature == "exec:cargo test" && f.tokens_saved == 9_500),
            "expected feature breakdown for cargo test: {:?}",
            snap.features
        );
    }

    #[test]
    fn computes_honest_net_savings_and_excludes_ccr_from_cache_hits() {
        let store = ContextStore::open_in_memory().unwrap();
        let ledger = SavingsLedger::new(store);

        // Exec saves 9,000 tokens (10,000 -> 1,000)
        ledger
            .record(&LedgerEventInput {
                session_id: "s-net".to_string(),
                agent: "Orion".to_string(),
                provider: "google".to_string(),
                model: "gemini-4".to_string(),
                category: "exec".to_string(),
                command_or_tool: "git grep".to_string(),
                raw_tokens: 10_000,
                compressed_tokens: 1_000,
                cache_hit: false,
                overhead_ms: 2,
            })
            .unwrap();

        // Subsequent CCR retrieval spends 500 tokens (even with legacy cache_hit=true)
        ledger
            .record(&LedgerEventInput {
                session_id: "s-net".to_string(),
                agent: "Orion".to_string(),
                provider: "google".to_string(),
                model: "gemini-4".to_string(),
                category: "ccr".to_string(),
                command_or_tool: "ccr:retrieve".to_string(),
                raw_tokens: 10_000,
                compressed_tokens: 500,
                cache_hit: true,
                overhead_ms: 1,
            })
            .unwrap();

        // Genuine read cache hit saves 2,000 -> 20 = 1,980 tokens
        ledger
            .record(&LedgerEventInput {
                session_id: "s-net".to_string(),
                agent: "Orion".to_string(),
                provider: "google".to_string(),
                model: "gemini-4".to_string(),
                category: "read".to_string(),
                command_or_tool: "read:stub".to_string(),
                raw_tokens: 2_000,
                compressed_tokens: 20,
                cache_hit: true,
                overhead_ms: 1,
            })
            .unwrap();

        let snap = ledger.snapshot(Some("s-net")).unwrap();
        assert_eq!(snap.lifetime.gross_tokens_saved, 10_980);
        assert_eq!(snap.lifetime.ccr_retrieve_calls, 1);
        assert_eq!(snap.lifetime.ccr_retrieved_tokens, 500);
        assert_eq!(snap.lifetime.tokens_saved, 10_480);
        // Only the read:stub counts as a true cache hit (1 out of 2 non-ccr ops = 50%).
        assert_eq!(snap.lifetime.cache_hits, 1);
        assert!((snap.lifetime.cache_hit_rate - 50.0).abs() < 0.01);
        assert_eq!(snap.recent_sparkline, vec![9_000, 0, 1_980]);
        let ccr_feat = snap.features.iter().find(|f| f.feature == "ccr:retrieve").unwrap();
        assert_eq!(ccr_feat.tokens_saved, 0);
        assert_eq!(ccr_feat.cache_hits, 0);
    }

    #[test]
    fn normalizes_browser_features_without_collapsing_to_ccr() {
        let browser_features = [
            "browser:snapshot_stub",
            "browser:ax_diff",
            "browser:chrome_strip",
            "browser:network_crush",
            "browser:screenshot_dedup",
            "browser:recipe_replay",
        ];
        for feat in browser_features {
            assert_eq!(normalize_feature_name("browser", feat), feat);
            let bare = feat.strip_prefix("browser:").unwrap();
            assert_eq!(normalize_feature_name("browser", bare), feat);
        }

        let store = ContextStore::open_in_memory().unwrap();
        let ledger = SavingsLedger::new(store);
        for (idx, feat) in browser_features.iter().enumerate() {
            ledger
                .record(&LedgerEventInput {
                    session_id: "s-browser".to_string(),
                    agent: "Browser".to_string(),
                    provider: "google".to_string(),
                    model: "gemini-4".to_string(),
                    category: "browser".to_string(),
                    command_or_tool: (*feat).to_string(),
                    raw_tokens: 1_000,
                    compressed_tokens: 100 + idx * 10,
                    cache_hit: *feat == "browser:snapshot_stub" || *feat == "browser:screenshot_dedup",
                    overhead_ms: 2,
                })
                .unwrap();
        }
        let snap = ledger.snapshot(Some("s-browser")).unwrap();
        for feat in browser_features {
            assert!(
                snap.features.iter().any(|f| f.feature == feat && f.category == "browser"),
                "missing normalized browser feature {feat} in {:?}",
                snap.features
            );
        }
        assert_eq!(snap.lifetime.ccr_retrieve_calls, 0);
    }

    #[test]
    fn invokes_post_record_hook_on_record_and_reset() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let engine = crate::ContextEngine::open_in_memory().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        engine.set_on_savings_hook(Some(Arc::new(move || {
            hits_clone.fetch_add(1, Ordering::SeqCst);
        })));

        engine
            .ledger()
            .record(&LedgerEventInput {
                session_id: "s-hook".to_string(),
                agent: "Orion".to_string(),
                provider: "google".to_string(),
                model: "gemini-2.5-pro".to_string(),
                category: "exec".to_string(),
                command_or_tool: "cargo test".to_string(),
                raw_tokens: 1000,
                compressed_tokens: 100,
                cache_hit: false,
                overhead_ms: 1,
            })
            .unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        engine.ledger().reset().unwrap();
        assert_eq!(hits.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn records_mechanism_overhead_and_subtracts_from_net_savings() {
        let store = ContextStore::open_in_memory().unwrap();
        let ledger = SavingsLedger::new(store.clone());

        ledger
            .record(&LedgerEventInput {
                session_id: "s-oh".to_string(),
                agent: "Orion".to_string(),
                provider: "anthropic".to_string(),
                model: "claude-sonnet-5-5".to_string(),
                category: "exec".to_string(),
                command_or_tool: "cargo test".to_string(),
                raw_tokens: 10_000,
                compressed_tokens: 1_000,
                cache_hit: false,
                overhead_ms: 2,
            })
            .unwrap();

        ledger
            .record(&LedgerEventInput {
                session_id: "s-oh".to_string(),
                agent: "Orion".to_string(),
                provider: "anthropic".to_string(),
                model: "claude-sonnet-5-5".to_string(),
                category: "ccr".to_string(),
                command_or_tool: "ccr:retrieve".to_string(),
                raw_tokens: 10_000,
                compressed_tokens: 500,
                cache_hit: false,
                overhead_ms: 1,
            })
            .unwrap();

        ledger
            .record_mechanism_overhead(
                "s-oh",
                "Orion",
                "anthropic",
                "claude-haiku-4.5",
                MechanismOverheadKind::Proposer,
                1_200.0,
                2_000,
                15,
            )
            .unwrap();
        ledger
            .record_mechanism_overhead(
                "s-oh",
                "Orion",
                "anthropic",
                "claude-haiku-4.5",
                MechanismOverheadKind::LoopJudge,
                300.0,
                500,
                8,
            )
            .unwrap();
        ledger
            .record_mechanism_overhead(
                "s-oh",
                "Orion",
                "anthropic",
                "claude-haiku-4.5",
                MechanismOverheadKind::NudgeWriter,
                150.0,
                200,
                5,
            )
            .unwrap();

        store
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO folded_sessions (
                        session_id, host, repo_key, status, effective_tokens, priced_by, folded_at
                    ) VALUES ('s-oh', 'claude', 'repo-1', 'folded', 5000.0, 'fallback', 100)",
                    [],
                )?;
                Ok(())
            })
            .unwrap();

        let snap = ledger.snapshot(Some("s-oh")).unwrap();
        assert_eq!(snap.session.gross_tokens_saved, 9_000);
        assert_eq!(snap.session.ccr_retrieved_tokens, 500);
        assert_eq!(snap.session.mechanism_overhead_tokens, 1_650);
        assert_eq!(snap.session.tokens_saved, 6_850);
        assert_eq!(snap.session.fallback_priced_sessions, 1);
        assert!((snap.session.effective_tokens - 6_650.0).abs() < 1e-6);
        assert!((snap.session.mechanism_overhead_frac - (1_650.0 / 9_000.0)).abs() < 1e-6);
        assert_eq!(snap.session.overhead_by_kind.get("proposer"), Some(&1_200));
        assert_eq!(snap.session.overhead_by_kind.get("loop_judge"), Some(&300));
        assert_eq!(snap.session.overhead_by_kind.get("nudge_writer"), Some(&150));
        assert_eq!(snap.quota_preservation.saved_tokens_30d, 6_850);
    }
}
