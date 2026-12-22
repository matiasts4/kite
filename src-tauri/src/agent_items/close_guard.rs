use super::types::{clean_tid, get_field, AgentWorkItem, ApplyOrDiscard};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};

const GH_PR_CHECK_TIMEOUT: Duration = Duration::from_secs(3);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloseGuardBlocker {
    pub kind: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloseGuardOutcome {
    pub allowed: bool,
    pub blockers: Vec<CloseGuardBlocker>,
}

pub fn parse_github_pr_url(raw_url: &str) -> Option<(String, String, u64)> {
    let trimmed = raw_url.trim();
    let without_scheme = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))?;
    let host_and_path = without_scheme.strip_prefix("www.").unwrap_or(without_scheme);
    let path = host_and_path.strip_prefix("github.com/")?;
    let clean_path = path.split(['?', '#']).next().unwrap_or(path);
    let mut parts = clean_path.split('/').filter(|s| !s.is_empty());
    let owner = parts.next()?.trim();
    let repo = parts.next()?.trim();
    let kind = parts.next()?.trim();
    let num_str = parts.next()?.trim();
    if owner.is_empty() || repo.is_empty() || kind != "pull" {
        return None;
    }
    let number = num_str.parse::<u64>().ok()?;
    Some((owner.to_string(), repo.to_string(), number))
}

pub fn check_github_pr_is_open_live(pr_url: &str) -> bool {
    let Some((owner, repo, number)) = parse_github_pr_url(pr_url) else {
        return false;
    };
    let repo_slug = format!("{owner}/{repo}");
    let pr_num = number.to_string();
    let mut child = match crate::hidden_exec::hidden_command("gh")
        .args(["pr", "view", &pr_num, "--repo", &repo_slug, "--json", "state"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    {
        Ok(child) => child,
        Err(_) => return false,
    };

    let deadline = Instant::now() + GH_PR_CHECK_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return false;
                }
                let mut stdout = String::new();
                if let Some(mut handle) = child.stdout.take() {
                    let _ = handle.read_to_string(&mut stdout);
                }
                let parsed: Value = match serde_json::from_str(&stdout) {
                    Ok(v) => v,
                    Err(_) => return false,
                };
                return parsed
                    .get("state")
                    .and_then(Value::as_str)
                    .is_some_and(|st| st.eq_ignore_ascii_case("OPEN"));
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return false;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return false;
            }
        }
    }
}

pub fn check_item_close_guard_at(
    item: &AgentWorkItem,
    is_turn_running: impl Fn(&str) -> bool,
    has_active_wait: impl Fn(&str) -> bool,
    pr_is_open: impl Fn(&str) -> bool,
) -> CloseGuardOutcome {
    let mut blockers = Vec::new();

    if let Some(dispatch_id) = item
        .linked_dispatch_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if is_turn_running(dispatch_id) {
            blockers.push(CloseGuardBlocker {
                kind: "running_dispatch".to_string(),
                detail: format!("Linked dispatch '{dispatch_id}' is still running."),
            });
        }
    }

    if let Some(raw_tid) = item.linked_thread_id.as_deref() {
        let tid = clean_tid(raw_tid);
        if !tid.is_empty() && is_turn_running(tid) {
            blockers.push(CloseGuardBlocker {
                kind: "running_thread".to_string(),
                detail: format!("Linked thread '{tid}' is still running."),
            });
        }
    }

    if has_active_wait(&item.id) {
        blockers.push(CloseGuardBlocker {
            kind: "active_wait".to_string(),
            detail: format!("Work item '{}' has an active one-shot wait.", item.id),
        });
    }

    if let Some(url) = item
        .external_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if parse_github_pr_url(url).is_some() && pr_is_open(url) {
            blockers.push(CloseGuardBlocker {
                kind: "open_pr".to_string(),
                detail: format!("Attached GitHub PR '{url}' is still open."),
            });
        }
    }

    CloseGuardOutcome {
        allowed: blockers.is_empty(),
        blockers,
    }
}

pub(crate) fn has_force_close_override(req: &Value) -> bool {
    let force = req.get("force").and_then(Value::as_bool).unwrap_or(false);
    let reason = get_field(req, "forceReason", "force_reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    force && reason.is_some()
}

pub(crate) fn format_close_guard_error(outcome: &CloseGuardOutcome) -> String {
    let summary = outcome
        .blockers
        .iter()
        .map(|b| b.detail.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    format!("item_has_open_work: {summary}")
}

pub(crate) fn resolve_campaign_launch_action(option_id: Option<&str>, answer: &str) -> &'static str {
    match option_id.map(str::trim) {
        Some("approve_and_start") => return "approve_and_start",
        Some("keep_draft") => return "keep_draft",
        Some("discard") => return "discard",
        _ => {}
    }
    let low = answer.trim().to_ascii_lowercase();
    if low == "no"
        || low.contains("descart")
        || low.contains("discard")
        || low.contains("cancel")
        || low.contains("rechaz")
        || low.contains("reject")
    {
        "discard"
    } else if low.contains("borrador") || low.contains("draft") || low.contains("keep") {
        "keep_draft"
    } else {
        "approve_and_start"
    }
}

fn structured_gate_error(code: &str, message: &str) -> String {
    json!({
        "code": code,
        "message": message,
    })
    .to_string()
}

pub fn resolve_live_tool_approval_decision(
    selected_option_id: Option<&str>,
    _answer: Option<&str>,
) -> crate::chat::ApprovalDecision {
    match selected_option_id
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("allow_once" | "allowonce" | "approve_once") => crate::chat::ApprovalDecision::AllowOnce,
        Some(
            "allow_risky_commands"
            | "allowriskycommands"
            | "allow_risky_commands_for_session"
            | "allowriskycommandsforsession"
            | "allow_all_commands",
        ) => crate::chat::ApprovalDecision::AllowRiskyCommandsForSession,
        Some("deny_and_stop" | "denyandstop") => crate::chat::ApprovalDecision::DenyAndStop,
        // Fail closed on deny or any ambiguous free-text response.
        _ => crate::chat::ApprovalDecision::Deny,
    }
}

pub(crate) fn resolve_apply_or_discard_action(
    option_id: Option<&str>,
    option_known: bool,
) -> Result<ApplyOrDiscard, String> {
    if !option_known {
        return Err(structured_gate_error(
            "invalid_gate_option",
            "Explicit optionId ('approve_and_apply' or 'discard') is required for merge/commit approval gates.",
        ));
    }
    match option_id.map(str::trim) {
        Some("approve_and_apply") => Ok(ApplyOrDiscard::Apply),
        Some("discard") => Ok(ApplyOrDiscard::Discard),
        _ => Err(structured_gate_error(
            "invalid_gate_option",
            "Explicit optionId ('approve_and_apply' or 'discard') is required.",
        )),
    }
}

fn repo_root_from_worktree_path(wt_path: &str) -> Option<PathBuf> {
    let p = Path::new(wt_path.trim());
    let mut cur = Some(p);
    while let Some(dir) = cur {
        if dir.file_name().and_then(|n| n.to_str()) == Some("worktrees") {
            if let Some(kite_dir) = dir.parent() {
                if kite_dir.file_name().and_then(|n| n.to_str()) == Some(".kite") {
                    if let Some(root) = kite_dir.parent() {
                        return Some(root.to_path_buf());
                    }
                }
            }
        }
        cur = dir.parent();
    }
    None
}

fn resolve_repo_root_for_gate(item: &AgentWorkItem, req: &Value) -> Result<PathBuf, String> {
    if let Some(raw) = get_field(req, "repoRoot", "repo_root")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(raw);
        if p.join(".git").exists() {
            return Ok(p);
        }
        return Err(structured_gate_error(
            "invalid_repo_root",
            &format!("Repository root '{raw}' does not contain .git."),
        ));
    }

    if let Some(wt_path) = item.worktree_path.as_deref() {
        if let Some(root) = repo_root_from_worktree_path(wt_path) {
            if root.join(".git").exists() {
                return Ok(root);
            }
        }
    }

    if !cfg!(test) {
        if let Some(raw_tid) = item.linked_thread_id.as_deref() {
            let tid = clean_tid(raw_tid);
            let ws_path = crate::persist::threads()
                .lock()
                .ok()
                .and_then(|list| {
                    list.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
                        .and_then(|t| {
                            t.get("workingDirectory")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .or_else(|| {
                                    t.get("workspaceId")
                                        .and_then(Value::as_str)
                                        .and_then(crate::persist::workspace_path)
                                })
                        })
                });
            if let Some(ws) = ws_path {
                let p = PathBuf::from(ws);
                if p.join(".git").exists() {
                    return Ok(p);
                }
            }
        }
        for root in crate::agents::resolve_agent_authorized_roots(Some(&item.agent_id), None) {
            if root.join(".git").exists() {
                return Ok(root);
            }
        }
    }

    Err(structured_gate_error(
        "repo_root_not_found",
        "Could not resolve git repository root for approval gate.",
    ))
}

fn run_clean_room_audit_if_present(dir: &Path) -> Result<(), String> {
    let script = dir.join(".kite").join("sanitizer").join("audit-references.mjs");
    if !script.is_file() {
        return Ok(());
    }
    let out = crate::hidden_exec::hidden_command("node")
        .current_dir(dir)
        .args([".kite/sanitizer/audit-references.mjs", "--check"])
        .output()
        .map_err(|e| format!("Failed to execute clean-room reference audit: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(format!("Clean-room reference audit failed: {detail}"));
    }
    Ok(())
}

fn validate_routine_branch_name(branch_name: &str) -> Result<(), String> {
    let trimmed = branch_name.trim();
    if !(trimmed.starts_with("auto/routine-") || trimmed.starts_with("auto/daily-")) {
        return Err(format!("Unsupported branch name '{trimmed}'."));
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
        return Err(format!("Unsafe branch name '{trimmed}'."));
    }
    Ok(())
}

fn merge_isolated_branch_checked(repo_root: &Path, branch_name: &str) -> Result<String, String> {
    if branch_name.starts_with("auto/evolve-") {
        return crate::chat::subagents::merge_campaign_branch_into_current(repo_root, branch_name);
    }
    if branch_name.starts_with("auto/routine-") || branch_name.starts_with("auto/daily-") {
        validate_routine_branch_name(branch_name)?;
        let status_out = crate::hidden_exec::hidden_command("git")
            .current_dir(repo_root)
            .args(["status", "--porcelain"])
            .output()
            .map_err(|e| format!("Failed to check git status: {e}"))?;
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
            let diff_out = crate::hidden_exec::hidden_command("git")
                .current_dir(repo_root)
                .args(["diff", "--name-only", &range])
                .output()
                .map_err(|e| format!("Failed to inspect branch diff: {e}"))?;
            if !diff_out.status.success() {
                return Err(format!("Could not inspect branch diff for '{branch_name}'."));
            }
            let touched: Vec<String> = String::from_utf8_lossy(&diff_out.stdout)
                .lines()
                .map(|l| l.trim().replace('\\', "/"))
                .filter(|l| !l.is_empty())
                .collect();
            let conflicts: Vec<&str> = dirty_lines
                .iter()
                .filter(|p| touched.iter().any(|t| t == *p))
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
        let merge_out = crate::hidden_exec::hidden_command("git")
            .current_dir(repo_root)
            .args(["merge", "--no-ff", branch_name, "-m", &merge_msg])
            .output()
            .map_err(|e| format!("Failed to run git merge: {e}"))?;
        if !merge_out.status.success() {
            let _ = crate::hidden_exec::hidden_command("git")
                .current_dir(repo_root)
                .args(["merge", "--abort"])
                .output();
            let stderr = String::from_utf8_lossy(&merge_out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&merge_out.stdout).trim().to_string();
            let detail = if stderr.is_empty() { stdout } else { stderr };
            return Err(format!("Local merge failed for '{branch_name}': {detail}"));
        }
        let sha_out = crate::hidden_exec::hidden_command("git")
            .current_dir(repo_root)
            .args(["rev-parse", "HEAD"])
            .output()
            .map_err(|e| format!("Failed to resolve HEAD SHA: {e}"))?;
        return Ok(String::from_utf8_lossy(&sha_out.stdout).trim().to_string());
    }

    crate::chat::subagents::merge_campaign_branch_into_current(repo_root, branch_name)
}

fn delete_isolated_branch_checked(repo_root: &Path, branch_name: &str) -> Result<(), String> {
    if branch_name.starts_with("auto/evolve-") {
        return crate::chat::subagents::delete_campaign_branch(repo_root, branch_name);
    }
    validate_routine_branch_name(branch_name)?;
    let out = crate::hidden_exec::hidden_command("git")
        .current_dir(repo_root)
        .args(["branch", "-D", branch_name])
        .output()
        .map_err(|e| format!("Failed to delete branch '{branch_name}': {e}"))?;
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

pub(crate) fn execute_worktree_merge_approval(
    item: &AgentWorkItem,
    req: &Value,
) -> Result<Option<String>, String> {
    let repo_root = resolve_repo_root_for_gate(item, req)?;
    let audit_dir = item
        .worktree_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| repo_root.clone());
    run_clean_room_audit_if_present(&audit_dir)
        .map_err(|e| structured_gate_error("clean_room_audit_failed", &e))?;

    let merge_sha = if let Some(branch) = item
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(
            merge_isolated_branch_checked(&repo_root, branch)
                .map_err(|e| structured_gate_error("worktree_merge_failed", &e))?,
        )
    } else {
        None
    };

    if let Some(wt_path) = item
        .worktree_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::chat::subagents::remove_campaign_worktree(&repo_root, Path::new(wt_path), false)
            .map_err(|e| structured_gate_error("worktree_cleanup_failed", &e))?;
    }
    if let Some(branch) = item
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        delete_isolated_branch_checked(&repo_root, branch)
            .map_err(|e| structured_gate_error("branch_cleanup_failed", &e))?;
    }

    Ok(merge_sha)
}

pub(crate) fn execute_worktree_discard(item: &AgentWorkItem, req: &Value) -> Result<(), String> {
    let repo_root = resolve_repo_root_for_gate(item, req)?;
    if let Some(wt_path) = item
        .worktree_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::chat::subagents::remove_campaign_worktree(&repo_root, Path::new(wt_path), true)
            .map_err(|e| structured_gate_error("worktree_cleanup_failed", &e))?;
    }
    if let Some(branch) = item
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        delete_isolated_branch_checked(&repo_root, branch)
            .map_err(|e| structured_gate_error("branch_cleanup_failed", &e))?;
    }
    Ok(())
}

fn validate_commit_target_paths(paths: &[String]) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Err("targetPaths must be non-empty for commit_approval.".to_string());
    }
    let mut validated = Vec::new();
    for raw in paths {
        let norm = raw.trim().replace('\\', "/");
        let clean = norm.strip_prefix("./").unwrap_or(&norm).trim();
        if clean.is_empty() {
            continue;
        }
        let bytes = clean.as_bytes();
        let has_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
        if clean.starts_with('/') || has_drive || clean.split('/').any(|s| s == "..") {
            return Err(format!("Unsafe target path '{clean}' is not repository-relative."));
        }
        let segments: Vec<&str> = clean.split('/').collect();
        if segments.iter().any(|s| *s == ".kite" || *s == ".codegraph") {
            return Err(format!("Forbidden internal path '{clean}' cannot be committed."));
        }
        let basename = segments.last().copied().unwrap_or("");
        if basename.starts_with(".env") {
            return Err(format!("Forbidden environment file '{clean}' cannot be committed."));
        }
        if !validated.iter().any(|x| x == clean) {
            validated.push(clean.to_string());
        }
    }
    if validated.is_empty() {
        return Err("targetPaths must contain at least one valid repository path.".to_string());
    }
    Ok(validated)
}

fn diff_contains_secrets(diff_text: &str) -> bool {
    for line in diff_text.lines() {
        if line.starts_with("+++") || !line.starts_with('+') {
            continue;
        }
        let added = &line[1..];
        if crate::agent_mind::learning::contains_sensitive_token(added) {
            return true;
        }
        let upper = added.to_ascii_uppercase();
        if upper.contains("-----BEGIN ") && upper.contains("PRIVATE KEY") {
            return true;
        }
    }
    false
}

fn sanitize_conventional_commit_subject(raw: &str) -> String {
    let first_line = raw
        .lines()
        .map(str::trim)
        .find(|line| {
            !line.is_empty()
                && !line.to_ascii_lowercase().starts_with("co-authored-by:")
                && !line.to_ascii_lowercase().starts_with("generated by")
        })
        .unwrap_or("update verified workspace changes");
    let clipped: String = first_line.chars().take(120).collect();
    let lower = clipped.to_ascii_lowercase();
    let has_prefix = [
        "feat:", "feat(", "fix:", "fix(", "chore:", "chore(", "docs:", "docs(", "refactor:",
        "refactor(", "test:", "test(", "build:", "build(", "ci:", "ci(", "perf:", "perf(",
        "style:", "style(",
    ]
    .iter()
    .any(|p| lower.starts_with(p));
    if has_prefix {
        clipped
    } else {
        format!("chore(agent): {clipped}")
    }
}

pub(crate) fn execute_commit_approval(
    item: &AgentWorkItem,
    req: &Value,
    answer_hint: Option<&str>,
) -> Result<String, String> {
    let paths = validate_commit_target_paths(&item.target_paths)
        .map_err(|e| structured_gate_error("invalid_commit_paths", &e))?;
    let repo_root = resolve_repo_root_for_gate(item, req)?;

    run_clean_room_audit_if_present(&repo_root)
        .map_err(|e| structured_gate_error("clean_room_audit_failed", &e))?;

    let mut add_args = vec!["add", "--"];
    for p in &paths {
        add_args.push(p.as_str());
    }
    let add_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(&add_args)
        .output()
        .map_err(|e| structured_gate_error("git_add_failed", &format!("git add failed: {e}")))?;
    if !add_out.status.success() {
        let stderr = String::from_utf8_lossy(&add_out.stderr).trim().to_string();
        return Err(structured_gate_error(
            "git_add_failed",
            &format!("git add failed: {stderr}"),
        ));
    }

    let mut diff_args = vec!["diff", "--cached", "--"];
    for p in &paths {
        diff_args.push(p.as_str());
    }
    let diff_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(&diff_args)
        .output()
        .map_err(|e| structured_gate_error("git_diff_failed", &format!("git diff failed: {e}")))?;
    let diff_text = String::from_utf8_lossy(&diff_out.stdout);
    if diff_text.trim().is_empty() {
        return Err(structured_gate_error(
            "empty_staged_diff",
            "No staged changes found for targetPaths.",
        ));
    }
    if diff_contains_secrets(&diff_text) {
        let mut reset_args = vec!["reset", "HEAD", "--"];
        for p in &paths {
            reset_args.push(p.as_str());
        }
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo_root)
            .args(&reset_args)
            .output();
        return Err(structured_gate_error(
            "secret_detected",
            "Secret or credential pattern detected in staged diff; commit aborted.",
        ));
    }

    let subject_source = get_field(req, "commitMessage", "commit_message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            answer_hint
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("Approve & Apply"))
        })
        .unwrap_or(&item.title);
    let commit_subject = sanitize_conventional_commit_subject(subject_source);

    let mut commit_args = vec!["commit", "-m", commit_subject.as_str(), "--"];
    for p in &paths {
        commit_args.push(p.as_str());
    }
    let commit_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(&commit_args)
        .output()
        .map_err(|e| {
            structured_gate_error("git_commit_failed", &format!("git commit failed: {e}"))
        })?;
    if !commit_out.status.success() {
        let stderr = String::from_utf8_lossy(&commit_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&commit_out.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(structured_gate_error(
            "git_commit_failed",
            &format!("git commit failed: {detail}"),
        ));
    }

    let sha_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(["rev-parse", "HEAD"])
        .output()
        .map_err(|e| structured_gate_error("git_sha_failed", &format!("rev-parse failed: {e}")))?;
    Ok(String::from_utf8_lossy(&sha_out.stdout).trim().to_string())
}
