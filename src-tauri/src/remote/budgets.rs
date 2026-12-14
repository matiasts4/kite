use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

const DEFAULT_MAX_TOKENS_PER_DAY: u64 = 500_000;
const DEFAULT_MAX_WALL_TIME_SECS: u64 = 1_800;
const DEFAULT_MAX_RUNS_PER_DAY: u32 = 24;
const DEFAULT_CIRCUIT_BREAKER_THRESHOLD: u32 = 3;
const MAX_SIGNATURE_CHARS: usize = 240;

fn default_max_tokens_per_day() -> Option<u64> {
    Some(DEFAULT_MAX_TOKENS_PER_DAY)
}

fn default_max_wall_time_secs() -> Option<u64> {
    Some(DEFAULT_MAX_WALL_TIME_SECS)
}

fn default_max_runs_per_day() -> Option<u32> {
    Some(DEFAULT_MAX_RUNS_PER_DAY)
}

fn default_circuit_breaker_threshold() -> u32 {
    DEFAULT_CIRCUIT_BREAKER_THRESHOLD
}

/// Budget and circuit-breaker thresholds governing unattended routine, campaign, and node runs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UnattendedBudgetPolicy {
    #[serde(default = "default_max_tokens_per_day")]
    pub max_tokens_per_day: Option<u64>,
    #[serde(default = "default_max_wall_time_secs")]
    pub max_wall_time_secs: Option<u64>,
    #[serde(default = "default_max_runs_per_day")]
    pub max_runs_per_day: Option<u32>,
    #[serde(default = "default_circuit_breaker_threshold")]
    pub circuit_breaker_threshold: u32,
}

impl Default for UnattendedBudgetPolicy {
    fn default() -> Self {
        Self {
            max_tokens_per_day: default_max_tokens_per_day(),
            max_wall_time_secs: default_max_wall_time_secs(),
            max_runs_per_day: default_max_runs_per_day(),
            circuit_breaker_threshold: default_circuit_breaker_threshold(),
        }
    }
}

/// Reason an unattended budget or circuit breaker paused a scope.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BudgetTripReason {
    DailyTokensExceeded {
        used: u64,
        limit: u64,
    },
    WallTimeExceeded {
        used_secs: u64,
        limit_secs: u64,
    },
    DailyRunsExceeded {
        used: u32,
        limit: u32,
    },
    CircuitBreakerTripped {
        consecutive_failures: u32,
        threshold: u32,
        signature: String,
    },
}

impl fmt::Display for BudgetTripReason {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DailyTokensExceeded { used, limit } => {
                write!(f, "Daily token budget exceeded ({used} / {limit} tokens)")
            }
            Self::WallTimeExceeded {
                used_secs,
                limit_secs,
            } => {
                write!(
                    f,
                    "Daily wall-time budget exceeded ({used_secs}s / {limit_secs}s)"
                )
            }
            Self::DailyRunsExceeded { used, limit } => {
                write!(f, "Daily run limit exceeded ({used} / {limit} runs)")
            }
            Self::CircuitBreakerTripped {
                consecutive_failures,
                threshold,
                signature,
            } => {
                write!(
                    f,
                    "Circuit breaker tripped after {consecutive_failures} consecutive identical failures (threshold {threshold}): {signature}"
                )
            }
        }
    }
}

/// Persisted daily usage and failure-streak state for a single budget scope.
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BudgetScopeState {
    pub scope_key: String,
    pub node_id: Option<String>,
    pub day_key_utc: String,
    pub tokens_today: u64,
    pub wall_time_secs_today: u64,
    pub runs_today: u32,
    pub consecutive_failures: u32,
    pub last_failure_signature: Option<String>,
    pub paused: bool,
    pub pause_reason: Option<String>,
    pub needs_you_item_id: Option<String>,
    pub updated_at_unix_ms: i64,
}

/// Decision returned before starting or after completing an unattended run.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BudgetCheckOutcome {
    pub allowed: bool,
    pub tripped: bool,
    pub reason: Option<BudgetTripReason>,
    pub state: BudgetScopeState,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PersistedBudgets {
    #[serde(default)]
    scopes: BTreeMap<String, BudgetScopeState>,
}

/// Thread-safe, JSON-backed budget and circuit-breaker guard store.
pub struct BudgetGuardStore {
    path: PathBuf,
    scopes: Mutex<BTreeMap<String, BudgetScopeState>>,
}

static SHARED_BUDGET_STORE: OnceLock<BudgetGuardStore> = OnceLock::new();

/// Returns the global shared budget guard store backed by `roaming_app_dir()/remote-budgets.json`.
pub fn shared_budget_store() -> &'static BudgetGuardStore {
    SHARED_BUDGET_STORE.get_or_init(|| {
        BudgetGuardStore::new(crate::persist::roaming_app_dir().join("remote-budgets.json"))
    })
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Converts Unix epoch milliseconds into a `YYYY-MM-DD` UTC day key without external date crates.
pub(crate) fn utc_day_key_from_unix_ms(unix_ms: i64) -> String {
    let unix_secs = unix_ms.div_euclid(1_000);
    let days = unix_secs.div_euclid(86_400);
    // Howard Hinnant's civil-from-days algorithm (1970-01-01 = day 0).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02}")
}

/// Normalizes an error string by lowercasing, trimming, and masking UUIDs, timestamps, and hex tokens.
pub fn normalize_error_signature(raw: &str) -> String {
    static RE_UUID: OnceLock<Regex> = OnceLock::new();
    static RE_ISO_TS: OnceLock<Regex> = OnceLock::new();
    static RE_CLOCK_OR_UNIX: OnceLock<Regex> = OnceLock::new();
    static RE_HEX: OnceLock<Regex> = OnceLock::new();
    static RE_SPACE: OnceLock<Regex> = OnceLock::new();

    let re_uuid = RE_UUID.get_or_init(|| {
        Regex::new(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
            .expect("valid uuid regex")
    });
    let re_iso_ts = RE_ISO_TS.get_or_init(|| {
        Regex::new(r"\d{4}-\d{2}-\d{2}[t ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:z|[+-]\d{2}:?\d{2})?")
            .expect("valid iso timestamp regex")
    });
    let re_clock_or_unix = RE_CLOCK_OR_UNIX.get_or_init(|| {
        Regex::new(r"\b\d{2}:\d{2}:\d{2}(?:\.\d+)?\b|\b\d{10,13}\b")
            .expect("valid time regex")
    });
    let re_hex = RE_HEX.get_or_init(|| {
        Regex::new(r"0x[0-9a-f]+|\b[0-9a-f]{8,}\b").expect("valid hex regex")
    });
    let re_space = RE_SPACE.get_or_init(|| Regex::new(r"\s+").expect("valid whitespace regex"));

    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return "unknown_error".to_string();
    }
    let step1 = re_uuid.replace_all(&lower, "<uuid>");
    let step2 = re_iso_ts.replace_all(&step1, "<ts>");
    let step3 = re_clock_or_unix.replace_all(&step2, "<ts>");
    let step4 = re_hex.replace_all(&step3, "<hex>");
    let collapsed = re_space.replace_all(&step4, " ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        "unknown_error".to_string()
    } else {
        trimmed.chars().take(MAX_SIGNATURE_CHARS).collect()
    }
}

fn load_budgets_from_disk(path: &Path) -> BTreeMap<String, BudgetScopeState> {
    let Ok(raw) = fs::read_to_string(path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<PersistedBudgets>(&raw)
        .map(|p| p.scopes)
        .unwrap_or_default()
}

fn save_budgets_to_disk(
    path: &Path,
    scopes: &BTreeMap<String, BudgetScopeState>,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create budget store directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(&PersistedBudgets {
        scopes: scopes.clone(),
    })
    .map_err(|e| format!("Failed to serialize budget store: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write temporary budget store: {e}"))?;
    if fs::rename(&tmp, path).is_err() {
        fs::write(path, payload.as_bytes())
            .map_err(|e| format!("Failed to persist budget store: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn clean_opt_str(raw: Option<&str>) -> Option<String> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn rollover_day_if_needed(state: &mut BudgetScopeState, today_utc: &str) -> bool {
    if state.day_key_utc == today_utc {
        return false;
    }
    state.day_key_utc = today_utc.to_string();
    state.tokens_today = 0;
    state.wall_time_secs_today = 0;
    state.runs_today = 0;
    true
}

fn evaluate_trip_reason(
    state: &BudgetScopeState,
    policy: &UnattendedBudgetPolicy,
    strict_run_gt: bool,
) -> Option<BudgetTripReason> {
    if policy.circuit_breaker_threshold > 0
        && state.consecutive_failures >= policy.circuit_breaker_threshold
    {
        return Some(BudgetTripReason::CircuitBreakerTripped {
            consecutive_failures: state.consecutive_failures,
            threshold: policy.circuit_breaker_threshold,
            signature: state
                .last_failure_signature
                .clone()
                .unwrap_or_else(|| "unknown_error".to_string()),
        });
    }
    if let Some(limit) = policy.max_tokens_per_day {
        if state.tokens_today >= limit {
            return Some(BudgetTripReason::DailyTokensExceeded {
                used: state.tokens_today,
                limit,
            });
        }
    }
    if let Some(limit_secs) = policy.max_wall_time_secs {
        if state.wall_time_secs_today >= limit_secs {
            return Some(BudgetTripReason::WallTimeExceeded {
                used_secs: state.wall_time_secs_today,
                limit_secs,
            });
        }
    }
    if let Some(limit) = policy.max_runs_per_day {
        let exceeded = if strict_run_gt {
            state.runs_today > limit
        } else {
            state.runs_today >= limit
        };
        if exceeded {
            return Some(BudgetTripReason::DailyRunsExceeded {
                used: state.runs_today,
                limit,
            });
        }
    }
    None
}

impl BudgetGuardStore {
    /// Creates a store backed by the given JSON file path (loads existing state if present).
    pub fn new(path: PathBuf) -> Self {
        let scopes = load_budgets_from_disk(&path);
        Self {
            path,
            scopes: Mutex::new(scopes),
        }
    }

    fn lock_scopes(&self) -> MutexGuard<'_, BTreeMap<String, BudgetScopeState>> {
        self.scopes.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Evaluates whether a scope is permitted to start another unattended run.
    pub fn check_before_run(
        &self,
        scope_key: &str,
        node_id: Option<&str>,
        policy: &UnattendedBudgetPolicy,
    ) -> BudgetCheckOutcome {
        self.check_before_run_at(scope_key, node_id, policy, now_unix_ms())
    }

    pub(crate) fn check_before_run_at(
        &self,
        scope_key: &str,
        node_id: Option<&str>,
        policy: &UnattendedBudgetPolicy,
        now_ms: i64,
    ) -> BudgetCheckOutcome {
        let normalized_scope = scope_key.trim();
        let today = utc_day_key_from_unix_ms(now_ms);
        let clean_node = clean_opt_str(node_id);

        let mut guard = self.lock_scopes();
        let existed = guard.contains_key(normalized_scope);
        let state = guard
            .entry(normalized_scope.to_string())
            .or_insert_with(|| BudgetScopeState {
                scope_key: normalized_scope.to_string(),
                node_id: clean_node.clone(),
                day_key_utc: today.clone(),
                updated_at_unix_ms: now_ms,
                ..Default::default()
            });

        let mut changed = !existed;
        if clean_node.is_some() && state.node_id != clean_node {
            state.node_id = clean_node;
            changed = true;
        }
        if rollover_day_if_needed(state, &today) {
            state.updated_at_unix_ms = now_ms;
            changed = true;
        }

        let reason = evaluate_trip_reason(state, policy, false);
        if let Some(ref trip) = reason {
            if !state.paused {
                state.paused = true;
                state.pause_reason = Some(trip.to_string());
                state.updated_at_unix_ms = now_ms;
                changed = true;
            }
        }

        let snapshot = state.clone();
        if changed {
            let _ = save_budgets_to_disk(&self.path, &guard);
        }

        let blocked = snapshot.paused || reason.is_some();
        BudgetCheckOutcome {
            allowed: !blocked,
            tripped: blocked,
            reason,
            state: snapshot,
        }
    }

    /// Records the completion or failure of an unattended run and updates budgets/breakers.
    pub fn record_run_outcome(
        &self,
        scope_key: &str,
        node_id: Option<&str>,
        tokens_used: u64,
        wall_time_secs: u64,
        error_signature: Option<&str>,
        policy: &UnattendedBudgetPolicy,
    ) -> BudgetCheckOutcome {
        self.record_run_outcome_at(
            scope_key,
            node_id,
            tokens_used,
            wall_time_secs,
            error_signature,
            policy,
            now_unix_ms(),
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn record_run_outcome_at(
        &self,
        scope_key: &str,
        node_id: Option<&str>,
        tokens_used: u64,
        wall_time_secs: u64,
        error_signature: Option<&str>,
        policy: &UnattendedBudgetPolicy,
        now_ms: i64,
    ) -> BudgetCheckOutcome {
        let normalized_scope = scope_key.trim();
        let today = utc_day_key_from_unix_ms(now_ms);
        let clean_node = clean_opt_str(node_id);

        let mut guard = self.lock_scopes();
        let state = guard
            .entry(normalized_scope.to_string())
            .or_insert_with(|| BudgetScopeState {
                scope_key: normalized_scope.to_string(),
                node_id: clean_node.clone(),
                day_key_utc: today.clone(),
                updated_at_unix_ms: now_ms,
                ..Default::default()
            });

        if clean_node.is_some() {
            state.node_id = clean_node;
        }
        rollover_day_if_needed(state, &today);

        state.tokens_today = state.tokens_today.saturating_add(tokens_used);
        state.wall_time_secs_today = state.wall_time_secs_today.saturating_add(wall_time_secs);
        state.runs_today = state.runs_today.saturating_add(1);
        state.updated_at_unix_ms = now_ms;

        match error_signature {
            None => {
                state.consecutive_failures = 0;
                state.last_failure_signature = None;
            }
            Some(raw_sig) => {
                let normalized = normalize_error_signature(raw_sig);
                if state.last_failure_signature.as_deref() == Some(normalized.as_str()) {
                    state.consecutive_failures = state.consecutive_failures.saturating_add(1);
                } else {
                    state.consecutive_failures = 1;
                    state.last_failure_signature = Some(normalized);
                }
            }
        }

        let reason = evaluate_trip_reason(state, policy, true);
        if let Some(ref trip) = reason {
            state.paused = true;
            state.pause_reason = Some(trip.to_string());
        }

        let snapshot = state.clone();
        let _ = save_budgets_to_disk(&self.path, &guard);

        let blocked = snapshot.paused || reason.is_some();
        BudgetCheckOutcome {
            allowed: !blocked,
            tripped: blocked,
            reason,
            state: snapshot,
        }
    }

    /// Manually resets pause, streak, and daily counters for a scope after user approval.
    pub fn reset_scope(&self, scope_key: &str) -> Option<BudgetScopeState> {
        self.reset_scope_at(scope_key, now_unix_ms())
    }

    pub(crate) fn reset_scope_at(
        &self,
        scope_key: &str,
        now_ms: i64,
    ) -> Option<BudgetScopeState> {
        let normalized_scope = scope_key.trim();
        let today = utc_day_key_from_unix_ms(now_ms);
        let mut guard = self.lock_scopes();
        let state = guard.get_mut(normalized_scope)?;
        state.day_key_utc = today;
        state.tokens_today = 0;
        state.wall_time_secs_today = 0;
        state.runs_today = 0;
        state.consecutive_failures = 0;
        state.last_failure_signature = None;
        state.paused = false;
        state.pause_reason = None;
        state.needs_you_item_id = None;
        state.updated_at_unix_ms = now_ms;
        let snapshot = state.clone();
        let _ = save_budgets_to_disk(&self.path, &guard);
        Some(snapshot)
    }

    /// Returns a snapshot of all tracked budget scopes.
    pub fn snapshot_all(&self) -> Vec<BudgetScopeState> {
        let guard = self.lock_scopes();
        guard.values().cloned().collect()
    }

    /// Best-effort creates one `Needs You` item for a tripped budget or circuit breaker.
    pub fn emit_budget_or_breaker_needs_you(
        agent_id: &str,
        scope_label: &str,
        node_id: Option<&str>,
        reason: &BudgetTripReason,
    ) -> Option<String> {
        emit_budget_or_breaker_needs_you(agent_id, scope_label, node_id, reason)
    }
}

/// Best-effort creates ONE `AgentWorkItem` (`status = "needs_you"`, `gateKind = "budget_or_breaker_paused"`)
/// for a paused budget or circuit-breaker scope, deduplicating against open items for the same scope.
pub fn emit_budget_or_breaker_needs_you(
    agent_id: &str,
    scope_label: &str,
    node_id: Option<&str>,
    reason: &BudgetTripReason,
) -> Option<String> {
    let root = crate::agent_mind::agents_root();
    emit_budget_or_breaker_needs_you_at(&root, agent_id, scope_label, node_id, reason, true)
}

pub(crate) fn emit_budget_or_breaker_needs_you_at(
    root: &Path,
    agent_id: &str,
    scope_label: &str,
    node_id: Option<&str>,
    reason: &BudgetTripReason,
    emit_notifications: bool,
) -> Option<String> {
    let trimmed_agent = agent_id.trim();
    let trimmed_scope = scope_label.trim();
    if trimmed_agent.is_empty() || trimmed_scope.is_empty() {
        return None;
    }

    let existing_store = crate::agent_items::load_items_store_at(root, trimmed_agent);
    if let Some(existing) = existing_store.items.iter().find(|item| {
        item.status == "needs_you"
            && item.gate_kind.as_deref() == Some("budget_or_breaker_paused")
            && item.deciding_label.as_deref() == Some(trimmed_scope)
    }) {
        return Some(existing.id.clone());
    }

    let node_desc = clean_opt_str(node_id)
        .map(|n| format!(" on node '{n}'"))
        .unwrap_or_default();
    let title = format!("Paused: {trimmed_scope}");
    let description = format!(
        "Unattended execution for '{trimmed_scope}'{node_desc} was paused: {reason}."
    );
    let question = format!(
        "Execution paused because {reason}. Do you want to reset the guard and resume?"
    );

    let mut req = json!({
        "agentId": trimmed_agent,
        "title": title,
        "description": description,
        "status": "needs_you",
        "gateKind": "budget_or_breaker_paused",
        "question": question,
        "decidingLayer": "budget_guard",
        "decidingLabel": trimmed_scope,
        "decisionReason": reason.to_string(),
        "options": [
            {
                "id": "resume",
                "label": "Reset & Resume",
                "description": "Clear the pause and reset counters for this scope.",
                "recommended": false
            },
            {
                "id": "keep_paused",
                "label": "Keep Paused",
                "description": "Leave unattended runs paused until limits are adjusted.",
                "recommended": true
            }
        ]
    });

    if let Some(obj) = req.as_object_mut() {
        if let Some(rid) = trimmed_scope.strip_prefix("routine:").filter(|s| !s.is_empty()) {
            obj.insert("linkedRoutineId".to_string(), Value::String(rid.to_string()));
        } else if let Some(cid) = trimmed_scope.strip_prefix("campaign:").filter(|s| !s.is_empty()) {
            obj.insert("linkedCampaignId".to_string(), Value::String(cid.to_string()));
        }
    }

    let use_command_path =
        emit_notifications && (!cfg!(test) || crate::persist::stores_initialized());
    let res = if use_command_path {
        crate::agent_items::create_agent_work_item(Some(req)).ok()?
    } else {
        crate::agent_items::create_agent_work_item_at(root, &req).ok()?
    };
    res.get("item")
        .and_then(|item| item.get("id"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_store_path(name: &str) -> PathBuf {
        std::env::temp_dir()
            .join("kite-remote-budgets-tests")
            .join(format!("{name}-{}.json", Uuid::new_v4().simple()))
    }

    #[test]
    fn default_policy_has_conservative_values() {
        let policy = UnattendedBudgetPolicy::default();
        assert_eq!(policy.max_tokens_per_day, Some(500_000));
        assert_eq!(policy.max_wall_time_secs, Some(1_800));
        assert_eq!(policy.max_runs_per_day, Some(24));
        assert_eq!(policy.circuit_breaker_threshold, 3);
    }

    #[test]
    fn daily_token_and_wall_time_caps_trip_and_persist() {
        let path = temp_store_path("token-wall");
        let policy = UnattendedBudgetPolicy {
            max_tokens_per_day: Some(1_000),
            max_wall_time_secs: Some(120),
            max_runs_per_day: Some(10),
            circuit_breaker_threshold: 3,
        };
        let t0 = 1_765_620_000_000_i64; // 2025-12-13 UTC

        {
            let store = BudgetGuardStore::new(path.clone());
            let pre = store.check_before_run_at("routine:r1", Some("vps-1"), &policy, t0);
            assert!(pre.allowed);
            assert!(!pre.tripped);

            let after1 = store.record_run_outcome_at(
                "routine:r1",
                Some("vps-1"),
                600,
                40,
                None,
                &policy,
                t0 + 1_000,
            );
            assert!(after1.allowed);
            assert!(!after1.tripped);

            let after2 = store.record_run_outcome_at(
                "routine:r1",
                Some("vps-1"),
                500,
                20,
                None,
                &policy,
                t0 + 2_000,
            );
            assert!(!after2.allowed);
            assert!(after2.tripped);
            assert_eq!(
                after2.reason,
                Some(BudgetTripReason::DailyTokensExceeded {
                    used: 1_100,
                    limit: 1_000
                })
            );
            assert!(after2.state.paused);
        }

        // Reload from disk and verify paused state survived.
        let reloaded = BudgetGuardStore::new(path.clone());
        let blocked = reloaded.check_before_run_at("routine:r1", Some("vps-1"), &policy, t0 + 3_000);
        assert!(!blocked.allowed);
        assert!(blocked.tripped);
        assert!(blocked.state.paused);

        // Now test wall-time cap on a separate scope.
        let wall_out = reloaded.record_run_outcome_at(
            "routine:r2",
            Some("vps-1"),
            100,
            120,
            None,
            &policy,
            t0 + 4_000,
        );
        assert!(!wall_out.allowed);
        assert!(wall_out.tripped);
        assert_eq!(
            wall_out.reason,
            Some(BudgetTripReason::WallTimeExceeded {
                used_secs: 120,
                limit_secs: 120
            })
        );

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn daily_runs_cap_allows_n_runs_and_blocks_n_plus_one() {
        let path = temp_store_path("runs-cap");
        let store = BudgetGuardStore::new(path.clone());
        let policy = UnattendedBudgetPolicy {
            max_tokens_per_day: None,
            max_wall_time_secs: None,
            max_runs_per_day: Some(2),
            circuit_breaker_threshold: 0,
        };
        let t0 = 1_765_620_000_000_i64;

        assert!(store.check_before_run_at("campaign:c1", None, &policy, t0).allowed);
        let r1 = store.record_run_outcome_at("campaign:c1", None, 10, 5, None, &policy, t0 + 100);
        assert!(r1.allowed);
        assert_eq!(r1.state.runs_today, 1);

        assert!(store.check_before_run_at("campaign:c1", None, &policy, t0 + 200).allowed);
        let r2 = store.record_run_outcome_at("campaign:c1", None, 10, 5, None, &policy, t0 + 300);
        assert!(r2.allowed);
        assert_eq!(r2.state.runs_today, 2);

        let third_check = store.check_before_run_at("campaign:c1", None, &policy, t0 + 400);
        assert!(!third_check.allowed);
        assert!(third_check.tripped);
        assert_eq!(
            third_check.reason,
            Some(BudgetTripReason::DailyRunsExceeded { used: 2, limit: 2 })
        );

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn utc_day_rollover_resets_daily_counters() {
        let path = temp_store_path("day-rollover");
        let store = BudgetGuardStore::new(path.clone());
        let policy = UnattendedBudgetPolicy {
            max_tokens_per_day: Some(1_000),
            max_wall_time_secs: Some(300),
            max_runs_per_day: Some(5),
            circuit_breaker_threshold: 3,
        };
        // 2025-12-13T23:59:00Z = 1765670340000 ms
        let day1_ms = 1_765_670_340_000_i64;
        // 2025-12-14T00:01:00Z = 1765670460000 ms
        let day2_ms = 1_765_670_460_000_i64;
        assert_ne!(
            utc_day_key_from_unix_ms(day1_ms),
            utc_day_key_from_unix_ms(day2_ms)
        );

        let out1 = store.record_run_outcome_at(
            "node:vps-1",
            Some("vps-1"),
            800,
            200,
            None,
            &policy,
            day1_ms,
        );
        assert!(out1.allowed);
        assert_eq!(out1.state.tokens_today, 800);
        assert_eq!(out1.state.wall_time_secs_today, 200);
        assert_eq!(out1.state.runs_today, 1);

        let next_day = store.check_before_run_at("node:vps-1", Some("vps-1"), &policy, day2_ms);
        assert!(next_day.allowed);
        assert_eq!(next_day.state.day_key_utc, utc_day_key_from_unix_ms(day2_ms));
        assert_eq!(next_day.state.tokens_today, 0);
        assert_eq!(next_day.state.wall_time_secs_today, 0);
        assert_eq!(next_day.state.runs_today, 0);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn circuit_breaker_trips_on_three_identical_normalized_errors_only() {
        let path = temp_store_path("breaker-identical");
        let store = BudgetGuardStore::new(path.clone());
        let policy = UnattendedBudgetPolicy {
            max_tokens_per_day: None,
            max_wall_time_secs: None,
            max_runs_per_day: None,
            circuit_breaker_threshold: 3,
        };
        let t0 = 1_765_620_000_000_i64;

        // Distinct error first, then a different error resets streak to 1.
        let e_other = store.record_run_outcome_at(
            "routine:cb",
            Some("vps-2"),
            10,
            1,
            Some("Disk full on /tmp"),
            &policy,
            t0,
        );
        assert!(e_other.allowed);
        assert_eq!(e_other.state.consecutive_failures, 1);

        // Now 3 identical failures differing only in timestamps, UUIDs, and hex pointers.
        let e1 = store.record_run_outcome_at(
            "routine:cb",
            Some("vps-2"),
            10,
            1,
            Some("  RPC timeout at 2026-12-13T10:00:01Z req 550e8400-e29b-41d4-a716-446655440000 ptr 0xdeadbeef  "),
            &policy,
            t0 + 100,
        );
        assert!(e1.allowed);
        assert_eq!(e1.state.consecutive_failures, 1);

        let e2 = store.record_run_outcome_at(
            "routine:cb",
            Some("vps-2"),
            10,
            1,
            Some("rpc timeout at 2026-12-13T10:05:12.456Z req a1b2c3d4-e5f6-4789-abcd-0123456789ef ptr 0xcafebabe"),
            &policy,
            t0 + 200,
        );
        assert!(e2.allowed);
        assert_eq!(e2.state.consecutive_failures, 2);

        let e3 = store.record_run_outcome_at(
            "routine:cb",
            Some("vps-2"),
            10,
            1,
            Some("RPC TIMEOUT at 1765620000 req 11111111-2222-3333-4444-555555555555 ptr 0x1234abcd"),
            &policy,
            t0 + 300,
        );
        assert!(!e3.allowed);
        assert!(e3.tripped);
        assert!(e3.state.paused);
        assert_eq!(e3.state.consecutive_failures, 3);
        match e3.reason {
            Some(BudgetTripReason::CircuitBreakerTripped {
                consecutive_failures,
                threshold,
                signature,
            }) => {
                assert_eq!(consecutive_failures, 3);
                assert_eq!(threshold, 3);
                assert_eq!(signature, "rpc timeout at <ts> req <uuid> ptr <hex>");
            }
            other => panic!("Expected CircuitBreakerTripped, got {other:?}"),
        }

        // Success resets streak on a separate scope; distinct errors never trip threshold=3.
        let s1 = store.record_run_outcome_at(
            "routine:distinct",
            None,
            10,
            1,
            Some("error alpha"),
            &policy,
            t0 + 400,
        );
        assert_eq!(s1.state.consecutive_failures, 1);
        let s2 = store.record_run_outcome_at(
            "routine:distinct",
            None,
            10,
            1,
            Some("error beta"),
            &policy,
            t0 + 500,
        );
        assert_eq!(s2.state.consecutive_failures, 1);
        let s3 = store.record_run_outcome_at(
            "routine:distinct",
            None,
            10,
            1,
            None,
            &policy,
            t0 + 600,
        );
        assert!(s3.allowed);
        assert_eq!(s3.state.consecutive_failures, 0);
        assert_eq!(s3.state.last_failure_signature, None);

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn reset_scope_clears_pause_and_snapshot_lists_all_scopes() {
        let path = temp_store_path("reset-snapshot");
        let store = BudgetGuardStore::new(path.clone());
        let policy = UnattendedBudgetPolicy {
            max_tokens_per_day: Some(100),
            max_wall_time_secs: None,
            max_runs_per_day: None,
            circuit_breaker_threshold: 3,
        };
        let t0 = 1_765_620_000_000_i64;

        let tripped = store.record_run_outcome_at(
            "routine:reset-me",
            Some("vps-1"),
            150,
            10,
            Some("boom"),
            &policy,
            t0,
        );
        assert!(!tripped.allowed);
        assert!(tripped.state.paused);
        assert_eq!(store.snapshot_all().len(), 1);

        let reset = store
            .reset_scope_at("routine:reset-me", t0 + 1_000)
            .expect("scope exists");
        assert!(!reset.paused);
        assert_eq!(reset.pause_reason, None);
        assert_eq!(reset.tokens_today, 0);
        assert_eq!(reset.consecutive_failures, 0);

        let resumed = store.check_before_run_at("routine:reset-me", Some("vps-1"), &policy, t0 + 2_000);
        assert!(resumed.allowed);
        assert!(!resumed.tripped);

        assert!(store.reset_scope("nonexistent").is_none());

        let _ = fs::remove_file(&path);
    }

    #[test]
    fn emit_budget_or_breaker_needs_you_creates_and_deduplicates_work_item() {
        let agent_id = format!("test-budget-{}", Uuid::new_v4().simple());
        let reason = BudgetTripReason::DailyTokensExceeded {
            used: 520_000,
            limit: 500_000,
        };

        let first = emit_budget_or_breaker_needs_you(
            &agent_id,
            "routine:nightly-qa",
            Some("vps-1"),
            &reason,
        )
        .expect("should create needs_you item");
        let second = emit_budget_or_breaker_needs_you(
            &agent_id,
            "routine:nightly-qa",
            Some("vps-1"),
            &reason,
        )
        .expect("should deduplicate existing needs_you item");
        assert_eq!(first, second);

        let store = crate::agent_items::load_items_store_at(
            &crate::agent_mind::agents_root(),
            &agent_id,
        );
        assert_eq!(store.items.len(), 1);
        assert_eq!(store.items[0].status, "needs_you");
        assert_eq!(
            store.items[0].gate_kind.as_deref(),
            Some("budget_or_breaker_paused")
        );
        assert_eq!(
            store.items[0].linked_routine_id.as_deref(),
            Some("nightly-qa")
        );

        let _ = fs::remove_dir_all(crate::agent_mind::agents_root().join(&agent_id));
    }
}
