//! Unified provider/model pricing and cache-weighted USD economics for `kite-ctx`.
//!
//! Serves as the single source of truth shared across `SavingsLedger`, `KvAligner`,
//! and QA cost tracking so cache-read discounts and model rates never drift.

use rusqlite::Connection;

pub use crate::browser_cost::{
    default_pricing_profiles, resolve_pricing_from_rows, resolve_pricing_with_conn, ModelPricingRow,
};

/// Default fraction of multi-turn context tokens served from provider prompt cache (`80%`),
/// used when computing realistic cache-weighted USD savings alongside uncached gross USD.
pub const DEFAULT_CACHED_CONTEXT_SHARE: f64 = 0.80;

/// Compute the effective blended input USD per token for a model profile given `cached_share`
/// (`0.0` = 100% uncached input, `0.80` = 80% cached + 20% fresh uncached).
pub fn weighted_input_usd_per_token(row: &ModelPricingRow, cached_share: f64) -> f64 {
    let share = cached_share.clamp(0.0, 1.0);
    let uncached = row.input_usd_per_1m.max(0.0);
    let cached = row.cached_input_usd_per_1m.max(0.0).min(uncached);
    ((1.0 - share) * uncached + share * cached) / 1_000_000.0
}

/// Resolve both uncached and cache-weighted USD per input token for `model` using SQLite overrides
/// when present, falling back cleanly to `default_pricing_profiles()`.
pub fn resolve_input_usd_rates_with_conn(conn: &Connection, model: &str) -> (f64, f64) {
    let row = resolve_pricing_with_conn(conn, model)
        .unwrap_or_else(|_| resolve_pricing_from_rows(&default_pricing_profiles(), model));
    let uncached = row.input_usd_per_1m.max(0.0) / 1_000_000.0;
    let weighted = weighted_input_usd_per_token(&row, DEFAULT_CACHED_CONTEXT_SHARE);
    (uncached, weighted)
}

/// Effective cache-read discount factor (`cached_input / input`, clamped `0.05..=1.0`) derived
/// directly from the unified pricing profile for a provider/model name.
pub fn cache_read_factor_for_model(model_or_provider: &str) -> f64 {
    let row = resolve_pricing_from_rows(&default_pricing_profiles(), model_or_provider);
    if row.input_usd_per_1m > 0.0 {
        (row.cached_input_usd_per_1m / row.input_usd_per_1m).clamp(0.05, 1.0)
    } else {
        0.50
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn computes_honest_cache_weighted_rate_below_uncached_rate() {
        let profiles = default_pricing_profiles();
        let neon = resolve_pricing_from_rows(&profiles, "gemini-4-neon");
        let uncached = neon.input_usd_per_1m / 1_000_000.0;
        let weighted = weighted_input_usd_per_token(&neon, DEFAULT_CACHED_CONTEXT_SHARE);
        assert!(weighted > 0.0);
        assert!(weighted < uncached);
        // 0.20 * 2.50 + 0.80 * 0.25 = 0.50 + 0.20 = 0.70 / 1M
        assert!((weighted * 1_000_000.0 - 0.70).abs() < 1e-6);
    }
}
