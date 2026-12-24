use super::state::{
    load_swarm_state, next_seq, resolve_base_dir, save_and_broadcast_swarm, swarm_state_lock,
};
use crate::acp::extract_mentions;
use crate::chat::subagents::{resolve_git_repo_root, SwarmBoardPost};
use crate::chat::threads::touch;
use crate::chat::utils::{chat_log, now_ms};
use crate::dispatch::cli::SwarmCommand;
use crate::dispatch::types::DispatchError;
use crate::persist::threads;
use serde_json::Value;
use std::path::PathBuf;

pub(super) fn execute_swarm_merge(
    coord_tid: &str,
    caller_name: &str,
    cwd: Option<&str>,
    name: &str,
    cleanup: bool,
) -> Result<String, DispatchError> {
    let trimmed_name = name.trim();
    if trimmed_name.is_empty()
        || trimmed_name.eq_ignore_ascii_case("coordinator")
        || trimmed_name.eq_ignore_ascii_case("all")
    {
        return Err(DispatchError::BadArgs);
    }

    let (member_name, child_tid, ws_mode) = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (state, _) = load_swarm_state(coord_tid, cwd);
        let member = state
            .members
            .iter()
            .find(|m| m.name.eq_ignore_ascii_case(trimmed_name))
            .ok_or(DispatchError::UnknownAddress)?;
        if member.state.eq_ignore_ascii_case("killed") {
            return Err(DispatchError::DestinationGone);
        }
        if member.state.eq_ignore_ascii_case("working") {
            return Err(DispatchError::NotReady);
        }
        let cid = member
            .child_thread_id
            .clone()
            .ok_or(DispatchError::BadArgs)?;
        let ws_mode = member
            .workspace_mode
            .clone()
            .unwrap_or_else(|| "inherit".to_string());
        (member.name.clone(), cid, ws_mode)
    };

    let (backend_kind, tx_id, wt_opt, _) =
        crate::workspace_backend::thread_workspace_binding(&child_tid);
    let wt_path_str = wt_opt.ok_or(DispatchError::BadArgs)?;

    let base_dir = resolve_base_dir(coord_tid, cwd).ok_or(DispatchError::PathRejected)?;
    let repo_root = resolve_git_repo_root(&base_dir).unwrap_or(base_dir);
    let wt_path = PathBuf::from(&wt_path_str);

    let outcome = crate::workspace_backend::backend_for_kind(backend_kind)
        .land_subagent_into_current(
            &repo_root,
            &wt_path,
            tx_id.as_deref(),
            &member_name,
            &ws_mode,
            cleanup,
        )
        .map_err(|err| {
            chat_log(&format!("[swarm::merge] @{member_name}: {err}"));
            if err.contains("Merge conflict") || err.contains("Failed to apply") {
                DispatchError::DestinationBlocked
            } else {
                DispatchError::PathRejected
            }
        })?;

    if outcome.cleaned_up {
        if let Ok(mut all) = threads().lock() {
            if let Some(child) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(child_tid.as_str()))
            {
                child["worktreePath"] = Value::Null;
                child["workspaceTxId"] = Value::Null;
                touch(child);
            }
        }
    }

    {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (mut state, path) = load_swarm_state(coord_tid, cwd);
        state.engine.get_or_insert_with(|| "kite".to_string());
        let seq = next_seq(&state);
        let note = format!("[merge] @{member_name}: {}", outcome.summary);
        state.posts.push(SwarmBoardPost {
            seq,
            author: caller_name.to_string(),
            channel: "main".to_string(),
            mentions: extract_mentions(&note),
            text: note,
            created_at_unix_ms: now_ms(),
        });
        save_and_broadcast_swarm(coord_tid, &path, &mut state);
    }

    Ok(serde_json::to_string_pretty(&outcome).unwrap_or(outcome.summary))
}

pub(super) fn try_execute_swarm_peer_command(
    command: &SwarmCommand,
    coord_tid: &str,
    from_address: &str,
    cwd: Option<&str>,
) -> Option<Result<String, DispatchError>> {
    match command {
        SwarmCommand::Radar {
            since_seq,
            max_tokens,
            json,
        } => Some(exec_radar(coord_tid, from_address, cwd, *since_seq, *max_tokens, *json)),
        SwarmCommand::Claim {
            kind,
            target,
            mode,
            note,
            tx_id,
        } => Some(exec_claim(
            coord_tid,
            from_address,
            cwd,
            kind,
            target,
            mode,
            note.clone(),
            tx_id.as_deref(),
        )),
        SwarmCommand::InspectPeer {
            tx_id,
            mode,
            file,
            start_line,
            end_line,
            max_bytes,
        } => Some(exec_inspect_peer(
            coord_tid,
            from_address,
            cwd,
            tx_id,
            mode,
            file.as_deref(),
            *start_line,
            *end_line,
            *max_bytes,
        )),
        SwarmCommand::CheckOverlap {
            tx_id,
            paths,
            pre_land,
        } => Some(exec_check_overlap(
            coord_tid,
            from_address,
            cwd,
            tx_id.as_deref(),
            paths,
            *pre_land,
        )),
        _ => None,
    }
}

fn caller_tx_id(from_address: &str) -> Option<String> {
    let caller_tid = from_address
        .trim()
        .strip_prefix("thread:")
        .unwrap_or(from_address.trim());
    let (_, tx_id, _, _) = crate::workspace_backend::thread_workspace_binding(caller_tid);
    tx_id
}

fn resolve_repo(coord_tid: &str, cwd: Option<&str>) -> Result<PathBuf, DispatchError> {
    let base_dir = resolve_base_dir(coord_tid, cwd).ok_or(DispatchError::PathRejected)?;
    Ok(resolve_git_repo_root(&base_dir).unwrap_or(base_dir))
}

fn exec_radar(
    coord_tid: &str,
    from_address: &str,
    cwd: Option<&str>,
    since_seq: Option<i64>,
    max_tokens: Option<usize>,
    json: bool,
) -> Result<String, DispatchError> {
    let repo_root = resolve_repo(coord_tid, cwd)?;
    let self_tx_id = caller_tx_id(from_address);
    let backend = crate::workspace_backend::backend_for_kind(
        crate::workspace_backend::WorkspaceBackendKind::KiteSpace,
    );
    let view = backend
        .radar(&repo_root, self_tx_id.as_deref(), since_seq, max_tokens)
        .map_err(|_| DispatchError::PathRejected)?;
    if json {
        serde_json::to_string_pretty(&view).map_err(|_| DispatchError::BadArgs)
    } else {
        Ok(view.compact_text)
    }
}

#[allow(clippy::too_many_arguments)]
fn exec_claim(
    coord_tid: &str,
    from_address: &str,
    cwd: Option<&str>,
    kind: &str,
    target: &str,
    mode: &str,
    note: Option<String>,
    tx_id: Option<&str>,
) -> Result<String, DispatchError> {
    let repo_root = resolve_repo(coord_tid, cwd)?;
    let bound_tx = caller_tx_id(from_address);
    let effective_tx = tx_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(bound_tx.as_deref())
        .ok_or(DispatchError::BadArgs)?;
    let backend = crate::workspace_backend::backend_for_kind(
        crate::workspace_backend::WorkspaceBackendKind::KiteSpace,
    );
    let out = backend
        .claim(&repo_root, effective_tx, kind, target, mode, note)
        .map_err(|_| DispatchError::BadArgs)?;
    serde_json::to_string_pretty(&out).map_err(|_| DispatchError::BadArgs)
}

#[allow(clippy::too_many_arguments)]
fn exec_inspect_peer(
    coord_tid: &str,
    from_address: &str,
    cwd: Option<&str>,
    tx_id: &str,
    mode: &str,
    file: Option<&str>,
    start_line: Option<usize>,
    end_line: Option<usize>,
    max_bytes: Option<usize>,
) -> Result<String, DispatchError> {
    let repo_root = resolve_repo(coord_tid, cwd)?;
    let caller_tid = from_address
        .trim()
        .strip_prefix("thread:")
        .unwrap_or(from_address.trim())
        .trim();
    let session_id = if !caller_tid.is_empty() {
        Some(caller_tid.to_string())
    } else if !coord_tid.trim().is_empty() {
        Some(coord_tid.trim().to_string())
    } else {
        None
    };
    let parent_session_id = {
        let trimmed = coord_tid.trim();
        if !trimmed.is_empty() && session_id.as_deref() != Some(trimmed) {
            Some(trimmed.to_string())
        } else {
            None
        }
    };
    let swarm_id = {
        let _guard = swarm_state_lock().lock().unwrap_or_else(|e| e.into_inner());
        let (state, _) = load_swarm_state(coord_tid, cwd);
        let sid = state.swarm_id.trim();
        (!sid.is_empty()).then(|| sid.to_string())
    };
    let viewer_scope = crate::workspace_backend::PeerInspectViewerScope {
        session_id,
        parent_session_id,
        swarm_id,
    };
    let backend = crate::workspace_backend::backend_for_kind(
        crate::workspace_backend::WorkspaceBackendKind::KiteSpace,
    );
    let view = backend
        .inspect_peer(
            &repo_root,
            tx_id,
            mode,
            file,
            start_line,
            end_line,
            max_bytes,
            true,
            Some(&viewer_scope),
        )
        .map_err(|_| DispatchError::PathRejected)?;
    serde_json::to_string_pretty(&view).map_err(|_| DispatchError::BadArgs)
}

fn exec_check_overlap(
    coord_tid: &str,
    from_address: &str,
    cwd: Option<&str>,
    tx_id: Option<&str>,
    paths: &[String],
    pre_land: bool,
) -> Result<String, DispatchError> {
    let repo_root = resolve_repo(coord_tid, cwd)?;
    let bound_tx = caller_tx_id(from_address);
    let effective_tx = tx_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(bound_tx.as_deref())
        .ok_or(DispatchError::BadArgs)?;
    let backend = crate::workspace_backend::backend_for_kind(
        crate::workspace_backend::WorkspaceBackendKind::KiteSpace,
    );
    let rep = backend
        .check_overlap(&repo_root, effective_tx, paths, pre_land)
        .map_err(|_| DispatchError::PathRejected)?;
    serde_json::to_string_pretty(&rep).map_err(|_| DispatchError::BadArgs)
}
