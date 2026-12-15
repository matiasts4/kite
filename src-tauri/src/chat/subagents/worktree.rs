use std::collections::{BTreeMap, BTreeSet, HashSet};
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

/// Returns `true` when `repo_root` has any uncommitted or untracked changes in `git status --porcelain`.
pub fn is_working_tree_dirty(repo_root: &Path) -> Result<bool, String> {
    let status_out =
        crate::git::run_git(repo_root, &["status", "--porcelain"]).map_err(|e| e.message)?;
    if !status_out.status.success() {
        return Err("Failed to inspect repository status.".to_string());
    }
    Ok(!String::from_utf8_lossy(&status_out.stdout)
        .trim()
        .is_empty())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CampaignIntegrationMergeResult {
    pub merged: bool,
    pub slice_id: String,
    pub branch_name: String,
    pub integration_path: PathBuf,
    pub integration_branch: String,
    pub merge_commit_sha: Option<String>,
    pub conflicts: Vec<String>,
    pub message: String,
}

/// Locally merges an accepted `auto/evolve-*` campaign branch (`--no-ff`) into the persistent
/// `kite/integration` worktree without touching the main checkout. On merge conflict, cleanly
/// aborts the merge so `kite/integration` remains usable and returns `merged: false` with
/// sorted conflicting file paths.
pub fn merge_campaign_branch_into_integration(
    repo_root: &Path,
    slice_id: &str,
    branch_name: &str,
) -> Result<CampaignIntegrationMergeResult, String> {
    let clean_id = slice_id.trim();
    if clean_id.is_empty() {
        return Err("Slice id is required.".to_string());
    }
    let clean_branch = branch_name.trim();
    validate_campaign_branch_name(clean_branch)?;

    let _guard = integration_worktree_lock();
    let integ = ensure_integration_worktree_locked(repo_root)?;

    if is_working_tree_dirty(&integ.worktree_path)? {
        return Err(format!(
            "Integration worktree '{}' has uncommitted changes; clean or resolve before merge.",
            integ.worktree_path.display()
        ));
    }

    let subject = format!("merge(campaign): integrate {clean_branch}");
    let trailers = format!("Campaign-Slice-Id: {clean_id}\nCampaign-Branch: {clean_branch}");
    let mut args: Vec<&str> = Vec::new();
    if !git_has_author_identity(&integ.worktree_path) {
        args.extend([
            "-c",
            "user.name=Kite Integration",
            "-c",
            "user.email=integration@kite.local",
        ]);
    }
    args.extend([
        "merge",
        "--no-ff",
        clean_branch,
        "-m",
        &subject,
        "-m",
        &trailers,
    ]);

    let merge_out = crate::git::run_git(&integ.worktree_path, &args).map_err(|err| err.message)?;
    if merge_out.status.success() {
        let merge_commit_sha = git_trimmed_stdout(&integ.worktree_path, &["rev-parse", "HEAD"]);
        return Ok(CampaignIntegrationMergeResult {
            merged: true,
            slice_id: clean_id.to_string(),
            branch_name: clean_branch.to_string(),
            integration_path: integ.worktree_path,
            integration_branch: INTEGRATION_WORKTREE_BRANCH.to_string(),
            merge_commit_sha,
            conflicts: Vec::new(),
            message: format!(
                "Integrated campaign slice '{clean_id}' ({clean_branch}) into {INTEGRATION_WORKTREE_BRANCH}."
            ),
        });
    }

    let diff_u = crate::git::run_git(
        &integ.worktree_path,
        &["diff", "--name-only", "--diff-filter=U"],
    )
    .map_err(|err| err.message)?;
    let mut conflicts: Vec<String> = String::from_utf8_lossy(&diff_u.stdout)
        .lines()
        .map(|l| l.trim().replace('\\', "/"))
        .filter(|l| !l.is_empty())
        .collect::<BTreeSet<String>>()
        .into_iter()
        .collect();

    let _ = crate::git::run_git(&integ.worktree_path, &["merge", "--abort"]);

    if conflicts.is_empty() {
        let stderr = String::from_utf8_lossy(&merge_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&merge_out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("Integration merge failed for campaign slice '{clean_id}' ({clean_branch}).")
        } else {
            format!(
                "Integration merge failed for campaign slice '{clean_id}' ({clean_branch}): {detail}"
            )
        });
    }

    conflicts.sort();
    Ok(CampaignIntegrationMergeResult {
        merged: false,
        slice_id: clean_id.to_string(),
        branch_name: clean_branch.to_string(),
        integration_path: integ.worktree_path,
        integration_branch: INTEGRATION_WORKTREE_BRANCH.to_string(),
        merge_commit_sha: None,
        message: format!(
            "Merge conflict integrating '{clean_branch}' into {INTEGRATION_WORKTREE_BRANCH} on: {}",
            conflicts.join(", ")
        ),
        conflicts,
    })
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

pub const INTEGRATION_WORKTREE_BRANCH: &str = "kite/integration";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MandateWorktreeProvision {
    pub mandate_id: String,
    pub slug: String,
    pub worktree_path: PathBuf,
    pub branch_name: String,
    pub shared_cargo_target_dir: PathBuf,
    pub reused_existing: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergedMandateRef {
    pub mandate_id: String,
    pub branch_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_commit_sha: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationWorktreeInfo {
    pub worktree_path: PathBuf,
    pub branch_name: String,
    pub head_sha: String,
    pub shared_cargo_target_dir: PathBuf,
    pub merged_mandates: Vec<MergedMandateRef>,
    pub created: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictingMandateInfo {
    pub mandate_id: String,
    pub branch_name: String,
    pub files: Vec<String>,
    pub relationship: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrationMergeResult {
    pub merged: bool,
    pub mandate_id: String,
    pub branch_name: String,
    pub integration_path: PathBuf,
    pub integration_branch: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub merge_commit_sha: Option<String>,
    pub conflicts: Vec<String>,
    pub conflicting_mandates: Vec<ConflictingMandateInfo>,
    pub message: String,
}

fn canonical_main_repo_root(repo_root: &Path) -> PathBuf {
    if repo_root.join(".git").is_dir() {
        repo_root.to_path_buf()
    } else {
        resolve_canonical_git_repo_root(repo_root).unwrap_or_else(|| repo_root.to_path_buf())
    }
}

/// Computes the shared Cargo `target` directory for mandate and integration worktrees so each
/// worktree reuses compiled artifacts instead of cold-compiling.
pub fn shared_cargo_target_dir_for_worktree(repo_root: &Path) -> PathBuf {
    if repo_root.join("src-tauri").join("Cargo.toml").is_file() {
        repo_root.join("src-tauri").join("target")
    } else {
        repo_root.join(".kite").join("cache").join("cargo-target")
    }
}

fn validate_mandate_slug(slug: &str) -> Result<&str, String> {
    let trimmed = slug.trim();
    if trimmed.is_empty()
        || trimmed.len() > 96
        || trimmed.contains("..")
        || trimmed.ends_with(".lock")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_'))
    {
        return Err(format!("Unsafe mandate worktree slug: {trimmed}"));
    }
    Ok(trimmed)
}

/// Validates a mandate branch name (`mandate/<slug>`), blocking path traversal and protected branches.
pub fn validate_mandate_branch_name(branch_name: &str) -> Result<(), String> {
    let trimmed = branch_name.trim();
    let Some(slug) = trimmed.strip_prefix("mandate/") else {
        return Err("Mandate branch name must start with 'mandate/'.".to_string());
    };
    if trimmed.len() > 160 || trimmed.contains("//") || trimmed.ends_with('/') {
        return Err(format!("Unsafe mandate branch name: {trimmed}"));
    }
    validate_mandate_slug(slug)?;
    Ok(())
}

fn validate_mandate_merge_branch_input(branch_name: &str) -> Result<(String, bool), String> {
    let trimmed = branch_name.trim();
    if let Some(rest) = trimmed.strip_prefix("refs/remotes/kite-node/") {
        validate_mandate_branch_name(rest)?;
        return Ok((trimmed.to_string(), true));
    }
    if let Some(rest) = trimmed.strip_prefix("kite-node/") {
        validate_mandate_branch_name(rest)?;
        return Ok((format!("refs/remotes/kite-node/{rest}"), true));
    }
    validate_mandate_branch_name(trimmed)?;
    Ok((trimmed.to_string(), false))
}

fn git_ref_exists(dir: &Path, full_ref: &str) -> bool {
    crate::git::run_git(dir, &["show-ref", "--verify", "--quiet", full_ref])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn git_has_author_identity(dir: &Path) -> bool {
    let name_ok = git_trimmed_stdout(dir, &["config", "user.name"]).is_some();
    let email_ok = git_trimmed_stdout(dir, &["config", "user.email"]).is_some();
    name_ok && email_ok
}

/// Provisions an isolated worktree under `<repo_root>/.kite/worktrees/mandate-<slug>` on branch
/// `mandate/<slug>` without mutating `repo_root`'s working tree or checked-out branch.
pub fn provision_mandate_worktree(
    repo_root: &Path,
    mandate_id: &str,
    slug: &str,
) -> Result<MandateWorktreeProvision, String> {
    let clean_id = mandate_id.trim();
    if clean_id.is_empty() {
        return Err("Mandate id is required.".to_string());
    }
    let clean_slug = validate_mandate_slug(slug)?;
    let branch_name = format!("mandate/{clean_slug}");
    validate_mandate_branch_name(&branch_name)?;

    let main_root = canonical_main_repo_root(repo_root);
    let worktrees_dir = main_root.join(".kite").join("worktrees");
    fs::create_dir_all(&worktrees_dir).map_err(|err| err.to_string())?;
    let wt_path = worktrees_dir.join(format!("mandate-{clean_slug}"));
    let shared_cargo_target_dir = shared_cargo_target_dir_for_worktree(&main_root);

    if wt_path.exists() {
        let is_wt = git_trimmed_stdout(&wt_path, &["rev-parse", "--is-inside-work-tree"]);
        let cur_branch = git_trimmed_stdout(&wt_path, &["rev-parse", "--abbrev-ref", "HEAD"]);
        if is_wt.as_deref() == Some("true") && cur_branch.as_deref() == Some(branch_name.as_str()) {
            link_worktree_node_modules(&main_root, &wt_path);
            return Ok(MandateWorktreeProvision {
                mandate_id: clean_id.to_string(),
                slug: clean_slug.to_string(),
                worktree_path: wt_path,
                branch_name,
                shared_cargo_target_dir,
                reused_existing: true,
            });
        }
        return Err(format!(
            "Mandate worktree path '{}' already exists with unexpected branch state ({cur_branch:?}).",
            wt_path.display()
        ));
    }

    let wt_str = wt_path.to_string_lossy().to_string();
    let local_ref = format!("refs/heads/{branch_name}");
    let out = if git_ref_exists(&main_root, &local_ref) {
        let _ = crate::git::run_git(&main_root, &["worktree", "prune"]);
        crate::git::run_git(&main_root, &["worktree", "add", &wt_str, &branch_name])
            .map_err(|err| err.message)?
    } else {
        crate::git::run_git(&main_root, &["worktree", "add", "-b", &branch_name, &wt_str])
            .map_err(|err| err.message)?
    };
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git worktree add ({branch_name}) failed")
        } else {
            stderr
        });
    }

    link_worktree_node_modules(&main_root, &wt_path);
    Ok(MandateWorktreeProvision {
        mandate_id: clean_id.to_string(),
        slug: clean_slug.to_string(),
        worktree_path: wt_path,
        branch_name,
        shared_cargo_target_dir,
        reused_existing: false,
    })
}

/// Fetches a mandate branch from a remote repository or node endpoint into `refs/remotes/kite-node/<branch>`
/// without touching `repo_root`'s working tree or checked-out branches.
pub fn fetch_remote_mandate_branch(
    repo_root: &Path,
    remote_or_url: &str,
    branch_name: &str,
) -> Result<String, String> {
    validate_mandate_branch_name(branch_name)?;
    let remote = remote_or_url.trim();
    if remote.is_empty() || remote.starts_with('-') {
        return Err("Invalid remote or URL for mandate branch fetch.".to_string());
    }
    let main_root = canonical_main_repo_root(repo_root);
    let clean_branch = branch_name.trim();
    let target_ref = format!("refs/remotes/kite-node/{clean_branch}");
    let refspec = format!("+refs/heads/{clean_branch}:{target_ref}");
    let out = crate::git::run_git(&main_root, &["fetch", "--no-tags", remote, &refspec])
        .map_err(|err| err.message)?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Failed to fetch remote mandate branch '{clean_branch}' from '{remote}'.")
        } else {
            stderr
        });
    }
    Ok(target_ref)
}

fn parse_mandate_trailers_from_log(wt_path: &Path) -> Vec<(String, String, String)> {
    let Ok(out) = crate::git::run_git(
        wt_path,
        &[
            "log",
            "--first-parent",
            "--merges",
            "--format=%H%x1f%B%x1e",
            "HEAD",
        ],
    ) else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let raw = String::from_utf8_lossy(&out.stdout);
    let mut entries = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed = record.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.splitn(2, '\x1f');
        let sha = parts.next().unwrap_or("").trim().to_string();
        let body = parts.next().unwrap_or("");
        let mut mandate_id = None;
        let mut mandate_branch = None;
        for line in body.lines() {
            let l = line.trim();
            if let Some(val) = l.strip_prefix("Mandate-Id:") {
                let v = val.trim();
                if !v.is_empty() {
                    mandate_id = Some(v.to_string());
                }
            } else if let Some(val) = l.strip_prefix("Mandate-Branch:") {
                let v = val.trim();
                if !v.is_empty() {
                    mandate_branch = Some(v.to_string());
                }
            }
        }
        if let Some(id) = mandate_id {
            entries.push((sha, id, mandate_branch.unwrap_or_default()));
        }
    }
    entries
}

static INTEGRATION_WORKTREE_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();

fn integration_worktree_lock() -> std::sync::MutexGuard<'static, ()> {
    INTEGRATION_WORKTREE_MUTEX
        .get_or_init(|| Mutex::new(()))
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn ensure_integration_worktree_locked(repo_root: &Path) -> Result<IntegrationWorktreeInfo, String> {
    let main_root = canonical_main_repo_root(repo_root);
    let worktrees_dir = main_root.join(".kite").join("worktrees");
    fs::create_dir_all(&worktrees_dir).map_err(|err| err.to_string())?;
    let wt_path = worktrees_dir.join("integration");
    let wt_str = wt_path.to_string_lossy().to_string();

    let created = if wt_path.exists() {
        let is_wt = git_trimmed_stdout(&wt_path, &["rev-parse", "--is-inside-work-tree"]);
        let cur_branch = git_trimmed_stdout(&wt_path, &["rev-parse", "--abbrev-ref", "HEAD"]);
        if is_wt.as_deref() != Some("true")
            || cur_branch.as_deref() != Some(INTEGRATION_WORKTREE_BRANCH)
        {
            return Err(format!(
                "Integration worktree '{}' is not on expected branch '{}' (found {:?}).",
                wt_path.display(),
                INTEGRATION_WORKTREE_BRANCH,
                cur_branch
            ));
        }
        link_worktree_node_modules(&main_root, &wt_path);
        false
    } else {
        let integ_ref = format!("refs/heads/{INTEGRATION_WORKTREE_BRANCH}");
        let out = if git_ref_exists(&main_root, &integ_ref) {
            let _ = crate::git::run_git(&main_root, &["worktree", "prune"]);
            crate::git::run_git(
                &main_root,
                &["worktree", "add", &wt_str, INTEGRATION_WORKTREE_BRANCH],
            )
            .map_err(|err| err.message)?
        } else {
            crate::git::run_git(
                &main_root,
                &[
                    "worktree",
                    "add",
                    "-b",
                    INTEGRATION_WORKTREE_BRANCH,
                    &wt_str,
                ],
            )
            .map_err(|err| err.message)?
        };
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(if stderr.is_empty() {
                "git worktree add (kite/integration) failed".to_string()
            } else {
                stderr
            });
        }
        link_worktree_node_modules(&main_root, &wt_path);
        true
    };

    let head_sha = git_trimmed_stdout(&wt_path, &["rev-parse", "HEAD"])
        .ok_or_else(|| "Failed to read HEAD SHA of integration worktree.".to_string())?;
    let merged_mandates = parse_mandate_trailers_from_log(&wt_path)
        .into_iter()
        .map(|(sha, mandate_id, branch_name)| MergedMandateRef {
            mandate_id,
            branch_name,
            merge_commit_sha: Some(sha),
        })
        .collect();

    Ok(IntegrationWorktreeInfo {
        worktree_path: wt_path,
        branch_name: INTEGRATION_WORKTREE_BRANCH.to_string(),
        head_sha,
        shared_cargo_target_dir: shared_cargo_target_dir_for_worktree(&main_root),
        merged_mandates,
        created,
    })
}

/// Ensures the persistent local integration worktree exists at `<repo_root>/.kite/worktrees/integration`
/// on branch `kite/integration` without mutating `repo_root`'s working tree or checked-out branch.
pub fn ensure_integration_worktree(repo_root: &Path) -> Result<IntegrationWorktreeInfo, String> {
    let _guard = integration_worktree_lock();
    ensure_integration_worktree_locked(repo_root)
}

fn resolve_mandate_merge_ref(wt_path: &Path, branch_input: &str) -> Result<String, String> {
    let (normalized, is_explicit_remote) = validate_mandate_merge_branch_input(branch_input)?;
    if is_explicit_remote {
        if git_ref_exists(wt_path, &normalized) {
            return Ok(normalized);
        }
        return Err(format!(
            "Remote mandate branch ref '{normalized}' was not found."
        ));
    }
    let local_ref = format!("refs/heads/{normalized}");
    if git_ref_exists(wt_path, &local_ref) {
        return Ok(local_ref);
    }
    let remote_ref = format!("refs/remotes/kite-node/{normalized}");
    if git_ref_exists(wt_path, &remote_ref) {
        return Ok(remote_ref);
    }
    Err(format!(
        "Mandate branch '{normalized}' does not exist locally or under kite-node remotes."
    ))
}

fn collect_conflicting_prior_mandates(
    wt_path: &Path,
    conflicts: &[String],
    merge_base: Option<&str>,
    existing_merged_mandates: &[(String, String)],
) -> Vec<ConflictingMandateInfo> {
    let conflict_set: HashSet<&str> = conflicts.iter().map(String::as_str).collect();
    let mut by_id: BTreeMap<String, (String, BTreeSet<String>)> = BTreeMap::new();

    for (commit_sha, prev_id, prev_branch) in parse_mandate_trailers_from_log(wt_path) {
        let p1 = format!("{commit_sha}^1");
        if let Ok(diff_out) =
            crate::git::run_git(wt_path, &["diff", "--name-only", &p1, &commit_sha])
        {
            if diff_out.status.success() {
                for line in String::from_utf8_lossy(&diff_out.stdout).lines() {
                    let norm = line.trim().replace('\\', "/");
                    if conflict_set.contains(norm.as_str()) {
                        let entry = by_id
                            .entry(prev_id.clone())
                            .or_insert_with(|| (prev_branch.clone(), BTreeSet::new()));
                        if entry.0.is_empty() && !prev_branch.is_empty() {
                            entry.0 = prev_branch.clone();
                        }
                        entry.1.insert(norm);
                    }
                }
            }
        }
    }

    for (prev_id, prev_branch) in existing_merged_mandates {
        if by_id.contains_key(prev_id) {
            continue;
        }
        let Ok(prev_ref) = resolve_mandate_merge_ref(wt_path, prev_branch) else {
            continue;
        };
        let range = match merge_base {
            Some(base) if !base.is_empty() => format!("{base}..{prev_ref}"),
            _ => prev_ref.clone(),
        };
        for file in conflicts {
            if let Ok(log_out) =
                crate::git::run_git(wt_path, &["log", "-n", "1", "--format=%H", &range, "--", file])
            {
                if log_out.status.success()
                    && !String::from_utf8_lossy(&log_out.stdout).trim().is_empty()
                {
                    let entry = by_id
                        .entry(prev_id.clone())
                        .or_insert_with(|| (prev_branch.clone(), BTreeSet::new()));
                    entry.1.insert(file.clone());
                }
            }
        }
    }

    by_id
        .into_iter()
        .map(|(mandate_id, (branch_name, files))| ConflictingMandateInfo {
            mandate_id,
            branch_name,
            files: files.into_iter().collect(),
            relationship: "merged".to_string(),
        })
        .collect()
}

/// Auto-merges a ready mandate branch (`mandate/<slug>` or fetched `kite-node` ref) inside the
/// persistent `kite/integration` worktree (`--no-ff`), never mutating the main checkout.
/// On conflict, inspects unmerged paths, attributes previously merged conflicting mandates, and
/// aborts cleanly so the integration worktree remains usable.
pub fn auto_merge_ready_mandate_into_integration(
    repo_root: &Path,
    mandate_id: &str,
    branch_name: &str,
    existing_merged_mandates: &[(String, String)],
) -> Result<IntegrationMergeResult, String> {
    let clean_id = mandate_id.trim();
    if clean_id.is_empty() {
        return Err("Mandate id is required.".to_string());
    }
    let clean_branch = branch_name.trim();
    let _guard = integration_worktree_lock();
    let integ = ensure_integration_worktree_locked(repo_root)?;

    let pre_status = crate::git::run_git(&integ.worktree_path, &["status", "--porcelain"])
        .map_err(|err| err.message)?;
    if !pre_status.status.success() {
        return Err("Failed to inspect integration worktree status before merge.".to_string());
    }
    if !String::from_utf8_lossy(&pre_status.stdout)
        .trim()
        .is_empty()
    {
        return Err(format!(
            "Integration worktree '{}' has uncommitted changes; clean or resolve before auto-merge.",
            integ.worktree_path.display()
        ));
    }

    let merge_ref = resolve_mandate_merge_ref(&integ.worktree_path, clean_branch)?;
    let merge_base = git_trimmed_stdout(&integ.worktree_path, &["merge-base", "HEAD", &merge_ref]);

    let subject = format!("merge(mandate): integrate {clean_branch}");
    let trailers = format!("Mandate-Id: {clean_id}\nMandate-Branch: {clean_branch}");
    let mut args: Vec<&str> = Vec::new();
    if !git_has_author_identity(&integ.worktree_path) {
        args.extend([
            "-c",
            "user.name=Kite Integration",
            "-c",
            "user.email=integration@kite.local",
        ]);
    }
    args.extend([
        "merge",
        "--no-ff",
        &merge_ref,
        "-m",
        &subject,
        "-m",
        &trailers,
    ]);

    let merge_out = crate::git::run_git(&integ.worktree_path, &args).map_err(|err| err.message)?;
    if merge_out.status.success() {
        let merge_commit_sha = git_trimmed_stdout(&integ.worktree_path, &["rev-parse", "HEAD"]);
        return Ok(IntegrationMergeResult {
            merged: true,
            mandate_id: clean_id.to_string(),
            branch_name: clean_branch.to_string(),
            integration_path: integ.worktree_path,
            integration_branch: INTEGRATION_WORKTREE_BRANCH.to_string(),
            merge_commit_sha,
            conflicts: Vec::new(),
            conflicting_mandates: Vec::new(),
            message: format!(
                "Integrated mandate '{clean_id}' ({clean_branch}) into {INTEGRATION_WORKTREE_BRANCH}."
            ),
        });
    }

    let diff_u = crate::git::run_git(
        &integ.worktree_path,
        &["diff", "--name-only", "--diff-filter=U"],
    )
    .map_err(|err| err.message)?;
    let mut conflicts: Vec<String> = String::from_utf8_lossy(&diff_u.stdout)
        .lines()
        .map(|l| l.trim().replace('\\', "/"))
        .filter(|l| !l.is_empty())
        .collect::<BTreeSet<String>>()
        .into_iter()
        .collect();

    if conflicts.is_empty() {
        let _ = crate::git::run_git(&integ.worktree_path, &["merge", "--abort"]);
        let stderr = String::from_utf8_lossy(&merge_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&merge_out.stdout).trim().to_string();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(if detail.is_empty() {
            format!("Integration merge failed for mandate '{clean_id}' ({clean_branch}).")
        } else {
            format!("Integration merge failed for mandate '{clean_id}' ({clean_branch}): {detail}")
        });
    }

    conflicts.sort();
    let mut conflicting_mandates = collect_conflicting_prior_mandates(
        &integ.worktree_path,
        &conflicts,
        merge_base.as_deref(),
        existing_merged_mandates,
    );

    let _ = crate::git::run_git(&integ.worktree_path, &["merge", "--abort"]);

    let prior_summary = if conflicting_mandates.is_empty() {
        "previously integrated changes".to_string()
    } else {
        conflicting_mandates
            .iter()
            .map(|m| {
                if m.branch_name.is_empty() {
                    m.mandate_id.clone()
                } else {
                    format!("{} ({})", m.mandate_id, m.branch_name)
                }
            })
            .collect::<Vec<_>>()
            .join(", ")
    };

    conflicting_mandates.push(ConflictingMandateInfo {
        mandate_id: clean_id.to_string(),
        branch_name: clean_branch.to_string(),
        files: conflicts.clone(),
        relationship: "incoming".to_string(),
    });

    let message = format!(
        "Merge conflict integrating mandate '{clean_id}' ({clean_branch}) into {INTEGRATION_WORKTREE_BRANCH} on [{}]; conflicts with {prior_summary}.",
        conflicts.join(", ")
    );

    Ok(IntegrationMergeResult {
        merged: false,
        mandate_id: clean_id.to_string(),
        branch_name: clean_branch.to_string(),
        integration_path: integ.worktree_path,
        integration_branch: INTEGRATION_WORKTREE_BRANCH.to_string(),
        merge_commit_sha: None,
        conflicts,
        conflicting_mandates,
        message,
    })
}

#[cfg(test)]
mod mandate_worktree_tests {
    use super::*;
    use uuid::Uuid;

    struct CleanupDir(PathBuf);
    impl Drop for CleanupDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn init_temp_git_repo(label: &str) -> (PathBuf, CleanupDir) {
        let tmp = std::env::temp_dir().join(format!("kite-mandate-wt-{label}-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let cleanup = CleanupDir(tmp.clone());
        assert!(crate::git::run_git(&tmp, &["init"]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["config", "user.email", "test@kite.local"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&tmp, &["config", "user.name", "Kite Test"])
            .unwrap()
            .status
            .success());
        fs::write(tmp.join("README.md"), "base\n").unwrap();
        fs::write(tmp.join("shared.txt"), "base line\n").unwrap();
        assert!(crate::git::run_git(&tmp, &["add", "."]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["commit", "-m", "chore: base"])
            .unwrap()
            .status
            .success());
        (tmp, cleanup)
    }

    #[test]
    fn mandate_worktree_provisions_isolated_branch_shares_cargo_target_and_keeps_main_untouched() {
        assert!(validate_mandate_branch_name("mandate/auth-flow").is_ok());
        assert!(validate_mandate_branch_name("main").is_err());
        assert!(validate_mandate_branch_name("master").is_err());
        assert!(validate_mandate_branch_name("feat/other").is_err());
        assert!(validate_mandate_branch_name("mandate/").is_err());
        assert!(validate_mandate_branch_name("mandate/a..b").is_err());
        assert!(validate_mandate_branch_name("mandate/sub/path").is_err());
        assert!(validate_mandate_branch_name("mandate/bad.lock").is_err());

        let (tmp, _cleanup) = init_temp_git_repo("provision");
        assert_eq!(
            shared_cargo_target_dir_for_worktree(&tmp),
            tmp.join(".kite").join("cache").join("cargo-target")
        );

        fs::create_dir_all(tmp.join("src-tauri")).unwrap();
        fs::write(
            tmp.join("src-tauri").join("Cargo.toml"),
            "[package]\nname = \"kite-test\"\n",
        )
        .unwrap();
        assert_eq!(
            shared_cargo_target_dir_for_worktree(&tmp),
            tmp.join("src-tauri").join("target")
        );

        let main_branch = git_trimmed_stdout(&tmp, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        fs::write(tmp.join("README.md"), "builder dirty edit\n").unwrap();

        let prov = provision_mandate_worktree(&tmp, "mandate-1", "auth-flow").unwrap();
        assert_eq!(prov.mandate_id, "mandate-1");
        assert_eq!(prov.slug, "auth-flow");
        assert_eq!(prov.branch_name, "mandate/auth-flow");
        assert_eq!(
            prov.worktree_path,
            tmp.join(".kite").join("worktrees").join("mandate-auth-flow")
        );
        assert_eq!(prov.shared_cargo_target_dir, tmp.join("src-tauri").join("target"));
        assert!(prov.worktree_path.is_dir());

        fs::write(prov.worktree_path.join("mandate_file.txt"), "hello mandate\n").unwrap();
        assert!(crate::git::run_git(&prov.worktree_path, &["add", "mandate_file.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov.worktree_path, &["commit", "-m", "feat: mandate change"])
                .unwrap()
                .status
                .success()
        );

        // Main checkout must remain completely untouched.
        assert_eq!(
            git_trimmed_stdout(&tmp, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap(),
            main_branch
        );
        assert_eq!(
            fs::read_to_string(tmp.join("README.md")).unwrap(),
            "builder dirty edit\n"
        );
        assert!(!tmp.join("mandate_file.txt").exists());
    }

    #[test]
    fn integration_worktree_auto_merges_ready_mandate_without_touching_main_checkout() {
        let (tmp, _cleanup) = init_temp_git_repo("integrate-clean");
        let main_branch = git_trimmed_stdout(&tmp, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();

        let integ = ensure_integration_worktree(&tmp).unwrap();
        assert!(integ.created);
        assert_eq!(integ.branch_name, "kite/integration");
        assert_eq!(
            integ.worktree_path,
            tmp.join(".kite").join("worktrees").join("integration")
        );

        let prov = provision_mandate_worktree(&tmp, "mandate-a", "feature-a").unwrap();
        fs::write(prov.worktree_path.join("feature_a.txt"), "feature A\n").unwrap();
        assert!(crate::git::run_git(&prov.worktree_path, &["add", "feature_a.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov.worktree_path, &["commit", "-m", "feat: feature A"])
                .unwrap()
                .status
                .success()
        );

        let merged = auto_merge_ready_mandate_into_integration(
            &tmp,
            "mandate-a",
            &prov.branch_name,
            &[],
        )
        .unwrap();
        assert!(merged.merged);
        assert!(merged.merge_commit_sha.is_some());
        assert!(merged.conflicts.is_empty());
        assert!(merged.conflicting_mandates.is_empty());
        assert_eq!(
            fs::read_to_string(integ.worktree_path.join("feature_a.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "feature A\n"
        );

        // Main checkout stays untouched.
        assert_eq!(
            git_trimmed_stdout(&tmp, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap(),
            main_branch
        );
        assert!(!tmp.join("feature_a.txt").exists());

        let integ_again = ensure_integration_worktree(&tmp).unwrap();
        assert!(!integ_again.created);
        assert!(integ_again
            .merged_mandates
            .iter()
            .any(|m| m.mandate_id == "mandate-a"));
    }

    #[test]
    fn integration_worktree_detects_conflict_aborts_cleanly_and_names_both_mandates() {
        let (tmp, _cleanup) = init_temp_git_repo("integrate-conflict");

        let prov_a = provision_mandate_worktree(&tmp, "mandate-alpha", "alpha").unwrap();
        fs::write(prov_a.worktree_path.join("shared.txt"), "alpha line\n").unwrap();
        assert!(crate::git::run_git(&prov_a.worktree_path, &["add", "shared.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov_a.worktree_path, &["commit", "-m", "feat: alpha edit"])
                .unwrap()
                .status
                .success()
        );

        let prov_b = provision_mandate_worktree(&tmp, "mandate-beta", "beta").unwrap();
        fs::write(prov_b.worktree_path.join("shared.txt"), "beta line\n").unwrap();
        assert!(crate::git::run_git(&prov_b.worktree_path, &["add", "shared.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov_b.worktree_path, &["commit", "-m", "feat: beta edit"])
                .unwrap()
                .status
                .success()
        );

        let res_a = auto_merge_ready_mandate_into_integration(
            &tmp,
            "mandate-alpha",
            &prov_a.branch_name,
            &[],
        )
        .unwrap();
        assert!(res_a.merged);

        let res_b = auto_merge_ready_mandate_into_integration(
            &tmp,
            "mandate-beta",
            &prov_b.branch_name,
            &[("mandate-alpha".to_string(), prov_a.branch_name.clone())],
        )
        .unwrap();
        assert!(!res_b.merged);
        assert_eq!(res_b.conflicts, vec!["shared.txt"]);
        assert!(
            res_b
                .conflicting_mandates
                .iter()
                .any(|m| m.mandate_id == "mandate-alpha"),
            "expected previously merged mandate-alpha in {:?}",
            res_b.conflicting_mandates
        );
        assert!(
            res_b
                .conflicting_mandates
                .iter()
                .any(|m| m.mandate_id == "mandate-beta"),
            "expected incoming mandate-beta in {:?}",
            res_b.conflicting_mandates
        );
        assert!(res_b.message.contains("mandate-alpha"));
        assert!(res_b.message.contains("mandate-beta"));
        assert!(res_b.message.contains("shared.txt"));

        // Integration worktree must be aborted cleanly and still usable for non-conflicting mandates.
        let integ_status = git_trimmed_stdout(&res_b.integration_path, &["status", "--porcelain"]);
        assert!(
            integ_status.is_none(),
            "integration worktree should be clean after conflict abort, got: {integ_status:?}"
        );

        let prov_c = provision_mandate_worktree(&tmp, "mandate-gamma", "gamma").unwrap();
        fs::write(prov_c.worktree_path.join("gamma.txt"), "clean gamma\n").unwrap();
        assert!(crate::git::run_git(&prov_c.worktree_path, &["add", "gamma.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov_c.worktree_path, &["commit", "-m", "feat: gamma"])
                .unwrap()
                .status
                .success()
        );
        let res_c = auto_merge_ready_mandate_into_integration(
            &tmp,
            "mandate-gamma",
            &prov_c.branch_name,
            &[("mandate-alpha".to_string(), prov_a.branch_name.clone())],
        )
        .unwrap();
        assert!(res_c.merged);
    }

    #[test]
    fn remote_mandate_branch_fetches_from_bare_remote_and_merges_into_integration() {
        let root = std::env::temp_dir().join(format!("kite-mandate-remote-{}", Uuid::new_v4()));
        let bare = root.join("remote.git");
        let local = root.join("local");
        let node_clone = root.join("node-clone");
        fs::create_dir_all(&bare).unwrap();
        let _cleanup = CleanupDir(root.clone());

        assert!(crate::git::run_git(&bare, &["init", "--bare"])
            .unwrap()
            .status
            .success());

        let bare_str = bare.to_string_lossy().to_string();
        assert!(crate::git::run_git(&root, &["clone", &bare_str, "local"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&local, &["config", "user.email", "test@kite.local"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&local, &["config", "user.name", "Kite Test"])
            .unwrap()
            .status
            .success());
        fs::write(local.join("README.md"), "shared base\n").unwrap();
        assert!(crate::git::run_git(&local, &["add", "."]).unwrap().status.success());
        assert!(crate::git::run_git(&local, &["commit", "-m", "chore: base"])
            .unwrap()
            .status
            .success());
        let local_branch = git_trimmed_stdout(&local, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap();
        assert!(crate::git::run_git(&local, &["push", "-u", "origin", &local_branch])
            .unwrap()
            .status
            .success());

        // Remote node clone creates a mandate branch and pushes it to the bare repo.
        assert!(crate::git::run_git(&root, &["clone", &bare_str, "node-clone"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&node_clone, &["config", "user.email", "node@kite.local"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&node_clone, &["config", "user.name", "Kite Node"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&node_clone, &["checkout", "-b", "mandate/remote-slice"])
                .unwrap()
                .status
                .success()
        );
        fs::write(node_clone.join("remote_slice.txt"), "from remote node\n").unwrap();
        assert!(crate::git::run_git(&node_clone, &["add", "remote_slice.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&node_clone, &["commit", "-m", "feat: remote slice"])
                .unwrap()
                .status
                .success()
        );
        assert!(
            crate::git::run_git(&node_clone, &["push", "origin", "mandate/remote-slice"])
                .unwrap()
                .status
                .success()
        );

        let fetched_ref =
            fetch_remote_mandate_branch(&local, &bare_str, "mandate/remote-slice").unwrap();
        assert_eq!(fetched_ref, "refs/remotes/kite-node/mandate/remote-slice");

        let merged = auto_merge_ready_mandate_into_integration(
            &local,
            "mandate-remote",
            "mandate/remote-slice",
            &[],
        )
        .unwrap();
        assert!(merged.merged);
        assert_eq!(
            fs::read_to_string(merged.integration_path.join("remote_slice.txt"))
                .unwrap()
                .replace("\r\n", "\n"),
            "from remote node\n"
        );
        assert_eq!(
            git_trimmed_stdout(&local, &["rev-parse", "--abbrev-ref", "HEAD"]).unwrap(),
            local_branch
        );
        assert!(!local.join("remote_slice.txt").exists());
    }

    #[test]
    fn concurrent_integration_worktree_ensure_and_merge_serialize_without_deadlock() {
        let (tmp, _cleanup) = init_temp_git_repo("concurrent-merge");

        let prov_a = provision_mandate_worktree(&tmp, "mandate-c1", "c1").unwrap();
        fs::write(prov_a.worktree_path.join("c1.txt"), "c1\n").unwrap();
        assert!(crate::git::run_git(&prov_a.worktree_path, &["add", "c1.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov_a.worktree_path, &["commit", "-m", "feat: c1"])
                .unwrap()
                .status
                .success()
        );

        let prov_b = provision_mandate_worktree(&tmp, "mandate-c2", "c2").unwrap();
        fs::write(prov_b.worktree_path.join("c2.txt"), "c2\n").unwrap();
        assert!(crate::git::run_git(&prov_b.worktree_path, &["add", "c2.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov_b.worktree_path, &["commit", "-m", "feat: c2"])
                .unwrap()
                .status
                .success()
        );

        let tmp_a = tmp.clone();
        let branch_a = prov_a.branch_name.clone();
        let t1 = thread::spawn(move || {
            let _ = ensure_integration_worktree(&tmp_a)?;
            auto_merge_ready_mandate_into_integration(&tmp_a, "mandate-c1", &branch_a, &[])
        });

        let tmp_b = tmp.clone();
        let branch_b = prov_b.branch_name.clone();
        let t2 = thread::spawn(move || {
            let _ = ensure_integration_worktree(&tmp_b)?;
            auto_merge_ready_mandate_into_integration(&tmp_b, "mandate-c2", &branch_b, &[])
        });

        let r1 = t1.join().expect("thread 1 panicked").unwrap();
        let r2 = t2.join().expect("thread 2 panicked").unwrap();
        assert!(r1.merged);
        assert!(r2.merged);

        let integ = ensure_integration_worktree(&tmp).unwrap();
        assert!(integ.worktree_path.join("c1.txt").is_file());
        assert!(integ.worktree_path.join("c2.txt").is_file());
        assert!(integ.merged_mandates.iter().any(|m| m.mandate_id == "mandate-c1"));
        assert!(integ.merged_mandates.iter().any(|m| m.mandate_id == "mandate-c2"));
    }

    #[test]
    fn campaign_integration_merge_succeeds_with_dirty_main_and_aborts_cleanly_on_conflict() {
        let (tmp, _cleanup) = init_temp_git_repo("campaign-integ");

        let wt1 = provision_campaign_worktree(&tmp, "auto/evolve-integ-1", "integ1").unwrap();
        fs::write(wt1.join("shared.txt"), "from slice 1\n").unwrap();
        assert!(crate::git::run_git(&wt1, &["add", "shared.txt"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&wt1, &["commit", "-m", "feat: slice 1"])
            .unwrap()
            .status
            .success());

        let wt2 = provision_campaign_worktree(&tmp, "auto/evolve-integ-2", "integ2").unwrap();
        fs::write(wt2.join("shared.txt"), "from slice 2\n").unwrap();
        assert!(crate::git::run_git(&wt2, &["add", "shared.txt"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&wt2, &["commit", "-m", "feat: slice 2"])
            .unwrap()
            .status
            .success());

        // Dirty main checkout with same file path — must remain untouched
        fs::write(tmp.join("shared.txt"), "dirty main checkout\n").unwrap();
        assert!(is_working_tree_dirty(&tmp).unwrap());

        let res1 =
            merge_campaign_branch_into_integration(&tmp, "slice-1", "auto/evolve-integ-1").unwrap();
        assert!(res1.merged);
        assert!(res1.merge_commit_sha.is_some());
        assert_eq!(res1.integration_branch, INTEGRATION_WORKTREE_BRANCH);
        assert!(res1.integration_path.join("shared.txt").is_file());
        assert_eq!(
            fs::read_to_string(tmp.join("shared.txt")).unwrap(),
            "dirty main checkout\n"
        );

        let res2 =
            merge_campaign_branch_into_integration(&tmp, "slice-2", "auto/evolve-integ-2").unwrap();
        assert!(!res2.merged);
        assert_eq!(res2.conflicts, vec!["shared.txt".to_string()]);
        assert!(!is_working_tree_dirty(&res2.integration_path).unwrap());
    }
}
