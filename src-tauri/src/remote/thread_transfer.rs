//! Cross-OS portable thread transfer, dirty-worktree patch capture/application,
//! and `<remote_transfer_context>` prompt injection formatting (`Win <-> Linux <-> macOS`).

use crate::chat::thread_index::index_thread;
use crate::chat::utils::clip_title;
use crate::dispatch::execution_host::{
    assert_no_local_path_leak, read_local_git_branch, read_local_git_remote_url,
};
use crate::persist::{
    find_thread_direct, hydrate_thread, list_workspaces_snapshot, next_revision, persist, threads,
    workspace_path,
};
use crate::remote::auth::now_unix_ms;
use crate::remote::host_profile::{
    build_cross_os_port_manifest, detect_local_host_profile, HostProfile, PortCompatibilityReport,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const PORTABLE_THREAD_SCHEMA_VERSION: u32 = 2;
pub const MAX_PORTABLE_THREAD_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_DIRTY_PATCH_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_UNTRACKED_FILES: usize = 64;
pub const MAX_SINGLE_UNTRACKED_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortableUntrackedFile {
    pub relative_path: String,
    pub content_utf8: String,
    pub byte_len: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PortableDirtyPatch {
    #[serde(default)]
    pub base_commit: Option<String>,
    #[serde(default)]
    pub unified_diff: String,
    #[serde(default)]
    pub untracked_files: Vec<PortableUntrackedFile>,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub skipped_files: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PortableThreadBundle {
    pub schema_version: u32,
    pub exported_at_unix_ms: i64,
    pub source_host: HostProfile,
    #[serde(default)]
    pub source_node_id: Option<String>,
    pub source_thread_id: String,
    pub source_workspace_name: String,
    #[serde(default)]
    pub git_remote_url: Option<String>,
    #[serde(default)]
    pub git_branch: Option<String>,
    #[serde(default)]
    pub git_base_commit: Option<String>,
    pub thread: Value,
    #[serde(default)]
    pub dirty_patch: Option<PortableDirtyPatch>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

fn default_port_mode() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPortableThreadOptions {
    pub workspace_id: String,
    #[serde(default)]
    pub target_thread_id: Option<String>,
    #[serde(default)]
    pub source_node_id: Option<String>,
    #[serde(default)]
    pub create_worktree: bool,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub apply_dirty_patch: bool,
    #[serde(default = "default_port_mode")]
    pub port_mode: String,
    #[serde(default)]
    pub kickoff_prompt: Option<String>,
    #[serde(default)]
    pub title_override: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPortableThreadResult {
    pub thread_id: String,
    pub workspace_id: String,
    pub title: String,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    pub dirty_patch_applied: bool,
    #[serde(default)]
    pub dirty_patch_warnings: Vec<String>,
    pub port_report: PortCompatibilityReport,
    pub resynced: bool,
}

const SENSITIVE_KEY_EXACT: &[&str] = &[
    "token",
    "secret",
    "password",
    "passwd",
    "apikey",
    "api_key",
    "credential",
    "credentials",
    "oauth",
    "refresh_token",
    "refreshtoken",
    "access_token",
    "accesstoken",
    "private_key",
    "privatekey",
    "devicetoken",
    "device_token",
    "runtoken",
    "run_token",
    "authtoken",
    "auth_token",
    "sessiontoken",
    "session_token",
    "clientsecret",
    "client_secret",
    "apisecret",
    "api_secret",
    "authorization",
    "proxy_authorization",
    "x_api_key",
    "bearer",
    "cookie",
    "set_cookie",
    "ssh_key",
    "gpg_key",
    "signing_key",
    "encryption_key",
    "master_key",
    "personal_access_token",
    "bot_token",
    "webhook_secret",
    "service_account",
    "connection_string",
    "dsn",
    "database_url",
    "redis_url",
];

const LOCAL_PATH_KEYS: &[&str] = &[
    "authorizedroots",
    "authorized_roots",
    "reporoot",
    "repo_root",
    "workspacepath",
    "workspace_path",
    "workingdirectory",
    "working_directory",
    "cwd",
    "worktreepath",
    "worktree_path",
    "filepath",
    "file_path",
    "localpath",
    "local_path",
    "basedir",
    "base_dir",
    "homedir",
    "home_dir",
    "transcriptpath",
    "transcript_path",
    "transcripturi",
    "transcript_uri",
    "executablepath",
    "executable_path",
    "binarypath",
    "binary_path",
    "socketpath",
    "socket_path",
];

const INLINE_SECRET_PREFIXES: &[&str] = &[
    "refresh_token",
    "refresh-token",
    "oauth_token",
    "oauth-token",
    "access_token",
    "access-token",
    "device_token",
    "device-token",
    "session_token",
    "session-token",
    "auth_token",
    "auth-token",
    "api_token",
    "api-token",
    "id_token",
    "id-token",
    "client_secret",
    "client-secret",
    "api_secret",
    "api-secret",
    "api_key",
    "api-key",
    "apikey",
    "private_key",
    "private-key",
    "password",
    "passwd",
    "secret",
    "token",
];

const KNOWN_SECRET_TOKEN_PREFIXES: &[&str] = &[
    "github_pat_",
    "ghp_",
    "gho_",
    "ghu_",
    "ghs_",
    "xoxb-",
    "xoxp-",
    "xoxa-",
    "AIza",
    "AKIA",
    "ASIA",
    "sk-ant-",
    "sk-proj-",
    "sk-live-",
    "sk-test-",
    "sk-",
];

const PORTABLE_THREAD_TOP_LEVEL_KEYS: &[&str] = &[
    "schemaVersion",
    "id",
    "title",
    "titleOrigin",
    "provider",
    "model",
    "effort",
    "mode",
    "modeSource",
    "plan",
    "profileId",
    "orchestrator",
    "providerOptions",
    "usage",
    "items",
    "plans",
    "subagentRuns",
    "subagentRole",
    "swarmId",
    "swarmMemberName",
    "oddPath",
    "createdAtUnixMs",
    "updatedAtUnixMs",
    "remoteTransfer",
];

/// Validates that a relative path is safe for cross-OS dirty-patch extraction and
/// rejects traversal, absolute/drive paths, `.git/`, `node_modules/`, `target/`,
/// `.env*`, private keys, and control characters. Normalizes separators to `/`.
pub fn validate_safe_relative_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Relative path must not be empty.".to_string());
    }
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err(format!("Path '{trimmed}' contains invalid control characters."));
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        return Err(format!("Absolute path '{trimmed}' is not allowed."));
    }
    let bytes = trimmed.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(format!("Drive-letter path '{trimmed}' is not allowed."));
    }

    let normalized = trimmed.replace('\\', "/");
    let mut clean_segments: Vec<&str> = Vec::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(format!(
                "Path '{trimmed}' contains invalid or traversal segment '{seg}'."
            ));
        }
        if seg.eq_ignore_ascii_case(".git")
            || seg.eq_ignore_ascii_case("node_modules")
            || seg.eq_ignore_ascii_case("target")
        {
            return Err(format!(
                "Path '{trimmed}' references forbidden directory '{seg}'."
            ));
        }
        clean_segments.push(seg);
    }

    let Some(file_name) = clean_segments.last().copied() else {
        return Err("Relative path must contain a file name.".to_string());
    };
    let lower_name = file_name.to_ascii_lowercase();
    if lower_name == ".env"
        || lower_name.starts_with(".env.")
        || lower_name.ends_with(".pem")
        || lower_name.ends_with(".key")
        || lower_name.starts_with("id_rsa")
        || lower_name.starts_with("id_ed25519")
        || lower_name.starts_with("id_ecdsa")
        || lower_name.starts_with("id_dsa")
    {
        return Err(format!(
            "Path '{trimmed}' matches a sensitive file pattern and cannot be transferred."
        ));
    }

    Ok(clean_segments.join("/"))
}

/// Captures tracked uncommitted changes (`git diff`) and bounded safe untracked files
/// from `repo_dir`. Returns `Ok(None)` when the working tree is completely clean.
pub fn capture_dirty_patch(repo_dir: &Path) -> Result<Option<PortableDirtyPatch>, String> {
    let inside = crate::git::run_git(repo_dir, &["rev-parse", "--is-inside-work-tree"])
        .map_err(|e| e.message)?;
    if !inside.status.success()
        || String::from_utf8_lossy(&inside.stdout).trim() != "true"
    {
        return Err(format!(
            "Directory '{}' is not inside a git repository.",
            repo_dir.display()
        ));
    }

    let head_out = crate::git::run_git(repo_dir, &["rev-parse", "--verify", "HEAD"])
        .map_err(|e| e.message)?;
    let base_commit = if head_out.status.success() {
        let rev = String::from_utf8_lossy(&head_out.stdout).trim().to_string();
        (!rev.is_empty()).then_some(rev)
    } else {
        None
    };

    let raw_diff = if base_commit.is_some() {
        let out = crate::git::run_git(repo_dir, &["diff", "--no-color", "--no-ext-diff", "HEAD"])
            .map_err(|e| e.message)?;
        if !out.status.success() {
            let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
            return Err(format!("git diff HEAD failed: {err}"));
        }
        String::from_utf8_lossy(&out.stdout).into_owned()
    } else {
        let cached = crate::git::run_git(
            repo_dir,
            &["diff", "--no-color", "--no-ext-diff", "--cached"],
        )
        .map_err(|e| e.message)?;
        let unstaged = crate::git::run_git(repo_dir, &["diff", "--no-color", "--no-ext-diff"])
            .map_err(|e| e.message)?;
        let mut combined = String::new();
        if cached.status.success() {
            combined.push_str(&String::from_utf8_lossy(&cached.stdout));
        }
        if unstaged.status.success() {
            let u = String::from_utf8_lossy(&unstaged.stdout);
            if !combined.is_empty() && !combined.ends_with('\n') && !u.is_empty() {
                combined.push('\n');
            }
            combined.push_str(&u);
        }
        combined
    };

    let mut skipped_files: Vec<String> = Vec::new();
    let mut truncated = false;
    let unified_diff = filter_and_bound_unified_diff(
        &raw_diff,
        MAX_DIRTY_PATCH_BYTES,
        &mut skipped_files,
        &mut truncated,
    );

    let ls_out = crate::git::run_git(
        repo_dir,
        &["ls-files", "--others", "--exclude-standard", "-z"],
    )
    .map_err(|e| e.message)?;
    if !ls_out.status.success() {
        let err = String::from_utf8_lossy(&ls_out.stderr).trim().to_string();
        return Err(format!("git ls-files failed: {err}"));
    }

    let mut untracked_files: Vec<PortableUntrackedFile> = Vec::new();
    let mut total_patch_bytes = unified_diff.len();

    for raw_entry in ls_out.stdout.split(|b| *b == 0) {
        if raw_entry.is_empty() {
            continue;
        }
        let Ok(raw_str) = std::str::from_utf8(raw_entry) else {
            record_skipped_unique(
                &mut skipped_files,
                &String::from_utf8_lossy(raw_entry),
            );
            continue;
        };
        let rel = match validate_safe_relative_path(raw_str) {
            Ok(p) => p,
            Err(_) => {
                record_skipped_unique(&mut skipped_files, &raw_str.replace('\\', "/"));
                continue;
            }
        };
        if untracked_files.len() >= MAX_UNTRACKED_FILES {
            truncated = true;
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        }

        let full_path = repo_dir.join(&rel);
        let Ok(meta) = fs::symlink_metadata(&full_path) else {
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        }
        if meta.len() as usize > MAX_SINGLE_UNTRACKED_BYTES {
            truncated = true;
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        }
        let Ok(bytes) = fs::read(&full_path) else {
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        };
        if bytes.len() > MAX_SINGLE_UNTRACKED_BYTES {
            truncated = true;
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        }
        if total_patch_bytes.saturating_add(bytes.len()) > MAX_DIRTY_PATCH_BYTES {
            truncated = true;
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        }
        let Ok(content_utf8) = String::from_utf8(bytes) else {
            // Binary untracked file is skipped safely.
            record_skipped_unique(&mut skipped_files, &rel);
            continue;
        };
        let byte_len = content_utf8.len();
        total_patch_bytes = total_patch_bytes.saturating_add(byte_len);
        untracked_files.push(PortableUntrackedFile {
            relative_path: rel,
            content_utf8,
            byte_len,
        });
    }

    if unified_diff.trim().is_empty()
        && untracked_files.is_empty()
        && skipped_files.is_empty()
        && !truncated
    {
        return Ok(None);
    }

    Ok(Some(PortableDirtyPatch {
        base_commit,
        unified_diff,
        untracked_files,
        truncated,
        skipped_files,
    }))
}

fn record_skipped_unique(skipped: &mut Vec<String>, path: &str) {
    let trimmed = path.trim();
    if !trimmed.is_empty() && !skipped.iter().any(|s| s == trimmed) {
        skipped.push(trimmed.to_string());
    }
}

fn filter_and_bound_unified_diff(
    raw_diff: &str,
    max_bytes: usize,
    skipped_files: &mut Vec<String>,
    truncated: &mut bool,
) -> String {
    if raw_diff.trim().is_empty() {
        return String::new();
    }

    let mut sections: Vec<(Option<String>, String)> = Vec::new();
    let mut current = String::new();
    let mut current_path: Option<String> = None;

    for line in raw_diff.split_inclusive('\n') {
        if line.starts_with("diff --git ") {
            if !current.is_empty() {
                sections.push((current_path.take(), std::mem::take(&mut current)));
            }
            current_path = parse_diff_git_b_path(line);
        }
        current.push_str(line);
    }
    if !current.is_empty() {
        sections.push((current_path, current));
    }

    let mut out = String::new();
    for (maybe_path, section) in sections {
        if let Some(ref rel) = maybe_path {
            if validate_safe_relative_path(rel).is_err() {
                record_skipped_unique(skipped_files, rel);
                continue;
            }
        }
        if out.len().saturating_add(section.len()) > max_bytes {
            *truncated = true;
            if let Some(ref rel) = maybe_path {
                record_skipped_unique(skipped_files, rel);
            }
            continue;
        }
        out.push_str(&section);
    }
    out
}

fn parse_diff_git_b_path(header_line: &str) -> Option<String> {
    let trimmed = header_line.trim_end_matches(&['\r', '\n'][..]);
    let idx = trimmed.rfind(" b/")?;
    let path = trimmed[idx + 3..].trim().trim_matches('"');
    (!path.is_empty()).then(|| path.to_string())
}

fn validate_unified_diff_paths(diff_text: &str) -> Result<(), String> {
    for line in diff_text.lines() {
        if let Some(rest) = line.strip_prefix("diff --git ") {
            if let Some(b_idx) = rest.rfind(" b/") {
                let a_part = rest[..b_idx].trim().trim_matches('"');
                let b_part = rest[b_idx + 3..].trim().trim_matches('"');
                if let Some(a_rel) = a_part.strip_prefix("a/") {
                    validate_safe_relative_path(a_rel)?;
                }
                validate_safe_relative_path(b_part)?;
            }
        } else if let Some(rest) = line.strip_prefix("+++ ") {
            let candidate = rest.trim().trim_matches('"');
            if candidate != "/dev/null" {
                let rel = candidate.strip_prefix("b/").unwrap_or(candidate);
                validate_safe_relative_path(rel)?;
            }
        } else if let Some(rest) = line.strip_prefix("--- ") {
            let candidate = rest.trim().trim_matches('"');
            if candidate != "/dev/null" {
                let rel = candidate.strip_prefix("a/").unwrap_or(candidate);
                validate_safe_relative_path(rel)?;
            }
        }
    }
    Ok(())
}

/// Applies a `PortableDirtyPatch` (`unified_diff` + `untracked_files`) onto `target_dir`
/// with strict path-traversal and symlink-escape validation.
pub fn apply_dirty_patch(target_dir: &Path, patch: &PortableDirtyPatch) -> Result<Vec<String>, String> {
    if !target_dir.is_dir() {
        return Err(format!(
            "Target directory '{}' does not exist.",
            target_dir.display()
        ));
    }
    let canonical_target = target_dir
        .canonicalize()
        .map_err(|e| format!("Failed to canonicalize target directory: {e}"))?;

    if patch.unified_diff.len() > MAX_DIRTY_PATCH_BYTES {
        return Err(format!(
            "Unified diff exceeds maximum size of {} bytes.",
            MAX_DIRTY_PATCH_BYTES
        ));
    }
    if patch.untracked_files.len() > MAX_UNTRACKED_FILES {
        return Err(format!(
            "Untracked file count {} exceeds maximum of {}.",
            patch.untracked_files.len(),
            MAX_UNTRACKED_FILES
        ));
    }

    // Validate every path up front before mutating the target directory.
    if !patch.unified_diff.trim().is_empty() {
        validate_unified_diff_paths(&patch.unified_diff)?;
    }
    for file in &patch.untracked_files {
        validate_safe_relative_path(&file.relative_path)?;
        if file.content_utf8.len() > MAX_SINGLE_UNTRACKED_BYTES {
            return Err(format!(
                "Untracked file '{}' exceeds maximum single-file size ({} bytes).",
                file.relative_path, MAX_SINGLE_UNTRACKED_BYTES
            ));
        }
    }

    let mut warnings: Vec<String> = Vec::new();
    if patch.truncated {
        warnings.push("Dirty patch was truncated to stay within portable size/file caps.".to_string());
    }
    if !patch.skipped_files.is_empty() {
        warnings.push(format!(
            "Skipped {} excluded/sensitive/oversized dirty file(s): {}",
            patch.skipped_files.len(),
            patch.skipped_files.join(", ")
        ));
    }

    if !patch.unified_diff.trim().is_empty() {
        let temp_patch_path = std::env::temp_dir()
            .join(format!("kite-port-patch-{}.diff", Uuid::new_v4().simple()));
        let mut diff_payload = patch.unified_diff.clone();
        if !diff_payload.ends_with('\n') {
            diff_payload.push('\n');
        }
        fs::write(&temp_patch_path, diff_payload.as_bytes())
            .map_err(|e| format!("Failed writing temporary patch file: {e}"))?;
        let patch_arg = temp_patch_path.to_string_lossy().into_owned();
        let apply_res = crate::git::run_git(
            target_dir,
            &["apply", "--3way", "--whitespace=nowarn", &patch_arg],
        );
        let _ = fs::remove_file(&temp_patch_path);

        let out = apply_res.map_err(|e| e.message)?;
        if !out.status.success() {
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let detail = if !stderr.is_empty() { stderr } else { stdout };
            warnings.push(if detail.is_empty() {
                "git apply --3way reported patch conflicts or unapplied hunks.".to_string()
            } else {
                format!("git apply --3way reported warnings/conflicts: {detail}")
            });
        }
    }

    for file in &patch.untracked_files {
        let rel = validate_safe_relative_path(&file.relative_path)?;
        let dest = target_dir.join(&rel);
        let Some(parent) = dest.parent() else {
            return Err(format!("Untracked file '{rel}' has no parent directory."));
        };

        // Ensure deepest existing ancestor is inside canonical_target before creating dirs.
        let mut ancestor = parent;
        while !ancestor.exists() {
            ancestor = ancestor.parent().ok_or_else(|| {
                format!("Cannot resolve existing ancestor for '{rel}' inside target workspace.")
            })?;
        }
        let canonical_ancestor = ancestor
            .canonicalize()
            .map_err(|e| format!("Failed canonicalizing parent ancestor for '{rel}': {e}"))?;
        if !canonical_ancestor.starts_with(&canonical_target) {
            return Err(format!(
                "Blocked symlink/path escape for '{rel}' outside target directory."
            ));
        }

        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating parent directories for '{rel}': {e}"))?;
        let canonical_parent = parent
            .canonicalize()
            .map_err(|e| format!("Failed canonicalizing parent directory for '{rel}': {e}"))?;
        if !canonical_parent.starts_with(&canonical_target) {
            return Err(format!(
                "Blocked directory escape for '{rel}' outside target directory."
            ));
        }

        if let Ok(meta) = fs::symlink_metadata(&dest) {
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Refusing to overwrite symlink at '{rel}' during dirty patch apply."
                ));
            }
        }

        fs::write(&dest, file.content_utf8.as_bytes())
            .map_err(|e| format!("Failed writing untracked file '{rel}': {e}"))?;
    }

    Ok(warnings)
}

fn sanitize_branch_slug(raw: &str) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
        if slug.len() >= 36 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "thread".to_string()
    } else {
        trimmed
    }
}

fn is_valid_git_branch_name(raw: &str) -> bool {
    let trimmed = raw.trim();
    !trimmed.is_empty()
        && !trimmed.starts_with('-')
        && !trimmed.starts_with('/')
        && !trimmed.ends_with('/')
        && !trimmed.ends_with('.')
        && !trimmed.ends_with(".lock")
        && !trimmed.contains("..")
        && !trimmed.contains("//")
        && !trimmed.contains("@{")
        && !trimmed.chars().any(|c| {
            c.is_whitespace() || c.is_control() || matches!(c, '~' | '^' | ':' | '?' | '*' | '[' | '\\')
        })
}

fn branch_checked_out_in_any_worktree(repo_dir: &Path, branch: &str) -> bool {
    let Ok(out) = crate::git::run_git(repo_dir, &["worktree", "list", "--porcelain"]) else {
        return false;
    };
    if !out.status.success() {
        return false;
    }
    let needle = format!("branch refs/heads/{branch}");
    String::from_utf8_lossy(&out.stdout)
        .lines()
        .any(|line| line.trim() == needle)
}

/// Creates an isolated worktree under `<repo_dir>/.kite/worktrees/port-<short-uuid>` on branch
/// `kite/port/<sanitized-slug>-<short-id>` (or checks out an existing branch if provided and
/// not already checked out).
pub fn create_port_worktree(
    repo_dir: &Path,
    preferred_branch: Option<&str>,
    base_ref: Option<&str>,
) -> Result<(String, PathBuf), String> {
    if !repo_dir.is_dir() {
        return Err(format!(
            "Repository directory '{}' does not exist.",
            repo_dir.display()
        ));
    }
    let inside = crate::git::run_git(repo_dir, &["rev-parse", "--is-inside-work-tree"])
        .map_err(|e| e.message)?;
    if !inside.status.success()
        || String::from_utf8_lossy(&inside.stdout).trim() != "true"
    {
        return Err(format!(
            "Directory '{}' is not a git repository.",
            repo_dir.display()
        ));
    }

    let short_full = Uuid::new_v4().simple().to_string();
    let short_id = &short_full[..8];
    let worktrees_dir = repo_dir.join(".kite").join("worktrees");
    fs::create_dir_all(&worktrees_dir)
        .map_err(|e| format!("Failed creating .kite/worktrees directory: {e}"))?;
    let wt_path = worktrees_dir.join(format!("port-{short_id}"));
    let wt_str = wt_path.to_string_lossy().into_owned();

    let _ = crate::git::run_git(repo_dir, &["worktree", "prune"]);

    let preferred_trimmed = preferred_branch
        .map(str::trim)
        .filter(|s| !s.is_empty());

    // If caller asked for an existing local branch that is not checked out elsewhere, attach directly.
    if let Some(existing) = preferred_trimmed {
        if is_valid_git_branch_name(existing) {
            let full_ref = format!("refs/heads/{existing}");
            let ref_exists = crate::git::run_git(repo_dir, &["show-ref", "--verify", "--quiet", &full_ref])
                .map(|o| o.status.success())
                .unwrap_or(false);
            if ref_exists && !branch_checked_out_in_any_worktree(repo_dir, existing) {
                let out = crate::git::run_git(repo_dir, &["worktree", "add", &wt_str, existing])
                    .map_err(|e| e.message)?;
                if out.status.success() {
                    return Ok((existing.to_string(), wt_path));
                }
            }
        }
    }

    let slug = preferred_trimmed
        .map(sanitize_branch_slug)
        .unwrap_or_else(|| "thread".to_string());
    let branch_name = format!("kite/port/{slug}-{short_id}");

    let resolved_base = base_ref
        .map(str::trim)
        .filter(|r| !r.is_empty() && !r.starts_with('-'))
        .and_then(|r| {
            let spec = format!("{r}^{{commit}}");
            crate::git::run_git(repo_dir, &["rev-parse", "--verify", "--quiet", &spec])
                .ok()
                .filter(|o| o.status.success())
                .map(|_| r.to_string())
        });

    let has_head = crate::git::run_git(repo_dir, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .map(|o| o.status.success())
        .unwrap_or(false);

    let out = if let Some(ref start_point) = resolved_base {
        crate::git::run_git(
            repo_dir,
            &["worktree", "add", "-b", &branch_name, &wt_str, start_point],
        )
        .map_err(|e| e.message)?
    } else if has_head {
        crate::git::run_git(
            repo_dir,
            &["worktree", "add", "-b", &branch_name, &wt_str],
        )
        .map_err(|e| e.message)?
    } else {
        crate::git::run_git(
            repo_dir,
            &["worktree", "add", "--orphan", "-b", &branch_name, &wt_str],
        )
        .map_err(|e| e.message)?
    };

    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("git worktree add -b {branch_name} failed.")
        } else {
            format!("git worktree add failed: {stderr}")
        });
    }

    Ok((branch_name, wt_path))
}

fn is_sensitive_or_local_key(key: &str) -> bool {
    let normalized = key.trim().to_ascii_lowercase().replace('-', "_");
    if SENSITIVE_KEY_EXACT.contains(&normalized.as_str())
        || LOCAL_PATH_KEYS.contains(&normalized.as_str())
    {
        return true;
    }
    normalized.ends_with("_token")
        || normalized.ends_with("token")
        || normalized.ends_with("_secret")
        || normalized.ends_with("secret")
        || normalized.ends_with("_password")
        || normalized.ends_with("password")
        || normalized.ends_with("_api_key")
        || normalized.ends_with("apikey")
        || normalized.ends_with("_credential")
        || normalized.ends_with("credential")
        || normalized.ends_with("_credentials")
        || normalized.ends_with("credentials")
        || normalized.ends_with("_private_key")
        || normalized.ends_with("privatekey")
        || normalized.contains("oauth")
}

fn is_machine_local_path_only(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() {
        return false;
    }
    let bytes = s.as_bytes();
    if bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
    {
        return true;
    }
    if s.starts_with(r"\\") {
        return true;
    }
    s == "/home"
        || s.starts_with("/home/")
        || s == "/Users"
        || s.starts_with("/Users/")
        || s == "/root"
        || s.starts_with("/root/")
        || s.starts_with("file://")
}

fn is_path_stop_char(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '"' | '\'' | '`' | ',' | ')' | ']' | '>' | ';')
}

fn is_inline_key_boundary(prev: Option<char>) -> bool {
    match prev {
        None => true,
        Some(ch) => !(ch.is_ascii_alphanumeric() || ch == '_' || ch == '-'),
    }
}

fn is_inline_value_stop_char(ch: char) -> bool {
    ch.is_whitespace() || matches!(ch, '&' | ';' | ',' | ')' | ']' | '}' | '"' | '\'' | '`')
}

fn is_unc_path_prefix(rem: &str) -> bool {
    let Some(after_slashes) = rem.strip_prefix(r"\\") else {
        return false;
    };
    let mut host_len = 0usize;
    let mut saw_share_sep = false;
    for ch in after_slashes.chars() {
        if is_path_stop_char(ch) {
            break;
        }
        if ch == '\\' {
            saw_share_sep = host_len > 0;
            break;
        }
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
            host_len += 1;
        } else {
            return false;
        }
    }
    saw_share_sep
}

fn redact_inline_local_paths(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<(usize, char)> = raw.char_indices().collect();
    let mut ci = 0usize;
    while ci < chars.len() {
        let (byte_pos, ch) = chars[ci];
        let rem = &raw[byte_pos..];
        let prev_char = (ci > 0).then(|| chars[ci - 1].1);
        let at_path_boundary = match prev_char {
            None => true,
            Some(p) => !p.is_ascii_alphanumeric() && p != '_' && p != '-' && p != ':',
        };
        let is_win_abs = at_path_boundary
            && ci + 2 < chars.len()
            && ch.is_ascii_alphabetic()
            && chars[ci + 1].1 == ':'
            && (chars[ci + 2].1 == '\\' || chars[ci + 2].1 == '/');
        let is_unix_abs = at_path_boundary
            && (rem.starts_with("/Users/")
                || rem.starts_with("/home/")
                || rem.starts_with("/root/"));
        let is_unc = at_path_boundary && is_unc_path_prefix(rem);

        if is_win_abs || is_unix_abs || is_unc {
            out.push_str("<workspace>");
            while ci < chars.len() && !is_path_stop_char(chars[ci].1) {
                ci += 1;
            }
            continue;
        }
        out.push(ch);
        ci += 1;
    }
    out
}

fn redact_inline_secrets(raw: &str) -> String {
    // 1) Inline key=value / key: value tokens
    let lower = raw.to_ascii_lowercase();
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut idx = 0usize;
    while idx < raw.len() {
        let prev_char = (idx > 0).then(|| raw[..idx].chars().next_back()).flatten();
        let mut matched_end: Option<usize> = None;

        if is_inline_key_boundary(prev_char) {
            let rem_lower = &lower[idx..];
            for key in INLINE_SECRET_PREFIXES {
                if rem_lower.starts_with(key) {
                    let mut pos = idx + key.len();
                    while pos < bytes.len() && bytes[pos] == b' ' {
                        pos += 1;
                    }
                    if pos < bytes.len() && (bytes[pos] == b'=' || bytes[pos] == b':') {
                        pos += 1;
                        while pos < bytes.len() && bytes[pos] == b' ' {
                            pos += 1;
                        }
                        let quote = (pos < bytes.len()
                            && (bytes[pos] == b'"' || bytes[pos] == b'\''))
                        .then(|| {
                            let q = bytes[pos];
                            pos += 1;
                            q
                        });
                        let val_start = pos;
                        while pos < raw.len() {
                            let ch = raw[pos..].chars().next().unwrap();
                            if let Some(q) = quote {
                                if ch as u32 == u32::from(q) {
                                    break;
                                }
                            } else if is_inline_value_stop_char(ch) {
                                break;
                            }
                            pos += ch.len_utf8();
                        }
                        if pos > val_start {
                            out.push_str(&raw[idx..val_start]);
                            out.push_str("[REDACTED]");
                            if let Some(q) = quote {
                                if pos < bytes.len() && bytes[pos] == q {
                                    out.push(q as char);
                                    pos += 1;
                                }
                            }
                            matched_end = Some(pos);
                            break;
                        }
                    }
                }
            }
        }

        if let Some(next_idx) = matched_end {
            idx = next_idx;
        } else {
            let ch = raw[idx..].chars().next().unwrap();
            out.push(ch);
            idx += ch.len_utf8();
        }
    }

    // 2) PEM blocks
    let mut pem_search_from = 0usize;
    let mut pem_iters = 0usize;
    while pem_iters < 64 {
        let Some(rel_start) = out[pem_search_from..].find("-----BEGIN ") else {
            break;
        };
        pem_iters += 1;
        let start = pem_search_from + rel_start;
        if let Some(end_rel) = out[start..].find("-----END ") {
            let end_line = out[start + end_rel..]
                .find('\n')
                .map(|o| start + end_rel + o)
                .unwrap_or(out.len());
            out.replace_range(start..end_line, "[REDACTED_PEM]");
            pem_search_from = start + "[REDACTED_PEM]".len();
        } else {
            out.replace_range(start.., "[REDACTED_PEM]");
            break;
        }
    }

    // 3) Bearer / Basic auth schemes
    for scheme in ["Bearer ", "bearer ", "Basic ", "basic "] {
        let mut search_from = 0usize;
        while let Some(rel) = out[search_from..].find(scheme) {
            let val_start = search_from + rel + scheme.len();
            if out[val_start..].starts_with("[REDACTED]") {
                search_from = val_start + "[REDACTED]".len();
                continue;
            }
            let mut val_end = val_start;
            for ch in out[val_start..].chars() {
                if is_inline_value_stop_char(ch) {
                    break;
                }
                val_end += ch.len_utf8();
            }
            if val_end > val_start {
                out.replace_range(val_start..val_end, "[REDACTED]");
                search_from = val_start + "[REDACTED]".len();
            } else {
                search_from = val_start;
            }
        }
    }

    // 4) Known token prefixes
    for prefix in KNOWN_SECRET_TOKEN_PREFIXES {
        let mut search_from = 0usize;
        while let Some(rel) = out[search_from..].find(prefix) {
            let pos = search_from + rel;
            let prev = (pos > 0).then(|| out[..pos].chars().next_back()).flatten();
            if let Some(p) = prev {
                if p.is_ascii_alphanumeric() || p == '_' || p == '-' {
                    search_from = pos + prefix.len();
                    continue;
                }
            }
            let mut end = pos + prefix.len();
            for ch in out[end..].chars() {
                if !(ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.')) {
                    break;
                }
                end += ch.len_utf8();
            }
            if end > pos + prefix.len() {
                out.replace_range(pos..end, "[REDACTED]");
                search_from = pos + "[REDACTED]".len();
            } else {
                search_from = end;
            }
        }
    }

    out
}

fn scrub_thread_string(raw: &str) -> Option<String> {
    if is_machine_local_path_only(raw) {
        return None;
    }
    let no_paths = redact_inline_local_paths(raw);
    Some(redact_inline_secrets(&no_paths))
}

fn scrub_thread_value(val: &Value) -> Value {
    match val {
        Value::String(s) => match scrub_thread_string(s) {
            Some(cleaned) => Value::String(cleaned),
            None => Value::Null,
        },
        Value::Array(items) => Value::Array(
            items
                .iter()
                .filter_map(|item| match item {
                    Value::String(s) => scrub_thread_string(s).map(Value::String),
                    other => Some(scrub_thread_value(other)),
                })
                .collect(),
        ),
        Value::Object(map) => {
            let mut out = Map::with_capacity(map.len());
            for (k, v) in map {
                if is_sensitive_or_local_key(k) {
                    continue;
                }
                match v {
                    Value::String(s) => {
                        if let Some(cleaned) = scrub_thread_string(s) {
                            out.insert(k.clone(), Value::String(cleaned));
                        }
                    }
                    other => {
                        out.insert(k.clone(), scrub_thread_value(other));
                    }
                }
            }
            Value::Object(out)
        }
        other => other.clone(),
    }
}

fn try_relativize_to_workspace(raw: &str, workspace_dir: Option<&Path>) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !is_machine_local_path_only(trimmed) {
        return validate_safe_relative_path(trimmed).ok();
    }
    let ws = workspace_dir?;
    let p = Path::new(trimmed);
    if let Ok(rel) = p.strip_prefix(ws) {
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        return validate_safe_relative_path(&rel_str).ok();
    }
    if let (Ok(canon_ws), Ok(canon_p)) = (ws.canonicalize(), p.canonicalize()) {
        if let Ok(rel) = canon_p.strip_prefix(&canon_ws) {
            let rel_str = rel.to_string_lossy().replace('\\', "/");
            return validate_safe_relative_path(&rel_str).ok();
        }
    }
    None
}

/// Sanitizes a thread JSON object for cross-OS export:
/// forces `providerSessionId: null`, strips machine-local path keys, relativizes
/// in-workspace attachment/ODD paths (with warnings for non-portable paths), and
/// redacts secrets/tokens while preserving conversational prose.
pub fn sanitize_thread_for_export(
    thread: &Value,
    workspace_dir: Option<&Path>,
    warnings: &mut Vec<String>,
) -> Value {
    let mut sanitized_map = Map::new();
    let Some(source_obj) = thread.as_object() else {
        return json!({ "providerSessionId": Value::Null });
    };

    for key in PORTABLE_THREAD_TOP_LEVEL_KEYS {
        if let Some(val) = source_obj.get(*key) {
            sanitized_map.insert((*key).to_string(), val.clone());
        }
    }

    // Relativize or strip oddPath before general scrubbing.
    if let Some(odd_raw) = source_obj.get("oddPath").and_then(Value::as_str) {
        if is_machine_local_path_only(odd_raw) {
            if let Some(rel) = try_relativize_to_workspace(odd_raw, workspace_dir) {
                sanitized_map.insert("oddPath".to_string(), Value::String(rel));
            } else {
                sanitized_map.remove("oddPath");
                warnings.push("Removed non-portable local oddPath during thread export.".to_string());
            }
        }
    }

    // Relativize attachment paths when inside workspace_dir; otherwise strip with a warning.
    if let Some(Value::Array(items)) = sanitized_map.get_mut("items") {
        let mut stripped_attachment_path = false;
        for item in items.iter_mut() {
            if let Some(Value::Array(atts)) = item.get_mut("attachments") {
                for att in atts.iter_mut() {
                    let Some(att_obj) = att.as_object_mut() else {
                        continue;
                    };
                    let raw_path = att_obj
                        .get("path")
                        .or_else(|| att_obj.get("filePath"))
                        .or_else(|| att_obj.get("localPath"))
                        .and_then(Value::as_str)
                        .map(str::to_string);
                    if let Some(raw) = raw_path {
                        if let Some(rel) = try_relativize_to_workspace(&raw, workspace_dir) {
                            att_obj.insert("path".to_string(), Value::String(rel.clone()));
                            att_obj.insert("relativePath".to_string(), Value::String(rel));
                        } else if is_machine_local_path_only(&raw) {
                            att_obj.remove("path");
                            stripped_attachment_path = true;
                        }
                    }
                    att_obj.remove("filePath");
                    att_obj.remove("localPath");
                    if att_obj
                        .get("url")
                        .and_then(Value::as_str)
                        .is_some_and(|u| u.trim().starts_with("file://"))
                    {
                        att_obj.remove("url");
                        stripped_attachment_path = true;
                    }
                }
            }
        }
        if stripped_attachment_path {
            warnings.push(
                "Removed non-portable local attachment path(s) outside the workspace.".to_string(),
            );
        }
    }

    let mut cleaned = scrub_thread_value(&Value::Object(sanitized_map));
    if let Some(obj) = cleaned.as_object_mut() {
        obj.insert("providerSessionId".to_string(), Value::Null);
    }
    cleaned
}

fn load_thread_snapshot(thread_id: &str) -> Option<Value> {
    hydrate_thread(thread_id);
    let in_mem = {
        let guard = threads().lock().ok()?;
        guard
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
            .cloned()
    };
    in_mem.or_else(|| find_thread_direct(thread_id))
}

/// Exports a thread into a self-contained, path/secret-scrubbed `PortableThreadBundle`
/// (schema v2, bounded to `MAX_PORTABLE_THREAD_BYTES`) with source `HostProfile`, git
/// metadata, and optional `dirty_patch`.
pub fn export_portable_thread_bundle(
    thread_id: &str,
    include_dirty: bool,
) -> Result<PortableThreadBundle, String> {
    let clean_id = thread_id.trim();
    if clean_id.is_empty() {
        return Err("Thread id is required for portable export.".to_string());
    }

    let raw_thread = load_thread_snapshot(clean_id)
        .ok_or_else(|| format!("Thread '{clean_id}' not found."))?;

    let workspace_id = raw_thread
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let workspace_dir: Option<PathBuf> = workspace_id
        .as_deref()
        .and_then(workspace_path)
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let raw_workspace_name = workspace_id
        .as_deref()
        .and_then(|wid| {
            list_workspaces_snapshot()
                .into_iter()
                .find(|w| w.id == wid)
                .map(|w| w.display_name)
        })
        .or_else(|| {
            workspace_dir
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|n| n.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| "workspace".to_string());
    let source_workspace_name = scrub_thread_string(&raw_workspace_name)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "workspace".to_string());

    let mut warnings: Vec<String> = Vec::new();
    let (git_remote_url, git_branch, git_base_commit, dirty_patch) =
        if let Some(ref dir) = workspace_dir {
            let remote_url = read_local_git_remote_url(dir);
            let branch = read_local_git_branch(dir);
            let base_commit = crate::git::run_git(dir, &["rev-parse", "--verify", "HEAD"])
                .ok()
                .filter(|o| o.status.success())
                .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
                .filter(|s| !s.is_empty());

            let patch = if include_dirty {
                match capture_dirty_patch(dir) {
                    Ok(p) => p,
                    Err(err) => {
                        warnings.push(format!("Skipped dirty-patch capture: {err}"));
                        None
                    }
                }
            } else {
                None
            };
            (remote_url, branch, base_commit, patch)
        } else {
            if include_dirty {
                warnings.push(
                    "Thread has no available local workspace directory; dirty patch was not captured."
                        .to_string(),
                );
            }
            (None, None, None, None)
        };

    let sanitized_thread =
        sanitize_thread_for_export(&raw_thread, workspace_dir.as_deref(), &mut warnings);

    let bundle = PortableThreadBundle {
        schema_version: PORTABLE_THREAD_SCHEMA_VERSION,
        exported_at_unix_ms: now_unix_ms(),
        source_host: detect_local_host_profile(),
        source_node_id: None,
        source_thread_id: clean_id.to_string(),
        source_workspace_name,
        git_remote_url,
        git_branch,
        git_base_commit,
        thread: sanitized_thread,
        dirty_patch,
        warnings,
    };

    let meta_guard = json!({
        "sourceHost": &bundle.source_host,
        "sourceNodeId": &bundle.source_node_id,
        "sourceThreadId": &bundle.source_thread_id,
        "sourceWorkspaceName": &bundle.source_workspace_name,
        "gitRemoteUrl": &bundle.git_remote_url,
        "gitBranch": &bundle.git_branch,
        "gitBaseCommit": &bundle.git_base_commit,
        "thread": &bundle.thread,
    });
    assert_no_local_path_leak(&meta_guard)?;

    let encoded = serde_json::to_vec(&bundle)
        .map_err(|e| format!("Failed serializing portable thread bundle: {e}"))?;
    if encoded.len() > MAX_PORTABLE_THREAD_BYTES {
        return Err(format!(
            "Portable thread bundle exceeds maximum size of {} bytes (got {} bytes).",
            MAX_PORTABLE_THREAD_BYTES,
            encoded.len()
        ));
    }

    Ok(bundle)
}

/// Imports a `PortableThreadBundle` into `opts.workspace_id`, optionally provisioning an
/// isolated port worktree + applying `dirty_patch`, computing a cross-OS `PortCompatibilityReport`,
/// and persisting the thread + `remoteTransfer` provenance for cold turn resume.
pub fn import_portable_thread_bundle(
    bundle: PortableThreadBundle,
    opts: ImportPortableThreadOptions,
) -> Result<ImportPortableThreadResult, String> {
    if bundle.schema_version == 0 || bundle.schema_version > PORTABLE_THREAD_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported portable thread schema version {} (supported: 1..={}).",
            bundle.schema_version, PORTABLE_THREAD_SCHEMA_VERSION
        ));
    }
    let encoded_len = serde_json::to_vec(&bundle)
        .map_err(|e| format!("Failed validating portable thread bundle size: {e}"))?
        .len();
    if encoded_len > MAX_PORTABLE_THREAD_BYTES {
        return Err(format!(
            "Portable thread bundle exceeds maximum size of {} bytes (got {} bytes).",
            MAX_PORTABLE_THREAD_BYTES, encoded_len
        ));
    }

    let port_mode = match opts.port_mode.trim().to_ascii_lowercase().as_str() {
        "" | "auto" => "auto".to_string(),
        "raw" => "raw".to_string(),
        other => {
            return Err(format!(
                "Unsupported portMode '{other}'. Expected 'auto' or 'raw'."
            ))
        }
    };

    let clean_ws_id = opts.workspace_id.trim();
    if clean_ws_id.is_empty() {
        return Err("Target workspaceId is required for portable thread import.".to_string());
    }
    let workspace_dir = workspace_path(clean_ws_id)
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .ok_or_else(|| {
            format!("Target workspace '{clean_ws_id}' not found or directory is unavailable.")
        })?;

    let target_workspace_name = list_workspaces_snapshot()
        .into_iter()
        .find(|w| w.id == clean_ws_id)
        .map(|w| w.display_name)
        .or_else(|| {
            workspace_dir
                .file_name()
                .map(|n| n.to_string_lossy().into_owned())
        })
        .unwrap_or_else(|| clean_ws_id.to_string());

    let requested_target_id = opts
        .target_thread_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let existing_snapshot = requested_target_id
        .as_deref()
        .and_then(load_thread_snapshot);
    let resynced = existing_snapshot.is_some();
    let target_thread_id = requested_target_id.unwrap_or_else(|| Uuid::new_v4().to_string());

    // Reuse an existing port worktree on idempotent re-sync when still valid on disk.
    let existing_wt: Option<(Option<String>, PathBuf)> = existing_snapshot
        .as_ref()
        .and_then(|t| {
            let wt_path = t
                .get("worktreePath")
                .and_then(Value::as_str)
                .map(PathBuf::from)
                .filter(|p| p.is_dir())?;
            let wt_branch = t
                .get("worktreeBranch")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            Some((wt_branch, wt_path))
        });

    let mut effective_dir = workspace_dir.clone();
    let mut worktree_branch: Option<String> = None;
    let mut worktree_path: Option<String> = None;

    if opts.create_worktree {
        if let Some((existing_branch, existing_path)) = existing_wt {
            worktree_branch = existing_branch;
            worktree_path = Some(existing_path.to_string_lossy().into_owned());
            effective_dir = existing_path;
        } else {
            let preferred_branch = opts
                .worktree_branch
                .as_deref()
                .or(bundle.git_branch.as_deref());
            let (branch, wt_dir) = create_port_worktree(
                &workspace_dir,
                preferred_branch,
                bundle.git_base_commit.as_deref(),
            )?;
            worktree_branch = Some(branch);
            worktree_path = Some(wt_dir.to_string_lossy().into_owned());
            effective_dir = wt_dir;
        }
    } else if let Some((existing_branch, existing_path)) = existing_wt {
        worktree_branch = existing_branch;
        worktree_path = Some(existing_path.to_string_lossy().into_owned());
    }

    let mut dirty_patch_applied = false;
    let mut dirty_patch_warnings: Vec<String> = Vec::new();
    if opts.apply_dirty_patch {
        if let Some(ref patch) = bundle.dirty_patch {
            let apply_warnings = apply_dirty_patch(&effective_dir, patch)?;
            dirty_patch_warnings.extend(apply_warnings);
            dirty_patch_applied = true;
        }
    }

    let target_host = detect_local_host_profile();
    let odd_path = bundle
        .thread
        .get("oddPath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let port_report = build_cross_os_port_manifest(
        &bundle.source_host,
        &target_host,
        Some(&bundle.source_workspace_name),
        Some(&target_workspace_name),
        dirty_patch_applied,
        worktree_branch.as_deref(),
        odd_path,
    );

    let mut dummy_warnings = Vec::new();
    let mut imported_val = sanitize_thread_for_export(&bundle.thread, None, &mut dummy_warnings);
    let now = now_unix_ms();

    let origin_node_id = opts
        .source_node_id
        .clone()
        .or_else(|| bundle.source_node_id.clone());

    let raw_title = opts
        .title_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            imported_val
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .unwrap_or("Ported Thread");
    let final_title = clip_title(raw_title);

    let created_at = existing_snapshot
        .as_ref()
        .and_then(|t| t.get("createdAtUnixMs").and_then(Value::as_i64))
        .or_else(|| imported_val.get("createdAtUnixMs").and_then(Value::as_i64))
        .unwrap_or(now);

    let provenance = json!({
        "schemaVersion": PORTABLE_THREAD_SCHEMA_VERSION,
        "direction": "imported",
        "originNodeId": origin_node_id,
        "originThreadId": bundle.source_thread_id,
        "originHostName": bundle.source_host.host_name,
        "originOs": bundle.source_host.os,
        "targetOs": target_host.os,
        "portedAtUnixMs": now,
        "worktreeBranch": worktree_branch,
        "dirtyPatchApplied": dirty_patch_applied,
        "portMode": port_mode,
        "portReport": &port_report,
        // Compatibility aliases consumed by cold-turn context assembly:
        "sourceNodeId": origin_node_id,
        "sourceNodeName": bundle.source_host.host_name,
        "sourceOs": bundle.source_host.os,
        "sourceShell": port_report.source_shell,
        "targetShell": port_report.target_shell,
        "sourceHost": &bundle.source_host,
        "targetHost": &target_host,
        "worktreeCreated": worktree_branch.is_some(),
        "gitBranch": worktree_branch.clone().or_else(|| bundle.git_branch.clone()),
        "deferredChecks": &port_report.deferred_checks,
        "hostPortManifest": &port_report.manifest_xml,
        "kickoffPrompt": opts.kickoff_prompt.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    });

    if let Some(obj) = imported_val.as_object_mut() {
        obj.entry("schemaVersion").or_insert_with(|| json!(1));
        obj.insert("revision".to_string(), json!(next_revision()));
        obj.insert("id".to_string(), json!(target_thread_id));
        obj.insert("title".to_string(), json!(final_title));
        obj.insert("workspaceId".to_string(), json!(clean_ws_id));
        obj.insert("providerSessionId".to_string(), Value::Null);
        obj.insert("status".to_string(), json!("idle"));
        obj.insert("unread".to_string(), json!(false));
        obj.insert("pendingUserInput".to_string(), Value::Null);
        obj.insert("createdAtUnixMs".to_string(), json!(created_at));
        obj.insert("updatedAtUnixMs".to_string(), json!(now));
        obj.insert("remoteTransfer".to_string(), provenance);
        if !obj.contains_key("items") || !obj["items"].is_array() {
            obj.insert("items".to_string(), json!([]));
        }
        if !obj.contains_key("plans") || !obj["plans"].is_array() {
            obj.insert("plans".to_string(), json!([]));
        }
        if !obj.contains_key("subagentRuns") || !obj["subagentRuns"].is_array() {
            obj.insert("subagentRuns".to_string(), json!([]));
        }
        if let Some(ref wt_path) = worktree_path {
            obj.insert("worktreePath".to_string(), json!(wt_path));
            obj.insert("workspaceMode".to_string(), json!("share"));
        }
        if let Some(ref wt_branch) = worktree_branch {
            obj.insert("worktreeBranch".to_string(), json!(wt_branch));
        }
    }
    crate::chat::runtime::approval_queue::clear_all_pending_approvals(&mut imported_val);

    {
        let mut guard = threads()
            .lock()
            .map_err(|_| "Thread store mutex poisoned during portable import.".to_string())?;
        if let Some(slot) = guard
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(target_thread_id.as_str()))
        {
            *slot = imported_val.clone();
        } else {
            guard.push(imported_val.clone());
        }
    }
    index_thread(&imported_val);
    persist();

    Ok(ImportPortableThreadResult {
        thread_id: target_thread_id,
        workspace_id: clean_ws_id.to_string(),
        title: final_title,
        worktree_branch,
        worktree_path,
        dirty_patch_applied,
        dirty_patch_warnings,
        port_report,
        resynced,
    })
}

/// Formats `thread["remoteTransfer"]` into a concise `<remote_transfer_context>` block
/// embedding `<host_port_manifest>` for cold-turn prompt injection on the target host.
pub fn format_remote_transfer_context_block(thread: &Value) -> Option<String> {
    let rt = thread.get("remoteTransfer")?.as_object()?;

    let origin_host = rt
        .get("originHostName")
        .or_else(|| rt.get("sourceNodeName"))
        .and_then(Value::as_str)
        .or_else(|| rt.get("sourceHost").and_then(|h| h.get("hostName")).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("remote-host");

    let origin_node_id = rt
        .get("originNodeId")
        .or_else(|| rt.get("sourceNodeId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let origin_thread_id = rt
        .get("originThreadId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let origin_os = rt
        .get("originOs")
        .or_else(|| rt.get("sourceOs"))
        .and_then(Value::as_str)
        .or_else(|| {
            rt.get("portReport")
                .and_then(|r| r.get("sourceOs"))
                .and_then(Value::as_str)
        })
        .or_else(|| rt.get("sourceHost").and_then(|h| h.get("os")).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown");

    let target_os = rt
        .get("targetOs")
        .and_then(Value::as_str)
        .or_else(|| {
            rt.get("portReport")
                .and_then(|r| r.get("targetOs"))
                .and_then(Value::as_str)
        })
        .or_else(|| rt.get("targetHost").and_then(|h| h.get("os")).and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown");

    let branch = rt
        .get("worktreeBranch")
        .or_else(|| rt.get("gitBranch"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let worktree_created = rt
        .get("worktreeCreated")
        .and_then(Value::as_bool)
        .unwrap_or_else(|| branch.is_some());

    let dirty_patch_applied = rt
        .get("dirtyPatchApplied")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let port_mode = rt
        .get("portMode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("auto");

    let manifest_xml = rt
        .get("portReport")
        .and_then(|r| r.get("manifestXml"))
        .and_then(Value::as_str)
        .or_else(|| rt.get("hostPortManifest").and_then(Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "<host_port_manifest>\nsource_os: {origin_os}\ntarget_os: {target_os}\ndirty_patch_applied: {dirty_patch_applied}\n</host_port_manifest>"
            )
        });

    let mut lines = Vec::new();
    lines.push("<remote_transfer_context>".to_string());
    let mut origin_meta = format!("origin_host: {origin_host}");
    if let Some(nid) = origin_node_id {
        origin_meta.push_str(&format!(" (node: {nid})"));
    }
    if let Some(tid) = origin_thread_id {
        origin_meta.push_str(&format!(" [origin_thread: {tid}]"));
    }
    lines.push(origin_meta);
    lines.push(format!("os_transition: {origin_os} -> {target_os}"));
    lines.push(format!("port_mode: {port_mode}"));
    lines.push(format!(
        "worktree: {} (isolated: {worktree_created})",
        branch.unwrap_or("none")
    ));
    lines.push(format!("dirty_patch_applied: {dirty_patch_applied}"));
    lines.push(manifest_xml);
    lines.push("</remote_transfer_context>".to_string());

    Some(lines.join("\n"))
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new(prefix: &str) -> Self {
            let dir = std::env::temp_dir()
                .join(format!("{prefix}-{}", Uuid::new_v4().simple()));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn init_git_repo_with_file(dir: &Path, file_name: &str, content: &str) {
        let init = crate::git::run_git(dir, &["init"]).expect("git init");
        assert!(init.status.success(), "git init failed");
        let u_name = crate::git::run_git(dir, &["config", "user.name", "Kite Test"])
            .expect("git config user.name");
        assert!(u_name.status.success());
        let u_email =
            crate::git::run_git(dir, &["config", "user.email", "test@kite.local"])
                .expect("git config user.email");
        assert!(u_email.status.success());

        let file_path = dir.join(file_name);
        if let Some(p) = file_path.parent() {
            fs::create_dir_all(p).expect("create parent");
        }
        fs::write(&file_path, content).expect("write initial file");
        let add = crate::git::run_git(dir, &["add", "."]).expect("git add");
        assert!(add.status.success());
        let commit = crate::git::run_git(dir, &["commit", "-m", "initial commit"])
            .expect("git commit");
        assert!(commit.status.success(), "git commit failed");
    }

    #[test]
    fn validate_safe_relative_path_rejects_unsafe_and_accepts_safe() {
        assert_eq!(
            validate_safe_relative_path("src/lib/foo.ts").unwrap(),
            "src/lib/foo.ts"
        );
        assert_eq!(
            validate_safe_relative_path(r"src\lib\foo.ts").unwrap(),
            "src/lib/foo.ts"
        );

        for unsafe_path in [
            "",
            "   ",
            "../escape",
            "src/../../escape.rs",
            "/etc/passwd",
            r"\Windows\System32\drivers\etc\hosts",
            r"C:\foo\bar.txt",
            "C:relative.txt",
            "foo\0bar.txt",
            ".env",
            ".env.local",
            "config/.env.production",
            ".git/config",
            "sub/.git/hooks/pre-commit",
            "node_modules/a.js",
            "packages/web/node_modules/x.js",
            "target/debug/app",
            "src-tauri/target/release/app",
            "certs/secret.pem",
            "certs/private.key",
            "ssh/id_rsa",
            "ssh/id_rsa.pub",
        ] {
            assert!(
                validate_safe_relative_path(unsafe_path).is_err(),
                "expected rejection for '{unsafe_path}'"
            );
        }
    }

    #[test]
    fn capture_and_apply_dirty_patch_round_trip_between_git_repos() {
        let src_guard = TempDirGuard::new("kite-dirty-src");
        let dst_guard = TempDirGuard::new("kite-dirty-dst");

        init_git_repo_with_file(src_guard.path(), "src/main.rs", "fn main() {\n    println!(\"v1\");\n}\n");
        init_git_repo_with_file(dst_guard.path(), "src/main.rs", "fn main() {\n    println!(\"v1\");\n}\n");

        // Modify tracked file, add safe untracked file, and add sensitive .env that must be skipped.
        fs::write(
            src_guard.path().join("src/main.rs"),
            "fn main() {\n    println!(\"v2-dirty\");\n}\n",
        )
        .expect("modify tracked file");
        fs::create_dir_all(src_guard.path().join("src/extra")).expect("create extra dir");
        fs::write(
            src_guard.path().join("src/extra/helper.rs"),
            "pub fn helper() -> u32 { 42 }\n",
        )
        .expect("write untracked file");
        fs::write(src_guard.path().join(".env"), "API_KEY=supersecret\n")
            .expect("write .env");

        let patch = capture_dirty_patch(src_guard.path())
            .expect("capture dirty patch")
            .expect("patch should be Some");

        assert!(patch.base_commit.is_some());
        assert!(patch.unified_diff.contains("v2-dirty"));
        assert_eq!(patch.untracked_files.len(), 1);
        assert_eq!(patch.untracked_files[0].relative_path, "src/extra/helper.rs");
        assert!(patch.skipped_files.iter().any(|s| s == ".env"));

        let warnings = apply_dirty_patch(dst_guard.path(), &patch)
            .expect("apply dirty patch to destination");
        assert!(warnings.iter().any(|w| w.contains(".env")));

        let dst_main = fs::read_to_string(dst_guard.path().join("src/main.rs")).unwrap();
        assert!(dst_main.contains("v2-dirty"));
        let dst_helper =
            fs::read_to_string(dst_guard.path().join("src/extra/helper.rs")).unwrap();
        assert!(dst_helper.contains("pub fn helper() -> u32 { 42 }"));
        assert!(!dst_guard.path().join(".env").exists());
    }

    #[test]
    fn apply_dirty_patch_rejects_traversal_paths() {
        let dst_guard = TempDirGuard::new("kite-dirty-traversal");
        init_git_repo_with_file(dst_guard.path(), "README.md", "# test\n");

        let malicious = PortableDirtyPatch {
            base_commit: None,
            unified_diff: String::new(),
            untracked_files: vec![PortableUntrackedFile {
                relative_path: "../escape.txt".to_string(),
                content_utf8: "pwned".to_string(),
                byte_len: 5,
            }],
            truncated: false,
            skipped_files: Vec::new(),
        };
        let err = apply_dirty_patch(dst_guard.path(), &malicious)
            .expect_err("traversal untracked file must fail");
        assert!(err.contains("traversal") || err.contains("invalid"));
    }

    #[test]
    fn sanitize_thread_for_export_scrubs_secrets_paths_and_session_id() {
        let ws_guard = TempDirGuard::new("kite-sanitize-ws");
        let in_ws_file = ws_guard.path().join("src").join("app.ts");
        fs::create_dir_all(in_ws_file.parent().unwrap()).unwrap();
        fs::write(&in_ws_file, "export const x = 1;\n").unwrap();

        let thread = json!({
            "id": "th-1",
            "title": "Port app from Windows",
            "provider": "antigravity",
            "providerSessionId": "session-secret-999",
            "model": "gemini-4-hydrogen",
            "workspaceId": "ws-local",
            "workspacePath": r"C:\Users\alice\repo",
            "cwd": r"C:\Users\alice\repo",
            "worktreePath": r"C:\Users\alice\repo\.kite\worktrees\wt-1",
            "apiKey": "sk-proj-verysecretkey12345",
            "oddPath": "odd/tasks/remote-execution-host-targeting.md",
            "usage": { "inputTokens": 100, "outputTokens": 50, "costUsd": 0.01 },
            "items": [
                {
                    "id": "item-1",
                    "kind": "user",
                    "text": "Please check https://github.com/org/repo and refactor C:\\Users\\alice\\repo\\src\\app.ts without leaking sk-ant-secret12345 or Bearer tok_abc123",
                    "attachments": [
                        { "name": "app.ts", "path": in_ws_file.to_string_lossy().to_string() },
                        { "name": "desktop.png", "filePath": r"C:\Users\alice\Desktop\desktop.png" }
                    ]
                }
            ]
        });

        let mut warnings = Vec::new();
        let clean = sanitize_thread_for_export(&thread, Some(ws_guard.path()), &mut warnings);

        assert_eq!(clean.get("providerSessionId"), Some(&Value::Null));
        assert!(clean.get("workspacePath").is_none());
        assert!(clean.get("cwd").is_none());
        assert!(clean.get("worktreePath").is_none());
        assert!(clean.get("apiKey").is_none());
        assert_eq!(
            clean.get("oddPath").and_then(Value::as_str),
            Some("odd/tasks/remote-execution-host-targeting.md")
        );
        assert_eq!(clean["usage"]["inputTokens"], 100);

        let text = clean["items"][0]["text"].as_str().unwrap();
        assert!(text.contains("https://github.com/org/repo"));
        assert!(text.contains("Please check"));
        assert!(!text.contains(r"C:\Users\alice"));
        assert!(!text.contains("sk-ant-secret12345"));
        assert!(!text.contains("tok_abc123"));
        assert!(text.contains("[REDACTED]"));

        assert_eq!(
            clean["items"][0]["attachments"][0]["path"].as_str(),
            Some("src/app.ts")
        );
        assert!(clean["items"][0]["attachments"][1].get("filePath").is_none());
        assert!(!warnings.is_empty());
        assert_no_local_path_leak(&clean).expect("sanitized thread must not leak local paths");
    }

    #[test]
    fn format_remote_transfer_context_block_renders_cross_os_manifests() {
        let plain = json!({ "id": "t-plain", "items": [] });
        assert!(format_remote_transfer_context_block(&plain).is_none());

        let win_to_linux = json!({
            "id": "t-win-linux",
            "remoteTransfer": {
                "schemaVersion": 2,
                "originNodeId": "win-local",
                "originThreadId": "src-1",
                "originHostName": "WinStation",
                "originOs": "windows",
                "targetOs": "linux",
                "worktreeBranch": "kite/port/feat-1234",
                "dirtyPatchApplied": true,
                "portMode": "auto",
                "portReport": {
                    "sourceOs": "windows",
                    "targetOs": "linux",
                    "manifestXml": "<host_port_manifest>\nsource_os: windows\ntarget_os: linux\nshell_translation: powershell -> bash\n</host_port_manifest>"
                }
            }
        });
        let rendered_wl = format_remote_transfer_context_block(&win_to_linux)
            .expect("Win->Linux transfer context");
        assert!(rendered_wl.contains("<remote_transfer_context>"));
        assert!(rendered_wl.contains("</remote_transfer_context>"));
        assert!(rendered_wl.contains("WinStation"));
        assert!(rendered_wl.contains("windows -> linux"));
        assert!(rendered_wl.contains("kite/port/feat-1234"));
        assert!(rendered_wl.contains("dirty_patch_applied: true"));
        assert!(rendered_wl.contains("<host_port_manifest>"));
        assert!(rendered_wl.contains("powershell -> bash"));

        let linux_to_macos = json!({
            "id": "t-linux-macos",
            "remoteTransfer": {
                "schemaVersion": 2,
                "originNodeId": "ubuntu-vps",
                "originThreadId": "src-2",
                "originHostName": "Ubuntu-VPS",
                "originOs": "linux",
                "targetOs": "macos",
                "worktreeBranch": "kite/port/mac-5678",
                "dirtyPatchApplied": false,
                "portMode": "raw",
                "portReport": {
                    "sourceOs": "linux",
                    "targetOs": "macos",
                    "manifestXml": "<host_port_manifest>\nsource_os: linux\ntarget_os: macos\nshell_translation: bash -> zsh\n</host_port_manifest>"
                }
            }
        });
        let rendered_lm = format_remote_transfer_context_block(&linux_to_macos)
            .expect("Linux->macOS transfer context");
        assert!(rendered_lm.contains("Ubuntu-VPS"));
        assert!(rendered_lm.contains("linux -> macos"));
        assert!(rendered_lm.contains("port_mode: raw"));
        assert!(rendered_lm.contains("bash -> zsh"));
    }
}
