pub mod close_guard;
pub mod mutations;
pub mod queries;
pub mod store;
pub mod types;
pub mod work_links;

#[cfg(test)]
mod tests;

pub use close_guard::{
    check_github_pr_is_open_live, check_item_close_guard_at, parse_github_pr_url,
    resolve_live_tool_approval_decision, CloseGuardBlocker, CloseGuardOutcome,
};
pub use mutations::{
    answer_agent_work_item, answer_agent_work_item_at, clear_usage_limit_wait_at,
    clear_usage_limit_wait_for_thread_at, create_agent_work_item, create_agent_work_item_at,
    delete_agent_work_item, delete_agent_work_item_at, record_wait_ended_on_item_at,
    resolve_snooze_preset_until_ms, set_usage_limit_wait_at, set_usage_limit_wait_for_thread_at,
    update_agent_work_item, update_agent_work_item_at,
};
pub use queries::{
    agent_cockpit_summary, agent_cockpit_summary_at, agent_items_rail_summary,
    agent_items_rail_summary_at, build_answer_display_and_meta, build_answer_resume_prompt,
    compute_rail_summary, is_positive_work_item_decision, is_work_item_stale,
    is_work_item_stale_with_runner, list_agent_work_items, list_agent_work_items_at,
    resolve_work_item_decision_label,
};
pub(crate) use queries::{agent_cockpit_summary_sync, list_agent_work_items_sync};
pub(crate) use work_links::list_agent_work_links_sync;
#[cfg(test)]
pub(crate) use store::emit_agent_items_changed;
pub use store::{
    cancel_orphaned_approval_items, cancel_orphaned_approval_items_at, load_items_store_at,
    upsert_sensitive_approval_work_item, upsert_sensitive_approval_work_item_at,
    upsert_sensitive_approval_work_item_at_with_gate_meta,
    upsert_sensitive_approval_work_item_at_with_options,
    upsert_sensitive_approval_work_item_with_gate_meta,
    upsert_sensitive_approval_work_item_with_options,
};
pub use types::{
    AgentItemsRailSummary, AgentWorkItem, AgentWorkItemOption, AgentWorkItemsStore,
    ApprovalGateDecisionMeta, SensitiveApprovalWorkItemRequest, DEFAULT_STALE_DAYS, VALID_STATUSES,
};
pub use work_links::{
    active_work_links_at, complete_work_link_for_subagent, list_agent_work_links,
    list_agent_work_links_at, record_work_link_at, record_work_link_for_subagent_spawn,
    render_active_work_link_note_at, AgentWorkLink,
};
