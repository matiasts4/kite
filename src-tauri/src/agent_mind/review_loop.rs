use crate::agent_mind::utils::{agents_root, prepare_file, read_regular};
use kite_ctx::{
    detect_user_correction, distill_trajectory, DistilledEpisode, EpisodeToolCall,
    EpisodeTurnInput, DEFAULT_DISTILLED_EPISODE_MAX_CHARS,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const SKILL_REVIEW_TOOL_ITER_THRESHOLD: u32 = 8;
pub const MEMORY_REVIEW_TURN_THRESHOLD: u32 = 5;
pub const REVIEW_MIN_COOLDOWN_MS: i64 = 30 * 60 * 1000;
const REVIEW_TURN_TIMEOUT_SECS: u64 = 180;
const REVIEW_FINISHED_EVENT: &str = "kite:agent-learning-review-finished";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ReviewEligibilityContext {
    pub is_routine: bool,
    pub is_campaign: bool,
    pub is_subagent: bool,
    pub is_side_chat: bool,
    pub proactive_posture: Option<String>,
    pub reflection_mode: Option<String>,
}

/// Returns `true` only when a thread is an interactive user-facing conversation eligible for
/// automatic background learning review.
pub fn is_thread_eligible_for_auto_review(ctx: &ReviewEligibilityContext) -> bool {
    if ctx.is_routine || ctx.is_campaign || ctx.is_subagent || ctx.is_side_chat {
        return false;
    }
    if ctx
        .reflection_mode
        .as_deref()
        .map(str::trim)
        .is_some_and(|m| m.eq_ignore_ascii_case("off"))
    {
        return false;
    }
    let on_demand = ctx
        .proactive_posture
        .as_deref()
        .map(str::trim)
        .is_some_and(|p| p.eq_ignore_ascii_case("on_demand"));
    let reflection_auto = ctx
        .reflection_mode
        .as_deref()
        .map(str::trim)
        .is_some_and(|m| m.eq_ignore_ascii_case("auto"));
    if on_demand && !reflection_auto {
        return false;
    }
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReviewCounterState {
    pub tool_iters_since_skill_review: u32,
    pub turns_since_memory_review: u32,
    pub last_review_at_ms: i64,
}

#[derive(Debug, Clone, Default)]
pub struct ReviewSignals {
    pub tool_iterations: u32,
    pub viewed_skills: Vec<String>,
    pub had_errors: bool,
    pub user_correction_detected: bool,
    pub skill_used_with_friction: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReviewTriggerDecision {
    pub run_skill_review: bool,
    pub run_memory_review: bool,
    pub reason: Option<String>,
}

#[derive(Debug, Clone)]
pub struct PendingReviewJob {
    pub agent_id: String,
    pub thread_id: String,
    pub workspace_id: Option<String>,
    pub decision: ReviewTriggerDecision,
    pub signals: ReviewSignals,
    pub episode: DistilledEpisode,
}

#[derive(Debug, Default)]
pub struct ReviewIdleQueue {
    running: HashSet<String>,
    pending: HashMap<String, PendingReviewJob>,
}

static REVIEW_STATE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static REVIEW_IDLE_QUEUE: OnceLock<Mutex<ReviewIdleQueue>> = OnceLock::new();

fn review_state_lock() -> &'static Mutex<()> {
    REVIEW_STATE_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn review_idle_queue() -> &'static Mutex<ReviewIdleQueue> {
    REVIEW_IDLE_QUEUE.get_or_init(|| Mutex::new(ReviewIdleQueue::default()))
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_safe_agent_dir_id(agent_id: &str) -> bool {
    let trimmed = agent_id.trim();
    if trimmed.is_empty()
        || trimmed != agent_id
        || trimmed.chars().count() > 128
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.chars().any(|c| c.is_control())
    {
        return false;
    }
    let mut comps = Path::new(trimmed).components();
    matches!(
        (comps.next(), comps.next()),
        (Some(Component::Normal(_)), None)
    )
}

pub fn review_state_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("review-state.json")
}

fn load_review_counter_state_unlocked(root: &Path, agent_id: &str) -> ReviewCounterState {
    if !is_safe_agent_dir_id(agent_id) {
        return ReviewCounterState::default();
    }
    let path = review_state_path(root, agent_id);
    match read_regular(&path) {
        Ok(Some(bytes)) => serde_json::from_slice::<ReviewCounterState>(&bytes).unwrap_or_default(),
        _ => ReviewCounterState::default(),
    }
}

fn save_review_counter_state_unlocked(
    root: &Path,
    agent_id: &str,
    state: &ReviewCounterState,
) -> Result<(), String> {
    if !is_safe_agent_dir_id(agent_id) {
        return Err("Unsafe agent identifier for review-state.json.".to_string());
    }
    let path = review_state_path(root, agent_id);
    prepare_file(root, &path).map_err(|e| e.message)?;
    let encoded =
        serde_json::to_vec_pretty(state).map_err(|e| format!("Serialize review state: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, &encoded).map_err(|e| format!("Write review state temp file: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Persist review state: {e}")
        })?;
    }
    Ok(())
}

pub fn load_review_counter_state_at(root: &Path, agent_id: &str) -> ReviewCounterState {
    let _guard = review_state_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_review_counter_state_unlocked(root, agent_id)
}

pub fn save_review_counter_state_at(
    root: &Path,
    agent_id: &str,
    state: &ReviewCounterState,
) -> Result<(), String> {
    let _guard = review_state_lock().lock().unwrap_or_else(|e| e.into_inner());
    save_review_counter_state_unlocked(root, agent_id, state)
}

pub fn reset_triggered_counters_at(
    root: &Path,
    agent_id: &str,
    decision: &ReviewTriggerDecision,
    reviewed_at_ms: i64,
) -> Result<ReviewCounterState, String> {
    let _guard = review_state_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_review_counter_state_unlocked(root, agent_id);
    if decision.run_skill_review {
        state.tool_iters_since_skill_review = 0;
    }
    if decision.run_memory_review {
        state.turns_since_memory_review = 0;
    }
    state.last_review_at_ms = reviewed_at_ms;
    save_review_counter_state_unlocked(root, agent_id, &state)?;
    Ok(state)
}

pub fn evaluate_review_signals(
    state: &ReviewCounterState,
    signals: &ReviewSignals,
) -> ReviewTriggerDecision {
    let skill_threshold_hit = state
        .tool_iters_since_skill_review
        .saturating_add(signals.tool_iterations)
        >= SKILL_REVIEW_TOOL_ITER_THRESHOLD;
    let memory_threshold_hit =
        state.turns_since_memory_review.saturating_add(1) >= MEMORY_REVIEW_TURN_THRESHOLD;

    let run_skill_review =
        signals.skill_used_with_friction || signals.user_correction_detected || skill_threshold_hit;
    let run_memory_review = signals.user_correction_detected || memory_threshold_hit;

    let reason = if !run_skill_review && !run_memory_review {
        None
    } else {
        let mut parts: Vec<&'static str> = Vec::new();
        if signals.skill_used_with_friction {
            parts.push("skill_friction");
        }
        if signals.user_correction_detected {
            parts.push("user_correction");
        }
        if skill_threshold_hit {
            parts.push("tool_iterations_threshold");
        }
        if memory_threshold_hit {
            parts.push("memory_turns_threshold");
        }
        Some(parts.join("+"))
    };

    ReviewTriggerDecision {
        run_skill_review,
        run_memory_review,
        reason,
    }
}

pub fn is_within_review_cooldown(state: &ReviewCounterState, now_ms: i64) -> bool {
    state.last_review_at_ms > 0
        && now_ms >= state.last_review_at_ms
        && now_ms.saturating_sub(state.last_review_at_ms) < REVIEW_MIN_COOLDOWN_MS
}

pub fn evaluate_review_signals_at_time(
    state: &ReviewCounterState,
    signals: &ReviewSignals,
    now_ms: i64,
) -> ReviewTriggerDecision {
    if is_within_review_cooldown(state, now_ms) && !signals.user_correction_detected {
        return ReviewTriggerDecision {
            run_skill_review: false,
            run_memory_review: false,
            reason: None,
        };
    }
    evaluate_review_signals(state, signals)
}

fn merge_reason_tags(existing: Option<&str>, incoming: Option<&str>) -> Option<String> {
    let mut tags: Vec<String> = Vec::new();
    for raw in [existing, incoming].into_iter().flatten() {
        for part in raw.split('+') {
            let trimmed = part.trim();
            if !trimmed.is_empty() && !tags.iter().any(|t| t == trimmed) {
                tags.push(trimmed.to_string());
            }
        }
    }
    if tags.is_empty() {
        None
    } else {
        Some(tags.join("+"))
    }
}

fn merge_unique_strings(base: &mut Vec<String>, extra: &[String]) {
    for raw in extra {
        let trimmed = raw.trim();
        if !trimmed.is_empty() && !base.iter().any(|s| s == trimmed) {
            base.push(trimmed.to_string());
        }
    }
}

impl ReviewIdleQueue {
    /// Enqueues a review job for `job.agent_id`.
    /// Returns `Some(job)` when the agent is idle and the caller should spawn a worker.
    /// Returns `None` when a review is already running for that agent, coalescing into
    /// at most one pending job per `agent_id`.
    pub fn try_enqueue(&mut self, job: PendingReviewJob) -> Option<PendingReviewJob> {
        let agent_id = job.agent_id.clone();
        if !self.running.contains(&agent_id) {
            self.running.insert(agent_id);
            return Some(job);
        }

        if let Some(existing) = self.pending.get_mut(&agent_id) {
            existing.thread_id = job.thread_id;
            if job.workspace_id.is_some() {
                existing.workspace_id = job.workspace_id;
            }
            existing.decision.run_skill_review |= job.decision.run_skill_review;
            existing.decision.run_memory_review |= job.decision.run_memory_review;
            existing.decision.reason = merge_reason_tags(
                existing.decision.reason.as_deref(),
                job.decision.reason.as_deref(),
            );
            existing.signals.tool_iterations = existing
                .signals
                .tool_iterations
                .saturating_add(job.signals.tool_iterations);
            merge_unique_strings(&mut existing.signals.viewed_skills, &job.signals.viewed_skills);
            existing.signals.had_errors |= job.signals.had_errors;
            existing.signals.user_correction_detected |= job.signals.user_correction_detected;
            existing.signals.skill_used_with_friction |= job.signals.skill_used_with_friction;
            existing.episode = job.episode;
        } else {
            self.pending.insert(agent_id, job);
        }
        None
    }

    /// Completes the active job for `agent_id` and returns any coalesced pending job.
    /// When no pending job exists, removes `agent_id` from the running set.
    pub fn finish_and_take_next(&mut self, agent_id: &str) -> Option<PendingReviewJob> {
        if let Some(next) = self.pending.remove(agent_id) {
            Some(next)
        } else {
            self.running.remove(agent_id);
            None
        }
    }

    /// Releases the running slot for `agent_id` without draining pending work (used on abort/drop).
    pub fn release_running(&mut self, agent_id: &str) {
        self.running.remove(agent_id);
    }

    pub fn is_running(&self, agent_id: &str) -> bool {
        self.running.contains(agent_id)
    }

    pub fn has_pending(&self, agent_id: &str) -> bool {
        self.pending.contains_key(agent_id)
    }

    pub fn pending_count(&self) -> usize {
        self.pending.len()
    }

    pub fn get_pending(&self, agent_id: &str) -> Option<&PendingReviewJob> {
        self.pending.get(agent_id)
    }
}

struct RunningSlotGuard {
    agent_id: String,
    armed: bool,
}

impl RunningSlotGuard {
    fn new(agent_id: String) -> Self {
        Self {
            agent_id,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for RunningSlotGuard {
    fn drop(&mut self) {
        if self.armed {
            if let Ok(mut q) = review_idle_queue().lock() {
                q.release_running(&self.agent_id);
            }
        }
    }
}

fn is_learning_curator_thread(thread: &Value) -> bool {
    let has_subagent_role = thread
        .get("subagentRole")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|r| !r.is_empty());
    let has_campaign_id = thread
        .get("campaignId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let has_campaign_stage = thread
        .get("campaignStage")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let has_routine_id = thread
        .get("routineId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    has_subagent_role
        || has_campaign_id
        || has_campaign_stage
        || has_routine_id
        || thread.get("ephemeral").and_then(Value::as_bool) == Some(true)
        || thread.get("sideChat").and_then(Value::as_bool) == Some(true)
        || thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
}

fn derive_eligibility_from_thread_and_agent(
    thread: &Value,
    agent_id: &str,
    settled_is_subagent: bool,
) -> ReviewEligibilityContext {
    let is_routine = thread
        .get("routineId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let is_campaign = thread
        .get("campaignId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
        || thread
            .get("campaignStage")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    let is_subagent = settled_is_subagent
        || thread
            .get("subagentRole")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    let is_side_chat = thread.get("sideChat").and_then(Value::as_bool) == Some(true)
        || thread.get("ephemeral").and_then(Value::as_bool) == Some(true)
        || thread.get("startedByAgent").and_then(Value::as_bool) == Some(true);

    let (proactive_posture, reflection_mode) = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned())
        .map(|a| (a.proactive_posture, a.reflection_mode))
        .unwrap_or((None, None));

    ReviewEligibilityContext {
        is_routine,
        is_campaign,
        is_subagent,
        is_side_chat,
        proactive_posture,
        reflection_mode,
    }
}

fn item_indicates_error(item: &Value) -> bool {
    let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
    if kind == "error" {
        return true;
    }
    if item.get("isError").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    item.get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|s| s.eq_ignore_ascii_case("failed") || s.eq_ignore_ascii_case("error"))
}

fn extract_viewed_skill_from_tool_item(item: &Value) -> Option<String> {
    let tool_name = item
        .get("toolName")
        .or_else(|| item.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let (_, clean_name) = crate::acp::strip_mcp_prefix(tool_name, item);
    if !clean_name.eq_ignore_ascii_case("kite_skill") && !tool_name.contains("kite_skill") {
        return None;
    }
    let detail = item.get("detail").and_then(Value::as_str).unwrap_or("").trim();
    if detail.starts_with('{') {
        if let Ok(val) = serde_json::from_str::<Value>(detail) {
            let args = val.get("Arguments").or_else(|| val.get("arguments")).unwrap_or(&val);
            let action = args.get("action").and_then(Value::as_str).unwrap_or("");
            if action.eq_ignore_ascii_case("view") {
                if let Some(id) = args
                    .get("id")
                    .or_else(|| args.get("skillId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return Some(id.to_string());
                }
            }
        }
    }
    None
}

fn build_tool_call_from_item(item: &Value) -> EpisodeToolCall {
    let raw_name = item
        .get("toolName")
        .or_else(|| item.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("tool");
    let (_, clean_name) = crate::acp::strip_mcp_prefix(raw_name, item);
    let name = if clean_name.trim().is_empty() {
        raw_name.trim().to_string()
    } else {
        clean_name
    };
    let args_summary = item
        .get("command")
        .or_else(|| item.get("detail"))
        .or_else(|| item.get("filePath"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let output = item
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    EpisodeToolCall {
        name,
        args_summary,
        output,
        is_error: item_indicates_error(item),
    }
}

pub(crate) fn extract_episode_and_signals(
    items: &[Value],
    taken_viewed_skills: Vec<String>,
) -> (Vec<EpisodeTurnInput>, ReviewSignals, Vec<String>) {
    let last_user_idx = items
        .iter()
        .rposition(|it| it.get("kind").and_then(Value::as_str) == Some("user"));
    let latest_slice = match last_user_idx {
        Some(idx) => &items[idx..],
        None => items,
    };

    let mut latest_user_text = String::new();
    let mut tool_iterations = 0u32;
    let mut had_errors = false;
    let mut turn_viewed_skills = taken_viewed_skills;
    for item in latest_slice {
        match item.get("kind").and_then(Value::as_str).unwrap_or("") {
            "user" => {
                if item.get("internalDispatch").and_then(Value::as_bool) != Some(true) {
                    if let Some(txt) = item.get("text").and_then(Value::as_str) {
                        latest_user_text = txt.to_string();
                    }
                }
            }
            "tool" => {
                tool_iterations = tool_iterations.saturating_add(1);
                if item_indicates_error(item) {
                    had_errors = true;
                }
                if let Some(sid) = extract_viewed_skill_from_tool_item(item) {
                    merge_unique_strings(&mut turn_viewed_skills, &[sid]);
                }
            }
            "error" => {
                had_errors = true;
            }
            _ => {}
        }
    }

    let user_correction_detected = !crate::agent_mind::memory::is_routine_boilerplate_text(&latest_user_text)
        && detect_user_correction(&latest_user_text);
    let skill_used_with_friction =
        !turn_viewed_skills.is_empty() && (had_errors || user_correction_detected);

    let mut episode_viewed_skills = turn_viewed_skills.clone();
    let mut turns: Vec<EpisodeTurnInput> = Vec::new();
    let mut pending_assistant_texts: Vec<String> = Vec::new();
    let mut pending_tool_calls: Vec<EpisodeToolCall> = Vec::new();
    let mut pending_assistant_error = false;

    let flush_assistant = |turns: &mut Vec<EpisodeTurnInput>,
                           texts: &mut Vec<String>,
                           tools: &mut Vec<EpisodeToolCall>,
                           err_flag: &mut bool| {
        if !texts.is_empty() || !tools.is_empty() || *err_flag {
            turns.push(EpisodeTurnInput {
                role: "assistant".to_string(),
                text: texts.join("\n"),
                tool_calls: std::mem::take(tools),
                is_error: *err_flag,
            });
            texts.clear();
            *err_flag = false;
        }
    };

    for item in items {
        let kind = item.get("kind").and_then(Value::as_str).unwrap_or("");
        match kind {
            "user" => {
                flush_assistant(
                    &mut turns,
                    &mut pending_assistant_texts,
                    &mut pending_tool_calls,
                    &mut pending_assistant_error,
                );
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !text.is_empty() {
                    turns.push(EpisodeTurnInput {
                        role: "user".to_string(),
                        text,
                        tool_calls: Vec::new(),
                        is_error: false,
                    });
                }
            }
            "tool" => {
                if let Some(sid) = extract_viewed_skill_from_tool_item(item) {
                    merge_unique_strings(&mut episode_viewed_skills, &[sid]);
                }
                pending_tool_calls.push(build_tool_call_from_item(item));
            }
            "assistant" => {
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !text.is_empty() {
                    pending_assistant_texts.push(text);
                }
            }
            "error" => {
                pending_assistant_error = true;
                let text = item
                    .get("text")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !text.is_empty() {
                    pending_assistant_texts.push(format!("[error] {text}"));
                }
            }
            _ => {}
        }
    }
    flush_assistant(
        &mut turns,
        &mut pending_assistant_texts,
        &mut pending_tool_calls,
        &mut pending_assistant_error,
    );

    let signals = ReviewSignals {
        tool_iterations,
        viewed_skills: turn_viewed_skills,
        had_errors,
        user_correction_detected,
        skill_used_with_friction,
    };
    (turns, signals, episode_viewed_skills)
}

pub(crate) fn extract_primary_friction_summary(turns: &[EpisodeTurnInput]) -> String {
    for turn in turns.iter().rev() {
        for call in turn.tool_calls.iter().rev() {
            if call.is_error {
                let snippet: String = call
                    .output
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(180)
                    .collect();
                if !snippet.is_empty() {
                    return format!("Tool `{}` failed: {snippet}", call.name);
                }
                return format!("Tool `{}` failed during execution", call.name);
            }
        }
        if turn.is_error && !turn.text.trim().is_empty() {
            return turn
                .text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(200)
                .collect();
        }
    }
    "Repeated tool friction or builder correction occurred while using this skill".to_string()
}

fn resolve_review_selection_from_settings(
    settings: &crate::subagent_settings::SubagentSettings,
    base_provider: &str,
    agent_model: Option<String>,
    available: &[String],
) -> (String, Option<String>, Option<String>) {
    let (sel_p, sel_m, sel_e) = settings.resolve_thread_selection_defaults(None, None, None);
    let (provider, cfg_model, cfg_effort) = if sel_m.is_some() {
        (sel_p.unwrap_or_else(|| base_provider.to_string()), sel_m, sel_e)
    } else {
        let (bp, bm, be) = settings.resolve_thread_selection_defaults(Some(base_provider), None, None);
        (bp.unwrap_or_else(|| base_provider.to_string()), bm, be)
    };
    let model = cfg_model
        .or_else(|| crate::subagent_settings::pick_lightweight_model_for_provider(&provider, available, agent_model.as_deref()))
        .or(agent_model);
    let effort = crate::subagent_settings::sanitize_subagent_effort(&provider, model.as_deref(), None, cfg_effort.as_deref())
        .or_else(|| Some("low".to_string()));
    (provider, model, effort)
}

fn resolve_review_provider_and_model(agent_id: &str) -> (String, Option<String>, Option<String>) {
    let agent = crate::persist::agents().lock().ok().and_then(|l| l.iter().find(|a| a.id == agent_id).cloned());
    let base_provider = agent.as_ref().map(|a| crate::agent_playbooks::chat_provider_for_engine(&a.engine).to_string()).unwrap_or_else(|| "antigravity".to_string());
    let agent_model = agent.as_ref().and_then(|a| a.default_model.as_deref()).map(str::trim).filter(|s| !s.is_empty()).map(str::to_string);
    let settings = crate::subagent_settings::get_subagent_settings();
    let provider_hint = settings.resolve_thread_selection_defaults(None, None, None).0.unwrap_or_else(|| base_provider.clone());
    let available = crate::chat::models::cached_provider_model_ids(&provider_hint);
    resolve_review_selection_from_settings(&settings, &base_provider, agent_model, &available)
}

pub(crate) fn collect_known_env_facts_with_store(
    store: &kite_ctx::store::ContextStore,
    ws_root: &Path,
) -> Vec<String> {
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(ws_root);
    let Ok(cfg) = kite_ctx::economy_config::EconomyConfigStore::new(store.clone())
        .resolve(Some(&repo_key), None)
    else {
        return Vec::new();
    };
    if !cfg.enabled || cfg.env_facts == kite_ctx::economy_config::EnvFactsMode::Off {
        return Vec::new();
    }
    let mut seen_ids = HashSet::new();
    let mut all_facts = Vec::new();
    for host in kite_ctx::trace::AgentHost::ALL {
        if let Ok(facts) = kite_ctx::env_facts::load_facts(store, &repo_key, host.as_str()) {
            for f in facts {
                if seen_ids.insert(f.fact_id.clone()) {
                    all_facts.push(f);
                }
            }
        }
    }
    kite_ctx::env_facts::select_and_render_facts(
        &all_facts,
        kite_ctx::env_facts::MAX_FACTS,
        kite_ctx::env_facts::MAX_TOKENS,
    )
    .into_iter()
    .map(|r| r.claim)
    .collect()
}

fn resolve_known_env_facts_for_workspace(workspace_id: Option<&str>) -> Vec<String> {
    let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Vec::new();
    };
    let Some(ws_path) = crate::persist::workspace_path(ws_id) else {
        return Vec::new();
    };
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return Vec::new();
    };
    collect_known_env_facts_with_store(engine.store(), Path::new(&ws_path))
}

fn build_learning_review_prompt(job: &PendingReviewJob) -> String {
    let known_env_facts = resolve_known_env_facts_for_workspace(job.workspace_id.as_deref());
    build_learning_review_prompt_with_env_facts(job, &known_env_facts)
}

pub(crate) fn build_learning_review_prompt_with_env_facts(
    job: &PendingReviewJob,
    known_env_facts: &[String],
) -> String {
    let mut lines = vec![
        "You are running an asynchronous closed-loop background learning review (`learning-curator`)."
            .to_string(),
        format!("Agent ID: {}", job.agent_id),
        format!("Source Thread ID: {}", job.thread_id),
    ];
    if let Some(ref ws) = job.workspace_id {
        lines.push(format!("Workspace ID: {ws}"));
    }
    if let Some(ref reason) = job.decision.reason {
        lines.push(format!("Trigger Reason: {reason}"));
    }
    lines.push(format!(
        "Tracks: skill_review={}, memory_review={}",
        job.decision.run_skill_review, job.decision.run_memory_review
    ));
    if !job.episode.viewed_skills.is_empty() {
        lines.push(format!(
            "Viewed Skills: {}",
            job.episode.viewed_skills.join(", ")
        ));
    }
    if !known_env_facts.is_empty() {
        lines.push(String::new());
        lines.push("Known Environment Facts (do not restate as skills):".to_string());
        for claim in known_env_facts {
            lines.push(format!("- {claim}"));
        }
    }
    lines.push(String::new());
    lines.push("Instructions:".to_string());
    if job.decision.run_skill_review {
        lines.push(
            "- Skill Review: Inspect `kite_skill` (`list` / `view`) if relevant. Patch or create a concise reusable procedural skill (`create` / `patch`, frontmatter description <= 80 chars) ONLY when the episode revealed repeatable procedural friction, a concrete recovery pattern, or missing steps. Respect hybrid autonomy: `origin=\"agent\"` unlocked skills apply directly; `origin=\"user\"` or `locked=true` skills stage proposals for builder approval."
                .to_string(),
        );
    }
    if job.decision.run_memory_review {
        lines.push(
            "- Memory Review: Use `kite_memory` (`read` / `search` / `add` / `save_observation` / `write_topic`) ONLY to record durable user preferences, architecture decisions, or corrected assumptions. Never store secrets, tokens, or transient per-task details."
                .to_string(),
        );
    }
    lines.push(
        "- Only `kite_skill` and `kite_memory` are available. If nothing durable needs updating, respond briefly with `No learning updates needed.` without making forced edits."
            .to_string(),
    );
    lines.push(String::new());
    lines.push("Distilled Episode:".to_string());
    lines.push(job.episode.text.clone());
    lines.join("\n")
}

pub(crate) fn emit_learning_review_finished(
    agent_id: &str,
    thread_id: &str,
    review_thread_id: Option<&str>,
    reason: Option<&str>,
    ok: bool,
) {
    let payload = json!({
        "agentId": agent_id,
        "threadId": thread_id,
        "reviewThreadId": review_thread_id,
        "reason": reason,
        "ok": ok,
    });
    if !crate::host_events::emit_gui_event(REVIEW_FINISHED_EVENT, &payload) {
        crate::remote::publish_remote_event("agent_learning_review_finished", payload);
    }
}

fn execute_review_job_blocking(root: &Path, job: &PendingReviewJob) {
    if crate::estop::is_estop_active() {
        emit_learning_review_finished(
            &job.agent_id,
            &job.thread_id,
            None,
            job.decision.reason.as_deref(),
            false,
        );
        return;
    }

    let (provider, model, effort) = resolve_review_provider_and_model(&job.agent_id);
    let thread = crate::chat::create_thread(
        Some(&job.agent_id),
        "Learning Review",
        &provider,
        job.workspace_id.as_deref(),
    );
    let review_tid = thread
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_default();
    if review_tid.is_empty() {
        emit_learning_review_finished(
            &job.agent_id,
            &job.thread_id,
            None,
            job.decision.reason.as_deref(),
            false,
        );
        return;
    }

    let review_mode = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|list| {
            list.iter()
                .find(|a| a.id == job.agent_id)
                .and_then(|a| a.default_mode.as_deref())
                .and_then(crate::subagent_settings::normalize_access_mode)
                .map(str::to_string)
        })
        .unwrap_or_else(crate::subagent_settings::global_default_access_mode);

    if let Ok(mut all) = crate::persist::threads().lock() {
        if let Some(t) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(review_tid.as_str()))
        {
            t["mode"] = json!(review_mode);
            t["modeSource"] = json!("inherited");
            t["subagentRole"] = json!("learning-curator");
            t["sideChat"] = json!(true);
            t["ephemeral"] = json!(true);
            t["startedByAgent"] = json!(true);
            crate::chat::threads::touch(t);
        }
    }

    let mut patch = json!({
        "provider": provider,
        "mode": review_mode,
        "modeSource": "inherited",
        "preserveGlobalDefaults": true,
        "subagentRole": "learning-curator",
        "sideChat": true,
        "ephemeral": true,
    });
    if let Some(ref mdl) = model {
        patch["model"] = json!(mdl);
    }
    if let Some(ref eff) = effort {
        patch["effort"] = json!(eff);
    }
    let _ = crate::chat::configure_thread(&review_tid, &patch);

    let prompt = build_learning_review_prompt(job);
    let started = crate::chat::start_turn(
        &review_tid,
        Some(&job.agent_id),
        &prompt,
        Vec::new(),
        None,
    );
    let run_id = started
        .get("runId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_default();

    let review_ok = if run_id.is_empty() {
        false
    } else {
        crate::agent_playbooks::await_turn_settlement(
            &review_tid,
            &run_id,
            Duration::from_secs(REVIEW_TURN_TIMEOUT_SECS),
        )
        .is_ok()
    };

    if review_ok {
        let _ = reset_triggered_counters_at(root, &job.agent_id, &job.decision, now_unix_ms());
    }

    emit_learning_review_finished(
        &job.agent_id,
        &job.thread_id,
        Some(&review_tid),
        job.decision.reason.as_deref(),
        review_ok,
    );
}

fn spawn_review_worker(root: PathBuf, initial_job: PendingReviewJob) {
    if cfg!(test) {
        if let Ok(mut q) = review_idle_queue().lock() {
            q.release_running(&initial_job.agent_id);
        }
        return;
    }

    tauri::async_runtime::spawn(async move {
        let agent_id = initial_job.agent_id.clone();
        let mut slot_guard = RunningSlotGuard::new(agent_id.clone());
        let mut current = initial_job;

        loop {
            if crate::estop::is_estop_active() {
                break;
            }
            let root_for_job = root.clone();
            let job_to_run = current;
            let _ = tokio::task::spawn_blocking(move || {
                execute_review_job_blocking(&root_for_job, &job_to_run);
            })
            .await;

            let next = review_idle_queue()
                .lock()
                .ok()
                .and_then(|mut q| q.finish_and_take_next(&agent_id));
            match next {
                Some(next_job) if !crate::estop::is_estop_active() => {
                    current = next_job;
                }
                Some(_) => break,
                None => {
                    slot_guard.disarm();
                    break;
                }
            }
        }
    });
}

pub fn maybe_enqueue_post_turn_review_with_eligibility_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
    ok: bool,
    stopped: bool,
    settled_is_subagent: bool,
    waiting_for_permission: bool,
    eligibility: Option<ReviewEligibilityContext>,
) {
    let clean_agent_id = agent_id.trim();
    let clean_thread_id = thread_id.trim();
    if clean_agent_id.is_empty()
        || clean_thread_id.is_empty()
        || !ok
        || stopped
        || settled_is_subagent
        || waiting_for_permission
        || crate::estop::is_estop_active()
    {
        return;
    }
    if let Some(ref ctx) = eligibility {
        if !is_thread_eligible_for_auto_review(ctx) {
            return;
        }
    }
    if !is_safe_agent_dir_id(clean_agent_id) {
        return;
    }

    let thread_snapshot = {
        let Ok(items) = crate::persist::threads().lock() else {
            return;
        };
        let Some(thread) = items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(clean_thread_id))
        else {
            return;
        };
        if is_learning_curator_thread(thread) {
            return;
        }
        let derived = eligibility.unwrap_or_else(|| {
            derive_eligibility_from_thread_and_agent(thread, clean_agent_id, settled_is_subagent)
        });
        if !is_thread_eligible_for_auto_review(&derived) {
            return;
        }
        let workspace_id = thread
            .get("workspaceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let thread_items = thread
            .get("items")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        (workspace_id, thread_items)
    };
    let (workspace_id, thread_items) = thread_snapshot;

    let taken_viewed = crate::agent_mind::skills::take_thread_viewed_skills(clean_thread_id);
    let (turns, signals, episode_viewed_skills) =
        extract_episode_and_signals(&thread_items, taken_viewed);

    let now_ms = now_unix_ms();
    let decision = {
        let _guard = review_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut state = load_review_counter_state_unlocked(root, clean_agent_id);
        let decision = evaluate_review_signals_at_time(&state, &signals, now_ms);
        state.tool_iters_since_skill_review = state
            .tool_iters_since_skill_review
            .saturating_add(signals.tool_iterations);
        state.turns_since_memory_review = state.turns_since_memory_review.saturating_add(1);
        if save_review_counter_state_unlocked(root, clean_agent_id, &state).is_err() {
            return;
        }
        decision
    };

    if !decision.run_skill_review && !decision.run_memory_review {
        return;
    }

    if signals.skill_used_with_friction {
        let friction_summary = extract_primary_friction_summary(&turns);
        for skill_id in &signals.viewed_skills {
            crate::agent_mind::skills::record_skill_friction_at(root, clean_agent_id, skill_id);
            let _ = crate::agent_mind::skills::draft_skill_patch_from_failure_at(
                root,
                clean_agent_id,
                skill_id,
                &friction_summary,
                None,
            );
        }
    }

    let episode = distill_trajectory(
        &turns,
        &episode_viewed_skills,
        DEFAULT_DISTILLED_EPISODE_MAX_CHARS,
    );

    let job = PendingReviewJob {
        agent_id: clean_agent_id.to_string(),
        thread_id: clean_thread_id.to_string(),
        workspace_id,
        decision,
        signals,
        episode,
    };

    let to_spawn = review_idle_queue()
        .lock()
        .ok()
        .and_then(|mut queue| queue.try_enqueue(job));
    if let Some(initial_job) = to_spawn {
        spawn_review_worker(root.to_path_buf(), initial_job);
    }
}

pub fn maybe_enqueue_post_turn_review_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
    ok: bool,
    stopped: bool,
    settled_is_subagent: bool,
    waiting_for_permission: bool,
) {
    maybe_enqueue_post_turn_review_with_eligibility_at(
        root,
        agent_id,
        thread_id,
        ok,
        stopped,
        settled_is_subagent,
        waiting_for_permission,
        None,
    );
}

pub fn maybe_enqueue_post_turn_review_with_eligibility(
    agent_id: &str,
    thread_id: &str,
    ok: bool,
    stopped: bool,
    settled_is_subagent: bool,
    waiting_for_permission: bool,
    eligibility: ReviewEligibilityContext,
) {
    maybe_enqueue_post_turn_review_with_eligibility_at(
        &agents_root(),
        agent_id,
        thread_id,
        ok,
        stopped,
        settled_is_subagent,
        waiting_for_permission,
        Some(eligibility),
    );
}

pub fn maybe_enqueue_post_turn_review(
    agent_id: &str,
    thread_id: &str,
    ok: bool,
    stopped: bool,
    settled_is_subagent: bool,
    waiting_for_permission: bool,
) {
    maybe_enqueue_post_turn_review_at(
        &agents_root(),
        agent_id,
        thread_id,
        ok,
        stopped,
        settled_is_subagent,
        waiting_for_permission,
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);

    struct TempAgentsRoot(PathBuf);

    impl TempAgentsRoot {
        fn new() -> Self {
            let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "kite-review-loop-test-{}-{seq}",
                std::process::id()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }

    impl Drop for TempAgentsRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn make_test_job(
        agent_id: &str,
        thread_id: &str,
        run_skill: bool,
        run_memory: bool,
        reason: &str,
        tool_iters: u32,
        viewed_skills: Vec<&str>,
    ) -> PendingReviewJob {
        PendingReviewJob {
            agent_id: agent_id.to_string(),
            thread_id: thread_id.to_string(),
            workspace_id: Some("ws-1".to_string()),
            decision: ReviewTriggerDecision {
                run_skill_review: run_skill,
                run_memory_review: run_memory,
                reason: Some(reason.to_string()),
            },
            signals: ReviewSignals {
                tool_iterations: tool_iters,
                viewed_skills: viewed_skills.into_iter().map(str::to_string).collect(),
                had_errors: false,
                user_correction_detected: false,
                skill_used_with_friction: false,
            },
            episode: DistilledEpisode {
                text: format!("episode-{thread_id}"),
                total_tool_calls: tool_iters as usize,
                error_recoveries: 0,
                viewed_skills: Vec::new(),
                user_correction_detected: false,
                truncated: false,
            },
        }
    }

    #[test]
    fn evaluate_review_signals_respects_thresholds_and_immediate_triggers() {
        let base_state = ReviewCounterState {
            tool_iters_since_skill_review: 5,
            turns_since_memory_review: 3,
            last_review_at_ms: 0,
        };

        // Below both thresholds (5 + 2 < 8; 3 + 1 < 5).
        let below = evaluate_review_signals(
            &base_state,
            &ReviewSignals {
                tool_iterations: 2,
                ..Default::default()
            },
        );
        assert!(!below.run_skill_review);
        assert!(!below.run_memory_review);
        assert_eq!(below.reason, None);

        // Hits skill threshold at exact 8 (5 + 3 >= 8) while memory remains below (3 + 1 < 5).
        let skill_hit = evaluate_review_signals(
            &base_state,
            &ReviewSignals {
                tool_iterations: 3,
                ..Default::default()
            },
        );
        assert!(skill_hit.run_skill_review);
        assert!(!skill_hit.run_memory_review);
        assert_eq!(skill_hit.reason.as_deref(), Some("tool_iterations_threshold"));

        // Hits memory threshold at exact 5 (4 + 1 >= 5) while skill stays below.
        let mem_state = ReviewCounterState {
            tool_iters_since_skill_review: 0,
            turns_since_memory_review: 4,
            last_review_at_ms: 0,
        };
        let mem_hit = evaluate_review_signals(
            &mem_state,
            &ReviewSignals {
                tool_iterations: 1,
                ..Default::default()
            },
        );
        assert!(!mem_hit.run_skill_review);
        assert!(mem_hit.run_memory_review);
        assert_eq!(mem_hit.reason.as_deref(), Some("memory_turns_threshold"));

        // Immediate skill friction trigger only triggers skill review even at 0 counters.
        let zero_state = ReviewCounterState::default();
        let friction = evaluate_review_signals(
            &zero_state,
            &ReviewSignals {
                tool_iterations: 1,
                viewed_skills: vec!["deploy-check".to_string()],
                had_errors: true,
                skill_used_with_friction: true,
                user_correction_detected: false,
            },
        );
        assert!(friction.run_skill_review);
        assert!(!friction.run_memory_review);
        assert_eq!(friction.reason.as_deref(), Some("skill_friction"));

        // Immediate user correction triggers BOTH skill and memory reviews.
        let correction = evaluate_review_signals(
            &zero_state,
            &ReviewSignals {
                tool_iterations: 0,
                user_correction_detected: true,
                ..Default::default()
            },
        );
        assert!(correction.run_skill_review);
        assert!(correction.run_memory_review);
        assert_eq!(correction.reason.as_deref(), Some("user_correction"));
    }

    #[test]
    fn coalescing_queue_allows_at_most_one_running_and_one_pending_per_agent() {
        let mut queue = ReviewIdleQueue::default();

        // First job for agent-a starts immediately.
        let j1 = make_test_job("agent-a", "th-1", true, false, "tool_iterations_threshold", 8, vec![]);
        let started1 = queue.try_enqueue(j1).expect("first job should start immediately");
        assert_eq!(started1.thread_id, "th-1");
        assert!(queue.is_running("agent-a"));
        assert!(!queue.has_pending("agent-a"));

        // Independent agent-b can still run concurrently.
        let jb = make_test_job("agent-b", "th-b1", false, true, "memory_turns_threshold", 1, vec![]);
        let started_b = queue
            .try_enqueue(jb)
            .expect("separate agent should not be blocked");
        assert_eq!(started_b.thread_id, "th-b1");
        assert!(queue.is_running("agent-b"));

        // Multiple subsequent jobs for agent-a coalesce into a single pending entry.
        let j2 = make_test_job(
            "agent-a",
            "th-2",
            false,
            true,
            "memory_turns_threshold",
            2,
            vec!["skill-alpha"],
        );
        assert!(queue.try_enqueue(j2).is_none());
        assert_eq!(queue.pending_count(), 1);

        let j3 = make_test_job(
            "agent-a",
            "th-3",
            true,
            false,
            "skill_friction",
            3,
            vec!["skill-beta"],
        );
        assert!(queue.try_enqueue(j3).is_none());
        assert_eq!(queue.pending_count(), 1, "pending slot must coalesce instead of growing");

        let pending = queue.get_pending("agent-a").expect("coalesced pending job");
        assert_eq!(pending.thread_id, "th-3");
        assert!(pending.decision.run_skill_review);
        assert!(pending.decision.run_memory_review);
        assert_eq!(
            pending.decision.reason.as_deref(),
            Some("memory_turns_threshold+skill_friction")
        );
        assert_eq!(pending.signals.tool_iterations, 5);
        assert_eq!(pending.signals.viewed_skills, vec!["skill-alpha", "skill-beta"]);
        assert_eq!(pending.episode.text, "episode-th-3");

        // Finishing agent-a drains the coalesced pending job and keeps agent-a marked running.
        let drained = queue
            .finish_and_take_next("agent-a")
            .expect("should return coalesced pending job");
        assert_eq!(drained.thread_id, "th-3");
        assert!(queue.is_running("agent-a"));
        assert!(!queue.has_pending("agent-a"));

        // Completing the drained job frees agent-a cleanly.
        assert!(queue.finish_and_take_next("agent-a").is_none());
        assert!(!queue.is_running("agent-a"));
        assert!(queue.finish_and_take_next("agent-b").is_none());
        assert!(!queue.is_running("agent-b"));
    }

    #[test]
    fn review_state_persists_resets_and_skips_curator_or_estop_turns() {
        let _estop_guard = crate::estop::EstopTestGuard::acquire();
        let _ = crate::estop::resume_estop_inner();

        let temp = TempAgentsRoot::new();
        let aid = "11111111-1111-4111-8111-111111111111";
        let skills_dir = temp.0.join(aid).join("skills");
        fs::create_dir_all(&skills_dir).unwrap();
        fs::write(
            skills_dir.join("ship-guard.md"),
            "---\nname: Ship Guard\ndescription: Guard checks\n---\nRun checks.\n",
        )
        .unwrap();

        let tid_normal = format!("th-rev-norm-{}", uuid::Uuid::new_v4());
        let tid_curator = format!("th-rev-cur-{}", uuid::Uuid::new_v4());
        let tid_ephemeral = format!("th-rev-eph-{}", uuid::Uuid::new_v4());

        {
            let mut threads = crate::persist::threads().lock().unwrap();
            threads.push(json!({
                "id": tid_normal,
                "workspaceId": "ws-review",
                "subagentRole": Value::Null,
                "sideChat": false,
                "ephemeral": false,
                "startedByAgent": false,
                "items": [
                    { "id": "u1", "kind": "user", "text": "Wait, no, always use cargo check first" },
                    { "id": "a1", "kind": "assistant", "text": "Got it, running check." },
                    {
                        "id": "t1",
                        "kind": "tool",
                        "toolName": "shell",
                        "command": "cargo check",
                        "status": "failed",
                        "text": "compile error"
                    }
                ]
            }));
            threads.push(json!({
                "id": tid_curator,
                "subagentRole": "learning-curator",
                "sideChat": true,
                "ephemeral": true,
                "items": [
                    { "id": "u1", "kind": "user", "text": "Review episode" }
                ]
            }));
            threads.push(json!({
                "id": tid_ephemeral,
                "sideChat": true,
                "ephemeral": true,
                "items": [
                    { "id": "u1", "kind": "user", "text": "Side question" }
                ]
            }));
        }

        // Self-recursive learning-curator / ephemeral threads are skipped with zero counter mutation.
        maybe_enqueue_post_turn_review_at(&temp.0, aid, &tid_curator, true, false, false, false);
        maybe_enqueue_post_turn_review_at(&temp.0, aid, &tid_ephemeral, true, false, false, false);
        let initial_state = load_review_counter_state_at(&temp.0, aid);
        assert_eq!(initial_state, ReviewCounterState::default());

        // E-STOP skips review state mutation too.
        let _ = crate::estop::activate_estop_inner(Some("Paused".to_string()), None);
        maybe_enqueue_post_turn_review_at(&temp.0, aid, &tid_normal, true, false, false, false);
        assert_eq!(
            load_review_counter_state_at(&temp.0, aid),
            ReviewCounterState::default()
        );
        let _ = crate::estop::resume_estop_inner();

        // Record a viewed skill for normal thread, then settle with error + correction -> bumps counters + friction.
        crate::agent_mind::skills::record_thread_skill_viewed(&tid_normal, "ship-guard");
        maybe_enqueue_post_turn_review_at(&temp.0, aid, &tid_normal, true, false, false, false);

        let after_turn = load_review_counter_state_at(&temp.0, aid);
        assert_eq!(after_turn.tool_iters_since_skill_review, 1);
        assert_eq!(after_turn.turns_since_memory_review, 1);

        let (skills, _) = crate::agent_mind::skills::read_skills(&skills_dir);
        assert_eq!(skills[0]["frictionCount"], 1);

        // Reset only triggered counters.
        let reset = reset_triggered_counters_at(
            &temp.0,
            aid,
            &ReviewTriggerDecision {
                run_skill_review: true,
                run_memory_review: false,
                reason: Some("skill_friction".to_string()),
            },
            42_000,
        )
        .unwrap();
        assert_eq!(reset.tool_iters_since_skill_review, 0);
        assert_eq!(reset.turns_since_memory_review, 1);
        assert_eq!(reset.last_review_at_ms, 42_000);

        crate::persist::threads().lock().unwrap().retain(|t| {
            let id = t.get("id").and_then(Value::as_str);
            id != Some(tid_normal.as_str())
                && id != Some(tid_curator.as_str())
                && id != Some(tid_ephemeral.as_str())
        });
    }

    #[test]
    fn extract_episode_and_signals_groups_items_and_detects_correction_and_errors() {
        let items = vec![
            json!({ "id": "u1", "kind": "user", "text": "Run the lint check" }),
            json!({ "id": "a1", "kind": "assistant", "text": "Lint passed." }),
            json!({
                "id": "t1",
                "kind": "tool",
                "toolName": "shell",
                "command": "npm run lint",
                "status": "completed",
                "text": "ok"
            }),
            json!({ "id": "u2", "kind": "user", "text": "No, actually use vitest instead of jest" }),
            json!({ "id": "a2", "kind": "assistant", "text": "Switched to vitest." }),
            json!({
                "id": "t2",
                "kind": "tool",
                "toolName": "mcp__kite-dispatch__kite_skill",
                "detail": "{\"Arguments\":{\"action\":\"view\",\"id\":\"testing-vitest\"}}",
                "status": "completed",
                "text": "skill loaded"
            }),
            json!({
                "id": "t3",
                "kind": "tool",
                "toolName": "shell",
                "command": "npx vitest run",
                "status": "failed",
                "text": "missing flag"
            }),
        ];

        let (turns, signals, episode_skills) = extract_episode_and_signals(&items, vec![]);
        assert_eq!(turns.len(), 4);
        assert_eq!(turns[0].role, "user");
        assert_eq!(turns[1].role, "assistant");
        assert_eq!(turns[1].tool_calls.len(), 1);
        assert_eq!(turns[2].role, "user");
        assert_eq!(turns[3].role, "assistant");
        assert_eq!(turns[3].tool_calls.len(), 2);

        assert_eq!(signals.tool_iterations, 2);
        assert!(signals.had_errors);
        assert!(signals.user_correction_detected);
        assert!(signals.skill_used_with_friction);
        assert_eq!(signals.viewed_skills, vec!["testing-vitest"]);
        assert_eq!(episode_skills, vec!["testing-vitest"]);
    }

    #[test]
    fn learning_review_prompt_includes_known_env_facts_dedup_block() {
        let tmp = std::env::temp_dir().join(format!(
            "kite-review-ef-test-{}-{}",
            std::process::id(),
            kite_ctx::now_unix_secs()
        ));
        let ws = tmp.join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = kite_ctx::store::ContextStore::open_in_memory().unwrap();
        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&ws);

        let mut lc = kite_ctx::env_facts::FactLifecycle::new(false, false);
        for i in 0..3 {
            lc.update(true, &format!("s-{i}"), "none", 10 + i, false);
        }
        for _ in 0..4 {
            lc.record_firing(true);
        }
        let rec = kite_ctx::env_facts::EnvFactRecord {
            repo_key: repo_key.clone(),
            host: "antigravity".to_string(),
            fact_id: "fr-uv".to_string(),
            layer: "envfacts".to_string(),
            family: kite_ctx::env_facts::FactFamily::FormRepair,
            lifecycle: lc,
            params: kite_ctx::env_facts::FactParams::FormRepair {
                intent: kite_ctx::env_facts::CommandIntent::RunTests,
                bare_tool: "pytest".to_string(),
                forms: std::collections::BTreeMap::from([(
                    "uv run pytest".to_string(),
                    kite_ctx::env_facts::FormStats {
                        form: "uv run pytest".to_string(),
                        worked: 3,
                        failed: 0,
                        has_cd: false,
                        cd_dir: None,
                        env_root: Some("uv".to_string()),
                    },
                )]),
            },
            detector_json: None,
            updated_at: 100,
        };
        kite_ctx::env_facts::upsert_fact(&store, &rec).unwrap();

        let known = collect_known_env_facts_with_store(&store, &ws);
        assert_eq!(known.len(), 1);
        assert!(known[0].contains("uv run pytest"));

        let job = PendingReviewJob {
            agent_id: "agent-1".to_string(),
            thread_id: "thread-1".to_string(),
            workspace_id: Some("ws-1".to_string()),
            decision: ReviewTriggerDecision {
                run_skill_review: true,
                run_memory_review: false,
                reason: Some("skill_friction".to_string()),
            },
            signals: ReviewSignals::default(),
            episode: DistilledEpisode {
                text: "Episode text".to_string(),
                total_tool_calls: 0,
                error_recoveries: 0,
                viewed_skills: Vec::new(),
                user_correction_detected: false,
                truncated: false,
            },
        };
        let prompt = build_learning_review_prompt_with_env_facts(&job, &known);
        assert!(prompt.contains("Known Environment Facts (do not restate as skills):"));
        assert!(prompt.contains("uv run pytest"));
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn campaign_stage_threads_are_excluded_from_learning_review() {
        let campaign_thread = json!({
            "id": "t-camp-scout",
            "campaignId": "camp-cede9b62",
            "campaignStage": "scout",
            "title": "Campaign Scout: Test"
        });
        assert!(is_learning_curator_thread(&campaign_thread));

        let regular_thread = json!({
            "id": "t-human-chat",
            "title": "Regular user chat"
        });
        assert!(!is_learning_curator_thread(&regular_thread));

        let routine_thread = json!({
            "id": "t-routine-1",
            "routineId": "argos-heartbeat",
            "title": "Routine: Heartbeat"
        });
        assert!(is_learning_curator_thread(&routine_thread));
    }

    #[test]
    fn thread_eligibility_suppresses_automated_threads_and_on_demand_agents() {
        assert!(is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext::default()
        ));
        assert!(!is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                is_routine: true,
                ..Default::default()
            }
        ));
        assert!(!is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                is_campaign: true,
                ..Default::default()
            }
        ));
        assert!(!is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                is_subagent: true,
                ..Default::default()
            }
        ));
        assert!(!is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                is_side_chat: true,
                ..Default::default()
            }
        ));
        assert!(!is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                reflection_mode: Some("off".to_string()),
                ..Default::default()
            }
        ));
        assert!(!is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                proactive_posture: Some("on_demand".to_string()),
                reflection_mode: Some("ask".to_string()),
                ..Default::default()
            }
        ));
        assert!(is_thread_eligible_for_auto_review(
            &ReviewEligibilityContext {
                proactive_posture: Some("on_demand".to_string()),
                reflection_mode: Some("auto".to_string()),
                ..Default::default()
            }
        ));
    }

    #[test]
    fn review_cooldown_blocks_back_to_back_threshold_triggers_for_30_minutes() {
        let last_review = 1_765_500_000_000_i64;
        let state = ReviewCounterState {
            tool_iters_since_skill_review: SKILL_REVIEW_TOOL_ITER_THRESHOLD,
            turns_since_memory_review: MEMORY_REVIEW_TURN_THRESHOLD,
            last_review_at_ms: last_review,
        };
        let normal_signals = ReviewSignals {
            tool_iterations: 4,
            ..Default::default()
        };

        // 10 minutes after last review -> suppressed by 30-min cooldown.
        let within_cooldown = evaluate_review_signals_at_time(
            &state,
            &normal_signals,
            last_review + 10 * 60 * 1000,
        );
        assert!(!within_cooldown.run_skill_review);
        assert!(!within_cooldown.run_memory_review);
        assert_eq!(within_cooldown.reason, None);

        // Explicit user correction bypasses cooldown.
        let correction_signals = ReviewSignals {
            user_correction_detected: true,
            ..Default::default()
        };
        let correction_decision = evaluate_review_signals_at_time(
            &state,
            &correction_signals,
            last_review + 10 * 60 * 1000,
        );
        assert!(correction_decision.run_skill_review);
        assert!(correction_decision.run_memory_review);

        // At >= 30 minutes -> normal threshold trigger resumes.
        let after_cooldown = evaluate_review_signals_at_time(&state, &normal_signals, last_review + REVIEW_MIN_COOLDOWN_MS);
        assert!(after_cooldown.run_skill_review);
        assert!(after_cooldown.run_memory_review);
    }

    #[test]
    fn review_model_resolution_honors_configured_subagent_settings_over_hardcoded_fallback() {
        let s = crate::subagent_settings::normalize_settings(crate::subagent_settings::SubagentSettings {
            stack: vec![crate::subagent_settings::SubagentStackEntry { provider: "antigravity".into(), model: "gemini-helium".into(), effort: Some("xhigh".into()), enabled: true }],
            default_delegation: Some(crate::subagent_settings::DefaultDelegation { provider: "antigravity".into(), model: "gemini-helium".into(), effort: Some("xhigh".into()) }),
            ..Default::default()
        }).unwrap();
        let (p, m, e) = resolve_review_selection_from_settings(&s, "antigravity", Some("gemini-4-neon".into()), &["gemini-4-hydrogen".into()]);
        assert_eq!((p.as_str(), m.as_deref(), e.as_deref()), ("antigravity", Some("gemini-helium"), Some("xhigh")));
    }
}
