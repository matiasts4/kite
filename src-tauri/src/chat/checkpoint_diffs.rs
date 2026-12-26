//! Per-action worktree diff resolution and async turn tool diff enrichment.
//!
//! Computes accurate `(addedLines, removedLines)` and bounded unified diff patches
//! for file-changing tool actions when providers omit patch payloads, maintaining
//! per-run file baselines across sequential edits.

use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex, OnceLock};

use super::checkpoints::{git, is_safe_checkpoint_ref};

const MAX_INLINE_DIFF_LINES: usize = 360;
const MAX_INLINE_DIFF_BYTES: usize = 64 * 1024;
const INLINE_DIFF_CONTEXT_LINES: usize = 3;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedToolDiff {
    pub added: usize,
    pub removed: usize,
    pub unified_diff: Option<String>,
}

/// Returns `true` when `text` already contains a unified diff patch.
pub fn text_looks_like_unified_diff(text: &str) -> bool {
    let trimmed = text.trim_start();
    if trimmed.is_empty() {
        return false;
    }
    trimmed.starts_with("diff --git ")
        || (trimmed.starts_with("--- ") && trimmed.contains("\n+++ "))
        || trimmed.starts_with("@@ -")
        || trimmed.contains("\n@@ -")
}

fn normalize_slash_path(raw: &str) -> String {
    let stripped = raw.trim().strip_prefix(r"\\?\").unwrap_or(raw.trim());
    stripped.replace('\\', "/")
}

fn resolve_worktree_paths(
    worktree: Option<&Path>,
    raw_file_path: &str,
) -> Option<(String, PathBuf, Option<String>)> {
    let trimmed = raw_file_path.trim();
    if trimmed.is_empty() {
        return None;
    }

    let raw_norm = normalize_slash_path(trimmed);
    let raw_p = Path::new(trimmed);

    if let Some(wt) = worktree {
        let wt_norm = normalize_slash_path(&wt.to_string_lossy());
        let wt_parts: Vec<&str> = wt_norm.split('/').filter(|s| !s.is_empty()).collect();

        if raw_p.is_relative() {
            let clean_rel = raw_norm.trim_start_matches("./").to_string();
            let abs = wt.join(trimmed);
            let key = if cfg!(windows) {
                clean_rel.to_ascii_lowercase()
            } else {
                clean_rel.clone()
            };
            return Some((key, abs, Some(clean_rel)));
        }

        let target_parts: Vec<&str> = raw_norm.split('/').filter(|s| !s.is_empty()).collect();
        let same_prefix = target_parts.len() > wt_parts.len()
            && wt_parts.iter().zip(target_parts.iter()).all(|(a, b)| {
                if cfg!(windows) {
                    a.eq_ignore_ascii_case(b)
                } else {
                    a == b
                }
            });
        if same_prefix {
            let rel = target_parts[wt_parts.len()..].join("/");
            let key = if cfg!(windows) {
                rel.to_ascii_lowercase()
            } else {
                rel.clone()
            };
            return Some((key, raw_p.to_path_buf(), Some(rel)));
        }

        // Canonical fallback if symlink / short 8.3 path differs on disk.
        if let (Ok(canon_wt), Ok(canon_target)) =
            (std::fs::canonicalize(wt), std::fs::canonicalize(raw_p))
        {
            if let Ok(stripped) = canon_target.strip_prefix(&canon_wt) {
                let rel = normalize_slash_path(&stripped.to_string_lossy());
                if !rel.is_empty() {
                    let key = if cfg!(windows) {
                        rel.to_ascii_lowercase()
                    } else {
                        rel.clone()
                    };
                    return Some((key, raw_p.to_path_buf(), Some(rel)));
                }
            }
        }
    }

    if raw_p.is_absolute() {
        let key = if cfg!(windows) {
            raw_norm.to_ascii_lowercase()
        } else {
            raw_norm
        };
        return Some((key, raw_p.to_path_buf(), None));
    }

    None
}

fn read_text_if_small(path: &Path) -> Option<String> {
    const MAX_DIFF_BYTES: u64 = 2 * 1024 * 1024;
    let meta = std::fs::metadata(path).ok()?;
    if !meta.is_file() || meta.len() > MAX_DIFF_BYTES {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn git_show_checkpoint_file(worktree: &Path, checkpoint_ref: &str, rel_path: &str) -> Option<String> {
    if !is_safe_checkpoint_ref(checkpoint_ref) || rel_path.is_empty() {
        return None;
    }
    let spec = format!("{checkpoint_ref}:{rel_path}");
    let out = git(worktree, &["show", &spec]).ok()?;
    if !out.status.success() || out.stdout.len() > 2 * 1024 * 1024 || out.stdout.contains(&0) {
        return None;
    }
    Some(String::from_utf8_lossy(&out.stdout).into_owned())
}

fn git_checkpoint_exists(worktree: &Path, checkpoint_ref: &str) -> bool {
    if !is_safe_checkpoint_ref(checkpoint_ref) {
        return false;
    }
    let spec = format!("{checkpoint_ref}^{{commit}}");
    git(worktree, &["cat-file", "-e", &spec])
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Computes `(added, removed)` line counts and a bounded canonical unified diff
/// for a file edit when a provider omitted diff payloads, maintaining per-turn
/// baselines across consecutive edits.
pub fn resolve_worktree_file_diff_details(
    worktree: Option<&Path>,
    checkpoint_ref: Option<&str>,
    baselines: &mut HashMap<String, String>,
    raw_file_path: &str,
    is_streaming: bool,
) -> Option<ResolvedToolDiff> {
    let (key, abs_path, rel_path) = resolve_worktree_paths(worktree, raw_file_path)?;

    if is_streaming {
        baselines.entry(key).or_insert_with(|| {
            if let (Some(wt), Some(cp), Some(rel)) = (worktree, checkpoint_ref, rel_path.as_deref()) {
                if let Some(tracked) = git_show_checkpoint_file(wt, cp, rel) {
                    return tracked;
                }
            }
            read_text_if_small(&abs_path).unwrap_or_default()
        });
        return None;
    }

    let before = if let Some(prev) = baselines.get(&key) {
        prev.clone()
    } else if let (Some(wt), Some(cp), Some(rel)) = (worktree, checkpoint_ref, rel_path.as_deref()) {
        if let Some(tracked) = git_show_checkpoint_file(wt, cp, rel) {
            tracked
        } else if git_checkpoint_exists(wt, cp) {
            String::new()
        } else {
            return None;
        }
    } else {
        return None;
    };

    let after = if abs_path.exists() {
        read_text_if_small(&abs_path)?
    } else {
        String::new()
    };

    let (added, removed) = crate::acp::diff_line_counts(&before, &after);
    let display_path = rel_path.as_deref().unwrap_or(raw_file_path);
    let unified_diff = crate::acp::build_unified_diff(
        display_path,
        &before,
        &after,
        INLINE_DIFF_CONTEXT_LINES,
        MAX_INLINE_DIFF_LINES,
        MAX_INLINE_DIFF_BYTES,
    );
    baselines.insert(key, after);
    Some(ResolvedToolDiff {
        added,
        removed,
        unified_diff,
    })
}

/// Computes `(added_lines, removed_lines)` for a file edit when a provider omitted
/// diff payloads, maintaining per-turn baselines across consecutive edits.
pub fn resolve_worktree_file_diff(
    worktree: Option<&Path>,
    checkpoint_ref: Option<&str>,
    baselines: &mut HashMap<String, String>,
    raw_file_path: &str,
    is_streaming: bool,
) -> Option<(usize, usize)> {
    resolve_worktree_file_diff_details(
        worktree,
        checkpoint_ref,
        baselines,
        raw_file_path,
        is_streaming,
    )
    .map(|resolved| (resolved.added, resolved.removed))
}

fn apply_resolved_tool_diff(item: &mut Value, resolved: &ResolvedToolDiff) -> bool {
    let mut changed = false;
    let has_counts = item.get("addedLines").and_then(Value::as_u64).is_some()
        && item.get("removedLines").and_then(Value::as_u64).is_some();
    if !has_counts {
        item["addedLines"] = serde_json::json!(resolved.added);
        item["removedLines"] = serde_json::json!(resolved.removed);
        changed = true;
    }

    let existing_text = item.get("text").and_then(Value::as_str).unwrap_or("");
    if !text_looks_like_unified_diff(existing_text) {
        if let Some(ref patch) = resolved.unified_diff {
            item["text"] = serde_json::json!(patch);
            changed = true;
        }
    }
    changed
}

/// Returns the target `filePath` when a file-changing tool item needs baseline capture
/// (while streaming) or missing line counts / unified diff patch synthesis (on completion).
pub(crate) fn should_compute_turn_tool_diff(item: &Value, is_streaming: bool) -> Option<String> {
    let tool_kind = item.get("toolKind").and_then(Value::as_str).unwrap_or("");
    if !matches!(tool_kind, "fileChange" | "edit" | "delete" | "move") {
        return None;
    }
    if !is_streaming {
        let status = item.get("status").and_then(Value::as_str).unwrap_or("");
        if status != "completed" {
            return None;
        }
        let has_counts = item.get("addedLines").and_then(Value::as_u64).is_some()
            && item.get("removedLines").and_then(Value::as_u64).is_some();
        let has_unified_diff = item
            .get("text")
            .and_then(Value::as_str)
            .is_some_and(text_looks_like_unified_diff);
        if has_counts && has_unified_diff {
            return None;
        }
    }
    item.get("filePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

struct DiffJob {
    thread_id: String,
    run_id: String,
    item: Value,
    is_streaming: bool,
}

struct DiffWorkerQueue {
    jobs: VecDeque<DiffJob>,
    active_run_id: Option<String>,
}

type DiffQueueState = (Mutex<DiffWorkerQueue>, Condvar);

fn diff_worker_queue() -> &'static DiffQueueState {
    static QUEUE: OnceLock<DiffQueueState> = OnceLock::new();
    QUEUE.get_or_init(|| {
        let state = (
            Mutex::new(DiffWorkerQueue {
                jobs: VecDeque::new(),
                active_run_id: None,
            }),
            Condvar::new(),
        );
        let _ = std::thread::Builder::new()
            .name("kite-diff-worker".to_string())
            .spawn(run_diff_worker);
        state
    })
}

fn run_diff_worker() {
    let (lock, cv) = diff_worker_queue();
    loop {
        let job = {
            let mut state = lock.lock().unwrap();
            while state.jobs.is_empty() {
                state = cv.wait(state).unwrap();
            }
            let job = state.jobs.pop_front().unwrap();
            state.active_run_id = Some(job.run_id.clone());
            job
        };
        process_diff_job(job);
        {
            let mut state = lock.lock().unwrap();
            state.active_run_id = None;
            cv.notify_all();
        }
    }
}

/// Waits briefly until queued or active async diff jobs for `run_id` settle.
pub fn flush_run_diffs(run_id: &str, timeout: std::time::Duration) {
    let (lock, cv) = diff_worker_queue();
    let deadline = std::time::Instant::now() + timeout;
    let mut state = lock.lock().unwrap();
    loop {
        let pending_for_run = state.active_run_id.as_deref() == Some(run_id)
            || state.jobs.iter().any(|entry| entry.run_id == run_id);
        if !pending_for_run {
            break;
        }
        let now = std::time::Instant::now();
        if now >= deadline {
            break;
        }
        let remaining = deadline.saturating_duration_since(now);
        let (guard, _) = cv.wait_timeout(state, remaining).unwrap();
        state = guard;
    }
}

fn process_diff_job(job: DiffJob) {
    let mut updated = job.item.clone();
    maybe_fill_turn_tool_diff(&job.thread_id, &job.run_id, &mut updated, job.is_streaming);
    let added = updated.get("addedLines").cloned();
    let removed = updated.get("removedLines").cloned();
    let patch_text = updated
        .get("text")
        .and_then(Value::as_str)
        .filter(|s| text_looks_like_unified_diff(s))
        .map(str::to_string);
    if added.is_none() && removed.is_none() && patch_text.is_none() {
        return;
    }
    let Some(item_id) = updated.get("id").and_then(Value::as_str) else {
        return;
    };

    let mut patched_item: Option<Value> = None;
    {
        let mut all_threads = crate::persist::threads().lock().unwrap();
        if let Some(thread) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(job.thread_id.as_str()))
        {
            if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
                if let Some(target) = items
                    .iter_mut()
                    .find(|it| it.get("id").and_then(Value::as_str) == Some(item_id))
                {
                    let counts_changed = (added.is_some() && target.get("addedLines") != added.as_ref())
                        || (removed.is_some() && target.get("removedLines") != removed.as_ref());
                    let target_has_diff = target
                        .get("text")
                        .and_then(Value::as_str)
                        .is_some_and(text_looks_like_unified_diff);
                    let text_changed = patch_text.is_some() && !target_has_diff;

                    if counts_changed || text_changed {
                        if let Some(ref val) = added {
                            if target.get("addedLines").is_none() {
                                target["addedLines"] = val.clone();
                            }
                        }
                        if let Some(ref val) = removed {
                            if target.get("removedLines").is_none() {
                                target["removedLines"] = val.clone();
                            }
                        }
                        if text_changed {
                            if let Some(ref patch) = patch_text {
                                target["text"] = serde_json::json!(patch);
                            }
                        }
                        patched_item = Some(target.clone());
                        crate::chat::threads::touch(thread);
                    }
                }
            }
        }
    }

    if let Some(patched) = patched_item {
        {
            let mut live = crate::chat::runtime::live_turns().lock().unwrap();
            if let Some(run) = live.runs.get_mut(&job.run_id) {
                crate::chat::runtime::push_event(
                    run,
                    serde_json::json!({ "kind": "upsert", "item": patched }),
                );
            }
        }
        crate::chat::runtime::live_cv().notify_all();
        crate::chat::subagents::sync_child_thread_to_parent(&job.thread_id);
        if !job.is_streaming {
            crate::persist::persist_async();
        }
    }
}

pub fn schedule_turn_tool_diff(thread_id: &str, run_id: &str, item: &Value, is_streaming: bool) {
    if should_compute_turn_tool_diff(item, is_streaming).is_none() {
        return;
    }
    let Some(item_id) = item.get("id").and_then(Value::as_str) else {
        return;
    };
    let (lock, cv) = diff_worker_queue();
    let mut state = lock.lock().unwrap();
    if let Some(existing) = state.jobs.iter_mut().find(|entry| {
        entry.thread_id == thread_id
            && entry.run_id == run_id
            && entry.item.get("id").and_then(Value::as_str) == Some(item_id)
    }) {
        existing.item = item.clone();
        existing.is_streaming = is_streaming;
    } else {
        state.jobs.push_back(DiffJob {
            thread_id: thread_id.to_string(),
            run_id: run_id.to_string(),
            item: item.clone(),
            is_streaming,
        });
    }
    cv.notify_all();
}

pub fn maybe_fill_turn_tool_diff(
    thread_id: &str,
    run_id: &str,
    item: &mut Value,
    is_streaming: bool,
) {
    let Some(file_path) = should_compute_turn_tool_diff(item, is_streaming) else {
        return;
    };

    let (raw_worktree, workspace_id, checkpoint_ref) = {
        let items = crate::persist::threads().lock().unwrap();
        let Some(thread) = items
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return;
        };
        (
            thread
                .get("worktreePath")
                .or_else(|| thread.get("workingDirectory"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            thread
                .get("workspaceId")
                .and_then(Value::as_str)
                .filter(|id| !id.is_empty())
                .map(str::to_string),
            thread
                .get("checkpointRef")
                .and_then(Value::as_str)
                .map(str::to_string),
        )
    };
    let worktree = raw_worktree
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .or_else(|| {
            workspace_id
                .as_deref()
                .and_then(crate::persist::workspace_path)
                .map(PathBuf::from)
                .filter(|p| p.is_dir())
        });

    let Some((key, _, _)) = resolve_worktree_paths(worktree.as_deref(), &file_path) else {
        return;
    };

    let mut local_baselines = HashMap::new();
    {
        let live = crate::chat::runtime::live_turns().lock().unwrap();
        if let Some(run) = live.runs.get(run_id) {
            if let Some(existing) = run.file_baselines.get(&key) {
                local_baselines.insert(key.clone(), existing.clone());
            }
        }
    }

    let resolved = resolve_worktree_file_diff_details(
        worktree.as_deref(),
        checkpoint_ref.as_deref(),
        &mut local_baselines,
        &file_path,
        is_streaming,
    );

    if let Some(updated) = local_baselines.remove(&key) {
        let mut live = crate::chat::runtime::live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            if is_streaming {
                run.file_baselines.entry(key).or_insert(updated);
            } else {
                run.file_baselines.insert(key, updated);
            }
        }
    }

    if let Some(ref diff_details) = resolved {
        apply_resolved_tool_diff(item, diff_details);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn should_compute_runs_when_counts_exist_but_unified_diff_is_missing() {
        let item_without_patch = json!({
            "id": "tool-1",
            "toolKind": "fileChange",
            "status": "completed",
            "filePath": "src/app.ts",
            "addedLines": 3,
            "removedLines": 1,
            "text": "Updated src/app.ts"
        });
        assert_eq!(
            should_compute_turn_tool_diff(&item_without_patch, false),
            Some("src/app.ts".to_string())
        );

        let item_with_patch = json!({
            "id": "tool-2",
            "toolKind": "fileChange",
            "status": "completed",
            "filePath": "src/app.ts",
            "addedLines": 1,
            "removedLines": 1,
            "text": "diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1,1 +1,1 @@\n-old\n+new"
        });
        assert_eq!(should_compute_turn_tool_diff(&item_with_patch, false), None);
    }

    #[test]
    fn resolve_worktree_file_diff_details_synthesizes_sequential_per_action_patches() {
        let temp_root = std::env::temp_dir().join(format!(
            "kite-checkpoint-diffs-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp_root);
        std::fs::create_dir_all(temp_root.join("src")).unwrap();
        let target = temp_root.join("src").join("demo.ts");
        std::fs::write(&target, "export const step = 0;\n").unwrap();

        let mut baselines = HashMap::new();
        // Action 1 streaming captures baseline
        assert!(resolve_worktree_file_diff_details(
            Some(&temp_root),
            None,
            &mut baselines,
            "src/demo.ts",
            true,
        )
        .is_none());

        // Action 1 completes
        std::fs::write(&target, "export const step = 1;\nexport const extra = true;\n").unwrap();
        let first = resolve_worktree_file_diff_details(
            Some(&temp_root),
            None,
            &mut baselines,
            "src/demo.ts",
            false,
        )
        .expect("first action diff");
        assert_eq!((first.added, first.removed), (2, 1));
        let first_patch = first.unified_diff.expect("first unified diff");
        assert!(first_patch.contains("-export const step = 0;"));
        assert!(first_patch.contains("+export const step = 1;"));
        assert!(first_patch.contains("+export const extra = true;"));

        // Action 2 modifies only line 2; diff must be scoped strictly to action 2!
        std::fs::write(&target, "export const step = 1;\nexport const extra = false;\n").unwrap();
        let second = resolve_worktree_file_diff_details(
            Some(&temp_root),
            None,
            &mut baselines,
            "src/demo.ts",
            false,
        )
        .expect("second action diff");
        assert_eq!((second.added, second.removed), (1, 1));
        let second_patch = second.unified_diff.expect("second unified diff");
        assert!(second_patch.contains("-export const extra = true;"));
        assert!(second_patch.contains("+export const extra = false;"));
        assert!(!second_patch.contains("step = 0"));

        let _ = std::fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn apply_resolved_tool_diff_preserves_provider_diff_and_fills_missing_patch() {
        let resolved = ResolvedToolDiff {
            added: 2,
            removed: 1,
            unified_diff: Some("diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,1 +1,2 @@\n-old\n+new1\n+new2".to_string()),
        };

        let mut missing = json!({ "text": "Edited a.ts" });
        assert!(apply_resolved_tool_diff(&mut missing, &resolved));
        assert_eq!(missing["addedLines"], 2);
        assert_eq!(missing["removedLines"], 1);
        assert!(missing["text"].as_str().unwrap().contains("+new2"));

        let mut provider_supplied = json!({
            "addedLines": 5,
            "removedLines": 0,
            "text": "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1,0 +1,1 @@\n+provider"
        });
        assert!(!apply_resolved_tool_diff(&mut provider_supplied, &resolved));
        assert!(provider_supplied["text"].as_str().unwrap().contains("+provider"));
    }
}
