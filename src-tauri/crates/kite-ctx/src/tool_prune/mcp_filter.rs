//! Kite-native MCP `tools/list` filtering and live `tools/call` auto-unprune hooks.

use std::collections::{BTreeMap, HashSet};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::economy_config::{
    record_repo_activity, EconomyConfig, EconomyConfigStore, ToolPruneMode,
};
use crate::error::Result;
use crate::store::ContextStore;
use crate::tokens::estimate_tokens;

use super::evidence::{is_protected_tool, ToolPruneStore};

/// Summary returned after filtering a JSON-RPC `tools/list` `result.tools` array.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FilterStats {
    pub total_before: usize,
    pub total_after: usize,
    pub pruned_count: usize,
    pub pruned_tools: Vec<String>,
    pub estimated_tokens_saved: usize,
}

/// Stateless helper namespace for MCP `tools/list` projection and live `tools/call` pass-through.
pub struct McpToolFilter;

impl McpToolFilter {
    /// Returns `true` ONLY when:
    /// 1. Economy config has `enabled = true`, `tool_prune != Off`, and `shadow == false`.
    /// 2. `tool_name` is NOT in [`super::PROTECTED_TOOLS`] or `role_pinned_tools`.
    /// 3. `tool_prune_applied` has a row for `(repo_key, scope_target, role, tool_name)` with `status = 'applied'`.
    pub fn should_hide_in_tools_list(
        store: &ContextStore,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        tool_name: &str,
        role_pinned_tools: &HashSet<&str>,
    ) -> bool {
        let Ok(cfg) = EconomyConfigStore::new(store.clone()).resolve(Some(repo_key), None) else {
            return false;
        };
        Self::should_hide_in_tools_list_with_config(
            store,
            repo_key,
            scope_target,
            role,
            tool_name,
            &cfg,
            role_pinned_tools,
        )
    }

    /// Config-explicit variant of [`Self::should_hide_in_tools_list`].
    pub fn should_hide_in_tools_list_with_config(
        store: &ContextStore,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        tool_name: &str,
        cfg: &EconomyConfig,
        role_pinned_tools: &HashSet<&str>,
    ) -> bool {
        if !cfg.enabled || cfg.tool_prune == ToolPruneMode::Off || cfg.shadow {
            return false;
        }
        let trimmed = tool_name.trim();
        if trimmed.is_empty()
            || is_protected_tool(trimmed)
            || role_pinned_tools.contains(trimmed)
        {
            return false;
        }
        is_item_applied(store, repo_key, scope_target, role, trimmed).unwrap_or(false)
    }

    /// Observe all tools in `tools_array` into `tool_prune_evidence` and omit settled applied tools.
    pub fn filter_tools_list_json(
        store: &ContextStore,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        tools_array: &mut Vec<Value>,
        role_pinned_tools: &HashSet<&str>,
    ) -> Result<FilterStats> {
        let cfg = EconomyConfigStore::new(store.clone()).resolve(Some(repo_key), None)?;
        Self::filter_tools_list_json_with_config(
            store,
            repo_key,
            scope_target,
            role,
            tools_array,
            &cfg,
            role_pinned_tools,
        )
    }

    /// Config-explicit variant of [`Self::filter_tools_list_json`].
    pub fn filter_tools_list_json_with_config(
        store: &ContextStore,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        tools_array: &mut Vec<Value>,
        cfg: &EconomyConfig,
        role_pinned_tools: &HashSet<&str>,
    ) -> Result<FilterStats> {
        let total_before = tools_array.len();
        let mut catalog = BTreeMap::new();
        for tool in tools_array.iter() {
            if let Some(name) = tool.get("name").and_then(Value::as_str) {
                let desc = tool
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                catalog.insert(name.to_string(), desc);
            }
        }
        ToolPruneStore::new(store.clone()).observe_catalog(
            repo_key,
            scope_target,
            role,
            &catalog,
        )?;

        let applied_set = load_applied_set(store, repo_key, scope_target, role)?;
        let active_filtering =
            cfg.enabled && cfg.tool_prune != ToolPruneMode::Off && !cfg.shadow;

        let mut kept = Vec::with_capacity(total_before);
        let mut pruned_tools = Vec::new();
        let mut estimated_tokens_saved = 0usize;

        for tool in tools_array.drain(..) {
            let name = tool
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let should_hide = active_filtering
                && !name.is_empty()
                && !is_protected_tool(name)
                && !role_pinned_tools.contains(name)
                && applied_set.contains(name);

            if should_hide {
                let serialized = serde_json::to_string(&tool).unwrap_or_default();
                estimated_tokens_saved =
                    estimated_tokens_saved.saturating_add(estimate_tokens(&serialized));
                pruned_tools.push(name.to_string());
            } else {
                kept.push(tool);
            }
        }
        *tools_array = kept;

        let total_after = tools_array.len();
        Ok(FilterStats {
            total_before,
            total_after,
            pruned_count: pruned_tools.len(),
            pruned_tools,
            estimated_tokens_saved,
        })
    }

    /// Live `tools/call` pass-through hook: records repo activity, updates usage evidence,
    /// and auto-unprunes (`'applied' -> 'kept'`) if the invoked tool was previously pruned.
    pub fn on_mcp_tool_call(
        store: &ContextStore,
        repo_key: &str,
        scope_target: &str,
        role: &str,
        tool_name: &str,
        now_secs: i64,
    ) -> Result<bool> {
        record_repo_activity(store, repo_key, scope_target, now_secs)?;
        ToolPruneStore::new(store.clone()).record_tool_used_and_auto_unprune(
            repo_key,
            scope_target,
            role,
            tool_name,
            now_secs,
        )
    }
}

fn is_item_applied(
    store: &ContextStore,
    repo_key: &str,
    scope_target: &str,
    role: &str,
    item_name: &str,
) -> Result<bool> {
    store.with_conn(|conn| {
        let count: i64 = conn.query_row(
            "SELECT COUNT(1) FROM tool_prune_applied
             WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3
               AND item_name = ?4 AND status = 'applied'",
            params![repo_key, scope_target, role, item_name],
            |r| r.get(0),
        )?;
        Ok(count > 0)
    })
}

fn load_applied_set(
    store: &ContextStore,
    repo_key: &str,
    scope_target: &str,
    role: &str,
) -> Result<HashSet<String>> {
    store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT item_name FROM tool_prune_applied
             WHERE repo_key = ?1 AND scope_target = ?2 AND role = ?3 AND status = 'applied'",
        )?;
        let mut rows = stmt.query(params![repo_key, scope_target, role])?;
        let mut set = HashSet::new();
        while let Some(r) = rows.next()? {
            set.insert(r.get::<_, String>(0)?);
        }
        Ok(set)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::economy_config::last_repo_activity;
    use serde_json::json;

    #[test]
    fn mcp_tools_list_filter_respects_protected_role_pinned_and_auto_unprune() {
        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store.clone());
        let cfg = EconomyConfig::default();

        // Mark three tools as applied (including a protected one and a role-pinned one).
        for name in ["unused_tool", "bash", "role_pinned_tool"] {
            prune
                .mark_applied("repo1", "kite-dispatch", "reviewer", "mcp", name, 100)
                .unwrap();
        }

        let mut tools = vec![
            json!({"name": "bash", "description": "Shell execution tool"}),
            json!({"name": "role_pinned_tool", "description": "Pinned for reviewer"}),
            json!({"name": "unused_tool", "description": "Rarely used integration tool with a long schema description"}),
        ];
        let mut pinned = HashSet::new();
        pinned.insert("role_pinned_tool");

        let stats = McpToolFilter::filter_tools_list_json_with_config(
            &store,
            "repo1",
            "kite-dispatch",
            "reviewer",
            &mut tools,
            &cfg,
            &pinned,
        )
        .unwrap();

        assert_eq!(stats.total_before, 3);
        assert_eq!(stats.total_after, 2);
        assert_eq!(stats.pruned_count, 1);
        assert_eq!(stats.pruned_tools, vec!["unused_tool"]);
        assert!(stats.estimated_tokens_saved > 0);
        assert!(!McpToolFilter::should_hide_in_tools_list_with_config(
            &store,
            "repo1",
            "kite-dispatch",
            "reviewer",
            "bash",
            &cfg,
            &pinned
        ));
        assert!(!McpToolFilter::should_hide_in_tools_list_with_config(
            &store,
            "repo1",
            "kite-dispatch",
            "reviewer",
            "role_pinned_tool",
            &cfg,
            &pinned
        ));

        // Shadow mode never hides tools.
        let mut shadow_cfg = cfg.clone();
        shadow_cfg.shadow = true;
        assert!(!McpToolFilter::should_hide_in_tools_list_with_config(
            &store,
            "repo1",
            "kite-dispatch",
            "reviewer",
            "unused_tool",
            &shadow_cfg,
            &pinned
        ));

        // Live tools/call auto-unprunes `unused_tool` and records repo activity.
        let unpruned = McpToolFilter::on_mcp_tool_call(
            &store,
            "repo1",
            "kite-dispatch",
            "reviewer",
            "unused_tool",
            500,
        )
        .unwrap();
        assert!(unpruned);
        assert_eq!(
            last_repo_activity(&store, "repo1", "kite-dispatch").unwrap(),
            Some(500)
        );
        assert!(!McpToolFilter::should_hide_in_tools_list_with_config(
            &store,
            "repo1",
            "kite-dispatch",
            "reviewer",
            "unused_tool",
            &cfg,
            &pinned
        ));
        let kept = prune.list_kept("repo1", "kite-dispatch", "reviewer").unwrap();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].item_name, "unused_tool");
    }
}
