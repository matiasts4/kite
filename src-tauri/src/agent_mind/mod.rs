pub mod home;
pub mod knowledge;
pub mod learning;
pub mod memory;
pub mod pending_writes;
pub mod review_loop;
pub mod service;
pub mod skills;
pub mod starters;
pub mod types;
pub mod utils;

#[cfg(test)]
mod tests;

pub use home::{
    compute_agent_mind_turn_delta_at, count_completed_turns_for_agent,
    delete_agent_memory_topic_at, forget_memory_fact_at, list_agent_memory_topics_at,
    load_agent_soul_at, read_agent_memory_topic_at, sync_agent_home_metadata_at,
    sync_memory_files_at, validate_topic_slug, write_agent_memory_topic_at, write_agent_soul_at,
    AgentMindDelta, ForgetFactResult, MemoryTopicDocument, MemoryTopicSummary, FIRST_RUN_RULES,
    MAX_MEMORY_TOPICS, MAX_TOPIC_BYTES,
};
pub use knowledge::{
    delete_agent_knowledge_pack, list_agent_knowledge_packs, reindex_agent_knowledge_packs,
    render_knowledge_manifest_at, save_agent_knowledge_pack, search_agent_knowledge_packs,
    search_knowledge_packs_at,
};
pub use learning::{
    emit_agent_learning_updated, extract_reflection_candidates, get_agent_learning_summary_at,
    list_agent_learnings_at, list_agent_learnings_with_workspaces_at,
    record_workspace_prompt_learning, record_workspace_prompt_learning_at,
    render_learned_guardrails_section_at, render_learned_guardrails_section_for_routine,
    review_agent_learning_at, sync_odd_learnings_for_workspace_dir,
    sync_odd_learnings_in_roots_at, AgentLearningRecord, AgentLearningSummary, OddSyncReport,
    MAX_LEARNED_ENTRIES_PER_AGENT, WORKSPACE_LEARNING_DIR,
};
pub use memory::{
    apply_post_turn_reflection, apply_post_turn_reflection_with_context,
    apply_post_turn_reflection_with_context_at, compile_snapshot_envelope_at,
    compile_snapshot_envelope_with_turn_context_at, compile_snapshot_instructions_at,
    compile_snapshot_instructions_with_context_at,
    compile_snapshot_instructions_with_turn_context_at, load_agent_mind_at,
    sync_agent_instructions, write_agent_memory_from_agent_at,
};
pub use pending_writes::{
    approve_pending_write_at, batch_review_pending_writes_at, list_pending_writes_at,
    reject_pending_write_at, stage_pending_write_at, NewPendingMindWrite, PendingMindWrite,
};
pub use service::*;
pub use skills::{
    agent_skills_dir, apply_approved_skill_write_at, archive_skill_at, capture_skill_from_chat_at,
    check_skill_eligibility, create_skill_package_at, discover_available_skills_at,
    drain_skill_index_deltas, list_agent_skills_at, list_archived_skills_at,
    parse_skill_frontmatter, patch_skill_package_at, peek_skill_index_deltas,
    peek_thread_viewed_skills, push_skill_index_delta, read_linked_skill_content, record_skill_friction_at,
    record_thread_skill_viewed, restore_archived_skill_at, rollback_skill_ledger_entry_at,
    run_agent_skill_curator_at, set_skill_flags_at, take_thread_viewed_skills, view_skill_at,
    SkillWriteOutcome,
};
pub use types::*;
pub use utils::{agents_root, get_agent_home_dir};
