use serde::{Deserialize, Serialize};

/// Structural classification of the current conversation turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum TurnKind {
    NewUserAsk,
    MechanicalContinuation,
    ErrorContinuation,
    Unknown,
}

/// Structural content block kind (content-blind; zero regex inspection).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub enum StructuralBlock {
    Text,
    Image,
    Document,
    ToolResult { is_error: bool },
}

/// Minimal structural message view required for turn classification.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StructuralMessage {
    pub role: String,
    pub text: Option<String>,
    pub blocks: Vec<StructuralBlock>,
}

/// Ascending reasoning-effort ladder.
pub const EFFORT_LADDER: &[&str] = &["minimal", "low", "medium", "high", "xhigh"];

/// Default XML-style sentinel wrapping appended output-steering directives.
pub const DEFAULT_STEERING_SENTINEL: &str = "<kite_output_steering>";

/// Configuration for structural output-side steering.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutputSteeringConfig {
    pub enabled: bool,
    pub verbosity_level: u8,
    pub effort_routing: bool,
    pub effort_floor: String,
}

impl Default for OutputSteeringConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            verbosity_level: 2,
            effort_routing: true,
            effort_floor: "low".to_string(),
        }
    }
}

/// Deterministic output-steering decision for a single turn.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OutputSteeringDecision {
    pub turn_kind: TurnKind,
    pub verbosity_level: u8,
    pub lower_effort: bool,
    pub effort_floor: &'static str,
}

/// Pure structural turn classifier inspecting ONLY the final message.
///
/// Zero content regexes are used:
/// - Final message must have `role == "user"` (otherwise `Unknown`).
/// - Plain non-empty `text` => `NewUserAsk`.
/// - Otherwise scans `blocks`:
///   - Any `Text`, `Image`, or `Document` => `NewUserAsk`.
///   - All `ToolResult` with at least one `is_error == true` => `ErrorContinuation`.
///   - All clean `ToolResult` => `MechanicalContinuation`.
///   - Empty or other => `Unknown`.
pub fn classify_turn(messages: &[StructuralMessage]) -> TurnKind {
    let Some(last) = messages.last() else {
        return TurnKind::Unknown;
    };
    if last.role != "user" {
        return TurnKind::Unknown;
    }

    if let Some(text) = &last.text {
        if !text.trim().is_empty() {
            return TurnKind::NewUserAsk;
        }
    }

    if last.blocks.is_empty() {
        return TurnKind::Unknown;
    }

    let mut saw_tool_result = false;
    let mut saw_error = false;
    for block in &last.blocks {
        match block {
            StructuralBlock::Text | StructuralBlock::Image | StructuralBlock::Document => {
                return TurnKind::NewUserAsk;
            }
            StructuralBlock::ToolResult { is_error } => {
                saw_tool_result = true;
                if *is_error {
                    saw_error = true;
                }
            }
        }
    }

    if !saw_tool_result {
        TurnKind::Unknown
    } else if saw_error {
        TurnKind::ErrorContinuation
    } else {
        TurnKind::MechanicalContinuation
    }
}

fn effort_index(value: &str) -> Option<usize> {
    let normalized = value.trim().to_ascii_lowercase();
    EFFORT_LADDER.iter().position(|&item| item == normalized)
}

fn resolve_effort_floor(floor: &str) -> &'static str {
    effort_index(floor)
        .map(|idx| EFFORT_LADDER[idx])
        .unwrap_or("low")
}

/// Clamp `current` effort downward to `floor` strictly when `current > floor`.
///
/// Never raises effort; returns `None` if `current` is absent, unrecognized,
/// or already `<= floor` (or if `floor` is unrecognized).
pub fn clamp_effort_to_floor(current: Option<&str>, floor: &str) -> Option<&'static str> {
    let current_str = current?;
    let cur_idx = effort_index(current_str)?;
    let floor_idx = effort_index(floor)?;
    if cur_idx > floor_idx {
        Some(EFFORT_LADDER[floor_idx])
    } else {
        None
    }
}

/// Frozen byte-stable verbosity directives for levels `1..=4` (`0` = `None`).
///
/// Every directive explicitly preserves technical accuracy, negations, and
/// safety warnings while tightening prose filler.
pub fn verbosity_directive(level: u8) -> Option<&'static str> {
    match level {
        0 => None,
        1 => Some(
            "Be concise and direct. Omit filler and pleasantries while preserving technical accuracy, negations, and safety warnings.",
        ),
        2 => Some(
            "Keep responses concise and structured. Lead with the answer or action, avoid repeating prompt context, and preserve all technical accuracy, negations, and safety warnings.",
        ),
        3 => Some(
            "Respond tersely with minimal prose. Use short bullets or code only, never pad explanations, and preserve all technical accuracy, negations, and safety warnings.",
        ),
        4 => Some(
            "Maximum brevity: output only the essential result, diff, or command. Zero filler or preamble; preserve exact technical facts, negations, and safety warnings.",
        ),
        _ => None,
    }
}

fn closing_sentinel(sentinel: &str) -> String {
    if sentinel.starts_with('<') && sentinel.ends_with('>') && sentinel.len() > 2 {
        format!("</{}", &sentinel[1..])
    } else {
        format!("{sentinel}_end")
    }
}

/// Render a sentinel-wrapped steering block for `level` (`None` when `level == 0` or invalid).
pub fn render_steering_block(level: u8, sentinel: &str) -> Option<String> {
    let directive = verbosity_directive(level)?;
    let open = if sentinel.is_empty() {
        DEFAULT_STEERING_SENTINEL
    } else {
        sentinel
    };
    let close = closing_sentinel(open);
    Some(format!("{open}\n{directive}\n{close}"))
}

/// Apply `block` to `existing` system prompt at the tail (never prepending).
///
/// If an existing sentinel block is present, replaces it in place. If the
/// existing sentinel block is byte-identical to `block`, returns
/// `(existing.to_string(), false)` without modifying anything.
pub fn apply_steering_to_prompt(existing: &str, block: &str, sentinel: &str) -> (String, bool) {
    let open = if sentinel.is_empty() {
        DEFAULT_STEERING_SENTINEL
    } else {
        sentinel
    };
    let close = closing_sentinel(open);

    if let Some(start) = existing.find(open) {
        if let Some(rel_end) = existing[start..].find(&close) {
            let end = start + rel_end + close.len();
            if &existing[start..end] == block {
                return (existing.to_string(), false);
            }
            let updated = format!("{}{}{}", &existing[..start], block, &existing[end..]);
            return (updated, true);
        }
    }

    if existing.is_empty() {
        return (block.to_string(), true);
    }

    let updated = if existing.ends_with("\n\n") {
        format!("{existing}{block}")
    } else if existing.ends_with('\n') {
        format!("{existing}\n{block}")
    } else {
        format!("{existing}\n\n{block}")
    };
    (updated, true)
}

/// Compute the structural output-steering decision for the current turn.
pub fn decide_output_steering(
    messages: &[StructuralMessage],
    config: &OutputSteeringConfig,
) -> OutputSteeringDecision {
    let turn_kind = classify_turn(messages);
    let effort_floor = resolve_effort_floor(&config.effort_floor);

    if !config.enabled {
        return OutputSteeringDecision {
            turn_kind,
            verbosity_level: 0,
            lower_effort: false,
            effort_floor,
        };
    }

    let verbosity_level = config.verbosity_level.min(4);
    let lower_effort = config.effort_routing && turn_kind == TurnKind::MechanicalContinuation;

    OutputSteeringDecision {
        turn_kind,
        verbosity_level,
        lower_effort,
        effort_floor,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user_text(text: &str) -> StructuralMessage {
        StructuralMessage {
            role: "user".to_string(),
            text: Some(text.to_string()),
            blocks: Vec::new(),
        }
    }

    fn user_blocks(blocks: Vec<StructuralBlock>) -> StructuralMessage {
        StructuralMessage {
            role: "user".to_string(),
            text: None,
            blocks,
        }
    }

    #[test]
    fn classifies_turn_kinds_structurally_without_content_regexes() {
        assert_eq!(classify_turn(&[]), TurnKind::Unknown);
        assert_eq!(
            classify_turn(&[StructuralMessage {
                role: "assistant".to_string(),
                text: Some("done".to_string()),
                blocks: Vec::new(),
            }]),
            TurnKind::Unknown
        );
        assert_eq!(classify_turn(&[user_text("fix the bug")]), TurnKind::NewUserAsk);
        assert_eq!(
            classify_turn(&[user_blocks(vec![
                StructuralBlock::ToolResult { is_error: false },
                StructuralBlock::Image,
            ])]),
            TurnKind::NewUserAsk
        );
        assert_eq!(
            classify_turn(&[user_blocks(vec![
                StructuralBlock::ToolResult { is_error: false },
                StructuralBlock::ToolResult { is_error: false },
            ])]),
            TurnKind::MechanicalContinuation
        );
        assert_eq!(
            classify_turn(&[user_blocks(vec![
                StructuralBlock::ToolResult { is_error: false },
                StructuralBlock::ToolResult { is_error: true },
            ])]),
            TurnKind::ErrorContinuation
        );
        assert_eq!(classify_turn(&[user_blocks(vec![])]), TurnKind::Unknown);
    }

    #[test]
    fn effort_clamp_is_monotonically_non_increasing() {
        assert_eq!(clamp_effort_to_floor(Some("xhigh"), "low"), Some("low"));
        assert_eq!(clamp_effort_to_floor(Some("high"), "medium"), Some("medium"));
        assert_eq!(clamp_effort_to_floor(Some("low"), "low"), None);
        assert_eq!(clamp_effort_to_floor(Some("minimal"), "low"), None);
        assert_eq!(clamp_effort_to_floor(None, "low"), None);
        assert_eq!(clamp_effort_to_floor(Some("custom_unknown"), "low"), None);
        assert_eq!(clamp_effort_to_floor(Some("high"), "unknown_floor"), None);
    }

    #[test]
    fn steering_prompt_application_is_tail_only_and_idempotent() {
        let base = "System prompt header.\nFollow project rules.";
        let block_l2 = render_steering_block(2, DEFAULT_STEERING_SENTINEL).unwrap();
        let (applied, changed1) =
            apply_steering_to_prompt(base, &block_l2, DEFAULT_STEERING_SENTINEL);
        assert!(changed1);
        assert!(applied.starts_with(base));
        assert!(applied.ends_with(&block_l2));

        let (reapplied, changed2) =
            apply_steering_to_prompt(&applied, &block_l2, DEFAULT_STEERING_SENTINEL);
        assert!(!changed2);
        assert_eq!(reapplied, applied);

        let block_l4 = render_steering_block(4, DEFAULT_STEERING_SENTINEL).unwrap();
        let (updated, changed3) =
            apply_steering_to_prompt(&applied, &block_l4, DEFAULT_STEERING_SENTINEL);
        assert!(changed3);
        assert!(updated.starts_with(base));
        assert!(updated.ends_with(&block_l4));
        assert!(!updated.contains("Keep responses concise and structured"));
    }

    #[test]
    fn verbosity_levels_zero_through_four_and_decision_routing() {
        assert!(verbosity_directive(0).is_none());
        assert!(render_steering_block(0, DEFAULT_STEERING_SENTINEL).is_none());
        for level in 1..=4 {
            let dir = verbosity_directive(level).unwrap();
            assert!(dir.contains("negations"));
            assert!(dir.contains("safety warnings"));
        }

        let cfg = OutputSteeringConfig::default();
        let mech = vec![user_blocks(vec![StructuralBlock::ToolResult {
            is_error: false,
        }])];
        let d_mech = decide_output_steering(&mech, &cfg);
        assert_eq!(d_mech.turn_kind, TurnKind::MechanicalContinuation);
        assert!(d_mech.lower_effort);
        assert_eq!(d_mech.effort_floor, "low");
        assert_eq!(d_mech.verbosity_level, 2);

        let err = vec![user_blocks(vec![StructuralBlock::ToolResult {
            is_error: true,
        }])];
        let d_err = decide_output_steering(&err, &cfg);
        assert_eq!(d_err.turn_kind, TurnKind::ErrorContinuation);
        assert!(!d_err.lower_effort);

        let off_cfg = OutputSteeringConfig {
            enabled: false,
            ..Default::default()
        };
        let d_off = decide_output_steering(&mech, &off_cfg);
        assert!(!d_off.lower_effort);
        assert_eq!(d_off.verbosity_level, 0);
    }
}
