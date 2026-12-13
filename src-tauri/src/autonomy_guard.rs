//! Shared Earned Autonomy Trust Ladder and Hard Budgets / Circuit Breaker Engine.
//!
//! Single canonical implementation shared by:
//! - `agents-v5-intent-and-learning-loop` S7 (per-agent & per-automation trust ladder, hard budgets, circuit breakers)
//! - `remote-always-on-agent-host` S6 (per-node, per-routine, and per-campaign unattended budgets & circuit breakers)

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

/// Consecutive clean integrations required before proposing a trust-level promotion.
pub const TRUST_PROMOTION_THRESHOLD: u32 = 5;

/// Default consecutive identical failures before tripping the circuit breaker.
pub const DEFAULT_CIRCUIT_BREAKER_THRESHOLD: u32 = 3;

/// Conservative default hard budget limits for unattended automations / campaigns / nodes.
pub const DEFAULT_MAX_TOKENS_PER_DAY: u64 = 500_000;
pub const DEFAULT_MAX_WALL_SECS_PER_DAY: u64 = 3_600;
pub const DEFAULT_MAX_RUNS_PER_DAY: u32 = 24;

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

// ============================================================================
// Earned Autonomy — Trust Ladder
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrustLevel {
    /// Read-only / audit-only mode; emits findings without staging edits.
    Audit,
    /// Act-first in an isolated worktree; publishes verified slices to Ready to Review.
    WorktreeStage,
    /// Auto-merges clean verified slices into the integration worktree (NEVER protected branches).
    AutoMergeIntegration,
}

impl Default for TrustLevel {
    fn default() -> Self {
        Self::WorktreeStage
    }
}

impl TrustLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Audit => "audit",
            Self::WorktreeStage => "worktree_stage",
            Self::AutoMergeIntegration => "auto_merge_integration",
        }
    }

    pub fn from_str(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "audit" | "audit_only" | "readonly" | "read_only" => Some(Self::Audit),
            "worktree_stage" | "worktree" | "stage" => Some(Self::WorktreeStage),
            "auto_merge_integration" | "auto_merge" | "integration_merge" => {
                Some(Self::AutoMergeIntegration)
            }
            _ => None,
        }
    }

    pub fn next_higher(self) -> Option<Self> {
        match self {
            Self::Audit => Some(Self::WorktreeStage),
            Self::WorktreeStage => Some(Self::AutoMergeIntegration),
            Self::AutoMergeIntegration => None,
        }
    }

    pub fn next_lower(self) -> Self {
        match self {
            Self::AutoMergeIntegration => Self::WorktreeStage,
            Self::WorktreeStage => Self::Audit,
            Self::Audit => Self::Audit,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TrustOutcome {
    CleanIntegration,
    Discard,
    Revert,
}

impl TrustOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CleanIntegration => "clean_integration",
            Self::Discard => "discard",
            Self::Revert => "revert",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrustLadderState {
    #[serde(default)]
    pub level: TrustLevel,
    #[serde(default)]
    pub consecutive_clean_integrations: u32,
    #[serde(default)]
    pub total_integrations: u64,
    #[serde(default)]
    pub total_discards: u64,
    #[serde(default)]
    pub total_reverts: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pending_promotion_to: Option<TrustLevel>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_outcome: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_transition_reason: Option<String>,
    #[serde(default)]
    pub updated_at_unix_ms: i64,
}

impl Default for TrustLadderState {
    fn default() -> Self {
        Self {
            level: TrustLevel::WorktreeStage,
            consecutive_clean_integrations: 0,
            total_integrations: 0,
            total_discards: 0,
            total_reverts: 0,
            pending_promotion_to: None,
            last_outcome: None,
            last_transition_reason: None,
            updated_at_unix_ms: 0,
        }
    }
}

impl TrustLadderState {
    pub fn with_level(level: TrustLevel) -> Self {
        Self {
            level,
            ..Self::default()
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum TrustTransition {
    Unchanged {
        level: TrustLevel,
        consecutive_clean: u32,
    },
    PromotionProposed {
        from: TrustLevel,
        to: TrustLevel,
        consecutive_clean: u32,
    },
    Promoted {
        from: TrustLevel,
        to: TrustLevel,
    },
    Demoted {
        from: TrustLevel,
        to: TrustLevel,
        reason: String,
    },
}

/// Hard safety vetoes that NEVER escalate automatically regardless of trust level.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HardSafetyVetoKind {
    GitPush,
    ProtectedBranchMerge,
    SecretAccess,
    DestructiveDelete,
}

/// Returns `Some(veto)` if the requested action is a hard safety veto that can never be
/// bypassed by trust-ladder promotion.
pub fn check_trust_hard_safety_veto(
    action: &str,
    target_branch: Option<&str>,
) -> Option<HardSafetyVetoKind> {
    let norm = action.trim().to_ascii_lowercase();
    if norm.contains("push") || norm == "git_push" {
        return Some(HardSafetyVetoKind::GitPush);
    }
    if norm.contains("secret") || norm.contains("credential") || norm.contains(".env") {
        return Some(HardSafetyVetoKind::SecretAccess);
    }
    if norm.contains("destructive_delete")
        || norm.contains("rm_rf")
        || norm.contains("force_delete")
        || norm.contains("drop_database")
    {
        return Some(HardSafetyVetoKind::DestructiveDelete);
    }
    if let Some(branch) = target_branch {
        if crate::autonomy::is_protected_git_branch(branch) {
            return Some(HardSafetyVetoKind::ProtectedBranchMerge);
        }
    }
    None
}

/// Evaluates whether a given action is allowed autonomously at `level`.
/// Hard safety vetoes ALWAYS return `false` even at `TrustLevel::AutoMergeIntegration`.
pub fn trust_level_permits_action(
    level: TrustLevel,
    action: &str,
    target_branch: Option<&str>,
) -> bool {
    if check_trust_hard_safety_veto(action, target_branch).is_some() {
        return false;
    }
    match action.trim().to_ascii_lowercase().as_str() {
        "audit" | "inspect" | "read" => true,
        "worktree_stage" | "stage_worktree" | "edit_worktree" => {
            matches!(level, TrustLevel::WorktreeStage | TrustLevel::AutoMergeIntegration)
        }
        "auto_merge_integration" | "merge_integration" => {
            matches!(level, TrustLevel::AutoMergeIntegration)
        }
        _ => false,
    }
}

/// Records an integration / discard / revert outcome against `state` and returns the transition.
///
/// - `CleanIntegration`: increments `consecutive_clean_integrations`. When it reaches
///   `promotion_threshold` (default `TRUST_PROMOTION_THRESHOLD = 5`) and a higher level exists,
///   proposes promotion via `pending_promotion_to` instead of silently self-escalating.
/// - `Discard` / `Revert`: resets streak to 0, clears any pending promotion, and demotes one level.
pub fn record_trust_outcome(
    state: &mut TrustLadderState,
    outcome: TrustOutcome,
    promotion_threshold: u32,
) -> TrustTransition {
    let threshold = promotion_threshold.max(1);
    let now = now_unix_ms();
    state.last_outcome = Some(outcome.as_str().to_string());
    state.updated_at_unix_ms = now;

    match outcome {
        TrustOutcome::CleanIntegration => {
            state.total_integrations = state.total_integrations.saturating_add(1);
            state.consecutive_clean_integrations =
                state.consecutive_clean_integrations.saturating_add(1);
            if state.consecutive_clean_integrations >= threshold {
                if let Some(next_level) = state.level.next_higher() {
                    state.pending_promotion_to = Some(next_level);
                    state.last_transition_reason = Some(format!(
                        "Reached {} consecutive clean integrations; proposed promotion {} -> {}.",
                        state.consecutive_clean_integrations,
                        state.level.as_str(),
                        next_level.as_str()
                    ));
                    return TrustTransition::PromotionProposed {
                        from: state.level,
                        to: next_level,
                        consecutive_clean: state.consecutive_clean_integrations,
                    };
                }
            }
            TrustTransition::Unchanged {
                level: state.level,
                consecutive_clean: state.consecutive_clean_integrations,
            }
        }
        TrustOutcome::Discard | TrustOutcome::Revert => {
            if outcome == TrustOutcome::Discard {
                state.total_discards = state.total_discards.saturating_add(1);
            } else {
                state.total_reverts = state.total_reverts.saturating_add(1);
            }
            let from = state.level;
            let to = from.next_lower();
            state.level = to;
            state.consecutive_clean_integrations = 0;
            state.pending_promotion_to = None;
            let reason = format!(
                "Demoted after {} ({} -> {}).",
                outcome.as_str(),
                from.as_str(),
                to.as_str()
            );
            state.last_transition_reason = Some(reason.clone());
            TrustTransition::Demoted { from, to, reason }
        }
    }
}

/// Applies a builder-confirmed trust promotion if one is pending.
pub fn accept_pending_trust_promotion(state: &mut TrustLadderState) -> Option<TrustTransition> {
    let target = state.pending_promotion_to.take()?;
    let from = state.level;
    state.level = target;
    state.consecutive_clean_integrations = 0;
    state.updated_at_unix_ms = now_unix_ms();
    state.last_transition_reason = Some(format!(
        "Builder approved trust promotion {} -> {}.",
        from.as_str(),
        target.as_str()
    ));
    Some(TrustTransition::Promoted { from, to: target })
}

/// Dismisses a pending trust promotion while keeping the current level.
pub fn decline_pending_trust_promotion(state: &mut TrustLadderState) {
    if let Some(target) = state.pending_promotion_to.take() {
        state.consecutive_clean_integrations = 0;
        state.updated_at_unix_ms = now_unix_ms();
        state.last_transition_reason = Some(format!(
            "Builder declined trust promotion to {}.",
            target.as_str()
        ));
    }
}

/// Emits a `Needs You` decision item proposing a trust-level promotion.
pub fn record_trust_promotion_needs_you_at(
    mind_root: &Path,
    agent_id: &str,
    scope_label: &str,
    from: TrustLevel,
    to: TrustLevel,
    consecutive_clean: u32,
    linked_routine_id: Option<&str>,
) -> Option<String> {
    let payload = json!({
        "agentId": agent_id,
        "title": format!("Promote trust for '{scope_label}' ({} -> {})", from.as_str(), to.as_str()),
        "description": format!(
            "'{scope_label}' completed {consecutive_clean} consecutive clean integrations at '{}' trust. Promote to '{}'?\n\nHard safety vetoes (git push, protected branches, secrets, destructive deletes) remain enforced regardless of trust level.",
            from.as_str(),
            to.as_str()
        ),
        "status": "needs_you",
        "kind": "decision",
        "gateKind": "trust_ladder_promotion",
        "source": "trust_ladder_promotion",
        "linkedRoutineId": linked_routine_id,
        "question": format!("Promote '{scope_label}' from '{}' to '{}'?", from.as_str(), to.as_str()),
        "options": [
            { "id": "promote", "label": format!("Promote to {}", to.as_str()), "description": "Advance earned autonomy one level." },
            { "id": "keep_current", "label": format!("Stay at {}", from.as_str()), "description": "Keep the current trust level and reset streak." }
        ]
    });
    crate::agent_items::create_agent_work_item_at(mind_root, &payload)
        .ok()
        .and_then(|v| {
            v.pointer("/item/id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
}

// ============================================================================
// Shared Hard Budgets & Circuit Breakers (Routines, Campaigns, Remote Nodes)
// ============================================================================

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardBudgetPolicy {
    #[serde(default = "default_max_tokens_per_day")]
    pub max_tokens_per_day: Option<u64>,
    #[serde(default = "default_max_wall_secs_per_day")]
    pub max_wall_secs_per_day: Option<u64>,
    #[serde(default = "default_max_runs_per_day")]
    pub max_runs_per_day: Option<u32>,
    #[serde(default = "default_circuit_breaker_threshold")]
    pub circuit_breaker_threshold: u32,
    #[serde(default = "default_true")]
    pub require_identical_error_for_breaker: bool,
}

fn default_max_tokens_per_day() -> Option<u64> {
    Some(DEFAULT_MAX_TOKENS_PER_DAY)
}

fn default_max_wall_secs_per_day() -> Option<u64> {
    Some(DEFAULT_MAX_WALL_SECS_PER_DAY)
}

fn default_max_runs_per_day() -> Option<u32> {
    Some(DEFAULT_MAX_RUNS_PER_DAY)
}

fn default_circuit_breaker_threshold() -> u32 {
    DEFAULT_CIRCUIT_BREAKER_THRESHOLD
}

fn default_true() -> bool {
    true
}

impl Default for HardBudgetPolicy {
    fn default() -> Self {
        Self {
            max_tokens_per_day: default_max_tokens_per_day(),
            max_wall_secs_per_day: default_max_wall_secs_per_day(),
            max_runs_per_day: default_max_runs_per_day(),
            circuit_breaker_threshold: DEFAULT_CIRCUIT_BREAKER_THRESHOLD,
            require_identical_error_for_breaker: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BudgetUsageSnapshot {
    #[serde(default)]
    pub day_utc: String,
    #[serde(default)]
    pub tokens_used: u64,
    #[serde(default)]
    pub wall_secs_used: u64,
    #[serde(default)]
    pub runs_today: u32,
}

impl BudgetUsageSnapshot {
    /// Rolls over usage counters cleanly when the UTC calendar day changes.
    pub fn ensure_day(&mut self, now_ms: i64) {
        let today = crate::mandates::utc_date_from_unix_ms(now_ms);
        if self.day_utc != today {
            self.day_utc = today;
            self.tokens_used = 0;
            self.wall_secs_used = 0;
            self.runs_today = 0;
        }
    }

    pub fn record_run(&mut self, now_ms: i64, tokens: u64, wall_secs: u64) {
        self.ensure_day(now_ms);
        self.tokens_used = self.tokens_used.saturating_add(tokens);
        self.wall_secs_used = self.wall_secs_used.saturating_add(wall_secs);
        self.runs_today = self.runs_today.saturating_add(1);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum BudgetCheckResult {
    Allow,
    PauseBudget {
        limit_kind: String,
        used: u64,
        limit: u64,
        reason: String,
    },
}

/// Evaluates whether a new unattended run can start under `policy` and `usage`.
pub fn evaluate_hard_budget(
    policy: &HardBudgetPolicy,
    usage: &BudgetUsageSnapshot,
    now_ms: i64,
    estimated_next_tokens: u64,
) -> BudgetCheckResult {
    let today = crate::mandates::utc_date_from_unix_ms(now_ms);
    let (tokens_used, wall_secs_used, runs_today) = if usage.day_utc == today {
        (usage.tokens_used, usage.wall_secs_used, usage.runs_today)
    } else {
        (0, 0, 0)
    };

    if let Some(max_runs) = policy.max_runs_per_day {
        if runs_today >= max_runs {
            return BudgetCheckResult::PauseBudget {
                limit_kind: "runs_per_day".to_string(),
                used: u64::from(runs_today),
                limit: u64::from(max_runs),
                reason: format!(
                    "Daily run budget reached ({runs_today}/{max_runs} runs today)."
                ),
            };
        }
    }

    if let Some(max_tokens) = policy.max_tokens_per_day {
        let projected = tokens_used.saturating_add(estimated_next_tokens);
        if tokens_used >= max_tokens || (max_tokens > 0 && projected > max_tokens) {
            return BudgetCheckResult::PauseBudget {
                limit_kind: "tokens_per_day".to_string(),
                used: tokens_used,
                limit: max_tokens,
                reason: format!(
                    "Daily token budget reached ({tokens_used}/{max_tokens} tokens today)."
                ),
            };
        }
    }

    if let Some(max_wall) = policy.max_wall_secs_per_day {
        if wall_secs_used >= max_wall {
            return BudgetCheckResult::PauseBudget {
                limit_kind: "wall_time_per_day".to_string(),
                used: wall_secs_used,
                limit: max_wall,
                reason: format!(
                    "Daily wall-time budget reached ({wall_secs_used}/{max_wall}s today)."
                ),
            };
        }
    }

    BudgetCheckResult::Allow
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CircuitBreakerState {
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error_fingerprint: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error_preview: Option<String>,
    #[serde(default)]
    pub tripped: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tripped_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum CircuitBreakerDecision {
    Healthy {
        consecutive_failures: u32,
    },
    Tripped {
        consecutive_failures: u32,
        fingerprint: String,
        preview: String,
    },
}

/// Normalizes an error string into a stable fingerprint by stripping volatile
/// hex/UUID/numeric run tokens so identical underlying failures match reliably.
pub fn normalize_error_fingerprint(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "generic_failure".to_string();
    }
    let mut normalized_tokens: Vec<String> = Vec::new();
    for token in trimmed.split_whitespace() {
        let lower = token.to_ascii_lowercase();
        let cleaned = lower.trim_matches(|c: char| matches!(c, ',' | ';' | '.' | '(' | ')' | '[' | ']' | '"' | '\''));
        if cleaned.is_empty() {
            continue;
        }
        // Collapse UUIDs, long hex hashes, and pure numeric timestamps/IDs.
        let is_uuid_like = cleaned.len() == 36
            && cleaned.chars().filter(|&c| c == '-').count() == 4
            && cleaned.chars().all(|c| c.is_ascii_hexdigit() || c == '-');
        let is_long_hex = cleaned.len() >= 8 && cleaned.chars().all(|c| c.is_ascii_hexdigit());
        let is_long_num = cleaned.len() >= 4 && cleaned.chars().all(|c| c.is_ascii_digit());
        if is_uuid_like {
            normalized_tokens.push("<uuid>".to_string());
        } else if is_long_hex {
            normalized_tokens.push("<hex>".to_string());
        } else if is_long_num {
            normalized_tokens.push("<num>".to_string());
        } else {
            normalized_tokens.push(cleaned.to_string());
        }
        if normalized_tokens.len() >= 24 {
            break;
        }
    }
    if normalized_tokens.is_empty() {
        "generic_failure".to_string()
    } else {
        normalized_tokens.join(" ")
    }
}

/// Evaluates the shared circuit breaker on a run outcome.
///
/// - On success: resets consecutive failures, clears fingerprint, untrips.
/// - On failure: increments consecutive failure counter. When
///   `policy.require_identical_error_for_breaker` is `true` and an error string is supplied,
///   a different error fingerprint resets the counter to `1` for the new error signature.
///   When `consecutive_failures >= policy.circuit_breaker_threshold`, trips the breaker.
pub fn evaluate_circuit_breaker(
    state: &mut CircuitBreakerState,
    policy: &HardBudgetPolicy,
    succeeded: bool,
    error_text: Option<&str>,
) -> CircuitBreakerDecision {
    if succeeded {
        state.consecutive_failures = 0;
        state.last_error_fingerprint = None;
        state.last_error_preview = None;
        state.tripped = false;
        state.tripped_at_unix_ms = None;
        return CircuitBreakerDecision::Healthy {
            consecutive_failures: 0,
        };
    }

    let raw_err = error_text.unwrap_or("").trim();
    let fingerprint = normalize_error_fingerprint(raw_err);
    let preview: String = if raw_err.is_empty() {
        "Run failed".to_string()
    } else {
        raw_err.chars().take(400).collect()
    };

    let next_count = if policy.require_identical_error_for_breaker
        && !raw_err.is_empty()
        && state
            .last_error_fingerprint
            .as_deref()
            .is_some_and(|prev| prev != fingerprint)
    {
        1
    } else {
        state.consecutive_failures.saturating_add(1)
    };

    state.consecutive_failures = next_count;
    state.last_error_fingerprint = Some(fingerprint.clone());
    state.last_error_preview = Some(preview.clone());

    let threshold = policy.circuit_breaker_threshold;
    if threshold > 0 && next_count >= threshold {
        state.tripped = true;
        state.tripped_at_unix_ms = Some(now_unix_ms());
        CircuitBreakerDecision::Tripped {
            consecutive_failures: next_count,
            fingerprint,
            preview,
        }
    } else {
        state.tripped = false;
        CircuitBreakerDecision::Healthy {
            consecutive_failures: next_count,
        }
    }
}

/// Emits one `Needs You` decision item when a hard budget cap pauses an unattended run.
pub fn record_budget_pause_needs_you_at(
    mind_root: &Path,
    agent_id: &str,
    scope_kind: &str,
    scope_id: &str,
    scope_name: &str,
    reason: &str,
) -> Option<String> {
    let mut payload = json!({
        "agentId": agent_id,
        "title": format!("{scope_kind} '{scope_name}' paused by hard budget"),
        "description": format!(
            "Hard budget limit paused {scope_kind} '{scope_name}' ({scope_id}).\n\nReason: {reason}"
        ),
        "status": "needs_you",
        "kind": "decision",
        "source": "hard_budget_pause",
        "question": format!("{scope_kind} '{scope_name}' reached its budget cap ({reason}). How would you like to proceed?"),
        "options": [
            { "id": "raise_budget", "label": "Raise Budget & Resume", "description": "Increase daily cap and resume execution." },
            { "id": "keep_paused", "label": "Keep Paused Until Reset", "description": "Wait for the next UTC day reset." }
        ]
    });
    if scope_kind.eq_ignore_ascii_case("routine") {
        payload["linkedRoutineId"] = json!(scope_id);
    } else if scope_kind.eq_ignore_ascii_case("campaign") {
        payload["linkedCampaignId"] = json!(scope_id);
    }
    crate::agent_items::create_agent_work_item_at(mind_root, &payload)
        .ok()
        .and_then(|v| {
            v.pointer("/item/id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
}

/// Emits one `Needs You` decision item when the shared circuit breaker trips.
pub fn record_circuit_breaker_needs_you_at(
    mind_root: &Path,
    agent_id: &str,
    scope_kind: &str,
    scope_id: &str,
    scope_name: &str,
    consecutive_failures: u32,
    last_error: &str,
) -> Option<String> {
    let err_preview: String = last_error.trim().chars().take(400).collect();
    let mut payload = json!({
        "agentId": agent_id,
        "title": format!("{scope_kind} '{scope_name}' paused after {consecutive_failures} consecutive failures"),
        "description": format!(
            "Circuit breaker paused {scope_kind} '{scope_name}' ({scope_id}) after {consecutive_failures} consecutive identical failures.\n\nLast error: {err_preview}"
        ),
        "status": "needs_you",
        "kind": "decision",
        "source": "circuit_breaker",
        "question": format!("{scope_kind} '{scope_name}' failed {consecutive_failures} times in a row and was paused. How would you like to proceed?"),
        "options": [
            { "id": "resume", "label": "Inspect & Re-enable", "description": "Review the error and re-enable execution." },
            { "id": "keep_paused", "label": "Keep Paused", "description": "Leave paused until the underlying issue is fixed." }
        ]
    });
    if scope_kind.eq_ignore_ascii_case("routine") {
        payload["linkedRoutineId"] = json!(scope_id);
    } else if scope_kind.eq_ignore_ascii_case("campaign") {
        payload["linkedCampaignId"] = json!(scope_id);
    }
    crate::agent_items::create_agent_work_item_at(mind_root, &payload)
        .ok()
        .and_then(|v| {
            v.pointer("/item/id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trust_ladder_proposes_promotion_at_five_clean_integrations_and_demotes_on_discard_or_revert() {
        let mut state = TrustLadderState::with_level(TrustLevel::Audit);

        for i in 1..TRUST_PROMOTION_THRESHOLD {
            let tr = record_trust_outcome(
                &mut state,
                TrustOutcome::CleanIntegration,
                TRUST_PROMOTION_THRESHOLD,
            );
            assert_eq!(
                tr,
                TrustTransition::Unchanged {
                    level: TrustLevel::Audit,
                    consecutive_clean: i,
                }
            );
            assert_eq!(state.pending_promotion_to, None);
        }

        // 5th clean integration proposes Audit -> WorktreeStage
        let proposed = record_trust_outcome(
            &mut state,
            TrustOutcome::CleanIntegration,
            TRUST_PROMOTION_THRESHOLD,
        );
        assert_eq!(
            proposed,
            TrustTransition::PromotionProposed {
                from: TrustLevel::Audit,
                to: TrustLevel::WorktreeStage,
                consecutive_clean: 5,
            }
        );
        assert_eq!(state.level, TrustLevel::Audit);
        assert_eq!(state.pending_promotion_to, Some(TrustLevel::WorktreeStage));

        // Builder accepts promotion
        let promoted = accept_pending_trust_promotion(&mut state).expect("promotion accepted");
        assert_eq!(
            promoted,
            TrustTransition::Promoted {
                from: TrustLevel::Audit,
                to: TrustLevel::WorktreeStage,
            }
        );
        assert_eq!(state.level, TrustLevel::WorktreeStage);
        assert_eq!(state.consecutive_clean_integrations, 0);

        // 5 more clean integrations -> propose WorktreeStage -> AutoMergeIntegration
        for _ in 0..TRUST_PROMOTION_THRESHOLD {
            record_trust_outcome(
                &mut state,
                TrustOutcome::CleanIntegration,
                TRUST_PROMOTION_THRESHOLD,
            );
        }
        assert_eq!(
            state.pending_promotion_to,
            Some(TrustLevel::AutoMergeIntegration)
        );
        accept_pending_trust_promotion(&mut state).unwrap();
        assert_eq!(state.level, TrustLevel::AutoMergeIntegration);

        // Hard safety vetoes NEVER escalate even at highest trust level
        assert!(!trust_level_permits_action(
            state.level,
            "git_push",
            None
        ));
        assert!(!trust_level_permits_action(
            state.level,
            "auto_merge_integration",
            Some("main")
        ));
        assert!(!trust_level_permits_action(
            state.level,
            "secret_access",
            None
        ));
        assert!(!trust_level_permits_action(
            state.level,
            "destructive_delete",
            None
        ));
        // Normal integration branch merge IS allowed at AutoMergeIntegration
        assert!(trust_level_permits_action(
            state.level,
            "auto_merge_integration",
            Some("integration/nightly")
        ));

        // Revert demotes AutoMergeIntegration -> WorktreeStage
        let demoted1 = record_trust_outcome(
            &mut state,
            TrustOutcome::Revert,
            TRUST_PROMOTION_THRESHOLD,
        );
        assert!(matches!(
            demoted1,
            TrustTransition::Demoted {
                from: TrustLevel::AutoMergeIntegration,
                to: TrustLevel::WorktreeStage,
                ..
            }
        ));
        assert_eq!(state.level, TrustLevel::WorktreeStage);
        assert_eq!(state.consecutive_clean_integrations, 0);

        // Discard demotes WorktreeStage -> Audit
        let demoted2 = record_trust_outcome(
            &mut state,
            TrustOutcome::Discard,
            TRUST_PROMOTION_THRESHOLD,
        );
        assert!(matches!(
            demoted2,
            TrustTransition::Demoted {
                from: TrustLevel::WorktreeStage,
                to: TrustLevel::Audit,
                ..
            }
        ));
        assert_eq!(state.level, TrustLevel::Audit);
        assert_eq!(state.total_discards, 1);
        assert_eq!(state.total_reverts, 1);
    }

    #[test]
    fn hard_budget_pauses_on_tokens_wall_time_or_runs_and_resets_next_day() {
        let day1 = 1_765_000_000_000_i64;
        let day2 = day1 + 86_400_000_i64;
        let policy = HardBudgetPolicy {
            max_tokens_per_day: Some(10_000),
            max_wall_secs_per_day: Some(600),
            max_runs_per_day: Some(3),
            circuit_breaker_threshold: 3,
            require_identical_error_for_breaker: true,
        };
        let mut usage = BudgetUsageSnapshot::default();

        assert_eq!(
            evaluate_hard_budget(&policy, &usage, day1, 2_000),
            BudgetCheckResult::Allow
        );
        usage.record_run(day1, 6_000, 200);
        assert_eq!(
            evaluate_hard_budget(&policy, &usage, day1, 2_000),
            BudgetCheckResult::Allow
        );

        // Projected tokens exceed daily cap
        assert!(matches!(
            evaluate_hard_budget(&policy, &usage, day1, 5_000),
            BudgetCheckResult::PauseBudget { ref limit_kind, .. } if limit_kind == "tokens_per_day"
        ));

        // Wall-time cap
        usage.record_run(day1, 1_000, 450);
        assert!(matches!(
            evaluate_hard_budget(&policy, &usage, day1, 0),
            BudgetCheckResult::PauseBudget { ref limit_kind, .. } if limit_kind == "wall_time_per_day"
        ));

        // Runs-per-day cap
        usage.wall_secs_used = 100;
        usage.record_run(day1, 100, 10);
        assert!(matches!(
            evaluate_hard_budget(&policy, &usage, day1, 0),
            BudgetCheckResult::PauseBudget { ref limit_kind, .. } if limit_kind == "runs_per_day"
        ));

        // Next UTC day auto-resets allowance
        assert_eq!(
            evaluate_hard_budget(&policy, &usage, day2, 2_000),
            BudgetCheckResult::Allow
        );
    }

    #[test]
    fn circuit_breaker_trips_on_three_identical_normalized_failures_and_resets_on_different_or_success() {
        let policy = HardBudgetPolicy::default();
        let mut state = CircuitBreakerState::default();

        // Two identical errors with different UUIDs/timestamps match the same fingerprint
        let d1 = evaluate_circuit_breaker(
            &mut state,
            &policy,
            false,
            Some("Timeout connecting to node 550e8400-e29b-41d4-a716-446655440000 at 1765000001"),
        );
        assert_eq!(d1, CircuitBreakerDecision::Healthy { consecutive_failures: 1 });

        let d2 = evaluate_circuit_breaker(
            &mut state,
            &policy,
            false,
            Some("Timeout connecting to node 123e4567-e89b-12d3-a456-426614174000 at 1765000099"),
        );
        assert_eq!(d2, CircuitBreakerDecision::Healthy { consecutive_failures: 2 });

        // A completely different error resets streak to 1
        let d_other = evaluate_circuit_breaker(
            &mut state,
            &policy,
            false,
            Some("Permission denied writing /tmp/out"),
        );
        assert_eq!(
            d_other,
            CircuitBreakerDecision::Healthy { consecutive_failures: 1 }
        );

        // Two more of the new error trips at N=3
        evaluate_circuit_breaker(&mut state, &policy, false, Some("Permission denied writing /tmp/out"));
        let d_trip = evaluate_circuit_breaker(
            &mut state,
            &policy,
            false,
            Some("Permission denied writing /tmp/out"),
        );
        assert!(matches!(
            d_trip,
            CircuitBreakerDecision::Tripped { consecutive_failures: 3, .. }
        ));
        assert!(state.tripped);

        // Success clears the breaker
        let d_ok = evaluate_circuit_breaker(&mut state, &policy, true, None);
        assert_eq!(d_ok, CircuitBreakerDecision::Healthy { consecutive_failures: 0 });
        assert!(!state.tripped);
    }
}
