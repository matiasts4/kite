mod context;
mod policy;
mod subsets;

pub use context::{McpCallContext, ToolPermissions};
pub(crate) use context::{default_kite_sqlite_paths, load_thread_context_from_sqlite};
#[cfg(test)]
#[allow(unused_imports)]
pub(crate) use context::{
    canonicalize_or_lexical, lexical_normalize_path, load_agent_metadata_from_sqlite,
    lookup_workspace_place_in_sqlite, open_kite_sqlite_readonly, parse_tool_policies_env,
    push_unique_root,
};
pub(crate) use policy::{default_audit_db_path, record_mcp_policy_denial_with_thread_at};
pub(crate) use subsets::{
    effective_tool_subset_with_kind, is_mutating_project_memory_action, is_project_memory_action,
    is_readonly_memory_allowed_action, is_readonly_skill_allowed_action,
    is_readonly_swarm_allowed_action, resolve_mcp_prune_repo_key, resolve_mcp_prune_role,
};
#[cfg(test)]
#[allow(unused_imports)]
pub(crate) use subsets::EffectiveToolSubset;
pub use subsets::{tool_definitions_for_context, tool_subset_for_role};
#[cfg(test)]
#[allow(unused_imports)]
pub use subsets::{
    strip_schema_compat_keywords, tool_definitions_for, tool_definitions_for_with_options,
    LEARNING_CURATOR_ROLE_TOOLS, READ_ONLY_ROLE_TOOLS,
};
