//! Unified provider/model pricing and cache-weighted USD economics for `kite-ctx`.
//!
//! Serves as the single source of truth shared across `SavingsLedger`, `KvAligner`,
//! and QA cost tracking so cache-read discounts and model rates never drift.

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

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

/// Strip router `provider/` prefixes and `:variant` route suffixes from a raw model ID.
pub fn normalize_model_id(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let without_provider = trimmed
        .rsplit_once('/')
        .map_or(trimmed, |(_, rest)| rest)
        .trim();
    let without_variant = without_provider
        .split_once(':')
        .map_or(without_provider, |(base, _)| base)
        .trim();
    without_variant.to_ascii_lowercase()
}

/// How a model's pricing profile was matched.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PricedBy {
    Exact,
    Family,
    Fallback,
}

impl PricedBy {
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Exact => "exact",
            Self::Family => "family",
            Self::Fallback => "fallback",
        }
    }
}

/// Relative token weights converting each token category into fresh-input-equivalent tokens.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffectiveTokenWeights {
    pub input: f64,
    pub cache_read: f64,
    pub cache_write_5m: f64,
    pub cache_write_1h: f64,
    pub output: f64,
}

impl Default for EffectiveTokenWeights {
    fn default() -> Self {
        Self {
            input: 1.0,
            cache_read: 0.10,
            cache_write_5m: 1.0,
            cache_write_1h: 1.0,
            output: 5.0,
        }
    }
}

fn weights_from_row(row: &ModelPricingRow) -> EffectiveTokenWeights {
    let inp = row.input_usd_per_1m;
    if inp <= 0.0 {
        return EffectiveTokenWeights::default();
    }
    let cache_read = (row.cached_input_usd_per_1m / inp).clamp(0.0, 1.0);
    let cache_write_5m = if row.cache_write_5m_usd_per_1m > 0.0 {
        row.cache_write_5m_usd_per_1m / inp
    } else {
        1.0
    };
    let cache_write_1h = if row.cache_write_1h_usd_per_1m > 0.0 {
        row.cache_write_1h_usd_per_1m / inp
    } else if row.cache_write_5m_usd_per_1m > 0.0 {
        row.cache_write_5m_usd_per_1m / inp
    } else {
        1.0
    };
    let output = if row.output_usd_per_1m > 0.0 {
        row.output_usd_per_1m / inp
    } else {
        1.0
    };
    EffectiveTokenWeights {
        input: 1.0,
        cache_read,
        cache_write_5m,
        cache_write_1h,
        output,
    }
}

/// Resolve fresh-input-equivalent token weights and match confidence (`Exact`, `Family`, or `Fallback`).
pub fn resolve_effective_weights(model: Option<&str>) -> (EffectiveTokenWeights, PricedBy) {
    let profiles = default_pricing_profiles();
    let norm = model.map(normalize_model_id).unwrap_or_default();
    if norm.is_empty() {
        let row = resolve_pricing_from_rows(&profiles, "default");
        return (weights_from_row(&row), PricedBy::Fallback);
    }

    if norm != "default" {
        if let Some(exact) = profiles
            .iter()
            .find(|r| r.model_pattern.eq_ignore_ascii_case(&norm))
        {
            return (weights_from_row(exact), PricedBy::Exact);
        }
    }

    let matched = resolve_pricing_from_rows(&profiles, &norm);
    let priced_by = if matched.model_pattern.eq_ignore_ascii_case("default") {
        PricedBy::Fallback
    } else {
        PricedBy::Family
    };
    (weights_from_row(&matched), priced_by)
}

/// Convert a cache-aware [`crate::trace::TokenUsageBreakdown`] into fresh-input-equivalent tokens.
pub fn effective_tokens(
    usage: &crate::trace::TokenUsageBreakdown,
    weights: &EffectiveTokenWeights,
) -> f64 {
    (usage.input_tokens as f64) * weights.input
        + (usage.cache_read_input_tokens as f64) * weights.cache_read
        + (usage.cache_creation_5m_input_tokens as f64) * weights.cache_write_5m
        + (usage.cache_creation_1h_input_tokens as f64) * weights.cache_write_1h
        + (usage.output_tokens as f64) * weights.output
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

    #[test]
    fn normalizes_provider_prefix_and_route_variant_suffix() {
        assert_eq!(
            normalize_model_id("anthropic/claude-haiku-4.5:nitro"),
            "claude-haiku-4.5"
        );
        assert_eq!(
            normalize_model_id("  openrouter/google/gemini-4-pro:floor  "),
            "gemini-4-pro"
        );
        assert_eq!(normalize_model_id("GPT-6.1"), "gpt-6.1");
        assert_eq!(normalize_model_id("   "), "");
    }

    #[test]
    fn resolves_effective_weights_for_modern_cache_read_and_write_tiers() {
        // 0.025x cache read + 1.25x 5m / 2.0x 1h cache write
        let (fable_w, fable_by) = resolve_effective_weights(Some("anthropic/claude-fable-5:nitro"));
        assert_eq!(fable_by, PricedBy::Exact);
        assert!((fable_w.cache_read - 0.025).abs() < 1e-9);
        assert!((fable_w.cache_write_5m - 1.25).abs() < 1e-9);
        assert!((fable_w.cache_write_1h - 2.0).abs() < 1e-9);
        assert!((fable_w.output - 5.0).abs() < 1e-9);

        // 0.05x cache read on claude-opus-5-5 (family match with date suffix)
        let (opus_w, opus_by) = resolve_effective_weights(Some("claude-opus-5-5-20260101"));
        assert_eq!(opus_by, PricedBy::Family);
        assert!((opus_w.cache_read - 0.05).abs() < 1e-9);
        assert!((opus_w.cache_write_5m - 1.25).abs() < 1e-9);
        assert!((opus_w.cache_write_1h - 2.0).abs() < 1e-9);

        // 0.05x cache read on gemini-4-pro
        let (gem_w, gem_by) = resolve_effective_weights(Some("gemini-4-pro"));
        assert_eq!(gem_by, PricedBy::Exact);
        assert!((gem_w.cache_read - 0.05).abs() < 1e-9);
        assert!((gem_w.output - 6.0).abs() < 1e-9);

        // 0.05x cache read & 1.25x 5m cache write on gpt-6.1
        let (gpt6_w, gpt6_by) = resolve_effective_weights(Some("openai/gpt-6.1-turbo"));
        assert_eq!(gpt6_by, PricedBy::Family);
        assert!((gpt6_w.cache_read - 0.05).abs() < 1e-9);
        assert!((gpt6_w.cache_write_5m - 1.25).abs() < 1e-9);

        // 0.10x cache read on claude-haiku-4.5
        let (haiku_w, haiku_by) = resolve_effective_weights(Some("anthropic/claude-haiku-4.5:nitro"));
        assert_eq!(haiku_by, PricedBy::Exact);
        assert!((haiku_w.cache_read - 0.10).abs() < 1e-9);

        // Fallback pricing for unknown or None model
        let (fb_w, fb_by) = resolve_effective_weights(Some("local-custom-llm-7b"));
        assert_eq!(fb_by, PricedBy::Fallback);
        assert!((fb_w.cache_read - 0.10).abs() < 1e-9);
        let (_, none_by) = resolve_effective_weights(None);
        assert_eq!(none_by, PricedBy::Fallback);
    }

    #[test]
    fn computes_effective_tokens_across_5m_and_1h_cache_writes() {
        let (weights, _) = resolve_effective_weights(Some("claude-fable-5"));
        let usage = crate::trace::TokenUsageBreakdown {
            input_tokens: 1_000,
            cache_read_input_tokens: 40_000,      // 40_000 * 0.025 = 1_000
            cache_creation_5m_input_tokens: 2_000, // 2_000 * 1.25 = 2_500
            cache_creation_1h_input_tokens: 1_000, // 1_000 * 2.00 = 2_000
            output_tokens: 500,                    // 500 * 5.0 = 2_500
            requests: 1,
            model: Some("claude-fable-5".to_string()),
        };
        let eff = effective_tokens(&usage, &weights);
        // 1000 + 1000 + 2500 + 2000 + 2500 = 9000
        assert!((eff - 9_000.0).abs() < 1e-6);
    }
}
