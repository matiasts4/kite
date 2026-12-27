use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use super::types::MS_PER_DAY;
use super::validation::now_ms;
use crate::persist::body;

pub const PR_WATCH_MAX_CI_CONFLICT_CYCLES: u32 = 3;
pub const PR_WATCH_MAX_COMMENT_ONLY_WAKES: u32 = 10;
pub const PR_WATCH_INACTIVITY_CUTOFF_MS: i64 = 3 * MS_PER_DAY;

static PR_WATCH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn pr_watch_lock() -> &'static Mutex<()> {
    PR_WATCH_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PrWatchRecord {
    pub id: String,
    pub agent_id: String,
    /// Repository PR subject in `"owner/repo#123"` format.
    pub pr_subject: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pr_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_item_id: Option<String>,
    /// `"active" | "paused" | "merged" | "closed"`
    pub state: String,
    /// `"ci_conflict_cap" | "comment_cap" | "human_takeover" | "manual_stop" | "inactivity_cutoff" | "item_closed"`
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pause_reason: Option<String>,
    #[serde(default)]
    pub ci_conflict_cycles: u32,
    #[serde(default)]
    pub comment_only_wakes: u32,
    pub last_activity_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PrWatchDecision {
    Allow,
    Pause(&'static str),
    Complete(&'static str),
}

fn is_human_takeover_event(event_kind: &str) -> bool {
    matches!(
        event_kind,
        "push"
            | "pushed"
            | "edit"
            | "edited"
            | "pr_pushed"
            | "pr_edited"
            | "pr_updated"
            | "human_push"
            | "human_edit"
            | "commit"
            | "commits"
    )
}

/// Deterministic PR watch safety state-machine evaluator.
pub fn evaluate_pr_watch_wake(
    record: &mut PrWatchRecord,
    event_kind: &str,
    actor_is_human: bool,
    now_unix_ms: i64,
) -> PrWatchDecision {
    let kind = event_kind.trim().to_ascii_lowercase();

    match kind.as_str() {
        "pr_merged" => {
            record.state = "merged".to_string();
            record.pause_reason = None;
            record.updated_at_unix_ms = now_unix_ms;
            return PrWatchDecision::Complete("merged");
        }
        "pr_closed" => {
            record.state = "closed".to_string();
            record.pause_reason = None;
            record.updated_at_unix_ms = now_unix_ms;
            return PrWatchDecision::Complete("closed");
        }
        _ => {}
    }

    if actor_is_human && is_human_takeover_event(&kind) {
        record.state = "paused".to_string();
        record.pause_reason = Some("human_takeover".to_string());
        record.updated_at_unix_ms = now_unix_ms;
        return PrWatchDecision::Pause("human_takeover");
    }

    if now_unix_ms.saturating_sub(record.last_activity_unix_ms) > PR_WATCH_INACTIVITY_CUTOFF_MS {
        record.state = "paused".to_string();
        record.pause_reason = Some("inactivity_cutoff".to_string());
        record.updated_at_unix_ms = now_unix_ms;
        return PrWatchDecision::Pause("inactivity_cutoff");
    }

    if matches!(kind.as_str(), "ci_failed" | "pr_conflicted") {
        record.ci_conflict_cycles = record.ci_conflict_cycles.saturating_add(1);
        if record.ci_conflict_cycles > PR_WATCH_MAX_CI_CONFLICT_CYCLES {
            record.state = "paused".to_string();
            record.pause_reason = Some("ci_conflict_cap".to_string());
            record.updated_at_unix_ms = now_unix_ms;
            return PrWatchDecision::Pause("ci_conflict_cap");
        }
    } else if matches!(kind.as_str(), "comment" | "review_comment") {
        record.comment_only_wakes = record.comment_only_wakes.saturating_add(1);
        if record.comment_only_wakes > PR_WATCH_MAX_COMMENT_ONLY_WAKES {
            record.state = "paused".to_string();
            record.pause_reason = Some("comment_cap".to_string());
            record.updated_at_unix_ms = now_unix_ms;
            return PrWatchDecision::Pause("comment_cap");
        }
    }

    record.last_activity_unix_ms = now_unix_ms;
    record.updated_at_unix_ms = now_unix_ms;
    PrWatchDecision::Allow
}

fn validate_agent_segment(agent_id: &str) -> Result<String, String> {
    let trimmed = agent_id.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.chars().any(|c| c.is_control())
    {
        return Err("Invalid agentId for PR watch store.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn pr_watches_path(root: &Path, agent_id: &str) -> Result<PathBuf, String> {
    let clean = validate_agent_segment(agent_id)?;
    Ok(root.join(clean).join("pr-watches.json"))
}

fn load_pr_watches_unlocked(root: &Path, agent_id: &str) -> Vec<PrWatchRecord> {
    let Ok(path) = pr_watches_path(root, agent_id) else {
        return Vec::new();
    };
    let Ok(raw) = fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str::<Vec<PrWatchRecord>>(&raw).unwrap_or_default()
}

pub fn load_pr_watches_at(root: &Path, agent_id: &str) -> Vec<PrWatchRecord> {
    let _guard = pr_watch_lock().lock().unwrap_or_else(|e| e.into_inner());
    load_pr_watches_unlocked(root, agent_id)
}

pub fn save_pr_watches_at(
    root: &Path,
    agent_id: &str,
    records: &[PrWatchRecord],
) -> Result<(), String> {
    let path = pr_watches_path(root, agent_id)?;
    let _guard = pr_watch_lock().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create PR watch directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(records)
        .map_err(|e| format!("Failed to serialize PR watches: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload).map_err(|e| format!("Failed to write PR watch temp file: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit PR watch store: {e}"))?;
    Ok(())
}

pub fn list_pr_watches_at(root: &Path, agent_id: Option<&str>) -> Vec<PrWatchRecord> {
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        return load_pr_watches_at(root, aid);
    }
    let _guard = pr_watch_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut out = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return out;
    };
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        out.extend(load_pr_watches_unlocked(root, &name));
    }
    out.sort_by(|a, b| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms));
    out
}

pub fn active_pr_watch_count_for_agent_at(root: &Path, agent_id: &str) -> usize {
    load_pr_watches_at(root, agent_id)
        .into_iter()
        .filter(|rec| rec.state == "active")
        .count()
}

pub fn active_pr_watch_count_for_agent(agent_id: &str) -> usize {
    active_pr_watch_count_for_agent_at(&crate::agent_mind::agents_root(), agent_id)
}

fn is_allowed_pause_reason(reason: &str) -> bool {
    matches!(
        reason,
        "ci_conflict_cap"
            | "comment_cap"
            | "human_takeover"
            | "manual_stop"
            | "inactivity_cutoff"
            | "item_closed"
    )
}

pub fn pause_pr_watch_at(
    root: &Path,
    agent_id: &str,
    watch_id: &str,
    reason: &str,
    now_unix_ms: i64,
) -> Result<PrWatchRecord, String> {
    let clean_agent = validate_agent_segment(agent_id)?;
    let clean_id = watch_id.trim();
    if clean_id.is_empty() {
        return Err("PR watch id is required.".to_string());
    }
    let clean_reason = reason.trim();
    let pause_reason = if is_allowed_pause_reason(clean_reason) {
        clean_reason
    } else {
        "manual_stop"
    };
    let path = pr_watches_path(root, &clean_agent)?;
    let _guard = pr_watch_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut list = load_pr_watches_unlocked(root, &clean_agent);
    let Some(target) = list.iter_mut().find(|rec| rec.id == clean_id) else {
        return Err("PR watch not found.".to_string());
    };
    target.state = "paused".to_string();
    target.pause_reason = Some(pause_reason.to_string());
    target.updated_at_unix_ms = now_unix_ms;
    let updated = target.clone();
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create PR watch directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(&list)
        .map_err(|e| format!("Failed to serialize PR watches: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload).map_err(|e| format!("Failed to write PR watch temp file: {e}"))?;
    fs::rename(&tmp, &path).map_err(|e| format!("Failed to commit PR watch store: {e}"))?;
    Ok(updated)
}

pub(crate) fn list_pr_watches_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(Value::as_str);
    let watches = list_pr_watches_at(&crate::agent_mind::agents_root(), agent_id);
    Ok(json!({ "watches": watches }))
}

#[tauri::command]
pub async fn list_pr_watches(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_pr_watches_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub fn pause_pr_watch(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| "PR watch pause request is required.".to_string())?;
    let agent_id = req
        .get("agentId")
        .and_then(Value::as_str)
        .ok_or_else(|| "agentId is required.".to_string())?;
    let watch_id = req
        .get("id")
        .or_else(|| req.get("watchId"))
        .and_then(Value::as_str)
        .ok_or_else(|| "watchId is required.".to_string())?;
    let reason = req
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("manual_stop");
    let updated = pause_pr_watch_at(
        &crate::agent_mind::agents_root(),
        agent_id,
        watch_id,
        reason,
        now_ms(),
    )?;
    Ok(json!({ "watch": updated }))
}

fn commit_pr_watches_unlocked(path: &Path, records: &[PrWatchRecord]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create PR watch directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(records)
        .map_err(|e| format!("Failed to serialize PR watches: {e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload).map_err(|e| format!("Failed to write PR watch temp file: {e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("Failed to commit PR watch store: {e}"))?;
    Ok(())
}

pub fn register_pr_watch_at(
    root: &Path,
    agent_id: &str,
    pr_subject: &str,
    pr_url: Option<&str>,
    linked_item_id: Option<&str>,
    now_unix_ms: i64,
) -> Result<PrWatchRecord, String> {
    let clean_agent = validate_agent_segment(agent_id)?;
    let clean_url = pr_url.map(str::trim).filter(|s| !s.is_empty());
    let clean_linked = linked_item_id.map(str::trim).filter(|s| !s.is_empty());
    let mut resolved_subject = pr_subject.trim().to_string();
    if resolved_subject.is_empty() {
        if let Some(url) = clean_url {
            if let Some((owner, repo, number)) = crate::agent_items::parse_github_pr_url(url) {
                resolved_subject = format!("{owner}/{repo}#{number}");
            }
        }
    }
    if resolved_subject.is_empty() {
        return Err("prSubject or a valid GitHub prUrl is required.".to_string());
    }

    let path = pr_watches_path(root, &clean_agent)?;
    let _guard = pr_watch_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut list = load_pr_watches_unlocked(root, &clean_agent);
    let record = if let Some(existing) = list.iter_mut().find(|rec| {
        rec.pr_subject.eq_ignore_ascii_case(&resolved_subject)
            && matches!(rec.state.as_str(), "active" | "paused")
    }) {
        existing.state = "active".to_string();
        existing.pause_reason = None;
        existing.ci_conflict_cycles = 0;
        existing.comment_only_wakes = 0;
        if let Some(url) = clean_url {
            existing.pr_url = Some(url.to_string());
        }
        if let Some(item_id) = clean_linked {
            existing.linked_item_id = Some(item_id.to_string());
        }
        existing.last_activity_unix_ms = now_unix_ms;
        existing.updated_at_unix_ms = now_unix_ms;
        existing.clone()
    } else {
        let created = PrWatchRecord {
            id: format!("prw-{}", uuid::Uuid::new_v4().simple()),
            agent_id: clean_agent.clone(),
            pr_subject: resolved_subject,
            pr_url: clean_url.map(str::to_string),
            linked_item_id: clean_linked.map(str::to_string),
            state: "active".to_string(),
            pause_reason: None,
            ci_conflict_cycles: 0,
            comment_only_wakes: 0,
            last_activity_unix_ms: now_unix_ms,
            updated_at_unix_ms: now_unix_ms,
        };
        list.push(created.clone());
        created
    };
    commit_pr_watches_unlocked(&path, &list)?;
    Ok(record)
}

#[tauri::command]
pub fn start_pr_watch(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| "PR watch registration request is required.".to_string())?;
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "agentId is required.".to_string())?;
    let pr_subject = req
        .get("prSubject")
        .or_else(|| req.get("pr_subject"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let pr_url = req
        .get("prUrl")
        .or_else(|| req.get("pr_url"))
        .and_then(Value::as_str);
    let linked_item_id = req
        .get("linkedItemId")
        .or_else(|| req.get("linked_item_id"))
        .and_then(Value::as_str);
    let record = register_pr_watch_at(
        &crate::agent_mind::agents_root(),
        agent_id,
        pr_subject,
        pr_url,
        linked_item_id,
        now_ms(),
    )?;
    Ok(json!({ "ok": true, "watch": record }))
}

fn watch_matches_github_event(record: &PrWatchRecord, payload: &Value, mapped_kind: &str) -> bool {
    let payload_url = payload
        .get("url")
        .and_then(Value::as_str)
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty());
    if let (Some(rec_url), Some(ev_url)) = (record.pr_url.as_deref(), payload_url) {
        if rec_url.trim().trim_end_matches('/').eq_ignore_ascii_case(ev_url) {
            return true;
        }
    }
    let payload_repo = payload
        .get("repo")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(number) = payload.get("number").and_then(Value::as_u64) {
        let suffix = format!("#{number}");
        if let Some(repo) = payload_repo {
            if repo.contains('/') {
                return record
                    .pr_subject
                    .eq_ignore_ascii_case(&format!("{repo}{suffix}"));
            }
        }
        return record.pr_subject.ends_with(&suffix);
    }
    if mapped_kind == "ci_failed" {
        if let Some(repo) = payload_repo {
            if repo.contains('/') {
                let prefix = format!("{repo}#");
                if record.pr_subject.len() > prefix.len()
                    && record.pr_subject[..prefix.len()].eq_ignore_ascii_case(&prefix)
                {
                    return true;
                }
            }
        }
    }
    false
}

pub fn process_github_event_for_pr_watches_at(
    root: &Path,
    event_kind: &str,
    payload: &Value,
    now_unix_ms: i64,
) -> usize {
    let mapped_kind = match event_kind.trim() {
        "on_github_pr_merged" => "pr_merged",
        "on_github_ci_failed" => "ci_failed",
        "on_github_pr_review_requested" => "review_comment",
        _ => return 0,
    };
    let _guard = pr_watch_lock().lock().unwrap_or_else(|e| e.into_inner());
    let Ok(entries) = fs::read_dir(root) else {
        return 0;
    };
    let mut updated_count = 0usize;
    for entry in entries.flatten() {
        if !entry.path().is_dir() {
            continue;
        }
        let Some(agent_id) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        let Ok(path) = pr_watches_path(root, &agent_id) else {
            continue;
        };
        if !path.is_file() {
            continue;
        }
        let mut list = load_pr_watches_unlocked(root, &agent_id);
        let mut changed = false;
        for rec in &mut list {
            if rec.state != "active" {
                continue;
            }
            if !watch_matches_github_event(rec, payload, mapped_kind) {
                continue;
            }
            let _ = evaluate_pr_watch_wake(rec, mapped_kind, false, now_unix_ms);
            changed = true;
            updated_count += 1;
        }
        if changed {
            let _ = commit_pr_watches_unlocked(&path, &list);
        }
    }
    updated_count
}

pub fn process_github_event_for_pr_watches(
    event_kind: &str,
    payload: &Value,
    now_unix_ms: i64,
) -> usize {
    process_github_event_for_pr_watches_at(
        &crate::agent_mind::agents_root(),
        event_kind,
        payload,
        now_unix_ms,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_watch(last_activity: i64) -> PrWatchRecord {
        PrWatchRecord {
            id: "w-1".to_string(),
            agent_id: "agent-1".to_string(),
            pr_subject: "acme/repo#42".to_string(),
            pr_url: Some("https://github.com/acme/repo/pull/42".to_string()),
            linked_item_id: Some("item-1".to_string()),
            state: "active".to_string(),
            pause_reason: None,
            ci_conflict_cycles: 0,
            comment_only_wakes: 0,
            last_activity_unix_ms: last_activity,
            updated_at_unix_ms: last_activity,
        }
    }

    #[test]
    fn evaluates_terminal_merged_and_closed_states() {
        let mut rec = sample_watch(1_000);
        assert_eq!(
            evaluate_pr_watch_wake(&mut rec, "pr_merged", false, 2_000),
            PrWatchDecision::Complete("merged")
        );
        assert_eq!(rec.state, "merged");
        assert_eq!(rec.pause_reason, None);

        let mut rec2 = sample_watch(1_000);
        assert_eq!(
            evaluate_pr_watch_wake(&mut rec2, "pr_closed", true, 2_000),
            PrWatchDecision::Complete("closed")
        );
        assert_eq!(rec2.state, "closed");
    }

    #[test]
    fn pauses_on_human_takeover_and_inactivity_cutoff() {
        let mut rec = sample_watch(1_000);
        assert_eq!(
            evaluate_pr_watch_wake(&mut rec, "pushed", true, 2_000),
            PrWatchDecision::Pause("human_takeover")
        );
        assert_eq!(rec.state, "paused");
        assert_eq!(rec.pause_reason.as_deref(), Some("human_takeover"));

        let mut stale = sample_watch(1_000);
        assert_eq!(
            evaluate_pr_watch_wake(
                &mut stale,
                "ci_failed",
                false,
                1_000 + PR_WATCH_INACTIVITY_CUTOFF_MS + 1
            ),
            PrWatchDecision::Pause("inactivity_cutoff")
        );
        assert_eq!(stale.pause_reason.as_deref(), Some("inactivity_cutoff"));
    }

    #[test]
    fn pauses_after_ci_conflict_cap_and_comment_cap() {
        let mut rec = sample_watch(1_000);
        for i in 1..=PR_WATCH_MAX_CI_CONFLICT_CYCLES {
            assert_eq!(
                evaluate_pr_watch_wake(&mut rec, "ci_failed", false, 1_000 + i64::from(i) * 100),
                PrWatchDecision::Allow
            );
        }
        assert_eq!(
            evaluate_pr_watch_wake(&mut rec, "pr_conflicted", false, 2_000),
            PrWatchDecision::Pause("ci_conflict_cap")
        );
        assert_eq!(rec.ci_conflict_cycles, PR_WATCH_MAX_CI_CONFLICT_CYCLES + 1);

        let mut comments = sample_watch(1_000);
        for i in 1..=PR_WATCH_MAX_COMMENT_ONLY_WAKES {
            assert_eq!(
                evaluate_pr_watch_wake(&mut comments, "comment", true, 1_000 + i64::from(i) * 100),
                PrWatchDecision::Allow
            );
        }
        assert_eq!(
            evaluate_pr_watch_wake(&mut comments, "review_comment", false, 5_000),
            PrWatchDecision::Pause("comment_cap")
        );
        assert_eq!(
            comments.comment_only_wakes,
            PR_WATCH_MAX_COMMENT_ONLY_WAKES + 1
        );
    }

    #[test]
    fn persists_counts_and_pauses_pr_watches_on_disk() {
        let temp_root = std::env::temp_dir().join(format!("kite-pr-watch-{}", uuid::Uuid::new_v4()));
        let rec = sample_watch(10_000);
        save_pr_watches_at(&temp_root, "agent-1", &[rec]).expect("save");
        assert_eq!(active_pr_watch_count_for_agent_at(&temp_root, "agent-1"), 1);

        let paused =
            pause_pr_watch_at(&temp_root, "agent-1", "w-1", "manual_stop", 20_000).expect("pause");
        assert_eq!(paused.state, "paused");
        assert_eq!(paused.pause_reason.as_deref(), Some("manual_stop"));
        assert_eq!(active_pr_watch_count_for_agent_at(&temp_root, "agent-1"), 0);

        let _ = fs::remove_dir_all(&temp_root);
    }

    #[test]
    fn registers_upserts_and_processes_github_events_for_pr_watches() {
        let temp_root = std::env::temp_dir().join(format!("kite-pr-watch-reg-{}", uuid::Uuid::new_v4()));

        assert!(register_pr_watch_at(&temp_root, "agent-1", "", None, None, 1_000).is_err());

        let derived = register_pr_watch_at(
            &temp_root,
            "agent-1",
            "",
            Some("https://github.com/acme/kite/pull/77"),
            Some("item-77"),
            1_000,
        )
        .expect("derive from url");
        assert!(derived.id.starts_with("prw-"));
        assert_eq!(derived.pr_subject, "acme/kite#77");
        assert_eq!(derived.state, "active");

        let paused = pause_pr_watch_at(&temp_root, "agent-1", &derived.id, "manual_stop", 2_000)
            .expect("pause");
        assert_eq!(paused.state, "paused");

        let reactivated = register_pr_watch_at(
            &temp_root,
            "agent-1",
            "acme/kite#77",
            None,
            None,
            3_000,
        )
        .expect("reactivate");
        assert_eq!(reactivated.id, derived.id);
        assert_eq!(reactivated.state, "active");
        assert_eq!(reactivated.pause_reason, None);
        assert_eq!(reactivated.ci_conflict_cycles, 0);
        assert_eq!(reactivated.comment_only_wakes, 0);

        let ci_hits = process_github_event_for_pr_watches_at(
            &temp_root,
            "on_github_ci_failed",
            &json!({ "repo": "acme/kite", "url": "https://github.com/acme/kite/actions/runs/1" }),
            4_000,
        );
        assert_eq!(ci_hits, 1);

        let review_hits = process_github_event_for_pr_watches_at(
            &temp_root,
            "on_github_pr_review_requested",
            &json!({ "repo": "acme/kite", "number": 77, "url": "https://github.com/acme/kite/pull/77" }),
            5_000,
        );
        assert_eq!(review_hits, 1);

        let after_events = load_pr_watches_at(&temp_root, "agent-1");
        assert_eq!(after_events[0].ci_conflict_cycles, 1);
        assert_eq!(after_events[0].comment_only_wakes, 1);

        let merged_hits = process_github_event_for_pr_watches_at(
            &temp_root,
            "on_github_pr_merged",
            &json!({ "repo": "acme/kite", "number": 77 }),
            6_000,
        );
        assert_eq!(merged_hits, 1);
        let after_merge = load_pr_watches_at(&temp_root, "agent-1");
        assert_eq!(after_merge[0].state, "merged");

        let _ = fs::remove_dir_all(&temp_root);
    }
}
