use super::space_audit::{provision_origin, record_space_op, SpaceAuditDetails};
use super::{
    PeerInspectView, PeerInspectViewerScope, PeerRadarView, ProvisionScope, ProvisionedWorkspace,
    WorkspaceBackend, WorkspaceBackendKind,
};
use std::time::Instant;
use crate::chat::subagents::{
    auto_merge_ready_mandate_into_integration, merge_subagent_worktree_into_current,
    provision_campaign_worktree, provision_mandate_worktree, provision_routine_worktree,
    provision_subagent_worktree, resolve_shared_cargo_target_dir, try_remove_clean_worktree_path,
    IntegrationMergeResult, WorktreeMergeOutcome,
};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;

/// Default backend preserving 100% parity with Kite's existing native Git worktree implementation.
pub struct NativeGitBackend;

impl WorkspaceBackend for NativeGitBackend {
    fn kind(&self) -> WorkspaceBackendKind {
        WorkspaceBackendKind::NativeGit
    }

    fn probe(&self, repo_root: &Path) -> Result<Value, String> {
        let shared_cargo = resolve_shared_cargo_target_dir(repo_root)
            .map(|p| p.to_string_lossy().to_string());
        Ok(json!({
            "backend": "native_git",
            "repoRoot": repo_root.to_string_lossy(),
            "sharedCargoTargetDir": shared_cargo,
            "peerAwareness": false,
        }))
    }

    fn provision(
        &self,
        repo_root: &Path,
        scope: ProvisionScope,
    ) -> Result<ProvisionedWorkspace, String> {
        let started = Instant::now();
        let origin = provision_origin(&scope);
        let shared_cargo = resolve_shared_cargo_target_dir(repo_root);
        let mut env = BTreeMap::new();
        if let Some(ref target) = shared_cargo {
            env.insert(
                "CARGO_TARGET_DIR".to_string(),
                target.to_string_lossy().to_string(),
            );
        }

        let res: Result<ProvisionedWorkspace, String> = match scope {
            ProvisionScope::Subagent {
                mode, short_id, ..
            } => {
                let wt = provision_subagent_worktree(repo_root, &mode, &short_id)?;
                let branch_name = if mode == "branch" {
                    Some(format!("kite/subagent-{short_id}"))
                } else {
                    None
                };
                Ok(ProvisionedWorkspace {
                    backend: WorkspaceBackendKind::NativeGit,
                    worktree_path: wt,
                    tx_id: None,
                    branch_name,
                    shared_cargo_target_dir: shared_cargo,
                    reused_existing: false,
                    env,
                })
            }
            ProvisionScope::Campaign {
                branch_name,
                dir_slug,
                ..
            } => {
                let wt = provision_campaign_worktree(repo_root, &branch_name, &dir_slug)?;
                Ok(ProvisionedWorkspace {
                    backend: WorkspaceBackendKind::NativeGit,
                    worktree_path: wt,
                    tx_id: None,
                    branch_name: Some(branch_name),
                    shared_cargo_target_dir: shared_cargo,
                    reused_existing: false,
                    env,
                })
            }
            ProvisionScope::Routine {
                branch_name,
                dir_slug,
            } => {
                let wt = provision_routine_worktree(repo_root, &branch_name, &dir_slug)?;
                Ok(ProvisionedWorkspace {
                    backend: WorkspaceBackendKind::NativeGit,
                    worktree_path: wt,
                    tx_id: None,
                    branch_name: Some(branch_name),
                    shared_cargo_target_dir: shared_cargo,
                    reused_existing: false,
                    env,
                })
            }
            ProvisionScope::Mandate { mandate_id, slug } => {
                let prov = provision_mandate_worktree(repo_root, &mandate_id, &slug)?;
                Ok(ProvisionedWorkspace {
                    backend: WorkspaceBackendKind::NativeGit,
                    worktree_path: prov.worktree_path,
                    tx_id: None,
                    branch_name: Some(prov.branch_name),
                    shared_cargo_target_dir: Some(prov.shared_cargo_target_dir),
                    reused_existing: prov.reused_existing,
                    env,
                })
            }
        };
        match &res {
            Ok(p) => record_space_op("native_git", "begin", origin, Some(repo_root), started, SpaceAuditDetails {
                reused_warm_slot: Some(p.reused_existing),
                strategy: Some("worktree".to_string()),
                outcome: "ok".to_string(),
                ..Default::default()
            }),
            Err(e) => record_space_op("native_git", "begin", origin, Some(repo_root), started, SpaceAuditDetails {
                reused_warm_slot: Some(false),
                strategy: Some("worktree".to_string()),
                outcome: "error".to_string(),
                error_code: Some(e.clone()),
                ..Default::default()
            }),
        }
        res
    }

    fn land_subagent_into_current(
        &self,
        repo_root: &Path,
        wt_path: &Path,
        _tx_id: Option<&str>,
        member_name: &str,
        workspace_mode: &str,
        cleanup: bool,
    ) -> Result<WorktreeMergeOutcome, String> {
        let started = Instant::now();
        let res = merge_subagent_worktree_into_current(
            repo_root,
            wt_path,
            member_name,
            workspace_mode,
            cleanup,
        );
        match &res {
            Ok(out) => {
                crate::git_passive_pool::mark_worktree_mutated(repo_root);
                record_space_op("native_git", "land", "swarm", Some(repo_root), started, SpaceAuditDetails {
                    strategy: Some(out.strategy.clone()),
                    outcome: "ok".to_string(),
                    files_changed: out.files_changed.len() as u64,
                    slot_recycled: Some(out.cleaned_up),
                    ..Default::default()
                });
            }
            Err(e) => {
                let is_conflict = e.to_ascii_lowercase().contains("conflict");
                record_space_op("native_git", "land", "swarm", Some(repo_root), started, SpaceAuditDetails {
                    strategy: Some("git-merge".to_string()),
                    outcome: if is_conflict { "conflict".to_string() } else { "error".to_string() },
                    error_code: Some(e.clone()),
                    ..Default::default()
                });
            }
        }
        res
    }

    fn land_into_integration(
        &self,
        repo_root: &Path,
        id: &str,
        branch_or_tx: &str,
        existing_merged: &[(String, String)],
    ) -> Result<IntegrationMergeResult, String> {
        let started = Instant::now();
        let res = auto_merge_ready_mandate_into_integration(repo_root, id, branch_or_tx, existing_merged);
        match &res {
            Ok(out) => record_space_op("native_git", "land", "mandate", Some(repo_root), started, SpaceAuditDetails {
                strategy: Some("git-merge".to_string()),
                outcome: if out.merged { "ok".to_string() } else { "conflict".to_string() },
                ..Default::default()
            }),
            Err(e) => record_space_op("native_git", "land", "mandate", Some(repo_root), started, SpaceAuditDetails {
                strategy: Some("git-merge".to_string()),
                outcome: "error".to_string(),
                error_code: Some(e.clone()),
                ..Default::default()
            }),
        }
        res
    }

    fn release_clean(
        &self,
        repo_root: Option<&Path>,
        wt_path: &Path,
        _tx_id: Option<&str>,
        workspace_mode: &str,
        _discard_dirty: bool,
    ) -> Result<(), String> {
        let started = Instant::now();
        try_remove_clean_worktree_path(&wt_path.to_string_lossy(), workspace_mode);
        record_space_op("native_git", "abort", "subagent", repo_root, started, SpaceAuditDetails {
            outcome: if wt_path.exists() { "dirty_preserved".to_string() } else { "ok".to_string() },
            slot_recycled: Some(!wt_path.exists()),
            ..Default::default()
        });
        Ok(())
    }

    fn claim(
        &self,
        _repo_root: &Path,
        _tx_id: &str,
        _kind: &str,
        _target: &str,
        _mode: &str,
        _note: Option<String>,
    ) -> Result<Value, String> {
        Err("Peer claims require the `kite_space` workspace backend.".to_string())
    }

    fn sync_peer(
        &self,
        _repo_root: &Path,
        _tx_id: &str,
        _deltas: &[String],
    ) -> Result<Value, String> {
        Err("Peer sync requires the `kite_space` workspace backend.".to_string())
    }

    fn radar(
        &self,
        _repo_root: &Path,
        _exclude_tx: Option<&str>,
        _since_seq: Option<i64>,
        _max_tokens: Option<usize>,
    ) -> Result<PeerRadarView, String> {
        Ok(PeerRadarView {
            backend: WorkspaceBackendKind::NativeGit,
            latest_seq: 0,
            estimated_tokens: 0,
            truncated: false,
            compact_text: "[native_git] Peer radar inactive (enable kite_space backend).".to_string(),
            peers: Vec::new(),
        })
    }

    fn inspect_peer(
        &self,
        _repo_root: &Path,
        _tx_id: &str,
        _mode: &str,
        _file: Option<&str>,
        _start_line: Option<usize>,
        _end_line: Option<usize>,
        _max_bytes: Option<usize>,
        _compress: bool,
        _viewer_scope: Option<&PeerInspectViewerScope>,
    ) -> Result<PeerInspectView, String> {
        Err("Peer inspection requires the `kite_space` workspace backend.".to_string())
    }

    fn check_overlap(
        &self,
        _repo_root: &Path,
        _tx_id: &str,
        _paths: &[String],
        _pre_land: bool,
    ) -> Result<Value, String> {
        Err("Overlap checks require the `kite_space` workspace backend.".to_string())
    }

    fn pool_warm(&self, _repo_root: &Path, _count: usize) -> Result<Value, String> {
        Err("Warm slot pre-warming requires the `kite_space` workspace backend.".to_string())
    }

    fn pool_prune_safe(&self, _repo_root: &Path, _stale_secs: i64) -> Result<Value, String> {
        Ok(json!({
            "prune": {
                "staleTransactionsMarked": 0,
                "slotsRemoved": 0,
                "slotsRecycled": 0
            }
        }))
    }
}
