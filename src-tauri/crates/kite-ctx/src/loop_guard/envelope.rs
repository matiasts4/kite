//! Adaptive per-repository p90 ended-green turn envelope persisted in SQLite `repo_envelopes`.

use std::str::FromStr;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::economy_config::LoopGuardLevel;
use crate::error::Result;
use crate::loop_guard::rules::{scaled_thresholds, LoopThresholds};
use crate::loop_guard::state::SpiralSnapshot;
use crate::store::{now_unix_secs, ContextStore};

/// Maximum number of ended-green turns retained per `(repo_key, host)` in `repo_envelopes`.
pub const MAX_RESOLVED_TURNS: usize = 500;

/// Minimum ended-green samples required before computing an adaptive p90 envelope.
pub const DEFAULT_MIN_SAMPLES: usize = 5;

/// Safety margin applied to `p90(resolved_turns)`.
pub const DEFAULT_ENVELOPE_MARGIN: f64 = 1.25;

/// Multiplier applied to `envelope` to compute adaptive `backstop_turns`.
pub const BACKSTOP_ENVELOPE_MULTIPLIER: f64 = 2.5;

/// Per-repository, per-host ended-green turn envelope tracker.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnvelopeTracker {
    pub repo_key: String,
    pub host: String,
    pub level: LoopGuardLevel,
    pub resolved_turns: Vec<usize>,
    pub resolved_snaps: Vec<SpiralSnapshot>,
    pub updated_at: i64,
}

impl EnvelopeTracker {
    pub fn new(repo_key: impl Into<String>, host: impl Into<String>, level: LoopGuardLevel) -> Self {
        Self {
            repo_key: repo_key.into(),
            host: host.into(),
            level,
            resolved_turns: Vec::new(),
            resolved_snaps: Vec::new(),
            updated_at: now_unix_secs(),
        }
    }

    /// Push a resolved (ended-green) turn sample, evicting the oldest if over [`MAX_RESOLVED_TURNS`].
    pub fn push_resolved(&mut self, cum_turns: usize, snap: SpiralSnapshot) {
        if self.resolved_turns.len() >= MAX_RESOLVED_TURNS {
            let overflow = self.resolved_turns.len() - MAX_RESOLVED_TURNS + 1;
            self.resolved_turns.drain(0..overflow);
        }
        self.resolved_turns.push(cum_turns);

        if self.resolved_snaps.len() >= MAX_RESOLVED_TURNS {
            let overflow = self.resolved_snaps.len() - MAX_RESOLVED_TURNS + 1;
            self.resolved_snaps.drain(0..overflow);
        }
        self.resolved_snaps.push(snap);
        self.updated_at = now_unix_secs();
    }

    /// Compute `p90(resolved_turns) * margin`, returning `None` until `resolved_turns.len() >= min_samples`.
    pub fn envelope(&self, min_samples: usize, margin: f64) -> Option<f64> {
        if self.resolved_turns.len() < min_samples {
            return None;
        }
        p90(&self.resolved_turns).map(|p| p * margin)
    }

    /// Compute the default envelope (`min_samples = 5`, `margin = 1.25`).
    pub fn current_envelope(&self) -> Option<f64> {
        self.envelope(DEFAULT_MIN_SAMPLES, DEFAULT_ENVELOPE_MARGIN)
    }

    /// Compute adapted [`LoopThresholds`] for the given preset, floored against the preset baseline.
    pub fn adapted_thresholds(&self, level: LoopGuardLevel) -> LoopThresholds {
        adapt_thresholds(scaled_thresholds(level), self.current_envelope())
    }
}

/// Linear-interpolated 90th percentile of `values`. Returns `None` if `values` is empty.
pub fn p90(values: &[usize]) -> Option<f64> {
    if values.is_empty() {
        return None;
    }
    let mut sorted = values.to_vec();
    sorted.sort_unstable();
    let len = sorted.len();
    if len == 1 {
        return Some(sorted[0] as f64);
    }
    let idx = 0.90 * (len - 1) as f64;
    let lo = idx.floor() as usize;
    let hi = idx.ceil() as usize;
    let frac = idx - lo as f64;
    let v_lo = sorted[lo] as f64;
    let v_hi = sorted[hi] as f64;
    Some(v_lo + frac * (v_hi - v_lo))
}

/// Scale `base` thresholds dynamically from an adaptive `envelope`, floored against `base`.
pub fn adapt_thresholds(base: LoopThresholds, envelope: Option<f64>) -> LoopThresholds {
    let Some(env) = envelope else {
        return base;
    };
    if !env.is_finite() || env <= 0.0 {
        return base;
    }

    let scale = (env / (base.min_turns.max(1) as f64)).max(1.0);
    let scale_usize = |v: usize| -> usize { ((v as f64) * scale).round().max(v as f64) as usize };

    let backstop = (env * BACKSTOP_ENVELOPE_MULTIPLIER)
        .ceil()
        .max(base.backstop_turns as f64) as usize;

    // Slight stagnation relaxation for genuinely huge repos, floored at base.stagnation and capped at 0.85.
    let stagnation = if scale > 1.5 {
        (base.stagnation + 0.05).min(0.85)
    } else {
        base.stagnation
    };

    LoopThresholds {
        gate_min_turns: scale_usize(base.gate_min_turns),
        gate_error_outputs: scale_usize(base.gate_error_outputs),
        min_turns: scale_usize(base.min_turns),
        edit_churn: scale_usize(base.edit_churn),
        distinct_edit_files: scale_usize(base.distinct_edit_files),
        error_outputs: scale_usize(base.error_outputs),
        stagnation: stagnation.max(base.stagnation),
        backstop_turns: backstop,
    }
}

/// Load an [`EnvelopeTracker`] for `(repo_key, host)` from `repo_envelopes`.
pub fn load_envelope(
    store: &ContextStore,
    repo_key: &str,
    host: &str,
) -> Result<Option<EnvelopeTracker>> {
    store.with_conn(|conn| {
        let row: Option<(String, String, String, i64)> = conn
            .query_row(
                "SELECT level, resolved_turns_json, resolved_snaps_json, updated_at
                 FROM repo_envelopes
                 WHERE repo_key = ?1 AND host = ?2",
                params![repo_key, host],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()?;

        match row {
            None => Ok(None),
            Some((level_str, turns_json, snaps_json, updated_at)) => {
                let level = LoopGuardLevel::from_str(&level_str).unwrap_or_default();
                let resolved_turns: Vec<usize> = serde_json::from_str(&turns_json)?;
                let resolved_snaps: Vec<SpiralSnapshot> = serde_json::from_str(&snaps_json)?;
                Ok(Some(EnvelopeTracker {
                    repo_key: repo_key.to_string(),
                    host: host.to_string(),
                    level,
                    resolved_turns,
                    resolved_snaps,
                    updated_at,
                }))
            }
        }
    })
}

/// Persist an [`EnvelopeTracker`] into `repo_envelopes`.
pub fn save_envelope(store: &ContextStore, tracker: &EnvelopeTracker) -> Result<()> {
    let turns_json = serde_json::to_string(&tracker.resolved_turns)?;
    let snaps_json = serde_json::to_string(&tracker.resolved_snaps)?;
    let updated_at = if tracker.updated_at > 0 {
        tracker.updated_at
    } else {
        now_unix_secs()
    };

    store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO repo_envelopes
                (repo_key, host, level, resolved_turns_json, resolved_snaps_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(repo_key, host) DO UPDATE SET
                level = excluded.level,
                resolved_turns_json = excluded.resolved_turns_json,
                resolved_snaps_json = excluded.resolved_snaps_json,
                updated_at = excluded.updated_at",
            params![
                tracker.repo_key,
                tracker.host,
                tracker.level.as_str(),
                turns_json,
                snaps_json,
                updated_at
            ],
        )?;
        Ok(())
    })
}

/// Record a completed turn into `repo_envelopes` **strictly causally**:
/// only when `resolved_proxy == true` (and `cum_turns > 0`) is the sample appended.
/// Returns the resulting adaptive envelope (if `>= DEFAULT_MIN_SAMPLES`).
pub fn record_turn(
    store: &ContextStore,
    repo_key: &str,
    host: &str,
    level: LoopGuardLevel,
    cum_turns: usize,
    snap: &SpiralSnapshot,
    resolved_proxy: bool,
) -> Result<Option<f64>> {
    let mut tracker = load_envelope(store, repo_key, host)?
        .unwrap_or_else(|| EnvelopeTracker::new(repo_key, host, level));
    tracker.level = level;

    if resolved_proxy && cum_turns > 0 {
        tracker.push_resolved(cum_turns, snap.clone());
        save_envelope(store, &tracker)?;
    }

    Ok(tracker.current_envelope())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn p90_linear_interpolation_and_outlier_resistance() {
        // 1..=10 -> idx = 0.9 * 9 = 8.1 -> 9 + 0.1*(10-9) = 9.1
        let vals: Vec<usize> = (1..=10).collect();
        let p = p90(&vals).expect("p90");
        assert!((p - 9.1).abs() < 1e-6);

        // Single extreme outlier among 20 normal turns does not blow up p90 proportionally.
        let mut with_outlier = vec![6; 19];
        with_outlier.push(200);
        let p_out = p90(&with_outlier).expect("p90 outlier");
        assert!(p_out < 30.0);
    }

    #[test]
    fn causal_safety_ignores_unresolved_turns_and_requires_min_samples() {
        let store = ContextStore::open_in_memory().expect("in-memory store");
        let snap = SpiralSnapshot::default();

        // 4 resolved turns -> still None (< 5 samples)
        for i in 1..=4 {
            let env = record_turn(&store, "repo-a", "antigravity", LoopGuardLevel::Default, 8 + i, &snap, true)
                .expect("record");
            assert!(env.is_none());
        }

        // Unresolved turns (resolved_proxy = false) MUST NOT feed the envelope.
        for _ in 0..10 {
            let env = record_turn(&store, "repo-a", "antigravity", LoopGuardLevel::Default, 99, &snap, false)
                .expect("record");
            assert!(env.is_none());
        }

        // 5th resolved turn -> activates envelope
        let env = record_turn(&store, "repo-a", "antigravity", LoopGuardLevel::Default, 12, &snap, true)
            .expect("record")
            .expect("envelope should activate at 5 samples");
        assert!((env - 12.0 * 1.25).abs() < 1e-6);

        let loaded = load_envelope(&store, "repo-a", "antigravity")
            .expect("load")
            .expect("exists");
        assert_eq!(loaded.resolved_turns.len(), 5);
        assert!(!loaded.resolved_turns.contains(&99));
    }

    #[test]
    fn adapt_thresholds_scales_backstop_and_floors_against_preset() {
        let base = scaled_thresholds(LoopGuardLevel::Default);
        let adapted = adapt_thresholds(base.clone(), Some(20.0));
        assert_eq!(adapted.backstop_turns, 50); // 20.0 * 2.5
        assert!(adapted.min_turns >= base.min_turns);
        assert!(adapted.edit_churn >= base.edit_churn);
        assert!(adapted.distinct_edit_files >= base.distinct_edit_files);
        assert!(adapted.error_outputs >= base.error_outputs);
    }
}
