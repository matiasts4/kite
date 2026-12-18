use super::*;

#[test]
fn test_parse_porcelain_v2_clean() {
    let sample = "\
# branch.oid 09e93f22d9e475660f89f535d178a7ed1281ac90
# branch.head main
# branch.upstream origin/main
# branch.ab +2 -1
";
    let (branch, upstream, files) = parse_porcelain_v2(sample);
    assert_eq!(branch.as_deref(), Some("main"));
    assert!(upstream.is_some());
    let up = upstream.unwrap();
    assert_eq!(up.ahead, 2);
    assert_eq!(up.behind, 1);
    assert!(files.is_empty());
}

#[test]
fn test_parse_porcelain_v2_changes() {
    let sample = "\
# branch.oid 09e93f22d9e475660f89f535d178a7ed1281ac90
# branch.head feature-x
1 .M N... 100644 100644 100644 hash1 hash2 Cargo.toml
1 M. N... 100644 100644 100644 hash1 hash2 staged.rs
1 A. N... 000000 100644 100644 hash1 hash2 added.rs
1 .D N... 100644 000000 000000 hash1 hash2 deleted.rs
2 R. N... 100644 100644 100644 hash1 hash2 R100 new.rs\told.rs
u UU N... 100644 100644 100644 100644 h1 h2 h3 conflict.rs
? untracked.txt
";
    let (branch, upstream, files) = parse_porcelain_v2(sample);
    assert_eq!(branch.as_deref(), Some("feature-x"));
    assert!(upstream.is_none());
    assert_eq!(files.len(), 7);

    assert_eq!(files[0].path, "Cargo.toml");
    assert_eq!(files[0].status, "modified");
    assert!(!files[0].staged);
    assert!(files[0].unstaged);

    assert_eq!(files[1].path, "staged.rs");
    assert_eq!(files[1].status, "modified");
    assert!(files[1].staged);
    assert!(!files[1].unstaged);

    assert_eq!(files[2].path, "added.rs");
    assert_eq!(files[2].status, "added");
    assert!(files[2].staged);
    assert!(!files[2].unstaged);

    assert_eq!(files[3].path, "deleted.rs");
    assert_eq!(files[3].status, "deleted");
    assert!(!files[3].staged);
    assert!(files[3].unstaged);

    assert_eq!(files[4].path, "new.rs");
    assert_eq!(files[4].status, "renamed");
    assert_eq!(files[4].old_path.as_deref(), Some("old.rs"));
    assert!(files[4].staged);
    assert!(!files[4].unstaged);

    assert_eq!(files[5].path, "conflict.rs");
    assert_eq!(files[5].status, "conflicted");
    assert!(files[5].staged);
    assert!(files[5].unstaged);

    assert_eq!(files[6].path, "untracked.txt");
    assert_eq!(files[6].status, "untracked");
    assert!(!files[6].staged);
    assert!(files[6].unstaged);
}

#[test]
fn test_parse_hunk_header() {
    assert_eq!(parse_hunk_header("@@ -4,6 +4,7 @@"), Some((4, 4)));
    assert_eq!(parse_hunk_header("@@ -1 +1 @@"), Some((1, 1)));
    assert_eq!(parse_hunk_header("@@ -10,5 +20,8 @@ fn test() {"), Some((10, 20)));
    assert_eq!(parse_hunk_header("not a hunk"), None);
}

#[test]
fn test_parse_unified_diff() {
    let diff = "\
diff --git a/file.txt b/file.txt
index 1234..5678 100644
--- a/file.txt
+++ b/file.txt
@@ -1,3 +1,4 @@
 line 1
-line 2
+line 2 mod
+line 2 extra
 line 3
";
    let (lines, truncated) = parse_unified_diff(diff);
    assert!(!truncated);
    assert_eq!(lines.len(), 10);
    assert_eq!(lines[0].kind, "meta");
    assert_eq!(lines[4].kind, "hunk");
    assert_eq!(lines[5].kind, "context");
    assert_eq!(lines[5].old_number, Some(1));
    assert_eq!(lines[5].new_number, Some(1));
    assert_eq!(lines[6].kind, "removed");
    assert_eq!(lines[6].old_number, Some(2));
    assert_eq!(lines[6].new_number, None);
    assert_eq!(lines[7].kind, "added");
    assert_eq!(lines[7].old_number, None);
    assert_eq!(lines[7].new_number, Some(2));
    assert_eq!(lines[8].kind, "added");
    assert_eq!(lines[8].old_number, None);
    assert_eq!(lines[8].new_number, Some(3));
    assert_eq!(lines[9].kind, "context");
    assert_eq!(lines[9].old_number, Some(3));
    assert_eq!(lines[9].new_number, Some(4));
}

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        use std::sync::atomic::{AtomicU64, Ordering};
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "kite-git-{label}-{}-{seq}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&path);
        std::fs::create_dir_all(&path).expect("create temp test dir");
        Self { path }
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn init_temp_git_repo(root: &Path) -> PathBuf {
    let repo = root.join("repo");
    std::fs::create_dir_all(&repo).expect("create repo dir");
    run_git_checked(&repo, &["init"]).expect("git init");
    run_git_checked(&repo, &["config", "user.name", "Kite Test"]).expect("git user.name");
    run_git_checked(&repo, &["config", "user.email", "test@kite.local"])
        .expect("git user.email");
    run_git_checked(&repo, &["config", "core.autocrlf", "false"]).expect("git autocrlf");
    run_git_checked(&repo, &["config", "commit.gpgsign", "false"]).expect("git gpgsign");
    repo
}

fn write_test_file(base: &Path, rel: &str, bytes: &[u8]) {
    let target = base.join(rel);
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).expect("create parent dirs");
    }
    std::fs::write(&target, bytes).expect("write test file");
}

#[test]
fn test_read_workspace_file_diff_tracked_returns_raw_patch_and_lines() {
    let temp = TempTestDir::new("tracked-raw-patch");
    let repo = init_temp_git_repo(&temp.path);
    write_test_file(&repo, "src/app.ts", b"line 1\nline 2\nline 3\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "init"]).expect("git commit");

    write_test_file(&repo, "src/app.ts", b"line 1\nline 2 updated\nline 3\n");

    let diff = read_workspace_file_diff_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "path": "src/app.ts",
        "untracked": false,
    })))
    .expect("read tracked diff");

    assert!(!diff.truncated);
    assert!(diff.lines.iter().any(|l| l.kind == "removed" && l.text == "line 2"));
    assert!(diff.lines.iter().any(|l| l.kind == "added" && l.text == "line 2 updated"));

    let raw = diff.raw_patch.as_deref().expect("rawPatch should be present");
    assert!(raw.contains("diff --git a/src/app.ts b/src/app.ts"));
    assert!(raw.contains("--- a/src/app.ts"));
    assert!(raw.contains("+++ b/src/app.ts"));
    assert!(raw.contains("-line 2"));
    assert!(raw.contains("+line 2 updated"));

    let json_val = serde_json::to_value(&diff).expect("serialize diff");
    assert_eq!(json_val.get("rawPatch").and_then(|v| v.as_str()), Some(raw));

    // Clean file returns None for raw_patch
    write_test_file(&repo, "src/app.ts", b"line 1\nline 2\nline 3\n");
    let clean = read_workspace_file_diff_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "path": "src/app.ts",
        "untracked": false,
    })))
    .expect("read clean diff");
    assert!(clean.lines.is_empty());
    assert!(clean.raw_patch.is_none());
}

#[test]
fn test_read_workspace_file_diff_untracked_synthesizes_raw_patch() {
    let temp = TempTestDir::new("untracked-raw-patch");
    let repo = init_temp_git_repo(&temp.path);
    write_test_file(&repo, "README.md", b"# Repo\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "init"]).expect("git commit");

    write_test_file(&repo, "nested/notes.txt", b"alpha\nbeta\n");
    let diff = read_workspace_file_diff_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "path": "nested\\notes.txt",
        "untracked": true,
    })))
    .expect("read untracked diff");

    assert!(!diff.truncated);
    assert_eq!(diff.lines.len(), 2);
    assert_eq!(diff.lines[0].kind, "added");
    assert_eq!(diff.lines[0].new_number, Some(1));
    assert_eq!(diff.lines[0].text, "alpha");
    assert_eq!(diff.lines[1].text, "beta");
    assert_eq!(
        diff.raw_patch.as_deref(),
        Some(
            "diff --git a/nested/notes.txt b/nested/notes.txt\nnew file mode 100644\n--- /dev/null\n+++ b/nested/notes.txt\n@@ -0,0 +1,2 @@\n+alpha\n+beta\n"
        )
    );

    write_test_file(&repo, "empty.txt", b"");
    let empty_diff = read_workspace_file_diff_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "path": "empty.txt",
        "untracked": true,
    })))
    .expect("read empty untracked diff");

    assert!(empty_diff.lines.is_empty());
    assert_eq!(
        empty_diff.raw_patch.as_deref(),
        Some(
            "diff --git a/empty.txt b/empty.txt\nnew file mode 100644\n--- /dev/null\n+++ b/empty.txt\n"
        )
    );
}

#[test]
fn test_normalize_tracked_raw_patch_respects_truncation_cap() {
    let mut oversized = String::from(
        "diff --git a/big.txt b/big.txt\nindex 111..222 100644\n--- a/big.txt\n+++ b/big.txt\n@@ -0,0 +1,10005 @@\n",
    );
    for idx in 0..10_005 {
        oversized.push_str(&format!("+line {idx}\r\n"));
    }
    let (lines, truncated) = parse_unified_diff(&oversized);
    assert!(truncated);
    assert_eq!(lines.len(), MAX_DIFF_LINES);

    let raw = normalize_tracked_raw_patch(&oversized, truncated).expect("bounded patch");
    assert!(!raw.contains('\r'));
    assert_eq!(raw.lines().count(), MAX_DIFF_LINES);
}

#[test]
fn test_read_workspace_diff_file_contents_reads_sides_and_handles_missing_and_binary() {
    let temp = TempTestDir::new("diff-contents");
    let repo = init_temp_git_repo(&temp.path);
    write_test_file(&repo, "src/hello.txt", b"old content\n");
    write_test_file(&repo, "deleted.txt", b"goodbye\n");
    write_test_file(&repo, "bin.dat", &[0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]);
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "init"]).expect("git commit");

    write_test_file(&repo, "src/hello.txt", b"new content\n");
    write_test_file(&repo, "added.txt", b"fresh file\n");
    write_test_file(&repo, "bin.dat", &[0x00, 0x02, 0x03]);
    std::fs::remove_file(repo.join("deleted.txt")).expect("remove deleted.txt");

    let both = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "oldPath": "src/hello.txt",
        "newPath": "src/hello.txt",
    })))
    .expect("read modified file contents");
    assert_eq!(both.old_content.as_deref(), Some("old content\n"));
    assert_eq!(both.new_content.as_deref(), Some("new content\n"));

    let added = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "oldPath": null,
        "newPath": "added.txt",
    })))
    .expect("read added file contents");
    assert!(added.old_content.is_none());
    assert_eq!(added.new_content.as_deref(), Some("fresh file\n"));

    let missing_old = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "oldPath": "nonexistent_in_head.txt",
        "newPath": "src/hello.txt",
    })))
    .expect("read missing head file");
    assert!(missing_old.old_content.is_none());
    assert_eq!(missing_old.new_content.as_deref(), Some("new content\n"));

    let deleted = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "oldPath": "deleted.txt",
        "newPath": "deleted.txt",
    })))
    .expect("read deleted file");
    assert_eq!(deleted.old_content.as_deref(), Some("goodbye\n"));
    assert!(deleted.new_content.is_none());

    let binary = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "oldPath": "bin.dat",
        "newPath": "bin.dat",
    })))
    .expect("read binary file");
    assert!(binary.old_content.is_none());
    assert!(binary.new_content.is_none());
}

#[test]
fn test_read_workspace_diff_file_contents_rejects_traversal_and_unsafe_paths() {
    let temp = TempTestDir::new("diff-traversal");
    let repo = init_temp_git_repo(&temp.path);
    write_test_file(&temp.path, "outside_secret.txt", b"top secret\n");
    write_test_file(&repo, "safe.txt", b"safe\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "init"]).expect("git commit");

    let unsafe_cases = [
        "../outside_secret.txt",
        "sub/../../outside_secret.txt",
        "/etc/passwd",
        "src\\safe.txt",
        "safe\0.txt",
        "..",
        ".",
    ];

    for bad in unsafe_cases {
        let err_new = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "oldPath": null,
            "newPath": bad,
        })))
        .expect_err("unsafe newPath must fail");
        assert_eq!(err_new.code, "invalid_path", "case: {bad}");

        let err_old = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "oldPath": bad,
            "newPath": null,
        })))
        .expect_err("unsafe oldPath must fail");
        assert_eq!(err_old.code, "invalid_path", "case: {bad}");
    }

    #[cfg(windows)]
    {
        let win_abs = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "oldPath": null,
            "newPath": "C:/Windows/win.ini",
        })))
        .expect_err("windows drive path must fail");
        assert_eq!(win_abs.code, "invalid_path");

        let symlink_res = std::os::windows::fs::symlink_file(
            temp.path.join("outside_secret.txt"),
            repo.join("escape_link.txt"),
        );
        if symlink_res.is_ok() {
            let err_link = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
                "workspaceId": repo.to_string_lossy(),
                "oldPath": null,
                "newPath": "escape_link.txt",
            })))
            .expect_err("escaping symlink must fail");
            assert_eq!(err_link.code, "invalid_path");
        }
    }

    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(
            temp.path.join("outside_secret.txt"),
            repo.join("escape_link.txt"),
        )
        .expect("create escape symlink");
        let err_link = read_workspace_diff_file_contents_sync(Some(serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "oldPath": null,
            "newPath": "escape_link.txt",
        })))
        .expect_err("escaping symlink must fail");
        assert_eq!(err_link.code, "invalid_path");
    }
}

#[test]
fn test_read_workspace_file_diff_untracked_rejects_traversal() {
    let temp = TempTestDir::new("untracked-traversal");
    let repo = init_temp_git_repo(&temp.path);
    write_test_file(&temp.path, "escape.txt", b"top secret\n");

    for bad in ["../escape.txt", "..\\escape.txt"] {
        let err = read_workspace_file_diff_sync(Some(serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "path": bad,
            "untracked": true,
        })))
        .expect_err("traversal on untracked diff must fail");
        assert_eq!(err.code, "invalid_path", "case: {bad}");
    }
}

fn init_temp_bare_remote(root: &Path) -> PathBuf {
    let remote = root.join("remote.git");
    std::fs::create_dir_all(&remote).expect("create remote dir");
    run_git_checked(&remote, &["init", "--bare"]).expect("git init --bare");
    remote
}

#[test]
fn test_commit_agent_blocked_on_protected_branch_even_with_override() {
    let temp = TempTestDir::new("agent-protected-branch");
    let repo = init_temp_git_repo(&temp.path);
    run_git_checked(&repo, &["checkout", "-B", "main"]).expect("checkout main");
    write_test_file(&repo, "README.md", b"# Repo\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "chore: initial"]).expect("git commit");

    write_test_file(&repo, "src/feature.rs", b"pub fn hi() {}\n");
    let err_main = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: agent direct commit",
        "stageAll": true,
        "origin": "agent",
        "allowProtectedBranchOverride": true,
    })))
    .expect_err("agent commit on main must be blocked even with override");
    assert_eq!(err_main.code, "protected_branch_blocked");

    run_git_checked(&repo, &["checkout", "-B", "master"]).expect("checkout master");
    let err_master = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: agent direct commit on master",
        "stageAll": true,
        "origin": "AGENT",
        "allowProtectedBranchOverride": true,
    })))
    .expect_err("agent commit on master must be blocked even with override");
    assert_eq!(err_master.code, "protected_branch_blocked");
}

#[test]
fn test_commit_user_blocked_on_protected_branch_by_default_and_allowed_with_override() {
    let temp = TempTestDir::new("user-protected-branch");
    let repo = init_temp_git_repo(&temp.path);
    run_git_checked(&repo, &["checkout", "-B", "main"]).expect("checkout main");
    write_test_file(&repo, "README.md", b"# Repo\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "chore: initial"]).expect("git commit");

    write_test_file(&repo, "src/lib.rs", b"pub fn ok() -> bool { true }\n");
    let blocked = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "chore: user commit without override",
        "stageAll": true,
    })))
    .expect_err("user commit on main must block without explicit override");
    assert_eq!(blocked.code, "protected_branch_blocked");

    let committed = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "chore: explicit user commit on main",
        "stageAll": true,
        "origin": "user",
        "allowProtectedBranchOverride": true,
    })))
    .expect("user commit on main should succeed with explicit override");
    assert_eq!(committed.branch.as_deref(), Some("main"));
    assert!(committed.files.is_empty());
}

#[test]
fn test_commit_blocks_attribution_secret_and_forbidden_env_before_staging() {
    let temp = TempTestDir::new("commit-hygiene");
    let repo = init_temp_git_repo(&temp.path);
    run_git_checked(&repo, &["checkout", "-B", "feat/hygiene"]).expect("checkout feature");
    write_test_file(&repo, "README.md", b"# Repo\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "chore: initial"]).expect("git commit");

    // 1. Attribution trailer in commit message must block before staging.
    write_test_file(&repo, "src/ok.rs", b"pub fn clean() {}\n");
    let err_attr = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: add ok\n\nCo-Authored-By: Bot <bot@example.com>",
        "stageAll": true,
        "origin": "agent",
    })))
    .expect_err("attribution trailer must be blocked");
    assert_eq!(err_attr.code, "hygiene_blocked");
    let staged_after_attr =
        run_git_checked(&repo, &["diff", "--cached", "--name-only"]).expect("diff cached");
    assert!(staged_after_attr.trim().is_empty());

    // 2. Hardcoded secret (ghp_...) must block before staging.
    write_test_file(&repo, "src/secret.ts", b"export const token = \"ghp_1234567890abcdef\";\n");
    let err_secret = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: add config",
        "stageAll": true,
        "origin": "user",
    })))
    .expect_err("hardcoded ghp_ token must be blocked");
    assert_eq!(err_secret.code, "hygiene_blocked");
    let staged_after_secret =
        run_git_checked(&repo, &["diff", "--cached", "--name-only"]).expect("diff cached");
    assert!(staged_after_secret.trim().is_empty());
    std::fs::remove_file(repo.join("src/secret.ts")).expect("remove secret.ts");

    // 3. Forbidden .env file must block before staging (both stageAll=true and pre-staged).
    write_test_file(&repo, ".env", b"PUBLIC_MODE=dev\n");
    let err_env = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "chore: add env",
        "stageAll": true,
        "origin": "user",
    })))
    .expect_err(".env file must be blocked before staging");
    assert_eq!(err_env.code, "hygiene_blocked");
    let staged_after_env =
        run_git_checked(&repo, &["diff", "--cached", "--name-only"]).expect("diff cached");
    assert!(staged_after_env.trim().is_empty());

    run_git_checked(&repo, &["add", ".env"]).expect("manually stage .env");
    let err_staged_env = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "chore: commit staged env",
        "stageAll": false,
        "origin": "user",
    })))
    .expect_err("already-staged .env must still be blocked");
    assert_eq!(err_staged_env.code, "hygiene_blocked");
}

#[test]
fn test_commit_and_push_sanitizer_gate_and_user_override() {
    let temp = TempTestDir::new("sanitizer-gate");
    let remote = init_temp_bare_remote(&temp.path);
    let repo = init_temp_git_repo(&temp.path);
    run_git_checked(&repo, &["checkout", "-B", "feat/sanitizer"]).expect("checkout feature");
    run_git_checked(
        &repo,
        &["remote", "add", "origin", remote.to_string_lossy().as_ref()],
    )
    .expect("add remote");
    write_test_file(&repo, ".gitignore", b".kite/\n");
    write_test_file(&repo, "README.md", b"# Repo\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "chore: initial"]).expect("git commit");
    run_git_checked(&repo, &["push", "-u", "origin", "feat/sanitizer"]).expect("initial push");

    // Install a failing clean-room sanitizer script.
    write_test_file(
        &repo,
        ".kite/sanitizer/audit-references.mjs",
        b"console.error('forbidden reference'); process.exit(1);\n",
    );

    write_test_file(&repo, "src/clean.rs", b"pub fn clean() -> i32 { 1 }\n");

    // Failing sanitizer blocks commit by default.
    let commit_blocked = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: add clean fn",
        "stageAll": true,
        "origin": "user",
    })))
    .expect_err("failing sanitizer must block commit");
    assert_eq!(commit_blocked.code, "sanitizer_failed");

    // skipSanitizer without allowSafetyOverride must still block.
    let commit_no_override = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: add clean fn",
        "stageAll": true,
        "origin": "user",
        "skipSanitizer": true,
    })))
    .expect_err("skipSanitizer without allowSafetyOverride must still block");
    assert_eq!(commit_no_override.code, "sanitizer_failed");

    // Agents can NEVER skip sanitizer even with both flags.
    let commit_agent_override = commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: add clean fn",
        "stageAll": true,
        "origin": "agent",
        "skipSanitizer": true,
        "allowSafetyOverride": true,
    })))
    .expect_err("agent cannot skip sanitizer");
    assert_eq!(commit_agent_override.code, "sanitizer_failed");

    // User with skipSanitizer + allowSafetyOverride succeeds.
    commit_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "message": "feat: add clean fn",
        "stageAll": true,
        "origin": "user",
        "skipSanitizer": true,
        "allowSafetyOverride": true,
    })))
    .expect("user commit with explicit safety override should succeed");

    // Push fails on failing sanitizer for both user (default) and agent (even with override).
    let push_blocked = push_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "origin": "user",
    })))
    .expect_err("failing sanitizer must block push");
    assert_eq!(push_blocked.code, "sanitizer_failed");

    let push_agent_override = push_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "origin": "agent",
        "allowSafetyOverride": true,
    })))
    .expect_err("agent push cannot override sanitizer");
    assert_eq!(push_agent_override.code, "sanitizer_failed");

    // User push with allowSafetyOverride succeeds.
    push_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "origin": "user",
        "allowSafetyOverride": true,
    })))
    .expect("user push with allowSafetyOverride should succeed");
}

#[test]
fn test_push_blocks_agent_force_push_and_outgoing_hygiene() {
    let temp = TempTestDir::new("push-guards");
    let remote = init_temp_bare_remote(&temp.path);
    let repo = init_temp_git_repo(&temp.path);
    run_git_checked(&repo, &["checkout", "-B", "feat/push-guard"]).expect("checkout feature");
    run_git_checked(
        &repo,
        &["remote", "add", "origin", remote.to_string_lossy().as_ref()],
    )
    .expect("add remote");
    write_test_file(&repo, "README.md", b"# Repo\n");
    run_git_checked(&repo, &["add", "."]).expect("git add");
    run_git_checked(&repo, &["commit", "-m", "chore: initial"]).expect("git commit");
    run_git_checked(&repo, &["push", "-u", "origin", "feat/push-guard"]).expect("initial push");

    for req in [
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "agent",
            "force": true,
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "agent",
            "args": ["--force"],
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "agent",
            "args": ["-f"],
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "agent",
            "args": ["--force-with-lease"],
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": null,
            "actor": "agent",
            "force": true,
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "steward",
            "args": ["--mirror"],
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "campaign",
            "args": ["--delete", "origin", "feat/push-guard"],
        }),
        serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "mcp",
            "args": ["origin", ":feat/push-guard"],
        }),
    ] {
        let err = push_workspace_changes_sync(Some(req))
            .expect_err("agent force/destructive push must always be rejected");
        assert_eq!(err.code, "force_push_blocked");
    }

    // Crafted null/empty origin shadowing non-human actor MUST fail closed.
    assert!(is_agent_origin(&serde_json::json!({ "origin": null, "actor": "agent" })));
    assert!(is_agent_origin(&serde_json::json!({ "origin": "", "actor": "steward" })));
    assert!(is_agent_origin(&serde_json::json!({ "origin": "teammate" })));
    assert!(!is_agent_origin(&serde_json::json!({ "origin": "user" })));
    assert!(!is_agent_origin(&serde_json::json!({})));

    // Outgoing commit with a hardcoded secret must block push.
    write_test_file(&repo, "src/leak.ts", b"const tok = \"ghp_outgoingsecret1234\";\n");
    run_git_checked(&repo, &["add", "src/leak.ts"]).expect("git add leak");
    run_git_checked(&repo, &["commit", "-m", "feat: leak"]).expect("git commit leak");
    let err_hygiene = push_workspace_changes_sync(Some(serde_json::json!({
        "workspaceId": repo.to_string_lossy(),
        "origin": "user",
    })))
    .expect_err("outgoing commit with secret must block push");
    assert_eq!(err_hygiene.code, "hygiene_blocked");

    // Disallowed push flags (--receive-pack, --exec, -c, --upload-pack) must be rejected.
    for bad_args in [
        vec!["--receive-pack=evil"],
        vec!["--exec=calc.exe"],
        vec!["--upload-pack=evil"],
        vec!["-c", "core.sshCommand=evil"],
    ] {
        let err = push_workspace_changes_sync(Some(serde_json::json!({
            "workspaceId": repo.to_string_lossy(),
            "origin": "user",
            "args": bad_args,
        })))
        .expect_err("disallowed push flag must be rejected");
        assert_eq!(err.code, "invalid_request");
    }

    // Branch name injection must be rejected.
    for bad_branch in ["", "-b", "--orphan=x", "feat..main", "bad branch", "a~1"] {
        assert!(
            switch_workspace_branch_sync(Some(serde_json::json!({
                "workspaceId": repo.to_string_lossy(),
                "branch": bad_branch,
            })))
            .is_err(),
            "switch_workspace_branch_sync must reject '{bad_branch}'"
        );
        assert!(
            create_workspace_branch_sync(Some(serde_json::json!({
                "workspaceId": repo.to_string_lossy(),
                "branch": bad_branch,
            })))
            .is_err(),
            "create_workspace_branch_sync must reject '{bad_branch}'"
        );
    }
}
