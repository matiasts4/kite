use std::collections::HashMap;

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::store::ContextStore;
use crate::tokens::sha256_hex;

/// Maximum number of `cache_ledger_lines` rows retained per session.
pub const DEFAULT_LEDGER_LINE_CAP: usize = 512;

/// Number of rounds a cold-tail attribution cause remains active unless retired by >= 85% hit rate.
pub const COLD_TAIL_ROUNDS: u8 = 4;

/// Hit rate threshold that retires an active cold-tail attribution window.
pub const COLD_TAIL_RETIRE_HIT_RATE: f64 = 0.85;

/// Single KV-cache usage observation for one provider request.
///
/// `input_tokens` includes `cached_tokens` (use [`normalize_anthropic_input`] when
/// converting split provider usage counters).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CacheSample {
    pub at_ms: i64,
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
}

/// Normalizes Anthropic-style split token counters into total `input_tokens`
/// (which includes cached tokens).
pub fn normalize_anthropic_input(fresh_input: u64, cache_read: u64, cache_write: u64) -> u64 {
    fresh_input
        .saturating_add(cache_read)
        .saturating_add(cache_write)
}

/// Fold event boundary recorded in the cache ledger.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldEventSample {
    pub fold_seq: u64,
    pub block_id: String,
    pub at_ms: i64,
    pub removed_tokens: u64,
    pub summary_tokens: u64,
    pub divergence_start_tokens: u64,
    pub view_before: u64,
    pub view_after: u64,
}

/// Exact additive decomposition of missed input tokens for a single sample.
///
/// Conservation invariant (whenever `cur.cached_tokens <= cur.input_tokens`):
/// `cur.cached_tokens + new_content + comp_repay + ttl_repay == cur.input_tokens`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SampleDecomposition {
    pub missed: u64,
    pub new_content: u64,
    pub comp_repay: u64,
    pub ttl_repay: u64,
    pub fold_seq: Option<u64>,
}

/// Decomposes a sample's missed tokens into `new_content`, `comp_repay`, and `ttl_repay`
/// with zero residual whenever `cur.cached_tokens <= cur.input_tokens`.
pub fn decompose_sample(
    prev: Option<&CacheSample>,
    cur: &CacheSample,
    pending_folds: &[FoldEventSample],
) -> SampleDecomposition {
    let missed = cur.input_tokens.saturating_sub(cur.cached_tokens);
    let growth = prev.map_or(0, |p| cur.input_tokens.saturating_sub(p.input_tokens));
    let new_content = missed.min(growth);
    let remainder = missed - new_content;

    let (comp_repay, fold_seq) = if remainder > 0 && !pending_folds.is_empty() {
        let best = pending_folds
            .iter()
            .min_by_key(|f| (f.divergence_start_tokens, f.fold_seq))
            .expect("pending_folds is non-empty");
        let structural_excess = cur
            .input_tokens
            .saturating_sub(best.divergence_start_tokens)
            .saturating_sub(new_content);
        let repay = remainder.min(structural_excess);
        let owner = if repay > 0 { Some(best.fold_seq) } else { None };
        (repay, owner)
    } else {
        (0, None)
    };

    let ttl_repay = remainder - comp_repay;

    SampleDecomposition {
        missed,
        new_content,
        comp_repay,
        ttl_repay,
        fold_seq,
    }
}

/// Relative pricing factors used to evaluate fold payback economics.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PriceProfile {
    pub write_factor: f64,
    pub read_factor: f64,
    pub output_factor: f64,
}

impl Default for PriceProfile {
    fn default() -> Self {
        Self {
            write_factor: 1.25,
            read_factor: 0.10,
            output_factor: 5.0,
        }
    }
}

/// Per-fold payback and cadence economics.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FoldEconomics {
    pub fold_seq: u64,
    pub block_id: String,
    pub removed_tokens: u64,
    pub summary_tokens: u64,
    pub repay_tokens: u64,
    pub requests_after: u64,
    pub turns_to_next_fold: Option<u64>,
    pub saved_so_far: i64,
    pub one_time_cost_units: f64,
    pub per_turn_saving_units: f64,
    pub breakeven_turns: Option<f64>,
    pub paid_back: Option<bool>,
    pub cadence_ok: Option<bool>,
}

/// Computes breakeven turns (`n*`), lifetime payback, and inter-fold cadence health.
#[allow(clippy::too_many_arguments)]
pub fn compute_fold_economics(
    removed_tokens: u64,
    summary_tokens: u64,
    repay_tokens: u64,
    requests_after: u64,
    turns_to_next_fold: Option<u64>,
    profile: &PriceProfile,
    fold_seq: u64,
    block_id: &str,
) -> FoldEconomics {
    let w = profile.write_factor;
    let r = profile.read_factor;
    let q = profile.output_factor;

    let t = repay_tokens as f64;
    let sigma = summary_tokens as f64;
    let s = removed_tokens as f64;

    let one_time_cost_units = (w - r) * t + q * sigma - r * s;
    let per_turn_saving_units = (s - sigma) * r;

    let (breakeven_turns, paid_back, cadence_ok) = if per_turn_saving_units > 0.0 {
        let n_star = one_time_cost_units.max(0.0) / per_turn_saving_units;
        (
            Some(n_star),
            Some((requests_after as f64) >= n_star),
            turns_to_next_fold.map(|k| (k as f64) >= n_star),
        )
    } else {
        let already_paid = one_time_cost_units <= 0.0;
        (
            None,
            Some(already_paid),
            turns_to_next_fold.map(|_| already_paid),
        )
    };

    let net_per_req = (removed_tokens as i128) - (summary_tokens as i128);
    let saved_i128 = (requests_after as i128) * net_per_req - (repay_tokens as i128);
    let saved_so_far = saved_i128.clamp(i64::MIN as i128, i64::MAX as i128) as i64;

    FoldEconomics {
        fold_seq,
        block_id: block_id.to_string(),
        removed_tokens,
        summary_tokens,
        repay_tokens,
        requests_after,
        turns_to_next_fold,
        saved_so_far,
        one_time_cost_units,
        per_turn_saving_units,
        breakeven_turns,
        paid_back,
        cadence_ok,
    }
}

/// 12-dimension single-cause attribution taxonomy for cache misses.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AttributionCause {
    Restart,
    Model,
    Effort,
    Key,
    Prompt,
    Projection,
    Wire,
    Upstream,
    Rewind,
    ClientInsert,
    ProviderTtl,
    ProviderSide,
    Seam,
}

impl AttributionCause {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Restart => "restart",
            Self::Model => "model",
            Self::Effort => "effort",
            Self::Key => "key",
            Self::Prompt => "prompt",
            Self::Projection => "projection",
            Self::Wire => "wire",
            Self::Upstream => "upstream",
            Self::Rewind => "rewind",
            Self::ClientInsert => "client_insert",
            Self::ProviderTtl => "provider_ttl",
            Self::ProviderSide => "provider_side",
            Self::Seam => "seam",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "restart" => Some(Self::Restart),
            "model" => Some(Self::Model),
            "effort" => Some(Self::Effort),
            "key" => Some(Self::Key),
            "prompt" => Some(Self::Prompt),
            "projection" => Some(Self::Projection),
            "wire" => Some(Self::Wire),
            "upstream" => Some(Self::Upstream),
            "rewind" => Some(Self::Rewind),
            "client_insert" => Some(Self::ClientInsert),
            "provider_ttl" => Some(Self::ProviderTtl),
            "provider_side" => Some(Self::ProviderSide),
            "seam" => Some(Self::Seam),
            _ => None,
        }
    }
}

/// Computes a secret-safe `"sha256:<12 hex>"` fingerprint; raw credentials are never stored.
pub fn credential_fingerprint(secret: &str) -> String {
    let hex = sha256_hex(secret);
    format!("sha256:{}", &hex[..12])
}

/// Computes a compact `"sha256:<16 hex>"` fingerprint for prompt/system text.
pub fn text_fingerprint(text: &str) -> String {
    let hex = sha256_hex(text);
    format!("sha256:{}", &hex[..16])
}

/// Request metadata attached to each [`CacheSample`] for 12-dimension miss attribution.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SampleMeta {
    pub model: Option<String>,
    pub provider: Option<String>,
    pub cred_fp: Option<String>,
    pub effort_fp: Option<String>,
    pub sys_fp: Option<String>,
    pub canon_sys_fp: Option<String>,
    pub body_digest: Option<String>,
    pub divergence_offset: Option<usize>,
    pub divergence_class: Option<String>,
    pub message_count: Option<usize>,
    pub idle_ms: Option<i64>,
    pub provider_ttl_ms: i64,
}

fn changed_opt<T: PartialEq>(a: &Option<T>, b: &Option<T>) -> bool {
    match (a, b) {
        (Some(x), Some(y)) => x != y,
        _ => false,
    }
}

/// Determines the single primary cause for a cache miss transition.
pub fn classify_attribution(
    prev_meta: Option<&SampleMeta>,
    cur_meta: &SampleMeta,
    cur: &CacheSample,
    decomp: &SampleDecomposition,
) -> Option<AttributionCause> {
    if decomp.missed == 0 && cur.input_tokens > 0 {
        return None;
    }

    let hit_rate = if cur.input_tokens == 0 {
        1.0
    } else {
        cur.cached_tokens as f64 / cur.input_tokens as f64
    };

    if let Some(div_cls) = cur_meta.divergence_class.as_deref() {
        match div_cls {
            "restart" => return Some(AttributionCause::Restart),
            "wire" => return Some(AttributionCause::Wire),
            "upstream" => return Some(AttributionCause::Upstream),
            "client_insert" => return Some(AttributionCause::ClientInsert),
            "provider_side" => return Some(AttributionCause::ProviderSide),
            "seam" => return Some(AttributionCause::Seam),
            _ => {}
        }
    }

    if let Some(prev) = prev_meta {
        if changed_opt(&prev.model, &cur_meta.model) {
            return Some(AttributionCause::Model);
        }
        if changed_opt(&prev.effort_fp, &cur_meta.effort_fp) {
            return Some(AttributionCause::Effort);
        }
        if changed_opt(&prev.cred_fp, &cur_meta.cred_fp) {
            return Some(AttributionCause::Key);
        }
        if changed_opt(&prev.sys_fp, &cur_meta.sys_fp) {
            if changed_opt(&prev.canon_sys_fp, &cur_meta.canon_sys_fp) {
                return Some(AttributionCause::Prompt);
            }
            return Some(AttributionCause::Projection);
        }
        if changed_opt(&prev.provider, &cur_meta.provider) {
            return Some(AttributionCause::Wire);
        }
        if let (Some(p_cnt), Some(c_cnt)) = (prev.message_count, cur_meta.message_count) {
            if c_cnt < p_cnt {
                return Some(AttributionCause::Rewind);
            }
        }
    }

    if cur_meta.divergence_offset.is_some() {
        return Some(AttributionCause::ClientInsert);
    }

    if let Some(idle) = cur_meta.idle_ms {
        if cur_meta.provider_ttl_ms > 0 && idle >= cur_meta.provider_ttl_ms {
            return Some(AttributionCause::ProviderTtl);
        }
    }

    if hit_rate >= COLD_TAIL_RETIRE_HIT_RATE && decomp.comp_repay == 0 && decomp.ttl_repay == 0 {
        return None;
    }

    if let Some(prev) = prev_meta {
        if prev.body_digest.is_some() && prev.body_digest == cur_meta.body_digest {
            return Some(AttributionCause::ProviderSide);
        }
    }

    if decomp.comp_repay > 0 || decomp.ttl_repay > 0 {
        return Some(AttributionCause::Seam);
    }

    None
}

/// Persisted cache ledger line returned by [`CacheLedgerStore::record_sample`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RecordedCacheLine {
    pub session_id: String,
    pub seq: i64,
    pub at_ms: i64,
    pub input_tokens: u64,
    pub cached_tokens: u64,
    pub output_tokens: u64,
    pub new_content: u64,
    pub comp_repay: u64,
    pub ttl_repay: u64,
    pub fold_seq: Option<u64>,
    pub model: Option<String>,
    pub provider: Option<String>,
    pub primary_cause: Option<AttributionCause>,
}

/// Session-level Grand Ledger, fold economics, attribution, and anomaly report.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CacheLedgerReport {
    pub session_id: String,
    pub total_samples: usize,
    pub total_input_tokens: u64,
    pub total_cached_tokens: u64,
    pub total_output_tokens: u64,
    pub total_new_content: u64,
    pub total_comp_repay: u64,
    pub total_ttl_repay: u64,
    pub cache_hit_pct: f64,
    pub folds: Vec<FoldEconomics>,
    pub attribution_counts: Vec<(AttributionCause, usize)>,
    pub anomalies: Vec<RecordedCacheLine>,
}

/// Cross-session aggregate summary from SQLite v8 ledger tables.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct GlobalCacheLedgerSummary {
    pub session_count: usize,
    pub total_samples: usize,
    pub total_input_tokens: u64,
    pub total_cached_tokens: u64,
    pub total_output_tokens: u64,
    pub total_new_content: u64,
    pub total_comp_repay: u64,
    pub total_ttl_repay: u64,
    pub cache_hit_pct: f64,
    pub total_folds: usize,
}

/// SQLite v8 persistence wrapper for the additive KV-cache ledger.
#[derive(Clone)]
pub struct CacheLedgerStore {
    store: ContextStore,
}

impl CacheLedgerStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    /// Records one KV-cache sample, decomposes its missed tokens, attributes any miss
    /// (with a 4-round cold-tail window retiring at >= 85% hit rate), updates open folds,
    /// and bounds retained rows per session to `DEFAULT_LEDGER_LINE_CAP` (512).
    pub fn record_sample(
        &self,
        session_id: &str,
        sample: &CacheSample,
        meta: &SampleMeta,
    ) -> Result<RecordedCacheLine> {
        self.store.with_conn(|conn| {
            ensure_ledger_tables(conn)?;
            let tx = conn.transaction()?;

            let prev = load_latest_line(&tx, session_id)?;
            let pending_folds = load_open_folds(&tx, session_id)?;

            let prev_sample = prev.as_ref().map(|p| &p.sample);
            let decomp = decompose_sample(prev_sample, sample, &pending_folds);

            let prev_meta = prev.as_ref().map(|p| &p.meta);
            let direct_cause = classify_attribution(prev_meta, meta, sample, &decomp);

            let hit_rate = if sample.input_tokens == 0 {
                1.0
            } else {
                sample.cached_tokens as f64 / sample.input_tokens as f64
            };

            // 4-round cold-tail window: retire if hit rate >= 85%, otherwise carry forward
            // recent cause for up to COLD_TAIL_ROUNDS consecutive rounds.
            let primary_cause = if let Some(cause) = direct_cause {
                Some(cause)
            } else if hit_rate >= COLD_TAIL_RETIRE_HIT_RATE {
                None
            } else {
                load_active_cold_tail_cause(&tx, session_id, COLD_TAIL_ROUNDS)?
            };

            let next_seq = prev.as_ref().map_or(1, |p| p.seq + 1);
            let cause_str = primary_cause.map(|c| c.as_str().to_string());

            tx.execute(
                "INSERT INTO cache_ledger_lines (
                    session_id, seq, at_ms, input_tokens, cached_tokens, output_tokens,
                    new_content, comp_repay, ttl_repay, fold_seq, model, provider,
                    cred_fp, effort_fp, sys_fp, canon_sys_fp, body_digest,
                    divergence_offset, divergence_class, primary_cause, prov_arm
                 ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    ?7, ?8, ?9, ?10, ?11, ?12,
                    ?13, ?14, ?15, ?16, ?17,
                    ?18, ?19, ?20, ?21
                 )",
                params![
                    session_id,
                    next_seq,
                    sample.at_ms,
                    sample.input_tokens as i64,
                    sample.cached_tokens as i64,
                    sample.output_tokens as i64,
                    decomp.new_content as i64,
                    decomp.comp_repay as i64,
                    decomp.ttl_repay as i64,
                    decomp.fold_seq.map(|v| v as i64),
                    meta.model.as_deref(),
                    meta.provider.as_deref(),
                    meta.cred_fp.as_deref(),
                    meta.effort_fp.as_deref(),
                    meta.sys_fp.as_deref(),
                    meta.canon_sys_fp.as_deref(),
                    meta.body_digest.as_deref(),
                    meta.divergence_offset.map(|v| v as i64),
                    meta.divergence_class.as_deref(),
                    cause_str.as_deref(),
                    Option::<String>::None,
                ],
            )?;

            // Update open fold counters (`requests_after` and `repay_tokens`).
            tx.execute(
                "UPDATE cache_ledger_folds
                 SET requests_after = requests_after + 1
                 WHERE session_id = ?1 AND turns_to_next_fold IS NULL",
                params![session_id],
            )?;
            if decomp.comp_repay > 0 {
                if let Some(fseq) = decomp.fold_seq {
                    tx.execute(
                        "UPDATE cache_ledger_folds
                         SET repay_tokens = repay_tokens + ?1
                         WHERE session_id = ?2 AND fold_seq = ?3",
                        params![decomp.comp_repay as i64, session_id, fseq as i64],
                    )?;
                }
            }

            // Enforce bounded per-session window (DEFAULT_LEDGER_LINE_CAP = 512).
            tx.execute(
                "DELETE FROM cache_ledger_lines
                 WHERE session_id = ?1
                   AND id NOT IN (
                       SELECT id FROM cache_ledger_lines
                       WHERE session_id = ?1
                       ORDER BY seq DESC
                       LIMIT ?2
                   )",
                params![session_id, DEFAULT_LEDGER_LINE_CAP as i64],
            )?;

            tx.commit()?;

            Ok(RecordedCacheLine {
                session_id: session_id.to_string(),
                seq: next_seq,
                at_ms: sample.at_ms,
                input_tokens: sample.input_tokens,
                cached_tokens: sample.cached_tokens,
                output_tokens: sample.output_tokens,
                new_content: decomp.new_content,
                comp_repay: decomp.comp_repay,
                ttl_repay: decomp.ttl_repay,
                fold_seq: decomp.fold_seq,
                model: meta.model.clone(),
                provider: meta.provider.clone(),
                primary_cause,
            })
        })
    }

    /// Records a fold boundary and closes `turns_to_next_fold` on any prior open fold.
    pub fn record_fold(&self, session_id: &str, fold: &FoldEventSample) -> Result<()> {
        self.store.with_conn(|conn| {
            ensure_ledger_tables(conn)?;
            let tx = conn.transaction()?;

            tx.execute(
                "UPDATE cache_ledger_folds
                 SET turns_to_next_fold = requests_after
                 WHERE session_id = ?1 AND turns_to_next_fold IS NULL AND fold_seq < ?2",
                params![session_id, fold.fold_seq as i64],
            )?;

            tx.execute(
                "INSERT INTO cache_ledger_folds (
                    session_id, fold_seq, block_id, at_ms, removed_tokens, summary_tokens,
                    divergence_start_tokens, view_before, view_after, repay_tokens, requests_after,
                    turns_to_next_fold
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 0, NULL)
                 ON CONFLICT(session_id, fold_seq) DO UPDATE SET
                    block_id = excluded.block_id,
                    at_ms = excluded.at_ms,
                    removed_tokens = excluded.removed_tokens,
                    summary_tokens = excluded.summary_tokens,
                    divergence_start_tokens = excluded.divergence_start_tokens,
                    view_before = excluded.view_before,
                    view_after = excluded.view_after",
                params![
                    session_id,
                    fold.fold_seq as i64,
                    fold.block_id,
                    fold.at_ms,
                    fold.removed_tokens as i64,
                    fold.summary_tokens as i64,
                    fold.divergence_start_tokens as i64,
                    fold.view_before as i64,
                    fold.view_after as i64,
                ],
            )?;

            tx.commit()?;
            Ok(())
        })
    }

    /// Builds a session-level Grand Ledger, fold economics, attribution, and anomaly report.
    pub fn build_session_report(
        &self,
        session_id: &str,
        profile: &PriceProfile,
    ) -> Result<CacheLedgerReport> {
        self.store.with_conn(|conn| {
            ensure_ledger_tables(conn)?;

            let mut stmt = conn.prepare(
                "SELECT seq, at_ms, input_tokens, cached_tokens, output_tokens,
                        new_content, comp_repay, ttl_repay, fold_seq, model, provider, primary_cause
                 FROM cache_ledger_lines
                 WHERE session_id = ?1
                 ORDER BY seq ASC",
            )?;

            let mut total_samples = 0usize;
            let mut total_input_tokens = 0u64;
            let mut total_cached_tokens = 0u64;
            let mut total_output_tokens = 0u64;
            let mut total_new_content = 0u64;
            let mut total_comp_repay = 0u64;
            let mut total_ttl_repay = 0u64;
            let mut attr_map: HashMap<AttributionCause, usize> = HashMap::new();
            let mut anomalies = Vec::new();

            let mut rows = stmt.query(params![session_id])?;
            while let Some(row) = rows.next()? {
                let seq: i64 = row.get(0)?;
                let at_ms: i64 = row.get(1)?;
                let input_tokens = row.get::<_, i64>(2)?.max(0) as u64;
                let cached_tokens = row.get::<_, i64>(3)?.max(0) as u64;
                let output_tokens = row.get::<_, i64>(4)?.max(0) as u64;
                let new_content = row.get::<_, i64>(5)?.max(0) as u64;
                let comp_repay = row.get::<_, i64>(6)?.max(0) as u64;
                let ttl_repay = row.get::<_, i64>(7)?.max(0) as u64;
                let fold_seq = row.get::<_, Option<i64>>(8)?.map(|v| v.max(0) as u64);
                let model: Option<String> = row.get(9)?;
                let provider: Option<String> = row.get(10)?;
                let cause_str: Option<String> = row.get(11)?;
                let primary_cause = cause_str.as_deref().and_then(AttributionCause::parse);

                total_samples += 1;
                total_input_tokens = total_input_tokens.saturating_add(input_tokens);
                total_cached_tokens = total_cached_tokens.saturating_add(cached_tokens);
                total_output_tokens = total_output_tokens.saturating_add(output_tokens);
                total_new_content = total_new_content.saturating_add(new_content);
                total_comp_repay = total_comp_repay.saturating_add(comp_repay);
                total_ttl_repay = total_ttl_repay.saturating_add(ttl_repay);

                if let Some(cause) = primary_cause {
                    *attr_map.entry(cause).or_insert(0) += 1;
                }

                if primary_cause.is_some() || comp_repay > 0 || ttl_repay > 0 {
                    anomalies.push(RecordedCacheLine {
                        session_id: session_id.to_string(),
                        seq,
                        at_ms,
                        input_tokens,
                        cached_tokens,
                        output_tokens,
                        new_content,
                        comp_repay,
                        ttl_repay,
                        fold_seq,
                        model,
                        provider,
                        primary_cause,
                    });
                }
            }

            let cache_hit_pct = if total_input_tokens == 0 {
                0.0
            } else {
                (total_cached_tokens as f64 / total_input_tokens as f64) * 100.0
            };

            let mut fold_stmt = conn.prepare(
                "SELECT fold_seq, block_id, removed_tokens, summary_tokens, repay_tokens,
                        requests_after, turns_to_next_fold
                 FROM cache_ledger_folds
                 WHERE session_id = ?1
                 ORDER BY fold_seq ASC",
            )?;

            let mut folds = Vec::new();
            let mut fold_rows = fold_stmt.query(params![session_id])?;
            while let Some(row) = fold_rows.next()? {
                let fold_seq = row.get::<_, i64>(0)?.max(0) as u64;
                let block_id: String = row.get(1)?;
                let removed_tokens = row.get::<_, i64>(2)?.max(0) as u64;
                let summary_tokens = row.get::<_, i64>(3)?.max(0) as u64;
                let repay_tokens = row.get::<_, i64>(4)?.max(0) as u64;
                let requests_after = row.get::<_, i64>(5)?.max(0) as u64;
                let turns_to_next_fold = row.get::<_, Option<i64>>(6)?.map(|v| v.max(0) as u64);
                folds.push(compute_fold_economics(
                    removed_tokens,
                    summary_tokens,
                    repay_tokens,
                    requests_after,
                    turns_to_next_fold,
                    profile,
                    fold_seq,
                    &block_id,
                ));
            }

            let mut attribution_counts: Vec<(AttributionCause, usize)> =
                attr_map.into_iter().collect();
            attribution_counts.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.as_str().cmp(b.0.as_str())));

            Ok(CacheLedgerReport {
                session_id: session_id.to_string(),
                total_samples,
                total_input_tokens,
                total_cached_tokens,
                total_output_tokens,
                total_new_content,
                total_comp_repay,
                total_ttl_repay,
                cache_hit_pct,
                folds,
                attribution_counts,
                anomalies,
            })
        })
    }

    /// Builds a global summary across all recorded sessions.
    pub fn build_global_summary(&self) -> Result<GlobalCacheLedgerSummary> {
        self.store.with_conn(|conn| {
            ensure_ledger_tables(conn)?;

            let (
                session_count,
                total_samples,
                total_input,
                total_cached,
                total_output,
                total_new,
                total_comp,
                total_ttl,
            ): (i64, i64, i64, i64, i64, i64, i64, i64) = conn.query_row(
                "SELECT
                    COUNT(DISTINCT session_id),
                    COUNT(*),
                    COALESCE(SUM(input_tokens), 0),
                    COALESCE(SUM(cached_tokens), 0),
                    COALESCE(SUM(output_tokens), 0),
                    COALESCE(SUM(new_content), 0),
                    COALESCE(SUM(comp_repay), 0),
                    COALESCE(SUM(ttl_repay), 0)
                 FROM cache_ledger_lines",
                [],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )?;

            let total_folds: i64 =
                conn.query_row("SELECT COUNT(*) FROM cache_ledger_folds", [], |r| r.get(0))?;

            let total_input_u64 = total_input.max(0) as u64;
            let total_cached_u64 = total_cached.max(0) as u64;
            let cache_hit_pct = if total_input_u64 == 0 {
                0.0
            } else {
                (total_cached_u64 as f64 / total_input_u64 as f64) * 100.0
            };

            Ok(GlobalCacheLedgerSummary {
                session_count: session_count.max(0) as usize,
                total_samples: total_samples.max(0) as usize,
                total_input_tokens: total_input_u64,
                total_cached_tokens: total_cached_u64,
                total_output_tokens: total_output.max(0) as u64,
                total_new_content: total_new.max(0) as u64,
                total_comp_repay: total_comp.max(0) as u64,
                total_ttl_repay: total_ttl.max(0) as u64,
                cache_hit_pct,
                total_folds: total_folds.max(0) as usize,
            })
        })
    }
}

/// Formats a [`CacheLedgerReport`] as structured human-readable text.
pub fn format_cache_report_text(report: &CacheLedgerReport, full: bool) -> String {
    let mut out = String::new();
    out.push_str(&format!("GRAND LEDGER (session: {})\n", report.session_id));
    out.push_str(&format!(
        "  samples={} input={} cached={} ({:.1}%) output={}\n",
        report.total_samples,
        report.total_input_tokens,
        report.total_cached_tokens,
        report.cache_hit_pct,
        report.total_output_tokens
    ));
    out.push_str(&format!(
        "  new_content={} comp_repay={} ttl_repay={}\n",
        report.total_new_content, report.total_comp_repay, report.total_ttl_repay
    ));

    out.push_str("\nFOLD ECONOMICS\n");
    if report.folds.is_empty() {
        out.push_str("  (none)\n");
    } else {
        for f in &report.folds {
            let n_star = f
                .breakeven_turns
                .map(|v| format!("{v:.2}"))
                .unwrap_or_else(|| "n/a".to_string());
            out.push_str(&format!(
                "  #{} [{}] removed={} summary={} repay={} req_after={} n*={} paid_back={:?} cadence_ok={:?} saved={}\n",
                f.fold_seq,
                f.block_id,
                f.removed_tokens,
                f.summary_tokens,
                f.repay_tokens,
                f.requests_after,
                n_star,
                f.paid_back,
                f.cadence_ok,
                f.saved_so_far
            ));
        }
    }

    out.push_str("\nATTRIBUTION\n");
    if report.attribution_counts.is_empty() {
        out.push_str("  (none)\n");
    } else {
        for (cause, count) in &report.attribution_counts {
            out.push_str(&format!("  {}: {}\n", cause.as_str(), count));
        }
    }

    out.push_str("\nANOMALY LINES\n");
    if report.anomalies.is_empty() {
        out.push_str("  (none)\n");
    } else {
        let limit = if full { report.anomalies.len() } else { 10 };
        for line in report.anomalies.iter().take(limit) {
            out.push_str(&format!(
                "  seq={} in={} cached={} new={} comp_repay={} ttl_repay={} cause={}\n",
                line.seq,
                line.input_tokens,
                line.cached_tokens,
                line.new_content,
                line.comp_repay,
                line.ttl_repay,
                line.primary_cause.map(|c| c.as_str()).unwrap_or("-")
            ));
        }
        if !full && report.anomalies.len() > limit {
            out.push_str(&format!(
                "  ... and {} more (use --full)\n",
                report.anomalies.len() - limit
            ));
        }
    }

    out
}

struct LoadedLine {
    seq: i64,
    sample: CacheSample,
    meta: SampleMeta,
}

fn ensure_ledger_tables(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS cache_ledger_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            at_ms INTEGER NOT NULL,
            input_tokens INTEGER NOT NULL,
            cached_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            new_content INTEGER NOT NULL,
            comp_repay INTEGER NOT NULL,
            ttl_repay INTEGER NOT NULL,
            fold_seq INTEGER,
            model TEXT,
            provider TEXT,
            cred_fp TEXT,
            effort_fp TEXT,
            sys_fp TEXT,
            canon_sys_fp TEXT,
            body_digest TEXT,
            divergence_offset INTEGER,
            divergence_class TEXT,
            primary_cause TEXT,
            prov_arm TEXT
        );
        CREATE INDEX IF NOT EXISTS idx_cache_ledger_lines_session
            ON cache_ledger_lines(session_id, seq);

        CREATE TABLE IF NOT EXISTS cache_ledger_folds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            fold_seq INTEGER NOT NULL,
            block_id TEXT NOT NULL,
            at_ms INTEGER NOT NULL,
            removed_tokens INTEGER NOT NULL,
            summary_tokens INTEGER NOT NULL,
            divergence_start_tokens INTEGER NOT NULL,
            view_before INTEGER NOT NULL,
            view_after INTEGER NOT NULL,
            repay_tokens INTEGER NOT NULL DEFAULT 0,
            requests_after INTEGER NOT NULL DEFAULT 0,
            turns_to_next_fold INTEGER,
            UNIQUE(session_id, fold_seq)
        );",
    )?;
    Ok(())
}

fn load_latest_line(conn: &Connection, session_id: &str) -> Result<Option<LoadedLine>> {
    let row = conn
        .query_row(
            "SELECT seq, at_ms, input_tokens, cached_tokens, output_tokens,
                    model, provider, cred_fp, effort_fp, sys_fp, canon_sys_fp,
                    body_digest, divergence_offset, divergence_class
             FROM cache_ledger_lines
             WHERE session_id = ?1
             ORDER BY seq DESC
             LIMIT 1",
            params![session_id],
            |r| {
                Ok(LoadedLine {
                    seq: r.get(0)?,
                    sample: CacheSample {
                        at_ms: r.get(1)?,
                        input_tokens: r.get::<_, i64>(2)?.max(0) as u64,
                        cached_tokens: r.get::<_, i64>(3)?.max(0) as u64,
                        output_tokens: r.get::<_, i64>(4)?.max(0) as u64,
                    },
                    meta: SampleMeta {
                        model: r.get(5)?,
                        provider: r.get(6)?,
                        cred_fp: r.get(7)?,
                        effort_fp: r.get(8)?,
                        sys_fp: r.get(9)?,
                        canon_sys_fp: r.get(10)?,
                        body_digest: r.get(11)?,
                        divergence_offset: r.get::<_, Option<i64>>(12)?.map(|v| v.max(0) as usize),
                        divergence_class: r.get(13)?,
                        message_count: None,
                        idle_ms: None,
                        provider_ttl_ms: 0,
                    },
                })
            },
        )
        .optional()?;
    Ok(row)
}

fn load_open_folds(conn: &Connection, session_id: &str) -> Result<Vec<FoldEventSample>> {
    let mut stmt = conn.prepare(
        "SELECT fold_seq, block_id, at_ms, removed_tokens, summary_tokens,
                divergence_start_tokens, view_before, view_after
         FROM cache_ledger_folds
         WHERE session_id = ?1 AND turns_to_next_fold IS NULL
         ORDER BY fold_seq ASC",
    )?;
    let mut rows = stmt.query(params![session_id])?;
    let mut folds = Vec::new();
    while let Some(r) = rows.next()? {
        folds.push(FoldEventSample {
            fold_seq: r.get::<_, i64>(0)?.max(0) as u64,
            block_id: r.get(1)?,
            at_ms: r.get(2)?,
            removed_tokens: r.get::<_, i64>(3)?.max(0) as u64,
            summary_tokens: r.get::<_, i64>(4)?.max(0) as u64,
            divergence_start_tokens: r.get::<_, i64>(5)?.max(0) as u64,
            view_before: r.get::<_, i64>(6)?.max(0) as u64,
            view_after: r.get::<_, i64>(7)?.max(0) as u64,
        });
    }
    Ok(folds)
}

fn load_active_cold_tail_cause(
    conn: &Connection,
    session_id: &str,
    window: u8,
) -> Result<Option<AttributionCause>> {
    let mut stmt = conn.prepare(
        "SELECT input_tokens, cached_tokens, primary_cause
         FROM cache_ledger_lines
         WHERE session_id = ?1
         ORDER BY seq DESC
         LIMIT ?2",
    )?;
    let mut rows = stmt.query(params![session_id, window as i64])?;
    let mut round = 0u8;
    while let Some(r) = rows.next()? {
        round += 1;
        let input_tokens = r.get::<_, i64>(0)?.max(0) as u64;
        let cached_tokens = r.get::<_, i64>(1)?.max(0) as u64;
        let cause_str: Option<String> = r.get(2)?;
        let hit_rate = if input_tokens == 0 {
            1.0
        } else {
            cached_tokens as f64 / input_tokens as f64
        };
        // A round >= 85% hit rate retired the cold-tail window.
        if hit_rate >= COLD_TAIL_RETIRE_HIT_RATE {
            return Ok(None);
        }
        if let Some(cause) = cause_str.as_deref().and_then(AttributionCause::parse) {
            if round < window {
                return Ok(Some(cause));
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn additive_conservation_zero_residual_across_multi_fold_stream() {
        let folds = vec![
            FoldEventSample {
                fold_seq: 1,
                block_id: "b001".to_string(),
                at_ms: 1000,
                removed_tokens: 12_000,
                summary_tokens: 1_200,
                divergence_start_tokens: 4_000,
                view_before: 20_000,
                view_after: 9_200,
            },
            FoldEventSample {
                fold_seq: 2,
                block_id: "b002".to_string(),
                at_ms: 2000,
                removed_tokens: 8_000,
                summary_tokens: 800,
                divergence_start_tokens: 8_000,
                view_before: 25_000,
                view_after: 17_800,
            },
        ];

        let samples = vec![
            CacheSample {
                at_ms: 500,
                input_tokens: 10_000,
                cached_tokens: 8_000,
                output_tokens: 300,
            },
            // Post-fold sample: prefix before 4,000 stayed cached; rest is comp_repay + new_content
            CacheSample {
                at_ms: 1500,
                input_tokens: 12_000,
                cached_tokens: 4_000,
                output_tokens: 250,
            },
            // Normal append turn after cache warms up
            CacheSample {
                at_ms: 2500,
                input_tokens: 13_500,
                cached_tokens: 12_000,
                output_tokens: 200,
            },
            // TTL expiry + partial fold repay
            CacheSample {
                at_ms: 3500,
                input_tokens: 14_000,
                cached_tokens: 0,
                output_tokens: 180,
            },
        ];

        for (i, cur) in samples.iter().enumerate() {
            let prev = if i == 0 { None } else { Some(&samples[i - 1]) };
            let active_folds = if i == 0 { &[][..] } else { &folds[..] };
            let dec = decompose_sample(prev, cur, active_folds);
            assert_eq!(
                cur.cached_tokens + dec.new_content + dec.comp_repay + dec.ttl_repay,
                cur.input_tokens,
                "zero residual invariant failed at sample {i}"
            );
        }

        // Verify fold 1 (earliest divergence_start_tokens = 4_000) owned sample 1's comp_repay.
        let dec1 = decompose_sample(Some(&samples[0]), &samples[1], &folds);
        assert_eq!(dec1.new_content, 2_000);
        assert_eq!(dec1.comp_repay, 6_000);
        assert_eq!(dec1.ttl_repay, 0);
        assert_eq!(dec1.fold_seq, Some(1));
    }

    #[test]
    fn normalize_anthropic_input_sums_all_components() {
        assert_eq!(normalize_anthropic_input(500, 12_000, 3_000), 15_500);
    }

    #[test]
    fn fold_economics_computes_breakeven_paid_back_and_cadence() {
        let profile = PriceProfile {
            write_factor: 1.25,
            read_factor: 0.10,
            output_factor: 5.0,
        };
        let econ = compute_fold_economics(
            20_000, // removed
            1_000,  // summary
            6_000,  // repay
            6,      // requests_after
            Some(4),
            &profile,
            1,
            "b001",
        );
        // one_time = (1.25 - 0.10)*6000 + 5.0*1000 - 0.10*20000 = 6900 + 5000 - 2000 = 9900
        // per_turn = (20000 - 1000)*0.10 = 1900
        // n* = 9900 / 1900 = 5.2105...
        let n_star = econ.breakeven_turns.unwrap();
        assert!((n_star - (9900.0 / 1900.0)).abs() < 1e-6);
        assert_eq!(econ.paid_back, Some(true));
        assert_eq!(econ.cadence_ok, Some(false));
        assert_eq!(econ.saved_so_far, 6 * 19_000 - 6_000);
    }

    #[test]
    fn attribution_distinguishes_prompt_projection_key_effort_and_ttl() {
        let base_meta = SampleMeta {
            model: Some("claude-sonnet".to_string()),
            provider: Some("anthropic".to_string()),
            cred_fp: Some(credential_fingerprint("sk-ant-secret-1")),
            effort_fp: Some("medium".to_string()),
            sys_fp: Some(text_fingerprint("sys v1")),
            canon_sys_fp: Some(text_fingerprint("canon v1")),
            body_digest: Some("body1".to_string()),
            provider_ttl_ms: 300_000,
            ..Default::default()
        };
        let sample = CacheSample {
            at_ms: 1000,
            input_tokens: 10_000,
            cached_tokens: 1_000,
            output_tokens: 100,
        };
        let decomp = decompose_sample(None, &sample, &[]);

        // Credential fingerprint never stores raw secret.
        assert!(base_meta.cred_fp.as_ref().unwrap().starts_with("sha256:"));
        assert_eq!(base_meta.cred_fp.as_ref().unwrap().len(), 7 + 12);
        assert!(!base_meta.cred_fp.as_ref().unwrap().contains("sk-ant"));

        // Prompt: both sys_fp and canon_sys_fp changed.
        let prompt_meta = SampleMeta {
            sys_fp: Some(text_fingerprint("sys v2")),
            canon_sys_fp: Some(text_fingerprint("canon v2")),
            ..base_meta.clone()
        };
        assert_eq!(
            classify_attribution(Some(&base_meta), &prompt_meta, &sample, &decomp),
            Some(AttributionCause::Prompt)
        );

        // Projection: sys_fp changed while canon_sys_fp stayed stable.
        let proj_meta = SampleMeta {
            sys_fp: Some(text_fingerprint("sys v2-projected")),
            ..base_meta.clone()
        };
        assert_eq!(
            classify_attribution(Some(&base_meta), &proj_meta, &sample, &decomp),
            Some(AttributionCause::Projection)
        );

        // Key change
        let key_meta = SampleMeta {
            cred_fp: Some(credential_fingerprint("sk-ant-secret-2")),
            ..base_meta.clone()
        };
        assert_eq!(
            classify_attribution(Some(&base_meta), &key_meta, &sample, &decomp),
            Some(AttributionCause::Key)
        );

        // Effort change
        let effort_meta = SampleMeta {
            effort_fp: Some("high".to_string()),
            ..base_meta.clone()
        };
        assert_eq!(
            classify_attribution(Some(&base_meta), &effort_meta, &sample, &decomp),
            Some(AttributionCause::Effort)
        );

        // Provider TTL expiration
        let ttl_meta = SampleMeta {
            idle_ms: Some(305_000),
            ..base_meta.clone()
        };
        assert_eq!(
            classify_attribution(Some(&base_meta), &ttl_meta, &sample, &decomp),
            Some(AttributionCause::ProviderTtl)
        );
    }

    #[test]
    fn sqlite_store_records_samples_folds_cold_tail_and_reports() {
        let store = ContextStore::open_in_memory().expect("in-memory store");
        let ledger = CacheLedgerStore::new(store);
        let sid = "sess-ledger-1";

        let m1 = SampleMeta {
            model: Some("claude-sonnet".to_string()),
            provider: Some("anthropic".to_string()),
            cred_fp: Some(credential_fingerprint("secret-a")),
            effort_fp: Some("medium".to_string()),
            sys_fp: Some(text_fingerprint("sys1")),
            canon_sys_fp: Some(text_fingerprint("canon1")),
            provider_ttl_ms: 300_000,
            ..Default::default()
        };

        ledger
            .record_sample(
                sid,
                &CacheSample {
                    at_ms: 100,
                    input_tokens: 10_000,
                    cached_tokens: 9_000,
                    output_tokens: 100,
                },
                &m1,
            )
            .unwrap();

        ledger
            .record_fold(
                sid,
                &FoldEventSample {
                    fold_seq: 1,
                    block_id: "b001".to_string(),
                    at_ms: 200,
                    removed_tokens: 6_000,
                    summary_tokens: 600,
                    divergence_start_tokens: 4_000,
                    view_before: 10_000,
                    view_after: 4_600,
                },
            )
            .unwrap();

        // Post-fold repay sample
        let line2 = ledger
            .record_sample(
                sid,
                &CacheSample {
                    at_ms: 300,
                    input_tokens: 6_000,
                    cached_tokens: 4_000,
                    output_tokens: 120,
                },
                &m1,
            )
            .unwrap();
        assert_eq!(line2.comp_repay, 2_000);
        assert_eq!(line2.fold_seq, Some(1));

        // High hit rate sample retires cold-tail
        let line3 = ledger
            .record_sample(
                sid,
                &CacheSample {
                    at_ms: 400,
                    input_tokens: 7_000,
                    cached_tokens: 6_500,
                    output_tokens: 80,
                },
                &m1,
            )
            .unwrap();
        assert_eq!(line3.primary_cause, None);

        let report = ledger
            .build_session_report(sid, &PriceProfile::default())
            .unwrap();
        assert_eq!(report.total_samples, 3);
        assert_eq!(report.total_comp_repay, 2_000);
        assert_eq!(report.folds.len(), 1);
        assert_eq!(report.folds[0].repay_tokens, 2_000);
        assert_eq!(report.folds[0].requests_after, 2);

        let summary = ledger.build_global_summary().unwrap();
        assert_eq!(summary.session_count, 1);
        assert_eq!(summary.total_folds, 1);

        let text = format_cache_report_text(&report, true);
        assert!(text.contains("GRAND LEDGER"));
        assert!(text.contains("FOLD ECONOMICS"));
        assert!(text.contains("ATTRIBUTION"));
        assert!(text.contains("ANOMALY LINES"));
    }
}
