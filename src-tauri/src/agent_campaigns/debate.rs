use crate::agent_campaigns::{
    CampaignSlice, DebateJudgeVerdict, EvolutionCampaign, FocusCharter, FocusReference,
    TasteRejection,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashSet;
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
    "prefiero",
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

fn parse_odd_header_status(content: &str) -> Option<&'static str> {
    let mut in_code_fence = false;
    for line in content.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }
        if t.starts_with("## ") {
            break;
        }
        let Some(val) = crate::odd_tasks::strip_header_field(t, "status") else {
            continue;
        };
        let cleaned = val.trim().trim_matches('`').trim_matches('*').trim();
        let token = cleaned
            .split(|c: char| c.is_whitespace() || matches!(c, '(' | ',' | ';' | '—' | '–'))
            .next()
            .unwrap_or("")
            .trim_matches('`')
            .to_ascii_lowercase();
        return match token.as_str() {
            "superseded" => Some("superseded"),
            "parked" => Some("parked"),
            "completed" => Some("completed"),
            "active" => Some("active"),
            _ => None,
        };
    }
    None
}

fn should_skip_open_odd_signals(content: &str) -> bool {
    matches!(
        parse_odd_header_status(content),
        Some("superseded") | Some("parked") | Some("completed")
    )
}

fn extract_superseded_targets_from_content(self_slug: &str, content: &str) -> Vec<String> {
    let mut in_code_fence = false;
    for line in content.lines() {
        let t = line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }
        if t.starts_with("## ") {
            break;
        }
        if let Some(val) = crate::odd_tasks::strip_header_field(t, "Supersedes") {
            return crate::odd_tasks::parse_slug_list(val, self_slug);
        }
    }
    Vec::new()
}

fn read_odd_dir_with_superseded(
    workspace_dir: &Path,
) -> (Vec<(String, String, String)>, HashSet<String>) {
    const MAX_ODD_BYTES: u64 = 512 * 1024;
    let odd_dir = workspace_dir.join("odd").join("tasks");
    let Ok(dir_meta) = fs::symlink_metadata(&odd_dir) else {
        return (Vec::new(), HashSet::new());
    };
    if dir_meta.file_type().is_symlink() || !dir_meta.file_type().is_dir() {
        return (Vec::new(), HashSet::new());
    }
    let Ok(entries) = fs::read_dir(&odd_dir) else {
        return (Vec::new(), HashSet::new());
    };

    let mut files: Vec<_> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|s| s.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        })
        .collect();
    files.sort();

    let mut parsed = Vec::new();
    let mut superseded_targets = HashSet::new();
    for path in files {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() || meta.len() > MAX_ODD_BYTES {
            continue;
        }
        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("spec.md")
            .to_string();
        let slug = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(&fname)
            .to_string();
        for target in extract_superseded_targets_from_content(&slug, &content) {
            superseded_targets.insert(target.to_ascii_lowercase());
        }
        parsed.push((fname, slug, content));
    }

    (parsed, superseded_targets)
}

fn scan_odd_markdown<F>(fname: &str, content: &str, max_open_tasks: usize, on_signal: F)
where
    F: FnMut(&'static str, &str, &str),
{
    scan_odd_markdown_with_superseded(fname, content, max_open_tasks, false, on_signal);
}

fn scan_odd_markdown_with_superseded<F>(
    fname: &str,
    content: &str,
    max_open_tasks: usize,
    externally_superseded: bool,
    mut on_signal: F,
) where
    F: FnMut(&'static str, &str, &str),
{
    let title = content
        .lines()
        .find(|l| l.starts_with("# "))
        .map(|l| l.trim_start_matches("# ").trim().to_string())
        .unwrap_or_else(|| fname.to_string());

    let skip_open_odd = externally_superseded || should_skip_open_odd_signals(content);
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

        if t.starts_with("- [ ]") && !skip_open_odd && file_open_count < max_open_tasks {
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
    extract_odd_signals_from_content_with_superseded(file_name, source_ref, content, false)
}

/// Extracts source-tagged ODD signals, suppressing `open_odd` when `externally_superseded` is true
/// (for example when a sibling ODD declares `Supersedes: <slug>` without updating this file's header).
pub fn extract_odd_signals_from_content_with_superseded(
    file_name: &str,
    source_ref: &str,
    content: &str,
    externally_superseded: bool,
) -> Vec<TaggedOddSignal> {
    let mut signals = Vec::new();
    scan_odd_markdown_with_superseded(
        file_name,
        content,
        2,
        externally_superseded,
        |category, title, raw| {
            let (text, confidence) = match category {
                "open_odd" => (
                    clamp_chars(&format!("{file_name} ({title}): {raw}"), 220),
                    "inferred",
                ),
                _ => {
                    let unquoted = raw.trim().trim_matches('"').trim();
                    let cleaned = if unquoted.is_empty() {
                        raw.trim()
                    } else {
                        unquoted
                    };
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
        },
    );
    signals
}

/// Scans `workspace_dir/odd/tasks/*.md` and returns source-tagged ODD signals.
pub fn extract_tagged_odd_signals(workspace_dir: &Path, filters: &[String]) -> Vec<TaggedOddSignal> {
    let mut all = Vec::new();
    let (entries, superseded_targets) = read_odd_dir_with_superseded(workspace_dir);
    if entries.is_empty() {
        return all;
    }

    let norm_filters: Vec<String> = filters
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    for (fname, slug, content) in entries {
        let low_all = format!("{} {}", fname.to_lowercase(), content.to_lowercase());
        let matches_filter =
            norm_filters.is_empty() || norm_filters.iter().any(|f| low_all.contains(f.as_str()));
        if !matches_filter {
            continue;
        }
        let source_ref = format!("odd/tasks/{fname}");
        let externally_superseded = superseded_targets.contains(&slug.to_ascii_lowercase());
        all.extend(extract_odd_signals_from_content_with_superseded(
            &fname,
            &source_ref,
            &content,
            externally_superseded,
        ));
    }

    all
}

fn extract_odd_taste_profile_from_entries(
    entries: &[(String, String, String)],
    superseded_targets: &HashSet<String>,
    norm_filters: &[String],
) -> OddTasteProfile {
    let mut profile = OddTasteProfile::default();

    for (fname, slug, content) in entries {
        let low_all = format!("{} {}", fname.to_lowercase(), content.to_lowercase());
        let matches_filter =
            norm_filters.is_empty() || norm_filters.iter().any(|f| low_all.contains(f.as_str()));
        if !matches_filter {
            continue;
        }

        let externally_superseded = superseded_targets.contains(&slug.to_ascii_lowercase());
        scan_odd_markdown_with_superseded(
            fname,
            content,
            2,
            externally_superseded,
            |category, title, raw| match category {
                "open_odd" if profile.open_tasks.len() < 12 => {
                    let entry = clamp_chars(&format!("{fname} ({title}): {raw}"), 180);
                    profile.open_tasks.push(entry);
                }
                "dislike" if profile.dislike_signals.len() < 10 => {
                    let tagged = format_tagged_signal(fname, raw);
                    if !profile.dislike_signals.contains(&tagged) {
                        profile.dislike_signals.push(tagged);
                    }
                }
                "preference" if profile.preference_signals.len() < 10 => {
                    let tagged = format_tagged_signal(fname, raw);
                    if !profile.preference_signals.contains(&tagged) {
                        profile.preference_signals.push(tagged);
                    }
                }
                _ => {}
            },
        );
    }

    profile
}

/// Deterministically scans `workspace_dir/odd/tasks/*.md` for open tasks,
/// explicit user dislike/rejection quotes, and explicit user preference quotes.
pub fn extract_odd_taste_profile(workspace_dir: &Path, filters: &[String]) -> OddTasteProfile {
    let (entries, superseded_targets) = read_odd_dir_with_superseded(workspace_dir);
    if entries.is_empty() {
        return OddTasteProfile::default();
    }
    let norm_filters: Vec<String> = filters
        .iter()
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    extract_odd_taste_profile_from_entries(&entries, &superseded_targets, &norm_filters)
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
    #[serde(default)]
    pub roadmap_highlights: Vec<String>,
    #[serde(default)]
    pub project_memory_context: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CandidateProposal {
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub focus_id: String,
    #[serde(default)]
    pub problem_evidence: Vec<String>,
    #[serde(default)]
    pub proposed_change: String,
    #[serde(default)]
    pub expected_user_value: String,
    #[serde(default)]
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
        .any(|r| crate::agent_suggestions::is_semantically_similar_title(&r.title, title))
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

    let roadmap = crate::roadmap::scan_project_roadmap_at(workspace_dir);
    let mut modules = roadmap.modules;
    modules.sort_by_key(|m| (!m.in_active_focus, m.status == "completed", m.progress_pct));
    summary.roadmap_highlights = modules
        .into_iter()
        .filter(|m| m.status != "completed")
        .take(8)
        .map(|m| {
            format!(
                "[{}] {} ({}%, focus={}): DoD={} | Next={}",
                m.slug,
                m.title,
                m.progress_pct,
                m.in_active_focus,
                m.definition_of_done.as_deref().unwrap_or("-"),
                m.next_milestone.as_deref().unwrap_or("-")
            )
        })
        .collect();

    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        if let Ok(val) = crate::ctx_bridge::project_memory_context_with_engine(
            &engine,
            Some(workspace_dir.to_string_lossy().to_string()),
            None,
            Some(1_800),
        ) {
            if let Some(md) = val.get("markdown").and_then(|v| v.as_str()) {
                let trimmed = md.trim();
                if !trimmed.is_empty() {
                    summary.project_memory_context = trimmed.chars().take(1_800).collect();
                }
            }
        }
    }

    let (entries, superseded_targets) = read_odd_dir_with_superseded(workspace_dir);
    if entries.is_empty() {
        return summary;
    }
    summary.total_odd_files = entries.len();

    let filters: Vec<String> = focus
        .odd_filters
        .iter()
        .chain(focus.scope_paths.iter())
        .map(|s| s.trim().to_ascii_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let taste = extract_odd_taste_profile_from_entries(&entries, &superseded_targets, &filters);
    summary.user_dislike_signals = taste.dislike_signals;
    summary.user_preference_signals = taste.preference_signals;

    for (fname, slug, content) in entries {
        let low_all = format!("{} {}", fname.to_ascii_lowercase(), content.to_ascii_lowercase());
        let matches_filter =
            filters.is_empty() || filters.iter().any(|f| low_all.contains(f.as_str()));

        let title = content
            .lines()
            .find(|l| l.starts_with("# "))
            .map(|l| l.trim_start_matches("# ").trim().to_string())
            .unwrap_or_else(|| fname.clone());

        let skip_open = superseded_targets.contains(&slug.to_ascii_lowercase())
            || should_skip_open_odd_signals(&content);
        let mut open_tasks = Vec::new();
        let mut done_count = 0usize;
        for line in content.lines() {
            let t = line.trim();
            if t.starts_with("- [ ]") && !skip_open {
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

fn format_calibration_block(calibration_section: Option<&str>) -> String {
    let Some(raw) = calibration_section.map(str::trim).filter(|s| !s.is_empty()) else {
        return String::new();
    };
    format!("\n{raw}\n")
}

pub fn build_scout_prompt(
    campaign: &EvolutionCampaign,
    focus: &FocusCharter,
    corpus: &OddCorpusSummary,
) -> String {
    let calibration = crate::agent_mind::calibration::format_calibration_prompt_section_at(
        &crate::agent_mind::agents_root(),
        &campaign.agent_id,
    );
    build_scout_prompt_with_calibration(campaign, focus, corpus, calibration.as_deref())
}

pub fn build_scout_prompt_with_calibration(
    campaign: &EvolutionCampaign,
    focus: &FocusCharter,
    corpus: &OddCorpusSummary,
    calibration_section: Option<&str>,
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
    let mut rejected_items: Vec<String> = campaign
        .taste_rejections
        .iter()
        .map(|r| format!("- {} (reason: {}, source: {})", r.title, r.reason, r.source))
        .collect();
    for title in &corpus.suppressed_titles {
        if !campaign
            .taste_rejections
            .iter()
            .any(|r| crate::agent_suggestions::is_semantically_similar_title(&r.title, title))
        {
            rejected_items.push(format!(
                "- {title} (reason: skipped duplicate candidate, source: scout)"
            ));
        }
    }
    let rejected_list = if rejected_items.is_empty() {
        "- (none)".to_string()
    } else {
        rejected_items.join("\n")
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
    let roadmap_list = if corpus.roadmap_highlights.is_empty() {
        "- (none)".to_string()
    } else {
        corpus
            .roadmap_highlights
            .iter()
            .map(|s| format!("- {s}"))
            .collect::<Vec<_>>()
            .join("\n")
    };
    let memory_block = if corpus.project_memory_context.trim().is_empty() {
        "- (none)".to_string()
    } else {
        corpus.project_memory_context.clone()
    };

    let refs_block = format_internal_references_block(&focus.references);
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language();
    let calibration_block = format_calibration_block(calibration_section);

    format!(
        "You are the read-only Scout for Kite Code Evolution Campaign '{}'.\n\
        Focus Charter: {} (id: {})\n\
        Goal: {}\n\
        Scope Paths (soft focus guidance; empty = full workspace): {:?}\n\
        Forbidden Zones (NEVER modify): {:?}\n\
        Completed Slices in Focus: {} (target range {}-{})\n\n\
        Internal Design References (Clean-Room Only):\n{}\n\
        {}\n\
        Project Roadmap Highlights:\n{}\n\n\
        Project Memory Context:\n{}\n\n\
        ODD Corpus Context ({} files scanned):\n\
        Recent Completed Patterns:\n{}\n\n\
        Open Matching ODD Tasks:\n{}\n\n\
        Recent Git Commits:\n{}\n\n\
        Existing Slices in This Focus (DO NOT duplicate):\n{}\n\n\
        Rejected / Suppressed Titles (DO NOT re-propose):\n{}\n\n\
        User Dislike / Rejection Signals from ODDs (NEVER repeat):\n{}\n\n\
        User Preference / Product Direction Signals from ODDs (Align with these):\n{}\n\n\
        Instructions:\n\
        1. Prioritize inspecting files in Scope Paths read-only (or full workspace when Scope Paths is empty).\n\
        2. Either select ONE high-value, testable improvement/feature within this Focus OR set \"focusSolid\": true if the Focus already meets its goal. Follow a hybrid macro bar: prioritize either (a) macro product/UX/visual upgrades adapted with Kite's own identity, or (b) holistic multi-file systemic refactors—before proposing any refactor or modularization, scan sibling files sharing the same architectural pattern or size threshold and propose one coherent wave instead of an isolated single-file cleanup.\n\
        3. Write all user-facing proposal fields (`title`, `proposedChange`, `expectedUserValue`, and summary explanations) in {}. Keep card-face fields (`title` and `expectedUserValue`) plain, behavioral, and non-technical; keep file paths, symbols, and implementation specifics inside `problemEvidence`, technical details, `verificationPlan`, and `codeSnippets`.\n\
        4. Reply ONLY with a single valid raw JSON object (no prose outside the JSON, no triple-backtick fences inside string values, keep `codeSnippets` concise <= 40 lines) matching:\n\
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
        calibration_block,
        roadmap_list,
        memory_block,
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
        Revise the proposal to directly resolve every objection and incorporate the required guards (or narrow scope/non-goals). Write all user-facing revised fields (`title`, `proposedChange`, `expectedUserValue`, and summary explanations) in {}, while keeping code identifiers, file paths, and clean-room technical terms accurate.\n\
        Reply ONLY with a single valid raw JSON object (no prose outside the JSON, no triple-backtick fences inside string values, keep `codeSnippets` concise <= 40 lines) matching:\n\
        {{\"title\":\"...\",\"focusId\":\"{}\",\"problemEvidence\":[\"path:line - fact\"],\"proposedChange\":\"...\",\"expectedUserValue\":\"...\",\"verificationPlan\":\"...\",\"tier\":\"tier1|tier2|tier3\",\"nonGoals\":[\"...\"],\"focusSolid\":false,\"codeSnippets\":\"relevant path:line excerpts\"}}",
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
        builder_lang,
        focus.id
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
    let calibration = crate::agent_mind::calibration::format_calibration_prompt_section_at(
        &crate::agent_mind::agents_root(),
        "",
    );
    build_judge_prompt_with_calibration(role, focus, proposal, code_snippets, calibration.as_deref())
}

pub fn build_judge_prompt_with_calibration(
    role: &str,
    focus: &FocusCharter,
    proposal: &CandidateProposal,
    code_snippets: &str,
    calibration_section: Option<&str>,
) -> String {
    let persona = if role == "product_value" {
        "Judge A (Product Value & Focus Fit): Evaluate concrete user value, coherence with the Focus Charter, and macro leverage. Reward bold macro product/UX upgrades and holistic multi-file systemic refactors; penalize isolated single-file chores or overly technical card-face copy (`title` / `expectedUserValue` cluttered with file paths or code jargon)."
    } else {
        "Judge B (Skeptic & Blast-Radius): Attack real assumptions, check regressions/shared contracts/protected zones, verify falsifiability of tests, and REJECT if any external reference brand/URL leaks into public specs or UI strings. Do NOT reject bold macro UX or architectural waves merely for touching multiple files; instead flag narrow single-file refactors that missed sibling monoliths sharing the same pattern."
    };
    let refs_block = format_internal_references_block(&focus.references);
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language();
    let calibration_block = format_calibration_block(calibration_section);

    format!(
        "Context-Isolated Pre-Build Debate — {}\n\
        You have NO prior conversation context. Judge strictly on evidence below.\n\n\
        Focus Title: {}\n\
        Focus Goal: {}\n\
        Forbidden Zones: {:?}\n\
        Internal References (Clean-Room Check):\n{}\n\
        {}\n\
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
        Reply ONLY with a single valid raw JSON object (no prose outside the JSON, no triple-backtick fences inside string values) matching:\n\
        {{\"verdict\":\"APPROVE|REVISE|REJECT\",\"confidence\":0.0,\"rationale\":\"concise evidence-backed reasoning\",\"blockingObjections\":[\"...\"],\"requiredGuards\":[\"...\"]}}",
        persona,
        focus.title,
        focus.goal,
        focus.forbidden_zones,
        refs_block,
        calibration_block,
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
    let calibration = crate::agent_mind::calibration::format_calibration_prompt_section_at(
        &crate::agent_mind::agents_root(),
        "",
    );
    build_judge_a_prompt_with_calibration(
        focus,
        proposal,
        corpus,
        code_snippets,
        calibration.as_deref(),
    )
}

pub fn build_judge_a_prompt_with_calibration(
    focus: &FocusCharter,
    proposal: &CandidateProposal,
    corpus: &OddCorpusSummary,
    code_snippets: &str,
    calibration_section: Option<&str>,
) -> String {
    let base = build_judge_prompt_with_calibration(
        "product_value",
        focus,
        proposal,
        code_snippets,
        calibration_section,
    );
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

/// Removes trailing commas immediately before `}` or `]` outside JSON string literals.
fn strip_trailing_commas(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let chars: Vec<(usize, char)> = input.char_indices().collect();
    let mut in_string = false;
    let mut escape = false;
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i].1;
        if in_string {
            out.push(ch);
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }
        if ch == '"' {
            in_string = true;
            out.push(ch);
            i += 1;
            continue;
        }
        if ch == ',' {
            let mut j = i + 1;
            while j < chars.len() && chars[j].1.is_whitespace() {
                j += 1;
            }
            if j < chars.len() && matches!(chars[j].1, '}' | ']') {
                i += 1;
                continue;
            }
        }
        out.push(ch);
        i += 1;
    }
    out
}

fn parse_json_candidate(candidate: &str) -> Option<(String, Value)> {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        return Some((trimmed.to_string(), val));
    }
    let cleaned = strip_trailing_commas(trimmed);
    if cleaned != trimmed {
        if let Ok(val) = serde_json::from_str::<Value>(&cleaned) {
            return Some((cleaned, val));
        }
    }
    None
}

/// Scans a balanced `{ ... }` JSON object starting at `start_idx`, respecting JSON
/// string literals and backslash escapes so embedded braces or code fences inside
/// string values never truncate the object.
fn scan_balanced_object_from(raw: &str, start_idx: usize) -> Option<&str> {
    let mut depth = 0usize;
    let mut in_string = false;
    let mut escape = false;
    for (rel_idx, ch) in raw[start_idx..].char_indices() {
        if in_string {
            if escape {
                escape = false;
            } else if ch == '\\' {
                escape = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }
        match ch {
            '"' => in_string = true,
            '{' => depth += 1,
            '}' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some(&raw[start_idx..start_idx + rel_idx + 1]);
                }
            }
            _ => {}
        }
    }
    None
}

fn collect_valid_json_objects(raw: &str) -> Vec<(String, Map<String, Value>)> {
    let mut found = Vec::new();
    let mut skip_until = 0usize;
    for (idx, ch) in raw.char_indices() {
        if ch != '{' || idx < skip_until {
            continue;
        }
        let Some(slice) = scan_balanced_object_from(raw, idx) else {
            continue;
        };
        if let Some((clean_text, Value::Object(map))) = parse_json_candidate(slice) {
            skip_until = idx + slice.len();
            found.push((clean_text, map));
        }
    }
    found
}

fn normalize_key_name(key: &str) -> String {
    key.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub(crate) fn json_get_field<'a>(map: &'a Map<String, Value>, names: &[&str]) -> Option<&'a Value> {
    for name in names {
        if let Some(val) = map.get(*name) {
            return Some(val);
        }
    }
    let normalized_targets: Vec<String> = names.iter().map(|n| normalize_key_name(n)).collect();
    for (k, v) in map {
        let nk = normalize_key_name(k);
        if normalized_targets.iter().any(|t| t == &nk) {
            return Some(v);
        }
    }
    None
}

pub(crate) fn json_has_any_field(map: &Map<String, Value>, names: &[&str]) -> bool {
    json_get_field(map, names).is_some()
}

fn format_json_item_as_string(val: &Value) -> Option<String> {
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Object(obj) => {
            let loc = json_get_non_empty_string(obj, &["path", "file", "location", "source", "ref"]);
            let line = json_get_field(obj, &["line", "lines"]).and_then(|v| match v {
                Value::Number(n) => Some(n.to_string()),
                Value::String(s) if !s.trim().is_empty() => Some(s.trim().to_string()),
                _ => None,
            });
            let detail = json_get_non_empty_string(
                obj,
                &[
                    "fact",
                    "detail",
                    "issue",
                    "finding",
                    "reason",
                    "message",
                    "description",
                    "text",
                    "summary",
                    "guard",
                    "objection",
                ],
            );
            match (loc, line, detail) {
                (Some(p), Some(l), Some(d)) => Some(format!("{p}:{l} - {d}")),
                (Some(p), None, Some(d)) => Some(format!("{p} - {d}")),
                (Some(p), Some(l), None) => Some(format!("{p}:{l}")),
                (None, _, Some(d)) => Some(d),
                (Some(p), None, None) => Some(p),
                _ => serde_json::to_string(obj).ok(),
            }
        }
        Value::Array(arr) => {
            let parts: Vec<String> = arr.iter().filter_map(format_json_item_as_string).collect();
            (!parts.is_empty()).then(|| parts.join("; "))
        }
        Value::Null => None,
    }
}

pub(crate) fn json_get_string(map: &Map<String, Value>, names: &[&str]) -> Option<String> {
    match json_get_field(map, names)? {
        Value::String(s) => Some(s.clone()),
        Value::Array(arr) => {
            let parts: Vec<String> = arr.iter().filter_map(format_json_item_as_string).collect();
            (!parts.is_empty()).then(|| parts.join("\n"))
        }
        Value::Number(n) => Some(n.to_string()),
        Value::Bool(b) => Some(b.to_string()),
        Value::Object(_) | Value::Null => None,
    }
}

pub(crate) fn json_get_non_empty_string(map: &Map<String, Value>, names: &[&str]) -> Option<String> {
    json_get_string(map, names)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub(crate) fn json_get_string_list(map: &Map<String, Value>, names: &[&str]) -> Vec<String> {
    match json_get_field(map, names) {
        Some(Value::Array(arr)) => arr.iter().filter_map(format_json_item_as_string).collect(),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                Vec::new()
            } else {
                vec![trimmed.to_string()]
            }
        }
        Some(other) => format_json_item_as_string(other).into_iter().collect(),
        None => Vec::new(),
    }
}

pub(crate) fn json_get_bool(map: &Map<String, Value>, names: &[&str], default: bool) -> bool {
    match json_get_field(map, names) {
        Some(Value::Bool(b)) => *b,
        Some(Value::String(s)) => match s.trim().to_ascii_lowercase().as_str() {
            "true" | "1" | "yes" => true,
            "false" | "0" | "no" => false,
            _ => default,
        },
        Some(Value::Number(n)) => n.as_i64().map(|v| v != 0).unwrap_or(default),
        _ => default,
    }
}

pub(crate) fn json_get_f64(map: &Map<String, Value>, names: &[&str]) -> Option<f64> {
    match json_get_field(map, names) {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().trim_end_matches('%').trim().parse::<f64>().ok(),
        _ => None,
    }
}

pub(crate) fn diagnostic_preview(raw: &str) -> String {
    let single_line = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut out: String = single_line.chars().take(180).collect();
    if single_line.chars().count() > 180 {
        out.push_str("...");
    }
    out
}

fn score_json_object(map: &Map<String, Value>, expected_keys: &[&str]) -> usize {
    expected_keys
        .iter()
        .filter(|k| json_get_field(map, &[k]).is_some())
        .count()
}

fn unwrap_single_object_wrapper(
    map: Map<String, Value>,
    expected_keys: &[&str],
) -> Map<String, Value> {
    if score_json_object(&map, expected_keys) == 0 && map.len() == 1 {
        if let Some((_, Value::Object(inner))) = map.iter().next() {
            if score_json_object(inner, expected_keys) > 0 {
                return inner.clone();
            }
        }
    }
    map
}

/// Extracts and parses the best matching JSON object from `raw` using string-aware
/// balanced scanning and schema-key scoring (tie-breaking toward the last object).
pub(crate) fn parse_json_object_matching(
    raw: &str,
    expected_keys: &[&str],
) -> Result<Map<String, Value>, String> {
    let trimmed = raw.trim().trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return Err("Response was empty.".to_string());
    }
    if let Some((_, Value::Object(map))) = parse_json_candidate(trimmed) {
        return Ok(unwrap_single_object_wrapper(map, expected_keys));
    }

    let candidates = collect_valid_json_objects(trimmed);
    if !candidates.is_empty() {
        let mut best_idx = candidates.len() - 1;
        let mut best_score = 0usize;
        for (idx, (_, map)) in candidates.iter().enumerate() {
            let direct = score_json_object(map, expected_keys);
            let score = if direct == 0 && map.len() == 1 {
                map.values()
                    .next()
                    .and_then(Value::as_object)
                    .map(|inner| score_json_object(inner, expected_keys))
                    .unwrap_or(0)
            } else {
                direct
            };
            if score >= best_score {
                best_score = score;
                best_idx = idx;
            }
        }
        let chosen = candidates.into_iter().nth(best_idx).unwrap().1;
        return Ok(unwrap_single_object_wrapper(chosen, expected_keys));
    }

    let fallback = extract_json_payload(trimmed);
    match serde_json::from_str::<Value>(&fallback) {
        Ok(Value::Object(map)) => Ok(map),
        Ok(_) => Err(format!(
            "Expected a JSON object, got another JSON type (preview: {:?}).",
            diagnostic_preview(trimmed)
        )),
        Err(e) => Err(format!(
            "{e} (preview: {:?})",
            diagnostic_preview(trimmed)
        )),
    }
}

pub fn extract_json_payload(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('\u{feff}').trim();
    if let Some((clean, Value::Object(_))) = parse_json_candidate(trimmed) {
        return clean;
    }
    let objects = collect_valid_json_objects(trimmed);
    if !objects.is_empty() {
        let mut best_idx = objects.len() - 1;
        let mut best_keys = 0usize;
        for (idx, (_, map)) in objects.iter().enumerate() {
            if map.len() >= best_keys {
                best_keys = map.len();
                best_idx = idx;
            }
        }
        return objects.into_iter().nth(best_idx).unwrap().0;
    }
    if let Some(start) = trimmed.rfind("```json") {
        let rest = &trimmed[start + 7..];
        let body = rest.trim_start_matches(|c| c == '\r' || c == '\n');
        if let Some(end) = body.rfind("```") {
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

fn normalize_tier(raw: Option<String>) -> String {
    let Some(val) = raw else {
        return default_tier();
    };
    let clean = val
        .trim()
        .to_ascii_lowercase()
        .replace([' ', '_', '-'], "");
    match clean.as_str() {
        "" => default_tier(),
        "tier1" | "1" | "micro" => "tier1".to_string(),
        "tier2" | "2" | "scoped" => "tier2".to_string(),
        "tier3" | "3" | "large" => "tier3".to_string(),
        _ => val.trim().to_ascii_lowercase(),
    }
}

pub fn parse_candidate_proposal(raw: &str, default_focus_id: &str) -> Result<CandidateProposal, String> {
    let map = parse_json_object_matching(
        raw,
        &[
            "title",
            "focusId",
            "problemEvidence",
            "proposedChange",
            "expectedUserValue",
            "verificationPlan",
            "tier",
            "nonGoals",
            "focusSolid",
            "codeSnippets",
        ],
    )
    .map_err(|e| format!("Failed to parse Scout candidate proposal JSON: {e}"))?;

    if !json_has_any_field(
        &map,
        &[
            "title",
            "proposedChange",
            "focusSolid",
            "problemEvidence",
            "expectedUserValue",
            "verificationPlan",
        ],
    ) {
        return Err(format!(
            "Failed to parse Scout candidate proposal JSON: object is missing CandidateProposal fields (preview: {:?}).",
            diagnostic_preview(raw)
        ));
    }

    let title = json_get_string(&map, &["title"]).unwrap_or_default().trim().to_string();
    let focus_id = json_get_non_empty_string(&map, &["focusId", "focus_id"])
        .unwrap_or_else(|| default_focus_id.to_string());
    let problem_evidence = json_get_string_list(&map, &["problemEvidence", "problem_evidence"]);
    let proposed_change = json_get_string(&map, &["proposedChange", "proposed_change"])
        .unwrap_or_default()
        .trim()
        .to_string();
    let expected_user_value = json_get_string(&map, &["expectedUserValue", "expected_user_value"])
        .unwrap_or_default()
        .trim()
        .to_string();
    let verification_plan = json_get_string(&map, &["verificationPlan", "verification_plan"])
        .unwrap_or_default()
        .trim()
        .to_string();
    let tier = normalize_tier(json_get_non_empty_string(&map, &["tier"]));
    let non_goals = json_get_string_list(&map, &["nonGoals", "non_goals"]);
    let focus_solid = json_get_bool(&map, &["focusSolid", "focus_solid"], false);
    let code_snippets = json_get_string(&map, &["codeSnippets", "code_snippets"]).unwrap_or_default();

    if !focus_solid && title.trim().is_empty() {
        return Err("Scout proposal returned empty title while focusSolid=false.".to_string());
    }

    Ok(CandidateProposal {
        title,
        focus_id,
        problem_evidence,
        proposed_change,
        expected_user_value,
        verification_plan,
        tier,
        non_goals,
        focus_solid,
        code_snippets,
    })
}

fn default_conf() -> f64 {
    0.7
}

fn normalize_judge_verdict(raw: &str) -> Option<&'static str> {
    let norm = raw
        .trim()
        .to_ascii_uppercase()
        .replace(['-', ' '], "_");
    match norm.as_str() {
        "APPROVE" | "APPROVED" | "PASS" | "PASSED" | "ACCEPT" | "ACCEPTED" => Some("APPROVE"),
        "REVISE" | "REVISED" | "REVISION" | "NEEDS_REVISION" | "NEEDS_REVISE" | "CHANGES_REQUESTED" => {
            Some("REVISE")
        }
        "REJECT" | "REJECTED" | "FAIL" | "FAILED" | "DENY" | "DENIED" => Some("REJECT"),
        _ => None,
    }
}

pub fn parse_judge_verdict(role: &str, raw_output: &str) -> Result<DebateJudgeVerdict, String> {
    let map = parse_json_object_matching(
        raw_output,
        &[
            "verdict",
            "confidence",
            "rationale",
            "blockingObjections",
            "requiredGuards",
        ],
    )
    .map_err(|e| format!("Failed to parse {role} judge verdict JSON: {e}"))?;

    let raw_verdict = json_get_non_empty_string(&map, &["verdict"]).ok_or_else(|| {
        format!(
            "Failed to parse {role} judge verdict JSON: missing field `verdict` (preview: {:?}).",
            diagnostic_preview(raw_output)
        )
    })?;
    let Some(verdict) = normalize_judge_verdict(&raw_verdict) else {
        return Err(format!("Invalid verdict '{}' from {role} judge.", raw_verdict.trim().to_ascii_uppercase()));
    };

    let raw_conf = json_get_f64(&map, &["confidence"]).unwrap_or_else(default_conf);
    let normalized_conf = if raw_conf > 1.0 && raw_conf <= 100.0 {
        raw_conf / 100.0
    } else {
        raw_conf
    };
    let rationale = json_get_string(&map, &["rationale"])
        .unwrap_or_default()
        .trim()
        .to_string();
    let blocking_objections =
        json_get_string_list(&map, &["blockingObjections", "blocking_objections"]);
    let required_guards = json_get_string_list(&map, &["requiredGuards", "required_guards"]);

    Ok(DebateJudgeVerdict {
        judge_role: role.to_string(),
        verdict: verdict.to_string(),
        confidence: normalized_conf.clamp(0.0, 1.0),
        rationale,
        blocking_objections,
        required_guards,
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_odd_signals_skips_open_odd_for_superseded_parked_completed_while_keeping_taste() {
        for status_line in [
            "Status: superseded",
            "**Status**: parked",
            "Status: completed",
        ] {
            let content = format!(
                "# Old Spec\n\
                 {status_line}\n\n\
                 ## Tasks\n\
                 - [ ] Stale unchecked item that must not emit open_odd\n\n\
                 ## Log\n\
                 > \"No me gustó el modal gigante.\"\n\
                 > \"Me gustó más el panel compacto.\"\n"
            );
            let signals = extract_odd_signals_from_content(
                "old-spec.md",
                "odd/tasks/old-spec.md",
                &content,
            );
            assert!(
                !signals.iter().any(|s| s.category == "open_odd"),
                "expected no open_odd for {status_line}, got: {signals:?}"
            );
            assert!(
                signals.iter().any(|s| s.category == "dislike" && s.text.contains("modal gigante")),
                "expected dislike signal preserved for {status_line}"
            );
            assert!(
                signals.iter().any(|s| s.category == "preference" && s.text.contains("panel compacto")),
                "expected preference signal preserved for {status_line}"
            );
        }

        let active = "# Active Spec\n\
            **Status**: active\n\n\
            ## Tasks\n\
            - [ ] Pending active task\n\n\
            ## Log\n\
            > \"Prefiero diseño limpio.\"\n";
        let active_signals = extract_odd_signals_from_content(
            "active-spec.md",
            "odd/tasks/active-spec.md",
            active,
        );
        assert!(active_signals.iter().any(|s| s.category == "open_odd"));
        assert!(active_signals.iter().any(|s| s.category == "preference"));
    }

    #[test]
    fn extract_odd_signals_in_dir_suppresses_open_odd_via_reverse_supersedes_without_status_header() {
        let temp_dir = std::env::temp_dir().join(format!(
            "kite_debate_reverse_supersedes_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let odd_dir = temp_dir.join("odd").join("tasks");
        fs::create_dir_all(&odd_dir).unwrap();

        // Older file has NO Status: superseded header, yet has an unchecked task and taste quotes.
        fs::write(
            odd_dir.join("legacy-flow.md"),
            "# Legacy Flow\n\n\
             ## Tasks\n\
             - [ ] Old legacy task that must be suppressed\n\n\
             ## Log\n\
             > \"No me gustó el drawer gigante.\"\n\
             > \"Prefiero tarjetas compactas.\"\n",
        )
        .unwrap();

        fs::write(
            odd_dir.join("modern-flow.md"),
            "# Modern Flow\n\
             Status: active\n\
             Supersedes: odd/tasks/legacy-flow.md\n\n\
             ## Tasks\n\
             - [ ] Current active task\n",
        )
        .unwrap();

        let signals = extract_tagged_odd_signals(&temp_dir, &[]);
        assert!(
            !signals
                .iter()
                .any(|s| s.category == "open_odd" && s.source_ref == "odd/tasks/legacy-flow.md"),
            "reverse Supersedes must suppress open_odd on legacy-flow.md: {signals:?}"
        );
        assert!(
            signals
                .iter()
                .any(|s| s.category == "open_odd" && s.source_ref == "odd/tasks/modern-flow.md"),
            "active successor must still emit open_odd"
        );
        assert!(
            signals
                .iter()
                .any(|s| s.category == "dislike" && s.text.contains("drawer gigante")),
            "dislike taste signal must be preserved on superseded ODD"
        );
        assert!(
            signals
                .iter()
                .any(|s| s.category == "preference" && s.text.contains("tarjetas compactas")),
            "preference taste signal must be preserved on superseded ODD"
        );

        let profile = extract_odd_taste_profile(&temp_dir, &[]);
        assert!(
            !profile
                .open_tasks
                .iter()
                .any(|t| t.contains("legacy-flow.md")),
            "taste profile must suppress open tasks for externally superseded ODD"
        );
        assert!(profile
            .open_tasks
            .iter()
            .any(|t| t.contains("modern-flow.md")));
        assert!(profile
            .dislike_signals
            .iter()
            .any(|d| d.contains("drawer gigante")));

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
