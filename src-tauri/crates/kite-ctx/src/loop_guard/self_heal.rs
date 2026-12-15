//! Self-healing suppression for ignored compression nudges.

use serde::{Deserialize, Serialize};

/// Number of consecutive ignored nudged rounds before suppression engages.
pub const SELF_HEAL_WINDOW: usize = 5;

/// Maximum suppression duration in milliseconds (10 minutes).
pub const SELF_HEAL_SUPPRESS_CAP_MS: i64 = 10 * 60 * 1000;

/// Current nudge-suppression status for a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum SelfHealStatus {
    Active,
    SuppressedNudge {
        since_ms: i64,
        ignored_streak: usize,
    },
}

/// Tracks consecutive ignored compression nudges and lifts suppression on fold progress or TTL.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NudgeSelfHealTracker {
    last_reduction_key: Option<String>,
    idle_streak: usize,
    suppressed_since_ms: Option<i64>,
}

impl NudgeSelfHealTracker {
    /// Creates a new tracker in the active state.
    pub fn new() -> Self {
        Self::default()
    }

    /// Evaluates one round, updating the ignored-nudge streak and suppression state.
    pub fn evaluate_round(
        &mut self,
        now_ms: i64,
        reduction_key: &str,
        nudge_injected: bool,
    ) -> SelfHealStatus {
        if let Some(since) = self.suppressed_since_ms {
            if now_ms.saturating_sub(since) >= SELF_HEAL_SUPPRESS_CAP_MS {
                self.suppressed_since_ms = None;
                self.idle_streak = 0;
            }
        }

        match &self.last_reduction_key {
            Some(prev) if prev != reduction_key => {
                self.last_reduction_key = Some(reduction_key.to_string());
                self.suppressed_since_ms = None;
                self.idle_streak = 0;
                return SelfHealStatus::Active;
            }
            None => {
                self.last_reduction_key = Some(reduction_key.to_string());
            }
            Some(_) => {}
        }

        if let Some(since) = self.suppressed_since_ms {
            return SelfHealStatus::SuppressedNudge {
                since_ms: since,
                ignored_streak: self.idle_streak,
            };
        }

        if nudge_injected {
            self.idle_streak += 1;
            if self.idle_streak >= SELF_HEAL_WINDOW {
                self.suppressed_since_ms = Some(now_ms);
                return SelfHealStatus::SuppressedNudge {
                    since_ms: now_ms,
                    ignored_streak: self.idle_streak,
                };
            }
        }

        SelfHealStatus::Active
    }

    /// Returns `true` if nudges are currently suppressed at `now_ms`.
    pub fn is_nudge_suppressed(&self, now_ms: i64) -> bool {
        match self.suppressed_since_ms {
            Some(since) => now_ms.saturating_sub(since) < SELF_HEAL_SUPPRESS_CAP_MS,
            None => false,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn arms_after_five_ignored_nudges_and_expires_after_ttl() {
        let mut tracker = NudgeSelfHealTracker::new();
        for i in 0..4 {
            let status = tracker.evaluate_round(i * 1_000, "r0", true);
            assert_eq!(status, SelfHealStatus::Active);
            assert!(!tracker.is_nudge_suppressed(i * 1_000));
        }

        let armed = tracker.evaluate_round(5_000, "r0", true);
        assert_eq!(
            armed,
            SelfHealStatus::SuppressedNudge {
                since_ms: 5_000,
                ignored_streak: 5,
            }
        );
        assert!(tracker.is_nudge_suppressed(5_000 + SELF_HEAL_SUPPRESS_CAP_MS - 1));
        assert!(!tracker.is_nudge_suppressed(5_000 + SELF_HEAL_SUPPRESS_CAP_MS));

        let expired = tracker.evaluate_round(5_000 + SELF_HEAL_SUPPRESS_CAP_MS, "r0", false);
        assert_eq!(expired, SelfHealStatus::Active);
    }

    #[test]
    fn lifts_immediately_on_committed_reduction_even_without_nudge() {
        let mut tracker = NudgeSelfHealTracker::new();
        for i in 0..SELF_HEAL_WINDOW {
            tracker.evaluate_round(i as i64 * 1_000, "fold-0", true);
        }
        assert!(tracker.is_nudge_suppressed(10_000));

        let recovered = tracker.evaluate_round(11_000, "fold-1", false);
        assert_eq!(recovered, SelfHealStatus::Active);
        assert!(!tracker.is_nudge_suppressed(11_000));

        // Needs a fresh full window after recovery
        for i in 0..4 {
            assert_eq!(
                tracker.evaluate_round(12_000 + i * 1_000, "fold-1", true),
                SelfHealStatus::Active
            );
        }
    }
}
