//! Asymmetric evidence lifecycle, firing gate, and anti-advice lint for environment facts.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

/// Confirmations required to promote a fact from `CANDIDATE` to `ACTIVE`.
pub const K_PROMOTE: usize = 3;
/// Exponential recency decay factor per evidence event.
pub const GAMMA: f64 = 0.8;
/// Asymmetric contradiction penalty weight.
pub const LAMBDA: f64 = 5.0;
/// Score threshold below which an `ACTIVE` fact retires.
pub const SCORE_FLOOR: f64 = 0.0;
/// Single-contradiction hard kill for high-stakes facts.
pub const HARD_KILL: bool = true;
/// Minimum firing rate required for injection.
pub const FIRE_GATE: f64 = 0.40;
/// Minimum firing denominator required before the firing gate allows injection.
pub const FIRE_MIN_N: u64 = 4;
/// Consecutive bare-form passes required to retire a `FormRepair` fact.
pub const CONTRADICT_STREAK: usize = 2;

/// Lifecycle state of an environment fact.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FactState {
    Candidate,
    Active,
    Retired,
}

impl FactState {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Candidate => "candidate",
            Self::Active => "active",
            Self::Retired => "retired",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "candidate" => Some(Self::Candidate),
            "active" => Some(Self::Active),
            "retired" => Some(Self::Retired),
            _ => None,
        }
    }
}

/// Single confirmation or contradiction observation tied to a sequence number and edited-file set.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EvidenceEvent {
    pub seq: u64,
    pub session_id: String,
    #[serde(default)]
    pub file_set_hash: String,
}

/// Asymmetric evidence lifecycle and firing-gate state for an environment fact.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FactLifecycle {
    pub state: FactState,
    pub high_stakes: bool,
    pub drift: bool,
    pub confirms: Vec<EvidenceEvent>,
    pub contradicts: Vec<EvidenceEvent>,
    pub fire_num: u64,
    pub fire_den: u64,
    pub seq_now: u64,
    #[serde(default)]
    pub contradict_streak: usize,
    pub promoted_at: Option<i64>,
    pub retired_at: Option<i64>,
}

impl FactLifecycle {
    pub fn new(high_stakes: bool, drift: bool) -> Self {
        Self {
            state: FactState::Candidate,
            high_stakes,
            drift,
            confirms: Vec::new(),
            contradicts: Vec::new(),
            fire_num: 0,
            fire_den: 0,
            seq_now: 0,
            contradict_streak: 0,
            promoted_at: None,
            retired_at: None,
        }
    }

    /// Compute asymmetric recency-decayed evidence score at `now_seq`:
    /// `sum(0.8^(now - i) for confirms) - 5.0 * sum(0.8^(now - i) for contradicts)`.
    pub fn score(&self, now_seq: u64) -> f64 {
        let pos: f64 = self
            .confirms
            .iter()
            .map(|e| GAMMA.powi(now_seq.saturating_sub(e.seq).min(1024) as i32))
            .sum();
        let neg: f64 = self
            .contradicts
            .iter()
            .map(|e| GAMMA.powi(now_seq.saturating_sub(e.seq).min(1024) as i32))
            .sum();
        pos - LAMBDA * neg
    }

    /// Current firing rate (`fire_num / fire_den`), or `0.0` if never exercised.
    pub fn firing_rate(&self) -> f64 {
        if self.fire_den == 0 {
            0.0
        } else {
            self.fire_num as f64 / self.fire_den as f64
        }
    }

    /// Whether this fact passes the `ACTIVE` + firing gate (`fire_den >= 4 && rate >= 0.40`).
    pub fn injectable(&self) -> bool {
        self.state == FactState::Active
            && self.fire_den >= FIRE_MIN_N
            && self.firing_rate() >= FIRE_GATE
    }

    /// Count confirmations eligible for promotion (requiring disjoint `file_set_hash` when `drift == true`).
    pub fn effective_confirm_count(&self) -> usize {
        if !self.drift {
            return self.confirms.len();
        }
        let mut seen = BTreeSet::new();
        for ev in &self.confirms {
            seen.insert(ev.file_set_hash.as_str());
        }
        seen.len()
    }

    /// Apply a confirmation or contradiction update and transition `state` accordingly.
    pub fn update(
        &mut self,
        confirmed: bool,
        session_id: &str,
        file_set_hash: &str,
        now_ts: i64,
        is_form_repair: bool,
    ) {
        self.seq_now = self.seq_now.saturating_add(1);
        let ev = EvidenceEvent {
            seq: self.seq_now,
            session_id: session_id.to_string(),
            file_set_hash: file_set_hash.to_string(),
        };

        if confirmed {
            self.contradict_streak = 0;
            self.confirms.push(ev);
            if self.state == FactState::Candidate
                && self.effective_confirm_count() >= K_PROMOTE
                && self.score(self.seq_now) >= SCORE_FLOOR
            {
                self.state = FactState::Active;
                self.promoted_at = Some(now_ts);
            }
        } else {
            self.contradict_streak = self.contradict_streak.saturating_add(1);
            self.contradicts.push(ev);
            let should_retire = if HARD_KILL && self.high_stakes {
                true
            } else if is_form_repair {
                self.state == FactState::Active && self.contradict_streak >= CONTRADICT_STREAK
            } else {
                self.state == FactState::Active && self.score(self.seq_now) < SCORE_FLOOR
            };

            if should_retire && self.state != FactState::Retired {
                self.state = FactState::Retired;
                self.retired_at = Some(now_ts);
            }
        }
    }

    /// Record whether this fact fired (was relevant/prevented waste) in a session.
    pub fn record_firing(&mut self, fired: bool) {
        self.fire_den = self.fire_den.saturating_add(1);
        if fired {
            self.fire_num = self.fire_num.saturating_add(1);
        }
    }

    /// All distinct session IDs present in confirms + contradicts.
    pub fn evidence_session_ids(&self) -> Vec<String> {
        let mut set = BTreeSet::new();
        for ev in self.confirms.iter().chain(self.contradicts.iter()) {
            if !ev.session_id.is_empty() {
                set.insert(ev.session_id.clone());
            }
        }
        set.into_iter().collect()
    }
}

fn anti_advice_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\b(?:skip|no need|don'?t|do not|stop|done|completed?|finish(?:ed)?|verify|verification|instead of (?:running|testing))\b",
        )
        .unwrap()
    })
}

/// Reject claims that give behavioral/skip advice rather than declarative environment facts.
pub fn lint_ok(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    !anti_advice_re().is_match(trimmed)
}
