use crate::agent_items::{load_items_store_at, AgentWorkItem, AgentWorkItemOption};
use crate::background_tasks::{
    cancel_reminder, create_condition_reminder, create_time_reminder, evaluate_due_reminders,
    list_reminders, parse_reminder_due_at_ms_with_offset, ReactiveReminderRecord,
};
use crate::chat::checkpoints::{recent_autonomous_actions, AutonomousActionLedgerEntry, AutonomousActionWhy};
use crate::mandates::{
    get_free_lane_budget_snapshot, list_mandates_store, FreeLaneBudgetSnapshot, MandateRecord,
    MandateStatus,
};
use crate::odd_tasks::{scan_odd_specs_at, OddLifecycleStatus};
use crate::persist::{
    agents, body, is_argos_primary_agent_id, threads, workspaces, ARGOS_PRIMARY_AGENT_ID,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

const MAX_ROUTED_PROACTIVE_ITEMS: usize = 120;
const MAX_RECENT_AUTONOMOUS_ACTIONS: usize = 80;

static ROUTED_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn routed_lock() -> &'static Mutex<()> {
    ROUTED_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn normalize_key_part(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

pub fn normalize_brief_period(raw: Option<&str>) -> &'static str {
    match raw
        .map(str::trim)
        .unwrap_or("on_demand")
        .to_ascii_lowercase()
        .as_str()
    {
        "morning" | "am" | "mañana" => "morning",
        "evening" | "pm" | "night" | "noche" | "tarde" => "evening",
        _ => "on_demand",
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoutedProactiveItem {
    pub id: String,
    pub source_agent_id: String,
    pub source_agent_name: String,
    pub kind: String,
    pub dedup_key: String,
    pub title: String,
    pub body: String,
    pub tier: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_item_id: Option<String>,
    pub count: usize,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoutedProactiveStore {
    #[serde(default)]
    pub items: Vec<RoutedProactiveItem>,
}

#[derive(Debug, Clone)]
pub struct RouteProactiveItemInput {
    pub source_agent_id: String,
    pub source_agent_name: Option<String>,
    pub kind: String,
    pub dedup_key: Option<String>,
    pub title: String,
    pub body: String,
    pub tier: String,
    pub linked_thread_id: Option<String>,
    pub linked_item_id: Option<String>,
}

fn routed_store_path(root: &Path) -> PathBuf {
    root.join(ARGOS_PRIMARY_AGENT_ID)
        .join("routed_proactive.json")
}

pub fn load_routed_proactive_store_at(root: &Path) -> RoutedProactiveStore {
    let path = routed_store_path(root);
    let Ok(raw) = fs::read_to_string(&path) else {
        return RoutedProactiveStore::default();
    };
    serde_json::from_str::<RoutedProactiveStore>(&raw).unwrap_or_default()
}

fn save_routed_proactive_store_at(root: &Path, store: &RoutedProactiveStore) -> Result<(), String> {
    let path = routed_store_path(root);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create Argos proactive directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize routed proactive store: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write routed proactive file: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, payload.as_bytes())
            .map_err(|e| format!("Failed to persist routed proactive file: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

/// Routes a proactive suggestion, notification, or completion from any agent to Argos
/// under the S2 single-voice contract, deduplicating by `(source_agent_id, normalized_key)`.
pub fn route_proactive_item_to_argos_at(
    root: &Path,
    input: RouteProactiveItemInput,
) -> Result<(RoutedProactiveItem, bool), String> {
    let source_id = input.source_agent_id.trim();
    if source_id.is_empty() {
        return Err("sourceAgentId is required.".to_string());
    }
    let clean_title = input.title.trim();
    if clean_title.is_empty() {
        return Err("title is required.".to_string());
    }
    let norm_key = normalize_key_part(
        input
            .dedup_key
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(clean_title),
    );
    let source_name = input
        .source_agent_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(source_id)
        .to_string();
    let clean_kind = input.kind.trim().to_string();
    let clean_tier = crate::notifications::NotificationTier::from_str_lossy(&input.tier)
        .as_str()
        .to_string();
    let now = now_ms();

    let _guard = routed_lock().lock().unwrap();
    let mut store = load_routed_proactive_store_at(root);

    if let Some(existing) = store.items.iter_mut().find(|entry| {
        entry.source_agent_id == source_id && entry.dedup_key == norm_key && entry.kind == clean_kind
    }) {
        existing.source_agent_name = source_name;
        existing.title = clean_title.to_string();
        existing.body = input.body.trim().to_string();
        existing.tier = clean_tier;
        if input.linked_thread_id.is_some() {
            existing.linked_thread_id = input.linked_thread_id;
        }
        if input.linked_item_id.is_some() {
            existing.linked_item_id = input.linked_item_id;
        }
        existing.count = existing.count.saturating_add(1);
        existing.updated_at_unix_ms = now;
        let out = existing.clone();
        save_routed_proactive_store_at(root, &store)?;
        return Ok((out, true));
    }

    let created = RoutedProactiveItem {
        id: format!("routed-{}", Uuid::new_v4().simple()),
        source_agent_id: source_id.to_string(),
        source_agent_name: source_name,
        kind: clean_kind,
        dedup_key: norm_key,
        title: clean_title.to_string(),
        body: input.body.trim().to_string(),
        tier: clean_tier,
        linked_thread_id: input.linked_thread_id,
        linked_item_id: input.linked_item_id,
        count: 1,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
    };
    store.items.insert(0, created.clone());
    if store.items.len() > MAX_ROUTED_PROACTIVE_ITEMS {
        store.items.truncate(MAX_ROUTED_PROACTIVE_ITEMS);
    }
    save_routed_proactive_store_at(root, &store)?;
    Ok((created, false))
}

pub fn route_proactive_item_to_argos(
    input: RouteProactiveItemInput,
) -> Result<(RoutedProactiveItem, bool), String> {
    let root = crate::agent_mind::agents_root();
    route_proactive_item_to_argos_at(&root, input)
}

pub fn list_routed_proactive_items_at(root: &Path) -> Vec<RoutedProactiveItem> {
    let _guard = routed_lock().lock().unwrap();
    load_routed_proactive_store_at(root).items
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosCompletedWorkItem {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_thread_id: Option<String>,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosAutonomousActionSummary {
    pub entry_id: String,
    pub thread_id: String,
    pub tool_name: String,
    pub action_summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_path: Option<String>,
    pub why: AutonomousActionWhy,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo_target: Option<String>,
    pub undoable: bool,
    pub undone: bool,
    pub created_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosAgentDoneGroup {
    pub agent_id: String,
    pub agent_name: String,
    pub completed_items: Vec<ArgosCompletedWorkItem>,
    pub autonomous_actions: Vec<ArgosAutonomousActionSummary>,
    pub total_done_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosReadyMandateSummary {
    pub id: String,
    pub title: String,
    pub scope: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_odd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_branch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    pub host: String,
    pub spent_usd: f64,
    pub spent_tokens: u64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosNeedsYouDecision {
    pub id: String,
    pub agent_id: String,
    pub agent_name: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub options: Vec<AgentWorkItemOption>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gate_kind: Option<String>,
    pub sensitive_modules: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_branch: Option<String>,
    pub version: u64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosPendingOddTask {
    pub slug: String,
    pub spec_title: String,
    pub relative_path: String,
    pub task_id: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosUnmergedBranch {
    pub mandate_id: String,
    pub title: String,
    pub status: String,
    pub worktree_branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree_path: Option<String>,
    pub host: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosDirtyWorkspace {
    pub workspace_id: String,
    pub workspace_name: String,
    pub branch: Option<String>,
    pub dirty_file_count: usize,
    pub sample_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosPendingConsolidated {
    pub open_odd_tasks: Vec<ArgosPendingOddTask>,
    pub open_needs_you_count: usize,
    pub unmerged_mandate_branches: Vec<ArgosUnmergedBranch>,
    pub dirty_git_workspaces: Vec<ArgosDirtyWorkspace>,
    pub total_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosCostSpentSummary {
    pub free_lane_today_usd: f64,
    pub free_lane_today_tokens: u64,
    pub free_lane_today_minutes: u64,
    pub free_lane_daily_limit_usd: f64,
    pub free_lane_exhausted: bool,
    pub mandates_spent_usd: f64,
    pub mandates_spent_tokens: u64,
    pub mandates_spent_minutes: u64,
    pub total_usd: f64,
    pub total_tokens: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ArgosBriefSnapshot {
    pub period: String,
    pub generated_at_unix_ms: i64,
    pub argos_agent_id: String,
    pub done_per_agent: Vec<ArgosAgentDoneGroup>,
    pub ready_to_review: Vec<ArgosReadyMandateSummary>,
    pub needs_you_batch: Vec<ArgosNeedsYouDecision>,
    pub pending_items: ArgosPendingConsolidated,
    pub routed_items: Vec<RoutedProactiveItem>,
    pub reminders: Vec<ReactiveReminderRecord>,
    pub cost_spent: ArgosCostSpentSummary,
}

#[derive(Debug, Clone)]
pub struct AgentBriefSource {
    pub agent_id: String,
    pub agent_name: String,
    pub items: Vec<AgentWorkItem>,
}

#[derive(Debug, Clone, Default)]
pub struct ArgosBriefInputs {
    pub period: String,
    pub now_unix_ms: i64,
    pub agent_sources: Vec<AgentBriefSource>,
    pub thread_agent_map: HashMap<String, (String, String)>,
    pub recent_actions: Vec<AutonomousActionLedgerEntry>,
    pub mandates: Vec<MandateRecord>,
    pub free_lane_budget: Option<FreeLaneBudgetSnapshot>,
    pub open_odd_tasks: Vec<ArgosPendingOddTask>,
    pub dirty_git_workspaces: Vec<ArgosDirtyWorkspace>,
    pub routed_items: Vec<RoutedProactiveItem>,
    pub reminders: Vec<ReactiveReminderRecord>,
}

fn round_usd(v: f64) -> f64 {
    if v.is_finite() && v >= 0.0 {
        (v * 10_000.0).round() / 10_000.0
    } else {
        0.0
    }
}

pub fn build_argos_brief_from_inputs(inputs: ArgosBriefInputs) -> ArgosBriefSnapshot {
    let mut name_by_id: HashMap<String, String> = HashMap::new();
    for src in &inputs.agent_sources {
        name_by_id.insert(src.agent_id.clone(), src.agent_name.clone());
    }
    name_by_id
        .entry(ARGOS_PRIMARY_AGENT_ID.to_string())
        .or_insert_with(|| "Argos".to_string());

    let mut done_groups: BTreeMap<String, ArgosAgentDoneGroup> = BTreeMap::new();
    let mut needs_you_batch: Vec<ArgosNeedsYouDecision> = Vec::new();
    let mut seen_needs_you_keys: HashSet<(String, String, String)> = HashSet::new();

    for src in &inputs.agent_sources {
        for item in &src.items {
            match item.status.as_str() {
                "done" => {
                    let group = done_groups
                        .entry(src.agent_id.clone())
                        .or_insert_with(|| ArgosAgentDoneGroup {
                            agent_id: src.agent_id.clone(),
                            agent_name: src.agent_name.clone(),
                            completed_items: Vec::new(),
                            autonomous_actions: Vec::new(),
                            total_done_count: 0,
                        });
                    group.completed_items.push(ArgosCompletedWorkItem {
                        id: item.id.clone(),
                        title: item.title.clone(),
                        linked_thread_id: item.linked_thread_id.clone(),
                        updated_at_unix_ms: item.updated_at_unix_ms,
                    });
                }
                "needs_you" => {
                    let snoozed = item
                        .snooze_until_unix_ms
                        .is_some_and(|until| until > inputs.now_unix_ms);
                    if snoozed {
                        continue;
                    }
                    let key = (
                        src.agent_id.clone(),
                        normalize_key_part(&item.title),
                        normalize_key_part(item.question.as_deref().unwrap_or("")),
                    );
                    if seen_needs_you_keys.insert(key) {
                        needs_you_batch.push(ArgosNeedsYouDecision {
                            id: item.id.clone(),
                            agent_id: src.agent_id.clone(),
                            agent_name: src.agent_name.clone(),
                            title: item.title.clone(),
                            question: item.question.clone(),
                            description: item.description.clone(),
                            options: item.options.clone(),
                            gate_kind: item.gate_kind.clone(),
                            sensitive_modules: item.sensitive_modules.clone(),
                            linked_thread_id: item.linked_thread_id.clone(),
                            worktree_branch: item.worktree_branch.clone(),
                            version: item.version,
                            updated_at_unix_ms: item.updated_at_unix_ms,
                        });
                    }
                }
                _ => {}
            }
        }
    }

    for action in &inputs.recent_actions {
        let (agent_id, agent_name) = inputs
            .thread_agent_map
            .get(&action.thread_id)
            .cloned()
            .unwrap_or_else(|| {
                (
                    ARGOS_PRIMARY_AGENT_ID.to_string(),
                    name_by_id
                        .get(ARGOS_PRIMARY_AGENT_ID)
                        .cloned()
                        .unwrap_or_else(|| "Argos".to_string()),
                )
            });
        let group = done_groups
            .entry(agent_id.clone())
            .or_insert_with(|| ArgosAgentDoneGroup {
                agent_id,
                agent_name,
                completed_items: Vec::new(),
                autonomous_actions: Vec::new(),
                total_done_count: 0,
            });
        group
            .autonomous_actions
            .push(ArgosAutonomousActionSummary {
                entry_id: action.id.clone(),
                thread_id: action.thread_id.clone(),
                tool_name: action.tool_name.clone(),
                action_summary: action.action_summary.clone(),
                target_path: action.target_path.clone(),
                why: action.why.clone(),
                checkpoint_ref: action.checkpoint_ref.clone(),
                undo_kind: action.undo_kind.clone(),
                undo_target: action.undo_target.clone(),
                undoable: action.undoable && !action.undone,
                undone: action.undone,
                created_at_unix_ms: action.created_at_unix_ms,
            });
    }

    let mut done_per_agent: Vec<ArgosAgentDoneGroup> = done_groups
        .into_values()
        .map(|mut g| {
            g.completed_items
                .sort_by(|a, b| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms));
            g.autonomous_actions
                .sort_by(|a, b| b.created_at_unix_ms.cmp(&a.created_at_unix_ms));
            g.total_done_count = g.completed_items.len() + g.autonomous_actions.len();
            g
        })
        .collect();
    done_per_agent.sort_by(|a, b| {
        let a_primary = is_argos_primary_agent_id(&a.agent_id);
        let b_primary = is_argos_primary_agent_id(&b.agent_id);
        b_primary
            .cmp(&a_primary)
            .then_with(|| b.total_done_count.cmp(&a.total_done_count))
            .then_with(|| a.agent_name.cmp(&b.agent_name))
    });

    needs_you_batch.sort_by(|a, b| {
        let a_sens = a.gate_kind.is_some() || !a.sensitive_modules.is_empty();
        let b_sens = b.gate_kind.is_some() || !b.sensitive_modules.is_empty();
        b_sens
            .cmp(&a_sens)
            .then_with(|| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms))
    });

    let mut ready_to_review: Vec<ArgosReadyMandateSummary> = Vec::new();
    let mut unmerged_mandate_branches: Vec<ArgosUnmergedBranch> = Vec::new();
    let mut mandates_spent_usd = 0.0f64;
    let mut mandates_spent_tokens = 0u64;
    let mut mandates_spent_minutes = 0u64;

    for m in &inputs.mandates {
        mandates_spent_usd += m.spent_usd.max(0.0);
        mandates_spent_tokens = mandates_spent_tokens.saturating_add(m.spent_tokens);
        mandates_spent_minutes = mandates_spent_minutes.saturating_add(m.spent_minutes);

        if m.status == MandateStatus::Ready {
            ready_to_review.push(ArgosReadyMandateSummary {
                id: m.id.clone(),
                title: m.title.clone(),
                scope: m.scope.clone(),
                linked_odd: m.linked_odd.clone(),
                worktree_branch: m.worktree_branch.clone(),
                worktree_path: m.worktree_path.clone(),
                host: m.host.clone(),
                spent_usd: round_usd(m.spent_usd),
                spent_tokens: m.spent_tokens,
                updated_at_unix_ms: m.updated_at_unix_ms,
            });
        }
        if matches!(
            m.status,
            MandateStatus::Active | MandateStatus::PausedBudget | MandateStatus::Ready
        ) {
            if let Some(ref branch) = m.worktree_branch {
                let clean_branch = branch.trim();
                if !clean_branch.is_empty() {
                    unmerged_mandate_branches.push(ArgosUnmergedBranch {
                        mandate_id: m.id.clone(),
                        title: m.title.clone(),
                        status: m.status.as_str().to_string(),
                        worktree_branch: clean_branch.to_string(),
                        worktree_path: m.worktree_path.clone(),
                        host: m.host.clone(),
                    });
                }
            }
        }
    }
    ready_to_review.sort_by(|a, b| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms));

    let open_needs_you_count = needs_you_batch.len();
    let pending_total_count = inputs.open_odd_tasks.len()
        + open_needs_you_count
        + unmerged_mandate_branches.len()
        + inputs.dirty_git_workspaces.len();

    let pending_items = ArgosPendingConsolidated {
        open_odd_tasks: inputs.open_odd_tasks,
        open_needs_you_count,
        unmerged_mandate_branches,
        dirty_git_workspaces: inputs.dirty_git_workspaces,
        total_count: pending_total_count,
    };

    let (free_usd, free_tokens, free_minutes, free_limit_usd, free_exhausted) =
        match inputs.free_lane_budget {
            Some(b) => (
                round_usd(b.today.spent_usd),
                b.today.spent_tokens,
                b.today.spent_minutes,
                round_usd(b.config.daily_usd),
                b.exhausted,
            ),
            None => (0.0, 0, 0, 0.0, false),
        };
    let clean_mandate_usd = round_usd(mandates_spent_usd);
    let cost_spent = ArgosCostSpentSummary {
        free_lane_today_usd: free_usd,
        free_lane_today_tokens: free_tokens,
        free_lane_today_minutes: free_minutes,
        free_lane_daily_limit_usd: free_limit_usd,
        free_lane_exhausted: free_exhausted,
        mandates_spent_usd: clean_mandate_usd,
        mandates_spent_tokens,
        mandates_spent_minutes,
        total_usd: round_usd(free_usd + clean_mandate_usd),
        total_tokens: free_tokens.saturating_add(mandates_spent_tokens),
    };

    // Deduplicate routed items by (source_agent_id, dedup_key, kind) preserving newest.
    let mut deduped_routed: Vec<RoutedProactiveItem> = Vec::new();
    let mut seen_routed: HashSet<(String, String, String)> = HashSet::new();
    let mut sorted_routed = inputs.routed_items;
    sorted_routed.sort_by(|a, b| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms));
    for entry in sorted_routed {
        let key = (
            entry.source_agent_id.clone(),
            normalize_key_part(&entry.dedup_key),
            entry.kind.clone(),
        );
        if seen_routed.insert(key) {
            deduped_routed.push(entry);
        }
    }

    ArgosBriefSnapshot {
        period: normalize_brief_period(Some(&inputs.period)).to_string(),
        generated_at_unix_ms: inputs.now_unix_ms,
        argos_agent_id: ARGOS_PRIMARY_AGENT_ID.to_string(),
        done_per_agent,
        ready_to_review,
        needs_you_batch,
        pending_items,
        routed_items: deduped_routed,
        reminders: inputs.reminders,
        cost_spent,
    }
}

fn collect_open_odd_tasks(cwd_opt: Option<&str>) -> Vec<ArgosPendingOddTask> {
    let snap = scan_odd_specs_at(cwd_opt, false);
    let mut open = Vec::new();
    for spec in snap.specs {
        if matches!(
            spec.lifecycle_status,
            OddLifecycleStatus::Completed | OddLifecycleStatus::Superseded | OddLifecycleStatus::Parked
        ) {
            continue;
        }
        for task in spec.tasks {
            if !task.completed {
                open.push(ArgosPendingOddTask {
                    slug: spec.slug.clone(),
                    spec_title: spec.title.clone(),
                    relative_path: spec.relative_path.clone(),
                    task_id: task.id,
                    description: task.description,
                });
            }
        }
    }
    open
}

fn collect_dirty_workspaces(workspace_id_filter: Option<&str>) -> Vec<ArgosDirtyWorkspace> {
    let ws_list = workspaces()
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    let mut dirty = Vec::new();
    for ws in ws_list {
        if let Some(filter) = workspace_id_filter.filter(|s| !s.trim().is_empty()) {
            if ws.id != filter {
                continue;
            }
        }
        let Some(ws_path) = crate::persist::workspace_path(&ws.id) else {
            continue;
        };
        let dir = Path::new(&ws_path);
        if !dir.is_dir() {
            continue;
        }
        if let Ok(changes) = crate::git::read_workspace_changes_internal(dir) {
            if !changes.files.is_empty() {
                let sample_paths = changes
                    .files
                    .iter()
                    .take(5)
                    .map(|f| f.path.clone())
                    .collect();
                dirty.push(ArgosDirtyWorkspace {
                    workspace_id: ws.id,
                    workspace_name: ws.display_name,
                    branch: changes.branch,
                    dirty_file_count: changes.files.len(),
                    sample_paths,
                });
            }
        }
    }
    dirty
}

pub fn build_argos_brief(
    period: Option<&str>,
    workspace_path: Option<&str>,
    workspace_id: Option<&str>,
) -> ArgosBriefSnapshot {
    let now = now_ms();
    let root = crate::agent_mind::agents_root();

    let agent_profiles = agents()
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();
    let mut name_map: HashMap<String, String> = HashMap::new();
    let mut agent_sources = Vec::new();
    for profile in &agent_profiles {
        name_map.insert(profile.id.clone(), profile.name.clone());
        let store = load_items_store_at(&root, &profile.id);
        agent_sources.push(AgentBriefSource {
            agent_id: profile.id.clone(),
            agent_name: profile.name.clone(),
            items: store.items,
        });
    }

    let thread_agent_map: HashMap<String, (String, String)> = threads()
        .lock()
        .map(|list| {
            list.iter()
                .filter_map(|t| {
                    let tid = t.get("id").and_then(Value::as_str)?.trim().to_string();
                    let pid = t
                        .get("profileId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or(ARGOS_PRIMARY_AGENT_ID)
                        .to_string();
                    let pname = name_map
                        .get(&pid)
                        .cloned()
                        .unwrap_or_else(|| {
                            if is_argos_primary_agent_id(&pid) {
                                "Argos".to_string()
                            } else {
                                pid.clone()
                            }
                        });
                    Some((tid, (pid, pname)))
                })
                .collect()
        })
        .unwrap_or_default();

    let recent_actions = recent_autonomous_actions(MAX_RECENT_AUTONOMOUS_ACTIONS, false);
    let mandates = list_mandates_store(None).unwrap_or_default();
    let free_lane_budget = get_free_lane_budget_snapshot().ok();

    let effective_cwd = workspace_path
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            workspace_id
                .and_then(crate::persist::workspace_path)
                .filter(|s| !s.trim().is_empty())
        })
        .or_else(|| {
            workspaces().lock().ok().and_then(|list| {
                list.first()
                    .and_then(|w| crate::persist::workspace_path(&w.id))
                    .filter(|p| !p.trim().is_empty())
            })
        });

    let open_odd_tasks = collect_open_odd_tasks(effective_cwd.as_deref());
    let dirty_git_workspaces = collect_dirty_workspaces(workspace_id);
    let routed_items = list_routed_proactive_items_at(&root);
    let reminders = list_reminders(None, None).unwrap_or_default();

    build_argos_brief_from_inputs(ArgosBriefInputs {
        period: normalize_brief_period(period).to_string(),
        now_unix_ms: now,
        agent_sources,
        thread_agent_map,
        recent_actions,
        mandates,
        free_lane_budget,
        open_odd_tasks,
        dirty_git_workspaces,
        routed_items,
        reminders,
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchDecisionInput {
    pub agent_id: String,
    pub item_id: String,
    #[serde(default)]
    pub expected_version: Option<u64>,
    #[serde(default)]
    pub option_id: Option<String>,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub resume_thread: Option<bool>,
}

pub fn batch_answer_argos_needs_you_with<F>(
    decisions: Vec<BatchDecisionInput>,
    mut answer_fn: F,
) -> Result<Value, String>
where
    F: FnMut(Value) -> Result<Value, String>,
{
    if decisions.is_empty() {
        return Err("decisions array must not be empty.".to_string());
    }
    let mut results = Vec::with_capacity(decisions.len());
    let mut answered_count = 0usize;
    let mut failed_count = 0usize;

    for dec in decisions {
        let mut req = json!({
            "agentId": dec.agent_id,
            "itemId": dec.item_id,
            "resumeThread": dec.resume_thread.unwrap_or(true),
        });
        if let Some(ver) = dec.expected_version {
            req["expectedVersion"] = json!(ver);
        }
        if let Some(ref opt) = dec.option_id {
            req["optionId"] = json!(opt);
        }
        if let Some(ref ans) = dec.answer {
            req["answer"] = json!(ans);
        }
        match answer_fn(req) {
            Ok(res) => {
                answered_count += 1;
                results.push(json!({
                    "agentId": dec.agent_id,
                    "itemId": dec.item_id,
                    "ok": true,
                    "item": res.get("item").cloned().unwrap_or(Value::Null),
                }));
            }
            Err(err) => {
                failed_count += 1;
                results.push(json!({
                    "agentId": dec.agent_id,
                    "itemId": dec.item_id,
                    "ok": false,
                    "error": err,
                }));
            }
        }
    }

    Ok(json!({
        "results": results,
        "answeredCount": answered_count,
        "failedCount": failed_count,
    }))
}

pub fn batch_answer_argos_needs_you_at(
    root: &Path,
    decisions: Vec<BatchDecisionInput>,
) -> Result<Value, String> {
    batch_answer_argos_needs_you_with(decisions, |req| {
        crate::agent_items::answer_agent_work_item_at(root, &req)
    })
}

pub fn get_argos_brief_sync(request: Option<Value>) -> Value {
    let req = body(&request);
    let period = req
        .and_then(|r| r.get("period"))
        .and_then(Value::as_str);
    let workspace_path = req
        .and_then(|r| r.get("workspacePath").or_else(|| r.get("workspace_path")))
        .and_then(Value::as_str);
    let workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str);
    let snapshot = build_argos_brief(period, workspace_path, workspace_id);
    serde_json::to_value(snapshot).unwrap_or_else(|_| json!({}))
}

pub fn batch_answer_argos_needs_you_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let raw_decisions = req
        .get("decisions")
        .and_then(Value::as_array)
        .ok_or_else(|| "decisions array is required.".to_string())?;
    let mut parsed = Vec::with_capacity(raw_decisions.len());
    for entry in raw_decisions {
        let dec: BatchDecisionInput = serde_json::from_value(entry.clone())
            .map_err(|e| format!("Invalid decision entry: {e}"))?;
        parsed.push(dec);
    }
    let mut out = batch_answer_argos_needs_you_with(parsed, |item_req| {
        crate::agent_items::answer_agent_work_item(Some(item_req))
    })?;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("brief".to_string(), get_argos_brief_sync(None));
    }
    Ok(out)
}

pub fn create_argos_reminder_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let owner_thread_id = req
        .get("ownerThreadId")
        .or_else(|| req.get("owner_thread_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("argos-reminders");
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str);
    let title = req
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "title is required.".to_string())?;
    let message = req.get("message").and_then(Value::as_str);
    let tier = req.get("tier").and_then(Value::as_str);
    let target_thread_id = req
        .get("targetThreadId")
        .or_else(|| req.get("target_thread_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let condition_label = req
        .get("conditionLabel")
        .or_else(|| req.get("condition_label"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let explicit_kind = req
        .get("kind")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase());

    let is_condition = match explicit_kind.as_deref() {
        Some("condition") => true,
        Some("time") => false,
        _ => target_thread_id.is_some() || condition_label.is_some(),
    };

    let record = if is_condition {
        create_condition_reminder(
            owner_thread_id,
            agent_id,
            title,
            message,
            target_thread_id,
            condition_label,
            tier,
        )?
    } else {
        let due_ms = req
            .get("dueAtUnixMs")
            .or_else(|| req.get("due_at_unix_ms"))
            .and_then(Value::as_i64)
            .or_else(|| {
                let raw_when = req
                    .get("when")
                    .or_else(|| req.get("dueAt"))
                    .or_else(|| req.get("due_at"))
                    .and_then(Value::as_str)?;
                let tz_offset = req
                    .get("tzOffsetMinutes")
                    .or_else(|| req.get("tz_offset_minutes"))
                    .and_then(Value::as_i64)
                    .map(|v| v as i32)
                    .unwrap_or(0);
                parse_reminder_due_at_ms_with_offset(raw_when, now_ms(), tz_offset)
            })
            .ok_or_else(|| {
                "Could not determine reminder due time; pass dueAtUnixMs or a valid 'when' expression."
                    .to_string()
            })?;
        create_time_reminder(
            owner_thread_id,
            agent_id,
            title,
            message,
            due_ms,
            tier,
        )?
    };

    Ok(json!({ "reminder": record }))
}

pub fn list_argos_reminders_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request);
    let owner_thread_id = req
        .and_then(|r| r.get("ownerThreadId").or_else(|| r.get("owner_thread_id")))
        .and_then(Value::as_str);
    let status = req
        .and_then(|r| r.get("status"))
        .and_then(Value::as_str);
    let reminders = list_reminders(owner_thread_id, status)?;
    Ok(json!({ "reminders": reminders }))
}

pub fn cancel_argos_reminder_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let reminder_id = req
        .get("reminderId")
        .or_else(|| req.get("reminder_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "reminderId is required.".to_string())?;
    let reminder = cancel_reminder(reminder_id)?;
    Ok(json!({ "reminder": reminder }))
}

pub fn evaluate_due_argos_reminders_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request);
    let now_opt = req
        .and_then(|r| r.get("nowUnixMs").or_else(|| r.get("now_unix_ms")))
        .and_then(Value::as_i64);
    let triggered = evaluate_due_reminders(now_opt)?;
    Ok(json!({ "triggered": triggered }))
}

#[tauri::command]
pub async fn get_argos_brief(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || Ok(get_argos_brief_sync(request)))
        .await
        .map_err(|e| format!("Failed to join get_argos_brief task: {e}"))?
}

#[tauri::command]
pub async fn batch_answer_argos_needs_you(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || batch_answer_argos_needs_you_sync(request))
        .await
        .map_err(|e| format!("Failed to join batch_answer_argos_needs_you task: {e}"))?
}

#[tauri::command]
pub async fn create_argos_reminder(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || create_argos_reminder_sync(request))
        .await
        .map_err(|e| format!("Failed to join create_argos_reminder task: {e}"))?
}

#[tauri::command]
pub async fn list_argos_reminders(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_argos_reminders_sync(request))
        .await
        .map_err(|e| format!("Failed to join list_argos_reminders task: {e}"))?
}

#[tauri::command]
pub async fn cancel_argos_reminder(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || cancel_argos_reminder_sync(request))
        .await
        .map_err(|e| format!("Failed to join cancel_argos_reminder task: {e}"))?
}

#[tauri::command]
pub async fn evaluate_due_argos_reminders(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || evaluate_due_argos_reminders_sync(request))
        .await
        .map_err(|e| format!("Failed to join evaluate_due_argos_reminders task: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent_items::create_agent_work_item_at;
    use crate::mandates::{FreeLaneBudgetConfig, FreeLaneDailySpend, WorkLane};

    struct TempAgentsRoot {
        dir: PathBuf,
    }

    impl TempAgentsRoot {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "kite-argos-brief-test-{name}-{}",
                Uuid::new_v4().simple()
            ));
            let _ = fs::create_dir_all(&dir);
            Self { dir }
        }
    }

    impl Drop for TempAgentsRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn make_work_item(
        id: &str,
        agent_id: &str,
        title: &str,
        status: &str,
        question: Option<&str>,
        updated_at: i64,
    ) -> AgentWorkItem {
        AgentWorkItem {
            id: id.to_string(),
            agent_id: agent_id.to_string(),
            title: title.to_string(),
            description: None,
            status: status.to_string(),
            question: question.map(str::to_string),
            options: vec![AgentWorkItemOption {
                id: "approve".to_string(),
                label: "Approve".to_string(),
                description: None,
                recommended: true,
            }],
            answer: None,
            selected_option_id: None,
            wait_note: None,
            linked_thread_id: Some(format!("thread-{id}")),
            linked_dispatch_id: None,
            external_url: None,
            snooze_until_unix_ms: None,
            gate_kind: None,
            approval_request_id: None,
            linked_routine_id: None,
            linked_campaign_id: None,
            sensitive_modules: Vec::new(),
            target_paths: Vec::new(),
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
            deciding_layer: None,
            deciding_label: None,
            decision_reason: None,
            provider_clamp_notice: None,
            version: 1,
            created_at_unix_ms: updated_at - 1000,
            updated_at_unix_ms: updated_at,
            answered_at_unix_ms: None,
        }
    }

    #[test]
    fn route_proactive_item_dedupes_by_source_agent_and_normalized_key() {
        let temp = TempAgentsRoot::new("dedupe");

        let (first, deduped_1) = route_proactive_item_to_argos_at(
            &temp.dir,
            RouteProactiveItemInput {
                source_agent_id: "orion".to_string(),
                source_agent_name: Some("Orion".to_string()),
                kind: "suggestion".to_string(),
                dedup_key: Some("  Clean   Unused  Imports ".to_string()),
                title: "Clean unused imports".to_string(),
                body: "Found 3 unused imports".to_string(),
                tier: "digest".to_string(),
                linked_thread_id: Some("t-1".to_string()),
                linked_item_id: None,
            },
        )
        .expect("first route");
        assert!(!deduped_1);
        assert_eq!(first.count, 1);

        let (second, deduped_2) = route_proactive_item_to_argos_at(
            &temp.dir,
            RouteProactiveItemInput {
                source_agent_id: "orion".to_string(),
                source_agent_name: Some("Orion".to_string()),
                kind: "suggestion".to_string(),
                dedup_key: Some("clean unused imports".to_string()),
                title: "Clean unused imports".to_string(),
                body: "Found 5 unused imports".to_string(),
                tier: "digest".to_string(),
                linked_thread_id: None,
                linked_item_id: None,
            },
        )
        .expect("second route");
        assert!(deduped_2);
        assert_eq!(second.id, first.id);
        assert_eq!(second.count, 2);
        assert_eq!(second.body, "Found 5 unused imports");

        let all = list_routed_proactive_items_at(&temp.dir);
        assert_eq!(all.len(), 1);
    }

    #[test]
    fn build_argos_brief_groups_per_agent_dedupes_needs_you_and_consolidates_pending_and_cost() {
        let now = 1_765_500_000_000i64;
        let mut thread_agent_map = HashMap::new();
        thread_agent_map.insert(
            "thread-orion-1".to_string(),
            ("orion".to_string(), "Orion".to_string()),
        );
        thread_agent_map.insert(
            "thread-argos-1".to_string(),
            (ARGOS_PRIMARY_AGENT_ID.to_string(), "Argos".to_string()),
        );

        let mut snoozed_item = make_work_item(
            "ny-snoozed",
            "orion",
            "Snoozed question",
            "needs_you",
            Some("Should wait"),
            now - 500,
        );
        snoozed_item.snooze_until_unix_ms = Some(now + 60_000);

        let snap = build_argos_brief_from_inputs(ArgosBriefInputs {
            period: "morning".to_string(),
            now_unix_ms: now,
            agent_sources: vec![
                AgentBriefSource {
                    agent_id: ARGOS_PRIMARY_AGENT_ID.to_string(),
                    agent_name: "Argos".to_string(),
                    items: vec![
                        make_work_item("done-a1", ARGOS_PRIMARY_AGENT_ID, "Coordinated brief", "done", None, now - 200),
                        make_work_item("ny-a1", ARGOS_PRIMARY_AGENT_ID, "Approve deploy", "needs_you", Some("Ship release?"), now - 100),
                    ],
                },
                AgentBriefSource {
                    agent_id: "orion".to_string(),
                    agent_name: "Orion".to_string(),
                    items: vec![
                        make_work_item("done-o1", "orion", "Fixed parser", "done", None, now - 300),
                        make_work_item("ny-o1", "orion", "Refactor  auth", "needs_you", Some("Proceed?"), now - 150),
                        make_work_item("ny-o2-dup", "orion", "refactor auth", "needs_you", Some("proceed?"), now - 180),
                        snoozed_item,
                    ],
                },
            ],
            thread_agent_map,
            recent_actions: vec![
                AutonomousActionLedgerEntry {
                    id: "led-1".to_string(),
                    thread_id: "thread-orion-1".to_string(),
                    run_id: "run-1".to_string(),
                    item_id: None,
                    tool_name: "write_file".to_string(),
                    action_summary: "Wrote src/parser.rs".to_string(),
                    target_path: Some("src/parser.rs".to_string()),
                    command: None,
                    why: AutonomousActionWhy {
                        deciding_layer: "profile".to_string(),
                        deciding_label: "Full access".to_string(),
                        reason: "Reversible workspace edit".to_string(),
                    },
                    checkpoint_ref: Some("refs/kite/checkpoints/thread-orion-1/run-1".to_string()),
                    undo_kind: Some("checkpoint".to_string()),
                    undo_target: Some("refs/kite/checkpoints/thread-orion-1/run-1".to_string()),
                    undoable: true,
                    undone: false,
                    undone_at_unix_ms: None,
                    created_at_unix_ms: now - 50,
                },
            ],
            mandates: vec![
                MandateRecord {
                    id: "man-ready".to_string(),
                    title: "Notification tiers".to_string(),
                    scope: "S2".to_string(),
                    lane: WorkLane::Builder,
                    linked_odd: Some("odd/tasks/argos.md".to_string()),
                    budget_tokens: 100_000,
                    budget_minutes: 60,
                    budget_usd: 3.0,
                    spent_tokens: 12_000,
                    spent_minutes: 10,
                    spent_usd: 0.45,
                    host: "local".to_string(),
                    worktree_path: Some("/tmp/wt-1".to_string()),
                    worktree_branch: Some("mandate/s2".to_string()),
                    status: MandateStatus::Ready,
                    estimated_cost_usd: 0.5,
                    estimated_tokens: 15_000,
                    estimated_minutes: 15,
                    proposed_by_agent_id: None,
                    approved_by: Some("builder".to_string()),
                    needs_you_item_id: None,
                    created_at_unix_ms: now - 10_000,
                    updated_at_unix_ms: now - 100,
                },
                MandateRecord {
                    id: "man-merged".to_string(),
                    title: "Already merged".to_string(),
                    scope: "S1".to_string(),
                    lane: WorkLane::Builder,
                    linked_odd: None,
                    budget_tokens: 50_000,
                    budget_minutes: 30,
                    budget_usd: 1.5,
                    spent_tokens: 8_000,
                    spent_minutes: 5,
                    spent_usd: 0.25,
                    host: "local".to_string(),
                    worktree_path: None,
                    worktree_branch: Some("mandate/s1".to_string()),
                    status: MandateStatus::Merged,
                    estimated_cost_usd: 0.2,
                    estimated_tokens: 5_000,
                    estimated_minutes: 5,
                    proposed_by_agent_id: None,
                    approved_by: Some("builder".to_string()),
                    needs_you_item_id: None,
                    created_at_unix_ms: now - 20_000,
                    updated_at_unix_ms: now - 5_000,
                },
            ],
            free_lane_budget: Some(FreeLaneBudgetSnapshot {
                config: FreeLaneBudgetConfig::default(),
                today: FreeLaneDailySpend {
                    date_utc: "2026-12-12".to_string(),
                    spent_tokens: 5_000,
                    spent_minutes: 4,
                    spent_usd: 0.15,
                },
                remaining_tokens: 195_000,
                remaining_minutes: 26,
                remaining_usd: 1.85,
                exhausted: false,
            }),
            open_odd_tasks: vec![ArgosPendingOddTask {
                slug: "argos-chief".to_string(),
                spec_title: "Argos Chief".to_string(),
                relative_path: "odd/tasks/argos-chief.md".to_string(),
                task_id: "T6".to_string(),
                description: "Briefs and reminders".to_string(),
            }],
            dirty_git_workspaces: vec![ArgosDirtyWorkspace {
                workspace_id: "ws-1".to_string(),
                workspace_name: "kite".to_string(),
                branch: Some("feat/argos".to_string()),
                dirty_file_count: 2,
                sample_paths: vec!["src/App.tsx".to_string()],
            }],
            routed_items: Vec::new(),
            reminders: Vec::new(),
        });

        assert_eq!(snap.period, "morning");
        assert_eq!(snap.argos_agent_id, ARGOS_PRIMARY_AGENT_ID);
        assert_eq!(snap.done_per_agent.len(), 2);
        // Argos comes first, Orion has 1 done work item + 1 undoable autonomous action.
        assert_eq!(snap.done_per_agent[0].agent_id, ARGOS_PRIMARY_AGENT_ID);
        assert_eq!(snap.done_per_agent[1].agent_id, "orion");
        assert_eq!(snap.done_per_agent[1].completed_items.len(), 1);
        assert_eq!(snap.done_per_agent[1].autonomous_actions.len(), 1);
        assert!(snap.done_per_agent[1].autonomous_actions[0].undoable);
        assert_eq!(snap.done_per_agent[1].total_done_count, 2);

        // Ready mandates: only man-ready.
        assert_eq!(snap.ready_to_review.len(), 1);
        assert_eq!(snap.ready_to_review[0].id, "man-ready");

        // Needs You batch: deduped (ny-o2-dup removed) and snoozed excluded -> 2 items total.
        assert_eq!(snap.needs_you_batch.len(), 2);

        // Pending consolidated across all 4 sources: 1 ODD task + 2 needs_you + 1 unmerged branch + 1 dirty workspace = 5.
        assert_eq!(snap.pending_items.open_odd_tasks.len(), 1);
        assert_eq!(snap.pending_items.open_needs_you_count, 2);
        assert_eq!(snap.pending_items.unmerged_mandate_branches.len(), 1);
        assert_eq!(snap.pending_items.dirty_git_workspaces.len(), 1);
        assert_eq!(snap.pending_items.total_count, 5);

        // Cost spent: free 0.15 + mandates (0.45 + 0.25 = 0.70) = 0.85 USD, 25_000 tokens.
        assert!((snap.cost_spent.free_lane_today_usd - 0.15).abs() < 1e-6);
        assert!((snap.cost_spent.mandates_spent_usd - 0.70).abs() < 1e-6);
        assert!((snap.cost_spent.total_usd - 0.85).abs() < 1e-6);
        assert_eq!(snap.cost_spent.total_tokens, 25_000);
    }

    #[test]
    fn batch_answer_argos_needs_you_at_resolves_multiple_items_and_reports_failures() {
        let temp = TempAgentsRoot::new("batch-answer");

        let created1 = create_agent_work_item_at(
            &temp.dir,
            &json!({
                "agentId": "orion",
                "title": "Approve migration",
                "status": "needs_you",
                "options": [{ "id": "approve", "label": "Approve", "recommended": true }]
            }),
        )
        .unwrap();
        let created2 = create_agent_work_item_at(
            &temp.dir,
            &json!({
                "agentId": ARGOS_PRIMARY_AGENT_ID,
                "title": "Confirm cleanup",
                "status": "needs_you",
                "options": [{ "id": "ok", "label": "Confirm" }]
            }),
        )
        .unwrap();

        let id1 = created1["item"]["id"].as_str().unwrap().to_string();
        let id2 = created2["item"]["id"].as_str().unwrap().to_string();

        let out = batch_answer_argos_needs_you_at(
            &temp.dir,
            vec![
                BatchDecisionInput {
                    agent_id: "orion".to_string(),
                    item_id: id1.clone(),
                    expected_version: Some(1),
                    option_id: Some("approve".to_string()),
                    answer: None,
                    resume_thread: Some(false),
                },
                BatchDecisionInput {
                    agent_id: ARGOS_PRIMARY_AGENT_ID.to_string(),
                    item_id: id2.clone(),
                    expected_version: Some(1),
                    option_id: Some("ok".to_string()),
                    answer: None,
                    resume_thread: Some(false),
                },
                BatchDecisionInput {
                    agent_id: "orion".to_string(),
                    item_id: "missing-item".to_string(),
                    expected_version: None,
                    option_id: Some("approve".to_string()),
                    answer: None,
                    resume_thread: Some(false),
                },
            ],
        )
        .expect("batch answer");

        assert_eq!(out["answeredCount"], 2);
        assert_eq!(out["failedCount"], 1);
        assert_eq!(out["results"].as_array().unwrap().len(), 3);
        assert_eq!(out["results"][0]["ok"], true);
        assert_eq!(out["results"][1]["ok"], true);
        assert_eq!(out["results"][2]["ok"], false);
    }
}
