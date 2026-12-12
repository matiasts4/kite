//! Closed-loop post-turn trajectory distillation for background skill & memory review.
//!
//! Compresses multi-turn tool transcripts into a bounded episode representation
//! (`<= DEFAULT_DISTILLED_EPISODE_MAX_CHARS`) while preserving `<tool_call>`/`<tool_result>`
//! pairing, error-recovery transitions, viewed skill references, and user-correction cues.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::crusher::SmartCrusher;
use crate::output_budget::{truncate_utf8_head_tail, FAILURE_HEAD_RATIO, GENERAL_HEAD_RATIO};

pub const DEFAULT_DISTILLED_EPISODE_MAX_CHARS: usize = 6_000;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeToolCall {
    pub name: String,
    #[serde(default)]
    pub args_summary: String,
    #[serde(default)]
    pub output: String,
    #[serde(default)]
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpisodeTurnInput {
    pub role: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub tool_calls: Vec<EpisodeToolCall>,
    #[serde(default)]
    pub is_error: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DistilledEpisode {
    pub text: String,
    pub total_tool_calls: usize,
    pub error_recoveries: usize,
    pub viewed_skills: Vec<String>,
    pub user_correction_detected: bool,
    pub truncated: bool,
}

fn user_correction_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\bno,?\s+actually\b|\bactually,?\s+no\b|\bwait,?\s+no\b|\b(?:don['’]t|do\s+not)\s+(?:do|use)\b|\bstop\s+(?:doing|using)\b|\binstead\s+of\b|\brather\s+than\b|\bnever\s+(?:do|use)\b|\b(?:that['’]?s|that\s+is|you['’]?re|you\s+are)\s+wrong\b|\bwrong\s+approach\b|\bnot\s+like\s+that\b|\bnot\s+what\s+i\s+(?:asked|wanted)\b|\byou\s+forgot\s+to\b|\balways\s+use\b|\bcorrige\b|\bcorregir\b|\ben\s+vez\s+de\b|\ben\s+lugar\s+de\b|\bno\s+(?:hagas|uses)\b|\bnunca\s+(?:hagas|uses)\b|\bdeja\s+de\s+(?:hacer|usar)\b|\bsiempre\s+(?:usa|utiliza|haz)\b|\busa\s+siempre\b|\bprefiero\s+que\b|\bno,?\s+en\s+realidad\b|\ben\s+realidad\s+no\b|\bespera,?\s+no\b|\bas[ií]\s+no\b|\beso\s+est[aá]\s+mal\b|\b(?:est[aá]|es)\s+incorrect[oa]\b|\bequivocad[oa]\b)",
        )
        .unwrap()
    })
}

fn closing_tool_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)</\s*(tool_call|tool_result)\b").unwrap())
}

/// Detects English and Spanish user-correction cues in conversational text.
pub fn detect_user_correction(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return false;
    }
    let normalized: String = trimmed.split_whitespace().collect::<Vec<_>>().join(" ");
    user_correction_re().is_match(&normalized)
}

fn is_user_role(role: &str) -> bool {
    let norm = role.trim().to_ascii_lowercase();
    norm == "user" || norm == "human"
}

fn normalize_viewed_skills(viewed_skills: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for raw in viewed_skills {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn escape_xml_attr(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\r' | '\n' => out.push(' '),
            other => out.push(other),
        }
    }
    out
}

fn sanitize_tool_tag_breakouts(raw: &str) -> String {
    if raw.is_empty() {
        return String::new();
    }
    closing_tool_tag_re()
        .replace_all(raw, "&lt;/$1")
        .into_owned()
}

fn compress_tool_output_stage1(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if (trimmed.starts_with('[') && trimmed.ends_with(']'))
        || (trimmed.starts_with('{') && trimmed.ends_with('}'))
    {
        if let Ok(crushed) = SmartCrusher::default().crush(trimmed, None) {
            if crushed.stage != "passthrough" && !crushed.output.is_empty() {
                return sanitize_tool_tag_breakouts(&crushed.output);
            }
        }
    }
    sanitize_tool_tag_breakouts(trimmed)
}

fn truncate_chars_exact(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    if max_chars <= 3 {
        return s.chars().take(max_chars).collect();
    }
    let mut out: String = s.chars().take(max_chars - 3).collect();
    out.push_str("...");
    out
}

fn fold_text(s: &str, max_chars: usize, is_error: bool) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    if max_chars == 0 {
        return String::new();
    }
    let ratio = if is_error {
        FAILURE_HEAD_RATIO
    } else {
        GENERAL_HEAD_RATIO
    };
    let folded = truncate_utf8_head_tail(s, max_chars, ratio, None);
    if folded.chars().count() <= max_chars {
        folded
    } else {
        truncate_chars_exact(&folded, max_chars)
    }
}

#[derive(Clone)]
struct PreparedToolCall {
    name: String,
    args_summary: String,
    output: String,
    is_error: bool,
    in_recovery_chain: bool,
}

#[derive(Clone)]
struct PreparedTurn {
    index: usize,
    role: String,
    text: String,
    is_error: bool,
    is_user_correction: bool,
    in_recovery_chain: bool,
    tool_calls: Vec<PreparedToolCall>,
}

#[derive(Clone, Copy)]
struct CapProfile {
    routine_output_chars: usize,
    priority_output_chars: usize,
    text_chars: usize,
    args_chars: usize,
}

impl CapProfile {
    fn scaled_for_budget(self, max_chars: usize) -> Self {
        let generous = max_chars.saturating_sub(64).max(32);
        let half = (max_chars / 2).max(24);
        let third = (max_chars / 3).max(20);
        Self {
            routine_output_chars: self.routine_output_chars.min(generous),
            priority_output_chars: self.priority_output_chars.min(generous),
            text_chars: self.text_chars.min(half),
            args_chars: self.args_chars.min(third),
        }
    }
}

fn render_turn(turn: &PreparedTurn, caps: Option<CapProfile>, include_routine_tools: bool) -> String {
    let mut lines: Vec<String> = Vec::new();
    let role_label = if turn.role.trim().is_empty() {
        "turn"
    } else {
        turn.role.trim()
    };
    let tag = if turn.is_user_correction {
        format!("[{role_label} (correction)]")
    } else if turn.is_error {
        format!("[{role_label} (error)]")
    } else {
        format!("[{role_label}]")
    };
    lines.push(tag);

    if !turn.text.is_empty() {
        let rendered_text = match caps {
            Some(c) => {
                let limit = if turn.is_user_correction || turn.in_recovery_chain {
                    c.priority_output_chars
                } else {
                    c.text_chars
                };
                fold_text(&turn.text, limit, turn.is_error)
            }
            None => turn.text.clone(),
        };
        if !rendered_text.is_empty() {
            lines.push(rendered_text);
        }
    }

    let mut omitted_routine = 0usize;
    for tc in &turn.tool_calls {
        if !include_routine_tools && !tc.in_recovery_chain && !tc.is_error {
            omitted_routine += 1;
            continue;
        }
        if omitted_routine > 0 {
            lines.push(format!("... [omitted {omitted_routine} routine tool calls] ..."));
            omitted_routine = 0;
        }
        let name_attr = escape_xml_attr(if tc.name.trim().is_empty() {
            "tool"
        } else {
            tc.name.trim()
        });
        let (args_body, out_body) = match caps {
            Some(c) => {
                let out_cap = if tc.in_recovery_chain || tc.is_error {
                    c.priority_output_chars
                } else {
                    c.routine_output_chars
                };
                (
                    fold_text(&tc.args_summary, c.args_chars, false),
                    fold_text(&tc.output, out_cap, tc.is_error),
                )
            }
            None => (tc.args_summary.clone(), tc.output.clone()),
        };
        let ok_attr = if tc.is_error { "false" } else { "true" };
        lines.push(format!("<tool_call name=\"{name_attr}\">{args_body}</tool_call>"));
        lines.push(format!(
            "<tool_result name=\"{name_attr}\" ok=\"{ok_attr}\">{out_body}</tool_result>"
        ));
    }
    if omitted_routine > 0 {
        lines.push(format!("... [omitted {omitted_routine} routine tool calls] ..."));
    }

    lines.join("\n")
}

fn render_episode(
    turns: &[PreparedTurn],
    kept_mask: &[bool],
    viewed_skills: &[String],
    total_tool_calls: usize,
    error_recoveries: usize,
    user_correction_detected: bool,
    caps: Option<CapProfile>,
    include_routine_tools: bool,
    include_banner: bool,
) -> String {
    let mut blocks: Vec<String> = Vec::new();
    let mut header: Vec<String> = Vec::new();

    if !viewed_skills.is_empty() {
        header.push(format!("viewed_skills: {}", viewed_skills.join(", ")));
    }
    if include_banner && (!turns.is_empty() || total_tool_calls > 0) {
        header.push(format!(
            "[episode] tool_calls={total_tool_calls} error_recoveries={error_recoveries} user_correction={user_correction_detected}"
        ));
    }
    if !header.is_empty() {
        blocks.push(header.join("\n"));
    }

    let mut omitted_turns = 0usize;
    for (idx, turn) in turns.iter().enumerate() {
        if !kept_mask[idx] {
            omitted_turns += 1;
            continue;
        }
        if omitted_turns > 0 {
            blocks.push(format!("... [omitted {omitted_turns} turns] ..."));
            omitted_turns = 0;
        }
        blocks.push(render_turn(turn, caps, include_routine_tools));
    }
    if omitted_turns > 0 {
        blocks.push(format!("... [omitted {omitted_turns} turns] ..."));
    }

    blocks.join("\n\n")
}

fn turn_priority(turn: &PreparedTurn, total_turns: usize) -> u8 {
    if turn.in_recovery_chain || turn.is_user_correction {
        4
    } else if turn.index == 0 || turn.index + 1 == total_turns {
        3
    } else if turn.is_error || turn.tool_calls.iter().any(|tc| tc.is_error) {
        2
    } else if !turn.tool_calls.is_empty() {
        1
    } else {
        0
    }
}

/// Distills raw conversation turns and tool invocations into a compact, budget-enforced episode.
pub fn distill_trajectory(
    turns: &[EpisodeTurnInput],
    viewed_skills: &[String],
    max_chars: usize,
) -> DistilledEpisode {
    let effective_max_chars = if max_chars == 0 {
        DEFAULT_DISTILLED_EPISODE_MAX_CHARS
    } else {
        max_chars
    };
    let norm_skills = normalize_viewed_skills(viewed_skills);

    let mut total_tool_calls = 0usize;
    let mut error_recoveries = 0usize;
    let mut user_correction_detected = false;

    let mut prepared: Vec<PreparedTurn> = Vec::with_capacity(turns.len());
    let mut pending_errors: Vec<(usize, Option<usize>)> = Vec::new();

    for (t_idx, turn) in turns.iter().enumerate() {
        let is_user_correction = is_user_role(&turn.role) && detect_user_correction(&turn.text);
        if is_user_correction {
            user_correction_detected = true;
        }

        let mut prepared_calls: Vec<PreparedToolCall> = Vec::with_capacity(turn.tool_calls.len());
        let mut turn_had_tool_error = false;
        let mut turn_in_recovery = false;

        for (c_idx, tc) in turn.tool_calls.iter().enumerate() {
            total_tool_calls += 1;
            let mut call_in_recovery = false;
            if tc.is_error {
                turn_had_tool_error = true;
                pending_errors.push((t_idx, Some(c_idx)));
            } else if !pending_errors.is_empty() {
                error_recoveries += 1;
                call_in_recovery = true;
                turn_in_recovery = true;
                for (err_t, err_c_opt) in pending_errors.drain(..) {
                    if err_t == t_idx {
                        if let Some(err_c) = err_c_opt {
                            if let Some(prev_tc) = prepared_calls.get_mut(err_c) {
                                prev_tc.in_recovery_chain = true;
                            }
                        }
                    } else if let Some(prev_turn) = prepared.get_mut(err_t) {
                        prev_turn.in_recovery_chain = true;
                        if let Some(err_c) = err_c_opt {
                            if let Some(prev_tc) = prev_turn.tool_calls.get_mut(err_c) {
                                prev_tc.in_recovery_chain = true;
                            }
                        }
                    }
                }
            }

            prepared_calls.push(PreparedToolCall {
                name: tc.name.clone(),
                args_summary: sanitize_tool_tag_breakouts(tc.args_summary.trim()),
                output: compress_tool_output_stage1(&tc.output),
                is_error: tc.is_error,
                in_recovery_chain: call_in_recovery,
            });
        }

        if turn.is_error && !turn_had_tool_error {
            pending_errors.push((t_idx, None));
        }

        prepared.push(PreparedTurn {
            index: t_idx,
            role: turn.role.clone(),
            text: sanitize_tool_tag_breakouts(turn.text.trim()),
            is_error: turn.is_error,
            is_user_correction,
            in_recovery_chain: turn_in_recovery,
            tool_calls: prepared_calls,
        });
    }

    let all_kept = vec![true; prepared.len()];
    let full = render_episode(
        &prepared,
        &all_kept,
        &norm_skills,
        total_tool_calls,
        error_recoveries,
        user_correction_detected,
        None,
        true,
        true,
    );

    if full.chars().count() <= effective_max_chars {
        return DistilledEpisode {
            text: full,
            total_tool_calls,
            error_recoveries,
            viewed_skills: norm_skills,
            user_correction_detected,
            truncated: false,
        };
    }

    // Stage A: Fold verbose tool outputs and prose across all turns.
    let profiles = [
        CapProfile {
            routine_output_chars: 3_600,
            priority_output_chars: 4_500,
            text_chars: 2_000,
            args_chars: 400,
        },
        CapProfile {
            routine_output_chars: 1_400,
            priority_output_chars: 2_200,
            text_chars: 1_000,
            args_chars: 300,
        },
        CapProfile {
            routine_output_chars: 480,
            priority_output_chars: 900,
            text_chars: 400,
            args_chars: 160,
        },
        CapProfile {
            routine_output_chars: 160,
            priority_output_chars: 360,
            text_chars: 160,
            args_chars: 100,
        },
    ];

    for raw_profile in profiles {
        let caps = raw_profile.scaled_for_budget(effective_max_chars);
        let candidate = render_episode(
            &prepared,
            &all_kept,
            &norm_skills,
            total_tool_calls,
            error_recoveries,
            user_correction_detected,
            Some(caps),
            true,
            true,
        );
        if candidate.chars().count() <= effective_max_chars {
            return DistilledEpisode {
                text: candidate,
                total_tool_calls,
                error_recoveries,
                viewed_skills: norm_skills,
                user_correction_detected,
                truncated: true,
            };
        }
    }

    // Stage B: Prune lower-priority turns from the middle outward while keeping recovery pairs.
    let mut kept_mask = vec![true; prepared.len()];
    let mid_idx = prepared.len() / 2;
    let mut drop_order: Vec<(u8, usize, usize)> = prepared
        .iter()
        .map(|t| {
            let prio = turn_priority(t, prepared.len());
            let dist_from_mid = t.index.abs_diff(mid_idx);
            (prio, dist_from_mid, t.index)
        })
        .collect();
    drop_order.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)).then_with(|| a.2.cmp(&b.2)));

    let stage_b_caps = CapProfile {
        routine_output_chars: 160,
        priority_output_chars: 360,
        text_chars: 160,
        args_chars: 100,
    }
    .scaled_for_budget(effective_max_chars);

    for (prio, _, idx) in &drop_order {
        if *prio >= 4 {
            continue;
        }
        kept_mask[*idx] = false;
        let candidate = render_episode(
            &prepared,
            &kept_mask,
            &norm_skills,
            total_tool_calls,
            error_recoveries,
            user_correction_detected,
            Some(stage_b_caps),
            true,
            true,
        );
        if candidate.chars().count() <= effective_max_chars {
            return DistilledEpisode {
                text: candidate,
                total_tool_calls,
                error_recoveries,
                viewed_skills: norm_skills,
                user_correction_detected,
                truncated: true,
            };
        }
    }

    // Stage C: Drop routine tool calls inside kept turns and tighten caps progressively.
    let tight_profiles = [
        CapProfile {
            routine_output_chars: 120,
            priority_output_chars: 240,
            text_chars: 120,
            args_chars: 64,
        },
        CapProfile {
            routine_output_chars: 64,
            priority_output_chars: 120,
            text_chars: 64,
            args_chars: 32,
        },
        CapProfile {
            routine_output_chars: 32,
            priority_output_chars: 64,
            text_chars: 32,
            args_chars: 16,
        },
    ];

    for raw_profile in tight_profiles {
        let caps = raw_profile.scaled_for_budget(effective_max_chars);
        let candidate = render_episode(
            &prepared,
            &kept_mask,
            &norm_skills,
            total_tool_calls,
            error_recoveries,
            user_correction_detected,
            Some(caps),
            false,
            true,
        );
        if candidate.chars().count() <= effective_max_chars {
            return DistilledEpisode {
                text: candidate,
                total_tool_calls,
                error_recoveries,
                viewed_skills: norm_skills,
                user_correction_detected,
                truncated: true,
            };
        }
    }

    // If many priority-4 turns still overflow, prune middle priority-4 turns while keeping
    // the earliest and latest priority-4 turns before hard-clipping.
    let mut p4_drop_order: Vec<(usize, usize)> = prepared
        .iter()
        .enumerate()
        .filter(|(idx, t)| kept_mask[*idx] && turn_priority(t, prepared.len()) >= 4)
        .map(|(idx, _)| (idx.abs_diff(mid_idx), idx))
        .collect();
    p4_drop_order.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
    let remaining_p4 = p4_drop_order.len();
    let p4_caps = tight_profiles[1].scaled_for_budget(effective_max_chars);
    for (_, idx) in p4_drop_order.into_iter().take(remaining_p4.saturating_sub(2)) {
        kept_mask[idx] = false;
        let candidate = render_episode(
            &prepared,
            &kept_mask,
            &norm_skills,
            total_tool_calls,
            error_recoveries,
            user_correction_detected,
            Some(p4_caps),
            false,
            true,
        );
        if candidate.chars().count() <= effective_max_chars {
            return DistilledEpisode {
                text: candidate,
                total_tool_calls,
                error_recoveries,
                viewed_skills: norm_skills,
                user_correction_detected,
                truncated: true,
            };
        }
    }

    // Stage D: Drop banner or priority turns / hard UTF-8 char-boundary backstop.
    let no_banner = render_episode(
        &prepared,
        &kept_mask,
        &norm_skills,
        total_tool_calls,
        error_recoveries,
        user_correction_detected,
        Some(tight_profiles[2].scaled_for_budget(effective_max_chars)),
        false,
        false,
    );
    let final_text = if no_banner.chars().count() <= effective_max_chars {
        no_banner
    } else {
        truncate_chars_exact(&no_banner, effective_max_chars)
    };

    DistilledEpisode {
        text: final_text,
        total_tool_calls,
        error_recoveries,
        viewed_skills: norm_skills,
        user_correction_detected,
        truncated: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_turn(
        role: &str,
        text: &str,
        tool_calls: Vec<EpisodeToolCall>,
        is_error: bool,
    ) -> EpisodeTurnInput {
        EpisodeTurnInput {
            role: role.to_string(),
            text: text.to_string(),
            tool_calls,
            is_error,
        }
    }

    fn make_tool(name: &str, args: &str, output: &str, is_error: bool) -> EpisodeToolCall {
        EpisodeToolCall {
            name: name.to_string(),
            args_summary: args.to_string(),
            output: output.to_string(),
            is_error,
        }
    }

    #[test]
    fn detects_english_and_spanish_user_corrections_without_false_positives() {
        let positives = [
            "No, actually use cargo check instead of cargo build.",
            "Please don't do that again.",
            "Use ripgrep instead of grep.",
            "Never do a force push on shared branches.",
            "Por favor corrige el import en ese módulo.",
            "En vez de editar el archivo raíz, crea uno nuevo.",
            "No hagas eso sin ejecutar pruebas primero.",
            "Siempre usa hidden_command en Windows.",
            "Prefiero que devuelvas un Result explícito.",
            "No,\n  en realidad quiero que mantengas el orden.",
        ];
        for sample in positives {
            assert!(
                detect_user_correction(sample),
                "expected correction cue in: {sample}"
            );
        }

        let negatives = [
            "",
            "   ",
            "Looks great, ship it!",
            "Everything passed with 0 errors.",
            "No problem, continue with the next module.",
            "That actually worked cleanly.",
            "Don't worry about that warning.",
            "Todo salió bien, gracias.",
        ];
        for sample in negatives {
            assert!(
                !detect_user_correction(sample),
                "unexpected correction cue in: {sample}"
            );
        }
    }

    #[test]
    fn renders_paired_tool_calls_and_crushes_json_outputs() {
        let rows: Vec<serde_json::Value> = (0..12)
            .map(|i| {
                serde_json::json!({
                    "id": i,
                    "service": "kite-ctx-worker-service",
                    "status": "healthy"
                })
            })
            .collect();
        let json_out = serde_json::to_string_pretty(&rows).unwrap();

        let turns = vec![
            make_turn("user", "Inspect cluster status", vec![], false),
            make_turn(
                "assistant",
                "Checking cluster nodes.",
                vec![make_tool("cluster_status", "env=prod", &json_out, false)],
                false,
            ),
        ];

        let distilled = distill_trajectory(
            &turns,
            &["ops-check".to_string(), "ops-check".to_string()],
            0,
        );
        assert!(!distilled.truncated);
        assert_eq!(distilled.total_tool_calls, 1);
        assert_eq!(distilled.error_recoveries, 0);
        assert_eq!(distilled.viewed_skills, vec!["ops-check".to_string()]);
        assert!(!distilled.user_correction_detected);
        assert!(distilled.text.contains("viewed_skills: ops-check"));
        assert!(distilled.text.contains("<tool_call name=\"cluster_status\">env=prod</tool_call>"));
        assert!(distilled.text.contains("<tool_result name=\"cluster_status\" ok=\"true\">"));
        assert!(distilled.text.contains("</tool_result>"));
        // SmartCrusher tabular compression applied to JSON array output
        assert!(distilled.text.contains("[12]{id:int,service:str,status:str}"));
    }

    #[test]
    fn enforces_6000_char_cap_and_preserves_error_recoveries_and_pairing() {
        let mut turns = vec![
            make_turn("user", "Fix the failing compilation and verify tests.", vec![], false),
            make_turn(
                "assistant",
                "Running initial check.",
                vec![
                    make_tool(
                        "shell",
                        "cargo check --bin kite-code",
                        "error[E0425]: cannot find value `missing_ident` in this scope",
                        true,
                    ),
                    make_tool(
                        "shell",
                        "cargo check -p kite-ctx",
                        "Finished dev [unoptimized + debuginfo] target(s) in 0.8s",
                        false,
                    ),
                ],
                false,
            ),
        ];

        // Add many noisy middle turns to force compaction well above 6,000 chars.
        let noisy_payload = "verbose diagnostic line áéíóú 🚀 payload segment\n".repeat(45);
        for i in 0..14 {
            turns.push(make_turn(
                "assistant",
                &format!("Routine inspection step {i} with extra context."),
                vec![make_tool(
                    "read_logs",
                    &format!("step={i}"),
                    &format!("step={i}\n{noisy_payload}"),
                    false,
                )],
                false,
            ));
        }
        turns.push(make_turn(
            "user",
            "No, actually keep only the minimal diff.",
            vec![],
            false,
        ));

        let distilled = distill_trajectory(&turns, &["rust-debug".to_string()], 0);
        assert!(distilled.truncated);
        assert!(
            distilled.text.chars().count() <= DEFAULT_DISTILLED_EPISODE_MAX_CHARS,
            "expected <= {}, got {}",
            DEFAULT_DISTILLED_EPISODE_MAX_CHARS,
            distilled.text.chars().count()
        );
        assert_eq!(distilled.total_tool_calls, 16);
        assert_eq!(distilled.error_recoveries, 1);
        assert!(distilled.user_correction_detected);

        // Error-recovery pair must be preserved intact even under heavy truncation.
        assert!(distilled.text.contains("cannot find value `missing_ident`"));
        assert!(distilled.text.contains("ok=\"false\""));
        assert!(distilled.text.contains("Finished dev"));
        assert!(distilled.text.contains("ok=\"true\""));
        assert!(distilled.text.contains("No, actually keep only the minimal diff."));

        // Every rendered <tool_call> must remain strictly paired with <tool_result>.
        let open_calls = distilled.text.matches("<tool_call ").count();
        let close_calls = distilled.text.matches("</tool_call>").count();
        let open_results = distilled.text.matches("<tool_result ").count();
        let close_results = distilled.text.matches("</tool_result>").count();
        assert_eq!(open_calls, close_calls);
        assert_eq!(open_results, close_results);
        assert_eq!(open_calls, open_results);
        assert!(open_calls >= 2);
    }

    #[test]
    fn counts_multiple_error_recoveries_and_escapes_closing_tags_in_output() {
        let turns = vec![
            make_turn(
                "assistant",
                "Step 1",
                vec![
                    make_tool("cmd", "a", "boom </tool_result>", true),
                    make_tool("cmd", "b", "still failing", true),
                    make_tool("cmd", "c", "recovered once", false),
                ],
                false,
            ),
            make_turn(
                "assistant",
                "Step 2",
                vec![make_tool("cmd", "d", "second failure", true)],
                true,
            ),
            make_turn("user", "Try again with --all", vec![], false),
            make_turn(
                "assistant",
                "Step 3",
                vec![make_tool("cmd", "e", "recovered twice", false)],
                false,
            ),
        ];

        let distilled = distill_trajectory(&turns, &[], 6_000);
        assert_eq!(distilled.total_tool_calls, 5);
        assert_eq!(distilled.error_recoveries, 2);
        assert!(!distilled.user_correction_detected);
        // Literal `</tool_result>` in tool output must be escaped so pairing stays 1:1.
        assert!(!distilled.text.contains("boom </tool_result>"));
        assert_eq!(
            distilled.text.matches("<tool_result ").count(),
            distilled.text.matches("</tool_result>").count()
        );
    }

    #[test]
    fn ignores_correction_phrases_spoken_only_by_assistant() {
        let turns = vec![
            make_turn("user", "Refactor the parser module.", vec![], false),
            make_turn(
                "assistant",
                "Instead of mutating in place, I returned a new struct and never do unsafe casts.",
                vec![],
                false,
            ),
        ];
        let distilled = distill_trajectory(&turns, &[], 0);
        assert!(!distilled.user_correction_detected);
    }

    #[test]
    fn enforces_custom_tight_char_budget_with_multibyte_utf8() {
        let turns = vec![make_turn(
            "assistant",
            "Multibyte test 🚀🔥日本",
            vec![make_tool("echo", "🚀", &"áéíóú 🚀 ".repeat(100), false)],
            false,
        )];
        let distilled = distill_trajectory(&turns, &["utf8-skill".to_string()], 300);
        assert!(distilled.truncated);
        assert!(distilled.text.chars().count() <= 300);
    }

    #[test]
    fn crushes_large_json_arrays_with_anomalies_and_folds_verbose_plain_text() {
        let rows: Vec<serde_json::Value> = (0..60)
            .map(|i| {
                if i == 29 {
                    serde_json::json!({
                        "seq": i,
                        "level": "error",
                        "service": "worker",
                        "message": "fatal timeout in queue drain"
                    })
                } else {
                    serde_json::json!({
                        "seq": i,
                        "level": "info",
                        "service": "worker",
                        "message": "tick ok"
                    })
                }
            })
            .collect();
        let big_json = serde_json::to_string(&rows).unwrap();
        let big_plain = format!(
            "HEAD_START\n{}\nTAIL_END",
            "plain verbose log line for testing folding behavior\n".repeat(200)
        );

        let turns = vec![make_turn(
            "assistant",
            "Collected logs.",
            vec![
                make_tool("logs_json", "limit=60", &big_json, false),
                make_tool("logs_plain", "tail", &big_plain, false),
            ],
            false,
        )];

        let distilled = distill_trajectory(&turns, &[], 0);
        assert!(distilled.truncated);
        assert!(distilled.text.chars().count() <= DEFAULT_DISTILLED_EPISODE_MAX_CHARS);
        // SmartCrusher Stage 2 preserves the middle anomaly row and emits a CCR anchor marker
        assert!(distilled.text.contains("fatal timeout in queue drain"));
        assert!(distilled.text.contains("<<ccr:"));
        // Plain verbose output keeps head + tail via truncate_utf8_head_tail
        assert!(distilled.text.contains("HEAD_START"));
        assert!(distilled.text.contains("TAIL_END"));
    }

    #[test]
    fn serializes_episode_types_with_camel_case_keys() {
        let turn = make_turn(
            "user",
            "No, actually use cargo check",
            vec![make_tool("shell", "cargo check", "ok", false)],
            false,
        );
        let turn_json = serde_json::to_string(&turn).unwrap();
        assert!(turn_json.contains("\"toolCalls\""));
        assert!(turn_json.contains("\"isError\""));
        assert!(turn_json.contains("\"argsSummary\""));

        let distilled = distill_trajectory(&[turn], &["rust-check".to_string()], 0);
        let ep_json = serde_json::to_string(&distilled).unwrap();
        assert!(ep_json.contains("\"totalToolCalls\""));
        assert!(ep_json.contains("\"errorRecoveries\""));
        assert!(ep_json.contains("\"viewedSkills\""));
        assert!(ep_json.contains("\"userCorrectionDetected\""));
    }
}
