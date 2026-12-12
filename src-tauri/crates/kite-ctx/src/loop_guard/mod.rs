//! Per-turn failure-loop detection, adaptive per-repository p90 envelopes, and redirect cascade.

pub mod envelope;
pub mod judge;
pub mod rules;
pub mod shell_edits;
pub mod state;
pub mod turn;
pub mod verify_parse;

pub use envelope::{
    adapt_thresholds, load_envelope, p90, record_turn, save_envelope, EnvelopeTracker,
    BACKSTOP_ENVELOPE_MULTIPLIER, DEFAULT_ENVELOPE_MARGIN, DEFAULT_MIN_SAMPLES, MAX_RESOLVED_TURNS,
};
pub use judge::{
    is_judge_stale, next_judge_gap, parse_judge_verdict, JudgePrompt, JudgeVerdict,
    LoopJudgeBackend, NoopJudgeBackend, JUDGE_BACKOFF_INITIAL, JUDGE_BACKOFF_MAX,
    JUDGE_BACKOFF_STEP, JUDGE_STALE_TIMEOUT_SECS, NUDGE_WRITER_SYSTEM, STUCK_JUDGE_SYSTEM,
};
pub use rules::{
    assess_abort, gate_for_judge, is_stuck, nudge_text, scaled_thresholds, LoopDecision,
    LoopThresholds,
};
pub use shell_edits::{shell_edit_targets, shell_revert_targets, strip_heredocs};
pub use state::{failure_signature, normalize_basename, SpiralSnapshot, SpiralState, RECENT_CAP};
pub use turn::{LoopGuardEventRow, LoopGuardRepoStats, LoopGuardStore, TurnGuard};
pub use verify_parse::{
    exit_status_covers, is_verify_command, runner_verdict, status_of_tests, TestExitStatus,
};
