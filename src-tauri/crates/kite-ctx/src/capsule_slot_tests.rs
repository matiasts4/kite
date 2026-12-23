//! Multi-slot regression tests for Base+Overlay `GraphPool`, canonical logical
//! `repo_key` epistemic inheritance, and `.kite-space` indexing exclusion.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use super::{compile_context_capsule, CapsuleRequest};
use crate::epistemic::logical_repo_key_for;
use crate::graph_pool::{GraphPool, ENV_GRAPH_CACHE_DIR};
use crate::hidden_command;
use crate::ContextEngine;

fn git(dir: &Path, args: &[&str]) {
    let out = hidden_command("git")
        .current_dir(dir)
        .args(args)
        .output()
        .expect("git command failed to spawn");
    assert!(
        out.status.success(),
        "git {:?} failed in {}: {}",
        args,
        dir.display(),
        String::from_utf8_lossy(&out.stderr)
    );
}

fn setup_repo_with_five_slots() -> (tempfile::TempDir, tempfile::TempDir, PathBuf, Vec<PathBuf>) {
    let cache_dir = tempfile::tempdir().unwrap();
    let root_tmp = tempfile::tempdir().unwrap();
    let main_repo = root_tmp.path().join("main");
    std::fs::create_dir_all(main_repo.join("src")).unwrap();

    std::fs::write(
        main_repo.join("src/shared.rs"),
        "pub fn shared_compute(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    k\n}\n",
    )
    .unwrap();
    std::fs::write(
        main_repo.join("src/worker_target.rs"),
        "pub fn target_calc(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    k\n}\n",
    )
    .unwrap();

    git(&main_repo, &["init", "-b", "main"]);
    git(&main_repo, &["config", "user.email", "kite-test@example.com"]);
    git(&main_repo, &["config", "user.name", "Kite Test"]);
    git(&main_repo, &["add", "."]);
    git(&main_repo, &["commit", "-m", "initial"]);

    let slots_dir = root_tmp.path().join("slots");
    std::fs::create_dir_all(&slots_dir).unwrap();
    let mut slots = Vec::with_capacity(5);
    for i in 1..=5 {
        let slot_path = slots_dir.join(format!("slot-{i}"));
        let slot_str = slot_path.to_string_lossy().to_string();
        let branch = format!("slot-{i}");
        git(&main_repo, &["worktree", "add", "-b", &branch, &slot_str]);
        slots.push(slot_path);
    }

    (cache_dir, root_tmp, main_repo, slots)
}

#[test]
fn main_and_five_slots_share_single_base_graph_without_eviction() {
    let (cache_dir, _tmp, main_repo, slots) = setup_repo_with_five_slots();
    let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
    std::env::set_var(ENV_GRAPH_CACHE_DIR, cache_dir.path());

    // Pool cap of 4 is smaller than 6 directories (main + 5 slots).
    // With canonical common-dir keying they must share 1 Base CodeGraph with zero evictions.
    let pool = GraphPool::new(4);
    let base_arc = pool.get_or_open(&main_repo).unwrap();

    for slot in &slots {
        let slot_base_arc = pool.get_or_open(slot).unwrap();
        assert!(
            Arc::ptr_eq(&base_arc, &slot_base_arc),
            "slot {} should share the main Base CodeGraph",
            slot.display()
        );
    }

    let stats = pool.pool_stats();
    assert_eq!(stats.len(), 1, "expected 1 shared Base graph entry");
    assert_eq!(pool.eviction_count(), 0, "expected zero LRU evictions");

    // Edit a file only inside slot-1 and verify Base graph and slot-2 remain untouched.
    let slot1 = &slots[0];
    let slot2 = &slots[1];
    std::fs::write(
        slot1.join("src/worker_target.rs"),
        "pub fn target_calc_slot1_only(x: i32) -> i32 {\n    x + 99\n}\n",
    )
    .unwrap();
    let changed = pool.notify_file_changed(slot1, "src/worker_target.rs").unwrap();
    assert!(changed);

    let v1 = pool.get_or_open_view(slot1).unwrap();
    let v2 = pool.get_or_open_view(slot2).unwrap();
    let vm = pool.get_or_open_view(&main_repo).unwrap();

    assert!(
        v1.search_symbols("target_calc_slot1_only", 5)
            .iter()
            .any(|h| h.name == "target_calc_slot1_only"),
        "slot-1 overlay view must reflect its local edit"
    );
    assert!(
        !v2.search_symbols("target_calc_slot1_only", 5)
            .iter()
            .any(|h| h.name == "target_calc_slot1_only"),
        "slot-2 view must NOT see slot-1's local edit"
    );
    assert!(
        !vm.search_symbols("target_calc_slot1_only", 5)
            .iter()
            .any(|h| h.name == "target_calc_slot1_only"),
        "main repo Base graph must NOT be mutated by slot-1's edit"
    );
    assert!(
        v2.file_symbols("src/worker_target.rs")
            .iter()
            .any(|h| h.name == "target_calc"),
        "slot-2 must still see untouched Base symbol target_calc"
    );

    let stats_after = pool.pool_stats();
    assert_eq!(stats_after.len(), 1);
    assert!(stats_after[0].overlay_files >= 1);

    match old_env {
        Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
        None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
    }
}

#[test]
fn parent_and_sibling_slots_inherit_seen_stubs_and_diff_edited_symbols() {
    let (cache_dir, _tmp, main_repo, slots) = setup_repo_with_five_slots();
    let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
    std::env::set_var(ENV_GRAPH_CACHE_DIR, cache_dir.path());

    let main_key = logical_repo_key_for(&main_repo);
    for slot in &slots {
        assert_eq!(
            logical_repo_key_for(slot),
            main_key,
            "slot {} must share logical repo_key with main repo",
            slot.display()
        );
    }

    let engine = ContextEngine::open_in_memory().unwrap();
    let pool = GraphPool::new(4);

    // Parent session on main repo reads both symbols.
    let parent_res = compile_context_capsule(
        Some(&engine),
        &pool,
        &CapsuleRequest {
            cwd: main_repo.to_string_lossy().to_string(),
            query: "shared_compute".into(),
            symbols: Some(vec!["target_calc".into()]),
            files: None,
            budget_tokens: Some(2000),
            session_id: Some("parent-main".into()),
            parent_session_id: None,
            swarm_id: Some("swarm-b2".into()),
            include_tests: Some(false),
            include_git_diff: Some(false),
            fresh: Some(false),
        },
    )
    .unwrap();
    assert!(parent_res.focal_count >= 2);
    assert_eq!(parent_res.stubbed_count, 0);

    // Sibling slot-1 leaves shared_compute untouched -> inherits [Seen, unchanged] stub.
    let slot1 = &slots[0];
    let slot1_unchanged = compile_context_capsule(
        Some(&engine),
        &pool,
        &CapsuleRequest {
            cwd: slot1.to_string_lossy().to_string(),
            query: "shared_compute".into(),
            symbols: None,
            files: None,
            budget_tokens: Some(2000),
            session_id: Some("worker-slot-1".into()),
            parent_session_id: Some("parent-main".into()),
            swarm_id: Some("swarm-b2".into()),
            include_tests: Some(false),
            include_git_diff: Some(false),
            fresh: Some(false),
        },
    )
    .unwrap();
    assert!(
        slot1_unchanged.stubbed_count >= 1,
        "slot-1 should inherit [Seen, unchanged] stub from parent/swarm: {}",
        slot1_unchanged.text
    );
    assert!(slot1_unchanged.text.contains("[Seen, unchanged:"));

    // Slot-2 edits target_calc -> emits a symbol-level diff against parent's seen body.
    let slot2 = &slots[1];
    std::fs::write(
        slot2.join("src/worker_target.rs"),
        "pub fn target_calc(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 99;\n    let d = c * 4;\n    let e = d + 5;\n    let f = e + 6;\n    let g = f * 2;\n    let h = g + 7;\n    let i = h + 8;\n    let j = i + 9;\n    let k = j + 10;\n    k\n}\n",
    )
    .unwrap();
    pool.notify_file_changed(slot2, "src/worker_target.rs").unwrap();

    let slot2_diff = compile_context_capsule(
        Some(&engine),
        &pool,
        &CapsuleRequest {
            cwd: slot2.to_string_lossy().to_string(),
            query: "target_calc".into(),
            symbols: None,
            files: None,
            budget_tokens: Some(2000),
            session_id: Some("worker-slot-2".into()),
            parent_session_id: Some("parent-main".into()),
            swarm_id: Some("swarm-b2".into()),
            include_tests: Some(false),
            include_git_diff: Some(false),
            fresh: Some(false),
        },
    )
    .unwrap();
    assert!(
        slot2_diff.diffed_count >= 1,
        "slot-2 should emit symbol-level diff for edited target_calc: {}",
        slot2_diff.text
    );
    assert!(slot2_diff.text.contains("+     let c = b + 99;"));

    // Slot-3 (untouched) still inherits [Seen, unchanged] for target_calc.
    let slot3 = &slots[2];
    let slot3_unchanged = compile_context_capsule(
        Some(&engine),
        &pool,
        &CapsuleRequest {
            cwd: slot3.to_string_lossy().to_string(),
            query: "target_calc".into(),
            symbols: None,
            files: None,
            budget_tokens: Some(2000),
            session_id: Some("worker-slot-3".into()),
            parent_session_id: Some("parent-main".into()),
            swarm_id: Some("swarm-b2".into()),
            include_tests: Some(false),
            include_git_diff: Some(false),
            fresh: Some(false),
        },
    )
    .unwrap();
    assert!(
        slot3_unchanged.stubbed_count >= 1,
        "slot-3 should still inherit [Seen, unchanged] for untouched target_calc"
    );

    match old_env {
        Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
        None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
    }
}

#[test]
fn kite_space_directory_is_skipped_during_indexing() {
    assert!(kite_graph::should_skip_dir(".kite-space"));

    let ws = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(ws.path().join("src")).unwrap();
    std::fs::create_dir_all(ws.path().join(".kite-space/slots/slot-1/src")).unwrap();
    std::fs::write(ws.path().join("src/real.rs"), "pub fn real_fn() {}\n").unwrap();
    std::fs::write(
        ws.path().join(".kite-space/slots/slot-1/src/shadow.rs"),
        "pub fn shadow_fn() {}\n",
    )
    .unwrap();

    let files = kite_graph::collect_workspace_files(ws.path());
    let rels: Vec<&str> = files.iter().map(|(r, _, _, _)| r.as_str()).collect();
    assert!(rels.contains(&"src/real.rs"));
    assert!(
        !rels.iter().any(|r| r.contains(".kite-space")),
        "expected .kite-space files to be excluded, got {rels:?}"
    );
}
