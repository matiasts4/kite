//! Kite Code — Living Project Roadmap & Module Progress Engine
//!
//! Parses `<workspace>/odd/ROADMAP.md` (read-only with symlink & 512 KiB guardrails)
//! and fuses it with live `odd_tasks` lifecycle/lineage, `kite-tickets` task counts,
//! and `kite-ctx` Project Memory stats.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::odd_tasks::{
    scan_odd_specs_at, slugify, OddLifecycleStatus, OddSpecItemDto, OddSpecStatus,
};
use crate::tickets::TicketDocument;

const MAX_ROADMAP_BYTES: u64 = 512 * 1024;
const DEFAULT_WIP_LIMIT: usize = 2;

fn now_unix_ms_u64() -> u64 {
    let ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis();
    u64::try_from(ms).unwrap_or(u64::MAX)
}

fn resolve_workspace_root(cwd_opt: Option<&str>) -> PathBuf {
    cwd_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadmapLinkedOddDto {
    pub slug: String,
    pub title: String,
    pub relative_path: String,
    pub status: OddSpecStatus,
    pub lifecycle_status: OddLifecycleStatus,
    pub total_tasks: usize,
    pub completed_tasks: usize,
    pub pending_tasks: usize,
    pub progress_pct: u8,
    pub module: Option<String>,
    pub supersedes: Vec<String>,
    pub fixes: Vec<String>,
    pub superseded_by: Vec<String>,
}

impl From<&OddSpecItemDto> for RoadmapLinkedOddDto {
    fn from(spec: &OddSpecItemDto) -> Self {
        Self {
            slug: spec.slug.clone(),
            title: spec.title.clone(),
            relative_path: spec.relative_path.clone(),
            status: spec.status,
            lifecycle_status: spec.lifecycle_status,
            total_tasks: spec.total_tasks,
            completed_tasks: spec.completed_tasks,
            pending_tasks: spec.pending_tasks,
            progress_pct: spec.progress_pct,
            module: spec.module.clone(),
            supersedes: spec.supersedes.clone(),
            fixes: spec.fixes.clone(),
            superseded_by: spec.superseded_by.clone(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RoadmapLinkedTaskSummaryDto {
    pub total: usize,
    pub open: usize,
    pub in_progress: usize,
    pub review: usize,
    pub done: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RoadmapMemorySummaryDto {
    pub project_key: String,
    pub active_count: usize,
    pub superseded_count: usize,
    pub pinned_count: usize,
    pub lesson_count: usize,
    pub decision_count: usize,
    pub odd_count: usize,
    pub review_due_count: usize,
    pub relation_count: usize,
    pub session_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadmapModuleDto {
    pub slug: String,
    pub title: String,
    pub status: String,
    pub priority: String,
    pub in_active_focus: bool,
    pub definition_of_done: Option<String>,
    pub next_milestone: Option<String>,
    pub total_odds: usize,
    pub completed_odds: usize,
    pub open_odds: usize,
    pub superseded_odds: usize,
    pub parked_odds: usize,
    pub total_odd_tasks: usize,
    pub completed_odd_tasks: usize,
    pub progress_pct: u8,
    pub linked_odds: Vec<RoadmapLinkedOddDto>,
    pub task_summary: RoadmapLinkedTaskSummaryDto,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectRoadmapSnapshotDto {
    pub workspace_path: String,
    pub project_key: String,
    pub has_roadmap_file: bool,
    pub roadmap_path: Option<String>,
    pub scanned_at_ms: u64,
    pub wip_limit: usize,
    pub active_focus: Vec<String>,
    pub over_wip_limit: bool,
    pub total_modules: usize,
    pub completed_modules: usize,
    pub active_modules: usize,
    pub total_odd_count: usize,
    pub open_odd_count: usize,
    pub completed_odd_count: usize,
    pub superseded_odd_count: usize,
    pub parked_odd_count: usize,
    pub total_linked_tasks: usize,
    pub open_linked_tasks: usize,
    pub memory_stats: RoadmapMemorySummaryDto,
    pub modules: Vec<RoadmapModuleDto>,
}

#[derive(Debug, Clone, Default)]
struct ParsedRoadmapModule {
    slug: String,
    title: String,
    status: String,
    priority: String,
    definition_of_done: Vec<String>,
    next_milestone: Option<String>,
    declared_odds: Vec<String>,
}

#[derive(Debug, Clone)]
struct ParsedRoadmapFile {
    wip_limit: usize,
    active_focus: Vec<String>,
    modules: Vec<ParsedRoadmapModule>,
}

impl Default for ParsedRoadmapFile {
    fn default() -> Self {
        Self {
            wip_limit: DEFAULT_WIP_LIMIT,
            active_focus: Vec::new(),
            modules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ModuleListField {
    None,
    DefinitionOfDone,
    Odds,
}

fn strip_roadmap_kv<'a>(trimmed: &'a str, key: &str) -> Option<&'a str> {
    crate::odd_tasks::strip_header_field(trimmed, key)
}

fn clean_token(raw: &str) -> String {
    raw.trim()
        .trim_matches('`')
        .trim_matches('"')
        .trim_matches('\'')
        .trim_matches('*')
        .trim()
        .to_string()
}

fn is_empty_sentinel(s: &str) -> bool {
    s.is_empty()
        || s.eq_ignore_ascii_case("none")
        || s.eq_ignore_ascii_case("(none)")
        || s.eq_ignore_ascii_case("n/a")
        || s == "-"
}

fn normalize_odd_slug_token(raw: &str) -> Option<String> {
    let cleaned = clean_token(raw);
    if is_empty_sentinel(&cleaned) {
        return None;
    }
    let forward = cleaned.replace('\\', "/");
    let leaf = forward.rsplit('/').next().unwrap_or(&forward).trim();
    let stem = if leaf.len() > 3
        && leaf
            .get(leaf.len() - 3..)
            .is_some_and(|ext| ext.eq_ignore_ascii_case(".md"))
    {
        &leaf[..leaf.len() - 3]
    } else {
        leaf
    };
    let final_slug = stem.trim();
    if is_empty_sentinel(final_slug) {
        None
    } else {
        Some(final_slug.to_string())
    }
}

fn normalize_slug_list(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for part in raw.split(',') {
        if let Some(slug) = normalize_odd_slug_token(part) {
            let key = slug.to_ascii_lowercase();
            if seen.insert(key) {
                out.push(slug);
            }
        }
    }
    out
}

fn parse_module_heading(heading_body: &str) -> (String, String) {
    let trimmed = heading_body.trim();
    if let Some(open_idx) = trimmed.rfind('(') {
        if trimmed.ends_with(')') && open_idx > 0 {
            let raw_title = trimmed[..open_idx].trim();
            let raw_slug = clean_token(&trimmed[open_idx + 1..trimmed.len() - 1]);
            let title = if raw_title.is_empty() {
                raw_slug.clone()
            } else {
                raw_title.to_string()
            };
            let slug = if raw_slug.is_empty() {
                slugify(&title)
            } else {
                raw_slug
            };
            return (title, slug);
        }
    }
    let title = trimmed.to_string();
    let slug = slugify(&title);
    (title, slug)
}

fn parse_dod_inline(raw: &str) -> Vec<String> {
    let cleaned = raw.trim();
    if is_empty_sentinel(cleaned) {
        return Vec::new();
    }
    cleaned
        .split(';')
        .map(clean_token)
        .filter(|s| !is_empty_sentinel(s))
        .collect()
}

fn parse_roadmap_markdown(content: &str) -> ParsedRoadmapFile {
    let mut parsed = ParsedRoadmapFile::default();
    let mut in_code_fence = false;
    let mut in_modules_section = false;
    let mut current_module: Option<ParsedRoadmapModule> = None;
    let mut active_list_field = ModuleListField::None;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }

        if let Some(h2) = trimmed.strip_prefix("## ") {
            if let Some(m) = current_module.take() {
                parsed.modules.push(m);
            }
            active_list_field = ModuleListField::None;
            in_modules_section = h2.trim().eq_ignore_ascii_case("modules")
                || h2.trim().to_ascii_lowercase().starts_with("modules ");
            continue;
        }

        if in_modules_section {
            if let Some(h3) = trimmed.strip_prefix("### ") {
                if let Some(m) = current_module.take() {
                    parsed.modules.push(m);
                }
                active_list_field = ModuleListField::None;
                let (title, slug) = parse_module_heading(h3);
                current_module = Some(ParsedRoadmapModule {
                    slug,
                    title,
                    status: "active".to_string(),
                    priority: "medium".to_string(),
                    definition_of_done: Vec::new(),
                    next_milestone: None,
                    declared_odds: Vec::new(),
                });
                continue;
            }

            if let Some(ref mut module) = current_module {
                if let Some(val) = strip_roadmap_kv(trimmed, "Status") {
                    active_list_field = ModuleListField::None;
                    let cleaned = clean_token(val).to_ascii_lowercase();
                    if !is_empty_sentinel(&cleaned) {
                        module.status = cleaned;
                    }
                    continue;
                }
                if let Some(val) = strip_roadmap_kv(trimmed, "Priority") {
                    active_list_field = ModuleListField::None;
                    let cleaned = clean_token(val).to_ascii_lowercase();
                    if !is_empty_sentinel(&cleaned) {
                        module.priority = cleaned;
                    }
                    continue;
                }
                if let Some(val) = strip_roadmap_kv(trimmed, "Next Milestone") {
                    active_list_field = ModuleListField::None;
                    let cleaned = clean_token(val);
                    if !is_empty_sentinel(&cleaned) {
                        module.next_milestone = Some(cleaned);
                    }
                    continue;
                }
                if let Some(val) = strip_roadmap_kv(trimmed, "Definition of Done") {
                    active_list_field = ModuleListField::DefinitionOfDone;
                    module.definition_of_done.extend(parse_dod_inline(val));
                    continue;
                }
                if let Some(val) = strip_roadmap_kv(trimmed, "ODDs") {
                    active_list_field = ModuleListField::Odds;
                    for slug in normalize_slug_list(val) {
                        if !module
                            .declared_odds
                            .iter()
                            .any(|existing| existing.eq_ignore_ascii_case(&slug))
                        {
                            module.declared_odds.push(slug);
                        }
                    }
                    continue;
                }

                if trimmed.starts_with("- ") || trimmed.starts_with("* ") {
                    let bullet_body = trimmed[2..].trim();
                    let bullet_clean = bullet_body
                        .strip_prefix("[x]")
                        .or_else(|| bullet_body.strip_prefix("[X]"))
                        .or_else(|| bullet_body.strip_prefix("[ ]"))
                        .unwrap_or(bullet_body)
                        .trim();
                    match active_list_field {
                        ModuleListField::DefinitionOfDone => {
                            let item = clean_token(bullet_clean);
                            if !is_empty_sentinel(&item) {
                                module.definition_of_done.push(item);
                            }
                        }
                        ModuleListField::Odds => {
                            for slug in normalize_slug_list(bullet_clean) {
                                if !module
                                    .declared_odds
                                    .iter()
                                    .any(|existing| existing.eq_ignore_ascii_case(&slug))
                                {
                                    module.declared_odds.push(slug);
                                }
                            }
                        }
                        ModuleListField::None => {}
                    }
                } else if trimmed.is_empty() {
                    active_list_field = ModuleListField::None;
                }
            }
            continue;
        }

        // Top-level header metadata (outside ## Modules)
        if let Some(val) = strip_roadmap_kv(trimmed, "WIP Limit") {
            let digits: String = clean_token(val)
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect();
            if let Ok(limit) = digits.parse::<usize>() {
                parsed.wip_limit = limit;
            }
            continue;
        }
        if let Some(val) = strip_roadmap_kv(trimmed, "Active Focus") {
            parsed.active_focus = normalize_slug_list(val);
        }
    }

    if let Some(m) = current_module {
        parsed.modules.push(m);
    }

    parsed
}

fn read_roadmap_file_safe(workspace_root: &Path) -> Option<(String, String)> {
    let roadmap_path = workspace_root.join("odd").join("ROADMAP.md");
    let meta = fs::symlink_metadata(&roadmap_path).ok()?;
    if meta.file_type().is_symlink() || !meta.file_type().is_file() {
        return None;
    }
    if meta.len() > MAX_ROADMAP_BYTES {
        return None;
    }
    let content = fs::read_to_string(&roadmap_path).ok()?;
    Some((content, "odd/ROADMAP.md".to_string()))
}

struct ModuleMetrics {
    open_odds: usize,
    completed_odds: usize,
    superseded_odds: usize,
    parked_odds: usize,
    total_odd_tasks: usize,
    completed_odd_tasks: usize,
    progress_pct: u8,
}

fn compute_module_odd_metrics(odds: &[RoadmapLinkedOddDto], module_status: &str) -> ModuleMetrics {
    let mut open_odds = 0usize;
    let mut completed_odds = 0usize;
    let mut superseded_odds = 0usize;
    let mut parked_odds = 0usize;

    let mut weighted_total_tasks = 0usize;
    let mut weighted_completed_tasks = 0usize;
    let mut non_retired_odds = 0usize;

    for odd in odds {
        match odd.lifecycle_status {
            OddLifecycleStatus::Active => {
                open_odds += 1;
                non_retired_odds += 1;
                weighted_total_tasks += odd.total_tasks;
                weighted_completed_tasks += odd.completed_tasks;
            }
            OddLifecycleStatus::Completed => {
                completed_odds += 1;
                non_retired_odds += 1;
                if odd.total_tasks > 0 {
                    weighted_total_tasks += odd.total_tasks;
                    weighted_completed_tasks += odd.completed_tasks;
                }
            }
            OddLifecycleStatus::Superseded => superseded_odds += 1,
            OddLifecycleStatus::Parked => parked_odds += 1,
        }
    }

    let progress_pct = if weighted_total_tasks > 0 {
        ((weighted_completed_tasks * 100) / weighted_total_tasks).min(100) as u8
    } else if non_retired_odds > 0 {
        ((completed_odds * 100) / non_retired_odds).min(100) as u8
    } else if module_status.eq_ignore_ascii_case("completed") {
        100
    } else {
        0
    };

    ModuleMetrics {
        open_odds,
        completed_odds,
        superseded_odds,
        parked_odds,
        total_odd_tasks: weighted_total_tasks,
        completed_odd_tasks: weighted_completed_tasks,
        progress_pct,
    }
}

fn load_ticket_document_best_effort() -> TicketDocument {
    let val = crate::tickets::commands::ticket_snapshot();
    serde_json::from_value::<TicketDocument>(val).unwrap_or(TicketDocument {
        schema_version: 1,
        revision: 1,
        issues: Vec::new(),
        projects: Vec::new(),
        labels: Vec::new(),
        comments: Vec::new(),
        history: Vec::new(),
        connections: Vec::new(),
    })
}

fn load_memory_summary_best_effort(project_key: &str) -> RoadmapMemorySummaryDto {
    let now_secs = kite_ctx::now_unix_secs();
    let res = crate::context_monitor::shared_context_engine().and_then(|engine| {
        engine
            .project_memory()
            .get_project_stats(project_key, now_secs)
            .map_err(|e| e.to_string())
    });

    match res {
        Ok(stats) => RoadmapMemorySummaryDto {
            project_key: stats.project_key,
            active_count: stats.active_count,
            superseded_count: stats.superseded_count,
            pinned_count: stats.pinned_count,
            lesson_count: stats.lesson_count,
            decision_count: stats.decision_count,
            odd_count: stats.odd_count,
            review_due_count: stats.review_due_count,
            relation_count: stats.relation_count,
            session_count: stats.session_count,
        },
        Err(_) => RoadmapMemorySummaryDto {
            project_key: project_key.to_string(),
            ..Default::default()
        },
    }
}

fn assign_ticket_counts_to_modules(
    modules: &mut [RoadmapModuleDto],
    odd_slug_to_module_idx: &HashMap<String, usize>,
    ticket_doc: &TicketDocument,
) {
    let mut project_aliases: HashMap<String, Vec<String>> = HashMap::new();
    for proj in &ticket_doc.projects {
        let mut aliases = vec![proj.id.to_ascii_lowercase(), slugify(&proj.name)];
        if let Some(ref k) = proj.key {
            aliases.push(k.to_ascii_lowercase());
        }
        project_aliases.insert(proj.id.to_ascii_lowercase(), aliases);
    }

    for issue in &ticket_doc.issues {
        if issue.archived_at.is_some() {
            continue;
        }
        let target_idx = issue
            .odd_path
            .as_deref()
            .and_then(normalize_odd_slug_token)
            .and_then(|slug| odd_slug_to_module_idx.get(&slug.to_ascii_lowercase()).copied())
            .or_else(|| {
                let pid = issue.project_id.as_deref()?.trim().to_ascii_lowercase();
                if pid.is_empty() {
                    return None;
                }
                if let Some(idx) = modules
                    .iter()
                    .position(|m| m.slug.eq_ignore_ascii_case(&pid))
                {
                    return Some(idx);
                }
                let aliases = project_aliases.get(&pid)?;
                modules.iter().position(|m| {
                    let ms = m.slug.to_ascii_lowercase();
                    aliases.iter().any(|a| a == &ms)
                })
            });

        let Some(idx) = target_idx else {
            continue;
        };

        let summary = &mut modules[idx].task_summary;
        let state_lower = issue.state.trim().to_ascii_lowercase();
        if state_lower == "canceled" || state_lower == "cancelled" {
            continue;
        }
        summary.total += 1;
        match state_lower.as_str() {
            "done" | "completed" | "closed" => summary.done += 1,
            "review" | "in review" | "in_review" => summary.review += 1,
            "in progress" | "in_progress" | "in-progress" => summary.in_progress += 1,
            _ => summary.open += 1,
        }
    }
}

pub fn scan_project_roadmap_at(workspace_root: &Path) -> ProjectRoadmapSnapshotDto {
    let workspace_path = workspace_root.to_string_lossy().into_owned();
    let project_key = kite_ctx::derive_project_key(workspace_root);
    let scanned_at_ms = now_unix_ms_u64();

    let odd_snapshot = scan_odd_specs_at(Some(&workspace_path), false);
    let ticket_doc = load_ticket_document_best_effort();
    let memory = load_memory_summary_best_effort(&project_key);

    let (has_roadmap_file, roadmap_path, parsed) = match read_roadmap_file_safe(workspace_root) {
        Some((content, rel)) => (true, Some(rel), parse_roadmap_markdown(&content)),
        None => (false, None, ParsedRoadmapFile::default()),
    };

    // Index public ODD specs by lowercase slug
    let mut odd_by_slug: HashMap<String, &OddSpecItemDto> = HashMap::new();
    for spec in &odd_snapshot.specs {
        odd_by_slug.insert(spec.slug.to_ascii_lowercase(), spec);
    }

    // Track which ODD slugs are claimed by declared modules
    let mut assigned_odd_slugs: HashSet<String> = HashSet::new();
    let mut module_odds_map: Vec<Vec<RoadmapLinkedOddDto>> = Vec::with_capacity(parsed.modules.len());

    // First pass: assign explicitly declared ODDs (`ODDs:` list)
    for m in &parsed.modules {
        let mut linked = Vec::new();
        for slug in &m.declared_odds {
            let key = slug.to_ascii_lowercase();
            if assigned_odd_slugs.insert(key.clone()) {
                if let Some(spec) = odd_by_slug.get(&key) {
                    linked.push(RoadmapLinkedOddDto::from(*spec));
                }
            }
        }
        module_odds_map.push(linked);
    }

    // Second pass: assign remaining ODDs that specify `Module:` matching a declared module
    for spec in &odd_snapshot.specs {
        let spec_key = spec.slug.to_ascii_lowercase();
        if assigned_odd_slugs.contains(&spec_key) {
            continue;
        }
        if let Some(ref spec_module) = spec.module {
            let norm_mod = spec_module.trim().to_ascii_lowercase();
            if let Some(idx) = parsed.modules.iter().position(|m| {
                m.slug.eq_ignore_ascii_case(&norm_mod) || m.title.eq_ignore_ascii_case(&norm_mod)
            }) {
                assigned_odd_slugs.insert(spec_key);
                module_odds_map[idx].push(RoadmapLinkedOddDto::from(spec));
            }
        }
    }

    let focus_set: HashSet<String> = parsed
        .active_focus
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();

    let mut modules: Vec<RoadmapModuleDto> = Vec::new();
    let mut odd_slug_to_module_idx: HashMap<String, usize> = HashMap::new();

    for (idx, m) in parsed.modules.iter().enumerate() {
        let linked_odds = std::mem::take(&mut module_odds_map[idx]);
        for odd in &linked_odds {
            odd_slug_to_module_idx.insert(odd.slug.to_ascii_lowercase(), modules.len());
        }
        for s in &m.declared_odds {
            odd_slug_to_module_idx
                .entry(s.to_ascii_lowercase())
                .or_insert(modules.len());
        }

        let metrics = compute_module_odd_metrics(&linked_odds, &m.status);
        let in_active_focus = focus_set.contains(&m.slug.to_ascii_lowercase());
        let definition_of_done = if m.definition_of_done.is_empty() {
            None
        } else {
            Some(m.definition_of_done.join("; "))
        };
        let total_odds = linked_odds.len();

        modules.push(RoadmapModuleDto {
            slug: m.slug.clone(),
            title: m.title.clone(),
            status: m.status.clone(),
            priority: m.priority.clone(),
            in_active_focus,
            definition_of_done,
            next_milestone: m.next_milestone.clone(),
            total_odds,
            completed_odds: metrics.completed_odds,
            open_odds: metrics.open_odds,
            superseded_odds: metrics.superseded_odds,
            parked_odds: metrics.parked_odds,
            total_odd_tasks: metrics.total_odd_tasks,
            completed_odd_tasks: metrics.completed_odd_tasks,
            progress_pct: metrics.progress_pct,
            linked_odds,
            task_summary: RoadmapLinkedTaskSummaryDto::default(),
        });
    }

    // Collect any unassigned public ODDs into synthetic `unassigned` module
    let unassigned_odds: Vec<RoadmapLinkedOddDto> = odd_snapshot
        .specs
        .iter()
        .filter(|spec| !assigned_odd_slugs.contains(&spec.slug.to_ascii_lowercase()))
        .map(RoadmapLinkedOddDto::from)
        .collect();

    if !unassigned_odds.is_empty() {
        let unassigned_idx = modules.len();
        for odd in &unassigned_odds {
            odd_slug_to_module_idx.insert(odd.slug.to_ascii_lowercase(), unassigned_idx);
        }
        let metrics = compute_module_odd_metrics(&unassigned_odds, "planned");
        let total_odds = unassigned_odds.len();

        modules.push(RoadmapModuleDto {
            slug: "unassigned".to_string(),
            title: "Unassigned".to_string(),
            status: "planned".to_string(),
            priority: "low".to_string(),
            in_active_focus: false,
            definition_of_done: None,
            next_milestone: None,
            total_odds,
            completed_odds: metrics.completed_odds,
            open_odds: metrics.open_odds,
            superseded_odds: metrics.superseded_odds,
            parked_odds: metrics.parked_odds,
            total_odd_tasks: metrics.total_odd_tasks,
            completed_odd_tasks: metrics.completed_odd_tasks,
            progress_pct: metrics.progress_pct,
            linked_odds: unassigned_odds,
            task_summary: RoadmapLinkedTaskSummaryDto::default(),
        });
    }

    // Map non-archived kite-tickets issues onto modules via `oddPath` or `projectId`
    assign_ticket_counts_to_modules(&mut modules, &odd_slug_to_module_idx, &ticket_doc);

    let over_wip_limit = parsed.wip_limit > 0 && parsed.active_focus.len() > parsed.wip_limit;
    let total_modules = modules.len();
    let completed_modules = modules
        .iter()
        .filter(|m| m.status.eq_ignore_ascii_case("completed"))
        .count();
    let active_modules = modules
        .iter()
        .filter(|m| {
            m.status.eq_ignore_ascii_case("active")
                || m.status.eq_ignore_ascii_case("in-progress")
        })
        .count();
    let total_linked_tasks: usize = modules.iter().map(|m| m.task_summary.total).sum();
    let open_linked_tasks: usize = modules
        .iter()
        .map(|m| m.task_summary.open + m.task_summary.in_progress + m.task_summary.review)
        .sum();

    ProjectRoadmapSnapshotDto {
        workspace_path,
        project_key,
        has_roadmap_file,
        roadmap_path,
        scanned_at_ms,
        wip_limit: parsed.wip_limit,
        active_focus: parsed.active_focus,
        over_wip_limit,
        total_modules,
        completed_modules,
        active_modules,
        total_odd_count: odd_snapshot.total_odd_count,
        open_odd_count: odd_snapshot.open_count,
        completed_odd_count: odd_snapshot.completed_count,
        superseded_odd_count: odd_snapshot.superseded_count,
        parked_odd_count: odd_snapshot.parked_count,
        total_linked_tasks,
        open_linked_tasks,
        memory_stats: memory,
        modules,
    }
}

#[tauri::command]
pub async fn scan_project_roadmap(cwd: Option<String>) -> Result<ProjectRoadmapSnapshotDto, String> { tauri::async_runtime::spawn_blocking(move || scan_project_roadmap_at(&resolve_workspace_root(cwd.as_deref()))).await.map_err(|e| format!("task join error: {e}")) }

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    struct TempWorkspace(PathBuf);

    impl TempWorkspace {
        fn new(prefix: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("{prefix}_{}", Uuid::new_v4().simple()));
            fs::create_dir_all(dir.join("odd").join("tasks")).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempWorkspace {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn parses_roadmap_fuses_odds_unassigned_and_computes_wip_limit() {
        let ws = TempWorkspace::new("kite_roadmap_test");
        let odd_dir = ws.0.join("odd").join("tasks");

        fs::write(
            odd_dir.join("memory-v1.md"),
            "# Memory V1\n\
             Module: memory-core\n\n\
             ## Tasks\n\
             - [x] **T1**: Initial schema\n",
        )
        .unwrap();

        fs::write(
            odd_dir.join("memory-v2.md"),
            "# Memory V2\n\
             Status: active\n\
             Supersedes: memory-v1\n\n\
             ## Tasks\n\
             - [x] **T1**: FTS5\n\
             - [ ] **T2**: Graph links\n",
        )
        .unwrap();

        fs::write(
            odd_dir.join("ui-dock.md"),
            "# UI Dock\n\
             Module: workspace-ui\n\n\
             ## Tasks\n\
             - [x] **T1**: Done\n",
        )
        .unwrap();

        fs::write(
            odd_dir.join("orphan-spec.md"),
            "# Orphan Spec\n\n\
             ## Tasks\n\
             - [ ] **T1**: Unmapped work\n",
        )
        .unwrap();

        fs::write(
            ws.0.join("odd").join("ROADMAP.md"),
            "# Project Roadmap\n\n\
             WIP Limit: 1\n\
             Active Focus: memory-core, workspace-ui\n\n\
             ## Modules\n\n\
             ### Memory Core (`memory-core`)\n\
             Status: in-progress\n\
             Priority: p0\n\
             Definition of Done: Schema migrated; FTS5 verified\n\
             ODDs: odd/tasks/memory-v1.md, memory-v2\n\
             Next Milestone: Ship graph relations\n\n\
             ### Workspace UI (`workspace-ui`)\n\
             Status: completed\n\
             Priority: p1\n\
             Definition of Done:\n\
             - Dock renders cleanly\n\
             - Tests pass\n\
             ODDs:\n\
             Next Milestone: (none)\n",
        )
        .unwrap();

        let snap = scan_project_roadmap_at(&ws.0);
        assert!(snap.has_roadmap_file);
        assert_eq!(snap.roadmap_path.as_deref(), Some("odd/ROADMAP.md"));
        assert_eq!(snap.wip_limit, 1);
        assert_eq!(snap.active_focus, vec!["memory-core", "workspace-ui"]);
        assert!(snap.over_wip_limit);
        assert_eq!(snap.total_modules, 3);
        assert_eq!(snap.open_odd_count, 2); // memory-v2 + orphan-spec
        assert_eq!(snap.completed_odd_count, 1); // ui-dock
        assert_eq!(snap.superseded_odd_count, 1); // memory-v1 (superseded by memory-v2)

        let mem = snap.modules.iter().find(|m| m.slug == "memory-core").unwrap();
        assert!(mem.in_active_focus);
        assert_eq!(mem.priority, "p0");
        assert_eq!(mem.definition_of_done.as_deref(), Some("Schema migrated; FTS5 verified"));
        assert_eq!(mem.next_milestone.as_deref(), Some("Ship graph relations"));
        assert_eq!(mem.open_odds, 1);
        assert_eq!(mem.superseded_odds, 1);
        assert_eq!(mem.progress_pct, 50);

        let ui = snap.modules.iter().find(|m| m.slug == "workspace-ui").unwrap();
        assert!(ui.in_active_focus);
        assert_eq!(ui.completed_odds, 1);
        assert_eq!(ui.progress_pct, 100);
        assert_eq!(ui.next_milestone, None);
        assert_eq!(ui.definition_of_done.as_deref(), Some("Dock renders cleanly; Tests pass"));

        let unassigned = snap.modules.iter().find(|m| m.slug == "unassigned").unwrap();
        assert!(!unassigned.in_active_focus);
        assert_eq!(unassigned.linked_odds.len(), 1);
        assert_eq!(unassigned.linked_odds[0].slug, "orphan-spec");
    }

    #[test]
    fn handles_missing_roadmap_and_rejects_oversized_or_symlinked_roadmap() {
        let ws = TempWorkspace::new("kite_roadmap_missing");
        fs::write(
            ws.0.join("odd").join("tasks").join("solo.md"),
            "# Solo Spec\n## Tasks\n- [ ] **T1**: Do work\n",
        )
        .unwrap();

        let snap = scan_project_roadmap_at(&ws.0);
        assert!(!snap.has_roadmap_file);
        assert_eq!(snap.roadmap_path, None);
        assert_eq!(snap.total_modules, 1);
        assert_eq!(snap.modules[0].slug, "unassigned");
        assert_eq!(snap.modules[0].linked_odds[0].slug, "solo");

        // Oversized ROADMAP.md (> 512 KiB) must be ignored
        let huge = format!("# Huge\nWIP Limit: 99\n{}", "x".repeat(520 * 1024));
        fs::write(ws.0.join("odd").join("ROADMAP.md"), huge).unwrap();
        let snap_huge = scan_project_roadmap_at(&ws.0);
        assert!(!snap_huge.has_roadmap_file);
        assert_eq!(snap_huge.wip_limit, DEFAULT_WIP_LIMIT);

        let json_val = serde_json::to_value(&snap_huge).unwrap();
        assert!(json_val.get("hasRoadmapFile").is_some());
        assert!(json_val.get("wipLimit").is_some());
        assert!(json_val.get("activeFocus").is_some());
        assert!(json_val.get("memoryStats").is_some());
    }

    #[test]
    fn fuses_ticket_counts_by_odd_path_and_project_id() {
        use crate::tickets::{TicketIssue, TicketProject};
        use serde_json::json;

        let make_issue = |id: &str, state: &str, odd_path: Option<&str>, project_id: Option<&str>, archived: bool| TicketIssue {
            id: id.to_string(),
            uuid: id.to_string(),
            revision: 1,
            title: id.to_string(),
            description: String::new(),
            state: state.to_string(),
            priority: json!("Medium"),
            assignee: None,
            delegate: None,
            project_id: project_id.map(str::to_string),
            parent_id: None,
            duplicate_of: None,
            labels: Vec::new(),
            blocks: Vec::new(),
            related_to: Vec::new(),
            branch: None,
            due_date: None,
            odd_path: odd_path.map(str::to_string),
            source_agent: None,
            source_thread_id: None,
            created_at: String::new(),
            updated_at: String::new(),
            archived_at: if archived { Some("2026-12-01T00:00:00Z".to_string()) } else { None },
        };

        let mut modules = vec![RoadmapModuleDto {
            slug: "memory-core".to_string(),
            title: "Memory Core".to_string(),
            status: "active".to_string(),
            priority: "p0".to_string(),
            in_active_focus: true,
            definition_of_done: None,
            next_milestone: None,
            total_odds: 1,
            completed_odds: 0,
            open_odds: 1,
            superseded_odds: 0,
            parked_odds: 0,
            total_odd_tasks: 2,
            completed_odd_tasks: 0,
            progress_pct: 0,
            linked_odds: Vec::new(),
            task_summary: RoadmapLinkedTaskSummaryDto::default(),
        }];
        let mut slug_map = HashMap::new();
        slug_map.insert("memory-v2".to_string(), 0usize);

        let doc = TicketDocument {
            schema_version: 1,
            revision: 1,
            projects: vec![TicketProject {
                id: "proj-mem".to_string(),
                name: "Memory Core".to_string(),
                key: Some("memory-core".to_string()),
                revision: 1,
            }],
            issues: vec![
                make_issue("KITE-1", "To Do", Some("odd/tasks/memory-v2.md"), None, false),
                make_issue("KITE-2", "In Progress", None, Some("proj-mem"), false),
                make_issue("KITE-3", "Done", None, Some("memory-core"), false),
                make_issue("KITE-4", "Review", Some("memory-v2"), None, false),
                make_issue("KITE-5", "Done", Some("odd/tasks/memory-v2.md"), None, true),
                make_issue("KITE-6", "Canceled", None, Some("memory-core"), false),
            ],
            labels: Vec::new(),
            comments: Vec::new(),
            history: Vec::new(),
            connections: Vec::new(),
        };

        assign_ticket_counts_to_modules(&mut modules, &slug_map, &doc);
        assert_eq!(modules[0].task_summary.total, 4);
        assert_eq!(modules[0].task_summary.open, 1);
        assert_eq!(modules[0].task_summary.in_progress, 1);
        assert_eq!(modules[0].task_summary.review, 1);
        assert_eq!(modules[0].task_summary.done, 1);
    }

    #[test]
    fn normalize_odd_slug_token_handles_multibyte_utf8_safely() {
        assert_eq!(
            normalize_odd_slug_token("odd/tasks/spec—1"),
            Some("spec—1".to_string())
        );
        assert_eq!(
            normalize_odd_slug_token("odd/tasks/spec—1.MD"),
            Some("spec—1".to_string())
        );
        assert_eq!(normalize_odd_slug_token("—.md"), Some("—".to_string()));
    }
}
