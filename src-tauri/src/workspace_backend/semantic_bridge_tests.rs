use super::semantic_bridge::{
    inspect_file_with_epistemic, try_epistemic_inspect_file, viewer_scope_to_epistemic,
};
use super::{KiteSpaceWorkspaceBackend, PeerInspectViewerScope, WorkspaceBackend};
use crate::hidden_exec::hidden_command;
use kite_ctx::epistemic::{logical_repo_key_for, EpistemicScope, EpistemicStore};
use kite_ctx::store::ContextStore;
use kite_space_core::types::{BeginRequest, DepsPolicy};
use kite_space_core::KiteSpaceEngine;
use serde_json::Value;
use std::path::{Path, PathBuf};
use uuid::Uuid;

struct TempRepoGuard(PathBuf);

impl TempRepoGuard {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("kite-semantic-bridge-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp repo dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempRepoGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn init_rust_repo() -> TempRepoGuard {
    let repo = TempRepoGuard::new();
    let run = |args: &[&str]| {
        let out = hidden_command("git")
            .current_dir(repo.path())
            .args(args)
            .output()
            .expect("git");
        assert!(
            out.status.success(),
            "git {args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.name", "Test"]);
    run(&["config", "user.email", "test@example.com"]);
    std::fs::create_dir_all(repo.path().join("src")).expect("mkdir src");
    std::fs::write(
        repo.path().join("src/file_a.rs"),
        "pub fn compute_total(price: i32) -> i32 {\n    price + 1\n}\n",
    )
    .expect("write file_a");
    std::fs::write(
        repo.path().join("src/file_b.rs"),
        "use crate::file_a::compute_total;\n\npub fn render_invoice(price: i32) -> i32 {\n    compute_total(price)\n}\n",
    )
    .expect("write file_b");
    run(&["add", "."]);
    run(&["commit", "-m", "init"]);
    repo
}

#[test]
fn sync_peer_populates_public_deltas_and_check_overlap_flags_semantic_conflict() {
    let repo = init_rust_repo();
    let engine = KiteSpaceEngine::open(repo.path()).expect("open engine");
    let backend = KiteSpaceWorkspaceBackend;

    let worker_a = engine
        .begin(BeginRequest {
            agent_id: "worker-a".to_string(),
            intent: "change compute_total signature".to_string(),
            role: Some("backend".to_string()),
            base_ref: None,
            target_ref: None,
            scope: Vec::new(),
            strategy: None,
            deps: DepsPolicy::None,
        })
        .expect("begin worker_a");
    let worker_b = engine
        .begin(BeginRequest {
            agent_id: "worker-b".to_string(),
            intent: "update render_invoice caller".to_string(),
            role: Some("backend".to_string()),
            base_ref: None,
            target_ref: None,
            scope: Vec::new(),
            strategy: None,
            deps: DepsPolicy::None,
        })
        .expect("begin worker_b");

    // Worker A alters exported signature in file_a.rs.
    let slot_a = PathBuf::from(&worker_a.workspace_path);
    std::fs::write(
        slot_a.join("src/file_a.rs"),
        "pub fn compute_total(price: i32, tax: i32) -> i32 {\n    price + tax\n}\n",
    )
    .expect("edit file_a in slot A");

    // Worker B edits caller in file_b.rs.
    let slot_b = PathBuf::from(&worker_b.workspace_path);
    std::fs::write(
        slot_b.join("src/file_b.rs"),
        "use crate::file_a::compute_total;\n\npub fn render_invoice(price: i32) -> i32 {\n    let subtotal = compute_total(price);\n    subtotal * 2\n}\n",
    )
    .expect("edit file_b in slot B");

    // Sync Worker A with empty caller-supplied deltas -> publicDeltas auto-populates.
    let sync_a = backend
        .sync_peer(repo.path(), &worker_a.tx.tx_id, &[])
        .expect("sync worker_a");
    let pub_deltas = sync_a
        .get("publicDeltas")
        .and_then(Value::as_array)
        .expect("publicDeltas array");
    assert!(
        pub_deltas
            .iter()
            .filter_map(Value::as_str)
            .any(|d| d == "pub sig changed: src/file_a.rs::compute_total"),
        "expected automatic public delta in sync_peer: {sync_a}"
    );

    // Sync Worker B and verify overlap check flags cross-file semantic conflict.
    let _ = backend
        .sync_peer(repo.path(), &worker_b.tx.tx_id, &[])
        .expect("sync worker_b");
    let overlap_b = backend
        .check_overlap(repo.path(), &worker_b.tx.tx_id, &[], false)
        .expect("check_overlap worker_b");
    let symbol_conflicts = overlap_b
        .get("symbolConflicts")
        .and_then(Value::as_array)
        .expect("symbolConflicts array");
    assert!(
        symbol_conflicts.iter().filter_map(Value::as_str).any(|c| {
            c.contains("src/file_a.rs::compute_total") && c.contains("src/file_b.rs")
        }),
        "expected semantic contract conflict for compute_total caller: {overlap_b}"
    );
    assert_eq!(
        overlap_b.get("severity").and_then(Value::as_str),
        Some("conflict_likely")
    );

    let _ = engine.abort(&worker_a.tx.tx_id, true);
    let _ = engine.abort(&worker_b.tx.tx_id, true);
}

#[test]
fn epistemic_inspect_emits_unchanged_stub_then_symbol_diff() {
    let store = ContextStore::open_in_memory().expect("in-memory context store");
    let epistemic = EpistemicStore::new(store);
    let scope = EpistemicScope::session("peer-inspect:tx-demo");

    let v1 = "pub fn compute(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    let m = k + 11;\n    let n = m + 12;\n    n\n}\n";
    let first = inspect_file_with_epistemic(
        &epistemic,
        &scope,
        "repo:demo",
        "src/math.rs",
        v1.as_bytes(),
        None,
        None,
    )
    .expect("first epistemic inspect");
    assert!(first.contains("pub fn compute"), "expected full body first: {first}");

    let second = inspect_file_with_epistemic(
        &epistemic,
        &scope,
        "repo:demo",
        "src/math.rs",
        v1.as_bytes(),
        None,
        None,
    )
    .expect("second epistemic inspect");
    assert!(
        second.contains("[Seen, unchanged:"),
        "expected unchanged stub on second inspect: {second}"
    );

    let v2 = "pub fn compute(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 99;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    let m = k + 11;\n    let n = m + 12;\n    n\n}\n";
    let third = inspect_file_with_epistemic(
        &epistemic,
        &scope,
        "repo:demo",
        "src/math.rs",
        v2.as_bytes(),
        None,
        None,
    )
    .expect("third epistemic inspect");
    assert!(
        third.contains("[Diff:") && third.contains("+     let c = b + 99;"),
        "expected symbol diff on edited inspect: {third}"
    );
}

#[test]
fn epistemic_peer_inspect_shares_caller_repo_key_and_isolates_workers() {
    let repo = init_rust_repo();
    let engine = KiteSpaceEngine::open(repo.path()).expect("open engine");
    let worker_a = engine
        .begin(BeginRequest {
            agent_id: "worker-a".to_string(),
            intent: "modify compute_total".to_string(),
            role: Some("backend".to_string()),
            base_ref: None,
            target_ref: None,
            scope: Vec::new(),
            strategy: None,
            deps: DepsPolicy::None,
        })
        .expect("begin worker_a");

    // Anonymous callers (no viewer scope) never write to a shared target-keyed ledger.
    assert!(viewer_scope_to_epistemic(None).is_none());
    assert!(try_epistemic_inspect_file(
        &engine,
        &worker_a.tx.tx_id,
        "src/file_a.rs",
        None,
        None,
        None,
    )
    .is_none());

    let store = ContextStore::open_in_memory().expect("in-memory store");
    let epistemic = EpistemicStore::new(store);
    let repo_key = logical_repo_key_for(engine.repo_root());
    assert!(
        !repo_key.starts_with("repo:"),
        "logical_repo_key_for must match kite-ctx capsule repo_key format: {repo_key}"
    );

    let v1 = "pub fn helper(v: i32) -> i32 {\n    v + 1\n}\n\npub fn compute_total(price: i32) -> i32 {\n    let a = price + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    let m = k + 11;\n    let n = m + 12;\n    n\n}\n";
    let v2 = v1.replace("let c = b + 3;", "let c = b + 99;");

    // Parent coordinator previously read v1 through kite-ctx under the canonical logical repo_key.
    let parent_scope = EpistemicScope::session("coord-1").with_swarm(Some("swarm-1".to_string()));
    let parent_first = inspect_file_with_epistemic(
        &epistemic,
        &parent_scope,
        &repo_key,
        "src/file_a.rs",
        v1.as_bytes(),
        None,
        None,
    )
    .expect("parent read");
    assert!(parent_first.contains("pub fn helper"));

    // Worker B inherits from parent coord-1 -> gets unchanged stub for helper and compact diff for compute_total.
    let worker_b_scope = viewer_scope_to_epistemic(Some(&PeerInspectViewerScope {
        session_id: Some("worker-b".to_string()),
        parent_session_id: Some("coord-1".to_string()),
        swarm_id: Some("swarm-1".to_string()),
    }))
    .expect("worker_b scope");
    let worker_b_view = inspect_file_with_epistemic(
        &epistemic,
        &worker_b_scope,
        &repo_key,
        "src/file_a.rs",
        v2.as_bytes(),
        None,
        None,
    )
    .expect("worker_b inspect");
    assert!(
        worker_b_view.contains("[Seen, unchanged:") && worker_b_view.contains("helper"),
        "expected Worker B to inherit unchanged stub from parent session: {worker_b_view}"
    );
    assert!(
        worker_b_view.contains("[Diff:") && worker_b_view.contains("+     let c = b + 99;"),
        "expected Worker B to receive compact symbol diff: {worker_b_view}"
    );

    // Unrelated Worker C inspecting the same peer tx must NEVER collide with Worker B's seen ledger.
    let worker_c_scope = viewer_scope_to_epistemic(Some(&PeerInspectViewerScope {
        session_id: Some("worker-c".to_string()),
        parent_session_id: None,
        swarm_id: None,
    }))
    .expect("worker_c scope");
    let worker_c_view = inspect_file_with_epistemic(
        &epistemic,
        &worker_c_scope,
        &repo_key,
        "src/file_a.rs",
        v2.as_bytes(),
        None,
        None,
    )
    .expect("worker_c inspect");
    assert!(
        !worker_c_view.contains("[Seen, unchanged:"),
        "Worker C must not receive unchanged stubs from Worker B's inspection: {worker_c_view}"
    );
    assert!(worker_c_view.contains("pub fn helper") && worker_c_view.contains("let c = b + 99;"));

    let _ = engine.abort(&worker_a.tx.tx_id, true);
}
