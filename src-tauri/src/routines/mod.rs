mod types;
mod cron;
mod validation;
mod notepad;
mod prompt;
mod precheck;
mod records;
mod execution_launch;
mod circuit_breaker;
mod outcome;
mod post_run;
mod settlement_waiter;
mod execution;
mod runs;
mod commands;
mod scheduler;
mod triggers;
mod once_wait;
pub mod pr_watch;
mod github_events;

#[cfg(test)]
mod tests;

#[cfg(test)]
#[allow(unused_imports)]
use types::*;
#[cfg(test)]
#[allow(unused_imports)]
use cron::*;
#[cfg(test)]
#[allow(unused_imports)]
use validation::*;
#[cfg(test)]
#[allow(unused_imports)]
use notepad::*;
#[cfg(test)]
#[allow(unused_imports)]
use prompt::*;
#[cfg(test)]
#[allow(unused_imports)]
use precheck::*;
#[cfg(test)]
#[allow(unused_imports)]
use records::*;
#[cfg(test)]
#[allow(unused_imports)]
use execution_launch::*;
#[cfg(test)]
#[allow(unused_imports)]
use circuit_breaker::*;
#[cfg(test)]
#[allow(unused_imports)]
use outcome::*;
#[cfg(test)]
#[allow(unused_imports)]
use post_run::*;
#[cfg(test)]
#[allow(unused_imports)]
use settlement_waiter::*;
#[cfg(test)]
#[allow(unused_imports)]
use execution::*;
#[cfg(test)]
#[allow(unused_imports)]
use runs::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::*;
#[cfg(test)]
#[allow(unused_imports)]
use scheduler::*;
#[cfg(test)]
#[allow(unused_imports)]
use triggers::*;
#[cfg(test)]
#[allow(unused_imports)]
use once_wait::*;
#[cfg(test)]
#[allow(unused_imports)]
use pr_watch::*;
#[cfg(test)]
#[allow(unused_imports)]
use github_events::*;

pub use types::{
    MAX_NOTEPAD_KEY_BYTES, MAX_NOTEPAD_TOTAL_BYTES, ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
    RoutineCommandError, RoutineRunRecord, SUPPORTED_EVENT_KINDS, SUPPORTED_OUTPUT_ACTIONS,
};
pub(crate) use types::is_heartbeat_ok;

pub use cron::{CronSchedule, next_cron_after, parse_cron_expr, retry_backoff_secs};

pub use validation::{
    routine_permission_for_agent_mode, sync_agent_routines_permission_mode,
    sync_all_routines_permission_mode,
};
pub(crate) use validation::{
    dispatch_routine_to_remote_node, dispatch_routine_to_remote_node_with,
    effective_routine_node_id,
};

pub use notepad::{
    routine_notepad_delete_at, routine_notepad_get_at, routine_notepad_list_at,
    routine_notepad_set_at,
};

pub(crate) use prompt::{apply_oneshot_disable_in_list, is_routine_expired};

pub use precheck::{
    ARGOS_HEARTBEAT_PRECHECK_CMD, ArgosHeartbeatPrecheckSignals,
    collect_argos_heartbeat_signals_at, evaluate_argos_heartbeat_signals,
    evaluate_argos_heartbeat_signals_with_watermark,
};
pub(crate) use precheck::{
    compute_pending_items_watermark_at, run_precheck_command, run_precheck_command_with_expect,
};

pub use records::routine_collection_snapshot;

pub(crate) use circuit_breaker::{
    RoutineCircuitBreakerResult, apply_routine_circuit_breaker_in_record,
    apply_routine_circuit_breaker_with_error_in_record, evaluate_routine_hard_budget_in_record,
    record_routine_budget_usage_in_record, record_routine_circuit_breaker_needs_you_at,
    record_routine_trust_outcome_in_record,
};

pub(crate) use outcome::sanitize_routine_notification_summary;
#[cfg(test)]
pub(crate) use outcome::strip_structured_directives_from_text;

pub(crate) use execution::try_budget_gate_and_remote_dispatch_with;

pub use runs::*;
pub use commands::*;

pub use scheduler::{
    run_nightly_memory_consolidation_at, run_workspace_signal_backlog_seed_at,
    tick_due_routines_at,
};

pub use triggers::{
    ensure_starter_routine_for_posture, poll_workspace_git_events,
    run_hourly_skill_curator_housekeeping_at, start_routine_scheduler,
    trigger_session_open_routines, trigger_session_open_routines_at,
    trigger_session_open_routines_for_workspace, trigger_session_open_routines_for_workspace_at,
};

pub use once_wait::{
    active_once_wait_for_item, evaluate_once_wait_expiry, is_once_wait_routine,
    ONCE_WAIT_DEFAULT_EXPIRY_MS, ONCE_WAIT_MAX_DEADLINE_MS,
};

pub use pr_watch::*;

pub use github_events::{
    has_enabled_github_event_routines, poll_github_events, GITHUB_EVENT_KINDS,
    GITHUB_POLL_INTERVAL_MS,
};
