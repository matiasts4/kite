//! Quiet-window settlement and application of ready pending tool-pruning proposals.

use serde::{Deserialize, Serialize};

use crate::economy_config::{EconomyConfig, EconomyConfigStore};
use crate::error::Result;
use crate::store::ContextStore;
use crate::tool_prune::evidence::{
    is_protected_tool, QuietReadyReason, QuietWindowOutcome, ToolPruneStore,
};

/// Result of evaluating and applying a quiet-window tool-pruning proposal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettlePruneReport {
    pub repo_key: String,
    pub scope_target: String,
    pub role: String,
    pub state: String,
    pub applied_items: Vec<String>,
    pub skipped_items: Vec<String>,
    pub remaining_secs: i64,
    pub reason: Option<String>,
}

fn reason_str(reason: QuietReadyReason) -> String {
    match reason {
        QuietReadyReason::QuietWindowElapsed => "quiet_window_elapsed".to_string(),
        QuietReadyReason::MaxHoldReached => "max_hold_reached".to_string(),
    }
}

/// Evaluate the KV-cache quiet window for `(repo_key, scope_target, role)` and apply ready items
/// to `tool_prune_applied`, clearing `tool_prune_pending` once settled.
pub fn apply_ready_quiet_window_prunes(
    prune: &ToolPruneStore,
    repo_key: &str,
    scope_target: &str,
    role: &str,
    cfg: &EconomyConfig,
    now_secs: i64,
) -> Result<SettlePruneReport> {
    let target_path = prune
        .list_pending(repo_key, scope_target, role)?
        .map(|p| p.target_root)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "mcp".to_string());

    match prune.settle_pending_quiet_window(repo_key, scope_target, role, cfg, now_secs)? {
        QuietWindowOutcome::Ready { items, reason } => {
            let mut applied_items = Vec::new();
            let mut skipped_items = Vec::new();
            for item in items {
                if is_protected_tool(&item.tool_name) {
                    skipped_items.push(item.tool_name);
                    continue;
                }
                prune.mark_applied(
                    repo_key,
                    scope_target,
                    role,
                    &target_path,
                    &item.tool_name,
                    now_secs,
                )?;
                applied_items.push(item.tool_name);
            }
            prune.clear_pending(repo_key, scope_target, role)?;
            Ok(SettlePruneReport {
                repo_key: repo_key.to_string(),
                scope_target: scope_target.to_string(),
                role: role.to_string(),
                state: "applied".to_string(),
                applied_items,
                skipped_items,
                remaining_secs: 0,
                reason: Some(reason_str(reason)),
            })
        }
        QuietWindowOutcome::Waiting { remaining_secs, .. } => Ok(SettlePruneReport {
            repo_key: repo_key.to_string(),
            scope_target: scope_target.to_string(),
            role: role.to_string(),
            state: "waiting".to_string(),
            applied_items: Vec::new(),
            skipped_items: Vec::new(),
            remaining_secs,
            reason: None,
        }),
        QuietWindowOutcome::Empty => Ok(SettlePruneReport {
            repo_key: repo_key.to_string(),
            scope_target: scope_target.to_string(),
            role: role.to_string(),
            state: "empty".to_string(),
            applied_items: Vec::new(),
            skipped_items: Vec::new(),
            remaining_secs: 0,
            reason: None,
        }),
        QuietWindowOutcome::Disabled => Ok(SettlePruneReport {
            repo_key: repo_key.to_string(),
            scope_target: scope_target.to_string(),
            role: role.to_string(),
            state: "disabled".to_string(),
            applied_items: Vec::new(),
            skipped_items: Vec::new(),
            remaining_secs: 0,
            reason: None,
        }),
    }
}

/// Settle all ready pending tool-pruning rows across every repository in `store`.
pub fn settle_all_ready_pending_prunes(
    store: &ContextStore,
    now_secs: i64,
) -> Result<Vec<SettlePruneReport>> {
    let scopes: Vec<(String, String, String)> = store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT repo_key, scope_target, role
             FROM tool_prune_pending
             ORDER BY repo_key ASC, scope_target ASC, role ASC",
        )?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(r) = rows.next()? {
            out.push((r.get(0)?, r.get(1)?, r.get(2)?));
        }
        Ok(out)
    })?;

    let prune = ToolPruneStore::new(store.clone());
    let cfg_store = EconomyConfigStore::new(store.clone());
    let mut reports = Vec::with_capacity(scopes.len());
    for (repo_key, scope_target, role) in scopes {
        let cfg = cfg_store.resolve(Some(&repo_key), None)?;
        reports.push(apply_ready_quiet_window_prunes(
            &prune,
            &repo_key,
            &scope_target,
            &role,
            &cfg,
            now_secs,
        )?);
    }
    Ok(reports)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::economy_config::{record_repo_activity, ToolPruneMode};
    use crate::tool_prune::evidence::{PruneProposalItem, PENDING_MAX_SECS};
    use rusqlite::params;
    use std::collections::{BTreeMap, HashSet};

    fn auto_cfg() -> EconomyConfig {
        EconomyConfig {
            enabled: true,
            shadow: false,
            tool_prune: ToolPruneMode::Auto,
            tool_prune_quiet_minutes: 60,
            tool_prune_min_sessions: 2,
            tool_prune_evidence: 4,
            tool_prune_sessions: 4,
            ..EconomyConfig::default()
        }
    }

    fn seed_pending_unused(
        prune: &ToolPruneStore,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        cfg: &EconomyConfig,
        proposed_at: i64,
    ) {
        let mut catalog = BTreeMap::new();
        catalog.insert("rare_unused_mcp".to_string(), "rare".to_string());
        prune
            .observe_catalog_at(repo_key, scope_target, role, &catalog, proposed_at)
            .unwrap();
        let used = HashSet::new();
        for i in 0..2 {
            prune
                .record_session_usage(
                    repo_key,
                    scope_target,
                    role,
                    &used,
                    3,
                    false,
                    cfg,
                    proposed_at + i,
                )
                .unwrap();
        }
        assert!(prune.list_pending(repo_key, scope_target, role).unwrap().is_some());
    }

    #[test]
    fn waiting_window_does_not_apply_and_ready_window_applies_and_clears() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store.clone());
        let cfg = auto_cfg();
        let t0 = 1_700_000_000;

        seed_pending_unused(&prune, "repo-a", "claude", "default", &cfg, t0);
        record_repo_activity(&store, "repo-a", "claude", t0 + 100).unwrap();

        // 30 minutes after last activity -> still waiting.
        let waiting = apply_ready_quiet_window_prunes(&prune, "repo-a", "claude", "default", &cfg, t0 + 1_900).unwrap();
        assert_eq!(waiting.state, "waiting");
        assert!(waiting.remaining_secs > 0);
        assert!(waiting.applied_items.is_empty());
        assert!(prune.list_applied("repo-a", "claude", "default").unwrap().is_empty());
        assert!(prune.list_pending("repo-a", "claude", "default").unwrap().is_some());

        // 60+ minutes after last activity -> applied & pending cleared.
        let ready = apply_ready_quiet_window_prunes(&prune, "repo-a", "claude", "default", &cfg, t0 + 3_700).unwrap();
        assert_eq!(ready.state, "applied");
        assert_eq!(ready.reason.as_deref(), Some("quiet_window_elapsed"));
        assert_eq!(ready.applied_items, vec!["rare_unused_mcp"]);
        assert!(prune.list_pending("repo-a", "claude", "default").unwrap().is_none());

        let applied = prune.list_applied("repo-a", "claude", "default").unwrap();
        assert_eq!(applied.len(), 1);
        assert_eq!(applied[0].item_name, "rare_unused_mcp");
        assert_eq!(applied[0].target_path, "mcp");
        assert_eq!(applied[0].status, "applied");

        // Subsequent use flips 'applied' -> 'kept'.
        let flipped = prune
            .record_tool_used_and_auto_unprune("repo-a", "claude", "default", "rare_unused_mcp", t0 + 4_000)
            .unwrap();
        assert!(flipped);
        assert!(prune.list_applied("repo-a", "claude", "default").unwrap().is_empty());
        let kept = prune.list_kept("repo-a", "claude", "default").unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].status, "kept");
    }

    #[test]
    fn max_hold_reached_settles_even_with_recent_activity_and_protects_core_tools() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store.clone());
        let cfg = auto_cfg();
        let t0 = 1_700_000_000;

        let items = vec![
            PruneProposalItem {
                tool_name: "read_file".to_string(),
                unused_sessions: 5,
                unused_prompts: 20,
                live_unused_sessions: 5,
                live_unused_prompts: 20,
                high_risk: false,
                auto_eligible: true,
            },
            PruneProposalItem {
                tool_name: "stale_custom_mcp".to_string(),
                unused_sessions: 5,
                unused_prompts: 20,
                live_unused_sessions: 5,
                live_unused_prompts: 20,
                high_risk: false,
                auto_eligible: true,
            },
        ];
        let items_json = serde_json::to_string(&items).unwrap();
        store
            .with_conn(|conn| {
                conn.execute(
                    "INSERT INTO tool_prune_pending (
                        repo_key, scope_target, role, items_json, target_root,
                        proposed_at, refused_reason, updated_at
                     ) VALUES ('repo-b', 'antigravity', 'default', ?1, 'custom_cfg', ?2, NULL, ?2)",
                    params![items_json, t0],
                )?;
                Ok(())
            })
            .unwrap();
        // Activity just 10s ago, but PENDING_MAX_SECS has elapsed.
        record_repo_activity(&store, "repo-b", "antigravity", t0 + PENDING_MAX_SECS - 10).unwrap();

        let report = apply_ready_quiet_window_prunes(
            &prune,
            "repo-b",
            "antigravity",
            "default",
            &cfg,
            t0 + PENDING_MAX_SECS,
        )
        .unwrap();
        assert_eq!(report.state, "applied");
        assert_eq!(report.reason.as_deref(), Some("max_hold_reached"));
        assert_eq!(report.applied_items, vec!["stale_custom_mcp"]);
        let applied = prune.list_applied("repo-b", "antigravity", "default").unwrap();
        assert_eq!(applied.len(), 1);
        assert_eq!(applied[0].item_name, "stale_custom_mcp");
        assert_eq!(applied[0].target_path, "custom_cfg");
    }

    #[test]
    fn settle_all_ready_pending_prunes_handles_multiple_repos() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store.clone());
        let cfg = auto_cfg();
        let t0 = 1_700_000_000;

        seed_pending_unused(&prune, "repo-1", "claude", "default", &cfg, t0);
        seed_pending_unused(&prune, "repo-2", "antigravity", "default", &cfg, t0);

        let reports = settle_all_ready_pending_prunes(&store, t0 + PENDING_MAX_SECS + 1).unwrap();
        assert_eq!(reports.len(), 2);
        // Default EconomyConfig resolves disabled/auto depending on defaults; verify no crash and accurate scope count.
        assert!(reports.iter().any(|r| r.repo_key == "repo-1"));
        assert!(reports.iter().any(|r| r.repo_key == "repo-2"));
    }
}
