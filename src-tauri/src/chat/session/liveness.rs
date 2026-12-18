//! Lock-free session liveness polling and non-blocking session invalidation.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::manager::{
    clear_pipeline_stop_state, lock_manager, lock_session, poll_session_locked,
    session_transport_resume_handle, stop_session_locked,
};
use super::{
    ManagedSession, SessionError, SessionEvent, SessionManager, SessionRecord, SessionState,
    SessionTransport,
};

/// Authoritative snapshot returned by [`poll_thread_state_lockfree`] so pump loops can
/// distinguish an active quiet turn from a closed, reaped, replaced, or dead session.
#[derive(Debug, Clone)]
pub struct SessionPollSnapshot {
    pub events: Vec<SessionEvent>,
    pub resume_handle: Option<String>,
    pub transport_resume_handle: Option<String>,
    pub state: SessionState,
    pub generation: u64,
    pub spawn_count: u32,
    pub transport_alive: bool,
    pub replaced: bool,
}

impl ManagedSession {
    pub(super) fn new(
        record: SessionRecord,
        transport: Box<dyn SessionTransport>,
    ) -> (Self, Arc<AtomicBool>) {
        let invalidated = Arc::new(AtomicBool::new(false));
        let session = Self {
            record,
            transport,
            events: VecDeque::new(),
            reaping: false,
            replaced: false,
            handle_cleared: false,
            invalidated: Arc::clone(&invalidated),
        };
        (session, invalidated)
    }
}

/// Polls one thread's transport and authoritative lifecycle metadata without holding
/// `Mutex<SessionManager>` across transport I/O.
pub fn poll_thread_state_lockfree(
    manager: &Mutex<SessionManager>,
    thread_id: &str,
) -> Result<SessionPollSnapshot, SessionError> {
    let session_arc = {
        let mgr = lock_manager(manager);
        mgr.session_handle(thread_id)?
    };
    let mut session = lock_session(&session_arc);
    let events = poll_session_locked(&mut session);
    let resume_handle = session.record.resume_handle.clone();
    let transport_resume_handle = session_transport_resume_handle(&session);
    Ok(SessionPollSnapshot {
        events,
        resume_handle,
        transport_resume_handle,
        state: session.record.state,
        generation: session.record.generation,
        spawn_count: session.transport.spawn_count(),
        transport_alive: session.transport.is_alive(),
        replaced: session.replaced || session.invalidated.load(Ordering::Acquire),
    })
}

/// Removes and stops `thread_id`'s session without holding `Mutex<SessionManager>` across
/// `transport.stop()` or waiting on an in-flight `session/load`.
///
/// Sets the session's lock-free `invalidated` flag before releasing `SessionManager`, so an
/// in-flight [`super::send_turn_lockfree_with_delivery`] blocked inside `spawn()` observes the
/// invalidation immediately upon return and aborts before calling `write_turn()`.
pub fn invalidate_session_lockfree(manager: &Mutex<SessionManager>, thread_id: &str) -> bool {
    let removed = {
        let mut mgr = lock_manager(manager);
        if let Some(flag) = mgr.invalidation_flags.remove(thread_id) {
            flag.store(true, Ordering::Release);
        }
        mgr.ephemeral_threads.remove(thread_id);
        mgr.sessions.remove(thread_id)
    };

    let Some(session_arc) = removed else {
        return false;
    };

    {
        let mut session = lock_session(&session_arc);
        session.invalidated.store(true, Ordering::Release);
        session.replaced = true;
        if session.record.state != SessionState::Closed {
            let _ = stop_session_locked(&mut session);
        }
    }
    clear_pipeline_stop_state(thread_id);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::session::{
        send_turn_lockfree, LockfreeSendError, ScriptedTransport, SessionMode, SessionSpec,
        TransportEvent, TransportSpec,
    };
    use std::sync::atomic::AtomicU32;
    use std::time::{Duration, Instant};

    #[derive(Debug)]
    struct SlowSpawnTransport {
        inner: ScriptedTransport,
        spawn_started: Arc<AtomicBool>,
        spawn_delay: Duration,
        stop_calls: Arc<AtomicU32>,
    }

    impl SessionTransport for SlowSpawnTransport {
        fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
            self.spawn_started.store(true, Ordering::Release);
            std::thread::sleep(self.spawn_delay);
            self.inner.spawn(spec)
        }

        fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
            self.inner.write_turn(prompt)
        }

        fn interrupt(&mut self) -> Result<(), String> {
            self.inner.interrupt()
        }

        fn stop(&mut self) -> Result<(), String> {
            self.stop_calls.fetch_add(1, Ordering::AcqRel);
            self.inner.stop()
        }

        fn spawn_count(&self) -> u32 {
            self.inner.spawn_count()
        }

        fn resume_handle(&self) -> Option<String> {
            self.inner.resume_handle()
        }

        fn drain(&mut self) -> Vec<TransportEvent> {
            self.inner.drain()
        }

        fn is_alive(&self) -> bool {
            self.inner.is_alive()
        }
    }

    fn persistent_spec(tid: &str) -> SessionSpec {
        SessionSpec {
            thread_id: tid.to_string(),
            driver: "antigravity".to_string(),
            connection_id: None,
            working_directory: Some(".".to_string()),
            mode: SessionMode::Persistent,
            recipe: None,
            resume_handle: None,
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn poll_thread_state_lockfree_reports_lifecycle_and_not_attached() {
        let mgr = Mutex::new(SessionManager::new());
        assert!(matches!(
            poll_thread_state_lockfree(&mgr, "missing"),
            Err(SessionError::NotAttached(_))
        ));

        let transport = ScriptedTransport::new().with_resume_handle("cid-1");
        let probe = transport.clone();
        {
            let mut m = mgr.lock().unwrap();
            m.attach(persistent_spec("t-state"), Box::new(transport))
                .unwrap();
            m.send_turn("t-state", "cmd-1", "hi").unwrap();
        }

        let snap = poll_thread_state_lockfree(&mgr, "t-state").unwrap();
        assert_eq!(snap.state, SessionState::Running);
        assert_eq!(snap.generation, 1);
        assert_eq!(snap.spawn_count, 1);
        assert!(snap.transport_alive);
        assert!(!snap.replaced);
        assert_eq!(snap.transport_resume_handle.as_deref(), Some("cid-1"));

        probe.mark_dead();
        let dead_snap = poll_thread_state_lockfree(&mgr, "t-state").unwrap();
        assert!(!dead_snap.transport_alive);

        assert!(invalidate_session_lockfree(&mgr, "t-state"));
        assert!(!invalidate_session_lockfree(&mgr, "t-state"));
        assert!(matches!(
            poll_thread_state_lockfree(&mgr, "t-state"),
            Err(SessionError::NotAttached(_))
        ));
    }

    #[test]
    fn invalidate_during_slow_spawn_aborts_before_write_turn_and_never_blocks_siblings() {
        let mgr = Arc::new(Mutex::new(SessionManager::new()));
        let sibling_transport = ScriptedTransport::new().with_resume_handle("cid-sib");
        {
            let mut m = mgr.lock().unwrap();
            m.attach(persistent_spec("sibling"), Box::new(sibling_transport))
                .unwrap();
            m.send_turn("sibling", "sib-cmd", "ping").unwrap();
        }

        let inner = ScriptedTransport::new().with_resume_handle("cid-slow");
        let probe = inner.clone();
        let spawn_started = Arc::new(AtomicBool::new(false));
        let stop_calls = Arc::new(AtomicU32::new(0));
        let slow = SlowSpawnTransport {
            inner,
            spawn_started: Arc::clone(&spawn_started),
            spawn_delay: Duration::from_millis(260),
            stop_calls: Arc::clone(&stop_calls),
        };

        let mgr_sender = Arc::clone(&mgr);
        let sender = std::thread::spawn(move || {
            send_turn_lockfree(
                &mgr_sender,
                persistent_spec("slow-tid"),
                Box::new(slow),
                "cmd-slow",
                "continue",
                || Ok(()),
            )
        });

        let wait_start = Instant::now();
        while !spawn_started.load(Ordering::Acquire) {
            assert!(
                wait_start.elapsed() < Duration::from_secs(2),
                "slow spawn never entered"
            );
            std::thread::sleep(Duration::from_millis(5));
        }

        // Concurrently invalidate slow-tid AND poll sibling — sibling must NOT block on slow-tid.
        let mgr_inval = Arc::clone(&mgr);
        let invalidator = std::thread::spawn(move || invalidate_session_lockfree(&mgr_inval, "slow-tid"));
        std::thread::sleep(Duration::from_millis(25));

        let poll_start = Instant::now();
        let sibling_snap = poll_thread_state_lockfree(&mgr, "sibling").unwrap();
        assert!(
            poll_start.elapsed() < Duration::from_millis(120),
            "sibling poll blocked on concurrent invalidate_session_lockfree: {:?}",
            poll_start.elapsed()
        );
        assert_eq!(sibling_snap.state, SessionState::Running);

        assert!(invalidator.join().unwrap());
        let send_err = sender
            .join()
            .unwrap()
            .expect_err("invalidated slow spawn must abort without succeeding");
        assert!(
            !send_err.before_turn(),
            "invalidation abort must return LockfreeSendError::Turn so spawn.rs never falls back to one-shot: {send_err:?}"
        );
        assert!(matches!(
            send_err,
            LockfreeSendError::Turn(SessionError::NotAttached(_))
        ));
        assert!(
            probe.written_turns().is_empty(),
            "must NOT send session/prompt after concurrent invalidation, got {:?}",
            probe.written_turns()
        );
        assert!(
            stop_calls.load(Ordering::Acquire) >= 1,
            "freshly spawned invalidated transport must be stopped cleanly"
        );
        assert!(matches!(
            poll_thread_state_lockfree(&mgr, "slow-tid"),
            Err(SessionError::NotAttached(_))
        ));
    }
}
