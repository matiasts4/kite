use super::*;
use uuid::Uuid;

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-git-workbench-{label}-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self { path: dir }
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn init_temp_repo(label: &str) -> TempDirGuard {
    let tmp = TempDirGuard::new(label);
    let run = |args: &[&str]| {
        let out = run_git(&tmp.path, args).expect("run git");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&["init", "-b", "main"]);
    run(&["config", "user.name", "Kite Tester"]);
    run(&["config", "user.email", "tester@kitecode.dev"]);
    fs::write(tmp.path.join("README.md"), "# Demo\n").unwrap();
    run(&["add", "README.md"]);
    run(&["commit", "-m", "chore: initial commit"]);
    tmp
}

#[test]
fn validates_commit_hash_and_blocks_flag_injection() {
    assert!(validate_commit_hash("a1b2c3d").is_ok());
    assert!(validate_commit_hash("0123456789abcdef0123456789abcdef01234567").is_ok());

    assert!(validate_commit_hash("").is_err());
    assert!(validate_commit_hash("abc").is_err());
    assert!(validate_commit_hash("--exec=calc").is_err());
    assert!(validate_commit_hash("a1b2c3d;rm -rf /").is_err());
    assert!(validate_commit_hash("zzzz").is_err());
}

#[test]
fn validates_git_ref_and_blocks_traversal_and_flags() {
    assert!(validate_git_ref("main").is_ok());
    assert!(validate_git_ref("feat/git-workbench_v1.2").is_ok());
    assert!(validate_git_ref("HEAD~1").is_ok());

    assert!(validate_git_ref("").is_err());
    assert!(validate_git_ref("-b").is_err());
    assert!(validate_git_ref("--orphan").is_err());
    assert!(validate_git_ref("main..other").is_err());
    assert!(validate_git_ref("feat;whoami").is_err());
    assert!(validate_git_ref("refs/heads/foo.lock").is_err());
    assert!(validate_git_ref("HEAD@{0}").is_err());
}

#[test]
fn reads_commit_detail_numstat_and_bounded_patch() {
    let tmp = init_temp_repo("detail");
    let big_body = "x".repeat(MAX_PATCH_BYTES + 4096);
    fs::write(tmp.path.join("large.txt"), big_body).unwrap();
    assert!(run_git(&tmp.path, &["add", "large.txt"]).unwrap().status.success());
    assert!(run_git(&tmp.path, &["commit", "-m", "feat: add large file"])
        .unwrap()
        .status
        .success());

    let head = run_git(&tmp.path, &["rev-parse", "HEAD"]).unwrap();
    let hash = String::from_utf8_lossy(&head.stdout).trim().to_string();

    let detail = git_workbench_commit_detail_sync(tmp.path.to_string_lossy().as_ref(), &hash)
        .expect("commit detail should succeed");

    assert_eq!(detail.hash, hash);
    assert_eq!(detail.subject, "feat: add large file");
    assert_eq!(detail.author_name, "Kite Tester");
    assert_eq!(detail.files.len(), 1);
    assert_eq!(detail.files[0].path, "large.txt");
    assert!(detail.patch_truncated);
    assert!(detail.patch.len() <= MAX_PATCH_BYTES);
}

#[test]
fn runs_allowlisted_actions_and_rejects_unknown_actions() {
    let tmp = init_temp_repo("actions");
    let ws = tmp.path.to_string_lossy().into_owned();

    // Disallowed action rejected.
    let err = git_workbench_run_action_sync(&ws, "push", Some("origin".to_string()), None);
    assert!(err.is_err());

    // Create a branch, switch to it, stash a dirty file, pop it.
    assert!(run_git(&tmp.path, &["branch", "feat/demo"]).unwrap().status.success());
    let checkout_res =
        git_workbench_run_action_sync(&ws, "checkout", Some("feat/demo".to_string()), None)
            .expect("checkout should succeed");
    assert!(checkout_res.ok);

    fs::write(tmp.path.join("README.md"), "# Modified\n").unwrap();
    let stash_res =
        git_workbench_run_action_sync(&ws, "stash", None, Some("wip snapshot".to_string()))
            .expect("stash should succeed");
    assert!(stash_res.ok);

    let pop_res =
        git_workbench_run_action_sync(&ws, "stash-pop", None, None).expect("stash-pop should work");
    assert!(pop_res.ok);
}

#[test]
fn parses_gh_pr_json_and_handles_missing_pr_gracefully() {
    let sample = r#"{
        "number": 42,
        "title": "feat: add git workbench",
        "url": "https://github.com/org/repo/pull/42",
        "state": "OPEN",
        "headRefName": "feat/git-workbench",
        "baseRefName": "main",
        "author": { "login": "octocat" },
        "body": "Summary of changes",
        "comments": [{ "id": "c1" }, { "id": "c2" }],
        "reviewThreads": [
            { "isResolved": false },
            { "isResolved": true }
        ],
        "statusCheckRollup": [
            { "name": "ci/build", "status": "COMPLETED", "conclusion": "SUCCESS", "detailsUrl": "https://example.com/1" }
        ],
        "files": [
            { "path": "src/App.tsx", "additions": 25, "deletions": 4 }
        ]
    }"#;

    let parsed = parse_gh_pr_json(sample).expect("parse sample PR JSON");
    assert!(parsed.available);
    assert_eq!(parsed.number, Some(42));
    assert_eq!(parsed.author_login.as_deref(), Some("octocat"));
    assert_eq!(parsed.comment_count, 2);
    assert_eq!(parsed.review_thread_count, 2);
    assert_eq!(parsed.unresolved_thread_count, 1);
    assert_eq!(parsed.checks.len(), 1);
    assert_eq!(parsed.files.len(), 1);

    // Non-PR local repo should gracefully return Ok(available: false).
    let tmp = init_temp_repo("no-pr");
    let summary = git_workbench_pr_summary_sync(tmp.path.to_string_lossy().as_ref())
        .expect("pr summary must never fail on offline/no-PR repo");
    assert!(!summary.available);
    assert!(summary.unavailable_reason.is_some());
}

#[test]
fn reads_worktree_diff_for_dirty_tree_and_clean_head_fallback() {
    let tmp = init_temp_repo("worktree-diff");
    let ws = tmp.path.to_string_lossy().into_owned();

    // 1. Dirty uncommitted edit against HEAD
    fs::write(tmp.path.join("README.md"), "# Demo\nUpdated line\n").unwrap();
    let dirty = git_workbench_worktree_diff_sync(&ws).expect("dirty worktree diff should succeed");
    assert_eq!(dirty.branch.as_deref(), Some("main"));
    assert_eq!(dirty.files.len(), 1);
    assert_eq!(dirty.files[0].path, "README.md");
    assert!(dirty.patch.contains("+Updated line"));
    assert!(!dirty.patch_truncated);

    // 2. Committed clean tree falls back to HEAD commit patch
    assert!(run_git(&tmp.path, &["add", "README.md"]).unwrap().status.success());
    assert!(run_git(&tmp.path, &["commit", "-m", "docs: update readme"])
        .unwrap()
        .status
        .success());
    let clean = git_workbench_worktree_diff_sync(&ws).expect("clean HEAD fallback diff should succeed");
    assert_eq!(clean.files.len(), 1);
    assert_eq!(clean.files[0].path, "README.md");
    assert!(clean.patch.contains("+Updated line"));

    // 3. Invalid path is rejected cleanly
    assert!(git_workbench_worktree_diff_sync("").is_err());
}
