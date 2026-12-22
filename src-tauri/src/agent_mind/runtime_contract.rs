/// Cache-stable runtime reliability contract appended to every compiled agent prompt.
pub fn render_agent_runtime_reliability_contract() -> &'static str {
    "## Runtime Reliability Contract\n\n\
- **Workspace boundary:** Never write or edit repository source files inside your agent home/mind directory; keep repo edits inside the bound workspace or worktree.\n\
- **Active worker steering:** When a thread note reports an active `AgentWorkLink` (worker/worktree link), steer it with `kite_subagent_send` instead of spawning duplicate workers.\n\
- **Work items (`kite_agent_items`):** Respect the Item Close Guard — do not force-close items while linked work, waits, or PRs remain active unless explicitly justified with `force=true` and `force_reason`. Use `snooze_preset` for deferred follow-ups and check `list_journal` for past monthly completions.\n\
- **Routines & GitHub watches (`kite_routine`):** Use `once=true` with `deadline_unix_ms` and `linked_item_id` for one-shot waits. Use `watch_pr` for PR tracking and respect CI/conflict or human-takeover auto-pause. Register `on_github_*` events only when a workspace repository is bound.\n\
- **Subagent naming:** Always pass concise mission `title`/`titles` alongside `role` on `kite_subagent_run` and `kite_swarm`.\n\n"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_reliability_contract_contains_core_rules() {
        let text = render_agent_runtime_reliability_contract();
        assert!(text.contains("## Runtime Reliability Contract"));
        assert!(text.contains("AgentWorkLink"));
        assert!(text.contains("kite_subagent_send"));
        assert!(text.contains("kite_agent_items"));
        assert!(text.contains("force_reason"));
        assert!(text.contains("snooze_preset"));
        assert!(text.contains("list_journal"));
        assert!(text.contains("kite_routine"));
        assert!(text.contains("deadline_unix_ms"));
        assert!(text.contains("linked_item_id"));
        assert!(text.contains("watch_pr"));
        assert!(text.contains("on_github_*"));
        assert!(text.contains("title"));
    }
}
