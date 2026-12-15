//! Terminal-turn degeneracy detection for empty, budget-exhausted, or hanging turns.

use serde::{Deserialize, Serialize};

const HANGING_MAX_CHARS: usize = 400;

const ACTION_INTENT_CUES: &[&str] = &[
    "let me",
    "i'll",
    "i\u{2019}ll",
    "i will",
    "going to",
    "running",
    "checking",
    "testing",
    "inspecting",
    "applying",
    "updating",
    "fixing",
    "building",
    "verifying",
    "reading",
    "searching",
    "patching",
    "executing",
    "looking into",
    "let's",
    "let\u{2019}s",
];

const SUMMARY_REQUEST_CUES: &[&str] = &[
    "summarize",
    "summary",
    "compaction",
    "compact",
    "recap",
    "tl;dr",
    "tldr",
    "resumen",
    "resumir",
    "resúmeme",
    "in plain text",
    "bullet points",
    "key takeaways",
    "overview",
];

/// Classification of a degenerate terminal assistant turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum DegenerateKind {
    EmptyTerminalTurn,
    MaxOutputExhausted,
    HangingAnnouncement,
}

/// Inputs describing a completed model turn without tool calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TerminalTurnOutcome<'a> {
    pub finish_reason: Option<&'a str>,
    pub visible_text: &'a str,
    pub tool_calls: usize,
    pub saw_reasoning: bool,
    pub last_user_text: Option<&'a str>,
}

/// Diagnostic verdict returned when a terminal turn is degenerate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DegenerateVerdict {
    pub kind: DegenerateKind,
    pub message: String,
}

/// Returns `true` when `reason` indicates output-token budget exhaustion.
pub fn is_max_output_reason(reason: Option<&str>) -> bool {
    let Some(raw) = reason else {
        return false;
    };
    matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "length" | "max_tokens" | "incomplete" | "max_output_tokens"
    )
}

/// Returns `true` when `text` is a short action announcement ending in `:`, `...`, or `…`
/// with balanced code fences (never tripping on a truncated open code block).
pub fn ends_with_hanging_announcement(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() || trimmed.chars().count() > HANGING_MAX_CHARS {
        return false;
    }
    if trimmed.matches("```").count() % 2 != 0 {
        return false;
    }
    if !(trimmed.ends_with(':') || trimmed.ends_with("...") || trimmed.ends_with('\u{2026}')) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    ACTION_INTENT_CUES.iter().any(|cue| lower.contains(cue))
}

/// Returns `true` when the preceding user prompt explicitly asked for a plain-text summary.
pub fn request_expects_prose_summary(last_user_text: Option<&str>) -> bool {
    let Some(text) = last_user_text else {
        return false;
    };
    let lower = text.to_lowercase();
    SUMMARY_REQUEST_CUES.iter().any(|cue| lower.contains(cue))
}

/// Evaluates a completed turn for empty, budget-exhausted, or hanging-announcement degeneracy.
pub fn evaluate_terminal_turn(outcome: &TerminalTurnOutcome<'_>) -> Option<DegenerateVerdict> {
    if outcome.tool_calls > 0 {
        return None;
    }

    let visible_empty = outcome.visible_text.trim().is_empty();

    if is_max_output_reason(outcome.finish_reason) && visible_empty {
        let message = if outcome.saw_reasoning {
            "Model exhausted output token budget inside reasoning without emitting visible text."
        } else {
            "Model exhausted output token budget without emitting visible text."
        };
        return Some(DegenerateVerdict {
            kind: DegenerateKind::MaxOutputExhausted,
            message: message.to_string(),
        });
    }

    let is_normal_stop = match outcome
        .finish_reason
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        None | Some("") | Some("end_turn") | Some("stop") | Some("completed") => true,
        _ => false,
    };

    if is_normal_stop && visible_empty {
        return Some(DegenerateVerdict {
            kind: DegenerateKind::EmptyTerminalTurn,
            message: "Model completed turn with zero visible text and zero tool calls.".to_string(),
        });
    }

    if !visible_empty
        && !request_expects_prose_summary(outcome.last_user_text)
        && ends_with_hanging_announcement(outcome.visible_text)
    {
        return Some(DegenerateVerdict {
            kind: DegenerateKind::HangingAnnouncement,
            message: "Model ended with a short action announcement and zero tool calls."
                .to_string(),
        });
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_terminal_turn_flagged_on_normal_stop() {
        let outcome = TerminalTurnOutcome {
            finish_reason: Some("end_turn"),
            visible_text: "   \n ",
            tool_calls: 0,
            saw_reasoning: false,
            last_user_text: None,
        };
        let verdict = evaluate_terminal_turn(&outcome).expect("should flag empty turn");
        assert_eq!(verdict.kind, DegenerateKind::EmptyTerminalTurn);
    }

    #[test]
    fn max_output_exhausted_flagged_when_visible_empty() {
        for reason in ["length", "MAX_TOKENS", "incomplete", "max_output_tokens"] {
            let outcome = TerminalTurnOutcome {
                finish_reason: Some(reason),
                visible_text: "",
                tool_calls: 0,
                saw_reasoning: true,
                last_user_text: None,
            };
            let verdict = evaluate_terminal_turn(&outcome).expect("should flag max output");
            assert_eq!(verdict.kind, DegenerateKind::MaxOutputExhausted);
        }
    }

    #[test]
    fn hanging_announcement_flagged_and_exempts_open_fence_and_summary() {
        let hanging = TerminalTurnOutcome {
            finish_reason: Some("end_turn"),
            visible_text: "Let me run the unit tests now:",
            tool_calls: 0,
            saw_reasoning: false,
            last_user_text: Some("Fix the failing parser"),
        };
        let verdict = evaluate_terminal_turn(&hanging).expect("should flag hanging announcement");
        assert_eq!(verdict.kind, DegenerateKind::HangingAnnouncement);

        // Open code fence must not trip
        let open_fence = TerminalTurnOutcome {
            finish_reason: Some("length"),
            visible_text: "Let me show you:\n```rust\nfn main() {",
            tool_calls: 0,
            saw_reasoning: false,
            last_user_text: None,
        };
        assert_eq!(evaluate_terminal_turn(&open_fence), None);

        // Explicit summary request must be exempt
        let summary_req = TerminalTurnOutcome {
            finish_reason: Some("end_turn"),
            visible_text: "I will summarize the changes we made:",
            tool_calls: 0,
            saw_reasoning: false,
            last_user_text: Some("Please summarize what we changed in plain text."),
        };
        assert_eq!(evaluate_terminal_turn(&summary_req), None);
    }

    #[test]
    fn tool_calls_present_never_flagged() {
        let outcome = TerminalTurnOutcome {
            finish_reason: Some("end_turn"),
            visible_text: "",
            tool_calls: 1,
            saw_reasoning: false,
            last_user_text: None,
        };
        assert_eq!(evaluate_terminal_turn(&outcome), None);
    }
}
