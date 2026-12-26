//! Pluggable workspace isolation, landing, and progressive peer-awareness backend port.
//!
//! Coexists `NativeGitBackend` (existing Kite git worktree flows, default) and
//! `KiteSpaceWorkspaceBackend` (standalone `kite-space-core` open standard).

pub mod ipc;
mod kite_space;
mod native_git;
mod semantic_bridge;
pub(crate) mod space_audit;
pub mod spaces_ipc;

#[cfg(test)]
mod semantic_bridge_tests;
#[cfg(test)]
mod spaces_ipc_tests;
#[cfg(test)]
mod tests;

pub use kite_space::KiteSpaceWorkspaceBackend;
pub use native_git::NativeGitBackend;

use crate::chat::subagents::{
    IntegrationMergeResult, MandateWorktreeProvision, WorktreeMergeOutcome,
};
use crate::persist::{app_state_get, app_state_set_checked, threads};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const ENV_WORKSPACE_BACKEND: &str = "KITE_WORKSPACE_BACKEND";
pub const WORKSPACE_BACKEND_KEY: &str = "workspaceBackend";
pub const DEFAULT_WARM_POOL_TARGET: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WorkspaceReleaseOutcome {
    Recycled,
    DirtyPreserved,
    NoOp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum WorkspaceBackendKind {
    #[default]
    NativeGit,
    KiteSpace,
}

impl WorkspaceBackendKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NativeGit => "native_git",
            Self::KiteSpace => "kite_space",
        }
    }

    pub fn parse_opt(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "native_git" | "native-git" | "native" | "git" => Some(Self::NativeGit),
            "kite_space" | "kite-space" | "kitespace" | "space" => Some(Self::KiteSpace),
            _ => None,
        }
    }
}

#[derive(Debug, Clone)]
pub enum ProvisionScope {
    Subagent {
        mode: String,
        short_id: String,
        agent_id: String,
        intent: String,
        role: Option<String>,
        scope_dirs: Vec<String>,
    },
    Campaign {
        branch_name: String,
        dir_slug: String,
        slice_id: String,
    },
    Routine {
        branch_name: String,
        dir_slug: String,
    },
    Mandate {
        mandate_id: String,
        slug: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProvisionedWorkspace {
    pub backend: WorkspaceBackendKind,
    pub worktree_path: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tx_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub branch_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shared_cargo_target_dir: Option<PathBuf>,
    pub reused_existing: bool,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerRadarView {
    pub backend: WorkspaceBackendKind,
    pub latest_seq: i64,
    pub estimated_tokens: usize,
    pub truncated: bool,
    pub compact_text: String,
    pub peers: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerInspectView {
    pub backend: WorkspaceBackendKind,
    pub tx_id: String,
    pub kind: String,
    pub path: Option<String>,
    pub compressed_with_kite_ctx: bool,
    pub truncated: bool,
    pub content: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PeerInspectViewerScope {
    pub session_id: Option<String>,
    pub parent_session_id: Option<String>,
    pub swarm_id: Option<String>,
}

pub trait WorkspaceBackend: Send + Sync {
    fn kind(&self) -> WorkspaceBackendKind;

    fn probe(&self, repo_root: &Path) -> Result<Value, String>;

    fn provision(
        &self,
        repo_root: &Path,
        scope: ProvisionScope,
    ) -> Result<ProvisionedWorkspace, String>;

    fn land_subagent_into_current(
        &self,
        repo_root: &Path,
        wt_path: &Path,
        tx_id: Option<&str>,
        member_name: &str,
        workspace_mode: &str,
        cleanup: bool,
    ) -> Result<WorktreeMergeOutcome, String>;

    fn land_into_integration(
        &self,
        repo_root: &Path,
        id: &str,
        branch_or_tx: &str,
        existing_merged: &[(String, String)],
    ) -> Result<IntegrationMergeResult, String>;

    fn release_clean(
        &self,
        repo_root: Option<&Path>,
        wt_path: &Path,
        tx_id: Option<&str>,
        workspace_mode: &str,
        discard_dirty: bool,
    ) -> Result<(), String>;

    fn claim(
        &self,
        repo_root: &Path,
        tx_id: &str,
        kind: &str,
        target: &str,
        mode: &str,
        note: Option<String>,
    ) -> Result<Value, String>;

    fn sync_peer(
        &self,
        repo_root: &Path,
        tx_id: &str,
        deltas: &[String],
    ) -> Result<Value, String>;

    fn radar(
        &self,
        repo_root: &Path,
        exclude_tx: Option<&str>,
        since_seq: Option<i64>,
        max_tokens: Option<usize>,
    ) -> Result<PeerRadarView, String>;

    #[allow(clippy::too_many_arguments)]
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
    ) -> Result<PeerInspectView, String>;

    fn check_overlap(
        &self,
        repo_root: &Path,
        tx_id: &str,
        paths: &[String],
        pre_land: bool,
    ) -> Result<Value, String>;

    fn pool_warm(&self, repo_root: &Path, count: usize) -> Result<Value, String>;

    fn pool_prune_safe(&self, repo_root: &Path, stale_secs: i64) -> Result<Value, String>;
}

static NATIVE_BACKEND: NativeGitBackend = NativeGitBackend;
static KITE_SPACE_BACKEND: KiteSpaceWorkspaceBackend = KiteSpaceWorkspaceBackend;

pub fn backend_for_kind(kind: WorkspaceBackendKind) -> &'static dyn WorkspaceBackend {
    match kind {
        WorkspaceBackendKind::NativeGit => &NATIVE_BACKEND,
        WorkspaceBackendKind::KiteSpace => &KITE_SPACE_BACKEND,
    }
}

/// Reads the persisted workspace backend preference (`native_git` default).
pub fn get_configured_workspace_backend() -> WorkspaceBackendKind {
    if cfg!(test) {
        return WorkspaceBackendKind::NativeGit;
    }
    app_state_get(WORKSPACE_BACKEND_KEY)
        .as_deref()
        .and_then(WorkspaceBackendKind::parse_opt)
        .unwrap_or(WorkspaceBackendKind::NativeGit)
}

/// Persists the workspace backend preference (`native_git` | `kite_space`).
pub fn set_configured_workspace_backend(kind: WorkspaceBackendKind) -> Result<WorkspaceBackendKind, String> {
    app_state_set_checked(WORKSPACE_BACKEND_KEY, kind.as_str())
        .map_err(|e| format!("Failed to save workspace backend setting: {e}"))?;
    Ok(kind)
}

/// Resolves the active backend: `KITE_WORKSPACE_BACKEND` env override -> `app_state` -> `NativeGit`.
pub fn active_backend_kind() -> WorkspaceBackendKind {
    if let Ok(raw) = std::env::var(ENV_WORKSPACE_BACKEND) {
        if let Some(kind) = WorkspaceBackendKind::parse_opt(&raw) {
            return kind;
        }
    }
    get_configured_workspace_backend()
}

pub fn active_backend() -> &'static dyn WorkspaceBackend {
    backend_for_kind(active_backend_kind())
}

/// Provisions a mandate workspace through the active backend, preserving `MandateWorktreeProvision`.
pub fn provision_mandate_via_backend(
    repo_root: &Path,
    mandate_id: &str,
    slug: &str,
) -> Result<MandateWorktreeProvision, String> {
    let prov = active_backend().provision(
        repo_root,
        ProvisionScope::Mandate {
            mandate_id: mandate_id.to_string(),
            slug: slug.to_string(),
        },
    )?;
    let branch_or_tx = prov
        .tx_id
        .clone()
        .or_else(|| prov.branch_name.clone())
        .unwrap_or_else(|| format!("mandate/{slug}"));
    let shared_cargo = prov.shared_cargo_target_dir.clone().unwrap_or_else(|| {
        crate::chat::subagents::shared_cargo_target_dir_for_worktree(repo_root)
    });
    Ok(MandateWorktreeProvision {
        mandate_id: mandate_id.to_string(),
        slug: slug.to_string(),
        worktree_path: prov.worktree_path,
        branch_name: branch_or_tx,
        shared_cargo_target_dir: shared_cargo,
        reused_existing: prov.reused_existing,
    })
}

/// Integrates a ready mandate branch or KiteSpace transaction ID into `kite/integration`.
pub fn integrate_mandate_via_backend(
    repo_root: &Path,
    mandate_id: &str,
    branch_or_tx: &str,
    existing_merged: &[(String, String)],
    remote_or_url: Option<&str>,
) -> Result<IntegrationMergeResult, String> {
    if let Some(remote) = remote_or_url.map(str::trim).filter(|s| !s.is_empty()) {
        if !branch_or_tx.starts_with("tx-") {
            crate::chat::subagents::fetch_remote_mandate_branch(repo_root, remote, branch_or_tx)?;
        }
    }
    let backend = if branch_or_tx.starts_with("tx-") {
        backend_for_kind(WorkspaceBackendKind::KiteSpace)
    } else {
        active_backend()
    };
    backend.land_into_integration(repo_root, mandate_id, branch_or_tx, existing_merged)
}

/// Looks up the workspace backend & optional `tx_id` stamped onto a thread JSON record.
pub fn thread_workspace_binding(thread_id: &str) -> (WorkspaceBackendKind, Option<String>, Option<String>, String) {
    threads()
        .lock()
        .ok()
        .and_then(|all| {
            let t = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))?;
            let kind = t
                .get("workspaceBackend")
                .and_then(Value::as_str)
                .and_then(WorkspaceBackendKind::parse_opt)
                .unwrap_or(WorkspaceBackendKind::NativeGit);
            let tx_id = t
                .get("workspaceTxId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let wt = t
                .get("worktreePath")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let mode = t
                .get("workspaceMode")
                .and_then(Value::as_str)
                .unwrap_or("inherit")
                .to_string();
            Some((kind, tx_id, wt, mode))
        })
        .unwrap_or_else(|| (WorkspaceBackendKind::NativeGit, None, None, "inherit".to_string()))
}

pub fn try_release_clean_workspace_for_thread(child_thread_id: &str) -> WorkspaceReleaseOutcome {
    let (kind, tx_id, wt_opt, ws_mode) = thread_workspace_binding(child_thread_id);
    let Some(wt_str) = wt_opt else {
        return WorkspaceReleaseOutcome::NoOp;
    };
    let wt_path = PathBuf::from(&wt_str);
    let repo_root = crate::chat::subagents::resolve_canonical_git_repo_root(&wt_path);
    let outcome = match kind {
        WorkspaceBackendKind::KiteSpace => KITE_SPACE_BACKEND
            .release_or_mark_dirty(
                repo_root.as_deref(),
                &wt_path,
                tx_id.as_deref(),
                &ws_mode,
                false,
            )
            .unwrap_or(WorkspaceReleaseOutcome::DirtyPreserved),
        WorkspaceBackendKind::NativeGit => {
            let _ = NATIVE_BACKEND.release_clean(
                repo_root.as_deref(),
                &wt_path,
                tx_id.as_deref(),
                &ws_mode,
                false,
            );
            if !wt_path.exists() {
                WorkspaceReleaseOutcome::Recycled
            } else {
                WorkspaceReleaseOutcome::DirtyPreserved
            }
        }
    };
    if outcome == WorkspaceReleaseOutcome::Recycled {
        if let Ok(mut all) = threads().lock() {
            if let Some(child) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(child_thread_id))
            {
                child["worktreePath"] = Value::Null;
                child["workspaceTxId"] = Value::Null;
                crate::chat::threads::touch(child);
            }
        }
    }
    outcome
}

/// Best-effort non-blocking startup maintenance for KiteSpace:
/// prunes stale clean transactions (preserving dirty unmerged edits) and tops up the warm pool
/// to `DEFAULT_WARM_POOL_TARGET` slots for the active initialized repository.
pub fn spawn_startup_kitespace_maintenance() {
    if cfg!(test) || active_backend_kind() != WorkspaceBackendKind::KiteSpace {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-space-maint".to_string())
        .spawn(|| {
            let Some(repo_root) = ipc::resolve_active_initialized_kitespace_repo() else {
                return;
            };
            let _ = run_safe_pool_maintenance(&repo_root, DEFAULT_WARM_POOL_TARGET);
        });
}

pub fn run_safe_pool_maintenance(repo_root: &Path, warm_target: usize) -> Result<Value, String> {
    let engine = kite_space_core::KiteSpaceEngine::open(repo_root).map_err(|e| e.to_string())?;
    let prune = engine
        .pool_prune(kite_space_core::types::DEFAULT_STALE_SECS)
        .map_err(|e| e.to_string())?;
    let status = engine.pool_status().map_err(|e| e.to_string())?;
    let target = warm_target.min(4);
    let total_slots = status.slots.len();
    let max_total = 8usize;
    let needed = target
        .saturating_sub(status.warm)
        .min(max_total.saturating_sub(total_slots));
    let warmed = if needed > 0 {
        engine.pool_warm(needed).map(|v| v.len()).unwrap_or(0)
    } else {
        0
    };
    Ok(serde_json::json!({
        "prune": prune,
        "warmed": warmed,
        "poolStatus": engine.pool_status().ok(),
    }))
}

/// Builds a compact Level 0 Peer Radar block (<= 240 tokens) for parallel workers
/// when the repository has active `kite-space` peer transactions.
pub fn ambient_peer_radar_block(repo_root: &Path, exclude_tx: Option<&str>) -> Option<String> {
    let view = KITE_SPACE_BACKEND
        .radar(repo_root, exclude_tx, None, Some(240))
        .ok()?;
    if view.peers.is_empty() {
        return None;
    }
    Some(view.compact_text)
}

/// Best-effort automatic KiteSpace peer sync for a thread bound to a KiteSpace transaction.
/// Refreshes `touched_files_json`, semantic `public_deltas_json`, and `heartbeat_at`.
pub fn try_auto_sync_peer_for_thread(thread_id: &str) -> bool {
    let (kind, tx_id, wt_opt, _) = thread_workspace_binding(thread_id);
    if kind != WorkspaceBackendKind::KiteSpace {
        return false;
    }
    let (Some(tx_id), Some(wt_str)) = (tx_id, wt_opt) else {
        return false;
    };
    let wt_path = PathBuf::from(&wt_str);
    if !wt_path.is_dir() {
        return false;
    }
    let Some(repo_root) = crate::chat::subagents::resolve_canonical_git_repo_root(&wt_path) else {
        return false;
    };
    KITE_SPACE_BACKEND.sync_peer(&repo_root, &tx_id, &[]).is_ok()
}

/// Appends a refreshed Level 0 Peer Radar section to the post-breakpoint prompt tail
/// (preserving KV-prefix byte identity) when a KiteSpace-bound thread has live sibling peers.
pub fn append_ambient_peer_radar_for_thread(
    prompt: &mut String,
    thread_id: &str,
    fallback_base_dir: Option<&Path>,
) -> bool {
    const HEADER: &str = "## Active Peer Radar (KiteSpace Level 0)";
    if prompt.contains(HEADER) {
        return false;
    }
    let (kind, tx_id, wt_opt, _) = thread_workspace_binding(thread_id);
    if kind != WorkspaceBackendKind::KiteSpace {
        return false;
    }
    let Some(tx_id) = tx_id else {
        return false;
    };
    let repo_root = wt_opt
        .as_deref()
        .map(PathBuf::from)
        .and_then(|p| crate::chat::subagents::resolve_canonical_git_repo_root(&p))
        .or_else(|| {
            fallback_base_dir.map(|b| {
                crate::chat::subagents::resolve_git_repo_root(b).unwrap_or_else(|| b.to_path_buf())
            })
        });
    let Some(repo_root) = repo_root else {
        return false;
    };
    let Some(radar_block) = ambient_peer_radar_block(&repo_root, Some(&tx_id)) else {
        return false;
    };
    prompt.push_str("\n\n");
    prompt.push_str(HEADER);
    prompt.push('\n');
    prompt.push_str(&radar_block);
    true
}

/// Syncs peer metadata and safely recycles clean/landed slots when a non-swarm subagent terminates.
pub fn finalize_subagent_workspace_on_terminal(thread_id: &str) {
    let is_swarm_worker = threads()
        .lock()
        .ok()
        .and_then(|all| {
            all.iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .and_then(|t| t.get("swarmMemberName").and_then(Value::as_str))
                .map(|s| !s.trim().is_empty())
        })
        .unwrap_or(false);
    if !is_swarm_worker {
        try_auto_sync_peer_for_thread(thread_id);
        let _ = try_release_clean_workspace_for_thread(thread_id);
    }
}

/// Concise KiteSpace Peer Awareness guideline block for swarm worker prompts.
pub fn swarm_worker_peer_awareness_block(
    workspace_mode: Option<&str>,
    read_only: bool,
) -> &'static str {
    if read_only {
        "Read-Only Boundary: Do NOT edit, create, or delete workspace files.\n\n"
    } else if matches!(workspace_mode, Some("share" | "branch")) {
        "- Engineering hygiene: keep production files <= 1,000 lines; extract cohesive submodules/hooks or sibling *_tests.rs instead of growing monoliths, and never delete functionality arbitrarily.\n\
        - Peer awareness (isolated KiteSpace slot): declare files/symbols you edit via MCP `kite_swarm` (`action: \"claim\"`), inspect live sibling work via `action: \"radar\"` or `action: \"inspect_peer\"`, and run `action: \"check_overlap\"` before posting `[done]`.\n\n"
    } else {
        "- Engineering hygiene: keep production files <= 1,000 lines; extract cohesive submodules/hooks or sibling *_tests.rs instead of growing monoliths, and never delete functionality arbitrarily.\n\n"
    }
}

/// Extracts workspace environment variables stamped onto a thread (`workspaceEnv` object).
pub fn append_thread_workspace_env(env: &mut Vec<(String, String)>, thread: &Value) {
    let Some(obj) = thread.get("workspaceEnv").and_then(Value::as_object) else {
        return;
    };
    for (k, v) in obj {
        if let Some(val) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            if !env.iter().any(|(ek, _)| ek.eq_ignore_ascii_case(k)) {
                env.push((k.clone(), val.to_string()));
            }
        }
    }
}
