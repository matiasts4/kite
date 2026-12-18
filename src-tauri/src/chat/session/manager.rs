use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};

use serde_json::json;

use crate::chat::utils::now_ms;

use super::*;

pub(super) struct CommandRecord {
    pub(super) prompt: String,
    pub(super) receipt: SendReceipt,
}

pub(super) struct ManagedSession {
    pub(super) record: SessionRecord,
    pub(super) transport: Box<dyn SessionTransport>,
    pub(super) events: VecDeque<SessionEvent>,
    pub(super) reaping: bool,
    pub(super) replaced: bool,
    pub(super) handle_cleared: bool,
    pub(super) invalidated: Arc<AtomicBool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum StartMode {
    Warm,
    Resumed,
    FreshCold,
    ResumeFallback(ResumeFallbackInfo),
}

/// Owns every live session. One thread has at most one session at a time.
///
/// Lock ordering invariant: never acquire `Mutex<SessionManager>` while holding
/// any per-thread `Mutex<ManagedSession>`. Always clone the `Arc<Mutex<ManagedSession>>`
/// handle, drop the `SessionManager` lock, and then lock the per-thread session.
#[derive(Default)]
pub struct SessionManager {
    pub(super) sessions: HashMap<String, Arc<Mutex<ManagedSession>>>,
    pub(super) invalidation_flags: HashMap<String, Arc<AtomicBool>>,
    pub(super) commands: HashMap<String, CommandRecord>,
    pub(super) command_order: VecDeque<String>,
    pub(super) ephemeral_threads: HashSet<String>,
}

pub(super) fn lock_session<'a>(session: &'a Arc<Mutex<ManagedSession>>) -> MutexGuard<'a, ManagedSession> {
    session
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

pub(super) fn lock_manager<'a>(manager: &'a Mutex<SessionManager>) -> MutexGuard<'a, SessionManager> {
    manager
        .lock()
        .unwrap_or_else(|poison| poison.into_inner())
}

fn canon_driver(driver: &str) -> &str {
    match driver.trim() {
        "agy" => "antigravity",
        other => other,
    }
}

pub(super) fn capture_resume_handle(session: &mut ManagedSession) {
    if session.handle_cleared {
        return;
    }
    if let Some(handle) = session.transport.resume_handle() {
        if !handle.trim().is_empty() {
            session.record.resume_handle = Some(handle);
        }
    }
}

pub(super) fn session_transport_resume_handle(session: &ManagedSession) -> Option<String> {
    session
        .record
        .resume_handle
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            session
                .transport
                .resume_handle()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
}

fn needs_persistent_spawn(session: &ManagedSession) -> bool {
    session.record.mode == SessionMode::Persistent
        && (!matches!(
            session.record.state,
            SessionState::Running | SessionState::Waiting | SessionState::Idle
        ) || (session.transport.spawn_count() > 0 && !session.transport.is_alive()))
}

fn tiered_lru_limits_for(is_multiplexed: bool) -> (usize, usize) {
    if is_multiplexed {
        (
            max_warm_sessions(),
            max_warm_multiplexed_sessions().saturating_sub(1),
        )
    } else {
        (
            max_warm_sessions().saturating_sub(1),
            max_warm_multiplexed_sessions(),
        )
    }
}

fn build_session_record(
    spec: SessionSpec,
    generation: u64,
    resume_handle: Option<String>,
) -> SessionRecord {
    let session_id = format!("{}:{}", spec.thread_id, generation);
    let initial_state = if resume_handle.is_some() && spec.mode == SessionMode::Persistent {
        SessionState::Reaped
    } else {
        SessionState::Prepared
    };
    let now = now_ms();
    SessionRecord {
        thread_id: spec.thread_id,
        session_id,
        generation,
        driver: spec.driver,
        connection_id: spec.connection_id,
        working_directory: spec.working_directory,
        mode: spec.mode,
        state: initial_state,
        recipe: spec.recipe,
        resume_handle,
        extra_env: spec.extra_env,
        started_at_ms: now,
        last_active_at_ms: now,
        next_sequence: 0,
        pending_approvals: Vec::new(),
    }
}

fn evaluate_existing_for_attach(
    existing: &mut ManagedSession,
    spec: &SessionSpec,
    incoming_controls: Option<&PersistentControls>,
) -> Result<(u64, Option<String>), AttachOutcome> {
    let same_driver = canon_driver(&existing.record.driver) == canon_driver(&spec.driver);
    let same_binding = same_driver
        && existing.record.connection_id == spec.connection_id
        && existing.record.working_directory == spec.working_directory
        && existing.record.mode == spec.mode;
    let dead_or_terminal = matches!(
        existing.record.state,
        SessionState::Closed
            | SessionState::Failed
            | SessionState::Resumable
            | SessionState::Interrupted
    ) || (existing.record.state != SessionState::Reaped
        && !existing.transport.is_alive());
    let controls_ok = if !dead_or_terminal && same_binding {
        incoming_controls
            .map(|next| existing.transport.update_controls(next))
            .unwrap_or(true)
    } else {
        false
    };
    if !dead_or_terminal && same_binding && controls_ok {
        return Err(AttachOutcome::AlreadyAttached {
            generation: existing.record.generation,
            state: existing.record.state,
        });
    }
    let prior_generation = existing.record.generation;
    let carry_handle = if !existing.handle_cleared
        && same_driver
        && existing.record.connection_id == spec.connection_id
    {
        capture_resume_handle(existing);
        existing.record.resume_handle.clone()
    } else {
        None
    };
    existing.replaced = true;
    let _ = existing.transport.stop();
    settle_approvals(existing, "reattached");
    existing.record.state = SessionState::Closed;
    Ok((prior_generation, carry_handle))
}

pub(super) fn clear_pipeline_stop_state(thread_id: &str) {
    crate::chat::runtime::pipeline::clear_acp_approval_wire(thread_id);
    crate::chat::runtime::pipeline::clear_session_auto_approved(thread_id);
}

fn mark_dead_persistent_reaped(session: &mut ManagedSession) {
    if session.record.mode == SessionMode::Persistent
        && session.transport.spawn_count() > 0
        && !session.transport.is_alive()
        && matches!(
            session.record.state,
            SessionState::Running
                | SessionState::Waiting
                | SessionState::Idle
                | SessionState::Completed
        )
    {
        capture_resume_handle(session);
        let _ = session.transport.stop();
        settle_approvals(session, "transportDead");
        session.record.state = SessionState::Reaped;
    }
}

fn start_locked(session: &mut ManagedSession) -> Result<u64, SessionError> {
    mark_dead_persistent_reaped(session);
    if matches!(
        session.record.state,
        SessionState::Running | SessionState::Waiting | SessionState::Idle
    ) {
        return Ok(session.record.generation);
    }
    if session.record.state == SessionState::Reaped {
        session.record.state = SessionState::Resurrecting;
        let handle = session.record.resume_handle.clone();
        let generation = session.record.generation;
        if let Err(err) = spawn_once(session, handle.clone()) {
            if let Some(prior_handle) = handle {
                let reason = err.to_string();
                crate::logger::log_session_diag(&format!(
                    "resume_fallback thread={} driver={} prior_handle={} reason={}",
                    session.record.thread_id, session.record.driver, prior_handle, reason
                ));
                push_event(
                    session,
                    "resumeFallback",
                    json!({ "priorHandle": prior_handle, "reason": reason }),
                );
                session.record.resume_handle = None;
                spawn_once(session, None)?;
            } else {
                return Err(err);
            }
        }
        session.record.last_active_at_ms = now_ms();
        return Ok(generation);
    }
    let generation = session.record.generation;
    spawn_once(session, None)?;
    session.record.last_active_at_ms = now_ms();
    Ok(generation)
}

fn ensure_started_for_turn_locked(session: &mut ManagedSession) -> Result<StartMode, SessionError> {
    mark_dead_persistent_reaped(session);
    let needs_new_command = session.record.mode == SessionMode::OneShot
        && matches!(
            session.record.state,
            SessionState::Completed | SessionState::Closed | SessionState::Interrupted
        );
    if needs_new_command {
        session.record.generation += 1;
        session.record.session_id =
            format!("{}:{}", session.record.thread_id, session.record.generation);
    }
    if matches!(
        session.record.state,
        SessionState::Running | SessionState::Waiting
    ) {
        return Ok(StartMode::Warm);
    }
    if session.record.state == SessionState::Reaped {
        session.record.state = SessionState::Resurrecting;
        let handle = session.record.resume_handle.clone();
        if let Some(prior_handle) = handle {
            match spawn_once(session, Some(prior_handle.clone())) {
                Ok(()) => Ok(StartMode::Resumed),
                Err(err) => {
                    let reason = err.to_string();
                    crate::logger::log_session_diag(&format!(
                        "resume_fallback thread={} driver={} prior_handle={} reason={}",
                        session.record.thread_id, session.record.driver, prior_handle, reason
                    ));
                    push_event(
                        session,
                        "resumeFallback",
                        json!({ "priorHandle": prior_handle, "reason": reason }),
                    );
                    session.record.resume_handle = None;
                    spawn_once(session, None)?;
                    Ok(StartMode::ResumeFallback(ResumeFallbackInfo {
                        prior_handle,
                        reason,
                    }))
                }
            }
        } else {
            spawn_once(session, None)?;
            Ok(StartMode::FreshCold)
        }
    } else {
        // A persistent process that already answered a turn still serves
        // the session: the next message is written onto it.
        let process_serves_the_thread = session.record.mode == SessionMode::Persistent
            && matches!(session.record.state, SessionState::Completed | SessionState::Idle)
            && session.transport.spawn_count() > 0
            && session.transport.is_alive();
        if process_serves_the_thread {
            Ok(StartMode::Warm)
        } else {
            spawn_once(session, None)?;
            Ok(StartMode::FreshCold)
        }
    }
}

pub(super) fn write_turn_only_locked(
    session: &mut ManagedSession,
    thread_id: &str,
    command_id: &str,
    prompt: &str,
    resume_fallback: Option<ResumeFallbackInfo>,
) -> Result<SendReceipt, SessionError> {
    if let Err(err) = session.transport.write_turn(prompt) {
        if !session.transport.is_alive() {
            capture_resume_handle(session);
            session.record.state = SessionState::Failed;
        }
        return Err(SessionError::Transport(err));
    }
    session.record.state = SessionState::Running;
    session.record.last_active_at_ms = now_ms();
    push_event(session, "turnAccepted", json!({ "commandId": command_id }));

    Ok(SendReceipt {
        command_id: command_id.to_string(),
        thread_id: thread_id.to_string(),
        generation: session.record.generation,
        accepted: true,
        duplicate: false,
        resume_fallback,
    })
}

pub(super) fn apply_interrupt_locked(session: &mut ManagedSession) -> Result<(), SessionError> {
    session
        .transport
        .interrupt()
        .map_err(SessionError::Transport)?;
    if session.record.mode == SessionMode::Persistent
        && session.transport.is_multiplexed()
        && session.transport.is_alive()
    {
        capture_resume_handle(session);
        settle_approvals(session, "interrupted");
        session.record.state = SessionState::Idle;
        session.record.last_active_at_ms = now_ms();
    } else {
        session.record.state = SessionState::Interrupted;
    }
    push_event(session, "interrupted", json!({}));
    Ok(())
}

pub(super) fn stop_session_locked(session: &mut ManagedSession) -> Result<(), SessionError> {
    capture_resume_handle(session);
    let had_handle = session.record.resume_handle.is_some();
    crate::logger::log_session_diag(&format!(
        "session_stop thread={} driver={} prev_state={} preserved_handle={}",
        session.record.thread_id,
        session.record.driver,
        session.record.state.as_str(),
        had_handle
    ));
    session.transport.stop().map_err(SessionError::Transport)?;
    settle_approvals(session, "stopped");
    session.record.state = SessionState::Closed;
    clear_heavy_session_payloads(session);
    push_event(session, "stopped", json!({}));
    Ok(())
}

pub(super) fn poll_session_locked(session: &mut ManagedSession) -> Vec<SessionEvent> {
    let from = session.record.next_sequence;
    let incoming = session.transport.drain();
    let mut exit = None;
    for event in incoming {
        match event {
            TransportEvent::Text(text) => {
                push_event(session, "text", json!({ "text": text }));
            }
            TransportEvent::Notice(text) => {
                push_event(session, "notice", json!({ "text": text }));
            }
            TransportEvent::Activity(line) => {
                push_event(session, "activity", json!({ "line": line }));
            }
            TransportEvent::UnhandledRequest { id } => {
                push_event(session, "unhandledRequest", json!({ "id": id }));
            }
            TransportEvent::ApprovalRequest { id, kind } => {
                session.record.pending_approvals.push(id.clone());
                session.record.state = SessionState::Waiting;
                push_event(
                    session,
                    "approvalOpened",
                    json!({ "requestId": id, "kind": kind }),
                );
            }
            TransportEvent::TurnEnded => {
                if session.record.pending_approvals.is_empty() {
                    session.record.state = if session.record.mode == SessionMode::Persistent {
                        SessionState::Idle
                    } else {
                        SessionState::Completed
                    };
                }
                session.record.last_active_at_ms = now_ms();
                capture_resume_handle(session);
                push_event(session, "turnCompleted", json!({}));
            }
            TransportEvent::TurnFailed(reason) => {
                // The process still serves the session, so the state is
                // completed/idle rather than failed: only this turn failed.
                settle_approvals(session, "turnFailed");
                session.record.state = if session.record.mode == SessionMode::Persistent {
                    SessionState::Idle
                } else {
                    SessionState::Completed
                };
                session.record.last_active_at_ms = now_ms();
                capture_resume_handle(session);
                push_event(session, "turnFailed", json!({ "reason": reason }));
            }
            TransportEvent::TitleUpdated(title) => {
                push_event(session, "titleUpdated", json!({ "title": title }));
            }
            TransportEvent::AvailableCommands(commands) => {
                push_event(
                    session,
                    "availableCommands",
                    json!({ "commands": commands }),
                );
            }
            TransportEvent::Exit { code, error } => {
                exit = Some((code, error));
            }
        }
    }
    if let Some((code, error)) = exit {
        apply_exit(session, code, error);
    }
    session
        .events
        .iter()
        .filter(|event| event.sequence > from)
        .cloned()
        .collect()
}

impl SessionManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub(super) fn session_handle(
        &self,
        thread_id: &str,
    ) -> Result<Arc<Mutex<ManagedSession>>, SessionError> {
        self.sessions
            .get(thread_id)
            .cloned()
            .ok_or_else(|| SessionError::NotAttached(thread_id.to_string()))
    }

    /// Marks or unmarks `thread_id` as an ephemeral subagent session for immediate reaping.
    pub fn set_ephemeral(&mut self, thread_id: &str, ephemeral: bool) {
        if ephemeral {
            if !thread_id.trim().is_empty() {
                self.ephemeral_threads.insert(thread_id.to_string());
            }
        } else {
            self.ephemeral_threads.remove(thread_id);
        }
    }

    /// Returns whether `thread_id` is currently marked as an ephemeral subagent session.
    pub fn is_ephemeral(&self, thread_id: &str) -> bool {
        self.ephemeral_threads.contains(thread_id)
    }

    /// Binds a session to a thread. It never starts a process: the first send
    /// does that after the recipe is already written.
    pub fn attach(
        &mut self,
        spec: SessionSpec,
        transport: Box<dyn SessionTransport>,
    ) -> Result<AttachOutcome, SessionError> {
        if spec.driver.trim().is_empty() {
            return Err(SessionError::InvalidDriver);
        }
        if spec.thread_id.trim().is_empty() {
            return Err(SessionError::NotAttached(spec.thread_id));
        }

        let incoming_controls = transport.controls();
        let replacement = if let Some(existing_arc) = self.sessions.get(&spec.thread_id).cloned() {
            let mut existing = lock_session(&existing_arc);
            match evaluate_existing_for_attach(&mut existing, &spec, incoming_controls.as_ref()) {
                Ok(carried) => Some(carried),
                Err(already) => return Ok(already),
            }
        } else {
            None
        };

        let generation = replacement.as_ref().map(|(g, _)| g + 1).unwrap_or(1);
        let resume_handle = spec
            .resume_handle
            .clone()
            .or_else(|| replacement.and_then(|(_, carried)| carried));
        let thread_id = spec.thread_id.clone();
        let record = build_session_record(spec, generation, resume_handle);
        let (managed, flag) = ManagedSession::new(record, transport);
        self.invalidation_flags.insert(thread_id.clone(), flag);
        self.sessions.insert(thread_id, Arc::new(Mutex::new(managed)));
        self.prune_terminal_sessions(DEFAULT_MAX_TERMINAL_SESSIONS);
        Ok(AttachOutcome::Attached { generation })
    }

    /// Starts the bound process, once. A second start is a no-op.
    pub fn start(&mut self, thread_id: &str) -> Result<u64, SessionError> {
        let spawn_lru_target = self.sessions.get(thread_id).map(|arc| {
            let session = lock_session(arc);
            (
                needs_persistent_spawn(&session),
                session.transport.is_multiplexed(),
            )
        });
        if let Some((true, is_mux)) = spawn_lru_target {
            let (max_heavy, max_mux) = tiered_lru_limits_for(is_mux);
            self.enforce_tiered_lru_capacity_excluding(Some(thread_id), max_heavy, max_mux);
        }

        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        start_locked(&mut session)
    }

    /// Sends one turn. A persistent session receives only the new message.
    pub fn send_turn(
        &mut self,
        thread_id: &str,
        command_id: &str,
        prompt: &str,
    ) -> Result<SendReceipt, SessionError> {
        if prompt.trim().is_empty() {
            return Err(SessionError::EmptyPrompt);
        }
        if let Some(record) = self.commands.get(command_id) {
            if record.prompt != prompt {
                return Err(SessionError::CommandConflict(command_id.to_string()));
            }
            let mut receipt = record.receipt.clone();
            receipt.duplicate = true;
            return Ok(receipt);
        }

        let spawn_lru_target = self.sessions.get(thread_id).map(|arc| {
            let session = lock_session(arc);
            (
                needs_persistent_spawn(&session),
                session.transport.is_multiplexed(),
            )
        });
        if let Some((true, is_mux)) = spawn_lru_target {
            let (max_heavy, max_mux) = tiered_lru_limits_for(is_mux);
            self.enforce_tiered_lru_capacity_excluding(Some(thread_id), max_heavy, max_mux);
        }

        let session_arc = self.session_handle(thread_id)?;
        let receipt = {
            let mut session = lock_session(&session_arc);
            let start_mode = ensure_started_for_turn_locked(&mut session)?;
            let resume_fallback = match start_mode {
                StartMode::ResumeFallback(info) => Some(info),
                _ => None,
            };
            write_turn_only_locked(&mut session, thread_id, command_id, prompt, resume_fallback)?
        };
        self.record_command(command_id, prompt, receipt.clone());
        Ok(receipt)
    }

    pub fn interrupt(&mut self, thread_id: &str) -> Result<(), SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        apply_interrupt_locked(&mut session)
    }

    pub fn respond_approval(
        &mut self,
        thread_id: &str,
        request_id: &str,
        decision: ApprovalDecision,
    ) -> Result<(), SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        let Some(index) = session
            .record
            .pending_approvals
            .iter()
            .position(|id| id == request_id)
        else {
            return Err(SessionError::UnknownApproval(request_id.to_string()));
        };
        session.record.pending_approvals.remove(index);
        push_event(
            &mut session,
            "approvalResolved",
            json!({ "requestId": request_id, "decision": decision.as_str() }),
        );
        if decision == ApprovalDecision::DenyAndStop {
            session.transport.stop().map_err(SessionError::Transport)?;
            session.record.state = SessionState::Interrupted;
            push_event(&mut session, "stopped", json!({ "reason": "denyAndStop" }));
        } else if session.record.pending_approvals.is_empty() {
            session.record.state = SessionState::Running;
        }
        Ok(())
    }

    /// Writes one client frame to the process that owns this thread.
    pub fn write_frame(&mut self, thread_id: &str, frame: &str) -> Result<(), SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        session
            .transport
            .write_frame(frame)
            .map_err(SessionError::Transport)
    }

    /// Stops and removes any active or warm session for `thread_id` so the next turn
    /// starts a brand-new provider session without carrying over a prior resume handle.
    pub fn invalidate_session(&mut self, thread_id: &str) {
        if let Some(flag) = self.invalidation_flags.remove(thread_id) {
            flag.store(true, Ordering::Release);
        }
        if let Some(session_arc) = self.sessions.remove(thread_id) {
            let mut session = lock_session(&session_arc);
            session.invalidated.store(true, Ordering::Release);
            session.replaced = true;
            if session.record.state != SessionState::Closed {
                let _ = stop_session_locked(&mut session);
            }
        }
        self.ephemeral_threads.remove(thread_id);
        clear_pipeline_stop_state(thread_id);
    }

    pub fn stop(&mut self, thread_id: &str) -> Result<(), SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        {
            let mut session = lock_session(&session_arc);
            stop_session_locked(&mut session)?;
        }
        self.ephemeral_threads.remove(thread_id);
        self.prune_terminal_sessions(DEFAULT_MAX_TERMINAL_SESSIONS);
        clear_pipeline_stop_state(thread_id);
        Ok(())
    }

    pub fn poll(&mut self, thread_id: &str) -> Result<Vec<SessionEvent>, SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        Ok(poll_session_locked(&mut session))
    }

    /// Resumes only with a provider-issued handle. Never invents one.
    pub fn resume(&mut self, thread_id: &str) -> Result<(), SessionError> {
        let session_arc = self.session_handle(thread_id)?;
        let mut session = lock_session(&session_arc);
        if session.record.state != SessionState::Resumable || !session.record.can_resume() {
            return Err(SessionError::NotResumable(thread_id.to_string()));
        }
        let Some(handle) = session.record.resume_handle.clone() else {
            return Err(SessionError::NoResumeHandle(thread_id.to_string()));
        };
        session.record.generation += 1;
        session.record.session_id =
            format!("{}:{}", session.record.thread_id, session.record.generation);
        spawn_once(&mut session, Some(handle))?;
        push_event(&mut session, "resumed", json!({}));
        Ok(())
    }
}

/// Polls one thread's transport without holding `Mutex<SessionManager>` during
/// `transport.drain()` or `transport.resume_handle()`.
///
/// Returns `(events, record_resume_handle, transport_resume_handle)`.
pub fn poll_thread_lockfree(
    manager: &Mutex<SessionManager>,
    thread_id: &str,
) -> Result<(Vec<SessionEvent>, Option<String>, Option<String>), SessionError> {
    let snap = poll_thread_state_lockfree(manager, thread_id)?;
    Ok((snap.events, snap.resume_handle, snap.transport_resume_handle))
}

/// Waits up to `timeout` for new transport events on `thread_id` without
/// holding either `Mutex<SessionManager>` or `Mutex<ManagedSession>` across the wait.
/// Returns `false` if the transport does not expose an event-driven waiter.
pub fn wait_for_session_events_lockfree(
    manager: &Mutex<SessionManager>,
    thread_id: &str,
    timeout: std::time::Duration,
) -> bool {
    let waiter = {
        let session_arc = {
            let mgr = lock_manager(manager);
            mgr.session_handle(thread_id).ok()
        };
        let Some(arc) = session_arc else {
            return false;
        };
        let session = lock_session(&arc);
        session.transport.event_waiter()
    };
    let Some(wait_fn) = waiter else {
        return false;
    };
    wait_fn(timeout);
    true
}

/// Two-phase lock-free attach + tiered LRU eviction + spawn + write_turn.
///
/// Never holds `Mutex<SessionManager>` across `prepare()`, `update_controls()`,
/// `stop()`, `spawn()`, or `write_turn()`.
pub fn send_turn_lockfree<F>(
    manager: &Mutex<SessionManager>,
    spec: SessionSpec,
    transport: Box<dyn SessionTransport>,
    command_id: &str,
    prompt: &str,
    prepare: F,
) -> Result<SendReceipt, LockfreeSendError>
where
    F: FnOnce() -> Result<(), String>,
{
    send_turn_lockfree_with_delivery(
        manager,
        spec,
        transport,
        command_id,
        TurnPromptDelivery {
            warm_prompt: prompt,
            resumed_prompt: prompt,
            cold_prompt: prompt,
        },
        prepare,
    )
}

/// Two-phase lock-free attach + tiered LRU eviction + spawn + context-aware `write_turn`.
///
/// Selects `warm_prompt`, `resumed_prompt`, or `cold_prompt` after observing the actual
/// session start outcome, so failed `session/load` fallbacks and post-eviction fresh starts
/// deliver reconstructed conversation context instead of bare deltas.
pub fn send_turn_lockfree_with_delivery<F>(
    manager: &Mutex<SessionManager>,
    spec: SessionSpec,
    transport: Box<dyn SessionTransport>,
    command_id: &str,
    delivery: TurnPromptDelivery<'_>,
    prepare: F,
) -> Result<SendReceipt, LockfreeSendError>
where
    F: FnOnce() -> Result<(), String>,
{
    if spec.driver.trim().is_empty() {
        return Err(LockfreeSendError::Start(SessionError::InvalidDriver));
    }
    if spec.thread_id.trim().is_empty() {
        return Err(LockfreeSendError::Start(SessionError::NotAttached(
            spec.thread_id,
        )));
    }

    prepare().map_err(LockfreeSendError::Prepare)?;

    if delivery.warm_prompt.trim().is_empty() {
        return Err(LockfreeSendError::Turn(SessionError::EmptyPrompt));
    }

    let incoming_controls = transport.controls();
    let target_is_mux = transport.is_multiplexed();
    let mut pending_transport = Some(transport);

    let (target_arc, lru_candidates) = loop {
        let existing_opt = {
            let mut mgr = lock_manager(manager);
            if let Some(record) = mgr.commands.get(command_id) {
                if record.prompt != delivery.warm_prompt {
                    return Err(LockfreeSendError::Turn(SessionError::CommandConflict(
                        command_id.to_string(),
                    )));
                }
                let mut receipt = record.receipt.clone();
                receipt.duplicate = true;
                return Ok(receipt);
            }
            match mgr.sessions.get(&spec.thread_id).cloned() {
                Some(existing_arc) => Some(existing_arc),
                None => {
                    let Some(new_transport) = pending_transport.take() else {
                        return Err(LockfreeSendError::Start(SessionError::NotAttached(
                            spec.thread_id,
                        )));
                    };
                    let thread_id = spec.thread_id.clone();
                    let resume_handle = spec.resume_handle.clone();
                    let record = build_session_record(spec.clone(), 1, resume_handle);
                    let (managed, flag) = ManagedSession::new(record, new_transport);
                    let new_arc = Arc::new(Mutex::new(managed));
                    mgr.invalidation_flags.insert(thread_id.clone(), flag);
                    mgr.sessions.insert(thread_id.clone(), Arc::clone(&new_arc));
                    mgr.prune_terminal_sessions(DEFAULT_MAX_TERMINAL_SESSIONS);
                    let lru = if spec.mode == SessionMode::Persistent {
                        let (max_heavy, max_mux) = tiered_lru_limits_for(target_is_mux);
                        mgr.pop_tiered_lru_eviction_candidates(
                            Some(&thread_id),
                            max_heavy,
                            max_mux,
                        )
                    } else {
                        Vec::new()
                    };
                    break (new_arc, lru);
                }
            }
        };

        let Some(existing_arc) = existing_opt else {
            continue;
        };

        enum ReuseOrReplace {
            Retry,
            Reuse { needs_lru: bool, is_mux: bool },
            Replace {
                prior_generation: u64,
                carry_handle: Option<String>,
            },
        }

        let decision = {
            let mut existing = lock_session(&existing_arc);
            if existing.replaced {
                ReuseOrReplace::Retry
            } else {
                match evaluate_existing_for_attach(&mut existing, &spec, incoming_controls.as_ref())
                {
                    Err(_) => ReuseOrReplace::Reuse {
                        needs_lru: needs_persistent_spawn(&existing),
                        is_mux: existing.transport.is_multiplexed(),
                    },
                    Ok((prior_generation, carry_handle)) => ReuseOrReplace::Replace {
                        prior_generation,
                        carry_handle,
                    },
                }
            }
        };

        match decision {
            ReuseOrReplace::Retry => continue,
            ReuseOrReplace::Reuse { needs_lru, is_mux } => {
                let lru = if needs_lru {
                    let mut mgr = lock_manager(manager);
                    let (max_heavy, max_mux) = tiered_lru_limits_for(is_mux);
                    mgr.pop_tiered_lru_eviction_candidates(
                        Some(&spec.thread_id),
                        max_heavy,
                        max_mux,
                    )
                } else {
                    Vec::new()
                };
                break (existing_arc, lru);
            }
            ReuseOrReplace::Replace {
                prior_generation,
                carry_handle,
            } => {
                let mut mgr = lock_manager(manager);
                let still_same_slot = mgr
                    .sessions
                    .get(&spec.thread_id)
                    .map(|cur| Arc::ptr_eq(cur, &existing_arc))
                    .unwrap_or(true);
                if !still_same_slot {
                    continue;
                }
                let Some(new_transport) = pending_transport.take() else {
                    return Err(LockfreeSendError::Start(SessionError::NotAttached(
                        spec.thread_id,
                    )));
                };
                let thread_id = spec.thread_id.clone();
                let resume_handle = spec.resume_handle.clone().or(carry_handle);
                let record =
                    build_session_record(spec.clone(), prior_generation + 1, resume_handle);
                let (managed, flag) = ManagedSession::new(record, new_transport);
                let new_arc = Arc::new(Mutex::new(managed));
                mgr.invalidation_flags.insert(thread_id.clone(), flag);
                mgr.sessions.insert(thread_id.clone(), Arc::clone(&new_arc));
                mgr.prune_terminal_sessions(DEFAULT_MAX_TERMINAL_SESSIONS);
                let lru = if spec.mode == SessionMode::Persistent {
                    let (max_heavy, max_mux) = tiered_lru_limits_for(target_is_mux);
                    mgr.pop_tiered_lru_eviction_candidates(Some(&thread_id), max_heavy, max_mux)
                } else {
                    Vec::new()
                };
                break (new_arc, lru);
            }
        }
    };

    for (_evicted_tid, evicted_arc) in lru_candidates {
        let mut evicted = lock_session(&evicted_arc);
        let _ = reap_locked_session(&mut evicted, true);
        evicted.reaping = false;
    }

    let receipt = {
        let mut session = lock_session(&target_arc);
        if session.replaced || session.invalidated.load(Ordering::Acquire) {
            return Err(LockfreeSendError::Turn(SessionError::NotAttached(
                spec.thread_id,
            )));
        }
        let start_mode =
            ensure_started_for_turn_locked(&mut session).map_err(LockfreeSendError::Start)?;
        if session.replaced || session.invalidated.load(Ordering::Acquire) {
            if session.record.state != SessionState::Closed {
                let _ = stop_session_locked(&mut session);
            }
            return Err(LockfreeSendError::Turn(SessionError::NotAttached(
                spec.thread_id,
            )));
        }
        let (selected_prompt, resume_fallback) = match start_mode {
            StartMode::Warm => (delivery.warm_prompt, None),
            StartMode::Resumed => (delivery.resumed_prompt, None),
            StartMode::FreshCold => (delivery.cold_prompt, None),
            StartMode::ResumeFallback(info) => (delivery.cold_prompt, Some(info)),
        };
        let effective_prompt = if selected_prompt.trim().is_empty() {
            delivery.warm_prompt
        } else {
            selected_prompt
        };
        write_turn_only_locked(
            &mut session,
            &spec.thread_id,
            command_id,
            effective_prompt,
            resume_fallback,
        )
        .map_err(LockfreeSendError::Turn)?
    };

    {
        let mut mgr = lock_manager(manager);
        mgr.record_command(command_id, delivery.warm_prompt, receipt.clone());
    }

    Ok(receipt)
}

/// Interrupts a live multiplexed session (keeping it `Idle` for reuse) or stops
/// a heavy/dead session cleanly without holding `Mutex<SessionManager>` across I/O.
pub fn interrupt_or_stop_lockfree(
    manager: &Mutex<SessionManager>,
    thread_id: &str,
) -> Result<(), SessionError> {
    let session_arc = {
        let mgr = lock_manager(manager);
        mgr.session_handle(thread_id)?
    };

    let stopped = {
        let mut session = lock_session(&session_arc);
        if session.record.mode == SessionMode::Persistent && session.transport.is_multiplexed() {
            apply_interrupt_locked(&mut session)?;
            if session.record.state == SessionState::Idle {
                false
            } else {
                stop_session_locked(&mut session)?;
                true
            }
        } else {
            stop_session_locked(&mut session)?;
            true
        }
    };

    if stopped {
        {
            let mut mgr = lock_manager(manager);
            mgr.ephemeral_threads.remove(thread_id);
            mgr.prune_terminal_sessions(DEFAULT_MAX_TERMINAL_SESSIONS);
        }
        clear_pipeline_stop_state(thread_id);
    }

    Ok(())
}
