use std::sync::{Arc, Mutex};

use super::*;
use crate::chat::utils::now_ms;

    fn make_spec(thread_id: &str, driver: &str, resume_handle: Option<&str>) -> SessionSpec {
        SessionSpec {
            thread_id: thread_id.to_string(),
            driver: driver.to_string(),
            connection_id: Some("conn-1".to_string()),
            working_directory: Some("E:/kite".to_string()),
            mode: SessionMode::Persistent,
            recipe: None,
            resume_handle: resume_handle.map(String::from),
            extra_env: Vec::new(),
        }
    }

    #[test]
    fn evict_provider_sessions_stops_idle_antigravity_and_clears_resume_handles() {
        let mut manager = SessionManager::new();

        let agy_idle_t = ScriptedTransport::new().with_resume_handle("handle-agy-1");
        manager
            .attach(
                make_spec("thread-agy-idle", "agy", Some("handle-agy-1")),
                Box::new(agy_idle_t.clone()),
            )
            .unwrap();
        manager
            .send_turn("thread-agy-idle", "cmd-1", "hola")
            .unwrap();
        agy_idle_t.script(TransportEvent::TurnEnded);
        manager.poll("thread-agy-idle").unwrap();
        assert_eq!(
            manager.status("thread-agy-idle").unwrap().state,
            SessionState::Idle
        );

        let antigravity_resumable_t = ScriptedTransport::new().with_resume_handle("handle-agy-2");
        manager
            .attach(
                make_spec("thread-agy-alias", "antigravity", Some("handle-agy-2")),
                Box::new(antigravity_resumable_t.clone()),
            )
            .unwrap();
        manager.start("thread-agy-alias").unwrap();
        manager
            .reap_session("thread-agy-alias")
            .expect("reap second session");
        assert_eq!(
            manager.status("thread-agy-alias").unwrap().resume_handle.as_deref(),
            Some("handle-agy-2")
        );

        let codex_t = ScriptedTransport::new().with_resume_handle("handle-codex");
        manager
            .attach(
                make_spec("thread-codex", "codex", Some("handle-codex")),
                Box::new(codex_t.clone()),
            )
            .unwrap();
        manager.send_turn("thread-codex", "cmd-2", "ping").unwrap();
        codex_t.script(TransportEvent::TurnEnded);
        manager.poll("thread-codex").unwrap();

        let evicted = manager.evict_provider_sessions("antigravity");
        assert!(evicted.contains(&"thread-agy-idle".to_string()));
        assert!(evicted.contains(&"thread-agy-alias".to_string()));
        assert!(!evicted.contains(&"thread-codex".to_string()));

        assert_eq!(
            manager.status("thread-agy-idle").unwrap().state,
            SessionState::Reaped
        );
        assert_eq!(manager.status("thread-agy-idle").unwrap().resume_handle, None);
        assert_eq!(manager.status("thread-agy-alias").unwrap().resume_handle, None);
        assert_eq!(agy_idle_t.stop_count(), 1);

        // Unrelated provider must remain warm and keep its handle.
        assert_eq!(manager.status("thread-codex").unwrap().state, SessionState::Idle);
        assert_eq!(
            manager.status("thread-codex").unwrap().resume_handle.as_deref(),
            Some("handle-codex")
        );
        assert_eq!(codex_t.stop_count(), 0);
    }

    #[test]
    fn evict_provider_sessions_clears_handle_without_killing_active_running_turn() {
        let mut manager = SessionManager::new();
        let active_t = ScriptedTransport::new().with_resume_handle("handle-active");
        manager
            .attach(
                make_spec("thread-active", "agy", Some("handle-active")),
                Box::new(active_t.clone()),
            )
            .unwrap();
        manager.send_turn("thread-active", "cmd-live", "stream").unwrap();
        assert_eq!(
            manager.status("thread-active").unwrap().state,
            SessionState::Running
        );

        let evicted = manager.evict_provider_sessions("agy");
        assert!(!evicted.contains(&"thread-active".to_string()));
        assert_eq!(
            manager.status("thread-active").unwrap().state,
            SessionState::Running
        );
        assert_eq!(manager.status("thread-active").unwrap().resume_handle, None);
        assert_eq!(active_t.stop_count(), 0);
    }

    #[derive(Clone, Debug)]
    struct MuxEvictTransport {
        inner: ScriptedTransport,
        multiplexed: bool,
        stop_delay: std::time::Duration,
        stop_entered_tx: Arc<Mutex<Option<std::sync::mpsc::Sender<()>>>>,
    }

    impl MuxEvictTransport {
        fn new(multiplexed: bool) -> Self {
            Self {
                inner: ScriptedTransport::new(),
                multiplexed,
                stop_delay: std::time::Duration::ZERO,
                stop_entered_tx: Arc::new(Mutex::new(None)),
            }
        }

        fn with_resume_handle(self, handle: &str) -> Self {
            Self {
                inner: self.inner.with_resume_handle(handle),
                ..self
            }
        }

        fn with_stop_delay(
            mut self,
            delay: std::time::Duration,
            entered_tx: Option<std::sync::mpsc::Sender<()>>,
        ) -> Self {
            self.stop_delay = delay;
            *self.stop_entered_tx.lock().unwrap() = entered_tx;
            self
        }
    }

    impl SessionTransport for MuxEvictTransport {
        fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
            self.inner.spawn(spec)
        }

        fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
            self.inner.write_turn(prompt)
        }

        fn interrupt(&mut self) -> Result<(), String> {
            self.inner.interrupt()
        }

        fn stop(&mut self) -> Result<(), String> {
            if let Some(tx) = self.stop_entered_tx.lock().unwrap().take() {
                let _ = tx.send(());
            }
            if !self.stop_delay.is_zero() {
                std::thread::sleep(self.stop_delay);
            }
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

        fn write_frame(&mut self, frame: &str) -> Result<(), String> {
            self.inner.write_frame(frame)
        }

        fn is_alive(&self) -> bool {
            self.inner.is_alive()
        }

        fn is_multiplexed(&self) -> bool {
            self.multiplexed
        }

        fn controls(&self) -> Option<PersistentControls> {
            self.inner.controls()
        }

        fn update_controls(&mut self, next: &PersistentControls) -> bool {
            self.inner.update_controls(next)
        }
    }

    #[test]
    fn tiered_lru_keeps_four_idle_multiplexed_sessions_alive_while_evicting_heavy_sessions() {
        let mut manager = SessionManager::new();
        let mut mux_transports = Vec::new();

        // Start 4 multiplexed ACP sessions and let all 4 settle into Idle.
        for idx in 1..=4 {
            let tid = format!("mux-{idx}");
            let tr = MuxEvictTransport::new(true).with_resume_handle(&format!("h-mux-{idx}"));
            manager
                .attach(make_spec(&tid, "antigravity", None), Box::new(tr.clone()))
                .unwrap();
            manager.start(&tid).unwrap();
            tr.inner.script(TransportEvent::TurnEnded);
            manager.poll(&tid).unwrap();
            if let Some(arc) = manager.sessions.get(&tid).cloned() {
                lock_session(&arc).record.last_active_at_ms = idx as i64 * 100;
            }
            mux_transports.push(tr);
        }
        assert_eq!(manager.multiplexed_warm_count(), 4);

        // Starting a 5th multiplexed session must keep all 4 earlier idle multiplexed sessions warm.
        let fifth = MuxEvictTransport::new(true).with_resume_handle("h-mux-5");
        manager
            .attach(make_spec("mux-5", "antigravity", None), Box::new(fifth.clone()))
            .unwrap();
        manager.start("mux-5").unwrap();
        fifth.inner.script(TransportEvent::TurnEnded);
        manager.poll("mux-5").unwrap();
        if let Some(arc) = manager.sessions.get("mux-5").cloned() {
            lock_session(&arc).record.last_active_at_ms = 500;
        }
        for idx in 1..=4 {
            let tid = format!("mux-{idx}");
            assert_eq!(
                manager.status(&tid).unwrap().state,
                SessionState::Idle,
                "{tid} must remain warm when starting 5th multiplexed session"
            );
            assert_eq!(mux_transports[idx - 1].inner.stop_count(), 0);
        }
        assert_eq!(manager.multiplexed_warm_count(), 5);

        // Fill up to max_warm_multiplexed_sessions() (8 by default), then start one more.
        let mux_cap = max_warm_multiplexed_sessions();
        for idx in 6..=mux_cap {
            let tid = format!("mux-{idx}");
            let tr = MuxEvictTransport::new(true).with_resume_handle(&format!("h-mux-{idx}"));
            manager
                .attach(make_spec(&tid, "antigravity", None), Box::new(tr.clone()))
                .unwrap();
            manager.start(&tid).unwrap();
            tr.inner.script(TransportEvent::TurnEnded);
            manager.poll(&tid).unwrap();
            if let Some(arc) = manager.sessions.get(&tid).cloned() {
                lock_session(&arc).record.last_active_at_ms = idx as i64 * 100;
            }
        }
        assert_eq!(manager.multiplexed_warm_count(), mux_cap);

        // Heavy sessions use the separate HeavyProcess cap (max_warm_sessions()) and must NOT
        // evict the warm multiplexed sessions.
        let heavy_cap = max_warm_sessions();
        let mut heavy_transports = Vec::new();
        for idx in 1..=heavy_cap {
            let tid = format!("heavy-{idx}");
            let tr = MuxEvictTransport::new(false).with_resume_handle(&format!("h-heavy-{idx}"));
            manager
                .attach(make_spec(&tid, "codex", None), Box::new(tr.clone()))
                .unwrap();
            manager.start(&tid).unwrap();
            tr.inner.script(TransportEvent::TurnEnded);
            manager.poll(&tid).unwrap();
            if let Some(arc) = manager.sessions.get(&tid).cloned() {
                lock_session(&arc).record.last_active_at_ms = idx as i64 * 100;
            }
            heavy_transports.push(tr);
        }
        assert_eq!(manager.heavy_warm_count(), heavy_cap);
        assert_eq!(manager.multiplexed_warm_count(), mux_cap);

        // Starting one more heavy session evicts the oldest heavy session down to heavy_cap,
        // while keeping all multiplexed sessions warm.
        let extra_heavy = MuxEvictTransport::new(false).with_resume_handle("h-heavy-extra");
        manager
            .attach(
                make_spec("heavy-extra", "codex", None),
                Box::new(extra_heavy),
            )
            .unwrap();
        manager.start("heavy-extra").unwrap();
        assert_eq!(manager.heavy_warm_count(), heavy_cap);
        assert_eq!(manager.status("heavy-1").unwrap().state, SessionState::Reaped);
        assert_eq!(heavy_transports[0].inner.stop_count(), 1);
        assert_eq!(manager.multiplexed_warm_count(), mux_cap);

        // Starting one more multiplexed session past mux_cap evicts only the oldest multiplexed one.
        let overflow_mux = MuxEvictTransport::new(true).with_resume_handle("h-mux-overflow");
        manager
            .attach(
                make_spec("mux-overflow", "antigravity", None),
                Box::new(overflow_mux),
            )
            .unwrap();
        manager.start("mux-overflow").unwrap();
        assert_eq!(manager.multiplexed_warm_count(), mux_cap);
        assert_eq!(manager.status("mux-1").unwrap().state, SessionState::Reaped);
        assert_eq!(mux_transports[0].inner.stop_count(), 1);
    }

    #[test]
    fn reap_idle_sessions_lockfree_reaps_outside_manager_lock_without_blocking_poll() {
        let manager = Arc::new(Mutex::new(SessionManager::new()));
        let (stop_entered_tx, stop_entered_rx) = std::sync::mpsc::channel();
        let slow_idle = MuxEvictTransport::new(true)
            .with_resume_handle("h-idle-slow")
            .with_stop_delay(std::time::Duration::from_millis(250), Some(stop_entered_tx));
        let active_b = ScriptedTransport::new().with_resume_handle("h-active-b");

        {
            let mut mgr = manager.lock().unwrap();
            mgr.attach(
                make_spec("idle-slow", "antigravity", None),
                Box::new(slow_idle.clone()),
            )
            .unwrap();
            mgr.start("idle-slow").unwrap();
            slow_idle.inner.script(TransportEvent::TurnEnded);
            mgr.poll("idle-slow").unwrap();
            if let Some(arc) = mgr.sessions.get("idle-slow").cloned() {
                lock_session(&arc).record.last_active_at_ms = now_ms() - 100_000;
            }

            mgr.attach(
                make_spec("active-b", "antigravity", None),
                Box::new(active_b.clone()),
            )
            .unwrap();
            mgr.start("active-b").unwrap();
        }
        active_b.script(TransportEvent::Text("streaming-b".to_string()));

        let mgr_bg = Arc::clone(&manager);
        let reap_join = std::thread::spawn(move || reap_idle_sessions_lockfree(&mgr_bg, 50_000));

        stop_entered_rx
            .recv_timeout(std::time::Duration::from_secs(2))
            .expect("reap_idle_sessions_lockfree should enter slow stop");

        let poll_start = std::time::Instant::now();
        let (events, _, _) =
            poll_thread_lockfree(&manager, "active-b").expect("poll active-b during slow reap");
        let elapsed = poll_start.elapsed();

        assert!(
            elapsed < std::time::Duration::from_millis(100),
            "poll_thread_lockfree was blocked during reap_idle_sessions_lockfree: {:?}",
            elapsed
        );
        assert!(events
            .iter()
            .any(|ev| ev.kind == "text" && ev.payload["text"] == "streaming-b"));

        let reaped = reap_join.join().unwrap();
        assert_eq!(reaped, vec!["idle-slow".to_string()]);
        let mgr = manager.lock().unwrap();
        assert_eq!(mgr.status("idle-slow").unwrap().state, SessionState::Reaped);
        assert_eq!(mgr.status("active-b").unwrap().state, SessionState::Running);
    }
