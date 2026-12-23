//! Tool-scoped heavy-check lock concurrency tests across isolated slots (B3 / S3).

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Barrier};
use std::time::Duration;

use super::*;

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

fn init_two_slots() -> (tempfile::TempDir, tempfile::TempDir, PathBuf, PathBuf) {
    let main_repo = tempfile::tempdir().unwrap();
    let root = main_repo.path();
    run_git(root, &["init"]);
    run_git(root, &["config", "user.name", "Kite Test"]);
    run_git(root, &["config", "user.email", "kite-test@example.com"]);
    std::fs::write(root.join("README.md"), "seed\n").unwrap();
    run_git(root, &["add", "."]);
    run_git(root, &["commit", "-m", "init"]);

    let wt_parent = tempfile::tempdir().unwrap();
    let slot_a = wt_parent.path().join("slot-a");
    let slot_b = wt_parent.path().join("slot-b");
    run_git(root, &["worktree", "add", "-b", "slot-a", slot_a.to_str().unwrap()]);
    run_git(root, &["worktree", "add", "-b", "slot-b", slot_b.to_str().unwrap()]);
    (main_repo, wt_parent, slot_a, slot_b)
}

#[test]
fn isolated_runners_lock_per_slot_while_cargo_serializes_by_common_repo() {
    let (main_repo, _wt_parent, slot_a, slot_b) = init_two_slots();

    // Classification contract.
    assert!(is_shared_target_heavy_command("cargo check -p kite-ctx"));
    assert!(is_shared_target_heavy_command("rustc --version"));
    assert!(!is_shared_target_heavy_command("npx vitest run src/a.test.ts"));
    assert!(!is_shared_target_heavy_command("npx tsc --noEmit"));
    assert!(!is_shared_target_heavy_command("pytest tests/"));
    assert!(!is_shared_target_heavy_command("go test ./..."));

    assert!(is_heavy_check_command("pytest tests/"));
    assert!(is_heavy_check_command("go test ./..."));

    // Lock path scoping: isolated runners produce DISTINCT lock files across slots;
    // cargo/rustc produce the SAME lock file across slots.
    for cmd in ["npx vitest run", "npx tsc --noEmit", "pytest -q", "go test ./..."] {
        let p_a = resolve_heavy_check_lock_path(&slot_a, cmd);
        let p_b = resolve_heavy_check_lock_path(&slot_b, cmd);
        assert_ne!(p_a, p_b, "isolated runner {cmd:?} must lock per slot eval_root");
    }
    for cmd in ["cargo test --lib", "rustc --version"] {
        let p_a = resolve_heavy_check_lock_path(&slot_a, cmd);
        let p_b = resolve_heavy_check_lock_path(&slot_b, cmd);
        let p_main = resolve_heavy_check_lock_path(main_repo.path(), cmd);
        assert_eq!(p_a, p_b, "shared-target runner {cmd:?} must share lock across slots");
        assert_eq!(p_a, p_main, "shared-target runner {cmd:?} must match main repo lock");
    }

    // Concurrency proof: vitest and tsc across two slots hold locks simultaneously with zero contention.
    for cmd in ["npx vitest run src/a.test.ts", "npx tsc --noEmit"] {
        let barrier = Arc::new(Barrier::new(2));
        let slot_a_c = slot_a.clone();
        let slot_b_c = slot_b.clone();
        let b1 = Arc::clone(&barrier);
        let b2 = Arc::clone(&barrier);
        let h1 = std::thread::spawn(move || {
            let g = acquire_workspace_heavy_check_lock(&slot_a_c, cmd, Duration::from_secs(2)).unwrap();
            assert!(g.lock_path().is_some());
            b1.wait();
            g.waited_ms()
        });
        let h2 = std::thread::spawn(move || {
            let g = acquire_workspace_heavy_check_lock(&slot_b_c, cmd, Duration::from_secs(2)).unwrap();
            assert!(g.lock_path().is_some());
            b2.wait();
            g.waited_ms()
        });
        let _w1 = h1.join().unwrap();
        let _w2 = h2.join().unwrap();
    }

    // Serialization proof: cargo across two slots shares one lock and cannot overlap.
    let active = Arc::new(AtomicUsize::new(0));
    let max_concurrent = Arc::new(AtomicUsize::new(0));
    std::thread::scope(|s| {
        for slot in [&slot_a, &slot_b] {
            let slot = slot.clone();
            let active = Arc::clone(&active);
            let max_concurrent = Arc::clone(&max_concurrent);
            s.spawn(move || {
                let g = acquire_workspace_heavy_check_lock(&slot, "cargo check -p app", Duration::from_secs(3)).unwrap();
                assert!(g.lock_path().is_some());
                let cur = active.fetch_add(1, Ordering::SeqCst) + 1;
                max_concurrent.fetch_max(cur, Ordering::SeqCst);
                std::thread::sleep(Duration::from_millis(120));
                active.fetch_sub(1, Ordering::SeqCst);
            });
        }
    });
    assert_eq!(
        max_concurrent.load(Ordering::SeqCst),
        1,
        "cargo locks across isolated slots must serialize strictly"
    );

    run_git(main_repo.path(), &["worktree", "remove", "--force", slot_a.to_str().unwrap()]);
    run_git(main_repo.path(), &["worktree", "remove", "--force", slot_b.to_str().unwrap()]);
}
