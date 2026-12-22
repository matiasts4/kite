use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};

use super::*;
use crate::chat::subagents::{set_thread_effort_option, SwarmBoardPost, SwarmMember, SwarmState};
use crate::chat::threads::blank_thread;
use crate::dispatch::cli::{SwarmChannelAction, SwarmCommand};
use crate::persist::threads;

struct CleanupSwarmThread(String, PathBuf);
impl Drop for CleanupSwarmThread {
    fn drop(&mut self) {
        if let Ok(mut list) = threads().lock() {
            list.retain(|t| {
                let id = t.get("id").and_then(Value::as_str).unwrap_or("");
                let pid = t.get("parentThreadId").and_then(Value::as_str).unwrap_or("");
                id != self.0 && pid != self.0
            });
        }
        let _ = fs::remove_dir_all(&self.1);
    }
}

fn init_git_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    assert!(crate::git::run_git(dir, &["init"]).unwrap().status.success());
    assert!(crate::git::run_git(dir, &["config", "user.email", "test@kite.local"])
        .unwrap()
        .status
        .success());
    assert!(crate::git::run_git(dir, &["config", "user.name", "Kite Test"])
        .unwrap()
        .status
        .success());
    fs::write(dir.join("README.md"), "swarm seed\n").unwrap();
    assert!(crate::git::run_git(dir, &["add", "README.md"])
        .unwrap()
        .status
        .success());
    assert!(crate::git::run_git(dir, &["commit", "-m", "init"])
        .unwrap()
        .status
        .success());
}

#[test]
fn swarm_title_add_mention_wakeup_channel_model_failover_and_kill() {
    let coord_id = format!("swarm-coord-{}", uuid::Uuid::new_v4().simple());
    let repo_dir = std::env::temp_dir().join(format!("kite-swarm-repo-{}", uuid::Uuid::new_v4().simple()));
    init_git_repo(&repo_dir);
    let _guard = CleanupSwarmThread(coord_id.clone(), repo_dir.clone());

    let mut coord = blank_thread(&coord_id, None, "Main Coordinator", "antigravity", None);
    coord["model"] = json!("claude-opus-4-6");
    coord["workingDirectory"] = json!(repo_dir.to_string_lossy().to_string());
    coord["items"] = json!([{ "id": "u0", "kind": "user", "text": "Coordinate swarm" }]);
    threads().lock().unwrap().push(coord);

    let launched: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launched_clone = launched.clone();
    let launcher_fn = move |cid: &str, prompt: &str| -> Result<(), String> {
        launched_clone
            .lock()
            .unwrap()
            .push((cid.to_string(), prompt.to_string()));
        Ok(())
    };

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = repo_dir.to_string_lossy().to_string();

    execute_swarm_action(
        &SwarmCommand::Title {
            title: "Cross-Provider Refactor".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    // Reject reserved name
    assert!(execute_swarm_action(
        &SwarmCommand::Add {
            name: "coordinator".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: None,
            workspace: None,
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "invalid".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .is_err());

    // Add grok worker with share worktree, forked context, and channel #parser
    let add_res = execute_swarm_action(
        &SwarmCommand::Add {
            name: "verifier".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: Some("low".into()),
            workspace: Some("share".into()),
            channels: vec!["parser".into()],
            fork: Some("coordinator".into()),
            role: Some("Parser Verifier".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Audit token edge cases".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(add_res.contains("added @verifier"), "add_res={add_res}");

    // Add second worker subscribed only to #ui
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "ui-dev".into(),
            provider: Some("gemini".into()),
            model: Some("gemini-2.5-flash".into()),
            effort: None,
            workspace: Some("inherit".into()),
            channels: vec!["ui".into()],
            fork: None,
            role: Some("UI Worker".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Polish badge".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    let (state, swarm_path) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert!(swarm_path.exists());
    assert_eq!(state.members.len(), 2);
    let verifier_cid = state.members[0].child_thread_id.clone().unwrap();
    let ui_cid = state.members[1].child_thread_id.clone().unwrap();
    let verifier_addr = format!("thread:{verifier_cid}");

    // Verify forked items & worktree on verifier child thread
    let verifier_wt = {
        let all = threads().lock().unwrap();
        let v = all.iter().find(|t| t["id"] == verifier_cid).unwrap();
        assert_eq!(v["items"].as_array().unwrap().len(), 1);
        v["worktreePath"].as_str().unwrap().to_string()
    };
    assert!(PathBuf::from(&verifier_wt).join("README.md").exists());

    // Settle both workers so they transition working -> waiting (zero idle tokens)
    on_worker_turn_settled_with_launcher(&verifier_cid, true, Some(&launcher_fn));
    on_worker_turn_settled_with_launcher(&ui_cid, true, Some(&launcher_fn));

    let status_waiting = execute_swarm_action(
        &SwarmCommand::Status,
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(status_waiting.contains("state=waiting"));

    // Channel mention @#parser wakes ONLY verifier, leaving ui-dev waiting!
    let launches_before = launched.lock().unwrap().len();
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("parser".into()),
            text: "@#parser check #1 again".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    {
        let launches = launched.lock().unwrap();
        assert_eq!(launches.len(), launches_before + 1);
        assert_eq!(launches.last().unwrap().0, verifier_cid);
    }

    // While verifier is WORKING, posting another @verifier mention queues pending_wake (does not double-launch)
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@verifier check #2 too".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert_eq!(launched.lock().unwrap().len(), launches_before + 1);

    // Settling verifier drains pending_wake and immediately launches follow-up turn!
    on_worker_turn_settled_with_launcher(&verifier_cid, true, Some(&launcher_fn));
    assert_eq!(launched.lock().unwrap().len(), launches_before + 2);

    // Now verifier reads before settling, then settles -> waiting cleanly!
    let read_out = execute_swarm_action(
        &SwarmCommand::Read {
            since: 1,
            channel: None,
        },
        &verifier_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(read_out.contains("check #2 too"));
    on_worker_turn_settled_with_launcher(&verifier_cid, true, Some(&launcher_fn));

    // Hot-swap verifier model across providers while keeping history intact
    {
        let mut all = threads().lock().unwrap();
        let v = all.iter_mut().find(|t| t["id"] == verifier_cid).unwrap();
        v["providerSessionId"] = json!("stale-grok-session");
        v["items"] = json!([
            { "id": "u0", "kind": "user", "text": "Coordinate swarm" },
            { "id": "a1", "kind": "assistant", "text": "Checked parser" }
        ]);
    }
    execute_swarm_action(
        &SwarmCommand::Model {
            name: "verifier".into(),
            provider: Some("codex".into()),
            model: "o4-mini".into(),
            effort: Some("high".into()),
            override_stack: false,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    {
        let all = threads().lock().unwrap();
        let v = all.iter().find(|t| t["id"] == verifier_cid).unwrap();
        assert_eq!(v["provider"], "codex");
        assert_eq!(v["model"], "o4-mini");
        assert!(v["providerSessionId"].is_null());
        assert_eq!(v["items"].as_array().unwrap().len(), 2);
    }

    // Kill verifier -> cleans clean worktree, marks killed permanently, refuses reuse
    execute_swarm_action(
        &SwarmCommand::Kill {
            name: "verifier".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(!PathBuf::from(&verifier_wt).exists());
    assert!(execute_swarm_action(
        &SwarmCommand::Add {
            name: "verifier".into(),
            provider: Some("grok".into()),
            model: None,
            effort: None,
            workspace: None,
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "reuse".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .is_err());
}

#[tokio::test]
async fn swarm_wait_wakes_immediately_on_post_without_polling() {
    let coord_id = format!("swarm-wait-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!("kite-swarm-wait-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let mut coord = blank_thread(&coord_id, None, "Wait Coordinator", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let noop_launcher = |_cid: &str, _prompt: &str| -> Result<(), String> { Ok(()) };
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "verifier".into(),
            provider: Some("grok".into()),
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: vec!["main".into()],
            fork: None,
            role: Some("Verifier".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Check audit".into(),
        },
        &coord_addr,
        None,
        Some(&noop_launcher),
    )
    .unwrap();

    let worker_tid = {
        let (state, _) = load_swarm_state(&coord_id, None);
        state.members[0].child_thread_id.clone().unwrap()
    };
    let worker_addr = format!("thread:{worker_tid}");

    let coord_addr_bg = coord_addr.clone();
    let wait_task = tokio::spawn(async move {
        wait_swarm_async(&coord_addr_bg, 1, true, 5_000).await
    });

    tokio::time::sleep(Duration::from_millis(60)).await;
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator [done] finished audit".into(),
        },
        &worker_addr,
        None,
        None,
    )
    .unwrap();

    let output = wait_task.await.unwrap().unwrap();
    assert!(output.contains("[done] finished audit"), "output={output}");
    crate::chat::threads::remove_thread(&worker_tid);
}

#[test]
fn stopped_worker_model_switch_resumes_working_and_keeps_history() {
    let coord_id = format!("swarm-failover-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-failover-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let mut coord = blank_thread(&coord_id, None, "Coordinator", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
    let launches_ref = Arc::clone(&launches);
    let launcher_fn = move |cid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((cid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "quota-worker".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: None,
            workspace: Some("inherit".into()),
            channels: vec!["main".into()],
            fork: None,
            role: Some("Quota Worker".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Audit auth".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    let worker_cid = {
        let (state, _) = load_swarm_state(&coord_id, None);
        state.members[0].child_thread_id.clone().unwrap()
    };
    {
        let mut all = threads().lock().unwrap();
        let w = all.iter_mut().find(|t| t["id"] == worker_cid).unwrap();
        w["items"] = json!([
            { "id": "u1", "kind": "user", "text": "Audit auth" },
            { "id": "a1", "kind": "assistant", "text": "Hit rate limit halfway" }
        ]);
    }
    // Settle with ok=false -> stopped
    on_worker_turn_settled_with_launcher(&worker_cid, false, Some(&launcher_fn));

    let res = execute_swarm_action(
        &SwarmCommand::Model {
            name: "quota-worker".into(),
            provider: Some("gemini".into()),
            model: "gemini-2.5-flash".into(),
            effort: Some("medium".into()),
            override_stack: false,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(res.contains("(resumed)"), "res={res}");

    let (state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(state.members[0].state, "working");
    assert_eq!(state.members[0].provider.as_deref(), Some("gemini"));
    assert_eq!(state.members[0].model.as_deref(), Some("gemini-2.5-flash"));
    {
        let calls = launches.lock().unwrap();
        assert_eq!(calls.len(), 3, "calls={calls:?}");
        assert_eq!(calls[1].0, coord_id, "silent failure must wake coordinator");
        assert_eq!(calls[2].0, worker_cid, "failover switch must resume worker");
        assert!(calls[2].1.contains("Swarm Failover Resume"));
    }

    let all = threads().lock().unwrap();
    let w = all.iter().find(|t| t["id"] == worker_cid).unwrap();
    assert_eq!(w["items"].as_array().unwrap().len(), 2);
    drop(all);
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn swarm_worker_metadata_channel_priority_subagent_linkage_and_sync_wait() {
    let coord_id = format!("swarm-t3-audit-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-t3-audit-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let mut coord = blank_thread(&coord_id, None, "Main", "antigravity", Some("ws-1"));
    coord["model"] = json!("claude-opus-4-6");
    set_thread_effort_option(&mut coord, "high");
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop_launcher = |_cid: &str, _prompt: &str| -> Result<(), String> { Ok(()) };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "parser".into(),
            provider: Some("grok".into()),
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: vec!["parser".into()],
            fork: None,
            role: Some("Parser Specialist".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Inspect lexer".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop_launcher),
    )
    .unwrap();

    let (state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(state.posts[0].channel, "parser");
    assert_eq!(state.members[0].channels, vec!["parser".to_string(), "main".to_string()]);
    let worker_cid = state.members[0].child_thread_id.clone().unwrap();

    let (child, parent) = {
        let all = threads().lock().unwrap();
        let child = all.iter().find(|t| t["id"] == worker_cid).unwrap().clone();
        let parent = all.iter().find(|t| t["id"] == coord_id).unwrap().clone();
        (child, parent)
    };
    assert!(child["profileId"].is_null(), "profileId={:?}", child["profileId"]);
    assert_eq!(child["workspaceId"].as_str(), Some("ws-1"));
    assert_ne!(child["model"].as_str(), Some("claude-opus-4-6"));
    assert_ne!(child["effort"].as_str(), Some("high"));

    let runs = parent["subagentRuns"].as_array().unwrap();
    assert!(
        runs.iter().any(|r| {
            r.get("childThreadId").and_then(Value::as_str) == Some(worker_cid.as_str())
                && r.get("swarmMemberName").and_then(Value::as_str) == Some("parser")
        }),
        "runs={runs:?}"
    );
    assert!(crate::chat::subagents::build_subagent_detail(&coord_id, &worker_cid).is_some());

    // Stopped worker stays stopped in build_swarm_state even if child["status"] == "idle".
    on_worker_turn_settled_with_launcher(&worker_cid, false, Some(&noop_launcher));
    let built = crate::chat::subagents::build_swarm_state(&coord_id);
    assert_eq!(built["members"][0]["state"], "stopped");

    // Filtered channel read must not advance last_read_seq past unread #main posts.
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("main".into()),
            text: "@all check main".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop_launcher),
    )
    .unwrap();
    let before_read_seq = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0].last_read_seq;
    execute_swarm_action(
        &SwarmCommand::Read {
            since: 0,
            channel: Some("empty-ch".into()),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        Some(&noop_launcher),
    )
    .unwrap();
    let after_read_seq = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0].last_read_seq;
    assert_eq!(after_read_seq, before_read_seq);

    // Concurrent blocking execute_swarm_wait wakes on worker post without AB-BA deadlock.
    let coord_id_wait = coord_id.clone();
    let handle = std::thread::spawn(move || {
        execute_swarm_wait(&coord_id_wait, "coordinator", 2, true, 5_000)
    });
    std::thread::sleep(Duration::from_millis(40));
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator [done] checked".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();
    let wait_out = handle.join().unwrap().unwrap();
    assert!(wait_out.contains("[done] checked"), "wait_out={wait_out}");

    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn coordinator_auto_wake_fires_when_idle_skips_when_waiting_and_matches_blocked() {
    use crate::chat::subagents::SwarmBoardPost;
    use crate::chat::utils::now_ms;
    assert!(coordinator_matches_post(&SwarmBoardPost {
        seq: 1,
        author: "worker-a".into(),
        channel: "main".into(),
        text: "[blocked] waiting on migration decision".into(),
        mentions: vec![],
        created_at_unix_ms: 10,
    }));

    let coord_id = format!("swarm-coord-wake-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-coord-wake-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let coord = blank_thread(&coord_id, None, "Main Coord", "antigravity", None);
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches: std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>> =
        std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let launches_ref = std::sync::Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "worker-a".into(),
            provider: Some("grok".into()),
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: vec!["main".into()],
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Check module".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();

    // 1. Worker posts [blocked] while coordinator is idle and not waiting => auto-wake fires for coordinator.
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "[blocked] Need schema decision".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    {
        let calls = launches.lock().unwrap();
        assert_eq!(calls.len(), 2, "calls={calls:?}");
        assert_eq!(calls[1].0, coord_id);
        assert!(calls[1].1.contains("[blocked] Need schema decision"));
    }

    // 2. While coordinator has an active turn, post must NOT double-wake; settling worker later wakes once idle.
    let run_id = format!("run-busy-{}", uuid::Uuid::new_v4().simple());
    {
        use crate::chat::runtime::state::{live_turns, TurnRun};
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(coord_id.clone(), run_id.clone());
        live.runs.insert(
            run_id.clone(),
            TurnRun {
                revision: "1".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "asst".into(),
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
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator intermediate update".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert_eq!(launches.lock().unwrap().len(), 2);

    // Clear coordinator live turn, then settle worker -> wakes idle coordinator for unread post.
    {
        use crate::chat::runtime::state::live_turns;
        let mut live = live_turns().lock().unwrap();
        live.by_thread.remove(&coord_id);
        live.runs.remove(&run_id);
    }
    on_worker_turn_settled_with_launcher(&worker_cid, true, Some(&launcher_fn));
    {
        let calls = launches.lock().unwrap();
        assert_eq!(calls.len(), 3, "calls={calls:?}");
        assert_eq!(calls[2].0, coord_id);
        assert!(calls[2].1.contains("intermediate update"));
    }

    // 3. While coordinator is actively in execute_swarm_wait, auto-wake must NOT launch a second turn.
    let waiter_coord = coord_id.clone();
    let head_seq = load_swarm_state(&coord_id, Some(&cwd_str))
        .0
        .last_coordinator_wake_seq;
    let handle = std::thread::spawn(move || {
        execute_swarm_wait(&waiter_coord, "coordinator", head_seq, true, 5_000)
    });
    std::thread::sleep(Duration::from_millis(50));
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator [done] all fixed".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    let waited = handle.join().unwrap().unwrap();
    assert!(waited.contains("[done] all fixed"), "waited={waited}");
    assert_eq!(launches.lock().unwrap().len(), 3);

    // 4. Coordinator settles own turn while unread @coordinator posts exist -> auto-wake delivers them,
    // and launch failure rolls back last_coordinator_wake_seq.
    let before_fail_count = launches.lock().unwrap().len();
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator follow-up while coord busy".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        Some(&|_tid: &str, _prompt: &str| Err("simulated launch error".to_string())),
    )
    .unwrap();
    let head_seq = load_swarm_state(&coord_id, Some(&cwd_str))
        .0
        .posts
        .last()
        .unwrap()
        .seq;
    assert!(
        load_swarm_state(&coord_id, Some(&cwd_str))
            .0
            .last_coordinator_wake_seq
            < head_seq,
        "failed launch must roll back wake cursor"
    );
    // Settling coordinator now drains unread @coordinator posts on coordinator thread.
    on_worker_turn_settled_with_launcher(&coord_id, true, Some(&launcher_fn));
    {
        let calls = launches.lock().unwrap();
        assert_eq!(calls.len(), before_fail_count + 1);
        assert!(calls.last().unwrap().1.contains("follow-up while coord busy"));
    }

    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn swarm_add_injects_role_body_and_model_switch_enforces_stack_policy() {
    use crate::subagent_settings::{OverridePolicy, SubagentSettings, SubagentStackEntry};

    let coord_id = format!("swarm-role-test-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-role-test-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let agents_dir = scratch.join(".kite").join("agents");
    fs::create_dir_all(&agents_dir).unwrap();
    fs::write(
        agents_dir.join("edge-auditor.md"),
        "---\ncommand: grok\nprovider: grok\nmodel: grok-4.7-build-fast\neffort: low\nworkspace: inherit\n---\nVerify all boundary conditions strictly.",
    )
    .unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let coord = blank_thread(&coord_id, None, "Main Coord", "antigravity", None);
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches: std::sync::Arc<std::sync::Mutex<Vec<(String, String)>>> =
        std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let launches_ref = std::sync::Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "auditor".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: Some("edge-auditor".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Check src/main.ts".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    {
        let calls = launches.lock().unwrap();
        assert_eq!(calls.len(), 1);
        assert!(
            calls[0].1.contains("Verify all boundary conditions strictly."),
            "worker initial prompt must include role body: {}",
            calls[0].1
        );
        assert!(calls[0].1.contains("Check src/main.ts"));
    }

    // Set worker state to waiting so execute_swarm_model_with_settings can inspect stack rules.
    {
        let (mut st, path) = load_swarm_state(&coord_id, Some(&cwd_str));
        st.members[0].state = "waiting".to_string();
        save_and_broadcast_swarm(&coord_id, &path, &mut st);
    }

    let ask_settings = SubagentSettings {
        stack: vec![SubagentStackEntry {
            provider: "grok".into(),
            model: "grok-4.7-build-fast".into(),
            effort: Some("low".into()),
            enabled: true,
        }],
        default_delegation: None,
        lightweight_delegation: None,
        default_orchestrator: None,
        browser_delegation: None,
        override_policy: OverridePolicy::Ask,
        default_access_mode: None,
    };

    assert!(execute_swarm_model_with_settings(
        &coord_id,
        Some(&cwd_str),
        Some(&launcher_fn),
        "auditor",
        Some("claude"),
        "claude-sonnet-4-6",
        None,
        false,
        &ask_settings,
    )
    .is_err());

    let strict_settings = SubagentSettings {
        override_policy: OverridePolicy::Strict,
        ..ask_settings.clone()
    };
    assert!(execute_swarm_model_with_settings(
        &coord_id,
        Some(&cwd_str),
        Some(&launcher_fn),
        "auditor",
        Some("claude"),
        "claude-sonnet-4-6",
        None,
        true,
        &strict_settings,
    )
    .is_err());

    assert!(execute_swarm_model_with_settings(
        &coord_id,
        Some(&cwd_str),
        Some(&launcher_fn),
        "auditor",
        Some("claude"),
        "claude-sonnet-4-6",
        None,
        true,
        &ask_settings,
    )
    .is_ok());

    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn execute_swarm_add_replaces_streamed_placeholder_and_rejects_live_duplicate() {
    use crate::acp::build_acp_tool_call;
    use crate::chat::subagents::{acp_tool_to_chat_item, record_swarm_tool_call};
    use crate::dispatch::DispatchError;

    let coord_id = format!("swarm-ph-{}", uuid::Uuid::new_v4().simple());
    let repo_dir =
        std::env::temp_dir().join(format!("kite-swarm-ph-{}", uuid::Uuid::new_v4().simple()));
    init_git_repo(&repo_dir);
    let _guard = CleanupSwarmThread(coord_id.clone(), repo_dir.clone());

    let mut coord = blank_thread(&coord_id, None, "Swarm Coord", "claude", None);
    coord["model"] = json!("claude-sonnet-4-6");
    coord["workingDirectory"] = json!(repo_dir.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    // Simulate a streamed running `swarm add` tool frame arriving before the CLI dispatch executes.
    let streamed_add = acp_tool_to_chat_item(&build_acp_tool_call(
        "sw-ph-1".into(),
        "swarm".into(),
        json!({
            "action": "add",
            "name": "scout",
            "workspace": "inherit",
            "brief": "Streamed placeholder brief"
        }),
        "running".into(),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    ));
    record_swarm_tool_call(&coord_id, &streamed_add);

    let cwd_str = repo_dir.to_string_lossy().to_string();
    let (pre_state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(pre_state.members.len(), 1);
    assert!(pre_state.members[0].child_thread_id.is_none());

    let launched: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launched_clone = launched.clone();
    let launcher_fn = move |cid: &str, prompt: &str| -> Result<(), String> {
        launched_clone
            .lock()
            .unwrap()
            .push((cid.to_string(), prompt.to_string()));
        Ok(())
    };

    let coord_addr = format!("thread:{coord_id}");
    let add_res = execute_swarm_action(
        &SwarmCommand::Add {
            name: "scout".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: Some("Scout".into()),
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Real scout task".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .expect("streamed child_thread_id=None placeholder must not trigger NameTaken");
    assert!(add_res.contains("added @scout"), "add_res={add_res}");

    let (post_state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(post_state.members.len(), 1);
    let scout_cid = post_state.members[0]
        .child_thread_id
        .clone()
        .expect("reconciled member must carry spawned child_thread_id");
    assert_eq!(post_state.members[0].state, "working");
    assert_eq!(launched.lock().unwrap().len(), 1);

    let dup_res = execute_swarm_action(
        &SwarmCommand::Add {
            name: "scout".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Duplicate task".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    );
    assert!(
        matches!(dup_res, Err(DispatchError::NameTaken)),
        "live member with child_thread_id=Some must still reject duplicate name: {dup_res:?}"
    );
    assert_eq!(launched.lock().unwrap().len(), 1);

    crate::chat::threads::remove_thread(&scout_cid);
}

#[test]
fn swarm_add_resolves_agent_profile_and_persists_profile_id_and_mode() {
    let coord_id = format!("swarm-prof-coord-{}", uuid::Uuid::new_v4().simple());
    let repo_dir = std::env::temp_dir().join(format!(
        "kite-swarm-profile-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&repo_dir).unwrap();
    let cwd_str = repo_dir.to_string_lossy().to_string();

    let agent_id = format!("agent-swarm-{}", uuid::Uuid::new_v4().simple());
    {
        let mut list = crate::persist::agents().lock().unwrap();
        list.push(crate::persist::AgentProfile {
            id: agent_id.clone(),
            name: "Gemini Reviewer".to_string(),
            engine: "gemini".to_string(),
            purpose: "Review code".to_string(),
            brief: "Review PRs thoroughly.".to_string(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_000,
            pinned: false,
            order: 0,
            memory_budget: Some(4000),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("readOnly".to_string()),
            default_plan: Some(false),
            default_model: Some("gemini-2.5-pro".to_string()),
            default_provider_options: vec![json!({ "id": "effort", "value": "high" })],
            place_display_names: Vec::new(),
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        });
    }

    {
        let mut all = threads().lock().unwrap();
        all.push(json!({
            "id": coord_id,
            "provider": "antigravity",
            "model": "gemini-3-flash",
            "workspaceId": "ws-prof",
            "workingDirectory": cwd_str,
        }));
    }

    let noop_launcher = |_cid: &str, _prompt: &str| -> Result<(), String> { Ok(()) };
    let coord_addr = format!("thread:{coord_id}");
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "reviewer".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: Some(format!("agent:{agent_id}")),
            title: None,
            override_stack: true,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Review the diff".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop_launcher),
    )
    .unwrap();

    let (state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    let worker_cid = state.members[0].child_thread_id.clone().unwrap();
    let child = {
        let all = threads().lock().unwrap();
        all.iter().find(|t| t["id"] == worker_cid).unwrap().clone()
    };
    assert_eq!(child["profileId"].as_str(), Some(agent_id.as_str()));
    assert_eq!(child["provider"].as_str(), Some("gemini"));
    assert_eq!(child["model"].as_str(), Some("gemini-2.5-pro"));
    assert_eq!(child["mode"].as_str(), Some("readOnly"));
    assert_eq!(child["effort"].as_str(), Some("high"));

    crate::chat::threads::remove_thread(&worker_cid);
    crate::chat::threads::remove_thread(&coord_id);
    crate::persist::agents().lock().unwrap().retain(|a| a.id != agent_id);
    let _ = std::fs::remove_dir_all(&repo_dir);
}

#[test]
fn swarm_add_supports_homogeneous_count_sharded_tasks_and_system_roles() {
    let coord_id = format!("swarm-shard-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-shard-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let mut coord = blank_thread(&coord_id, None, "Shard Coordinator", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let launches: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launches_clone = launches.clone();
    let launcher_fn = move |cid: &str, prompt: &str| -> Result<(), String> {
        launches_clone
            .lock()
            .unwrap()
            .push((cid.to_string(), prompt.to_string()));
        Ok(())
    };

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();

    // 1. Homogeneous count n = 3 -> worker-1..3
    let count_out = execute_swarm_action(
        &SwarmCommand::Add {
            name: "worker".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: Some(3),
            tasks: Vec::new(),
            system_role: None,
            brief: "Audit auth files".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(count_out.contains("@worker-1"));
    assert!(count_out.contains("@worker-2"));
    assert!(count_out.contains("@worker-3"));

    // 2. Sharded tasks -> slice-1..2
    let task_out = execute_swarm_action(
        &SwarmCommand::Add {
            name: "slice".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: vec!["Check lexer".into(), "Check parser".into()],
            system_role: None,
            brief: "Shared context".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert!(task_out.contains("@slice-1"));
    assert!(task_out.contains("@slice-2"));

    // 3. System roles: explicit narrator and auto-inferred monitor
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "overview-scribe".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: Some("narrator".into()),
            brief: "Keep Overview updated".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "monitor".into(),
            provider: Some("grok".into()),
            model: Some("grok-3-mini".into()),
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Watch for stalled workers".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    let (state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(state.engine.as_deref(), Some("kite"));
    assert_eq!(state.members.len(), 7);
    assert_eq!(state.members[0].name, "worker-1");
    assert_eq!(state.members[2].name, "worker-3");
    assert_eq!(state.members[0].system_role.as_deref(), Some("worker"));
    assert!(state.members[0].last_active_unix_ms.is_some());
    assert_eq!(state.members[3].name, "slice-1");
    assert!(state.members[3]
        .brief
        .as_deref()
        .unwrap_or("")
        .contains("Assigned slice (1/2): Check lexer"));
    assert_eq!(state.members[4].name, "slice-2");
    assert!(state.members[4]
        .brief
        .as_deref()
        .unwrap_or("")
        .contains("Assigned slice (2/2): Check parser"));
    assert_eq!(state.members[5].system_role.as_deref(), Some("narrator"));
    assert_eq!(state.members[6].system_role.as_deref(), Some("monitor"));

    let captured = launches.lock().unwrap();
    assert_eq!(captured.len(), 7);
    assert!(captured[5].1.contains("System Role (`narrator`)"));
    assert!(captured[6].1.contains("System Role (`monitor`)"));
}

#[test]
fn swarm_view_persists_valid_overview_enforces_64kb_cap_and_computes_system_attention() {
    let coord_id = format!("swarm-view-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-view-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());

    let mut coord = blank_thread(&coord_id, None, "View Coordinator", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();

    // 1. Valid view.json + view.html persists on state and disk mirror
    let valid_json = json!({
        "version": 1,
        "as_of_seq": 3,
        "headline": "Backend parity in progress",
        "phase": { "label": "Implementing", "index": 2, "total": 4 }
    })
    .to_string();
    let valid_html = "<section><h1>Swarm Overview</h1></section>".to_string();
    let ok_res = execute_swarm_action(
        &SwarmCommand::View {
            view_json: Some(valid_json),
            view_html: Some(valid_html.clone()),
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    assert!(ok_res.contains("overview saved"), "ok_res={ok_res}");

    let (state, swarm_path) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(state.engine.as_deref(), Some("kite"));
    assert_eq!(
        state.view_json.as_ref().and_then(|v| v.get("headline")).and_then(Value::as_str),
        Some("Backend parity in progress")
    );
    assert_eq!(state.view_html.as_deref(), Some(valid_html.as_str()));
    assert!(state.view_error.is_none());
    let overview_dir = swarm_path.parent().unwrap().join(&state.swarm_id);
    assert!(overview_dir.join("view.json").exists());
    assert!(overview_dir.join("view.html").exists());

    // 2. Invalid JSON + >64 KB HTML preserves both last good view.json and view.html, recording view_error
    let oversized_html = "x".repeat(MAX_OVERVIEW_BYTES + 10);
    let warn_res = execute_swarm_action(
        &SwarmCommand::View {
            view_json: Some("{bad json".to_string()),
            view_html: Some(oversized_html),
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    assert!(warn_res.contains("64 KB") || warn_res.contains("invalid"));
    let (after_bad, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(
        after_bad
            .view_json
            .as_ref()
            .and_then(|v| v.get("headline"))
            .and_then(Value::as_str),
        Some("Backend parity in progress")
    );
    assert_eq!(after_bad.view_html.as_deref(), Some(valid_html.as_str()));
    assert!(overview_dir.join("view.html").exists());
    assert!(after_bad.view_error.as_deref().unwrap_or("").contains("invalid view.json"));
    assert!(after_bad.view_error.as_deref().unwrap_or("").contains("64 KB"));

    // 2b. Non-array view.json fields are rejected while preserving last good view.json
    let bad_shape_res = execute_swarm_action(
        &SwarmCommand::View {
            view_json: Some(r#"{"headline":"Oops","attention":"not-an-array"}"#.to_string()),
            view_html: None,
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    assert!(bad_shape_res.contains("attention"));
    let (after_bad_shape, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(
        after_bad_shape
            .view_json
            .as_ref()
            .and_then(|v| v.get("headline"))
            .and_then(Value::as_str),
        Some("Backend parity in progress")
    );
    assert!(after_bad_shape
        .view_error
        .as_deref()
        .unwrap_or("")
        .contains("must be an array"));

    // 3. >64 KB view.json preserves last good view.json and sets view_error
    let oversized_json = format!(r#"{{"headline":"{}"}}"#, "a".repeat(MAX_OVERVIEW_BYTES + 10));
    let _ = execute_swarm_action(
        &SwarmCommand::View {
            view_json: Some(oversized_json),
            view_html: None,
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    let (after_big_json, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    assert_eq!(
        after_big_json
            .view_json
            .as_ref()
            .and_then(|v| v.get("headline"))
            .and_then(Value::as_str),
        Some("Backend parity in progress")
    );
    assert!(after_big_json
        .view_error
        .as_deref()
        .unwrap_or("")
        .contains("64 KB"));

    // 4. compute_system_attention detects quota, error, and stuck (>10m)
    let now = 2_000_000_000_i64;
    let mut att_state = SwarmState::empty_for(&coord_id, None);
    att_state.members = vec![
        SwarmMember {
            name: "quota-w".into(),
            role: "worker".into(),
            title: None,
            system_role: Some("worker".into()),
            provider: Some("antigravity".into()),
            model: None,
            effort: None,
            workspace_mode: None,
            state: "stopped".into(),
            current_activity: None,
            channels: vec!["main".into()],
            subagent_id: None,
            child_thread_id: Some("t-q".into()),
            brief: None,
            last_read_seq: 0,
            pending_wake: false,
            last_active_unix_ms: Some(now - 10_000),
            failure_message: Some("HTTP 429 RESOURCE_EXHAUSTED: quota exceeded".into()),
            failure_kind: None,
            last_posted_seq: 0,
            auto_failover_count: 0,
            role_source: None,
            pack_archetype: None,
            daemon_tier: None,
            spawned_at_unix_ms: None,
        },
        SwarmMember {
            name: "err-w".into(),
            role: "worker".into(),
            title: None,
            system_role: Some("worker".into()),
            provider: Some("grok".into()),
            model: None,
            effort: None,
            workspace_mode: None,
            state: "stopped".into(),
            current_activity: None,
            channels: vec!["main".into()],
            subagent_id: None,
            child_thread_id: Some("t-e".into()),
            brief: None,
            last_read_seq: 0,
            pending_wake: false,
            last_active_unix_ms: Some(now - 10_000),
            failure_message: Some("Process exited with code 1".into()),
            failure_kind: Some("error".into()),
            last_posted_seq: 0,
            auto_failover_count: 0,
            role_source: None,
            pack_archetype: None,
            daemon_tier: None,
            spawned_at_unix_ms: None,
        },
        SwarmMember {
            name: "stuck-w".into(),
            role: "worker".into(),
            title: None,
            system_role: Some("worker".into()),
            provider: Some("codex".into()),
            model: None,
            effort: None,
            workspace_mode: None,
            state: "working".into(),
            current_activity: Some("Running cargo check".into()),
            channels: vec!["main".into()],
            subagent_id: None,
            child_thread_id: Some("t-s".into()),
            brief: None,
            last_read_seq: 0,
            pending_wake: false,
            last_active_unix_ms: Some(now - STUCK_THRESHOLD_MS - 60_000),
            failure_message: None,
            failure_kind: None,
            last_posted_seq: 0,
            auto_failover_count: 0,
            role_source: None,
            pack_archetype: None,
            daemon_tier: None,
            spawned_at_unix_ms: None,
        },
        SwarmMember {
            name: "killed-w".into(),
            role: "worker".into(),
            title: None,
            system_role: Some("worker".into()),
            provider: Some("codex".into()),
            model: None,
            effort: None,
            workspace_mode: None,
            state: "killed".into(),
            current_activity: None,
            channels: vec!["main".into()],
            subagent_id: None,
            child_thread_id: Some("t-k".into()),
            brief: None,
            last_read_seq: 0,
            pending_wake: false,
            last_active_unix_ms: Some(now - STUCK_THRESHOLD_MS - 120_000),
            failure_message: Some("ignored".into()),
            failure_kind: Some("error".into()),
            last_posted_seq: 0,
            auto_failover_count: 0,
            role_source: None,
            pack_archetype: None,
            daemon_tier: None,
            spawned_at_unix_ms: None,
        },
    ];
    let attention = compute_system_attention(&att_state, now);
    assert_eq!(attention.len(), 3);
    assert_eq!(attention[0].kind, "quota");
    assert_eq!(attention[0].member, "quota-w");
    assert_eq!(attention[1].kind, "error");
    assert_eq!(attention[1].member, "err-w");
    assert_eq!(attention[2].kind, "stuck");
    assert_eq!(attention[2].member, "stuck-w");
}

#[test]
fn swarm_id_path_traversal_is_confined_to_swarms_dir() {
    let dir = std::env::temp_dir().join(format!(
        "kite-swarm-traversal-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let cwd_str = dir.to_string_lossy().to_string();
    let expected_swarms_root = dir.join(".kite").join("chat").join("swarms");

    for malicious in ["../escape", "..\\escape", "a/b/c", "a\\b", ".", "..", ""] {
        assert!(!crate::chat::subagents::is_safe_swarm_id(malicious));
        let json_path = swarm_json_path("coord-safe-1", malicious, Some(&cwd_str));
        assert_eq!(
            json_path.parent(),
            Some(expected_swarms_root.as_path()),
            "swarm_json_path escaped for {malicious:?}: {json_path:?}"
        );
        let overview_dir = swarm_overview_dir(&json_path, malicious);
        assert_eq!(
            overview_dir.parent(),
            Some(expected_swarms_root.as_path()),
            "swarm_overview_dir escaped for {malicious:?}: {overview_dir:?}"
        );
    }

    assert!(crate::chat::subagents::is_safe_swarm_id("swarm_abc-123"));
}

fn make_test_member(name: &str, state: &str, channels: Vec<&str>) -> SwarmMember {
    SwarmMember {
        name: name.to_string(),
        role: "worker".to_string(),
        title: None,
        system_role: Some("worker".to_string()),
        provider: Some("antigravity".to_string()),
        model: None,
        effort: None,
        workspace_mode: Some("inherit".to_string()),
        state: state.to_string(),
        current_activity: None,
        channels: channels.into_iter().map(str::to_string).collect(),
        subagent_id: None,
        child_thread_id: Some(format!("child-{name}")),
        brief: None,
        last_read_seq: 0,
        pending_wake: false,
        last_active_unix_ms: None,
        failure_message: None,
        failure_kind: None,
        last_posted_seq: 0,
        auto_failover_count: 0,
        role_source: None,
        pack_archetype: None,
        daemon_tier: None,
        spawned_at_unix_ms: None,
    }
}

#[test]
fn safe_numeric_only_prefix_matching_does_not_hijack_hyphenated_names() {
    let tracker_shard = make_test_member("tracker-1", "waiting", vec!["main"]);
    let tracker_prompts = make_test_member("tracker-prompts", "waiting", vec!["main"]);
    let post = crate::chat::subagents::SwarmBoardPost {
        seq: 1,
        author: "coordinator".into(),
        channel: "main".into(),
        text: "@tracker please report".into(),
        mentions: vec!["@tracker".into()],
        created_at_unix_ms: 1_000,
    };
    assert!(member_matches_post(&tracker_shard, &post));
    assert!(!member_matches_post(&tracker_prompts, &post));
}

#[test]
fn resolve_caller_scope_rejects_terminal_and_pty_addresses() {
    for bad in [
        "sessiondock-term-123",
        "thread:sessiondock-term-abc",
        "pty:99",
        "term-42",
        "terminal:1",
    ] {
        assert_eq!(
            resolve_caller_scope(bad),
            Err(crate::dispatch::types::DispatchError::UnknownAddress),
            "expected UnknownAddress for {bad}"
        );
    }
    assert_eq!(
        resolve_caller_scope("coord-1"),
        Ok(("coord-1".to_string(), "coordinator".to_string()))
    );
}

#[test]
fn no_duplicate_synthetic_done_when_worker_already_posted_to_coordinator() {
    let coord_id = format!("swarm-nodup-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-nodup-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "NoDup Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop = |_tid: &str, _prompt: &str| Ok(());

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "alpha".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: Some("tracker".into()),
            title: None,
            override_stack: false,
            brief: "Audit auth".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop),
    )
    .unwrap();

    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();

    // Worker posts @coordinator [done], then coordinator reads it so last_coordinator_wake_seq catches up.
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator [done] auth audit finished".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();
    execute_swarm_action(
        &SwarmCommand::Read {
            since: 0,
            channel: None,
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();

    let before_count = load_swarm_state(&coord_id, Some(&cwd_str)).0.posts.len();
    on_worker_turn_settled_with_launcher(&worker_cid, true, Some(&noop));
    let after_state = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    assert_eq!(after_state.posts.len(), before_count);
    assert!(
        !after_state
            .posts
            .iter()
            .any(|p| p.text.contains("All active workers settled")),
        "must not emit duplicate synthetic [done] when worker already posted"
    );
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn coordinator_stays_quiet_after_posting_done_or_when_all_workers_killed() {
    let coord_id = format!("swarm-quiet-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-quiet-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Quiet Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launches_ref = Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "alpha".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            brief: "Run check".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();

    // Worker finishes, coordinator posts [done], then a late worker post arrives -> coordinator must stay quiet.
    {
        let _lock = swarm_state_lock().lock().unwrap();
        let (mut st, path) = load_swarm_state(&coord_id, Some(&cwd_str));
        st.members[0].state = "waiting".to_string();
        save_and_broadcast_swarm(&coord_id, &path, &mut st);
    }
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "[done] Wrap-up complete.".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    let launches_before = launches.lock().unwrap().len();
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator late acknowledgment".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    assert_eq!(launches.lock().unwrap().len(), launches_before);

    // Kill worker and test all_killed guard directly even without coordinator [done].
    execute_swarm_action(
        &SwarmCommand::Kill {
            name: "alpha".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    {
        let _lock = swarm_state_lock().lock().unwrap();
        let (mut st, path) = load_swarm_state(&coord_id, Some(&cwd_str));
        st.posts.push(crate::chat::subagents::SwarmBoardPost {
            seq: next_seq(&st),
            author: "alpha".into(),
            channel: "main".into(),
            text: "@coordinator after kill".into(),
            mentions: vec!["@coordinator".into()],
            created_at_unix_ms: crate::chat::utils::now_ms(),
        });
        save_and_broadcast_swarm(&coord_id, &path, &mut st);
    }
    maybe_wake_idle_coordinator(&coord_id, Some(&cwd_str), Some(&launcher_fn));
    assert_eq!(launches.lock().unwrap().len(), launches_before);
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn channel_filtered_post_wakeups_exclude_unsubscribed_channels() {
    let coord_id = format!("swarm-chanwake-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-chanwake-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Chan Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launches_ref = Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "backend-w".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["backend".into()],
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            brief: "Handle backend".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();
    on_worker_turn_settled_with_launcher(&worker_cid, true, Some(&launcher_fn));

    // Post on #frontend (unsubscribed) then wake on #backend.
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("frontend".into()),
            text: "SECRET_FRONTEND_NOISE".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("backend".into()),
            text: "@backend-w BACKEND_TARGET_WORK".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    let calls = launches.lock().unwrap();
    let wake_prompt = &calls.last().unwrap().1;
    assert!(wake_prompt.contains("BACKEND_TARGET_WORK"));
    assert!(
        !wake_prompt.contains("SECRET_FRONTEND_NOISE"),
        "unsubscribed channel post leaked into wake prompt: {wake_prompt}"
    );
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn barrier_wait_accumulates_wave_and_filters_by_channel_and_drops_guard() {
    let coord_id = format!("swarm-barrier-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-barrier-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Barrier Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop = |_tid: &str, _prompt: &str| Ok(());

    for name in ["a", "b"] {
        execute_swarm_action(
            &SwarmCommand::Add {
                name: name.into(),
                provider: None,
                model: None,
                effort: None,
                workspace: None,
                channels: vec!["backend".into()],
                fork: None,
                role: None,
                title: None,
                override_stack: false,
                brief: format!("Task {name}"),
                count: None,
                tasks: Vec::new(),
                system_role: None,
            },
            &coord_addr,
            Some(&cwd_str),
            Some(&noop),
        )
        .unwrap();
    }

    let state_after_add = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    let since_seq = state_after_add.posts.last().unwrap().seq;
    let cid_a = state_after_add.members[0].child_thread_id.clone().unwrap();
    let cid_b = state_after_add.members[1].child_thread_id.clone().unwrap();

    let wait_coord = coord_id.clone();
    let wait_handle = std::thread::spawn(move || {
        execute_swarm_wait_with_options(
            &wait_coord,
            "coordinator",
            since_seq,
            true,
            5_000,
            &["a".to_string(), "b".to_string()],
            Some("all_settled"),
            Some("backend"),
        )
    });

    std::thread::sleep(Duration::from_millis(40));
    // Post from a on #backend + unrelated noise on #main
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("main".into()),
            text: "@coordinator MAIN_NOISE_IGNORED".into(),
        },
        &format!("thread:{cid_a}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("backend".into()),
            text: "@coordinator [done] wave-a-ready".into(),
        },
        &format!("thread:{cid_a}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(30));
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: Some("backend".into()),
            text: "@coordinator [done] wave-b-ready".into(),
        },
        &format!("thread:{cid_b}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();

    let out = wait_handle.join().unwrap().unwrap();
    assert!(out.contains("wave-a-ready"), "out={out}");
    assert!(out.contains("wave-b-ready"), "out={out}");
    assert!(!out.contains("MAIN_NOISE_IGNORED"), "channel filter failed: {out}");

    let hub_ch = wait_channel_for(&coord_id);
    assert_eq!(
        hub_ch
            .active_coordinator_waiters
            .load(std::sync::atomic::Ordering::SeqCst),
        0,
        "CoordinatorWaitGuard must drop under lock on early match"
    );

    crate::chat::threads::remove_thread(&cid_a);
    crate::chat::threads::remove_thread(&cid_b);
}

#[test]
fn auto_overview_synthesizes_at_zero_tokens_and_preserves_manual_override() {
    let coord_id = format!("swarm-autoov-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-autoov-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Auto Overview Swarm", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop = |_tid: &str, _prompt: &str| Ok(());

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "hunter-1".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: Some("hunter".into()),
            title: None,
            override_stack: false,
            brief: "Implement feature".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop),
    )
    .unwrap();

    let state = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    let worker_cid = state.members[0].child_thread_id.clone().unwrap();
    let ov = state.view_json.as_ref().expect("auto view_json must exist");
    assert_eq!(ov.get("autoGenerated").and_then(Value::as_bool), Some(true));
    assert_eq!(
        ov.pointer("/phase/name").and_then(Value::as_str),
        Some("Executing")
    );
    assert_eq!(
        ov.get("workstreams")
            .and_then(Value::as_array)
            .map(|a| a.len()),
        Some(1)
    );

    // Manual override via View must NOT be overwritten on subsequent saves.
    execute_swarm_action(
        &SwarmCommand::View {
            view_json: Some(r#"{"version":1,"headline":"Narrator Manual Headline"}"#.into()),
            view_html: None,
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator [done] feature done".into(),
        },
        &format!("thread:{worker_cid}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();
    let after = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    let manual_ov = after.view_json.as_ref().unwrap();
    assert_eq!(
        manual_ov.get("headline").and_then(Value::as_str),
        Some("Narrator Manual Headline")
    );
    assert!(manual_ov.get("autoGenerated").is_none());
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn bounded_one_time_quota_auto_failover_switches_and_resumes_once() {
    use crate::subagent_settings::{OverridePolicy, SubagentSettings, SubagentStackEntry};

    let coord_id = format!("swarm-qfail-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-qfail-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Quota Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launches_ref = Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "qworker".into(),
            provider: Some("antigravity".into()),
            model: Some("gemini-3-flash".into()),
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            brief: "Heavy work".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();
    {
        let mut all = threads().lock().unwrap();
        let child = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(worker_cid.as_str()))
            .unwrap();
        child["turnFailure"] = json!({ "message": "HTTP 429 RESOURCE_EXHAUSTED: quota exceeded" });
    }

    let settings = SubagentSettings {
        stack: vec![
            SubagentStackEntry {
                provider: "antigravity".into(),
                model: "gemini-3-flash".into(),
                effort: Some("low".into()),
                enabled: true,
            },
            SubagentStackEntry {
                provider: "codex".into(),
                model: "gpt-5.3-codex".into(),
                effort: Some("medium".into()),
                enabled: true,
            },
        ],
        default_delegation: None,
        lightweight_delegation: None,
        default_orchestrator: None,
        browser_delegation: None,
        override_policy: OverridePolicy::Allow,
        default_access_mode: None,
    };

    // First quota failure -> auto-failover to codex/gpt-5.3-codex and resume once.
    on_worker_turn_settled_with_settings(&worker_cid, false, Some(&launcher_fn), &settings);
    let after_first = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    assert_eq!(after_first.members[0].auto_failover_count, 1);
    assert_eq!(after_first.members[0].provider.as_deref(), Some("codex"));
    assert_eq!(
        after_first.members[0].model.as_deref(),
        Some("gpt-5.3-codex")
    );
    assert_eq!(after_first.members[0].state, "working");
    assert!(after_first
        .posts
        .iter()
        .any(|p| p.text.contains("[failover]") && p.text.contains("gpt-5.3-codex")));
    assert_eq!(launches.lock().unwrap().len(), 2);

    // Second quota failure -> bounded at 1x, settles to stopped without looping worker.
    on_worker_turn_settled_with_settings(&worker_cid, false, Some(&launcher_fn), &settings);
    let after_second = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    assert_eq!(after_second.members[0].state, "stopped");
    assert_eq!(after_second.members[0].auto_failover_count, 1);
    let captured = launches.lock().unwrap();
    let worker_launches = captured.iter().filter(|(cid, _)| cid == &worker_cid).count();
    assert_eq!(worker_launches, 2, "worker must not auto-failover a second time");
    let coord_wakes = captured.iter().filter(|(cid, _)| cid == &coord_id).count();
    assert_eq!(coord_wakes, 1, "coordinator should be notified once worker stops after 2nd failure");

    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn cross_provider_fork_injects_context_digest_into_initial_prompt() {
    let coord_id = format!("swarm-forkdig-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-forkdig-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Fork Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    coord["items"] = json!([
        { "id": "u1", "kind": "user", "text": "Investigate OAuth token refresh race" },
        { "id": "a1", "kind": "assistant", "text": "Root cause is missing mutex in auth/refresh.rs" }
    ]);
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let launches: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launches_ref = Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "codex-fork".into(),
            provider: Some("codex".into()),
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: Some("coordinator".into()),
            role: Some("debugger".into()),
            title: None,
            override_stack: false,
            brief: "Fix the refresh race".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&launcher_fn),
    )
    .unwrap();

    let calls = launches.lock().unwrap();
    let prompt = &calls[0].1;
    assert!(prompt.contains("Forked Context Digest:"), "prompt={prompt}");
    assert!(
        prompt.contains("Investigate OAuth token refresh race"),
        "prompt={prompt}"
    );
    assert!(
        prompt.contains("Root cause is missing mutex in auth/refresh.rs"),
        "prompt={prompt}"
    );
    let worker_cid = load_swarm_state(&coord_id, Some(&cwd_str)).0.members[0]
        .child_thread_id
        .clone()
        .unwrap();
    crate::chat::threads::remove_thread(&worker_cid);
}

#[test]
fn swarm_analytics_command_clusters_unmatched_and_roleless_workers() {
    let coord_id = format!("swarm-analytics-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-analytics-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Analytics Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop = |_tid: &str, _prompt: &str| Ok(());

    execute_swarm_action(
        &SwarmCommand::Add {
            name: "schema-migrator".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: None,
            title: None,
            override_stack: false,
            brief: "Create database migration and backfill indexes".into(),
            count: Some(2),
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop),
    )
    .unwrap();

    let raw_json = execute_swarm_action(
        &SwarmCommand::Analytics {
            min_count: Some(2),
            json: true,
        },
        &coord_addr,
        Some(&cwd_str),
        None,
    )
    .unwrap();
    let report: crate::chat::swarm::telemetry::SwarmRoleAnalytics =
        serde_json::from_str(&raw_json).unwrap();
    assert_eq!(report.total_spawns, 2);
    assert_eq!(report.unmatched_or_roleless_spawns, 2);
    assert!(!report.promotion_candidates.is_empty());
    assert_eq!(
        report.promotion_candidates[0].suggested_slug,
        "schema-migrator"
    );

    let st = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    for m in st.members {
        if let Some(cid) = m.child_thread_id {
            crate::chat::threads::remove_thread(&cid);
        }
    }
}

#[test]
fn readonly_swarm_worker_rejected_on_mutating_commands_and_allowed_on_board_reads() {
    let coord_id = format!("swarm-ro-guard-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-ro-guard-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "RO Guard Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop = |_tid: &str, _prompt: &str| Ok(());

    for (name, role) in [
        ("tracker-1", "tracker"),
        ("sentinel-1", "sentinel"),
        ("hunter-1", "hunter"),
    ] {
        execute_swarm_action(
            &SwarmCommand::Add {
                name: name.into(),
                provider: None,
                model: None,
                effort: None,
                workspace: None,
                channels: vec!["main".into()],
                fork: None,
                role: Some(role.into()),
                title: None,
                override_stack: false,
                brief: format!("Run as {role}"),
                count: None,
                tasks: Vec::new(),
                system_role: None,
            },
            &coord_addr,
            Some(&cwd_str),
            Some(&noop),
        )
        .unwrap();
    }

    let st = load_swarm_state(&coord_id, Some(&cwd_str)).0;
    let tracker_cid = st
        .members
        .iter()
        .find(|m| m.name == "tracker-1")
        .unwrap()
        .child_thread_id
        .clone()
        .unwrap();
    let sentinel_cid = st
        .members
        .iter()
        .find(|m| m.name == "sentinel-1")
        .unwrap()
        .child_thread_id
        .clone()
        .unwrap();
    let hunter_cid = st
        .members
        .iter()
        .find(|m| m.name == "hunter-1")
        .unwrap()
        .child_thread_id
        .clone()
        .unwrap();

    for ro_cid in [&tracker_cid, &sentinel_cid] {
        let ro_addr = format!("thread:{ro_cid}");

        // Mutating / coordinator-only actions must be rejected with ForceForbidden.
        assert_eq!(
            execute_swarm_action(
                &SwarmCommand::Add {
                    name: "rogue-worker".into(),
                    provider: None,
                    model: None,
                    effort: None,
                    workspace: None,
                    channels: vec!["main".into()],
                    fork: None,
                    role: None,
                    title: None,
                    override_stack: false,
                    brief: "Unauthorized spawn".into(),
                    count: None,
                    tasks: Vec::new(),
                    system_role: None,
                },
                &ro_addr,
                Some(&cwd_str),
                Some(&noop),
            ),
            Err(crate::dispatch::types::DispatchError::ForceForbidden)
        );
        assert_eq!(
            execute_swarm_action(
                &SwarmCommand::Kill {
                    name: "hunter-1".into(),
                },
                &ro_addr,
                Some(&cwd_str),
                None,
            ),
            Err(crate::dispatch::types::DispatchError::ForceForbidden)
        );
        assert_eq!(
            execute_swarm_action(
                &SwarmCommand::Merge {
                    name: "hunter-1".into(),
                    cleanup: false,
                },
                &ro_addr,
                Some(&cwd_str),
                None,
            ),
            Err(crate::dispatch::types::DispatchError::ForceForbidden)
        );
        assert_eq!(
            execute_swarm_action(
                &SwarmCommand::Title {
                    title: "Hijacked".into(),
                },
                &ro_addr,
                Some(&cwd_str),
                None,
            ),
            Err(crate::dispatch::types::DispatchError::ForceForbidden)
        );
        assert_eq!(
            execute_swarm_action(
                &SwarmCommand::Model {
                    name: "hunter-1".into(),
                    provider: None,
                    model: "gpt-5.3-codex".into(),
                    effort: None,
                    override_stack: false,
                },
                &ro_addr,
                Some(&cwd_str),
                None,
            ),
            Err(crate::dispatch::types::DispatchError::ForceForbidden)
        );
        assert_eq!(
            execute_swarm_action(
                &SwarmCommand::Channel {
                    action: SwarmChannelAction::Create,
                    channel: Some("secret".into()),
                    topic: None,
                    member: None,
                },
                &ro_addr,
                Some(&cwd_str),
                None,
            ),
            Err(crate::dispatch::types::DispatchError::ForceForbidden)
        );

        // Allowed read/board actions must succeed.
        assert!(execute_swarm_action(
            &SwarmCommand::Post {
                channel: None,
                text: "@coordinator read-only finding".into(),
            },
            &ro_addr,
            Some(&cwd_str),
            None,
        )
        .is_ok());
        assert!(execute_swarm_action(
            &SwarmCommand::Read {
                since: 0,
                channel: None,
            },
            &ro_addr,
            Some(&cwd_str),
            None,
        )
        .is_ok());
        assert!(execute_swarm_action(
            &SwarmCommand::Status,
            &ro_addr,
            Some(&cwd_str),
            None,
        )
        .is_ok());
        assert!(execute_swarm_action(
            &SwarmCommand::Channel {
                action: SwarmChannelAction::List,
                channel: None,
                topic: None,
                member: None,
            },
            &ro_addr,
            Some(&cwd_str),
            None,
        )
        .is_ok());
    }

    crate::chat::threads::remove_thread(&tracker_cid);
    crate::chat::threads::remove_thread(&sentinel_cid);
    crate::chat::threads::remove_thread(&hunter_cid);
}

#[test]
fn barrier_wait_ignores_stale_wave1_failure_and_waits_for_working_wave2() {
    let coord_id = format!("swarm-stale-fail-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-stale-fail-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&scratch).unwrap();
    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "Wave2 Barrier Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let cwd_str = scratch.to_string_lossy().to_string();
    let noop = |_tid: &str, _prompt: &str| Ok(());

    for name in ["hunter-1", "hunter-3"] {
        execute_swarm_action(
            &SwarmCommand::Add {
                name: name.into(),
                provider: None,
                model: None,
                effort: None,
                workspace: None,
                channels: vec!["main".into()],
                fork: None,
                role: Some("hunter".into()),
                title: None,
                override_stack: false,
                brief: format!("Run {name}"),
                count: None,
                tasks: Vec::new(),
                system_role: None,
            },
            &coord_addr,
            Some(&cwd_str),
            Some(&noop),
        )
        .unwrap();
    }

    let (cid_1, cid_3) = {
        let _lock = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(&coord_id, Some(&cwd_str));
        let cid_1 = state.members[0].child_thread_id.clone().unwrap();
        let cid_3 = state.members[1].child_thread_id.clone().unwrap();

        let base_ts = crate::chat::utils::now_ms() + 10_000;

        // Wave-1 hunter-1 stopped with failure strictly BEFORE seq=10.
        state.members[0].state = "stopped".to_string();
        state.members[0].failure_message = Some("wave-1 quota failure".to_string());
        state.members[0].failure_kind = Some("quota".to_string());
        state.members[0].last_active_unix_ms = Some(base_ts - 5_000);

        // Wave-2 hunter-3 is actively working at seq=10.
        state.members[1].state = "working".to_string();
        state.members[1].last_active_unix_ms = Some(base_ts);

        state.posts.push(SwarmBoardPost {
            seq: 10,
            author: "coordinator".to_string(),
            channel: "main".to_string(),
            mentions: vec!["@hunter-3".to_string()],
            text: "@hunter-3 wave-2 kickoff".to_string(),
            created_at_unix_ms: base_ts,
        });
        save_and_broadcast_swarm(&coord_id, &path, &mut state);
        (cid_1, cid_3)
    };

    let finished_early = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let finished_flag = Arc::clone(&finished_early);
    let wait_coord = coord_id.clone();
    let wait_handle = std::thread::spawn(move || {
        let res = execute_swarm_wait_with_options(
            &wait_coord,
            "coordinator",
            10,
            false,
            5_000,
            &[],
            Some("all_settled"),
            None,
        );
        finished_flag.store(true, std::sync::atomic::Ordering::SeqCst);
        res
    });

    // Must NOT short-circuit before hunter-3 settles.
    std::thread::sleep(Duration::from_millis(80));
    assert!(
        !finished_early.load(std::sync::atomic::Ordering::SeqCst),
        "barrier wait must not short-circuit on stale Wave-1 stopped member while Wave-2 hunter-3 is working"
    );

    // Wave-2 hunter-3 completes and posts.
    execute_swarm_action(
        &SwarmCommand::Post {
            channel: None,
            text: "@coordinator [done] wave-2-hunter-3-settled".into(),
        },
        &format!("thread:{cid_3}"),
        Some(&cwd_str),
        None,
    )
    .unwrap();

    let out = wait_handle.join().unwrap().unwrap();
    assert!(
        out.contains("wave-2-hunter-3-settled"),
        "expected wave-2 post after settling, got: {out}"
    );

    crate::chat::threads::remove_thread(&cid_1);
    crate::chat::threads::remove_thread(&cid_3);
}

#[test]
fn execute_swarm_add_resolves_workspace_agent_role_file_when_cwd_is_none() {
    let coord_id = format!("swarm-ws-role-{}", uuid::Uuid::new_v4().simple());
    let scratch = std::env::temp_dir().join(format!(
        "kite-swarm-ws-role-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let agents_dir = scratch.join(".kite").join("agents");
    fs::create_dir_all(&agents_dir).unwrap();
    fs::write(
        agents_dir.join("custom-auditor.md"),
        "command: auto\neffort: high\n\nCUSTOM_WORKSPACE_AUDITOR_INSTRUCTIONS\n",
    )
    .unwrap();

    let _guard = CleanupSwarmThread(coord_id.clone(), scratch.clone());
    let mut coord = blank_thread(&coord_id, None, "WS Role Coord", "antigravity", None);
    coord["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let launches: Arc<Mutex<Vec<(String, String)>>> = Arc::new(Mutex::new(Vec::new()));
    let launches_ref = Arc::clone(&launches);
    let launcher_fn = move |tid: &str, prompt: &str| -> Result<(), String> {
        launches_ref
            .lock()
            .unwrap()
            .push((tid.to_string(), prompt.to_string()));
        Ok(())
    };

    // Pass cwd = None so execute_swarm_add must resolve workspace dir from coordinator thread.
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "auditor-1".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: None,
            channels: vec!["main".into()],
            fork: None,
            role: Some("custom-auditor".into()),
            title: None,
            override_stack: false,
            brief: "Audit auth flow".into(),
            count: None,
            tasks: Vec::new(),
            system_role: None,
        },
        &coord_addr,
        None,
        Some(&launcher_fn),
    )
    .unwrap();

    let st = load_swarm_state(&coord_id, None).0;
    assert_eq!(st.members.len(), 1);
    assert_eq!(st.members[0].role_source.as_deref(), Some("custom_file"));
    assert_eq!(st.members[0].effort.as_deref(), Some("high"));

    let captured = launches.lock().unwrap();
    assert_eq!(captured.len(), 1);
    assert!(
        captured[0].1.contains("CUSTOM_WORKSPACE_AUDITOR_INSTRUCTIONS"),
        "prompt={}",
        captured[0].1
    );

    if let Some(cid) = st.members[0].child_thread_id.clone() {
        crate::chat::threads::remove_thread(&cid);
    }
}

#[test]
fn swarm_v2_benchmark_before_vs_after() {
    use std::time::Instant;
    use crate::plugin_runtime::types::{
        DiscoveredPlugin, PluginManifestFormat, PluginRuleInfo, PluginSkillInfo, PluginSourceKind,
    };

    fn median_ms(samples: &mut [f64]) -> (f64, f64, f64) {
        samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let mid = samples.len() / 2;
        let med = if samples.len() % 2 == 1 {
            samples[mid]
        } else {
            (samples[mid - 1] + samples[mid]) / 2.0
        };
        (med, samples[0], samples[samples.len() - 1])
    }

    fn bench_plugin(
        dir_id: &str,
        source: PluginSourceKind,
        skills: Vec<PluginSkillInfo>,
        rules: Vec<PluginRuleInfo>,
    ) -> DiscoveredPlugin {
        DiscoveredPlugin {
            dir_id: dir_id.into(),
            name: dir_id.into(),
            display_name: dir_id.into(),
            description: dir_id.into(),
            version: Some("1.0.0".into()),
            author: None,
            homepage: None,
            repository: None,
            license: None,
            keywords: vec![],
            suggested_prompts: vec![],
            logo_data_uri: None,
            source,
            format: PluginManifestFormat::Native,
            root_path: PathBuf::from("."),
            data_path: PathBuf::from("."),
            enabled: true,
            manifest_disabled: false,
            can_uninstall: source == PluginSourceKind::SharedSystem,
            has_hooks: false,
            hooks_path: None,
            sidecars: vec![],
            mcp_servers: vec![],
            skills,
            rules,
            agents: vec![],
            config_schema: vec![],
            missing_required_config: vec![],
            ui_contributions: vec![],
            capabilities: Default::default(),
        }
    }

    // 1. Alternating A/B benchmark (5 trials): 4-worker isolated git worktree provisioning
    //    Serial [BEFORE] vs Parallel std::thread::scope [AFTER]
    let repo_dir = std::env::temp_dir().join(format!(
        "kite-swarm-bench-repo-{}",
        uuid::Uuid::new_v4().simple()
    ));
    init_git_repo(&repo_dir);

    let trials = 5usize;
    let workers_per_batch = 4usize;
    let mut serial_ms = Vec::with_capacity(trials);
    let mut parallel_ms = Vec::with_capacity(trials);
    let mut bench_errors = 0usize;

    for trial in 0..trials {
        let serial_first = trial % 2 == 0;
        let run_serial = |t: usize| -> (f64, usize) {
            let start = Instant::now();
            let mut created = Vec::with_capacity(workers_per_batch);
            let mut errs = 0usize;
            for i in 0..workers_per_batch {
                let id = format!("ser{t}{i}");
                match crate::chat::subagents::provision_subagent_worktree(&repo_dir, "share", &id) {
                    Ok(p) => created.push(p),
                    Err(_) => errs += 1,
                }
            }
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;
            for p in created {
                crate::chat::subagents::try_remove_clean_worktree_path(
                    &p.to_string_lossy(),
                    "share",
                );
            }
            (elapsed, errs)
        };
        let run_parallel = |t: usize| -> (f64, usize) {
            let start = Instant::now();
            let created: Vec<_> = std::thread::scope(|s| {
                let handles: Vec<_> = (0..workers_per_batch)
                    .map(|i| {
                        let repo_ref = &repo_dir;
                        s.spawn(move || {
                            let id = format!("par{t}{i}");
                            crate::chat::subagents::provision_subagent_worktree(
                                repo_ref, "share", &id,
                            )
                        })
                    })
                    .collect();
                handles.into_iter().map(|h| h.join().unwrap()).collect()
            });
            let elapsed = start.elapsed().as_secs_f64() * 1000.0;
            let mut errs = 0usize;
            for res in created {
                match res {
                    Ok(p) => crate::chat::subagents::try_remove_clean_worktree_path(
                        &p.to_string_lossy(),
                        "share",
                    ),
                    Err(_) => errs += 1,
                }
            }
            (elapsed, errs)
        };

        if serial_first {
            let (ms_s, e_s) = run_serial(trial);
            let (ms_p, e_p) = run_parallel(trial);
            serial_ms.push(ms_s);
            parallel_ms.push(ms_p);
            bench_errors += e_s + e_p;
        } else {
            let (ms_p, e_p) = run_parallel(trial);
            let (ms_s, e_s) = run_serial(trial);
            parallel_ms.push(ms_p);
            serial_ms.push(ms_s);
            bench_errors += e_s + e_p;
        }
    }
    let _ = fs::remove_dir_all(&repo_dir);
    assert_eq!(bench_errors, 0, "worktree benchmark had provisioning errors");
    let (ser_med, ser_min, ser_max) = median_ms(&mut serial_ms);
    let (par_med, par_min, par_max) = median_ms(&mut parallel_ms);

    // 2. Concurrent async wait benchmark (5 trials x 16 simultaneous waiters > 8 blocking cap)
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .unwrap();
    let mut async_wait_ms = Vec::with_capacity(trials);
    for t in 0..trials {
        let dir = std::env::temp_dir().join(format!(
            "kite-swarm-async-bench-{t}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let cwd_str = dir.to_string_lossy().to_string();
        let coord_id = format!("bench-async-{t}-{}", uuid::Uuid::new_v4().simple());
        let coord_addr = format!("thread:{coord_id}");
        let _guard = CleanupSwarmThread(coord_id.clone(), dir.clone());
        let mut coord = blank_thread(&coord_id, None, "Bench Coord", "antigravity", None);
        coord["workingDirectory"] = json!(cwd_str);
        threads().lock().unwrap().push(coord);
        execute_swarm_action(
            &SwarmCommand::Title {
                title: "Async Bench".into(),
            },
            &coord_addr,
            Some(&cwd_str),
            None,
        )
        .unwrap();

        let elapsed = rt.block_on(async {
            let mut joins = Vec::with_capacity(16);
            for _ in 0..16 {
                let addr = coord_addr.clone();
                joins.push(tokio::spawn(async move {
                    wait_swarm_async_with_options(&addr, 0, false, 5_000, &[], None, None).await
                }));
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
            let wake_start = Instant::now();
            execute_swarm_action(
                &SwarmCommand::Post {
                    channel: None,
                    text: "@coordinator [done] bench wave complete".into(),
                },
                &coord_addr,
                Some(&cwd_str),
                None,
            )
            .unwrap();
            for j in joins {
                let res = j.await.unwrap().unwrap();
                assert!(res.contains("bench wave complete"));
            }
            wake_start.elapsed().as_secs_f64() * 1000.0
        });
        async_wait_ms.push(elapsed);
    }
    let (aw_med, aw_min, aw_max) = median_ms(&mut async_wait_ms);

    // 3. Turn-0 plugin context size reduction: Full [BEFORE] vs Slim worker [AFTER]
    let plugins = vec![
        bench_plugin(
            "kite-dispatch",
            PluginSourceKind::GlobalKite,
            vec![PluginSkillInfo {
                id: "kite-dispatch/kite-browser".into(),
                name: "kite-browser".into(),
                description: "Browser QA skill".into(),
                path: PathBuf::from("kite-browser/SKILL.md"),
                disable_model_invocation: false,
            }],
            vec![PluginRuleInfo {
                name: "AGENTS.md".into(),
                path: PathBuf::from("rules/AGENTS.md"),
                content: "Kite dispatch rules ".repeat(120),
            }],
        ),
        bench_plugin(
            "kite-ctx",
            PluginSourceKind::GlobalKite,
            vec![],
            vec![PluginRuleInfo {
                name: "AGENTS.md".into(),
                path: PathBuf::from("rules/AGENTS.md"),
                content: "Kite ctx rules ".repeat(100),
            }],
        ),
        bench_plugin(
            "user-cloud-pack",
            PluginSourceKind::SharedSystem,
            (0..20)
                .map(|i| PluginSkillInfo {
                    id: format!("user-cloud-pack/cloud-skill-{i}"),
                    name: format!("cloud-skill-{i}"),
                    description: format!(
                        "Detailed external cloud skill guide #{i} for deployment and runtime."
                    ),
                    path: PathBuf::from(format!("skills/s{i}/SKILL.md")),
                    disable_model_invocation: false,
                })
                .collect(),
            vec![],
        ),
    ];
    let full_ctx =
        crate::plugin_runtime::context::build_active_plugin_context_from_plugins(&plugins, &[], &[])
            .unwrap_or_default();
    let slim_ctx =
        crate::plugin_runtime::context::build_slim_worker_plugin_context(&plugins, &[], &[])
            .unwrap_or_default();
    assert!(
        slim_ctx.len() < full_ctx.len() / 2,
        "expected >50% Turn-0 plugin context reduction: full={} slim={}",
        full_ctx.len(),
        slim_ctx.len()
    );

    // 4. Historical mention false-positive check (backticked Pack prose)
    let prose_post =
        "@coordinator [done] Added Alpha + `@tracker`, `@hunter`, `@sentinel`, `@scout` busts.";
    let mentions = crate::acp::extract_mentions(prose_post);
    assert_eq!(mentions, vec!["@coordinator".to_string()]);

    // 5. Real workspace historical swarm traces role telemetry scan
    let ws_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf();
    let hist_report = crate::chat::swarm::telemetry::analyze_swarm_role_telemetry(Some(&ws_root), 2);

    println!(
        "=== KITESWARM V2 BENCHMARK SUMMARY ===\n\
         worktree_4x_serial_ms:   median={ser_med:.1}ms range=[{ser_min:.1}..{ser_max:.1}]ms (n={trials}, errors=0)\n\
         worktree_4x_parallel_ms: median={par_med:.1}ms range=[{par_min:.1}..{par_max:.1}]ms (n={trials}, errors=0, speedup={:.2}x)\n\
         async_wait_16x_wake_ms:  median={aw_med:.1}ms range=[{aw_min:.1}..{aw_max:.1}]ms (n={trials}, 16 concurrent waiters > 8 blocking cap)\n\
         turn0_plugin_ctx_bytes:  before={} bytes -> after={} bytes ({:.1}% reduction)\n\
         builtin_roles_count:     16 (+3 legacy = 19)\n\
         historical_telemetry:    spawns={} matched={} unmatched={} coverage={:.1}% candidates={}",
        ser_med / par_med.max(0.01),
        full_ctx.len(),
        slim_ctx.len(),
        (1.0 - (slim_ctx.len() as f64 / full_ctx.len().max(1) as f64)) * 100.0,
        hist_report.total_spawns,
        hist_report.matched_spawns,
        hist_report.unmatched_or_roleless_spawns,
        hist_report.role_coverage_pct,
        hist_report.promotion_candidates.len(),
    );
}

#[test]
fn classify_failure_kind_ignores_quota_keywords_inside_malformed_function_call_payload() {
    let malformed = "A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:call_mcp_tool{Arguments:{content: \"fetch_quota 429 rate limit resource_exhausted\"}}";
    assert_eq!(
        super::state::classify_failure_kind(malformed),
        "error",
        "malformed tool call payload containing quota/429 must not trigger swarm quota failover"
    );
    assert_eq!(
        super::state::classify_failure_kind("HTTP 429 rate limit exceeded"),
        "quota"
    );
    assert_eq!(
        super::state::classify_failure_kind("Individual quota reached. Resets in 12h."),
        "quota"
    );
}

#[test]
fn wait_swarm_async_with_options_cwd_finds_workspace_swarm_without_hydrated_thread() {
    let tmp = std::env::temp_dir().join(format!(
        "kite-swarm-wait-cwd-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let swarms_dir = tmp.join(".kite").join("chat").join("swarms");
    std::fs::create_dir_all(&swarms_dir).unwrap();
    let coord_tid = format!("coord-unhydrated-{}", uuid::Uuid::new_v4().simple());
    let swarm_json = swarms_dir.join(format!("swarm_{coord_tid}.json"));
    let state = json!({
        "swarmId": format!("swarm_{coord_tid}"),
        "title": "Workspace Swarm On Disk",
        "engine": "kite",
        "members": [
            {
                "name": "worker-1",
                "role": "sentinel",
                "systemRole": "worker",
                "provider": "antigravity",
                "model": "gemini-4-hydrogen",
                "workspaceMode": "inherit",
                "state": "waiting",
                "channels": ["main"],
                "brief": "audit",
                "lastReadSeq": 1,
                "pendingWake": false,
                "lastActiveUnixMs": 1000,
                "lastPostedSeq": 2
            }
        ],
        "posts": [
            {
                "seq": 1,
                "author": "coordinator",
                "channel": "main",
                "text": "@worker-1 start",
                "mentions": ["@worker-1"],
                "createdAtUnixMs": 1000
            },
            {
                "seq": 2,
                "author": "worker-1",
                "channel": "main",
                "text": "@coordinator [done] verified on disk",
                "mentions": ["@coordinator"],
                "createdAtUnixMs": 2000
            }
        ],
        "channels": [{ "name": "main" }]
    });
    std::fs::write(&swarm_json, serde_json::to_string_pretty(&state).unwrap()).unwrap();

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let addr = format!("thread:{coord_tid}");
    let cwd_str = tmp.to_string_lossy().to_string();
    let out = rt
        .block_on(super::wait::wait_swarm_async_with_options_cwd(
            &addr,
            0,
            true,
            1_000,
            &[],
            Some("all_settled"),
            None,
            Some(&cwd_str),
        ))
        .expect("wait with workspace cwd should find on-disk swarm state");
    assert!(
        out.contains("@coordinator [done] verified on disk"),
        "expected board post from workspace swarm JSON, got: {out}"
    );
    let _ = std::fs::remove_dir_all(&tmp);
}

fn extract_first_ccr_hash(text: &str) -> Option<String> {
    let start = text.find("<<ccr:")? + "<<ccr:".len();
    let rest = &text[start..];
    let end = rest.find(">>")?;
    Some(rest[..end].to_string())
}

#[test]
fn swarm_posts_preserve_short_and_budget_oversized_with_ccr_across_format_wait_read_and_wakeups() {
    let _guard = crate::context_monitor::ctx_db_env_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let tmp = std::env::temp_dir().join(format!(
        "kite-swarm-ctx-budget-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&tmp).unwrap();
    let db = tmp.join("swarm_ctx.db");
    let prev_db = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    // 1. Short posts pass through untouched.
    let short_post = SwarmBoardPost {
        seq: 1,
        author: "worker-1".to_string(),
        channel: "main".to_string(),
        text: "@coordinator [done] short update".to_string(),
        mentions: vec!["@coordinator".to_string()],
        created_at_unix_ms: 1000,
    };
    let formatted_short = super::state::format_posts(&[&short_post]);
    assert_eq!(
        formatted_short,
        "#1 [#main] @worker-1: @coordinator [done] short update"
    );

    // 2. Oversized post (> DEFAULT_INLINE_MAX_BYTES) spills to CCR and avoids raw 4000-char truncation.
    let unique_mid = "MID_MARKER_SWARM_9981";
    let unique_tail = "TAIL_MARKER_SWARM_4421";
    let huge_text = format!(
        "@coordinator [done] head_info {}\n{}\n{}",
        "A".repeat(4500),
        unique_mid,
        format!("{}\n{}", "B".repeat(5500), unique_tail)
    );
    let huge_post = SwarmBoardPost {
        seq: 2,
        author: "worker-1".to_string(),
        channel: "main".to_string(),
        text: huge_text.clone(),
        mentions: vec!["@coordinator".to_string()],
        created_at_unix_ms: 2000,
    };
    let formatted_huge = super::state::format_posts(&[&huge_post]);
    assert!(
        formatted_huge.len() <= kite_ctx::DEFAULT_INLINE_MAX_BYTES,
        "formatted post should stay within budget, got {} bytes",
        formatted_huge.len()
    );
    assert!(
        !formatted_huge.contains("… [truncated]"),
        "must not use legacy raw 4000-char truncation"
    );
    assert!(
        formatted_huge.contains(unique_tail),
        "head-tail folding must preserve tail marker"
    );
    let hash = extract_first_ccr_hash(&formatted_huge)
        .expect("oversized post must emit <<ccr:HASH>> marker");
    let eng = crate::context_monitor::shared_context_engine().unwrap();
    let retrieved = eng
        .ccr()
        .retrieve(&hash)
        .expect("CCR entry should be retrievable by hash");
    assert!(retrieved.original_text.contains(unique_mid));
    assert!(retrieved.original_text.contains(unique_tail));

    // 3. Large JSON post is crushed via SmartCrusher + CCR.
    let json_items: Vec<Value> = (0..120)
        .map(|i| {
            json!({
                "id": i,
                "status": "ok",
                "message": format!("diagnostic payload item {i} with repeated structure"),
            })
        })
        .collect();
    let large_json = serde_json::to_string_pretty(&json_items).unwrap();
    let json_post = SwarmBoardPost {
        seq: 3,
        author: "worker-2".to_string(),
        channel: "main".to_string(),
        text: large_json.clone(),
        mentions: vec!["@coordinator".to_string()],
        created_at_unix_ms: 3000,
    };
    let formatted_json = super::state::format_posts(&[&json_post]);
    assert!(formatted_json.len() < large_json.len());
    assert!(formatted_json.contains("<<ccr:"));

    // 4. Coordinator and Worker wakeup prompts use budgeted formatting (no raw 4000-char clip).
    let state: SwarmState = serde_json::from_value(json!({
        "swarmId": "swarm_budget_test",
        "title": "Budget Test",
        "engine": "kite",
        "members": [{
            "name": "worker-1",
            "role": "hunter",
            "systemRole": "worker",
            "childThreadId": "t-w1",
            "state": "waiting",
            "channels": ["main"],
            "lastReadSeq": 0,
            "pendingWake": false,
            "lastPostedSeq": 0
        }],
        "posts": [short_post, huge_post],
        "channels": [{ "name": "main" }],
        "lastCoordinatorWakeSeq": 0
    }))
    .unwrap();
    let coord_wake = super::state::build_coordinator_wakeup_prompt(&state, &[huge_post.clone()]);
    assert!(coord_wake.contains("<<ccr:"));
    assert!(coord_wake.contains(unique_tail));
    assert!(!coord_wake.contains("… [truncated]"));

    let worker_wake = super::state::build_worker_wakeup_prompt(
        &state.title,
        &state.members[0],
        &[huge_post.clone()],
    );
    assert!(worker_wake.contains("<<ccr:"));
    assert!(worker_wake.contains(unique_tail));

    // 5. Wait and Read on disk swarm use budgeted formatting and preserve CCR retrieval.
    let swarms_dir = tmp.join(".kite").join("chat").join("swarms");
    std::fs::create_dir_all(&swarms_dir).unwrap();
    let coord_tid = format!("coord-read-ctx-{}", uuid::Uuid::new_v4().simple());
    let swarm_json = swarms_dir.join(format!("swarm_{coord_tid}.json"));
    std::fs::write(&swarm_json, serde_json::to_string_pretty(&state).unwrap()).unwrap();
    let cwd_str = tmp.to_string_lossy().to_string();
    let addr = format!("thread:{coord_tid}");

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let wait_out = rt
        .block_on(super::wait::wait_swarm_async_with_options_cwd(
            &addr,
            0,
            true,
            1_000,
            &[],
            Some("all_settled"),
            None,
            Some(&cwd_str),
        ))
        .expect("wait should succeed");
    assert!(wait_out.contains("<<ccr:"));
    assert!(!wait_out.contains("… [truncated]"));

    let read_out = super::actions::execute_swarm_action(
        &crate::dispatch::cli::SwarmCommand::Read {
            since: 0,
            channel: None,
        },
        &addr,
        Some(&cwd_str),
        None,
    )
    .expect("read should succeed");
    assert!(read_out.contains("<<ccr:"));
    assert!(!read_out.contains("… [truncated]"));

    if let Some(val) = prev_db {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
    let _ = std::fs::remove_dir_all(&tmp);
}

#[test]
fn swarm_status_surfaces_loop_alert_badge_for_aborted_workers() {
    let store = kite_ctx::store::ContextStore::open_in_memory().unwrap();
    let lg = kite_ctx::loop_guard::LoopGuardStore::new(store.clone());

    let mut aborted_guard =
        kite_ctx::loop_guard::TurnGuard::new("worker-stuck-1", "kite", "repo-1");
    aborted_guard.aborted = true;
    lg.save_turn(&aborted_guard).unwrap();

    let mut state = SwarmState::empty_for("coord-1", None);
    state.swarm_id = "sw-loop".into();
    state.title = "Loop Alert Swarm".into();
    let mut stuck = make_test_member("stuck-worker", "working", vec!["main"]);
    stuck.child_thread_id = Some("worker-stuck-1".into());
    let mut healthy = make_test_member("healthy-worker", "working", vec!["main"]);
    healthy.child_thread_id = Some("worker-ok-1".into());
    state.members = vec![stuck, healthy];

    let status = super::state::format_status_with_store(&state, Some(&store));
    let stuck_line = status
        .lines()
        .find(|l| l.contains("@stuck-worker"))
        .expect("stuck-worker line");
    assert!(
        stuck_line.contains("[loop-alert]"),
        "expected [loop-alert] on stuck worker: {stuck_line}"
    );
    let healthy_line = status
        .lines()
        .find(|l| l.contains("@healthy-worker"))
        .expect("healthy-worker line");
    assert!(
        !healthy_line.contains("[loop-alert]"),
        "healthy worker must not show [loop-alert]: {healthy_line}"
    );
}

#[test]
fn swarm_worker_inherits_campaign_id_and_coordinator_agent_access_mode() {
    let coord_id = format!("swarm-camp-coord-{}", uuid::Uuid::new_v4().simple());
    let agent_id = format!("swarm-camp-agent-{}", uuid::Uuid::new_v4().simple());
    let repo_dir = std::env::temp_dir().join(format!(
        "kite-swarm-camp-inherit-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&repo_dir).unwrap();
    let cwd_str = repo_dir.to_string_lossy().to_string();

    {
        let mut agents = crate::persist::agents().lock().unwrap();
        agents.push(crate::persist::AgentProfile {
            id: agent_id.clone(),
            name: "Evolution Architect".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Evolve".to_string(),
            brief: "Evolve".to_string(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_000,
            pinned: false,
            order: 0,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: Some(false),
            default_model: Some("gemini-4-neon".to_string()),
            default_provider_options: vec![json!({ "id": "effort", "value": "high" })],
            place_display_names: Vec::new(),
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        });
    }

    {
        let mut all = threads().lock().unwrap();
        all.push(json!({
            "id": coord_id,
            "profileId": agent_id,
            "campaignId": "camp-cede9b62",
            "provider": "antigravity",
            "model": "gemini-4-neon",
            "mode": "fullAccess",
            "modeSource": "inherited",
            "workspaceId": "ws-camp",
            "workingDirectory": cwd_str,
        }));
    }

    let noop_launcher = |_cid: &str, _prompt: &str| -> Result<(), String> { Ok(()) };
    let coord_addr = format!("thread:{coord_id}");
    execute_swarm_action(
        &SwarmCommand::Add {
            name: "hunter-1".into(),
            provider: None,
            model: None,
            effort: None,
            workspace: Some("inherit".into()),
            channels: Vec::new(),
            fork: None,
            role: Some("hunter".into()),
            title: None,
            override_stack: true,
            count: None,
            tasks: Vec::new(),
            system_role: None,
            brief: "Implement slice".into(),
        },
        &coord_addr,
        Some(&cwd_str),
        Some(&noop_launcher),
    )
    .unwrap();

    let (state, _) = load_swarm_state(&coord_id, Some(&cwd_str));
    let worker_cid = state.members[0].child_thread_id.clone().unwrap();
    let child = {
        let all = threads().lock().unwrap();
        all.iter().find(|t| t["id"] == worker_cid).unwrap().clone()
    };
    assert_eq!(child["campaignId"].as_str(), Some("camp-cede9b62"));
    assert_eq!(child["mode"].as_str(), Some("fullAccess"));
    assert_eq!(child["modeSource"].as_str(), Some("inherited"));

    crate::chat::threads::remove_thread(&worker_cid);
    crate::chat::threads::remove_thread(&coord_id);
    crate::persist::agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != agent_id);
    let _ = std::fs::remove_dir_all(&repo_dir);
}

#[test]
fn worker_initial_prompt_includes_engineering_hygiene_only_for_writable_workers() {
    let make_member = |name: &str, role: &str| SwarmMember {
        name: name.to_string(),
        role: role.to_string(),
        title: None,
        system_role: None,
        provider: None,
        model: None,
        effort: None,
        workspace_mode: Some("inherit".to_string()),
        state: "working".to_string(),
        current_activity: None,
        channels: vec!["main".to_string()],
        subagent_id: None,
        child_thread_id: None,
        brief: Some("Execute slice".to_string()),
        last_read_seq: 0,
        pending_wake: false,
        last_active_unix_ms: None,
        failure_message: None,
        failure_kind: None,
        last_posted_seq: 0,
        auto_failover_count: 0,
        role_source: None,
        pack_archetype: None,
        daemon_tier: None,
        spawned_at_unix_ms: None,
    };
    let writable_member = make_member("hunter-1", "hunter");
    let readonly_member = make_member("sentinel-1", "sentinel");
    let state = SwarmState {
        swarm_id: "swarm_test".to_string(),
        title: "Test Swarm".to_string(),
        engine: None,
        coordinator_model: None,
        members: vec![writable_member.clone(), readonly_member.clone()],
        posts: Vec::new(),
        channels: Vec::new(),
        last_coordinator_wake_seq: 0,
        human_last_read_seq: 0,
        view_json: None,
        view_html: None,
        view_updated_at_unix_ms: None,
        view_error: None,
        system_attention: Vec::new(),
    };
    let post = SwarmBoardPost {
        seq: 1,
        author: "coordinator".to_string(),
        channel: "main".to_string(),
        text: "Execute slice".to_string(),
        mentions: Vec::new(),
        created_at_unix_ms: 1_000,
    };

    let writable_prompt = build_worker_initial_prompt(&state, &writable_member, &post, Some(("hunter", "Build")), None);
    assert!(writable_prompt.contains("Engineering hygiene: keep production files <= 1,000 lines"));
    assert!(!writable_prompt.contains("Read-Only Boundary:"));

    let readonly_prompt = build_worker_initial_prompt(&state, &readonly_member, &post, Some(("sentinel", "Audit")), None);
    assert!(!readonly_prompt.contains("Engineering hygiene: keep production files <= 1,000 lines"));
    assert!(readonly_prompt.contains("Read-Only Boundary:"));
}



