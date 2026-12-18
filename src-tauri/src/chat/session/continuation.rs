//! Lock-free continuation turn dispatch on an already-attached persistent session.
//!
//! Used by bounded mid-stream recovery flows (such as Antigravity transient HTTP 400
//! `INVALID_ARGUMENT` after partial generation) to continue seamlessly on the warm
//! transport or resume explicitly via the captured handle — never spawning a blank
//! cold session without conversation history.

use std::sync::Mutex;

use super::manager::{
    capture_resume_handle, lock_manager, lock_session, stop_session_locked, write_turn_only_locked,
};
use super::{
    spawn_once, ManagedSession, SendReceipt, SessionError, SessionManager, SessionMode,
    SessionState,
};

fn resume_handle_for_continuation(session: &mut ManagedSession) -> Result<String, SessionError> {
    capture_resume_handle(session);
    session
        .record
        .resume_handle
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| {
            SessionError::Transport(
                "cannot continue interrupted turn without a session resume handle".to_string(),
            )
        })
}

fn respawn_resumed_locked(session: &mut ManagedSession) -> Result<(), SessionError> {
    let prior_handle = resume_handle_for_continuation(session)?;
    if session.transport.is_alive() {
        let _ = stop_session_locked(session);
    }
    session.record.state = SessionState::Resurrecting;
    spawn_once(session, Some(prior_handle))
}

/// Sends an internal continuation prompt on an already-attached persistent session
/// without holding `Mutex<SessionManager>` across transport I/O.
///
/// - When `force_respawn` is `false` and the persistent transport is still alive in an
///   active/idle state, writes the continuation prompt directly onto the warm session
///   (falling back once to an explicit `resume_handle` respawn if the transport just died).
/// - When `force_respawn` is `true` (e.g. after a wedged stall), stops any live process
///   and respawns explicitly with `Some(resume_handle)`.
/// - **Never** falls back to a blank cold session (`None` resume handle): if no resume
///   handle exists or resuming fails, returns `Err` so the caller surfaces the real error.
pub fn send_continuation_turn_lockfree(
    manager: &Mutex<SessionManager>,
    thread_id: &str,
    command_id: &str,
    prompt: &str,
    force_respawn: bool,
) -> Result<SendReceipt, SessionError> {
    if prompt.trim().is_empty() {
        return Err(SessionError::EmptyPrompt);
    }

    let session_arc = {
        let mgr = lock_manager(manager);
        if let Some(record) = mgr.commands.get(command_id) {
            if record.prompt != prompt {
                return Err(SessionError::CommandConflict(command_id.to_string()));
            }
            let mut receipt = record.receipt.clone();
            receipt.duplicate = true;
            return Ok(receipt);
        }
        mgr.session_handle(thread_id)?
    };

    let receipt = {
        let mut session = lock_session(&session_arc);
        if session.record.mode != SessionMode::Persistent {
            return Err(SessionError::Transport(
                "in-run continuation requires a persistent session".to_string(),
            ));
        }

        let can_write_warm = !force_respawn
            && session.transport.spawn_count() > 0
            && session.transport.is_alive()
            && matches!(
                session.record.state,
                SessionState::Idle
                    | SessionState::Completed
                    | SessionState::Running
                    | SessionState::Waiting
            );

        if can_write_warm {
            match write_turn_only_locked(&mut session, thread_id, command_id, prompt, None) {
                Ok(receipt) => receipt,
                Err(first_err) if !session.transport.is_alive() => {
                    respawn_resumed_locked(&mut session).map_err(|_| first_err)?;
                    write_turn_only_locked(&mut session, thread_id, command_id, prompt, None)?
                }
                Err(err) => return Err(err),
            }
        } else {
            respawn_resumed_locked(&mut session)?;
            write_turn_only_locked(&mut session, thread_id, command_id, prompt, None)?
        }
    };

    {
        let mut mgr = lock_manager(manager);
        mgr.record_command(command_id, prompt, receipt.clone());
    }

    Ok(receipt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::session::{ScriptedTransport, SessionSpec, TransportEvent};

    fn persistent_spec(tid: &str, handle: Option<&str>) -> SessionSpec {
        SessionSpec {
            thread_id: tid.to_string(),
            driver: "antigravity".to_string(),
            mode: SessionMode::Persistent,
            connection_id: Some("conn-1".to_string()),
            working_directory: Some(".".to_string()),
            recipe: None,
            resume_handle: handle.map(str::to_string),
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn continuation_reuses_warm_transport_without_respawning() {
        let mgr = Mutex::new(SessionManager::new());
        let transport = ScriptedTransport::new().with_resume_handle("cid-warm-1");
        let probe = transport.clone();
        transport.script(TransportEvent::TurnEnded);
        {
            let mut m = mgr.lock().unwrap();
            m.attach(persistent_spec("t-warm", None), Box::new(transport))
                .unwrap();
            m.send_turn("t-warm", "cmd-1", "initial").unwrap();
            let _ = m.poll("t-warm").unwrap();
        }

        let receipt = send_continuation_turn_lockfree(&mgr, "t-warm", "cmd-rec-1", "continue", false)
            .expect("warm continuation should succeed");
        assert!(receipt.accepted);
        assert!(!receipt.duplicate);
        assert_eq!(probe.spawn_count(), 1, "must reuse warm transport without respawning");
        assert_eq!(probe.written_turns(), vec!["initial", "continue"]);

        let m = mgr.lock().unwrap();
        let rec = m.status("t-warm").unwrap();
        assert_eq!(rec.state, SessionState::Running);
    }

    #[test]
    fn continuation_force_respawn_resumes_with_handle_and_never_starts_cold() {
        let mgr = Mutex::new(SessionManager::new());
        let transport = ScriptedTransport::new().with_resume_handle("cid-resumable-42");
        let probe = transport.clone();
        transport.script(TransportEvent::TurnEnded);
        {
            let mut m = mgr.lock().unwrap();
            m.attach(persistent_spec("t-res", None), Box::new(transport))
                .unwrap();
            m.send_turn("t-res", "cmd-1", "initial").unwrap();
            let _ = m.poll("t-res").unwrap();
        }

        let receipt = send_continuation_turn_lockfree(&mgr, "t-res", "cmd-rec-2", "continue", true)
            .expect("forced respawn with resume_handle should succeed");
        assert!(receipt.accepted);
        assert_eq!(probe.spawn_count(), 2, "forced respawn must respawn with handle");
        assert_eq!(
            probe.spawned_specs()[1].resume_handle.as_deref(),
            Some("cid-resumable-42")
        );
        assert_eq!(probe.written_turns(), vec!["initial", "continue"]);
    }

    #[test]
    fn continuation_refuses_cold_spawn_when_resume_handle_is_missing() {
        let mgr = Mutex::new(SessionManager::new());
        let transport = ScriptedTransport::new();
        let probe = transport.clone();
        transport.script(TransportEvent::Exit { code: Some(1), error: None });
        {
            let mut m = mgr.lock().unwrap();
            m.attach(persistent_spec("t-no-handle", None), Box::new(transport))
                .unwrap();
            m.send_turn("t-no-handle", "cmd-1", "initial").unwrap();
            let _ = m.poll("t-no-handle").unwrap();
            probe.mark_dead();
        }

        let err = send_continuation_turn_lockfree(&mgr, "t-no-handle", "cmd-rec-3", "continue", false)
            .expect_err("must never silently start a blank cold session without resume_handle");
        assert!(
            err.to_string().contains("resume handle"),
            "unexpected error: {err}"
        );
        assert_eq!(probe.spawn_count(), 1, "must not attempt a blank cold respawn");
    }
}
