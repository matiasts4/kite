use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use tokio::sync::Notify;

use super::*;
use crate::acp::extract_mentions;
use crate::chat::models::{default_mode, provider_ok};
use crate::chat::subagents::{
    emit_swarm_event, provision_subagent_worktree, register_swarm_worker_subagent_run,
    remembered_provider_defaults, resolve_git_repo_root, set_thread_effort_option,
    try_remove_clean_worktree, SwarmBoardPost, SwarmChannel, SwarmMember, SwarmState,
};
use crate::chat::threads::blank_thread;
use crate::chat::threads::touch;
use crate::chat::utils::now_ms;
use crate::dispatch::cli::{SwarmChannelAction, SwarmCommand};
use crate::dispatch::types::DispatchError;
use crate::persist::{persist, roaming_app_dir, threads, workspace_path};

struct CoordinatorWaitGuard(Option<Arc<WaitChannel>>);

impl CoordinatorWaitGuard {
    fn enter(channel: &Arc<WaitChannel>, caller_name: &str) -> Self {
        if caller_name == "coordinator" {
            channel
                .active_coordinator_waiters
                .fetch_add(1, Ordering::SeqCst);
            Self(Some(Arc::clone(channel)))
        } else {
            Self(None)
        }
    }
}

impl Drop for CoordinatorWaitGuard {
    fn drop(&mut self) {
        if let Some(ref ch) = self.0 {
            ch.active_coordinator_waiters.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

fn collect_wait_matches(
    state: &SwarmState,
    caller_name: &str,
    since: u64,
    mentions_only: bool,
    wait_for: &[String],
    until: Option<&str>,
    channel: Option<&str>,
    is_timeout: bool,
) -> Option<(String, u64)> {
    let caller_member = if caller_name != "coordinator" {
        state
            .members
            .iter()
            .find(|m| m.name.eq_ignore_ascii_case(caller_name))
            .cloned()
    } else {
        None
    };

    let ch_filter = channel
        .map(|c| c.trim().trim_start_matches('#').to_ascii_lowercase())
        .filter(|c| !c.is_empty() && c != "*");

    let matched: Vec<&SwarmBoardPost> = state
        .posts
        .iter()
        .filter(|p| {
            if p.seq <= since {
                return false;
            }
            if let Some(ref ch) = ch_filter {
                if !p.channel.eq_ignore_ascii_case(ch) {
                    return false;
                }
            }
            if !mentions_only {
                return true;
            }
            if caller_name == "coordinator" {
                coordinator_matches_post(p)
            } else if let Some(ref m) = caller_member {
                member_matches_post(m, p)
            } else {
                true
            }
        })
        .collect();

    let norm_wait_for: Vec<String> = wait_for
        .iter()
        .map(|w| w.trim().trim_start_matches('@').to_ascii_lowercase())
        .filter(|w| !w.is_empty())
        .collect();
    let until_norm = until.map(|u| u.trim().to_ascii_lowercase());
    let until_all_settled = matches!(
        until_norm.as_deref(),
        Some("all_settled" | "all-settled")
    );
    let barrier_active = until_all_settled || !norm_wait_for.is_empty();

    if !barrier_active {
        if matched.is_empty() {
            return None;
        }
        let head = matched.iter().map(|p| p.seq).max().unwrap_or(since);
        return Some((
            format!("{}\n---\n{}", format_posts(&matched), format_status(state)),
            head,
        ));
    }

    let targets: Vec<Option<&SwarmMember>> = if !norm_wait_for.is_empty() {
        norm_wait_for
            .iter()
            .map(|name| {
                state
                    .members
                    .iter()
                    .find(|m| m.name.eq_ignore_ascii_case(name))
            })
            .collect()
    } else {
        state
            .members
            .iter()
            .filter(|m| !m.state.eq_ignore_ascii_case("killed"))
            .map(Some)
            .collect()
    };

    let since_ts_ms: Option<i64> = if since > 0 {
        state
            .posts
            .iter()
            .find(|p| p.seq == since)
            .map(|p| p.created_at_unix_ms)
            .or_else(|| {
                state
                    .posts
                    .iter()
                    .filter(|p| p.seq <= since)
                    .map(|p| p.created_at_unix_ms)
                    .max()
            })
    } else {
        None
    };

    let any_blocker_member = targets.iter().flatten().any(|m| {
        m.state.eq_ignore_ascii_case("stopped")
            && m.failure_message
                .as_deref()
                .is_some_and(|s| !s.trim().is_empty())
            && since_ts_ms.is_none_or(|cut| m.last_active_unix_ms.is_none_or(|ts| ts >= cut))
    });
    let any_blocker_post = matched.iter().any(|p| {
        let lower = p.text.to_ascii_lowercase();
        let is_blocker = lower.contains("[blocked]") || lower.contains("[stall]");
        if !is_blocker {
            return false;
        }
        if norm_wait_for.is_empty() {
            true
        } else {
            norm_wait_for
                .iter()
                .any(|w| p.author.eq_ignore_ascii_case(w))
        }
    });

    let all_targets_settled_or_posted = !targets.is_empty()
        && targets.iter().all(|opt_m| {
            let Some(m) = opt_m else {
                return false;
            };
            !m.state.eq_ignore_ascii_case("working")
                || matched
                    .iter()
                    .any(|p| p.author.eq_ignore_ascii_case(&m.name))
        });
    let all_targets_already_non_working = !targets.is_empty()
        && targets
            .iter()
            .all(|opt_m| opt_m.is_some_and(|m| !m.state.eq_ignore_ascii_case("working")));

    let barrier_ready = any_blocker_member
        || any_blocker_post
        || (all_targets_settled_or_posted
            && (!matched.is_empty() || all_targets_already_non_working))
        || (targets.is_empty() && !matched.is_empty());

    if barrier_ready {
        let head = matched.iter().map(|p| p.seq).max().unwrap_or(since);
        let body = if matched.is_empty() {
            format!(
                "(all targeted workers settled; no new posts > #{since})\n---\n{}",
                format_status(state)
            )
        } else {
            format!("{}\n---\n{}", format_posts(&matched), format_status(state))
        };
        return Some((body, head));
    }

    if is_timeout && !matched.is_empty() {
        let head = matched.iter().map(|p| p.seq).max().unwrap_or(since);
        return Some((
            format!(
                "(barrier wait timeout; partial wave posts > #{since})\n{}\n---\n{}",
                format_posts(&matched),
                format_status(state)
            ),
            head,
        ));
    }

    None
}

fn ack_coordinator_wait_hit(
    coord_tid: &str,
    caller_name: &str,
    path: &Path,
    state: &mut SwarmState,
    matched_head: u64,
) {
    if caller_name == "coordinator" && matched_head > state.last_coordinator_wake_seq {
        state.last_coordinator_wake_seq = matched_head;
        save_and_broadcast_swarm(coord_tid, path, state);
    }
}

pub fn execute_swarm_wait(
    coord_tid: &str,
    caller_name: &str,
    since: u64,
    mentions_only: bool,
    timeout_ms: u64,
) -> Result<String, DispatchError> {
    execute_swarm_wait_with_options(
        coord_tid,
        caller_name,
        since,
        mentions_only,
        timeout_ms,
        &[],
        None,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn execute_swarm_wait_with_options(
    coord_tid: &str,
    caller_name: &str,
    since: u64,
    mentions_only: bool,
    timeout_ms: u64,
    wait_for: &[String],
    until: Option<&str>,
    channel: Option<&str>,
) -> Result<String, DispatchError> {
    execute_swarm_wait_with_options_cwd(
        coord_tid,
        caller_name,
        since,
        mentions_only,
        timeout_ms,
        wait_for,
        until,
        channel,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn execute_swarm_wait_with_options_cwd(
    coord_tid: &str,
    caller_name: &str,
    since: u64,
    mentions_only: bool,
    timeout_ms: u64,
    wait_for: &[String],
    until: Option<&str>,
    channel: Option<&str>,
    cwd: Option<&str>,
) -> Result<String, DispatchError> {
    let channel_hub = wait_channel_for(coord_tid);
    let mut wait_guard = Some(CoordinatorWaitGuard::enter(&channel_hub, caller_name));
    let deadline = Instant::now() + Duration::from_millis(timeout_ms);

    loop {
        let observed_gen = {
            let gen_guard = channel_hub
                .condvar
                .0
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *gen_guard
        };
        {
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(coord_tid, cwd);
            if let Some((output, head)) = collect_wait_matches(
                &state,
                caller_name,
                since,
                mentions_only,
                wait_for,
                until,
                channel,
                false,
            ) {
                ack_coordinator_wait_hit(coord_tid, caller_name, &path, &mut state, head);
                drop(wait_guard.take());
                return Ok(output);
            }
        }
        let now = Instant::now();
        if now >= deadline {
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(coord_tid, cwd);
            if let Some((output, head)) = collect_wait_matches(
                &state,
                caller_name,
                since,
                mentions_only,
                wait_for,
                until,
                channel,
                true,
            ) {
                ack_coordinator_wait_hit(coord_tid, caller_name, &path, &mut state, head);
                drop(wait_guard.take());
                return Ok(output);
            }
            // Drop waiter guard under swarm_state_lock so no post can observe waiters > 0 after timeout.
            drop(wait_guard.take());
            return Ok(format!(
                "(wait timeout after {}ms with no new posts > #{since})\n---\n{}",
                timeout_ms,
                format_status(&state)
            ));
        }
        let remaining = deadline.saturating_duration_since(now);
        let gen_guard = channel_hub
            .condvar
            .0
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *gen_guard == observed_gen {
            let _ = channel_hub
                .condvar
                .1
                .wait_timeout(gen_guard, remaining)
                .unwrap_or_else(|e| e.into_inner());
        }
    }
}

pub async fn wait_swarm_async(
    from_address: &str,
    since: u64,
    mentions_only: bool,
    timeout_ms: u64,
) -> Result<String, DispatchError> {
    wait_swarm_async_with_options(
        from_address,
        since,
        mentions_only,
        timeout_ms,
        &[],
        None,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn wait_swarm_async_with_options(
    from_address: &str,
    since: u64,
    mentions_only: bool,
    timeout_ms: u64,
    wait_for: &[String],
    until: Option<&str>,
    channel: Option<&str>,
) -> Result<String, DispatchError> {
    wait_swarm_async_with_options_cwd(
        from_address,
        since,
        mentions_only,
        timeout_ms,
        wait_for,
        until,
        channel,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn wait_swarm_async_with_options_cwd(
    from_address: &str,
    since: u64,
    mentions_only: bool,
    timeout_ms: u64,
    wait_for: &[String],
    until: Option<&str>,
    channel: Option<&str>,
    cwd: Option<&str>,
) -> Result<String, DispatchError> {
    let (coord_tid, caller_name) = resolve_caller_scope(from_address)?;
    let channel_hub = wait_channel_for(&coord_tid);
    let mut wait_guard = Some(CoordinatorWaitGuard::enter(&channel_hub, &caller_name));
    let deadline = tokio::time::Instant::now() + Duration::from_millis(timeout_ms);

    loop {
        let notified = channel_hub.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();
        {
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(&coord_tid, cwd);
            if let Some((output, head)) = collect_wait_matches(
                &state,
                &caller_name,
                since,
                mentions_only,
                wait_for,
                until,
                channel,
                false,
            ) {
                ack_coordinator_wait_hit(&coord_tid, &caller_name, &path, &mut state, head);
                drop(wait_guard.take());
                return Ok(output);
            }
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
            let (mut state, path) = load_swarm_state(&coord_tid, cwd);
            if let Some((output, head)) = collect_wait_matches(
                &state,
                &caller_name,
                since,
                mentions_only,
                wait_for,
                until,
                channel,
                true,
            ) {
                ack_coordinator_wait_hit(&coord_tid, &caller_name, &path, &mut state, head);
                drop(wait_guard.take());
                return Ok(output);
            }
            drop(wait_guard.take());
            return Ok(format!(
                "(wait timeout after {}ms with no new posts > #{since})\n---\n{}",
                timeout_ms,
                format_status(&state)
            ));
        }
        let remaining = deadline.saturating_duration_since(now);
        let _ = tokio::time::timeout(remaining, notified).await;
    }
}
