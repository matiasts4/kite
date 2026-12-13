//! Persisted per-agent Intent Backlog & Evidence-Backed Mandate Proposals (Agents v5 S4).
//!
//! - Seeded from concrete repo signals (failing checks, open ODD tasks, ROADMAP focus,
//!   recent builder corrections, dirty drift) with verifiable evidence.
//! - Scored deterministically by `impact / effort / confidence`.
//! - Small/reversible items within free-lane limits route directly to S1 act-first worktree
//!   execution (`ActFirstWorktree`); oversized or non-reversible items (>1 ODD task or >400 lines
//!   or >30 min or exceeding free-lane budget) route to structured Mandate Proposals
//!   (`MandateProposal`) in Decisions (`Needs You`).
//! - Dismissals are persisted semantically so rejected themes do not return.

use crate::agent_mind::utils::{ensure_agent_id, prepare_file, read_regular};
use crate::agent_suggestions::{
    is_semantically_similar_title, load_suggestions_store_at, normalize_suggestion_title,
    record_dismissed_title_at, suggestion_topic_tokens,
};
use crate::mandates::{
    classify_work_lane_with_usage, propose_mandate_with_conn, CreateMandateInput,
    FreeLaneBudgetConfig, FreeLaneDailySpend, MandateRecord, WorkLane,
    WorkLaneClassificationInput,
};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_INTENT_BACKLOG_ITEMS: usize = 100;
pub const MAX_DISMISSED_THEMES: usize = 250;

static BACKLOG_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn backlog_lock() -> &'static Mutex<()> {
    BACKLOG_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntentRoute {
    /// Small/reversible item within free-lane budget -> S1 act-first worktree execution.
    ActFirstWorktree,
    /// Large or non-reversible item (>1 ODD task, >400 lines, or over budget) -> Mandate Proposal.
    MandateProposal,
}

impl IntentRoute {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ActFirstWorktree => "act_first_worktree",
            Self::MandateProposal => "mandate_proposal",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IntentBacklogItem {
    pub id: String,
    pub agent_id: String,
    pub title: String,
    pub summary: String,
    /// `"failing_check" | "open_odd_task" | "roadmap_focus" | "builder_correction" | "dirty_drift" | "agent"`
    pub source_signal: String,
    #[serde(default)]
    pub evidence: Vec<String>,
    pub impact: f32,
    pub effort: f32,
    pub confidence: f32,
    pub score: f32,
    #[serde(default = "default_one_u32")]
    pub estimated_odd_tasks: u32,
    #[serde(default = "default_estimated_lines")]
    pub estimated_lines: u32,
    #[serde(default = "default_estimated_minutes")]
    pub estimated_minutes: u32,
    #[serde(default = "default_estimated_tokens")]
    pub estimated_tokens: u64,
    #[serde(default = "default_estimated_cost_usd")]
    pub estimated_cost_usd: f64,
    #[serde(default = "default_true")]
    pub reversible: bool,
    pub route: IntentRoute,
    /// `"queued" | "routed_worktree" | "proposed_mandate" | "completed" | "dismissed"`
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_odd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_mandate_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_needs_you_item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub steering_boost: f32,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dismissed_at_unix_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dismiss_reason: Option<String>,
}

fn default_one_u32() -> u32 {
    1
}

fn default_estimated_lines() -> u32 {
    80
}

fn default_estimated_minutes() -> u32 {
    15
}

fn default_estimated_tokens() -> u64 {
    25_000
}

fn default_estimated_cost_usd() -> f64 {
    0.25
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DismissedThemeRecord {
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub topic_tokens: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub dismissed_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct IntentBacklogStore {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub items: Vec<IntentBacklogItem>,
    #[serde(default)]
    pub dismissed_themes: Vec<DismissedThemeRecord>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone)]
pub struct NewIntentInput {
    pub title: String,
    pub summary: String,
    pub source_signal: String,
    pub evidence: Vec<String>,
    pub impact: f32,
    pub effort: f32,
    pub confidence: f32,
    pub estimated_odd_tasks: u32,
    pub estimated_lines: u32,
    pub estimated_minutes: u32,
    pub estimated_tokens: u64,
    pub estimated_cost_usd: f64,
    pub reversible: bool,
    pub linked_odd: Option<String>,
    pub workspace_id: Option<String>,
}

impl Default for NewIntentInput {
    fn default() -> Self {
        Self {
            title: String::new(),
            summary: String::new(),
            source_signal: "agent".to_string(),
            evidence: Vec::new(),
            impact: 0.7,
            effort: 0.3,
            confidence: 0.8,
            estimated_odd_tasks: 1,
            estimated_lines: 80,
            estimated_minutes: 15,
            estimated_tokens: 25_000,
            estimated_cost_usd: 0.25,
            reversible: true,
            linked_odd: None,
            workspace_id: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum UpsertIntentOutcome {
    Created(IntentBacklogItem),
    Updated(IntentBacklogItem),
    SuppressedDismissed { matched_theme: String },
    RejectedNoEvidence,
}

#[derive(Debug, Clone, PartialEq)]
pub enum IntentRoutingOutcome {
    ActFirstWorktree {
        item: IntentBacklogItem,
        reason: String,
    },
    MandateProposal {
        item: IntentBacklogItem,
        mandate: Option<MandateRecord>,
        needs_you_item_id: Option<String>,
        reason: String,
    },
}

#[derive(Debug, Clone, Default)]
pub struct RepoSignalBundle {
    pub workspace_id: Option<String>,
    pub failing_checks: Vec<(String, String)>,
    pub dirty_paths: Vec<String>,
    pub builder_corrections: Vec<String>,
}

pub fn intent_backlog_path(root: &Path, agent_id: &str) -> Result<PathBuf, String> {
    ensure_agent_id(agent_id).map_err(|e| e.message)?;
    Ok(root.join(agent_id).join("intent-backlog.json"))
}

fn load_store_unlocked(root: &Path, agent_id: &str) -> IntentBacklogStore {
    let Ok(path) = intent_backlog_path(root, agent_id) else {
        return IntentBacklogStore::default();
    };
    match read_regular(&path) {
        Ok(Some(bytes)) => serde_json::from_slice::<IntentBacklogStore>(&bytes).unwrap_or_default(),
        _ => IntentBacklogStore::default(),
    }
}

fn save_store_unlocked(
    root: &Path,
    agent_id: &str,
    store: &IntentBacklogStore,
) -> Result<(), String> {
    let path = intent_backlog_path(root, agent_id)?;
    prepare_file(root, &path).map_err(|e| e.message)?;
    let encoded = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("Failed to serialize intent backlog: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, &encoded).map_err(|e| format!("Failed to write intent backlog temp: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Failed to persist intent backlog: {e}")
        })?;
    }
    Ok(())
}

/// Computes deterministic priority score from `impact`, `effort`, `confidence`, and optional steering boost.
pub fn compute_intent_score(impact: f32, effort: f32, confidence: f32, steering_boost: f32) -> f32 {
    let imp = impact.clamp(0.0, 1.0);
    let eff = effort.clamp(0.0, 1.0);
    let conf = confidence.clamp(0.0, 1.0);
    let raw = ((imp * 0.55 + conf * 0.45) / (0.35 + eff * 0.65)) + steering_boost.clamp(-0.5, 0.5);
    (raw.clamp(0.0, 3.0) * 1000.0).round() / 1000.0
}

/// Classifies an intent item using the canonical `mandates` free-lane rules.
pub fn classify_intent_route(
    odd_task_count: u32,
    estimated_lines: u32,
    estimated_minutes: u32,
    estimated_tokens: u64,
    estimated_cost_usd: f64,
    reversible: bool,
    budget: &FreeLaneBudgetConfig,
    usage: &FreeLaneDailySpend,
) -> (IntentRoute, String) {
    let input = WorkLaneClassificationInput {
        origin: "agent".to_string(),
        odd_task_count,
        estimated_lines,
        estimated_minutes,
        estimated_tokens,
        estimated_cost_usd,
        reversible,
        housekeeping: true,
    };
    let decision = classify_work_lane_with_usage(&input, budget, usage);
    match decision.lane {
        WorkLane::Free | WorkLane::Builder => (IntentRoute::ActFirstWorktree, decision.reason),
        WorkLane::Proposal => (IntentRoute::MandateProposal, decision.reason),
    }
}

fn is_theme_semantically_similar(
    candidate_title: &str,
    candidate_summary: &str,
    theme: &DismissedThemeRecord,
) -> bool {
    if is_semantically_similar_title(candidate_title, &theme.title) {
        return true;
    }
    let combined = format!("{candidate_title} {candidate_summary}");
    let cand_tokens = suggestion_topic_tokens(&combined);
    if cand_tokens.len() < 2 || theme.topic_tokens.len() < 2 {
        return false;
    }
    let theme_set: std::collections::HashSet<&str> =
        theme.topic_tokens.iter().map(String::as_str).collect();
    let intersection = cand_tokens
        .iter()
        .filter(|tok| theme_set.contains(tok.as_str()))
        .count();
    if intersection < 2 {
        return false;
    }
    let union = cand_tokens.len() + theme_set.len() - intersection;
    union > 0 && (intersection as f64 / union as f64) >= 0.45
}

fn find_matching_dismissed_theme(
    root: &Path,
    agent_id: &str,
    store: &IntentBacklogStore,
    title: &str,
    summary: &str,
) -> Option<String> {
    if let Some(found) = store
        .dismissed_themes
        .iter()
        .find(|t| is_theme_semantically_similar(title, summary, t))
    {
        return Some(found.title.clone());
    }
    // Cross-check dismissed suggestions so rejected themes never resurface across stores.
    let suggestions = load_suggestions_store_at(root, agent_id);
    suggestions
        .dismissed_titles
        .into_iter()
        .find(|dismissed| is_semantically_similar_title(dismissed, title))
}

/// Checks whether a candidate theme has already been semantically dismissed for `agent_id`.
pub fn is_theme_dismissed_at(root: &Path, agent_id: &str, title: &str, summary: &str) -> bool {
    let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = load_store_unlocked(root, agent_id);
    find_matching_dismissed_theme(root, agent_id, &store, title, summary).is_some()
}

pub fn load_intent_backlog_at(root: &Path, agent_id: &str) -> IntentBacklogStore {
    let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_store_unlocked(root, agent_id)
}

/// Inserts or updates a scored intent item in `<root>/<agent_id>/intent-backlog.json`.
pub fn upsert_intent_backlog_item_at(
    root: &Path,
    agent_id: &str,
    input: NewIntentInput,
    budget: &FreeLaneBudgetConfig,
    usage: &FreeLaneDailySpend,
) -> Result<UpsertIntentOutcome, String> {
    ensure_agent_id(agent_id).map_err(|e| e.message)?;
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("Intent title is required.".to_string());
    }
    let clean_evidence: Vec<String> = input
        .evidence
        .into_iter()
        .map(|e| e.trim().to_string())
        .filter(|e| !e.is_empty())
        .take(10)
        .collect();
    if clean_evidence.is_empty() {
        return Ok(UpsertIntentOutcome::RejectedNoEvidence);
    }
    let summary = input.summary.trim().to_string();
    let (route, _) = classify_intent_route(
        input.estimated_odd_tasks,
        input.estimated_lines,
        input.estimated_minutes,
        input.estimated_tokens,
        input.estimated_cost_usd,
        input.reversible,
        budget,
        usage,
    );

    let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(root, agent_id);

    if let Some(matched) = find_matching_dismissed_theme(root, agent_id, &store, &title, &summary) {
        return Ok(UpsertIntentOutcome::SuppressedDismissed {
            matched_theme: matched,
        });
    }

    let now = now_unix_ms();
    let norm_title = normalize_suggestion_title(&title);
    if let Some(existing) = store.items.iter_mut().find(|item| {
        item.status != "dismissed"
            && item.status != "completed"
            && (normalize_suggestion_title(&item.title) == norm_title
                || is_semantically_similar_title(&item.title, &title))
    }) {
        existing.summary = if summary.is_empty() {
            existing.summary.clone()
        } else {
            summary
        };
        for ev in clean_evidence {
            if !existing.evidence.iter().any(|e| e == &ev) {
                existing.evidence.push(ev);
            }
        }
        existing.impact = input.impact.clamp(0.0, 1.0);
        existing.effort = input.effort.clamp(0.0, 1.0);
        existing.confidence = input.confidence.clamp(0.0, 1.0);
        existing.estimated_odd_tasks = input.estimated_odd_tasks;
        existing.estimated_lines = input.estimated_lines;
        existing.estimated_minutes = input.estimated_minutes;
        existing.estimated_tokens = input.estimated_tokens;
        existing.estimated_cost_usd = input.estimated_cost_usd.max(0.0);
        existing.reversible = input.reversible;
        existing.route = route;
        existing.score = compute_intent_score(
            existing.impact,
            existing.effort,
            existing.confidence,
            existing.steering_boost,
        );
        existing.updated_at_unix_ms = now;
        let cloned = existing.clone();
        sort_and_trim_backlog(&mut store);
        save_store_unlocked(root, agent_id, &store)?;
        return Ok(UpsertIntentOutcome::Updated(cloned));
    }

    let impact = input.impact.clamp(0.0, 1.0);
    let effort = input.effort.clamp(0.0, 1.0);
    let confidence = input.confidence.clamp(0.0, 1.0);
    let item = IntentBacklogItem {
        id: format!("intent-{}", Uuid::new_v4().simple()),
        agent_id: agent_id.to_string(),
        title,
        summary,
        source_signal: input.source_signal.trim().to_string(),
        evidence: clean_evidence,
        impact,
        effort,
        confidence,
        score: compute_intent_score(impact, effort, confidence, 0.0),
        estimated_odd_tasks: input.estimated_odd_tasks,
        estimated_lines: input.estimated_lines,
        estimated_minutes: input.estimated_minutes,
        estimated_tokens: input.estimated_tokens,
        estimated_cost_usd: input.estimated_cost_usd.max(0.0),
        reversible: input.reversible,
        route,
        status: "queued".to_string(),
        linked_odd: input.linked_odd,
        linked_mandate_id: None,
        linked_needs_you_item_id: None,
        workspace_id: input.workspace_id,
        steering_boost: 0.0,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
        dismissed_at_unix_ms: None,
        dismiss_reason: None,
    };
    store.items.push(item.clone());
    sort_and_trim_backlog(&mut store);
    save_store_unlocked(root, agent_id, &store)?;
    Ok(UpsertIntentOutcome::Created(item))
}

fn sort_and_trim_backlog(store: &mut IntentBacklogStore) {
    store.items.sort_by(|a, b| {
        let rank = |s: &str| match s {
            "queued" => 0u8,
            "routed_worktree" | "proposed_mandate" => 1,
            "completed" => 2,
            _ => 3,
        };
        rank(&a.status)
            .cmp(&rank(&b.status))
            .then_with(|| {
                b.score
                    .partial_cmp(&a.score)
                    .unwrap_or(std::cmp::Ordering::Equal)
            })
            .then_with(|| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms))
    });
    if store.items.len() > MAX_INTENT_BACKLOG_ITEMS {
        store.items.truncate(MAX_INTENT_BACKLOG_ITEMS);
    }
}

/// Dismisses an intent backlog item and persists its semantic theme across both
/// `intent-backlog.json` and `suggestions.json` so rejected themes never return.
pub fn dismiss_intent_backlog_item_at(
    root: &Path,
    agent_id: &str,
    item_id: &str,
    reason: Option<&str>,
) -> Result<IntentBacklogItem, String> {
    ensure_agent_id(agent_id).map_err(|e| e.message)?;
    let (dismissed_item, theme_title) = {
        let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_store_unlocked(root, agent_id);
        let now = now_unix_ms();
        let Some(item) = store.items.iter_mut().find(|i| i.id == item_id) else {
            return Err(format!("Intent backlog item '{item_id}' not found."));
        };
        item.status = "dismissed".to_string();
        item.dismissed_at_unix_ms = Some(now);
        item.dismiss_reason = reason
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        item.updated_at_unix_ms = now;
        let cloned = item.clone();
        let combined = format!("{} {}", cloned.title, cloned.summary);
        let mut tokens: Vec<String> = suggestion_topic_tokens(&combined).into_iter().collect();
        tokens.sort();
        store.dismissed_themes.insert(
            0,
            DismissedThemeRecord {
                title: cloned.title.clone(),
                summary: cloned.summary.clone(),
                topic_tokens: tokens,
                reason: cloned.dismiss_reason.clone(),
                dismissed_at_unix_ms: now,
            },
        );
        if store.dismissed_themes.len() > MAX_DISMISSED_THEMES {
            store.dismissed_themes.truncate(MAX_DISMISSED_THEMES);
        }
        sort_and_trim_backlog(&mut store);
        save_store_unlocked(root, agent_id, &store)?;
        (cloned, item_id.to_string())
    };
    let _ = theme_title;
    let _ = record_dismissed_title_at(root, agent_id, &dismissed_item.title);
    Ok(dismissed_item)
}

/// Applies builder steering feedback (e.g. from Daily Brief S5) to boost or demote matching backlog items.
pub fn apply_steering_boost_at(
    root: &Path,
    agent_id: &str,
    topic_query: &str,
    delta: f32,
) -> Result<usize, String> {
    ensure_agent_id(agent_id).map_err(|e| e.message)?;
    let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(root, agent_id);
    let mut touched = 0usize;
    let now = now_unix_ms();
    for item in &mut store.items {
        if item.status == "queued"
            && (is_semantically_similar_title(&item.title, topic_query)
                || item
                    .title
                    .to_ascii_lowercase()
                    .contains(&topic_query.trim().to_ascii_lowercase()))
        {
            item.steering_boost = (item.steering_boost + delta).clamp(-0.5, 0.5);
            item.score = compute_intent_score(
                item.impact,
                item.effort,
                item.confidence,
                item.steering_boost,
            );
            item.updated_at_unix_ms = now;
            touched += 1;
        }
    }
    if touched > 0 {
        sort_and_trim_backlog(&mut store);
        save_store_unlocked(root, agent_id, &store)?;
    }
    Ok(touched)
}

/// Routes a queued intent item either into S1 act-first worktree execution (small/reversible
/// within free-lane budget) or into a structured Mandate Proposal + `Needs You` decision item.
pub fn route_intent_backlog_item_at(
    root: &Path,
    mandate_conn: Option<&Connection>,
    agent_id: &str,
    item_id: &str,
    budget: &FreeLaneBudgetConfig,
    usage: &FreeLaneDailySpend,
) -> Result<IntentRoutingOutcome, String> {
    ensure_agent_id(agent_id).map_err(|e| e.message)?;
    let snapshot = {
        let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
        let store = load_store_unlocked(root, agent_id);
        store
            .items
            .into_iter()
            .find(|i| i.id == item_id)
            .ok_or_else(|| format!("Intent backlog item '{item_id}' not found."))?
    };

    let (route, reason) = classify_intent_route(
        snapshot.estimated_odd_tasks,
        snapshot.estimated_lines,
        snapshot.estimated_minutes,
        snapshot.estimated_tokens,
        snapshot.estimated_cost_usd,
        snapshot.reversible,
        budget,
        usage,
    );

    let now = now_unix_ms();
    match route {
        IntentRoute::ActFirstWorktree => {
            let updated = {
                let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
                let mut store = load_store_unlocked(root, agent_id);
                let item = store
                    .items
                    .iter_mut()
                    .find(|i| i.id == item_id)
                    .ok_or_else(|| format!("Intent backlog item '{item_id}' not found."))?;
                item.route = IntentRoute::ActFirstWorktree;
                item.status = "routed_worktree".to_string();
                item.updated_at_unix_ms = now;
                let cloned = item.clone();
                sort_and_trim_backlog(&mut store);
                save_store_unlocked(root, agent_id, &store)?;
                cloned
            };
            Ok(IntentRoutingOutcome::ActFirstWorktree {
                item: updated,
                reason,
            })
        }
        IntentRoute::MandateProposal => {
            let evidence_md = snapshot
                .evidence
                .iter()
                .map(|e| format!("- {e}"))
                .collect::<Vec<_>>()
                .join("\n");
            let scope = format!(
                "{}\n\nEvidence:\n{}",
                if snapshot.summary.is_empty() {
                    &snapshot.title
                } else {
                    &snapshot.summary
                },
                evidence_md
            );
            let created_mandate = if let Some(conn) = mandate_conn {
                Some(propose_mandate_with_conn(
                    conn,
                    CreateMandateInput {
                        title: snapshot.title.clone(),
                        scope: scope.clone(),
                        lane: Some(WorkLane::Proposal),
                        origin: Some("agent".to_string()),
                        linked_odd: snapshot.linked_odd.clone(),
                        budget_tokens: Some(snapshot.estimated_tokens.max(100_000)),
                        budget_minutes: Some(u64::from(snapshot.estimated_minutes).max(30)),
                        budget_usd: Some(snapshot.estimated_cost_usd.max(1.0)),
                        host: Some("local".to_string()),
                        worktree_path: None,
                        worktree_branch: None,
                        estimated_cost_usd: Some(snapshot.estimated_cost_usd),
                        estimated_tokens: Some(snapshot.estimated_tokens),
                        estimated_minutes: Some(u64::from(snapshot.estimated_minutes)),
                        estimated_lines: Some(snapshot.estimated_lines),
                        odd_task_count: Some(snapshot.estimated_odd_tasks),
                        reversible: Some(snapshot.reversible),
                        housekeeping: Some(true),
                        proposed_by_agent_id: Some(agent_id.to_string()),
                        approved_by: None,
                    },
                    now,
                )?)
            } else {
                None
            };

            let needs_you_payload = json!({
                "agentId": agent_id,
                "title": format!("Mandate Proposal: {}", snapshot.title),
                "description": format!(
                    "{scope}\n\nRouting reason: {reason}\nEstimated scope: {} ODD task(s), ~{} lines, ~{} min, ~{} tokens (~${:.2}).",
                    snapshot.estimated_odd_tasks,
                    snapshot.estimated_lines,
                    snapshot.estimated_minutes,
                    snapshot.estimated_tokens,
                    snapshot.estimated_cost_usd
                ),
                "status": "needs_you",
                "kind": "decision",
                "source": "intent_backlog_mandate_proposal",
                "question": format!("Approve mandate '{}' (~{} lines, ~${:.2})?", snapshot.title, snapshot.estimated_lines, snapshot.estimated_cost_usd),
                "options": [
                    { "id": "approve_mandate", "label": "Approve & Run Mandate", "description": "Authorize execution in an isolated worktree." },
                    { "id": "dismiss_theme", "label": "Dismiss Theme", "description": "Reject and remember semantically so this theme does not return." }
                ]
            });
            let needs_you_item_id =
                crate::agent_items::create_agent_work_item_at(root, &needs_you_payload)
                    .ok()
                    .and_then(|v| {
                        v.pointer("/item/id")
                            .and_then(Value::as_str)
                            .map(str::to_string)
                    });

            let updated = {
                let _guard = backlog_lock().lock().unwrap_or_else(|e| e.into_inner());
                let mut store = load_store_unlocked(root, agent_id);
                let item = store
                    .items
                    .iter_mut()
                    .find(|i| i.id == item_id)
                    .ok_or_else(|| format!("Intent backlog item '{item_id}' not found."))?;
                item.route = IntentRoute::MandateProposal;
                item.status = "proposed_mandate".to_string();
                item.linked_mandate_id = created_mandate.as_ref().map(|m| m.id.clone());
                item.linked_needs_you_item_id = needs_you_item_id.clone();
                item.updated_at_unix_ms = now;
                let cloned = item.clone();
                sort_and_trim_backlog(&mut store);
                save_store_unlocked(root, agent_id, &store)?;
                cloned
            };

            Ok(IntentRoutingOutcome::MandateProposal {
                item: updated,
                mandate: created_mandate,
                needs_you_item_id,
                reason,
            })
        }
    }
}

/// Seeds concrete Intent Backlog entries from workspace repo signals (open ODD tasks,
/// `ROADMAP.md` focus items, failing checks, dirty drift, and builder corrections).
pub fn seed_intent_backlog_from_workspace_at(
    root: &Path,
    agent_id: &str,
    workspace_dir: &Path,
    signals: &RepoSignalBundle,
    budget: &FreeLaneBudgetConfig,
    usage: &FreeLaneDailySpend,
) -> Result<Vec<UpsertIntentOutcome>, String> {
    let mut outcomes = Vec::new();

    // 1. Failing checks -> high impact, high confidence, small act-first fix
    for (check_cmd, err_summary) in &signals.failing_checks {
        if check_cmd.trim().is_empty() {
            continue;
        }
        outcomes.push(upsert_intent_backlog_item_at(
            root,
            agent_id,
            NewIntentInput {
                title: format!("Fix failing check: {}", check_cmd.trim()),
                summary: err_summary.trim().chars().take(280).collect(),
                source_signal: "failing_check".to_string(),
                evidence: vec![format!("cmd: {}", check_cmd.trim())],
                impact: 0.92,
                effort: 0.25,
                confidence: 0.95,
                estimated_odd_tasks: 1,
                estimated_lines: 120,
                estimated_minutes: 15,
                estimated_tokens: 30_000,
                estimated_cost_usd: 0.30,
                reversible: true,
                linked_odd: None,
                workspace_id: signals.workspace_id.clone(),
            },
            budget,
            usage,
        )?);
    }

    // 2. Open ODD tasks under odd/tasks/*.md
    let odd_dir = workspace_dir.join("odd").join("tasks");
    if odd_dir.is_dir() {
        if let Ok(entries) = fs::read_dir(&odd_dir) {
            let mut paths: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("md"))
                .collect();
            paths.sort();
            for path in paths.into_iter().take(12) {
                let Ok(content) = fs::read_to_string(&path) else {
                    continue;
                };
                let rel = path
                    .strip_prefix(workspace_dir)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                for line in content.lines() {
                    let trimmed = line.trim();
                    if let Some(rest) = trimmed.strip_prefix("- [ ] ") {
                        let clean: String = rest.trim().chars().take(140).collect();
                        if clean.is_empty() {
                            continue;
                        }
                        outcomes.push(upsert_intent_backlog_item_at(
                            root,
                            agent_id,
                            NewIntentInput {
                                title: clean.clone(),
                                summary: format!("Open ODD task from {rel}"),
                                source_signal: "open_odd_task".to_string(),
                                evidence: vec![rel.clone()],
                                impact: 0.80,
                                effort: 0.45,
                                confidence: 0.85,
                                estimated_odd_tasks: 1,
                                estimated_lines: 220,
                                estimated_minutes: 25,
                                estimated_tokens: 45_000,
                                estimated_cost_usd: 0.45,
                                reversible: true,
                                linked_odd: Some(rel.clone()),
                                workspace_id: signals.workspace_id.clone(),
                            },
                            budget,
                            usage,
                        )?);
                        break; // at most one open task per ODD per sweep to keep signal dense
                    }
                }
            }
        }
    }

    // 3. ROADMAP.md focus items
    let roadmap_path = workspace_dir.join("ROADMAP.md");
    if roadmap_path.is_file() {
        if let Ok(content) = fs::read_to_string(&roadmap_path) {
            for line in content.lines().take(80) {
                let trimmed = line.trim();
                if let Some(rest) = trimmed.strip_prefix("- [ ] ") {
                    let clean: String = rest.trim().chars().take(140).collect();
                    if clean.is_empty() {
                        continue;
                    }
                    outcomes.push(upsert_intent_backlog_item_at(
                        root,
                        agent_id,
                        NewIntentInput {
                            title: clean,
                            summary: "Open roadmap focus item from ROADMAP.md".to_string(),
                            source_signal: "roadmap_focus".to_string(),
                            evidence: vec!["ROADMAP.md".to_string()],
                            impact: 0.85,
                            effort: 0.75,
                            confidence: 0.75,
                            estimated_odd_tasks: 2,
                            estimated_lines: 600,
                            estimated_minutes: 60,
                            estimated_tokens: 150_000,
                            estimated_cost_usd: 2.0,
                            reversible: true,
                            linked_odd: None,
                            workspace_id: signals.workspace_id.clone(),
                        },
                        budget,
                        usage,
                    )?);
                    break;
                }
            }
        }
    }

    // 4. Recent builder corrections
    for correction in signals.builder_corrections.iter().take(3) {
        let trimmed = correction.trim();
        if trimmed.is_empty() {
            continue;
        }
        let title: String = format!("Apply builder correction: {}", trimmed.chars().take(90).collect::<String>());
        outcomes.push(upsert_intent_backlog_item_at(
            root,
            agent_id,
            NewIntentInput {
                title,
                summary: trimmed.chars().take(280).collect(),
                source_signal: "builder_correction".to_string(),
                evidence: vec!["builder_correction".to_string()],
                impact: 0.88,
                effort: 0.20,
                confidence: 0.90,
                estimated_odd_tasks: 1,
                estimated_lines: 60,
                estimated_minutes: 10,
                estimated_tokens: 15_000,
                estimated_cost_usd: 0.15,
                reversible: true,
                linked_odd: None,
                workspace_id: signals.workspace_id.clone(),
            },
            budget,
            usage,
        )?);
    }

    // 5. Dirty drift
    if !signals.dirty_paths.is_empty() {
        let evidence: Vec<String> = signals
            .dirty_paths
            .iter()
            .map(|p| p.trim().to_string())
            .filter(|p| !p.is_empty())
            .take(5)
            .collect();
        if !evidence.is_empty() {
            outcomes.push(upsert_intent_backlog_item_at(
                root,
                agent_id,
                NewIntentInput {
                    title: format!("Reconcile dirty workspace drift ({} file(s))", evidence.len()),
                    summary: format!("Uncommitted changes detected in: {}", evidence.join(", ")),
                    source_signal: "dirty_drift".to_string(),
                    evidence,
                    impact: 0.65,
                    effort: 0.25,
                    confidence: 0.85,
                    estimated_odd_tasks: 1,
                    estimated_lines: 100,
                    estimated_minutes: 15,
                    estimated_tokens: 20_000,
                    estimated_cost_usd: 0.20,
                    reversible: true,
                    linked_odd: None,
                    workspace_id: signals.workspace_id.clone(),
                },
                budget,
                usage,
            )?);
        }
    }

    Ok(outcomes)
}

/// Renders the compact volatile prompt section for the agent's top queued Intent Backlog items.
pub fn render_intent_backlog_section_at(
    root: &Path,
    agent_id: &str,
    max_items: usize,
    max_chars: usize,
) -> String {
    if max_items == 0 || max_chars == 0 {
        return String::new();
    }
    let store = load_intent_backlog_at(root, agent_id);
    let active: Vec<&IntentBacklogItem> = store
        .items
        .iter()
        .filter(|i| matches!(i.status.as_str(), "queued" | "routed_worktree"))
        .take(max_items)
        .collect();
    if active.is_empty() {
        return String::new();
    }
    let mut out = String::from("## Intent Backlog (Scored Repo Signals)\n\n");
    out.push_str("Execute small reversible `act_first_worktree` items directly in isolated worktrees; propose large `mandate_proposal` items in Decisions (`Needs You`):\n\n");
    for item in active {
        let ev = item
            .evidence
            .first()
            .map(String::as_str)
            .unwrap_or("repo");
        let line = format!(
            "- **{}** [route: `{}`, score: {:.2}, signal: `{}`, evidence: `{}`]\n",
            item.title,
            item.route.as_str(),
            item.score,
            item.source_signal,
            ev
        );
        if out.chars().count() + line.chars().count() + 1 > max_chars {
            break;
        }
        out.push_str(&line);
    }
    out.push('\n');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mandates::ensure_mandates_schema;

    #[test]
    fn intent_backlog_persists_routes_small_vs_mandate_and_remembers_dismissed_themes() {
        let root = std::env::temp_dir().join(format!("kite-intent-backlog-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        let budget = FreeLaneBudgetConfig::default();
        let usage = FreeLaneDailySpend::default();

        // 1. Item without verifiable evidence is rejected
        let no_ev = upsert_intent_backlog_item_at(
            &root,
            &aid,
            NewIntentInput {
                title: "Vague refactor".to_string(),
                evidence: vec![],
                ..Default::default()
            },
            &budget,
            &usage,
        )
        .unwrap();
        assert_eq!(no_ev, UpsertIntentOutcome::RejectedNoEvidence);

        // 2. Small reversible item routes to ActFirstWorktree
        let small = match upsert_intent_backlog_item_at(
            &root,
            &aid,
            NewIntentInput {
                title: "Fix lint warning in routines.rs".to_string(),
                summary: "Remove unused variable warning in routines.rs:412".to_string(),
                source_signal: "failing_check".to_string(),
                evidence: vec!["src-tauri/src/routines.rs:412".to_string()],
                impact: 0.85,
                effort: 0.2,
                confidence: 0.95,
                estimated_odd_tasks: 1,
                estimated_lines: 25,
                estimated_minutes: 10,
                estimated_tokens: 15_000,
                estimated_cost_usd: 0.15,
                reversible: true,
                linked_odd: None,
                workspace_id: None,
            },
            &budget,
            &usage,
        )
        .unwrap()
        {
            UpsertIntentOutcome::Created(item) => item,
            other => panic!("Expected Created small item, got {other:?}"),
        };
        assert_eq!(small.route, IntentRoute::ActFirstWorktree);

        // 3. Large item (>400 lines / >1 ODD task) routes to MandateProposal and creates a real Mandate
        let large = match upsert_intent_backlog_item_at(
            &root,
            &aid,
            NewIntentInput {
                title: "Rewrite multi-host scheduler architecture".to_string(),
                summary: "Span 3 ODD tasks and 900 authored lines across remote scheduler".to_string(),
                source_signal: "roadmap_focus".to_string(),
                evidence: vec!["ROADMAP.md".to_string(), "odd/tasks/remote-always-on-agent-host.md".to_string()],
                impact: 0.9,
                effort: 0.85,
                confidence: 0.8,
                estimated_odd_tasks: 3,
                estimated_lines: 900,
                estimated_minutes: 90,
                estimated_tokens: 250_000,
                estimated_cost_usd: 3.5,
                reversible: true,
                linked_odd: Some("odd/tasks/remote-always-on-agent-host.md".to_string()),
                workspace_id: None,
            },
            &budget,
            &usage,
        )
        .unwrap()
        {
            UpsertIntentOutcome::Created(item) => item,
            other => panic!("Expected Created large item, got {other:?}"),
        };
        assert_eq!(large.route, IntentRoute::MandateProposal);

        // Route both items with an in-memory mandates DB
        let conn = Connection::open_in_memory().unwrap();
        ensure_mandates_schema(&conn).unwrap();

        let small_routed = route_intent_backlog_item_at(
            &root,
            Some(&conn),
            &aid,
            &small.id,
            &budget,
            &usage,
        )
        .unwrap();
        assert!(matches!(
            small_routed,
            IntentRoutingOutcome::ActFirstWorktree { ref item, .. } if item.status == "routed_worktree"
        ));

        let large_routed = route_intent_backlog_item_at(
            &root,
            Some(&conn),
            &aid,
            &large.id,
            &budget,
            &usage,
        )
        .unwrap();
        match large_routed {
            IntentRoutingOutcome::MandateProposal {
                item,
                mandate,
                needs_you_item_id,
                ..
            } => {
                assert_eq!(item.status, "proposed_mandate");
                let m = mandate.expect("mandate created");
                assert_eq!(m.lane, WorkLane::Proposal);
                assert_eq!(item.linked_mandate_id.as_deref(), Some(m.id.as_str()));
                assert!(needs_you_item_id.is_some());
            }
            other => panic!("Expected MandateProposal, got {other:?}"),
        }

        // 4. Semantic dismissal blocks paraphrased return of rejected theme
        let to_dismiss = match upsert_intent_backlog_item_at(
            &root,
            &aid,
            NewIntentInput {
                title: "Add animated confetti theme switcher".to_string(),
                summary: "Add playful confetti animations to theme toggle".to_string(),
                source_signal: "agent".to_string(),
                evidence: vec!["src/styles.css".to_string()],
                ..Default::default()
            },
            &budget,
            &usage,
        )
        .unwrap()
        {
            UpsertIntentOutcome::Created(item) => item,
            other => panic!("Expected Created item to dismiss, got {other:?}"),
        };
        dismiss_intent_backlog_item_at(&root, &aid, &to_dismiss.id, Some("Not aligned with calm UI"))
            .unwrap();

        let retry = upsert_intent_backlog_item_at(
            &root,
            &aid,
            NewIntentInput {
                title: "Animated confetti switcher for theme toggle".to_string(),
                summary: "Add confetti animation to theme switcher".to_string(),
                source_signal: "agent".to_string(),
                evidence: vec!["src/styles.css".to_string()],
                ..Default::default()
            },
            &budget,
            &usage,
        )
        .unwrap();
        assert!(matches!(
            retry,
            UpsertIntentOutcome::SuppressedDismissed { .. }
        ));

        // 5. Prompt section renders active items cleanly
        let section = render_intent_backlog_section_at(&root, &aid, 5, 900);
        assert!(section.contains("## Intent Backlog"));
        assert!(section.contains("Fix lint warning in routines.rs"));
        assert!(!section.contains("confetti"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn seed_intent_backlog_ingests_open_odd_roadmap_failing_check_and_dirty_drift() {
        let root = std::env::temp_dir().join(format!("kite-intent-seed-{}", Uuid::new_v4()));
        let ws = root.join("workspace");
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();
        fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        fs::write(
            ws.join("odd").join("tasks").join("sample.md"),
            "# Sample\n\n## Tasks\n- [ ] **T1**: Add deterministic cache key\n",
        )
        .unwrap();
        fs::write(
            ws.join("ROADMAP.md"),
            "# Roadmap\n- [ ] Multi-region agent replication\n",
        )
        .unwrap();

        let signals = RepoSignalBundle {
            workspace_id: Some("ws-1".to_string()),
            failing_checks: vec![("cargo test autonomy_guard".to_string(), "1 failed test".to_string())],
            dirty_paths: vec!["src-tauri/src/routines.rs".to_string()],
            builder_corrections: vec!["Always run verify:ipc after adding commands".to_string()],
        };
        let outcomes = seed_intent_backlog_from_workspace_at(
            &root,
            &aid,
            &ws,
            &signals,
            &FreeLaneBudgetConfig::default(),
            &FreeLaneDailySpend::default(),
        )
        .unwrap();
        assert_eq!(outcomes.len(), 5);
        let store = load_intent_backlog_at(&root, &aid);
        assert_eq!(store.items.len(), 5);
        assert!(store.items.iter().any(|i| i.source_signal == "open_odd_task"));
        assert!(store.items.iter().any(|i| i.source_signal == "roadmap_focus" && i.route == IntentRoute::MandateProposal));
        assert!(store.items.iter().any(|i| i.source_signal == "failing_check" && i.route == IntentRoute::ActFirstWorktree));

        let _ = fs::remove_dir_all(&root);
    }
}
