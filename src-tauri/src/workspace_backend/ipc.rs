//! Tauri IPC surface for Workspace Backend configuration, read-only capability probing,
//! warm-slot pool pruning, and live Swarm Peer Radar inspection.

use super::{
    active_backend_kind, get_configured_workspace_backend, set_configured_workspace_backend,
    WorkspaceBackendKind, ENV_WORKSPACE_BACKEND,
};
use crate::persist::{threads, workspace_path, workspaces};
use kite_space_core::exec::{
    normalize_native_path, resolve_canonical_repo_root, resolve_git_common_dir,
};
use kite_space_core::fs_probe::build_probe_info;
use kite_space_core::types::{OverlapSeverity, PoolPruneResult, PoolStatus, DEFAULT_STALE_SECS};
use kite_space_core::KiteSpaceEngine;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(super) fn env_override_kind() -> Option<WorkspaceBackendKind> {
    std::env::var(ENV_WORKSPACE_BACKEND)
        .ok()
        .and_then(|raw| WorkspaceBackendKind::parse_opt(&raw))
}

pub(super) fn state_dir_for(git_common_dir: &Path) -> PathBuf {
    match std::env::var_os("KITE_SPACE_ROOT") {
        Some(custom) if !custom.is_empty() => normalize_native_path(Path::new(&custom)),
        _ => normalize_native_path(&git_common_dir.join("kite-space")),
    }
}

fn resolve_repo_from_thread(thread_id: &str) -> Option<PathBuf> {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() || cfg!(test) {
        return None;
    }
    let candidate = threads().lock().ok().and_then(|all| {
        let t = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(trimmed))?;
        if let Some(wt) = t
            .get("worktreePath")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let p = PathBuf::from(wt);
            if p.exists() {
                return Some(p);
            }
        }
        let ws_id = t
            .get("workspaceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())?;
        workspace_path(ws_id).map(PathBuf::from)
    })?;
    resolve_canonical_repo_root(&candidate).ok().or(Some(candidate))
}

fn resolve_fallback_workspace_path() -> Option<PathBuf> {
    if cfg!(test) {
        return None;
    }
    let mut ordered: Vec<(String, i64)> = workspaces()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .map(|w| (w.id.clone(), w.last_opened_at_unix_ms))
                .collect()
        })
        .unwrap_or_default();
    ordered.sort_by(|a, b| b.1.cmp(&a.1));
    for (id, _) in ordered {
        if let Some(path) = workspace_path(&id) {
            let pb = PathBuf::from(path);
            if pb.exists() {
                return Some(pb);
            }
        }
    }
    None
}

pub(super) fn resolve_active_initialized_kitespace_repo() -> Option<PathBuf> {
    let target = resolve_fallback_workspace_path()?;
    let git_common_dir = resolve_git_common_dir(&target).ok()?;
    let canonical_root = resolve_canonical_repo_root(&target).ok()?;
    let state_dir = state_dir_for(&git_common_dir);
    if state_dir.join("state.db").exists() {
        Some(canonical_root)
    } else {
        None
    }
}

pub(super) fn resolve_target_path(request: Option<&Value>, allow_fallback: bool) -> Option<PathBuf> {
    if let Some(req) = request {
        for key in ["workspacePath", "repoPath", "path"] {
            if let Some(raw) = req
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let pb = PathBuf::from(raw);
                if pb.exists() {
                    return Some(pb);
                }
            }
        }
        if let Some(tid) = req
            .get("threadId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if let Some(p) = resolve_repo_from_thread(tid) {
                return Some(p);
            }
        }
    }
    if allow_fallback {
        resolve_fallback_workspace_path()
    } else {
        None
    }
}

pub(super) fn empty_pool_status() -> PoolStatus {
    PoolStatus {
        warm: 0,
        leased: 0,
        dirty: 0,
        broken: 0,
        slots: Vec::new(),
    }
}

pub(super) fn probe_repo_readonly_or_live(
    target: &Path,
) -> Result<(PathBuf, bool, Value, PoolStatus), String> {
    let git_common_dir = resolve_git_common_dir(target).map_err(|e| e.to_string())?;
    let canonical_root = resolve_canonical_repo_root(target).map_err(|e| e.to_string())?;
    let state_dir = state_dir_for(&git_common_dir);
    let initialized = state_dir.join("state.db").exists();

    if initialized {
        let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
        let probe = engine.probe().map_err(|e| e.to_string())?;
        let pool = engine.pool_status().unwrap_or_else(|_| empty_pool_status());
        let probe_val = serde_json::to_value(probe).map_err(|e| e.to_string())?;
        Ok((canonical_root, true, probe_val, pool))
    } else {
        let info = build_probe_info(&canonical_root, &git_common_dir, &state_dir, 0, 0);
        let probe_val = serde_json::to_value(info).map_err(|e| e.to_string())?;
        Ok((canonical_root, false, probe_val, empty_pool_status()))
    }
}

/// Returns current configured/active workspace backend + read-only filesystem/strategy probe.
pub fn get_workspace_backend_status_core(request: Option<Value>) -> Value {
    let configured = get_configured_workspace_backend();
    let active = active_backend_kind();
    let env_override = env_override_kind().map(|k| k.as_str());
    let target = resolve_target_path(request.as_ref(), true);

    let (workspace_path, initialized, probe, pool_status, probe_error) = match target {
        Some(path) => match probe_repo_readonly_or_live(&path) {
            Ok((canon, init, probe_val, pool)) => (
                Some(canon.to_string_lossy().to_string()),
                init,
                Some(probe_val),
                Some(pool),
                None,
            ),
            Err(err) => (
                Some(path.to_string_lossy().to_string()),
                false,
                None,
                None,
                Some(err),
            ),
        },
        None => (None, false, None, None, None),
    };

    json!({
        "ok": true,
        "configuredBackend": configured.as_str(),
        "activeBackend": active.as_str(),
        "envOverride": env_override,
        "workspacePath": workspace_path,
        "initialized": initialized,
        "probe": probe,
        "poolStatus": pool_status,
        "probeError": probe_error,
    })
}

/// Persists workspace backend selection (`native_git` | `kite_space`) and returns fresh status.
pub fn set_workspace_backend_core(request: Option<Value>) -> Result<Value, String> {
    let req = request.unwrap_or_else(|| json!({}));
    let raw = req
        .get("backend")
        .and_then(Value::as_str)
        .ok_or_else(|| "missing required 'backend' field ('native_git' | 'kite_space')".to_string())?;
    let kind = WorkspaceBackendKind::parse_opt(raw)
        .ok_or_else(|| format!("invalid workspace backend '{raw}' (expected 'native_git' or 'kite_space')"))?;
    set_configured_workspace_backend(kind)?;
    Ok(get_workspace_backend_status_core(Some(req)))
}

/// Returns live Level 0 Peer Radar, active transactions, soft claims, and Level 2 overlap alerts.
pub fn get_workspace_peer_radar_core(request: Option<Value>) -> Value {
    let configured = get_configured_workspace_backend();
    let active = active_backend_kind();
    let target = resolve_target_path(request.as_ref(), false);
    let exclude_tx = request
        .as_ref()
        .and_then(|r| r.get("excludeTx"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let since_seq = request
        .as_ref()
        .and_then(|r| r.get("sinceSeq"))
        .and_then(Value::as_i64);
    let max_tokens = request
        .as_ref()
        .and_then(|r| r.get("maxTokens"))
        .and_then(Value::as_u64)
        .map(|n| n as usize);

    let Some(path) = target else {
        return json!({
            "ok": true,
            "configuredBackend": configured.as_str(),
            "activeBackend": active.as_str(),
            "repoRoot": Value::Null,
            "initialized": false,
            "probe": Value::Null,
            "latestSeq": 0,
            "estimatedTokens": 0,
            "truncated": false,
            "compactText": "",
            "peers": [],
            "overlaps": [],
            "error": Value::Null,
        });
    };

    let git_common_dir = match resolve_git_common_dir(&path) {
        Ok(dir) => dir,
        Err(err) => {
            return json!({
                "ok": false,
                "configuredBackend": configured.as_str(),
                "activeBackend": active.as_str(),
                "repoRoot": path.to_string_lossy().to_string(),
                "initialized": false,
                "probe": Value::Null,
                "latestSeq": 0,
                "estimatedTokens": 0,
                "truncated": false,
                "compactText": "",
                "peers": [],
                "overlaps": [],
                "error": err.to_string(),
            });
        }
    };
    let canonical_root = resolve_canonical_repo_root(&path).unwrap_or_else(|_| path.clone());
    let state_dir = state_dir_for(&git_common_dir);

    if !state_dir.join("state.db").exists() {
        let info = build_probe_info(&canonical_root, &git_common_dir, &state_dir, 0, 0);
        return json!({
            "ok": true,
            "configuredBackend": configured.as_str(),
            "activeBackend": active.as_str(),
            "repoRoot": canonical_root.to_string_lossy().to_string(),
            "initialized": false,
            "probe": serde_json::to_value(info).ok(),
            "latestSeq": 0,
            "estimatedTokens": 0,
            "truncated": false,
            "compactText": "",
            "peers": [],
            "overlaps": [],
            "error": Value::Null,
        });
    }

    let engine = match KiteSpaceEngine::open(&canonical_root) {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "configuredBackend": configured.as_str(),
                "activeBackend": active.as_str(),
                "repoRoot": canonical_root.to_string_lossy().to_string(),
                "initialized": true,
                "probe": Value::Null,
                "latestSeq": 0,
                "estimatedTokens": 0,
                "truncated": false,
                "compactText": "",
                "peers": [],
                "overlaps": [],
                "error": err.to_string(),
            });
        }
    };

    let probe = engine.probe().ok().and_then(|p| serde_json::to_value(p).ok());
    let mut snap = match engine.radar(exclude_tx, since_seq, max_tokens) {
        Ok(s) => s,
        Err(err) => {
            return json!({
                "ok": false,
                "configuredBackend": configured.as_str(),
                "activeBackend": active.as_str(),
                "repoRoot": canonical_root.to_string_lossy().to_string(),
                "initialized": true,
                "probe": probe,
                "latestSeq": 0,
                "estimatedTokens": 0,
                "truncated": false,
                "compactText": "",
                "peers": [],
                "overlaps": [],
                "error": err.to_string(),
            });
        }
    };

    let mut overlaps = Vec::new();
    for peer in &mut snap.peers {
        let auto_deltas = super::semantic_bridge::compute_public_deltas(&engine, &peer.tx_id);
        peer.public_deltas =
            super::semantic_bridge::merge_deltas_dedup(&peer.public_deltas, &auto_deltas);

        if let Ok(mut rep) = engine.check_overlap(&peer.tx_id, &[], false) {
            let semantic_conflicts =
                super::semantic_bridge::detect_semantic_symbol_conflicts(&engine, &peer.tx_id, &[]);
            rep.symbol_conflicts = super::semantic_bridge::merge_deltas_dedup(
                &rep.symbol_conflicts,
                &semantic_conflicts,
            );
            if !rep.symbol_conflicts.is_empty() {
                rep.severity = OverlapSeverity::ConflictLikely;
            }
            if rep.severity != OverlapSeverity::None {
                peer.overlap_warning = true;
                overlaps.push(json!({
                    "txId": rep.tx_id,
                    "agentId": peer.agent_id,
                    "severity": rep.severity,
                    "pathOverlaps": rep.path_overlaps,
                    "contractOverlaps": rep.contract_overlaps,
                    "baseDrift": rep.base_drift,
                    "symbolConflicts": rep.symbol_conflicts,
                }));
            }
        }
    }

    json!({
        "ok": true,
        "configuredBackend": configured.as_str(),
        "activeBackend": active.as_str(),
        "repoRoot": canonical_root.to_string_lossy().to_string(),
        "initialized": true,
        "probe": probe,
        "latestSeq": snap.latest_seq,
        "estimatedTokens": snap.estimated_tokens,
        "truncated": snap.truncated,
        "compactText": snap.compact_text,
        "peers": snap.peers,
        "overlaps": overlaps,
        "error": Value::Null,
    })
}

/// Prunes stale KiteSpace transactions and idle/broken warm slots without touching live slots.
pub fn prune_workspace_slots_core(request: Option<Value>) -> Result<Value, String> {
    let target = resolve_target_path(request.as_ref(), true)
        .ok_or_else(|| "no Git workspace path available to prune slots".to_string())?;
    let stale_secs = request
        .as_ref()
        .and_then(|r| r.get("staleSecs"))
        .and_then(Value::as_i64)
        .unwrap_or(DEFAULT_STALE_SECS)
        .max(0);

    let git_common_dir = resolve_git_common_dir(&target).map_err(|e| e.to_string())?;
    let canonical_root = resolve_canonical_repo_root(&target).map_err(|e| e.to_string())?;
    let state_dir = state_dir_for(&git_common_dir);

    let result = if state_dir.join("state.db").exists() {
        let engine = KiteSpaceEngine::open(&canonical_root).map_err(|e| e.to_string())?;
        engine.pool_prune(stale_secs).map_err(|e| e.to_string())?
    } else {
        PoolPruneResult {
            stale_transactions_marked: 0,
            slots_removed: 0,
            slots_recycled: 0,
        }
    };

    let status = get_workspace_backend_status_core(Some(json!({
        "workspacePath": canonical_root.to_string_lossy().to_string()
    })));
    Ok(json!({
        "ok": true,
        "prune": result,
        "status": status,
    }))
}

#[tauri::command]
pub async fn get_workspace_backend_status(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || get_workspace_backend_status_core(request))
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
pub async fn set_workspace_backend(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || set_workspace_backend_core(request))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_workspace_peer_radar(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || get_workspace_peer_radar_core(request))
        .await
        .unwrap_or_else(|e| json!({ "ok": false, "error": e.to_string() }))
}

#[tauri::command]
pub async fn prune_workspace_slots(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || prune_workspace_slots_core(request))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hidden_exec::hidden_command;
    use kite_space_core::types::{BeginRequest, ClaimKind, ClaimMode, DepsPolicy};
    use uuid::Uuid;

    struct TempDirGuard(PathBuf);

    impl TempDirGuard {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("kite-ws-ipc-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn init_temp_git_repo() -> TempDirGuard {
        let dir = TempDirGuard::new();
        let run = |args: &[&str]| {
            let out = hidden_command("git")
                .current_dir(dir.path())
                .args(args)
                .output()
                .expect("git");
            assert!(out.status.success(), "git {args:?} failed");
        };
        run(&["init", "-b", "main"]);
        run(&["config", "user.name", "Test"]);
        run(&["config", "user.email", "test@example.com"]);
        std::fs::write(dir.path().join("README.md"), "hello\n").unwrap();
        std::fs::write(dir.path().join("shared.ts"), "export const x = 1;\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-m", "init"]);
        dir
    }

    #[test]
    fn status_probe_is_read_only_before_initialization() {
        let repo = init_temp_git_repo();
        let status = get_workspace_backend_status_core(Some(json!({
            "workspacePath": repo.path().to_string_lossy().to_string()
        })));
        assert_eq!(status.get("ok").and_then(Value::as_bool), Some(true));
        assert_eq!(status.get("initialized").and_then(Value::as_bool), Some(false));
        assert!(
            status
                .get("probe")
                .and_then(|p| p.get("recommendedStrategy"))
                .and_then(Value::as_str)
                .is_some(),
            "probe must report recommendedStrategy: {status}"
        );
        assert!(
            !repo.path().join(".git").join("kite-space").join("state.db").exists(),
            "read-only status probe must not create kite-space state.db"
        );
    }

    #[test]
    fn peer_radar_ipc_surfaces_live_peers_claims_and_overlaps() {
        let repo = init_temp_git_repo();
        let engine = KiteSpaceEngine::open(repo.path()).expect("open");
        let a = engine
            .begin(BeginRequest {
                agent_id: "worker-a".to_string(),
                intent: "refactor shared.ts".to_string(),
                role: Some("frontend".to_string()),
                base_ref: None,
                target_ref: None,
                scope: Vec::new(),
                strategy: None,
                deps: DepsPolicy::None,
            })
            .expect("begin a");
        let b = engine
            .begin(BeginRequest {
                agent_id: "worker-b".to_string(),
                intent: "add feature in shared.ts".to_string(),
                role: Some("hunter".to_string()),
                base_ref: None,
                target_ref: None,
                scope: Vec::new(),
                strategy: None,
                deps: DepsPolicy::None,
            })
            .expect("begin b");
        engine
            .claim(
                &a.tx.tx_id,
                ClaimKind::Path,
                "shared.ts",
                ClaimMode::Write,
                Some("updating export".to_string()),
                None,
            )
            .expect("claim a");
        engine
            .claim(
                &b.tx.tx_id,
                ClaimKind::Path,
                "shared.ts",
                ClaimMode::Write,
                Some("extending export".to_string()),
                None,
            )
            .expect("claim b");

        let radar = get_workspace_peer_radar_core(Some(json!({
            "workspacePath": repo.path().to_string_lossy().to_string()
        })));
        assert_eq!(radar.get("ok").and_then(Value::as_bool), Some(true));
        assert_eq!(radar.get("initialized").and_then(Value::as_bool), Some(true));
        let peers = radar.get("peers").and_then(Value::as_array).expect("peers");
        assert_eq!(peers.len(), 2);
        let overlaps = radar
            .get("overlaps")
            .and_then(Value::as_array)
            .expect("overlaps");
        assert!(!overlaps.is_empty(), "expected overlap alert: {radar}");

        let pruned = prune_workspace_slots_core(Some(json!({
            "workspacePath": repo.path().to_string_lossy().to_string(),
            "staleSecs": 3600
        })))
        .expect("prune");
        assert_eq!(pruned.get("ok").and_then(Value::as_bool), Some(true));

        let _ = engine.abort(&a.tx.tx_id, true);
        let _ = engine.abort(&b.tx.tx_id, true);
    }

    #[test]
    fn set_workspace_backend_rejects_invalid_kind() {
        let err = set_workspace_backend_core(Some(json!({ "backend": "unknown_engine" })))
            .expect_err("invalid backend must fail");
        assert!(err.contains("invalid workspace backend"));
    }

    #[test]
    fn peer_radar_ipc_surfaces_semantic_signature_deltas_and_conflicts() {
        let repo = TempDirGuard::new();
        let run = |args: &[&str]| {
            let out = hidden_command("git")
                .current_dir(repo.path())
                .args(args)
                .output()
                .expect("git");
            assert!(out.status.success(), "git {args:?} failed");
        };
        run(&["init", "-b", "main"]);
        run(&["config", "user.name", "Test"]);
        run(&["config", "user.email", "test@example.com"]);
        std::fs::create_dir_all(repo.path().join("src")).unwrap();
        std::fs::write(
            repo.path().join("src/file_a.rs"),
            "pub fn compute_total(price: i32) -> i32 {\n    price + 1\n}\n",
        )
        .unwrap();
        std::fs::write(
            repo.path().join("src/file_b.rs"),
            "use crate::file_a::compute_total;\n\npub fn render_invoice(price: i32) -> i32 {\n    compute_total(price)\n}\n",
        )
        .unwrap();
        run(&["add", "."]);
        run(&["commit", "-m", "init"]);

        let engine = KiteSpaceEngine::open(repo.path()).expect("open");
        let a = engine
            .begin(BeginRequest {
                agent_id: "worker-a".to_string(),
                intent: "update compute_total".to_string(),
                role: Some("backend".to_string()),
                base_ref: None,
                target_ref: None,
                scope: Vec::new(),
                strategy: None,
                deps: DepsPolicy::None,
            })
            .expect("begin a");
        let b = engine
            .begin(BeginRequest {
                agent_id: "worker-b".to_string(),
                intent: "update render_invoice".to_string(),
                role: Some("backend".to_string()),
                base_ref: None,
                target_ref: None,
                scope: Vec::new(),
                strategy: None,
                deps: DepsPolicy::None,
            })
            .expect("begin b");

        std::fs::write(
            PathBuf::from(&a.workspace_path).join("src/file_a.rs"),
            "pub fn compute_total(price: i32, tax: i32) -> i32 {\n    price + tax\n}\n",
        )
        .unwrap();
        std::fs::write(
            PathBuf::from(&b.workspace_path).join("src/file_b.rs"),
            "use crate::file_a::compute_total;\n\npub fn render_invoice(price: i32) -> i32 {\n    compute_total(price) * 2\n}\n",
        )
        .unwrap();

        let radar = get_workspace_peer_radar_core(Some(json!({
            "workspacePath": repo.path().to_string_lossy().to_string()
        })));
        assert_eq!(radar.get("ok").and_then(Value::as_bool), Some(true));
        let peers = radar.get("peers").and_then(Value::as_array).expect("peers");
        assert!(
            peers.iter().any(|p| p
                .get("publicDeltas")
                .and_then(Value::as_array)
                .map(|arr| arr
                    .iter()
                    .filter_map(Value::as_str)
                    .any(|d| d == "pub sig changed: src/file_a.rs::compute_total"))
                .unwrap_or(false)),
            "expected auto-computed publicDeltas in peer radar IPC: {radar}"
        );
        let overlaps = radar
            .get("overlaps")
            .and_then(Value::as_array)
            .expect("overlaps");
        assert!(
            overlaps.iter().any(|ov| {
                ov.get("severity").and_then(Value::as_str) == Some("conflict_likely")
                    && ov
                        .get("symbolConflicts")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(Value::as_str)
                                .any(|s| s.contains("src/file_a.rs::compute_total"))
                        })
                        .unwrap_or(false)
            }),
            "expected semantic symbolConflicts in peer radar IPC: {radar}"
        );

        let _ = engine.abort(&a.tx.tx_id, true);
        let _ = engine.abort(&b.tx.tx_id, true);
    }
}
