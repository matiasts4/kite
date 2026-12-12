//! Tier-1 optional async judge prompt builder, verdict parser, linear backoff, and pluggable backend trait.

use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::loop_guard::state::SpiralState;

/// Stale timeout in seconds before an unanswered pending judge call is cleared.
pub const JUDGE_STALE_TIMEOUT_SECS: i64 = 300;

/// Initial backoff gap (in tool-call turns) after a `productive` judge verdict.
pub const JUDGE_BACKOFF_INITIAL: usize = 5;

/// Linear backoff step size (5 -> 10 -> 15 -> 20).
pub const JUDGE_BACKOFF_STEP: usize = 5;

/// Maximum backoff gap (in tool-call turns) between judge evaluations.
pub const JUDGE_BACKOFF_MAX: usize = 20;

/// System prompt for the Tier-1 stuck-loop classifier.
pub const STUCK_JUDGE_SYSTEM: &str = "\
You are a concise runtime loop classifier for a coding agent.
Given ONLY a leakage-safe digest of recent tool calls, error-signature hashes, and repository envelope, \
decide whether the agent is stuck in a unproductive failure spiral or making genuine progress.
Respond with strict JSON ONLY:
{\"stuck\": true|false|null, \"confidence\": 0.0..1.0, \"reason\": \"short_snake_case\", \"nudge_override\": null|\"optional 1-2 sentence redirect\"}
Never instruct the agent to stop, finish, or give up; if stuck, suggest a concrete alternative hypothesis.";

/// System prompt for an optional redirect-nudge writer.
pub const NUDGE_WRITER_SYSTEM: &str = "\
Write a 1-2 sentence redirect note for a coding agent that is repeating the same failing edit/test cycle.
Mirror the agent's own recent files and failure pattern from the digest without leaking any code or secrets, \
and ask for a materially different hypothesis. Never tell the agent to stop or abort.";

/// Structured verdict returned by a [`LoopJudgeBackend`].
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct JudgeVerdict {
    pub stuck: Option<bool>,
    pub confidence: f64,
    pub reason: String,
    pub nudge_override: Option<String>,
    pub effective_tokens: f64,
}

/// Prompt payload passed to [`LoopJudgeBackend::evaluate`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct JudgePrompt {
    pub system: String,
    pub user: String,
}

impl JudgePrompt {
    /// Build a stuck-classifier prompt from a leakage-safe [`SpiralState`] digest.
    pub fn for_stuck_judge(state: &SpiralState, envelope: Option<f64>, recent_n: usize) -> Self {
        let digest = state.recent_digest(recent_n, envelope);
        Self {
            system: STUCK_JUDGE_SYSTEM.to_string(),
            user: format!("Recent turn digest:\n{digest}"),
        }
    }

    /// Build a nudge-writer prompt from a leakage-safe [`SpiralState`] digest.
    pub fn for_nudge_writer(state: &SpiralState, envelope: Option<f64>, recent_n: usize) -> Self {
        let digest = state.recent_digest(recent_n, envelope);
        Self {
            system: NUDGE_WRITER_SYSTEM.to_string(),
            user: format!("Recent turn digest:\n{digest}"),
        }
    }
}

/// Pluggable backend for optional Tier-1 LLM loop evaluation.
pub trait LoopJudgeBackend: Send + Sync {
    fn evaluate(&self, prompt: &JudgePrompt) -> Result<JudgeVerdict>;
}

/// Default offline/zero-LLM judge backend that always returns an inconclusive verdict (`stuck: None`).
#[derive(Debug, Clone, Copy, Default)]
pub struct NoopJudgeBackend;

impl LoopJudgeBackend for NoopJudgeBackend {
    fn evaluate(&self, _prompt: &JudgePrompt) -> Result<JudgeVerdict> {
        Ok(JudgeVerdict::default())
    }
}

/// Advance linear backoff (`5 -> 10 -> 15 -> 20`, capped at `20`).
pub fn next_judge_gap(current_gap: usize) -> usize {
    if current_gap < JUDGE_BACKOFF_INITIAL {
        JUDGE_BACKOFF_INITIAL
    } else {
        (current_gap + JUDGE_BACKOFF_STEP).min(JUDGE_BACKOFF_MAX)
    }
}

/// Return `true` if a pending judge request started at `started_at` has exceeded [`JUDGE_STALE_TIMEOUT_SECS`].
pub fn is_judge_stale(started_at: i64, now_secs: i64) -> bool {
    now_secs.saturating_sub(started_at) >= JUDGE_STALE_TIMEOUT_SECS
}

/// Parse a raw JSON (or fenced markdown JSON) judge response into [`JudgeVerdict`].
///
/// Fails open (`stuck: None`) on malformed output so judge parse errors never crash or block a turn.
pub fn parse_judge_verdict(raw: &str) -> JudgeVerdict {
    let trimmed = raw.trim();
    let json_slice = extract_json_object(trimmed).unwrap_or(trimmed);

    #[derive(Deserialize)]
    struct RawVerdict {
        stuck: Option<bool>,
        #[serde(default)]
        confidence: f64,
        #[serde(default)]
        reason: String,
        #[serde(default)]
        nudge_override: Option<String>,
        #[serde(default)]
        effective_tokens: f64,
    }

    match serde_json::from_str::<RawVerdict>(json_slice) {
        Ok(parsed) => JudgeVerdict {
            stuck: parsed.stuck,
            confidence: parsed.confidence.clamp(0.0, 1.0),
            reason: parsed.reason.trim().to_string(),
            nudge_override: parsed
                .nudge_override
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty()),
            effective_tokens: parsed.effective_tokens.max(0.0),
        },
        Err(_) => JudgeVerdict {
            stuck: None,
            confidence: 0.0,
            reason: "malformed_judge_output".to_string(),
            nudge_override: None,
            effective_tokens: 0.0,
        },
    }
}

fn extract_json_object(input: &str) -> Option<&str> {
    let start = input.find('{')?;
    let end = input.rfind('}')?;
    if end >= start {
        Some(&input[start..=end])
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linear_backoff_progresses_5_10_15_20() {
        assert_eq!(next_judge_gap(0), 5);
        assert_eq!(next_judge_gap(5), 10);
        assert_eq!(next_judge_gap(10), 15);
        assert_eq!(next_judge_gap(15), 20);
        assert_eq!(next_judge_gap(20), 20);
    }

    #[test]
    fn parse_judge_verdict_handles_fenced_json_and_malformed_fail_open() {
        let fenced = "```json\n{\"stuck\": true, \"confidence\": 0.92, \"reason\": \"same_compile_error\", \"nudge_override\": \"Try checking the trait bound.\"}\n```";
        let v = parse_judge_verdict(fenced);
        assert_eq!(v.stuck, Some(true));
        assert!((v.confidence - 0.92).abs() < 1e-6);
        assert_eq!(v.reason, "same_compile_error");
        assert_eq!(
            v.nudge_override.as_deref(),
            Some("Try checking the trait bound.")
        );

        let bad = parse_judge_verdict("not valid json at all");
        assert_eq!(bad.stuck, None);
        assert_eq!(bad.reason, "malformed_judge_output");
    }
}
