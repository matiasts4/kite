use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::*;
use crate::acp::{
    build_acp_tool_call, extract_mentions, merge_subagent_meta, AcpStreamEvent, SubagentMeta,
    SwarmMeta,
};
use crate::chat::models::default_mode;
use crate::chat::runtime::{live_cv, live_turns, push_event};
use crate::chat::threads::{blank_thread, chat_item, touch, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::{persist, threads, workspace_path};

#[cfg(windows)]
pub(crate) fn normalize_native_path(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    let stripped = raw.strip_prefix(r"\\?\").unwrap_or(&raw);
    PathBuf::from(stripped.replace('/', "\\"))
}

#[cfg(not(windows))]
pub(crate) fn normalize_native_path(path: &Path) -> PathBuf {
    path.to_path_buf()
}

pub(crate) fn resolve_git_repo_root(dir: &Path) -> Option<PathBuf> {
    let out = crate::git::run_git(dir, &["rev-parse", "--show-toplevel"]).ok()?;
    if !out.status.success() {
        return None;
    }
    let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if raw.is_empty() {
        None
    } else {
        Some(normalize_native_path(Path::new(&raw)))
    }
}

/// Resolves the canonical main Git repository root even when `dir` is inside a linked worktree.
pub(crate) fn resolve_canonical_git_repo_root(dir: &Path) -> Option<PathBuf> {
    let common_dir = git_trimmed_stdout(
        dir,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .or_else(|| git_trimmed_stdout(dir, &["rev-parse", "--git-common-dir"]))?;

    let common_path = normalize_native_path(Path::new(&common_dir));
    let abs_common = if common_path.is_relative() {
        let joined = dir.join(&common_path);
        normalize_native_path(&fs::canonicalize(&joined).unwrap_or(joined))
    } else {
        common_path
    };
    if abs_common.file_name().and_then(|n| n.to_str()) == Some(".git") {
        if let Some(parent) = abs_common.parent() {
            return Some(normalize_native_path(parent));
        }
    }
    resolve_git_repo_root(dir)
}

/// Resolves the shared Cargo `target` directory for a repository root.
pub(crate) fn resolve_shared_cargo_target_dir(repo_root: &Path) -> Option<PathBuf> {
    let norm_root = normalize_native_path(repo_root);
    if norm_root.join("src-tauri").join("Cargo.toml").is_file() {
        Some(norm_root.join("src-tauri").join("target"))
    } else if norm_root.join("Cargo.toml").is_file() {
        Some(norm_root.join("target"))
    } else {
        None
    }
}

/// Best-effort directory junction (Windows) or symlink (Unix) of `<repo_root>/node_modules`
/// into `<wt_path>/node_modules` so worktrees share dependencies without reinstalling.
pub(crate) fn link_worktree_node_modules(repo_root: &Path, wt_path: &Path) {
    let repo_nm = normalize_native_path(&repo_root.join("node_modules"));
    if !repo_nm.is_dir() {
        return;
    }
    let wt_nm = normalize_native_path(&wt_path.join("node_modules"));
    if wt_nm.exists() || fs::symlink_metadata(&wt_nm).is_ok() {
        return;
    }
    #[cfg(windows)]
    {
        match crate::hidden_exec::hidden_command("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&wt_nm)
            .arg(&repo_nm)
            .output()
        {
            Ok(out) if out.status.success() && wt_nm.exists() => {}
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr);
                let stdout = String::from_utf8_lossy(&out.stdout);
                crate::chat::utils::chat_log(&format!(
                    "worktree: mklink /J failed for {} -> {} (exit={:?}): {} {}",
                    wt_nm.display(),
                    repo_nm.display(),
                    out.status.code(),
                    stderr.trim(),
                    stdout.trim()
                ));
            }
            Err(err) => {
                crate::chat::utils::chat_log(&format!(
                    "worktree: failed to spawn mklink /J for {} -> {}: {err}",
                    wt_nm.display(),
                    repo_nm.display()
                ));
            }
        }
    }
    #[cfg(not(windows))]
    {
        let _ = std::os::unix::fs::symlink(&repo_nm, &wt_nm);
    }
}

/// Best-effort sync of `<repo_root>/.cargo/config.toml` into `<wt_path>/.cargo/config.toml`
/// when a worktree checks out a branch/commit lacking a tracked `.cargo/config.toml`, ensuring
/// identical scalar linker/build settings inside sandboxed worktrees without duplicating array
/// `rustflags` keys across nested `.kite/worktrees/*` paths.
pub(crate) fn sync_worktree_cargo_config(repo_root: &Path, wt_path: &Path) {
    let norm_repo = normalize_native_path(repo_root);
    let norm_wt = normalize_native_path(wt_path);
    let src = norm_repo.join(".cargo").join("config.toml");
    if !src.is_file() {
        return;
    }
    let dst = norm_wt.join(".cargo").join("config.toml");
    if dst.exists() {
        return;
    }
    let Ok(raw) = fs::read_to_string(&src) else {
        return;
    };
    let is_nested_under_repo = if cfg!(windows) {
        let wt_l = norm_wt.to_string_lossy().to_ascii_lowercase();
        let repo_l = norm_repo
            .to_string_lossy()
            .trim_end_matches('\\')
            .to_ascii_lowercase();
        wt_l == repo_l || wt_l.starts_with(&format!("{repo_l}\\"))
    } else {
        norm_wt.starts_with(&norm_repo)
    };
    let content = if is_nested_under_repo {
        // Cargo concatenates array `rustflags = [...]` across ancestor `.cargo/config.toml`
        // files; copying them into a nested worktree duplicates flags and invalidates every
        // crate hash in the shared CARGO_TARGET_DIR. Strip both single-line and multi-line arrays.
        let mut out_lines: Vec<&str> = Vec::new();
        let mut in_rustflags_array = false;
        for line in raw.lines() {
            let trimmed = line.trim();
            if in_rustflags_array {
                if trimmed.contains(']') {
                    in_rustflags_array = false;
                }
                continue;
            }
            if !trimmed.starts_with('#') && trimmed.starts_with("rustflags") && trimmed.contains('[') {
                if !trimmed.contains(']') {
                    in_rustflags_array = true;
                }
                continue;
            }
            out_lines.push(line);
        }
        out_lines.join("\n") + "\n"
    } else {
        raw
    };
    if let Some(parent) = dst.parent() {
        if fs::create_dir_all(parent).is_err() {
            return;
        }
    }
    let _ = fs::write(&dst, content);
}

/// Safely removes ONLY a junction/symlink `<wt_path>/node_modules` without touching target contents.
pub(crate) fn unlink_worktree_node_modules(wt_path: &Path) {
    let nm = wt_path.join("node_modules");
    let Ok(meta) = fs::symlink_metadata(&nm) else {
        return;
    };
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0400;
        let is_reparse =
            (meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT) != 0 || meta.file_type().is_symlink();
        if is_reparse {
            let _ = fs::remove_dir(&nm);
        }
    }
    #[cfg(not(windows))]
    {
        if meta.file_type().is_symlink() {
            let _ = fs::remove_file(&nm);
        }
    }
}

pub fn provision_subagent_worktree(
    repo_root: &Path,
    mode: &str,
    short_id: &str,
) -> Result<PathBuf, String> {
    let worktrees_dir = repo_root.join(".kite").join("worktrees");
    fs::create_dir_all(&worktrees_dir).map_err(|err| err.to_string())?;
    let wt_path = worktrees_dir.join(format!("subagent-{short_id}"));
    let wt_str = wt_path.to_string_lossy().to_string();
    let out = match mode {
        "share" => crate::git::run_git(repo_root, &["worktree", "add", "--detach", &wt_str])
            .map_err(|err| err.message)?,
        "branch" => {
            let branch_name = format!("kite/subagent-{short_id}");
            crate::git::run_git(repo_root, &["worktree", "add", "-b", &branch_name, &wt_str])
                .map_err(|err| err.message)?
        }
        other => return Err(format!("unsupported worktree mode: {other}")),
    };
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git worktree add ({mode}) failed")
        } else {
            stderr
        });
    }
    link_worktree_node_modules(repo_root, &wt_path);
    sync_worktree_cargo_config(repo_root, &wt_path);
    Ok(wt_path)
}

pub(crate) fn try_remove_clean_worktree_path(wt_str: &str, ws_mode: &str) {
    if !matches!(ws_mode, "share" | "branch") {
        return;
    }
    let wt_path = PathBuf::from(wt_str);
    if !wt_path.exists() {
        return;
    }
    // Check clean working tree before removing so dirty edits are never discarded.
    let Ok(status_out) = crate::git::run_git(&wt_path, &["status", "--porcelain"]) else {
        return;
    };
    if !status_out.status.success() || !String::from_utf8_lossy(&status_out.stdout).trim().is_empty()
    {
        return;
    }
    let Some(parent_repo) = wt_path
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
    else {
        return;
    };
    unlink_worktree_node_modules(&wt_path);
    let _ = crate::git::run_git(parent_repo, &["worktree", "remove", wt_str]);
}

pub fn validate_campaign_branch_name(branch_name: &str) -> Result<(), String> {
    let trimmed = branch_name.trim();
    if !trimmed.starts_with("auto/evolve-") || trimmed.len() <= "auto/evolve-".len() {
        return Err("Campaign branch name must start with 'auto/evolve-'.".to_string());
    }
    if trimmed.len() > 160
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.ends_with('/')
        || trimmed.ends_with(".lock")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_'))
    {
        return Err(format!("Unsafe campaign branch name: {trimmed}"));
    }
    Ok(())
}

fn validate_campaign_dir_slug(dir_slug: &str) -> Result<&str, String> {
    let trimmed = dir_slug.trim();
    if trimmed.is_empty()
        || trimmed.len() > 96
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(format!("Unsafe campaign worktree slug: {trimmed}"));
    }
    Ok(trimmed)
}

/// Provisions an isolated D1 per-slice worktree under `.kite/worktrees/campaign-<dir_slug>`
/// on an `auto/evolve-*` branch created from current `HEAD`, never touching the main working tree.
pub fn provision_campaign_worktree(
    repo_root: &Path,
    branch_name: &str,
    dir_slug: &str,
) -> Result<PathBuf, String> {
    validate_campaign_branch_name(branch_name)?;
    let safe_slug = validate_campaign_dir_slug(dir_slug)?;
    let worktrees_dir = repo_root.join(".kite").join("worktrees");
    fs::create_dir_all(&worktrees_dir).map_err(|err| err.to_string())?;
    let wt_path = worktrees_dir.join(format!("campaign-{safe_slug}"));
    let wt_str = wt_path.to_string_lossy().to_string();
    let out = crate::git::run_git(repo_root, &["worktree", "add", "-b", branch_name, &wt_str])
        .map_err(|err| err.message)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git worktree add ({branch_name}) failed")
        } else {
            stderr
        });
    }
    link_worktree_node_modules(repo_root, &wt_path);
    sync_worktree_cargo_config(repo_root, &wt_path);
    Ok(wt_path)
}

/// Removes a campaign worktree safely when it resides inside `<repo_root>/.kite/worktrees/`.
pub fn remove_campaign_worktree(
    repo_root: &Path,
    wt_path: &Path,
    force: bool,
) -> Result<(), String> {
    if !wt_path.exists() {
        return Ok(());
    }
    let expected_root = repo_root.join(".kite").join("worktrees");
    let canonical_root = fs::canonicalize(&expected_root).unwrap_or(expected_root);
    let canonical_wt = fs::canonicalize(wt_path).map_err(|e| e.to_string())?;
    if !canonical_wt.starts_with(&canonical_root) {
        return Err("Refusing to remove worktree outside .kite/worktrees.".to_string());
    }
    let wt_str = wt_path.to_string_lossy().to_string();
    let args: Vec<&str> = if force {
        vec!["worktree", "remove", "--force", &wt_str]
    } else {
        vec!["worktree", "remove", &wt_str]
    };
    unlink_worktree_node_modules(wt_path);
    let out = crate::git::run_git(repo_root, &args).map_err(|err| err.message)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "git worktree remove failed".to_string()
        } else {
            stderr
        });
    }
    Ok(())
}

/// Locally merges an accepted `auto/evolve-*` campaign branch (`--no-ff`) after verifying
/// no uncommitted changes in the main repo collide with files touched by the slice. Never pushes.
pub fn merge_campaign_branch_into_current(
    repo_root: &Path,
    branch_name: &str,
) -> Result<String, String> {
    validate_campaign_branch_name(branch_name)?;

    let status_out =
        crate::git::run_git(repo_root, &["status", "--porcelain"]).map_err(|e| e.message)?;
    if !status_out.status.success() {
        return Err("Failed to inspect repository status before merge.".to_string());
    }
    let dirty_lines: Vec<String> = String::from_utf8_lossy(&status_out.stdout)
        .lines()
        .filter(|l| l.len() > 3)
        .map(|l| l[3..].trim().replace('\\', "/"))
        .collect();

    if !dirty_lines.is_empty() {
        let range = format!("HEAD...{branch_name}");
        let diff_out = crate::git::run_git(repo_root, &["diff", "--name-only", &range])
            .map_err(|e| e.message)?;
        if !diff_out.status.success() {
            return Err(format!(
                "Could not inspect branch diff for '{branch_name}' against dirty working tree."
            ));
        }
        let touched: HashSet<String> = String::from_utf8_lossy(&diff_out.stdout)
            .lines()
            .map(|l| l.trim().replace('\\', "/"))
            .filter(|l| !l.is_empty())
            .collect();
        let conflicts: Vec<&str> = dirty_lines
            .iter()
            .filter(|p| touched.contains(*p))
            .map(String::as_str)
            .collect();
        if !conflicts.is_empty() {
            return Err(format!(
                "Main workspace has uncommitted edits colliding with '{branch_name}': {}",
                conflicts.join(", ")
            ));
        }
    }

    let merge_msg = format!("merge(campaign): accept {branch_name}");
    let merge_out = crate::git::run_git(
        repo_root,
        &["merge", "--no-ff", branch_name, "-m", &merge_msg],
    )
    .map_err(|e| e.message)?;
    if !merge_out.status.success() {
        let _ = crate::git::run_git(repo_root, &["merge", "--abort"]);
        let stderr = String::from_utf8_lossy(&merge_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&merge_out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("Local merge failed for '{branch_name}'.")
        } else {
            format!("Local merge failed for '{branch_name}': {detail}")
        });
    }

    let sha_out =
        crate::git::run_git(repo_root, &["rev-parse", "HEAD"]).map_err(|e| e.message)?;
    Ok(String::from_utf8_lossy(&sha_out.stdout).trim().to_string())
}

/// Deletes a local `auto/evolve-*` branch safely.
pub fn delete_campaign_branch(repo_root: &Path, branch_name: &str) -> Result<(), String> {
    validate_campaign_branch_name(branch_name)?;
    let out = crate::git::run_git(repo_root, &["branch", "-D", branch_name])
        .map_err(|e| e.message)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Failed to delete local branch '{branch_name}'.")
        } else {
            stderr
        });
    }
    Ok(())
}

/// Validates an isolated routine branch name (`auto/routine-<slug>` or `auto/daily-<slug>`).
pub fn validate_routine_branch_name(branch_name: &str) -> Result<(), String> {
    let trimmed = branch_name.trim();
    let valid_prefix = if let Some(rest) = trimmed.strip_prefix("auto/routine-") {
        !rest.is_empty()
    } else if let Some(rest) = trimmed.strip_prefix("auto/daily-") {
        !rest.is_empty()
    } else {
        false
    };
    if !valid_prefix {
        return Err(
            "Routine branch name must start with 'auto/routine-' or 'auto/daily-'.".to_string(),
        );
    }
    if trimmed.len() > 160
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.ends_with('/')
        || trimmed.ends_with(".lock")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_'))
    {
        return Err(format!("Unsafe routine branch name: {trimmed}"));
    }
    Ok(())
}

/// Provisions an isolated routine worktree under `.kite/worktrees/routine-<dir_slug>`
/// on an `auto/routine-*` or `auto/daily-*` branch created from current `HEAD`.
pub fn provision_routine_worktree(
    repo_root: &Path,
    branch_name: &str,
    dir_slug: &str,
) -> Result<PathBuf, String> {
    validate_routine_branch_name(branch_name)?;
    let safe_slug = validate_campaign_dir_slug(dir_slug)?;
    let worktrees_dir = repo_root.join(".kite").join("worktrees");
    fs::create_dir_all(&worktrees_dir).map_err(|err| err.to_string())?;
    let wt_path = worktrees_dir.join(format!("routine-{safe_slug}"));
    let wt_str = wt_path.to_string_lossy().to_string();
    let out = crate::git::run_git(repo_root, &["worktree", "add", "-b", branch_name, &wt_str])
        .map_err(|err| err.message)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git worktree add ({branch_name}) failed")
        } else {
            stderr
        });
    }
    link_worktree_node_modules(repo_root, &wt_path);
    sync_worktree_cargo_config(repo_root, &wt_path);
    Ok(wt_path)
}

/// Removes a routine worktree safely when it resides inside `<repo_root>/.kite/worktrees/`.
pub fn remove_routine_worktree(
    repo_root: &Path,
    wt_path: &Path,
    force: bool,
) -> Result<(), String> {
    remove_campaign_worktree(repo_root, wt_path, force)
}

/// Deletes a local `auto/routine-*` or `auto/daily-*` branch safely.
pub fn delete_routine_branch(repo_root: &Path, branch_name: &str) -> Result<(), String> {
    validate_routine_branch_name(branch_name)?;
    let out = crate::git::run_git(repo_root, &["branch", "-D", branch_name])
        .map_err(|e| e.message)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Failed to delete local branch '{branch_name}'.")
        } else {
            stderr
        });
    }
    Ok(())
}

/// Locally merges an isolated `auto/evolve-*`, `auto/routine-*`, or `auto/daily-*` branch
/// (`--no-ff`) after verifying no uncommitted changes in the main repo collide with its diff.
/// Never pushes to any remote.
pub fn merge_isolated_branch_into_current(
    repo_root: &Path,
    branch_name: &str,
) -> Result<String, String> {
    if branch_name.trim().starts_with("auto/evolve-") {
        return merge_campaign_branch_into_current(repo_root, branch_name);
    }
    validate_routine_branch_name(branch_name)?;

    let status_out =
        crate::git::run_git(repo_root, &["status", "--porcelain"]).map_err(|e| e.message)?;
    if !status_out.status.success() {
        return Err("Failed to inspect repository status before merge.".to_string());
    }
    let dirty_lines: Vec<String> = String::from_utf8_lossy(&status_out.stdout)
        .lines()
        .filter(|l| l.len() > 3)
        .map(|l| l[3..].trim().replace('\\', "/"))
        .collect();

    if !dirty_lines.is_empty() {
        let range = format!("HEAD...{branch_name}");
        let diff_out = crate::git::run_git(repo_root, &["diff", "--name-only", &range])
            .map_err(|e| e.message)?;
        if !diff_out.status.success() {
            return Err(format!(
                "Could not inspect branch diff for '{branch_name}' against dirty working tree."
            ));
        }
        let touched: HashSet<String> = String::from_utf8_lossy(&diff_out.stdout)
            .lines()
            .map(|l| l.trim().replace('\\', "/"))
            .filter(|l| !l.is_empty())
            .collect();
        let conflicts: Vec<&str> = dirty_lines
            .iter()
            .filter(|p| touched.contains(*p))
            .map(String::as_str)
            .collect();
        if !conflicts.is_empty() {
            return Err(format!(
                "Main workspace has uncommitted edits colliding with '{branch_name}': {}",
                conflicts.join(", ")
            ));
        }
    }

    let merge_msg = format!("merge(routine): accept {branch_name}");
    let merge_out = crate::git::run_git(
        repo_root,
        &["merge", "--no-ff", branch_name, "-m", &merge_msg],
    )
    .map_err(|e| e.message)?;
    if !merge_out.status.success() {
        let _ = crate::git::run_git(repo_root, &["merge", "--abort"]);
        let stderr = String::from_utf8_lossy(&merge_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&merge_out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("Local merge failed for '{branch_name}'.")
        } else {
            format!("Local merge failed for '{branch_name}': {detail}")
        });
    }

    let sha_out =
        crate::git::run_git(repo_root, &["rev-parse", "HEAD"]).map_err(|e| e.message)?;
    Ok(String::from_utf8_lossy(&sha_out.stdout).trim().to_string())
}

#[cfg(test)]
mod campaign_worktree_tests {
    use super::*;
    use uuid::Uuid;

    struct CleanupDir(PathBuf);
    impl Drop for CleanupDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn campaign_worktree_isolates_dirty_main_repo_and_supports_local_merge() {
        let tmp = std::env::temp_dir().join(format!("kite-campaign-wt-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let _cleanup = CleanupDir(tmp.clone());

        let init = crate::git::run_git(&tmp, &["init"]).unwrap();
        assert!(init.status.success());
        let _ = crate::git::run_git(&tmp, &["config", "user.email", "test@kite.local"]);
        let _ = crate::git::run_git(&tmp, &["config", "user.name", "Kite Test"]);

        fs::write(tmp.join("README.md"), "base\n").unwrap();
        fs::write(tmp.join("notes.txt"), "initial\n").unwrap();
        let add = crate::git::run_git(&tmp, &["add", "."]).unwrap();
        assert!(add.status.success());
        let commit = crate::git::run_git(&tmp, &["commit", "-m", "chore: base"]).unwrap();
        assert!(commit.status.success());

        // Dirty file in main repo must stay untouched by campaign worktree writes.
        fs::write(tmp.join("notes.txt"), "user dirty edit\n").unwrap();

        let branch = "auto/evolve-thread-ux-slice01";
        let wt_path = provision_campaign_worktree(&tmp, branch, "c1-slice01").unwrap();
        assert!(wt_path.exists());

        fs::write(wt_path.join("feature.txt"), "campaign improvement\n").unwrap();
        assert!(crate::git::run_git(&wt_path, &["add", "feature.txt"]).unwrap().status.success());
        assert!(
            crate::git::run_git(&wt_path, &["commit", "-m", "feat: add improvement"])
                .unwrap()
                .status
                .success()
        );

        // User's main checkout must still preserve its dirty file untouched.
        assert_eq!(fs::read_to_string(tmp.join("notes.txt")).unwrap(), "user dirty edit\n");
        assert!(!tmp.join("feature.txt").exists());

        remove_campaign_worktree(&tmp, &wt_path, false).unwrap();
        assert!(!wt_path.exists());

        let merge_sha = merge_campaign_branch_into_current(&tmp, branch).unwrap();
        assert!(!merge_sha.is_empty());
        assert_eq!(
            fs::read_to_string(tmp.join("feature.txt")).unwrap().replace("\r\n", "\n"),
            "campaign improvement\n"
        );
        assert_eq!(
            fs::read_to_string(tmp.join("notes.txt")).unwrap().replace("\r\n", "\n"),
            "user dirty edit\n"
        );

        delete_campaign_branch(&tmp, branch).unwrap();
    }

    #[test]
    fn campaign_worktree_rejects_unsafe_branch_names() {
        let tmp = std::env::temp_dir();
        assert!(provision_campaign_worktree(&tmp, "main", "s1").is_err());
        assert!(provision_campaign_worktree(&tmp, "auto/evolve-a..b", "s1").is_err());
        assert!(merge_campaign_branch_into_current(&tmp, "feat/other").is_err());
    }

    #[test]
    fn merge_subagent_worktree_applies_modified_and_new_files_and_cleans_up() {
        let tmp = std::env::temp_dir().join(format!("kite-subagent-wt-merge-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let _cleanup = CleanupDir(tmp.clone());

        assert!(crate::git::run_git(&tmp, &["init"]).unwrap().status.success());
        let _ = crate::git::run_git(&tmp, &["config", "user.email", "test@kite.local"]);
        let _ = crate::git::run_git(&tmp, &["config", "user.name", "Kite Test"]);

        fs::write(tmp.join("app.txt"), "line1\nline2\n").unwrap();
        assert!(crate::git::run_git(&tmp, &["add", "."]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["commit", "-m", "chore: base"]).unwrap().status.success());

        let wt_path = provision_subagent_worktree(&tmp, "share", "m1").unwrap();
        assert!(wt_path.exists());

        fs::write(wt_path.join("app.txt"), "line1\nline2-updated\n").unwrap();
        fs::write(wt_path.join("added.txt"), "brand new file\n").unwrap();

        let outcome =
            merge_subagent_worktree_into_current(&tmp, &wt_path, "hunter-1", "share", true)
                .expect("clean merge");
        assert_eq!(outcome.strategy, "patch");
        assert!(outcome.cleaned_up);
        assert!(!wt_path.exists());
        assert_eq!(outcome.files_changed, vec!["added.txt", "app.txt"]);
        assert_eq!(
            fs::read_to_string(tmp.join("app.txt")).unwrap().replace("\r\n", "\n"),
            "line1\nline2-updated\n"
        );
        assert_eq!(
            fs::read_to_string(tmp.join("added.txt")).unwrap().replace("\r\n", "\n"),
            "brand new file\n"
        );
    }

    #[test]
    fn merge_subagent_worktree_preserves_worktree_on_conflict() {
        let tmp = std::env::temp_dir().join(format!("kite-subagent-wt-conflict-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let _cleanup = CleanupDir(tmp.clone());

        assert!(crate::git::run_git(&tmp, &["init"]).unwrap().status.success());
        let _ = crate::git::run_git(&tmp, &["config", "user.email", "test@kite.local"]);
        let _ = crate::git::run_git(&tmp, &["config", "user.name", "Kite Test"]);

        fs::write(tmp.join("shared.txt"), "alpha\nbeta\n").unwrap();
        assert!(crate::git::run_git(&tmp, &["add", "."]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["commit", "-m", "chore: base"]).unwrap().status.success());

        let wt_path = provision_subagent_worktree(&tmp, "share", "m2").unwrap();
        // Conflicting edit in main repo + worker worktree on the same line.
        fs::write(tmp.join("shared.txt"), "main-edit\nbeta\n").unwrap();
        assert!(crate::git::run_git(&tmp, &["add", "shared.txt"]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["commit", "-m", "chore: main edit"]).unwrap().status.success());

        fs::write(wt_path.join("shared.txt"), "worker-edit\nbeta\n").unwrap();

        let err = merge_subagent_worktree_into_current(&tmp, &wt_path, "hunter-2", "share", true)
            .expect_err("conflict should fail without deleting worktree");
        assert!(err.to_ascii_lowercase().contains("conflict") || err.contains("preserved"));
        assert!(wt_path.exists(), "worker worktree must stay intact on conflict");
        assert_eq!(
            fs::read_to_string(wt_path.join("shared.txt")).unwrap().replace("\r\n", "\n"),
            "worker-edit\nbeta\n"
        );
        assert_eq!(
            fs::read_to_string(tmp.join("shared.txt")).unwrap().replace("\r\n", "\n"),
            "main-edit\nbeta\n"
        );
    }

    #[test]
    fn resolve_shared_cargo_target_dir_prefers_src_tauri_then_root() {
        let tmp = std::env::temp_dir().join(format!("kite-cargo-target-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let _cleanup = CleanupDir(tmp.clone());

        assert_eq!(resolve_shared_cargo_target_dir(&tmp), None);

        fs::write(tmp.join("Cargo.toml"), "[package]\nname = \"root\"\n").unwrap();
        assert_eq!(resolve_shared_cargo_target_dir(&tmp), Some(tmp.join("target")));

        fs::create_dir_all(tmp.join("src-tauri")).unwrap();
        fs::write(
            tmp.join("src-tauri").join("Cargo.toml"),
            "[package]\nname = \"tauri\"\n",
        )
        .unwrap();
        assert_eq!(
            resolve_shared_cargo_target_dir(&tmp),
            Some(tmp.join("src-tauri").join("target"))
        );
    }

    #[test]
    fn link_and_unlink_worktree_node_modules_preserves_repo_contents() {
        let tmp = std::env::temp_dir().join(format!("kite-wt-nm-{}", Uuid::new_v4()));
        let repo_root = tmp.join("repo");
        let repo_nm = repo_root.join("node_modules");
        let wt_path = tmp.join("wt");
        fs::create_dir_all(repo_nm.join("pkg")).unwrap();
        fs::create_dir_all(&wt_path).unwrap();
        let _cleanup = CleanupDir(tmp);

        let sentinel = repo_nm.join("pkg").join("index.js");
        fs::write(&sentinel, "module.exports = 42;\n").unwrap();

        link_worktree_node_modules(&repo_root, &wt_path);
        let wt_nm = wt_path.join("node_modules");
        assert!(wt_nm.exists(), "worktree node_modules link should exist");
        assert!(
            wt_nm.join("pkg").join("index.js").is_file(),
            "linked node_modules should expose repo package files"
        );

        unlink_worktree_node_modules(&wt_path);
        assert!(
            fs::symlink_metadata(&wt_nm).is_err(),
            "worktree node_modules link should be removed"
        );
        assert!(
            sentinel.is_file(),
            "repo_root/node_modules contents must remain untouched after unlink"
        );
    }

    #[test]
    fn link_worktree_node_modules_handles_forward_slash_paths_and_normalizes_cargo_target() {
        let tmp = std::env::temp_dir().join(format!("kite-wt-slash-{}", Uuid::new_v4()));
        let repo_root = tmp.join("repo");
        let repo_nm = repo_root.join("node_modules");
        let wt_path = tmp.join("wt");
        fs::create_dir_all(repo_nm.join("vitest")).unwrap();
        fs::create_dir_all(repo_root.join("src-tauri")).unwrap();
        fs::write(
            repo_root.join("src-tauri").join("Cargo.toml"),
            "[package]\nname = \"demo\"\n",
        )
        .unwrap();
        fs::create_dir_all(repo_root.join(".cargo")).unwrap();
        fs::write(
            repo_root.join(".cargo").join("config.toml"),
            "[build]\njobs = 6\n",
        )
        .unwrap();
        fs::create_dir_all(&wt_path).unwrap();
        let _cleanup = CleanupDir(tmp);

        // Simulate `git rev-parse --show-toplevel` output on Windows (forward slashes).
        let fwd_repo = PathBuf::from(repo_root.to_string_lossy().replace('\\', "/"));
        let fwd_wt = PathBuf::from(wt_path.to_string_lossy().replace('\\', "/"));

        link_worktree_node_modules(&fwd_repo, &fwd_wt);
        assert!(
            wt_path.join("node_modules").join("vitest").is_dir(),
            "junction creation must succeed even when repo/worktree paths use forward slashes"
        );

        let target = resolve_shared_cargo_target_dir(&fwd_repo).expect("shared target dir");
        #[cfg(windows)]
        assert!(
            !target.to_string_lossy().contains('/'),
            "CARGO_TARGET_DIR on Windows must not contain mixed forward slashes: {}",
            target.display()
        );

        sync_worktree_cargo_config(&fwd_repo, &fwd_wt);
        assert_eq!(
            fs::read_to_string(wt_path.join(".cargo").join("config.toml")).unwrap(),
            "[build]\njobs = 6\n"
        );

        // Existing worktree config must never be clobbered.
        fs::write(wt_path.join(".cargo").join("config.toml"), "[build]\njobs = 4\n").unwrap();
        sync_worktree_cargo_config(&fwd_repo, &fwd_wt);
        assert_eq!(
            fs::read_to_string(wt_path.join(".cargo").join("config.toml")).unwrap(),
            "[build]\njobs = 4\n"
        );

        unlink_worktree_node_modules(&wt_path);
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorktreeMergeOutcome {
    pub member_name: String,
    pub worktree_path: String,
    pub strategy: String, // "patch" | "branch-merge" | "no-changes"
    pub files_changed: Vec<String>,
    pub cleaned_up: bool,
    pub summary: String,
}

struct TempPatchGuard(PathBuf);
impl Drop for TempPatchGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

fn cleanup_subagent_worktree(repo_root: &Path, worktree_path: &Path, wt_branch: &str) -> bool {
    unlink_worktree_node_modules(worktree_path);
    let wt_str = worktree_path.to_string_lossy().to_string();
    let rm_ok = crate::git::run_git(repo_root, &["worktree", "remove", "--force", &wt_str])
        .map(|o| o.status.success())
        .unwrap_or(false);
    if wt_branch.starts_with("kite/subagent-") {
        let _ = crate::git::run_git(repo_root, &["branch", "-D", wt_branch]);
    }
    rm_ok
}

fn git_trimmed_stdout(dir: &Path, args: &[&str]) -> Option<String> {
    let out = crate::git::run_git(dir, args).ok()?;
    if !out.status.success() {
        return None;
    }
    let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if val.is_empty() {
        None
    } else {
        Some(val)
    }
}

/// Safely harvests committed and uncommitted edits from an isolated subagent worktree into
/// `repo_root` via 3-way patch apply. Preserves the worktree untouched if conflicts occur.
pub fn merge_subagent_worktree_into_current(
    repo_root: &Path,
    worktree_path: &Path,
    member_name: &str,
    workspace_mode: &str,
    cleanup: bool,
) -> Result<WorktreeMergeOutcome, String> {
    if !repo_root.exists() {
        return Err(format!("Repository root does not exist: {}", repo_root.display()));
    }
    if !worktree_path.exists() {
        return Err(format!("Worktree path does not exist: {}", worktree_path.display()));
    }
    let canonical_root = fs::canonicalize(repo_root).unwrap_or_else(|_| repo_root.to_path_buf());
    let canonical_wt = fs::canonicalize(worktree_path).unwrap_or_else(|_| worktree_path.to_path_buf());
    if canonical_wt == canonical_root {
        return Err("Refusing to merge main repository into itself.".to_string());
    }

    let inside = git_trimmed_stdout(worktree_path, &["rev-parse", "--is-inside-work-tree"]);
    if inside.as_deref() != Some("true") {
        return Err(format!("Path is not a git worktree: {}", worktree_path.display()));
    }
    let git_dir = git_trimmed_stdout(worktree_path, &["rev-parse", "--git-dir"]);
    let common_dir = git_trimmed_stdout(worktree_path, &["rev-parse", "--git-common-dir"]);
    if git_dir.is_some() && git_dir == common_dir {
        return Err(format!(
            "Refusing to merge non-linked repository directory: {}",
            worktree_path.display()
        ));
    }

    let wt_branch = git_trimmed_stdout(worktree_path, &["rev-parse", "--abbrev-ref", "HEAD"])
        .unwrap_or_default();
    let repo_head_sha = git_trimmed_stdout(repo_root, &["rev-parse", "HEAD"]);
    let wt_head_sha = git_trimmed_stdout(worktree_path, &["rev-parse", "HEAD"]);

    let status_out =
        crate::git::run_git(worktree_path, &["status", "--porcelain"]).map_err(|e| e.message)?;
    if !status_out.status.success() {
        return Err("Failed to inspect worktree status before merge.".to_string());
    }
    let has_untracked = String::from_utf8_lossy(&status_out.stdout)
        .lines()
        .any(|l| l.starts_with("??"));
    if has_untracked {
        let add_out = crate::git::run_git(worktree_path, &["add", "-N", "."])
            .map_err(|e| e.message)?;
        if !add_out.status.success() {
            let stderr = String::from_utf8_lossy(&add_out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "Failed to stage untracked files for diff in worktree.".to_string()
            } else {
                stderr
            });
        }
    }

    let (diff_base, has_branch_commits) = match (repo_head_sha.as_deref(), wt_head_sha.as_deref()) {
        (Some(r_head), Some(w_head)) if r_head != w_head => {
            let base = git_trimmed_stdout(worktree_path, &["merge-base", r_head, "HEAD"])
                .unwrap_or_else(|| "HEAD".to_string());
            (base, true)
        }
        _ => ("HEAD".to_string(), false),
    };

    let names_out = crate::git::run_git(worktree_path, &["diff", "--name-only", &diff_base])
        .map_err(|e| e.message)?;
    if !names_out.status.success() {
        let stderr = String::from_utf8_lossy(&names_out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Failed to list changed files in worktree.".to_string()
        } else {
            stderr
        });
    }
    let files_changed: Vec<String> = String::from_utf8_lossy(&names_out.stdout)
        .lines()
        .map(|l| l.trim().replace('\\', "/"))
        .filter(|l| !l.is_empty())
        .collect();

    if files_changed.is_empty() {
        let cleaned_up = if cleanup {
            cleanup_subagent_worktree(repo_root, worktree_path, &wt_branch)
        } else {
            false
        };
        return Ok(WorktreeMergeOutcome {
            member_name: member_name.to_string(),
            worktree_path: worktree_path.to_string_lossy().to_string(),
            strategy: "no-changes".to_string(),
            files_changed,
            cleaned_up,
            summary: format!("@{member_name} worktree had no changes to merge."),
        });
    }

    let patch_out = crate::git::run_git(worktree_path, &["diff", "--binary", &diff_base])
        .map_err(|e| e.message)?;
    if !patch_out.status.success() {
        let stderr = String::from_utf8_lossy(&patch_out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "Failed to generate worktree patch.".to_string()
        } else {
            stderr
        });
    }

    let patch_file = std::env::temp_dir().join(format!(
        "kite-wt-merge-{}.patch",
        uuid::Uuid::new_v4().simple()
    ));
    let _patch_guard = TempPatchGuard(patch_file.clone());
    fs::write(&patch_file, &patch_out.stdout)
        .map_err(|e| format!("Failed to write temporary patch file: {e}"))?;
    let patch_str = patch_file.to_string_lossy().to_string();

    let check_out = crate::git::run_git(repo_root, &["apply", "--check", &patch_str])
        .map_err(|e| e.message)?;
    if !check_out.status.success() {
        let stderr = String::from_utf8_lossy(&check_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&check_out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!(
            "Merge conflict applying changes from @{member_name} ({workspace_mode}); worktree preserved at {}: {detail}",
            worktree_path.display()
        ));
    }

    let apply_out = crate::git::run_git(repo_root, &["apply", &patch_str])
        .map_err(|e| e.message)?;
    if !apply_out.status.success() {
        let stderr = String::from_utf8_lossy(&apply_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&apply_out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(format!(
            "Failed to apply worktree patch from @{member_name}; worktree preserved at {}: {detail}",
            worktree_path.display()
        ));
    }

    let cleaned_up = if cleanup {
        cleanup_subagent_worktree(repo_root, worktree_path, &wt_branch)
    } else {
        false
    };
    let strategy = if has_branch_commits {
        "branch-merge".to_string()
    } else {
        "patch".to_string()
    };
    let count = files_changed.len();
    let summary = format!(
        "Merged {count} file(s) from @{member_name} via {strategy} (cleaned_up={cleaned_up})."
    );

    Ok(WorktreeMergeOutcome {
        member_name: member_name.to_string(),
        worktree_path: worktree_path.to_string_lossy().to_string(),
        strategy,
        files_changed,
        cleaned_up,
        summary,
    })
}

pub(crate) fn try_remove_clean_worktree(child_thread_id: &str) {
    let wt_info = threads().lock().ok().and_then(|all| {
        let child = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))?;
        let wt = child.get("worktreePath").and_then(Value::as_str)?.to_string();
        let ws_mode = child
            .get("workspaceMode")
            .and_then(Value::as_str)
            .unwrap_or("inherit")
            .to_string();
        Some((wt, ws_mode))
    });
    let Some((wt_str, ws_mode)) = wt_info else {
        return;
    };
    try_remove_clean_worktree_path(&wt_str, &ws_mode);
}
