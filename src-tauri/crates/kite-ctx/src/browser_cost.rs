use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::store::{now_unix_secs, ContextStore};

/// Parameterized per-model pricing profile stored in SQLite (`model_pricing`).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ModelPricingRow {
    pub model_pattern: String,
    pub input_usd_per_1m: f64,
    pub cached_input_usd_per_1m: f64,
    pub output_usd_per_1m: f64,
    pub image_tokens_per_shot: usize,
    #[serde(default)]
    pub cache_write_5m_usd_per_1m: f64,
    #[serde(default)]
    pub cache_write_1h_usd_per_1m: f64,
    pub updated_at: i64,
}

/// Input describing one browser operation for parameterized cost tracking.
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCostOpInput {
    pub session_id: String,
    pub thread_id: Option<String>,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub origin: String,
    pub op_kind: String,
    pub raw_tokens: usize,
    pub delivered_tokens: usize,
    pub is_screenshot: bool,
    pub is_screenshot_dedup: bool,
    pub is_recipe_replay: bool,
    pub is_ax_stub: bool,
    pub is_ax_diff: bool,
    pub is_chrome_strip: bool,
}

/// Aggregated per-session/run browser economics record.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCostRun {
    pub session_id: String,
    pub thread_id: Option<String>,
    pub agent: String,
    pub provider: String,
    pub model: String,
    pub last_origin: String,
    pub action_count: usize,
    pub raw_tokens: usize,
    pub delivered_tokens: usize,
    pub tokens_saved: usize,
    pub screenshot_count: usize,
    pub screenshot_dedup_hits: usize,
    pub recipe_replays: usize,
    pub ax_stubs: usize,
    pub ax_diffs: usize,
    pub chrome_strips: usize,
    pub baseline_usd: f64,
    pub actual_usd: f64,
    pub saved_usd: f64,
    pub cost_reduction_pct: f64,
    pub started_at: i64,
    pub updated_at: i64,
}

/// Aggregated lifetime or active-session browser cost metrics.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCostTotals {
    pub runs: usize,
    pub action_count: usize,
    pub raw_tokens: usize,
    pub delivered_tokens: usize,
    pub tokens_saved: usize,
    pub savings_percent: f64,
    pub screenshot_count: usize,
    pub screenshot_dedup_hits: usize,
    pub recipe_replays: usize,
    pub ax_stubs: usize,
    pub ax_diffs: usize,
    pub chrome_strips: usize,
    pub baseline_usd: f64,
    pub actual_usd: f64,
    pub saved_usd: f64,
    pub cost_reduction_pct: f64,
}

/// Complete browser economics & pricing snapshot surfaced to CLI, `ContextTab`, and `BrowserCostStrip`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserCostSummary {
    pub lifetime: BrowserCostTotals,
    pub session: BrowserCostTotals,
    pub recent_runs: Vec<BrowserCostRun>,
    pub pricing: Vec<ModelPricingRow>,
}

/// Built-in baseline pricing profiles used when no user override exists in `model_pricing`.
pub fn default_pricing_profiles() -> Vec<ModelPricingRow> {
    fn profile(
        model_pattern: &str,
        input_usd_per_1m: f64,
        cached_input_usd_per_1m: f64,
        output_usd_per_1m: f64,
        cache_write_5m_usd_per_1m: f64,
        cache_write_1h_usd_per_1m: f64,
        image_tokens_per_shot: usize,
    ) -> ModelPricingRow {
        ModelPricingRow {
            model_pattern: model_pattern.to_string(),
            input_usd_per_1m,
            cached_input_usd_per_1m,
            output_usd_per_1m,
            image_tokens_per_shot,
            cache_write_5m_usd_per_1m,
            cache_write_1h_usd_per_1m,
            updated_at: 0,
        }
    }

    vec![
        profile("claude-fable-5", 5.0, 0.125, 25.0, 6.25, 10.0, 1300),
        profile("claude-mythos-5", 15.0, 0.375, 75.0, 18.75, 30.0, 1600),
        profile("claude-opus-5-5", 15.0, 0.75, 75.0, 18.75, 30.0, 1600),
        profile("claude-sonnet-5-5", 3.0, 0.15, 15.0, 3.75, 6.0, 1300),
        profile("claude-haiku-4.5", 1.0, 0.10, 5.0, 1.25, 2.0, 1000),
        profile("opus", 15.0, 1.50, 75.0, 18.75, 30.0, 1600),
        profile("sonnet", 3.0, 0.30, 15.0, 3.75, 6.0, 1300),
        profile("haiku", 0.80, 0.08, 4.0, 1.0, 1.60, 1000),
        profile("gemini-4-neon", 2.50, 0.25, 15.0, 0.0, 0.0, 1024),
        profile("neon", 2.50, 0.25, 15.0, 0.0, 0.0, 1024),
        profile("gemini-4-hydrogen", 1.25, 0.125, 7.50, 0.0, 0.0, 768),
        profile("hydrogen", 1.25, 0.125, 7.50, 0.0, 0.0, 768),
        profile("gemini-4-pro", 2.50, 0.125, 15.0, 0.0, 0.0, 1024),
        profile("gemini-4-flash", 0.30, 0.015, 2.50, 0.0, 0.0, 768),
        profile("gemini-4", 1.25, 0.0625, 7.50, 0.0, 0.0, 1024),
        profile("gemini-pro", 1.25, 0.31, 10.0, 0.0, 0.0, 1024),
        profile("pro", 1.25, 0.31, 10.0, 0.0, 0.0, 1024),
        profile("flash", 0.30, 0.075, 2.50, 0.0, 0.0, 768),
        profile("gpt-6.2", 3.0, 0.15, 18.0, 3.75, 0.0, 1100),
        profile("gpt-6.1", 2.50, 0.125, 15.0, 3.125, 0.0, 1100),
        profile("gpt-5.6", 2.50, 0.25, 15.0, 3.125, 0.0, 1100),
        profile("gpt-5", 2.50, 0.625, 10.0, 0.0, 0.0, 1100),
        profile("gpt-4o", 2.50, 0.625, 10.0, 0.0, 0.0, 1100),
        profile("mini", 0.40, 0.10, 1.60, 0.0, 0.0, 768),
        profile("grok", 3.0, 0.75, 15.0, 0.0, 0.0, 1100),
        profile("default", 3.0, 0.30, 15.0, 0.0, 0.0, 1300),
    ]
}

/// Store tracking parameterized model pricing and browser agent session costs.
#[derive(Clone)]
pub struct BrowserCostStore {
    store: ContextStore,
}

impl BrowserCostStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn list_pricing(&self) -> Result<Vec<ModelPricingRow>> {
        self.store.with_conn(|conn| list_pricing_with_conn(conn))
    }

    pub fn upsert_pricing(&self, mut row: ModelPricingRow) -> Result<ModelPricingRow> {
        let pattern = row.model_pattern.trim().to_ascii_lowercase();
        if pattern.is_empty() {
            return Err(CtxError::InvalidInput(
                "model_pattern must not be empty".to_string(),
            ));
        }
        validate_rate("input_usd_per_1m", row.input_usd_per_1m)?;
        validate_rate("cached_input_usd_per_1m", row.cached_input_usd_per_1m)?;
        validate_rate("output_usd_per_1m", row.output_usd_per_1m)?;
        validate_rate("cache_write_5m_usd_per_1m", row.cache_write_5m_usd_per_1m)?;
        validate_rate("cache_write_1h_usd_per_1m", row.cache_write_1h_usd_per_1m)?;

        let img_tokens = row.image_tokens_per_shot.clamp(64, 16_384);
        let now = now_unix_secs();
        row.model_pattern = pattern;
        row.image_tokens_per_shot = img_tokens;
        row.updated_at = now;

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO model_pricing (
                    model_pattern, input_usd_per_1m, cached_input_usd_per_1m,
                    output_usd_per_1m, image_tokens_per_shot,
                    cache_write_5m_usd_per_1m, cache_write_1h_usd_per_1m, updated_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
                ON CONFLICT(model_pattern) DO UPDATE SET
                    input_usd_per_1m = excluded.input_usd_per_1m,
                    cached_input_usd_per_1m = excluded.cached_input_usd_per_1m,
                    output_usd_per_1m = excluded.output_usd_per_1m,
                    image_tokens_per_shot = excluded.image_tokens_per_shot,
                    cache_write_5m_usd_per_1m = excluded.cache_write_5m_usd_per_1m,
                    cache_write_1h_usd_per_1m = excluded.cache_write_1h_usd_per_1m,
                    updated_at = excluded.updated_at",
                params![
                    row.model_pattern,
                    row.input_usd_per_1m,
                    row.cached_input_usd_per_1m,
                    row.output_usd_per_1m,
                    row.image_tokens_per_shot as i64,
                    row.cache_write_5m_usd_per_1m,
                    row.cache_write_1h_usd_per_1m,
                    row.updated_at
                ],
            )?;
            Ok(())
        })?;
        Ok(row)
    }

    pub fn resolve_pricing_for_model(&self, model: &str) -> Result<ModelPricingRow> {
        self.store.with_conn(|conn| resolve_pricing_with_conn(conn, model))
    }

    pub fn record_op(&self, input: &BrowserCostOpInput) -> Result<BrowserCostRun> {
        let session_id = if input.session_id.trim().is_empty() {
            "default".to_string()
        } else {
            input.session_id.trim().to_string()
        };
        let agent = if input.agent.trim().is_empty() {
            "browser-agent".to_string()
        } else {
            input.agent.trim().to_string()
        };
        let provider = if input.provider.trim().is_empty() {
            "local".to_string()
        } else {
            input.provider.trim().to_string()
        };
        let model = if input.model.trim().is_empty() {
            "default".to_string()
        } else {
            input.model.trim().to_string()
        };
        let now = now_unix_secs();

        let row = self.store.with_conn(|conn| {
            let pricing = resolve_pricing_with_conn(conn, &model)?;
            let raw_tokens = if input.is_screenshot {
                input.raw_tokens.max(pricing.image_tokens_per_shot)
            } else {
                input.raw_tokens
            };
            let delivered_tokens = if input.is_screenshot && !input.is_screenshot_dedup {
                input.delivered_tokens.max(pricing.image_tokens_per_shot)
            } else {
                input.delivered_tokens
            };
            let tokens_saved = raw_tokens.saturating_sub(delivered_tokens);
            let input_rate = pricing.input_usd_per_1m / 1_000_000.0;
            let op_baseline_usd = (raw_tokens as f64) * input_rate;
            let op_actual_usd = (delivered_tokens as f64) * input_rate;
            let op_saved_usd = (op_baseline_usd - op_actual_usd).max(0.0);

            conn.execute(
                "INSERT INTO browser_cost_runs (
                    session_id, thread_id, agent, provider, model, last_origin,
                    action_count, raw_tokens, delivered_tokens, tokens_saved,
                    screenshot_count, screenshot_dedup_hits, recipe_replays,
                    ax_stubs, ax_diffs, chrome_strips,
                    baseline_usd, actual_usd, saved_usd, started_at, updated_at
                ) VALUES (
                    ?1, ?2, ?3, ?4, ?5, ?6,
                    1, ?7, ?8, ?9,
                    ?10, ?11, ?12,
                    ?13, ?14, ?15,
                    ?16, ?17, ?18, ?19, ?19
                )
                ON CONFLICT(session_id) DO UPDATE SET
                    thread_id = COALESCE(excluded.thread_id, browser_cost_runs.thread_id),
                    agent = CASE WHEN excluded.agent != '' THEN excluded.agent ELSE browser_cost_runs.agent END,
                    provider = CASE WHEN excluded.provider != 'local' THEN excluded.provider ELSE browser_cost_runs.provider END,
                    model = CASE WHEN excluded.model NOT IN ('default', 'webview2-cdp') THEN excluded.model ELSE browser_cost_runs.model END,
                    last_origin = CASE WHEN excluded.last_origin != '' THEN excluded.last_origin ELSE browser_cost_runs.last_origin END,
                    action_count = browser_cost_runs.action_count + 1,
                    raw_tokens = browser_cost_runs.raw_tokens + excluded.raw_tokens,
                    delivered_tokens = browser_cost_runs.delivered_tokens + excluded.delivered_tokens,
                    tokens_saved = browser_cost_runs.tokens_saved + excluded.tokens_saved,
                    screenshot_count = browser_cost_runs.screenshot_count + excluded.screenshot_count,
                    screenshot_dedup_hits = browser_cost_runs.screenshot_dedup_hits + excluded.screenshot_dedup_hits,
                    recipe_replays = browser_cost_runs.recipe_replays + excluded.recipe_replays,
                    ax_stubs = browser_cost_runs.ax_stubs + excluded.ax_stubs,
                    ax_diffs = browser_cost_runs.ax_diffs + excluded.ax_diffs,
                    chrome_strips = browser_cost_runs.chrome_strips + excluded.chrome_strips,
                    baseline_usd = browser_cost_runs.baseline_usd + excluded.baseline_usd,
                    actual_usd = browser_cost_runs.actual_usd + excluded.actual_usd,
                    saved_usd = browser_cost_runs.saved_usd + excluded.saved_usd,
                    updated_at = excluded.updated_at",
                params![
                    session_id,
                    input.thread_id.as_deref(),
                    agent,
                    provider,
                    model,
                    input.origin.trim(),
                    raw_tokens as i64,
                    delivered_tokens as i64,
                    tokens_saved as i64,
                    i64::from(input.is_screenshot),
                    i64::from(input.is_screenshot_dedup),
                    i64::from(input.is_recipe_replay),
                    i64::from(input.is_ax_stub),
                    i64::from(input.is_ax_diff),
                    i64::from(input.is_chrome_strip),
                    op_baseline_usd,
                    op_actual_usd,
                    op_saved_usd,
                    now
                ],
            )?;

            let mut row = query_single_run(conn, &session_id)?;
            let pricing_rows = list_pricing_with_conn(conn)?;
            recompute_run_usd(&mut row, &pricing_rows);
            Ok(row)
        })?;
        self.store.notify_savings_recorded();
        Ok(row)
    }

    /// Build a live + historical browser cost summary, dynamically priced with current `model_pricing` rows.
    pub fn summary(
        &self,
        session_filter: Option<&str>,
        limit_runs: usize,
    ) -> Result<BrowserCostSummary> {
        let cap = limit_runs.clamp(1, 100);
        self.store.with_conn(|conn| summary_with_conn(conn, session_filter, cap))
    }

    /// Build a live + historical cost summary filtered to runs matching an origin prefix
    /// (for example `"android://"`), dynamically priced with current `model_pricing` rows.
    pub fn summary_for_origin_prefix(
        &self,
        origin_prefix: &str,
        session_filter: Option<&str>,
        limit_runs: usize,
    ) -> Result<BrowserCostSummary> {
        let cap = limit_runs.clamp(1, 100);
        let pfx = origin_prefix.trim();
        let filter = if pfx.is_empty() { None } else { Some(pfx) };
        self.store
            .with_conn(|conn| summary_with_conn_filtered(conn, filter, session_filter, cap))
    }

    /// Clear accumulated browser run history while preserving custom `model_pricing` overrides.
    pub fn reset(&self) -> Result<()> {
        self.store.with_conn(|conn| {
            conn.execute("DELETE FROM browser_cost_runs", [])?;
            Ok(())
        })?;
        self.store.notify_savings_recorded();
        Ok(())
    }
}

pub(crate) fn list_pricing_with_conn(conn: &Connection) -> Result<Vec<ModelPricingRow>> {
    let mut rows = Vec::new();
    if let Ok(mut stmt) = conn.prepare(
        "SELECT model_pattern, input_usd_per_1m, cached_input_usd_per_1m,
                output_usd_per_1m, image_tokens_per_shot,
                cache_write_5m_usd_per_1m, cache_write_1h_usd_per_1m, updated_at
         FROM model_pricing
         ORDER BY CASE WHEN model_pattern = 'default' THEN 1 ELSE 0 END, model_pattern ASC",
    ) {
        let iter = stmt.query_map([], |r| {
            Ok(ModelPricingRow {
                model_pattern: r.get(0)?,
                input_usd_per_1m: r.get(1)?,
                cached_input_usd_per_1m: r.get(2)?,
                output_usd_per_1m: r.get(3)?,
                image_tokens_per_shot: r.get::<_, i64>(4)?.max(64) as usize,
                cache_write_5m_usd_per_1m: r.get(5)?,
                cache_write_1h_usd_per_1m: r.get(6)?,
                updated_at: r.get(7)?,
            })
        })?;
        for item in iter {
            rows.push(item?);
        }
    }
    if rows.is_empty() {
        return Ok(default_pricing_profiles());
    }
    for def in default_pricing_profiles() {
        if !rows
            .iter()
            .any(|r| r.model_pattern.eq_ignore_ascii_case(&def.model_pattern))
        {
            rows.push(def);
        }
    }
    rows.sort_by(|a, b| {
        let a_def = a.model_pattern.eq_ignore_ascii_case("default");
        let b_def = b.model_pattern.eq_ignore_ascii_case("default");
        a_def
            .cmp(&b_def)
            .then_with(|| a.model_pattern.cmp(&b.model_pattern))
    });
    Ok(rows)
}

pub fn resolve_pricing_with_conn(conn: &Connection, model: &str) -> Result<ModelPricingRow> {
    let rows = list_pricing_with_conn(conn)?;
    Ok(resolve_pricing_from_rows(&rows, model))
}

fn pattern_matches_model(normalized: &str, pat: &str) -> bool {
    if pat.is_empty() {
        return false;
    }
    let bytes = normalized.as_bytes();
    let mut offset = 0usize;
    while let Some(rel) = normalized[offset..].find(pat) {
        let start = offset + rel;
        let end = start + pat.len();
        let left_ok = start == 0 || !bytes[start - 1].is_ascii_alphanumeric();
        let right_ok = end == bytes.len() || !bytes[end].is_ascii_alphanumeric();
        if left_ok && right_ok {
            return true;
        }
        offset = start + 1;
    }
    false
}

fn is_size_tier_pattern(pat: &str) -> bool {
    matches!(pat, "mini" | "nano" | "lite" | "flash" | "haiku")
}

pub fn resolve_pricing_from_rows(rows: &[ModelPricingRow], model: &str) -> ModelPricingRow {
    let normalized = crate::pricing::normalize_model_id(model);
    if !normalized.is_empty() {
        if let Some(exact) = rows
            .iter()
            .find(|r| r.model_pattern.eq_ignore_ascii_case(&normalized))
        {
            return exact.clone();
        }

        let mut best: Option<&ModelPricingRow> = None;
        for row in rows {
            let pat = row.model_pattern.to_ascii_lowercase();
            if pat == "default" || pat.is_empty() {
                continue;
            }
            if pattern_matches_model(&normalized, &pat) {
                let replace = match best {
                    None => true,
                    Some(cur) => {
                        let cur_pat = cur.model_pattern.to_ascii_lowercase();
                        match (is_size_tier_pattern(&pat), is_size_tier_pattern(&cur_pat)) {
                            // A specific lightweight tier modifier (e.g. "-mini" in "gpt-4o-mini")
                            // overrides a bare family prefix ("gpt-4o"), unless the existing pattern
                            // itself already qualifies that size tier (e.g. custom "gpt-4o-mini").
                            (true, false) => !cur_pat.contains(&pat),
                            (false, true) => pat.contains(&cur_pat),
                            _ => pat.len() > cur_pat.len(),
                        }
                    }
                };
                if replace {
                    best = Some(row);
                }
            }
        }
        if let Some(matched) = best {
            return matched.clone();
        }
    }

    rows.iter()
        .find(|r| r.model_pattern.eq_ignore_ascii_case("default"))
        .cloned()
        .unwrap_or_else(|| {
            default_pricing_profiles()
                .into_iter()
                .last()
                .expect("default profile exists")
        })
}

pub(crate) fn summary_with_conn(
    conn: &Connection,
    session_filter: Option<&str>,
    limit_runs: usize,
) -> Result<BrowserCostSummary> {
    summary_with_conn_filtered(conn, None, session_filter, limit_runs)
}

pub(crate) fn summary_with_conn_filtered(
    conn: &Connection,
    origin_prefix: Option<&str>,
    session_filter: Option<&str>,
    limit_runs: usize,
) -> Result<BrowserCostSummary> {
    let pricing = list_pricing_with_conn(conn)?;
    let mut stmt = conn.prepare(
        "SELECT session_id, thread_id, agent, provider, model, last_origin,
                action_count, raw_tokens, delivered_tokens, tokens_saved,
                screenshot_count, screenshot_dedup_hits, recipe_replays,
                ax_stubs, ax_diffs, chrome_strips,
                baseline_usd, actual_usd, saved_usd, started_at, updated_at
         FROM browser_cost_runs
         ORDER BY updated_at DESC, rowid DESC",
    )?;
    let mapped = stmt.query_map([], map_run_row)?;
    let mut all_runs = Vec::new();
    for item in mapped {
        let mut run = item?;
        if let Some(prefix) = origin_prefix {
            if !run.last_origin.starts_with(prefix) {
                continue;
            }
        }
        recompute_run_usd(&mut run, &pricing);
        all_runs.push(run);
    }

    let lifetime = aggregate_totals(&all_runs);
    let active_sid = session_filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| all_runs.first().map(|r| r.session_id.clone()));

    let session_runs: Vec<BrowserCostRun> = match active_sid.as_deref() {
        Some(sid) => all_runs
            .iter()
            .filter(|r| r.session_id == sid)
            .cloned()
            .collect(),
        None => Vec::new(),
    };
    let session = aggregate_totals(&session_runs);

    all_runs.truncate(limit_runs);

    Ok(BrowserCostSummary {
        lifetime,
        session,
        recent_runs: all_runs,
        pricing,
    })
}

fn query_single_run(conn: &Connection, session_id: &str) -> Result<BrowserCostRun> {
    conn.query_row(
        "SELECT session_id, thread_id, agent, provider, model, last_origin,
                action_count, raw_tokens, delivered_tokens, tokens_saved,
                screenshot_count, screenshot_dedup_hits, recipe_replays,
                ax_stubs, ax_diffs, chrome_strips,
                baseline_usd, actual_usd, saved_usd, started_at, updated_at
         FROM browser_cost_runs
         WHERE session_id = ?1",
        params![session_id],
        map_run_row,
    )
    .map_err(Into::into)
}

fn map_run_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<BrowserCostRun> {
    let raw_tokens = r.get::<_, i64>(7)?.max(0) as usize;
    let delivered_tokens = r.get::<_, i64>(8)?.max(0) as usize;
    let tokens_saved = r.get::<_, i64>(9)?.max(0) as usize;
    let baseline_usd: f64 = r.get(16)?;
    let actual_usd: f64 = r.get(17)?;
    let saved_usd: f64 = r.get(18)?;
    let cost_reduction_pct = if baseline_usd > 0.0 {
        (saved_usd / baseline_usd) * 100.0
    } else if raw_tokens > 0 {
        (tokens_saved as f64 / raw_tokens as f64) * 100.0
    } else {
        0.0
    };
    Ok(BrowserCostRun {
        session_id: r.get(0)?,
        thread_id: r.get(1)?,
        agent: r.get(2)?,
        provider: r.get(3)?,
        model: r.get(4)?,
        last_origin: r.get(5)?,
        action_count: r.get::<_, i64>(6)?.max(0) as usize,
        raw_tokens,
        delivered_tokens,
        tokens_saved,
        screenshot_count: r.get::<_, i64>(10)?.max(0) as usize,
        screenshot_dedup_hits: r.get::<_, i64>(11)?.max(0) as usize,
        recipe_replays: r.get::<_, i64>(12)?.max(0) as usize,
        ax_stubs: r.get::<_, i64>(13)?.max(0) as usize,
        ax_diffs: r.get::<_, i64>(14)?.max(0) as usize,
        chrome_strips: r.get::<_, i64>(15)?.max(0) as usize,
        baseline_usd,
        actual_usd,
        saved_usd,
        cost_reduction_pct,
        started_at: r.get(19)?,
        updated_at: r.get(20)?,
    })
}

fn recompute_run_usd(run: &mut BrowserCostRun, pricing_rows: &[ModelPricingRow]) {
    let pricing = resolve_pricing_from_rows(pricing_rows, &run.model);
    let rate = pricing.input_usd_per_1m / 1_000_000.0;
    run.baseline_usd = (run.raw_tokens as f64) * rate;
    run.actual_usd = (run.delivered_tokens as f64) * rate;
    run.saved_usd = (run.baseline_usd - run.actual_usd).max(0.0);
    run.cost_reduction_pct = if run.baseline_usd > 0.0 {
        (run.saved_usd / run.baseline_usd) * 100.0
    } else if run.raw_tokens > 0 {
        (run.tokens_saved as f64 / run.raw_tokens as f64) * 100.0
    } else {
        0.0
    };
}

fn aggregate_totals(runs: &[BrowserCostRun]) -> BrowserCostTotals {
    let mut tot = BrowserCostTotals {
        runs: runs.len(),
        ..Default::default()
    };
    for r in runs {
        tot.action_count += r.action_count;
        tot.raw_tokens += r.raw_tokens;
        tot.delivered_tokens += r.delivered_tokens;
        tot.tokens_saved += r.tokens_saved;
        tot.screenshot_count += r.screenshot_count;
        tot.screenshot_dedup_hits += r.screenshot_dedup_hits;
        tot.recipe_replays += r.recipe_replays;
        tot.ax_stubs += r.ax_stubs;
        tot.ax_diffs += r.ax_diffs;
        tot.chrome_strips += r.chrome_strips;
        tot.baseline_usd += r.baseline_usd;
        tot.actual_usd += r.actual_usd;
        tot.saved_usd += r.saved_usd;
    }
    tot.savings_percent = if tot.raw_tokens > 0 {
        (tot.tokens_saved as f64 / tot.raw_tokens as f64) * 100.0
    } else {
        0.0
    };
    tot.cost_reduction_pct = if tot.baseline_usd > 0.0 {
        (tot.saved_usd / tot.baseline_usd) * 100.0
    } else {
        tot.savings_percent
    };
    tot
}

fn validate_rate(label: &str, value: f64) -> Result<()> {
    if !value.is_finite() || value < 0.0 || value > 10_000.0 {
        return Err(CtxError::InvalidInput(format!(
            "{label} must be a finite number between 0 and 10000"
        )));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn records_browser_cost_runs_and_recalculates_on_custom_pricing() {
        let store = ContextStore::open_in_memory().unwrap();
        let cost = BrowserCostStore::new(store);

        // 1. Initial flash run: 5000 raw AX tokens -> 1000 delivered (chrome stripped + compressed)
        cost.record_op(&BrowserCostOpInput {
            session_id: "run-1".to_string(),
            thread_id: Some("t-1".to_string()),
            agent: "browser".to_string(),
            provider: "google".to_string(),
            model: "gemini-2.5-flash".to_string(),
            origin: "http://localhost:5173".to_string(),
            op_kind: "snapshot".to_string(),
            raw_tokens: 5_000,
            delivered_tokens: 1_000,
            is_chrome_strip: true,
            ..Default::default()
        })
        .unwrap();

        // 2. Identical screenshot deduped -> uses flash default image_tokens_per_shot (768) -> 15
        cost.record_op(&BrowserCostOpInput {
            session_id: "run-1".to_string(),
            thread_id: Some("t-1".to_string()),
            agent: "browser".to_string(),
            provider: "google".to_string(),
            model: "gemini-2.5-flash".to_string(),
            origin: "http://localhost:5173".to_string(),
            op_kind: "screenshot_dedup".to_string(),
            raw_tokens: 0,
            delivered_tokens: 15,
            is_screenshot: true,
            is_screenshot_dedup: true,
            ..Default::default()
        })
        .unwrap();

        let summary = cost.summary(Some("run-1"), 10).unwrap();
        assert_eq!(summary.session.runs, 1);
        assert_eq!(summary.session.action_count, 2);
        assert_eq!(summary.session.raw_tokens, 5_768);
        assert_eq!(summary.session.delivered_tokens, 1_015);
        assert_eq!(summary.session.tokens_saved, 4_753);
        assert_eq!(summary.session.screenshot_count, 1);
        assert_eq!(summary.session.screenshot_dedup_hits, 1);
        assert_eq!(summary.session.chrome_strips, 1);

        // Flash default is $0.30 / 1M input
        let expected_baseline = 5_768.0 * (0.30 / 1_000_000.0);
        let expected_actual = 1_015.0 * (0.30 / 1_000_000.0);
        assert!((summary.session.baseline_usd - expected_baseline).abs() < 1e-9);
        assert!((summary.session.actual_usd - expected_actual).abs() < 1e-9);
        assert!(summary.session.cost_reduction_pct > 80.0);

        // Parameterize custom pricing for flash: $1.20 / 1M input & 2000 image tokens
        cost.upsert_pricing(ModelPricingRow {
            model_pattern: "flash".to_string(),
            input_usd_per_1m: 1.20,
            cached_input_usd_per_1m: 0.25,
            output_usd_per_1m: 5.0,
            image_tokens_per_shot: 2_000,
            cache_write_5m_usd_per_1m: 0.0,
            cache_write_1h_usd_per_1m: 0.0,
            updated_at: 0,
        })
        .unwrap();

        // Summary immediately reflects updated pricing ($1.20 / 1M = 4x higher USD)
        let repriced = cost.summary(Some("run-1"), 10).unwrap();
        assert!((repriced.session.baseline_usd - expected_baseline * 4.0).abs() < 1e-9);
        assert!((repriced.session.actual_usd - expected_actual * 4.0).abs() < 1e-9);

        // Reset clears run history while preserving user pricing overrides
        cost.reset().unwrap();
        let after_reset = cost.summary(None, 10).unwrap();
        assert_eq!(after_reset.lifetime.runs, 0);
        let flash_row = after_reset
            .pricing
            .iter()
            .find(|r| r.model_pattern == "flash")
            .unwrap();
        assert_eq!(flash_row.input_usd_per_1m, 1.20);
        assert_eq!(flash_row.image_tokens_per_shot, 2_000);
    }

    #[test]
    fn longest_model_pattern_wins_over_shorter_matches() {
        let store = ContextStore::open_in_memory().unwrap();
        let cost = BrowserCostStore::new(store);
        cost.upsert_pricing(ModelPricingRow {
            model_pattern: "gemini-4-neon".to_string(),
            input_usd_per_1m: 4.5,
            cached_input_usd_per_1m: 0.9,
            output_usd_per_1m: 18.0,
            image_tokens_per_shot: 1200,
            cache_write_5m_usd_per_1m: 0.0,
            cache_write_1h_usd_per_1m: 0.0,
            updated_at: 0,
        })
        .unwrap();

        let matched = cost.resolve_pricing_for_model("antigravity/gemini-4-neon").unwrap();
        assert_eq!(matched.model_pattern, "gemini-4-neon");
        assert_eq!(matched.input_usd_per_1m, 4.5);

        let fallback = cost.resolve_pricing_for_model("unknown-local-llm").unwrap();
        assert_eq!(fallback.model_pattern, "default");
    }

    #[test]
    fn token_boundary_matching_prevents_mini_matching_gemini_and_merges_legacy_v4_defaults() {
        let store = ContextStore::open_in_memory().unwrap();
        // Simulate an existing v4 DB seeded before Gemini 4 profiles were added.
        store
            .with_conn(|conn| {
                conn.execute(
                    "DELETE FROM model_pricing WHERE model_pattern IN ('gemini-4-neon', 'neon', 'gemini-4-hydrogen', 'hydrogen')",
                    [],
                )?;
                Ok(())
            })
            .unwrap();
        let cost = BrowserCostStore::new(store);

        let neon = cost.resolve_pricing_for_model("antigravity/gemini-4-neon").unwrap();
        assert_eq!(neon.model_pattern, "gemini-4-neon");
        assert_eq!(neon.input_usd_per_1m, 2.50);

        let hydrogen = cost.resolve_pricing_for_model("gemini-4-hydrogen").unwrap();
        assert_eq!(hydrogen.model_pattern, "gemini-4-hydrogen");
        assert_eq!(hydrogen.input_usd_per_1m, 1.25);

        // Even an unrecognized gemini-* model must NOT match "mini" inside "ge[mini]".
        let unknown_gemini = cost.resolve_pricing_for_model("gemini-9-experimental").unwrap();
        assert_eq!(unknown_gemini.model_pattern, "default");

        // Actual "mini" models still match cleanly.
        let mini = cost.resolve_pricing_for_model("gpt-4o-mini").unwrap();
        assert_eq!(mini.model_pattern, "mini");
        assert_eq!(mini.input_usd_per_1m, 0.40);

        // Custom composite tier pattern ("gpt-4o-mini") still beats bare "mini" regardless of order.
        let custom_rows = vec![
            ModelPricingRow {
                model_pattern: "mini".to_string(),
                input_usd_per_1m: 0.40,
                output_usd_per_1m: 1.60,
                cached_input_usd_per_1m: 0.10,
                image_tokens_per_shot: 1024,
                cache_write_5m_usd_per_1m: 0.0,
                cache_write_1h_usd_per_1m: 0.0,
                updated_at: 0,
            },
            ModelPricingRow {
                model_pattern: "gpt-4o-mini".to_string(),
                input_usd_per_1m: 0.15,
                output_usd_per_1m: 0.60,
                cached_input_usd_per_1m: 0.075,
                image_tokens_per_shot: 1024,
                cache_write_5m_usd_per_1m: 0.0,
                cache_write_1h_usd_per_1m: 0.0,
                updated_at: 0,
            },
        ];
        let composite = resolve_pricing_from_rows(&custom_rows, "gpt-4o-mini-2025");
        assert_eq!(composite.model_pattern, "gpt-4o-mini");
        assert_eq!(composite.input_usd_per_1m, 0.15);
    }

    #[test]
    fn invokes_post_record_hook_on_record_op() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        let engine = crate::ContextEngine::open_in_memory().unwrap();
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        engine.set_on_savings_hook(Some(Arc::new(move || {
            hits_clone.fetch_add(1, Ordering::SeqCst);
        })));

        engine
            .browser_cost()
            .record_op(&BrowserCostOpInput {
                session_id: "bc-hook".to_string(),
                agent: "browser".to_string(),
                provider: "google".to_string(),
                model: "gemini-2.5-flash".to_string(),
                origin: "http://localhost:5173".to_string(),
                op_kind: "snapshot".to_string(),
                raw_tokens: 1000,
                delivered_tokens: 200,
                is_ax_diff: true,
                ..Default::default()
            })
            .unwrap();

        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn model_pricing_cache_write_columns_round_trip_and_serde_default() {
        let store = ContextStore::open_in_memory().unwrap();
        let cost = BrowserCostStore::new(store);

        cost.upsert_pricing(ModelPricingRow {
            model_pattern: "claude-opus-5-5".to_string(),
            input_usd_per_1m: 15.0,
            cached_input_usd_per_1m: 0.75,
            output_usd_per_1m: 75.0,
            image_tokens_per_shot: 1600,
            cache_write_5m_usd_per_1m: 18.75,
            cache_write_1h_usd_per_1m: 30.0,
            updated_at: 0,
        })
        .unwrap();

        let listed = cost.list_pricing().unwrap();
        let row = listed
            .iter()
            .find(|r| r.model_pattern == "claude-opus-5-5")
            .expect("upserted row present");
        assert!((row.cache_write_5m_usd_per_1m - 18.75).abs() < 1e-9);
        assert!((row.cache_write_1h_usd_per_1m - 30.0).abs() < 1e-9);

        let legacy_json = r#"{
            "modelPattern": "legacy-model",
            "inputUsdPer1m": 2.0,
            "cachedInputUsdPer1m": 0.2,
            "outputUsdPer1m": 8.0,
            "imageTokensPerShot": 1024,
            "updatedAt": 123
        }"#;
        let parsed: ModelPricingRow = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(parsed.cache_write_5m_usd_per_1m, 0.0);
        assert_eq!(parsed.cache_write_1h_usd_per_1m, 0.0);
    }
}
