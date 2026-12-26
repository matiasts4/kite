use super::space_audit::{provision_origin, record_space_op, SpaceAuditDetails};
use super::{
    semantic_bridge, PeerInspectView, PeerInspectViewerScope, PeerRadarView, ProvisionScope,
    ProvisionedWorkspace, WorkspaceBackend, WorkspaceBackendKind, WorkspaceReleaseOutcome,
};
use std::time::Instant;
use crate::chat::subagents::{
    auto_merge_ready_mandate_into_integration, ConflictingMandateInfo, IntegrationMergeResult,
    WorktreeMergeOutcome, INTEGRATION_WORKTREE_BRANCH,
};
use kite_space_core::error::ErrorCode;
use kite_space_core::types::{
    BeginRequest, ClaimKind, ClaimMode, DepsPolicy, InspectMode, LandMode, LandRequest, TxState,
};
use kite_space_core::KiteSpaceEngine;
use serde_json::Value;
use std::path::{Path, PathBuf};

/// KiteSpace open-standard backend (`kite-space-core`) supporting CoW / OverlayFS / Warm Slot Pool,
/// atomic `ref-commit` & `apply-working-tree` landing, and Levels 0-2 Peer Awareness.
pub struct KiteSpaceWorkspaceBackend;

impl KiteSpaceWorkspaceBackend {
    /// Recycles clean or already-landed KiteSpace slots back to `warm-pool`.
    /// When unmerged dirty files exist and `discard_dirty == false`, preserves the directory intact,
    /// syncs touched files + marks the slot `Dirty` so the Spaces UI surfaces Land / Discard actions.
    pub fn release_or_mark_dirty(
        &self,
        repo_root: Option<&Path>,
        wt_path: &Path,
        tx_id: Option<&str>,
        workspace_mode: &str,
        discard_dirty: bool,
    ) -> Result<WorkspaceReleaseOutcome, String> {
        let Some(tx_id) = tx_id.map(str::trim).filter(|s| !s.is_empty()) else {
            super::NativeGitBackend.release_clean(
                repo_root,
                wt_path,
                None,
                workspace_mode,
                discard_dirty,
            )?;
            return Ok(if wt_path.exists() {
                WorkspaceReleaseOutcome::DirtyPreserved
            } else {
                WorkspaceReleaseOutcome::Recycled
            });
        };
        let started = Instant::now();
        let root = repo_root
            .map(Path::to_path_buf)
            .or_else(|| crate::chat::subagents::resolve_canonical_git_repo_root(wt_path))
            .ok_or_else(|| {
                "unable to resolve repository root for kite-space release".to_string()
            })?;
        let engine = KiteSpaceEngine::open(&root).map_err(|e| e.to_string())?;
        if let Ok(tx) = engine.get_transaction(tx_id) {
            if matches!(tx.state, TxState::Landed | TxState::Aborted) {
                if let Some(ref slot_id) = tx.slot_id {
                    let _ = kite_space_core::physical::release_slot(
                        engine.repo_root(),
                        engine.store(),
                        slot_id,
                        false,
                        true,
                    );
                    let _ = engine.store().set_tx_state(
                        tx_id,
                        tx.state,
                        tx.landed_sha.as_deref(),
                        true,
                    );
                }
                record_space_op("kite_space", "abort", "subagent", Some(&root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    outcome: "ok".to_string(),
                    slot_recycled: Some(true),
                    ..Default::default()
                });
                return Ok(WorkspaceReleaseOutcome::Recycled);
            }
        }
        match engine.abort(tx_id, discard_dirty) {
            Ok(out) => {
                record_space_op("kite_space", "abort", "subagent", Some(&root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    outcome: "ok".to_string(),
                    slot_recycled: Some(out.slot_recycled),
                    ..Default::default()
                });
                Ok(WorkspaceReleaseOutcome::Recycled)
            }
            Err(err) if err.code == ErrorCode::NotFound => {
                record_space_op("kite_space", "abort", "subagent", Some(&root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    outcome: "noop".to_string(),
                    ..Default::default()
                });
                Ok(WorkspaceReleaseOutcome::NoOp)
            }
            Err(err) if err.code == ErrorCode::DirtyTarget => {
                let _ = self.sync_peer(&root, tx_id, &[]);
                if let Ok(tx) = engine.get_transaction(tx_id) {
                    if let Some(ref slot_id) = tx.slot_id {
                        let _ = kite_space_core::physical::release_slot(
                            engine.repo_root(),
                            engine.store(),
                            slot_id,
                            true,
                            false,
                        );
                    }
                }
                record_space_op("kite_space", "abort", "subagent", Some(&root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    outcome: "dirty_preserved".to_string(),
                    slot_recycled: Some(false),
                    ..Default::default()
                });
                Ok(WorkspaceReleaseOutcome::DirtyPreserved)
            }
            Err(err) => {
                record_space_op("kite_space", "abort", "subagent", Some(&root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    outcome: "error".to_string(),
                    error_code: Some(err.to_string()),
                    ..Default::default()
                });
                Err(err.to_string())
            }
        }
    }
}

impl WorkspaceBackend for KiteSpaceWorkspaceBackend {
    fn kind(&self) -> WorkspaceBackendKind {
        WorkspaceBackendKind::KiteSpace
    }

    fn probe(&self, repo_root: &Path) -> Result<Value, String> {
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let info = engine.probe().map_err(|e| e.to_string())?;
        serde_json::to_value(info).map_err(|e| e.to_string())
    }

    fn provision(
        &self,
        repo_root: &Path,
        scope: ProvisionScope,
    ) -> Result<ProvisionedWorkspace, String> {
        let started = Instant::now();
        let origin = provision_origin(&scope);
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let (agent_id, intent, role, target_ref, scope_dirs, branch_name) = match scope {
            ProvisionScope::Subagent {
                mode,
                short_id,
                agent_id,
                intent,
                role,
                scope_dirs,
            } => {
                let target = if mode == "branch" {
                    Some(format!("refs/heads/kite/subagent-{short_id}"))
                } else {
                    Some("refs/heads/kite-space/integration".to_string())
                };
                let br = if mode == "branch" {
                    Some(format!("kite/subagent-{short_id}"))
                } else {
                    None
                };
                (agent_id, intent, role, target, scope_dirs, br)
            }
            ProvisionScope::Campaign {
                branch_name,
                dir_slug,
                slice_id,
            } => (
                format!("campaign-{dir_slug}"),
                format!("Evolution campaign slice {slice_id}"),
                Some("campaign".to_string()),
                Some(format!("refs/heads/{INTEGRATION_WORKTREE_BRANCH}")),
                Vec::new(),
                Some(branch_name),
            ),
            ProvisionScope::Routine {
                branch_name,
                dir_slug,
            } => (
                format!("routine-{dir_slug}"),
                format!("Isolated routine {branch_name}"),
                Some("routine".to_string()),
                Some(format!("refs/heads/{branch_name}")),
                Vec::new(),
                Some(branch_name),
            ),
            ProvisionScope::Mandate { mandate_id, slug } => (
                format!("mandate-{slug}"),
                format!("Mandate {mandate_id}"),
                Some("mandate".to_string()),
                Some(format!("refs/heads/{INTEGRATION_WORKTREE_BRANCH}")),
                Vec::new(),
                Some(format!("mandate/{slug}")),
            ),
        };

        let res = match engine.begin(BeginRequest {
            agent_id,
            intent,
            role,
            base_ref: None,
            target_ref,
            scope: scope_dirs,
            strategy: None,
            deps: DepsPolicy::Auto,
        }) {
            Ok(ok) => {
                record_space_op("kite_space", "begin", origin, Some(repo_root), started, SpaceAuditDetails {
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
                record_space_op("kite_space", "begin", origin, Some(repo_root), started, SpaceAuditDetails {
                    outcome: "error".to_string(),
                    error_code: Some(msg.clone()),
                    ..Default::default()
                });
                return Err(msg);
            }
        };

        let shared_cargo = res.env.get("CARGO_TARGET_DIR").map(PathBuf::from);
        Ok(ProvisionedWorkspace {
            backend: WorkspaceBackendKind::KiteSpace,
            worktree_path: PathBuf::from(&res.workspace_path),
            tx_id: Some(res.tx.tx_id),
            branch_name,
            shared_cargo_target_dir: shared_cargo,
            reused_existing: res.reused_warm_slot,
            env: res.env,
        })
    }

    fn land_subagent_into_current(
        &self,
        repo_root: &Path,
        wt_path: &Path,
        tx_id: Option<&str>,
        member_name: &str,
        workspace_mode: &str,
        cleanup: bool,
    ) -> Result<WorktreeMergeOutcome, String> {
        let Some(tx_id) = tx_id.map(str::trim).filter(|s| !s.is_empty()) else {
            return super::NativeGitBackend.land_subagent_into_current(
                repo_root,
                wt_path,
                None,
                member_name,
                workspace_mode,
                cleanup,
            );
        };

        let started = Instant::now();
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let out = match engine.land(LandRequest {
            tx_id: tx_id.to_string(),
            target_ref: None,
            mode: LandMode::ApplyWorkingTree,
            message: Some(format!("merge(swarm): @{member_name} ({workspace_mode})")),
            require_evidence: false,
            dry_run: false,
            keep_slot: !cleanup,
        }) {
            Ok(o) => {
                record_space_op("kite_space", "land", "swarm", Some(repo_root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    strategy: Some("apply-working-tree".to_string()),
                    outcome: "ok".to_string(),
                    files_changed: o.files_changed.len() as u64,
                    slot_recycled: Some(o.slot_recycled),
                    ..Default::default()
                });
                o
            }
            Err(err) => {
                let is_conflict = err.code == ErrorCode::Conflict;
                let msg = if is_conflict {
                    format!("Merge conflict applying changes from @{member_name}: {}", err.message)
                } else {
                    err.to_string()
                };
                record_space_op("kite_space", "land", "swarm", Some(repo_root), started, SpaceAuditDetails {
                    tx_id: Some(tx_id.to_string()),
                    strategy: Some("apply-working-tree".to_string()),
                    outcome: if is_conflict { "conflict".to_string() } else { "error".to_string() },
                    slot_recycled: Some(false),
                    error_code: Some(msg.clone()),
                    ..Default::default()
                });
                return Err(msg);
            }
        };

        crate::git_passive_pool::mark_worktree_mutated(repo_root);
        let strategy = if out.files_changed.is_empty() {
            "no-changes".to_string()
        } else {
            "kite-space-apply".to_string()
        };
        Ok(WorktreeMergeOutcome {
            member_name: member_name.to_string(),
            worktree_path: wt_path.to_string_lossy().to_string(),
            strategy,
            files_changed: out.files_changed,
            cleaned_up: out.slot_recycled || out.slot_removed,
            summary: out.summary,
        })
    }

    fn land_into_integration(
        &self,
        repo_root: &Path,
        id: &str,
        branch_or_tx: &str,
        existing_merged: &[(String, String)],
    ) -> Result<IntegrationMergeResult, String> {
        let trimmed = branch_or_tx.trim();
        if !trimmed.starts_with("tx-") {
            return auto_merge_ready_mandate_into_integration(
                repo_root,
                id,
                trimmed,
                existing_merged,
            );
        }

        let started = Instant::now();
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let target_ref = format!("refs/heads/{INTEGRATION_WORKTREE_BRANCH}");
        let res = engine.land(LandRequest {
            tx_id: trimmed.to_string(),
            target_ref: Some(target_ref),
            mode: LandMode::RefCommit,
            message: Some(format!("merge(kite-space): integrate {id} ({trimmed})")),
            require_evidence: false,
            dry_run: false,
            keep_slot: false,
        });

        match res {
            Ok(out) => {
                record_space_op("kite_space", "land", "mandate", Some(repo_root), started, SpaceAuditDetails {
                    tx_id: Some(trimmed.to_string()),
                    strategy: Some("ref-commit".to_string()),
                    outcome: "ok".to_string(),
                    files_changed: out.files_changed.len() as u64,
                    slot_recycled: Some(out.slot_recycled),
                    ..Default::default()
                });
                Ok(IntegrationMergeResult {
                    merged: out.landed,
                    mandate_id: id.to_string(),
                    branch_name: trimmed.to_string(),
                    integration_path: repo_root.to_path_buf(),
                    integration_branch: INTEGRATION_WORKTREE_BRANCH.to_string(),
                    merge_commit_sha: out.landed_sha,
                    conflicts: Vec::new(),
                    conflicting_mandates: Vec::new(),
                    message: out.summary,
                })
            }
            Err(err) if err.code == ErrorCode::Conflict => {
                let conflicts: Vec<String> = err
                    .details
                    .as_ref()
                    .and_then(|d| d.get("conflicts"))
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .map(str::to_string)
                            .collect()
                    })
                    .unwrap_or_default();
                let incoming = ConflictingMandateInfo {
                    mandate_id: id.to_string(),
                    branch_name: trimmed.to_string(),
                    files: conflicts.clone(),
                    relationship: "incoming".to_string(),
                };
                record_space_op("kite_space", "land", "mandate", Some(repo_root), started, SpaceAuditDetails {
                    tx_id: Some(trimmed.to_string()),
                    strategy: Some("ref-commit".to_string()),
                    outcome: "conflict".to_string(),
                    slot_recycled: Some(false),
                    error_code: Some(err.message.clone()),
                    ..Default::default()
                });
                Ok(IntegrationMergeResult {
                    merged: false,
                    mandate_id: id.to_string(),
                    branch_name: trimmed.to_string(),
                    integration_path: repo_root.to_path_buf(),
                    integration_branch: INTEGRATION_WORKTREE_BRANCH.to_string(),
                    merge_commit_sha: None,
                    conflicts,
                    conflicting_mandates: vec![incoming],
                    message: err.message,
                })
            }
            Err(err) => {
                record_space_op("kite_space", "land", "mandate", Some(repo_root), started, SpaceAuditDetails {
                    tx_id: Some(trimmed.to_string()),
                    strategy: Some("ref-commit".to_string()),
                    outcome: "error".to_string(),
                    error_code: Some(err.to_string()),
                    ..Default::default()
                });
                Err(err.to_string())
            }
        }
    }

    fn release_clean(
        &self,
        repo_root: Option<&Path>,
        wt_path: &Path,
        tx_id: Option<&str>,
        workspace_mode: &str,
        discard_dirty: bool,
    ) -> Result<(), String> {
        let _ = self.release_or_mark_dirty(repo_root, wt_path, tx_id, workspace_mode, discard_dirty)?;
        Ok(())
    }

    fn claim(
        &self,
        repo_root: &Path,
        tx_id: &str,
        kind: &str,
        target: &str,
        mode: &str,
        note: Option<String>,
    ) -> Result<Value, String> {
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let claim_kind =
            ClaimKind::parse(kind).ok_or_else(|| format!("invalid claim kind '{kind}'"))?;
        let claim_mode =
            ClaimMode::parse(mode).ok_or_else(|| format!("invalid claim mode '{mode}'"))?;
        let rec = engine
            .claim(tx_id, claim_kind, target, claim_mode, note, None)
            .map_err(|e| e.to_string())?;
        serde_json::to_value(rec).map_err(|e| e.to_string())
    }

    fn sync_peer(
        &self,
        repo_root: &Path,
        tx_id: &str,
        deltas: &[String],
    ) -> Result<Value, String> {
        let started = Instant::now();
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let auto_deltas = semantic_bridge::compute_public_deltas(&engine, tx_id);
        let merged_deltas = semantic_bridge::merge_deltas_dedup(deltas, &auto_deltas);
        let res = engine.sync(tx_id, &merged_deltas).map_err(|e| e.to_string())?;
        let symbol_conflicts =
            semantic_bridge::detect_semantic_symbol_conflicts(&engine, tx_id, &[]);
        let mut val = serde_json::to_value(res).map_err(|e| e.to_string())?;
        let mut total_deltas = merged_deltas.len() as u64;
        if let Some(obj) = val.as_object_mut() {
            let existing: Vec<String> = obj
                .get("publicDeltas")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let combined_deltas = semantic_bridge::merge_deltas_dedup(&existing, &auto_deltas);
            total_deltas = combined_deltas.len() as u64;
            obj.insert("publicDeltas".to_string(), serde_json::json!(combined_deltas));
            obj.insert(
                "symbolConflicts".to_string(),
                serde_json::json!(symbol_conflicts),
            );
        }
        record_space_op("kite_space", "sync_peer", "swarm", Some(repo_root), started, SpaceAuditDetails {
            tx_id: Some(tx_id.to_string()),
            outcome: if symbol_conflicts.is_empty() { "ok".to_string() } else { "conflict".to_string() },
            symbol_conflicts: symbol_conflicts.len() as u64,
            public_deltas: total_deltas,
            ..Default::default()
        });
        Ok(val)
    }

    fn radar(
        &self,
        repo_root: &Path,
        exclude_tx: Option<&str>,
        since_seq: Option<i64>,
        max_tokens: Option<usize>,
    ) -> Result<PeerRadarView, String> {
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let snap = engine
            .radar(exclude_tx, since_seq, max_tokens)
            .map_err(|e| e.to_string())?;
        let peers = snap
            .peers
            .into_iter()
            .filter_map(|p| serde_json::to_value(p).ok())
            .collect();
        Ok(PeerRadarView {
            backend: WorkspaceBackendKind::KiteSpace,
            latest_seq: snap.latest_seq,
            estimated_tokens: snap.estimated_tokens,
            truncated: snap.truncated,
            compact_text: snap.compact_text,
            peers,
        })
    }

    fn inspect_peer(
        &self,
        repo_root: &Path,
        tx_id: &str,
        mode: &str,
        file: Option<&str>,
        start_line: Option<usize>,
        end_line: Option<usize>,
        max_bytes: Option<usize>,
        compress: bool,
        viewer_scope: Option<&PeerInspectViewerScope>,
    ) -> Result<PeerInspectView, String> {
        let started = Instant::now();
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let inspect_mode = match mode.trim().to_ascii_lowercase().as_str() {
            "diff" => InspectMode::Diff,
            "file" => {
                let path = file
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "inspect mode 'file' requires a relative 'file' path".to_string())?;
                InspectMode::File {
                    path: path.to_string(),
                    start_line,
                    end_line,
                }
            }
            _ => InspectMode::Summary,
        };
        let file_inspect_params = match &inspect_mode {
            InspectMode::File {
                path,
                start_line,
                end_line,
            } => Some((path.clone(), *start_line, *end_line)),
            _ => None,
        };
        let res = engine
            .inspect(tx_id, inspect_mode, max_bytes)
            .map_err(|e| e.to_string())?;
        let mut content = res.content;
        let mut compressed = false;
        if compress {
            if let Some((rel_path, s_line, e_line)) = file_inspect_params {
                if let Some(epistemic_view) = semantic_bridge::try_epistemic_inspect_file(
                    &engine,
                    tx_id,
                    &rel_path,
                    s_line,
                    e_line,
                    viewer_scope,
                ) {
                    content = epistemic_view;
                    compressed = true;
                }
            }
        }
        if compress && !compressed && content.len() > 2048 {
            let kind = kite_ctx::pipeline::detect_content_kind(&content);
            let compacted = kite_ctx::lossless::compact_lossless(&content, kind);
            if compacted.len() < content.len() {
                content = compacted;
                compressed = true;
            }
        }
        record_space_op("kite_space", "inspect_peer", "swarm", Some(repo_root), started, SpaceAuditDetails {
            tx_id: Some(tx_id.to_string()),
            strategy: Some(if compressed { "epistemic_or_ctx".to_string() } else { "raw".to_string() }),
            outcome: "ok".to_string(),
            ..Default::default()
        });
        Ok(PeerInspectView {
            backend: WorkspaceBackendKind::KiteSpace,
            tx_id: res.tx_id,
            kind: res.kind,
            path: res.path,
            compressed_with_kite_ctx: compressed,
            truncated: res.truncated,
            content,
        })
    }

    fn check_overlap(
        &self,
        repo_root: &Path,
        tx_id: &str,
        paths: &[String],
        pre_land: bool,
    ) -> Result<Value, String> {
        let started = Instant::now();
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let rep = engine
            .check_overlap(tx_id, paths, pre_land)
            .map_err(|e| e.to_string())?;
        let path_ov = rep.path_overlaps.len() as u64;
        let contract_ov = rep.contract_overlaps.len() as u64;
        let symbol_conflicts =
            semantic_bridge::detect_semantic_symbol_conflicts(&engine, tx_id, paths);
        let mut val = serde_json::to_value(rep).map_err(|e| e.to_string())?;
        let mut merged_sym_count = symbol_conflicts.len() as u64;
        if let Some(obj) = val.as_object_mut() {
            let existing: Vec<String> = obj
                .get("symbolConflicts")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let merged = semantic_bridge::merge_deltas_dedup(&existing, &symbol_conflicts);
            merged_sym_count = merged.len() as u64;
            if !merged.is_empty() {
                obj.insert("severity".to_string(), serde_json::json!("conflict_likely"));
            }
            obj.insert("symbolConflicts".to_string(), serde_json::json!(merged));
        }
        let has_conflict = path_ov > 0 || contract_ov > 0 || merged_sym_count > 0;
        record_space_op("kite_space", "check_overlap", "swarm", Some(repo_root), started, SpaceAuditDetails {
            tx_id: Some(tx_id.to_string()),
            outcome: if has_conflict { "conflict".to_string() } else { "ok".to_string() },
            path_overlaps: path_ov,
            contract_overlaps: contract_ov,
            symbol_conflicts: merged_sym_count,
            ..Default::default()
        });
        Ok(val)
    }

    fn pool_warm(&self, repo_root: &Path, count: usize) -> Result<Value, String> {
        let started = Instant::now();
        let clamped = count.clamp(1, 4);
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let slots = engine.pool_warm(clamped).map_err(|e| e.to_string())?;
        let pool_status = engine.pool_status().map_err(|e| e.to_string())?;
        record_space_op("kite_space", "pool_warm", "pool", Some(repo_root), started, SpaceAuditDetails {
            outcome: "ok".to_string(),
            files_changed: slots.len() as u64,
            ..Default::default()
        });
        Ok(serde_json::json!({
            "warmedCount": slots.len(),
            "slots": slots,
            "poolStatus": pool_status,
        }))
    }

    fn pool_prune_safe(&self, repo_root: &Path, stale_secs: i64) -> Result<Value, String> {
        let engine = KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
        let prune = engine
            .pool_prune(stale_secs.max(0))
            .map_err(|e| e.to_string())?;
        let pool_status = engine.pool_status().map_err(|e| e.to_string())?;
        Ok(serde_json::json!({
            "prune": prune,
            "poolStatus": pool_status,
        }))
    }
}
