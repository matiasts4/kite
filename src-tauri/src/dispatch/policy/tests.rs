use super::*;
use crate::dispatch::port::FakePort;

fn service() -> Service<FakePort> {
    Service::new(FakePort::default())
}

fn send_to(address: &str, id: &str, body: &str, caller: Caller) -> SendInput {
    SendInput {
        id: id.into(),
        address: address.into(),
        body: body.into(),
        caller,
        force: false,
        allow_queue: true,
        only_ready: false,
        wrap: None,
        from: "alias:source".into(),
        mounted: false,
        source: None,
        label: None,
        now_ms: 1_000,
        profile_id: None,
        system: false,
        presentation_emitted: false,
    }
}

#[test]
fn alias_uniqueness_release_and_agent_resolution() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    let err = svc
        .attach(Family::Terminal, "s2", Some("review"), None, false)
        .unwrap_err();
    assert_eq!(err, DispatchError::NameTaken);
    svc.stop("review").unwrap();
    svc.attach(Family::Terminal, "s3", Some("review"), None, false)
        .unwrap();

    let missing = svc.send(send_to("agent:p1", "a1", "hi", Caller::Human));
    assert_eq!(missing.error.as_deref(), Some("no_live_endpoint"));
    assert_eq!(svc.port_mut().pty_writes(), 0);
    svc.attach(Family::Thread, "t1", None, None, false).unwrap();
    svc.bind_agent("p1", "t1").unwrap();
    svc.publish_pane("thread:t1", "idle", 1, 1_000, None, None)
        .unwrap();
    let ok = svc.send(send_to("agent:p1", "a2", "hi", Caller::Human));
    assert_eq!(ok.status, ReceiptStatus::Submitted);
    assert_eq!(svc.port_mut().pty_writes(), 1);
}

#[test]
fn repeated_id_writes_once() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "idle", 1, 1_000, None, None).unwrap();
    let first = svc.send(send_to("review", "same", "once", Caller::Human));
    let second = svc.send(send_to("review", "same", "once", Caller::Human));
    assert_eq!(first.status, second.status);
    assert!(second.replayed);
    assert!(!first.replayed);
    assert_eq!(svc.port_mut().pty_writes(), 1);
}

#[test]
fn blocked_permission_and_timeout_write_nothing() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_reported("review", PresenceState::Blocked, Some(BlockKind::Permission), 2, 1_000)
        .unwrap();
    let mut forced = send_to("review", "b1", "approve", Caller::Human);
    forced.force = true;
    let blocked = svc.send(forced);
    assert_eq!(blocked.error.as_deref(), Some("destination_blocked"));
    assert_eq!(svc.port_mut().pty_writes(), 0);

    let mut agent_force = send_to("review", "b2", "approve", Caller::Agent);
    agent_force.force = true;
    let forbidden = svc.send(agent_force);
    assert_eq!(forbidden.error.as_deref(), Some("force_forbidden"));

    let wait = svc.wait(WaitInput {
        id: "w1".into(),
        address: Some("review".into()),
        until: vec![PresenceState::Idle],
        children: None,
        timeout_ms: 0,
        started_ms: 1_000,
        now_ms: 1_000,
    });
    assert_eq!(wait.error.as_deref(), Some("timeout"));
    assert!(!wait.submitted);
    assert_eq!(svc.port_mut().pty_writes(), 0);
}

#[test]
fn stall_is_submitted_and_does_not_write_again() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "idle", 1, 1_000, None, None).unwrap();
    let sent = svc.send(send_to("review", "st", "body", Caller::Human));
    assert!(sent.submitted);
    let stalled = svc.settle("st", 1_000 + STALL_MS).unwrap();
    assert_eq!(stalled.status, ReceiptStatus::Stalled);
    assert!(stalled.submitted);
    assert_eq!(svc.port_mut().pty_writes(), 1);
    let replay = svc.send(send_to("review", "st", "body", Caller::Human));
    assert_eq!(replay.status, ReceiptStatus::Stalled);
    assert_eq!(svc.port_mut().pty_writes(), 1);
}

#[test]
fn queue_full_keeps_the_tail_and_unknown_is_queued() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "working", 1, 1_000, None, None)
        .unwrap();
    for n in 0..QUEUE_DEPTH {
        let receipt = svc.send(send_to("review", &format!("q{n}"), "x", Caller::Human));
        assert_eq!(receipt.status, ReceiptStatus::Queued);
    }
    let full = svc.send(send_to("review", "overflow", "x", Caller::Human));
    assert_eq!(full.error.as_deref(), Some("queue_full"));
    let queued = svc.endpoints.get("session:s1").unwrap().queue.len();
    assert_eq!(queued, QUEUE_DEPTH);
    assert!(svc
        .endpoints
        .get("session:s1")
        .unwrap()
        .queue
        .iter()
        .all(|item| item.id != "overflow"));
    assert_eq!(svc.port_mut().pty_writes(), 0);

    svc.publish_pane("review", "done", 2, 2_000, None, None).unwrap();
    assert_eq!(svc.port_mut().pty_writes(), 1);
}

#[test]
fn mounted_submit_does_not_count_as_a_pty_write() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "idle", 1, 1_000, None, None).unwrap();
    let mut input = send_to("review", "m1", "fly", Caller::Human);
    input.mounted = true;
    let receipt = svc.send(input);
    assert!(receipt.submitted);
    assert_eq!(svc.port_mut().pty_writes(), 0);
    assert_eq!(svc.port_mut().writes.len(), 1);
}

#[test]
fn child_notice_outlive_and_dead_parent() {
    let mut svc = service();
    svc.attach(Family::Terminal, "parent", Some("lead"), None, false)
        .unwrap();
    svc.publish_pane("lead", "idle", 1, 1_000, None, None).unwrap();
    svc.attach(Family::Terminal, "child", Some("helper"), Some("lead"), false)
        .unwrap();
    svc.attach(Family::Terminal, "kept", Some("keeper"), Some("lead"), true)
        .unwrap();
    svc.publish_pane("helper", "working", 1, 1_000, None, None)
        .unwrap();
    svc.publish_pane("helper", "exited", 2, 2_000, Some("last line"), Some("exit 1"))
        .unwrap();
    let notices = svc
        .port_mut()
        .writes
        .iter()
        .filter(|w| w.text.contains("state: gone"))
        .count();
    assert_eq!(notices, 1);
    assert!(svc.port_mut().writes[0].text.contains("This is another agent, not the person."));
    assert!(!svc.port_mut().writes[0].text.contains("callee transcript"));

    svc.publish_pane("helper", "exited", 3, 3_000, None, None).unwrap();
    let notices = svc
        .port_mut()
        .writes
        .iter()
        .filter(|w| w.text.contains("state: gone"))
        .count();
    assert_eq!(notices, 1);

    let missing = svc.report(
        "r-dead",
        Some("keeper"),
        Some("alias:ghost"),
        "done",
        Caller::Agent,
        4_000,
    );
    assert_eq!(missing.error.as_deref(), Some("parent_missing"));
    assert_eq!(svc.port_mut().pty_writes(), notices);

    svc.stop("lead").unwrap();
    let stopped: Vec<&str> = svc.port_mut().stops.iter().map(|(_, id)| id.as_str()).collect();
    assert!(stopped.contains(&"child"));
    assert!(!stopped.contains(&"kept"));
}

#[test]
fn role_starts_one_command_and_one_first_send_after_idle() {
    let mut svc = service();
    let dir = std::env::temp_dir().join(format!("kite-dispatch-run-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let missing = svc.run_role(
        "missing",
        &dir,
        "reviewer",
        None,
        None,
        Caller::Human,
        1_000,
        None,
        false,
        false,
        None,
    );
    assert_eq!(missing.error.as_deref(), Some("role_not_found"));
    assert!(svc.port_mut().starts.is_empty());

    crate::dispatch::role::ensure_sample_role(&dir).unwrap();
    std::fs::write(
        crate::dispatch::role::roles_dir(&dir).join("reviewer.md"),
        "command: codex\ndescription: Terminal reviewer.\n\nReview the task. Report defects, risks, and a recommendation.\n",
    )
    .unwrap();
    let started = svc.run_role(
        "run-1",
        &dir,
        "reviewer",
        Some("Task body".into()),
        None,
        Caller::Human,
        1_000,
        None,
        false,
        false,
        None,
    );
    assert_eq!(started.status, ReceiptStatus::Submitted);
    assert_eq!(svc.port_mut().starts.len(), 1);
    assert_eq!(svc.port_mut().starts[0].engine, "codex");
    let prompt = svc.port_mut().starts[0].prompt.clone().unwrap_or_default();
    assert!(prompt.contains("Task body"));
    assert!(!prompt.contains("This text is the complete manual."));
    assert!(!prompt.contains("kite dispatch kill"));
    assert!(!prompt.contains("KITE_SKILL_FILE"));
    assert!(!prompt.contains("kite dispatch run <role>"));
    assert!(!svc.port_mut().starts[0].manual_as_system);
    assert_eq!(svc.port_mut().pty_writes(), 0);
    svc.publish_pane("reviewer", "idle", 1, 2_000, None, None)
        .unwrap();
    assert_eq!(svc.port_mut().pty_writes(), 0);
    assert!(svc.port_mut().writes.is_empty());
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn engine_run_queues_one_task_and_lists_the_engine() {
    let mut svc = service();
    let started = svc.run(RunInput {
        id: "run-task".into(),
        via: Family::Terminal,
        engine: Some("codex".into()),
        provider: None,
        model: None,
        effort: None,
        workspace: None,
        command: None,
        name: Some("helper".into()),
        parent: None,
        outlive: false,
        role: None,
        subagent_role: None,
        title: None,
        role_missing: false,
        task: Some("Look at the tests".into()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 1_000,
        hidden: false,
        argv: Vec::new(),
    });
    assert_eq!(started.status, ReceiptStatus::Submitted);
    let prompt = svc.port_mut().starts[0].prompt.clone().unwrap_or_default();
    assert!(prompt.contains("Look at the tests"));
    assert!(!prompt.contains("This text is the complete manual."));
    assert!(!prompt.contains("kite dispatch kill"));
    assert!(!prompt.contains("KITE_SKILL_FILE"));
    assert!(!prompt.contains("kite dispatch run <role>"));
    assert!(!svc.port_mut().starts[0].manual_as_system);
    assert_eq!(svc.port_mut().pty_writes(), 0);
    svc.publish_pane("helper", "idle", 1, 2_000, None, None).unwrap();
    assert_eq!(svc.port_mut().pty_writes(), 0);
    assert!(svc.port_mut().writes.is_empty());
    let row = svc.ls().into_iter().next().unwrap_or_default();
    assert!(row.contains("alias:helper"));
    assert!(row.contains("codex"));
    assert!(row.contains("idle"));

    let grok = svc.run(RunInput {
        id: "run-grok".into(),
        via: Family::Terminal,
        engine: Some("grok".into()),
        provider: None,
        model: None,
        effort: None,
        workspace: None,
        command: None,
        name: Some("grok".into()),
        parent: None,
        outlive: false,
        role: None,
        subagent_role: None,
        title: None,
        role_missing: false,
        task: Some("Look at the login bug".into()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 3_000,
        hidden: true,
        argv: Vec::new(),
    });
    assert_eq!(grok.status, ReceiptStatus::Submitted);
    assert_eq!(grok.pane, Some(crate::dispatch::types::PaneVisibility::Hidden));
    let start = &svc.port_mut().starts[1];
    assert_eq!(start.engine, "grok");
    assert!(start.manual_as_system);
    assert_eq!(start.prompt.as_deref(), Some("Look at the login bug"));
    assert!(!start.prompt.as_deref().unwrap_or("").contains("KITE_SKILL_FILE"));
    svc.publish_pane("grok", "idle", 2, 4_000, None, None).unwrap();
    assert_eq!(svc.port_mut().pty_writes(), 0);
    assert!(svc.port_mut().writes.is_empty());
}

#[test]
fn read_prefers_live_text_over_a_published_tail() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "idle", 1, 1_000, Some("old tail"), None)
        .unwrap();
    svc.port_mut()
        .buffers
        .push(((Family::Terminal, "s1".into()), "live line".into()));
    let receipt = svc.read("rd-live", "review", 80);
    assert_eq!(receipt.text.as_deref(), Some("live line"));
    assert_eq!(svc.port_mut().pty_writes(), 0);
}

#[test]
fn read_does_not_clear_done() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "done", 1, 1_000, None, None).unwrap();
    svc.port_mut()
        .buffers
        .push(((Family::Terminal, "s1".into()), "one\ntwo\nthree".into()));
    let receipt = svc.read("rd", "review", 2);
    assert_eq!(receipt.text.as_deref(), Some("two\nthree"));
    assert_eq!(svc.effective("session:s1").state, PresenceState::Done);
    assert_eq!(svc.port_mut().pty_writes(), 0);
}

#[test]
fn osc_clear_restores_observed_and_stale_report_is_ignored() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "idle", 1, 1_000, None, None).unwrap();
    assert!(svc
        .publish_osc("review", "state=working:seq=5", 1_100)
        .unwrap());
    assert_eq!(svc.effective("session:s1").state, PresenceState::Working);
    assert!(!svc.publish_osc("review", "state=done:seq=4", 1_200).unwrap());
    assert_eq!(svc.effective("session:s1").state, PresenceState::Working);
    assert!(svc.publish_osc("review", "state=clear:seq=6", 1_300).unwrap());
    assert_eq!(svc.effective("session:s1").state, PresenceState::Idle);
    assert!(!svc.publish_osc("review", "state=working:broken", 1_400).unwrap());
    assert_eq!(svc.effective("session:s1").state, PresenceState::Idle);
}

#[test]
fn offline_and_messaging_do_not_write() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_pane("review", "idle", 1, 1_000, None, None).unwrap();
    svc.set_online(false);
    let off = svc.send(send_to("review", "off", "x", Caller::Agent));
    assert_eq!(off.error.as_deref(), Some("runtime_offline"));
    svc.set_online(true);
    svc.set_messaging(false, false);
    let denied = svc.send(send_to("review", "msg", "x", Caller::Agent));
    assert_eq!(denied.error.as_deref(), Some("messaging_disabled"));
    let human = svc.send(send_to("review", "human", "x", Caller::Human));
    assert_eq!(human.status, ReceiptStatus::Submitted);
    svc.set_messaging(true, true);
    let readonly = svc.send(send_to("review", "ro", "x", Caller::Script));
    assert_eq!(readonly.error.as_deref(), Some("messaging_disabled"));
    assert_eq!(svc.port_mut().pty_writes(), 1);
}

#[test]
fn parent_hears_blocked_then_gone_once_each() {
    let mut svc = service();
    svc.attach(Family::Terminal, "parent", Some("lead"), None, false)
        .unwrap();
    svc.publish_pane("lead", "idle", 1, 1_000, None, None).unwrap();
    svc.attach(Family::Terminal, "child", Some("helper"), Some("lead"), false)
        .unwrap();
    svc.publish_pane("helper", "waitingForYou", 1, 1_100, None, None)
        .unwrap();
    let blocked = svc
        .port_mut()
        .writes
        .iter()
        .filter(|w| w.text.contains("state: blocked"))
        .count();
    assert_eq!(blocked, 1);
    svc.publish_pane("lead", "idle", 2, 1_150, None, None).unwrap();

    svc.publish_pane("helper", "working", 2, 1_200, None, None)
        .unwrap();
    svc.publish_pane("helper", "waitingForYou", 3, 1_300, None, None)
        .unwrap();
    svc.publish_pane("lead", "idle", 3, 1_350, None, None).unwrap();
    svc.publish_pane("helper", "exited", 4, 1_400, Some("last line"), Some("exit 1"))
        .unwrap();
    svc.publish_pane("helper", "exited", 5, 1_500, None, None)
        .unwrap();
    let blocked = svc
        .port_mut()
        .writes
        .iter()
        .filter(|w| w.text.contains("state: blocked"))
        .count();
    let gone = svc
        .port_mut()
        .writes
        .iter()
        .filter(|w| w.text.contains("state: gone"))
        .count();
    assert_eq!(blocked, 2);
    assert_eq!(gone, 1);
}

#[test]
fn a_report_since_working_suppresses_the_parent_notice() {
    let mut svc = service();
    svc.attach(Family::Terminal, "parent", Some("lead"), None, false)
        .unwrap();
    svc.publish_pane("lead", "idle", 1, 1_000, None, None).unwrap();
    svc.attach(Family::Terminal, "child", Some("helper"), Some("lead"), false)
        .unwrap();
    svc.publish_pane("helper", "working", 1, 1_100, None, None)
        .unwrap();
    let reported = svc.report(
        "rep",
        Some("helper"),
        None,
        "Findings are in.",
        Caller::Agent,
        1_200,
    );
    assert_eq!(reported.status, ReceiptStatus::Submitted);
    svc.publish_pane("helper", "waitingForYou", 2, 1_300, None, None)
        .unwrap();
    svc.publish_pane("helper", "exited", 3, 1_400, None, None)
        .unwrap();
    assert!(svc
        .port_mut()
        .writes
        .iter()
        .all(|w| !w.text.contains("state: blocked") && !w.text.contains("state: gone")));
}

#[test]
fn a_report_blocks_send_until_the_session_is_killed() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    assert!(svc
        .publish_osc("review", "state=blocked:seq=2", 1_000)
        .unwrap());
    svc.publish_pane("review", "idle", 1_700_000_000_000, 1_100, None, None)
        .unwrap();
    let blocked = svc.send(send_to("review", "blocked-send", "hi", Caller::Agent));
    assert_eq!(blocked.error.as_deref(), Some("destination_blocked"));
    assert_eq!(svc.port_mut().pty_writes(), 0);

    let killed = svc.kill("kill-review", "review");
    assert_eq!(killed.status, ReceiptStatus::Settled);
    assert_eq!(killed.presence_at_submit.as_deref(), Some("gone"));
    assert!(svc.ls().is_empty());
    assert!(svc.port_mut().stops.iter().any(|(_, id)| id == "s1"));
}

#[test]
fn kill_stops_a_session_the_service_has_not_attached() {
    let mut svc = service();
    let killed = svc.kill("kill-raw", "session:missing-pane");
    assert_eq!(killed.status, ReceiptStatus::Settled);
    assert!(svc
        .port_mut()
        .stops
        .iter()
        .any(|(family, id)| *family == Family::Terminal && id == "missing-pane"));
}

#[test]
fn interrupt_writes_ctrl_c_while_blocked_and_keys_do_not_add_enter() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    svc.publish_osc("review", "state=working:seq=3", 1_000)
        .unwrap();
    let interrupted = svc.interrupt("int-1", "review");
    assert_eq!(interrupted.status, ReceiptStatus::Submitted);
    assert_eq!(svc.port_mut().writes.len(), 1);
    assert_eq!(svc.port_mut().writes[0].text, "\u{3}");
    assert!(svc.port_mut().writes[0].pty);
    assert!(!svc.port_mut().writes[0].presentation);

    let typed = svc.keys("keys-1", "review", &["up".into(), "enter".into()]);
    assert_eq!(typed.status, ReceiptStatus::Submitted);
    assert_eq!(svc.port_mut().writes[1].text, "\u{1b}[A\r");

    let rejected = svc.keys("keys-bad", "review", &["not-a-key".into()]);
    assert_eq!(rejected.error.as_deref(), Some("bad_args"));
    assert_eq!(svc.port_mut().writes.len(), 2);
}

#[test]
fn attach_reveals_the_session_and_raw_argv_is_not_a_prompt() {
    let mut svc = service();
    svc.attach(Family::Terminal, "s1", Some("review"), None, false)
        .unwrap();
    if let Some(ep) = svc.endpoints.get_mut("session:s1") {
        ep.engine = Some("codex".into());
    }
    let shown = svc.show("show-1", "review");
    assert_eq!(shown.status, ReceiptStatus::Settled);
    assert_eq!(
        svc.port_mut().reveals,
        vec![("s1".into(), "codex".into(), Some("review".into()))]
    );

    let started = svc.run(RunInput {
        id: "raw-1".into(),
        via: Family::Terminal,
        engine: Some("cargo".into()),
        provider: None,
        model: None,
        effort: None,
        workspace: None,
        command: Some("cargo".into()),
        name: None,
        parent: None,
        outlive: false,
        role: None,
        subagent_role: None,
        title: None,
        role_missing: false,
        task: Some("do not type this".into()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 10,
        hidden: true,
        argv: vec!["cargo".into(), "test".into()],
    });
    assert_eq!(started.status, ReceiptStatus::Submitted);
    let start = &svc.port_mut().starts[0];
    assert_eq!(start.argv, vec!["cargo".to_string(), "test".to_string()]);
    assert!(start.prompt.is_none());
}

#[test]
fn default_engine_runs_receive_canonical_codenames_and_clean_notice_tails() {
    let mut svc = service();
    // Parent claims Orion (even with Title Case)
    svc.attach(Family::Terminal, "parent", Some("Orion"), None, false)
        .unwrap();
    svc.publish_pane("Orion", "idle", 1, 1_000, None, None)
        .unwrap();

    let first = svc.run(RunInput {
        id: "del-1".into(),
        via: Family::Terminal,
        engine: Some("antigravity".into()),
        provider: None,
        model: None,
        effort: None,
        workspace: None,
        command: None,
        name: Some("antigravity".into()),
        parent: Some("alias:Orion".into()),
        outlive: false,
        role: None,
        subagent_role: None,
        title: None,
        role_missing: false,
        task: Some("Audit repo".into()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 1_100,
        hidden: false,
        argv: Vec::new(),
    });
    assert_eq!(first.status, ReceiptStatus::Submitted);
    assert_eq!(svc.port_mut().starts[0].name.as_deref(), Some("nova"));

    let second = svc.run(RunInput {
        id: "del-2".into(),
        via: Family::Terminal,
        engine: Some("antigravity".into()),
        provider: None,
        model: None,
        effort: None,
        workspace: None,
        command: None,
        name: Some("antigravity".into()),
        parent: Some("Orion".into()),
        outlive: false,
        role: None,
        subagent_role: None,
        title: None,
        role_missing: false,
        task: Some("Audit tests".into()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 1_200,
        hidden: false,
        argv: Vec::new(),
    });
    assert_eq!(second.status, ReceiptStatus::Submitted);
    assert_eq!(svc.port_mut().starts[1].name.as_deref(), Some("atlas"));

    let ls = svc.ls();
    assert!(ls.iter().any(|row| row.contains("alias:orion")));
    assert!(ls.iter().any(|row| row.contains("alias:nova antigravity")));
    assert!(ls.iter().any(|row| row.contains("alias:atlas antigravity")));

    let pasted = format_terminal_paste("line 1\r\nline 2\n");
    assert_eq!(pasted, "\u{1b}[200~line 1\nline 2\u{1b}[201~");
    let tail = clean_notice_tail("⢿  Running...\n⣻  Running...\nSummary complete\n\n", 20);
    assert_eq!(tail, "Summary complete");
}

#[test]
fn thread_run_spawns_child_thread_attaches_and_returns_subagent_id() {
    let mut svc = service();
    svc.attach(Family::Thread, "parent-1", None, None, false)
        .unwrap();
    let receipt = svc.run(RunInput {
        id: "run-child-1".into(),
        via: Family::Thread,
        engine: None,
        provider: Some("grok".into()),
        model: Some("grok-3-mini".into()),
        effort: Some("low".into()),
        workspace: Some("branch".into()),
        command: None,
        name: None,
        parent: Some("thread:parent-1".into()),
        outlive: false,
        role: None,
        subagent_role: Some("Fast Executor".into()),
        title: None,
        role_missing: false,
        task: Some("Fix parser".into()),
        caller: Caller::Agent,
        cwd: Some("/repo".into()),
        now_ms: 2_000,
        hidden: true,
        argv: Vec::new(),
    });
    assert_eq!(receipt.status, ReceiptStatus::Submitted);
    assert_eq!(receipt.address, "thread:th-1");
    let text = receipt.text.as_deref().unwrap_or("");
    assert!(text.contains("started thread:th-1"), "text={text}");
    assert!(text.contains("[subagent_id: thread:th-1]"), "text={text}");
    assert_eq!(svc.port_mut().thread_starts.len(), 1);
    let started_req = &svc.port_mut().thread_starts[0];
    assert_eq!(started_req.provider.as_deref(), Some("grok"));
    assert_eq!(started_req.model.as_deref(), Some("grok-3-mini"));
    assert_eq!(started_req.effort.as_deref(), Some("low"));
    assert_eq!(started_req.workspace_mode.as_deref(), Some("branch"));
    assert_eq!(started_req.role.as_deref(), Some("Fast Executor"));
    let row = svc
        .ls()
        .into_iter()
        .find(|line| line.starts_with("thread:th-1"))
        .unwrap_or_default();
    assert!(row.contains("working"), "row={row}");
}

#[test]
fn suppress_parent_notice_on_wait_purges_queued_and_future_child_notices() {
    let mut svc = service();
    svc.attach(Family::Thread, "p-wait", None, None, false).unwrap();
    svc.publish_pane("thread:p-wait", "working", 1, 1_000, None, None)
        .unwrap();
    svc.attach(
        Family::Thread,
        "c-wait",
        None,
        Some("thread:p-wait"),
        false,
    )
    .unwrap();
    svc.attach(
        Family::Thread,
        "c-normal",
        None,
        Some("thread:p-wait"),
        false,
    )
    .unwrap();
    svc.publish_pane("thread:c-wait", "working", 1, 1_100, None, None)
        .unwrap();
    svc.publish_pane("thread:c-normal", "working", 1, 1_150, None, None)
        .unwrap();
    // Both children settle with Done while parent is working -> both queue notices on thread:p-wait.
    svc.publish_pane(
        "thread:c-wait",
        "done",
        2,
        1_200,
        Some("waited first turn"),
        None,
    )
    .unwrap();
    svc.publish_pane(
        "thread:c-normal",
        "done",
        2,
        1_220,
        Some("normal child done"),
        None,
    )
    .unwrap();

    // Resolving a single-target blocking wait suppresses notices for c-wait and drops its queued notice,
    // while leaving c-normal's queued notice intact.
    let wait = svc.wait(WaitInput {
        id: "w-sup-1".into(),
        address: Some("thread:c-wait".into()),
        until: vec![PresenceState::Done],
        children: None,
        timeout_ms: 0,
        started_ms: 1_200,
        now_ms: 1_250,
    });
    assert_eq!(wait.status, ReceiptStatus::Settled);
    assert!(!wait.submitted);

    // Parent goes idle -> c-normal's queued notice flushes; c-wait's waited notice stays suppressed.
    svc.publish_pane("thread:p-wait", "idle", 2, 1_300, None, None)
        .unwrap();
    assert!(
        svc.port_mut()
            .writes
            .iter()
            .any(|w| w.text.contains("from=\"thread:c-normal\"") && w.text.contains("normal child done")),
        "expected non-waited child c-normal notice to deliver, got: {:?}",
        svc.port_mut().writes
    );
    assert!(
        svc.port_mut()
            .writes
            .iter()
            .all(|w| !w.text.contains("waited first turn")),
        "expected waited turn notice to be purged/suppressed, got: {:?}",
        svc.port_mut().writes
    );

    // Parent handles c-normal and becomes idle again (clearing in_flight),
    // then c-wait re-enters working on a follow-up async turn and settles with Done.
    svc.publish_pane("thread:p-wait", "working", 3, 1_320, None, None)
        .unwrap();
    svc.publish_pane("thread:p-wait", "idle", 4, 1_350, None, None)
        .unwrap();
    svc.publish_pane("thread:c-wait", "working", 3, 1_400, None, None)
        .unwrap();
    svc.publish_pane(
        "thread:c-wait",
        "done",
        4,
        1_500,
        Some("async follow-up turn"),
        None,
    )
    .unwrap();

    assert!(
        svc.port_mut()
            .writes
            .iter()
            .any(|w| w.text.contains("from=\"thread:c-wait\"") && w.text.contains("async follow-up turn")),
        "expected follow-up async turn on c-wait to notify parent once working resets suppression, got: {:?}",
        svc.port_mut().writes
    );
}

#[test]
fn children_wait_all_suppresses_all_live_child_notices_and_resets_on_new_turn() {
    let mut svc = service();
    svc.attach(Family::Thread, "p-children", None, None, false)
        .unwrap();
    svc.publish_pane("thread:p-children", "working", 1, 1_000, None, None)
        .unwrap();
    for id in ["c-all-1", "c-all-2"] {
        svc.attach(
            Family::Thread,
            id,
            None,
            Some("thread:p-children"),
            false,
        )
        .unwrap();
        svc.publish_pane(&format!("thread:{id}"), "working", 1, 1_100, None, None)
            .unwrap();
    }
    svc.publish_pane(
        "thread:c-all-1",
        "done",
        2,
        1_200,
        Some("child one via children wait"),
        None,
    )
    .unwrap();
    svc.publish_pane(
        "thread:c-all-2",
        "done",
        2,
        1_210,
        Some("child two via children wait"),
        None,
    )
    .unwrap();

    let wait = svc.wait(WaitInput {
        id: "w-children-1".into(),
        address: Some("thread:p-children".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::All),
        timeout_ms: 0,
        started_ms: 1_200,
        now_ms: 1_250,
    });
    assert_eq!(wait.status, ReceiptStatus::Settled);

    svc.publish_pane("thread:p-children", "idle", 2, 1_300, None, None)
        .unwrap();
    assert!(
        svc.port_mut().writes.iter().all(|w| {
            !w.text.contains("from=\"thread:c-all-1\"")
                && !w.text.contains("from=\"thread:c-all-2\"")
        }),
        "expected wait --children all to purge and suppress child notices, got: {:?}",
        svc.port_mut().writes
    );

    // Starting a new working turn on a child clears suppression for that new turn.
    svc.publish_pane("thread:c-all-1", "working", 3, 1_400, None, None)
        .unwrap();
    svc.publish_pane(
        "thread:c-all-1",
        "done",
        4,
        1_500,
        Some("second turn result"),
        None,
    )
    .unwrap();
    assert!(
        svc.port_mut()
            .writes
            .iter()
            .any(|w| w.text.contains("from=\"thread:c-all-1\"")
                && w.text.contains("second turn result")),
        "expected new child turn after suppression to still notify parent, got: {:?}",
        svc.port_mut().writes
    );
}

#[test]
fn children_wait_any_suppresses_only_settled_children() {
    let mut svc = service();
    svc.attach(Family::Thread, "p-any", None, None, false)
        .unwrap();
    svc.publish_pane("thread:p-any", "working", 1, 1_000, None, None)
        .unwrap();
    for id in ["c-any-done", "c-any-work"] {
        svc.attach(Family::Thread, id, None, Some("thread:p-any"), false)
            .unwrap();
        svc.publish_pane(&format!("thread:{id}"), "working", 1, 1_100, None, None)
            .unwrap();
    }
    svc.publish_pane(
        "thread:c-any-done",
        "done",
        2,
        1_200,
        Some("settled child report"),
        None,
    )
    .unwrap();

    let wait = svc.wait(WaitInput {
        id: "w-any-1".into(),
        address: Some("thread:p-any".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 0,
        started_ms: 1_200,
        now_ms: 1_250,
    });
    assert_eq!(wait.status, ReceiptStatus::Settled);

    svc.publish_pane("thread:p-any", "idle", 2, 1_300, None, None)
        .unwrap();
    assert!(
        svc.port_mut()
            .writes
            .iter()
            .all(|w| !w.text.contains("from=\"thread:c-any-done\"")),
        "settled child notice should be suppressed by wait --children any: {:?}",
        svc.port_mut().writes
    );

    svc.publish_pane(
        "thread:c-any-work",
        "done",
        2,
        1_400,
        Some("late working child"),
        None,
    )
    .unwrap();
    assert!(
        svc.port_mut().writes.iter().any(|w| {
            w.text.contains("from=\"thread:c-any-work\"")
                && w.text.contains("late working child")
        }),
        "still-working child must still notify parent after wait --children any: {:?}",
        svc.port_mut().writes
    );
}

#[test]
fn restore_parent_notices_for_active_children_rearms_running_child_and_queues_until_parent_settles() {
    let mut svc = service();
    svc.attach(Family::Thread, "parent-steer-1", None, None, false)
        .unwrap();
    svc.publish_reported(
        "thread:parent-steer-1",
        PresenceState::Working,
        None,
        1,
        1_000,
    )
    .unwrap();

    // Active child spawned under a blocking `--wait` (so parent notice was suppressed).
    svc.attach(
        Family::Thread,
        "child-steer-active",
        None,
        Some("thread:parent-steer-1"),
        false,
    )
    .unwrap();
    svc.publish_reported(
        "thread:child-steer-active",
        PresenceState::Working,
        None,
        1,
        1_010,
    )
    .unwrap();
    svc.suppress_parent_notice_for("thread:child-steer-active");

    // Already-settled child whose notice was suppressed after an earlier completed wait.
    svc.attach(
        Family::Thread,
        "child-steer-settled",
        None,
        Some("thread:parent-steer-1"),
        false,
    )
    .unwrap();
    svc.publish_reported(
        "thread:child-steer-settled",
        PresenceState::Done,
        None,
        1,
        1_020,
    )
    .unwrap();
    svc.suppress_parent_notice_for("thread:child-steer-settled");

    // Parent gets steered: restore notices for active children only.
    svc.restore_parent_notices_for_active_children("thread:parent-steer-1");

    // Parent settles briefly and immediately starts the steered turn (`Working`).
    svc.publish_reported(
        "thread:parent-steer-1",
        PresenceState::Done,
        None,
        2,
        1_030,
    )
    .unwrap();
    svc.publish_reported(
        "thread:parent-steer-1",
        PresenceState::Working,
        None,
        3,
        1_040,
    )
    .unwrap();

    // Active child completes while parent is still Working on the steered turn -> notice must QUEUE, not fire yet.
    svc.port_mut().buffers.push((
        (Family::Thread, "child-steer-active".into()),
        "Subagent final answer".into(),
    ));
    svc.publish_reported(
        "thread:child-steer-active",
        PresenceState::Done,
        None,
        2,
        1_050,
    )
    .unwrap();
    assert_eq!(
        svc.port_mut().writes.len(),
        0,
        "completion notice must queue while parent is Working on steered turn"
    );

    // Parent finishes its steered turn (`Done`) -> queued completion notice flushes cleanly to parent!
    svc.publish_reported(
        "thread:parent-steer-1",
        PresenceState::Done,
        None,
        4,
        1_060,
    )
    .unwrap();
    assert_eq!(
        svc.port_mut().writes.len(),
        1,
        "queued child completion notice must deliver once parent settles"
    );
    assert_eq!(svc.port_mut().writes[0].id, "parent-steer-1");
    assert!(svc.port_mut().writes[0].text.contains("Subagent final answer"));
    assert!(
        !svc.port_mut().writes[0].text.contains("child-steer-settled"),
        "already-settled child must stay suppressed"
    );
}

#[test]
fn thread_mode_run_and_send_allow_prompts_up_to_thread_body_limit_while_terminal_keeps_body_limit() {
    use crate::dispatch::types::{BODY_LIMIT, THREAD_BODY_LIMIT};

    let mut svc = service();
    svc.attach(Family::Thread, "parent-big-body", None, None, false)
        .unwrap();
    svc.attach(Family::Terminal, "term-limit-1", None, None, false)
        .unwrap();
    svc.publish_pane("session:term-limit-1", "idle", 1, 100, None, None)
        .unwrap();

    // 1. A 12,000-char prompt (above terminal BODY_LIMIT=8000, below THREAD_BODY_LIMIT=64000) succeeds in Thread Mode run.
    let medium_prompt = "a".repeat(BODY_LIMIT + 4_000);
    let run_ok = svc.run(RunInput {
        id: "r-thread-medium".into(),
        via: Family::Thread,
        engine: Some("antigravity".into()),
        provider: Some("antigravity".into()),
        model: None,
        effort: None,
        subagent_role: Some("Rust Catalog & Mod Store Worker".into()),
        title: None,
        role_missing: false,
        workspace: Some("inherit".into()),
        command: None,
        role: None,
        name: None,
        parent: Some("thread:parent-big-body".into()),
        outlive: false,
        task: Some(medium_prompt.clone()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 1_000,
        hidden: true,
        argv: Vec::new(),
    });
    assert_eq!(run_ok.status, ReceiptStatus::Submitted, "12k thread prompt must succeed: {run_ok:?}");
    let child_addr = run_ok.address.clone();
    svc.publish_pane(&child_addr, "idle", 2, 1_010, None, None)
        .unwrap();

    // 2. Sending a 12,000-char follow-up message to a Thread endpoint succeeds.
    let send_thread_ok = svc.send(SendInput {
        id: "s-thread-medium".into(),
        address: child_addr.clone(),
        body: medium_prompt.clone(),
        caller: Caller::Agent,
        force: false,
        allow_queue: true,
        only_ready: false,
        wrap: Some(false),
        from: "thread:parent-big-body".into(),
        mounted: false,
        source: None,
        label: None,
        now_ms: 1_020,
        profile_id: None,
        system: false,
        presentation_emitted: false,
    });
    assert_eq!(
        send_thread_ok.status,
        ReceiptStatus::Submitted,
        "12k thread send must succeed: {send_thread_ok:?}"
    );

    // 3. Exceeding THREAD_BODY_LIMIT in Thread Mode run & send still rejects cleanly with body_too_large.
    let huge_prompt = "b".repeat(THREAD_BODY_LIMIT + 1);
    let run_too_big = svc.run(RunInput {
        id: "r-thread-huge".into(),
        via: Family::Thread,
        engine: Some("antigravity".into()),
        provider: Some("antigravity".into()),
        model: None,
        effort: None,
        subagent_role: Some("Worker".into()),
        title: None,
        role_missing: false,
        workspace: Some("inherit".into()),
        command: None,
        role: None,
        name: None,
        parent: Some("thread:parent-big-body".into()),
        outlive: false,
        task: Some(huge_prompt.clone()),
        caller: Caller::Agent,
        cwd: None,
        now_ms: 1_030,
        hidden: true,
        argv: Vec::new(),
    });
    assert_eq!(run_too_big.status, ReceiptStatus::Rejected);
    assert_eq!(run_too_big.error.as_deref(), Some("body_too_large"));

    let send_thread_too_big = svc.send(SendInput {
        id: "s-thread-huge".into(),
        address: child_addr,
        body: huge_prompt,
        caller: Caller::Agent,
        force: false,
        allow_queue: true,
        only_ready: false,
        wrap: Some(false),
        from: "thread:parent-big-body".into(),
        mounted: false,
        source: None,
        label: None,
        now_ms: 1_040,
        profile_id: None,
        system: false,
        presentation_emitted: false,
    });
    assert_eq!(send_thread_too_big.status, ReceiptStatus::Rejected);
    assert_eq!(send_thread_too_big.error.as_deref(), Some("body_too_large"));

    // 4. Terminal endpoints still enforce BODY_LIMIT (8000 chars) on send & run.
    let send_term_too_big = svc.send(SendInput {
        id: "s-term-medium".into(),
        address: "session:term-limit-1".into(),
        body: medium_prompt,
        caller: Caller::Human,
        force: false,
        allow_queue: true,
        only_ready: false,
        wrap: Some(false),
        from: "human".into(),
        mounted: false,
        source: None,
        label: None,
        now_ms: 1_050,
        profile_id: None,
        system: false,
        presentation_emitted: false,
    });
    assert_eq!(send_term_too_big.status, ReceiptStatus::Rejected);
    assert_eq!(send_term_too_big.error.as_deref(), Some("body_too_large"));
}

#[test]
fn children_wait_any_clears_stale_signals_across_multi_wave_children() {
    let mut svc = service();
    svc.attach(Family::Thread, "p-wave", None, None, false)
        .unwrap();
    svc.publish_pane("thread:p-wave", "working", 1, 1_000, None, None)
        .unwrap();

    // Wave 1: child 1 runs and settles Done (sets parent.any_signal = true).
    svc.attach(Family::Thread, "c-wave-1", None, Some("thread:p-wave"), false)
        .unwrap();
    svc.publish_pane("thread:c-wave-1", "working", 1, 1_100, None, None)
        .unwrap();
    svc.publish_pane("thread:c-wave-1", "done", 2, 1_200, Some("wave 1 done"), None)
        .unwrap();

    let wait_wave_1 = svc.wait(WaitInput {
        id: "w-wave-1".into(),
        address: Some("thread:p-wave".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 1_000,
        started_ms: 1_200,
        now_ms: 1_250,
    });
    assert_eq!(wait_wave_1.status, ReceiptStatus::Settled);

    // Wave 2: c-wave-1 stays live in Done; new child c-wave-2 starts Working.
    // Subsequent wait(children="any") must return Queued, not prematurely Settled.
    svc.attach(Family::Thread, "c-wave-2", None, Some("thread:p-wave"), false)
        .unwrap();
    svc.publish_pane("thread:c-wave-2", "working", 1, 1_300, None, None)
        .unwrap();

    let wait_wave_2_pending = svc.wait(WaitInput {
        id: "w-wave-2-pending".into(),
        address: Some("thread:p-wave".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 1_000,
        started_ms: 1_350,
        now_ms: 1_400,
    });
    assert_eq!(
        wait_wave_2_pending.status,
        ReceiptStatus::Queued,
        "stale any_signal or already-waited c-wave-1 must not satisfy wave-2 wait while c-wave-2 is working"
    );

    // Once c-wave-2 finishes, wait(children="any") resolves Settled.
    svc.publish_pane("thread:c-wave-2", "done", 2, 1_500, Some("wave 2 done"), None)
        .unwrap();
    let wait_wave_2_done = svc.wait(WaitInput {
        id: "w-wave-2-done".into(),
        address: Some("thread:p-wave".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 1_000,
        started_ms: 1_350,
        now_ms: 1_550,
    });
    assert_eq!(wait_wave_2_done.status, ReceiptStatus::Settled);

    // Wave 3: report_arrived from c-wave-3 settles one wait(children="any"),
    // and is cleared so a subsequent wait while c-wave-4 is still Working returns Queued.
    svc.attach(Family::Thread, "c-wave-3", None, Some("thread:p-wave"), false)
        .unwrap();
    svc.attach(Family::Thread, "c-wave-4", None, Some("thread:p-wave"), false)
        .unwrap();
    svc.publish_pane("thread:c-wave-3", "working", 1, 1_600, None, None)
        .unwrap();
    svc.publish_pane("thread:c-wave-4", "working", 1, 1_610, None, None)
        .unwrap();

    let rep = svc.report(
        "rep-wave-3",
        Some("thread:c-wave-3"),
        None,
        "interim report",
        Caller::Agent,
        1_650,
    );
    assert_eq!(rep.status, ReceiptStatus::Queued);

    let wait_wave_3_report = svc.wait(WaitInput {
        id: "w-wave-3-report".into(),
        address: Some("thread:p-wave".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 1_000,
        started_ms: 1_650,
        now_ms: 1_700,
    });
    assert_eq!(wait_wave_3_report.status, ReceiptStatus::Settled);

    let wait_wave_3_pending = svc.wait(WaitInput {
        id: "w-wave-3-pending".into(),
        address: Some("thread:p-wave".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 1_000,
        started_ms: 1_750,
        now_ms: 1_800,
    });
    assert_eq!(
        wait_wave_3_pending.status,
        ReceiptStatus::Queued,
        "stale report_arrived must be cleared after wait(children=\"any\") resolves"
    );

    svc.publish_pane("thread:c-wave-4", "done", 2, 1_900, Some("wave 3 done"), None)
        .unwrap();
    let wait_wave_3_done = svc.wait(WaitInput {
        id: "w-wave-3-done".into(),
        address: Some("thread:p-wave".into()),
        until: vec![PresenceState::Done],
        children: Some(ChildrenMode::Any),
        timeout_ms: 1_000,
        started_ms: 1_750,
        now_ms: 1_950,
    });
    assert_eq!(wait_wave_3_done.status, ReceiptStatus::Settled);
}
