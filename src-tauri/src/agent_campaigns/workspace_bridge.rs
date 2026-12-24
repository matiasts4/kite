//! Bridges Evolution Campaign slices onto `WorkspaceBackend` (`KiteSpace` or `NativeGit`).

use super::CampaignSlice;
use crate::workspace_backend::{backend_for_kind, WorkspaceBackendKind};
use std::path::Path;

pub(super) fn slice_uses_kitespace(slice: &CampaignSlice) -> bool {
    slice.workspace_backend.as_deref() == Some("kite_space")
        && slice
            .workspace_tx_id
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty())
}

pub(super) fn release_campaign_slice_workspace(
    root: &Path,
    slice: &CampaignSlice,
    discard_dirty: bool,
) {
    if slice_uses_kitespace(slice) {
        let wt_path = slice
            .worktree_path
            .as_deref()
            .map(Path::new)
            .unwrap_or(root);
        let _ = backend_for_kind(WorkspaceBackendKind::KiteSpace).release_clean(
            Some(root),
            wt_path,
            slice.workspace_tx_id.as_deref(),
            "branch",
            discard_dirty,
        );
        return;
    }
    if let Some(wt_str) = slice.worktree_path.as_deref() {
        let wt_path = Path::new(wt_str);
        if wt_path.exists() {
            let _ = crate::chat::subagents::remove_campaign_worktree(root, wt_path, discard_dirty);
        }
    }
}

pub(super) fn land_kitespace_campaign_slice(
    root: &Path,
    slice: &CampaignSlice,
    target: &str,
    use_integration: bool,
) -> Result<(String, Option<String>, Option<String>), String> {
    let tx_id = slice
        .workspace_tx_id
        .as_deref()
        .map(str::trim)
        .unwrap_or_default();
    let ks = backend_for_kind(WorkspaceBackendKind::KiteSpace);
    if use_integration {
        let res = ks.land_into_integration(root, &slice.id, tx_id, &[])?;
        if !res.merged {
            return Err(res.message);
        }
        let sha = res.merge_commit_sha.unwrap_or_default();
        let short_sha = if sha.len() > 8 { &sha[..8] } else { sha.as_str() };
        let note = if target == "auto" {
            Some(format!(
                "Landed via KiteSpace into kite/integration ({short_sha}) because main checkout had uncommitted changes."
            ))
        } else {
            Some(format!("Landed via KiteSpace into kite/integration ({short_sha})."))
        };
        Ok((sha, Some(res.integration_branch), note))
    } else {
        let wt_path = slice
            .worktree_path
            .as_deref()
            .map(Path::new)
            .unwrap_or(root);
        let out = ks.land_subagent_into_current(
            root,
            wt_path,
            Some(tx_id),
            &slice.id,
            "branch",
            true,
        )?;
        Ok((String::new(), None, Some(out.summary)))
    }
}
