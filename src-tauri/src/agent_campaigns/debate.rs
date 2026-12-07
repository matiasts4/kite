use crate::agent_campaigns::{
    CampaignSlice, DebateJudgeVerdict, EvolutionCampaign, FocusCharter, FocusReference,
    TasteRejection,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Component, Path};

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OddTasteProfile {
    pub open_tasks: Vec<String>,
    pub dislike_signals: Vec<String>,
    pub preference_signals: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TaggedOddSignal {
    pub text: String,
    pub summary: String,
    pub category: String,
    pub source_ref: String,
    pub confidence: String,
}

const ODD_DISLIKE_MARKERS: &[&str] = &[
    "no me gustó",
    "no me gusto",
    "no me convence",
    "descartada",
    "quitar",
    "borrar",
    "borrá",
    "feo",
    "evitar",
    "no quiero",
    "don't like",
    "avoid",
    "remove",
];

const ODD_PREFERENCE_MARKERS: &[&str] = &[
    "me gustó más",
    "me gusto mas",
    "nos quedaremos",
    "siguiendo mi línea",
    "siguiendo mi linea",
    "perfecto",
    "quiero que",
    "prefer",
];

fn clamp_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let keep = max_chars.saturating_sub(3);
    let mut out: String = trimmed.chars().take(keep).collect();
    out.push_str("...");
    out
}

fn format_tagged_signal(fname: &str, quote: &str) -> String {
    let prefix = format!("[{fname}] ");
    let remaining = 180usize.saturating_sub(prefix.chars().count());
    let excerpt = clamp_chars(quote, remaining);
    format!("{prefix}{excerpt}")
}

fn is_template_or_callout_quote(quote: &str) -> bool {
    let trimmed = quote.trim();
    if trimmed.is_empty() {
        return true;
    }
    let upper = trimmed.to_ascii_uppercase();
    upper.starts_with("[!NOTE]")
        || upper.starts_with("[!TIP]")
        || upper.starts_with("[!IMPORTANT]")
        || upper.starts_with("[!WARNING]")
        || upper.starts_with("[!CAUTION]")
}

fn scan_odd_markdown<F>(fname: &str, content: &str, max_open_tasks: usize, mut on_signal: F)
where
    F: FnMut(&'static str, &str, &str),
{
    let title = content
        .lines()
        .find(|l| l.starts_with("# "))
        .map(|l| l.trim_start_matches("# ").trim().to_string())
        .unwrap_or_else(|| fname.to_string());

    let mut in_code_fence = false;
    let mut file_open_count = 0usize;

    for line in content.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }

        if t.starts_with("- [ ]") && file_open_count < max_open_tasks {
            on_signal("open_odd", &title, t);
            file_open_count += 1;
            continue;
        }

        if t.starts_with('>') {
            let quote = t.trim_start_matches('>').trim();
            if is_template_or_callout_quote(quote) {
                continue;
            }
            let low_q = quote.to_lowercase();
            if ODD_DISLIKE_MARKERS.iter().any(|m| low_q.contains(m)) {
                on_signal("dislike", &title, quote);
            } else if ODD_PREFERENCE_MARKERS.iter().any(|m| low_q.contains(m)) {
                on_signal("preference", &title, quote);
            }
        }
    }
}

/// Extracts source-tagged ODD signals (`preference`, `dislike`, `open_odd`) from one `odd/tasks/<file>.md`.
pub fn extract_odd_signals_from_content(
    file_name: &str,
    source_ref: &str,
    content: &str,
) -> Vec<TaggedOddSignal> {
    let mut signals = Vec::new();
    scan_odd_markdown(file_name, content, 2, |category, title, raw| {
        let (text, confidence) = match category {
            "open_odd" => (
                clamp_chars(&format!("{file_name} ({title}): {raw}"), 220),
                "inferred",
            ),
            _ => {
                let unquoted = raw.trim().trim_matches('"').trim();
                let cleaned = if unquoted.is_empty() { raw.trim() } else { unquoted };
                (clamp_chars(cleaned, 320), "explicit")
            }
        };
        if text.is_empty() {
            return;
        }
        let summary = clamp_chars(&text, 140);
        if !signals.iter().any(|existing: &TaggedOddSignal| {
            existing.category == category && existing.text == text
        }) {
            signals.push(TaggedOddSignal {
                text,
                summary,
                category: category.to_string(),
                source_ref: source_ref.to_string(),
                confidence: confidence.to_string(),
            });
        }
    });
    signals
}

/// Scans `workspace_dir/odd/tasks/*.md` and returns source-tagged ODD signals.
pub fn extract_tagged_odd_signals(workspace_dir: &Path, filters: &[String]) -> Vec<TaggedOddSignal> {
    let mut all = Vec::new();
    let odd_dir = workspace_dir.join("odd").join("tasks");
    let Ok(entries) = fs::read_dir(&odd_dir) else {
        return all;
    };

    let mut files: Vec<_> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();

    let norm_filters: Vec<String> = filters
        .iter()
        .map(|s| s.trim().to_lowercase())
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
        let low_all = format!("{} {}", fname.to_lowercase(), content.to_lowercase());
        let matches_filter =
            norm_filters.is_empty() || norm_filters.iter().any(|f| low_all.contains(f.as_str()));
        if !matches_filter {
            continue;
        }
        let source_ref = format!("odd/tasks/{fname}");
        all.extend(extract_odd_signals_from_content(&fname, &source_ref, &content));
    }

    all
}

/// Deterministically scans `workspace_dir/odd/tasks/*.md` for open tasks,
/// explicit user dislike/rejection quotes, and explicit user preference quotes.
pub fn extract_odd_taste_profile(workspace_dir: &Path, filters: &[String]) -> OddTasteProfile {
    let mut profile = OddTasteProfile::default();
    let odd_dir = workspace_dir.join("odd").join("tasks");
    let Ok(entries) = fs::read_dir(&odd_dir) else {
        return profile;
    };

    let mut files: Vec<_> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();

    let norm_filters: Vec<String> = filters
        .iter()
        .map(|s| s.trim().to_lowercase())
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
        let low_all = format!("{} {}", fname.to_lowercase(), content.to_lowercase());
        let matches_filter =
            norm_filters.is_empty() || norm_filters.iter().any(|f| low_all.contains(f.as_str()));
        if !matches_filter {
            continue;
        }

        scan_odd_markdown(&fname, &content, 2, |category, title, raw| match category {
            "open_odd" if profile.open_tasks.len() < 12 => {
                let entry = clamp_chars(&format!("{fname} ({title}): {raw}"), 180);
                profile.open_tasks.push(entry);
            }
            "dislike" if profile.dislike_signals.len() < 10 => {
                let tagged = format_tagged_signal(&fname, raw);
                if !profile.dislike_signals.contains(&tagged) {
                    profile.dislike_signals.push(tagged);
                }
            }
            "preference" if profile.preference_signals.len() < 10 => {
                let tagged = format_tagged_signal(&fname, raw);
                if !profile.preference_signals.contains(&tagged) {
                    profile.preference_signals.push(tagged);
                }
            }
            _ => {}
        });
    }

    profile
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OddCorpusSummary {
    pub total_odd_files: usize,
    pub completed_highlights: Vec<String>,
    pub open_matching_tasks: Vec<String>,
    pub suppressed_titles: Vec<String>,
    #[serde(default)]
    pub recent_commits: Vec<String>,
    #[serde(default)]
    pub existing_slice_history: Vec<String>,
    #[serde(default)]
    pub user_dislike_signals: Vec<String>,
    #[serde(default)]
    pub user_preference_signals: Vec<String>,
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
    mine_odd_corpus_with_context(workspace_dir, focus, taste_rejections, &[])
}

pub fn mine_odd_corpus_with_context(
    workspace_dir: &Path,
    focus: &FocusCharter,
    taste_rejections: &[TasteRejection],
    existing_slices: &[CampaignSlice],
) -> OddCorpusSummary {
    let mut summary = OddCorpusSummary {
        suppressed_titles: taste_rejections.iter().map(|r| r.title.clone()).collect(),
        existing_slice_history: existing_slices
            .iter()
            .filter(|s| s.focus_id == focus.id)
            .take(12)
            .map(|s| format!("{} [{}]", s.title, s.status))
            .collect(),
        ..Default::default()
    };

    if let Ok(out) = crate::hidden_exec::hidden_command("git")
        .arg("-C")
        .arg(workspace_dir)
        .args(["log", "-n", "8", "--oneline"])
        .output()
    {
        if out.status.success() {
            summary.recent_commits = String::from_utf8_lossy(&out.stdout)
                .lines()
                .map(str::trim)
                .filter(|l| !l.is_empty())
                .map(ToString::to_string)
                .collect();
        }
    }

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

    let taste = extract_odd_taste_profile(workspace_dir, &filters);
    summary.user_dislike_signals = taste.dislike_signals;
    summary.user_preference_signals = taste.preference_signals;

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
        }
        if matches_filter && done_count > 0 && summary.completed_highlights.len() < 10 {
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

    let recent_commits_list = if corpus.recent_commits.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .recent_commits
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let slice_history_list = if corpus.existing_slice_history.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .existing_slice_history
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let dislikes_list = if corpus.user_dislike_signals.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .user_dislike_signals
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let preferences_list = if corpus.user_preference_signals.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .user_preference_signals
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };

    let refs_block = format_internal_references_block(&focus.references);
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language();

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
        Recent Git Commits:\n{}\n\n\
        Existing Slices in This Focus (DO NOT duplicate):\n{}\n\n\
        Rejected / Suppressed Titles (DO NOT re-propose):\n{}\n\n\
        User Dislike / Rejection Signals from ODDs (NEVER repeat):\n{}\n\n\
        User Preference / Product Direction Signals from ODDs (Align with these):\n{}\n\n\
        Instructions:\n\
        1. Inspect files strictly inside Scope Paths read-only.\n\
        2. Either select ONE high-value, testable improvement/feature within this Focus OR set \"focusSolid\": true if the Focus already meets its goal.\n\
        3. Write all user-facing proposal fields (`title`, `proposedChange`, `expectedUserValue`, and summary explanations) in {}, while keeping code identifiers, file paths, and clean-room technical terms accurate.\n\
        4. Reply ONLY with valid JSON matching:\n\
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
        recent_commits_list,
        slice_history_list,
        rejected_list,
        dislikes_list,
        preferences_list,
        builder_lang,
        focus.id
    )
}

pub fn build_scout_revise_prompt(
    campaign: &EvolutionCampaign,
    focus: &FocusCharter,
    previous: &CandidateProposal,
    objections: &[String],
    required_guards: &[String],
) -> String {
    let refs_block = format_internal_references_block(&focus.references);
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language();
    format!(
        "You are the read-only Scout for Kite Code Evolution Campaign '{}' revising a proposal after Blind Debate Round 1 returned REVISE.\n\
        Focus Charter: {} (id: {})\n\
        Goal: {}\n\
        Forbidden Zones (NEVER modify): {:?}\n\
        Internal Design References (Clean-Room Only):\n{}\n\n\
        Previous Proposal:\n\
        - Title: {}\n\
        - Problem Evidence: {:?}\n\
        - Proposed Change: {}\n\
        - Expected User Value: {}\n\
        - Verification Plan: {}\n\
        - Tier: {}\n\
        - Non-Goals: {:?}\n\n\
        Judge Blocking Objections to Address:\n{:?}\n\n\
        Required Guards to Incorporate:\n{:?}\n\n\
        Revise the proposal to directly resolve every objection and incorporate the required guards (or narrow scope/non-goals). Write all user-facing revised fields (`title`, `proposedChange`, `expectedUserValue`, and summary explanations) in {}, while keeping code identifiers, file paths, and clean-room technical terms accurate. Reply ONLY with valid JSON matching CandidateProposal.",
        campaign.name,
        focus.title,
        focus.id,
        focus.goal,
        focus.forbidden_zones,
        refs_block,
        previous.title,
        previous.problem_evidence,
        previous.proposed_change,
        previous.expected_user_value,
        previous.verification_plan,
        previous.tier,
        previous.non_goals,
        objections,
        required_guards,
        builder_lang
    )
}

/// Parses `path:line` or `path:start-end` citations from `evidence`, path-jails inside `repo_root`,
/// and reads bounded real disk slices (max 40 lines per citation, max 6 citations).
pub fn load_verified_evidence_snippets(repo_root: &Path, evidence: &[String]) -> String {
    let Ok(canon_root) = fs::canonicalize(repo_root) else {
        return String::new();
    };
    let mut blocks = Vec::new();
    for entry in evidence.iter().take(12) {
        if blocks.len() >= 6 {
            break;
        }
        let head = entry
            .split(" - ")
            .next()
            .unwrap_or(entry.as_str())
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim();
        if head.is_empty() {
            continue;
        }
        // Split trailing :line or :start-end (preserve Windows drive letter if any, though citations are relative)
        let Some((raw_path, line_spec)) = head.rsplit_once(':') else {
            continue;
        };
        if raw_path.contains("..") {
            continue;
        }
        let rel = Path::new(raw_path);
        if rel.is_absolute() || rel.components().any(|c| matches!(c, Component::ParentDir)) {
            continue;
        }
        let Ok(canon_target) = fs::canonicalize(canon_root.join(rel)) else {
            continue;
        };
        if !canon_target.starts_with(&canon_root) || !canon_target.is_file() {
            continue;
        }
        let (start_line, end_line) = if let Some((a, b)) = line_spec.split_once('-') {
            let s = a.parse::<usize>().unwrap_or(1).max(1);
            let e = b.parse::<usize>().unwrap_or(s).max(s);
            (s, e.min(s + 39))
        } else if let Ok(s) = line_spec.parse::<usize>() {
            let s = s.max(1);
            let start = s.saturating_sub(5).max(1);
            let end = (start + 39).max(s);
            (start, end)
        } else {
            (1, 40)
        };

        let Ok(content) = fs::read_to_string(&canon_target) else {
            continue;
        };
        let selected: Vec<String> = content
            .lines()
            .enumerate()
            .filter_map(|(idx, line)| {
                let ln = idx + 1;
                if ln >= start_line && ln <= end_line {
                    Some(format!("{ln:>4}: {line}"))
                } else {
                    None
                }
            })
            .collect();
        if !selected.is_empty() {
            blocks.push(format!(
                "--- {} (L{}-L{}) ---\n{}",
                raw_path,
                start_line,
                end_line,
                selected.join("\n")
            ));
        }
    }
    blocks.join("\n\n")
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
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language();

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
        Write `rationale`, `blockingObjections`, and `requiredGuards` in {} (keep cited paths, symbols, and JSON keys exact), while enforcing clean-room rules.\n\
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
        code_snippets,
        builder_lang
    )
}

/// Judge A (Product Value) prompt enriched with ODD user taste signals (dislikes & preferences).
pub fn build_judge_a_prompt(
    focus: &FocusCharter,
    proposal: &CandidateProposal,
    corpus: &OddCorpusSummary,
    code_snippets: &str,
) -> String {
    let base = build_judge_prompt("product_value", focus, proposal, code_snippets);
    let dislikes_list = if corpus.user_dislike_signals.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .user_dislike_signals
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let preferences_list = if corpus.user_preference_signals.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .user_preference_signals
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    format!(
        "{base}\n\n\
        User Dislike / Rejection Signals from ODDs (REJECT if proposal repeats these):\n{dislikes_list}\n\n\
        User Preference / Product Direction Signals from ODDs (Prefer proposals aligned with these):\n{preferences_list}"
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
