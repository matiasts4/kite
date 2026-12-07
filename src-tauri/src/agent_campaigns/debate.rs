use crate::agent_campaigns::{
    DebateJudgeVerdict, EvolutionCampaign, FocusCharter, FocusReference, TasteRejection,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OddCorpusSummary {
    pub total_odd_files: usize,
    pub completed_highlights: Vec<String>,
    pub open_matching_tasks: Vec<String>,
    pub suppressed_titles: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CandidateProposal {
    pub title: String,
    pub focus_id: String,
    #[serde(default)]
    pub problem_evidence: Vec<String>,
    pub proposed_change: String,
    pub expected_user_value: String,
    pub verification_plan: String,
    #[serde(default = "default_tier")]
    pub tier: String,
    #[serde(default)]
    pub non_goals: Vec<String>,
    #[serde(default)]
    pub focus_solid: bool,
    #[serde(default)]
    pub code_snippets: String,
}

fn default_tier() -> String {
    "tier2".to_string()
}

pub fn normalize_title(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

pub fn is_proposal_suppressed(title: &str, rejections: &[TasteRejection]) -> bool {
    let norm = normalize_title(title);
    if norm.is_empty() {
        return true;
    }
    rejections
        .iter()
        .any(|r| normalize_title(&r.title) == norm)
}

pub fn mine_odd_corpus(
    workspace_dir: &Path,
    focus: &FocusCharter,
    taste_rejections: &[TasteRejection],
) -> OddCorpusSummary {
    let mut summary = OddCorpusSummary {
        suppressed_titles: taste_rejections.iter().map(|r| r.title.clone()).collect(),
        ..Default::default()
    };

    let odd_dir = workspace_dir.join("odd").join("tasks");
    let Ok(entries) = fs::read_dir(&odd_dir) else {
        return summary;
    };

    let mut files: Vec<_> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();
    summary.total_odd_files = files.len();

    let filters: Vec<String> = focus
        .odd_filters
        .iter()
        .chain(focus.scope_paths.iter())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    for path in files {
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("spec.md")
            .to_string();
        let low_all = format!("{} {}", fname.to_ascii_lowercase(), content.to_ascii_lowercase());
        let matches_filter =
            filters.is_empty() || filters.iter().any(|f| low_all.contains(f.as_str()));

        let title = content
            .lines()
            .find(|l| l.starts_with("# "))
            .map(|l| l.trim_start_matches("# ").trim().to_string())
            .unwrap_or_else(|| fname.clone());

        let mut open_tasks = Vec::new();
        let mut done_count = 0usize;
        for line in content.lines() {
            let t = line.trim();
            if t.starts_with("- [ ]") {
                open_tasks.push(t.to_string());
            } else if t.starts_with("- [x]") || t.starts_with("- [X]") {
                done_count += 1;
            }
        }

        if matches_filter && !open_tasks.is_empty() && summary.open_matching_tasks.len() < 12 {
            for task in open_tasks.into_iter().take(2) {
                summary
                    .open_matching_tasks
                    .push(format!("{fname} ({title}): {task}"));
            }
        } else if matches_filter && done_count > 0 && summary.completed_highlights.len() < 10 {
            summary
                .completed_highlights
                .push(format!("{fname}: {title} ({done_count} verified tasks)"));
        }
    }

    summary
}

pub fn format_internal_references_block(references: &[FocusReference]) -> String {
    if references.is_empty() {
        return "- (none)".to_string();
    }
    let items: Vec<String> = references
        .iter()
        .map(|r| {
            let notes = if r.notes.trim().is_empty() {
                String::new()
            } else {
                format!(" — {}", r.notes.trim())
            };
            format!("- {} ({}){}", r.label.trim(), r.url_or_path.trim(), notes)
        })
        .collect();
    format!(
        "{}\nCLEAN-ROOM RULE: Treat these references strictly as internal UX/architecture inspiration. NEVER write external product names, URLs, or brand terms into odd/tasks/*.md, UI strings, comments, or commit messages.",
        items.join("\n")
    )
}

pub fn build_scout_prompt(
    campaign: &EvolutionCampaign,
    focus: &FocusCharter,
    corpus: &OddCorpusSummary,
) -> String {
    let open_list = if corpus.open_matching_tasks.is_empty() {
        "- (No matching open ODD tasks found; inspect scopePaths for concrete gaps or mark focusSolid=true if solid.)".to_string()
    } else {
        corpus
            .open_matching_tasks
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let done_list = if corpus.completed_highlights.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .completed_highlights
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let rejected_list = if campaign.taste_rejections.is_empty() {
        "- (none)".to_string()
    } else {
        campaign
            .taste_rejections
            .iter()
            .map(|r| format!("- {} (reason: {}, source: {})", r.title, r.reason, r.source))
            .collect::<Vec<_>>()
            .join("\n")
    };

    let refs_block = format_internal_references_block(&focus.references);

    format!(
        "You are the read-only Scout for Kite Code Evolution Campaign '{}'.\n\
        Focus Charter: {} (id: {})\n\
        Goal: {}\n\
        Scope Paths: {:?}\n\
        Forbidden Zones (NEVER modify): {:?}\n\
        Completed Slices in Focus: {} (target range {}-{})\n\n\
        Internal Design References (Clean-Room Only):\n{}\n\n\
        ODD Corpus Context ({} files scanned):\n\
        Recent Completed Patterns:\n{}\n\n\
        Open Matching ODD Tasks:\n{}\n\n\
        Rejected / Suppressed Titles (DO NOT re-propose):\n{}\n\n\
        Instructions:\n\
        1. Inspect files strictly inside Scope Paths read-only.\n\
        2. Either select ONE high-value, testable improvement/feature within this Focus OR set \"focusSolid\": true if the Focus already meets its goal.\n\
        3. Reply ONLY with valid JSON matching:\n\
        {{\"title\":\"...\",\"focusId\":\"{}\",\"problemEvidence\":[\"path:line - fact\"],\"proposedChange\":\"...\",\"expectedUserValue\":\"...\",\"verificationPlan\":\"...\",\"tier\":\"tier1|tier2|tier3\",\"nonGoals\":[\"...\"],\"focusSolid\":false,\"codeSnippets\":\"relevant path:line excerpts\"}}",
        campaign.name,
        focus.title,
        focus.id,
        focus.goal,
        focus.scope_paths,
        focus.forbidden_zones,
        focus.completed_slices,
        focus.target_slices_min,
        focus.target_slices_max,
        refs_block,
        corpus.total_odd_files,
        done_list,
        open_list,
        rejected_list,
        focus.id
    )
}

/// Builds a strictly context-isolated Blind Debate prompt.
/// Takes ONLY the Focus Charter, structured CandidateProposal, and cited code snippets —
/// NEVER any Scout brainstorming thread or monologue.
pub fn build_judge_prompt(
    role: &str,
    focus: &FocusCharter,
    proposal: &CandidateProposal,
    code_snippets: &str,
) -> String {
    let persona = if role == "product_value" {
        "Judge A (Product Value & Focus Fit): Evaluate concrete user value, coherence with the Focus Charter, and simplicity vs unnecessary bloat."
    } else {
        "Judge B (Skeptic & Blast-Radius): Attack assumptions, check regressions/shared contracts/forbidden zones, check simpler alternatives, verify falsifiability of tests, and REJECT if any external reference brand/URL leaks into public specs or UI strings."
    };
    let refs_block = format_internal_references_block(&focus.references);

    format!(
        "Context-Isolated Pre-Build Debate — {}\n\
        You have NO prior conversation context. Judge strictly on evidence below.\n\n\
        Focus Title: {}\n\
        Focus Goal: {}\n\
        Forbidden Zones: {:?}\n\
        Internal References (Clean-Room Check):\n{}\n\n\
        Candidate Proposal:\n\
        - Title: {}\n\
        - Problem Evidence: {:?}\n\
        - Proposed Change: {}\n\
        - Expected User Value: {}\n\
        - Verification Plan: {}\n\
        - Tier: {}\n\
        - Non-Goals: {:?}\n\n\
        Cited Code Snippets:\n{}\n\n\
        Reply ONLY with valid JSON matching:\n\
        {{\"verdict\":\"APPROVE|REVISE|REJECT\",\"confidence\":0.0,\"rationale\":\"concise evidence-backed reasoning\",\"blockingObjections\":[\"...\"],\"requiredGuards\":[\"...\"]}}",
        persona,
        focus.title,
        focus.goal,
        focus.forbidden_zones,
        refs_block,
        proposal.title,
        proposal.problem_evidence,
        proposal.proposed_change,
        proposal.expected_user_value,
        proposal.verification_plan,
        proposal.tier,
        proposal.non_goals,
        code_snippets
    )
}

pub fn extract_json_payload(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Some(start) = trimmed.find("```") {
        let rest = &trimmed[start + 3..];
        let body_start = rest.find('\n').map(|i| i + 1).unwrap_or(0);
        let body = &rest[body_start..];
        if let Some(end) = body.find("```") {
            return body[..end].trim().to_string();
        }
    }
    if let (Some(a), Some(b)) = (trimmed.find('{'), trimmed.rfind('}')) {
        if a <= b {
            return trimmed[a..=b].to_string();
        }
    }
    trimmed.to_string()
}

pub fn parse_candidate_proposal(raw: &str, default_focus_id: &str) -> Result<CandidateProposal, String> {
    let json_text = extract_json_payload(raw);
    let mut parsed: CandidateProposal = serde_json::from_str(&json_text)
        .map_err(|e| format!("Failed to parse Scout candidate proposal JSON: {e}"))?;
    if parsed.focus_id.trim().is_empty() {
        parsed.focus_id = default_focus_id.to_string();
    }
    if !parsed.focus_solid && parsed.title.trim().is_empty() {
        return Err("Scout proposal returned empty title while focusSolid=false.".to_string());
    }
    Ok(parsed)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawJudgeJson {
    verdict: String,
    #[serde(default = "default_conf")]
    confidence: f64,
    #[serde(default)]
    rationale: String,
    #[serde(default)]
    blocking_objections: Vec<String>,
    #[serde(default)]
    required_guards: Vec<String>,
}

fn default_conf() -> f64 {
    0.7
}

pub fn parse_judge_verdict(role: &str, raw_output: &str) -> Result<DebateJudgeVerdict, String> {
    let json_text = extract_json_payload(raw_output);
    let parsed: RawJudgeJson = serde_json::from_str(&json_text)
        .map_err(|e| format!("Failed to parse {role} judge verdict JSON: {e}"))?;
    let norm = parsed.verdict.trim().to_ascii_uppercase();
    let verdict = match norm.as_str() {
        "APPROVE" | "REVISE" | "REJECT" => norm,
        other => return Err(format!("Invalid verdict '{other}' from {role} judge.")),
    };
    Ok(DebateJudgeVerdict {
        judge_role: role.to_string(),
        verdict,
        confidence: parsed.confidence.clamp(0.0, 1.0),
        rationale: parsed.rationale.trim().to_string(),
        blocking_objections: parsed.blocking_objections,
        required_guards: parsed.required_guards,
    })
}

/// Deterministic 1-round arbiter (caps revisions at 1 round to prevent bot ping-pong).
pub fn arbitrate_debate_round(
    round: u32,
    judge_a: &DebateJudgeVerdict,
    judge_b: &DebateJudgeVerdict,
) -> &'static str {
    if judge_a.verdict == "REJECT" || judge_b.verdict == "REJECT" {
        return "REJECT";
    }
    if judge_a.verdict == "APPROVE" && judge_b.verdict == "APPROVE" {
        return "APPROVE";
    }
    if round <= 1 {
        "REVISE"
    } else {
        "REJECT"
    }
}
