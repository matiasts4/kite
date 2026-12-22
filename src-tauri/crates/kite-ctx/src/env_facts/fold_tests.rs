use super::*;
use crate::project_memory::SaveObservationInput;
use crate::trace::{CanonicalToolKind, NormalizedToolCall};

fn make_shell_call(cmd: &str, out: &str, exit_code: i32) -> NormalizedToolCall {
    NormalizedToolCall {
        name: "run_command".to_string(),
        canonical_kind: CanonicalToolKind::Shell,
        args_summary: cmd.to_string(),
        command: Some(cmd.to_string()),
        file_paths: Vec::new(),
        output_text: Some(out.to_string()),
        exit_code: Some(exit_code),
        is_error: exit_code != 0,
        cwd: Some("/repo".to_string()),
    }
}

fn make_trace(session_id: &str, calls: Vec<NormalizedToolCall>) -> SessionTrace {
    SessionTrace {
        session_id: session_id.to_string(),
        host: AgentHost::Claude,
        repo_root: Some(PathBuf::from("/repo")),
        model: Some("claude-sonnet".to_string()),
        prompts: 2,
        tool_calls: calls,
        cwds: vec!["/repo".to_string()],
        tool_catalog: BTreeMap::new(),
        usage: None,
    }
}

#[test]
fn fold_syncs_passive_learnings_and_dedups_against_active_env_facts() {
    let store = ContextStore::open_in_memory().expect("in-memory");
    let ef = EnvFactsStore::new(store.clone());
    let pm = ProjectMemoryStore::new(store.clone());
    let repo_key = "kite-fold-sync";

    for i in 1..=3 {
        let tr = make_trace(
            &format!("seed-{i}"),
            vec![
                make_shell_call("pytest", "pytest: command not found", 127),
                make_shell_call("uv run pytest", "2 passed", 0),
            ],
        );
        ef.fold_trace(&tr, repo_key, false, None).expect("fold seed");
    }

    pm.session_start("sess-learn", repo_key, Some("claude"), Some("Learning session"))
        .expect("session_start");

    let trace = make_trace(
        "sess-learn",
        vec![make_shell_call(
            "echo summary",
            "## Key Learnings:\n\
             - Use `uv run pytest` instead of bare `pytest` (run_tests)\n\
             - Always acquire the SQLite write lock before rotating delta sync cursors.\n\
             \n\
             ## Aprendizajes Clave:\n\
             - Validar los symlinks antes de restaurar un backup del harness.\n",
            0,
        )],
    );
    let stats = ef
        .sync_fold_signals_to_project_memory(repo_key, "sess-learn", &trace)
        .expect("sync fold signals");

    assert_eq!(stats.learnings_extracted, 3);
    assert_eq!(stats.learnings_deduped_against_env_facts, 1);
    assert_eq!(stats.learnings_saved, 2);
    assert!(stats.session_touched);

    let lessons = pm
        .search_observations(repo_key, None, Some("lesson"), None, false, 10)
        .expect("search lessons");
    assert_eq!(lessons.len(), 2);
    assert!(lessons.iter().any(|l| l.title.contains("SQLite write lock")));
    assert!(lessons.iter().any(|l| l.title.contains("symlinks")));
    assert!(
        !lessons.iter().any(|l| l.title.contains("uv run pytest")),
        "active env_fact claim must not be duplicated into project memory"
    );
}

#[test]
fn fold_flags_contradicted_observations_needs_review_without_mutating_content() {
    let store = ContextStore::open_in_memory().expect("in-memory");
    let ef = EnvFactsStore::new(store.clone());
    let pm = ProjectMemoryStore::new(store.clone());
    let repo_key = "kite-fold-contradict";

    let stale_obs = pm
        .save_observation(SaveObservationInput {
            project_key: repo_key.to_string(),
            scope: "project".to_string(),
            obs_type: "config".to_string(),
            topic_key: Some("config/test-runner".to_string()),
            title: "Run bare pytest in repo root".to_string(),
            content: "Execute bare pytest directly to run the Python test suite.".to_string(),
            source_kind: "manual".to_string(),
            source_ref: String::new(),
            source_agent: None,
            session_id: None,
            pinned: false,
            status: None,
        })
        .expect("seed stale obs");

    let accurate_obs = pm
        .save_observation(SaveObservationInput {
            project_key: repo_key.to_string(),
            scope: "project".to_string(),
            obs_type: "config".to_string(),
            topic_key: Some("config/test-runner-uv".to_string()),
            title: "Use uv run pytest for Python tests".to_string(),
            content: "Always invoke uv run pytest instead of bare pytest.".to_string(),
            source_kind: "manual".to_string(),
            source_ref: String::new(),
            source_agent: None,
            session_id: None,
            pinned: false,
            status: None,
        })
        .expect("seed accurate obs");

    let (stale_seq_before, accurate_seq_before): (i64, i64) = store
        .with_conn(|conn| {
            let s1: i64 = conn.query_row(
                "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                params![stale_obs.observation.id],
                |r| r.get(0),
            )?;
            let s2: i64 = conn.query_row(
                "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                params![accurate_obs.observation.id],
                |r| r.get(0),
            )?;
            Ok((s1, s2))
        })
        .expect("query initial updated_seq");

    for i in 1..=3 {
        let tr = make_trace(
            &format!("promo-{i}"),
            vec![
                make_shell_call("pytest", "pytest: command not found", 127),
                make_shell_call("uv run pytest", "3 passed", 0),
            ],
        );
        ef.fold_trace(&tr, repo_key, false, None).expect("fold promo");
    }

    let now = now_unix_secs();
    let queue = pm.list_review_queue(repo_key, now, 10).expect("review queue");
    assert!(queue.iter().any(|o| o.id == stale_obs.observation.id && o.needs_review));
    assert!(!queue.iter().any(|o| o.id == accurate_obs.observation.id));

    let detail = pm.get_observation(stale_obs.observation.id).expect("get obs").expect("obs still exists");
    assert_eq!(detail.observation.title, stale_obs.observation.title);
    assert_eq!(detail.observation.content, stale_obs.observation.content);
    assert_eq!(detail.observation.status, "active");
    assert!(detail.observation.review_after.is_some_and(|ts| ts < now));

    let (stale_seq_after, accurate_seq_after): (i64, i64) = store
        .with_conn(|conn| {
            let s1: i64 = conn.query_row(
                "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                params![stale_obs.observation.id],
                |r| r.get(0),
            )?;
            let s2: i64 = conn.query_row(
                "SELECT updated_seq FROM pm_observations WHERE id = ?1",
                params![accurate_obs.observation.id],
                |r| r.get(0),
            )?;
            Ok((s1, s2))
        })
        .expect("query updated updated_seq");
    assert!(stale_seq_after > stale_seq_before);
    assert_eq!(accurate_seq_after, accurate_seq_before);
}

#[test]
fn fold_trace_wires_tool_prune_evidence_across_sessions() {
    let store = ContextStore::open_in_memory().expect("in-memory");
    let ef = EnvFactsStore::new(store.clone());
    let prune = crate::tool_prune::evidence::ToolPruneStore::new(store);
    let repo_key = "kite-fold-prune";

    for i in 1..=2 {
        let mut tr = make_trace(
            &format!("prune-sess-{i}"),
            vec![make_shell_call("echo ok", "ok", 0)],
        );
        tr.host = AgentHost::Antigravity;
        tr.prompts = 5;
        tr.tool_catalog.insert("unused_mcp_tool".to_string(), "Never called".to_string());
        tr.tool_catalog.insert("run_command".to_string(), "Shell tool".to_string());
        ef.fold_trace(&tr, repo_key, false, None).expect("fold prune");
    }

    let evidence = prune.list_evidence(repo_key, "antigravity", "default").expect("list evidence");
    let unused = evidence.iter().find(|r| r.tool_name == "unused_mcp_tool").expect("unused_mcp_tool tracked");
    assert!(!unused.ever_used);
    assert_eq!(unused.unused_sessions, 2);
    assert_eq!(unused.unused_prompts, 10);
    assert_eq!(unused.live_unused_sessions, 2);
    assert_eq!(unused.live_unused_prompts, 10);

    let used = evidence.iter().find(|r| r.tool_name == "run_command").expect("run_command tracked");
    assert!(used.ever_used);
    assert_eq!(used.used_count, 2);
    assert_eq!(used.unused_sessions, 0);
}
