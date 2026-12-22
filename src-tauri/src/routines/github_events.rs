use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicI64, Ordering},
    Mutex, OnceLock,
};

use super::runs::dispatch_routine_event_internal;
use crate::persist::routines;

/// Minimum interval (120s) between local `gh` polls so ticks never hammer GitHub CLI.
pub const GITHUB_POLL_INTERVAL_MS: i64 = 120_000;

/// Event kinds supported by the local/VPS GitHub polling channel.
pub const GITHUB_EVENT_KINDS: [&str; 4] = [
    "on_github_pr_review_requested",
    "on_github_ci_failed",
    "on_github_pr_merged",
    "on_github_issue_opened",
];

const MAX_SEEN_EVENT_KEYS: usize = 2048;

static LAST_GITHUB_POLL_MS: AtomicI64 = AtomicI64::new(0);
static GITHUB_BASELINE_SEEDED: AtomicBool = AtomicBool::new(false);
static GITHUB_SEEN_EVENT_KEYS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn seen_event_keys() -> &'static Mutex<HashSet<String>> {
    GITHUB_SEEN_EVENT_KEYS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn enabled_github_event_kinds() -> HashSet<String> {
    let Ok(list) = routines().lock() else {
        return HashSet::new();
    };
    let mut kinds = HashSet::new();
    for rec in list.iter() {
        if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        let Some(cad) = rec.get("cadence") else {
            continue;
        };
        if cad.get("kind").and_then(Value::as_str) != Some("event") {
            continue;
        }
        if let Some(event_kind) = cad.get("eventKind").and_then(Value::as_str) {
            if GITHUB_EVENT_KINDS.contains(&event_kind) {
                kinds.insert(event_kind.to_string());
            }
        }
    }
    kinds
}

pub fn has_enabled_github_event_routines() -> bool {
    !enabled_github_event_kinds().is_empty()
}

pub(super) fn parse_gh_review_requested_json(
    repo_key: &str,
    raw: &str,
) -> Vec<(String, &'static str, Value)> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let number = item.get("number")?.as_u64()?;
            let updated_at = item
                .get("updatedAt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let key = format!("review_requested:{repo_key}#{number}:{updated_at}");
            let payload = json!({
                "repo": repo_key,
                "number": number,
                "title": item.get("title").and_then(Value::as_str).unwrap_or(""),
                "url": item.get("url").and_then(Value::as_str).unwrap_or(""),
                "updatedAt": updated_at,
                "author": item.pointer("/author/login").and_then(Value::as_str).unwrap_or(""),
            });
            Some((key, "on_github_pr_review_requested", payload))
        })
        .collect()
}

pub(super) fn parse_gh_ci_failed_json(
    repo_key: &str,
    raw: &str,
) -> Vec<(String, &'static str, Value)> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let run_id = item.get("databaseId")?.as_u64()?;
            let updated_at = item
                .get("updatedAt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let key = format!("ci_failed:{repo_key}:{run_id}:{updated_at}");
            let payload = json!({
                "repo": repo_key,
                "runId": run_id,
                "name": item.get("name").and_then(Value::as_str).unwrap_or(""),
                "workflowName": item.get("workflowName").and_then(Value::as_str).unwrap_or(""),
                "branch": item.get("headBranch").and_then(Value::as_str).unwrap_or(""),
                "conclusion": item.get("conclusion").and_then(Value::as_str).unwrap_or("failure"),
                "url": item.get("url").and_then(Value::as_str).unwrap_or(""),
                "updatedAt": updated_at,
            });
            Some((key, "on_github_ci_failed", payload))
        })
        .collect()
}

pub(super) fn parse_gh_pr_merged_json(
    repo_key: &str,
    raw: &str,
) -> Vec<(String, &'static str, Value)> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let number = item.get("number")?.as_u64()?;
            let merged_at = item
                .get("mergedAt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let key = format!("pr_merged:{repo_key}#{number}:{merged_at}");
            let payload = json!({
                "repo": repo_key,
                "number": number,
                "title": item.get("title").and_then(Value::as_str).unwrap_or(""),
                "url": item.get("url").and_then(Value::as_str).unwrap_or(""),
                "branch": item.get("headRefName").and_then(Value::as_str).unwrap_or(""),
                "mergedAt": merged_at,
            });
            Some((key, "on_github_pr_merged", payload))
        })
        .collect()
}

pub(super) fn parse_gh_issue_opened_json(
    repo_key: &str,
    raw: &str,
) -> Vec<(String, &'static str, Value)> {
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    items
        .into_iter()
        .filter_map(|item| {
            let number = item.get("number")?.as_u64()?;
            let created_at = item
                .get("createdAt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let key = format!("issue_opened:{repo_key}#{number}:{created_at}");
            let payload = json!({
                "repo": repo_key,
                "number": number,
                "title": item.get("title").and_then(Value::as_str).unwrap_or(""),
                "url": item.get("url").and_then(Value::as_str).unwrap_or(""),
                "createdAt": created_at,
                "author": item.pointer("/author/login").and_then(Value::as_str).unwrap_or(""),
            });
            Some((key, "on_github_issue_opened", payload))
        })
        .collect()
}

/// Seeds the dedupe set on first poll without emitting catch-up spam; returns only unseen events thereafter.
pub(super) fn collect_new_github_events(
    seen: &mut HashSet<String>,
    baseline_seeded: &mut bool,
    observed: Vec<(String, &'static str, Value)>,
) -> Vec<(&'static str, Value)> {
    if !*baseline_seeded {
        for (key, _, _) in observed {
            seen.insert(key);
        }
        *baseline_seeded = true;
        return Vec::new();
    }

    let mut emitted = Vec::new();
    for (key, event_kind, payload) in observed {
        if seen.insert(key) {
            emitted.push((event_kind, payload));
        }
    }
    if seen.len() > MAX_SEEN_EVENT_KEYS {
        let excess = seen.len() - MAX_SEEN_EVENT_KEYS;
        let to_remove: Vec<String> = seen.iter().take(excess).cloned().collect();
        for key in to_remove {
            seen.remove(&key);
        }
    }
    emitted
}

fn run_gh_json_quiet(dir: &Path, args: &[&str]) -> Option<String> {
    let out = crate::hidden_exec::hidden_command("gh")
        .args(args)
        .current_dir(dir)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        None
    } else {
        Some(text)
    }
}

/// Polls local/VPS GitHub CLI events when at least one enabled routine subscribes to them.
/// Throttled to `GITHUB_POLL_INTERVAL_MS` (120s) and fails quietly if `gh` is unavailable or unauthenticated.
pub fn poll_github_events(now: i64) {
    if !crate::persist::stores_initialized() {
        return;
    }
    let prev = LAST_GITHUB_POLL_MS.load(Ordering::Relaxed);
    if prev > 0 && now.saturating_sub(prev) < GITHUB_POLL_INTERVAL_MS {
        return;
    }
    let mut active_kinds = enabled_github_event_kinds();
    let has_active_watches = super::pr_watch::list_pr_watches_at(&crate::agent_mind::agents_root(), None)
        .iter()
        .any(|w| w.state == "active");
    if active_kinds.is_empty() && !has_active_watches {
        return;
    }
    if has_active_watches {
        active_kinds.insert("on_github_pr_merged".to_string());
        active_kinds.insert("on_github_ci_failed".to_string());
        active_kinds.insert("on_github_pr_review_requested".to_string());
    }
    if LAST_GITHUB_POLL_MS
        .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
        .is_err()
    {
        return;
    }

    let workspaces = crate::persist::list_workspaces_snapshot();
    let mut observed: Vec<(String, &'static str, Value)> = Vec::new();
    for ws in workspaces {
        let Some(path_str) = crate::persist::workspace_path(&ws.id) else {
            continue;
        };
        let dir = PathBuf::from(path_str);
        if !dir.is_dir() || !dir.join(".git").exists() {
            continue;
        }
        let repo_key = ws.id.clone();

        if active_kinds.contains("on_github_pr_review_requested") {
            if let Some(raw) = run_gh_json_quiet(
                &dir,
                &[
                    "pr",
                    "list",
                    "--search",
                    "review-requested:@me",
                    "--state",
                    "open",
                    "--limit",
                    "20",
                    "--json",
                    "number,title,url,updatedAt,author",
                ],
            ) {
                observed.extend(parse_gh_review_requested_json(&repo_key, &raw));
            }
        }

        if active_kinds.contains("on_github_ci_failed") {
            if let Some(raw) = run_gh_json_quiet(
                &dir,
                &[
                    "run",
                    "list",
                    "--status",
                    "failure",
                    "--limit",
                    "20",
                    "--json",
                    "databaseId,name,headBranch,url,updatedAt,conclusion,workflowName",
                ],
            ) {
                observed.extend(parse_gh_ci_failed_json(&repo_key, &raw));
            }
        }

        if active_kinds.contains("on_github_pr_merged") {
            if let Some(raw) = run_gh_json_quiet(
                &dir,
                &[
                    "pr",
                    "list",
                    "--state",
                    "merged",
                    "--limit",
                    "20",
                    "--json",
                    "number,title,url,mergedAt,headRefName",
                ],
            ) {
                observed.extend(parse_gh_pr_merged_json(&repo_key, &raw));
            }
        }

        if active_kinds.contains("on_github_issue_opened") {
            if let Some(raw) = run_gh_json_quiet(
                &dir,
                &[
                    "issue",
                    "list",
                    "--state",
                    "open",
                    "--limit",
                    "20",
                    "--json",
                    "number,title,url,createdAt,author",
                ],
            ) {
                observed.extend(parse_gh_issue_opened_json(&repo_key, &raw));
            }
        }
    }

    let events = {
        let Ok(mut seen) = seen_event_keys().lock() else {
            return;
        };
        let mut seeded = GITHUB_BASELINE_SEEDED.load(Ordering::Relaxed);
        let out = collect_new_github_events(&mut seen, &mut seeded, observed);
        GITHUB_BASELINE_SEEDED.store(seeded, Ordering::Relaxed);
        out
    };

    for (event_kind, payload) in events {
        let _ = super::pr_watch::process_github_event_for_pr_watches(event_kind, &payload, now);
        let _ = dispatch_routine_event_internal(event_kind, &payload, now, 0);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_all_four_github_event_payloads() {
        let reviews = parse_gh_review_requested_json(
            "ws-1",
            r#"[{"number":12,"title":"Add retries","url":"https://example/12","updatedAt":"2026-01-01T00:00:00Z","author":{"login":"alice"}}]"#,
        );
        assert_eq!(reviews.len(), 1);
        assert_eq!(reviews[0].1, "on_github_pr_review_requested");
        assert_eq!(reviews[0].2["number"], json!(12));
        assert_eq!(reviews[0].2["author"], json!("alice"));

        let ci = parse_gh_ci_failed_json(
            "ws-1",
            r#"[{"databaseId":999,"name":"CI","workflowName":"tests","headBranch":"main","conclusion":"failure","url":"https://example/run/999","updatedAt":"2026-01-01T01:00:00Z"}]"#,
        );
        assert_eq!(ci.len(), 1);
        assert_eq!(ci[0].1, "on_github_ci_failed");
        assert_eq!(ci[0].2["runId"], json!(999));

        let merged = parse_gh_pr_merged_json(
            "ws-1",
            r#"[{"number":15,"title":"Ship fix","url":"https://example/15","headRefName":"fix/a","mergedAt":"2026-01-01T02:00:00Z"}]"#,
        );
        assert_eq!(merged.len(), 1);
        assert_eq!(merged[0].1, "on_github_pr_merged");
        assert_eq!(merged[0].2["branch"], json!("fix/a"));

        let issues = parse_gh_issue_opened_json(
            "ws-1",
            r#"[{"number":7,"title":"Bug report","url":"https://example/7","createdAt":"2026-01-01T03:00:00Z","author":{"login":"bob"}}]"#,
        );
        assert_eq!(issues.len(), 1);
        assert_eq!(issues[0].1, "on_github_issue_opened");
        assert_eq!(issues[0].2["author"], json!("bob"));

        assert!(parse_gh_review_requested_json("ws-1", "not-json").is_empty());
    }

    #[test]
    fn dedupe_seeds_baseline_without_emitting_and_emits_only_new_events() {
        let mut seen = HashSet::new();
        let mut seeded = false;

        let first = vec![
            ("k1".to_string(), "on_github_issue_opened", json!({"number": 1})),
            ("k2".to_string(), "on_github_pr_merged", json!({"number": 2})),
        ];
        assert!(collect_new_github_events(&mut seen, &mut seeded, first).is_empty());
        assert!(seeded);

        let second = vec![
            ("k1".to_string(), "on_github_issue_opened", json!({"number": 1})),
            ("k3".to_string(), "on_github_ci_failed", json!({"runId": 3})),
        ];
        let emitted = collect_new_github_events(&mut seen, &mut seeded, second);
        assert_eq!(emitted.len(), 1);
        assert_eq!(emitted[0].0, "on_github_ci_failed");
        assert_eq!(emitted[0].1["runId"], json!(3));

        // Re-observing k3 emits nothing.
        let third = vec![("k3".to_string(), "on_github_ci_failed", json!({"runId": 3}))];
        assert!(collect_new_github_events(&mut seen, &mut seeded, third).is_empty());
    }
}
