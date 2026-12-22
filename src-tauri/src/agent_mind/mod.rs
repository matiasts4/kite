pub mod calibration;
pub mod consolidation;
pub mod first_run;
pub mod home;
pub mod intent_backlog;
pub mod journal;
pub mod knowledge;
pub mod learning;
pub mod memory;
pub mod pending_writes;
pub mod readd_guard;
pub mod review_loop;
pub mod runtime_contract;
pub mod service;
pub mod skills;
pub mod starters;
pub mod types;
pub mod utils;

#[cfg(test)]
mod home_tests;
#[cfg(test)]
mod tests;

pub use calibration::{
    agent_calibration_path, default_agent_calibration_for_template,
    default_global_calibration_markdown, format_calibration_prompt_section_at,
    global_calibration_path, read_agent_calibration_at, read_calibration_bundle_at,
    read_global_calibration_at, save_agent_calibration, save_agent_calibration_at,
    save_global_calibration, save_global_calibration_at, AgentCalibrationBundle,
    CALIBRATION_FILENAME, CALIBRATION_LAYER_CHAR_BUDGET, CALIBRATION_PROMPT_MAX_CHARS,
};
pub use consolidation::{
    consolidate_agent_memory_at, load_consolidation_state_at, should_run_nightly_consolidation_at,
    ConsolidationState, MemoryConsolidationReport, NIGHTLY_CONSOLIDATION_INTERVAL_MS,
};
pub use first_run::{
    mark_setup_notes_completed_at, read_setup_notes_at, render_first_run_onboarding_section_at,
    write_setup_notes_at, SetupNotesRecord, SETUP_NOTES_FILENAME,
};
pub use home::{
    compute_agent_mind_turn_delta_at, count_completed_turns_for_agent,
    delete_agent_memory_topic_at, forget_memory_fact_at, list_agent_memory_topics_at,
    load_agent_soul_at, read_agent_memory_topic_at, shared_user_markdown_path,
    sync_agent_home_metadata_at, sync_memory_files_at, sync_shared_user_files_at,
    validate_topic_slug, write_agent_memory_topic_at, write_agent_soul_at,
    write_agent_soul_from_agent_at, AgentMindDelta, ForgetFactResult, MemoryTopicDocument,
    MemoryTopicSummary, FIRST_RUN_RULES, MAX_MEMORY_TOPICS, MAX_TOPIC_BYTES,
};
pub use intent_backlog::{
    apply_steering_boost_at, classify_intent_route, compute_intent_score,
    dismiss_intent_backlog_item_at, is_theme_dismissed_at, load_intent_backlog_at,
    render_intent_backlog_section_at, route_intent_backlog_item_at,
    seed_intent_backlog_from_workspace_at, upsert_intent_backlog_item_at, DismissedThemeRecord,
    IntentBacklogItem, IntentBacklogStore, IntentRoute, IntentRoutingOutcome, NewIntentInput,
    RepoSignalBundle, UpsertIntentOutcome,
};
pub use journal::{
    append_work_item_journal_entry_at, list_agent_journal_entries, list_agent_journal_entries_at,
    AgentJournalEntry,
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
    compile_snapshot_instructions_with_turn_context_at, is_routine_boilerplate_line,
    is_routine_boilerplate_text, load_agent_mind_at, strip_routine_boilerplate,
    sync_agent_instructions, write_agent_memory_from_agent_at,
};
pub use pending_writes::{
    approve_pending_write_at, batch_review_pending_writes_at, list_auto_applied_writes_at,
    list_pending_writes_at, record_auto_applied_write_at, reject_pending_write_at,
    stage_pending_write_at, undo_auto_applied_write_at, AutoAppliedMindWriteRecord,
    NewAutoAppliedMindWrite, NewPendingMindWrite, PendingMindWrite,
};
pub use readd_guard::{
    filter_readded_lines_at, normalize_fact_line, record_agent_memory_editor_save,
    record_forgotten_lines_at, record_owner_memory_edit_at, RemovedFactRecord,
    MAX_REMOVED_FACT_RECORDS, MEMORY_REMOVALS_FILENAME,
};
pub use service::*;
pub use skills::{
    agent_skills_dir, apply_approved_skill_write_at, archive_skill_at, capture_skill_from_chat_at,
    check_skill_eligibility, compute_skill_health_report_at, compute_skill_hit_rate,
    create_skill_package_at, discover_available_skills_at, draft_skill_patch_from_failure_at,
    drain_skill_index_deltas, list_agent_skills_at, list_archived_skills_at,
    parse_skill_frontmatter, patch_skill_package_at, peek_skill_index_deltas,
    peek_thread_viewed_skills, push_skill_index_delta, read_linked_skill_content,
    record_skill_friction_at, record_skills_used_at, record_thread_skill_viewed,
    restore_archived_skill_at, rollback_skill_ledger_entry_at, run_agent_skill_curator_at,
    set_skill_flags_at, take_thread_viewed_skills, view_skill_at, SkillHealthEntry,
    SkillWriteOutcome, SKILL_UNUSED_STALE_WINDOW_MS,
};
pub use types::*;
pub use utils::{agents_root, get_agent_home_dir};
