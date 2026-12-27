use crate::persist::body;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

const MAX_SUGGESTIONS_PER_AGENT: usize = 100;
const MAX_PENDING_SUGGESTIONS_PER_AGENT: usize = 5;
const MAX_SUGGESTIONS_PER_EXTRACTION: usize = 2;
const STALE_PENDING_TTL_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const MAX_TITLE_CHARS: usize = 240;
const MAX_SUMMARY_CHARS: usize = 360;
const MAX_WHY_CHARS: usize = 2000;
const MAX_ASK_CHARS: usize = 8000;
const MAX_LINK_CHARS: usize = 2048;
const SEMANTIC_DEDUP_THRESHOLD: f64 = 0.50;
const LOW_SIGNAL_REJECT_REASON: &str =
    "Low-impact or granular finding suppressed; only high-signal proposals are surfaced.";

static SUGGESTIONS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn suggestions_lock() -> &'static Mutex<()> {
    SUGGESTIONS_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSuggestion {
    pub id: String,
    pub agent_id: String,
    pub title: String,
    #[serde(default)]
    pub summary: Option<String>,
    pub why: String,
    #[serde(default)]
    pub technical_details: Option<String>,
    pub ask: String,
    #[serde(default)]
    pub impact: Option<String>,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub source_routine_id: Option<String>,
    pub status: String,
    pub created_at_unix_ms: i64,
    #[serde(default)]
    pub updated_at_unix_ms: Option<i64>,
    #[serde(default)]
    pub decided_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSuggestionsStore {
    #[serde(default)]
    pub suggestions: Vec<AgentSuggestion>,
    #[serde(default)]
    pub dismissed_titles: Vec<String>,
}

fn validate_agent_id(agent_id: &str) -> Result<String, String> {
    let trimmed = agent_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err("Invalid agentId.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn normalize_suggestion_title(title: &str) -> String {
    title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn clamp_trimmed(raw: &str, max_chars: usize) -> String {
    raw.trim().chars().take(max_chars).collect()
}

fn suggestions_file_at(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("suggestions.json")
}

pub fn load_suggestions_store_at(root: &Path, agent_id: &str) -> AgentSuggestionsStore {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return AgentSuggestionsStore::default();
    };
    let path = suggestions_file_at(root, &safe_id);
    let Ok(raw) = fs::read_to_string(&path) else {
        return AgentSuggestionsStore::default();
    };
    serde_json::from_str::<AgentSuggestionsStore>(&raw).unwrap_or_default()
}

fn save_suggestions_store_at(
    root: &Path,
    agent_id: &str,
    store: &AgentSuggestionsStore,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let path = suggestions_file_at(root, &safe_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create suggestions directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize suggestions store: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write suggestions file: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, payload.as_bytes())
            .map_err(|e| format!("Failed to persist suggestions file: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn parse_impact_level(raw: Option<&str>) -> Result<Option<String>, &'static str> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    match trimmed.to_ascii_lowercase().as_str() {
        "low" | "trivial" | "minor" | "nit" | "nitpick" | "cosmetic" | "noise" => {
            Err(LOW_SIGNAL_REJECT_REASON)
        }
        "high" | "critical" | "major" => Ok(Some("high".to_string())),
        "medium" | "moderate" => Ok(Some("medium".to_string())),
        _ => Ok(None),
    }
}

fn impact_sort_rank(impact: Option<&str>) -> u8 {
    match impact {
        Some("high") => 0,
        Some("medium") => 1,
        _ => 2,
    }
}

fn is_granular_nitpick_noise(
    title: &str,
    summary: Option<&str>,
    why: &str,
    impact: Option<&str>,
) -> bool {
    if impact == Some("high") {
        return false;
    }
    let combined = format!("{} {} {}", title, summary.unwrap_or(""), why).to_ascii_lowercase();
    const NOISE_PATTERNS: &[&str] = &[
        "fix typo",
        "minor formatting",
        "rename variable",
        "whitespace",
        "unused import",
        "add comment",
        "nitpick",
        "small tweak",
        "cosmetic",
        "ajustar formato",
        "corregir typo",
        "renombrar variable",
        "trailing space",
        "code style",
        "formatting nit",
    ];
    NOISE_PATTERNS.iter().any(|pat| combined.contains(pat))
}

fn is_ungrounded_missing_impact_suggestion(
    title: &str,
    why: &str,
    technical_details: Option<&str>,
    impact: Option<&str>,
) -> bool {
    if impact.is_some() {
        return false;
    }
    let has_tech = technical_details
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    if has_tech {
        return false;
    }
    let trimmed_why = why.trim();
    trimmed_why.is_empty() || trimmed_why.eq_ignore_ascii_case(title.trim())
}

fn prune_stale_and_excess_pending(store: &mut AgentSuggestionsStore, now: i64) -> bool {
    let mut mutated = false;
    if now > 0 {
        for item in &mut store.suggestions {
            if item.status != "pending" {
                continue;
            }
            let ts = item.created_at_unix_ms;
            if ts > 0 && now.saturating_sub(ts) > STALE_PENDING_TTL_MS {
                item.status = "expired".to_string();
                item.decided_at_unix_ms = Some(now);
                mutated = true;
            }
        }
    }

    let mut pending_indices: Vec<(usize, u8, i64)> = store
        .suggestions
        .iter()
        .enumerate()
        .filter(|(_, item)| item.status == "pending")
        .map(|(idx, item)| {
            (
                idx,
                impact_sort_rank(item.impact.as_deref()),
                item.updated_at_unix_ms.unwrap_or(item.created_at_unix_ms),
            )
        })
        .collect();

    if pending_indices.len() > MAX_PENDING_SUGGESTIONS_PER_AGENT {
        pending_indices.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| b.2.cmp(&a.2)));
        let expire_at = if now > 0 { now } else { now_ms() };
        for (idx, _, _) in pending_indices.into_iter().skip(MAX_PENDING_SUGGESTIONS_PER_AGENT) {
            store.suggestions[idx].status = "expired".to_string();
            store.suggestions[idx].decided_at_unix_ms = Some(expire_at);
            mutated = true;
        }
    }

    mutated
}

fn is_topic_stopword(token: &str) -> bool {
    matches!(
        token,
        "the"
            | "and"
            | "for"
            | "with"
            | "from"
            | "into"
            | "that"
            | "this"
            | "these"
            | "those"
            | "are"
            | "was"
            | "were"
            | "has"
            | "have"
            | "had"
            | "not"
            | "but"
            | "all"
            | "any"
            | "can"
            | "now"
            | "out"
            | "per"
            | "via"
            | "las"
            | "los"
            | "una"
            | "uno"
            | "unos"
            | "unas"
            | "para"
            | "por"
            | "con"
            | "sin"
            | "sobre"
            | "entre"
            | "desde"
            | "hasta"
            | "hacia"
            | "que"
            | "del"
            | "como"
            | "mas"
            | "más"
            | "pero"
            | "este"
            | "esta"
            | "estos"
            | "estas"
            | "ese"
            | "esa"
            | "esos"
            | "esas"
            | "hay"
            | "ser"
            | "son"
            | "solo"
            | "sólo"
            | "muy"
            | "todo"
            | "toda"
            | "todos"
            | "todas"
    )
}

pub fn suggestion_topic_tokens(title: &str) -> HashSet<String> {
    title
        .split(|ch: char| !ch.is_alphanumeric())
        .map(|part| part.to_lowercase())
        .filter(|tok| {
            tok.chars().count() > 2
                && !tok.chars().all(|c| c.is_ascii_digit())
                && !is_topic_stopword(tok)
        })
        .collect()
}

pub fn is_semantically_similar_title(a: &str, b: &str) -> bool {
    let norm_a = normalize_suggestion_title(a);
    let norm_b = normalize_suggestion_title(b);
    if norm_a.is_empty() || norm_b.is_empty() {
        return false;
    }
    if norm_a == norm_b {
        return true;
    }
    let tokens_a = suggestion_topic_tokens(&norm_a);
    let tokens_b = suggestion_topic_tokens(&norm_b);
    if tokens_a.len() < 2 || tokens_b.len() < 2 {
        return false;
    }
    let intersection = tokens_a.intersection(&tokens_b).count();
    if intersection < 2 {
        return false;
    }
    let union = tokens_a.union(&tokens_b).count();
    if union == 0 {
        return false;
    }
    (intersection as f64 / union as f64) >= SEMANTIC_DEDUP_THRESHOLD
}

fn is_dismissed_title_match(store: &AgentSuggestionsStore, candidate_title: &str) -> bool {
    let norm = normalize_suggestion_title(candidate_title);
    if norm.is_empty() {
        return true;
    }
    store
        .dismissed_titles
        .iter()
        .any(|existing| is_semantically_similar_title(existing, candidate_title))
}

fn is_dismissed_title_match_across_agents(
    root: &Path,
    agent_id: &str,
    own_store: &AgentSuggestionsStore,
    candidate_title: &str,
) -> bool {
    if is_dismissed_title_match(own_store, candidate_title) {
        return true;
    }
    let Ok(entries) = fs::read_dir(root) else {
        return false;
    };
    for entry in entries.flatten() {
        if !entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            continue;
        }
        let Some(dir_name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let Ok(safe_sib) = validate_agent_id(&dir_name) else {
            continue;
        };
        if safe_sib == agent_id {
            continue;
        }
        let sibling_store = load_suggestions_store_at(root, &safe_sib);
        if sibling_store
            .dismissed_titles
            .iter()
            .any(|existing| is_semantically_similar_title(existing, candidate_title))
        {
            return true;
        }
    }
    false
}

fn has_matching_pending_in_sibling_agents(
    root: &Path,
    agent_id: &str,
    candidate_title: &str,
    now: i64,
) -> Option<String> {
    let norm = normalize_suggestion_title(candidate_title);
    if norm.is_empty() {
        return None;
    }
    let entries = fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        if !entry.file_type().map(|ft| ft.is_dir()).unwrap_or(false) {
            continue;
        }
        let Some(dir_name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        let Ok(safe_sib) = validate_agent_id(&dir_name) else {
            continue;
        };
        if safe_sib == agent_id {
            continue;
        }
        let sibling_store = load_suggestions_store_at(root, &safe_sib);
        let has_match = sibling_store.suggestions.iter().any(|s| {
            if s.status != "pending" {
                return false;
            }
            if now > 0
                && s.created_at_unix_ms > 0
                && now.saturating_sub(s.created_at_unix_ms) > STALE_PENDING_TTL_MS
            {
                return false;
            }
            normalize_suggestion_title(&s.title) == norm
                || is_semantically_similar_title(&s.title, candidate_title)
        });
        if has_match {
            return Some(safe_sib);
        }
    }
    None
}

/// Persists a dismissed title into `<root>/<agent_id>/suggestions.json` so semantic
/// rejection memory is shared between Intent Backlog and Look-Around Suggestions.
pub fn record_dismissed_title_at(root: &Path, agent_id: &str, title: &str) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let norm = normalize_suggestion_title(title);
    if norm.is_empty() {
        return Ok(());
    }
    let _guard = suggestions_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_suggestions_store_at(root, &safe_id);
    if !store
        .dismissed_titles
        .iter()
        .any(|existing| is_semantically_similar_title(existing, &norm))
    {
        store.dismissed_titles.push(norm);
        if store.dismissed_titles.len() > 250 {
            let drain = store.dismissed_titles.len() - 250;
            store.dismissed_titles.drain(..drain);
        }
        save_suggestions_store_at(root, &safe_id, &store)?;
    }
    Ok(())
}

/// Classifies a proposed improvement into `"act_first_worktree"` (small/reversible within
/// free-lane limits) vs `"mandate_proposal"` (>1 ODD task, >400 lines, >30 min, or non-reversible).
pub fn classify_suggestion_small_vs_mandate(
    estimated_odd_tasks: u32,
    estimated_lines: u32,
    estimated_minutes: u32,
    reversible: bool,
) -> &'static str {
    if reversible
        && estimated_odd_tasks <= crate::mandates::FREE_LANE_MAX_ODD_TASKS
        && estimated_lines <= crate::mandates::FREE_LANE_MAX_LINES
        && estimated_minutes <= crate::mandates::FREE_LANE_MAX_MINUTES
    {
        "act_first_worktree"
    } else {
        "mandate_proposal"
    }
}

fn find_matching_pending_index(store: &AgentSuggestionsStore, candidate_title: &str) -> Option<usize> {
    let norm = normalize_suggestion_title(candidate_title);
    if norm.is_empty() {
        return None;
    }
    if let Some(exact_idx) = store
        .suggestions
        .iter()
        .position(|s| s.status == "pending" && normalize_suggestion_title(&s.title) == norm)
    {
        return Some(exact_idx);
    }
    store
        .suggestions
        .iter()
        .position(|s| s.status == "pending" && is_semantically_similar_title(&s.title, candidate_title))
}

fn merge_into_pending_suggestion(
    existing: &mut AgentSuggestion,
    summary: Option<String>,
    why: String,
    technical_details: Option<String>,
    ask: String,
    impact: Option<String>,
    link: Option<String>,
    now: i64,
) {
    if let Some(next_summary) = summary.filter(|s| !s.is_empty()) {
        existing.summary = Some(next_summary);
    }
    if let Some(next_tech) = technical_details.filter(|s| !s.is_empty()) {
        existing.technical_details = Some(next_tech);
    }
    if !why.is_empty() && !why.eq_ignore_ascii_case("duplicate") {
        existing.why = why;
    }
    if !ask.is_empty() && !ask.eq_ignore_ascii_case("duplicate") {
        existing.ask = ask;
    }
    if let Some(next_impact) = impact {
        if existing.impact.as_deref() != Some("high") || next_impact == "high" {
            existing.impact = Some(next_impact);
        }
    }
    if let Some(next_link) = link.filter(|s| !s.is_empty()) {
        existing.link = Some(next_link);
    }
    existing.updated_at_unix_ms = Some(now);
}

fn count_pending(store: &AgentSuggestionsStore) -> usize {
    store
        .suggestions
        .iter()
        .filter(|s| s.status == "pending")
        .count()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsedSuggestionPayload {
    title: Option<String>,
    summary: Option<String>,
    why: Option<String>,
    #[serde(alias = "technical_details")]
    technical_details: Option<String>,
    ask: Option<String>,
    impact: Option<String>,
    link: Option<String>,
}

struct ParsedSuggestionEntry {
    title: String,
    summary: Option<String>,
    why: String,
    technical_details: Option<String>,
    ask: String,
    impact: Option<String>,
    link: Option<String>,
}

fn strip_optional_code_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest
            .find('\n')
            .map(|idx| &rest[idx + 1..])
            .unwrap_or(rest);
        if let Some(body) = after_lang.strip_suffix("```") {
            return body.trim();
        }
    }
    trimmed
}

fn parse_suggestion_blocks(output: &str) -> Vec<ParsedSuggestionEntry> {
    let mut results = Vec::new();
    let marker = ":::suggestion";
    let mut cursor = 0usize;

    while let Some(rel_start) = output[cursor..].find(marker) {
        let content_start = cursor + rel_start + marker.len();
        let Some(rel_end) = output[content_start..].find(":::") else {
            break;
        };
        let block_raw = &output[content_start..content_start + rel_end];
        cursor = content_start + rel_end + 3;

        let cleaned = strip_optional_code_fence(block_raw);
        let Ok(parsed) = serde_json::from_str::<ParsedSuggestionPayload>(cleaned) else {
            continue;
        };
        let Ok(impact) = parse_impact_level(parsed.impact.as_deref()) else {
            continue;
        };
        let title = clamp_trimmed(parsed.title.as_deref().unwrap_or(""), MAX_TITLE_CHARS);
        if title.is_empty() {
            continue;
        }
        let summary = parsed
            .summary
            .as_deref()
            .map(|s| clamp_trimmed(s, MAX_SUMMARY_CHARS))
            .filter(|s| !s.is_empty());
        let technical_details = parsed
            .technical_details
            .as_deref()
            .map(|s| clamp_trimmed(s, MAX_WHY_CHARS))
            .filter(|s| !s.is_empty());
        let raw_why = clamp_trimmed(parsed.why.as_deref().unwrap_or(""), MAX_WHY_CHARS);
        let why = if !raw_why.is_empty() {
            raw_why
        } else if let Some(ref tech) = technical_details {
            tech.clone()
        } else if let Some(ref sum) = summary {
            sum.clone()
        } else {
            String::new()
        };
        let raw_ask = clamp_trimmed(parsed.ask.as_deref().unwrap_or(""), MAX_ASK_CHARS);
        let ask = if raw_ask.is_empty() {
            title.clone()
        } else {
            raw_ask
        };
        let link = parsed
            .link
            .as_deref()
            .map(|l| clamp_trimmed(l, MAX_LINK_CHARS))
            .filter(|l| !l.is_empty());
        if is_granular_nitpick_noise(&title, summary.as_deref(), &why, impact.as_deref())
            || is_ungrounded_missing_impact_suggestion(
                &title,
                &why,
                technical_details.as_deref(),
                impact.as_deref(),
            )
        {
            continue;
        }
        results.push(ParsedSuggestionEntry {
            title,
            summary,
            why,
            technical_details,
            ask,
            impact,
            link,
        });
    }

    results
}

pub fn render_pending_suggestions_hygiene_section_at(
    root: &Path,
    agent_id: &str,
    max_entries: usize,
) -> String {
    if max_entries == 0 {
        return String::new();
    }
    let store = load_suggestions_store_at(root, agent_id);
    let pending: Vec<&AgentSuggestion> = store
        .suggestions
        .iter()
        .filter(|s| s.status == "pending")
        .collect();
    if pending.is_empty() {
        return String::new();
    }
    let mut out = String::from("## Active Pending Suggestions\n\n");
    out.push_str(
        "Review these currently pending proposals before adding new ones. Keep this list clean with `kite_agent_suggest`: use `update` to refresh stale evidence/prompts, `resolve` once completed, or `delete` to remove obsolete or duplicate entries without polluting user `dismissed_titles` (`dismiss` is strictly for user rejections):\n\n",
    );
    for item in pending.iter().take(max_entries) {
        let clean_title = item.title.split_whitespace().collect::<Vec<_>>().join(" ");
        let clipped_title: String = clean_title.chars().take(120).collect();
        if let Some(link) = item.link.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
            let clipped_link: String = link.chars().take(100).collect();
            out.push_str(&format!(
                "- [{}] {} ({})\n",
                item.id, clipped_title, clipped_link
            ));
        } else {
            out.push_str(&format!("- [{}] {}\n", item.id, clipped_title));
        }
    }
    if pending.len() > max_entries {
        out.push_str(&format!(
            "- ...and {} more pending suggestions (`kite_agent_suggest` `action=\"list\"`).\n",
            pending.len() - max_entries
        ));
    }
    out.push('\n');
    out
}

pub fn build_look_around_instruction_suffix_with_workspace_at(
    root: &Path,
    agent_id: &str,
    workspace_dir: Option<&Path>,
) -> String {
    let store = load_suggestions_store_at(root, agent_id);
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language_at(root);
    let pending_count = count_pending(&store);
    let dismissed_count = store.dismissed_titles.len();
    let lines = vec![
        "[Act-First Look-Around & Worktree Inspection]".to_string(),
        "Inspect the repository, recent changes, tests, or open work. Prefer worktree-staged execution (isolated git worktree) for concrete, reversible in-scope improvements within budget instead of emitting passive suggestion cards.".to_string(),
        "SILENCE BY DEFAULT: Returning HEARTBEAT_OK with ZERO suggestions is the expected outcome of most runs. Only propose an item when a concrete, high-impact improvement aligned with your role clearly crosses the action bar—never emit granular nitpicks, style tweaks, micro-refactors, or insignificant churn.".to_string(),
        format!(
            "Budget & hygiene: emit at most {MAX_SUGGESTIONS_PER_EXTRACTION} high-signal proposals per run and respect the {MAX_PENDING_SUGGESTIONS_PER_AGENT}-item active inbox cap ({pending_count} pending, {dismissed_count} dismissed server-side; low-impact items, semantically equivalent dismissed variants, and proposals beyond the cap are rejected automatically). Call `kite_agent_suggest(action=\"list\")` first and use `update`/`resolve`/`delete` (never `dismiss`) to keep proposals accurate."
        ),
        "For workspace ODD tasks or past architecture decisions, query `kite_memory(action=\"search_project\", query=\"...\")` on demand instead of assuming unverified context.".to_string(),
        "Presentation rule (2 layers): keep `title` and `summary` concise and outcome-focused (1-2 clear sentences naming the affected module/area when helpful—never vague path-stripped prose). Place concrete file paths, symbol names, observed command/test evidence, and constraints in `technicalDetails` and `ask`.".to_string(),
        "For each macro or advisory improvement that truly clears the bar, emit a `:::suggestion` block or call `kite_agent_suggest(action=\"create\")`:".to_string(),
        ":::suggestion".to_string(),
        "{\"title\": \"Short outcome-focused title\", \"summary\": \"Clear outcome-focused summary naming the affected area\", \"technicalDetails\": \"Concrete file paths, symbol names, observed evidence, and constraints\", \"ask\": \"Detailed technical specification / prompt to execute if accepted\", \"impact\": \"high | medium\", \"link\": \"optional/path/or/url\"}".to_string(),
        ":::".to_string(),
        format!("Write all user-facing fields (`title`, `summary`, `why`, `ask`) in {builder_lang} (keep file paths, symbol names, and technical identifiers exact in `technicalDetails`, `ask`, and `summary` when clarifying scope)."),
        "If nothing high-impact and genuinely worth the builder's attention is found, respond solely with HEARTBEAT_OK.".to_string(),
    ];
    if let Some(dir) = workspace_dir {
        if dir.join("odd").join("tasks").is_dir() {
            crate::agent_mind::memory::maybe_sync_odd_corpus_for_roots(&[dir.to_path_buf()]);
        }
    }
    lines.join("\n")
}

pub fn build_look_around_instruction_suffix_with_workspace(
    agent_id: &str,
    workspace_dir: Option<&Path>,
) -> String {
    let root = crate::agent_mind::agents_root();
    build_look_around_instruction_suffix_with_workspace_at(&root, agent_id, workspace_dir)
}

pub fn build_look_around_instruction_suffix_at(root: &Path, agent_id: &str) -> String {
    build_look_around_instruction_suffix_with_workspace_at(root, agent_id, None)
}

pub fn build_look_around_instruction_suffix(agent_id: &str) -> String {
    build_look_around_instruction_suffix_with_workspace(agent_id, None)
}

fn get_field<'a>(req: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    req.get(camel).or_else(|| req.get(snake))
}

fn extract_agent_id(req: &Value) -> Result<String, String> {
    let raw = get_field(req, "agentId", "agent_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    validate_agent_id(raw)
}

fn extract_suggestion_id(req: &Value) -> Result<String, String> {
    req.get("suggestionId")
        .or_else(|| req.get("suggestion_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .ok_or_else(|| "suggestionId is required.".to_string())
}

pub(crate) fn emit_agent_suggestions_changed(agent_id: &str, pending_count: usize) {
    let payload = json!({
        "agentId": agent_id,
        "pendingCount": pending_count,
    });
    if !crate::host_events::emit_gui_event("kite:agent-suggestions-changed", &payload) {
        crate::remote::publish_remote_event("agent.suggestions_updated", payload);
    }
}

pub fn extract_suggestions_from_output_at(
    root: &Path,
    agent_id: &str,
    routine_id: Option<&str>,
    workspace_id: Option<&str>,
    output: &str,
) -> usize {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return 0;
    };
    let mut parsed = parse_suggestion_blocks(output);
    if parsed.is_empty() {
        return 0;
    }
    parsed.sort_by_key(|entry| impact_sort_rank(entry.impact.as_deref()));

    let (added, mutated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &safe_id);
        let mut added = 0usize;
        let now = now_ms();
        let mut updated_existing = prune_stale_and_excess_pending(&mut store, now);

        for entry in parsed {
            if is_granular_nitpick_noise(
                &entry.title,
                entry.summary.as_deref(),
                &entry.why,
                entry.impact.as_deref(),
            ) || is_ungrounded_missing_impact_suggestion(
                &entry.title,
                &entry.why,
                entry.technical_details.as_deref(),
                entry.impact.as_deref(),
            ) {
                continue;
            }
            if is_dismissed_title_match_across_agents(root, &safe_id, &store, &entry.title) {
                continue;
            }
            if let Some(existing_idx) = find_matching_pending_index(&store, &entry.title) {
                merge_into_pending_suggestion(
                    &mut store.suggestions[existing_idx],
                    entry.summary,
                    entry.why,
                    entry.technical_details,
                    entry.ask,
                    entry.impact,
                    entry.link,
                    now,
                );
                updated_existing = true;
                continue;
            }
            if has_matching_pending_in_sibling_agents(root, &safe_id, &entry.title, now).is_some() {
                continue;
            }
            if added >= MAX_SUGGESTIONS_PER_EXTRACTION
                || count_pending(&store) >= MAX_PENDING_SUGGESTIONS_PER_AGENT
            {
                continue;
            }
            store.suggestions.insert(
                0,
                AgentSuggestion {
                    id: Uuid::new_v4().to_string(),
                    agent_id: safe_id.clone(),
                    title: entry.title,
                    summary: entry.summary,
                    why: entry.why,
                    technical_details: entry.technical_details,
                    ask: entry.ask,
                    impact: entry.impact,
                    link: entry.link,
                    workspace_id: workspace_id
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    source_routine_id: routine_id
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string),
                    status: "pending".to_string(),
                    created_at_unix_ms: now,
                    updated_at_unix_ms: None,
                    decided_at_unix_ms: None,
                },
            );
            added += 1;
        }

        let mutated = added > 0 || updated_existing;
        if mutated {
            if store.suggestions.len() > MAX_SUGGESTIONS_PER_AGENT {
                store.suggestions.truncate(MAX_SUGGESTIONS_PER_AGENT);
            }
            if save_suggestions_store_at(root, &safe_id, &store).is_err() {
                return 0;
            }
        }

        (added, mutated, count_pending(&store))
    };

    if mutated {
        emit_agent_suggestions_changed(&safe_id, pending_count);
    }

    added
}

fn resolve_agent_display_name(agent_id: &str) -> String {
    let profile = crate::agents::agent_profile_json(agent_id);
    profile
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(agent_id)
        .to_string()
}

fn notify_suggestions_created(
    agent_id: &str,
    added: usize,
    pending_count: usize,
    latest_title: Option<&str>,
) {
    if added == 0 {
        return;
    }
    let agent_name = resolve_agent_display_name(agent_id);
    crate::remote::publish_remote_event(
        "agent.suggestion_created",
        json!({
            "agentId": agent_id,
            "agentName": agent_name,
            "added": added,
            "pendingCount": pending_count,
            "latestTitle": latest_title,
        }),
    );
    let title = if added == 1 {
        format!("{agent_name}: New proposal")
    } else {
        format!("{agent_name}: {added} new proposals")
    };
    let body = match latest_title {
        Some(t) if added == 1 => t.to_string(),
        Some(t) => format!("{t} (+{} more; {pending_count} pending)", added - 1),
        None => format!("{pending_count} pending proposals in Look-Around."),
    };
    let _ = crate::notifications::upsert_agent_proactive_notification(
        agent_id,
        agent_id,
        &agent_name,
        "agentSuggestion",
        &title,
        &body,
        false,
    );
}

pub fn extract_suggestions_from_output(
    agent_id: &str,
    routine_id: Option<&str>,
    workspace_id: Option<&str>,
    output: &str,
) -> usize {
    let root = crate::agent_mind::agents_root();
    let added = extract_suggestions_from_output_at(&root, agent_id, routine_id, workspace_id, output);
    if added > 0 {
        if let Ok(safe_id) = validate_agent_id(agent_id) {
            let (pending_count, latest_title) = {
                let _guard = suggestions_lock().lock().unwrap();
                let store = load_suggestions_store_at(&root, &safe_id);
                let latest = store
                    .suggestions
                    .iter()
                    .find(|s| s.status == "pending")
                    .map(|s| s.title.clone());
                (count_pending(&store), latest)
            };
            notify_suggestions_created(&safe_id, added, pending_count, latest_title.as_deref());
        }
    }
    added
}

pub fn pending_suggestions_count_at(root: &Path, agent_id: &str) -> usize {
    let store = load_suggestions_store_at(root, agent_id);
    count_pending(&store)
}

pub fn pending_suggestions_count(agent_id: &str) -> usize {
    let root = crate::agent_mind::agents_root();
    pending_suggestions_count_at(&root, agent_id)
}

pub fn list_agent_suggestions_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let status_filter = req
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");

    let _guard = suggestions_lock().lock().unwrap();
    let mut store = load_suggestions_store_at(root, &agent_id);
    if prune_stale_and_excess_pending(&mut store, now_ms()) {
        let _ = save_suggestions_store_at(root, &agent_id, &store);
    }
    let pending_count = count_pending(&store);
    let suggestions: Vec<AgentSuggestion> = match status_filter {
        Some(filter) => store
            .suggestions
            .into_iter()
            .filter(|s| s.status == filter)
            .collect(),
        None => store.suggestions,
    };

    Ok(json!({
        "agentId": agent_id,
        "suggestions": suggestions,
        "dismissedTitles": store.dismissed_titles,
        "pendingCount": pending_count,
    }))
}

pub fn create_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let title = clamp_trimmed(
        req.get("title").and_then(Value::as_str).unwrap_or(""),
        MAX_TITLE_CHARS,
    );
    if title.is_empty() {
        return Err("Suggestion title is required.".to_string());
    }
    let impact = match parse_impact_level(req.get("impact").and_then(Value::as_str)) {
        Ok(level) => level,
        Err(reason) => {
            let pending_count = pending_suggestions_count_at(root, &agent_id);
            return Ok(json!({
                "created": false,
                "suppressed": true,
                "reason": reason,
                "suggestion": Value::Null,
                "pendingCount": pending_count,
            }));
        }
    };
    let summary = req
        .get("summary")
        .and_then(Value::as_str)
        .map(|s| clamp_trimmed(s, MAX_SUMMARY_CHARS))
        .filter(|s| !s.is_empty());
    let technical_details = get_field(req, "technicalDetails", "technical_details")
        .and_then(Value::as_str)
        .map(|s| clamp_trimmed(s, MAX_WHY_CHARS))
        .filter(|s| !s.is_empty());
    let raw_why = clamp_trimmed(
        req.get("why").and_then(Value::as_str).unwrap_or(""),
        MAX_WHY_CHARS,
    );
    let why = if !raw_why.is_empty() {
        raw_why
    } else if let Some(ref tech) = technical_details {
        tech.clone()
    } else if let Some(ref sum) = summary {
        sum.clone()
    } else {
        String::new()
    };
    if is_granular_nitpick_noise(&title, summary.as_deref(), &why, impact.as_deref())
        || is_ungrounded_missing_impact_suggestion(
            &title,
            &why,
            technical_details.as_deref(),
            impact.as_deref(),
        )
    {
        let pending_count = pending_suggestions_count_at(root, &agent_id);
        return Ok(json!({
            "created": false,
            "suppressed": true,
            "reason": LOW_SIGNAL_REJECT_REASON,
            "suggestion": Value::Null,
            "pendingCount": pending_count,
        }));
    }
    let raw_ask = clamp_trimmed(
        req.get("ask").and_then(Value::as_str).unwrap_or(""),
        MAX_ASK_CHARS,
    );
    let ask = if raw_ask.is_empty() {
        title.clone()
    } else {
        raw_ask
    };
    let link = req
        .get("link")
        .and_then(Value::as_str)
        .map(|l| clamp_trimmed(l, MAX_LINK_CHARS))
        .filter(|l| !l.is_empty());
    let workspace_id = get_field(req, "workspaceId", "workspace_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let source_routine_id = get_field(req, "sourceRoutineId", "source_routine_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    enum CreateOutcome {
        Suppressed {
            reason: String,
            pending_count: usize,
        },
        SuppressedSiblingDuplicate {
            reason: String,
            pending_count: usize,
        },
        Deduplicated {
            suggestion: AgentSuggestion,
            pending_count: usize,
        },
        Created {
            suggestion: AgentSuggestion,
            pending_count: usize,
        },
    }

    let outcome = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let pruned = prune_stale_and_excess_pending(&mut store, now);

        if is_dismissed_title_match_across_agents(root, &agent_id, &store, &title) {
            if pruned {
                let _ = save_suggestions_store_at(root, &agent_id, &store);
            }
            CreateOutcome::Suppressed {
                reason: "Previously dismissed by user (same or equivalent topic); do not re-propose."
                    .to_string(),
                pending_count: count_pending(&store),
            }
        } else if let Some(existing_idx) = find_matching_pending_index(&store, &title) {
            merge_into_pending_suggestion(
                &mut store.suggestions[existing_idx],
                summary,
                why,
                technical_details,
                ask,
                impact,
                link,
                now,
            );
            let merged = store.suggestions[existing_idx].clone();
            save_suggestions_store_at(root, &agent_id, &store)?;
            CreateOutcome::Deduplicated {
                suggestion: merged,
                pending_count: count_pending(&store),
            }
        } else if has_matching_pending_in_sibling_agents(root, &agent_id, &title, now).is_some() {
            if pruned {
                let _ = save_suggestions_store_at(root, &agent_id, &store);
            }
            CreateOutcome::SuppressedSiblingDuplicate {
                reason: "Equivalent proposal is already pending on another agent.".to_string(),
                pending_count: count_pending(&store),
            }
        } else if count_pending(&store) >= MAX_PENDING_SUGGESTIONS_PER_AGENT {
            if pruned {
                let _ = save_suggestions_store_at(root, &agent_id, &store);
            }
            CreateOutcome::Suppressed {
                reason: format!(
                    "Pending suggestions inbox is at capacity ({MAX_PENDING_SUGGESTIONS_PER_AGENT}/{MAX_PENDING_SUGGESTIONS_PER_AGENT}). Use update, resolve, or delete on existing proposals before adding new ones."
                ),
                pending_count: count_pending(&store),
            }
        } else {
            let suggestion = AgentSuggestion {
                id: Uuid::new_v4().to_string(),
                agent_id: agent_id.clone(),
                title,
                summary,
                why,
                technical_details,
                ask,
                impact,
                link,
                workspace_id,
                source_routine_id,
                status: "pending".to_string(),
                created_at_unix_ms: now,
                updated_at_unix_ms: None,
                decided_at_unix_ms: None,
            };
            store.suggestions.insert(0, suggestion.clone());
            if store.suggestions.len() > MAX_SUGGESTIONS_PER_AGENT {
                store.suggestions.truncate(MAX_SUGGESTIONS_PER_AGENT);
            }
            save_suggestions_store_at(root, &agent_id, &store)?;
            CreateOutcome::Created {
                suggestion,
                pending_count: count_pending(&store),
            }
        }
    };

    match outcome {
        CreateOutcome::Suppressed {
            reason,
            pending_count,
        } => Ok(json!({
            "created": false,
            "suppressed": true,
            "reason": reason,
            "suggestion": Value::Null,
            "pendingCount": pending_count,
        })),
        CreateOutcome::SuppressedSiblingDuplicate {
            reason,
            pending_count,
        } => Ok(json!({
            "created": false,
            "suppressed": true,
            "deduplicated": true,
            "reason": reason,
            "suggestion": Value::Null,
            "pendingCount": pending_count,
        })),
        CreateOutcome::Deduplicated {
            suggestion,
            pending_count,
        } => {
            emit_agent_suggestions_changed(&agent_id, pending_count);
            Ok(json!({
                "created": false,
                "suppressed": true,
                "updated": true,
                "deduplicated": true,
                "reason": "Merged into existing pending proposal on the same topic.",
                "suggestion": suggestion,
                "pendingCount": pending_count,
            }))
        }
        CreateOutcome::Created {
            suggestion,
            pending_count,
        } => {
            emit_agent_suggestions_changed(&agent_id, pending_count);
            Ok(json!({
                "created": true,
                "suppressed": false,
                "suggestion": suggestion,
                "pendingCount": pending_count,
            }))
        }
    }
}

pub fn update_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };

        if let Some(title_val) = req.get("title") {
            let next_title = clamp_trimmed(
                title_val.as_str().unwrap_or(""),
                MAX_TITLE_CHARS,
            );
            if next_title.is_empty() {
                return Err("Suggestion title cannot be empty.".to_string());
            }
            item.title = next_title;
        }
        if let Some(summary_val) = req.get("summary") {
            if summary_val.is_null() {
                item.summary = None;
            } else if let Some(raw_summary) = summary_val.as_str() {
                let next_summary = clamp_trimmed(raw_summary, MAX_SUMMARY_CHARS);
                item.summary = if next_summary.is_empty() {
                    None
                } else {
                    Some(next_summary)
                };
            }
        }
        if let Some(why_val) = req.get("why") {
            item.why = clamp_trimmed(why_val.as_str().unwrap_or(""), MAX_WHY_CHARS);
        }
        if let Some(tech_val) = get_field(req, "technicalDetails", "technical_details") {
            if tech_val.is_null() {
                item.technical_details = None;
            } else if let Some(raw_tech) = tech_val.as_str() {
                let next_tech = clamp_trimmed(raw_tech, MAX_WHY_CHARS);
                item.technical_details = if next_tech.is_empty() {
                    None
                } else {
                    Some(next_tech)
                };
            }
        }
        if let Some(impact_val) = req.get("impact") {
            if impact_val.is_null() {
                item.impact = None;
            } else if let Some(raw_impact) = impact_val.as_str() {
                item.impact = parse_impact_level(Some(raw_impact)).map_err(str::to_string)?;
            }
        }
        if let Some(ask_val) = req.get("ask") {
            let next_ask = clamp_trimmed(ask_val.as_str().unwrap_or(""), MAX_ASK_CHARS);
            item.ask = if next_ask.is_empty() {
                item.title.clone()
            } else {
                next_ask
            };
        }
        if let Some(link_val) = req.get("link") {
            if link_val.is_null() {
                item.link = None;
            } else if let Some(raw_link) = link_val.as_str() {
                let next_link = clamp_trimmed(raw_link, MAX_LINK_CHARS);
                item.link = if next_link.is_empty() {
                    None
                } else {
                    Some(next_link)
                };
            }
        }
        item.updated_at_unix_ms = Some(now);
        let updated = item.clone();
        save_suggestions_store_at(root, &agent_id, &store)?;
        (updated, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "updated": true,
        "suggestion": updated,
        "pendingCount": pending_count,
    }))
}

pub fn resolve_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        item.status = "resolved".to_string();
        item.decided_at_unix_ms = Some(now);
        item.updated_at_unix_ms = Some(now);
        let updated = item.clone();
        save_suggestions_store_at(root, &agent_id, &store)?;
        (updated, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "resolved": true,
        "suggestion": updated,
        "pendingCount": pending_count,
    }))
}

pub fn delete_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let pending_count = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let Some(idx) = store.suggestions.iter().position(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        store.suggestions.remove(idx);
        save_suggestions_store_at(root, &agent_id, &store)?;
        count_pending(&store)
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "deleted": true,
        "suggestionId": suggestion_id,
        "pendingCount": pending_count,
    }))
}

pub fn accept_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        item.status = "accepted".to_string();
        item.decided_at_unix_ms = Some(now);
        let updated = item.clone();
        save_suggestions_store_at(root, &agent_id, &store)?;
        (updated, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "accepted": true,
        "suggestion": updated,
        "pendingCount": pending_count,
    }))
}

pub fn dismiss_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, dismissed_titles, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        item.status = "dismissed".to_string();
        item.decided_at_unix_ms = Some(now);
        let title = item.title.clone();
        let updated = item.clone();

        let norm = normalize_suggestion_title(&title);
        if !norm.is_empty()
            && !store
                .dismissed_titles
                .iter()
                .any(|existing| normalize_suggestion_title(existing) == norm)
        {
            store.dismissed_titles.push(title);
        }
        save_suggestions_store_at(root, &agent_id, &store)?;
        let pending_count = count_pending(&store);
        (updated, store.dismissed_titles, pending_count)
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "dismissed": true,
        "suggestion": updated,
        "dismissedTitles": dismissed_titles,
        "pendingCount": pending_count,
    }))
}

fn dismiss_all_pending_for_agent_locked(
    root: &Path,
    agent_id: &str,
    now: i64,
) -> Result<usize, String> {
    let mut store = load_suggestions_store_at(root, agent_id);
    let mut dismissed_count = 0usize;
    let mut new_titles: Vec<String> = Vec::new();
    for item in &mut store.suggestions {
        if item.status == "pending" {
            item.status = "dismissed".to_string();
            item.decided_at_unix_ms = Some(now);
            new_titles.push(item.title.clone());
            dismissed_count += 1;
        }
    }
    if dismissed_count == 0 {
        return Ok(0);
    }
    for title in new_titles {
        let norm = normalize_suggestion_title(&title);
        if !norm.is_empty()
            && !store
                .dismissed_titles
                .iter()
                .any(|existing| normalize_suggestion_title(existing) == norm)
        {
            store.dismissed_titles.push(title);
        }
    }
    save_suggestions_store_at(root, agent_id, &store)?;
    Ok(dismissed_count)
}

pub fn dismiss_all_agent_suggestions_at(root: &Path, req: &Value) -> Result<Value, String> {
    let maybe_agent_id = get_field(req, "agentId", "agent_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let now = now_ms();
    if let Some(raw_id) = maybe_agent_id {
        let agent_id = validate_agent_id(raw_id)?;
        let dismissed_count = {
            let _guard = suggestions_lock().lock().unwrap();
            dismiss_all_pending_for_agent_locked(root, &agent_id, now)?
        };
        if dismissed_count > 0 {
            emit_agent_suggestions_changed(&agent_id, 0);
        }
        return Ok(json!({
            "dismissed": true,
            "agentId": agent_id,
            "dismissedCount": dismissed_count,
            "pendingCount": 0,
        }));
    }

    let mut total_dismissed = 0usize;
    let mut updated_agents: Vec<String> = Vec::new();
    {
        let _guard = suggestions_lock().lock().unwrap();
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                if !entry.path().is_dir() {
                    continue;
                }
                let Some(name) = entry.file_name().to_str().map(str::to_string) else {
                    continue;
                };
                let Ok(agent_id) = validate_agent_id(&name) else {
                    continue;
                };
                if !suggestions_file_at(root, &agent_id).exists() {
                    continue;
                }
                let count = dismiss_all_pending_for_agent_locked(root, &agent_id, now)?;
                if count > 0 {
                    total_dismissed += count;
                    updated_agents.push(agent_id);
                }
            }
        }
    }
    for agent_id in &updated_agents {
        emit_agent_suggestions_changed(agent_id, 0);
    }

    Ok(json!({
        "dismissed": true,
        "dismissedCount": total_dismissed,
        "agentsUpdated": updated_agents,
        "pendingCount": 0,
    }))
}

pub fn dismiss_all_agent_suggestions(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let res = dismiss_all_agent_suggestions_at(&root, &req)?;
    if res.get("dismissedCount").and_then(Value::as_u64).unwrap_or(0) > 0 {
        crate::remote::schedule_context_mirror_sync_debounced();
    }
    Ok(res)
}

pub fn clear_dismissed_suggestions_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;

    let (cleared_count, dismissed_titles, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let cleared_count = store.dismissed_titles.len();
        store.dismissed_titles.clear();
        save_suggestions_store_at(root, &agent_id, &store)?;
        let pending_count = count_pending(&store);
        (cleared_count, store.dismissed_titles, pending_count)
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "cleared": true,
        "clearedCount": cleared_count,
        "dismissedTitles": dismissed_titles,
        "pendingCount": pending_count,
    }))
}

pub(crate) fn record_dismissed_suggestion_title_at(
    root: &Path,
    agent_id: &str,
    title: &str,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let norm = normalize_suggestion_title(title);
    if norm.is_empty() {
        return Ok(());
    }
    let clean_title = clamp_trimmed(title, MAX_TITLE_CHARS);
    let pending_count = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &safe_id);
        if store
            .dismissed_titles
            .iter()
            .any(|existing| normalize_suggestion_title(existing) == norm)
        {
            return Ok(());
        }
        store.dismissed_titles.push(clean_title);
        save_suggestions_store_at(root, &safe_id, &store)?;
        count_pending(&store)
    };
    emit_agent_suggestions_changed(&safe_id, pending_count);
    Ok(())
}

pub(crate) fn list_agent_suggestions_sync(request: Option<Value>) -> Result<Value, String> { let req = body(&request).cloned().unwrap_or_else(|| json!({})); list_agent_suggestions_at(&crate::agent_mind::agents_root(), &req) }
#[tauri::command]
pub async fn list_agent_suggestions(request: Option<Value>) -> Result<Value, String> { tauri::async_runtime::spawn_blocking(move || list_agent_suggestions_sync(request)).await.map_err(|e| format!("task join error: {e}"))? }

#[tauri::command]
pub fn create_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let result = create_agent_suggestion_at(&root, &req)?;
    if result.get("created").and_then(Value::as_bool) == Some(true) {
        if let Some(agent_id) = result
            .get("suggestion")
            .and_then(|s| s.get("agentId"))
            .and_then(Value::as_str)
        {
            let pending_count = result
                .get("pendingCount")
                .and_then(Value::as_u64)
                .unwrap_or(1) as usize;
            let latest_title = result
                .get("suggestion")
                .and_then(|s| s.get("title"))
                .and_then(Value::as_str);
            notify_suggestions_created(agent_id, 1, pending_count, latest_title);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn update_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    update_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn resolve_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    resolve_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn delete_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    delete_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn accept_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    accept_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn dismiss_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let res = dismiss_agent_suggestion_at(&root, &req)?;
    crate::remote::schedule_context_mirror_sync_debounced();
    Ok(res)
}

#[tauri::command]
pub fn clear_dismissed_suggestions(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let res = clear_dismissed_suggestions_at(&root, &req)?;
    if res.get("clearedCount").and_then(Value::as_u64).unwrap_or(0) > 0 {
        crate::remote::schedule_context_mirror_sync_debounced();
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kite-suggestions-test-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn create_list_and_accept_suggestions_persist_correctly() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Add retry backoff tests",
                "why": "Observed missing coverage on error branch",
                "ask": "Write unit tests for retry_backoff_secs",
                "link": "src-tauri/src/routines.rs"
            }),
        )
        .expect("create suggestion should succeed");

        assert_eq!(created["created"], json!(true));
        assert_eq!(created["suppressed"], json!(false));
        assert_eq!(created["pendingCount"], json!(1));
        let suggestion_id = created["suggestion"]["id"].as_str().unwrap().to_string();

        // Duplicate pending title is suppressed
        let dup = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "  add   RETRY backoff tests ",
                "why": "Duplicate",
                "ask": "Duplicate"
            }),
        )
        .expect("duplicate check should succeed");
        assert_eq!(dup["created"], json!(false));
        assert_eq!(dup["suppressed"], json!(true));
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 1);

        let accepted = accept_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "suggestionId": suggestion_id
            }),
        )
        .expect("accept should succeed");
        assert_eq!(accepted["accepted"], json!(true));
        assert_eq!(accepted["suggestion"]["status"], json!("accepted"));
        assert_eq!(accepted["pendingCount"], json!(0));

        let listed = list_agent_suggestions_at(
            &root,
            &json!({ "agentId": agent_id, "status": "accepted" }),
        )
        .expect("list should succeed");
        assert_eq!(listed["suggestions"].as_array().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn dismiss_suppresses_future_extraction_and_clear_resets_memory() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let output = r#"
Here are findings:
:::suggestion
{"title": "Remove stale feature flag", "why": "Flag is always true in config", "ask": "Clean up flag references", "link": "src/flags.ts"}
:::
:::suggestion
```json
{"title": "Tighten IPC timeout", "why": "Slow commands hang", "ask": "Add 15s timeout"}
```
:::
:::suggestion
{"title": "", "why": "missing title should be ignored"}
:::
"#;

        let extracted = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            output,
        );
        assert_eq!(extracted, 2);
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 2);

        let listed = list_agent_suggestions_at(&root, &json!({ "agentId": agent_id })).unwrap();
        let first_id = listed["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["title"] == "Remove stale feature flag")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let dismissed = dismiss_agent_suggestion_at(
            &root,
            &json!({ "agentId": agent_id, "suggestionId": first_id }),
        )
        .unwrap();
        assert_eq!(dismissed["dismissed"], json!(true));
        assert_eq!(dismissed["pendingCount"], json!(1));
        assert_eq!(
            dismissed["dismissedTitles"],
            json!(["Remove stale feature flag"])
        );

        let suffix = build_look_around_instruction_suffix_at(&root, &agent_id);
        assert!(suffix.contains("[Act-First Look-Around & Worktree Inspection]"));
        assert!(suffix.contains("Prefer worktree-staged execution"));
        assert!(suffix.contains("Concrete file paths, symbol names"));
        assert!(!suffix.contains("with NO raw file paths"));
        assert!(suffix.contains("1 pending, 1 dismissed server-side"));
        assert!(!suffix.contains("Remove stale feature flag"));
        let dup_res = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Remove stale feature flag",
                "why": "Again"
            }),
        )
        .unwrap();
        assert_eq!(dup_res["created"], json!(false));
        assert!(dup_res["reason"]
            .as_str()
            .unwrap_or("")
            .contains("dismissed"));

        // Re-extracting same dismissed title (even with different casing/spacing) must be suppressed
        let re_extracted = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            ":::suggestion\n{\"title\": \"remove  STALE feature flag\", \"why\": \"again\"}\n:::",
        );
        assert_eq!(re_extracted, 0);

        // Clearing dismissed memory allows it to be created again
        let cleared = clear_dismissed_suggestions_at(&root, &json!({ "agentId": agent_id })).unwrap();
        assert_eq!(cleared["cleared"], json!(true));
        assert_eq!(cleared["clearedCount"], json!(1));
        assert_eq!(cleared["dismissedTitles"], json!([]));

        let after_clear = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            ":::suggestion\n{\"title\": \"Remove stale feature flag\", \"why\": \"now allowed\"}\n:::",
        );
        assert_eq!(after_clear, 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn accepts_snake_case_keys_across_suggestion_operations() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agent_id": agent_id,
                "title": "Audit snake_case normalization",
                "why": "MCP callers pass snake_case fields.",
                "ask": "Verify MCP payload parity",
                "workspace_id": "ws-snake",
                "source_routine_id": "rtn-snake"
            }),
        )
        .expect("snake_case create should succeed");
        assert_eq!(created["created"], json!(true));
        assert_eq!(created["suggestion"]["workspaceId"], json!("ws-snake"));
        assert_eq!(created["suggestion"]["sourceRoutineId"], json!("rtn-snake"));
        let suggestion_id = created["suggestion"]["id"].as_str().unwrap().to_string();

        let listed = list_agent_suggestions_at(
            &root,
            &json!({ "agent_id": agent_id, "status": "pending" }),
        )
        .expect("snake_case list should succeed");
        assert_eq!(listed["pendingCount"], json!(1));

        let dismissed = dismiss_agent_suggestion_at(
            &root,
            &json!({ "agent_id": agent_id, "suggestion_id": suggestion_id }),
        )
        .expect("snake_case dismiss should succeed");
        assert_eq!(dismissed["dismissed"], json!(true));
        assert_eq!(dismissed["pendingCount"], json!(0));

        let cleared = clear_dismissed_suggestions_at(&root, &json!({ "agent_id": agent_id }))
            .expect("snake_case clear should succeed");
        assert_eq!(cleared["cleared"], json!(true));
        assert_eq!(cleared["clearedCount"], json!(1));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn look_around_suffix_with_workspace_injects_open_odds_and_taste_signals() {
        let root = temp_root();
        let ws = temp_root();
        let odd_dir = ws.join("odd").join("tasks");
        fs::create_dir_all(&odd_dir).unwrap();
        fs::write(
            odd_dir.join("proactive-sample.md"),
            "# Proactive Sample\n\n- [ ] Wire sidebar badge\n\n> \"No me convence usar modales pesados.\"\n> \"Prefiero tarjetas inline compactas siguiendo mi línea.\"\n",
        )
        .unwrap();

        let agent_id = Uuid::new_v4().to_string();
        record_dismissed_suggestion_title_at(&root, &agent_id, "Old Dismissed Idea").unwrap();

        let suffix = build_look_around_instruction_suffix_with_workspace_at(
            &root,
            &agent_id,
            Some(&ws),
        );
        assert!(!suffix.contains("Wire sidebar badge"));
        assert!(!suffix.contains("No me convence usar modales pesados"));
        assert!(!suffix.contains("Prefiero tarjetas inline compactas"));
        assert!(!suffix.contains("Old Dismissed Idea"));
        assert!(suffix.contains("0 pending, 1 dismissed server-side"));
        assert!(suffix.contains("kite_memory(action=\"search_project\""));
        assert!(suffix.contains("Write all user-facing fields (`title`, `summary`, `why`, `ask`) in Spanish"));
        assert!(suffix.contains("SILENCE BY DEFAULT"));

        fs::write(root.join("user.txt"), "Language: English\n").unwrap();
        let suffix_en = build_look_around_instruction_suffix_with_workspace_at(
            &root,
            &agent_id,
            Some(&ws),
        );
        assert!(suffix_en.contains("Write all user-facing fields (`title`, `summary`, `why`, `ask`) in English"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn update_resolve_and_delete_preserve_dismissed_titles() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor retry helper",
                "why": "Initial rationale",
                "ask": "Initial ask",
                "link": "src-tauri/src/retry.rs"
            }),
        )
        .expect("create should succeed");
        assert_eq!(created["suggestion"]["updatedAtUnixMs"], json!(null));
        let sid = created["suggestion"]["id"].as_str().unwrap().to_string();

        // Update fields and clear link with empty string
        let updated = update_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "suggestionId": sid,
                "title": "Refactor shared retry helper",
                "why": "Updated rationale",
                "link": ""
            }),
        )
        .expect("update should succeed");
        assert_eq!(updated["updated"], json!(true));
        assert_eq!(updated["suggestion"]["title"], json!("Refactor shared retry helper"));
        assert_eq!(updated["suggestion"]["why"], json!("Updated rationale"));
        assert_eq!(updated["suggestion"]["ask"], json!("Initial ask"));
        assert_eq!(updated["suggestion"]["link"], json!(null));
        assert!(updated["suggestion"]["updatedAtUnixMs"].as_i64().is_some());

        // Resolve marks status=resolved, sets timestamps, and does NOT pollute dismissed_titles
        let resolved = resolve_agent_suggestion_at(
            &root,
            &json!({
                "agent_id": agent_id,
                "suggestion_id": sid
            }),
        )
        .expect("resolve should succeed");
        assert_eq!(resolved["resolved"], json!(true));
        assert_eq!(resolved["suggestion"]["status"], json!("resolved"));
        assert!(resolved["suggestion"]["decidedAtUnixMs"].as_i64().is_some());
        assert!(resolved["suggestion"]["updatedAtUnixMs"].as_i64().is_some());
        assert_eq!(resolved["pendingCount"], json!(0));

        // Recreating with the same title succeeds because resolve did NOT add to dismissed_titles
        let recreated = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor shared retry helper",
                "why": "Follow-up",
                "ask": "Follow-up ask"
            }),
        )
        .expect("recreate after resolve should succeed");
        assert_eq!(recreated["created"], json!(true));
        assert_eq!(recreated["suppressed"], json!(false));
        let sid2 = recreated["suggestion"]["id"].as_str().unwrap().to_string();

        // Delete removes suggestion cleanly without polluting dismissed_titles
        let deleted = delete_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "suggestionId": sid2
            }),
        )
        .expect("delete should succeed");
        assert_eq!(deleted["deleted"], json!(true));
        assert_eq!(deleted["suggestionId"], json!(sid2));
        assert_eq!(deleted["pendingCount"], json!(0));

        let listed = list_agent_suggestions_at(&root, &json!({ "agentId": agent_id })).unwrap();
        assert_eq!(listed["dismissedTitles"], json!([]));
        assert_eq!(listed["suggestions"].as_array().unwrap().len(), 1);

        // Recreating the deleted title still succeeds
        let recreated2 = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor shared retry helper",
                "why": "After delete",
                "ask": "After delete ask"
            }),
        )
        .expect("recreate after delete should succeed");
        assert_eq!(recreated2["created"], json!(true));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn pending_suggestions_hygiene_surfaces_active_ids_and_omits_empty() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        assert_eq!(
            render_pending_suggestions_hygiene_section_at(&root, &agent_id, 8),
            ""
        );

        let first = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Fix Needs-You card option button height",
                "why": "Clipped label",
                "ask": "Wrap pill text cleanly",
                "link": "src/components/views/agents/agent-items.css"
            }),
        )
        .unwrap();
        let second = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Already landed fix",
                "why": "Done earlier",
                "ask": "Verify"
            }),
        )
        .unwrap();
        let sid_keep = first["suggestion"]["id"].as_str().unwrap().to_string();
        let sid_done = second["suggestion"]["id"].as_str().unwrap().to_string();
        resolve_agent_suggestion_at(&root, &json!({ "agentId": agent_id, "suggestionId": sid_done }))
            .unwrap();

        let section = render_pending_suggestions_hygiene_section_at(&root, &agent_id, 8);
        assert!(section.contains("## Active Pending Suggestions"));
        assert!(section.contains("kite_agent_suggest"));
        assert!(section.contains(&format!("[{sid_keep}] Fix Needs-You card option button height")));
        assert!(section.contains("agent-items.css"));
        assert!(!section.contains(&sid_done));

        let suffix = build_look_around_instruction_suffix_at(&root, &agent_id);
        assert!(!suffix.contains(&sid_keep));
        assert!(suffix.contains("1 pending, 0 dismissed server-side"));
        assert!(suffix.contains("kite_agent_suggest(action=\"list\")"));
        assert!(suffix.contains("`update`/`resolve`/`delete`"));
        assert!(!suffix.contains(&sid_done));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn high_signal_filter_rejects_low_impact_dedups_semantically_and_enforces_caps() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        // 1. Low-impact / granular findings are rejected before storage
        let low = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Rename minor local variable",
                "summary": "Cosmetic cleanup in a helper",
                "why": "Style preference",
                "impact": "low"
            }),
        )
        .unwrap();
        assert_eq!(low["created"], json!(false));
        assert_eq!(low["suppressed"], json!(true));
        assert!(low["reason"].as_str().unwrap().contains("Low-impact"));
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 0);

        // 2. Semantic dedup merges rephrased pending suggestions in place (including numeric count changes)
        let initial = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Preparar commits y push para 14 archivos modificados",
                "summary": "Hay cambios acumulados listos para organizar en commits limpios y subir.",
                "technicalDetails": "14 files modified across src/ and src-tauri/.",
                "ask": "Slice dirty tree into Conventional Commits and ask push approval.",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(initial["created"], json!(true));
        assert_eq!(initial["suggestion"]["impact"], json!("high"));
        assert_eq!(
            initial["suggestion"]["summary"],
            json!("Hay cambios acumulados listos para organizar en commits limpios y subir.")
        );
        assert_eq!(
            initial["suggestion"]["technicalDetails"],
            json!("14 files modified across src/ and src-tauri/.")
        );
        let first_id = initial["suggestion"]["id"].as_str().unwrap().to_string();

        let rephrased = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Preparar commits y push para 22 archivos modificados",
                "summary": "Se acumularon más cambios listos para cerrar en commits y subir.",
                "technicalDetails": "22 files modified across src/ and src-tauri/.",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(rephrased["created"], json!(false));
        assert_eq!(rephrased["suppressed"], json!(true));
        assert_eq!(rephrased["updated"], json!(true));
        assert_eq!(rephrased["deduplicated"], json!(true));
        assert_eq!(rephrased["suggestion"]["id"], json!(first_id));
        assert_eq!(
            rephrased["suggestion"]["technicalDetails"],
            json!("22 files modified across src/ and src-tauri/.")
        );
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 1);

        // 3. Dismissed topic suppresses semantically equivalent rephrasing
        dismiss_agent_suggestion_at(
            &root,
            &json!({ "agentId": agent_id, "suggestionId": first_id }),
        )
        .unwrap();
        let after_dismiss = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Hacer commits y push de 30 archivos modificados",
                "summary": "Rephrased dismissed topic",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(after_dismiss["created"], json!(false));
        assert_eq!(after_dismiss["suppressed"], json!(true));
        assert!(after_dismiss["reason"].as_str().unwrap().contains("dismissed"));
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 0);

        // 4. Per-extraction cap keeps at most 2 new items, prioritizing high impact and dropping low impact
        let multi_output = r#"
:::suggestion
{"title": "Micro style cleanup in button", "summary": "Tiny tweak", "impact": "low"}
:::
:::suggestion
{"title": "Medium priority onboarding copy", "summary": "Clarify onboarding text", "impact": "medium"}
:::
:::suggestion
{"title": "Improve context engine precision", "summary": "Better context retrieval in long sessions", "technicalDetails": "Tune kite-ctx recall scoring", "impact": "high"}
:::
:::suggestion
{"title": "Unify voice director actions", "summary": "Allow hands-free multi-turn actions", "technicalDetails": "Bridge Argos runtime with dispatch actions", "impact": "high"}
:::
"#;
        let extracted = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            multi_output,
        );
        assert_eq!(extracted, 2);
        let listed = list_agent_suggestions_at(&root, &json!({ "agentId": agent_id, "status": "pending" })).unwrap();
        let titles: Vec<&str> = listed["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s["title"].as_str())
            .collect();
        assert!(titles.contains(&"Improve context engine precision"));
        assert!(titles.contains(&"Unify voice director actions"));
        assert!(!titles.contains(&"Micro style cleanup in button"));
        assert!(!titles.contains(&"Medium priority onboarding copy"));

        // 5. Active pending inbox cap stops at 5 proposals
        for topic in [
            "Stabilize Android mirror reconnect",
            "Accelerate workspace diff rendering",
            "Guard release signature pipeline",
        ] {
            let res = create_agent_suggestion_at(
                &root,
                &json!({
                    "agentId": agent_id,
                    "title": topic,
                    "summary": format!("Summary for {topic}"),
                    "impact": "high"
                }),
            )
            .unwrap();
            assert_eq!(res["created"], json!(true));
        }
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 5);

        let sixth = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Add telemetry export dashboard",
                "summary": "Sixth unrelated proposal",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(sixth["created"], json!(false));
        assert_eq!(sixth["suppressed"], json!(true));
        assert!(sixth["reason"].as_str().unwrap().contains("capacity (5/5)"));
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 5);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn stale_pending_auto_expires_and_legacy_overflow_caps_to_five() {
        let root = temp_root();
        let agent_id = "stale-expiry-agent";
        let now = now_ms();
        let eight_days_ago = now - (8 * 24 * 60 * 60 * 1000);
        let one_hour_ago = now - (60 * 60 * 1000);

        let mut legacy_suggestions = Vec::new();
        // 1 stale item (> 7 days old)
        legacy_suggestions.push(AgentSuggestion {
            id: "stale-1".to_string(),
            agent_id: agent_id.to_string(),
            title: "Stale old proposal".to_string(),
            summary: Some("Should expire automatically".to_string()),
            why: "Old".to_string(),
            technical_details: None,
            ask: "Old".to_string(),
            impact: Some("high".to_string()),
            link: None,
            workspace_id: None,
            source_routine_id: None,
            status: "pending".to_string(),
            created_at_unix_ms: eight_days_ago,
            updated_at_unix_ms: None,
            decided_at_unix_ms: None,
        });
        // 7 recent pending items (4 high, 3 medium) -> cap must keep 5 (all 4 high + newest 1 medium)
        for i in 0..4 {
            legacy_suggestions.push(AgentSuggestion {
                id: format!("high-{i}"),
                agent_id: agent_id.to_string(),
                title: format!("High impact item {i}"),
                summary: None,
                why: "High".to_string(),
                technical_details: None,
                ask: "High".to_string(),
                impact: Some("high".to_string()),
                link: None,
                workspace_id: None,
                source_routine_id: None,
                status: "pending".to_string(),
                created_at_unix_ms: one_hour_ago + (i as i64 * 1000),
                updated_at_unix_ms: None,
                decided_at_unix_ms: None,
            });
        }
        for i in 0..3 {
            legacy_suggestions.push(AgentSuggestion {
                id: format!("med-{i}"),
                agent_id: agent_id.to_string(),
                title: format!("Medium impact item {i}"),
                summary: None,
                why: "Medium".to_string(),
                technical_details: None,
                ask: "Medium".to_string(),
                impact: Some("medium".to_string()),
                link: None,
                workspace_id: None,
                source_routine_id: None,
                status: "pending".to_string(),
                created_at_unix_ms: one_hour_ago + (i as i64 * 1000),
                updated_at_unix_ms: None,
                decided_at_unix_ms: None,
            });
        }

        let store = AgentSuggestionsStore {
            suggestions: legacy_suggestions,
            dismissed_titles: Vec::new(),
        };
        save_suggestions_store_at(&root, agent_id, &store).unwrap();

        let listed = list_agent_suggestions_at(
            &root,
            &json!({ "agentId": agent_id, "status": "pending" }),
        )
        .unwrap();
        assert_eq!(listed["pendingCount"], json!(5));
        let pending_ids: Vec<&str> = listed["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s["id"].as_str())
            .collect();
        assert_eq!(pending_ids.len(), 5);
        assert!(!pending_ids.contains(&"stale-1"));
        assert!(pending_ids.contains(&"med-2"));
        assert!(!pending_ids.contains(&"med-0"));
        assert!(!pending_ids.contains(&"med-1"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn granular_nitpick_noise_is_rejected_unless_high_impact() {
        let root = temp_root();
        let agent_id = "nitpick-filter-agent";

        let nit = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Fix typo in README comment",
                "summary": "Minor formatting and whitespace cleanup",
                "impact": "medium"
            }),
        )
        .unwrap();
        assert_eq!(nit["created"], json!(false));
        assert_eq!(nit["suppressed"], json!(true));

        let es_nit = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Renombrar variable temporal en helper",
                "summary": "Ajustar formato menor"
            }),
        )
        .unwrap();
        assert_eq!(es_nit["created"], json!(false));
        assert_eq!(es_nit["suppressed"], json!(true));

        let high_val = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Commit and push 14 modified files",
                "summary": "Batch pending workspace changes into clean commits and push",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(high_val["created"], json!(true));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn dismiss_all_agent_suggestions_clears_pending_for_one_or_all_agents() {
        let root = temp_root();
        for (aid, title) in [
            ("ag-one", "Batch workspace commits into release slices"),
            ("ag-one", "Harden WebSocket reconnection backoff"),
            ("ag-two", "Audit mobile suggestion sync formatting"),
        ] {
            let res = create_agent_suggestion_at(
                &root,
                &json!({ "agentId": aid, "title": title, "impact": "high" }),
            )
            .unwrap();
            assert_eq!(res["created"], json!(true));
        }

        let one = dismiss_all_agent_suggestions_at(&root, &json!({ "agentId": "ag-one" })).unwrap();
        assert_eq!(one["dismissed"], json!(true));
        assert_eq!(one["dismissedCount"], json!(2));
        assert_eq!(pending_suggestions_count_at(&root, "ag-one"), 0);
        assert_eq!(pending_suggestions_count_at(&root, "ag-two"), 1);

        let all = dismiss_all_agent_suggestions_at(&root, &json!({})).unwrap();
        assert_eq!(all["dismissed"], json!(true));
        assert_eq!(all["dismissedCount"], json!(1));
        assert_eq!(pending_suggestions_count_at(&root, "ag-two"), 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn shared_semantic_dismissal_and_small_vs_mandate_classification() {
        let root = temp_root();
        let aid = "intent-bridge-agent";

        record_dismissed_title_at(&root, aid, "Add dark neon glow animation to sidebar").unwrap();
        let dup = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": aid,
                "title": "Sidebar dark neon glow animation",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(dup["created"], json!(false));

        assert_eq!(
            classify_suggestion_small_vs_mandate(1, 180, 20, true),
            "act_first_worktree"
        );
        assert_eq!(
            classify_suggestion_small_vs_mandate(2, 180, 20, true),
            "mandate_proposal"
        );
        assert_eq!(
            classify_suggestion_small_vs_mandate(1, 550, 20, true),
            "mandate_proposal"
        );
        assert_eq!(
            classify_suggestion_small_vs_mandate(1, 50, 10, false),
            "mandate_proposal"
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_agent_dismissed_title_suppresses_equivalent_proposals() {
        let root = temp_root();
        let agent_a = "agent-a";
        let agent_b = "agent-b";

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_a,
                "title": "Consolidate WebSocket reconnect backoff logic",
                "summary": "Unify retry jitter across desktop and remote transports",
                "technicalDetails": "src/lib/ws.ts and src-tauri/src/remote.rs duplicate backoff timers",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(created["created"], json!(true));
        let sid = created["suggestion"]["id"].as_str().unwrap().to_string();

        dismiss_agent_suggestion_at(&root, &json!({ "agentId": agent_a, "suggestionId": sid }))
            .unwrap();

        let created_b = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_b,
                "title": "Consolidate WebSocket reconnect backoff timers",
                "summary": "Same topic proposed by sibling agent",
                "technicalDetails": "src/lib/ws.ts",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(created_b["created"], json!(false));
        assert_eq!(created_b["suppressed"], json!(true));
        assert!(created_b["reason"]
            .as_str()
            .unwrap()
            .contains("dismissed"));
        assert_eq!(pending_suggestions_count_at(&root, agent_b), 0);

        let extracted_b = extract_suggestions_from_output_at(
            &root,
            agent_b,
            Some("routine-1"),
            Some("ws-1"),
            ":::suggestion\n{\"title\": \"Unify WebSocket reconnect backoff logic\", \"summary\": \"Sibling repeat\", \"technicalDetails\": \"src/lib/ws.ts\", \"impact\": \"high\"}\n:::",
        );
        assert_eq!(extracted_b, 0);
        assert_eq!(pending_suggestions_count_at(&root, agent_b), 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn cross_agent_pending_proposal_suppresses_sibling_duplicate() {
        let root = temp_root();
        let agent_a = "agent-alpha";
        let agent_b = "agent-beta";

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_a,
                "title": "Harden IPC schema validation for campaign runs",
                "summary": "Reject malformed campaign payloads early",
                "technicalDetails": "src-tauri/src/campaigns.rs",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(created["created"], json!(true));

        let dup_b = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_b,
                "title": "Harden IPC schema validation for campaign execution",
                "summary": "Sibling duplicate",
                "technicalDetails": "src-tauri/src/campaigns.rs",
                "impact": "high"
            }),
        )
        .unwrap();
        assert_eq!(dup_b["created"], json!(false));
        assert_eq!(dup_b["suppressed"], json!(true));
        assert_eq!(dup_b["deduplicated"], json!(true));
        assert_eq!(
            dup_b["reason"],
            json!("Equivalent proposal is already pending on another agent.")
        );
        assert_eq!(pending_suggestions_count_at(&root, agent_b), 0);

        let extracted_b = extract_suggestions_from_output_at(
            &root,
            agent_b,
            Some("routine-2"),
            Some("ws-1"),
            ":::suggestion\n{\"title\": \"Harden IPC schema validation for campaign runs\", \"summary\": \"Sibling repeat\", \"technicalDetails\": \"src-tauri/src/campaigns.rs\", \"impact\": \"high\"}\n:::",
        );
        assert_eq!(extracted_b, 0);
        assert_eq!(pending_suggestions_count_at(&root, agent_b), 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn look_around_suffix_does_not_hardcode_high_impact() {
        let root = temp_root();
        let suffix = build_look_around_instruction_suffix_at(&root, "prompt-check-agent");
        assert!(suffix.contains("\"impact\": \"high | medium\""));
        assert!(!suffix.contains("\"impact\": \"high\","));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn ungrounded_and_missing_impact_nitpicks_are_rejected() {
        let root = temp_root();
        let agent_id = "ungrounded-filter-agent";

        // Missing impact + empty why + no technicalDetails -> rejected
        let empty_why = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor helper module",
                "why": ""
            }),
        )
        .unwrap();
        assert_eq!(empty_why["created"], json!(false));
        assert_eq!(empty_why["suppressed"], json!(true));

        // Missing impact + why echoes title + no technicalDetails -> rejected
        let echo_why = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Clean up sidebar CSS",
                "why": "clean up sidebar css"
            }),
        )
        .unwrap();
        assert_eq!(echo_why["created"], json!(false));
        assert_eq!(echo_why["suppressed"], json!(true));

        // Nitpick pattern in `why` when impact is non-high -> rejected
        let nit_in_why = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Touch up helper file",
                "why": "Just a minor formatting nitpick",
                "impact": "medium"
            }),
        )
        .unwrap();
        assert_eq!(nit_in_why["created"], json!(false));
        assert_eq!(nit_in_why["suppressed"], json!(true));

        // Same rejections apply in extract_suggestions_from_output_at
        let extracted = extract_suggestions_from_output_at(
            &root,
            agent_id,
            None,
            None,
            ":::suggestion\n{\"title\": \"Empty evidence\"}\n:::\n:::suggestion\n{\"title\": \"Echo title\", \"why\": \"Echo title\"}\n:::\n:::suggestion\n{\"title\": \"Helper tweak\", \"why\": \"unused import cleanup\", \"impact\": \"medium\"}\n:::",
        );
        assert_eq!(extracted, 0);
        assert_eq!(pending_suggestions_count_at(&root, agent_id), 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn in_place_merge_updates_timestamp_without_extending_seven_day_ttl() {
        let root = temp_root();
        let agent_id = "ttl-anchor-agent";
        let now = now_ms();
        let eight_days_ago = now - (8 * 24 * 60 * 60 * 1000);
        let one_minute_ago = now - (60 * 1000);

        let mut item = AgentSuggestion {
            id: "old-merged".to_string(),
            agent_id: agent_id.to_string(),
            title: "Consolidate background sync retries".to_string(),
            summary: Some("Initial summary".to_string()),
            why: "Initial evidence".to_string(),
            technical_details: Some("src-tauri/src/sync.rs".to_string()),
            ask: "Unify retry timers".to_string(),
            impact: Some("high".to_string()),
            link: None,
            workspace_id: None,
            source_routine_id: None,
            status: "pending".to_string(),
            created_at_unix_ms: eight_days_ago,
            updated_at_unix_ms: None,
            decided_at_unix_ms: None,
        };

        merge_into_pending_suggestion(
            &mut item,
            Some("Updated summary".to_string()),
            "Updated evidence".to_string(),
            Some("src-tauri/src/sync.rs".to_string()),
            "Unify retry timers".to_string(),
            Some("high".to_string()),
            None,
            one_minute_ago,
        );
        assert_eq!(item.updated_at_unix_ms, Some(one_minute_ago));
        assert_eq!(item.created_at_unix_ms, eight_days_ago);

        let mut store = AgentSuggestionsStore {
            suggestions: vec![item],
            dismissed_titles: Vec::new(),
        };
        let mutated = prune_stale_and_excess_pending(&mut store, now);
        assert!(mutated);
        assert_eq!(store.suggestions[0].status, "expired");
        assert_eq!(store.suggestions[0].decided_at_unix_ms, Some(now));

        let _ = fs::remove_dir_all(&root);
    }
}
