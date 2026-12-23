//! Multi-slot / git-worktree hermetic closure soundness regression tests (B1 / S1).

use std::path::Path;
use std::process::Stdio;

use super::*;
use crate::graph_pool::ENV_GRAPH_CACHE_DIR;

struct SlotTestEnvGuard {
    _tmp: tempfile::TempDir,
    prev: Option<String>,
}

impl SlotTestEnvGuard {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let prev = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, tmp.path());
        Self { _tmp: tmp, prev }
    }
}

impl Drop for SlotTestEnvGuard {
    fn drop(&mut self) {
        match self.prev.take() {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
    }
}

fn run_git(dir: &Path, args: &[&str]) {
    let status = crate::hidden_command("git")
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {:?} failed in {}", args, dir.display());
}

fn init_main_repo_with_slot() -> (tempfile::TempDir, tempfile::TempDir, PathBuf) {
    let main_repo = tempfile::tempdir().unwrap();
    let root = main_repo.path();
    run_git(root, &["init"]);
    run_git(root, &["config", "core.autocrlf", "false"]);
    run_git(root, &["config", "user.name", "Kite Test"]);
    run_git(root, &["config", "user.email", "kite-test@example.com"]);

    std::fs::create_dir_all(root.join("crates/app/src")).unwrap();
    std::fs::create_dir_all(root.join("crates/untouched/src")).unwrap();
    std::fs::write(
        root.join("Cargo.toml"),
        "[workspace]\nmembers = [\"crates/*\"]\n",
    )
    .unwrap();
    std::fs::write(
        root.join("crates/app/Cargo.toml"),
        "[package]\nname = \"app\"\nversion = \"0.1.0\"\n",
    )
    .unwrap();
    std::fs::write(
        root.join("crates/app/src/lib.rs"),
        "pub fn app_fn() -> i32 { 1 }\n",
    )
    .unwrap();
    std::fs::write(
        root.join("crates/untouched/Cargo.toml"),
        "[package]\nname = \"untouched\"\nversion = \"0.1.0\"\n",
    )
    .unwrap();
    std::fs::write(
        root.join("crates/untouched/src/lib.rs"),
        "pub fn untouched_fn() -> i32 { 42 }\n",
    )
    .unwrap();

    run_git(root, &["add", "."]);
    run_git(root, &["commit", "-m", "init"]);

    let wt_parent = tempfile::tempdir().unwrap();
    let slot_path = wt_parent.path().join("slot-a");
    run_git(
        root,
        &["worktree", "add", "-b", "slot-a", slot_path.to_str().unwrap()],
    );
    (main_repo, wt_parent, slot_path)
}

#[test]
fn resolve_eval_root_separates_slot_from_common_repo_root() {
    let (main_repo, _wt_parent, slot_path) = init_main_repo_with_slot();
    let main_eval = resolve_eval_root(&main_repo.path().join("crates/app"));
    let slot_eval = resolve_eval_root(&slot_path.join("crates/app"));
    let expected_main = crate::shared_ctx::canonical_workspace_root(main_repo.path());
    let expected_slot = crate::shared_ctx::canonical_workspace_root(&slot_path);

    assert_eq!(crate::shared_ctx::canonical_workspace_root(&main_eval), expected_main);
    assert_eq!(crate::shared_ctx::canonical_workspace_root(&slot_eval), expected_slot);
    assert_ne!(main_eval, slot_eval);

    let common_from_slot = crate::shared_ctx::canonical_workspace_root(
        &crate::shared_ctx::canonical_git_workspace_root(&slot_eval),
    );
    assert_eq!(common_from_slot, expected_main);

    run_git(main_repo.path(), &["worktree", "remove", "--force", slot_path.to_str().unwrap()]);
}

#[test]
fn slot_edit_produces_distinct_fingerprint_while_untouched_package_shares_hit() {
    let _env = SlotTestEnvGuard::new();
    let (main_repo, _wt_parent, slot_path) = init_main_repo_with_slot();
    let pool = GraphPool::new(4);

    let main_app_before =
        compute_hermetic_closure(&pool, main_repo.path(), "cargo check -p app").unwrap();
    let slot_app_clean =
        compute_hermetic_closure(&pool, &slot_path, "cargo check -p app").unwrap();
    let main_untouched =
        compute_hermetic_closure(&pool, main_repo.path(), "cargo check -p untouched").unwrap();
    let slot_untouched_clean =
        compute_hermetic_closure(&pool, &slot_path, "cargo check -p untouched").unwrap();

    // Shared cache_scope_root across main repo and isolated slot.
    assert_eq!(main_app_before.cache_scope_root, slot_app_clean.cache_scope_root);
    assert_ne!(main_app_before.eval_root, slot_app_clean.eval_root);
    assert_eq!(main_app_before.fingerprint, slot_app_clean.fingerprint);
    assert_eq!(main_untouched.fingerprint, slot_untouched_clean.fingerprint);

    // Populate shared hermetic cache from main repo for both packages.
    let cache = HermeticCheckCache::new(32);
    let app_entry = build_hermetic_entry(0, false, 15, 32, "app ok".into(), None, "run_checks", main_app_before.file_count);
    let unt_entry = build_hermetic_entry(0, false, 10, 32, "unt ok".into(), None, "run_checks", main_untouched.file_count);
    cache.put(None, &main_app_before.cache_scope_root, &main_app_before.fingerprint, "cargo check -p app", &app_entry);
    cache.put(None, &main_untouched.cache_scope_root, &main_untouched.fingerprint, "cargo check -p untouched", &unt_entry);

    // Edit crates/app/src/lib.rs ONLY inside the isolated slot.
    std::fs::write(
        slot_path.join("crates/app/src/lib.rs"),
        "pub fn app_fn() -> i32 { 999 }\n",
    )
    .unwrap();

    let slot_app_dirty =
        compute_hermetic_closure(&pool, &slot_path, "cargo check -p app").unwrap();
    let main_app_after =
        compute_hermetic_closure(&pool, main_repo.path(), "cargo check -p app").unwrap();
    let slot_untouched_after =
        compute_hermetic_closure(&pool, &slot_path, "cargo check -p untouched").unwrap();

    assert_eq!(main_app_before.fingerprint, main_app_after.fingerprint);
    assert_ne!(
        main_app_before.fingerprint, slot_app_dirty.fingerprint,
        "slot edit MUST produce a distinct closure fingerprint (zero false-positive cache hit)"
    );
    assert!(
        cache.get(None, &slot_app_dirty.cache_scope_root, &slot_app_dirty.fingerprint, "cargo check -p app").is_none(),
        "modified slot package MUST miss the main repo cache entry"
    );
    assert_eq!(
        main_untouched.fingerprint, slot_untouched_after.fingerprint,
        "untouched package in the same slot must keep matching fingerprint"
    );
    assert!(
        cache.get(None, &slot_untouched_after.cache_scope_root, &slot_untouched_after.fingerprint, "cargo check -p untouched").is_some(),
        "untouched package across slots must share hermetic cache hits"
    );

    run_git(main_repo.path(), &["worktree", "remove", "--force", slot_path.to_str().unwrap()]);
}
