use serde_json::{json, Value};

pub(super) fn service_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "kite_memory",
            "description": "Read, add, search, forget facts, or manage topic markdown notes in agent memory (MEMORY.md / memory/<topic>.md), shared user.txt, or shared SQLite/FTS5 unified project & personal memory (target='project').",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "read",
                            "add",
                            "search",
                            "forget_fact",
                            "write_topic",
                            "list_topics",
                            "list_learned",
                            "save_observation",
                            "update_observation",
                            "delete_observation",
                            "search_project",
                            "get_observation",
                            "project_context",
                            "current_project",
                            "timeline",
                            "list_projects",
                            "list_conflicts",
                            "pending_judgments",
                            "search_prompts",
                            "suggest_topic_key",
                            "doctor",
                            "relate",
                            "judge",
                            "judge_many",
                            "compare",
                            "pin",
                            "review_queue",
                            "mark_reviewed",
                            "consolidate",
                            "merge_projects",
                            "capture_passive",
                            "save_prompt",
                            "session_start",
                            "session_summary",
                            "session_end",
                            "session_finalize",
                            "git_sync_export",
                            "git_sync_import"
                        ],
                        "description": "Memory operation."
                    },
                    "target": {
                        "type": "string",
                        "enum": ["agent", "user", "project"],
                        "default": "agent",
                        "description": "Memory target: 'agent' (caller memory), 'user' (shared user.txt), or 'project' (shared unified SQLite/FTS5 memory)."
                    },
                    "text": {
                        "type": "string",
                        "description": "Fact or note to append (for action='add') or topic markdown body (for action='write_topic')."
                    },
                    "query": {
                        "type": "string",
                        "description": "Search query (for action='search', 'search_project', or 'search_prompts') or fact query to forget (for action='forget_fact')."
                    },
                    "slug": {
                        "type": "string",
                        "description": "Topic slug for memory/<slug>.md (for action='write_topic')."
                    },
                    "content": {
                        "type": "string",
                        "description": "Topic markdown content, observation body, prompt content, passive capture source text, consolidation body, or session summary."
                    },
                    "agent_id": {
                        "type": "string",
                        "description": "Optional agent ID (defaults to caller KITE_AGENT_ID)."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "description": "Maximum matching lines, observations, prompts, judgments, or learned entries to return."
                    },
                    "project_key": {
                        "type": "string",
                        "description": "Canonical project key (defaults to authorized workspace directory slug)."
                    },
                    "cwd": {
                        "type": "string",
                        "description": "Workspace directory path for canonical project resolution, auto-creation, or git chunk sync."
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["project", "personal", "global"],
                        "description": "Memory scope for saving, updating, consolidating, or filtering observations."
                    },
                    "all_projects": {
                        "type": "boolean",
                        "description": "Search or inspect across all projects (for search_project, list_conflicts, pending_judgments, search_prompts, doctor)."
                    },
                    "match_mode": {
                        "type": "string",
                        "enum": ["all", "any"],
                        "description": "FTS5 token matching mode for action='search_project'."
                    },
                    "status": {
                        "type": "string",
                        "description": "Observation status filter or update value (active, needs_review, superseded, parked)."
                    },
                    "include_personal": {
                        "type": "boolean",
                        "description": "Merge personal scope preferences into action='project_context'."
                    },
                    "title": {
                        "type": "string",
                        "description": "Observation, consolidation, or session title."
                    },
                    "obs_type": {
                        "type": "string",
                        "description": "Observation type (e.g. architecture, decision, lesson, bugfix, pattern, config, preference, odd_state, note)."
                    },
                    "topic_key": {
                        "type": "string",
                        "description": "Stable topic key for versioned observation upsert."
                    },
                    "source_ref": {
                        "type": "string",
                        "description": "Optional source file path or reference URI."
                    },
                    "capture_prompt": {
                        "type": "string",
                        "description": "Optional triggering prompt text to archive alongside action='save_observation'."
                    },
                    "project_choice_reason": {
                        "type": "string",
                        "description": "Explicit disambiguation reason when saving with a recovery_token."
                    },
                    "recovery_token": {
                        "type": "string",
                        "description": "Short-lived disambiguation token returned by action='current_project' on multi-repo parent directories."
                    },
                    "source_id": {
                        "type": "integer",
                        "description": "Source observation ID (for action='relate')."
                    },
                    "target_id": {
                        "type": "integer",
                        "description": "Target observation ID (for action='relate')."
                    },
                    "id_a": {
                        "type": "integer",
                        "description": "First observation ID (for action='compare')."
                    },
                    "id_b": {
                        "type": "integer",
                        "description": "Second observation ID (for action='compare')."
                    },
                    "relation": {
                        "type": "string",
                        "enum": ["supersedes", "fixes", "conflicts_with", "compatible", "related", "scoped", "not_conflict"],
                        "description": "Knowledge graph relation kind (for action='relate', 'judge', 'judge_many', or 'compare')."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Rationale for the relation or judgment."
                    },
                    "reasoning": {
                        "type": "string",
                        "description": "Detailed comparison rationale (for action='compare')."
                    },
                    "evidence": {
                        "type": "string",
                        "description": "Supporting evidence for the relation or judgment."
                    },
                    "confidence": {
                        "type": "number",
                        "description": "Confidence score in [0.0, 1.0] (for action='relate', 'judge', or 'compare')."
                    },
                    "judgment_id": {
                        "type": "string",
                        "description": "Pending relation numeric ID or sync_id ('rel-...') for action='judge'."
                    },
                    "judgments": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Batch of pending judgment payloads for action='judge_many'."
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional model provenance identifier (for action='judge' or 'compare')."
                    },
                    "actor": {
                        "type": "string",
                        "description": "Optional actor label recording a relation judgment or comparison."
                    },
                    "id": {
                        "type": "integer",
                        "description": "Observation ID (for action='get_observation', 'update_observation', 'delete_observation', 'timeline', 'pin', or 'mark_reviewed')."
                    },
                    "before": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 100,
                        "description": "Number of preceding chronological observations for action='timeline'."
                    },
                    "after": {
                        "type": "integer",
                        "minimum": 0,
                        "maximum": 100,
                        "description": "Number of following chronological observations for action='timeline'."
                    },
                    "pinned": {
                        "type": "boolean",
                        "description": "Whether the observation is pinned in project memory."
                    },
                    "include_superseded": {
                        "type": "boolean",
                        "description": "Include superseded observations (for action='search_project')."
                    },
                    "max_chars": {
                        "type": "integer",
                        "description": "Character budget for action='project_context'."
                    },
                    "source_ids": {
                        "type": "array",
                        "items": { "type": "integer" },
                        "description": "Observation IDs to merge into one survivor (for action='consolidate')."
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "Execute consolidation when true with matching fingerprint; preview-only when false (for action='consolidate')."
                    },
                    "fingerprint": {
                        "type": "string",
                        "description": "SHA-256 preview fingerprint required when confirm=true (for action='consolidate')."
                    },
                    "from_keys": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Source project keys to merge into to_key (for action='merge_projects')."
                    },
                    "to_key": {
                        "type": "string",
                        "description": "Target project key (for action='merge_projects')."
                    },
                    "source": {
                        "type": "string",
                        "description": "Source label for action='capture_passive'."
                    },
                    "role": {
                        "type": "string",
                        "description": "Prompt speaker role for action='save_prompt' (defaults to 'user')."
                    },
                    "summary": {
                        "type": "string",
                        "description": "Session summary text for action='session_summary', 'session_end', or 'session_finalize'."
                    },
                    "session_id": {
                        "type": "string",
                        "description": "Session identifier for session lifecycle, prompt capture, consolidation, or observations."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_skill",
            "description": "Progressive-disclosure procedural skills engine: list compact skill summaries, load full skill markdown on demand (action='view'), autonomously create/patch agent-owned skills with static guard + SHA-256 ledger tracking, archive stale skills, inspect history, or roll back revisions.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "list",
                            "view",
                            "create",
                            "patch",
                            "archive",
                            "history",
                            "rollback"
                        ],
                        "description": "Skill operation."
                    },
                    "id": {
                        "type": "string",
                        "description": "Skill slug (e.g. 'deploy-check') or linked ref ('workspace:foo', 'global:bar') for view/create/patch/archive/history."
                    },
                    "content": {
                        "type": "string",
                        "description": "Full Markdown skill document (YAML frontmatter + concise steps) for action='create' or 'patch'."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Short rationale recorded in the ledger or pending-write diff for create/patch/archive."
                    },
                    "entry_id": {
                        "type": "string",
                        "description": "Ledger entry ID to revert or restore (for action='rollback')."
                    },
                    "mode": {
                        "type": "string",
                        "enum": ["revert_entry_change", "restore_entry_snapshot"],
                        "description": "Rollback mode (defaults to 'revert_entry_change')."
                    },
                    "agent_id": {
                        "type": "string",
                        "description": "Optional agent ID (defaults to caller KITE_AGENT_ID)."
                    },
                    "actor": {
                        "type": "string",
                        "enum": ["agent", "review"],
                        "description": "Non-user actor attribution for ledger auditing (defaults to 'agent')."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "description": "Maximum ledger entries returned by action='history'."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_agent_items",
            "description": "List, create, update, answer, list work links, or read the monthly work journal for per-agent work items. Supports Item Close Guard (force + force_reason) and snoozing (snooze_preset / snooze_until_unix_ms). Reserve status='needs_you' for macro decisions only (major feature proposals, architectural forks, destructive/push gates, or missing prerequisites)—never for routine tool calls or re-asking delegation permissions. Write all user-facing fields (title, description, question, options) in the builder's preferred language (Spanish by default per AGENTS.md / user.txt).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "create", "update", "answer", "list_work_links", "list_journal"],
                        "description": "Work item operation."
                    },
                    "agent_id": { "type": "string", "description": "Optional agent ID (defaults to caller KITE_AGENT_ID)." },
                    "item_id": { "type": "string", "description": "Work item ID (for update/answer)." },
                    "title": { "type": "string", "description": "Deliverable title (for create/update)." },
                    "description": { "type": "string", "description": "Deliverable summary/details." },
                    "status": {
                        "type": "string",
                        "enum": ["planned", "working", "waiting", "needs_you", "done", "canceled"],
                        "description": "Work item lifecycle status."
                    },
                    "question": { "type": "string", "description": "Decision prompt shown to the builder when status is needs_you." },
                    "options": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Structured quick-reply choices ({ id, label, description, recommended })."
                    },
                    "option_id": { "type": "string", "description": "Selected option ID (for action='answer')." },
                    "answer": { "type": "string", "description": "Answer text (for action='answer')." },
                    "wait_note": { "type": "string", "description": "Note explaining external blocker when waiting." },
                    "linked_thread_id": { "type": "string", "description": "Optional linked thread ID (auto-filled from KITE_ADDRESS on create if omitted)." },
                    "linked_dispatch_id": { "type": "string", "description": "Optional linked subagent/dispatch ID." },
                    "external_url": { "type": "string", "description": "Optional related PR, issue, or external URL." },
                    "expected_version": { "type": "integer", "description": "Optimistic concurrency version." },
                    "force": { "type": "boolean", "description": "Force-close override for Item Close Guard (requires force_reason)." },
                    "force_reason": { "type": "string", "description": "Explicit justification when overriding Item Close Guard." },
                    "snooze_preset": {
                        "type": "string",
                        "enum": ["later", "tomorrow", "monday", "week"],
                        "description": "Snooze preset for a work item."
                    },
                    "snooze_until_unix_ms": { "type": "integer", "description": "Explicit snooze deadline timestamp in unix milliseconds." },
                    "include_closed": { "type": "boolean", "description": "Include closed links when action='list_work_links'." },
                    "month": { "type": "string", "description": "Optional YYYY-MM filter for action='list_journal'." },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "description": "Optional entry cap for action='list_journal'."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_agent_suggest",
            "description": "List, create, update, resolve, delete, or dismiss high-signal proactive suggestions for an agent. Silence by default: only propose significant, role-aligned work (max 1-2 per run, 5 active pending max; low-impact items and semantically equivalent topics are filtered/merged server-side). Keep title and summary simplified and behavior-focused (plain language, no file paths or code internals); put technical evidence and affected files in technical_details and the executable spec in ask. Use update/resolve/delete for self-maintenance without adding to user dismissed_titles; use dismiss only for user rejections. Write user-facing fields (title, summary, why, ask) in the builder's preferred language.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "create", "update", "resolve", "delete", "dismiss"],
                        "description": "Suggestion operation: list, create, update, resolve, delete (agent self-maintenance without suppressing title), or dismiss (user rejection)."
                    },
                    "agent_id": { "type": "string", "description": "Optional agent ID (defaults to caller KITE_AGENT_ID)." },
                    "suggestion_id": { "type": "string", "description": "Suggestion ID (for update, resolve, delete, or dismiss)." },
                    "title": { "type": "string", "description": "Short outcome-focused title (required for create; optional non-empty for update)." },
                    "summary": { "type": "string", "description": "Simplified 1-2 sentence behavioral summary for the card face (what improves for the builder, without file paths or code jargon)." },
                    "technical_details": { "type": "string", "description": "Deep technical evidence, affected modules/paths, and architectural constraints (shown only in Detail view)." },
                    "why": { "type": "string", "description": "Optional rationale fallback when technical_details/summary are omitted." },
                    "ask": { "type": "string", "description": "Detailed technical specification / kickoff prompt to execute if accepted." },
                    "impact": {
                        "type": "string",
                        "enum": ["high", "medium"],
                        "description": "Material significance level (high or medium). Do not submit low-impact or granular findings—stay silent with HEARTBEAT_OK instead."
                    },
                    "link": { "type": "string", "description": "Optional related URL or path shown in Detail view (pass empty string or null on update to clear)." }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_routine",
            "description": "List, create (interval, cron, event, or one-shot wait), toggle, run, manage KV notepad, or watch/list/pause PR watches for scheduled agent routines (requires allowAgentScheduling).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "list",
                            "create",
                            "toggle",
                            "run",
                            "notepad_get",
                            "notepad_set",
                            "notepad_delete",
                            "notepad_list",
                            "watch_pr",
                            "list_pr_watches",
                            "pause_pr_watch"
                        ],
                        "description": "Routine, KV notepad, or PR watch operation."
                    },
                    "agent_id": {
                        "type": "string",
                        "description": "Optional agent ID (defaults to caller KITE_AGENT_ID)."
                    },
                    "routine_id": {
                        "type": "string",
                        "description": "Routine ID (for toggle/run/notepad_*)."
                    },
                    "name": {
                        "type": "string",
                        "description": "Routine name (for create)."
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Routine prompt (for create)."
                    },
                    "cadence_seconds": {
                        "type": "integer",
                        "minimum": 60,
                        "description": "Interval cadence in seconds (for create)."
                    },
                    "cron_expr": {
                        "type": "string",
                        "description": "Cron expression creating a cron cadence instead of interval (for create)."
                    },
                    "event_kind": {
                        "type": "string",
                        "description": "Event trigger kind (for create: on_git_commit, on_branch_change, on_task_state_change, on_teammate_message, on_routine_complete, on_session_open, on_github_pr_review_requested, on_github_ci_failed, on_github_pr_merged, on_github_issue_opened)."
                    },
                    "once": {
                        "type": "boolean",
                        "description": "One-shot wait routine that auto-disables after firing once (for create)."
                    },
                    "deadline_unix_ms": {
                        "type": "integer",
                        "description": "Optional expiration timestamp in unix milliseconds, max 360 days (for create)."
                    },
                    "linked_item_id": {
                        "type": "string",
                        "description": "Optional work item ID linked to this routine/wait or PR watch."
                    },
                    "precheck_command": {
                        "type": "string",
                        "description": "Optional shell precheck command evaluated before launching (for create)."
                    },
                    "precheck_expect": {
                        "type": "string",
                        "enum": ["zero", "nonzero"],
                        "description": "Expected precheck exit status (for create)."
                    },
                    "routine_mode": {
                        "type": "string",
                        "enum": ["standard", "look_around", "watch_pr", "safe_background"],
                        "description": "Optional routine execution mode (for create)."
                    },
                    "workspace_id": {
                        "type": "string",
                        "description": "Optional workspace ID (for create)."
                    },
                    "node_id": {
                        "type": "string",
                        "description": "Optional paired remote node ID to schedule and execute this routine on an always-on host (for create; omit for local)."
                    },
                    "enabled": {
                        "type": "boolean",
                        "description": "Target enabled state (for toggle)."
                    },
                    "key": {
                        "type": "string",
                        "description": "Notepad key name (for notepad_get/notepad_set/notepad_delete)."
                    },
                    "value": {
                        "type": "string",
                        "description": "Notepad string value (up to 16 KB/key, 64 KB/routine, for notepad_set)."
                    },
                    "pr_subject": {
                        "type": "string",
                        "description": "PR subject in owner/repo#123 format (for watch_pr)."
                    },
                    "pr_url": {
                        "type": "string",
                        "description": "Optional PR URL (for watch_pr)."
                    },
                    "watch_id": {
                        "type": "string",
                        "description": "PR watch ID (for pause_pr_watch)."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Optional pause reason (for pause_pr_watch)."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_campaign",
            "description": "Create, update, draft from roadmap, manage focuses, request launch approval, start, pause, resume, approve proposals, accept/reject slices, or inspect digest/slices for autonomous Evolution Campaigns.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "list",
                            "status",
                            "create",
                            "update",
                            "upsert_focus",
                            "remove_focus",
                            "draft_from_roadmap",
                            "request_launch",
                            "start",
                            "pause",
                            "resume",
                            "approve_proposal",
                            "accept_slice",
                            "accept_all_ready",
                            "reject_slice",
                            "list_slices",
                            "digest"
                        ],
                        "description": "Campaign action to execute."
                    },
                    "campaign_id": {
                        "type": "string",
                        "description": "Target campaign ID."
                    },
                    "slice_id": {
                        "type": "string",
                        "description": "Target slice ID (for approve_proposal/accept_slice/reject_slice)."
                    },
                    "focus_id": {
                        "type": "string",
                        "description": "Target focus ID (for remove_focus)."
                    },
                    "agent_id": {
                        "type": "string",
                        "description": "Optional owner agent ID."
                    },
                    "workspace_id": {
                        "type": "string",
                        "description": "Optional workspace ID (for create/update/draft_from_roadmap)."
                    },
                    "node_id": {
                        "type": "string",
                        "description": "Optional paired remote node ID to execute this campaign on an always-on host (for create/update; omit or null for local)."
                    },
                    "name": {
                        "type": "string",
                        "description": "Campaign name (for create/update)."
                    },
                    "goal": {
                        "type": "string",
                        "description": "High-level campaign goal (for create/update)."
                    },
                    "execution_mode": {
                        "type": "string",
                        "enum": ["autonomous", "propose_first"],
                        "description": "Execution mode (for create/update/draft_from_roadmap)."
                    },
                    "debate_mode": {
                        "type": "string",
                        "enum": ["adaptive", "always", "skip"],
                        "description": "Pre-build blind debate mode (default adaptive)."
                    },
                    "require_visual_pair": {
                        "type": "boolean",
                        "description": "Whether UI slices require before/after screenshot pairs (default false)."
                    },
                    "maxRefinementPasses": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 5,
                        "description": "Maximum iterative refinement passes per slice (1-5, default 3)."
                    },
                    "focuses": {
                        "type": "array",
                        "description": "Optional Focus Charter array (auto-synthesized from goal/name when omitted on create)."
                    },
                    "focus": {
                        "type": "object",
                        "description": "Focus Charter object (for upsert_focus)."
                    },
                    "module_slug": {
                        "type": "string",
                        "description": "Optional Roadmap module slug (for draft_from_roadmap)."
                    },
                    "request_approval": {
                        "type": "boolean",
                        "description": "Whether draft_from_roadmap should also create a Needs You launch approval item."
                    },
                    "message": {
                        "type": "string",
                        "description": "Optional summary/message for request_launch."
                    },
                    "auto_start": {
                        "type": "boolean",
                        "description": "Whether approve_proposal or draft_from_roadmap should immediately start the campaign."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Optional rejection reason (for reject_slice)."
                    },
                    "add_quota_budget_percent": {
                        "type": "number",
                        "description": "Optional extra weekly quota budget % to grant on resume."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_teammate",
            "description": "List teammates, send direct messages (agent:<uuid>), or delegate child threads (requires allowAgentMessaging).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "send", "delegate"],
                        "description": "Teammate operation."
                    },
                    "target": {
                        "type": "string",
                        "description": "Target teammate agent ID, 'agent:<uuid>', or display name (for send/delegate)."
                    },
                    "message": {
                        "type": "string",
                        "description": "Direct message body (for action='send')."
                    },
                    "watch": {
                        "type": "boolean",
                        "description": "Register a reactive background watch for the recipient teammate's thread (for action='send'; defaults to true for thread-context callers)."
                    },
                    "task": {
                        "type": "string",
                        "description": "Delegated task prompt (for action='delegate')."
                    },
                    "wait": {
                        "type": "boolean",
                        "description": "Wait for delegated thread completion (for action='delegate')."
                    },
                    "timeout_ms": {
                        "type": "integer",
                        "description": "Wait timeout in milliseconds (for action='delegate')."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_tasks",
            "description": "List, inspect, create, update, or transition Kite Tasks issues.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "get", "create", "update", "move_state"]
                    },
                    "id": { "type": "string", "description": "Task identifier or key." },
                    "title": { "type": "string", "description": "Task title." },
                    "description": { "type": "string", "description": "Task markdown body." },
                    "state": { "type": "string", "description": "Workflow state name (e.g. Backlog, Todo, In Progress, Done)." },
                    "priority": { "type": "string", "description": "Priority value (urgent, high, medium, low, none)." },
                    "labels": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Labels attached to the task."
                    },
                    "label": { "type": "string", "description": "Filter label for list." },
                    "limit": { "type": "integer", "description": "Maximum results for list." },
                    "project": { "type": "string", "description": "Project identifier (projectId) to filter list or assign on create/update." },
                    "odd_path": { "type": "string", "description": "Linked ODD specification path (for list filter, create, and update)." },
                    "source_agent": { "type": "string", "description": "Originating agent id or name." },
                    "source_thread_id": { "type": "string", "description": "Originating thread identifier." }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_notes",
            "description": "List, inspect, create, update, or delete Quick Notes & Ideas Inbox entries shared across Desktop, Mobile, and proactive agents (Evolution Architect, Argos). Use to capture voice/chat ideas or link investigated notes to Suggestions/Campaigns.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "get", "create", "update", "delete"]
                    },
                    "id": { "type": "string", "description": "Quick note identifier (e.g. qn-...)." },
                    "title": { "type": "string", "description": "Optional short title (auto-derived from first line if omitted)." },
                    "text": { "type": "string", "description": "Quick note / idea body." },
                    "workspace_id": { "type": "string", "description": "Optional workspace scope id." },
                    "target_agent": { "type": "string", "description": "Optional target agent slug or id (e.g. evolution-architect, argos)." },
                    "status": {
                        "type": "string",
                        "enum": ["open", "investigating", "suggested", "done", "archived"]
                    },
                    "source": {
                        "type": "string",
                        "enum": ["desktop", "mobile", "voice", "agent"]
                    },
                    "linked_suggestion_id": { "type": "string", "description": "Linked agent suggestion id." },
                    "linked_campaign_id": { "type": "string", "description": "Linked Evolution campaign id." },
                    "linked_thread_id": { "type": "string", "description": "Linked investigation thread id." },
                    "agent_feedback": { "type": "string", "description": "Concise 1-2 line outcome or suggestion summary returned by the agent." },
                    "include_archived": { "type": "boolean" },
                    "limit": { "type": "integer" }
                },
                "required": ["action"]
            }
        }),
    ]
}
