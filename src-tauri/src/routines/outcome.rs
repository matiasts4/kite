#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::types::*;
use super::cron::*;
use super::validation::*;
use super::notepad::*;
use super::prompt::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn extract_clean_routine_summary_and_count(raw: &str) -> (String, usize) {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut kept_lines: Vec<&str> = Vec::new();
    let mut suggestion_count = 0usize;
    let mut in_regular_fence = false;
    let mut in_directive_fence = false;
    let mut in_suggestion = false;

    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if in_suggestion {
            if trimmed.starts_with(":::") || trimmed.ends_with(":::") {
                in_suggestion = false;
            }
            continue;
        }
        if in_directive_fence {
            if trimmed.starts_with("```") {
                in_directive_fence = false;
            }
            continue;
        }
        if !in_regular_fence && trimmed.starts_with(":::") {
            let after_colons = trimmed[3..].trim();
            let lower = after_colons.to_ascii_lowercase();
            let is_suggestion = lower == "suggestion"
                || lower.starts_with("suggestion ")
                || lower.starts_with("suggestion\t")
                || lower.starts_with("suggestion{");
            if is_suggestion {
                suggestion_count += 1;
                let single_line = after_colons.trim_end().ends_with(":::");
                if !single_line {
                    in_suggestion = true;
                }
                continue;
            }
            if !after_colons.is_empty() {
                let single_line = after_colons.trim_end().ends_with(":::");
                if !single_line {
                    in_suggestion = true;
                }
                continue;
            }
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            if !in_regular_fence {
                let tag = trimmed
                    .trim_start_matches(|c: char| c == '`' || c == '~')
                    .trim()
                    .to_ascii_lowercase();
                if tag.starts_with("kite-agent-offer") {
                    in_directive_fence = true;
                    continue;
                }
                in_regular_fence = true;
            } else {
                in_regular_fence = false;
            }
        }

        if trimmed.is_empty() {
            if kept_lines.last().is_some_and(|prev| !prev.is_empty()) {
                kept_lines.push("");
            }
        } else {
            kept_lines.push(raw_line.trim_end());
        }
    }

    while kept_lines.last().is_some_and(|l| l.is_empty()) {
        kept_lines.pop();
    }
    (kept_lines.join("\n").trim().to_string(), suggestion_count)
}

#[cfg(test)]
pub(crate) fn strip_structured_directives_from_text(raw: &str) -> String {
    extract_clean_routine_summary_and_count(raw).0
}

pub(super) fn strip_markdown_inline_links(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(open) = rest.find('[') {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 1..];
        if let Some(mid) = after_open.find("](") {
            let label = &after_open[..mid];
            let after_mid = &after_open[mid + 2..];
            if !label.contains('\n') {
                if let Some(close) = after_mid.find(')') {
                    if !after_mid[..close].contains('\n') {
                        out.push_str(label);
                        rest = &after_mid[close + 1..];
                        continue;
                    }
                }
            }
        }
        out.push('[');
        rest = after_open;
    }
    out.push_str(rest);
    out
}

pub(super) fn strip_plain_line_markdown_prefix(mut line: &str) -> &str {
    loop {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix('>') {
            line = rest;
            continue;
        }
        if let Some(after_hashes) = trimmed.strip_prefix('#') {
            let stripped_hashes = after_hashes.trim_start_matches('#');
            if stripped_hashes.is_empty() || stripped_hashes.starts_with(char::is_whitespace) {
                line = stripped_hashes.trim_start();
                continue;
            }
        }
        if let Some(rest) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| trimmed.strip_prefix("+ "))
            .or_else(|| trimmed.strip_prefix("• "))
        {
            line = rest;
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("[ ] ")
            .or_else(|| trimmed.strip_prefix("[x] "))
            .or_else(|| trimmed.strip_prefix("[X] "))
        {
            line = rest;
            continue;
        }
        let digit_len = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
        if (1..=3).contains(&digit_len) {
            let after_digits = &trimmed[digit_len..];
            if let Some(rest) = after_digits
                .strip_prefix(". ")
                .or_else(|| after_digits.strip_prefix(") "))
            {
                line = rest;
                continue;
            }
        }
        return trimmed;
    }
}

pub(super) fn truncate_notification_summary(text: &str, max_chars: usize) -> String {
    let total = text.chars().count();
    if total <= max_chars || max_chars == 0 {
        return text.to_string();
    }
    if max_chars <= 1 {
        return "…".to_string();
    }
    let prefix: String = text.chars().take(max_chars - 1).collect();
    let trimmed = prefix
        .rfind(char::is_whitespace)
        .filter(|&idx| prefix[..idx].chars().count() >= max_chars / 2)
        .map(|idx| prefix[..idx].trim_end())
        .unwrap_or_else(|| prefix.trim_end());
    format!("{trimmed}…")
}

pub(crate) fn sanitize_routine_notification_summary(
    raw: &str,
    routine_name: &str,
    max_chars: usize,
) -> String {
    let (without_directives, suggestion_count) = extract_clean_routine_summary_and_count(raw);
    let mut in_fence = false;
    let mut parts: Vec<String> = Vec::new();

    for raw_line in without_directives.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
        if compact.len() >= 3
            && (compact.chars().all(|c| c == '-')
                || compact.chars().all(|c| c == '*')
                || compact.chars().all(|c| c == '='))
        {
            continue;
        }
        let no_prefix = strip_plain_line_markdown_prefix(trimmed);
        let no_links = strip_markdown_inline_links(no_prefix);
        let no_markers = no_links.replace("**", "").replace('`', "");
        let collapsed = no_markers.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() {
            parts.push(collapsed);
        }
    }

    let plain = parts.join(" ");
    let final_text = if !plain.is_empty() {
        plain
    } else if suggestion_count > 0 {
        let plural = if suggestion_count == 1 { "" } else { "s" };
        format!("{suggestion_count} proposal{plural} ready to review")
    } else {
        format!("Routine '{routine_name}' completed.")
    };
    truncate_notification_summary(&final_text, max_chars)
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finalize_waiting_approval_with<R, U>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    run_id: &str,
    thread_id: &str,
    started_at_unix_ms: i64,
    retry_attempt: i64,
    assistant_text: &str,
    changed_files_count: i64,
    worktree_branch: Option<&str>,
    worktree_path: Option<&str>,
    approval_item_id: Option<&str>,
    mut record_run: R,
    mut update_routine_meta: U,
) where
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
{
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine");
    let preserved_item_id = approval_item_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            routine
                .get("pendingApprovalItemId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let summary_text = {
        let (cleaned, suggestion_count) = extract_clean_routine_summary_and_count(assistant_text);
        if !cleaned.is_empty() {
            cleaned.chars().take(2000).collect::<String>()
        } else if suggestion_count > 0 {
            let plural = if suggestion_count == 1 { "" } else { "s" };
            format!("{suggestion_count} proposal{plural} ready to review ({trigger_kind}).")
        } else {
            format!("Routine '{name}' is waiting for approval ({trigger_kind}).")
        }
    };
    record_run(&RoutineRunRecord {
        run_id: run_id.to_string(),
        routine_id: routine_id.to_string(),
        agent_id: agent_id.to_string(),
        trigger_kind: trigger_kind.to_string(),
        status: "waiting_approval".to_string(),
        started_at_unix_ms,
        finished_at_unix_ms: None,
        thread_id: Some(thread_id.to_string()),
        summary: Some(summary_text),
        changed_files_count,
        retry_attempt,
        error: None,
        worktree_branch: worktree_branch.map(ToString::to_string),
        worktree_path: worktree_path.map(ToString::to_string),
        commit_sha: None,
        approval_item_id: preserved_item_id.clone(),
        node_id: effective_routine_node_id(routine),
    });
    update_routine_meta("waiting_approval", preserved_item_id.as_deref(), None);
}

pub(super) fn persist_routine_precheck_fingerprint(agent_id: &str, routine_id: &str, fp: &str) {
    let trimmed = fp.trim();
    if trimmed.is_empty() {
        return;
    }
    let updated = {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["lastPrecheckFingerprint"] = json!(trimmed);
            true
        } else {
            false
        }
    };
    if updated {
        persist();
    }
}

pub(super) fn apply_routine_quota_hold_at(
    agent_id: &str,
    routine_id: &str,
    err_msg: &str,
    now: i64,
    backoff_ms: i64,
) -> Option<i64> {
    if !is_quota_or_rate_limit_error(err_msg) {
        return None;
    }
    let hold_until = now.saturating_add(backoff_ms.max(MS_PER_MINUTE));
    let mut mutated = false;
    if let Ok(mut list) = routines().lock() {
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["quotaHoldUntilMs"] = json!(hold_until);
            mutated = true;
        }
    }
    if mutated {
        persist();
        Some(hold_until)
    } else {
        None
    }
}

pub(super) fn clear_routine_quota_hold(agent_id: &str, routine_id: &str) {
    let mut mutated = false;
    if let Ok(mut list) = routines().lock() {
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            if item
                .get("quotaHoldUntilMs")
                .is_some_and(|v| !v.is_null())
            {
                item["quotaHoldUntilMs"] = Value::Null;
                mutated = true;
            }
        }
    }
    if mutated {
        persist();
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) fn finalize_routine_turn_outcome_with<R, A, O>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    run_id: &str,
    thread_id: &str,
    started_at_unix_ms: i64,
    retry_attempt: i64,
    ok: bool,
    assistant_text: &str,
    failure_msg: Option<&str>,
    pending_precheck_fp: Option<&str>,
    mut record_run: R,
    mut archive_thread: A,
    mut emit_actions: O,
) -> bool
where
    R: FnMut(&RoutineRunRecord),
    A: FnMut(&str, i64),
    O: FnMut(&str, bool),
{
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine");
    let now = now_ms();

    if ok && is_heartbeat_ok(assistant_text) {
        record_run(&RoutineRunRecord {
            run_id: run_id.to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "quiet".to_string(),
            started_at_unix_ms,
            finished_at_unix_ms: Some(now),
            thread_id: Some(thread_id.to_string()),
            summary: Some("HEARTBEAT_OK".to_string()),
            changed_files_count: 0,
            retry_attempt,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Some(fp) = pending_precheck_fp {
            persist_routine_precheck_fingerprint(agent_id, routine_id, fp);
        }
        clear_routine_quota_hold(agent_id, routine_id);
        archive_thread(thread_id, now);
        return true;
    }

    if ok {
        let (cleaned, suggestion_count) = extract_clean_routine_summary_and_count(assistant_text);
        let summary_text = if !cleaned.is_empty() {
            cleaned.chars().take(2000).collect::<String>()
        } else if suggestion_count > 0 {
            let plural = if suggestion_count == 1 { "" } else { "s" };
            format!("{suggestion_count} proposal{plural} ready to review.")
        } else {
            format!("Routine '{name}' completed ({trigger_kind}).")
        };
        record_run(&RoutineRunRecord {
            run_id: run_id.to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "succeeded".to_string(),
            started_at_unix_ms,
            finished_at_unix_ms: Some(now),
            thread_id: Some(thread_id.to_string()),
            summary: Some(summary_text.clone()),
            changed_files_count: 0,
            retry_attempt,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Some(fp) = pending_precheck_fp {
            persist_routine_precheck_fingerprint(agent_id, routine_id, fp);
        }
        clear_routine_quota_hold(agent_id, routine_id);
        emit_actions(&summary_text, false);
        true
    } else {
        let err_msg = failure_msg
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                let t = assistant_text.trim();
                (!t.is_empty()).then(|| t.chars().take(1000).collect())
            })
            .unwrap_or_else(|| format!("Routine '{name}' failed ({trigger_kind})."));
        record_run(&RoutineRunRecord {
            run_id: run_id.to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "failed".to_string(),
            started_at_unix_ms,
            finished_at_unix_ms: Some(now),
            thread_id: Some(thread_id.to_string()),
            summary: Some(err_msg.clone()),
            changed_files_count: 0,
            retry_attempt,
            error: Some(err_msg.clone()),
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        let quota_hit = is_quota_or_rate_limit_error(&err_msg)
            || is_quota_or_rate_limit_error(assistant_text);
        let mut tripped_info: Option<(String, u64)> = None;
        {
            let mut list = routines().lock().unwrap();
            if let Some(item) = list
                .iter_mut()
                .find(|item| is_routine(item, agent_id, routine_id))
            {
                item["lastError"] = json!(err_msg);
                item["lastRunStatus"] = json!("failed");
                if quota_hit {
                    item["quotaHoldUntilMs"] = json!(now.saturating_add(QUOTA_HOLD_DEFAULT_MS));
                }
                let cb = apply_routine_circuit_breaker_in_record(
                    item,
                    false,
                    ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
                );
                if cb.tripped {
                    tripped_info = Some((name.to_string(), cb.consecutive_failures));
                }
            }
        }
        persist();
        if let Some((rname, failures)) = tripped_info {
            let _ = record_routine_circuit_breaker_needs_you_at(
                &crate::agent_mind::agents_root(),
                agent_id,
                routine_id,
                &rname,
                failures,
                &err_msg,
            );
        }
        false
    }
}

pub(super) fn sanitize_routine_worktree_slug(raw: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "run".to_string()
    } else {
        trimmed.to_string()
    }
}

pub(super) fn read_git_head_sha(dir: &Path) -> Result<String, String> {
    let out = crate::hidden_exec::hidden_command("git")
        .current_dir(dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .map_err(|e| format!("Failed to resolve HEAD SHA: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "git rev-parse HEAD failed".to_string()
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

pub(super) fn cleanup_routine_worktree_ctx(wt: &WorktreeRunContext, force: bool) {
    if wt.workspace_backend == crate::workspace_backend::WorkspaceBackendKind::KiteSpace
        && wt
            .workspace_tx_id
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
    {
        let _ = crate::workspace_backend::backend_for_kind(
            crate::workspace_backend::WorkspaceBackendKind::KiteSpace,
        )
        .release_clean(
            Some(&wt.repo_root),
            &wt.worktree_path,
            wt.workspace_tx_id.as_deref(),
            "branch",
            force,
        );
        return;
    }
    let _ = crate::chat::subagents::remove_routine_worktree(&wt.repo_root, &wt.worktree_path, force);
    let _ = crate::chat::subagents::delete_routine_branch(&wt.repo_root, &wt.worktree_branch);
}

#[cfg(test)]
mod kitespace_routine_cleanup_tests {
    use super::*;
    use crate::workspace_backend::{backend_for_kind, ProvisionScope, WorkspaceBackendKind};
    use std::fs;
    use uuid::Uuid;

    struct CleanupDir(std::path::PathBuf);
    impl Drop for CleanupDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn routine_kitespace_cleanup_recycles_warm_slot_with_zero_orphaned_txs() {
        let tmp = std::env::temp_dir().join(format!("kite-routine-ks-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let _guard = CleanupDir(tmp.clone());

        assert!(crate::git::run_git(&tmp, &["init", "-b", "main"]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["config", "user.email", "t@kite.local"]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["config", "user.name", "T"]).unwrap().status.success());
        fs::write(tmp.join("README.md"), "base\n").unwrap();
        assert!(crate::git::run_git(&tmp, &["add", "."]).unwrap().status.success());
        assert!(crate::git::run_git(&tmp, &["commit", "-m", "init"]).unwrap().status.success());

        let base_sha = read_git_head_sha(&tmp).unwrap();
        let prov = backend_for_kind(WorkspaceBackendKind::KiteSpace)
            .provision(
                &tmp,
                ProvisionScope::Routine {
                    branch_name: "auto/routine-demo".to_string(),
                    dir_slug: "demo-1".to_string(),
                },
            )
            .unwrap();
        assert!(prov.tx_id.is_some());

        let ctx = WorktreeRunContext {
            repo_root: tmp.clone(),
            worktree_path: prov.worktree_path.clone(),
            worktree_branch: "auto/routine-demo".to_string(),
            base_sha,
            workspace_backend: prov.backend,
            workspace_tx_id: prov.tx_id.clone(),
            workspace_env: prov.env.clone(),
        };

        // Clean routine finish recycles warm slot and leaves 0 live txs.
        cleanup_routine_worktree_ctx(&ctx, false);
        let eng = kite_space_core::KiteSpaceEngine::open(&tmp).unwrap();
        assert_eq!(eng.pool_status().unwrap().warm, 1);
        assert_eq!(eng.pool_status().unwrap().leased, 0);
        assert!(eng.list_actionable_transactions().unwrap().is_empty());
    }
}

