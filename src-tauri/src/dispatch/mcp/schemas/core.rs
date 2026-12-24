use super::super::DEFAULT_TIMEOUT_MS;
use serde_json::{json, Value};

pub(super) fn core_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "kite_subagent_run",
            "description": "Spawn one or more subagents in Thread Mode via Kite's configured Subagents stack (or an explicit provider/model) and optionally wait for their final responses.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "task": {
                        "type": "string",
                        "description": "Task prompt for a single subagent (or shared prompt when n > 1; max 64000 chars)."
                    },
                    "tasks": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Multiple distinct task prompts to spawn in parallel (1..8 subagents; max 64000 chars per task)."
                    },
                    "n": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 8,
                        "description": "Number of parallel subagent instances to spawn (1..8)."
                    },
                    "title": {
                        "type": "string",
                        "description": "Optional concise 2-6 word mission title describing what this subagent will do (e.g. 'Fix draft tab spinner', 'Audit IPC schemas'). When omitted, derived automatically from the task."
                    },
                    "titles": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional per-task mission titles aligned 1:1 with `tasks[]` when spawning parallel subagents."
                    },
                    "role": {
                        "type": "string",
                        "description": "Execution role profile slug (e.g. 'tracker', 'hunter', 'sentinel', 'frontend', 'backend', 'debugger', 'tester', 'security', 'scout', 'browser') or a custom role name."
                    },
                    "provider": {
                        "type": "string",
                        "description": "Optional target thread provider. Omit to use the configured Settings -> Subagents default/stack."
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional target model ID. Omit to use the configured default/lightweight model tier."
                    },
                    "effort": {
                        "type": "string",
                        "description": "Optional reasoning effort level (minimal, low, medium, high, xhigh, max, ultra)."
                    },
                    "workspace": {
                        "type": "string",
                        "enum": ["inherit", "share", "branch", "worktree"],
                        "description": "Workspace isolation mode ('inherit' shares current workspace; 'share'/'worktree'/'branch' creates an isolated git worktree)."
                    },
                    "workspace_path": {
                        "type": "string",
                        "description": "Optional explicit workspace directory path override (normally inherited automatically from the parent thread or workspace; never pass a plugin directory)."
                    },
                    "host": {
                        "type": "string",
                        "description": "Optional execution host: omit or pass 'local' for local execution, or pass a paired remote node ID or unique name (e.g. 'vps') to run the subagent directly on that remote node without leaking local filesystem paths."
                    },
                    "wait": {
                        "type": "boolean",
                        "default": true,
                        "description": "Wait for spawned subagent(s) to finish and return their final output (default: true)."
                    },
                    "timeout_ms": {
                        "type": "integer",
                        "default": DEFAULT_TIMEOUT_MS,
                        "description": "Maximum wait timeout in milliseconds (default: 120000, max: 150000)."
                    },
                    "override_stack": {
                        "type": "boolean",
                        "description": "Allow an explicit user-requested provider/model outside the curated stack under 'ask' policy."
                    },
                    "parent_thread_id": {
                        "type": "string",
                        "description": "Optional parent thread ID or 'thread:<id>' override."
                    }
                }
            }
        }),
        json!({
            "name": "kite_subagent_send",
            "description": "Send a follow-up task or steering message to an existing subagent thread and optionally wait for its updated response.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "Target subagent thread address ('thread:<id>' or bare '<id>')."
                    },
                    "message": {
                        "type": "string",
                        "description": "Follow-up task or message to deliver to the subagent thread (max 64000 chars)."
                    },
                    "wait": {
                        "type": "boolean",
                        "default": true,
                        "description": "Wait for the follow-up turn to settle and return the subagent's response (default: true)."
                    },
                    "timeout_ms": {
                        "type": "integer",
                        "default": DEFAULT_TIMEOUT_MS,
                        "description": "Maximum wait timeout in milliseconds (default: 120000, max: 150000)."
                    }
                },
                "required": ["target", "message"]
            }
        }),
        json!({
            "name": "kite_subagent_wait",
            "description": "Wait for one or more running subagent threads to finish and read their final assistant responses.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "targets": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Specific subagent thread addresses ('thread:<id>' or bare '<id>') to wait for."
                    },
                    "children": {
                        "type": "string",
                        "enum": ["all", "any"],
                        "description": "When 'targets' is empty, wait for 'all' or 'any' active child subagents of the caller thread."
                    },
                    "timeout_ms": {
                        "type": "integer",
                        "default": DEFAULT_TIMEOUT_MS,
                        "description": "Maximum wait timeout in milliseconds (default: 120000, max: 150000)."
                    }
                }
            }
        }),
        json!({
            "name": "kite_subagent_read",
            "description": "Read the transcript or final assistant response from a subagent thread.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "Target subagent thread address ('thread:<id>' or bare '<id>')."
                    },
                    "last": {
                        "type": "boolean",
                        "default": true,
                        "description": "Return only the final assistant response (default: true)."
                    },
                    "lines": {
                        "type": "integer",
                        "default": 80,
                        "description": "Maximum number of transcript lines when 'last' is false (default: 80)."
                    }
                },
                "required": ["target"]
            }
        }),
        json!({
            "name": "kite_subagent_stop",
            "description": "Stop a running, stalled, or abandoned subagent thread cleanly (cancels its active turn and child processes without clobbering already-completed results).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "target": {
                        "type": "string",
                        "description": "Target subagent thread address ('thread:<id>' or bare '<id>')."
                    },
                    "reason": {
                        "type": "string",
                        "description": "Optional short reason recorded in the stop receipt."
                    }
                },
                "required": ["target"]
            }
        }),
        json!({
            "name": "kite_swarm",
            "description": "Coordinate a multi-agent cross-provider Swarm board with reactive @mention wakeups.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["title", "add", "post", "read", "wait", "status", "model", "kill", "channel", "view", "merge", "analytics", "radar", "claim", "inspect_peer", "check_overlap"],
                        "description": "Swarm subcommand to execute."
                    },
                    "title": {
                        "type": "string",
                        "description": "Swarm title (for action='title') or optional concise mission title for a worker (for action='add')."
                    },
                    "name": {
                        "type": "string",
                        "description": "Worker roster name (for action='add' | 'model' | 'kill' | 'channel')."
                    },
                    "n": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 16,
                        "description": "Number of homogeneous worker copies (<name>-1..n) to spawn for action='add'."
                    },
                    "tasks": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Per-worker slice targets (<name>-1..k) for action='add', each combined with brief."
                    },
                    "system_role": {
                        "type": "string",
                        "enum": ["worker", "narrator", "monitor"],
                        "description": "System role for spawned member (for action='add')."
                    },
                    "provider": {
                        "type": "string",
                        "description": "Optional target thread provider for worker (omit to use configured default/stack)."
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional target model ID for worker."
                    },
                    "effort": {
                        "type": "string",
                        "description": "Optional reasoning effort level for worker."
                    },
                    "workspace": {
                        "type": "string",
                        "enum": ["inherit", "share", "branch", "worktree"],
                        "description": "Workspace isolation mode for worker."
                    },
                    "role": {
                        "type": "string",
                        "description": "Optional human-readable role title or role profile slug."
                    },
                    "fork": {
                        "type": "string",
                        "description": "Optional roster name of an existing member (or 'coordinator') whose recent context digest is forwarded (for action='add')."
                    },
                    "brief": {
                        "type": "string",
                        "description": "Initial assignment brief for worker (for action='add')."
                    },
                    "view_json": {
                        "type": ["object", "string"],
                        "description": "Structured Overview JSON payload (<= 64 KB) for action='view'."
                    },
                    "view_html": {
                        "type": "string",
                        "description": "Optional sandboxed HTML Overview payload (<= 64 KB) for action='view'."
                    },
                    "members": {
                        "type": "array",
                        "description": "Batch worker definitions for action='add'. Each entry is added in order.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "name": { "type": "string" },
                                "title": { "type": "string", "description": "Optional concise 2-6 word mission title describing what this worker is doing." },
                                "role": { "type": "string" },
                                "system_role": { "type": "string", "enum": ["worker", "narrator", "monitor"] },
                                "n": { "type": "integer", "minimum": 1, "maximum": 16 },
                                "tasks": { "type": "array", "items": { "type": "string" } },
                                "provider": { "type": "string" },
                                "model": { "type": "string" },
                                "effort": { "type": "string" },
                                "workspace": { "type": "string" },
                                "fork": { "type": "string" },
                                "brief": { "type": "string" }
                            },
                            "required": ["name", "brief"]
                        }
                    },
                    "channel": {
                        "type": "string",
                        "description": "Channel name (e.g. 'main', 'parser') or channel action specification."
                    },
                    "message": {
                        "type": "string",
                        "description": "Board post message text (for action='post')."
                    },
                    "since": {
                        "type": "integer",
                        "description": "Board sequence cursor #seq (for action='read' | 'wait')."
                    },
                    "mentions_only": {
                        "type": "boolean",
                        "description": "Filter wait wakeup to posts mentioning the caller (for action='wait')."
                    },
                    "wait_for": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Optional member names to barrier-wait for before returning (for action='wait')."
                    },
                    "until": {
                        "type": "string",
                        "enum": ["any", "all_settled"],
                        "description": "Wait completion mode: 'any' returns on first match; 'all_settled' waits until targeted or active members settle (for action='wait')."
                    },
                    "timeout_ms": {
                        "type": "integer",
                        "default": DEFAULT_TIMEOUT_MS,
                        "description": "Maximum wait timeout in milliseconds (for action='wait'; default: 120000, max: 150000)."
                    },
                    "cleanup": {
                        "type": "boolean",
                        "default": true,
                        "description": "Recycle/remove clean worktree or KiteSpace slot after merging (for action='merge'; default: true; set false to keep slot; on conflict slot is always preserved)."
                    },
                    "min_count": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Minimum occurrence threshold for role promotion candidates (for action='analytics'; default: 2)."
                    },
                    "json": {
                        "type": "boolean",
                        "description": "Return raw JSON payload (for action='analytics' | 'radar')."
                    },
                    "tx_id": {
                        "type": "string",
                        "description": "Optional KiteSpace transaction ID (for action='claim' | 'inspect_peer' | 'check_overlap')."
                    },
                    "claim_kind": {
                        "type": "string",
                        "enum": ["path", "glob", "symbol"],
                        "description": "Advisory claim kind (for action='claim'; default: 'path')."
                    },
                    "target": {
                        "type": "string",
                        "description": "Target path, glob, or symbol name (for action='claim')."
                    },
                    "claim_mode": {
                        "type": "string",
                        "enum": ["write", "read_dep", "contract"],
                        "description": "Advisory claim mode (for action='claim'; default: 'write')."
                    },
                    "inspect_mode": {
                        "type": "string",
                        "enum": ["summary", "diff", "file"],
                        "description": "Peer inspection mode (for action='inspect_peer'; default: 'summary')."
                    },
                    "file": {
                        "type": "string",
                        "description": "Relative file path inside peer slot (for action='inspect_peer' with inspect_mode='file')."
                    },
                    "start_line": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional 1-indexed start line (for action='inspect_peer')."
                    },
                    "end_line": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Optional 1-indexed end line (for action='inspect_peer')."
                    },
                    "max_bytes": {
                        "type": "integer",
                        "minimum": 256,
                        "description": "Optional max bytes cap (for action='inspect_peer')."
                    },
                    "max_tokens": {
                        "type": "integer",
                        "minimum": 40,
                        "description": "Optional max token budget (for action='radar'; default: 250)."
                    },
                    "paths": {
                        "type": "array",
                        "items": { "type": "string" },
                        "description": "Candidate file paths to check for overlaps (for action='check_overlap')."
                    },
                    "pre_land": {
                        "type": "boolean",
                        "description": "Enable strict pre-land conflict severity check (for action='check_overlap')."
                    },
                    "override_stack": {
                        "type": "boolean",
                        "description": "Allow an explicit user-requested model outside the curated stack."
                    }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_thread",
            "description": "List, search, or read Kite threads, inspect registered local projects (`workspaces`), change a thread's workspace or working directory (`set_workspace`, never auto-registering new projects), launch a separate user-requested top-level conversation (locally or on a paired remote `host`), port an active thread across OSes (`transfer` / `pull_back`), or watch/unwatch a thread for reactive completion wakeups. NEVER use action='launch' for subtasks, parallel ODD tasks, reviews, or as a fallback when kite_subagent_run fails (use kite_subagent_run or kite_swarm for all subtasks).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "search", "read", "workspaces", "set_workspace", "launch", "transfer", "pull_back", "watch", "unwatch"],
                        "description": "Thread service operation ('workspaces' lists registered local Kite projects; 'set_workspace' rebinds a thread's workspace or working directory without auto-registering projects; 'launch' creates a visible top-level sidebar thread locally or on a paired remote `host` and is reserved strictly for explicit user requests for a separate conversation; 'transfer' ports an active thread across OSes to a paired remote node; 'pull_back' imports a remote thread back to local; 'watch'/'unwatch' manage reactive completion wakeups)."
                    },
                    "query": {
                        "type": "string",
                        "description": "Search query (for action='search')."
                    },
                    "thread_id": {
                        "type": "string",
                        "description": "Target thread ID (for action='read', 'set_workspace', 'transfer', 'pull_back', 'watch', or 'unwatch'; defaults to caller KITE_ADDRESS thread for 'set_workspace' and 'transfer')."
                    },
                    "target": {
                        "type": "string",
                        "description": "Target address or ID (remote:<node>:thread:<tid> for action='pull_back', or thread/watch task ID for action='unwatch'/'watch')."
                    },
                    "host": {
                        "type": "string",
                        "description": "Optional paired remote node ID or unique name (for action='launch' or required for action='transfer'; omit or 'local' for local)."
                    },
                    "target_workspace_id": {
                        "type": "string",
                        "description": "Optional explicit workspace ID on the receiving host (for action='transfer' or 'pull_back')."
                    },
                    "include_dirty": {
                        "type": "boolean",
                        "default": true,
                        "description": "Include uncommitted git diff and bounded safe untracked files when porting (for action='transfer' or 'pull_back', default true)."
                    },
                    "port_mode": {
                        "type": "string",
                        "enum": ["auto", "raw"],
                        "default": "auto",
                        "description": "Cross-OS thread porting mode ('auto' injects host adaptation manifest and kicks off continuation when prompted, 'raw' transfers bundle without auto-kickoff; for action='transfer')."
                    },
                    "kickoff_prompt": {
                        "type": "string",
                        "description": "Optional continuation prompt sent on the receiving host after porting (for action='transfer')."
                    },
                    "title": {
                        "type": "string",
                        "description": "Optional title override for the launched or transferred thread (for action='launch' or 'transfer')."
                    },
                    "prompt": {
                        "type": "string",
                        "description": "Initial prompt to kick off the launched thread (required for action='launch')."
                    },
                    "workspace_id": {
                        "type": "string",
                        "description": "Optional workspace ID, display name, or directory path (for list/search/launch; required for action='set_workspace', or pass 'none' to clear)."
                    },
                    "provider": {
                        "type": "string",
                        "description": "Optional target thread provider (for action='launch')."
                    },
                    "model": {
                        "type": "string",
                        "description": "Optional target model ID (for action='launch')."
                    },
                    "mode": {
                        "type": "string",
                        "description": "Optional permission mode (for action='launch')."
                    },
                    "effort": {
                        "type": "string",
                        "description": "Optional reasoning effort level (for action='launch')."
                    },
                    "worktree": {
                        "type": "boolean",
                        "description": "Provision an isolated git worktree branch (for action='launch', 'transfer', or 'pull_back')."
                    },
                    "odd_path": {
                        "type": "string",
                        "description": "Optional ODD specification path to link on the launched thread (for action='launch')."
                    },
                    "open": {
                        "type": "boolean",
                        "description": "Open and focus the launched thread in the UI (for action='launch')."
                    },
                    "orchestrate": {
                        "type": "boolean",
                        "description": "Prepend orchestrator kickoff framing referencing odd_path and subagent/swarm tools (for action='launch')."
                    },
                    "watch": {
                        "type": "boolean",
                        "default": true,
                        "description": "Register a reactive background watch so this thread wakes when the launched thread settles, errors, or needs approval (defaults to true when launching in background from a thread)."
                    },
                    "wake_policy": {
                        "type": "string",
                        "enum": ["on_each", "on_all", "none"],
                        "description": "Reactive wakeup delivery policy ('on_each', 'on_all', or 'none') for action='launch' or 'watch'."
                    },
                    "batch_group": {
                        "type": "string",
                        "description": "Optional batch group key used when wake_policy='on_all' waits for sibling watches to settle."
                    },
                    "label": {
                        "type": "string",
                        "description": "Optional short display label for the watched thread (for action='watch')."
                    },
                    "agent_id": {
                        "type": "string",
                        "description": "Optional agent profile ID filter (for list/search)."
                    },
                    "cursor": {
                        "type": "integer",
                        "minimum": 0,
                        "description": "Pagination cursor offset."
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 200,
                        "description": "Maximum number of threads or items to return."
                    }
                },
                "required": ["action"]
            }
        }),
    ]
}
