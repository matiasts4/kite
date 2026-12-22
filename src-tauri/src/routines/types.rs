#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::cron::*;
use super::validation::*;
use super::notepad::*;
use super::prompt::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;
use super::once_wait::*;
use super::pr_watch::*;
use super::github_events::*;

pub(super) const SCHEMA_VERSION: i64 = 1;
pub(super) const NIL_UUID: &str = "00000000-0000-0000-0000-000000000000";
pub(super) const MAX_ROUTINES_PER_AGENT: usize = 20;
pub(super) const MAX_ROUTINES_TOTAL: usize = 4096;
pub(super) const MAX_NAME_CHARS: usize = 160;
pub(super) const MAX_NAME_BYTES: usize = 1024;
pub(super) const MAX_PROMPT_CHARS: usize = 64_000;
pub(super) const MAX_PROMPT_BYTES: usize = 262_144;
pub(super) const MAX_PRECHECK_CHARS: usize = 2048;
pub(super) const MAX_PRECHECK_BYTES: usize = 8192;
pub(super) const PRECHECK_TIMEOUT_SECS: u64 = 15;
pub(super) const MIN_INTERVAL_SECONDS: f64 = 900.0;
pub(super) const MAX_INTERVAL_SECONDS: f64 = 9_007_199_254_740_991.0 / 1000.0;
pub(super) const MAX_REMEMBERED_RUN_REQUESTS: usize = 256;
pub(super) const MS_PER_MINUTE: i64 = 60_000;
pub(super) const MS_PER_HOUR: i64 = 3_600_000;
pub(super) const MS_PER_DAY: i64 = 86_400_000;
pub(super) const INVALID_REQUEST: &str = "Routine request is invalid.";
pub(super) const DEFAULT_PERMISSION_MODE: &str = "fullAccess";
pub(super) const ROUTINE_TICK_INTERVAL_SECS: u64 = 20;
pub(super) const SESSION_OPEN_MIN_COOLDOWN_MS: i64 = 4 * MS_PER_HOUR;
pub(super) const MAX_LINKED_SKILL_REFS: usize = 12;
pub(super) const MAX_LINKED_SKILLS_PROMPT_CHARS: usize = 24_000;
pub const MAX_NOTEPAD_KEY_BYTES: usize = 16_384;
pub const MAX_NOTEPAD_TOTAL_BYTES: usize = 65_536;
pub(super) const ESTOP_ACTIVE_MESSAGE: &str = "Global E-STOP is active: routine execution paused.";
pub(super) const DEFAULT_MISSED_RUN_POLICY: &str = "skip";
pub(super) const DEFAULT_MISSED_RUN_GRACE_SECS: u64 = 3600;
pub(super) const MAX_MISSED_RUN_GRACE_SECS: u64 = 604_800;
// 3x the 20s scheduler tick interval so normal timer jitter is treated as on-time.
pub(super) const MISSED_RUN_ON_TIME_TOLERANCE_MS: i64 = 60_000;
pub(super) const QUOTA_HOLD_DEFAULT_MS: i64 = 15 * MS_PER_MINUTE;
pub(super) const SCRIPT_ONLY_TIMEOUT_SECS: u64 = 60;
pub(super) const MAX_SCRIPT_OUTPUT_BYTES: usize = 65_536;
pub(super) const MAX_ESCALATE_PATTERN_CHARS: usize = 1024;
pub const ROUTINE_CIRCUIT_BREAKER_THRESHOLD: u64 = 3;

pub(super) type RoutineResult<T> = Result<T, RoutineCommandError>;

/// Serialized to the UI as `{ code, message }`. The UI maps known codes to its own copy.
#[derive(Debug, Serialize)]
pub struct RoutineCommandError {
    pub code: String,
    pub message: String,
}

impl RoutineCommandError {
    pub(super) fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
        }
    }
}

pub(super) fn invalid(message: &str) -> RoutineCommandError {
    RoutineCommandError::new("invalid_request", message)
}

pub(super) fn not_found() -> RoutineCommandError {
    RoutineCommandError::new(
        "routine_not_found",
        "That routine no longer exists. Reload the list and try again.",
    )
}

pub(super) fn agent_not_found() -> RoutineCommandError {
    RoutineCommandError::new(
        "routine_agent_not_found",
        "That agent no longer exists. Reload the list and try again.",
    )
}

pub(super) struct RunRequest {
    pub(super) id: String,
    pub(super) routine_id: String,
    pub(super) thread_id: Option<String>,
}

// Remembers run request identifiers so a retried request replays instead of starting a second run.
pub(super) static RUN_REQUESTS: Mutex<Vec<RunRequest>> = Mutex::new(Vec::new());
pub(super) static IN_FLIGHT_ROUTINES: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
pub(super) static LAST_EVENT_TRIGGER_MS: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
pub(super) static GIT_WORKSPACE_SNAPSHOTS: OnceLock<Mutex<HashMap<String, (String, String)>>> = OnceLock::new();
pub(super) static NOTEPAD_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
pub(super) static LAST_SKILL_CURATOR_HOUSEKEEPING_MS: std::sync::atomic::AtomicI64 =
    std::sync::atomic::AtomicI64::new(0);
pub(super) static LAST_NIGHTLY_CONSOLIDATION_CHECK_MS: std::sync::atomic::AtomicI64 =
    std::sync::atomic::AtomicI64::new(0);
pub(super) static LAST_WORKSPACE_SIGNAL_SEED_MS: std::sync::atomic::AtomicI64 =
    std::sync::atomic::AtomicI64::new(0);
pub(super) static SCHEDULER_STARTED: AtomicBool = AtomicBool::new(false);

pub(super) fn notepad_lock() -> &'static Mutex<()> {
    NOTEPAD_LOCK.get_or_init(|| Mutex::new(()))
}

pub(super) fn in_flight_routines() -> &'static Mutex<HashSet<String>> {
    IN_FLIGHT_ROUTINES.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(super) fn last_event_trigger_map() -> &'static Mutex<HashMap<String, i64>> {
    LAST_EVENT_TRIGGER_MS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn git_workspace_snapshots() -> &'static Mutex<HashMap<String, (String, String)>> {
    GIT_WORKSPACE_SNAPSHOTS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn is_heartbeat_ok(output: &str) -> bool {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return false;
    }
    let upper = trimmed.to_ascii_uppercase();
    if let Some(rest) = upper.strip_prefix("HEARTBEAT_OK") {
        rest.chars()
            .all(|ch| ch.is_whitespace() || ch.is_ascii_punctuation())
    } else {
        false
    }
}

pub const SUPPORTED_EVENT_KINDS: [&str; 10] = [
    "on_git_commit",
    "on_branch_change",
    "on_task_state_change",
    "on_teammate_message",
    "on_routine_complete",
    "on_session_open",
    "on_github_pr_review_requested",
    "on_github_ci_failed",
    "on_github_pr_merged",
    "on_github_issue_opened",
];

pub const SUPPORTED_OUTPUT_ACTIONS: [&str; 4] = [
    "notify_desktop",
    "announce_via_argos",
    "create_kite_task_on_findings",
    "notify_teammate",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRunRecord {
    pub run_id: String,
    pub routine_id: String,
    pub agent_id: String,
    pub trigger_kind: String,
    pub status: String,
    pub started_at_unix_ms: i64,
    pub finished_at_unix_ms: Option<i64>,
    pub thread_id: Option<String>,
    pub summary: Option<String>,
    pub changed_files_count: i64,
    pub retry_attempt: i64,
    pub error: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub commit_sha: Option<String>,
    #[serde(default)]
    pub approval_item_id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
}

