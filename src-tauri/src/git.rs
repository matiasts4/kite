use crate::persist::{body, workspace_path};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::{Component, Path, PathBuf};

const MAX_DIFF_LINES: usize = 10_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitError {
    pub code: String,
    pub message: String,
}

impl GitError {
    pub fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpstreamInfo {
    pub ahead: u64,
    pub behind: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileChange {
    pub path: String,
    pub status: String, // "modified" | "added" | "deleted" | "renamed" | "untracked" | "conflicted"
    pub old_path: Option<String>,
    pub staged: bool,
    pub unstaged: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceChanges {
    pub is_repo: bool,
    pub branch: Option<String>,
    pub files: Vec<WorkspaceFileChange>,
    pub workspace_prefix: String,
    pub upstream: Option<UpstreamInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: String, // "context" | "added" | "removed" | "hunk" | "meta"
    pub old_number: Option<u64>,
    pub new_number: Option<u64>,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceFileDiff {
    pub lines: Vec<DiffLine>,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub raw_patch: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceDiffFileContents {
    pub old_content: Option<String>,
    pub new_content: Option<String>,
}

fn resolve_workspace_dir(req: &Value) -> Result<PathBuf, GitError> {
    let ws_id = req
        .get("workspaceId")
        .or_else(|| req.get("workspace_id"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    if !ws_id.is_empty() {
        if let Some(p) = workspace_path(ws_id) {
            let path = PathBuf::from(p);
            if path.is_dir() {
                return Ok(path);
            }
        }
        let direct = PathBuf::from(ws_id);
        if direct.is_dir() {
            return Ok(direct);
        }
    }

    if let Some(folder) = req
        .get("folderPath")
        .or_else(|| req.get("path"))
        .and_then(|v| v.as_str())
    {
        let direct = PathBuf::from(folder);
        if direct.is_dir() {
            return Ok(direct);
        }
    }

    Err(GitError::new(
        "not_a_repository",
        "That workspace folder is unavailable.",
    ))
}

pub(crate) fn run_git(dir: &Path, args: &[&str]) -> Result<std::process::Output, GitError> {
    let mut cmd = crate::hidden_exec::hidden_command("git");
    cmd.current_dir(dir);
    cmd.args(args);

    match cmd.output() {
        Ok(output) => Ok(output),
        Err(err) => Err(GitError::new(
            "git_failed",
            &format!("Failed to execute git: {err}"),
        )),
    }
}

fn run_git_checked(dir: &Path, args: &[&str]) -> Result<String, GitError> {
    let output = run_git(dir, args)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let msg = if !stderr.is_empty() { stderr } else { stdout };

        if msg.contains("not a git repository") {
            return Err(GitError::new(
                "not_a_repository",
                "This folder isn't inside a git repository.",
            ));
        }
        if msg.contains("did not match any file(s) known to git") {
            return Err(GitError::new(
                "untracked_discard_unsupported",
                "Git has no saved copy of an untracked file to restore.",
            ));
        }
        if msg.contains("No configured push destination")
            || msg.contains("has no upstream branch")
            || msg.contains("fatal: The current branch")
        {
            return Err(GitError::new(
                "no_remote",
                "This repository has no remote to push to.",
            ));
        }

        return Err(GitError::new("git_failed", &msg));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn run_git_mut(dir: &Path, args: &[&str]) -> Result<String, GitError> {
    let res = run_git_checked(dir, args);
    crate::git_passive_pool::mark_worktree_mutated(dir);
    res
}

fn clean_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let unquoted = if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    unquoted.replace('\\', "/")
}

pub fn parse_porcelain_v2(
    output: &str,
) -> (Option<String>, Option<UpstreamInfo>, Vec<WorkspaceFileChange>) {
    let mut branch = None;
    let mut upstream = None;
    let mut files = Vec::new();

    for line in output.lines() {
        if line.starts_with("# branch.head ") {
            let head = line["# branch.head ".len()..].trim();
            if head != "(detached)" && !head.is_empty() {
                branch = Some(head.to_string());
            }
        } else if line.starts_with("# branch.ab ") {
            let ab = line["# branch.ab ".len()..].trim();
            let mut parts = ab.split_whitespace();
            let ahead_str = parts.next().unwrap_or("").trim_start_matches('+');
            let behind_str = parts.next().unwrap_or("").trim_start_matches('-');
            let ahead = ahead_str.parse::<u64>().unwrap_or(0);
            let behind = behind_str.parse::<u64>().unwrap_or(0);
            upstream = Some(UpstreamInfo { ahead, behind });
        } else if line.starts_with("1 ") {
            // Ordinary changed entry:
            // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
            let parts: Vec<&str> = line.splitn(9, ' ').collect();
            if parts.len() >= 9 {
                let xy = parts[1];
                let path = clean_path(parts[8]);
                let x = xy.chars().next().unwrap_or('.');
                let y = xy.chars().nth(1).unwrap_or('.');
                let staged = x != '.';
                let unstaged = y != '.';
                let status = if x == 'A' && y != 'D' {
                    "added"
                } else if x == 'D' || y == 'D' {
                    "deleted"
                } else if x == 'R' {
                    "renamed"
                } else {
                    "modified"
                };
                files.push(WorkspaceFileChange {
                    path,
                    status: status.to_string(),
                    old_path: None,
                    staged,
                    unstaged,
                });
            }
        } else if line.starts_with("2 ") {
            // Renamed/copied entry:
            // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path><TAB><origPath>
            let parts: Vec<&str> = line.splitn(10, ' ').collect();
            if parts.len() >= 10 {
                let xy = parts[1];
                let x = xy.chars().next().unwrap_or('.');
                let y = xy.chars().nth(1).unwrap_or('.');
                let staged = x != '.';
                let unstaged = y != '.';
                let paths_raw = parts[9];
                let (path, orig_path) = match paths_raw.split_once('\t').or_else(|| paths_raw.split_once("\\t")) {
                    Some((p, orig)) => (clean_path(p), Some(clean_path(orig))),
                    None => (clean_path(paths_raw), None),
                };
                files.push(WorkspaceFileChange {
                    path,
                    status: "renamed".to_string(),
                    old_path: orig_path,
                    staged,
                    unstaged,
                });
            }
        } else if line.starts_with("u ") {
            // Unmerged / conflicted entry:
            // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
            let parts: Vec<&str> = line.splitn(11, ' ').collect();
            if parts.len() >= 11 {
                let xy = parts[1];
                let x = xy.chars().next().unwrap_or('.');
                let staged = x != '.';
                let path = clean_path(parts[10]);
                files.push(WorkspaceFileChange {
                    path,
                    status: "conflicted".to_string(),
                    old_path: None,
                    staged,
                    unstaged: true,
                });
            }
        } else if line.starts_with("? ") {
            // Untracked entry:
            let path = clean_path(&line[2..]);
            files.push(WorkspaceFileChange {
                path,
                status: "untracked".to_string(),
                old_path: None,
                staged: false,
                unstaged: true,
            });
        }
    }

    (branch, upstream, files)
}

pub fn parse_hunk_header(line: &str) -> Option<(u64, u64)> {
    let trimmed = line.trim();
    if !trimmed.starts_with("@@") {
        return None;
    }
    let rest = trimmed.strip_prefix("@@")?.trim_start();
    let end_idx = rest.find("@@")?;
    let header_content = rest[..end_idx].trim();
    let mut parts = header_content.split_whitespace();
    let old_part = parts.next()?;
    let new_part = parts.next()?;

    let old_start = old_part
        .strip_prefix('-')?
        .split(',')
        .next()?
        .parse::<u64>()
        .unwrap_or(1);

    let new_start = new_part
        .strip_prefix('+')?
        .split(',')
        .next()?
        .parse::<u64>()
        .unwrap_or(1);

    Some((old_start, new_start))
}

pub fn parse_unified_diff(diff_str: &str) -> (Vec<DiffLine>, bool) {
    let mut lines = Vec::new();
    let mut truncated = false;
    let mut old_counter: u64 = 1;
    let mut new_counter: u64 = 1;

    for line in diff_str.lines() {
        if lines.len() >= MAX_DIFF_LINES {
            truncated = true;
            break;
        }

        if line.starts_with("diff ")
            || line.starts_with("index ")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
            || line.starts_with("similarity ")
            || line.starts_with("rename ")
            || line.starts_with("new file ")
            || line.starts_with("deleted file ")
        {
            lines.push(DiffLine {
                kind: "meta".to_string(),
                old_number: None,
                new_number: None,
                text: line.to_string(),
            });
        } else if line.starts_with("@@") {
            if let Some((old_start, new_start)) = parse_hunk_header(line) {
                old_counter = old_start;
                new_counter = new_start;
            }
            lines.push(DiffLine {
                kind: "hunk".to_string(),
                old_number: None,
                new_number: None,
                text: line.to_string(),
            });
        } else if line.starts_with('+') {
            lines.push(DiffLine {
                kind: "added".to_string(),
                old_number: None,
                new_number: Some(new_counter),
                text: line[1..].to_string(),
            });
            new_counter = new_counter.saturating_add(1);
        } else if line.starts_with('-') {
            lines.push(DiffLine {
                kind: "removed".to_string(),
                old_number: Some(old_counter),
                new_number: None,
                text: line[1..].to_string(),
            });
            old_counter = old_counter.saturating_add(1);
        } else if line.starts_with('\\') {
            lines.push(DiffLine {
                kind: "meta".to_string(),
                old_number: None,
                new_number: None,
                text: line.to_string(),
            });
        } else {
            let text = if line.starts_with(' ') {
                &line[1..]
            } else {
                line
            };
            lines.push(DiffLine {
                kind: "context".to_string(),
                old_number: Some(old_counter),
                new_number: Some(new_counter),
                text: text.to_string(),
            });
            old_counter = old_counter.saturating_add(1);
            new_counter = new_counter.saturating_add(1);
        }
    }

    (lines, truncated)
}

pub fn read_workspace_changes_internal(dir: &Path) -> Result<WorkspaceChanges, GitError> {
    let check = crate::git_passive_pool::run_passive_git(dir, &["rev-parse", "--is-inside-work-tree"]);
    let is_repo = match check {
        Ok(out) => out.success && String::from_utf8_lossy(&out.stdout).trim() == "true",
        Err(_) => false,
    };

    if !is_repo {
        return Ok(WorkspaceChanges {
            is_repo: false,
            branch: None,
            files: Vec::new(),
            workspace_prefix: String::new(),
            upstream: None,
        });
    }

    let prefix_out = crate::git_passive_pool::run_passive_git(dir, &["rev-parse", "--show-prefix"])
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default()
        .replace('\\', "/");
    let workspace_prefix = if !prefix_out.is_empty() && !prefix_out.ends_with('/') {
        format!("{prefix_out}/")
    } else {
        prefix_out
    };

    let status_out = crate::git_passive_pool::run_passive_git(
        dir,
        &["-c", "core.quotepath=false", "status", "--porcelain=v2", "--branch", "-uall", "."],
    )?;
    if !status_out.success {
        let stderr = String::from_utf8_lossy(&status_out.stderr).trim().to_string();
        return Err(GitError::new("git_failed", &stderr));
    }

    let stdout_str = String::from_utf8_lossy(&status_out.stdout);
    let (branch, upstream, files) = parse_porcelain_v2(&stdout_str);

    Ok(WorkspaceChanges {
        is_repo: true,
        branch,
        files,
        workspace_prefix,
        upstream,
    })
}

pub fn read_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = match resolve_workspace_dir(req) {
        Ok(d) => d,
        Err(_) => {
            return Ok(WorkspaceChanges {
                is_repo: false,
                branch: None,
                files: Vec::new(),
                workspace_prefix: String::new(),
                upstream: None,
            });
        }
    };
    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn read_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || read_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

/// Synthesizes a canonical git unified patch for an untracked file matching `lines`.
fn synthesize_untracked_raw_patch(path: &str, lines: &[DiffLine]) -> String {
    let normalized_path = path.replace('\\', "/");
    let mut patch = format!(
        "diff --git a/{normalized_path} b/{normalized_path}\nnew file mode 100644\n--- /dev/null\n+++ b/{normalized_path}\n"
    );
    if !lines.is_empty() {
        patch.push_str(&format!("@@ -0,0 +1,{} @@\n", lines.len()));
        for line in lines {
            patch.push('+');
            patch.push_str(&line.text);
            patch.push('\n');
        }
    }
    patch
}

/// Normalizes git unified diff output to LF line endings and caps to `MAX_DIFF_LINES` when truncated.
fn normalize_tracked_raw_patch(diff_str: &str, truncated: bool) -> Option<String> {
    if diff_str.trim().is_empty() {
        return None;
    }
    let normalized = diff_str.replace("\r\n", "\n");
    if !truncated {
        return Some(normalized);
    }
    let bounded = normalized
        .lines()
        .take(MAX_DIFF_LINES)
        .collect::<Vec<_>>()
        .join("\n");
    if bounded.is_empty() {
        None
    } else {
        Some(format!("{bounded}\n"))
    }
}

fn parse_optional_diff_path<'a>(
    req: &'a Value,
    camel_key: &str,
    snake_key: &str,
) -> Result<Option<&'a str>, GitError> {
    match req.get(camel_key).or_else(|| req.get(snake_key)) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            if s.trim().is_empty() {
                Ok(None)
            } else {
                Ok(Some(s.as_str()))
            }
        }
        Some(_) => Err(GitError::new(
            "invalid_path",
            "Relative file path must be a string.",
        )),
    }
}

fn lexical_stays_within_root(canon_root: &Path, base_dir: &Path, link_target: &Path) -> bool {
    let mut stack: Vec<std::ffi::OsString> = Vec::new();
    let start = if link_target.is_absolute() {
        Path::new("")
    } else {
        base_dir
    };

    for comp in start.components().chain(link_target.components()) {
        match comp {
            Component::Prefix(p) => stack.push(p.as_os_str().to_os_string()),
            Component::RootDir => stack.push(comp.as_os_str().to_os_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                if stack.is_empty() {
                    return false;
                }
                stack.pop();
            }
            Component::Normal(part) => stack.push(part.to_os_string()),
        }
    }

    let mut resolved = PathBuf::new();
    for part in stack {
        resolved.push(part);
    }
    resolved.starts_with(canon_root)
}

/// Validates a non-empty repo-relative path against traversal, unsafe separators/prefixes, and escaping symlinks.
fn validate_repo_relative_path(
    dir: &Path,
    canon_root: &Path,
    raw_path: &str,
) -> Result<(), GitError> {
    if raw_path.contains('\0') {
        return Err(GitError::new(
            "invalid_path",
            "Path cannot contain NUL bytes.",
        ));
    }
    if raw_path.contains('\\') {
        return Err(GitError::new(
            "invalid_path",
            "Path cannot contain backslashes.",
        ));
    }
    if raw_path.starts_with('/') || raw_path.ends_with('/') {
        return Err(GitError::new(
            "invalid_path",
            "Path must be a relative file path inside the repository.",
        ));
    }

    let rel = Path::new(raw_path);
    if rel.is_absolute() || raw_path.split('/').any(|seg| seg == "..") {
        return Err(GitError::new(
            "invalid_path",
            "Path traversal outside the repository is not allowed.",
        ));
    }

    let mut has_normal = false;
    for component in rel.components() {
        match component {
            Component::Normal(_) => has_normal = true,
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(GitError::new(
                    "invalid_path",
                    "Path must be a safe relative path inside the repository.",
                ));
            }
        }
    }
    if !has_normal {
        return Err(GitError::new(
            "invalid_path",
            "Path must reference a file inside the repository.",
        ));
    }

    let mut current = dir.to_path_buf();
    for component in rel.components() {
        let Component::Normal(part) = component else {
            continue;
        };
        current.push(part);
        match std::fs::symlink_metadata(&current) {
            Ok(meta) => {
                if let Ok(canon) = current.canonicalize() {
                    if !canon.starts_with(canon_root) {
                        return Err(GitError::new(
                            "invalid_path",
                            "Path escapes repository root via symlink.",
                        ));
                    }
                } else if meta.file_type().is_symlink() {
                    let parent_canon = current
                        .parent()
                        .and_then(|p| p.canonicalize().ok())
                        .unwrap_or_else(|| canon_root.to_path_buf());
                    let target_ok = std::fs::read_link(&current)
                        .map(|target| lexical_stays_within_root(canon_root, &parent_canon, &target))
                        .unwrap_or(false);
                    if !target_ok {
                        return Err(GitError::new(
                            "invalid_path",
                            "Symlink target escapes repository root.",
                        ));
                    }
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => break,
            Err(_) => {
                return Err(GitError::new(
                    "invalid_path",
                    "Unable to verify path inside repository root.",
                ));
            }
        }
    }

    Ok(())
}

fn read_head_utf8_file(dir: &Path, rel_path: &str) -> Result<Option<String>, GitError> {
    let spec = format!("HEAD:{rel_path}");
    let output = run_git(dir, &["show", &spec])?;
    if !output.status.success() || output.stdout.contains(&0) {
        return Ok(None);
    }
    Ok(String::from_utf8(output.stdout).ok())
}

fn read_disk_utf8_file(full_path: &Path) -> Option<String> {
    let meta = std::fs::metadata(full_path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let bytes = std::fs::read(full_path).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    String::from_utf8(bytes).ok()
}

pub fn read_workspace_file_diff_sync(request: Option<Value>) -> Result<WorkspaceFileDiff, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    let path = req.get("path").and_then(|v| v.as_str()).unwrap_or("");
    let untracked = req.get("untracked").and_then(|v| v.as_bool()).unwrap_or(false);

    if path.is_empty() {
        return Err(GitError::new("invalid_request", "File path is required."));
    }

    if untracked {
        let canon_root = dir.canonicalize().map_err(|_| {
            GitError::new("not_a_repository", "That workspace folder is unavailable.")
        })?;
        let normalized_path = path.replace('\\', "/");
        validate_repo_relative_path(&dir, &canon_root, &normalized_path)?;
        let full_path = dir.join(&normalized_path);
        let content = std::fs::read_to_string(&full_path).map_err(|e| {
            GitError::new("git_failed", &format!("Cannot read untracked file: {e}"))
        })?;
        let mut lines = Vec::new();
        let mut truncated = false;
        for (idx, line) in content.lines().enumerate() {
            if idx >= MAX_DIFF_LINES {
                truncated = true;
                break;
            }
            lines.push(DiffLine {
                kind: "added".to_string(),
                old_number: None,
                new_number: Some((idx + 1) as u64),
                text: line.to_string(),
            });
        }
        let raw_patch = Some(synthesize_untracked_raw_patch(&normalized_path, &lines));
        return Ok(WorkspaceFileDiff {
            lines,
            truncated,
            raw_patch,
        });
    }

    let diff_output = run_git(&dir, &["-c", "core.quotepath=false", "diff", "HEAD", "--", path])?;
    let diff_str = if diff_output.status.success() {
        String::from_utf8_lossy(&diff_output.stdout).to_string()
    } else {
        let fallback = run_git(&dir, &["-c", "core.quotepath=false", "diff", "--", path])?;
        String::from_utf8_lossy(&fallback.stdout).to_string()
    };

    let (lines, truncated) = parse_unified_diff(&diff_str);
    let raw_patch = normalize_tracked_raw_patch(&diff_str, truncated);
    Ok(WorkspaceFileDiff {
        lines,
        truncated,
        raw_patch,
    })
}

#[tauri::command]
pub async fn read_workspace_file_diff(request: Option<Value>) -> Result<WorkspaceFileDiff, GitError> {
    tokio::task::spawn_blocking(move || read_workspace_file_diff_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn read_workspace_diff_file_contents_sync(
    request: Option<Value>,
) -> Result<WorkspaceDiffFileContents, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    let canon_root = dir.canonicalize().map_err(|_| {
        GitError::new("not_a_repository", "That workspace folder is unavailable.")
    })?;

    let old_path = parse_optional_diff_path(req, "oldPath", "old_path")?;
    let new_path = parse_optional_diff_path(req, "newPath", "new_path")?;

    if let Some(p) = old_path {
        validate_repo_relative_path(&dir, &canon_root, p)?;
    }
    if let Some(p) = new_path {
        validate_repo_relative_path(&dir, &canon_root, p)?;
    }

    let old_content = match old_path {
        Some(p) => read_head_utf8_file(&dir, p)?,
        None => None,
    };
    let new_content = match new_path {
        Some(p) => read_disk_utf8_file(&dir.join(p)),
        None => None,
    };

    Ok(WorkspaceDiffFileContents {
        old_content,
        new_content,
    })
}

#[tauri::command]
pub async fn read_workspace_diff_file_contents(
    request: Option<Value>,
) -> Result<WorkspaceDiffFileContents, GitError> {
    tokio::task::spawn_blocking(move || read_workspace_diff_file_contents_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn stage_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    let paths_val = req.get("paths").and_then(|v| v.as_array());
    let paths_str: Vec<&str> = paths_val
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    if paths_str.is_empty() {
        return read_workspace_changes_internal(&dir);
    }
    let mut args = vec!["add", "--"];
    for p in &paths_str {
        args.push(p);
    }
    run_git_mut(&dir, &args)?;
    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn stage_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || stage_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn stage_all_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    run_git_mut(&dir, &["add", "-A"])?;
    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn stage_all_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || stage_all_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn unstage_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    let paths_val = req.get("paths").and_then(|v| v.as_array());
    let paths_str: Vec<&str> = paths_val
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    if paths_str.is_empty() {
        return read_workspace_changes_internal(&dir);
    }

    let mut args = vec!["restore", "--staged", "--"];
    for p in &paths_str {
        args.push(p);
    }
    let res = run_git(&dir, &args);
    if let Ok(output) = res {
        if !output.status.success() {
            let mut reset_args = vec!["reset", "HEAD", "--"];
            for p in &paths_str {
                reset_args.push(p);
            }
            run_git_checked(&dir, &reset_args)?;
        }
    } else {
        return Err(GitError::new("git_failed", "Failed to run git restore"));
    }
    crate::git_passive_pool::mark_worktree_mutated(&dir);

    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn unstage_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || unstage_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn discard_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    let paths_val = req.get("paths").and_then(|v| v.as_array());
    let paths_str: Vec<&str> = paths_val
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    if paths_str.is_empty() {
        return read_workspace_changes_internal(&dir);
    }

    let mut args = vec!["restore", "--"];
    for p in &paths_str {
        args.push(p);
    }
    let output = run_git(&dir, &args)?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if stderr.contains("did not match any file(s) known to git") {
            return Err(GitError::new(
                "untracked_discard_unsupported",
                "Git has no saved copy of an untracked file to restore.",
            ));
        }
        let mut checkout_args = vec!["checkout", "--"];
        for p in &paths_str {
            checkout_args.push(p);
        }
        run_git_checked(&dir, &checkout_args)?;
    }
    crate::git_passive_pool::mark_worktree_mutated(&dir);

    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn discard_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || discard_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

fn read_bool_opt(req: &Value, keys: &[&str]) -> bool {
    for key in keys {
        if let Some(v) = req.get(*key).and_then(|v| v.as_bool()) {
            return v;
        }
    }
    false
}

fn is_agent_origin(req: &Value) -> bool {
    let mut saw_non_empty = false;
    for key in ["origin", "actor"] {
        if let Some(raw) = req.get(key).and_then(Value::as_str).map(str::trim) {
            if raw.is_empty() {
                continue;
            }
            saw_non_empty = true;
            let lower = raw.to_ascii_lowercase();
            if lower != "user" && lower != "human" {
                return true;
            }
        }
    }
    let _ = saw_non_empty;
    false
}

fn current_branch_for_guard(dir: &Path) -> Option<String> {
    if let Ok(out) = run_git(dir, &["rev-parse", "--abbrev-ref", "HEAD"]) {
        if out.status.success() {
            let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if branch == "HEAD" {
                return None;
            }
            if !branch.is_empty() {
                return Some(branch);
            }
        }
    }
    if let Ok(out) = run_git(dir, &["symbolic-ref", "--short", "HEAD"]) {
        if out.status.success() {
            let branch = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !branch.is_empty() {
                return Some(branch);
            }
        }
    }
    None
}

fn git_head_exists(dir: &Path) -> bool {
    run_git(dir, &["rev-parse", "--verify", "HEAD"])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

fn collect_untracked_files(dir: &Path) -> Vec<String> {
    let Ok(out) = run_git(
        dir,
        &[
            "-c",
            "core.quotepath=false",
            "ls-files",
            "--others",
            "--exclude-standard",
        ],
    ) else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .map(clean_path)
        .filter(|s| !s.is_empty())
        .collect()
}

fn append_untracked_synthetic_diffs(
    dir: &Path,
    untracked_paths: &[String],
    chunks: &mut Vec<String>,
) {
    for rel in untracked_paths {
        let full = dir.join(rel);
        if !full.is_file() {
            continue;
        }
        if let Ok(raw) = std::fs::read(&full) {
            let slice = &raw[..raw.len().min(256 * 1024)];
            if slice.contains(&0) {
                continue;
            }
            let text = String::from_utf8_lossy(slice);
            let mut synthetic = format!(
                "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n"
            );
            for line in text.lines() {
                synthetic.push('+');
                synthetic.push_str(line);
                synthetic.push('\n');
            }
            chunks.push(synthetic);
        }
    }
}

fn collect_commit_preflight_inputs(
    dir: &Path,
    stage_all: bool,
) -> Result<(Vec<String>, String), GitError> {
    if stage_all {
        let files = crate::routines_safety::collect_repo_uncommitted_files(dir)
            .map_err(|e| GitError::new("git_failed", &e))?;
        let mut diff_chunks = Vec::new();
        if git_head_exists(dir) {
            if let Ok(out) = run_git(dir, &["-c", "core.quotepath=false", "diff", "HEAD"]) {
                if out.status.success() {
                    let text = String::from_utf8_lossy(&out.stdout).to_string();
                    if !text.trim().is_empty() {
                        diff_chunks.push(text);
                    }
                }
            }
        } else {
            for args in [
                ["-c", "core.quotepath=false", "diff", "--cached"].as_slice(),
                ["-c", "core.quotepath=false", "diff"].as_slice(),
            ] {
                if let Ok(out) = run_git(dir, args) {
                    if out.status.success() {
                        let text = String::from_utf8_lossy(&out.stdout).to_string();
                        if !text.trim().is_empty() {
                            diff_chunks.push(text);
                        }
                    }
                }
            }
        }
        let untracked = collect_untracked_files(dir);
        append_untracked_synthetic_diffs(dir, &untracked, &mut diff_chunks);
        return Ok((files, diff_chunks.join("\n")));
    }

    let names_raw = run_git_checked(
        dir,
        &["-c", "core.quotepath=false", "diff", "--cached", "--name-only"],
    )?;
    let files: Vec<String> = names_raw
        .lines()
        .map(clean_path)
        .filter(|s| !s.is_empty())
        .collect();
    let diff_out = run_git(dir, &["-c", "core.quotepath=false", "diff", "--cached"])?;
    let diff_text = if diff_out.status.success() {
        String::from_utf8_lossy(&diff_out.stdout).to_string()
    } else {
        String::new()
    };
    Ok((files, diff_text))
}

fn run_hygiene_check(
    files: &[String],
    diff_text: &str,
    commit_message: Option<&str>,
    context_label: &str,
) -> Result<(), GitError> {
    let violations = crate::routines_safety::scan_diff_for_hygiene_violations(
        files,
        diff_text,
        commit_message,
    );
    if !violations.is_empty() {
        return Err(GitError::new(
            "hygiene_blocked",
            &format!(
                "{context_label} blocked by repository hygiene guard:\n- {}",
                violations.join("\n- ")
            ),
        ));
    }
    Ok(())
}

fn run_sanitizer_preflight(
    dir: &Path,
    is_agent: bool,
    allow_safety_override: bool,
    skip_sanitizer: bool,
    context_label: &str,
) -> Result<(), GitError> {
    let can_override = !is_agent && allow_safety_override;
    if can_override && skip_sanitizer {
        return Ok(());
    }
    match crate::routines_safety::run_cleanroom_reference_audit(dir) {
        Ok(true) => Ok(()),
        Ok(false) => {
            if can_override {
                Ok(())
            } else {
                Err(GitError::new(
                    "sanitizer_failed",
                    &format!(
                        "{context_label} blocked: clean-room reference audit failed (.kite/sanitizer/audit-references.mjs --check)."
                    ),
                ))
            }
        }
        Err(err) => {
            if can_override {
                Ok(())
            } else {
                Err(GitError::new(
                    "sanitizer_failed",
                    &format!("{context_label} blocked by clean-room reference audit error: {err}"),
                ))
            }
        }
    }
}

fn is_force_push_arg(arg: &str) -> bool {
    let trimmed = arg.trim();
    let lower = trimmed.to_ascii_lowercase();
    lower == "-f"
        || lower == "-d"
        || lower == "--force"
        || lower == "--force-with-lease"
        || lower.starts_with("--force-with-lease=")
        || lower == "--force-if-includes"
        || lower.starts_with("--force-if-includes=")
        || lower == "--mirror"
        || lower == "--delete"
        || lower == "--prune"
        || (trimmed.starts_with('-')
            && !trimmed.starts_with("--")
            && (trimmed[1..].contains('f') || trimmed[1..].contains('d')))
        || (trimmed.starts_with('+') && !trimmed.starts_with("++"))
        || trimmed.starts_with(':')
}

fn collect_push_outgoing_hygiene_inputs(
    dir: &Path,
) -> Result<(Vec<String>, String, String), GitError> {
    if !git_head_exists(dir) {
        return Ok((Vec::new(), String::new(), String::new()));
    }

    let upstream = run_git(dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"])
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .filter(|s| !s.is_empty());

    let (files_out, diff_out, msgs_out) = if let Some(up) = upstream {
        let range = format!("{up}..HEAD");
        (
            run_git(dir, &["-c", "core.quotepath=false", "diff", "--name-only", &range])?,
            run_git(dir, &["-c", "core.quotepath=false", "diff", &range])?,
            run_git(dir, &["log", "--format=%B", &range])?,
        )
    } else {
        (
            run_git(
                dir,
                &[
                    "-c",
                    "core.quotepath=false",
                    "log",
                    "--name-only",
                    "--format=",
                    "-n",
                    "20",
                    "HEAD",
                    "--not",
                    "--remotes",
                ],
            )?,
            run_git(
                dir,
                &[
                    "-c",
                    "core.quotepath=false",
                    "log",
                    "-p",
                    "--format=",
                    "-n",
                    "20",
                    "HEAD",
                    "--not",
                    "--remotes",
                ],
            )?,
            run_git(dir, &["log", "--format=%B", "-n", "20", "HEAD", "--not", "--remotes"])?,
        )
    };

    let mut files = Vec::new();
    if files_out.status.success() {
        for line in String::from_utf8_lossy(&files_out.stdout).lines() {
            let cleaned = clean_path(line);
            if !cleaned.is_empty() && !files.iter().any(|existing| existing == &cleaned) {
                files.push(cleaned);
            }
        }
    }
    let diff = if diff_out.status.success() {
        String::from_utf8_lossy(&diff_out.stdout).to_string()
    } else {
        String::new()
    };
    let msgs = if msgs_out.status.success() {
        String::from_utf8_lossy(&msgs_out.stdout).to_string()
    } else {
        String::new()
    };
    Ok((files, diff, msgs))
}

pub fn commit_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    let message = req
        .get("message")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    if message.is_empty() {
        return Err(GitError::new(
            "git_failed",
            "Commit message cannot be empty.",
        ));
    }

    let is_agent = is_agent_origin(req);
    let allow_protected_branch_override = read_bool_opt(
        req,
        &["allowProtectedBranchOverride", "allow_protected_branch_override"],
    );
    let allow_safety_override =
        read_bool_opt(req, &["allowSafetyOverride", "allow_safety_override"]);
    let skip_sanitizer = read_bool_opt(req, &["skipSanitizer", "skip_sanitizer"]);
    let stage_all = read_bool_opt(req, &["stageAll", "stage_all"]);

    if let Some(branch) = current_branch_for_guard(&dir) {
        if crate::autonomy::is_protected_git_branch(&branch) {
            if is_agent {
                return Err(GitError::new(
                    "protected_branch_blocked",
                    &format!(
                        "Agents cannot commit directly to protected branch '{branch}'. Create a feature branch first."
                    ),
                ));
            }
            if !allow_protected_branch_override {
                return Err(GitError::new(
                    "protected_branch_blocked",
                    &format!(
                        "Direct commits to protected branch '{branch}' require explicit confirmation (allowProtectedBranchOverride)."
                    ),
                ));
            }
        }
    }

    let (files, diff_text) = collect_commit_preflight_inputs(&dir, stage_all)?;
    run_hygiene_check(&files, &diff_text, Some(message), "Commit")?;
    run_sanitizer_preflight(
        &dir,
        is_agent,
        allow_safety_override,
        skip_sanitizer,
        "Commit",
    )?;

    if stage_all {
        run_git_checked(&dir, &["add", "-A"])?;
    }

    run_git_mut(&dir, &["commit", "-m", message])?;
    let changes = read_workspace_changes_internal(&dir)?;
    crate::routines::dispatch_routine_event_async(
        "on_git_commit",
        serde_json::json!({
            "workspaceId": req.get("workspaceId").or_else(|| req.get("workspace_id")).cloned().unwrap_or(Value::Null),
            "path": dir.to_string_lossy(),
            "branch": changes.branch,
            "message": message,
        }),
    );
    Ok(changes)
}

#[tauri::command]
pub async fn commit_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || commit_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn pull_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;
    run_git_mut(&dir, &["pull"])?;
    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn pull_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || pull_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn push_workspace_changes_sync(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    let req = body(&request).ok_or_else(|| {
        GitError::new("invalid_request", "Missing request parameters.")
    })?;
    let dir = resolve_workspace_dir(req)?;

    let is_agent = is_agent_origin(req);
    let allow_safety_override =
        read_bool_opt(req, &["allowSafetyOverride", "allow_safety_override"]);
    let skip_sanitizer = read_bool_opt(req, &["skipSanitizer", "skip_sanitizer"]);
    let force_flag = read_bool_opt(req, &["force"]);
    let force_with_lease_flag = read_bool_opt(req, &["forceWithLease", "force_with_lease"]);
    let extra_args: Vec<String> = req
        .get("args")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let force_requested =
        force_flag || force_with_lease_flag || extra_args.iter().any(|a| is_force_push_arg(a));
    if force_requested && is_agent {
        return Err(GitError::new(
            "force_push_blocked",
            "Agents are never permitted to force-push or perform destructive ref updates.",
        ));
    }

    for arg in &extra_args {
        if arg.starts_with('-') {
            let allowed = matches!(
                arg.as_str(),
                "-u" | "--set-upstream"
                    | "--tags"
                    | "--follow-tags"
                    | "--force-with-lease"
                    | "--force"
                    | "-f"
                    | "--dry-run"
                    | "--no-verify"
            );
            if !allowed {
                return Err(GitError::new(
                    "invalid_request",
                    &format!("Disallowed git push flag: {arg}"),
                ));
            }
        } else if arg.is_empty() || arg.chars().any(|c| c.is_control() || c.is_whitespace()) {
            return Err(GitError::new(
                "invalid_request",
                "Invalid git push target argument.",
            ));
        }
    }

    run_sanitizer_preflight(
        &dir,
        is_agent,
        allow_safety_override,
        skip_sanitizer,
        "Push",
    )?;

    let (outgoing_files, outgoing_diff, outgoing_msgs) =
        collect_push_outgoing_hygiene_inputs(&dir)?;
    let outgoing_msg_opt = (!outgoing_msgs.trim().is_empty()).then_some(outgoing_msgs.as_str());
    run_hygiene_check(
        &outgoing_files,
        &outgoing_diff,
        outgoing_msg_opt,
        "Push (outgoing commits)",
    )?;

    let wt_files_all = crate::routines_safety::collect_repo_uncommitted_files(&dir)
        .unwrap_or_default();
    let wt_files_filtered: Vec<String> = wt_files_all
        .into_iter()
        .filter(|p| !p.starts_with(".kite/sanitizer/"))
        .collect();
    if !wt_files_filtered.is_empty() {
        let mut diff_args: Vec<&str> = vec!["-c", "core.quotepath=false", "diff"];
        if git_head_exists(&dir) {
            diff_args.push("HEAD");
        }
        diff_args.push("--");
        for path in &wt_files_filtered {
            diff_args.push(path.as_str());
        }
        let mut wt_diff_chunks: Vec<String> = Vec::new();
        if let Ok(out) = run_git(&dir, &diff_args) {
            if out.status.success() {
                let text = String::from_utf8_lossy(&out.stdout).to_string();
                if !text.trim().is_empty() {
                    wt_diff_chunks.push(text);
                }
            }
        }
        let untracked_filtered: Vec<String> = collect_untracked_files(&dir)
            .into_iter()
            .filter(|p| !p.starts_with(".kite/sanitizer/"))
            .collect();
        append_untracked_synthetic_diffs(&dir, &untracked_filtered, &mut wt_diff_chunks);
        let wt_diff = wt_diff_chunks.join("\n");
        run_hygiene_check(&wt_files_filtered, &wt_diff, None, "Push (working tree)")?;
    }

    let mut push_args: Vec<String> = vec!["push".to_string()];
    for arg in extra_args {
        if is_agent && is_force_push_arg(&arg) {
            return Err(GitError::new(
                "force_push_blocked",
                "Agents are never permitted to force-push or perform destructive ref updates.",
            ));
        }
        push_args.push(arg);
    }
    if !is_agent && !push_args.iter().skip(1).any(|a| is_force_push_arg(a)) {
        if force_flag {
            push_args.push("--force".to_string());
        } else if force_with_lease_flag {
            push_args.push("--force-with-lease".to_string());
        }
    }
    let push_arg_refs: Vec<&str> = push_args.iter().map(String::as_str).collect();
    run_git_checked(&dir, &push_arg_refs)?;
    read_workspace_changes_internal(&dir)
}

#[tauri::command]
pub async fn push_workspace_changes(request: Option<Value>) -> Result<WorkspaceChanges, GitError> {
    tokio::task::spawn_blocking(move || push_workspace_changes_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceBranches {
    pub current: Option<String>,
    pub branches: Vec<String>,
}

pub fn list_workspace_branches_internal(dir: &Path) -> Result<WorkspaceBranches, GitError> {
    let output = run_git_checked(dir, &["branch", "--list", "--no-color"])?;
    let mut current = None;
    let mut branches = Vec::new();

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if line.starts_with('*') {
            let name = line[1..].trim().to_string();
            if !name.starts_with('(') {
                current = Some(name.clone());
                branches.push(name);
            }
        } else {
            branches.push(trimmed.to_string());
        }
    }

    if current.is_none() {
        if let Ok(curr) = run_git_checked(dir, &["branch", "--show-current"]) {
            let curr_trimmed = curr.trim();
            if !curr_trimmed.is_empty() {
                current = Some(curr_trimmed.to_string());
                if !branches.contains(&curr_trimmed.to_string()) {
                    branches.insert(0, curr_trimmed.to_string());
                }
            }
        }
    }

    Ok(WorkspaceBranches { current, branches })
}

pub fn list_workspace_branches_sync(request: Option<Value>) -> Result<WorkspaceBranches, GitError> {
    let req = body(&request).cloned().unwrap_or(Value::Null);
    let dir = resolve_workspace_dir(&req)?;
    list_workspace_branches_internal(&dir)
}

#[tauri::command]
pub async fn list_workspace_branches(request: Option<Value>) -> Result<WorkspaceBranches, GitError> {
    tokio::task::spawn_blocking(move || list_workspace_branches_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

fn validate_git_branch_name(raw: &str) -> Result<&str, GitError> {
    let branch = raw.trim();
    if branch.is_empty() {
        return Err(GitError::new("missing_branch", "Branch name cannot be empty."));
    }
    if branch.starts_with('-')
        || branch.contains("..")
        || branch.chars().any(|c| {
            c.is_control()
                || c.is_whitespace()
                || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
        })
    {
        return Err(GitError::new(
            "invalid_branch",
            "Invalid git branch name.",
        ));
    }
    Ok(branch)
}

pub fn switch_workspace_branch_sync(request: Option<Value>) -> Result<WorkspaceBranches, GitError> {
    let req = body(&request).cloned().unwrap_or(Value::Null);
    let dir = resolve_workspace_dir(&req)?;
    let raw_branch = req
        .get("branch")
        .and_then(|v| v.as_str())
        .ok_or_else(|| GitError::new("missing_branch", "Branch name is required."))?;
    let branch = validate_git_branch_name(raw_branch)?;

    run_git_mut(&dir, &["checkout", branch])?;
    crate::routines::dispatch_routine_event_async(
        "on_branch_change",
        serde_json::json!({
            "workspaceId": req.get("workspaceId").or_else(|| req.get("workspace_id")).cloned().unwrap_or(Value::Null),
            "path": dir.to_string_lossy(),
            "branch": branch,
        }),
    );
    list_workspace_branches_internal(&dir)
}

#[tauri::command]
pub async fn switch_workspace_branch(request: Option<Value>) -> Result<WorkspaceBranches, GitError> {
    tokio::task::spawn_blocking(move || switch_workspace_branch_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

pub fn create_workspace_branch_sync(request: Option<Value>) -> Result<WorkspaceBranches, GitError> {
    let req = body(&request).cloned().unwrap_or(Value::Null);
    let dir = resolve_workspace_dir(&req)?;
    let raw_branch = req
        .get("branch")
        .and_then(|v| v.as_str())
        .ok_or_else(|| GitError::new("missing_branch", "Branch name cannot be empty."))?;
    let branch = validate_git_branch_name(raw_branch)?;

    run_git_mut(&dir, &["checkout", "-b", branch])?;
    crate::routines::dispatch_routine_event_async(
        "on_branch_change",
        serde_json::json!({
            "workspaceId": req.get("workspaceId").or_else(|| req.get("workspace_id")).cloned().unwrap_or(Value::Null),
            "path": dir.to_string_lossy(),
            "branch": branch,
            "created": true,
        }),
    );
    list_workspace_branches_internal(&dir)
}

#[tauri::command]
pub async fn create_workspace_branch(request: Option<Value>) -> Result<WorkspaceBranches, GitError> {
    tokio::task::spawn_blocking(move || create_workspace_branch_sync(request))
        .await
        .map_err(|e| GitError::new("git_failed", &format!("Git task failed: {e}")))?
}

#[cfg(test)]
#[path = "git_tests.rs"]
mod tests;
