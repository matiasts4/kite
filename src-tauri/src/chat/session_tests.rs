use std::sync::{Arc, Mutex};

use super::*;
use crate::chat::drivers::declaration;
use crate::chat::utils::now_ms;

fn recipe(revision: &str, role: &str) -> RecipeSnapshot {
    RecipeSnapshot {
        agent_id: "agent-1".to_string(),
        revision: revision.to_string(),
        role: role.to_string(),
        memory: "memory".to_string(),
        user: "user".to_string(),
        skills: vec!["root-cause".to_string()],
    }
}

fn spec(thread_id: &str, mode: SessionMode, recipe: Option<RecipeSnapshot>) -> SessionSpec {
    SessionSpec {
        thread_id: thread_id.to_string(),
        driver: "codex".to_string(),
        connection_id: Some("connection-1".to_string()),
        working_directory: Some("E:/kite".to_string()),
        mode,
        recipe,
        resume_handle: None,
        extra_env: Vec::new(),
    }
}

fn attach(
    manager: &mut SessionManager,
    spec: SessionSpec,
    transport: ScriptedTransport,
) -> ScriptedTransport {
    manager.attach(spec, Box::new(transport.clone())).unwrap();
    transport
}

#[test]
fn attaching_a_thread_twice_keeps_one_session_and_starts_nothing() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());

    let second = manager
        .attach(spec("thread-1", SessionMode::Persistent, None), Box::new(ScriptedTransport::new()))
        .unwrap();

    assert_eq!(second, AttachOutcome::AlreadyAttached { generation: 1, state: SessionState::Prepared });
    assert_eq!(manager.active_thread_count(), 1);
    assert_eq!(transport.spawn_count(), 0);
}

#[test]
fn start_spawns_one_process_per_thread() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());

    assert_eq!(manager.start("thread-1").unwrap(), 1);
    assert_eq!(manager.start("thread-1").unwrap(), 1);

    assert_eq!(transport.spawn_count(), 1);
    assert_eq!(manager.status("thread-1").unwrap().state, SessionState::Running);
}

#[test]
fn two_threads_of_one_agent_are_two_sessions() {
    let mut manager = SessionManager::new();
    let first = attach(&mut manager, spec("thread-1", SessionMode::Persistent, Some(recipe("r1", "role"))), ScriptedTransport::new());
    let second = attach(&mut manager, spec("thread-2", SessionMode::Persistent, Some(recipe("r1", "role"))), ScriptedTransport::new());

    manager.start("thread-1").unwrap();
    manager.start("thread-2").unwrap();

    assert_eq!(first.spawn_count(), 1);
    assert_eq!(second.spawn_count(), 1);
    assert_eq!(manager.active_thread_count(), 2);
    assert_ne!(
        first.spawned_specs()[0].session_id,
        second.spawned_specs()[0].session_id
    );
}

#[test]
fn the_recipe_is_fixed_before_the_process_starts() {
    let mut manager = SessionManager::new();
    let mut source = recipe("r1", "original role");
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, Some(source.clone())), ScriptedTransport::new());

    source.role = "edited later".to_string();
    manager.start("thread-1").unwrap();

    assert_eq!(transport.spawned_specs()[0].recipe_revision.as_deref(), Some("r1"));
    assert_eq!(
        manager.status("thread-1").unwrap().recipe.unwrap().role,
        "original role"
    );
}

#[test]
fn a_later_turn_sends_only_the_new_message() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, Some(recipe("r1", "role"))), ScriptedTransport::new());

    manager.start("thread-1").unwrap();
    manager.send_turn("thread-1", "command-1", "first").unwrap();
    manager.send_turn("thread-1", "command-2", "second").unwrap();

    assert_eq!(transport.written_turns(), vec!["first".to_string(), "second".to_string()]);
    assert_eq!(transport.spawn_count(), 1);
}

#[test]
fn replaying_a_command_returns_the_same_receipt_without_writing_again() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();

    let first = manager.send_turn("thread-1", "command-1", "hello").unwrap();
    let replay = manager.send_turn("thread-1", "command-1", "hello").unwrap();

    assert!(!first.duplicate);
    assert!(replay.duplicate);
    assert_eq!(first.command_id, replay.command_id);
    assert_eq!(transport.written_turns(), vec!["hello".to_string()]);
}

#[test]
fn reusing_a_command_id_with_another_payload_is_rejected() {
    let mut manager = SessionManager::new();
    attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();
    manager.send_turn("thread-1", "command-1", "hello").unwrap();

    let error = manager.send_turn("thread-1", "command-1", "other").unwrap_err();

    assert_eq!(error, SessionError::CommandConflict("command-1".to_string()));
}

#[test]
fn a_client_frame_reaches_the_session_that_owns_the_process() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();

    manager.write_frame("thread-1", "{\"jsonrpc\":\"2.0\",\"id\":4,\"result\":{}}").unwrap();

    assert_eq!(
        transport.written_frames(),
        vec!["{\"jsonrpc\":\"2.0\",\"id\":4,\"result\":{}}".to_string()]
    );
}

#[test]
fn events_carry_a_monotonic_sequence() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();
    transport.script(TransportEvent::Text("hi".to_string()));
    transport.script(TransportEvent::Notice("note".to_string()));

    manager.poll("thread-1").unwrap();

    let events = manager.events_since("thread-1", 0);
    let sequences: Vec<u64> = events.iter().map(|event| event.sequence).collect();
    assert_eq!(sequences, vec![1, 2, 3]);
    assert_eq!(manager.events_since("thread-1", 2).len(), 1);
}

#[test]
fn an_unknown_approval_does_not_mutate_the_session() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();
    transport.script(TransportEvent::ApprovalRequest {
        id: "approval-1".to_string(),
        kind: "command".to_string(),
    });
    manager.poll("thread-1").unwrap();

    let error = manager
        .respond_approval("thread-1", "approval-unknown", ApprovalDecision::AllowOnce)
        .unwrap_err();

    assert_eq!(error, SessionError::UnknownApproval("approval-unknown".to_string()));
    let record = manager.status("thread-1").unwrap();
    assert_eq!(record.state, SessionState::Waiting);
    assert_eq!(record.pending_approvals, vec!["approval-1".to_string()]);
}

#[test]
fn a_provider_exit_settles_pending_approvals_and_fails_the_turn() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();
    transport.script(TransportEvent::ApprovalRequest {
        id: "approval-1".to_string(),
        kind: "command".to_string(),
    });
    manager.poll("thread-1").unwrap();

    manager.handle_exit("thread-1", Some(1), Some("boom".to_string())).unwrap();

    let record = manager.status("thread-1").unwrap();
    assert_eq!(record.state, SessionState::Failed);
    assert!(record.pending_approvals.is_empty());
    assert!(manager
        .events_since("thread-1", 0)
        .iter()
        .any(|event| event.kind == "approvalSettled"));
}

#[test]
fn a_resumable_session_continues_only_with_a_provider_handle() {
    let mut manager = SessionManager::new();
    let transport = attach(
        &mut manager,
        spec("thread-1", SessionMode::Resumable, None),
        ScriptedTransport::new().with_resume_handle("provider-handle-1"),
    );
    manager.start("thread-1").unwrap();
    manager.handle_exit("thread-1", Some(0), None).unwrap();

    let record = manager.status("thread-1").unwrap();
    assert_eq!(record.state, SessionState::Resumable);
    assert_eq!(record.resume_handle.as_deref(), Some("provider-handle-1"));

    manager.resume("thread-1").unwrap();
    let specs = transport.spawned_specs();
    assert_eq!(specs.len(), 2);
    assert_eq!(specs[1].resume_handle.as_deref(), Some("provider-handle-1"));
}

#[test]
fn a_one_shot_session_starts_a_new_command_per_send() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::OneShot, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();
    manager.handle_exit("thread-1", Some(0), None).unwrap();

    manager.send_turn("thread-1", "command-2", "next").unwrap();

    let record = manager.status("thread-1").unwrap();
    assert_eq!(record.state, SessionState::Running);
    assert_eq!(record.generation, 2);
    assert_eq!(transport.spawn_count(), 2);
    assert_eq!(transport.written_turns(), vec!["next".to_string()]);
}

#[test]
fn a_declaration_chooses_the_mode_without_guessing() {
    let codex = declaration("codex").expect("codex declaration");
    assert_eq!(declared_session_mode(&codex, true), SessionMode::Persistent);
    assert_eq!(declared_session_mode(&codex, false), SessionMode::OneShot);

    let claude = declaration("claude").expect("claude declaration");
    assert_eq!(declared_session_mode(&claude, true), SessionMode::Persistent);
    assert_eq!(declared_session_mode(&claude, false), SessionMode::OneShot);

    let gemini = declaration("gemini").expect("gemini declaration");
    assert_eq!(declared_session_mode(&gemini, true), SessionMode::OneShot);
}

#[test]
fn a_spec_takes_its_mode_from_the_declaration() {
    let gemini = declaration("gemini").expect("gemini declaration");
    let declared = spec("thread-1", SessionMode::Persistent, None)
        .with_declared_mode(&gemini, true);

    assert_eq!(declared.mode, SessionMode::OneShot);
    assert_eq!(declared.driver, "codex");

    let codex = declaration("codex").expect("codex declaration");
    let live = spec("thread-2", SessionMode::OneShot, None)
        .with_declared_mode(&codex, true);
    assert_eq!(live.mode, SessionMode::Persistent);
}

#[test]
fn a_persistent_turn_end_keeps_one_process_for_the_next_message() {
    let mut manager = SessionManager::new();
    let transport = attach(
        &mut manager,
        spec("thread-1", SessionMode::Persistent, None),
        ScriptedTransport::new(),
    );
    manager.start("thread-1").unwrap();
    manager.send_turn("thread-1", "command-1", "first").unwrap();
    transport.script(TransportEvent::TurnEnded);
    manager.poll("thread-1").unwrap();

    assert_eq!(
        manager.status("thread-1").unwrap().state,
        SessionState::Idle
    );

    manager.send_turn("thread-1", "command-2", "second").unwrap();

    assert_eq!(transport.spawn_count(), 1);
    assert_eq!(
        transport.written_turns(),
        vec!["first".to_string(), "second".to_string()]
    );
    assert_eq!(
        manager.status("thread-1").unwrap().state,
        SessionState::Running
    );
}

#[test]
fn a_failed_turn_keeps_the_persistent_process_for_the_next_message() {
    let mut manager = SessionManager::new();
    let transport = attach(&mut manager, spec("thread-1", SessionMode::Persistent, None), ScriptedTransport::new());
    manager.start("thread-1").unwrap();
    manager.send_turn("thread-1", "command-1", "first").unwrap();
    transport.script(TransportEvent::TurnFailed("the provider rejected the turn".to_string()));
    manager.poll("thread-1").unwrap();

    let record = manager.status("thread-1").unwrap();
    assert_eq!(record.state, SessionState::Idle);
    assert!(manager
        .events_since("thread-1", 0)
        .iter()
        .any(|event| event.kind == "turnFailed"));

    manager.send_turn("thread-1", "command-2", "second").unwrap();

    assert_eq!(transport.spawn_count(), 1);
    assert_eq!(
        transport.written_turns(),
        vec!["first".to_string(), "second".to_string()]
    );
}

#[test]
fn a_turn_the_provider_refused_is_not_a_spawn_failure() {
    let mut manager = SessionManager::new();
    let transport = attach(
        &mut manager,
        spec("thread-1", SessionMode::Persistent, None),
        ScriptedTransport::new().failing_write("the provider refused the message"),
    );
    manager.start("thread-1").unwrap();

    let error = manager
        .send_turn("thread-1", "command-1", "hello")
        .unwrap_err();

    assert!(matches!(error, SessionError::Transport(_)), "{error}");
    assert_eq!(
        manager.status("thread-1").unwrap().state,
        SessionState::Running
    );
    assert!(transport.written_turns().is_empty());
}

#[test]
fn reaping_idle_session_stops_transport_and_preserves_resume_handle() {
    let mut manager = SessionManager::new();
    let transport = attach(
        &mut manager,
        spec("thread-1", SessionMode::Persistent, None),
        ScriptedTransport::new().with_resume_handle("handle-1"),
    );
    manager.start("thread-1").unwrap();
    manager.send_turn("thread-1", "cmd-1", "hello").unwrap();
    transport.script(TransportEvent::TurnEnded);
    manager.poll("thread-1").unwrap();

    assert_eq!(manager.status("thread-1").unwrap().state, SessionState::Idle);
    assert_eq!(manager.warm_count(), 1);

    let handle = manager.reap_session("thread-1").unwrap();
    assert_eq!(handle.as_deref(), Some("handle-1"));
    assert_eq!(manager.status("thread-1").unwrap().state, SessionState::Reaped);
    assert_eq!(manager.warm_count(), 0);
    assert_eq!(transport.stop_count(), 1);

    // Resurrecting from reaped with send_turn
    manager.send_turn("thread-1", "cmd-2", "world").unwrap();
    assert_eq!(manager.status("thread-1").unwrap().state, SessionState::Running);
    assert_eq!(manager.warm_count(), 1);
    let specs = transport.spawned_specs();
    assert_eq!(specs.len(), 2);
    assert_eq!(specs[1].resume_handle.as_deref(), Some("handle-1"));
}

#[test]
fn reap_idle_sessions_respects_idle_timeout() {
    let mut manager = SessionManager::new();
    let transport1 = attach(&mut manager, spec("t1", SessionMode::Persistent, None), ScriptedTransport::new());
    let transport2 = attach(&mut manager, spec("t2", SessionMode::Persistent, None), ScriptedTransport::new());

    manager.start("t1").unwrap();
    manager.start("t2").unwrap();

    transport1.script(TransportEvent::TurnEnded);
    transport2.script(TransportEvent::TurnEnded);
    manager.poll("t1").unwrap();
    manager.poll("t2").unwrap();

    // Mutate t1's last_active_at_ms to be older than timeout
    if let Some(session) = manager.sessions.get("t1") {
        lock_session(session).record.last_active_at_ms = now_ms() - 100_000;
    }

    let reaped = manager.reap_idle_sessions(50_000);
    assert_eq!(reaped, vec!["t1".to_string()]);
    assert_eq!(manager.status("t1").unwrap().state, SessionState::Reaped);
    assert_eq!(manager.status("t2").unwrap().state, SessionState::Idle);
}

#[test]
fn enforce_lru_capacity_reaps_oldest_idle_sessions() {
    let mut manager = SessionManager::new();
    let t1 = attach(&mut manager, spec("t1", SessionMode::Persistent, None), ScriptedTransport::new());
    let t2 = attach(&mut manager, spec("t2", SessionMode::Persistent, None), ScriptedTransport::new());
    let t3 = attach(&mut manager, spec("t3", SessionMode::Persistent, None), ScriptedTransport::new());

    manager.start("t1").unwrap();
    manager.start("t2").unwrap();
    manager.start("t3").unwrap();

    t1.script(TransportEvent::TurnEnded);
    t2.script(TransportEvent::TurnEnded);
    t3.script(TransportEvent::TurnEnded);
    manager.poll("t1").unwrap();
    manager.poll("t2").unwrap();
    manager.poll("t3").unwrap();

    if let Some(session) = manager.sessions.get("t1") {
        lock_session(session).record.last_active_at_ms = 100;
    }
    if let Some(session) = manager.sessions.get("t2") {
        lock_session(session).record.last_active_at_ms = 200;
    }
    if let Some(session) = manager.sessions.get("t3") {
        lock_session(session).record.last_active_at_ms = 300;
    }

    assert_eq!(manager.warm_count(), 3);
    // Enforce max capacity of 1 warm session: should reap t1 and t2 (oldest)
    let reaped = manager.enforce_lru_capacity(1);
    assert_eq!(reaped, vec!["t1".to_string(), "t2".to_string()]);
    assert_eq!(manager.status("t1").unwrap().state, SessionState::Reaped);
    assert_eq!(manager.status("t2").unwrap().state, SessionState::Reaped);
    assert_eq!(manager.status("t3").unwrap().state, SessionState::Idle);
    assert_eq!(manager.warm_count(), 1);
}

#[test]
fn stop_all_terminates_all_active_transports() {
    let mut manager = SessionManager::new();
    let t1 = attach(&mut manager, spec("t1", SessionMode::Persistent, None), ScriptedTransport::new());
    let t2 = attach(&mut manager, spec("t2", SessionMode::Persistent, None), ScriptedTransport::new());

    manager.start("t1").unwrap();
    manager.start("t2").unwrap();

    let stopped = manager.stop_all();
    assert_eq!(stopped.len(), 2);
    assert_eq!(t1.stop_count(), 1);
    assert_eq!(t2.stop_count(), 1);
}

#[test]
fn attaching_after_session_failed_exit_reattaches_and_preserves_resume_handle() {
    let mut manager = SessionManager::new();
    let initial = attach(
        &mut manager,
        spec("thread-1", SessionMode::Persistent, None),
        ScriptedTransport::new().with_resume_handle("conv-1"),
    );
    manager.start("thread-1").unwrap();
    initial.script(TransportEvent::Exit {
        code: Some(1),
        error: Some("quota".to_string()),
    });
    manager.poll("thread-1").unwrap();
    assert_eq!(manager.status("thread-1").unwrap().state, SessionState::Failed);

    let replacement = ScriptedTransport::new();
    let outcome = manager
        .attach(
            spec("thread-1", SessionMode::Persistent, None),
            Box::new(replacement.clone()),
        )
        .unwrap();
    assert_eq!(outcome, AttachOutcome::Attached { generation: 2 });
    manager.start("thread-1").unwrap();
    assert_eq!(replacement.spawn_count(), 1);
    assert_eq!(
        replacement.spawned_specs()[0].resume_handle.as_deref(),
        Some("conv-1")
    );
}

#[test]
fn dead_idle_transport_or_immutable_model_switch_respawns_preserving_resume_handle() {
    let mut manager = SessionManager::new();
    let argon = PersistentControls {
        model: Some("gemini-4-argon".to_string()),
        effort: None,
        permission_mode: Some("auto".to_string()),
        orchestrator: None,
    };
    let hydrogen = PersistentControls {
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        permission_mode: Some("auto".to_string()),
        orchestrator: None,
    };

    let first = attach(
        &mut manager,
        spec("thread-agy", SessionMode::Persistent, None),
        ScriptedTransport::new()
            .with_resume_handle("5ef02f9b")
            .with_controls(argon, false),
    );
    manager
        .send_turn("thread-agy", "cmd-1", "first")
        .expect("initial turn");
    first.script(TransportEvent::TurnEnded);
    manager.poll("thread-agy").unwrap();
    assert_eq!(manager.status("thread-agy").unwrap().state, SessionState::Idle);

    // Process dies quietly without delivering Exit (mimics post-429 shutdown)
    first.mark_dead();
    let second = ScriptedTransport::new().with_controls(hydrogen.clone(), false);
    let outcome = manager
        .attach(
            spec("thread-agy", SessionMode::Persistent, None),
            Box::new(second.clone()),
        )
        .unwrap();
    assert_eq!(outcome, AttachOutcome::Attached { generation: 2 });
    assert_eq!(first.stop_count(), 1);

    manager
        .send_turn("thread-agy", "cmd-2", "retry on hydrogen")
        .expect("respawned turn should write to replacement transport");
    assert_eq!(second.spawn_count(), 1);
    assert_eq!(
        second.spawned_specs()[0].resume_handle.as_deref(),
        Some("5ef02f9b")
    );
    assert_eq!(second.written_turns(), vec!["retry on hydrogen".to_string()]);

    // Even if alive, an immutable transport refuses model change and respawns cleanly
    let third = ScriptedTransport::new().with_controls(
        PersistentControls {
            model: Some("gemini-4-flash".to_string()),
            ..hydrogen
        },
        false,
    );
    let outcome3 = manager
        .attach(
            spec("thread-agy", SessionMode::Persistent, None),
            Box::new(third.clone()),
        )
        .unwrap();
    assert_eq!(outcome3, AttachOutcome::Attached { generation: 3 });
}

#[test]
fn mutable_transport_updates_controls_in_place_without_respawn() {
    let mut manager = SessionManager::new();
    let first = attach(
        &mut manager,
        spec("thread-grok", SessionMode::Persistent, None),
        ScriptedTransport::new().with_controls(
            PersistentControls {
                model: Some("grok-4".to_string()),
                effort: Some("medium".to_string()),
                permission_mode: Some("acceptEdits".to_string()),
                orchestrator: None,
            },
            true,
        ),
    );
    manager.send_turn("thread-grok", "cmd-1", "hi").unwrap();
    first.script(TransportEvent::TurnEnded);
    manager.poll("thread-grok").unwrap();

    let next_controls = PersistentControls {
        model: Some("grok-4.7".to_string()),
        effort: Some("high".to_string()),
        permission_mode: Some("acceptEdits".to_string()),
        orchestrator: None,
    };
    let incoming = ScriptedTransport::new().with_controls(next_controls.clone(), true);
    let outcome = manager
        .attach(
            spec("thread-grok", SessionMode::Persistent, None),
            Box::new(incoming.clone()),
        )
        .unwrap();
    assert_eq!(
        outcome,
        AttachOutcome::AlreadyAttached {
            generation: 1,
            state: SessionState::Idle,
        }
    );
    assert_eq!(first.controls_snapshot(), Some(next_controls));
    assert_eq!(incoming.spawn_count(), 0);
}

#[test]
fn transport_resume_handle_survives_running_account_eviction() {
    let mut manager = SessionManager::new();
    let mut s = spec("thread-agy-evict", SessionMode::Persistent, None);
    s.driver = "antigravity".to_string();
    let transport = attach(
        &mut manager,
        s,
        ScriptedTransport::new().with_resume_handle("conv-active-123"),
    );
    manager.start("thread-agy-evict").unwrap();
    manager.send_turn("thread-agy-evict", "cmd-1", "hi").unwrap();
    assert_eq!(transport.spawn_count(), 1);

    manager.evict_provider_sessions("antigravity");
    assert_eq!(manager.status("thread-agy-evict").unwrap().resume_handle, None);
    assert_eq!(
        manager.transport_resume_handle("thread-agy-evict").as_deref(),
        Some("conv-active-123")
    );
}

#[test]
fn default_warm_cap_is_one_and_idle_timeout_is_five_minutes() {
    assert_eq!(DEFAULT_MAX_WARM_SESSIONS, 1);
    assert_eq!(DEFAULT_IDLE_TIMEOUT_MS, 5 * 60 * 1000);

    let mut manager = SessionManager::new();
    let t1 = attach(
        &mut manager,
        spec("warm-1", SessionMode::Persistent, None),
        ScriptedTransport::new().with_resume_handle("resume-warm-1"),
    );
    let t2 = attach(
        &mut manager,
        spec("warm-2", SessionMode::Persistent, None),
        ScriptedTransport::new().with_resume_handle("resume-warm-2"),
    );

    manager.start("warm-1").unwrap();
    t1.script(TransportEvent::TurnEnded);
    manager.poll("warm-1").unwrap();
    assert_eq!(manager.warm_count(), 1);

    // Starting a second persistent session with cap=1 reaps the idle first one
    // while preserving its resume handle for seamless resurrection.
    manager.start("warm-2").unwrap();
    assert_eq!(manager.status("warm-1").unwrap().state, SessionState::Reaped);
    assert_eq!(
        manager.status("warm-1").unwrap().resume_handle.as_deref(),
        Some("resume-warm-1")
    );
    assert_eq!(manager.warm_count(), 1);

    t2.script(TransportEvent::TurnEnded);
    manager.poll("warm-2").unwrap();
    manager.send_turn("warm-1", "cmd-resurrect", "hello again").unwrap();
    assert_eq!(manager.status("warm-1").unwrap().state, SessionState::Running);
    assert_eq!(manager.status("warm-2").unwrap().state, SessionState::Reaped);
    assert_eq!(t1.spawn_count(), 2);
}

#[test]
fn session_events_and_commands_are_bounded_and_reaped_clears_events() {
    let mut manager = SessionManager::new();
    let t1 = attach(
        &mut manager,
        spec("bounded-1", SessionMode::Persistent, None),
        ScriptedTransport::new().with_resume_handle("resume-bounded-1"),
    );
    manager.start("bounded-1").unwrap();

    for idx in 0..600 {
        t1.script(TransportEvent::Text(format!("msg-{idx}")));
    }
    manager.poll("bounded-1").unwrap();
    let retained = manager.events_since("bounded-1", 0);
    assert!(
        retained.len() <= 500,
        "expected ManagedSession.events to be capped at <= 500, got {}",
        retained.len()
    );
    assert!(
        retained.last().unwrap().payload["text"]
            .as_str()
            .unwrap()
            == "msg-599"
    );

    t1.script(TransportEvent::TurnEnded);
    manager.poll("bounded-1").unwrap();

    for idx in 0..600 {
        let cmd = format!("cmd-{idx}");
        let prompt = format!("prompt-{idx}");
        manager.send_turn("bounded-1", &cmd, &prompt).unwrap();
        t1.script(TransportEvent::TurnEnded);
        manager.poll("bounded-1").unwrap();
    }
    assert!(
        manager.commands.len() <= 500,
        "expected SessionManager.commands to be capped at <= 500, got {}",
        manager.commands.len()
    );
    assert!(!manager.commands.contains_key("cmd-0"));
    assert!(manager.commands.contains_key("cmd-599"));

    manager.reap_session("bounded-1").unwrap();
    let after_reap = manager.events_since("bounded-1", 0);
    assert!(
        after_reap.len() <= 1,
        "expected reaped session to clear old events, got {}",
        after_reap.len()
    );
    assert_eq!(
        manager.status("bounded-1").unwrap().resume_handle.as_deref(),
        Some("resume-bounded-1")
    );

    // Terminal session pruning beyond 64 must preserve reaped resumable sessions.
    for idx in 0..80 {
        let tid = format!("closed-{idx}");
        attach(&mut manager, spec(&tid, SessionMode::OneShot, None), ScriptedTransport::new());
        manager.start(&tid).unwrap();
        manager.stop(&tid).unwrap();
    }
    assert!(
        manager.status("bounded-1").is_some(),
        "reaped session with resume_handle must be preserved when pruning terminal sessions"
    );
    let closed_count = manager
        .sessions
        .values()
        .filter(|s| lock_session(s).record.state == SessionState::Closed)
        .count();
    assert!(
        closed_count <= 64,
        "expected terminal Closed sessions to be pruned to <= 64, got {closed_count}"
    );
}

#[derive(Clone, Debug)]
struct MuxTestTransport {
    inner: ScriptedTransport,
    multiplexed: bool,
    spawn_delay: std::time::Duration,
    spawn_entered_tx: Arc<Mutex<Option<std::sync::mpsc::Sender<()>>>>,
    interrupt_count: Arc<std::sync::atomic::AtomicU32>,
}

impl MuxTestTransport {
    fn new(multiplexed: bool) -> Self {
        Self {
            inner: ScriptedTransport::new(),
            multiplexed,
            spawn_delay: std::time::Duration::ZERO,
            spawn_entered_tx: Arc::new(Mutex::new(None)),
            interrupt_count: Arc::new(std::sync::atomic::AtomicU32::new(0)),
        }
    }

    fn with_resume_handle(self, handle: &str) -> Self {
        let inner = self.inner.with_resume_handle(handle);
        Self { inner, ..self }
    }

    fn with_spawn_delay(
        mut self,
        delay: std::time::Duration,
        entered_tx: Option<std::sync::mpsc::Sender<()>>,
    ) -> Self {
        self.spawn_delay = delay;
        *self.spawn_entered_tx.lock().unwrap() = entered_tx;
        self
    }

    fn interrupt_count(&self) -> u32 {
        self.interrupt_count
            .load(std::sync::atomic::Ordering::SeqCst)
    }

    fn spawn_count(&self) -> u32 {
        self.inner.spawn_count()
    }

    fn stop_count(&self) -> u32 {
        self.inner.stop_count()
    }

    fn written_turns(&self) -> Vec<String> {
        self.inner.written_turns()
    }

    fn mark_dead(&self) {
        self.inner.mark_dead();
    }
}

impl SessionTransport for MuxTestTransport {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if let Some(tx) = self.spawn_entered_tx.lock().unwrap().take() {
            let _ = tx.send(());
        }
        if !self.spawn_delay.is_zero() {
            std::thread::sleep(self.spawn_delay);
        }
        self.inner.spawn(spec)
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        self.inner.write_turn(prompt)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        self.interrupt_count
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        self.inner.interrupt()
    }

    fn stop(&mut self) -> Result<(), String> {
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
fn multiplexed_warm_cap_defaults_and_clamping() {
    assert_eq!(DEFAULT_MAX_WARM_SESSIONS, 1);
    assert_eq!(DEFAULT_MAX_WARM_MULTIPLEXED_SESSIONS, 8);
    assert_eq!(parse_max_warm_multiplexed_sessions(None), 8);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some("")), 8);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some("invalid")), 8);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some("0")), 1);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some("1")), 1);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some(" 8 ")), 8);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some("16")), 16);
    assert_eq!(parse_max_warm_multiplexed_sessions(Some("99")), 32);
    assert!(!ScriptedTransport::new().is_multiplexed());
}

#[test]
fn interrupt_keeps_alive_multiplexed_persistent_session_idle_and_reusable() {
    let mut manager = SessionManager::new();
    let mux = MuxTestTransport::new(true).with_resume_handle("mux-conv-1");
    manager
        .attach(
            spec("mux-int-1", SessionMode::Persistent, None),
            Box::new(mux.clone()),
        )
        .unwrap();
    manager.send_turn("mux-int-1", "cmd-1", "first").unwrap();
    mux.inner.script(TransportEvent::ApprovalRequest {
        id: "apr-mux".to_string(),
        kind: "exec".to_string(),
    });
    manager.poll("mux-int-1").unwrap();
    assert_eq!(
        manager.status("mux-int-1").unwrap().state,
        SessionState::Waiting
    );

    manager.interrupt("mux-int-1").unwrap();
    let record = manager.status("mux-int-1").unwrap();
    assert_eq!(record.state, SessionState::Idle);
    assert!(record.pending_approvals.is_empty());
    assert_eq!(mux.interrupt_count(), 1);
    assert_eq!(mux.stop_count(), 0);
    let events = manager.events_since("mux-int-1", 0);
    assert!(events.iter().any(|ev| ev.kind == "interrupted"));
    assert!(events
        .iter()
        .any(|ev| ev.kind == "approvalSettled" && ev.payload["requestId"] == "apr-mux"));

    // Follow-up turn reuses the live multiplexed session without respawning.
    manager
        .send_turn("mux-int-1", "cmd-2", "follow-up")
        .unwrap();
    assert_eq!(mux.spawn_count(), 1);
    assert_eq!(
        mux.written_turns(),
        vec!["first".to_string(), "follow-up".to_string()]
    );

    // Dead multiplexed transport still transitions to Interrupted on interrupt().
    mux.mark_dead();
    manager.interrupt("mux-int-1").unwrap();
    assert_eq!(
        manager.status("mux-int-1").unwrap().state,
        SessionState::Interrupted
    );

    // Non-multiplexed transport also keeps SessionState::Interrupted.
    let heavy = ScriptedTransport::new();
    manager
        .attach(
            spec("heavy-int-1", SessionMode::Persistent, None),
            Box::new(heavy),
        )
        .unwrap();
    manager.start("heavy-int-1").unwrap();
    manager.interrupt("heavy-int-1").unwrap();
    assert_eq!(
        manager.status("heavy-int-1").unwrap().state,
        SessionState::Interrupted
    );
}

#[test]
fn send_turn_lockfree_slow_spawn_does_not_block_concurrent_poll_thread_lockfree() {
    let manager = Arc::new(Mutex::new(SessionManager::new()));
    let transport_b = ScriptedTransport::new().with_resume_handle("handle-b");
    {
        let mut mgr = manager.lock().unwrap();
        mgr.attach(
            spec("thread-b", SessionMode::Persistent, None),
            Box::new(transport_b.clone()),
        )
        .unwrap();
        mgr.start("thread-b").unwrap();
    }
    transport_b.script(TransportEvent::Text("delta-from-b".to_string()));

    let (entered_tx, entered_rx) = std::sync::mpsc::channel();
    let transport_a = MuxTestTransport::new(true)
        .with_resume_handle("handle-a")
        .with_spawn_delay(std::time::Duration::from_millis(300), Some(entered_tx));

    let mgr_a = Arc::clone(&manager);
    let t_a_handle = transport_a.clone();
    let join_a = std::thread::spawn(move || {
        send_turn_lockfree(
            &mgr_a,
            spec("thread-a", SessionMode::Persistent, None),
            Box::new(t_a_handle),
            "cmd-a-1",
            "hello slow spawn",
            || Ok(()),
        )
    });

    entered_rx
        .recv_timeout(std::time::Duration::from_secs(2))
        .expect("thread-a should enter slow spawn");

    let poll_start = std::time::Instant::now();
    let (events_b, record_handle_b, transport_handle_b) =
        poll_thread_lockfree(&manager, "thread-b").expect("poll thread-b during slow spawn");
    let poll_elapsed = poll_start.elapsed();

    assert!(
        poll_elapsed < std::time::Duration::from_millis(100),
        "expected poll_thread_lockfree on thread-b to finish in < 100ms while thread-a sleeps 300ms in spawn, took {:?}",
        poll_elapsed
    );
    assert_eq!(record_handle_b.as_deref(), Some("handle-b"));
    assert_eq!(transport_handle_b.as_deref(), Some("handle-b"));
    assert!(events_b
        .iter()
        .any(|ev| ev.kind == "text" && ev.payload["text"] == "delta-from-b"));

    let receipt = join_a.join().unwrap().expect("thread-a send_turn_lockfree");
    assert!(receipt.accepted);
    assert_eq!(transport_a.spawn_count(), 1);
    assert_eq!(transport_a.written_turns(), vec!["hello slow spawn".to_string()]);
    assert_eq!(
        manager.lock().unwrap().status("thread-a").unwrap().state,
        SessionState::Running
    );
}

#[test]
fn send_turn_lockfree_handles_phases_idempotency_and_resurrection() {
    let manager = Mutex::new(SessionManager::new());

    // 1. Prepare error runs before locking or attaching.
    let t_prep = ScriptedTransport::new();
    let prep_err = send_turn_lockfree(
        &manager,
        spec("lf-prep", SessionMode::Persistent, None),
        Box::new(t_prep.clone()),
        "cmd-prep",
        "hello",
        || Err("disk full".to_string()),
    )
    .unwrap_err();
    assert_eq!(
        prep_err,
        LockfreeSendError::Prepare("disk full".to_string())
    );
    assert!(!prep_err.before_turn());
    assert_eq!(t_prep.spawn_count(), 0);
    assert!(manager.lock().unwrap().status("lf-prep").is_none());

    // 2. Spawn error returns Start phase (`before_turn() == true`).
    let t_spawn_err = ScriptedTransport::new().failing_spawn("binary missing");
    let start_err = send_turn_lockfree(
        &manager,
        spec("lf-spawn-err", SessionMode::Persistent, None),
        Box::new(t_spawn_err),
        "cmd-spawn-err",
        "hello",
        || Ok(()),
    )
    .unwrap_err();
    assert!(matches!(start_err, LockfreeSendError::Start(_)));
    assert!(start_err.before_turn());

    // 3. Write error returns Turn phase (`before_turn() == false`).
    let t_write_err = ScriptedTransport::new().failing_write("write rejected");
    let turn_err = send_turn_lockfree(
        &manager,
        spec("lf-write-err", SessionMode::Persistent, None),
        Box::new(t_write_err),
        "cmd-write-err",
        "hello",
        || Ok(()),
    )
    .unwrap_err();
    assert!(matches!(turn_err, LockfreeSendError::Turn(_)));
    assert!(!turn_err.before_turn());

    // 4. Duplicate command_id returns duplicate receipt without writing twice; conflict rejects.
    let t_ok = MuxTestTransport::new(true).with_resume_handle("lf-handle-1");
    let first = send_turn_lockfree(
        &manager,
        spec("lf-ok", SessionMode::Persistent, None),
        Box::new(t_ok.clone()),
        "cmd-ok-1",
        "ping",
        || Ok(()),
    )
    .unwrap();
    assert!(!first.duplicate);

    let replay = send_turn_lockfree(
        &manager,
        spec("lf-ok", SessionMode::Persistent, None),
        Box::new(MuxTestTransport::new(true)),
        "cmd-ok-1",
        "ping",
        || Ok(()),
    )
    .unwrap();
    assert!(replay.duplicate);
    assert_eq!(t_ok.written_turns(), vec!["ping".to_string()]);

    let conflict = send_turn_lockfree(
        &manager,
        spec("lf-ok", SessionMode::Persistent, None),
        Box::new(MuxTestTransport::new(true)),
        "cmd-ok-1",
        "different prompt",
        || Ok(()),
    )
    .unwrap_err();
    assert_eq!(
        conflict,
        LockfreeSendError::Turn(SessionError::CommandConflict("cmd-ok-1".to_string()))
    );

    // 5. Reaped session resurrection passes resume_handle, then reuses transport.
    t_ok.inner.script(TransportEvent::TurnEnded);
    poll_thread_lockfree(&manager, "lf-ok").unwrap();
    manager.lock().unwrap().reap_session("lf-ok").unwrap();
    assert_eq!(
        manager.lock().unwrap().status("lf-ok").unwrap().state,
        SessionState::Reaped
    );

    send_turn_lockfree(
        &manager,
        spec("lf-ok", SessionMode::Persistent, None),
        Box::new(MuxTestTransport::new(true)),
        "cmd-ok-2",
        "resurrect",
        || Ok(()),
    )
    .unwrap();
    assert_eq!(t_ok.spawn_count(), 2);
    assert_eq!(
        t_ok.inner.spawned_specs()[1].resume_handle.as_deref(),
        Some("lf-handle-1")
    );
}

#[test]
fn interrupt_or_stop_lockfree_handles_multiplexed_vs_heavy_sessions() {
    let manager = Mutex::new(SessionManager::new());

    let mux = MuxTestTransport::new(true);
    send_turn_lockfree(
        &manager,
        spec("lf-mux", SessionMode::Persistent, None),
        Box::new(mux.clone()),
        "cmd-mux",
        "work",
        || Ok(()),
    )
    .unwrap();
    interrupt_or_stop_lockfree(&manager, "lf-mux").unwrap();
    assert_eq!(mux.interrupt_count(), 1);
    assert_eq!(mux.stop_count(), 0);
    assert_eq!(
        manager.lock().unwrap().status("lf-mux").unwrap().state,
        SessionState::Idle
    );

    let heavy = ScriptedTransport::new();
    send_turn_lockfree(
        &manager,
        spec("lf-heavy", SessionMode::Persistent, None),
        Box::new(heavy.clone()),
        "cmd-heavy",
        "work",
        || Ok(()),
    )
    .unwrap();
    interrupt_or_stop_lockfree(&manager, "lf-heavy").unwrap();
    assert_eq!(heavy.stop_count(), 1);
    assert_eq!(
        manager.lock().unwrap().status("lf-heavy").unwrap().state,
        SessionState::Closed
    );
}

#[ignore]
#[test]
fn bench_ab_8_agent_lockfree_poll_during_spawn() {
    use std::hint::black_box;
    use std::sync::{Arc, Barrier, Mutex};
    use std::time::{Duration, Instant};

    fn median_f64(mut vals: Vec<f64>) -> (f64, f64, f64) {
        vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mid = vals.len() / 2;
        let med = if vals.len() % 2 == 0 {
            (vals[mid - 1] + vals[mid]) / 2.0
        } else {
            vals[mid]
        };
        (med, vals[0], vals[vals.len() - 1])
    }

    let spawn_delay = Duration::from_millis(200);
    let run_arm = |lockfree: bool| -> (f64, usize) {
        let manager = Arc::new(Mutex::new(SessionManager::new()));
        let mut reader_transports = Vec::with_capacity(7);
        for idx in 0..7 {
            let tid = format!("reader-{idx}");
            let t = ScriptedTransport::new().with_resume_handle(&format!("rh-{idx}"));
            let mut mgr = manager.lock().unwrap();
            mgr.attach(
                spec(&tid, SessionMode::Persistent, None),
                Box::new(t.clone()),
            )
            .unwrap();
            mgr.start(&tid).unwrap();
            t.script(TransportEvent::Text(format!("delta-{idx}")));
            reader_transports.push(t);
        }

        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let slow_spawn = MuxTestTransport::new(true)
            .with_resume_handle("spawn-handle")
            .with_spawn_delay(spawn_delay, Some(entered_tx));
        if !lockfree {
            manager
                .lock()
                .unwrap()
                .attach(
                    spec("spawner", SessionMode::Persistent, None),
                    Box::new(slow_spawn.clone()),
                )
                .unwrap();
        }

        let mgr_spawner = Arc::clone(&manager);
        let spawner_join = std::thread::spawn(move || {
            if lockfree {
                send_turn_lockfree(
                    &mgr_spawner,
                    spec("spawner", SessionMode::Persistent, None),
                    Box::new(slow_spawn),
                    "cmd-bench-spawn",
                    "hello bench",
                    || Ok(()),
                )
                .is_err()
            } else {
                manager_send_under_global_lock(&mgr_spawner)
            }
        });

        fn manager_send_under_global_lock(mgr: &Arc<Mutex<SessionManager>>) -> bool {
            let mut guard = mgr.lock().unwrap();
            guard
                .send_turn("spawner", "cmd-bench-spawn", "hello bench")
                .is_err()
        }

        entered_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("spawner entered delay");

        let ready = Arc::new(Barrier::new(8));
        let mut joins = Vec::with_capacity(7);
        for idx in 0..7 {
            let mgr_r = Arc::clone(&manager);
            let ready_r = Arc::clone(&ready);
            let tid = format!("reader-{idx}");
            joins.push(std::thread::spawn(move || {
                ready_r.wait();
                let t0 = Instant::now();
                let ok = if lockfree {
                    match poll_thread_lockfree(&mgr_r, &tid) {
                        Ok((evs, _, _)) => !evs.is_empty(),
                        Err(_) => false,
                    }
                } else {
                    match mgr_r.lock().unwrap().poll(&tid) {
                        Ok(evs) => !evs.is_empty(),
                        Err(_) => false,
                    }
                };
                black_box(ok);
                (t0.elapsed().as_secs_f64() * 1000.0, if ok { 0usize } else { 1usize })
            }));
        }
        ready.wait();

        let mut worst_ms = 0.0f64;
        let mut errors = 0usize;
        for j in joins {
            let (ms, err) = j.join().unwrap();
            if ms > worst_ms {
                worst_ms = ms;
            }
            errors += err;
        }
        if spawner_join.join().unwrap() {
            errors += 1;
        }
        black_box(&reader_transports);
        (worst_ms, errors)
    };

    // Untimed warmup pair
    let _ = run_arm(false);
    let _ = run_arm(true);

    let mut a_ms = Vec::new();
    let mut b_ms = Vec::new();
    let mut total_errors = 0usize;
    for trial in 0..6 {
        if trial % 2 == 0 {
            let (ma, ea) = run_arm(false);
            let (mb, eb) = run_arm(true);
            a_ms.push(ma);
            b_ms.push(mb);
            total_errors += ea + eb;
        } else {
            let (mb, eb) = run_arm(true);
            let (ma, ea) = run_arm(false);
            a_ms.push(ma);
            b_ms.push(mb);
            total_errors += ea + eb;
        }
    }

    let (a_med, a_min, a_max) = median_f64(a_ms);
    let (b_med, b_min, b_max) = median_f64(b_ms);
    println!(
        "BENCH_8_AGENT_POLL_STALL: trials=6 A_global_lock_median_ms={a_med:.3} A_range_ms={a_min:.3}..{a_max:.3} B_lockfree_median_ms={b_med:.3} B_range_ms={b_min:.3}..{b_max:.3} speedup={:.1}x errors={total_errors}",
        a_med / b_med.max(0.001)
    );
    assert_eq!(total_errors, 0);
    assert!(b_med < 25.0 && a_med > 150.0);
}

#[test]
fn send_turn_lockfree_with_delivery_reconstructs_context_and_reports_fallback_when_resume_fails() {
    let manager = Mutex::new(SessionManager::new());

    // Simulate a reaped thread with a persisted providerSessionId whose session/load fails
    // (e.g. 15s timeout or refused handle), forcing fallback to a fresh session/new.
    let transport = ScriptedTransport::new()
        .with_resume_handle("new-session-abc")
        .failing_resume_spawn("session/load timed out after 45000 ms");

    let receipt = send_turn_lockfree_with_delivery(
        &manager,
        spec("resume-fb-1", SessionMode::Persistent, None)
            .with_resume_handle(Some("old-session-ac0".to_string())),
        Box::new(transport.clone()),
        "cmd-fb-1",
        TurnPromptDelivery {
            warm_prompt: "como va?",
            resumed_prompt: "INST + como va?",
            cold_prompt: "INST + [RECONSTRUCTED HISTORY] + como va?",
        },
        || Ok(()),
    )
    .expect("fallback spawn should succeed");

    assert_eq!(
        receipt.resume_fallback,
        Some(ResumeFallbackInfo {
            prior_handle: "old-session-ac0".to_string(),
            reason: "session failed to start: session/load timed out after 45000 ms".to_string(),
        })
    );
    assert_eq!(
        transport.written_turns(),
        vec!["INST + [RECONSTRUCTED HISTORY] + como va?".to_string()],
        "when session/load falls back to session/new, the new session must receive reconstructed cold_prompt instead of bare delta"
    );
    let specs = transport.spawned_specs();
    assert_eq!(specs.len(), 1, "only the successful fresh spawn increments spawn_count");
    assert_eq!(specs[0].resume_handle, None);

    let events = manager.lock().unwrap().events_since("resume-fb-1", 0);
    assert!(
        events.iter().any(|ev| {
            ev.kind == "resumeFallback"
                && ev.payload["priorHandle"] == "old-session-ac0"
                && ev.payload["reason"]
                    .as_str()
                    .is_some_and(|r| r.contains("session/load timed out"))
        }),
        "must emit resumeFallback event: {events:?}"
    );
}

#[test]
fn send_turn_lockfree_with_delivery_selects_cold_warm_and_resumed_prompts_accurately() {
    let manager = Mutex::new(SessionManager::new());

    // 1. Fresh cold start (no resume handle) -> must deliver cold_prompt (includes assembled history
    //    after account/provider switch or prior handle loss).
    let t1 = MuxTestTransport::new(true).with_resume_handle("sess-1");
    let r1 = send_turn_lockfree_with_delivery(
        &manager,
        spec("delivery-1", SessionMode::Persistent, None),
        Box::new(t1.clone()),
        "cmd-d1",
        TurnPromptDelivery {
            warm_prompt: "delta-1",
            resumed_prompt: "resumed-1",
            cold_prompt: "cold-1",
        },
        || Ok(()),
    )
    .unwrap();
    assert_eq!(r1.resume_fallback, None);
    assert_eq!(t1.written_turns(), vec!["cold-1".to_string()]);

    // 2. Follow-up on alive warm session -> must deliver pure warm_prompt delta (KV cache pure).
    t1.inner.script(TransportEvent::TurnEnded);
    poll_thread_lockfree(&manager, "delivery-1").unwrap();
    let r2 = send_turn_lockfree_with_delivery(
        &manager,
        spec("delivery-1", SessionMode::Persistent, None)
            .with_resume_handle(Some("sess-1".to_string())),
        Box::new(MuxTestTransport::new(true)),
        "cmd-d2",
        TurnPromptDelivery {
            warm_prompt: "delta-2",
            resumed_prompt: "resumed-2",
            cold_prompt: "cold-2",
        },
        || Ok(()),
    )
    .unwrap();
    assert_eq!(r2.resume_fallback, None);
    assert_eq!(t1.written_turns(), vec!["cold-1".to_string(), "delta-2".to_string()]);

    // 3. Reaped session that cleanly resumes -> must deliver resumed_prompt (never re-pasting full transcript).
    t1.inner.script(TransportEvent::TurnEnded);
    poll_thread_lockfree(&manager, "delivery-1").unwrap();
    manager.lock().unwrap().reap_session("delivery-1").unwrap();
    let r3 = send_turn_lockfree_with_delivery(
        &manager,
        spec("delivery-1", SessionMode::Persistent, None)
            .with_resume_handle(Some("sess-1".to_string())),
        Box::new(MuxTestTransport::new(true)),
        "cmd-d3",
        TurnPromptDelivery {
            warm_prompt: "delta-3",
            resumed_prompt: "resumed-3",
            cold_prompt: "cold-3",
        },
        || Ok(()),
    )
    .unwrap();
    assert_eq!(r3.resume_fallback, None);
    assert_eq!(
        t1.written_turns(),
        vec![
            "cold-1".to_string(),
            "delta-2".to_string(),
            "resumed-3".to_string()
        ]
    );
}

#[test]
fn stop_preserves_resume_handle_across_closed_reattach_while_invalidate_and_evict_clear_it() {
    let mut manager = SessionManager::new();

    // 1. Explicit stop() (e.g. fallback recycle) captures handle and re-attaching from Closed carries it.
    let t1 = ScriptedTransport::new().with_resume_handle("closed-handle-1");
    manager
        .attach(spec("closed-carry", SessionMode::Persistent, None), Box::new(t1))
        .unwrap();
    manager.start("closed-carry").unwrap();
    manager.stop("closed-carry").unwrap();
    assert_eq!(
        manager.status("closed-carry").unwrap().state,
        SessionState::Closed
    );
    assert_eq!(
        manager.status("closed-carry").unwrap().resume_handle.as_deref(),
        Some("closed-handle-1")
    );

    let t2 = ScriptedTransport::new();
    manager
        .attach(spec("closed-carry", SessionMode::Persistent, None), Box::new(t2.clone()))
        .unwrap();
    manager.start("closed-carry").unwrap();
    assert_eq!(
        t2.spawned_specs()[0].resume_handle.as_deref(),
        Some("closed-handle-1"),
        "re-attaching after stop() on same driver/connection must preserve resume_handle"
    );

    // 2. invalidate_session() (/new freshContext) drops the slot so next attach starts cold.
    manager.invalidate_session("closed-carry");
    let t3 = ScriptedTransport::new();
    manager
        .attach(spec("closed-carry", SessionMode::Persistent, None), Box::new(t3.clone()))
        .unwrap();
    manager.start("closed-carry").unwrap();
    assert_eq!(
        t3.spawned_specs()[0].resume_handle, None,
        "invalidate_session must not carry prior handle"
    );

    // 3. evict_provider_sessions() (account switch) prevents stale transport handle from resurrecting
    //    even if a re-attach happens with same driver/connection.
    let t4 = ScriptedTransport::new().with_resume_handle("old-account-handle");
    let mut s_evict = spec("evict-guard", SessionMode::Persistent, None);
    s_evict.driver = "antigravity".to_string();
    manager.attach(s_evict.clone(), Box::new(t4.clone())).unwrap();
    manager.start("evict-guard").unwrap();
    t4.script(TransportEvent::TurnEnded);
    manager.poll("evict-guard").unwrap();

    manager.evict_provider_sessions("antigravity");
    assert_eq!(manager.status("evict-guard").unwrap().resume_handle, None);

    // Force a re-attach (e.g. working directory change) on the evicted slot: must NEVER re-capture old handle!
    let mut s_evict_new_cwd = s_evict;
    s_evict_new_cwd.working_directory = Some("/other".to_string());
    let t5 = ScriptedTransport::new();
    manager.attach(s_evict_new_cwd, Box::new(t5.clone())).unwrap();
    manager.start("evict-guard").unwrap();
    assert_eq!(
        t5.spawned_specs()[0].resume_handle, None,
        "evicted account handle must never resurrect from transport on re-attach"
    );
}

#[test]
fn tiered_reaper_keeps_multiplexed_sessions_warm_longer_than_heavy_sessions() {
    assert_eq!(DEFAULT_MULTIPLEXED_IDLE_TIMEOUT_MS, 20 * 60 * 1000);

    let manager = Mutex::new(SessionManager::new());
    let heavy = ScriptedTransport::new().with_resume_handle("h-heavy");
    let mux = MuxTestTransport::new(true).with_resume_handle("h-mux");

    send_turn_lockfree(
        &manager,
        spec("tier-heavy", SessionMode::Persistent, None),
        Box::new(heavy.clone()),
        "cmd-th",
        "hi",
        || Ok(()),
    )
    .unwrap();
    heavy.script(TransportEvent::TurnEnded);
    poll_thread_lockfree(&manager, "tier-heavy").unwrap();

    send_turn_lockfree(
        &manager,
        spec("tier-mux", SessionMode::Persistent, None),
        Box::new(mux.clone()),
        "cmd-tm",
        "hi",
        || Ok(()),
    )
    .unwrap();
    mux.inner.script(TransportEvent::TurnEnded);
    poll_thread_lockfree(&manager, "tier-mux").unwrap();

    // Age both sessions to 10 minutes idle (> 5m heavy timeout, < 20m multiplexed timeout).
    {
        let mgr = manager.lock().unwrap();
        let ten_mins_ago = now_ms() - 10 * 60 * 1000;
        for tid in ["tier-heavy", "tier-mux"] {
            let arc = mgr.sessions.get(tid).unwrap().clone();
            lock_session(&arc).record.last_active_at_ms = ten_mins_ago;
        }
    }

    let reaped = reap_idle_sessions_tiered_lockfree(
        &manager,
        DEFAULT_IDLE_TIMEOUT_MS,
        DEFAULT_MULTIPLEXED_IDLE_TIMEOUT_MS,
    );
    assert_eq!(reaped, vec!["tier-heavy".to_string()]);
    assert_eq!(
        manager.lock().unwrap().status("tier-heavy").unwrap().state,
        SessionState::Reaped
    );
    assert_eq!(
        manager.lock().unwrap().status("tier-mux").unwrap().state,
        SessionState::Idle,
        "multiplexed session at 10m idle must stay warm under 20m tiered timeout"
    );
}
