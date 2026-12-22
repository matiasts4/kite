//! Authoritative persistent-session liveness tracking and mid-turn invalidation settlement.
//!
//! Ensures `pump_persistent_session` never loops indefinitely when its backing session is
//! detached (`NotAttached`), stopped, reaped, replaced by a newer generation, silently idle,
//! or its transport dies without emitting `Exit`/`TurnEnded`. Also provides the single
//! canonical mid-turn invalidation helper used by `configure_thread` and workspace updates.

use std::ops::ControlFlow;

use serde_json::Value;

use crate::chat::session::{SessionError, SessionEvent, SessionPollSnapshot, SessionState};
use crate::chat::utils::chat_log;
use crate::persist::threads;

use super::antigravity_fallback::{
    brain_logs_dir_for_session, has_active_native_swarm_workers, ACTIVE_NATIVE_SWARM_WINDOW,
};
use super::antigravity_recovery::{settle_or_recover_persistent_outcome, PersistentPumpLoopState};
use super::settle::finish_run_with_options;
use super::state::{emit_note_item, emit_notice_item, live_turns, session_manager};
use super::turn::{
    prune_quiet_turn_note, resolve_antigravity_poll_outcome_in_dir, settle_persistent_turn_outcome,
};

/// Consecutive empty polls in `Idle`/`Completed`/`Prepared` before declaring the turn settled.
pub(crate) const IDLE_SETTLE_POLLS: u8 = 2;
/// Consecutive empty polls with `spawn_count > 0 && !transport_alive` before declaring abrupt exit.
pub(crate) const DEAD_TRANSPORT_SETTLE_POLLS: u8 = 4;

/// Lightweight non-event metadata extracted from [`SessionPollSnapshot`] with zero event cloning.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct SessionLivenessMeta {
    pub(crate) state: SessionState,
    pub(crate) generation: u64,
    pub(crate) spawn_count: u32,
    pub(crate) transport_alive: bool,
    pub(crate) replaced: bool,
}

/// Splits a lock-free poll result into owned events/handles plus lightweight liveness metadata.
pub(crate) fn extract_poll_parts(
    poll: Result<SessionPollSnapshot, SessionError>,
) -> (
    Vec<SessionEvent>,
    Option<String>,
    Option<String>,
    Result<SessionLivenessMeta, SessionError>,
) {
    match poll {
        Ok(snap) => {
            let meta = SessionLivenessMeta {
                state: snap.state,
                generation: snap.generation,
                spawn_count: snap.spawn_count,
                transport_alive: snap.transport_alive,
                replaced: snap.replaced,
            };
            (
                snap.events,
                snap.resume_handle,
                snap.transport_resume_handle,
                Ok(meta),
            )
        }
        Err(err) => (Vec::new(), None, None, Err(err)),
    }
}

/// Action returned by [`PumpLivenessTracker::evaluate`] when no terminal event was drained.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LivenessAction {
    Continue,
    /// Session was removed, replaced, stopped, interrupted, or reaped externally.
    SettleDetached { reason: &'static str },
    /// Session returned to `Idle`/`Completed`/`Prepared` without delivering a completion event.
    SettleIdleWithoutCompletion,
    /// Backing transport failed or died silently without emitting `Exit`/`TurnEnded`.
    SettleAbruptExit { reason: &'static str },
}

/// Pure, deterministic liveness state machine owned by one `pump_persistent_session` loop.
#[derive(Debug, Default)]
pub(crate) struct PumpLivenessTracker {
    expected_generation: Option<u64>,
    idle_empty_polls: u8,
    dead_transport_empty_polls: u8,
}

impl PumpLivenessTracker {
    pub(crate) fn new(expected_generation: Option<u64>) -> Self {
        Self {
            expected_generation,
            idle_empty_polls: 0,
            dead_transport_empty_polls: 0,
        }
    }

    pub(crate) fn reset_after_recovery(&mut self) {
        self.idle_empty_polls = 0;
        self.dead_transport_empty_polls = 0;
    }

    pub(crate) fn evaluate(
        &mut self,
        meta_result: &Result<SessionLivenessMeta, SessionError>,
        had_events: bool,
    ) -> LivenessAction {
        let meta = match meta_result {
            Ok(meta) => *meta,
            Err(SessionError::NotAttached(_)) => {
                return LivenessAction::SettleDetached {
                    reason: "The provider session was closed before the turn completed.",
                };
            }
            Err(_) => {
                return LivenessAction::SettleDetached {
                    reason: "The provider session is no longer available.",
                };
            }
        };

        if had_events {
            self.idle_empty_polls = 0;
            self.dead_transport_empty_polls = 0;
            self.expected_generation.get_or_insert(meta.generation);
            return LivenessAction::Continue;
        }

        let expected = *self.expected_generation.get_or_insert(meta.generation);
        if meta.replaced || meta.generation != expected {
            return LivenessAction::SettleDetached {
                reason: "The provider session was replaced before the turn completed.",
            };
        }

        match meta.state {
            SessionState::Closed | SessionState::Interrupted => LivenessAction::SettleDetached {
                reason: "The provider session was stopped before the turn completed.",
            },
            SessionState::Reaped | SessionState::Resumable => LivenessAction::SettleDetached {
                reason: "The provider session closed while idle before the turn completed.",
            },
            SessionState::Failed => LivenessAction::SettleAbruptExit {
                reason: "The provider session failed unexpectedly.",
            },
            SessionState::Prepared => {
                self.idle_empty_polls = 0;
                self.dead_transport_empty_polls = 0;
                LivenessAction::Continue
            }
            SessionState::Idle | SessionState::Completed => {
                self.dead_transport_empty_polls = 0;
                self.idle_empty_polls = self.idle_empty_polls.saturating_add(1);
                if self.idle_empty_polls >= IDLE_SETTLE_POLLS {
                    LivenessAction::SettleIdleWithoutCompletion
                } else {
                    LivenessAction::Continue
                }
            }
            SessionState::Running
            | SessionState::Waiting
            | SessionState::Starting
            | SessionState::Resurrecting => {
                self.idle_empty_polls = 0;
                if meta.spawn_count > 0 && !meta.transport_alive {
                    self.dead_transport_empty_polls =
                        self.dead_transport_empty_polls.saturating_add(1);
                    if self.dead_transport_empty_polls >= DEAD_TRANSPORT_SETTLE_POLLS {
                        LivenessAction::SettleAbruptExit {
                            reason: "The provider process exited unexpectedly without sending a completion event.",
                        }
                    } else {
                        LivenessAction::Continue
                    }
                } else {
                    self.dead_transport_empty_polls = 0;
                    LivenessAction::Continue
                }
            }
        }
    }
}

/// Returns `true` when `run_id` is already closing, finished, or absent from `live_turns`.
pub(crate) fn is_run_closed_or_finished(run_id: &str) -> bool {
    live_turns()
        .lock()
        .map(|live| {
            live.runs
                .get(run_id)
                .map(|run| run.finished || run.closing)
                .unwrap_or(true)
        })
        .unwrap_or(true)
}

/// Evaluates [`PumpLivenessTracker`] and settles orphaned persistent turns cleanly.
#[allow(clippy::too_many_arguments)]
pub(crate) fn check_and_settle_if_orphaned(
    tracker: &mut PumpLivenessTracker,
    meta_result: &Result<SessionLivenessMeta, SessionError>,
    had_events: bool,
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    driver_name: &str,
    observed_conversation_id: Option<&str>,
    pending_notices: Vec<String>,
    state: &mut PersistentPumpLoopState<'_>,
) -> ControlFlow<()> {
    let action = tracker.evaluate(meta_result, had_events);
    if action == LivenessAction::Continue {
        for notice in pending_notices {
            emit_notice_item(thread_id, run_id, &notice);
        }
        return ControlFlow::Continue(());
    }
    if is_run_closed_or_finished(run_id) {
        return ControlFlow::Break(());
    }

    prune_quiet_turn_note(thread_id, Some(run_id));
    chat_log(&format!(
        "pump_persistent_session: settling orphaned run thread={} run={} action={:?}",
        thread_id, run_id, action
    ));

    match action {
        LivenessAction::Continue => ControlFlow::Continue(()),
        LivenessAction::SettleAbruptExit { reason } => {
            let flow = settle_or_recover_persistent_outcome(
                thread_id,
                run_id,
                assistant_id,
                driver_name,
                observed_conversation_id,
                true,
                pending_notices,
                (false, reason.to_string()),
                state,
            );
            if flow.is_continue() {
                tracker.reset_after_recovery();
            }
            flow
        }
        LivenessAction::SettleDetached { reason } => {
            let logs_dir = observed_conversation_id.and_then(brain_logs_dir_for_session);
            let (ok, error) = resolve_antigravity_poll_outcome_in_dir(
                thread_id,
                run_id,
                assistant_id,
                driver_name,
                logs_dir.as_deref(),
                observed_conversation_id,
                *state.turn_started_at_ms,
                *state.last_stdout_step_index,
                state.fallback,
                true,
                pending_notices,
                (false, reason.to_string()),
            );
            settle_persistent_turn_outcome(thread_id, run_id, ok, &error);
            ControlFlow::Break(())
        }
        LivenessAction::SettleIdleWithoutCompletion => {
            let logs_dir = observed_conversation_id.and_then(brain_logs_dir_for_session);
            if logs_dir
                .as_deref()
                .is_some_and(|dir| has_active_native_swarm_workers(dir, ACTIVE_NATIVE_SWARM_WINDOW))
            {
                tracker.reset_after_recovery();
                return ControlFlow::Continue(());
            }
            let has_assistant_text = live_turns()
                .lock()
                .ok()
                .and_then(|live| {
                    live.runs
                        .get(run_id)
                        .map(|run| !run.assistant_text.trim().is_empty())
                })
                .unwrap_or(false);
            let initial_outcome = if has_assistant_text {
                (true, String::new())
            } else {
                (
                    false,
                    "The provider session became idle without sending a turn completion event."
                        .to_string(),
                )
            };
            let (ok, error) = resolve_antigravity_poll_outcome_in_dir(
                thread_id,
                run_id,
                assistant_id,
                driver_name,
                logs_dir.as_deref(),
                observed_conversation_id,
                *state.turn_started_at_ms,
                *state.last_stdout_step_index,
                state.fallback,
                true,
                pending_notices,
                initial_outcome,
            );
            settle_persistent_turn_outcome(thread_id, run_id, ok, &error);
            ControlFlow::Break(())
        }
    }
}

/// Stops and removes `thread_id`'s session without holding `Mutex<SessionManager>` across I/O,
/// and settles any active `TurnRun` cleanly so callers like `configure_thread` or workspace
/// updates can never leave a thread permanently stuck in `"running"`.
///
/// Returns `true` if an active `TurnRun` was settled.
pub(crate) fn invalidate_thread_session_and_settle_active_run(
    thread_id: &str,
    reason: &str,
) -> bool {
    let active_run = {
        let live = live_turns().lock().unwrap();
        live.by_thread.get(thread_id).and_then(|rid| {
            live.runs
                .get(rid)
                .filter(|run| !run.finished && !run.closing)
                .map(|run| (rid.clone(), run.child.clone()))
        })
    };

    let settled_active_run = if let Some((run_id, child)) = active_run {
        if let Some(child) = child {
            if let Ok(mut ch) = child.lock() {
                let _ = ch.kill();
            }
        }
        if !reason.trim().is_empty() {
            emit_note_item(thread_id, &run_id, reason);
        }
        finish_run_with_options(&run_id, false, true, reason, true);
        true
    } else {
        false
    };

    let _ = crate::chat::session::invalidate_session_lockfree(session_manager(), thread_id);
    settled_active_run
}

/// Invalidates a thread session after `configure_thread` changed context/provider/workspace,
/// settling any active turn and returning the refreshed thread snapshot when mutated.
pub(crate) fn invalidate_after_thread_reconfigure(
    thread_id: &str,
    fresh_context: bool,
    switched_provider: bool,
) -> Option<Value> {
    let reason = if fresh_context {
        "Turn stopped because a fresh session context was requested."
    } else if switched_provider {
        "Turn stopped because the thread provider changed."
    } else {
        "Turn stopped because the thread workspace changed."
    };
    if !invalidate_thread_session_and_settle_active_run(thread_id, reason) {
        return None;
    }
    threads()
        .lock()
        .ok()
        .and_then(|list| {
            list.iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .cloned()
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::runtime::state::TurnRun;
    use crate::chat::runtime::turn::{is_turn_running, pump_persistent_session};
    use crate::chat::session::{ScriptedTransport, SessionMode, SessionSpec};
    use crate::chat::threads::{blank_thread, configure_thread, replace_thread};
    use crate::chat::utils::now_ms;
    use serde_json::json;
    use std::time::{Duration, Instant};

    struct TestThreadCleanup {
        thread_id: String,
        run_id: String,
    }

    impl Drop for TestThreadCleanup {
        fn drop(&mut self) {
            if let Ok(mut live) = live_turns().lock() {
                if let Some(run) = live.runs.get_mut(&self.run_id) {
                    run.closing = true;
                    run.finished = true;
                }
                live.by_thread.remove(&self.thread_id);
                live.runs.remove(&self.run_id);
            }
            let _ =
                crate::chat::session::invalidate_session_lockfree(session_manager(), &self.thread_id);
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| {
                    t.get("id").and_then(|v| v.as_str()) != Some(self.thread_id.as_str())
                });
            }
        }
    }

    fn setup_running_persistent_thread(
        prefix: &str,
    ) -> (String, String, String, ScriptedTransport, TestThreadCleanup) {
        let tid = format!("{prefix}-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("run-{prefix}-{}", uuid::Uuid::new_v4().simple());
        let aid = format!("a{}", uuid::Uuid::new_v4().simple());

        let mut thread = blank_thread(&tid, None, "Liveness Test", "antigravity", Some("ws-a"));
        thread["status"] = json!("running");
        thread["providerSessionId"] = json!("conv-liveness-1");
        thread["items"] = json!([
            { "id": "u1", "kind": "user", "text": "continue", "streaming": false },
            { "id": aid.clone(), "kind": "assistant", "text": "", "streaming": true }
        ]);
        replace_thread(&thread);

        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                TurnRun {
                    revision: String::new(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: aid.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: std::collections::HashMap::new(),
                },
            );
        }

        let transport = ScriptedTransport::new().with_resume_handle("conv-liveness-1");
        let probe = transport.clone();
        {
            let mut mgr = session_manager().lock().unwrap();
            let spec = SessionSpec {
                thread_id: tid.clone(),
                driver: "antigravity".to_string(),
                connection_id: None,
                working_directory: Some(".".to_string()),
                mode: SessionMode::Persistent,
                recipe: None,
                resume_handle: Some("conv-liveness-1".to_string()),
                extra_env: Vec::new(),
            };
            mgr.attach(spec, Box::new(transport)).unwrap();
            mgr.send_turn(&tid, &rid, "continue").unwrap();
        }

        let cleanup = TestThreadCleanup {
            thread_id: tid.clone(),
            run_id: rid.clone(),
        };
        (tid, rid, aid, probe, cleanup)
    }

    fn wait_until_not_running(tid: &str, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        while Instant::now() < deadline {
            let status_running = threads()
                .lock()
                .ok()
                .and_then(|list| {
                    list.iter()
                        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(tid))
                        .and_then(|t| t.get("status").and_then(|v| v.as_str()).map(str::to_string))
                })
                .as_deref()
                == Some("running");
            if !is_turn_running(tid) && !status_running {
                return true;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        false
    }

    fn meta(state: SessionState, generation: u64, alive: bool, replaced: bool) -> SessionLivenessMeta {
        SessionLivenessMeta {
            state,
            generation,
            spawn_count: 1,
            transport_alive: alive,
            replaced,
        }
    }

    #[test]
    fn tracker_classifies_all_orphaned_states_deterministically() {
        let mut t = PumpLivenessTracker::new(Some(1));
        assert_eq!(
            t.evaluate(&Ok(meta(SessionState::Running, 1, true, false)), false),
            LivenessAction::Continue
        );
        assert!(matches!(
            t.evaluate(&Err(SessionError::NotAttached("x".into())), false),
            LivenessAction::SettleDetached { .. }
        ));
        assert!(matches!(
            t.evaluate(&Ok(meta(SessionState::Running, 2, true, false)), false),
            LivenessAction::SettleDetached { .. }
        ));
        assert!(matches!(
            t.evaluate(&Ok(meta(SessionState::Running, 1, true, true)), false),
            LivenessAction::SettleDetached { .. }
        ));
        assert!(matches!(
            t.evaluate(&Ok(meta(SessionState::Closed, 1, false, false)), false),
            LivenessAction::SettleDetached { .. }
        ));
        assert!(matches!(
            t.evaluate(&Ok(meta(SessionState::Interrupted, 1, false, false)), false),
            LivenessAction::SettleDetached { .. }
        ));
        assert!(matches!(
            t.evaluate(&Ok(meta(SessionState::Reaped, 1, false, false)), false),
            LivenessAction::SettleDetached { .. }
        ));
        assert!(matches!(
            t.evaluate(&Ok(meta(SessionState::Failed, 1, false, false)), false),
            LivenessAction::SettleAbruptExit { .. }
        ));

        // Silent Idle/Completed requires IDLE_SETTLE_POLLS consecutive empty polls.
        let mut t_idle = PumpLivenessTracker::new(Some(1));
        assert_eq!(
            t_idle.evaluate(&Ok(meta(SessionState::Idle, 1, true, false)), false),
            LivenessAction::Continue
        );
        assert_eq!(
            t_idle.evaluate(&Ok(meta(SessionState::Idle, 1, true, false)), false),
            LivenessAction::SettleIdleWithoutCompletion
        );

        // SessionState::Prepared must never prematurely settle before the turn even starts running.
        let mut t_prepared = PumpLivenessTracker::new(Some(1));
        for _ in 0..4 {
            assert_eq!(
                t_prepared.evaluate(&Ok(meta(SessionState::Prepared, 1, true, false)), false),
                LivenessAction::Continue
            );
        }

        // Silent dead transport requires DEAD_TRANSPORT_SETTLE_POLLS consecutive empty polls,
        // and resets whenever a live event arrives.
        let mut t_dead = PumpLivenessTracker::new(Some(1));
        for _ in 0..(DEAD_TRANSPORT_SETTLE_POLLS - 1) {
            assert_eq!(
                t_dead.evaluate(&Ok(meta(SessionState::Running, 1, false, false)), false),
                LivenessAction::Continue
            );
        }
        assert_eq!(
            t_dead.evaluate(&Ok(meta(SessionState::Running, 1, false, false)), true),
            LivenessAction::Continue
        );
        for _ in 0..(DEAD_TRANSPORT_SETTLE_POLLS - 1) {
            assert_eq!(
                t_dead.evaluate(&Ok(meta(SessionState::Running, 1, false, false)), false),
                LivenessAction::Continue
            );
        }
        assert!(matches!(
            t_dead.evaluate(&Ok(meta(SessionState::Running, 1, false, false)), false),
            LivenessAction::SettleAbruptExit { .. }
        ));
    }

    #[test]
    fn pump_settles_promptly_when_session_is_invalidated_mid_turn_by_configure_thread() {
        let (tid, rid, aid, _probe, _cleanup) = setup_running_persistent_thread("inval-cfg");
        pump_persistent_session(tid.clone(), rid.clone(), aid.clone());
        std::thread::sleep(Duration::from_millis(60));

        // Simulate mid-turn workspace switch (identical to Night Court afecd34f failure mode).
        let updated = configure_thread(&tid, &json!({ "workspaceId": "ws-b" }));
        assert_ne!(
            updated["status"],
            json!("running"),
            "configure_thread must return refreshed non-running thread snapshot"
        );
        assert_eq!(updated["providerSessionId"], Value::Null);

        assert!(
            wait_until_not_running(&tid, Duration::from_millis(1200)),
            "thread must settle out of running when configure_thread invalidates its active session"
        );
    }

    #[test]
    fn pump_settles_promptly_when_session_is_stopped_directly_without_cancel_turn() {
        let (tid, rid, aid, _probe, _cleanup) = setup_running_persistent_thread("direct-stop");
        pump_persistent_session(tid.clone(), rid.clone(), aid.clone());
        std::thread::sleep(Duration::from_millis(60));

        // Direct stop pushes "stopped" outside poll_session_locked and transitions state -> Closed.
        session_manager().lock().unwrap().stop(&tid).unwrap();

        assert!(
            wait_until_not_running(&tid, Duration::from_millis(1200)),
            "pump_persistent_session must settle when session transitions to Closed/Stopped"
        );
    }

    #[test]
    fn pump_settles_promptly_when_session_is_detached_directly() {
        let (tid, rid, aid, _probe, _cleanup) = setup_running_persistent_thread("direct-detach");
        pump_persistent_session(tid.clone(), rid.clone(), aid.clone());
        std::thread::sleep(Duration::from_millis(60));

        // Direct invalidate_session removes the slot from SessionManager -> poll returns Err(NotAttached).
        session_manager().lock().unwrap().invalidate_session(&tid);

        assert!(
            wait_until_not_running(&tid, Duration::from_millis(1200)),
            "pump_persistent_session must settle on SessionError::NotAttached instead of looping forever"
        );
    }

    #[test]
    fn pump_settles_promptly_when_transport_dies_silently_without_exit_event() {
        let (tid, rid, aid, probe, _cleanup) = setup_running_persistent_thread("silent-death");
        pump_persistent_session(tid.clone(), rid.clone(), aid.clone());
        std::thread::sleep(Duration::from_millis(60));

        // Transport dies without pushing TransportEvent::Exit or TurnEnded.
        probe.mark_dead();

        assert!(
            wait_until_not_running(&tid, Duration::from_millis(2000)),
            "pump_persistent_session must settle when backing transport dies silently"
        );
    }
}
