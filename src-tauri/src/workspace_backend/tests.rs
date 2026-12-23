use super::*;
use std::fs;
use uuid::Uuid;

struct CleanupDir(PathBuf);
impl Drop for CleanupDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn init_temp_repo(label: &str) -> (PathBuf, CleanupDir) {
    let tmp = std::env::temp_dir().join(format!("kite-ws-backend-{label}-{}", Uuid::new_v4()));
    fs::create_dir_all(&tmp).unwrap();
    let guard = CleanupDir(tmp.clone());

    assert!(crate::git::run_git(&tmp, &["init", "-b", "main"])
        .unwrap()
        .status
        .success());
    assert!(
        crate::git::run_git(&tmp, &["config", "user.email", "test@kite.local"])
            .unwrap()
            .status
            .success()
    );
    assert!(
        crate::git::run_git(&tmp, &["config", "user.name", "Kite Test"])
            .unwrap()
            .status
            .success()
    );
    fs::write(tmp.join("README.md"), "base\n").unwrap();
    fs::write(tmp.join("shared.txt"), "alpha\nbeta\n").unwrap();
    assert!(crate::git::run_git(&tmp, &["add", "."]).unwrap().status.success());
    assert!(
        crate::git::run_git(&tmp, &["commit", "-m", "chore: base"])
            .unwrap()
            .status
            .success()
    );
    (tmp, guard)
}

#[test]
fn differential_parity_subagent_provision_land_and_conflict_preservation() {
    for kind in [WorkspaceBackendKind::NativeGit, WorkspaceBackendKind::KiteSpace] {
        let (repo, _guard) = init_temp_repo(kind.as_str());
        let backend = backend_for_kind(kind);

        // Clean provision -> edit -> land into current working tree.
        let prov = backend
            .provision(
                &repo,
                ProvisionScope::Subagent {
                    mode: "share".to_string(),
                    short_id: "s1".to_string(),
                    agent_id: "hunter-1".to_string(),
                    intent: "Add feature file".to_string(),
                    role: Some("hunter".to_string()),
                    scope_dirs: Vec::new(),
                },
            )
            .expect("provision clean");
        assert_eq!(prov.backend, kind);
        assert!(prov.worktree_path.is_dir());

        fs::write(prov.worktree_path.join("added.txt"), "hello world\n").unwrap();
        let outcome = backend
            .land_subagent_into_current(
                &repo,
                &prov.worktree_path,
                prov.tx_id.as_deref(),
                "hunter-1",
                "share",
                true,
            )
            .expect("clean land");
        assert!(outcome.cleaned_up);
        assert!(outcome.files_changed.contains(&"added.txt".to_string()));
        assert_eq!(
            fs::read_to_string(repo.join("added.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "hello world\n"
        );

        // Conflicting edit must fail without losing worker workspace or corrupting main.
        let prov2 = backend
            .provision(
                &repo,
                ProvisionScope::Subagent {
                    mode: "share".to_string(),
                    short_id: "s2".to_string(),
                    agent_id: "hunter-2".to_string(),
                    intent: "Conflicting edit".to_string(),
                    role: Some("hunter".to_string()),
                    scope_dirs: Vec::new(),
                },
            )
            .expect("provision conflict");
        fs::write(repo.join("shared.txt"), "main-line\nbeta\n").unwrap();
        fs::write(prov2.worktree_path.join("shared.txt"), "worker-line\nbeta\n").unwrap();

        let err = backend
            .land_subagent_into_current(
                &repo,
                &prov2.worktree_path,
                prov2.tx_id.as_deref(),
                "hunter-2",
                "share",
                true,
            )
            .expect_err("conflict must fail");
        assert!(
            err.to_ascii_lowercase().contains("conflict"),
            "expected conflict error for {:?}, got: {err}",
            kind
        );
        assert!(prov2.worktree_path.join("shared.txt").is_file());
        assert_eq!(
            fs::read_to_string(repo.join("shared.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "main-line\nbeta\n"
        );
    }
}

#[test]
fn kite_space_backend_integration_ref_commit_and_peer_awareness() {
    let (repo, _guard) = init_temp_repo("kitespace-integ");
    // Dirty main checkout must stay untouched during ref-commit integration.
    fs::write(repo.join("README.md"), "dirty main\n").unwrap();

    let backend = backend_for_kind(WorkspaceBackendKind::KiteSpace);
    let m1 = backend
        .provision(
            &repo,
            ProvisionScope::Mandate {
                mandate_id: "m-1".to_string(),
                slug: "slice-a".to_string(),
            },
        )
        .unwrap();
    let m2 = backend
        .provision(
            &repo,
            ProvisionScope::Mandate {
                mandate_id: "m-2".to_string(),
                slug: "slice-b".to_string(),
            },
        )
        .unwrap();
    let tx1 = m1.tx_id.as_deref().unwrap();
    let tx2 = m2.tx_id.as_deref().unwrap();

    // Peer Awareness Levels 0-2
    backend
        .claim(&repo, tx1, "path", "shared.txt", "write", Some("editing".into()))
        .unwrap();
    fs::write(m1.worktree_path.join("slice_a.txt"), "from a\n").unwrap();
    fs::write(m2.worktree_path.join("slice_b.txt"), "from b\n").unwrap();
    backend.sync_peer(&repo, tx1, &["pub fn slice_a()".into()]).unwrap();

    let radar = backend.radar(&repo, Some(tx2), None, Some(220)).unwrap();
    assert_eq!(radar.peers.len(), 1);
    assert!(radar.estimated_tokens <= 220);

    let inspected = backend
        .inspect_peer(&repo, tx1, "file", Some("slice_a.txt"), Some(1), Some(1), None, true, None)
        .unwrap();
    assert!(inspected.content.contains("from a"));

    assert!(backend
        .inspect_peer(&repo, tx1, "file", Some("../README.md"), None, None, None, false, None)
        .is_err());

    let overlap = backend
        .check_overlap(&repo, tx2, &["shared.txt".to_string()], true)
        .unwrap();
    assert_eq!(overlap["severity"], "conflict_likely");

    // Atomic ref-commit landing of both parallel mandates onto kite/integration.
    let res1 = backend.land_into_integration(&repo, "m-1", tx1, &[]).unwrap();
    assert!(res1.merged);
    assert!(res1.merge_commit_sha.is_some());

    let res2 = backend.land_into_integration(&repo, "m-2", tx2, &[]).unwrap();
    assert!(res2.merged);

    // Main checkout remained untouched.
    assert_eq!(
        fs::read_to_string(repo.join("README.md"))
            .unwrap()
            .replace("\r\n", "\n"),
        "dirty main\n"
    );
    assert!(!repo.join("slice_a.txt").exists());
    assert!(!repo.join("slice_b.txt").exists());
}

#[test]
fn swarm_peer_cli_parsing_mcp_dispatch_and_thread_env_propagation() {
    use crate::dispatch::cli::{parse_args, Command, SwarmCommand};

    let owned = |slice: &[&str]| slice.iter().map(|s| s.to_string()).collect::<Vec<_>>();

    let radar = parse_args(&owned(&[
        "kite",
        "dispatch",
        "swarm",
        "radar",
        "--since-seq",
        "7",
        "--max-tokens",
        "200",
        "--json",
    ]))
    .expect("parse radar");
    assert_eq!(
        radar,
        Command::Swarm(SwarmCommand::Radar {
            since_seq: Some(7),
            max_tokens: Some(200),
            json: true,
        })
    );

    let claim = parse_args(&owned(&[
        "kite",
        "dispatch",
        "swarm",
        "claim",
        "--path",
        "src/auth.rs",
        "--mode",
        "write",
        "--tx-id",
        "tx-123",
    ]))
    .expect("parse claim");
    assert_eq!(
        claim,
        Command::Swarm(SwarmCommand::Claim {
            kind: "path".to_string(),
            target: "src/auth.rs".to_string(),
            mode: "write".to_string(),
            note: None,
            tx_id: Some("tx-123".to_string()),
        })
    );

    let inspect = parse_args(&owned(&[
        "kite",
        "dispatch",
        "swarm",
        "inspect-peer",
        "--tx-id",
        "tx-123",
        "--file",
        "src/auth.rs",
        "--start-line",
        "1",
        "--end-line",
        "25",
    ]))
    .expect("parse inspect-peer");
    assert_eq!(
        inspect,
        Command::Swarm(SwarmCommand::InspectPeer {
            tx_id: "tx-123".to_string(),
            mode: "file".to_string(),
            file: Some("src/auth.rs".to_string()),
            start_line: Some(1),
            end_line: Some(25),
            max_bytes: None,
        })
    );

    let overlap = parse_args(&owned(&[
        "kite",
        "dispatch",
        "swarm",
        "check-overlap",
        "--tx-id",
        "tx-123",
        "--paths",
        "src/a.rs,src/b.rs",
        "--pre-land",
    ]))
    .expect("parse check-overlap");
    assert_eq!(
        overlap,
        Command::Swarm(SwarmCommand::CheckOverlap {
            tx_id: Some("tx-123".to_string()),
            paths: vec!["src/a.rs".to_string(), "src/b.rs".to_string()],
            pre_land: true,
        })
    );

    // Thread workspace env propagation respects pre-existing overrides.
    let mut env = vec![("CARGO_TARGET_DIR".to_string(), "/override/target".to_string())];
    let thread = serde_json::json!({
        "workspaceEnv": {
            "CARGO_TARGET_DIR": "/default/target",
            "KITE_SPACE_TX_ID": "tx-abc",
            "KITE_SPACE_STATE_DIR": "/repo/.git/kite-space"
        }
    });
    append_thread_workspace_env(&mut env, &thread);
    assert_eq!(
        env.iter().find(|(k, _)| k == "CARGO_TARGET_DIR").map(|(_, v)| v.as_str()),
        Some("/override/target")
    );
    assert_eq!(
        env.iter().find(|(k, _)| k == "KITE_SPACE_TX_ID").map(|(_, v)| v.as_str()),
        Some("tx-abc")
    );

    // MCP schema exposes peer awareness actions on kite_swarm.
    let tools_req = serde_json::json!({
        "jsonrpc": "2.0",
        "id": 99,
        "method": "tools/list",
        "params": {}
    });
    let resp = crate::dispatch::mcp::handle_jsonrpc_message(&tools_req, &|_| (0, String::new()))
        .expect("tools/list response");
    let swarm_tool = resp["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["name"] == "kite_swarm")
        .expect("kite_swarm schema");
    let actions = swarm_tool["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap();
    for expected in ["radar", "claim", "inspect_peer", "check_overlap"] {
        assert!(
            actions.iter().any(|v| v == expected),
            "expected kite_swarm action '{expected}'"
        );
    }
}
