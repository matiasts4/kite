//! Pluggable workspace isolation, landing, and progressive peer-awareness backend port.
//!
//! Coexists `NativeGitBackend` (existing Kite git worktree flows, default) and
//! `KiteSpaceWorkspaceBackend` (standalone `kite-space-core` open standard).

pub mod ipc;
mod kite_space;
mod native_git;
mod semantic_bridge;

#[cfg(test)]
mod semantic_bridge_tests;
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

pub fn try_release_clean_workspace_for_thread(child_thread_id: &str) {
    let (kind, tx_id, wt_opt, ws_mode) = thread_workspace_binding(child_thread_id);
    let Some(wt_str) = wt_opt else {
        return;
    };
    let wt_path = PathBuf::from(&wt_str);
    let repo_root = crate::chat::subagents::resolve_canonical_git_repo_root(&wt_path);
    let _ = backend_for_kind(kind).release_clean(
        repo_root.as_deref(),
        &wt_path,
        tx_id.as_deref(),
        &ws_mode,
        false,
    );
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
