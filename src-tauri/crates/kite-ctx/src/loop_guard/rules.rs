//! Loop-guard thresholds, Tier-0 gate, heuristic spiral detection, abort assessment, and leakage-safe redirects.

use serde::{Deserialize, Serialize};

use crate::economy_config::LoopGuardLevel;
use crate::loop_guard::judge::JudgeVerdict;
use crate::loop_guard::state::SpiralState;

/// Tunable thresholds for loop detection and escalation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LoopThresholds {
    pub gate_min_turns: usize,
    pub gate_error_outputs: usize,
    pub min_turns: usize,
    pub edit_churn: usize,
    pub distinct_edit_files: usize,
    pub error_outputs: usize,
    pub stagnation: f64,
    pub backstop_turns: usize,
}

/// Decision produced by folding a tool call into [`crate::loop_guard::turn::TurnGuard`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum LoopDecision {
    /// First-stage redirect: inject an ephemeral system/tool-result note and reset segment state.
    Nudge { reason: String, text: String },
    /// Post-nudge escalation: mark the turn aborted and surface a one-line user-facing alert.
    Abort { reason: String, notice: String },
}

/// Baseline preset thresholds for a [`LoopGuardLevel`].
pub fn scaled_thresholds(level: LoopGuardLevel) -> LoopThresholds {
    match level {
        LoopGuardLevel::Aggressive => LoopThresholds {
            gate_min_turns: 6,
            gate_error_outputs: 3,
            min_turns: 6,
            edit_churn: 5,
            distinct_edit_files: 3,
            error_outputs: 3,
            stagnation: 0.40,
            backstop_turns: 18,
        },
        LoopGuardLevel::Default => LoopThresholds {
            gate_min_turns: 8,
            gate_error_outputs: 4,
            min_turns: 8,
            edit_churn: 7,
            distinct_edit_files: 4,
            error_outputs: 4,
            stagnation: 0.50,
            backstop_turns: 25,
        },
        LoopGuardLevel::Conservative => LoopThresholds {
            gate_min_turns: 12,
            gate_error_outputs: 6,
            min_turns: 12,
            edit_churn: 10,
            distinct_edit_files: 6,
            error_outputs: 6,
            stagnation: 0.60,
            backstop_turns: 35,
        },
    }
}

/// Tier-0 free gate: opens only when the segment has enough turns AND shows repeated failure
/// signatures or elevated error outputs. Productive long turns with changing failures stay closed.
pub fn gate_for_judge(state: &SpiralState, thr: &LoopThresholds) -> bool {
    state.turns >= thr.gate_min_turns.max(thr.min_turns)
        && (state.repeated_fail_sigs >= 1 || state.error_outputs >= thr.gate_error_outputs)
}

/// Heuristic spiral check: conjunction of turn count, edit churn or file spread, error volume,
/// and failure-signature stagnation.
pub fn is_stuck(state: &SpiralState, thr: &LoopThresholds) -> bool {
    state.turns >= thr.min_turns
        && (state.edit_churn() >= thr.edit_churn
            || state.distinct_edit_files() >= thr.distinct_edit_files)
        && state.error_outputs >= thr.error_outputs
        && state.stagnation() >= thr.stagnation
}

/// Assess whether the current segment/turn should trigger a redirect or abort.
///
/// Order of precedence:
/// 1. Hard backstop (`cum_turns >= thr.backstop_turns && is_stuck(state, thr)`) — judge cannot veto.
/// 2. Explicit Tier-1 judge verdict (if confident `>= 0.60`).
/// 3. Fallback heuristic (`is_stuck(state, thr)`), respecting `envelope` when present.
pub fn assess_abort(
    state: &SpiralState,
    cum_turns: usize,
    envelope: Option<f64>,
    judge_verdict: Option<&JudgeVerdict>,
    thr: &LoopThresholds,
) -> Option<String> {
    if cum_turns >= thr.backstop_turns && is_stuck(state, thr) {
        return Some("hard_backstop".to_string());
    }

    if let Some(verdict) = judge_verdict {
        if verdict.stuck == Some(true) && verdict.confidence >= 0.60 {
            let reason = if verdict.reason.is_empty() {
                "judge_stuck".to_string()
            } else {
                format!("judge:{}", verdict.reason)
            };
            return Some(reason);
        }
        if verdict.stuck == Some(false) {
            return None;
        }
    }

    if !is_stuck(state, thr) {
        return None;
    }

    if let Some(env) = envelope {
        if (state.turns as f64) < env && (cum_turns as f64) < env {
            return None;
        }
    }

    Some("heuristic_spiral".to_string())
}

/// Build a leakage-safe redirect message mirroring the agent's own recent actions and asking
/// for a materially different hypothesis. Never instructs the agent to stop or give up.
pub fn nudge_text(state: &SpiralState) -> String {
    let mut top_files: Vec<(&String, &usize)> = state.edit_counts.iter().collect();
    top_files.sort_by(|a, b| b.1.cmp(a.1).then_with(|| a.0.cmp(b.0)));
    let file_summary = if top_files.is_empty() {
        "the current target".to_string()
    } else {
        top_files
            .into_iter()
            .take(3)
            .map(|(name, count)| format!("{name} ({count}x)"))
            .collect::<Vec<_>>()
            .join(", ")
    };

    format!(
        "Loop-guard check: this segment has {turns} tool calls, {errors} error outputs ({repeats} repeated failure signature(s)), and repeated edits on [{files}]. \
         Step back from the current patch pattern: re-read the exact failure output, question your core assumption, and try a materially different hypothesis or diagnostic check.",
        turns = state.turns,
        errors = state.error_outputs,
        repeats = state.repeated_fail_sigs,
        files = file_summary,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_stuck_state() -> SpiralState {
        let mut st = SpiralState::default();
        st.turns = 10;
        for _ in 0..8 {
            st.record_edit("src/parser.rs");
        }
        for _ in 0..5 {
            st.record_error(Some("error[E0308]: mismatched types"));
        }
        st
    }

    #[test]
    fn hard_backstop_cannot_be_vetoed_by_judge() {
        let st = make_stuck_state();
        let thr = scaled_thresholds(LoopGuardLevel::Default);
        let veto = JudgeVerdict {
            stuck: Some(false),
            confidence: 0.95,
            reason: "productive".to_string(),
            ..Default::default()
        };
        assert_eq!(assess_abort(&st, 10, None, Some(&veto), &thr), None);
        assert_eq!(
            assess_abort(&st, thr.backstop_turns, None, Some(&veto), &thr).as_deref(),
            Some("hard_backstop")
        );
    }

    #[test]
    fn nudge_text_mirrors_files_and_never_tells_agent_to_stop() {
        let st = make_stuck_state();
        let msg = nudge_text(&st);
        assert!(msg.contains("parser.rs (8x)"));
        assert!(msg.contains("materially different hypothesis"));
        assert!(!msg.to_ascii_lowercase().contains("abort"));
        assert!(!msg.to_ascii_lowercase().contains("give up"));
    }
}
