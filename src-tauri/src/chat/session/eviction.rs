use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

use crate::chat::utils::now_ms;

use super::*;

pub(super) fn reap_locked_session(
    session: &mut ManagedSession,
    require_idle: bool,
) -> Result<Option<String>, SessionError> {
    if require_idle
        && (session.record.mode != SessionMode::Persistent || !session.record.is_idle())
    {
        return Err(SessionError::NotResumable(session.record.thread_id.clone()));
    }
    capture_resume_handle(session);
    session.transport.stop().map_err(SessionError::Transport)?;
    session.record.state = SessionState::Reaped;
    let handle = session.record.resume_handle.clone();
    crate::logger::log_session_diag(&format!(
        "session_reaped thread={} driver={} multiplexed={} has_handle={}",
        session.record.thread_id,
        session.record.driver,
        session.transport.is_multiplexed(),
        handle.is_some()
    ));
    clear_heavy_session_payloads(session);
    settle_approvals(session, "reaped");
    push_event(session, "reaped", json!({ "resumeHandle": handle }));
    Ok(handle)
}

/// Reaps timed-out idle persistent sessions without holding `Mutex<SessionManager>`
/// while calling `transport.stop()`.
pub fn reap_idle_sessions_lockfree(
    manager: &Mutex<SessionManager>,
    idle_timeout_ms: i64,
) -> Vec<String> {
    reap_idle_sessions_tiered_lockfree(manager, idle_timeout_ms, idle_timeout_ms)
}

/// Reaps timed-out idle persistent sessions using separate idle windows for heavy
/// dedicated processes vs lightweight multiplexed transports, without holding
/// `Mutex<SessionManager>` while calling `transport.stop()`.
pub fn reap_idle_sessions_tiered_lockfree(
    manager: &Mutex<SessionManager>,
    heavy_idle_timeout_ms: i64,
    multiplexed_idle_timeout_ms: i64,
) -> Vec<String> {
    let now = now_ms();
    let candidates: Vec<(String, Arc<Mutex<ManagedSession>>)> = {
        let mgr = lock_manager(manager);
        mgr.sessions
            .iter()
            .filter_map(|(id, arc)| {
                let mut session = lock_session(arc);
                let timeout_ms = if session.transport.is_multiplexed() {
                    multiplexed_idle_timeout_ms
                } else {
                    heavy_idle_timeout_ms
                };
                let eligible = !session.reaping
                    && session.record.mode == SessionMode::Persistent
                    && session.record.is_idle()
                    && (now - session.record.last_active_at_ms) >= timeout_ms;
                if eligible {
                    session.reaping = true;
                    Some((id.clone(), Arc::clone(arc)))
                } else {
                    None
                }
            })
            .collect()
    };

    let mut reaped = Vec::new();
    for (thread_id, arc) in candidates {
        let mut session = lock_session(&arc);
        let outcome = reap_locked_session(&mut session, true);
        session.reaping = false;
        if outcome.is_ok() {
            reaped.push(thread_id);
        }
    }
    reaped
}

impl SessionManager {
    /// A provider exit settles pending approvals and ends the turn.
    pub fn handle_exit(
        &mut self,
        thread_id: &str,
        code: Option<i32>,
        error: Option<String>,
    ) -> Result<(), SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        apply_exit(&mut session, code, error);
        Ok(())
    }

    pub fn status(&self, thread_id: &str) -> Option<SessionRecord> {
        self.sessions
            .get(thread_id)
            .map(|arc| lock_session(arc).record.clone())
    }

    pub fn snapshot_warm_states(&self) -> std::collections::HashMap<String, (bool, String)> {
        self.sessions
            .iter()
            .map(|(tid, arc)| {
                let rec = &lock_session(arc).record;
                let warm = rec.is_warm();
                let state = if warm && rec.is_idle() {
                    "warm".to_string()
                } else {
                    rec.state.as_str().to_string()
                };
                (tid.clone(), (warm, state))
            })
            .collect()
    }

    /// Returns the active conversation handle from either the session record or its
    /// underlying transport (surviving mid-turn account-switch handle clears on future turns).
    pub fn transport_resume_handle(&self, thread_id: &str) -> Option<String> {
        self.sessions
            .get(thread_id)
            .and_then(|arc| session_transport_resume_handle(&lock_session(arc)))
    }

    pub fn events_since(&self, thread_id: &str, sequence: u64) -> Vec<SessionEvent> {
        self.sessions
            .get(thread_id)
            .map(|arc| {
                lock_session(arc)
                    .events
                    .iter()
                    .filter(|event| event.sequence > sequence)
                    .cloned()
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn active_thread_count(&self) -> usize {
        self.sessions
            .values()
            .filter(|arc| lock_session(arc).record.state != SessionState::Closed)
            .count()
    }

    /// Stops warm/idle sessions matching `canonical_driver` (normalizing `agy` <-> `antigravity`)
    /// and clears stored `resume_handle` values so subsequent turns never reuse stale credentials.
    pub fn evict_provider_sessions(&mut self, canonical_driver: &str) -> Vec<String> {
        let norm = |s: &str| match s.trim().to_ascii_lowercase().as_str() {
            "agy" => "antigravity".to_string(),
            other => other.to_string(),
        };
        let target = norm(canonical_driver);
        let matching: Vec<(String, Arc<Mutex<ManagedSession>>)> = self
            .sessions
            .iter()
            .filter_map(|(id, arc)| {
                let session = lock_session(arc);
                (norm(&session.record.driver) == target).then(|| (id.clone(), Arc::clone(arc)))
            })
            .collect();

        let mut evicted = Vec::new();
        for (thread_id, arc) in matching {
            let mut session = lock_session(&arc);
            // Always clear persisted resume handle and mark handle_cleared so no subsequent
            // capture or re-attach resurrects an old account's handle.
            session.record.resume_handle = None;
            session.handle_cleared = true;
            crate::logger::log_session_diag(&format!(
                "account_evict thread={} driver={} state={}",
                thread_id,
                session.record.driver,
                session.record.state.as_str()
            ));

            // Leave actively streaming turns running until they settle cleanly.
            if matches!(
                session.record.state,
                SessionState::Running | SessionState::Waiting | SessionState::Starting
            ) {
                continue;
            }

            if !matches!(
                session.record.state,
                SessionState::Reaped
                    | SessionState::Closed
                    | SessionState::Failed
                    | SessionState::Resumable
            ) {
                let _ = session.transport.stop();
            }
            if session.record.state != SessionState::Closed {
                session.record.state = SessionState::Reaped;
                clear_heavy_session_payloads(&mut session);
                settle_approvals(&mut session, "accountSwitch");
                let driver = session.record.driver.clone();
                push_event(
                    &mut session,
                    "evicted",
                    json!({ "driver": driver, "reason": "accountSwitch" }),
                );
            } else {
                settle_approvals(&mut session, "accountSwitch");
            }
            evicted.push(thread_id);
        }
        evicted
    }

    pub fn reap_session(&mut self, thread_id: &str) -> Result<Option<String>, SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        reap_locked_session(&mut session, false)
    }

    /// Immediately reaps an ephemeral subagent session once its turn settles,
    /// stopping any active transport and clearing heavy buffered event payloads
    /// while preserving `resume_handle` for subsequent follow-up turns.
    pub fn reap_if_ephemeral(&mut self, thread_id: &str) -> bool {
        if !self.is_ephemeral(thread_id) {
            return false;
        }
        self.ephemeral_threads.remove(thread_id);

        let Some(session_arc) = self.sessions.get(thread_id).cloned() else {
            return false;
        };
        let mut session = lock_session(&session_arc);
        if session.record.state == SessionState::Closed {
            return false;
        }

        capture_resume_handle(&mut session);
        let should_stop = session.record.state != SessionState::Reaped
            && session.record.state != SessionState::Prepared
            && (session.transport.is_alive()
                || matches!(
                    session.record.state,
                    SessionState::Starting
                        | SessionState::Running
                        | SessionState::Waiting
                        | SessionState::Idle
                        | SessionState::Resurrecting
                        | SessionState::Completed
                ));
        if should_stop {
            let _ = session.transport.stop();
        }

        session.record.state = SessionState::Reaped;
        let handle = session.record.resume_handle.clone();
        clear_heavy_session_payloads(&mut session);
        settle_approvals(&mut session, "ephemeralReap");
        push_event(
            &mut session,
            "reaped",
            json!({ "resumeHandle": handle, "reason": "ephemeralReap" }),
        );
        true
    }

    pub fn reap_idle_sessions(&mut self, idle_timeout_ms: i64) -> Vec<String> {
        let now = now_ms();
        let to_reap: Vec<String> = self
            .sessions
            .iter()
            .filter_map(|(id, arc)| {
                let session = lock_session(arc);
                let eligible = session.record.mode == SessionMode::Persistent
                    && session.record.is_idle()
                    && (now - session.record.last_active_at_ms) >= idle_timeout_ms;
                eligible.then(|| id.clone())
            })
            .collect();

        let mut reaped = Vec::new();
        for thread_id in to_reap {
            if self.reap_session(&thread_id).is_ok() {
                reaped.push(thread_id);
            }
        }
        reaped
    }

    pub fn warm_count(&self) -> usize {
        self.sessions
            .values()
            .filter(|arc| lock_session(arc).record.is_warm())
            .count()
    }

    pub fn heavy_warm_count(&self) -> usize {
        self.sessions
            .values()
            .filter(|arc| {
                let session = lock_session(arc);
                session.record.is_warm() && !session.transport.is_multiplexed()
            })
            .count()
    }

    pub fn multiplexed_warm_count(&self) -> usize {
        self.sessions
            .values()
            .filter(|arc| {
                let session = lock_session(arc);
                session.record.is_warm() && session.transport.is_multiplexed()
            })
            .count()
    }

    pub(super) fn pop_tiered_lru_eviction_candidates(
        &mut self,
        exclude_thread_id: Option<&str>,
        max_heavy: usize,
        max_multiplexed: usize,
    ) -> Vec<(String, Arc<Mutex<ManagedSession>>)> {
        let mut heavy_warm = 0usize;
        let mut mux_warm = 0usize;
        let mut idle_candidates: Vec<(String, i64, bool, Arc<Mutex<ManagedSession>>)> = Vec::new();

        for (id, arc) in &self.sessions {
            let session = lock_session(arc);
            if session.reaping {
                continue;
            }
            let is_excluded = exclude_thread_id.is_some_and(|ex| ex == id);
            let is_mux = session.transport.is_multiplexed();
            if session.record.is_warm() && !is_excluded {
                if is_mux {
                    mux_warm += 1;
                } else {
                    heavy_warm += 1;
                }
            }
            if !is_excluded
                && session.record.mode == SessionMode::Persistent
                && session.record.is_idle()
            {
                idle_candidates.push((
                    id.clone(),
                    session.record.last_active_at_ms,
                    is_mux,
                    Arc::clone(arc),
                ));
            }
        }

        if heavy_warm <= max_heavy && mux_warm <= max_multiplexed {
            return Vec::new();
        }

        // Oldest first (smallest timestamp, deterministic tie-break on thread_id).
        idle_candidates.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

        let mut selected = Vec::new();
        for (thread_id, _, is_mux, arc) in idle_candidates {
            if is_mux {
                if mux_warm <= max_multiplexed {
                    continue;
                }
            } else if heavy_warm <= max_heavy {
                continue;
            }
            let mut session = lock_session(&arc);
            if session.reaping
                || session.record.mode != SessionMode::Persistent
                || !session.record.is_idle()
            {
                continue;
            }
            session.reaping = true;
            drop(session);
            if is_mux {
                mux_warm = mux_warm.saturating_sub(1);
            } else {
                heavy_warm = heavy_warm.saturating_sub(1);
            }
            selected.push((thread_id, arc));
        }

        selected
    }

    pub(super) fn enforce_tiered_lru_capacity_excluding(
        &mut self,
        exclude_thread_id: Option<&str>,
        max_heavy: usize,
        max_multiplexed: usize,
    ) -> Vec<String> {
        let candidates = self.pop_tiered_lru_eviction_candidates(
            exclude_thread_id,
            max_heavy,
            max_multiplexed,
        );
        let mut reaped = Vec::new();
        for (thread_id, arc) in candidates {
            let mut session = lock_session(&arc);
            let outcome = reap_locked_session(&mut session, true);
            session.reaping = false;
            if outcome.is_ok() {
                reaped.push(thread_id);
            }
        }
        reaped
    }

    pub fn enforce_tiered_lru_capacity(
        &mut self,
        max_heavy: usize,
        max_multiplexed: usize,
    ) -> Vec<String> {
        self.enforce_tiered_lru_capacity_excluding(None, max_heavy, max_multiplexed)
    }

    pub fn enforce_lru_capacity(&mut self, max_warm: usize) -> Vec<String> {
        self.enforce_tiered_lru_capacity(max_warm, max_warm_multiplexed_sessions())
    }

    pub fn stop_all(&mut self) -> Vec<String> {
        let thread_ids: Vec<String> = self
            .sessions
            .iter()
            .filter_map(|(id, arc)| {
                let session = lock_session(arc);
                (session.record.state != SessionState::Closed).then(|| id.clone())
            })
            .collect();

        let mut stopped = Vec::new();
        for thread_id in thread_ids {
            if self.stop(&thread_id).is_ok() {
                stopped.push(thread_id);
            }
        }
        stopped
    }

    pub(super) fn record_command(
        &mut self,
        command_id: &str,
        prompt: &str,
        receipt: SendReceipt,
    ) {
        if !self.commands.contains_key(command_id) {
            while self.commands.len() >= DEFAULT_MAX_COMMAND_RECORDS {
                let Some(oldest) = self.command_order.pop_front() else {
                    break;
                };
                self.commands.remove(&oldest);
            }
            self.command_order.push_back(command_id.to_string());
        }
        self.commands.insert(
            command_id.to_string(),
            CommandRecord {
                prompt: prompt.to_string(),
                receipt,
            },
        );
    }

    pub(super) fn prune_terminal_sessions(&mut self, max_terminal: usize) -> usize {
        let mut terminal: Vec<(String, i64)> = self
            .sessions
            .iter()
            .filter_map(|(id, arc)| {
                let session = lock_session(arc);
                (!session.reaping
                    && matches!(
                        session.record.state,
                        SessionState::Closed
                            | SessionState::Failed
                            | SessionState::Interrupted
                            | SessionState::Completed
                    ))
                .then(|| (id.clone(), session.record.last_active_at_ms))
            })
            .collect();
        if terminal.len() <= max_terminal {
            return 0;
        }
        terminal.sort_by_key(|(_, ts)| *ts);
        let to_remove = terminal.len() - max_terminal;
        let mut removed = 0;
        for (thread_id, _) in terminal.into_iter().take(to_remove) {
            if self.sessions.remove(&thread_id).is_some() {
                self.invalidation_flags.remove(&thread_id);
                self.ephemeral_threads.remove(&thread_id);
                removed += 1;
            }
        }
        removed
    }
}

pub(super) fn spawn_once(session: &mut ManagedSession, resume_handle: Option<String>) -> Result<(), SessionError> {
    session.record.state = SessionState::Starting;
    let spec = TransportSpec {
        session_id: session.record.session_id.clone(),
        driver: session.record.driver.clone(),
        working_directory: session.record.working_directory.clone(),
        mode: session.record.mode,
        recipe_revision: session.record.recipe.as_ref().map(|recipe| recipe.revision.clone()),
        resume_handle,
        extra_env: session.record.extra_env.clone(),
    };
    if let Err(reason) = session.transport.spawn(&spec) {
        session.record.state = SessionState::Failed;
        push_event(session, "failed", json!({ "reason": reason }));
        return Err(SessionError::SpawnFailed(reason));
    }
    session.handle_cleared = false;
    capture_resume_handle(session);
    session.record.state = SessionState::Running;
    push_event(session, "started", json!({ "sessionId": session.record.session_id }));
    Ok(())
}

pub(super) fn apply_exit(session: &mut ManagedSession, code: Option<i32>, error: Option<String>) {
    // The provider may announce its handle after the spawn returned (unless evicted).
    capture_resume_handle(session);
    session.record.state = if error.is_some() {
        SessionState::Failed
    } else if session.record.mode != SessionMode::OneShot && session.record.resume_handle.is_some() {
        SessionState::Resumable
    } else {
        SessionState::Closed
    };
    if matches!(
        session.record.state,
        SessionState::Closed | SessionState::Failed
    ) {
        clear_heavy_session_payloads(session);
    }
    settle_approvals(session, "sessionExit");
    push_event(
        session,
        "exited",
        json!({ "code": code, "error": error, "state": state_name(session.record.state) }),
    );
}

pub(super) fn settle_approvals(session: &mut ManagedSession, reason: &str) {
    let pending: Vec<String> = session.record.pending_approvals.drain(..).collect();
    for request_id in pending {
        push_event(
            session,
            "approvalSettled",
            json!({ "requestId": request_id, "decision": "deny", "reason": reason }),
        );
    }
}

pub(super) fn clear_heavy_session_payloads(session: &mut ManagedSession) {
    session.events.clear();
    session.events.shrink_to_fit();
}

pub(super) fn push_event(session: &mut ManagedSession, kind: &str, payload: Value) {
    session.record.next_sequence += 1;
    while session.events.len() >= DEFAULT_MAX_SESSION_EVENTS {
        session.events.pop_front();
    }
    session.events.push_back(SessionEvent {
        sequence: session.record.next_sequence,
        kind: kind.to_string(),
        payload,
    });
}

pub(super) fn state_name(state: SessionState) -> &'static str {
    match state {
        SessionState::Prepared => "prepared",
        SessionState::Starting => "starting",
        SessionState::Running => "running",
        SessionState::Waiting => "waiting",
        SessionState::Idle => "idle",
        SessionState::Completed => "completed",
        SessionState::Interrupted => "interrupted",
        SessionState::Failed => "failed",
        SessionState::Resumable => "resumable",
        SessionState::Reaped => "reaped",
        SessionState::Resurrecting => "resurrecting",
        SessionState::Closed => "closed",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_persistent_spec(thread_id: &str) -> SessionSpec {
        SessionSpec {
            thread_id: thread_id.to_string(),
            driver: "antigravity".to_string(),
            connection_id: Some("conn-1".to_string()),
            working_directory: Some("E:/kite".to_string()),
            mode: SessionMode::Persistent,
            recipe: None,
            resume_handle: None,
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn reap_if_ephemeral_stops_subagent_preserving_handle_and_ignores_regular_sessions() {
        let mut manager = SessionManager::new();

        let sub_transport = ScriptedTransport::new().with_resume_handle("handle-sub-1");
        manager
            .attach(make_persistent_spec("sub-1"), Box::new(sub_transport.clone()))
            .unwrap();
        manager.set_ephemeral("sub-1", true);
        assert!(manager.is_ephemeral("sub-1"));

        let main_transport = ScriptedTransport::new().with_resume_handle("handle-main-1");
        manager
            .attach(make_persistent_spec("main-1"), Box::new(main_transport.clone()))
            .unwrap();
        assert!(!manager.is_ephemeral("main-1"));

        manager.send_turn("sub-1", "cmd-sub-1", "inspect").unwrap();
        sub_transport.script(TransportEvent::Text("heavy output".to_string()));
        sub_transport.script(TransportEvent::TurnEnded);
        manager.poll("sub-1").unwrap();

        manager.send_turn("main-1", "cmd-main-1", "chat").unwrap();
        main_transport.script(TransportEvent::Text("keep me".to_string()));
        main_transport.script(TransportEvent::TurnEnded);
        manager.poll("main-1").unwrap();

        assert!(!manager.reap_if_ephemeral("main-1"));
        assert_eq!(manager.status("main-1").unwrap().state, SessionState::Idle);
        assert_eq!(main_transport.stop_count(), 0);
        assert!(manager.events_since("main-1", 0).len() >= 2);

        assert!(manager.reap_if_ephemeral("sub-1"));
        assert!(!manager.is_ephemeral("sub-1"));
        assert_eq!(sub_transport.stop_count(), 1);
        let sub_record = manager.status("sub-1").unwrap();
        assert_eq!(sub_record.state, SessionState::Reaped);
        assert_eq!(sub_record.resume_handle.as_deref(), Some("handle-sub-1"));

        let post_reap_events = manager.events_since("sub-1", 0);
        assert_eq!(post_reap_events.len(), 1);
        assert_eq!(post_reap_events[0].kind, "reaped");
        assert_eq!(post_reap_events[0].payload["reason"], "ephemeralReap");

        // Follow-up turn resurrects using the preserved resume handle.
        manager
            .send_turn("sub-1", "cmd-sub-2", "follow-up")
            .unwrap();
        assert_eq!(sub_transport.spawn_count(), 2);
        assert_eq!(
            sub_transport.spawned_specs()[1].resume_handle.as_deref(),
            Some("handle-sub-1")
        );
    }

    #[test]
    fn reap_if_ephemeral_settles_pending_approvals_and_honors_unset() {
        let mut manager = SessionManager::new();

        let waiting_t = ScriptedTransport::new().with_resume_handle("handle-wait");
        manager
            .attach(make_persistent_spec("sub-wait"), Box::new(waiting_t.clone()))
            .unwrap();
        manager.set_ephemeral("sub-wait", true);
        manager.send_turn("sub-wait", "cmd-w", "run").unwrap();
        waiting_t.script(TransportEvent::ApprovalRequest {
            id: "apr-1".to_string(),
            kind: "exec".to_string(),
        });
        manager.poll("sub-wait").unwrap();
        assert_eq!(
            manager.status("sub-wait").unwrap().state,
            SessionState::Waiting
        );

        assert!(manager.reap_if_ephemeral("sub-wait"));
        assert_eq!(waiting_t.stop_count(), 1);
        assert_eq!(
            manager.status("sub-wait").unwrap().state,
            SessionState::Reaped
        );
        let events = manager.events_since("sub-wait", 0);
        assert!(events.iter().any(|ev| {
            ev.kind == "approvalSettled"
                && ev.payload["requestId"] == "apr-1"
                && ev.payload["reason"] == "ephemeralReap"
        }));

        // Toggling ephemeral off prevents reaping.
        let cleared_t = ScriptedTransport::new();
        manager
            .attach(make_persistent_spec("sub-cleared"), Box::new(cleared_t.clone()))
            .unwrap();
        manager.set_ephemeral("sub-cleared", true);
        manager.set_ephemeral("sub-cleared", false);
        manager.start("sub-cleared").unwrap();
        assert!(!manager.reap_if_ephemeral("sub-cleared"));
        assert_eq!(cleared_t.stop_count(), 0);
        assert_eq!(
            manager.status("sub-cleared").unwrap().state,
            SessionState::Running
        );
    }
}
