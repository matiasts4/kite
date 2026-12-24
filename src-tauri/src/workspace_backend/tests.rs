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
    let cleanup_default = swarm_tool["inputSchema"]["properties"]["cleanup"]["default"]
        .as_bool();
    assert_eq!(
        cleanup_default,
        Some(true),
        "kite_swarm merge cleanup must default to true"
    );
}

#[test]
fn kite_space_warm_pool_recycling_dirty_protection_and_maintenance() {
    let (repo, _guard) = init_temp_repo("kitespace-lifecycle");
    let backend = backend_for_kind(WorkspaceBackendKind::KiteSpace);

    // 1. Pre-warm 2 slots and verify subsequent provision reuses a warm slot.
    let warmed = backend.pool_warm(&repo, 2).expect("pool_warm");
    assert_eq!(warmed["warmedCount"], 2);
    assert_eq!(warmed["poolStatus"]["warm"], 2);

    let clean_prov = backend
        .provision(
            &repo,
            ProvisionScope::Subagent {
                mode: "share".to_string(),
                short_id: "clean1".to_string(),
                agent_id: "worker-clean".to_string(),
                intent: "Read-only check".to_string(),
                role: Some("tracker".to_string()),
                scope_dirs: Vec::new(),
            },
        )
        .expect("provision clean");
    assert!(clean_prov.reused_existing, "expected warm slot reuse");
    let clean_tx = clean_prov.tx_id.as_deref().unwrap();

    // 2. Releasing a clean slot immediately recycles it back to warm.
    let rel_clean = KITE_SPACE_BACKEND
        .release_or_mark_dirty(
            Some(&repo),
            &clean_prov.worktree_path,
            Some(clean_tx),
            "share",
            false,
        )
        .expect("release clean");
    assert_eq!(rel_clean, WorkspaceReleaseOutcome::Recycled);
    let eng = kite_space_core::KiteSpaceEngine::open(&repo).unwrap();
    assert_eq!(eng.pool_status().unwrap().warm, 2);
    assert_eq!(eng.pool_status().unwrap().leased, 0);

    // 3. Releasing a dirty unmerged slot preserves edits and marks slot Dirty.
    let dirty_prov = backend
        .provision(
            &repo,
            ProvisionScope::Subagent {
                mode: "share".to_string(),
                short_id: "dirty1".to_string(),
                agent_id: "worker-dirty".to_string(),
                intent: "Unsaved feature".to_string(),
                role: Some("hunter".to_string()),
                scope_dirs: Vec::new(),
            },
        )
        .expect("provision dirty");
    assert!(dirty_prov.reused_existing);
    let dirty_tx = dirty_prov.tx_id.as_deref().unwrap();
    fs::write(dirty_prov.worktree_path.join("precious.txt"), "do not lose\n").unwrap();

    let rel_dirty = KITE_SPACE_BACKEND
        .release_or_mark_dirty(
            Some(&repo),
            &dirty_prov.worktree_path,
            Some(dirty_tx),
            "share",
            false,
        )
        .expect("preserve dirty");
    assert_eq!(rel_dirty, WorkspaceReleaseOutcome::DirtyPreserved);
    assert!(dirty_prov.worktree_path.join("precious.txt").is_file());
    let st_after_dirty = eng.pool_status().unwrap();
    assert_eq!(st_after_dirty.dirty, 1);
    let dirty_rec = eng.get_transaction(dirty_tx).unwrap();
    assert!(dirty_rec.touched_files.contains(&"precious.txt".to_string()));

    // 4. Landing with cleanup=false keeps slot, then subsequent kill/release recycles the already-landed slot!
    let landed_keep = backend
        .land_subagent_into_current(
            &repo,
            &dirty_prov.worktree_path,
            Some(dirty_tx),
            "worker-dirty",
            "share",
            false,
        )
        .expect("land keep_slot");
    assert!(!landed_keep.cleaned_up);
    assert_eq!(
        fs::read_to_string(repo.join("precious.txt"))
            .unwrap()
            .replace("\r\n", "\n"),
        "do not lose\n"
    );
    let rel_landed = KITE_SPACE_BACKEND
        .release_or_mark_dirty(
            Some(&repo),
            &dirty_prov.worktree_path,
            Some(dirty_tx),
            "share",
            false,
        )
        .expect("recycle already-landed slot");
    assert_eq!(rel_landed, WorkspaceReleaseOutcome::Recycled);
    assert_eq!(eng.pool_status().unwrap().warm, 2);
    assert_eq!(eng.pool_status().unwrap().dirty, 0);

    // 5. Maintenance helper keeps warm pool topped up safely.
    let maint = run_safe_pool_maintenance(&repo, DEFAULT_WARM_POOL_TARGET).expect("maintenance");
    assert_eq!(maint["poolStatus"]["warm"], 2);
}

#[test]
fn auto_sync_peer_and_post_breakpoint_radar_injection_for_threads() {
    let (repo, _guard) = init_temp_repo("kitespace-autosync");
    fs::create_dir_all(repo.join("src")).unwrap();
    fs::write(
        repo.join("src/api.rs"),
        "pub fn greet(name: &str) -> String { name.to_string() }\n",
    )
    .unwrap();
    assert!(crate::git::run_git(&repo, &["add", "."]).unwrap().status.success());
    assert!(
        crate::git::run_git(&repo, &["commit", "-m", "feat: add api"])
            .unwrap()
            .status
            .success()
    );

    let backend = backend_for_kind(WorkspaceBackendKind::KiteSpace);
    let p1 = backend
        .provision(
            &repo,
            ProvisionScope::Subagent {
                mode: "share".to_string(),
                short_id: "sync1".to_string(),
                agent_id: "worker-a".to_string(),
                intent: "Change greet signature".to_string(),
                role: Some("backend".to_string()),
                scope_dirs: Vec::new(),
            },
        )
        .unwrap();
    let p2 = backend
        .provision(
            &repo,
            ProvisionScope::Subagent {
                mode: "share".to_string(),
                short_id: "sync2".to_string(),
                agent_id: "worker-b".to_string(),
                intent: "Consume greet".to_string(),
                role: Some("frontend".to_string()),
                scope_dirs: Vec::new(),
            },
        )
        .unwrap();

    fs::write(
        p1.worktree_path.join("src/api.rs"),
        "pub fn greet(name: &str, loud: bool) -> String { format!(\"{name}:{loud}\") }\n",
    )
    .unwrap();

    let tid1 = format!("test-sync-a-{}", Uuid::new_v4().simple());
    let tid2 = format!("test-sync-b-{}", Uuid::new_v4().simple());
    {
        let mut all = threads().lock().unwrap();
        all.push(serde_json::json!({
            "id": tid1,
            "workspaceBackend": "kite_space",
            "workspaceTxId": p1.tx_id,
            "worktreePath": p1.worktree_path.to_string_lossy(),
            "workspaceMode": "share",
        }));
        all.push(serde_json::json!({
            "id": tid2,
            "workspaceBackend": "kite_space",
            "workspaceTxId": p2.tx_id,
            "worktreePath": p2.worktree_path.to_string_lossy(),
            "workspaceMode": "share",
        }));
    }

    assert!(try_auto_sync_peer_for_thread(&tid1));
    let eng = kite_space_core::KiteSpaceEngine::open(&repo).unwrap();
    let rec1 = eng.get_transaction(p1.tx_id.as_deref().unwrap()).unwrap();
    assert!(rec1.touched_files.contains(&"src/api.rs".to_string()));
    assert!(
        rec1.public_deltas
            .iter()
            .any(|d| d.contains("src/api.rs::greet")),
        "expected semantic public_deltas to auto-populate, got: {:?}",
        rec1.public_deltas
    );

    let mut prompt = "[Wakeup] continue work".to_string();
    assert!(append_ambient_peer_radar_for_thread(&mut prompt, &tid2, Some(&repo)));
    assert!(prompt.starts_with("[Wakeup] continue work"));
    assert!(prompt.contains("## Active Peer Radar (KiteSpace Level 0)"));
    assert!(prompt.contains("worker-a"));
    // Idempotent: calling twice never duplicates the radar tail.
    assert!(!append_ambient_peer_radar_for_thread(&mut prompt, &tid2, Some(&repo)));

    if let Ok(mut all) = threads().lock() {
        all.retain(|t| {
            let id = t.get("id").and_then(Value::as_str);
            id != Some(tid1.as_str()) && id != Some(tid2.as_str())
        });
    }
}
