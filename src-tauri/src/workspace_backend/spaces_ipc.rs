//! Actionable per-Space Tauri IPC handlers (`list`, `begin`, `land`, `abort`, `warm`, `inspect_diff`).
//!
//! Separated from `ipc.rs` to keep every module compact (`<= 1,000` lines) while sharing
//! repository resolution and read-only capability probing.

use super::ipc::{
    empty_pool_status, env_override_kind, get_workspace_backend_status_core,
    probe_repo_readonly_or_live, resolve_target_path, state_dir_for,
};
use super::space_audit::{record_space_op, SpaceAuditDetails};
use super::{active_backend_kind, get_configured_workspace_backend, semantic_bridge};
use std::time::Instant;
use crate::persist::{persist, threads};
use kite_space_core::error::ErrorCode;
use kite_space_core::exec::{resolve_canonical_repo_root, resolve_git_common_dir};
use kite_space_core::transaction::collect_slot_touched_files;
use kite_space_core::types::{
    BeginRequest, DepsPolicy, InspectMode, LandMode, LandRequest, OverlapSeverity, SlotState,
    TxState,
};
use kite_space_core::validate::validate_id;
use kite_space_core::KiteSpaceEngine;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

fn normalize_comparable_path(raw: &str) -> String {
    raw.trim()
        .trim_start_matches(r"\\?\")
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase()
}

fn find_linked_thread_for_space(
    tx_id: &str,
    workspace_path: Option<&str>,
) -> Option<(String, String, String)> {
    let norm_wt = workspace_path.map(normalize_comparable_path);
    let all = threads().lock().ok()?;
    for t in all.iter() {
        let tid = t.get("id").and_then(Value::as_str).unwrap_or("");
        if tid.is_empty() {
            continue;
        }
        let matches_tx = t
            .get("workspaceTxId")
            .and_then(Value::as_str)
            .is_some_and(|v| v == tx_id);
        let matches_path = !matches_tx
            && norm_wt.as_deref().is_some_and(|target| {
                t.get("worktreePath")
                    .and_then(Value::as_str)
                    .is_some_and(|wt| normalize_comparable_path(wt) == target)
            });
        if matches_tx || matches_path {
            let title = t
                .get("subagentTitle")
                .or_else(|| t.get("title"))
                .and_then(Value::as_str)
                .unwrap_or("Space Chat")
                .to_string();
            let status = t
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("idle")
                .to_string();
            return Some((tid.to_string(), title, status));
        }
    }
    None
}

fn clear_thread_space_binding(tx_id: &str, workspace_path: Option<&str>) {
    let norm_wt = workspace_path.map(normalize_comparable_path);
    let mut changed = false;
    if let Ok(mut all) = threads().lock() {
        for t in all.iter_mut() {
            let matches_tx = t
                .get("workspaceTxId")
                .and_then(Value::as_str)
                .is_some_and(|v| v == tx_id);
            let matches_path = !matches_tx
                && norm_wt.as_deref().is_some_and(|target| {
                    t.get("worktreePath")
                        .and_then(Value::as_str)
                        .is_some_and(|wt| normalize_comparable_path(wt) == target)
                });
            if matches_tx || matches_path {
                t["worktreePath"] = Value::Null;
                t["workspaceTxId"] = Value::Null;
                crate::chat::threads::touch(t);
                changed = true;
            }
        }
    }
    if changed && !cfg!(test) {
        persist();
    }
}

fn resolve_canonical_repo_for_action(request: Option<&Value>) -> Result<PathBuf, String> {
    let target = resolve_target_path(request, true)
        .ok_or_else(|| "no Git workspace path available for KiteSpace action".to_string())?;
    resolve_canonical_repo_root(&target).map_err(|e| e.to_string())
}

/// Lists enriched active & preserved-dirty Spaces along with backend status, pool metrics, and overlaps.
pub fn list_workspace_spaces_core(request: Option<Value>) -> Value {
    let configured = get_configured_workspace_backend();
    let active = active_backend_kind();
    let env_override = env_override_kind().map(|k| k.as_str());
    let target = resolve_target_path(request.as_ref(), true);

    let Some(path) = target else {
        return json!({
            "ok": true,
            "configuredBackend": configured.as_str(),
            "activeBackend": active.as_str(),
            "envOverride": env_override,
            "workspacePath": Value::Null,
            "initialized": false,
            "probe": Value::Null,
            "poolStatus": empty_pool_status(),
            "spaces": [],
            "overlaps": [],
            "probeError": Value::Null,
        });
    };

    let (canonical_root, initialized, probe_val, pool_status) =
        match probe_repo_readonly_or_live(&path) {
            Ok(tuple) => tuple,
            Err(err) => {
                return json!({
                    "ok": false,
                    "configuredBackend": configured.as_str(),
                    "activeBackend": active.as_str(),
                    "envOverride": env_override,
                    "workspacePath": path.to_string_lossy().to_string(),
                    "initialized": false,
                    "probe": Value::Null,
                    "poolStatus": empty_pool_status(),
                    "spaces": [],
                    "overlaps": [],
                    "probeError": err,
                });
            }
        };

    if !initialized {
        return json!({
            "ok": true,
            "configuredBackend": configured.as_str(),
            "activeBackend": active.as_str(),
            "envOverride": env_override,
            "workspacePath": canonical_root.to_string_lossy().to_string(),
            "initialized": false,
            "probe": probe_val,
            "poolStatus": pool_status,
            "spaces": [],
            "overlaps": [],
            "probeError": Value::Null,
        });
    }

    let engine = match KiteSpaceEngine::open(&canonical_root) {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "configuredBackend": configured.as_str(),
                "activeBackend": active.as_str(),
                "envOverride": env_override,
                "workspacePath": canonical_root.to_string_lossy().to_string(),
                "initialized": true,
                "probe": probe_val,
                "poolStatus": pool_status,
                "spaces": [],
                "overlaps": [],
                "probeError": err.to_string(),
            });
        }
    };

    let slot_states: HashMap<String, SlotState> = pool_status
        .slots
        .iter()
        .map(|s| (s.slot_id.clone(), s.state))
        .collect();

    let txs = engine
        .list_actionable_transactions()
        .unwrap_or_default();
    let check_peers = txs.len() >= 2;
    let mut spaces = Vec::with_capacity(txs.len());
    let mut overlaps = Vec::new();

    for tx in &txs {
        let slot_state = tx
            .slot_id
            .as_deref()
            .and_then(|sid| slot_states.get(sid).copied());
        let live_touched = tx
            .workspace_path
            .as_deref()
            .map(Path::new)
            .filter(|p| p.is_dir())
            .and_then(|p| collect_slot_touched_files(p, &tx.base_sha).ok())
            .unwrap_or_else(|| tx.touched_files.clone());
        let dirty_count = live_touched.len();
        let top_paths: Vec<String> = live_touched.iter().take(6).cloned().collect();

        let auto_deltas = semantic_bridge::compute_public_deltas(&engine, &tx.tx_id);
        let public_deltas = semantic_bridge::merge_deltas_dedup(&tx.public_deltas, &auto_deltas);

        let claims: Vec<String> = engine
            .store()
            .list_claims_for_tx(&tx.tx_id)
            .unwrap_or_default()
            .into_iter()
            .map(|c| format!("{}:{}", c.mode.as_str(), c.target))
            .collect();

        let linked = find_linked_thread_for_space(&tx.tx_id, tx.workspace_path.as_deref());
        let (linked_thread_id, linked_thread_title, linked_status) = match linked {
            Some((id, title, st)) => (Some(id), Some(title), Some(st)),
            None => (None, None, None),
        };

        let mut overlap_severity = OverlapSeverity::None;
        let mut symbol_conflicts: Vec<String> = Vec::new();
        let mut path_overlaps_val = Value::Array(Vec::new());
        let mut contract_overlaps_val = Value::Array(Vec::new());

        if check_peers {
            if let Ok(mut rep) = engine.check_overlap(&tx.tx_id, &live_touched, false) {
                let semantic = semantic_bridge::detect_semantic_symbol_conflicts(
                    &engine,
                    &tx.tx_id,
                    &live_touched,
                );
                rep.symbol_conflicts =
                    semantic_bridge::merge_deltas_dedup(&rep.symbol_conflicts, &semantic);
                if !rep.symbol_conflicts.is_empty() {
                    rep.severity = OverlapSeverity::ConflictLikely;
                }
                overlap_severity = rep.severity;
                symbol_conflicts = rep.symbol_conflicts.clone();
                path_overlaps_val = serde_json::to_value(&rep.path_overlaps).unwrap_or_else(|_| json!([]));
                contract_overlaps_val =
                    serde_json::to_value(&rep.contract_overlaps).unwrap_or_else(|_| json!([]));
                if rep.severity != OverlapSeverity::None {
                    overlaps.push(json!({
                        "txId": rep.tx_id,
                        "agentId": tx.agent_id,
                        "severity": rep.severity,
                        "pathOverlaps": rep.path_overlaps,
                        "contractOverlaps": rep.contract_overlaps,
                        "baseDrift": rep.base_drift,
                        "symbolConflicts": rep.symbol_conflicts,
                    }));
                }
            }
        }

        let is_running = linked_status.as_deref() == Some("running");
        let needs_action = dirty_count > 0
            && (slot_state == Some(SlotState::Dirty)
                || tx.state == TxState::Stale
                || (!is_running && linked_thread_id.is_none()));

        spaces.push(json!({
            "txId": tx.tx_id,
            "slotId": tx.slot_id,
            "slotState": slot_state.map(|s| s.as_str()),
            "agentId": tx.agent_id,
            "role": tx.role,
            "intent": tx.intent,
            "state": tx.state.as_str(),
            "strategy": tx.strategy.as_str(),
            "baseSha": tx.base_sha,
            "targetRef": tx.target_ref,
            "workspacePath": tx.workspace_path,
            "linkedThreadId": linked_thread_id,
            "linkedThreadTitle": linked_thread_title,
            "linkedThreadStatus": linked_status,
            "dirtyCount": dirty_count,
            "topPaths": top_paths,
            "publicDeltas": public_deltas,
            "claims": claims,
            "overlapSeverity": overlap_severity,
            "pathOverlaps": path_overlaps_val,
            "contractOverlaps": contract_overlaps_val,
            "symbolConflicts": symbol_conflicts,
            "needsAction": needs_action,
            "createdAt": tx.created_at,
            "updatedAt": tx.updated_at,
            "heartbeatAt": tx.heartbeat_at,
        }));
    }

    json!({
        "ok": true,
        "configuredBackend": configured.as_str(),
        "activeBackend": active.as_str(),
        "envOverride": env_override,
        "workspacePath": canonical_root.to_string_lossy().to_string(),
        "initialized": true,
        "probe": probe_val,
        "poolStatus": pool_status,
        "spaces": spaces,
        "overlaps": overlaps,
        "probeError": Value::Null,
    })
}

/// Leases a warm (or fresh) KiteSpace slot and optionally creates a bound solo Chat thread.
pub fn begin_workspace_space_core(request: Option<Value>) -> Result<Value, String> {
    let req = request.unwrap_or_else(|| json!({}));
    let canonical_root = resolve_canonical_repo_for_action(Some(&req))?;
    let intent = req
        .get("intent")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Isolated Space")
        .to_string();
    let role = req
        .get("role")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some("solo".to_string()));
    let short_id = &uuid::Uuid::new_v4().simple().to_string()[..6];
    let agent_id = req
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("solo-{short_id}"));
    let launch_mode = req
        .get("mode")
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "chat".to_string());

    let started = Instant::now();
    let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
    let res = match engine.begin(BeginRequest {
        agent_id,
        intent: intent.clone(),
        role,
        base_ref: None,
        target_ref: None,
        scope: Vec::new(),
        strategy: None,
        deps: DepsPolicy::Auto,
    }) {
        Ok(ok) => {
            record_space_op("kite_space", "begin", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(ok.tx.tx_id.clone()),
                reused_warm_slot: Some(ok.reused_warm_slot),
                strategy: Some(ok.tx.strategy.as_str().to_string()),
                outcome: "ok".to_string(),
                ..Default::default()
            });
            ok
        }
        Err(e) => {
            let msg = e.to_string();
            record_space_op("kite_space", "begin", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                outcome: "error".to_string(),
                error_code: Some(msg.clone()),
                ..Default::default()
            });
            return Err(msg);
        }
    };

    let mut created_thread: Option<Value> = None;
    if launch_mode == "chat" {
        let mut chat_req = json!({
            "title": intent,
            "worktreePath": res.workspace_path,
            "workspaceTxId": res.tx.tx_id,
            "workspaceBackend": "kite_space",
            "workspaceMode": "share",
            "workspaceEnv": res.env,
        });
        for key in ["workspaceId", "provider", "model", "mode", "effort"] {
            if key == "mode" {
                if let Some(chat_mode) = req.get("chatMode").and_then(Value::as_str) {
                    chat_req["mode"] = json!(chat_mode);
                }
            } else if let Some(val) = req.get(key).filter(|v| !v.is_null()) {
                chat_req[key] = val.clone();
            }
        }
        let thread = crate::chat_commands::create_general_chat_sync(Some(chat_req));
        created_thread = Some(thread);
    }

    let pool_status = engine.pool_status().unwrap_or_else(|_| empty_pool_status());
    let thread_id = created_thread
        .as_ref()
        .and_then(|t| t.get("id").and_then(Value::as_str))
        .map(str::to_string);

    Ok(json!({
        "ok": true,
        "space": {
            "txId": res.tx.tx_id,
            "slotId": res.tx.slot_id,
            "agentId": res.tx.agent_id,
            "intent": res.tx.intent,
            "workspacePath": res.workspace_path,
            "reusedWarmSlot": res.reused_warm_slot,
            "hydratedDeps": res.hydrated_deps,
            "env": res.env,
        },
        "threadId": thread_id,
        "thread": created_thread,
        "poolStatus": pool_status,
    }))
}

/// Lands a Space transaction (`apply-working-tree` default or `ref-commit`), recycling clean slots
/// to `warm-pool` and preserving the slot intact on conflict.
pub fn land_workspace_space_core(request: Option<Value>) -> Result<Value, String> {
    let req = request.unwrap_or_else(|| json!({}));
    let raw_tx = req
        .get("txId")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing required 'txId'".to_string())?;
    let tx_id = validate_id("tx_id", raw_tx).map_err(|e| e.to_string())?;
    let canonical_root = resolve_canonical_repo_for_action(Some(&req))?;

    let mode_raw = req
        .get("mode")
        .and_then(Value::as_str)
        .unwrap_or("apply-working-tree");
    let mode = LandMode::parse(mode_raw).ok_or_else(|| {
        format!("invalid land mode '{mode_raw}' (expected 'apply-working-tree' or 'ref-commit')")
    })?;
    let target_ref = req
        .get("targetRef")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let message = req
        .get("message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let keep_slot = req
        .get("keepSlot")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let started = Instant::now();
    let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
    let prev_path = engine
        .get_transaction(&tx_id)
        .ok()
        .and_then(|t| t.workspace_path);

    match engine.land(LandRequest {
        tx_id: tx_id.clone(),
        target_ref,
        mode,
        message,
        require_evidence: false,
        dry_run: false,
        keep_slot,
    }) {
        Ok(outcome) => {
            record_space_op("kite_space", "land", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(tx_id.clone()),
                strategy: Some(mode_raw.to_string()),
                outcome: "ok".to_string(),
                files_changed: outcome.files_changed.len() as u64,
                slot_recycled: Some(outcome.slot_recycled),
                ..Default::default()
            });
            crate::git_passive_pool::mark_worktree_mutated(&canonical_root);
            if outcome.slot_recycled || outcome.slot_removed {
                clear_thread_space_binding(&tx_id, prev_path.as_deref());
            }
            let status = get_workspace_backend_status_core(Some(json!({
                "workspacePath": canonical_root.to_string_lossy().to_string()
            })));
            Ok(json!({
                "ok": true,
                "conflict": false,
                "landed": outcome,
                "status": status,
            }))
        }
        Err(err) if err.code == ErrorCode::Conflict => {
            record_space_op("kite_space", "land", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(tx_id),
                strategy: Some(mode_raw.to_string()),
                outcome: "conflict".to_string(),
                slot_recycled: Some(false),
                error_code: Some(err.message.clone()),
                ..Default::default()
            });
            Ok(json!({
                "ok": false,
                "conflict": true,
                "error": err.message,
                "details": err.details,
            }))
        }
        Err(err) => {
            record_space_op("kite_space", "land", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(tx_id),
                strategy: Some(mode_raw.to_string()),
                outcome: "error".to_string(),
                error_code: Some(err.to_string()),
                ..Default::default()
            });
            Err(err.to_string())
        }
    }
}

/// Aborts and recycles a Space slot cleanly, guarding dirty uncommitted edits unless `discardDirty: true`.
pub fn abort_workspace_space_core(request: Option<Value>) -> Result<Value, String> {
    let req = request.unwrap_or_else(|| json!({}));
    let raw_tx = req
        .get("txId")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing required 'txId'".to_string())?;
    let tx_id = validate_id("tx_id", raw_tx).map_err(|e| e.to_string())?;
    let discard_dirty = req
        .get("discardDirty")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let canonical_root = resolve_canonical_repo_for_action(Some(&req))?;

    let started = Instant::now();
    let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
    let prev_tx = engine.get_transaction(&tx_id).map_err(|e| e.to_string())?;
    let prev_path = prev_tx.workspace_path.clone();

    if matches!(prev_tx.state, TxState::Landed | TxState::Aborted) {
        let mut recycled = false;
        let mut removed = false;
        if let Some(ref slot_id) = prev_tx.slot_id {
            let (r, rm) = kite_space_core::physical::release_slot(
                engine.repo_root(),
                engine.store(),
                slot_id,
                false,
                true,
            )
            .map_err(|e| e.to_string())?;
            recycled = r;
            removed = rm;
            let _ = engine.store().set_tx_state(
                &tx_id,
                prev_tx.state,
                prev_tx.landed_sha.as_deref(),
                true,
            );
        }
        record_space_op("kite_space", "abort", "solo", Some(&canonical_root), started, SpaceAuditDetails {
            tx_id: Some(tx_id.clone()),
            outcome: "ok".to_string(),
            slot_recycled: Some(recycled),
            ..Default::default()
        });
        clear_thread_space_binding(&tx_id, prev_path.as_deref());
        let pool_status = engine.pool_status().unwrap_or_else(|_| empty_pool_status());
        return Ok(json!({
            "ok": true,
            "dirtyBlocked": false,
            "aborted": {
                "txId": tx_id,
                "state": prev_tx.state.as_str(),
                "slotRecycled": recycled,
                "slotRemoved": removed,
            },
            "poolStatus": pool_status,
        }));
    }

    match engine.abort(&tx_id, discard_dirty) {
        Ok(outcome) => {
            record_space_op("kite_space", "abort", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(tx_id.clone()),
                outcome: "ok".to_string(),
                slot_recycled: Some(outcome.slot_recycled),
                ..Default::default()
            });
            clear_thread_space_binding(&tx_id, prev_path.as_deref());
            let pool_status = engine.pool_status().unwrap_or_else(|_| empty_pool_status());
            Ok(json!({
                "ok": true,
                "dirtyBlocked": false,
                "aborted": outcome,
                "poolStatus": pool_status,
            }))
        }
        Err(err) if err.code == ErrorCode::DirtyTarget => {
            record_space_op("kite_space", "abort", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(tx_id),
                outcome: "dirty_preserved".to_string(),
                slot_recycled: Some(false),
                ..Default::default()
            });
            Ok(json!({
                "ok": false,
                "dirtyBlocked": true,
                "error": err.message,
            }))
        }
        Err(err) => {
            record_space_op("kite_space", "abort", "solo", Some(&canonical_root), started, SpaceAuditDetails {
                tx_id: Some(tx_id),
                outcome: "error".to_string(),
                error_code: Some(err.to_string()),
                ..Default::default()
            });
            Err(err.to_string())
        }
    }
}

/// Pre-warms `count` (clamped 1..=4) ready slots in the repository's KiteSpace warm pool.
pub fn warm_workspace_slots_core(request: Option<Value>) -> Result<Value, String> {
    let req = request.unwrap_or_else(|| json!({}));
    let canonical_root = resolve_canonical_repo_for_action(Some(&req))?;
    let count = req
        .get("count")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(super::DEFAULT_WARM_POOL_TARGET)
        .clamp(1, 4);

    let started = Instant::now();
    let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
    let slots = engine.pool_warm(count).map_err(|e| e.to_string())?;
    record_space_op("kite_space", "pool_warm", "solo", Some(&canonical_root), started, SpaceAuditDetails {
        outcome: "ok".to_string(),
        files_changed: slots.len() as u64,
        ..Default::default()
    });
    let pool_status = engine.pool_status().unwrap_or_else(|_| empty_pool_status());
    let status = get_workspace_backend_status_core(Some(json!({
        "workspacePath": canonical_root.to_string_lossy().to_string()
    })));
    Ok(json!({
        "ok": true,
        "warmedCount": slots.len(),
        "slots": slots,
        "poolStatus": pool_status,
        "status": status,
    }))
}

/// Returns bounded diff or summary output for a Space transaction via `KiteSpaceEngine::inspect`.
pub fn inspect_workspace_space_diff_core(request: Option<Value>) -> Result<Value, String> {
    let req = request.unwrap_or_else(|| json!({}));
    let raw_tx = req
        .get("txId")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing required 'txId'".to_string())?;
    let tx_id = validate_id("tx_id", raw_tx).map_err(|e| e.to_string())?;
    let canonical_root = resolve_canonical_repo_for_action(Some(&req))?;
    let mode_raw = req.get("mode").and_then(Value::as_str).unwrap_or("diff");
    let mode = match mode_raw.trim().to_ascii_lowercase().as_str() {
        "summary" => InspectMode::Summary,
        _ => InspectMode::Diff,
    };
    let max_bytes = req
        .get("maxBytes")
        .and_then(Value::as_u64)
        .map(|n| (n as usize).clamp(1024, 65_536))
        .unwrap_or(24_576);

    let git_common_dir = resolve_git_common_dir(&canonical_root).map_err(|e| e.to_string())?;
    let state_dir = state_dir_for(&git_common_dir);
    if !state_dir.join("state.db").exists() {
        return Err("KiteSpace is not initialized in this repository.".to_string());
    }
    let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
    let inspect = engine
        .inspect(&tx_id, mode, Some(max_bytes))
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "ok": true,
        "inspect": inspect,
    }))
}

#[tauri::command]
pub async fn list_workspace_spaces(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || list_workspace_spaces_core(request))
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
pub async fn begin_workspace_space(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || begin_workspace_space_core(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn land_workspace_space(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || land_workspace_space_core(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn abort_workspace_space(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || abort_workspace_space_core(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn warm_workspace_slots(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || warm_workspace_slots_core(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn inspect_workspace_space_diff(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_workspace_space_diff_core(request))
        .await
        .map_err(|e| e.to_string())?
}
