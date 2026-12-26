//! Git Workbench IPC commands for Phase 3 (Git Graph & PR Workbench).
//!
//! Provides strict canonical workspace validation, hex commit hash and git ref
//! sanitization, bounded patch inspection, allowlisted git actions via
//! `crate::git::run_git`, and graceful `gh` PR summary lookup via
//! `crate::hidden_exec::hidden_command`.

use crate::git::run_git;
use crate::hidden_exec::hidden_command;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const MAX_PATCH_BYTES: usize = 128 * 1024;
const MAX_STASH_MESSAGE_LEN: usize = 256;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitFileStatDto {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    pub is_binary: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitDetailDto {
    pub hash: String,
    pub short_hash: String,
    pub author_name: String,
    pub author_email: String,
    pub authored_iso: String,
    pub relative_time: String,
    pub subject: String,
    pub body: String,
    pub parents: Vec<String>,
    pub files: Vec<GitCommitFileStatDto>,
    pub patch: String,
    pub patch_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeDiffDto {
    pub branch: Option<String>,
    pub files: Vec<GitCommitFileStatDto>,
    pub patch: String,
    pub patch_truncated: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorkbenchActionResultDto {
    pub ok: bool,
    pub action: String,
    pub target_ref: Option<String>,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub summary: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPrCheckDto {
    pub name: String,
    pub status: String,
    pub conclusion: Option<String>,
    pub details_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPrFileDto {
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPrSummaryDto {
    pub available: bool,
    pub unavailable_reason: Option<String>,
    pub number: Option<u64>,
    pub title: Option<String>,
    pub url: Option<String>,
    pub state: Option<String>,
    pub head_ref_name: Option<String>,
    pub base_ref_name: Option<String>,
    pub author_login: Option<String>,
    pub body: Option<String>,
    pub comment_count: u32,
    pub review_thread_count: u32,
    pub unresolved_thread_count: u32,
    pub checks: Vec<GitPrCheckDto>,
    pub files: Vec<GitPrFileDto>,
}

impl GitPrSummaryDto {
    fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            available: false,
            unavailable_reason: Some(reason.into()),
            number: None,
            title: None,
            url: None,
            state: None,
            head_ref_name: None,
            base_ref_name: None,
            author_login: None,
            body: None,
            comment_count: 0,
            review_thread_count: 0,
            unresolved_thread_count: 0,
            checks: Vec::new(),
            files: Vec::new(),
        }
    }
}

pub(crate) fn validate_workspace_dir(workspace_path: &str) -> Result<PathBuf, String> {
    let trimmed = workspace_path.trim();
    if trimmed.is_empty() {
        return Err("Workspace path cannot be empty.".to_string());
    }
    let canonical = fs::canonicalize(Path::new(trimmed))
        .map_err(|err| format!("Invalid workspace directory '{trimmed}': {err}"))?;
    let meta = fs::metadata(&canonical)
        .map_err(|err| format!("Unable to inspect workspace directory '{trimmed}': {err}"))?;
    if !meta.is_dir() {
        return Err(format!("Workspace path '{trimmed}' is not a directory."));
    }
    Ok(canonical)
}

pub(crate) fn validate_commit_hash(raw: &str) -> Result<String, String> {
    static HEX_RE: OnceLock<Regex> = OnceLock::new();
    let re = HEX_RE.get_or_init(|| {
        Regex::new(r"^[0-9a-fA-F]{4,40}$").expect("valid commit hash regex")
    });
    let trimmed = raw.trim();
    if !re.is_match(trimmed) {
        return Err(
            "Commit hash must be a valid 4-40 character hexadecimal revision.".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

pub(crate) fn validate_git_ref(raw: &str) -> Result<String, String> {
    static REF_RE: OnceLock<Regex> = OnceLock::new();
    let re = REF_RE.get_or_init(|| {
        Regex::new(r"^[A-Za-z0-9._/@^~-]{1,128}$").expect("valid git ref regex")
    });
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Target ref cannot be empty.".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("Target ref cannot start with '-'.".to_string());
    }
    if trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.contains("@{")
        || trimmed.ends_with(".lock")
        || trimmed.ends_with('/')
        || trimmed.ends_with('.')
    {
        return Err(format!("Invalid git ref '{trimmed}'."));
    }
    if !re.is_match(trimmed) {
        return Err(format!(
            "Target ref '{trimmed}' contains disallowed characters."
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_stash_message(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(msg) = raw else {
        return Ok(None);
    };
    let trimmed = msg.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > MAX_STASH_MESSAGE_LEN {
        return Err(format!(
            "Stash message exceeds maximum length of {MAX_STASH_MESSAGE_LEN} bytes."
        ));
    }
    if trimmed.contains('\0') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("Stash message cannot contain control characters.".to_string());
    }
    Ok(Some(trimmed.to_string()))
}

fn truncate_utf8_bytes(raw: &str, max_bytes: usize) -> (String, bool) {
    if raw.len() <= max_bytes {
        return (raw.to_string(), false);
    }
    let mut end = max_bytes;
    while end > 0 && !raw.is_char_boundary(end) {
        end -= 1;
    }
    (raw[..end].to_string(), true)
}

fn parse_numstat(raw: &str) -> Vec<GitCommitFileStatDto> {
    let mut files = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = line.splitn(3, '\t');
        let add_str = parts.next().unwrap_or("").trim();
        let del_str = parts.next().unwrap_or("").trim();
        let path = parts.next().unwrap_or("").trim();
        if path.is_empty() {
            continue;
        }
        let is_binary = add_str == "-" || del_str == "-";
        let additions = if is_binary {
            0
        } else {
            add_str.parse::<u32>().unwrap_or(0)
        };
        let deletions = if is_binary {
            0
        } else {
            del_str.parse::<u32>().unwrap_or(0)
        };
        files.push(GitCommitFileStatDto {
            path: path.to_string(),
            additions,
            deletions,
            is_binary,
        });
    }
    files
}

pub fn git_workbench_commit_detail_sync(
    workspace_path: &str,
    commit_hash: &str,
) -> Result<GitCommitDetailDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let hash = validate_commit_hash(commit_hash)?;

    let meta_out = run_git(
        &canon_dir,
        &[
            "show",
            "--no-patch",
            "--pretty=format:%H%x1f%h%x1f%an%x1f%ae%x1f%aI%x1f%cr%x1f%s%x1f%b%x1f%P",
            &hash,
        ],
    )
    .map_err(|err| err.message)?;

    if !meta_out.status.success() {
        let stderr = String::from_utf8_lossy(&meta_out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Commit '{hash}' was not found.")
        } else {
            stderr
        });
    }

    let meta_raw = String::from_utf8_lossy(&meta_out.stdout);
    let fields: Vec<&str> = meta_raw.split('\x1f').collect();
    if fields.len() < 9 {
        return Err("Unexpected git show metadata format.".to_string());
    }

    let numstat_out = run_git(&canon_dir, &["show", "--numstat", "--format=", &hash])
        .map_err(|err| err.message)?;
    let files = if numstat_out.status.success() {
        parse_numstat(&String::from_utf8_lossy(&numstat_out.stdout))
    } else {
        Vec::new()
    };

    let patch_out = run_git(&canon_dir, &["show", "--format=", "--patch", &hash])
        .map_err(|err| err.message)?;
    let patch_raw = if patch_out.status.success() {
        String::from_utf8_lossy(&patch_out.stdout).into_owned()
    } else {
        String::new()
    };
    let (patch, patch_truncated) = truncate_utf8_bytes(&patch_raw, MAX_PATCH_BYTES);

    let parents = fields[8]
        .split_whitespace()
        .filter(|p| !p.is_empty())
        .map(ToString::to_string)
        .collect();

    Ok(GitCommitDetailDto {
        hash: fields[0].trim().to_string(),
        short_hash: fields[1].trim().to_string(),
        author_name: fields[2].trim().to_string(),
        author_email: fields[3].trim().to_string(),
        authored_iso: fields[4].trim().to_string(),
        relative_time: fields[5].trim().to_string(),
        subject: fields[6].trim().to_string(),
        body: fields[7].trim().to_string(),
        parents,
        files,
        patch,
        patch_truncated,
    })
}

pub fn git_workbench_run_action_sync(
    workspace_path: &str,
    action: &str,
    target_ref: Option<String>,
    message: Option<String>,
) -> Result<GitWorkbenchActionResultDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let normalized_action = action.trim();

    let (args, validated_ref): (Vec<String>, Option<String>) = match normalized_action {
        "checkout" => {
            let ref_raw = target_ref
                .as_deref()
                .ok_or_else(|| "Action 'checkout' requires a targetRef.".to_string())?;
            let valid_ref = validate_git_ref(ref_raw)?;
            (
                vec!["checkout".to_string(), valid_ref.clone()],
                Some(valid_ref),
            )
        }
        "stash" => {
            let msg = validate_stash_message(message)?;
            let mut cmd_args = vec!["stash".to_string(), "push".to_string()];
            if let Some(m) = msg {
                cmd_args.push("-m".to_string());
                cmd_args.push(m);
            }
            (cmd_args, None)
        }
        "stash-pop" => (vec!["stash".to_string(), "pop".to_string()], None),
        "merge" => {
            let ref_raw = target_ref
                .as_deref()
                .ok_or_else(|| "Action 'merge' requires a targetRef.".to_string())?;
            let valid_ref = validate_git_ref(ref_raw)?;
            (
                vec![
                    "merge".to_string(),
                    "--no-edit".to_string(),
                    "--".to_string(),
                    valid_ref.clone(),
                ],
                Some(valid_ref),
            )
        }
        "rebase" => {
            let ref_raw = target_ref
                .as_deref()
                .ok_or_else(|| "Action 'rebase' requires a targetRef.".to_string())?;
            let valid_ref = validate_git_ref(ref_raw)?;
            (
                vec!["rebase".to_string(), valid_ref.clone()],
                Some(valid_ref),
            )
        }
        other => {
            return Err(format!(
                "Unsupported git workbench action '{other}'. Allowed: checkout, stash, stash-pop, merge, rebase."
            ));
        }
    };

    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_git(&canon_dir, &arg_refs).map_err(|err| err.message)?;
    let exit_code = out.status.code().unwrap_or(-1);
    let ok = out.status.success();
    let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
    let summary = if ok {
        if !stdout.is_empty() {
            stdout.lines().next().unwrap_or("Completed").to_string()
        } else if !stderr.is_empty() {
            stderr.lines().next().unwrap_or("Completed").to_string()
        } else {
            format!("git {normalized_action} completed.")
        }
    } else if !stderr.is_empty() {
        stderr.lines().next().unwrap_or("Git action failed").to_string()
    } else {
        format!("git {normalized_action} exited with code {exit_code}.")
    };

    Ok(GitWorkbenchActionResultDto {
        ok,
        action: normalized_action.to_string(),
        target_ref: validated_ref,
        stdout,
        stderr,
        exit_code,
        summary,
    })
}

pub(crate) fn parse_gh_pr_json(raw: &str) -> Result<GitPrSummaryDto, String> {
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|err| format!("Invalid gh PR JSON: {err}"))?;

    let number = val.get("number").and_then(|v| v.as_u64());
    let title = val.get("title").and_then(|v| v.as_str()).map(ToString::to_string);
    let url = val.get("url").and_then(|v| v.as_str()).map(ToString::to_string);
    let state = val.get("state").and_then(|v| v.as_str()).map(ToString::to_string);
    let head_ref_name = val
        .get("headRefName")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let base_ref_name = val
        .get("baseRefName")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let author_login = val
        .get("author")
        .and_then(|a| a.get("login"))
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let body = val.get("body").and_then(|v| v.as_str()).map(ToString::to_string);

    let comment_count = val
        .get("comments")
        .and_then(|v| v.as_array())
        .map(|arr| arr.len() as u32)
        .unwrap_or(0);

    let threads = val
        .get("reviewThreads")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let review_thread_count = threads.len() as u32;
    let unresolved_thread_count = threads
        .iter()
        .filter(|t| !t.get("isResolved").and_then(|v| v.as_bool()).unwrap_or(false))
        .count() as u32;

    let checks = val
        .get("statusCheckRollup")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .map(|item| {
                    let name = item
                        .get("name")
                        .or_else(|| item.get("context"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("check")
                        .to_string();
                    let status = item
                        .get("status")
                        .or_else(|| item.get("state"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("UNKNOWN")
                        .to_string();
                    let conclusion = item
                        .get("conclusion")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    let details_url = item
                        .get("detailsUrl")
                        .or_else(|| item.get("targetUrl"))
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    GitPrCheckDto {
                        name,
                        status,
                        conclusion,
                        details_url,
                    }
                })
                .collect()
        })
        .unwrap_or_default();

    let files = val
        .get("files")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let path = item.get("path").and_then(|v| v.as_str())?.to_string();
                    let additions = item
                        .get("additions")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as u32;
                    let deletions = item
                        .get("deletions")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as u32;
                    Some(GitPrFileDto {
                        path,
                        additions,
                        deletions,
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    Ok(GitPrSummaryDto {
        available: true,
        unavailable_reason: None,
        number,
        title,
        url,
        state,
        head_ref_name,
        base_ref_name,
        author_login,
        body,
        comment_count,
        review_thread_count,
        unresolved_thread_count,
        checks,
        files,
    })
}

pub fn git_workbench_pr_summary_sync(workspace_path: &str) -> Result<GitPrSummaryDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;

    let mut cmd = hidden_command("gh");
    cmd.current_dir(&canon_dir).args([
        "pr",
        "view",
        "--json",
        "number,title,url,state,headRefName,baseRefName,author,body,comments,reviewThreads,statusCheckRollup,files",
    ]);

    let output = match cmd.output() {
        Ok(out) => out,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return Ok(GitPrSummaryDto::unavailable(
                "GitHub CLI (gh) is not installed or not on PATH.",
            ));
        }
        Err(err) => {
            return Ok(GitPrSummaryDto::unavailable(format!(
                "Unable to launch gh CLI: {err}"
            )));
        }
    };

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let reason = if stderr.is_empty() {
            "No pull request found for the current branch or gh is offline.".to_string()
        } else {
            stderr.lines().next().unwrap_or(&stderr).to_string()
        };
        return Ok(GitPrSummaryDto::unavailable(reason));
    }

    let raw = String::from_utf8_lossy(&output.stdout);
    match parse_gh_pr_json(&raw) {
        Ok(dto) => Ok(dto),
        Err(err) => Ok(GitPrSummaryDto::unavailable(err)),
    }
}

pub fn git_workbench_worktree_diff_sync(
    workspace_path: &str,
) -> Result<GitWorktreeDiffDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;

    let branch = run_git(&canon_dir, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|out| out.status.success())
        .map(|out| String::from_utf8_lossy(&out.stdout).trim().to_string())
        .filter(|b| !b.is_empty() && b != "HEAD");

    let mut numstat_out = run_git(&canon_dir, &["diff", "--numstat", "HEAD"])
        .map_err(|err| err.message)?;
    let mut patch_out = run_git(&canon_dir, &["diff", "HEAD"]).map_err(|err| err.message)?;

    let mut files = if numstat_out.status.success() {
        parse_numstat(&String::from_utf8_lossy(&numstat_out.stdout))
    } else {
        Vec::new()
    };
    let mut patch_raw = if patch_out.status.success() {
        String::from_utf8_lossy(&patch_out.stdout).into_owned()
    } else {
        String::new()
    };

    if files.is_empty() && patch_raw.trim().is_empty() {
        numstat_out = run_git(&canon_dir, &["show", "--numstat", "--format=", "HEAD"])
            .map_err(|err| err.message)?;
        patch_out = run_git(&canon_dir, &["show", "--format=", "--patch", "HEAD"])
            .map_err(|err| err.message)?;
        if numstat_out.status.success() {
            files = parse_numstat(&String::from_utf8_lossy(&numstat_out.stdout));
        }
        if patch_out.status.success() {
            patch_raw = String::from_utf8_lossy(&patch_out.stdout).into_owned();
        }
    }

    let (patch, patch_truncated) = truncate_utf8_bytes(&patch_raw, MAX_PATCH_BYTES);
    Ok(GitWorktreeDiffDto {
        branch,
        files,
        patch,
        patch_truncated,
    })
}

#[tauri::command]
pub async fn git_workbench_commit_detail(
    workspace_path: String,
    commit_hash: String,
) -> Result<GitCommitDetailDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_workbench_commit_detail_sync(&workspace_path, &commit_hash)
    })
    .await
    .map_err(|err| format!("git_workbench_commit_detail task failed: {err}"))?
}

#[tauri::command]
pub async fn git_workbench_run_action(
    workspace_path: String,
    action: String,
    target_ref: Option<String>,
    message: Option<String>,
) -> Result<GitWorkbenchActionResultDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        git_workbench_run_action_sync(&workspace_path, &action, target_ref, message)
    })
    .await
    .map_err(|err| format!("git_workbench_run_action task failed: {err}"))?
}

#[tauri::command]
pub async fn git_workbench_worktree_diff(
    workspace_path: String,
) -> Result<GitWorktreeDiffDto, String> {
    tauri::async_runtime::spawn_blocking(move || git_workbench_worktree_diff_sync(&workspace_path))
        .await
        .map_err(|err| format!("git_workbench_worktree_diff task failed: {err}"))?
}

#[tauri::command]
pub async fn git_workbench_pr_summary(workspace_path: String) -> Result<GitPrSummaryDto, String> {
    tauri::async_runtime::spawn_blocking(move || git_workbench_pr_summary_sync(&workspace_path))
        .await
        .map_err(|err| format!("git_workbench_pr_summary task failed: {err}"))?
}

#[cfg(test)]
#[path = "git_workbench_ipc_tests.rs"]
mod tests;
