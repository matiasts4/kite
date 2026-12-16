//! Stdio JSON-RPC 2.0 MCP Server for `kite dispatch mcp` (`S13`).
//!
//! Exposes first-class typed orchestration tools (`kite_subagent_run`,
//! `kite_subagent_send`, `kite_subagent_wait`, `kite_subagent_read`, `kite_swarm`)
//! over both newline-delimited and `Content-Length:` framed JSON-RPC 2.0 streams.

use std::io::{BufRead, BufReader, Write};

use serde_json::{json, Value};

pub const SERVER_NAME: &str = "kite-dispatch";
pub const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_PROTOCOL_VERSION: &str = "2024-11-05";
pub const DEFAULT_TIMEOUT_MS: u64 = 120_000;
pub const MAX_MCP_WAIT_TIMEOUT_MS: u64 = 150_000;
pub const MAX_MCP_READ_CHARS: usize = 8_000;

/// Resolve an MCP wait timeout in milliseconds, defaulting to [`DEFAULT_TIMEOUT_MS`]
/// and clamping to [`MAX_MCP_WAIT_TIMEOUT_MS`] so calls settle below external 3-minute RPC deadlines.
pub fn bounded_mcp_timeout_ms(args: &Value) -> u64 {
    args.get("timeout_ms")
        .or_else(|| args.get("timeoutMs"))
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .min(MAX_MCP_WAIT_TIMEOUT_MS)
}

/// Truncate `text` to at most `max_chars` characters while preserving the most recent tail.
pub fn truncate_tail_chars(text: &str, max_chars: usize) -> String {
    let total_chars = text.chars().count();
    if total_chars <= max_chars {
        return text.to_string();
    }
    const PREFIX: &str = "... [truncated earlier output]\n";
    let prefix_len = PREFIX.chars().count();
    if max_chars <= prefix_len {
        return text
            .chars()
            .skip(total_chars.saturating_sub(max_chars))
            .collect();
    }
    let keep = max_chars - prefix_len;
    let start_byte = text
        .char_indices()
        .nth(total_chars - keep)
        .map(|(idx, _)| idx)
        .unwrap_or(0);
    format!("{PREFIX}{}", &text[start_byte..])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Framing {
    Line,
    ContentLength,
}

/// Normalize a bare thread UUID/id (without `:`) to `"thread:<id>"`.
pub fn normalize_thread_target(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains(':') {
        trimmed.to_string()
    } else {
        format!("thread:{trimmed}")
    }
}

fn normalize_workspace_arg(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "inherit" => "inherit",
        "share" | "worktree" => "share",
        "branch" => "branch",
        _ => "inherit",
    }
}

fn kite_android_tool_definition() -> Value {
    let mut props = serde_json::Map::new();
    let part_a = json!({
        "action": {
            "type": "string",
            "enum": [
                "discover",
                "emulator",
                "open",
                "launch",
                "snapshot",
                "act",
                "batch",
                "save_recipe",
                "replay",
                "screenshot",
                "logs",
                "errors",
                "preview",
                "takeover",
                "resume",
                "receipt"
            ],
            "description": "Android QA operation. Prefer discover -> open -> replay or batch(auto_save_intent) -> errors -> receipt; use emulator(op='start') for headless RightDock Device Hub mirroring and preview(op='list|session|render|state|settings') for Compose Preview."
        },
        "device": { "type": "string", "description": "Target ADB device serial (optional when exactly 1 device is online)." },
        "avd": { "type": "string", "description": "AVD name for action='emulator' (op='start'|'stop'|'create'|'remove')." },
        "profile": { "type": "string", "description": "AVD device profile ID for action='emulator' op='create' (discovered via op='profiles')." },
        "op": {
            "type": "string",
            "enum": ["list", "start", "stop", "profiles", "create", "remove", "session", "render", "state", "settings"],
            "description": "Subcommand for action='emulator' (list|start|stop|profiles|create|remove) or action='preview' (list|session|render|state|settings)."
        },
        "headless": { "type": "boolean", "default": true, "description": "Start AVD headless without an external OS window (default: true; mirrors inside RightDock Device Hub)." },
        "windowed": { "type": "boolean", "default": false, "description": "Opt into an external OS emulator window instead of headless RightDock mirroring (default: false)." },
        "cold": { "type": "boolean", "default": false, "description": "Cold-boot the emulator without loading a snapshot (action='emulator' op='start')." },
        "force": { "type": "boolean", "default": false, "description": "Force-remove AVD metadata (action='emulator' op='remove')." },
        "project_dir": { "type": "string", "description": "Absolute Android project root for action='preview' (op='list'|'session')." },
        "reference": { "type": "string", "description": "Build reference for action='preview' (e.g. 'gradle://.?:app@debug')." },
        "fqns": { "type": "array", "items": { "type": "string" }, "description": "Compose @Preview FQNs to render for action='preview' op='session'." },
        "build_args": { "type": "array", "items": { "type": "string" }, "description": "Optional extra build arguments forwarded to Compose Preview." },
        "output_dir": { "type": "string", "description": "Optional output directory for rendered Compose Preview PNGs." },
        "wait": { "type": "boolean", "default": true, "description": "Wait for Compose Preview render completion before returning (default: true)." },
        "render": { "type": "boolean", "default": true, "description": "Trigger immediate render on action='preview' op='session' (default: true)." },
        "all": { "type": "boolean", "default": false, "description": "Include local workspace module dependencies on action='preview' op='list'." },
        "use_daemon": { "type": "boolean", "description": "Toggle Compose Preview renderer daemon setting (action='preview' op='settings')." },
        "component_tree": { "type": "boolean", "description": "Toggle Compose Preview component tree export setting (action='preview' op='settings')." }
    });
    let part_b = json!({
        "package": { "type": "string", "description": "Android application package ID (e.g. 'dev.kite.mobile')." },
        "activity": { "type": "string", "description": "Optional Android Activity class name." },
        "apk_path": { "type": "string", "description": "Local .apk path to install before launching (action='open')." },
        "uri": { "type": "string", "description": "Deep link URI to open via am start ACTION_VIEW." },
        "mode": {
            "type": "string",
            "enum": ["auto", "diff", "full", "interactive_only", "summary"],
            "description": "Layout compression mode (default: 'auto' for semantic diff/stub reuse and per-app chrome factoring)."
        },
        "scope": { "type": "string", "description": "Optional subtree scope filter (e.g. 'main', 'dialog', '@aN')." },
        "query": { "type": "string", "description": "Case-insensitive filter substring matching UI text, content-desc, resource-id, or role." },
        "max_nodes": { "type": "integer", "description": "Hard cap on returned layout nodes (clamped 10..500; overflow spilled to CCR)." },
        "on_screen_only": { "type": "boolean", "default": true, "description": "Filter layout nodes to on-screen bounds (default: true)." },
        "fresh": { "type": "boolean", "description": "Bypass layout/screenshot dedup cache and emit a fresh capture." },
        "background": { "type": "boolean", "default": false, "description": "Set true to skip auto-revealing the Device Hub or Compose Preview panel in RightDock." },
        "annotate": { "type": "boolean", "default": false, "description": "Overlay numbered #N Set-of-Mark boxes onto the Android PNG screenshot." },
        "only_errors": { "type": "boolean", "default": false, "description": "Filter logcat output to warning/error/fatal entries (*:W)." },
        "lines": { "type": "integer", "default": 150, "description": "Maximum recent logcat lines to inspect (clamped 20..500)." },
        "allow_multiple": { "type": "boolean", "default": false, "description": "Allow starting a second AVD when host RAM permits." },
        "step": { "type": "object", "description": "Single UI step for action='act' ({ op: tap|long_press|fill|type|key|swipe|scroll|scroll_to|wait_for|assert_text|assert_absent|assert_package|assert_no_crashes|launch|stop_app|deep_link, ref?, resourceId?, contentDesc?, text?, box?, x?, y?, value?, key?, direction?, expected?, timeoutMs? })." },
        "steps": { "type": "array", "items": { "type": "object" }, "description": "Ordered multi-step Android UI and assertion sequence for action='batch' or 'save_recipe'." },
        "intent": { "type": "string", "description": "Recipe intent key (for action='replay' or 'save_recipe')." },
        "auto_save_intent": { "type": "string", "description": "Optional recipe intent key to auto-save a verified Android batch as a parameterized replay recipe." },
        "params": { "type": "object", "description": "Parameter bindings for action='replay'." },
        "include_snapshot": { "type": "boolean", "default": true, "description": "Include an initial/post-action compressed Android layout snapshot (default: true)." },
        "raw_json": { "type": "boolean", "default": false, "description": "Return raw unformatted JSON instead of compact plain-text MCP wire output." }
    });
    if let Value::Object(map) = part_a {
        props.extend(map);
    }
    if let Value::Object(map) = part_b {
        props.extend(map);
    }
    json!({
        "name": "kite_android",
        "description": "Control connected Android devices, headless AVDs (mirrored inside RightDock Device Hub), and Jetpack Compose Previews via android CLI + adb + plugin sidecars with kite-ctx layout compression, semantic layout diffs, Set-of-Mark #N annotated screenshots, logcat crushing, and deterministic replay recipes.",
        "inputSchema": {
            "type": "object",
            "properties": Value::Object(props),
            "required": ["action"]
        }
    })
}

fn kite_show_tool_definition() -> Value {
    json!({
        "name": "kite_show",
        "description": "Render interactive visual blocks inside Kite's RightDock Show canvas (or Browser export) for the active thread. Supports 15 block types: markdown, stats (1-8 KPIs), table (up to 5000 rows), chart (line|area|bar|donut), flow (1-60 nodes), sequence, mermaid, blueprint (living Mermaid flowchart synced to <pane>.mmd), image, compare, diff (patch or repo+base), log (user-approved shell tail), prototype (sandboxed live HTML/screenshot UI preview), choice (>=2 options), and confirm. Reuse the same pane slug to update an existing view in place.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "pane": {
                    "type": "string",
                    "description": "Lowercase view slug matching ^[a-z0-9][a-z0-9-]{0,39}$ (reusing the same pane updates the view in place)."
                },
                "title": {
                    "type": "string",
                    "description": "Short view title shown in the Show header and tab switcher."
                },
                "placement": {
                    "type": "string",
                    "enum": ["right", "down", "zoomed", "browser"],
                    "default": "right",
                    "description": "Target presentation surface: 'right' (RightDock Show tab), 'down' (compact layout), 'zoomed' (expanded RightDock), or 'browser' (self-contained HTML export)."
                },
                "url": {
                    "type": "string",
                    "description": "Optional related http(s) URL associated with the view."
                },
                "cwd": {
                    "type": "string",
                    "description": "Optional working directory used for log commands."
                },
                "thread_id": {
                    "type": "string",
                    "description": "Optional target thread ID (defaults to calling KITE_ADDRESS thread:<id> or 'default')."
                },
                "blocks": {
                    "type": "array",
                    "minItems": 1,
                    "description": "Ordered visual blocks. Supported types: markdown {text}, stats {items:[{label,value,note?,delta?,good?,spark?}]}, table {columns,rows}, chart {kind:line|area|bar|donut,horizontal?,stacked?,percent?,show_values?,unit?,x?,y}, flow {direction?,nodes:[{id,label,kind?:box|round|decision}],edges?:[{from,to,label?}]}, sequence {actors?,messages:[{from,to,label?,reply?}|{note,over}]}, mermaid {text}, blueprint {text (flowchart|graph, max 1 per view)}, image {path|url,width?,caption?}, compare {before,after}, diff {patch|repo,base?}, log {command,every>=1,lines>=1}, prototype {html|htmlPath,screenshotPath?,screenshotUrl?,viewport?:desktop|tablet|mobile,width?,height?,caption?,variantLabel?,screenId?,projectId?,source?,allowExternalAssets?}, choice {question?,options:[{label,preview?}]}, confirm {summary}.",
                    "items": {
                        "type": "object",
                        "properties": {
                            "type": {
                                "type": "string",
                                "enum": [
                                    "markdown", "stats", "table", "chart", "flow", "sequence",
                                    "mermaid", "blueprint", "image", "compare", "diff",
                                    "log", "prototype", "choice", "confirm"
                                ]
                            }
                        },
                        "required": ["type"]
                    }
                }
            },
            "required": ["pane", "title", "blocks"]
        }
    })
}

/// Return the MCP tool catalog for `tools/list`.
pub fn tool_definitions() -> Vec<Value> {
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
                    "role": {
                        "type": "string",
                        "description": "Subagent role title or configured role slug (e.g. 'Fast Executor', 'reviewer')."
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
            "name": "kite_swarm",
            "description": "Coordinate a multi-agent cross-provider Swarm board with reactive @mention wakeups.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["title", "add", "post", "read", "wait", "status", "model", "kill", "channel", "view", "merge", "analytics"],
                        "description": "Swarm subcommand to execute."
                    },
                    "title": {
                        "type": "string",
                        "description": "Swarm title (for action='title')."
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
                        "description": "Remove clean worktree after merging (for action='merge'; default: false)."
                    },
                    "min_count": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Minimum occurrence threshold for role promotion candidates (for action='analytics'; default: 2)."
                    },
                    "json": {
                        "type": "boolean",
                        "description": "Return raw JSON analytics payload (for action='analytics')."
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
            "description": "List, create, update, or answer per-agent work items and structured Needs You decision prompts. Reserve status='needs_you' for macro decisions only (major feature proposals, architectural forks, destructive/push gates, or missing prerequisites)—never for routine tool calls or re-asking delegation permissions. Write all user-facing fields (title, description, question, options) in the builder's preferred language (Spanish by default per AGENTS.md / user.txt).",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["list", "create", "update", "answer"],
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
                    "external_url": { "type": "string", "description": "Optional related PR, issue, or external URL." },
                    "expected_version": { "type": "integer", "description": "Optimistic concurrency version." }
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
            "description": "List, create, toggle, or run scheduled agent routines (requires allowAgentScheduling).",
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
                            "notepad_list"
                        ],
                        "description": "Routine or KV notepad operation."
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
            "name": "kite_ctx",
            "description": "Compact context reader, workspace/knowledge search, shared context handoffs, and CCR retrieval.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "read_compact",
                            "search",
                            "share_put",
                            "share_get",
                            "ccr_retrieve",
                            "fold_status",
                            "fold_restore",
                            "cache_report",
                            "read_original_image"
                        ]
                    },
                    "path": { "type": "string", "description": "File or directory path inside authorized agent Places." },
                    "mode": { "type": "string", "description": "Compact read mode (signatures, map, lines:N-M, full)." },
                    "query": { "type": "string", "description": "Search query across workspace and knowledge packs." },
                    "limit": { "type": "integer", "description": "Maximum search matches." },
                    "key": { "type": "string", "description": "Shared context entry key." },
                    "content": { "type": "string", "description": "Shared context content payload." },
                    "scope": { "type": "string", "description": "Shared context scope (workspace, thread, global)." },
                    "scope_id": { "type": "string", "description": "Shared context scope identifier." },
                    "full": { "type": "boolean", "description": "Return full content for share_get or full breakdown for cache_report." },
                    "hash": { "type": "string", "description": "CCR artifact hash for ccr_retrieve or read_original_image." },
                    "lines": { "type": "string", "description": "Line range N-M for ccr_retrieve." },
                    "search": { "type": "string", "description": "Filter term for ccr_retrieve." },
                    "session_id": { "type": "string", "description": "Target session ID for fold_status, fold_restore, or cache_report." },
                    "block_id": { "type": "string", "description": "Fold block ID (e.g. b1) for fold_restore." },
                    "to_file": { "type": "boolean", "description": "Write restored content to an isolated file instead of mutating live context (default true for fold_restore)." },
                    "out_dir": { "type": "string", "description": "Optional output directory inside authorized agent Places for fold_restore or read_original_image." }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_diff",
            "description": "Read-only Git working tree status and per-file unified diff inside authorized agent Places.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["status", "file_diff"]
                    },
                    "path": { "type": "string", "description": "Target file path for file_diff." },
                    "workspace_id": { "type": "string", "description": "Optional workspace identifier." },
                    "staged": { "type": "boolean", "description": "Inspect staged index diff instead of working tree." }
                },
                "required": ["action"]
            }
        }),
        json!({
            "name": "kite_browser",
            "description": "Control Kite's embedded RightDock browser via native in-process CDP with kite-ctx semantic AX diffs, batched actions, deterministic replay recipes, and console/network diagnostics.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": [
                            "discover",
                            "tabs",
                            "open",
                            "close",
                            "snapshot",
                            "act",
                            "batch",
                            "replay",
                            "save_recipe",
                            "console",
                            "network",
                            "errors",
                            "screenshot",
                            "eval",
                            "emulate",
                            "storage",
                            "metrics",
                            "takeover",
                            "resume",
                            "receipt"
                        ],
                        "description": "Browser operation. open returns an initial compressed AX snapshot + availableRecipes in 1 turn; prefer discover -> open -> replay or batch(autoSaveIntent) -> errors -> receipt; use screenshot only for visual checks."
                    },
                    "url": { "type": "string", "description": "Target URL (for action='open')." },
                    "surface_id": { "type": "string", "description": "Target browser tab/surface ID." },
                    "mode": {
                        "type": "string",
                        "enum": ["auto", "diff", "full", "interactive_only", "summary"],
                        "description": "AX snapshot compression mode (default: 'auto' for semantic diff/stub reuse; use 'interactive_only' for action-heavy views or 'summary' for page orientation)."
                    },
                    "scope": {
                        "type": "string",
                        "description": "Optional subtree scope for snapshot/open (e.g. 'main', 'dialog', 'navigation', or '@eN')."
                    },
                    "viewport_only": {
                        "type": "boolean",
                        "description": "Filter AX snapshot nodes to viewport-visible interactive elements plus landmarks (default: false)."
                    },
                    "query": {
                        "type": "string",
                        "description": "Case-insensitive filter substring matching AX snapshot node name, value, or role."
                    },
                    "max_nodes": {
                        "type": "integer",
                        "description": "Hard cap on returned AX snapshot nodes (clamped 10..500; overflow spilled to CCR)."
                    },
                    "include_headers": {
                        "type": "boolean",
                        "description": "Include raw request/response headers in action='network'/'errors' (default: false)."
                    },
                    "only_errors": {
                        "type": "boolean",
                        "description": "Return only failed or >=400 requests in action='network' (default: false)."
                    },
                    "raw_json": {
                        "type": "boolean",
                        "description": "Return raw unformatted JSON instead of compact plain-text MCP wire output (default: false)."
                    },
                    "color_scheme": {
                        "type": "string",
                        "enum": ["dark", "light", "no-preference"],
                        "description": "Emulated prefers-color-scheme media feature for action='emulate'."
                    },
                    "reduced_motion": {
                        "type": "string",
                        "enum": ["reduce", "no-preference"],
                        "description": "Emulated prefers-reduced-motion media feature for action='emulate'."
                    },
                    "offline": {
                        "type": "boolean",
                        "description": "Simulate offline network state for action='emulate'."
                    },
                    "latency_ms": {
                        "type": "number",
                        "description": "Simulated network latency in ms for action='emulate'."
                    },
                    "download_kbps": {
                        "type": "number",
                        "description": "Simulated download throughput cap in Kbps for action='emulate'."
                    },
                    "upload_kbps": {
                        "type": "number",
                        "description": "Simulated upload throughput cap in Kbps for action='emulate'."
                    },
                    "reset": {
                        "type": "boolean",
                        "description": "Reset media/network emulation back to defaults for action='emulate'."
                    },
                    "op": {
                        "type": "string",
                        "enum": ["get", "clear"],
                        "description": "Operation for action='storage' (default: 'get')."
                    },
                    "kind": {
                        "type": "string",
                        "enum": ["all", "cookies", "local", "session"],
                        "description": "Storage scope for action='storage' (default: 'all')."
                    },
                    "fresh": { "type": "boolean", "description": "Bypass snapshot cache and emit a fresh full AX snapshot." },
                    "wait_until": {
                        "type": "string",
                        "enum": ["none", "domcontentloaded", "load", "networkidle"],
                        "description": "Deterministic load readiness barrier for action='open' (default: 'load')."
                    },
                    "step": {
                        "type": "object",
                        "description": "Single action step for action='act' ({ op: click|right_click|fill|type|press|hover|scroll|select|drag|upload|dialog|extract|wait_for|assert_text|assert_url|assert_no_errors, ref?, selector?, value?, text?, key?, networkIdleMs?, hidden?, loadState? })."
                    },
                    "steps": {
                        "type": "array",
                        "items": { "type": "object" },
                        "description": "Ordered multi-step action and assertion sequence (supports click, right_click, fill, type, press, hover, scroll, select, drag, upload, dialog, extract, wait_for, assert_*) for action='batch' or 'save_recipe'."
                    },
                    "intent": { "type": "string", "description": "Recipe intent key (for action='replay' or 'save_recipe')." },
                    "auto_save_intent": { "type": "string", "description": "Optional recipe intent key to auto-save a verified batch as a reusable 0-token replay recipe." },
                    "params": { "type": "object", "description": "Parameter bindings for action='replay'." },
                    "script": { "type": "string", "description": "JavaScript expression (for action='eval', subject to browser policy)." },
                    "wait_for_approval": { "type": "boolean", "default": true, "description": "When blocked by an `ask` policy rule, wait for the user's RightDock approval decision instead of failing immediately." },
                    "background": { "type": "boolean", "default": false, "description": "Set true to keep tab hidden in background; default false reveals the live tab safely inside RightDock so the user can watch." },
                    "isolated": { "type": "boolean", "default": false, "description": "Use an isolated InPrivate browser profile (for action='open')." },
                    "quiet_overlay": { "type": "boolean", "default": false, "description": "Suppress the in-page live agent activity pulse overlay during a batch run." },
                    "format": { "type": "string", "enum": ["jpeg", "png"], "description": "Screenshot encoding format (default: 'jpeg')." },
                    "annotate": { "type": "boolean", "default": false, "description": "Overlay numbered `@eN` Set-of-Mark boxes onto the captured screenshot." },
                    "max_edge": { "type": "integer", "default": 1024, "description": "Maximum image dimension in pixels for cost-capped screenshots (default: 1024)." },
                    "width": { "type": "integer", "description": "Viewport emulation width in CSS pixels." },
                    "height": { "type": "integer", "description": "Viewport emulation height in CSS pixels." },
                    "workspace_id": { "type": "string", "description": "Optional workspace identifier." },
                    "include_snapshot": { "type": "boolean", "default": true, "description": "Include an initial/post-action compressed AX snapshot (default: true)." }
                },
                "required": ["action"]
            }
        }),
        kite_android_tool_definition(),
        kite_show_tool_definition(),
        json!({
            "name": "kite_batch_search",
            "description": "Run up to 20 concurrent text, regex, glob, fuzzy, read-only git, or codegraph queries in one call under an 8.8 KB UTF-8 inline cap with automatic CCR FTS5 spillover.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string", "description": "Optional base working directory." },
                    "queries": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 20,
                        "items": {
                            "type": "object",
                            "properties": {
                                "type": { "type": "string", "enum": ["text", "regex", "glob", "fuzzy", "git", "codegraph"] },
                                "pattern": { "type": "string" },
                                "path": { "type": "string" },
                                "glob": { "type": "string" },
                                "fileType": { "type": "string" },
                                "multiline": { "type": "boolean" },
                                "outputMode": { "type": "string", "enum": ["content", "files_with_matches", "count"] },
                                "sortBy": { "type": "string", "enum": ["path", "mtime"] },
                                "caseSensitive": { "type": "boolean" },
                                "contextLines": { "type": "integer", "minimum": 0, "maximum": 10 },
                                "maxResults": { "type": "integer", "minimum": 1, "maximum": 200 }
                            },
                            "required": ["type", "pattern"]
                        }
                    },
                    "maxBytes": { "type": "integer", "minimum": 500, "maximum": 8800 },
                    "fresh": { "type": "boolean", "description": "Bypass shared workspace tool cache and execute fresh." }
                },
                "required": ["queries"]
            }
        }),
        json!({
            "name": "kite_outline",
            "description": "Extract compact [start-end] multi-language symbol outlines across up to 40 files in one call under an 8.8 KB UTF-8 budget with session read_cache deduplication.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string", "description": "Optional base working directory." },
                    "paths": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 40,
                        "items": { "type": "string" }
                    },
                    "maxBytes": { "type": "integer", "minimum": 1000, "maximum": 8800 },
                    "fresh": { "type": "boolean", "description": "Bypass session outline cache." }
                },
                "required": ["paths"]
            }
        }),
        json!({
            "name": "kite_read_slices",
            "description": "Combine multi-file symbol outlines and targeted line slices in one call under an 8.8 KB UTF-8 budget with session read_cache stubs and post-edit unified diff deltas.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string", "description": "Optional base working directory." },
                    "outlines": {
                        "type": "array",
                        "maxItems": 40,
                        "items": { "type": "string" }
                    },
                    "slices": {
                        "type": "array",
                        "maxItems": 30,
                        "items": {
                            "type": "object",
                            "properties": {
                                "path": { "type": "string" },
                                "ranges": {
                                    "type": "array",
                                    "items": {
                                        "type": "array",
                                        "items": { "type": "integer" }
                                    }
                                }
                            },
                            "required": ["path", "ranges"]
                        }
                    },
                    "lineRanges": {
                        "type": "array",
                        "maxItems": 30,
                        "items": { "type": "string" },
                        "description": "Shorthand specs like 'src/lib.rs:10-40,80-110'."
                    },
                    "maxBytes": { "type": "integer", "minimum": 1000, "maximum": 8800 },
                    "fresh": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "kite_run_checks",
            "description": "Run up to 12 independent or DAG-ordered build, lint, test, or diagnostic commands concurrently with Windows native execution optimization, Head-Tail failure folding under 8.8 KB UTF-8 (or 16 KB on large-window hosts), and automatic CCR FTS5 spill.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string", "description": "Optional default working directory." },
                    "commands": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 12,
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string", "description": "Optional unique job ID ([A-Za-z0-9_]+) for DAG dependencies and $OUT_<id>/$FILE_<id> injection." },
                                "name": { "type": "string" },
                                "command": { "type": "string" },
                                "cwd": { "type": "string" },
                                "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 150 },
                                "after": {
                                    "type": "array",
                                    "items": { "type": "string" },
                                    "description": "Job IDs that must succeed before this job starts."
                                },
                                "after_any": {
                                    "type": "array",
                                    "items": { "type": "string" },
                                    "description": "Job IDs that must settle (pass or fail) before this cleanup job starts."
                                },
                                "reserve_output_bytes": {
                                    "type": "integer",
                                    "minimum": 128,
                                    "description": "Optional guaranteed output byte reservation inside the inline budget."
                                }
                            },
                            "required": ["command"]
                        }
                    },
                    "jobs": {
                        "type": "array",
                        "minItems": 1,
                        "maxItems": 12,
                        "description": "Alias for 'commands' supporting DAG job definitions.",
                        "items": {
                            "type": "object",
                            "properties": {
                                "id": { "type": "string" },
                                "name": { "type": "string" },
                                "command": { "type": "string" },
                                "cwd": { "type": "string" },
                                "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 150 },
                                "after": { "type": "array", "items": { "type": "string" } },
                                "after_any": { "type": "array", "items": { "type": "string" } },
                                "reserve_output_bytes": { "type": "integer", "minimum": 128 }
                            },
                            "required": ["command"]
                        }
                    },
                    "concurrency": { "type": "integer", "minimum": 1, "maximum": 8 },
                    "timeoutSec": { "type": "integer", "minimum": 1, "maximum": 150 },
                    "outputMode": { "type": "string", "enum": ["compact", "full"] },
                    "maxBytes": { "type": "integer", "minimum": 500, "maximum": 16384 },
                    "fresh": { "type": "boolean", "description": "Bypass shared workspace tool cache and re-run commands fresh." },
                    "fail_fast": { "type": "boolean", "description": "Cooperatively cancel unstarted/in-flight dependent jobs on first failure (after_any cleanup jobs still run)." }
                },
                "required": ["commands"]
            }
        }),
        json!({
            "name": "kite_web_fetch",
            "description": "Fetch and structurally distill HTTP(S) web docs into compact Markdown under 8.8 KB UTF-8 with SSRF guardrails, 1-hour RAM/disk ETag cache, and CCR FTS5 spillover.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "url": { "type": "string", "description": "Target HTTP or HTTPS URL to fetch." },
                    "mode": {
                        "type": "string",
                        "enum": ["map", "query", "section", "find", "lines", "raw"],
                        "description": "Retrieval mode (default: 'map' structural outline, or inferred when query/section/find/lines is provided)."
                    },
                    "query": { "type": "string", "description": "BM25 keyword query across headings and chunks." },
                    "section": { "type": "string", "description": "Heading substring or breadcrumb to extract." },
                    "find": { "type": "string", "description": "Literal/substring match filter across distilled document lines." },
                    "lines": { "type": "string", "description": "Line range specification such as '1-80'." },
                    "fresh": { "type": "boolean", "description": "Bypass the 1-hour cache and fetch fresh." },
                    "maxBytes": { "type": "integer", "minimum": 500, "maximum": 16384 },
                    "allowCidrs": { "type": "string", "description": "Optional comma/semicolon-separated CIDR allowlist for non-IMDS private endpoints." }
                },
                "required": ["url"]
            }
        }),
        json!({
            "name": "kite_bg_task",
            "description": "Run a hidden background shell process, write stdin / probe readiness (wait_for), or watch/list/read/stop background tasks (processes, terminals, threads, teammates). Watched tasks wake this thread reactively on completion, error, or approval block — end your turn rather than polling.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["run", "list", "read", "write", "stop", "watch", "unwatch"],
                        "description": "Background task operation."
                    },
                    "command": {
                        "type": "string",
                        "description": "Shell command to run in a hidden background process (required for action='run')."
                    },
                    "cwd": {
                        "type": "string",
                        "description": "Optional working directory for action='run'."
                    },
                    "label": {
                        "type": "string",
                        "description": "Optional display label for the background task or watch (for action='run' or 'watch')."
                    },
                    "task_id": {
                        "type": "string",
                        "description": "Background task ID (required for action='read', 'write', or 'stop')."
                    },
                    "input": {
                        "type": "string",
                        "description": "Stdin text to write to a running background process (required for action='write')."
                    },
                    "wait_for": {
                        "type": "string",
                        "description": "Optional readiness probe for action='run', 'read', or 'write': multiline regex over ANSI-stripped output or 'port:<N>' TCP loopback check."
                    },
                    "wait_ms": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 10000,
                        "description": "Optional fixed settle delay in milliseconds (1..=10000) for action='run', 'read', or 'write'."
                    },
                    "timeout_ms": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 30000,
                        "description": "Maximum milliseconds to wait for wait_for (default 10000, max 30000) on action='run', 'read', or 'write'."
                    },
                    "target": {
                        "type": "string",
                        "description": "Target task ID, thread address, or terminal session address to watch or unwatch (required for action='watch' or 'unwatch')."
                    },
                    "wake_policy": {
                        "type": "string",
                        "enum": ["on_each", "on_all", "none"],
                        "description": "Reactive wakeup delivery policy ('on_each', 'on_all', or 'none') for action='run' or 'watch'."
                    },
                    "batch_group": {
                        "type": "string",
                        "description": "Optional batch group key used when wake_policy='on_all' waits for sibling tasks to settle."
                    },
                    "scope": {
                        "type": "string",
                        "enum": ["thread", "all"],
                        "description": "Listing scope for action='list' ('thread' for tasks owned by this thread, or 'all')."
                    },
                    "max_chars": {
                        "type": "integer",
                        "minimum": 1,
                        "description": "Maximum tail output characters to return for action='run', 'read', or 'write'."
                    },
                    "force": {
                        "type": "boolean",
                        "description": "Force-terminate the process tree (for action='stop')."
                    }
                },
                "required": ["action"]
            }
        }),
    ]
}

/// Caller permissions and disabled-plugin policy for MCP `tools/list` and `tools/call`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolPermissions {
    pub agent_id: Option<String>,
    pub allow_scheduling: bool,
    pub allow_messaging: bool,
    pub disabled_plugins: Vec<String>,
    pub tool_policies: std::collections::HashMap<String, String>,
    pub approved_tools: Vec<String>,
    pub authorized_roots: Vec<std::path::PathBuf>,
    pub fail_closed_places: bool,
}

/// Per-call runtime context propagated from loopback HTTP headers/queries or caller handles
/// into MCP `tools/list` and `tools/call` when daemon process env vars are multiplexed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpCallContext {
    pub session_id: Option<String>,
    pub agent_id: Option<String>,
    pub workspace_id: Option<String>,
    pub workspace_path: Option<String>,
    pub swarm_member: Option<String>,
    pub multiplexed: bool,
    pub tool_subset: Option<Vec<String>>,
    pub allow_learning_mutations: bool,
    pub role: Option<String>,
    pub client_name: Option<String>,
}

impl McpCallContext {
    /// Builds a default [`McpCallContext`] scoped to `role` via [`tool_subset_for_role`].
    pub fn for_role(role: &str) -> Self {
        Self::default().with_role_subset(role)
    }

    /// Narrows `self.tool_subset` to [`tool_subset_for_role`] when `role` maps to a
    /// restricted subset, or preserves `self` unchanged for unrestricted roles.
    pub fn with_role_subset(mut self, role: &str) -> Self {
        let trimmed_role = role.trim();
        if !trimmed_role.is_empty() {
            self.role = Some(trimmed_role.to_string());
        }
        if is_learning_curator_role(role) {
            self.allow_learning_mutations = true;
        }
        if let Some(role_tools) = tool_subset_for_role(role) {
            let next: Vec<String> = match self.tool_subset.take() {
                Some(existing) if !existing.is_empty() => {
                    let intersected: Vec<String> = existing
                        .into_iter()
                        .filter(|name| {
                            role_tools
                                .iter()
                                .any(|allowed| allowed.eq_ignore_ascii_case(name))
                        })
                        .collect();
                    if intersected.is_empty() {
                        vec!["__kite_no_tools_allowed__".to_string()]
                    } else {
                        intersected
                    }
                }
                _ => role_tools.iter().map(|s| (*s).to_string()).collect(),
            };
            self.tool_subset = Some(next);
        }
        self
    }

    pub fn resolved_session_id(&self) -> Option<String> {
        self.session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_SESSION_ID"))
    }

    pub fn resolved_swarm_member(&self) -> Option<String> {
        self.swarm_member
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_SWARM_MEMBER"))
    }

    pub fn skip_read_cache_dedup(&self) -> bool {
        let is_multiplexed = self.multiplexed
            || std::env::var("KITE_MULTIPLEXED_DAEMON")
                .ok()
                .as_deref()
                .map(str::trim)
                == Some("1");
        is_multiplexed && self.resolved_session_id().is_none()
    }

    pub fn default_inline_mtu(&self) -> usize {
        let client = self
            .client_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_MCP_CLIENT"))
            .or_else(|| env_opt_str("KITE_PROVIDER"))
            .unwrap_or_default();
        kite_ctx::output_budget::host_default_inline_mtu(&client)
    }

    fn resolved_thread_id(&self) -> Option<String> {
        self.session_id
            .as_deref()
            .map(str::trim)
            .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                env_opt_str("KITE_ADDRESS").and_then(|addr| {
                    let trimmed = addr.trim();
                    let stripped = trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim();
                    (!stripped.is_empty()).then(|| stripped.to_string())
                })
            })
    }
}

impl Default for ToolPermissions {
    fn default() -> Self {
        Self {
            agent_id: None,
            allow_scheduling: true,
            allow_messaging: true,
            disabled_plugins: Vec::new(),
            tool_policies: std::collections::HashMap::new(),
            approved_tools: Vec::new(),
            authorized_roots: Vec::new(),
            fail_closed_places: false,
        }
    }
}

fn parse_bool_env(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn normalize_policy_mode(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow" => Some("allow"),
        "ask" => Some("ask"),
        "deny" => Some("deny"),
        _ => None,
    }
}

fn normalize_policy_family_key(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "threads" => "thread".to_string(),
        "routines" => "routine".to_string(),
        "teammates" => "teammate".to_string(),
        other => other.to_string(),
    }
}

fn parse_tool_policies_env(raw: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return map;
    }
    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
        for (k, v) in obj {
            if let Some(mode) = v.as_str().and_then(normalize_policy_mode) {
                let key = normalize_policy_family_key(&k);
                if !key.is_empty() {
                    map.insert(key, mode.to_string());
                }
            }
        }
        return map;
    }
    for pair in trimmed.split(',') {
        let Some((k, v)) = pair.split_once('=') else {
            continue;
        };
        if let Some(mode) = normalize_policy_mode(v) {
            let key = normalize_policy_family_key(k);
            if !key.is_empty() {
                map.insert(key, mode.to_string());
            }
        }
    }
    map
}

fn lexical_normalize_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut out = std::path::PathBuf::new();
    for comp in path.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if matches!(out.components().next_back(), Some(std::path::Component::Normal(_))) {
                    out.pop();
                } else {
                    out.push(comp);
                }
            }
            other => out.push(other),
        }
    }
    out
}

fn canonicalize_or_lexical(path: &std::path::Path) -> std::path::PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    let mut probe = path.to_path_buf();
    let mut tail = Vec::new();
    while !probe.exists() {
        let Some(name) = probe.file_name().map(|n| n.to_os_string()) else {
            return lexical_normalize_path(path);
        };
        tail.push(name);
        if !probe.pop() {
            return lexical_normalize_path(path);
        }
    }
    let mut base = std::fs::canonicalize(&probe).unwrap_or_else(|_| lexical_normalize_path(&probe));
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    lexical_normalize_path(&base)
}

#[derive(Debug, Clone, Default)]
struct ThreadSqliteContext {
    profile_id: Option<String>,
    workspace_id: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct AgentSqliteMetadata {
    found: bool,
    allow_scheduling: Option<bool>,
    allow_messaging: Option<bool>,
    disabled_plugins: Vec<String>,
    place_display_names: Vec<String>,
}

fn open_kite_sqlite_readonly(db_path: &std::path::Path) -> Option<rusqlite::Connection> {
    if !db_path.is_file() {
        return None;
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(db_path, flags).ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    Some(conn)
}

fn default_kite_sqlite_paths() -> Vec<std::path::PathBuf> {
    let primary_dir = super::roaming_app_dir();
    #[allow(unused_mut)]
    let mut paths = vec![primary_dir.join("kite.sqlite")];
    #[cfg(not(test))]
    if let Some(parent) = primary_dir.parent() {
        let alt_folder = if super::app_data_folder() == "Kite Code" {
            "Kite Code Dev"
        } else {
            "Kite Code"
        };
        paths.push(parent.join(alt_folder).join("kite.sqlite"));
    }
    paths
}

fn load_thread_context_from_sqlite(
    db_path: &std::path::Path,
    session_or_thread: &str,
) -> Option<ThreadSqliteContext> {
    let raw = session_or_thread.trim();
    let stripped = raw.strip_prefix("thread:").unwrap_or(raw).trim();
    if stripped.is_empty() {
        return None;
    }
    let conn = open_kite_sqlite_readonly(db_path)?;
    let mut raw_data: Option<String> = conn
        .query_row(
            "SELECT data FROM threads WHERE id = ?1 LIMIT 1",
            rusqlite::params![stripped],
            |row| row.get(0),
        )
        .ok();
    if raw_data.is_none() {
        if let Some(resolved_tid) =
            super::hook::find_thread_id_by_provider_session_from_sqlite(db_path, stripped)
        {
            raw_data = conn
                .query_row(
                    "SELECT data FROM threads WHERE id = ?1 LIMIT 1",
                    rusqlite::params![resolved_tid],
                    |row| row.get(0),
                )
                .ok();
        }
    }
    let json_text = raw_data?;
    let parsed: Value = serde_json::from_str(&json_text).ok()?;
    let profile_id = parsed
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let workspace_id = parsed
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(ThreadSqliteContext {
        profile_id,
        workspace_id,
    })
}

fn load_agent_metadata_from_sqlite(
    db_path: &std::path::Path,
    agent_id: &str,
) -> AgentSqliteMetadata {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return AgentSqliteMetadata::default();
    }
    let Some(conn) = open_kite_sqlite_readonly(db_path) else {
        return AgentSqliteMetadata::default();
    };
    let row_res = conn.query_row(
        "SELECT allow_agent_scheduling, allow_agent_messaging, place_display_names, disabled_plugin_ids
         FROM agents WHERE id = ?1 LIMIT 1",
        rusqlite::params![aid],
        |row| {
            let sched = row.get::<_, Option<i64>>(0).ok().flatten().map(|v| v != 0);
            let msg = row.get::<_, Option<i64>>(1).ok().flatten().map(|v| v != 0);
            let places: Vec<String> = row
                .get::<_, Option<String>>(2)
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let disabled: Vec<String> = row
                .get::<_, Option<String>>(3)
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                .map(|list| {
                    let mut out = Vec::new();
                    for raw in list {
                        let norm = raw.trim().to_ascii_lowercase();
                        if !norm.is_empty() && !out.iter().any(|existing| existing == &norm) {
                            out.push(norm);
                        }
                    }
                    out
                })
                .unwrap_or_default();
            Ok(AgentSqliteMetadata {
                found: true,
                allow_scheduling: sched,
                allow_messaging: msg,
                disabled_plugins: disabled,
                place_display_names: places,
            })
        },
    );
    row_res.unwrap_or_default()
}

fn lookup_workspace_place_in_sqlite(db_path: &std::path::Path, place: &str) -> Option<String> {
    let trimmed = place.trim();
    if trimmed.is_empty() || !db_path.is_file() {
        return None;
    }
    let conn = open_kite_sqlite_readonly(db_path)?;
    let folder: String = conn
        .query_row(
            "SELECT folder_path FROM workspaces WHERE lower(display_name) = lower(?1) OR id = ?1 LIMIT 1",
            rusqlite::params![trimmed],
            |row| row.get(0),
        )
        .ok()?;
    let folder_trimmed = folder.trim();
    if !folder_trimmed.is_empty() && is_usable_workspace_dir(std::path::Path::new(folder_trimmed)) {
        Some(folder_trimmed.to_string())
    } else {
        None
    }
}

fn push_unique_root(roots: &mut Vec<std::path::PathBuf>, candidate: std::path::PathBuf) {
    let norm = canonicalize_or_lexical(&candidate);
    if !roots
        .iter()
        .any(|existing| canonicalize_or_lexical(existing) == norm)
    {
        roots.push(candidate);
    }
}

impl ToolPermissions {
    pub fn from_env() -> Self {
        Self::from_env_and_context_at(&McpCallContext::default(), None, None)
    }

    pub fn from_env_and_context(ctx: &McpCallContext) -> Self {
        let db_path = default_kite_sqlite_paths()
            .into_iter()
            .find(|p| p.is_file());
        Self::from_env_and_context_at(ctx, db_path.as_deref(), None)
    }

    pub(crate) fn from_env_and_context_at(
        ctx: &McpCallContext,
        explicit_db_path: Option<&std::path::Path>,
        agents_root: Option<&std::path::Path>,
    ) -> Self {
        let env_agent_id = env_opt_str("KITE_AGENT_ID");
        let env_allow_scheduling = std::env::var("KITE_ALLOW_SCHEDULING")
            .ok()
            .and_then(|v| parse_bool_env(&v));
        let env_allow_messaging = std::env::var("KITE_ALLOW_MESSAGING")
            .ok()
            .and_then(|v| parse_bool_env(&v));
        let env_disabled_plugins: Vec<String> = std::env::var("KITE_DISABLED_PLUGINS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let env_tool_policies = std::env::var("KITE_TOOL_POLICIES")
            .ok()
            .map(|raw| parse_tool_policies_env(&raw))
            .unwrap_or_default();
        let approved_tools = std::env::var("KITE_APPROVED_TOOLS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let env_authorized_roots = std::env::var_os("KITE_AUTHORIZED_ROOTS")
            .map(|raw| parse_authorized_roots_env(&raw))
            .filter(|roots| !roots.is_empty());

        let db_candidates: Vec<std::path::PathBuf> = match explicit_db_path {
            Some(p) => vec![p.to_path_buf()],
            None => default_kite_sqlite_paths(),
        };
        let lookup_session = ctx
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_ADDRESS"));

        let mut thread_ctx: Option<ThreadSqliteContext> = None;
        if let Some(sess) = lookup_session.as_deref() {
            for db in &db_candidates {
                if let Some(found) = load_thread_context_from_sqlite(db, sess) {
                    thread_ctx = Some(found);
                    break;
                }
            }
        }

        let agent_id = env_agent_id
            .or_else(|| {
                ctx.agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .or_else(|| thread_ctx.as_ref().and_then(|t| t.profile_id.clone()));

        let mut agent_meta = AgentSqliteMetadata::default();
        let mut sqlite_policies: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        let mut agent_db_path: Option<std::path::PathBuf> = None;

        if let Some(aid) = agent_id.as_deref() {
            for db in &db_candidates {
                if !db.is_file() {
                    continue;
                }
                let meta = load_agent_metadata_from_sqlite(db, aid);
                let raw_policies = super::hook::load_agent_tool_policies_from_sqlite(db, aid);
                if meta.found || !raw_policies.is_empty() {
                    agent_meta = meta;
                    for (k, v) in raw_policies {
                        if let Some(mode) = normalize_policy_mode(&v) {
                            let key = normalize_policy_family_key(&k);
                            if !key.is_empty() {
                                sqlite_policies.insert(key, mode.to_string());
                            }
                        }
                    }
                    agent_db_path = Some(db.clone());
                    break;
                }
            }
        }

        let mut disabled_plugins = env_disabled_plugins;
        for plug in agent_meta.disabled_plugins {
            if !disabled_plugins.iter().any(|existing| existing == &plug) {
                disabled_plugins.push(plug);
            }
        }

        let mut tool_policies = sqlite_policies;
        for (k, v) in env_tool_policies {
            tool_policies.insert(k, v);
        }

        let allow_scheduling = env_allow_scheduling
            .or(agent_meta.allow_scheduling)
            .unwrap_or(true);
        let allow_messaging = env_allow_messaging
            .or(agent_meta.allow_messaging)
            .unwrap_or(true);

        let mut fail_closed_places = false;
        let authorized_roots = if let Some(roots) = env_authorized_roots {
            roots
        } else if let Some(aid) = agent_id.as_deref() {
            if agent_meta.found {
                let mut roots = Vec::new();
                if let Some(ws_path) = ctx
                    .workspace_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let p = std::path::Path::new(ws_path);
                    if is_usable_workspace_dir(p) {
                        push_unique_root(&mut roots, p.to_path_buf());
                    }
                }
                let ws_ids = [
                    ctx.workspace_id.as_deref(),
                    thread_ctx.as_ref().and_then(|t| t.workspace_id.as_deref()),
                ];
                for ws_id in ws_ids.into_iter().flatten() {
                    let trimmed = ws_id.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let direct = std::path::Path::new(trimmed);
                    if is_usable_workspace_dir(direct) {
                        push_unique_root(&mut roots, direct.to_path_buf());
                        continue;
                    }
                    for db in agent_db_path.iter().chain(db_candidates.iter()) {
                        if let Some(folder) = lookup_workspace_folder_in_sqlite(db, trimmed) {
                            push_unique_root(&mut roots, std::path::PathBuf::from(folder));
                            break;
                        }
                    }
                }
                let mut has_explicit_places = false;
                for place in &agent_meta.place_display_names {
                    let trimmed = place.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    has_explicit_places = true;
                    let mut resolved_place = None;
                    for db in agent_db_path.iter().chain(db_candidates.iter()) {
                        if let Some(folder) = lookup_workspace_place_in_sqlite(db, trimmed) {
                            resolved_place = Some(std::path::PathBuf::from(folder));
                            break;
                        }
                    }
                    if let Some(folder) = resolved_place {
                        push_unique_root(&mut roots, folder);
                    } else {
                        let direct = std::path::Path::new(trimmed);
                        if is_usable_workspace_dir(direct) {
                            push_unique_root(&mut roots, direct.to_path_buf());
                        }
                    }
                }
                if !has_explicit_places && is_argos_primary_agent_id_str(aid) {
                    for db in agent_db_path.iter().chain(db_candidates.iter()) {
                        for folder in lookup_all_workspace_folders_in_sqlite(db) {
                            push_unique_root(&mut roots, std::path::PathBuf::from(folder));
                        }
                    }
                }
                let agent_home = match agents_root {
                    Some(root) => root.join(aid),
                    None => crate::agent_mind::agents_root().join(aid),
                };
                push_unique_root(&mut roots, agent_home);
                roots
            } else {
                fail_closed_places = true;
                Vec::new()
            }
        } else {
            Vec::new()
        };

        Self {
            agent_id,
            allow_scheduling,
            allow_messaging,
            disabled_plugins,
            tool_policies,
            approved_tools,
            authorized_roots,
            fail_closed_places,
        }
    }

    pub fn tool_family_for_name(tool_name: &str) -> &'static str {
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        match canon.as_str() {
            "kite_tasks" | "kite_agent_items" => "tasks",
            "kite_ctx"
            | "kite_batch_search"
            | "kite_outline"
            | "kite_read_slices"
            | "kite_run_checks"
            | "kite_web_fetch" => "ctx",
            "kite_diff" => "diff",
            "kite_browser" => "browser",
            "kite_android" => "android",
            "kite_show" => "show",
            "kite_memory" | "kite_skill" => "memory",
            "kite_thread" | "kite_bg_task" => "thread",
            "kite_routine" | "kite_agent_suggest" | "kite_campaign" => "routine",
            "kite_teammate" => "teammate",
            "kite_subagent_run"
            | "kite_subagent_send"
            | "kite_subagent_wait"
            | "kite_subagent_read"
            | "kite_swarm" => "subagents",
            _ => "custom",
        }
    }

    pub fn policy_for_tool(&self, tool_name: &str) -> &str {
        let raw_lower = tool_name.trim().to_ascii_lowercase();
        if let Some(mode) = self.tool_policies.get(&raw_lower) {
            return mode.as_str();
        }
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        if let Some(mode) = self.tool_policies.get(&canon) {
            return mode.as_str();
        }
        let family = Self::tool_family_for_name(&canon);
        if let Some(mode) = self.tool_policies.get(family) {
            return mode.as_str();
        }
        let legacy_alias = match family {
            "thread" => Some("threads"),
            "routine" => Some("routines"),
            "teammate" => Some("teammates"),
            _ => None,
        };
        if let Some(alias) = legacy_alias {
            if let Some(mode) = self.tool_policies.get(alias) {
                return mode.as_str();
            }
        }
        "allow"
    }

    pub fn is_plugin_disabled(&self, plugin: &str) -> bool {
        let target = plugin.trim().to_ascii_lowercase();
        self.disabled_plugins.iter().any(|p| p == &target)
    }

    pub fn is_tool_allowed(&self, tool_name: &str) -> Result<(), String> {
        let raw_lower = tool_name.trim().to_ascii_lowercase();
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        let dispatch_disabled =
            self.is_plugin_disabled("kite-dispatch") || self.is_plugin_disabled("dispatch");
        if dispatch_disabled
            && matches!(
                canon.as_str(),
                "kite_subagent_run"
                    | "kite_subagent_send"
                    | "kite_subagent_wait"
                    | "kite_subagent_read"
                    | "kite_swarm"
            )
        {
            return Err(format!(
                "Permission denied: plugin 'kite-dispatch' is disabled for this agent ({tool_name})."
            ));
        }
        if self.is_plugin_disabled(&raw_lower) || self.is_plugin_disabled(&canon) {
            return Err(format!(
                "Permission denied: tool '{tool_name}' is disabled for this agent."
            ));
        }
        let pack_disabled = match canon.as_str() {
            "kite_thread" => self.is_plugin_disabled("thread") || self.is_plugin_disabled("kite-thread"),
            "kite_bg_task" => {
                self.is_plugin_disabled("bg-task")
                    || self.is_plugin_disabled("kite-bg-task")
                    || self.is_plugin_disabled("thread")
                    || self.is_plugin_disabled("kite-thread")
            }
            "kite_memory" => {
                self.is_plugin_disabled("memory")
                    || self.is_plugin_disabled("kite-memory")
            }
            "kite_skill" => {
                self.is_plugin_disabled("skill")
                    || self.is_plugin_disabled("skills")
                    || self.is_plugin_disabled("kite-skill")
                    || self.is_plugin_disabled("memory")
                    || self.is_plugin_disabled("kite-memory")
            }
            "kite_routine" | "kite_agent_suggest" | "kite_campaign" => {
                self.is_plugin_disabled("routine")
                    || self.is_plugin_disabled("routines")
                    || self.is_plugin_disabled("kite-routine")
            }
            "kite_teammate" => {
                self.is_plugin_disabled("teammate")
                    || self.is_plugin_disabled("teammates")
                    || self.is_plugin_disabled("kite-teammate")
            }
            "kite_tasks" | "kite_agent_items" => {
                self.is_plugin_disabled("tasks") || self.is_plugin_disabled("kite-tasks")
            }
            "kite_ctx"
            | "kite_batch_search"
            | "kite_outline"
            | "kite_read_slices"
            | "kite_run_checks"
            | "kite_web_fetch" => {
                self.is_plugin_disabled("ctx") || self.is_plugin_disabled("kite-ctx")
            }
            "kite_diff" => self.is_plugin_disabled("diff") || self.is_plugin_disabled("kite-diff"),
            "kite_browser" => {
                self.is_plugin_disabled("browser") || self.is_plugin_disabled("kite-browser")
            }
            "kite_android" => {
                self.is_plugin_disabled("android") || self.is_plugin_disabled("kite-android")
            }
            "kite_show" => {
                self.is_plugin_disabled("show") || self.is_plugin_disabled("kite-show")
            }
            _ => false,
        };
        if pack_disabled {
            return Err(format!(
                "Permission denied: tool pack for '{tool_name}' is disabled in disabled_plugin_ids."
            ));
        }
        if canon == "kite_routine" && !self.allow_scheduling {
            return Err(
                "Permission denied: allowAgentScheduling is disabled for this agent.".to_string(),
            );
        }
        if canon == "kite_teammate" && !self.allow_messaging {
            return Err(
                "Permission denied: allowAgentMessaging is disabled for this agent.".to_string(),
            );
        }
        if self.policy_for_tool(tool_name).eq_ignore_ascii_case("deny") {
            return Err(format!(
                "Permission denied: tool policy for '{tool_name}' (family '{}') is set to 'deny'.",
                Self::tool_family_for_name(&canon)
            ));
        }
        Ok(())
    }

    pub fn validate_path_against_places(&self, raw_path: &str) -> Result<(), String> {
        if self.fail_closed_places {
            return Err(
                "Path rejected: unable to verify authorized agent Places for this session."
                    .to_string(),
            );
        }
        if self.authorized_roots.is_empty() {
            return Ok(());
        }
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let req_path = std::path::Path::new(trimmed);
        let candidates: Vec<std::path::PathBuf> = if req_path.is_absolute() {
            vec![canonicalize_or_lexical(req_path)]
        } else {
            self.authorized_roots
                .iter()
                .map(|root| canonicalize_or_lexical(&root.join(req_path)))
                .collect()
        };
        let norm_roots: Vec<std::path::PathBuf> = self
            .authorized_roots
            .iter()
            .map(|r| canonicalize_or_lexical(r))
            .collect();
        let allowed = candidates
            .iter()
            .any(|cand| norm_roots.iter().any(|root| cand.starts_with(root)));
        if allowed {
            Ok(())
        } else {
            Err(format!(
                "Path rejected: '{trimmed}' is outside the authorized agent Places."
            ))
        }
    }

    pub fn check_call_permissions(&self, tool_name: &str, args: &Value) -> Result<(), String> {
        self.is_tool_allowed(tool_name)?;
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        if canon == "kite_memory" {
            let target = args
                .get("target")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("agent");
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let is_project_memory_op =
                target.eq_ignore_ascii_case("project") || is_project_memory_action(action);
            if is_project_memory_op {
                if self.is_plugin_disabled("ctx") || self.is_plugin_disabled("kite-ctx") {
                    return Err(
                        "Permission denied: tool pack 'kite-ctx' for project memory is disabled in disabled_plugin_ids."
                            .to_string(),
                    );
                }
                let cwd_opt = args
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(cwd) = cwd_opt {
                    self.validate_path_against_places(cwd)?;
                }
                if let Some(pk) = args
                    .get("project_key")
                    .or_else(|| args.get("projectKey"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let norm_pk = kite_ctx::normalize_project_slug(pk);
                    validate_mcp_project_key_against_places(self, &norm_pk, cwd_opt)?;
                }
                if action == "merge_projects" {
                    if let Some(to_key) = args
                        .get("to_key")
                        .or_else(|| args.get("toKey"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let norm_to = kite_ctx::normalize_project_slug(to_key);
                        validate_mcp_project_key_against_places(self, &norm_to, cwd_opt)?;
                    }
                    if let Some(arr) = args
                        .get("from_keys")
                        .or_else(|| args.get("fromKeys"))
                        .and_then(Value::as_array)
                    {
                        for item in arr {
                            if let Some(raw_from) = item
                                .as_str()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                let norm_from = kite_ctx::normalize_project_slug(raw_from);
                                validate_mcp_project_key_against_places(self, &norm_from, cwd_opt)?;
                            }
                        }
                    }
                }
            }
        }
        if canon == "kite_bg_task" {
            if let Some(cwd) = args.get("cwd").and_then(Value::as_str) {
                self.validate_path_against_places(cwd)?;
            }
        }
        if matches!(
            tool_name,
            "kite_ctx"
                | "kite_diff"
                | "kite_batch_search"
                | "kite_outline"
                | "kite_read_slices"
                | "kite_run_checks"
        ) {
            if let Some(path) = args.get("path").and_then(Value::as_str) {
                self.validate_path_against_places(path)?;
            }
            if let Some(cwd) = args.get("cwd").and_then(Value::as_str) {
                self.validate_path_against_places(cwd)?;
            }
            if let Some(out_dir) = args
                .get("out_dir")
                .or_else(|| args.get("outDir"))
                .and_then(Value::as_str)
            {
                self.validate_path_against_places(out_dir)?;
            }
            if let Some(paths) = args.get("paths").and_then(Value::as_array) {
                for p in paths.iter().filter_map(Value::as_str) {
                    self.validate_path_against_places(p)?;
                }
            }
            if let Some(outlines) = args.get("outlines").and_then(Value::as_array) {
                for p in outlines.iter().filter_map(Value::as_str) {
                    self.validate_path_against_places(p)?;
                }
            }
            if let Some(queries) = args.get("queries").and_then(Value::as_array) {
                for q in queries {
                    if let Some(p) = q.get("path").and_then(Value::as_str) {
                        self.validate_path_against_places(p)?;
                    }
                }
            }
            if let Some(commands) = args
                .get("commands")
                .or_else(|| args.get("jobs"))
                .and_then(Value::as_array)
            {
                for c in commands {
                    if let Some(p) = c.get("cwd").and_then(Value::as_str) {
                        self.validate_path_against_places(p)?;
                    }
                }
            }
            if let Some(slices) = args.get("slices").and_then(Value::as_array) {
                for s in slices {
                    if let Some(p) = s.get("path").and_then(Value::as_str) {
                        self.validate_path_against_places(p)?;
                    }
                }
            }
            if let Some(ranges) = args
                .get("lineRanges")
                .or_else(|| args.get("line_ranges"))
                .and_then(Value::as_array)
            {
                for raw in ranges.iter().filter_map(Value::as_str) {
                    let path_to_check = kite_ctx::parse_line_range_spec(raw)
                        .map(|spec| spec.path)
                        .unwrap_or_else(|| raw.to_string());
                    self.validate_path_against_places(&path_to_check)?;
                }
            }
        }
        Ok(())
    }
}

fn default_audit_db_path() -> Option<std::path::PathBuf> {
    if cfg!(test) {
        return None;
    }
    Some(super::roaming_app_dir().join("kite.sqlite"))
}

fn record_mcp_policy_denial_with_thread_at(
    db_path: &std::path::Path,
    perms: &ToolPermissions,
    ctx_thread_id: Option<&str>,
    tool_name: &str,
    reason: &str,
) {
    if !db_path.is_file() {
        return;
    }
    let Ok(conn) = rusqlite::Connection::open(db_path) else {
        return;
    };
    let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_audit_log (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            thread_id TEXT,
            tool_name TEXT NOT NULL,
            tool_family TEXT NOT NULL,
            verdict TEXT NOT NULL,
            reason TEXT,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            skill_event TEXT,
            created_at_unix_ms INTEGER NOT NULL
        );",
    );
    let agent_id = perms
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("anonymous");
    let thread_id = ctx_thread_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("KITE_ADDRESS")
                .ok()
                .map(|s| {
                    let trimmed = s.trim();
                    trimmed.strip_prefix("thread:").unwrap_or(trimmed).to_string()
                })
                .filter(|s| !s.is_empty())
        });
    let family = ToolPermissions::tool_family_for_name(tool_name);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let bounded_reason: String = reason.chars().take(500).collect();
    let _ = conn.execute(
        "INSERT OR REPLACE INTO agent_audit_log (
            id, agent_id, thread_id, tool_name, tool_family,
            verdict, reason, duration_ms, skill_event, created_at_unix_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'denied', ?6, 0, NULL, ?7)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            agent_id,
            thread_id,
            tool_name,
            family,
            bounded_reason,
            now_ms,
        ],
    );
}

/// Return the MCP tool catalog filtered by caller [`ToolPermissions`].
/// Recursively strip numeric/array range keywords (`minimum`, `maximum`, `minItems`, `maxItems`)
/// from a JSON Schema object for strict JSON-Schema-subset hosts (`--schema-compat=minimal`).
pub fn strip_schema_compat_keywords(val: &mut Value) {
    match val {
        Value::Object(map) => {
            map.remove("minimum");
            map.remove("maximum");
            map.remove("minItems");
            map.remove("maxItems");
            for child in map.values_mut() {
                strip_schema_compat_keywords(child);
            }
        }
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                strip_schema_compat_keywords(item);
            }
        }
        _ => {}
    }
}

fn resolve_mcp_prune_repo_key(ctx: &McpCallContext) -> String {
    if let Some(ws) = ctx
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return kite_ctx::economy_config::derive_canonical_repo_key(std::path::Path::new(ws));
    }
    if let Some(ws) = env_opt_str("KITE_WORKSPACE_PATH") {
        return kite_ctx::economy_config::derive_canonical_repo_key(std::path::Path::new(&ws));
    }
    if let Ok(cwd) = std::env::current_dir() {
        return kite_ctx::economy_config::derive_canonical_repo_key(&cwd);
    }
    "default".to_string()
}

fn resolve_mcp_prune_role(ctx: &McpCallContext) -> String {
    if let Some(role) = ctx
        .role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return role.to_string();
    }
    if let Some(role) = env_opt_str("KITE_SUBAGENT_ROLE").or_else(|| env_opt_str("KITE_ROLE")) {
        return role;
    }
    if ctx.allow_learning_mutations {
        return "learning-curator".to_string();
    }
    "default".to_string()
}

pub fn tool_definitions_for_with_options(
    perms: &ToolPermissions,
    allow_tools: Option<&[String]>,
    schema_compat_minimal: bool,
) -> Vec<Value> {
    tool_definitions_for_with_options_and_context(
        perms,
        allow_tools,
        schema_compat_minimal,
        &McpCallContext::default(),
    )
}

fn tool_definitions_for_with_options_and_context(
    perms: &ToolPermissions,
    allow_tools: Option<&[String]>,
    schema_compat_minimal: bool,
    ctx: &McpCallContext,
) -> Vec<Value> {
    let ctx_engine = open_mcp_ctx_engine();
    let repo_key = resolve_mcp_prune_repo_key(ctx);
    let role = resolve_mcp_prune_role(ctx);
    let env_pinned = env_mcp_tool_subset();
    let mut role_pinned: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for &t in READ_ONLY_ROLE_TOOLS {
        role_pinned.insert(t);
    }
    for &t in LEARNING_CURATOR_ROLE_TOOLS {
        role_pinned.insert(t);
    }
    role_pinned.insert("kite_swarm");
    role_pinned.insert("deferred_wait");
    if let Some(ref env_tools) = env_pinned {
        for t in env_tools {
            role_pinned.insert(t.as_str());
        }
    }

    tool_definitions()
        .into_iter()
        .filter(|tool| {
            let Some(name) = tool.get("name").and_then(Value::as_str) else {
                return false;
            };
            if perms.is_tool_allowed(name).is_err() {
                return false;
            }
            if let Some(subset) = allow_tools {
                if !subset.is_empty()
                    && !subset
                        .iter()
                        .any(|allowed| allowed.eq_ignore_ascii_case(name))
                {
                    return false;
                }
            }
            if let Some(ref engine) = ctx_engine {
                if kite_ctx::tool_prune::McpToolFilter::should_hide_in_tools_list(
                    engine.store(),
                    &repo_key,
                    "kite-dispatch",
                    &role,
                    name,
                    &role_pinned,
                ) {
                    return false;
                }
            }
            true
        })
        .map(|mut tool| {
            if schema_compat_minimal {
                if let Some(schema) = tool.get_mut("inputSchema") {
                    strip_schema_compat_keywords(schema);
                }
            }
            if let Some(name) = tool.get("name").and_then(Value::as_str) {
                if EAGER_LOAD_CORE_TOOLS.contains(&name) {
                    if let Some(obj) = tool.as_object_mut() {
                        obj.insert(
                            "_meta".to_string(),
                            json!({ "anthropic/alwaysLoad": true }),
                        );
                    }
                }
            }
            tool
        })
        .collect()
}

const EAGER_LOAD_CORE_TOOLS: &[&str] = &[
    "kite_batch_search",
    "kite_outline",
    "kite_read_slices",
    "kite_run_checks",
    "kite_web_fetch",
    "kite_bg_task",
    "kite_ctx",
];

/// Focused read-only MCP tool subset for research, review, and verification workers.
pub const READ_ONLY_ROLE_TOOLS: &[&str] = &[
    "kite_ctx",
    "kite_diff",
    "kite_memory",
    "kite_batch_search",
    "kite_outline",
    "kite_read_slices",
    "kite_run_checks",
    "kite_web_fetch",
    "kite_skill",
];

/// Focused MCP tool subset for async background learning review workers (`learning-curator`),
/// strictly whitelisted to skill refinement and memory updates with zero code/shell/subagent power.
pub const LEARNING_CURATOR_ROLE_TOOLS: &[&str] = &["kite_skill", "kite_memory"];

fn is_learning_curator_role(role: &str) -> bool {
    matches!(
        role.trim().to_ascii_lowercase().as_str(),
        "learning-curator" | "learning_curator"
    )
}

/// Returns a focused MCP tool subset for specialist roles (`tracker`, `researcher`,
/// `architect`, `analyst`, `sentinel`, `security`, `perf`, `watcher`, `monitor`,
/// `narrator`, `reviewer`, `verifier`, `readonly`, or `learning-curator`).
/// Returns `None` (full allowed set per [`ToolPermissions`]) for coordinator/writer/general roles.
pub fn tool_subset_for_role(role: &str) -> Option<&'static [&'static str]> {
    let normalized = role.trim().to_ascii_lowercase();
    if is_learning_curator_role(&normalized) {
        return Some(LEARNING_CURATOR_ROLE_TOOLS);
    }
    match normalized.as_str() {
        "tracker"
        | "explorer"
        | "explore"
        | "mapper"
        | "research"
        | "researcher"
        | "architect"
        | "designer"
        | "planner"
        | "analyst"
        | "forensics"
        | "triage"
        | "sentinel"
        | "verifier"
        | "audit"
        | "auditor"
        | "qa"
        | "security"
        | "sec"
        | "appsec"
        | "perf"
        | "performance"
        | "optimizer"
        | "watcher"
        | "monitor"
        | "narrator"
        | "observer"
        | "review"
        | "reviewer"
        | "code reviewer"
        | "code-reviewer"
        | "spec verifier"
        | "spec-verifier"
        | "pr reviewer"
        | "pr-reviewer"
        | "readonly"
        | "read-only"
        | "read_only" => Some(READ_ONLY_ROLE_TOOLS),
        _ => None,
    }
}

fn env_mcp_tool_subset() -> Option<Vec<String>> {
    std::env::var("KITE_MCP_TOOLS")
        .ok()
        .map(|raw| {
            raw.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
}

fn env_role_tool_subset() -> Option<Vec<String>> {
    let role = env_opt_str("KITE_SUBAGENT_ROLE").or_else(|| env_opt_str("KITE_ROLE"))?;
    tool_subset_for_role(&role).map(|tools| tools.iter().map(|s| (*s).to_string()).collect())
}

fn subset_is_exact_readonly_role_tools(tools: &[String]) -> bool {
    tools.len() == READ_ONLY_ROLE_TOOLS.len()
        && READ_ONLY_ROLE_TOOLS
            .iter()
            .all(|required| tools.iter().any(|t| t.eq_ignore_ascii_case(required)))
}

fn subset_is_readonly_role_tools(tools: &[String]) -> bool {
    !tools.is_empty()
        && tools.iter().all(|name| {
            READ_ONLY_ROLE_TOOLS
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(name))
                || name.eq_ignore_ascii_case("kite_swarm")
        })
}

pub(crate) fn is_readonly_swarm_allowed_action(action: &str) -> bool {
    matches!(action, "post" | "read" | "status" | "view" | "wait")
}

pub(crate) fn is_readonly_memory_allowed_action(action: &str) -> bool {
    matches!(
        action,
        "read"
            | "search"
            | "search_project"
            | "get_observation"
            | "project_context"
            | "review_queue"
            | "list_topics"
            | "list_learned"
            | "current_project"
            | "timeline"
            | "list_projects"
            | "list_conflicts"
            | "pending_judgments"
            | "search_prompts"
            | "suggest_topic_key"
            | "doctor"
    )
}

pub(crate) fn is_project_memory_action(action: &str) -> bool {
    matches!(
        action,
        "save_observation"
            | "update_observation"
            | "delete_observation"
            | "search_project"
            | "get_observation"
            | "project_context"
            | "current_project"
            | "timeline"
            | "list_projects"
            | "list_conflicts"
            | "pending_judgments"
            | "search_prompts"
            | "suggest_topic_key"
            | "doctor"
            | "relate"
            | "judge"
            | "judge_many"
            | "compare"
            | "pin"
            | "review_queue"
            | "mark_reviewed"
            | "consolidate"
            | "merge_projects"
            | "capture_passive"
            | "save_prompt"
            | "session_start"
            | "session_summary"
            | "session_end"
            | "session_finalize"
            | "git_sync_export"
            | "git_sync_import"
    )
}

pub(crate) fn is_mutating_project_memory_action(action: &str, target: &str) -> bool {
    !is_readonly_memory_allowed_action(action)
        && (is_project_memory_action(action) || target.eq_ignore_ascii_case("project"))
}

pub(crate) fn is_readonly_skill_allowed_action(action: &str) -> bool {
    matches!(action, "list" | "view" | "history")
}

struct EffectiveToolSubset {
    subset: Option<Vec<String>>,
    is_readonly_role: bool,
    is_readonly_swarm_worker: bool,
}

fn effective_tool_subset_with_kind(ctx: &McpCallContext) -> EffectiveToolSubset {
    let is_swarm_member = ctx.resolved_swarm_member().is_some();
    let env_role = env_opt_str("KITE_SUBAGENT_ROLE")
        .or_else(|| env_opt_str("KITE_ROLE"))
        .unwrap_or_default();
    let is_learning_curator = ctx.allow_learning_mutations || is_learning_curator_role(&env_role);
    let role_subset = env_role_tool_subset().map(|mut tools| {
        if is_swarm_member && !tools.iter().any(|t| t.eq_ignore_ascii_case("kite_swarm")) {
            tools.push("kite_swarm".to_string());
        }
        tools
    });
    let ctx_tools = ctx.tool_subset.as_ref().filter(|v| !v.is_empty()).cloned();
    let env_tools = if ctx_tools.is_none() {
        env_mcp_tool_subset()
    } else {
        None
    };

    let mut is_readonly_role = false;
    let subset = match (ctx_tools, env_tools, role_subset) {
        (Some(mut explicit), _, Some(role_tools)) => {
            if is_swarm_member
                && subset_is_exact_readonly_role_tools(&explicit)
                && !explicit.iter().any(|t| t.eq_ignore_ascii_case("kite_swarm"))
            {
                explicit.push("kite_swarm".to_string());
            }
            is_readonly_role = !is_learning_curator && subset_is_readonly_role_tools(&explicit);
            let intersected: Vec<String> = explicit
                .into_iter()
                .filter(|name| role_tools.iter().any(|r| r.eq_ignore_ascii_case(name)))
                .collect();
            Some(if intersected.is_empty() {
                vec!["__kite_no_tools_allowed__".to_string()]
            } else {
                intersected
            })
        }
        (Some(mut explicit), _, None) => {
            if subset_is_exact_readonly_role_tools(&explicit)
                && is_swarm_member
                && !explicit.iter().any(|t| t.eq_ignore_ascii_case("kite_swarm"))
            {
                explicit.push("kite_swarm".to_string());
            }
            is_readonly_role = !is_learning_curator && subset_is_readonly_role_tools(&explicit);
            Some(explicit)
        }
        (None, Some(explicit), Some(role_tools)) => {
            is_readonly_role = !is_learning_curator;
            let intersected: Vec<String> = explicit
                .into_iter()
                .filter(|name| role_tools.iter().any(|r| r.eq_ignore_ascii_case(name)))
                .collect();
            Some(if intersected.is_empty() {
                vec!["__kite_no_tools_allowed__".to_string()]
            } else {
                intersected
            })
        }
        (None, Some(explicit), None) => {
            is_readonly_role = !is_learning_curator && subset_is_readonly_role_tools(&explicit);
            Some(explicit)
        }
        (None, None, Some(role_tools)) => {
            is_readonly_role = !is_learning_curator;
            Some(role_tools)
        }
        (None, None, None) => None,
    };
    EffectiveToolSubset {
        subset,
        is_readonly_role,
        is_readonly_swarm_worker: is_readonly_role && is_swarm_member,
    }
}

fn effective_tool_subset(ctx: &McpCallContext) -> Option<Vec<String>> {
    effective_tool_subset_with_kind(ctx).subset
}

pub fn tool_definitions_for(perms: &ToolPermissions) -> Vec<Value> {
    tool_definitions_for_context(perms, &McpCallContext::default())
}

pub fn tool_definitions_for_context(perms: &ToolPermissions, ctx: &McpCallContext) -> Vec<Value> {
    let subset = effective_tool_subset(ctx);
    let minimal = std::env::var("KITE_MCP_SCHEMA_COMPAT")
        .ok()
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("minimal"));
    tool_definitions_for_with_options_and_context(perms, subset.as_deref(), minimal, ctx)
}

fn tool_result(text: impl Into<String>, is_error: bool) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": text.into()
            }
        ],
        "isError": is_error
    })
}

pub(crate) fn extract_text_from_cli_output(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        let receipt = val.get("receipt").unwrap_or(&val);
        if let Some(text) = receipt.get("text").and_then(Value::as_str) {
            if !text.trim().is_empty() {
                return text.to_string();
            }
        }
        if let Some(text_out) = val.get("textOut").and_then(Value::as_str) {
            if !text_out.trim().is_empty() {
                return text_out.to_string();
            }
        }
    }
    trimmed.to_string()
}

fn extract_timeout_address(raw: &str) -> Option<String> {
    let val = serde_json::from_str::<Value>(raw.trim()).ok()?;
    let receipt = val.get("receipt").unwrap_or(&val);
    let addr = receipt
        .get("address")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some(normalize_thread_target(addr))
}

fn is_timeout_output(raw: &str) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(raw.trim()) else {
        return false;
    };
    let receipt = val.get("receipt").unwrap_or(&val);
    receipt
        .get("error")
        .and_then(Value::as_str)
        .is_some_and(|e| e.trim().eq_ignore_ascii_case("timeout"))
}

fn detect_worker_stall_signal(excerpt: &str) -> Option<&'static str> {
    let lower = excerpt.to_ascii_lowercase();
    if lower.contains("vcvars64") || lower.contains("vcvarsall") {
        Some("vcvars64 cache thrash")
    } else if lower.contains("--target-dir") || lower.contains("scratch\\cargo-target") || lower.contains("scratch/cargo-target") {
        Some("cold CARGO_TARGET_DIR override")
    } else if lower.contains("os error 5") || lower.contains("acceso denegado") || lower.contains("0xc0000142") || lower.contains("kernel32.lib") {
        Some("Windows sandbox denial — send BypassSandbox:true tip")
    } else if lower.contains("enotfound") && lower.contains("registry.npmjs.org") {
        Some("missing node_modules junction in worktree")
    } else if lower.contains("blocking waiting for file lock") {
        Some("Cargo build-directory lock contention")
    } else if lower.contains("terminated by signal") {
        Some("repeatedly canceled command")
    } else {
        None
    }
}

fn format_active_subagent_wait_diagnostics<'a>(
    targets: &[String],
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> String {
    let mut lines = Vec::new();
    for target in targets.iter().take(6) {
        let read_argv = vec![
            "kite".to_string(),
            "dispatch".to_string(),
            "read".to_string(),
            target.clone(),
            "--last".to_string(),
        ];
        let (code, raw_out) = runner(&read_argv);
        if code != 0 || raw_out.trim().is_empty() {
            continue;
        }
        let extracted = extract_text_from_cli_output(&raw_out);
        let collapsed: String = extracted
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if collapsed.is_empty() {
            continue;
        }
        let stall = detect_worker_stall_signal(&collapsed);
        let excerpt: String = collapsed.chars().take(160).collect();
        let suffix = if collapsed.chars().count() > 160 { "..." } else { "" };
        if let Some(signal) = stall {
            lines.push(format!(
                "- {target} [STALL WARNING: {signal}] — {excerpt}{suffix}"
            ));
        } else {
            lines.push(format!("- {target}: {excerpt}{suffix}"));
        }
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!("\nLive worker snapshot:\n{}", lines.join("\n"))
    }
}

fn read_and_format_settled_subagent<'a>(
    target: &str,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> String {
    let read_argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "read".to_string(),
        target.to_string(),
        "--last".to_string(),
    ];
    let (_read_code, read_out) = runner(&read_argv);
    let text = truncate_tail_chars(
        &extract_text_from_cli_output(&read_out),
        MAX_MCP_READ_CHARS,
    );
    let child_id = target.strip_prefix("thread:").unwrap_or(target);
    super::format_subagent_wait_output(&text, child_id)
}

pub fn build_subagent_run_argv(args: &Value) -> Result<Vec<String>, String> {
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "run".to_string(),
        "--via".to_string(),
        "thread".to_string(),
    ];

    if let Some(role) = args
        .get("role")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--role".to_string());
        argv.push(role.to_string());
    }
    if let Some(provider) = args
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--provider".to_string());
        argv.push(provider.to_string());
    }
    if let Some(model) = args
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--model".to_string());
        argv.push(model.to_string());
    }
    if let Some(effort) = args
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--effort".to_string());
        argv.push(effort.to_string());
    }
    if let Some(workspace) = args
        .get("workspace")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--workspace".to_string());
        argv.push(normalize_workspace_arg(workspace).to_string());
    }
    if let Some(ws_path) = args
        .get("workspace_path")
        .or_else(|| args.get("workspacePath"))
        .or_else(|| args.get("cwd"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--cwd".to_string());
        argv.push(ws_path.to_string());
    }
    if let Some(host) = args
        .get("host")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--host".to_string());
        argv.push(host.to_string());
    }
    if let Some(parent_raw) = args
        .get("parent_thread_id")
        .or_else(|| args.get("parentThreadId"))
        .or_else(|| args.get("from_thread"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let normalized = normalize_thread_target(parent_raw);
        if !normalized.is_empty() {
            argv.push("--parent".to_string());
            argv.push(normalized);
        }
    }
    if args
        .get("override_stack")
        .or_else(|| args.get("overrideStack"))
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        argv.push("--override-stack".to_string());
    }
    let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(true);
    if wait {
        argv.push("--wait".to_string());
    }
    let timeout_ms = bounded_mcp_timeout_ms(args);
    argv.push("--timeout-ms".to_string());
    argv.push(timeout_ms.to_string());

    let mut task_count = 0usize;
    if let Some(tasks) = args.get("tasks").and_then(Value::as_array) {
        for entry in tasks {
            if let Some(t) = entry.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--task".to_string());
                argv.push(t.to_string());
                task_count += 1;
            }
        }
    }

    if let Some(n) = args.get("n").and_then(Value::as_u64) {
        let clamped = n.clamp(1, 8);
        if clamped > 1 {
            argv.push("--count".to_string());
            argv.push(clamped.to_string());
        }
    }

    let single_task = args
        .get("task")
        .or_else(|| args.get("prompt"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(t) = single_task {
        argv.push(t.to_string());
        task_count += 1;
    }

    if task_count == 0 {
        return Err(
            "kite_subagent_run requires either 'task' (string) or a non-empty 'tasks' array."
                .to_string(),
        );
    }

    Ok(argv)
}

fn build_swarm_add_member_argv(
    member: &Value,
    default_override_stack: bool,
    default_fork: Option<&str>,
) -> Result<Vec<String>, String> {
    let name = member
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Swarm member requires a non-empty 'name'.".to_string())?;
    let tasks: Vec<String> = member
        .get("tasks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    let brief = member
        .get("brief")
        .or_else(|| member.get("message"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if brief.is_none() && tasks.is_empty() {
        return Err(format!(
            "Swarm member '{name}' requires a non-empty 'brief' or 'tasks'."
        ));
    }

    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "swarm".to_string(),
        "add".to_string(),
        "--name".to_string(),
        name.to_string(),
    ];
    if let Some(provider) = member
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--provider".to_string());
        argv.push(provider.to_string());
    }
    if let Some(model) = member
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--model".to_string());
        argv.push(model.to_string());
    }
    if let Some(effort) = member
        .get("effort")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--effort".to_string());
        argv.push(effort.to_string());
    }
    if let Some(workspace) = member
        .get("workspace")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--workspace".to_string());
        argv.push(normalize_workspace_arg(workspace).to_string());
    }
    if let Some(role) = member
        .get("role")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--role".to_string());
        argv.push(role.to_string());
    }
    if let Some(system_role) = member
        .get("system_role")
        .or_else(|| member.get("systemRole"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--system-role".to_string());
        argv.push(system_role.to_string());
    }
    if let Some(channel) = member
        .get("channel")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        argv.push("--channel".to_string());
        argv.push(channel.to_string());
    }
    if let Some(fork) = member
        .get("fork")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(default_fork)
    {
        argv.push("--fork".to_string());
        argv.push(fork.to_string());
    }
    if let Some(n) = member
        .get("n")
        .or_else(|| member.get("count"))
        .and_then(Value::as_u64)
    {
        argv.push("--n".to_string());
        argv.push(n.to_string());
    }
    for task in &tasks {
        argv.push("--task".to_string());
        argv.push(task.clone());
    }
    let override_stack = member
        .get("override_stack")
        .or_else(|| member.get("overrideStack"))
        .and_then(Value::as_bool)
        .unwrap_or(default_override_stack);
    if override_stack {
        argv.push("--override-stack".to_string());
    }
    if let Some(brief_text) = brief {
        argv.push("--brief".to_string());
        argv.push(brief_text.to_string());
    }
    Ok(argv)
}

/// Execute a `tools/call` request using an injectable CLI runner for testability.
pub fn call_tool_with<'a>(
    name: &str,
    args: &Value,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    call_tool_with_permissions(name, args, &ToolPermissions::default(), runner)
}

fn format_compact_host_facts(hf: &Value) -> String {
    let visited = hf
        .get("visitedOrigins")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let blocked = hf
        .get("blockedOrigins")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let ce = hf.get("consoleErrorCount").and_then(Value::as_u64).unwrap_or(0);
    let ne = hf.get("networkErrorCount").and_then(Value::as_u64).unwrap_or(0);
    let paused = hf.get("pausedForAuth").and_then(Value::as_bool).unwrap_or(false);
    let pending = hf.get("pendingApprovals").and_then(Value::as_u64).unwrap_or(0);
    let shot = hf.get("lastScreenshotSha256").and_then(Value::as_str);
    let dlg = hf
        .get("activeDialog")
        .and_then(|d| d.get("dialogType").or_else(|| d.get("kind")).and_then(Value::as_str));

    let mut line = format!("hostFacts: visited=[{visited}] errors=console:{ce}/net:{ne}");
    if !blocked.is_empty() {
        line.push_str(&format!(" blocked=[{blocked}]"));
    }
    if paused {
        line.push_str(" paused=true");
    }
    if pending > 0 {
        line.push_str(&format!(" pendingApprovals={pending}"));
    }
    if let Some(dtype) = dlg {
        line.push_str(&format!(" dialog={dtype}"));
    }
    if let Some(sha) = shot {
        let short_sha: String = sha.chars().take(12).collect();
        line.push_str(&format!(" shot={short_sha}"));
    }
    if let Some(nav_err) = hf.get("navigationError").and_then(|e| e.get("code")).and_then(Value::as_str) {
        line.push_str(&format!(" navError={nav_err}"));
    }
    if let Some(popups) = hf.get("spawnedPopups").and_then(Value::as_array) {
        let ids: Vec<&str> = popups.iter().filter_map(Value::as_str).collect();
        if !ids.is_empty() {
            line.push_str(&format!(" popups=[{}]", ids.join(", ")));
        }
    }
    line
}

fn format_compact_snapshot_block(snap: &Value) -> String {
    let outcome = snap.get("outcome").and_then(Value::as_str).unwrap_or("unknown");
    let url = snap.get("url").and_then(Value::as_str).unwrap_or("");
    let title = snap.get("title").and_then(Value::as_str).unwrap_or("").trim();
    let refs = snap.get("refCount").and_then(Value::as_u64).unwrap_or(0);
    let nodes = snap.get("nodeCount").and_then(Value::as_u64).unwrap_or(0);
    let raw = snap.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
    let deliv = snap.get("deliveredTokens").and_then(Value::as_u64).unwrap_or(0);
    let pct = if raw > 0 && raw > deliv {
        ((raw - deliv) * 100) / raw
    } else {
        0
    };
    let mut header = format!("outcome={outcome} url={url}");
    if !title.is_empty() {
        header.push_str(&format!(" title=\"{title}\""));
    }
    header.push_str(&format!(" refs={refs} nodes={nodes} tokens={raw}->{deliv} ({pct}% saved)"));
    if let Some(ccr) = snap.get("ccrHash").and_then(Value::as_str) {
        header.push_str(&format!(" ccr={ccr}"));
    }
    if let Some(body) = snap.get("snapshot").and_then(Value::as_str) {
        if !body.is_empty() {
            header.push('\n');
            header.push_str(body);
        }
    }
    header
}

fn append_host_facts_line(out: &mut String, parsed: &Value) {
    if let Some(hf) = parsed.get("hostFacts") {
        if !hf.is_null() {
            out.push('\n');
            out.push_str(&format_compact_host_facts(hf));
        }
    }
}

fn format_compact_android_host_facts(hf: &Value) -> String {
    let serial = hf.get("deviceSerial").and_then(Value::as_str).unwrap_or("-");
    let pkg = hf
        .get("currentPackage")
        .and_then(Value::as_str)
        .unwrap_or("unknown.app");
    let act = hf
        .get("currentActivity")
        .and_then(Value::as_str)
        .unwrap_or("Main");
    let visited = hf
        .get("visitedScreens")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ")
        })
        .unwrap_or_default();
    let crashes = hf.get("crashCount").and_then(Value::as_u64).unwrap_or(0);
    let paused = hf
        .get("pausedForAuth")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let takeover = hf
        .get("takeoverRequested")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let shot = hf.get("lastScreenshotSha256").and_then(Value::as_str);

    let mut line =
        format!("hostFacts: device={serial} app={pkg}/{act} visited=[{visited}] crashes={crashes}");
    if paused {
        let kind = hf
            .get("sensitiveKind")
            .and_then(Value::as_str)
            .unwrap_or("sensitive");
        line.push_str(&format!(" paused={kind}"));
    }
    if takeover {
        line.push_str(" takeover=true");
    }
    if let Some(sha) = shot {
        let short_sha: String = sha.chars().take(12).collect();
        line.push_str(&format!(" shot={short_sha}"));
    }
    if let Some(nav_err) = hf.get("navigationError").and_then(|e| e.get("code")).and_then(Value::as_str) {
        line.push_str(&format!(" navError={nav_err}"));
    }
    if let Some(popups) = hf.get("spawnedPopups").and_then(Value::as_array) {
        let ids: Vec<&str> = popups.iter().filter_map(Value::as_str).collect();
        if !ids.is_empty() {
            line.push_str(&format!(" popups=[{}]", ids.join(", ")));
        }
    }
    line
}

fn append_android_host_facts_line(out: &mut String, parsed: &Value) {
    if let Some(hf) = parsed.get("hostFacts") {
        if !hf.is_null() {
            out.push('\n');
            out.push_str(&format_compact_android_host_facts(hf));
        }
    }
}

fn format_compact_android_snapshot_block(snap: &Value) -> String {
    let outcome = snap
        .get("outcome")
        .and_then(Value::as_str)
        .unwrap_or("unknown");
    let route = snap.get("route").and_then(Value::as_str).unwrap_or("");
    let pkg = snap.get("package").and_then(Value::as_str).unwrap_or("");
    let act = snap.get("activity").and_then(Value::as_str).unwrap_or("");
    let refs = snap.get("refCount").and_then(Value::as_u64).unwrap_or(0);
    let nodes = snap.get("nodeCount").and_then(Value::as_u64).unwrap_or(0);
    let raw = snap.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
    let deliv = snap
        .get("deliveredTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let pct = if raw > 0 && raw > deliv {
        ((raw - deliv) * 100) / raw
    } else {
        0
    };
    let mut header = format!("outcome={outcome}");
    if !route.is_empty() {
        header.push_str(&format!(" route={route}"));
    } else if !pkg.is_empty() {
        header.push_str(&format!(" app={pkg}/{act}"));
    }
    header.push_str(&format!(
        " refs={refs} nodes={nodes} tokens={raw}->{deliv} ({pct}% saved)"
    ));
    if let Some(ccr) = snap.get("ccrHash").and_then(Value::as_str) {
        header.push_str(&format!(" ccr={ccr}"));
    }
    if let Some(body) = snap.get("snapshot").and_then(Value::as_str) {
        if !body.is_empty() {
            header.push('\n');
            header.push_str(body);
        }
    }
    header
}

fn format_compact_android_mcp_output(action: &str, parsed: &Value) -> Option<String> {
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let serial = parsed
        .get("deviceSerial")
        .and_then(Value::as_str)
        .unwrap_or("-");

    match action {
        "discover" => {
            let devs = parsed.get("devices").and_then(Value::as_array);
            let avds = parsed.get("avds").and_then(Value::as_array);
            let mut out = format!(
                "[android:discover] devices={} avds={} recipes={}",
                devs.map_or(0, Vec::len),
                avds.map_or(0, Vec::len),
                parsed.get("recipeCount").and_then(Value::as_u64).unwrap_or(0),
            );
            if let Some(arr) = devs {
                for d in arr {
                    let ds = d.get("serial").and_then(Value::as_str).unwrap_or("-");
                    let st = d.get("state").and_then(Value::as_str).unwrap_or("-");
                    let model = d.get("model").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("\n  device {ds} state={st} model={model}"));
                }
            }
            if let Some(arr) = avds {
                let names: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                if !names.is_empty() {
                    out.push_str(&format!("\n  avds: {}", names.join(", ")));
                }
            }
            Some(out)
        }
        "emulator" => {
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("list");
            let mut out = format!("[android:emulator:{op}] device={serial}");
            if let Some(avd) = parsed.get("avd").and_then(Value::as_str) {
                out.push_str(&format!(" avd={avd}"));
            }
            if let Some(profile) = parsed.get("profile").and_then(Value::as_str) {
                out.push_str(&format!(" profile={profile}"));
            }
            if let Some(via) = parsed.get("via").and_then(Value::as_str) {
                out.push_str(&format!(" via={via}"));
            }
            if let Some(headless) = parsed.get("headless").and_then(Value::as_bool) {
                out.push_str(&format!(" headless={headless}"));
            }
            if let Some(reused) = parsed.get("reused").and_then(Value::as_bool) {
                out.push_str(&format!(" reused={reused}"));
            }
            if let Some(job) = parsed.get("job").and_then(Value::as_object) {
                let jid = job
                    .get("job_id")
                    .or_else(|| job.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("-");
                let jst = job.get("status").and_then(Value::as_str).unwrap_or("queued");
                out.push_str(&format!(" job={jid}({jst})"));
            }
            if let Some(arr) = parsed.get("avds").and_then(Value::as_array) {
                let names: Vec<&str> = arr.iter().filter_map(Value::as_str).collect();
                out.push_str(&format!(" avds=[{}]", names.join(", ")));
            }
            if let Some(arr) = parsed.get("profiles").and_then(Value::as_array) {
                out.push_str(&format!(" profiles={}", arr.len()));
                let mut labels: Vec<String> = Vec::new();
                for item in arr.iter().take(24) {
                    if let Some(s) = item.as_str() {
                        labels.push(s.to_string());
                    } else if let Some(obj) = item.as_object() {
                        let id = obj
                            .get("id")
                            .or_else(|| obj.get("profile"))
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str);
                        let name = obj.get("name").and_then(Value::as_str);
                        match (id, name) {
                            (Some(i), Some(n)) if i != n => labels.push(format!("{i} ({n})")),
                            (Some(i), _) => labels.push(i.to_string()),
                            _ => {}
                        }
                    }
                }
                if !labels.is_empty() {
                    out.push_str(&format!("\n  profiles: {}", labels.join(", ")));
                    if arr.len() > 24 {
                        out.push_str(&format!(" (+{} more)", arr.len() - 24));
                    }
                }
            }
            if let Some(output) = parsed
                .get("output")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let snippet: String = output.chars().take(200).collect();
                out.push_str(&format!("\n  output: {snippet}"));
            }
            Some(out)
        }
        "preview" => {
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("state");
            let conv = parsed
                .get("conversationId")
                .and_then(Value::as_str)
                .unwrap_or("-");
            let mut out = format!("[android:preview:{op}] conv={conv}");
            if let Some(reference) = parsed.get("reference").and_then(Value::as_str) {
                out.push_str(&format!(" ref={reference}"));
            }
            if let Some(status) = parsed
                .pointer("/result/job/status")
                .or_else(|| parsed.pointer("/result/status"))
                .or_else(|| parsed.pointer("/state/render/status"))
                .and_then(Value::as_str)
            {
                out.push_str(&format!(" status={status}"));
            }
            if let Some(err) = parsed
                .pointer("/result/job/error")
                .or_else(|| parsed.pointer("/result/error"))
                .or_else(|| parsed.pointer("/state/render/error"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                out.push_str(&format!("\n  error: {err}"));
            }
            if let Some(settings) = parsed.get("settings").and_then(Value::as_object) {
                let daemon = settings
                    .get("use_daemon")
                    .and_then(Value::as_bool)
                    .map(|b| b.to_string())
                    .unwrap_or_else(|| "-".to_string());
                let ctree = settings
                    .get("component_tree")
                    .and_then(Value::as_bool)
                    .map(|b| b.to_string())
                    .unwrap_or_else(|| "-".to_string());
                out.push_str(&format!(" use_daemon={daemon} component_tree={ctree}"));
            }
            let preview_arr = parsed
                .pointer("/state/previews")
                .or_else(|| parsed.pointer("/previews/previews"))
                .or_else(|| parsed.pointer("/previews/items"))
                .or_else(|| parsed.get("previews"))
                .and_then(Value::as_array);
            if let Some(previews) = preview_arr {
                out.push_str(&format!(" previews={}", previews.len()));
                for item in previews.iter().take(40) {
                    if let Some(fqn) = item.as_str() {
                        out.push_str(&format!("\n  preview {fqn}"));
                    } else if let Some(obj) = item.as_object() {
                        let fqn = obj
                            .get("fqn")
                            .or_else(|| obj.get("methodFqn"))
                            .or_else(|| obj.get("method_fqn"))
                            .or_else(|| obj.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or("-");
                        let st = obj.get("status").and_then(Value::as_str);
                        let p_err = obj
                            .get("error")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        out.push_str(&format!("\n  preview {fqn}"));
                        if let Some(s) = st {
                            out.push_str(&format!(" status={s}"));
                        }
                        if let Some(imgs) = obj.get("images").and_then(Value::as_array) {
                            let paths: Vec<&str> = imgs
                                .iter()
                                .filter_map(|im| {
                                    im.as_str()
                                        .or_else(|| im.get("path").and_then(Value::as_str))
                                })
                                .collect();
                            if !paths.is_empty() {
                                out.push_str(&format!(" images=[{}]", paths.join(", ")));
                            }
                        }
                        if let Some(e) = p_err {
                            out.push_str(&format!(" error={e}"));
                        }
                    }
                }
                if previews.len() > 40 {
                    out.push_str(&format!("\n  (+{} more previews)", previews.len() - 40));
                }
            } else if let Some(raw) = parsed
                .pointer("/previews/raw")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let snippet: String = raw.chars().take(600).collect();
                out.push_str(&format!("\n  {snippet}"));
            }
            if let Some(images) = parsed
                .pointer("/result/job/images")
                .or_else(|| parsed.pointer("/result/images"))
                .and_then(Value::as_array)
            {
                let paths: Vec<&str> = images
                    .iter()
                    .filter_map(|im| {
                        im.as_str()
                            .or_else(|| im.get("path").and_then(Value::as_str))
                    })
                    .collect();
                out.push_str(&format!(" images={}", images.len()));
                if !paths.is_empty() {
                    out.push_str(&format!("\n  images: {}", paths.join(", ")));
                }
            }
            Some(out)
        }
        "snapshot" => {
            let mut out = format!("[android:snapshot] device={serial} ");
            out.push_str(&format_compact_android_snapshot_block(parsed));
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "open" | "launch" => {
            let origin = parsed.get("origin").and_then(Value::as_str).unwrap_or("");
            let mut out = format!("[android:open] device={serial} origin={origin}");
            if let Some(recipes) = parsed.get("availableRecipes").and_then(Value::as_array) {
                if !recipes.is_empty() {
                    let parts: Vec<String> = recipes
                        .iter()
                        .filter_map(|r| {
                            let intent = r.get("intent").and_then(Value::as_str)?;
                            let slots = r
                                .get("paramSlots")
                                .and_then(Value::as_array)
                                .map(|s| {
                                    s.iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join(",")
                                })
                                .unwrap_or_default();
                            if slots.is_empty() {
                                Some(intent.to_string())
                            } else {
                                Some(format!("{intent}(params:[{slots}])"))
                            }
                        })
                        .collect();
                    if !parts.is_empty() {
                        out.push_str(&format!("\nrecipes: {}", parts.join(", ")));
                    }
                }
            }
            if let Some(atlas) = parsed.get("appAtlas").and_then(Value::as_object) {
                let screens = atlas
                    .get("screens")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                    .unwrap_or_default();
                if !screens.is_empty() {
                    out.push_str(&format!("\natlas: screens=[{screens}]"));
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_android_snapshot_block(snap));
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "act" => {
            let mut out = format!("[android:act] device={serial}");
            if let Some(res) = parsed.get("result").filter(|v| !v.is_null()) {
                out.push(' ');
                out.push_str(&res.to_string());
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_android_snapshot_block(snap));
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "batch" => {
            let completed = parsed
                .get("completedSteps")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let total = parsed
                .get("totalSteps")
                .and_then(Value::as_u64)
                .unwrap_or(completed);
            let mut out = format!("[android:batch] device={serial} steps={completed}/{total}");
            if let Some(k) = parsed.get("autoSavedRecipe").and_then(Value::as_str) {
                out.push_str(&format!(" savedRecipe={k}"));
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_android_snapshot_block(snap));
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "save_recipe" => {
            let key = parsed
                .get("recipeKey")
                .and_then(Value::as_str)
                .unwrap_or("-");
            let intent = parsed.get("intent").and_then(Value::as_str).unwrap_or("");
            let origin = parsed.get("origin").and_then(Value::as_str).unwrap_or("");
            let steps = parsed.get("steps").and_then(Value::as_u64).unwrap_or(0);
            Some(format!(
                "[android:save_recipe] recipe={key} origin={origin} intent={intent} steps={steps}"
            ))
        }
        "replay" => {
            let intent = parsed.get("intent").and_then(Value::as_str).unwrap_or("");
            let key = parsed.get("recipeKey").and_then(Value::as_str).unwrap_or("");
            let exec = parsed
                .get("stepsExecuted")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let saved = parsed
                .get("tokensSaved")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let mut out = format!(
                "[android:replay] device={serial} intent={intent} recipe={key} steps={exec} savedTokens={saved}"
            );
            if let Some(healed) = parsed.get("healedSteps").and_then(Value::as_array) {
                if !healed.is_empty() {
                    out.push_str(&format!(" healed={}", healed.len()));
                }
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "logs" | "errors" => {
            let crashes = parsed.get("crashes").and_then(Value::as_u64).unwrap_or(0);
            let raw = parsed.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
            let deliv = parsed
                .get("deliveredTokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let mut out = format!(
                "[android:{action}] device={serial} crashes={crashes} tokens={raw}->{deliv}"
            );
            if let Some(ccr) = parsed.get("ccrHash").and_then(Value::as_str) {
                out.push_str(&format!(" ccr={ccr}"));
            }
            if let Some(body) = parsed.get("logs").and_then(Value::as_str) {
                if !body.is_empty() {
                    out.push('\n');
                    out.push_str(body);
                }
            }
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "screenshot" => {
            let dedup = parsed
                .get("deduplicated")
                .or_else(|| parsed.get("unchanged"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let sha = parsed.get("sha256").and_then(Value::as_str).unwrap_or("-");
            let mime = parsed
                .get("mimeType")
                .and_then(Value::as_str)
                .unwrap_or("image/png");
            let ann = parsed
                .get("annotated")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let mut out = format!(
                "[android:screenshot] device={serial} unchanged={dedup} annotated={ann} sha256={sha} mime={mime}"
            );
            append_android_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "takeover" | "resume" | "receipt" => {
            let mut out = format!("[android:{action}] device={serial}");
            append_android_host_facts_line(&mut out, parsed);
            if let Some(sc) = parsed
                .get("costSummary")
                .and_then(|cs| {
                    cs.get("session")
                        .filter(|v| !v.is_null())
                        .or_else(|| cs.get("lifetime"))
                })
                .filter(|v| !v.is_null())
            {
                let ops = sc.get("actionCount").and_then(Value::as_u64).unwrap_or(0);
                let raw = sc.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
                let deliv = sc
                    .get("deliveredTokens")
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let saved = sc.get("tokensSaved").and_then(Value::as_u64).unwrap_or(0);
                let actual_usd = sc.get("actualUsd").and_then(Value::as_f64).unwrap_or(0.0);
                let saved_usd = sc.get("savedUsd").and_then(Value::as_f64).unwrap_or(0.0);
                out.push_str(&format!(
                    "\ncost: ops={ops} tokens={raw}->{deliv} saved={saved} usd=${actual_usd:.4} savedUsd=${saved_usd:.4}"
                ));
            }
            Some(out)
        }
        _ => Some(format!("[android:{action}] {parsed}")),
    }
}

fn format_compact_browser_mcp_output(action: &str, parsed: &Value) -> Option<String> {
    if parsed.get("ok").and_then(Value::as_bool) != Some(true) {
        return None;
    }
    let sid = parsed.get("surfaceId").and_then(Value::as_str).unwrap_or("-");

    match action {
        "snapshot" => {
            let mut out = format!("[browser:snapshot] surface={sid} ");
            out.push_str(&format_compact_snapshot_block(parsed));
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "open" => {
            let ready = parsed.get("navigatedReady").and_then(Value::as_bool).unwrap_or(false);
            let iso = parsed.get("isolated").and_then(Value::as_bool).unwrap_or(false);
            let url = parsed
                .get("surface")
                .and_then(|s| s.get("url"))
                .or_else(|| parsed.get("snapshot").and_then(|s| s.get("url")))
                .and_then(Value::as_str)
                .unwrap_or("");
            let mut out = format!("[browser:open] surface={sid} ready={ready} isolated={iso} url={url}");
            if let Some(recipes) = parsed.get("availableRecipes").and_then(Value::as_array) {
                if !recipes.is_empty() {
                    let parts: Vec<String> = recipes
                        .iter()
                        .filter_map(|r| {
                            let intent = r.get("intent").and_then(Value::as_str)?;
                            let slots = r
                                .get("paramSlots")
                                .and_then(Value::as_array)
                                .map(|s| {
                                    s.iter()
                                        .filter_map(Value::as_str)
                                        .collect::<Vec<_>>()
                                        .join(",")
                                })
                                .unwrap_or_default();
                            if slots.is_empty() {
                                Some(intent.to_string())
                            } else {
                                Some(format!("{intent}(params:[{slots}])"))
                            }
                        })
                        .collect();
                    if !parts.is_empty() {
                        out.push_str(&format!("\nrecipes: {}", parts.join(", ")));
                    }
                }
            }
            if let Some(atlas) = parsed.get("originAtlas").and_then(Value::as_object) {
                let routes = atlas
                    .get("routes")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                    .unwrap_or_default();
                let errs = atlas
                    .get("errorEndpoints")
                    .and_then(Value::as_array)
                    .map(|a| a.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", "))
                    .unwrap_or_default();
                if !routes.is_empty() || !errs.is_empty() {
                    out.push_str(&format!("\natlas: routes=[{routes}]"));
                    if !errs.is_empty() {
                        out.push_str(&format!(" errors=[{errs}]"));
                    }
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_snapshot_block(snap));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "batch" => {
            let completed = parsed.get("completedSteps").and_then(Value::as_u64).unwrap_or(0);
            let total = parsed.get("totalSteps").and_then(Value::as_u64).unwrap_or(completed);
            let mut out = format!("[browser:batch] surface={sid} steps={completed}/{total}");
            if let Some(k) = parsed
                .get("savedRecipeKey")
                .or_else(|| parsed.get("autoMinedRecipe"))
                .and_then(Value::as_str)
            {
                out.push_str(&format!(" savedRecipe={k}"));
            }
            if let Some(healed) = parsed.get("healedSteps").and_then(Value::as_array) {
                if !healed.is_empty() {
                    out.push_str(&format!(" healed={}", healed.len()));
                }
            }
            if let Some(steps) = parsed.get("steps").and_then(Value::as_array) {
                for (i, st) in steps.iter().enumerate() {
                    let step_res = st.get("result").unwrap_or(st);
                    let step_idx = st.get("index").and_then(Value::as_u64).unwrap_or(i as u64);
                    let op = step_res.get("op").and_then(Value::as_str).unwrap_or("step");
                    if let Some(val) = step_res.get("value") {
                        let ccr = step_res
                            .get("ccrHash")
                            .and_then(Value::as_str)
                            .map(|h| format!(" (ccr={h})"))
                            .unwrap_or_default();
                        let text = match val {
                            Value::String(s) => s.clone(),
                            other => other.to_string(),
                        };
                        out.push_str(&format!("\n  step#{step_idx} {op}{ccr}: {text}"));
                    }
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_snapshot_block(snap));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "replay" => {
            let intent = parsed.get("intent").and_then(Value::as_str).unwrap_or("");
            let key = parsed.get("recipeKey").and_then(Value::as_str).unwrap_or("");
            let exec = parsed.get("stepsExecuted").and_then(Value::as_u64).unwrap_or(0);
            let saved = parsed.get("tokensSaved").and_then(Value::as_u64).unwrap_or(0);
            let mut out = format!(
                "[browser:replay] surface={sid} intent={intent} recipe={key} steps={exec} savedTokens={saved}"
            );
            if let Some(healed) = parsed.get("healedSteps").and_then(Value::as_array) {
                if !healed.is_empty() {
                    out.push_str(&format!(" healed={}", healed.len()));
                }
            }
            if let Some(snap) = parsed.get("snapshot").filter(|s| !s.is_null()) {
                out.push('\n');
                out.push_str(&format_compact_snapshot_block(snap));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "network" => {
            let comp = parsed.get("compressed").and_then(Value::as_bool).unwrap_or(false);
            let mut out = format!("[browser:network] surface={sid} compressed={comp}");
            if let Some(ccr) = parsed.get("ccrHash").and_then(Value::as_str) {
                out.push_str(&format!(" ccr={ccr}"));
            }
            if let Some(crushed) = parsed.get("output").and_then(Value::as_str) {
                out.push('\n');
                out.push_str(crushed);
                return Some(out);
            }
            let entries = parsed
                .get("data")
                .and_then(|d| d.get("entries").or(Some(d)))
                .and_then(Value::as_array)
                .or_else(|| parsed.get("network").and_then(Value::as_array));
            if let Some(arr) = entries {
                for e in arr {
                    let m = e.get("method").and_then(Value::as_str).unwrap_or("GET");
                    let st = e
                        .get("status")
                        .and_then(Value::as_u64)
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| "-".to_string());
                    let rt = e.get("resourceType").and_then(Value::as_str).unwrap_or("-");
                    let u = e.get("url").and_then(Value::as_str).unwrap_or("");
                    let err = e
                        .get("errorText")
                        .and_then(Value::as_str)
                        .map(|s| format!(" ERR={s}"))
                        .unwrap_or_default();
                    out.push_str(&format!("\n  {m} {st} {rt} {u}{err}"));
                }
                if let Some(omitted) = parsed
                    .get("data")
                    .and_then(|d| d.get("omittedStaticAssets"))
                    .and_then(Value::as_u64)
                    .filter(|&n| n > 0)
                {
                    out.push_str(&format!("\n  ({omitted} static assets omitted)"));
                }
            }
            Some(out)
        }
        "console" => {
            let comp = parsed.get("compressed").and_then(Value::as_bool).unwrap_or(false);
            let mut out = format!("[browser:console] surface={sid} compressed={comp}");
            if let Some(ccr) = parsed.get("ccrHash").and_then(Value::as_str) {
                out.push_str(&format!(" ccr={ccr}"));
            }
            if let Some(crushed) = parsed.get("output").and_then(Value::as_str) {
                out.push('\n');
                out.push_str(crushed);
                return Some(out);
            }
            let entries = parsed
                .get("data")
                .and_then(Value::as_array)
                .or_else(|| parsed.get("console").and_then(Value::as_array));
            if let Some(arr) = entries {
                for e in arr {
                    let lvl = e.get("level").and_then(Value::as_str).unwrap_or("log");
                    let txt = e.get("text").and_then(Value::as_str).unwrap_or("");
                    let cnt = e.get("count").and_then(Value::as_u64).unwrap_or(1);
                    let src = match (
                        e.get("source").and_then(Value::as_str),
                        e.get("line").and_then(Value::as_u64),
                    ) {
                        (Some(s), Some(l)) => format!(" ({s}:{l})"),
                        (Some(s), None) => format!(" ({s})"),
                        _ => String::new(),
                    };
                    if cnt > 1 {
                        out.push_str(&format!("\n  [{lvl}] (x{cnt}) {txt}{src}"));
                    } else {
                        out.push_str(&format!("\n  [{lvl}] {txt}{src}"));
                    }
                }
            }
            Some(out)
        }
        "errors" => {
            let c_arr = parsed
                .get("data")
                .and_then(|d| d.get("consoleErrors"))
                .and_then(Value::as_array);
            let n_arr = parsed
                .get("data")
                .and_then(|d| d.get("networkErrors"))
                .and_then(Value::as_array);
            let c_len = c_arr.map_or(0, Vec::len);
            let n_len = n_arr.map_or(0, Vec::len);
            let mut out = format!("[browser:errors] surface={sid} console={c_len} network={n_len}");
            if let Some(arr) = c_arr {
                for e in arr {
                    let lvl = e.get("level").and_then(Value::as_str).unwrap_or("error");
                    let cnt = e.get("count").and_then(Value::as_u64).unwrap_or(1);
                    let txt = e.get("text").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("\n  console[{lvl}] x{cnt}: {txt}"));
                }
            }
            if let Some(arr) = n_arr {
                for e in arr {
                    let m = e.get("method").and_then(Value::as_str).unwrap_or("GET");
                    let st = e
                        .get("status")
                        .and_then(Value::as_u64)
                        .map(|n| n.to_string())
                        .unwrap_or_else(|| "ERR".to_string());
                    let u = e.get("url").and_then(Value::as_str).unwrap_or("");
                    out.push_str(&format!("\n  net[{m} {st}] {u}"));
                }
            }
            Some(out)
        }
        "discover" => {
            let servers = parsed.get("servers").and_then(Value::as_array);
            let tabs = parsed.get("openTabs").and_then(Value::as_array);
            let mut out = format!(
                "[browser:discover] servers={} openTabs={}",
                servers.map_or(0, Vec::len),
                tabs.map_or(0, Vec::len)
            );
            if let Some(arr) = servers {
                for s in arr {
                    let url = s.get("url").and_then(Value::as_str).unwrap_or("");
                    let src = s.get("source").and_then(Value::as_str).unwrap_or("");
                    let fw = s
                        .get("frameworkHint")
                        .or_else(|| s.get("framework_hint"))
                        .and_then(Value::as_str)
                        .map(|f| format!(", {f}"))
                        .unwrap_or_default();
                    let routes = s
                        .get("knownRoutes")
                        .and_then(Value::as_array)
                        .map_or(0, Vec::len);
                    let rc = s.get("recipeCount").and_then(Value::as_u64).unwrap_or(0);
                    out.push_str(&format!("\n  server {url} ({src}{fw}, routes={routes}, recipes={rc})"));
                }
            }
            if let Some(arr) = tabs {
                for t in arr {
                    let tid = t.get("surfaceId").and_then(Value::as_str).unwrap_or("-");
                    let url = t.get("url").and_then(Value::as_str).unwrap_or("");
                    let owner = t.get("ownerKind").and_then(Value::as_str).unwrap_or("-");
                    let vis = t.get("visible").and_then(Value::as_bool).unwrap_or(false);
                    out.push_str(&format!("\n  tab {tid} owner={owner} visible={vis} {url}"));
                }
            }
            Some(out)
        }
        "tabs" => {
            let tabs = parsed.get("tabs").and_then(Value::as_array);
            let mut out = format!("[browser:tabs] count={}", tabs.map_or(0, Vec::len));
            if let Some(arr) = tabs {
                for t in arr {
                    let tid = t.get("surfaceId").and_then(Value::as_str).unwrap_or("-");
                    let url = t.get("url").and_then(Value::as_str).unwrap_or("");
                    let title = t.get("title").and_then(Value::as_str).unwrap_or("");
                    let owner = t.get("ownerKind").and_then(Value::as_str).unwrap_or("-");
                    let vis = t.get("visible").and_then(Value::as_bool).unwrap_or(false);
                    out.push_str(&format!("\n  {tid} owner={owner} visible={vis} {url} \"{title}\""));
                }
            }
            Some(out)
        }
        "act" | "eval" => {
            let ccr = parsed
                .get("ccrHash")
                .or_else(|| parsed.get("result").and_then(|r| r.get("ccrHash")))
                .and_then(Value::as_str);
            let mut out = format!("[browser:{action}] surface={sid}");
            if let Some(h) = ccr {
                out.push_str(&format!(" ccr={h}"));
            }
            if let Some(val) = parsed
                .get("value")
                .or_else(|| parsed.get("result").and_then(|r| r.get("value")))
            {
                let rendered = match val {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                out.push('\n');
                out.push_str(&rendered);
            } else if let Some(res) = parsed.get("result") {
                out.push(' ');
                out.push_str(&res.to_string());
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "receipt" => {
            let mut out = format!("[browser:receipt] surface={sid}");
            append_host_facts_line(&mut out, parsed);
            if let Some(sc) = parsed.get("sessionCost").filter(|v| !v.is_null()) {
                let ops = sc
                    .get("actionCount")
                    .or_else(|| sc.get("totalOps"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let raw = sc.get("rawTokens").and_then(Value::as_u64).unwrap_or(0);
                let deliv = sc.get("deliveredTokens").and_then(Value::as_u64).unwrap_or(0);
                let saved = sc.get("tokensSaved").and_then(Value::as_u64).unwrap_or(0);
                let actual_usd = sc
                    .get("actualUsd")
                    .or_else(|| sc.get("estimatedUsd"))
                    .and_then(Value::as_f64)
                    .unwrap_or(0.0);
                let saved_usd = sc.get("savedUsd").and_then(Value::as_f64).unwrap_or(0.0);
                out.push_str(&format!(
                    "\ncost: ops={ops} tokens={raw}->{deliv} saved={saved} usd=${actual_usd:.4} savedUsd=${saved_usd:.4}"
                ));
            }
            Some(out)
        }
        "emulate" => {
            let applied = parsed
                .get("applied")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .collect::<Vec<_>>()
                        .join(",")
                })
                .unwrap_or_default();
            let mut out = format!("[browser:emulate] surface={sid} applied=[{applied}]");
            if let Some(cs) = parsed.get("colorScheme").and_then(Value::as_str) {
                out.push_str(&format!(" colorScheme={cs}"));
            }
            if let Some(rm) = parsed.get("reducedMotion").and_then(Value::as_str) {
                out.push_str(&format!(" reducedMotion={rm}"));
            }
            if let Some(off) = parsed.get("offline").and_then(Value::as_bool) {
                out.push_str(&format!(" offline={off}"));
            }
            if let Some(lat) = parsed.get("latencyMs").and_then(Value::as_f64) {
                out.push_str(&format!(" latencyMs={lat:.0}"));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "storage" => {
            let op = parsed.get("op").and_then(Value::as_str).unwrap_or("get");
            let kind = parsed.get("kind").and_then(Value::as_str).unwrap_or("all");
            let mut out = format!("[browser:storage] surface={sid} op={op} kind={kind}");
            if op == "clear" {
                out.push_str(" cleared=true");
            } else {
                let cookies = parsed
                    .get("cookies")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                let local = parsed
                    .get("localStorage")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                let sess = parsed
                    .get("sessionStorage")
                    .and_then(Value::as_array)
                    .map(|a| a.len())
                    .unwrap_or(0);
                out.push_str(&format!(" cookies={cookies} local={local} session={sess}"));
                if let Some(arr) = parsed.get("localStorage").and_then(Value::as_array) {
                    for entry in arr.iter().take(15) {
                        let k = entry.get("key").and_then(Value::as_str).unwrap_or("");
                        let v = entry.get("value").and_then(Value::as_str).unwrap_or("");
                        out.push_str(&format!("\n  local.{k}={v}"));
                    }
                }
                if let Some(arr) = parsed.get("sessionStorage").and_then(Value::as_array) {
                    for entry in arr.iter().take(15) {
                        let k = entry.get("key").and_then(Value::as_str).unwrap_or("");
                        let v = entry.get("value").and_then(Value::as_str).unwrap_or("");
                        out.push_str(&format!("\n  session.{k}={v}"));
                    }
                }
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "metrics" => {
            let m = parsed.get("metrics").unwrap_or(&Value::Null);
            let nodes = m.get("domNodes").and_then(Value::as_u64).unwrap_or(0);
            let heap = m.get("jsHeapUsedMB").and_then(Value::as_f64);
            let ttfb = m.get("ttfbMs").and_then(Value::as_u64);
            let dcl = m.get("domContentLoadedMs").and_then(Value::as_u64);
            let load = m.get("loadEventMs").and_then(Value::as_u64);
            let lcp = m.get("lcpMs").and_then(Value::as_u64);
            let mut out = format!("[browser:metrics] surface={sid} domNodes={nodes}");
            if let Some(h) = heap {
                out.push_str(&format!(" jsHeapMB={h:.2}"));
            }
            if let Some(v) = ttfb {
                out.push_str(&format!(" ttfb={v}ms"));
            }
            if let Some(v) = dcl {
                out.push_str(&format!(" dcl={v}ms"));
            }
            if let Some(v) = load {
                out.push_str(&format!(" load={v}ms"));
            }
            if let Some(v) = lcp {
                out.push_str(&format!(" lcp={v}ms"));
            }
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        "screenshot" => {
            let dedup = parsed
                .get("deduplicated")
                .or_else(|| parsed.get("unchanged"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let sha = parsed.get("sha256").and_then(Value::as_str).unwrap_or("-");
            let mime = parsed.get("mimeType").and_then(Value::as_str).unwrap_or("image/jpeg");
            let mut out = format!(
                "[browser:screenshot] surface={sid} unchanged={dedup} sha256={sha} mime={mime}"
            );
            append_host_facts_line(&mut out, parsed);
            Some(out)
        }
        _ => Some(format!("[browser:{action}] {parsed}")),
    }
}

/// Execute a `tools/call` request enforcing caller [`ToolPermissions`].
pub fn call_tool_with_permissions<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let default_db = default_audit_db_path();
    call_tool_with_permissions_at(name, args, perms, default_db.as_deref(), runner)
}

fn normalize_agent_scoped_req(
    args: &Value,
    perms: &ToolPermissions,
) -> serde_json::Map<String, Value> {
    let mut map = args.as_object().cloned().unwrap_or_default();
    let has_agent_id = map
        .get("agentId")
        .or_else(|| map.get("agent_id"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if let Some(aid) = map
        .get("agentId")
        .or_else(|| map.get("agent_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            if !has_agent_id {
                perms
                    .agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            } else {
                None
            }
        })
    {
        map.insert("agentId".to_string(), Value::String(aid));
    }
    map
}

#[cfg(test)]
pub(crate) fn call_kite_agent_items_at(
    root: &std::path::Path,
    args: &Value,
    perms: &ToolPermissions,
) -> Value {
    call_kite_agent_items_with_context_at(root, args, perms, &McpCallContext::default())
}

fn call_kite_agent_items_with_context_at(
    root: &std::path::Path,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut map = normalize_agent_scoped_req(args, perms);
    if action == "create" {
        let has_linked_thread = map
            .get("linkedThreadId")
            .or_else(|| map.get("linked_thread_id"))
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        if !has_linked_thread {
            if let Some(tid) = ctx.resolved_thread_id() {
                map.insert("linkedThreadId".to_string(), Value::String(tid));
            }
        }
    }
    let req = Value::Object(map);
    let res = match action {
        "list" => crate::agent_items::list_agent_work_items_at(root, &req),
        "create" => crate::agent_items::create_agent_work_item_at(root, &req),
        "update" => crate::agent_items::update_agent_work_item_at(root, &req),
        "answer" => crate::agent_items::answer_agent_work_item_at(root, &req),
        other => Err(format!(
            "Unknown kite_agent_items action '{other}'. Expected: list, create, update, answer."
        )),
    };
    match res {
        Ok(val) => tool_result(val.to_string(), false),
        Err(msg) => tool_result(msg, true),
    }
}

pub(crate) fn call_kite_agent_suggest_at(
    root: &std::path::Path,
    args: &Value,
    perms: &ToolPermissions,
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut map = normalize_agent_scoped_req(args, perms);
    if map.get("suggestionId").is_none() {
        if let Some(sid) = map
            .get("suggestion_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
        {
            map.insert("suggestionId".to_string(), Value::String(sid));
        }
    }
    let req = Value::Object(map);
    let res = match action {
        "list" => crate::agent_suggestions::list_agent_suggestions_at(root, &req),
        "create" => crate::agent_suggestions::create_agent_suggestion_at(root, &req),
        "update" => crate::agent_suggestions::update_agent_suggestion_at(root, &req),
        "resolve" => crate::agent_suggestions::resolve_agent_suggestion_at(root, &req),
        "delete" => crate::agent_suggestions::delete_agent_suggestion_at(root, &req),
        "dismiss" => crate::agent_suggestions::dismiss_agent_suggestion_at(root, &req),
        other => Err(format!(
            "Unknown kite_agent_suggest action '{other}'. Expected: list, create, update, resolve, delete, dismiss."
        )),
    };
    match res {
        Ok(val) => tool_result(val.to_string(), false),
        Err(msg) => tool_result(msg, true),
    }
}

pub(crate) fn call_tool_with_permissions_at<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    audit_db_path: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    call_tool_with_permissions_and_context_at(
        name,
        args,
        perms,
        &McpCallContext::default(),
        audit_db_path,
        None,
        runner,
    )
}

#[derive(Clone, Copy)]
enum McpRunner<'a> {
    Sequential(&'a dyn Fn(&[String]) -> (i32, String)),
    Parallel(&'a (dyn Fn(&[String]) -> (i32, String) + Sync)),
}

impl<'a> McpRunner<'a> {
    fn as_dyn(&self) -> &'a dyn Fn(&[String]) -> (i32, String) {
        match self {
            Self::Sequential(f) => *f,
            Self::Parallel(f) => *f,
        }
    }
}

pub(crate) fn check_http_mcp_tool_call_allowed(
    tool_name: &str,
    args: &Value,
    ctx: &McpCallContext,
) -> Result<(), String> {
    let perms = ToolPermissions::from_env_and_context(ctx);
    let eff = effective_tool_subset_with_kind(ctx);
    if let Some(subset) = eff.subset.as_ref().filter(|v| !v.is_empty()) {
        if !subset
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(tool_name))
        {
            let reason = format!(
                "Permission denied: tool '{tool_name}' is not enabled in the active MCP tool subset."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    if let Err(reason) = perms.check_call_permissions(tool_name, args) {
        if let Some(db_path) = default_audit_db_path() {
            record_mcp_policy_denial_with_thread_at(
                &db_path,
                &perms,
                ctx.resolved_thread_id().as_deref(),
                tool_name,
                &reason,
            );
        }
        return Err(reason);
    }
    if tool_name == "kite_swarm" && eff.is_readonly_swarm_worker {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_readonly_swarm_allowed_action(action) {
            let reason = format!(
                "Permission denied: read-only Swarm worker cannot execute kite_swarm action '{action}'. Allowed board actions: post, read, status, view, wait."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    if tool_name == "kite_memory" && eff.is_readonly_role {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_readonly_memory_allowed_action(action) {
            let reason = format!(
                "Permission denied: read-only role cannot execute kite_memory action='{action}'."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    if tool_name == "kite_skill" && eff.is_readonly_role {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_readonly_skill_allowed_action(action) {
            let reason = format!(
                "Permission denied: read-only role cannot execute kite_skill action='{action}'."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    Ok(())
}

fn call_tool_with_permissions_and_context_at<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    call_tool_with_permissions_and_context_impl(
        name,
        args,
        perms,
        ctx,
        audit_db_path,
        kite_db_path,
        McpRunner::Sequential(runner),
    )
}

fn validate_mcp_project_key_against_places(
    perms: &ToolPermissions,
    norm_pk: &str,
    cwd: Option<&str>,
) -> Result<(), String> {
    if perms.fail_closed_places {
        return Err(
            "Project rejected: unable to verify authorized agent Places for this session."
                .to_string(),
        );
    }
    if perms.authorized_roots.is_empty() {
        return Ok(());
    }
    let matches_root = perms
        .authorized_roots
        .iter()
        .any(|r| kite_ctx::derive_project_key(r) == norm_pk);
    let matches_cwd = cwd.is_some_and(|dir| {
        perms.validate_path_against_places(dir).is_ok()
            && kite_ctx::derive_project_key(std::path::Path::new(dir)) == norm_pk
    });
    if matches_root || matches_cwd {
        Ok(())
    } else {
        Err(format!(
            "Permission denied: project_key '{norm_pk}' is outside the authorized agent Places."
        ))
    }
}

fn resolve_mcp_project_key(args: &Value, perms: &ToolPermissions, ctx: &McpCallContext) -> String {
    if let Some(pk) = args
        .get("project_key")
        .or_else(|| args.get("projectKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return kite_ctx::normalize_project_slug(pk);
    }
    if let Some(root) = perms.authorized_roots.first() {
        return kite_ctx::derive_project_key(root);
    }
    if let Some(ws_path) = ctx
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return kite_ctx::derive_project_key(std::path::Path::new(ws_path));
    }
    std::env::current_dir()
        .ok()
        .as_deref()
        .map(kite_ctx::derive_project_key)
        .unwrap_or_else(|| "default-workspace".to_string())
}

fn resolve_mcp_project_key_checked(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
) -> Result<String, String> {
    if perms.fail_closed_places {
        return Err(
            "Project rejected: unable to verify authorized agent Places for this session."
                .to_string(),
        );
    }
    let cwd_opt = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(cwd) = cwd_opt {
        perms.validate_path_against_places(cwd)?;
    }
    if let Some(pk) = args
        .get("project_key")
        .or_else(|| args.get("projectKey"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let norm_pk = kite_ctx::normalize_project_slug(pk);
        validate_mcp_project_key_against_places(perms, &norm_pk, cwd_opt)?;
        return Ok(norm_pk);
    }
    if let Some(cwd) = cwd_opt {
        return Ok(kite_ctx::derive_project_key(std::path::Path::new(cwd)));
    }
    Ok(resolve_mcp_project_key(args, perms, ctx))
}

fn parse_mcp_judge_input(
    item: &Value,
    project_key: &str,
    agent_id: Option<&str>,
) -> Result<kite_ctx::JudgeRelationInput, String> {
    let judgment_id = item
        .get("judgment_id")
        .or_else(|| item.get("judgmentId"))
        .and_then(|v| {
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| v.as_i64().filter(|&n| n > 0).map(|n| n.to_string()))
        })
        .ok_or_else(|| "kite_memory judge requires non-empty 'judgment_id'.".to_string())?;
    let relation = item
        .get("relation")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "kite_memory judge requires non-empty 'relation'.".to_string())?
        .to_string();
    let reason = item
        .get("reason")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let evidence = item
        .get("evidence")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let confidence = item.get("confidence").and_then(Value::as_f64);
    let actor = item
        .get("actor")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| agent_id.map(str::to_string));
    let model_provenance = item
        .get("model_provenance")
        .or_else(|| item.get("modelProvenance"))
        .or_else(|| item.get("model"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok(kite_ctx::JudgeRelationInput {
        judgment_id,
        relation,
        reason,
        evidence,
        confidence,
        actor,
        model_provenance,
        expected_project_key: Some(project_key.to_string()),
    })
}

fn authorized_mcp_project_keys(
    perms: &ToolPermissions,
    project_key: &str,
    cwd: Option<&str>,
) -> Result<Option<std::collections::HashSet<String>>, String> {
    if perms.fail_closed_places {
        return Err(
            "Project rejected: unable to verify authorized agent Places for this session."
                .to_string(),
        );
    }
    if perms.authorized_roots.is_empty() {
        return Ok(None);
    }
    let mut allowed: std::collections::HashSet<String> = perms
        .authorized_roots
        .iter()
        .map(|root| kite_ctx::derive_project_key(root))
        .collect();
    let norm_pk = kite_ctx::normalize_project_slug(project_key);
    if validate_mcp_project_key_against_places(perms, &norm_pk, cwd).is_ok() {
        allowed.insert(norm_pk);
    }
    Ok(Some(allowed))
}

fn verify_mcp_session_project(
    pm: &kite_ctx::ProjectMemoryStore,
    session_id: &str,
    expected_project_key: &str,
) -> Result<(), String> {
    use rusqlite::OptionalExtension;
    let sid = session_id.trim();
    if sid.is_empty() {
        return Ok(());
    }
    let owner: Option<String> = pm
        .store()
        .with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT project_key FROM pm_sessions WHERE session_id = ?1",
                    rusqlite::params![sid],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(row)
        })
        .map_err(|e| e.to_string())?;
    if let Some(owner_pk) = owner {
        if owner_pk != expected_project_key {
            return Err(format!(
                "Permission denied: session '{sid}' belongs to project '{owner_pk}', not '{expected_project_key}'."
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
fn execute_kite_memory_project_action(
    pm: &kite_ctx::ProjectMemoryStore,
    action: &str,
    args: &Value,
    project_key: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
) -> Result<Value, String> {
    execute_kite_memory_project_action_with_perms(
        pm,
        action,
        args,
        project_key,
        agent_id,
        session_id,
        &ToolPermissions::default(),
    )
}

fn execute_kite_memory_project_action_with_perms(
    pm: &kite_ctx::ProjectMemoryStore,
    action: &str,
    args: &Value,
    project_key: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
    perms: &ToolPermissions,
) -> Result<Value, String> {
    let cwd_opt = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let norm_pk = kite_ctx::normalize_project_slug(project_key);
    validate_mcp_project_key_against_places(perms, &norm_pk, cwd_opt)?;
    let allowed_project_keys = authorized_mcp_project_keys(perms, project_key, cwd_opt)?;

    match action {
        "project_context" | "read" => {
            let max_chars = args
                .get("max_chars")
                .or_else(|| args.get("maxChars"))
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(4_000)
                .min(32_000);
            let include_personal = args
                .get("include_personal")
                .or_else(|| args.get("includePersonal"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let digest = if include_personal {
                pm.get_unified_context_digest(project_key, true, max_chars)
            } else {
                pm.get_project_context(project_key, max_chars)
            }
            .map_err(|e| e.to_string())?;
            serde_json::to_value(digest).map_err(|e| e.to_string())
        }
        "search_project" | "search" => {
            let query = args.get("query").and_then(Value::as_str).map(str::trim);
            if action == "search" && query.is_none_or(str::is_empty) {
                return Err("kite_memory action='search' requires non-empty 'query'.".to_string());
            }
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let match_mode = args
                .get("match_mode")
                .or_else(|| args.get("matchMode"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("all")
                .to_string();
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let status = args
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let include_superseded = args
                .get("include_superseded")
                .or_else(|| args.get("includeSuperseded"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(20);
            let query_limit = if all_projects && allowed_project_keys.is_some() {
                limit.saturating_mul(4).clamp(limit, 500)
            } else {
                limit
            };
            let mut rows = pm
                .search_observations_filtered(kite_ctx::SearchObservationsFilter {
                    project_key: if all_projects {
                        None
                    } else {
                        Some(project_key.to_string())
                    },
                    all_projects,
                    query: query.filter(|s| !s.is_empty()).map(str::to_string),
                    scope,
                    obs_type,
                    status,
                    match_mode,
                    include_superseded,
                    limit: query_limit,
                })
                .map_err(|e| e.to_string())?;
            if let Some(ref allowed) = allowed_project_keys {
                rows.retain(|obs| allowed.contains(&obs.project_key));
                rows.truncate(limit);
            }
            Ok(json!({
                "projectKey": project_key,
                "allProjects": all_projects,
                "count": rows.len(),
                "observations": rows,
            }))
        }
        "get_observation" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='get_observation' requires positive integer 'id'.".to_string())?;
            let detail = pm
                .get_observation_for_project(id, Some(project_key))
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(detail).map_err(|e| e.to_string())
        }
        "current_project" => {
            let cwd_path = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(std::path::PathBuf::from)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_default();
            let resolved = pm.resolve_project(&cwd_path).map_err(|e| e.to_string())?;
            serde_json::to_value(resolved).map_err(|e| e.to_string())
        }
        "timeline" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='timeline' requires positive integer 'id'.".to_string())?;
            let before = args
                .get("before")
                .and_then(Value::as_u64)
                .map(|n| n.min(100) as usize)
                .unwrap_or(5);
            let after = args
                .get("after")
                .and_then(Value::as_u64)
                .map(|n| n.min(100) as usize)
                .unwrap_or(5);
            let timeline = pm
                .get_timeline(id, Some(project_key), before, after)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(timeline).map_err(|e| e.to_string())
        }
        "list_projects" => {
            let mut projects = pm.list_projects().map_err(|e| e.to_string())?;
            if let Some(ref allowed) = allowed_project_keys {
                projects.retain(|proj| allowed.contains(&proj.project_key));
            }
            Ok(json!({
                "count": projects.len(),
                "projects": projects,
            }))
        }
        "list_conflicts" | "pending_judgments" => {
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(50);
            let scope_pk = if all_projects && allowed_project_keys.is_none() {
                None
            } else {
                Some(project_key)
            };
            let rows = pm
                .list_pending_judgments(scope_pk, limit)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": scope_pk,
                "count": rows.len(),
                "judgments": rows,
            }))
        }
        "search_prompts" => {
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(20);
            let scope_pk = if all_projects && allowed_project_keys.is_none() {
                None
            } else {
                Some(project_key)
            };
            let rows = pm
                .search_prompts(scope_pk, query, sid, limit)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": scope_pk,
                "count": rows.len(),
                "prompts": rows,
            }))
        }
        "suggest_topic_key" => {
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='suggest_topic_key' requires non-empty 'title'."
                        .to_string()
                })?;
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("note");
            let suggested = pm
                .suggest_topic_key(project_key, obs_type, title)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": project_key,
                "topicKey": suggested,
            }))
        }
        "doctor" => {
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let scope_pk = if all_projects && allowed_project_keys.is_none() {
                None
            } else {
                Some(project_key)
            };
            let report = pm.diagnose_memory(scope_pk).map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "save_observation" | "add" => {
            let raw_content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let raw_title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if action == "add" && raw_content.is_empty() {
                return Err("kite_memory action='add' requires non-empty 'text'.".to_string());
            }
            if raw_title.is_empty() && raw_content.is_empty() {
                return Err(
                    "kite_memory action='save_observation' requires 'title' and/or 'content'."
                        .to_string(),
                );
            }
            let title = if raw_title.is_empty() {
                raw_content
                    .lines()
                    .next()
                    .unwrap_or("Project note")
                    .chars()
                    .take(120)
                    .collect::<String>()
            } else {
                raw_title.to_string()
            };
            let content = if raw_content.is_empty() {
                title.clone()
            } else {
                raw_content.to_string()
            };
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("project")
                .to_string();
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("note")
                .to_string();
            let topic_key = args
                .get("topic_key")
                .or_else(|| args.get("topicKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let source_ref = args
                .get("source_ref")
                .or_else(|| args.get("sourceRef"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let resolved_session = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string));
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let cwd_arg = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let project_choice_reason = args
                .get("project_choice_reason")
                .or_else(|| args.get("projectChoiceReason"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let recovery_token = args
                .get("recovery_token")
                .or_else(|| args.get("recoveryToken"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let capture_prompt = args
                .get("capture_prompt")
                .or_else(|| args.get("capturePrompt"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let explicit_pk_in_args = args
                .get("project_key")
                .or_else(|| args.get("projectKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let effective_project_key =
                if cwd_arg.is_some() && explicit_pk_in_args.is_none() && recovery_token.is_none() {
                    String::new()
                } else {
                    explicit_pk_in_args.unwrap_or(project_key).to_string()
                };
            let outcome = pm
                .save_observation_ext(kite_ctx::SaveObservationExtInput {
                    base: kite_ctx::SaveObservationInput {
                        project_key: effective_project_key,
                        scope,
                        obs_type,
                        topic_key,
                        title,
                        content,
                        source_kind: "manual".to_string(),
                        source_ref,
                        source_agent: agent_id.map(str::to_string),
                        session_id: resolved_session,
                        pinned,
                        status: None,
                    },
                    cwd: cwd_arg,
                    project_choice_reason,
                    recovery_token,
                    capture_prompt,
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        "update_observation" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| {
                    "kite_memory action='update_observation' requires positive integer 'id'."
                        .to_string()
                })?;
            let updated = pm
                .update_observation(kite_ctx::UpdateObservationInput {
                    id,
                    expected_project_key: Some(project_key.to_string()),
                    title: args.get("title").and_then(Value::as_str).map(str::to_string),
                    content: args
                        .get("content")
                        .or_else(|| args.get("text"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    obs_type: args
                        .get("obs_type")
                        .or_else(|| args.get("obsType"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    topic_key: args
                        .get("topic_key")
                        .or_else(|| args.get("topicKey"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    scope: args.get("scope").and_then(Value::as_str).map(str::to_string),
                    status: args.get("status").and_then(Value::as_str).map(str::to_string),
                    pinned: args.get("pinned").and_then(Value::as_bool),
                })
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(updated).map_err(|e| e.to_string())
        }
        "delete_observation" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| {
                    "kite_memory action='delete_observation' requires positive integer 'id'."
                        .to_string()
                })?;
            let deleted = pm
                .soft_delete_observation(id, Some(project_key))
                .map_err(|e| e.to_string())?;
            if !deleted {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id, "deleted": true }))
        }
        "relate" => {
            let source_id = args
                .get("source_id")
                .or_else(|| args.get("sourceId"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='relate' requires positive 'source_id'.".to_string())?;
            let target_id = args
                .get("target_id")
                .or_else(|| args.get("targetId"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='relate' requires positive 'target_id'.".to_string())?;
            let relation = args
                .get("relation")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='relate' requires 'relation'.".to_string())?;
            let reason = args.get("reason").and_then(Value::as_str).unwrap_or("");
            let evidence = args.get("evidence").and_then(Value::as_str).unwrap_or("");
            let confidence = args.get("confidence").and_then(Value::as_f64).unwrap_or(1.0);
            let rel = pm
                .add_relation_for_project(
                    source_id,
                    target_id,
                    relation,
                    reason,
                    evidence,
                    confidence,
                    "confirmed",
                    Some(project_key),
                )
                .map_err(|e| e.to_string())?;
            serde_json::to_value(rel).map_err(|e| e.to_string())
        }
        "judge" => {
            let input = parse_mcp_judge_input(args, project_key, agent_id)?;
            let res = pm
                .judge_pending_relation(input)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "judge_many" => {
            let arr = args
                .get("judgments")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='judge_many' requires non-empty 'judgments' array."
                        .to_string()
                })?;
            let mut inputs = Vec::with_capacity(arr.len());
            for item in arr {
                inputs.push(parse_mcp_judge_input(item, project_key, agent_id)?);
            }
            let results = pm.judge_many(inputs).map_err(|e| e.to_string())?;
            Ok(json!({
                "count": results.len(),
                "results": results,
            }))
        }
        "compare" => {
            let id_a = args
                .get("id_a")
                .or_else(|| args.get("idA"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='compare' requires positive 'id_a'.".to_string())?;
            let id_b = args
                .get("id_b")
                .or_else(|| args.get("idB"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='compare' requires positive 'id_b'.".to_string())?;
            let relation = args
                .get("relation")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='compare' requires non-empty 'relation'.".to_string())?
                .to_string();
            let confidence = args.get("confidence").and_then(Value::as_f64).unwrap_or(0.8);
            let reasoning = args
                .get("reasoning")
                .or_else(|| args.get("reason"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let model = args
                .get("model")
                .or_else(|| args.get("model_provenance"))
                .or_else(|| args.get("modelProvenance"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let actor = args
                .get("actor")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| agent_id.map(str::to_string));
            let res = pm
                .compare_observations(kite_ctx::CompareObservationsInput {
                    id_a,
                    id_b,
                    relation,
                    confidence,
                    reasoning,
                    model,
                    actor,
                    expected_project_key: Some(project_key.to_string()),
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "pin" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='pin' requires positive integer 'id'.".to_string())?;
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(true);
            let updated = pm
                .pin_observation_for_project(id, pinned, Some(project_key))
                .map_err(|e| e.to_string())?;
            if !updated {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id, "pinned": pinned }))
        }
        "review_queue" => {
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(50);
            let rows = pm
                .list_review_queue(project_key, kite_ctx::now_unix_secs(), limit)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": project_key,
                "count": rows.len(),
                "observations": rows,
            }))
        }
        "mark_reviewed" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='mark_reviewed' requires positive integer 'id'.".to_string())?;
            let updated = pm
                .mark_reviewed_for_project(id, Some(project_key))
                .map_err(|e| e.to_string())?;
            if !updated {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id }))
        }
        "consolidate" => {
            let source_ids: Vec<i64> = args
                .get("source_ids")
                .or_else(|| args.get("sourceIds"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_i64)
                        .filter(|&n| n > 0)
                        .collect()
                })
                .unwrap_or_default();
            if source_ids.len() < 2 {
                return Err(
                    "kite_memory action='consolidate' requires at least 2 positive integers in 'source_ids'."
                        .to_string(),
                );
            }
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='consolidate' requires non-empty 'title'.".to_string())?
                .to_string();
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='consolidate' requires non-empty 'content'.".to_string())?
                .to_string();
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let topic_key = args
                .get("topic_key")
                .or_else(|| args.get("topicKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let confirm = args.get("confirm").and_then(Value::as_bool).unwrap_or(false);
            let fingerprint = args
                .get("fingerprint")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let resolved_session = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string));
            let outcome = pm
                .consolidate_observations(kite_ctx::ConsolidateObservationsInput {
                    project_key: project_key.to_string(),
                    source_ids,
                    title,
                    content,
                    obs_type,
                    topic_key,
                    scope,
                    pinned,
                    confirm,
                    fingerprint,
                    source_agent: agent_id.map(str::to_string),
                    session_id: resolved_session,
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        "merge_projects" => {
            let from_keys: Vec<String> = args
                .get("from_keys")
                .or_else(|| args.get("fromKeys"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if from_keys.is_empty() {
                return Err(
                    "kite_memory action='merge_projects' requires non-empty 'from_keys' array."
                        .to_string(),
                );
            }
            let to_key = args
                .get("to_key")
                .or_else(|| args.get("toKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(project_key);
            for raw_from in &from_keys {
                let norm_from = kite_ctx::normalize_project_slug(raw_from);
                validate_mcp_project_key_against_places(perms, &norm_from, cwd_opt)?;
                if !perms.authorized_roots.is_empty() && raw_from != &norm_from {
                    validate_mcp_project_key_against_places(perms, raw_from, cwd_opt)?;
                }
            }
            let norm_to = kite_ctx::normalize_project_slug(to_key);
            validate_mcp_project_key_against_places(perms, &norm_to, cwd_opt)?;
            if !perms.authorized_roots.is_empty() && to_key != norm_to {
                validate_mcp_project_key_against_places(perms, to_key, cwd_opt)?;
            }
            let report = pm
                .merge_projects(&from_keys, to_key)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "capture_passive" => {
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='capture_passive' requires non-empty 'content' or 'text'."
                        .to_string()
                })?;
            let source = args
                .get("source")
                .or_else(|| args.get("source_ref"))
                .or_else(|| args.get("sourceRef"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("mcp_passive_capture");
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id);
            let report = pm
                .capture_passive(project_key, content, source, sid)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "save_prompt" => {
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='save_prompt' requires non-empty 'content' or 'text'."
                        .to_string()
                })?;
            let role = args
                .get("role")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("user");
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id);
            let saved = pm
                .save_prompt(project_key, sid, role, content)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "session_start" => {
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string))
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let started = pm
                .session_start(&sid, project_key, agent_id, title)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(started).map_err(|e| e.to_string())
        }
        "session_summary" => {
            let summary = args
                .get("content")
                .or_else(|| args.get("text"))
                .or_else(|| args.get("summary"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='session_summary' requires non-empty 'content' or 'text'."
                        .to_string()
                })?;
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Session summary");
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string))
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let saved = pm
                .save_session_summary(&sid, project_key, agent_id, title, summary)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "session_end" => {
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id)
                .ok_or_else(|| {
                    "kite_memory action='session_end' requires non-empty 'session_id'.".to_string()
                })?;
            verify_mcp_session_project(pm, sid, project_key)?;
            let summary = args
                .get("summary")
                .or_else(|| args.get("content"))
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let ended = pm
                .session_end(sid, summary)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Session '{sid}' not found."))?;
            serde_json::to_value(ended).map_err(|e| e.to_string())
        }
        "session_finalize" => {
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id)
                .ok_or_else(|| {
                    "kite_memory action='session_finalize' requires non-empty 'session_id'."
                        .to_string()
                })?;
            verify_mcp_session_project(pm, sid, project_key)?;
            let summary = args
                .get("summary")
                .or_else(|| args.get("content"))
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='session_finalize' requires non-empty 'summary' or 'content'."
                        .to_string()
                })?;
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let finalized = pm
                .session_finalize(sid, title, summary)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Session '{sid}' not found."))?;
            serde_json::to_value(finalized).map_err(|e| e.to_string())
        }
        "git_sync_export" => {
            let cwd = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='git_sync_export' requires non-empty 'cwd' directory."
                        .to_string()
                })?;
            let repo_dir = std::path::Path::new(cwd);
            if !repo_dir.is_dir() {
                return Err(format!(
                    "kite_memory action='git_sync_export' directory '{cwd}' does not exist."
                ));
            }
            let report = pm
                .export_project_git_chunks(project_key, repo_dir)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "git_sync_import" => {
            let cwd = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='git_sync_import' requires non-empty 'cwd' directory."
                        .to_string()
                })?;
            let repo_dir = std::path::Path::new(cwd);
            if !repo_dir.is_dir() {
                return Err(format!(
                    "kite_memory action='git_sync_import' directory '{cwd}' does not exist."
                ));
            }
            let report = pm
                .import_project_git_chunks(project_key, repo_dir)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        other => Err(format!(
            "Action '{other}' is not supported for project memory."
        )),
    }
}

fn call_tool_with_permissions_and_context_impl<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner_mode: McpRunner<'a>,
) -> Value {
    let runner = runner_mode.as_dyn();
    let eff = effective_tool_subset_with_kind(ctx);
    let readonly_swarm_worker = eff.is_readonly_swarm_worker;
    let readonly_role = eff.is_readonly_role;
    if let Some(subset) = eff.subset.as_ref().filter(|v| !v.is_empty()) {
        if !subset
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(name))
        {
            let reason = format!(
                "Permission denied: tool '{name}' is not enabled in the active MCP tool subset."
            );
            if let Some(db_path) = audit_db_path {
                record_mcp_policy_denial_with_thread_at(
                    db_path,
                    perms,
                    ctx.resolved_thread_id().as_deref(),
                    name,
                    &reason,
                );
            }
            return tool_result(reason, true);
        }
    }
    if let Err(reason) = perms.check_call_permissions(name, args) {
        if let Some(db_path) = audit_db_path {
            record_mcp_policy_denial_with_thread_at(
                db_path,
                perms,
                ctx.resolved_thread_id().as_deref(),
                name,
                &reason,
            );
        }
        return tool_result(reason, true);
    }
    if let Some(engine) = open_mcp_ctx_engine() {
        let repo_key = resolve_mcp_prune_repo_key(ctx);
        let role = resolve_mcp_prune_role(ctx);
        let _ = kite_ctx::tool_prune::McpToolFilter::on_mcp_tool_call(
            engine.store(),
            &repo_key,
            "kite-dispatch",
            &role,
            name,
            kite_ctx::now_unix_secs(),
        );
    }
    match name {
        "kite_subagent_run" => match build_subagent_run_argv(args) {
            Ok(argv) => {
                let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(true);
                let timeout_ms = bounded_mcp_timeout_ms(args);
                let (code, output) = runner(&argv);
                if wait && code != 0 && is_timeout_output(&output) {
                    let msg = if let Some(addr) = extract_timeout_address(&output) {
                        let tag_addr = if addr.contains(':') {
                            addr.clone()
                        } else {
                            format!("thread:{addr}")
                        };
                        format!(
                            "Subagent {addr} is still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` with targets=[\"{addr}\"] to continue waiting rather than polling `kite_subagent_read`.\n\n[subagent_id: {tag_addr}]"
                        )
                    } else {
                        format!(
                            "Subagent is still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` with children=\"all\" to continue waiting."
                        )
                    };
                    return tool_result(msg, false);
                }
                tool_result(extract_text_from_cli_output(&output), code != 0)
            }
            Err(err) => tool_result(err, true),
        },
        "kite_subagent_send" => {
            let target_raw = args
                .get("target")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let target = normalize_thread_target(target_raw);
            let message = args
                .get("message")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if target.is_empty() || message.is_empty() {
                return tool_result(
                    "kite_subagent_send requires non-empty 'target' and 'message'.",
                    true,
                );
            }
            let wait = args.get("wait").and_then(Value::as_bool).unwrap_or(true);
            let timeout_ms = bounded_mcp_timeout_ms(args);
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "send".to_string(),
                target.clone(),
                message.to_string(),
            ];
            if wait {
                argv.push("--wait".to_string());
                argv.push("--timeout-ms".to_string());
                argv.push(timeout_ms.to_string());
            }
            let (code, output) = runner(&argv);
            if wait && code != 0 && is_timeout_output(&output) {
                return tool_result(
                    format!(
                        "Follow-up message delivered to {target}; subagent is still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` with targets=[\"{target}\"] to continue waiting rather than polling `kite_subagent_read`."
                    ),
                    false,
                );
            }
            tool_result(extract_text_from_cli_output(&output), code != 0)
        }
        "kite_subagent_wait" => {
            let timeout_ms = bounded_mcp_timeout_ms(args);
            let targets: Vec<String> = args
                .get("targets")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(normalize_thread_target)
                        .filter(|s| !s.is_empty())
                        .collect()
                })
                .unwrap_or_default();

            if !targets.is_empty() {
                let started = std::time::Instant::now();
                let budget = std::time::Duration::from_millis(timeout_ms);
                let mut sections = Vec::with_capacity(targets.len());
                let mut still_running = Vec::new();
                let mut any_error = false;
                for (idx, target) in targets.iter().enumerate() {
                    let remaining_ms = budget.saturating_sub(started.elapsed()).as_millis() as u64;
                    let wait_argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "wait".to_string(),
                        target.clone(),
                        "--until".to_string(),
                        "done,error,gone,blocked".to_string(),
                        "--timeout-ms".to_string(),
                        remaining_ms.to_string(),
                    ];
                    let (wait_code, wait_out) = runner(&wait_argv);
                    if wait_code != 0 {
                        if is_timeout_output(&wait_out) {
                            still_running.push(target.clone());
                        } else {
                            any_error = true;
                            sections.push(format!(
                                "=== Subagent {} ({target}) ===\n{}",
                                idx + 1,
                                extract_text_from_cli_output(&wait_out)
                            ));
                        }
                        continue;
                    }
                    let formatted = read_and_format_settled_subagent(target, runner);
                    if targets.len() == 1 && still_running.is_empty() && !any_error {
                        sections.push(formatted);
                    } else {
                        sections.push(format!(
                            "=== Subagent {} ({target}) ===\n{formatted}",
                            idx + 1
                        ));
                    }
                }
                if !still_running.is_empty() {
                    let wait_targets_json = serde_json::to_string(&still_running)
                        .unwrap_or_else(|_| format!("{still_running:?}"));
                    let diag = format_active_subagent_wait_diagnostics(&still_running, runner);
                    let stall_hint = if diag.contains("[STALL WARNING:") {
                        " One or more workers triggered a stall warning above — inspect or redirect them via `kite_subagent_send` instead of waiting blindly."
                    } else {
                        ""
                    };
                    sections.push(format!(
                        "Subagent(s) still running after {timeout_ms}ms wait slice: {}.{diag}\nCall `kite_subagent_wait` again with targets={wait_targets_json} to continue waiting; do NOT poll `kite_subagent_read` while they are active.{stall_hint}",
                        still_running.join(", ")
                    ));
                }
                return tool_result(sections.join("\n\n"), any_error);
            }

            let children_mode = args
                .get("children")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|m| matches!(*m, "all" | "any"))
                .unwrap_or("all");
            let wait_argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "wait".to_string(),
                "--children".to_string(),
                children_mode.to_string(),
                "--timeout-ms".to_string(),
                timeout_ms.to_string(),
            ];
            let (wait_code, wait_out) = runner(&wait_argv);
            if wait_code != 0 {
                if is_timeout_output(&wait_out) {
                    return tool_result(
                        format!(
                            "Child subagents (children=\"{children_mode}\") are still running after {timeout_ms}ms wait slice.\nCall `kite_subagent_wait` again with children=\"{children_mode}\" to continue waiting; do NOT poll `kite_subagent_read` while they are active."
                        ),
                        false,
                    );
                }
                return tool_result(extract_text_from_cli_output(&wait_out), true);
            }
            let settled_targets = serde_json::from_str::<Value>(wait_out.trim())
                .ok()
                .map(|v| super::extract_spawned_thread_addresses(&v))
                .unwrap_or_default();
            if settled_targets.is_empty() {
                return tool_result(extract_text_from_cli_output(&wait_out), false);
            }
            let mut sections = Vec::with_capacity(settled_targets.len());
            for (idx, target) in settled_targets.iter().enumerate() {
                let formatted = read_and_format_settled_subagent(target, runner);
                if settled_targets.len() == 1 {
                    sections.push(formatted);
                } else {
                    sections.push(format!(
                        "=== Subagent {} ({target}) ===\n{formatted}",
                        idx + 1
                    ));
                }
            }
            tool_result(sections.join("\n\n"), false)
        }
        "kite_subagent_read" => {
            let target_raw = args
                .get("target")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let target = normalize_thread_target(target_raw);
            if target.is_empty() {
                return tool_result("kite_subagent_read requires a non-empty 'target'.", true);
            }
            let last = args.get("last").and_then(Value::as_bool).unwrap_or(true);
            let lines = args.get("lines").and_then(Value::as_u64).unwrap_or(80);
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "read".to_string(),
                target,
                "--lines".to_string(),
                lines.to_string(),
            ];
            if last {
                argv.push("--last".to_string());
            }
            let (code, output) = runner(&argv);
            let bounded = truncate_tail_chars(&extract_text_from_cli_output(&output), MAX_MCP_READ_CHARS);
            tool_result(bounded, code != 0)
        }
        "kite_swarm" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if readonly_swarm_worker && !is_readonly_swarm_allowed_action(action) {
                return tool_result(
                    format!(
                        "Permission denied: read-only Swarm worker cannot execute kite_swarm action '{action}'. Allowed board actions: post, read, status, view, wait."
                    ),
                    true,
                );
            }
            let default_override_stack = args
                .get("override_stack")
                .or_else(|| args.get("overrideStack"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let default_fork = args
                .get("fork")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            match action {
                "title" => {
                    let title = args
                        .get("title")
                        .or_else(|| args.get("message"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if title.is_empty() {
                        return tool_result("kite_swarm action='title' requires 'title'.", true);
                    }
                    let argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "title".to_string(),
                        title.to_string(),
                    ];
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "add" => {
                    if let Some(members) = args
                        .get("members")
                        .and_then(Value::as_array)
                        .filter(|arr| !arr.is_empty())
                    {
                        let prepared: Vec<Result<Vec<String>, String>> = members
                            .iter()
                            .map(|member| {
                                build_swarm_add_member_argv(
                                    member,
                                    default_override_stack,
                                    default_fork,
                                )
                            })
                            .collect();
                        let results: Vec<(bool, String)> = match runner_mode {
                            McpRunner::Parallel(sync_runner)
                                if prepared.iter().filter(|r| r.is_ok()).count() > 1 =>
                            {
                                let slots: Vec<std::sync::Mutex<Option<(bool, String)>>> =
                                    (0..prepared.len())
                                        .map(|_| std::sync::Mutex::new(None))
                                        .collect();
                                std::thread::scope(|scope| {
                                    for (idx, item) in prepared.iter().enumerate() {
                                        let slot = &slots[idx];
                                        match item {
                                            Ok(argv) => {
                                                scope.spawn(move || {
                                                    let (code, out) = sync_runner(argv);
                                                    let entry = (
                                                        code != 0,
                                                        extract_text_from_cli_output(&out),
                                                    );
                                                    if let Ok(mut guard) = slot.lock() {
                                                        *guard = Some(entry);
                                                    }
                                                });
                                            }
                                            Err(err) => {
                                                if let Ok(mut guard) = slot.lock() {
                                                    *guard = Some((true, err.clone()));
                                                }
                                            }
                                        }
                                    }
                                });
                                slots
                                    .into_iter()
                                    .map(|m| {
                                        m.into_inner()
                                            .unwrap_or_else(|p| p.into_inner())
                                            .unwrap_or((true, "member spawn panicked".to_string()))
                                    })
                                    .collect()
                            }
                            _ => prepared
                                .into_iter()
                                .map(|item| match item {
                                    Ok(argv) => {
                                        let (code, out) = runner(&argv);
                                        (code != 0, extract_text_from_cli_output(&out))
                                    }
                                    Err(err) => (true, err),
                                })
                                .collect(),
                        };
                        let any_error = results.iter().any(|(is_err, _)| *is_err);
                        let outputs: Vec<String> =
                            results.into_iter().map(|(_, text)| text).collect();
                        return tool_result(outputs.join("\n"), any_error);
                    }
                    match build_swarm_add_member_argv(args, default_override_stack, default_fork) {
                        Ok(argv) => {
                            let (code, out) = runner(&argv);
                            tool_result(extract_text_from_cli_output(&out), code != 0)
                        }
                        Err(err) => tool_result(err, true),
                    }
                }
                "post" => {
                    let message = args
                        .get("message")
                        .or_else(|| args.get("brief"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if message.is_empty() {
                        return tool_result("kite_swarm action='post' requires 'message'.", true);
                    }
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "post".to_string(),
                    ];
                    if let Some(ch) = args
                        .get("channel")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--channel".to_string());
                        argv.push(ch.to_string());
                    }
                    argv.push(message.to_string());
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "read" => {
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "read".to_string(),
                    ];
                    if let Some(since) = args.get("since").and_then(Value::as_u64) {
                        argv.push("--since".to_string());
                        argv.push(since.to_string());
                    }
                    if let Some(ch) = args
                        .get("channel")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--channel".to_string());
                        argv.push(ch.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "wait" => {
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "wait".to_string(),
                    ];
                    if let Some(since) = args.get("since").and_then(Value::as_u64) {
                        argv.push("--since".to_string());
                        argv.push(since.to_string());
                    }
                    if let Some(mentions_only) = args
                        .get("mentions_only")
                        .or_else(|| args.get("mentionsOnly"))
                        .and_then(Value::as_bool)
                    {
                        argv.push("--mentions-only".to_string());
                        argv.push(if mentions_only { "true" } else { "false" }.to_string());
                    }
                    if let Some(raw_wait_for) =
                        args.get("wait_for").or_else(|| args.get("waitFor"))
                    {
                        let mut targets: Vec<String> = Vec::new();
                        match raw_wait_for {
                            Value::Array(arr) => {
                                for item in arr.iter().filter_map(Value::as_str) {
                                    for part in item.split(',') {
                                        let m = part.trim().trim_start_matches('@').to_string();
                                        if !m.is_empty() && !targets.contains(&m) {
                                            targets.push(m);
                                        }
                                    }
                                }
                            }
                            Value::String(s) => {
                                for part in s.split(',') {
                                    let m = part.trim().trim_start_matches('@').to_string();
                                    if !m.is_empty() && !targets.contains(&m) {
                                        targets.push(m);
                                    }
                                }
                            }
                            _ => {}
                        }
                        if !targets.is_empty() {
                            argv.push("--wait-for".to_string());
                            argv.push(targets.join(","));
                        }
                    }
                    if let Some(until) = args
                        .get("until")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let norm = until.to_ascii_lowercase();
                        if !matches!(norm.as_str(), "any" | "all_settled") {
                            return tool_result(
                                format!(
                                    "Invalid kite_swarm wait 'until' value '{until}'. Expected: any, all_settled."
                                ),
                                true,
                            );
                        }
                        argv.push("--until".to_string());
                        argv.push(norm);
                    }
                    if let Some(ch) = args
                        .get("channel")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--channel".to_string());
                        argv.push(ch.to_string());
                    }
                    let timeout_ms = bounded_mcp_timeout_ms(args);
                    argv.push("--timeout-ms".to_string());
                    argv.push(timeout_ms.to_string());
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "status" => {
                    let argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "status".to_string(),
                    ];
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "model" => {
                    let name = args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let model = args
                        .get("model")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if name.is_empty() || model.is_empty() {
                        return tool_result(
                            "kite_swarm action='model' requires 'name' and 'model'.",
                            true,
                        );
                    }
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "model".to_string(),
                        "--name".to_string(),
                        name.to_string(),
                        "--model".to_string(),
                        model.to_string(),
                    ];
                    if let Some(provider) = args
                        .get("provider")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--provider".to_string());
                        argv.push(provider.to_string());
                    }
                    if let Some(effort) = args
                        .get("effort")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--effort".to_string());
                        argv.push(effort.to_string());
                    }
                    if default_override_stack {
                        argv.push("--override-stack".to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "kill" => {
                    let name = args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if name.is_empty() {
                        return tool_result("kite_swarm action='kill' requires 'name'.", true);
                    }
                    let argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "kill".to_string(),
                        "--name".to_string(),
                        name.to_string(),
                    ];
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "channel" => {
                    let raw_ch = args
                        .get("channel")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("list");
                    let mut parts = raw_ch.split_whitespace();
                    let first = parts.next().unwrap_or("list");
                    let (sub_action, ch_name) = match first {
                        "create" | "subscribe" | "unsubscribe" | "archive" | "list" => {
                            (first, parts.next())
                        }
                        other => ("create", Some(other)),
                    };
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "channel".to_string(),
                        sub_action.to_string(),
                    ];
                    if let Some(ch) = ch_name.filter(|s| !s.is_empty()) {
                        argv.push("--channel".to_string());
                        argv.push(ch.to_string());
                    }
                    if let Some(topic) = args
                        .get("title")
                        .or_else(|| args.get("message"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--topic".to_string());
                        argv.push(topic.to_string());
                    }
                    if let Some(member) = args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--name".to_string());
                        argv.push(member.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "view" => {
                    let view_json = args
                        .get("view_json")
                        .or_else(|| args.get("viewJson"))
                        .or_else(|| args.get("json"))
                        .and_then(|v| match v {
                            Value::String(s) => {
                                let trimmed = s.trim();
                                if trimmed.is_empty() {
                                    None
                                } else {
                                    Some(trimmed.to_string())
                                }
                            }
                            Value::Null => None,
                            other => serde_json::to_string(other).ok(),
                        });
                    let view_html = args
                        .get("view_html")
                        .or_else(|| args.get("viewHtml"))
                        .or_else(|| args.get("html"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    if view_json.is_none() && view_html.is_none() {
                        return tool_result(
                            "kite_swarm action='view' requires 'view_json' and/or 'view_html'.",
                            true,
                        );
                    }
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "view".to_string(),
                    ];
                    if let Some(json_str) = view_json {
                        argv.push("--json".to_string());
                        argv.push(json_str);
                    }
                    if let Some(html_str) = view_html {
                        argv.push("--html".to_string());
                        argv.push(html_str);
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "merge" => {
                    let name = args
                        .get("name")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if name.is_empty() {
                        return tool_result("kite_swarm action='merge' requires 'name'.", true);
                    }
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "merge".to_string(),
                        "--name".to_string(),
                        name.to_string(),
                    ];
                    if args
                        .get("cleanup")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                    {
                        argv.push("--cleanup".to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "analytics" => {
                    let mut argv = vec![
                        "kite".to_string(),
                        "dispatch".to_string(),
                        "swarm".to_string(),
                        "analytics".to_string(),
                    ];
                    if let Some(min_count) = args
                        .get("min_count")
                        .or_else(|| args.get("minCount"))
                        .and_then(Value::as_u64)
                    {
                        if min_count == 0 {
                            return tool_result(
                                "kite_swarm action='analytics' requires 'min_count' >= 1.",
                                true,
                            );
                        }
                        argv.push("--min-count".to_string());
                        argv.push(min_count.to_string());
                    }
                    if args.get("json").and_then(Value::as_bool).unwrap_or(false) {
                        argv.push("--json".to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                other => tool_result(
                    format!(
                        "Unknown kite_swarm action '{other}'. Expected: title, add, post, read, wait, status, model, kill, channel, view, merge, analytics."
                    ),
                    true,
                ),
            }
        }
        "kite_thread" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "thread".to_string(),
            ];
            match action {
                "list" => {
                    argv.push("list".to_string());
                    if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                    if let Some(aid) = args.get("agent_id").or_else(|| args.get("agentId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    if let Some(cursor) = args.get("cursor").and_then(Value::as_u64) {
                        argv.push("--cursor".to_string());
                        argv.push(cursor.to_string());
                    }
                    if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                        argv.push("--limit".to_string());
                        argv.push(limit.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "search" => {
                    let query = args.get("query").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if query.is_empty() {
                        return tool_result("kite_thread action='search' requires non-empty 'query'.", true);
                    }
                    argv.push("search".to_string());
                    argv.push("--query".to_string());
                    argv.push(query.to_string());
                    if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                    if let Some(aid) = args.get("agent_id").or_else(|| args.get("agentId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    if let Some(cursor) = args.get("cursor").and_then(Value::as_u64) {
                        argv.push("--cursor".to_string());
                        argv.push(cursor.to_string());
                    }
                    if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                        argv.push("--limit".to_string());
                        argv.push(limit.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "read" => {
                    let thread_id = args
                        .get("thread_id")
                        .or_else(|| args.get("threadId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if thread_id.is_empty() {
                        return tool_result("kite_thread action='read' requires non-empty 'thread_id'.", true);
                    }
                    argv.push("read".to_string());
                    argv.push("--thread-id".to_string());
                    argv.push(thread_id.to_string());
                    if let Some(cursor) = args.get("cursor").and_then(Value::as_u64) {
                        argv.push("--cursor".to_string());
                        argv.push(cursor.to_string());
                    }
                    if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                        argv.push("--limit".to_string());
                        argv.push(limit.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "launch" => {
                    let prompt = args.get("prompt").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if prompt.is_empty() {
                        return tool_result("kite_thread action='launch' requires non-empty 'prompt'.", true);
                    }
                    argv.push("launch".to_string());
                    argv.push("--prompt".to_string());
                    argv.push(prompt.to_string());
                    if let Some(title) = args.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--title".to_string());
                        argv.push(title.to_string());
                    }
                    if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                    if let Some(host) = args.get("host").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--host".to_string());
                        argv.push(host.to_string());
                    }
                    if let Some(provider) = args.get("provider").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--provider".to_string());
                        argv.push(provider.to_string());
                    }
                    if let Some(model) = args.get("model").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--model".to_string());
                        argv.push(model.to_string());
                    }
                    if let Some(mode) = args.get("mode").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--mode".to_string());
                        argv.push(mode.to_string());
                    }
                    if let Some(effort) = args.get("effort").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--effort".to_string());
                        argv.push(effort.to_string());
                    }
                    if args.get("worktree").and_then(Value::as_bool) == Some(true) {
                        argv.push("--worktree".to_string());
                    }
                    if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--odd-path".to_string());
                        argv.push(odd_path.to_string());
                    }
                    if args.get("open").and_then(Value::as_bool) == Some(true) {
                        argv.push("--open".to_string());
                    }
                    if args.get("orchestrate").and_then(Value::as_bool) == Some(true) {
                        argv.push("--orchestrate".to_string());
                    }
                    if let Some(watch) = args.get("watch").and_then(Value::as_bool) {
                        argv.push(if watch { "--watch" } else { "--no-watch" }.to_string());
                    }
                    if let Some(wake_policy) = args
                        .get("wake_policy")
                        .or_else(|| args.get("wakePolicy"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wake-policy".to_string());
                        argv.push(wake_policy.to_string());
                    }
                    if let Some(batch_group) = args
                        .get("batch_group")
                        .or_else(|| args.get("batchGroup"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--batch-group".to_string());
                        argv.push(batch_group.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "transfer" => {
                    let host = args
                        .get("host")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("");
                    if host.is_empty() {
                        return tool_result("kite_thread action='transfer' requires non-empty 'host'.", true);
                    }
                    let thread_id = args
                        .get("thread_id")
                        .or_else(|| args.get("threadId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .or_else(|| ctx.resolved_thread_id());
                    let Some(thread_id) = thread_id else {
                        return tool_result(
                            "kite_thread action='transfer' requires 'thread_id' (or an active KITE_ADDRESS thread:<id>).",
                            true,
                        );
                    };
                    argv.push("transfer".to_string());
                    argv.push("--thread-id".to_string());
                    argv.push(thread_id);
                    argv.push("--host".to_string());
                    argv.push(host.to_string());
                    if let Some(tws) = args
                        .get("target_workspace_id")
                        .or_else(|| args.get("targetWorkspaceId"))
                        .or_else(|| args.get("workspace_id"))
                        .or_else(|| args.get("workspaceId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--target-workspace-id".to_string());
                        argv.push(tws.to_string());
                    }
                    if let Some(include_dirty) = args
                        .get("include_dirty")
                        .or_else(|| args.get("includeDirty"))
                        .and_then(Value::as_bool)
                    {
                        argv.push(if include_dirty { "--include-dirty" } else { "--no-dirty" }.to_string());
                    }
                    if let Some(worktree) = args.get("worktree").and_then(Value::as_bool) {
                        argv.push(if worktree { "--worktree" } else { "--no-worktree" }.to_string());
                    }
                    if let Some(port_mode) = args
                        .get("port_mode")
                        .or_else(|| args.get("portMode"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--port-mode".to_string());
                        argv.push(port_mode.to_string());
                    }
                    if let Some(kickoff) = args
                        .get("kickoff_prompt")
                        .or_else(|| args.get("kickoffPrompt"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--kickoff-prompt".to_string());
                        argv.push(kickoff.to_string());
                    }
                    if let Some(title) = args
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--title".to_string());
                        argv.push(title.to_string());
                    }
                    if let Some(watch) = args.get("watch").and_then(Value::as_bool) {
                        argv.push(if watch { "--watch" } else { "--no-watch" }.to_string());
                    }
                    if let Some(wake_policy) = args
                        .get("wake_policy")
                        .or_else(|| args.get("wakePolicy"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wake-policy".to_string());
                        argv.push(wake_policy.to_string());
                    }
                    if let Some(batch_group) = args
                        .get("batch_group")
                        .or_else(|| args.get("batchGroup"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--batch-group".to_string());
                        argv.push(batch_group.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "pull_back" => {
                    let explicit_target = args
                        .get("target")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let composed_target = if explicit_target.is_some() {
                        explicit_target
                    } else {
                        let host = args
                            .get("host")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty());
                        let tid = args
                            .get("thread_id")
                            .or_else(|| args.get("threadId"))
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
                            .filter(|s| !s.is_empty());
                        match (host, tid) {
                            (Some(h), Some(t)) => Some(format!("remote:{h}:thread:{t}")),
                            _ => None,
                        }
                    };
                    let Some(target) = composed_target else {
                        return tool_result(
                            "kite_thread action='pull_back' requires 'target' (remote:<node>:thread:<tid>) or both 'host' and 'thread_id'.",
                            true,
                        );
                    };
                    argv.push("pull-back".to_string());
                    argv.push("--target".to_string());
                    argv.push(target);
                    if let Some(ws) = args
                        .get("target_workspace_id")
                        .or_else(|| args.get("targetWorkspaceId"))
                        .or_else(|| args.get("workspace_id"))
                        .or_else(|| args.get("workspaceId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                    if let Some(include_dirty) = args
                        .get("include_dirty")
                        .or_else(|| args.get("includeDirty"))
                        .and_then(Value::as_bool)
                    {
                        argv.push(if include_dirty { "--include-dirty" } else { "--no-dirty" }.to_string());
                    }
                    if let Some(worktree) = args
                        .get("worktree")
                        .or_else(|| args.get("create_worktree"))
                        .or_else(|| args.get("createWorktree"))
                        .and_then(Value::as_bool)
                    {
                        argv.push(if worktree { "--worktree" } else { "--no-worktree" }.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "watch" => {
                    let thread_id = args
                        .get("thread_id")
                        .or_else(|| args.get("threadId"))
                        .or_else(|| args.get("target"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if thread_id.is_empty() {
                        return tool_result("kite_thread action='watch' requires non-empty 'thread_id'.", true);
                    }
                    argv.push("watch".to_string());
                    argv.push("--thread-id".to_string());
                    argv.push(thread_id.to_string());
                    if let Some(wake_policy) = args
                        .get("wake_policy")
                        .or_else(|| args.get("wakePolicy"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wake-policy".to_string());
                        argv.push(wake_policy.to_string());
                    }
                    if let Some(batch_group) = args
                        .get("batch_group")
                        .or_else(|| args.get("batchGroup"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--batch-group".to_string());
                        argv.push(batch_group.to_string());
                    }
                    if let Some(label) = args
                        .get("label")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--label".to_string());
                        argv.push(label.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "unwatch" => {
                    let target = args
                        .get("target")
                        .or_else(|| args.get("thread_id"))
                        .or_else(|| args.get("threadId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if target.is_empty() {
                        return tool_result("kite_thread action='unwatch' requires non-empty 'target' or 'thread_id'.", true);
                    }
                    argv.push("unwatch".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "workspaces" => {
                    argv.push("workspaces".to_string());
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "set_workspace" => {
                    let ws = args
                        .get("workspace_id")
                        .or_else(|| args.get("workspaceId"))
                        .or_else(|| args.get("workspace"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if ws.is_empty() {
                        return tool_result(
                            "kite_thread action='set_workspace' requires non-empty 'workspace_id' (registered project ID/name, existing directory path, or 'none').",
                            true,
                        );
                    }
                    argv.push("set-workspace".to_string());
                    if let Some(tid) = args
                        .get("thread_id")
                        .or_else(|| args.get("threadId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--thread-id".to_string());
                        argv.push(tid.to_string());
                    }
                    argv.push("--workspace-id".to_string());
                    argv.push(ws.to_string());
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                other => tool_result(
                    format!("Unknown kite_thread action '{other}'. Expected: list, search, read, workspaces, set_workspace, launch, transfer, pull_back, watch, unwatch."),
                    true,
                ),
            }
        }
        "kite_bg_task" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "bg-task".to_string(),
            ];
            match action {
                "run" => {
                    let command = args
                        .get("command")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if command.is_empty() {
                        return tool_result("kite_bg_task action='run' requires non-empty 'command'.", true);
                    }
                    argv.push("run".to_string());
                    argv.push("--command".to_string());
                    argv.push(command.to_string());
                    if let Some(cwd) = args
                        .get("cwd")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--cwd".to_string());
                        argv.push(cwd.to_string());
                    }
                    if let Some(label) = args
                        .get("label")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--label".to_string());
                        argv.push(label.to_string());
                    }
                    if let Some(wake_policy) = args
                        .get("wake_policy")
                        .or_else(|| args.get("wakePolicy"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wake-policy".to_string());
                        argv.push(wake_policy.to_string());
                    }
                    if let Some(batch_group) = args
                        .get("batch_group")
                        .or_else(|| args.get("batchGroup"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--batch-group".to_string());
                        argv.push(batch_group.to_string());
                    }
                    if let Some(wait_for) = args
                        .get("wait_for")
                        .or_else(|| args.get("waitFor"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wait-for".to_string());
                        argv.push(wait_for.to_string());
                    }
                    if let Some(wait_ms) = args
                        .get("wait_ms")
                        .or_else(|| args.get("waitMs"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--wait-ms".to_string());
                        argv.push(wait_ms.to_string());
                    }
                    if let Some(timeout_ms) = args
                        .get("timeout_ms")
                        .or_else(|| args.get("timeoutMs"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--timeout-ms".to_string());
                        argv.push(timeout_ms.to_string());
                    }
                    if let Some(max_chars) = args
                        .get("max_chars")
                        .or_else(|| args.get("maxChars"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--max-chars".to_string());
                        argv.push(max_chars.to_string());
                    }
                }
                "list" => {
                    argv.push("list".to_string());
                    if let Some(scope) = args
                        .get("scope")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--scope".to_string());
                        argv.push(scope.to_string());
                    }
                }
                "read" => {
                    let task_id = args
                        .get("task_id")
                        .or_else(|| args.get("taskId"))
                        .or_else(|| args.get("target"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if task_id.is_empty() {
                        return tool_result("kite_bg_task action='read' requires non-empty 'task_id'.", true);
                    }
                    argv.push("read".to_string());
                    argv.push("--task-id".to_string());
                    argv.push(task_id.to_string());
                    if let Some(max_chars) = args
                        .get("max_chars")
                        .or_else(|| args.get("maxChars"))
                        .and_then(Value::as_u64)
                    {
                        argv.push("--max-chars".to_string());
                        argv.push(max_chars.to_string());
                    }
                    if let Some(wait_for) = args
                        .get("wait_for")
                        .or_else(|| args.get("waitFor"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wait-for".to_string());
                        argv.push(wait_for.to_string());
                    }
                    if let Some(wait_ms) = args
                        .get("wait_ms")
                        .or_else(|| args.get("waitMs"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--wait-ms".to_string());
                        argv.push(wait_ms.to_string());
                    }
                    if let Some(timeout_ms) = args
                        .get("timeout_ms")
                        .or_else(|| args.get("timeoutMs"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--timeout-ms".to_string());
                        argv.push(timeout_ms.to_string());
                    }
                }
                "write" => {
                    let task_id = args
                        .get("task_id")
                        .or_else(|| args.get("taskId"))
                        .or_else(|| args.get("target"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if task_id.is_empty() {
                        return tool_result("kite_bg_task action='write' requires non-empty 'task_id'.", true);
                    }
                    let input = args.get("input").and_then(Value::as_str).unwrap_or("");
                    if input.is_empty() {
                        return tool_result("kite_bg_task action='write' requires non-empty 'input'.", true);
                    }
                    argv.push("write".to_string());
                    argv.push("--task-id".to_string());
                    argv.push(task_id.to_string());
                    argv.push("--input".to_string());
                    argv.push(input.to_string());
                    if let Some(wait_for) = args
                        .get("wait_for")
                        .or_else(|| args.get("waitFor"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wait-for".to_string());
                        argv.push(wait_for.to_string());
                    }
                    if let Some(wait_ms) = args
                        .get("wait_ms")
                        .or_else(|| args.get("waitMs"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--wait-ms".to_string());
                        argv.push(wait_ms.to_string());
                    }
                    if let Some(timeout_ms) = args
                        .get("timeout_ms")
                        .or_else(|| args.get("timeoutMs"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--timeout-ms".to_string());
                        argv.push(timeout_ms.to_string());
                    }
                    if let Some(max_chars) = args
                        .get("max_chars")
                        .or_else(|| args.get("maxChars"))
                        .and_then(Value::as_u64)
                        .filter(|&n| n > 0)
                    {
                        argv.push("--max-chars".to_string());
                        argv.push(max_chars.to_string());
                    }
                }
                "stop" => {
                    let task_id = args
                        .get("task_id")
                        .or_else(|| args.get("taskId"))
                        .or_else(|| args.get("target"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if task_id.is_empty() {
                        return tool_result("kite_bg_task action='stop' requires non-empty 'task_id'.", true);
                    }
                    argv.push("stop".to_string());
                    argv.push("--task-id".to_string());
                    argv.push(task_id.to_string());
                    if args.get("force").and_then(Value::as_bool) == Some(true) {
                        argv.push("--force".to_string());
                    }
                }
                "watch" => {
                    let target = args
                        .get("target")
                        .or_else(|| args.get("task_id"))
                        .or_else(|| args.get("taskId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if target.is_empty() {
                        return tool_result("kite_bg_task action='watch' requires non-empty 'target'.", true);
                    }
                    argv.push("watch".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    if let Some(label) = args
                        .get("label")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--label".to_string());
                        argv.push(label.to_string());
                    }
                    if let Some(wake_policy) = args
                        .get("wake_policy")
                        .or_else(|| args.get("wakePolicy"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--wake-policy".to_string());
                        argv.push(wake_policy.to_string());
                    }
                    if let Some(batch_group) = args
                        .get("batch_group")
                        .or_else(|| args.get("batchGroup"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        argv.push("--batch-group".to_string());
                        argv.push(batch_group.to_string());
                    }
                }
                "unwatch" => {
                    let target = args
                        .get("target")
                        .or_else(|| args.get("task_id"))
                        .or_else(|| args.get("taskId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if target.is_empty() {
                        return tool_result("kite_bg_task action='unwatch' requires non-empty 'target'.", true);
                    }
                    argv.push("unwatch".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                }
                other => {
                    return tool_result(
                        format!("Unknown kite_bg_task action '{other}'. Expected: run, list, read, write, stop, watch, unwatch."),
                        true,
                    );
                }
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "kite_memory" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let target = args
                .get("target")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("agent");
            let agent_id = args
                .get("agent_id")
                .or_else(|| args.get("agentId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(perms.agent_id.as_deref());

            if readonly_role && !is_readonly_memory_allowed_action(action) {
                let reason = format!(
                    "Permission denied: read-only role cannot execute kite_memory action='{action}'."
                );
                if let Some(db_path) = audit_db_path {
                    record_mcp_policy_denial_with_thread_at(
                        db_path,
                        perms,
                        ctx.resolved_thread_id().as_deref(),
                        "kite_memory",
                        &reason,
                    );
                }
                return tool_result(reason, true);
            }

            let is_project_memory_op =
                is_project_memory_action(action) || target.eq_ignore_ascii_case("project");
            if is_project_memory_op {
                let is_mutating_project_op = is_mutating_project_memory_action(action, target);
                if is_mutating_project_op {
                    if perms.policy_for_tool("kite_memory").eq_ignore_ascii_case("ask") {
                        let err = "Policy denied: tool family 'memory' is set to 'ask', and no interactive approval is available for mutating project memory actions.".to_string();
                        if let Some(db_path) = audit_db_path {
                            record_mcp_policy_denial_with_thread_at(
                                db_path,
                                perms,
                                ctx.resolved_thread_id().as_deref(),
                                "kite_memory",
                                &err,
                            );
                        }
                        return tool_result(err, true);
                    }
                }
                let pk = match resolve_mcp_project_key_checked(args, perms, ctx) {
                    Ok(pk) => pk,
                    Err(reason) => {
                        if let Some(db_path) = audit_db_path {
                            record_mcp_policy_denial_with_thread_at(
                                db_path,
                                perms,
                                ctx.resolved_thread_id().as_deref(),
                                "kite_memory",
                                &reason,
                            );
                        }
                        return tool_result(reason, true);
                    }
                };
                let Some(engine) = open_mcp_ctx_engine() else {
                    return tool_result("Failed to open kite-ctx project memory store.", true);
                };
                let session_id = ctx.resolved_session_id();
                let effective_args = if matches!(
                    action,
                    "current_project" | "git_sync_export" | "git_sync_import"
                ) && args
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_none_or(str::is_empty)
                {
                    let fallback_cwd = perms
                        .authorized_roots
                        .first()
                        .map(|p| p.to_string_lossy().into_owned())
                        .or_else(|| {
                            ctx.workspace_path
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                                .map(str::to_string)
                        });
                    if let Some(cwd_val) = fallback_cwd {
                        let mut cloned = args.clone();
                        if let Some(obj) = cloned.as_object_mut() {
                            obj.insert("cwd".to_string(), Value::String(cwd_val));
                        }
                        std::borrow::Cow::Owned(cloned)
                    } else {
                        std::borrow::Cow::Borrowed(args)
                    }
                } else {
                    std::borrow::Cow::Borrowed(args)
                };
                return match execute_kite_memory_project_action_with_perms(
                    engine.project_memory(),
                    action,
                    effective_args.as_ref(),
                    &pk,
                    agent_id,
                    session_id.as_deref(),
                    perms,
                ) {
                    Ok(val) => {
                        if is_mutating_project_op {
                            crate::remote::schedule_context_mirror_sync_debounced();
                        }
                        tool_result(serde_json::to_string(&val).unwrap_or_default(), false)
                    }
                    Err(err) => tool_result(err, true),
                };
            }

            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "memory".to_string(),
            ];
            match action {
                "read" => {
                    argv.push("read".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "add" => {
                    let text = args.get("text").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if text.is_empty() {
                        return tool_result("kite_memory action='add' requires non-empty 'text'.", true);
                    }
                    argv.push("add".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    argv.push("--text".to_string());
                    argv.push(text.to_string());
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "search" => {
                    let query = args.get("query").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if query.is_empty() {
                        return tool_result("kite_memory action='search' requires non-empty 'query'.", true);
                    }
                    argv.push("search".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    argv.push("--query".to_string());
                    argv.push(query.to_string());
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                        argv.push("--limit".to_string());
                        argv.push(limit.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "forget_fact" => {
                    let Some(aid) = agent_id else {
                        return tool_result("kite_memory action='forget_fact' requires agent_id.", true);
                    };
                    let query = args
                        .get("fact_query")
                        .or_else(|| args.get("factQuery"))
                        .or_else(|| args.get("query"))
                        .or_else(|| args.get("text"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    match crate::agent_mind::home::forget_memory_fact_at(
                        &crate::agent_mind::agents_root(),
                        aid,
                        query,
                    ) {
                        Ok(res) => tool_result(serde_json::to_string(&res).unwrap_or_default(), false),
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "write_topic" => {
                    let Some(aid) = agent_id else {
                        return tool_result("kite_memory action='write_topic' requires agent_id.", true);
                    };
                    let slug = args
                        .get("slug")
                        .or_else(|| args.get("topic"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let content = args
                        .get("content")
                        .or_else(|| args.get("text"))
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    match crate::agent_mind::home::write_agent_memory_topic_from_agent_at(
                        &crate::agent_mind::agents_root(),
                        aid,
                        slug,
                        content,
                    ) {
                        Ok(crate::agent_mind::home::AgentTopicWriteOutcome::Committed(doc)) => {
                            tool_result(serde_json::to_string(&doc).unwrap_or_default(), false)
                        }
                        Ok(crate::agent_mind::home::AgentTopicWriteOutcome::Staged(pending)) => {
                            tool_result(
                                json!({
                                    "staged": true,
                                    "pendingWriteId": pending.id,
                                    "summary": pending.summary,
                                })
                                .to_string(),
                                false,
                            )
                        }
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "list_topics" => {
                    let Some(aid) = agent_id else {
                        return tool_result("kite_memory action='list_topics' requires agent_id.", true);
                    };
                    match crate::agent_mind::home::list_agent_memory_topics_at(
                        &crate::agent_mind::agents_root(),
                        aid,
                    ) {
                        Ok(topics) => tool_result(
                            json!({ "agentId": aid, "topics": topics }).to_string(),
                            false,
                        ),
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "list_learned" => {
                    let Some(aid) = agent_id else {
                        return tool_result("kite_memory action='list_learned' requires agent_id.", true);
                    };
                    let clean_aid = aid.trim();
                    if clean_aid.is_empty()
                        || clean_aid.len() > 128
                        || clean_aid == "."
                        || clean_aid == ".."
                        || clean_aid.contains("..")
                        || clean_aid.contains('/')
                        || clean_aid.contains('\\')
                        || clean_aid.contains(':')
                    {
                        return tool_result("agent_data_unsafe: Invalid agent_id for list_learned.", true);
                    }
                    let limit = args
                        .get("limit")
                        .and_then(Value::as_u64)
                        .map(|n| n.clamp(1, 200) as usize);
                    let path = crate::agent_mind::agents_root()
                        .join(clean_aid)
                        .join("learned.json");
                    let store_val: Value = match std::fs::symlink_metadata(&path) {
                        Err(err) if err.kind() == std::io::ErrorKind::NotFound => json!({}),
                        Err(err) => {
                            return tool_result(format!("agent_data_unreadable: {err}"), true);
                        }
                        Ok(meta) if !meta.file_type().is_file() => {
                            return tool_result("agent_data_unsafe: learned.json is not a regular file.", true);
                        }
                        Ok(_) => match std::fs::read_to_string(&path) {
                            Ok(raw) => serde_json::from_str(&raw).unwrap_or_else(|_| json!({})),
                            Err(err) => {
                                return tool_result(format!("agent_data_unreadable: {err}"), true);
                            }
                        },
                    };
                    let mut entries = store_val
                        .get("entries")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    entries.sort_by(|a, b| {
                        let ap = a.get("pinned").and_then(Value::as_bool).unwrap_or(false);
                        let bp = b.get("pinned").and_then(Value::as_bool).unwrap_or(false);
                        let al = a.get("lastSeenAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
                        let bl = b.get("lastSeenAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
                        bp.cmp(&ap).then_with(|| bl.cmp(&al))
                    });
                    let mut active_count = 0usize;
                    let mut pending_review_count = 0usize;
                    let mut dismissed_count = 0usize;
                    let mut from_odd_count = 0usize;
                    let mut from_prompt_count = 0usize;
                    let mut from_manual_count = 0usize;
                    let mut pinned_count = 0usize;
                    let mut recent_entries: Vec<Value> = Vec::new();
                    for entry in &entries {
                        let status = entry.get("status").and_then(Value::as_str).unwrap_or("");
                        match status {
                            "active" => {
                                active_count += 1;
                                if recent_entries.len() < 3 {
                                    recent_entries.push(entry.clone());
                                }
                            }
                            "pending_review" => pending_review_count += 1,
                            "dismissed" => dismissed_count += 1,
                            _ => {}
                        }
                        if status != "dismissed" {
                            match entry.get("sourceKind").and_then(Value::as_str).unwrap_or("") {
                                "odd" => from_odd_count += 1,
                                "prompt" => from_prompt_count += 1,
                                "manual" => from_manual_count += 1,
                                _ => {}
                            }
                            if entry.get("pinned").and_then(Value::as_bool).unwrap_or(false) {
                                pinned_count += 1;
                            }
                        }
                    }
                    let summary = json!({
                        "agentId": clean_aid,
                        "activeCount": active_count,
                        "pendingReviewCount": pending_review_count,
                        "dismissedCount": dismissed_count,
                        "fromOddCount": from_odd_count,
                        "fromPromptCount": from_prompt_count,
                        "fromManualCount": from_manual_count,
                        "pinnedCount": pinned_count,
                        "lastOddSyncUnixMs": store_val.get("lastOddSyncUnixMs").cloned().unwrap_or(Value::Null),
                        "recentEntries": recent_entries,
                    });
                    if let Some(max) = limit {
                        entries.truncate(max);
                    }
                    tool_result(
                        json!({ "agentId": clean_aid, "entries": entries, "summary": summary }).to_string(),
                        false,
                    )
                }
                other => tool_result(
                    format!("Unknown kite_memory action '{other}'. Expected: read, add, search, forget_fact, write_topic, list_topics, list_learned, save_observation, search_project, get_observation, project_context, relate, pin, review_queue, mark_reviewed, session_summary."),
                    true,
                ),
            }
        }
        "kite_skill" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if readonly_role && !is_readonly_skill_allowed_action(action) {
                let reason = format!(
                    "Permission denied: read-only role cannot execute kite_skill action='{action}'."
                );
                if let Some(db_path) = audit_db_path {
                    record_mcp_policy_denial_with_thread_at(
                        db_path,
                        perms,
                        ctx.resolved_thread_id().as_deref(),
                        "kite_skill",
                        &reason,
                    );
                }
                return tool_result(reason, true);
            }
            let Some(aid) = args
                .get("agent_id")
                .or_else(|| args.get("agentId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(perms.agent_id.as_deref())
            else {
                return tool_result("kite_skill requires agent_id.", true);
            };
            let root = crate::agent_mind::agents_root();
            let actor = match args
                .get("actor")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("agent")
            {
                "review" => "review",
                _ => "agent",
            };
            let reason = args
                .get("reason")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            match action {
                "list" => match crate::agent_mind::skills::list_agent_skills_at(&root, aid) {
                    Ok(res) => tool_result(res.to_string(), false),
                    Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                },
                "view" => {
                    let skill_id = args
                        .get("id")
                        .or_else(|| args.get("skill_id"))
                        .or_else(|| args.get("skillId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if skill_id.is_empty() {
                        return tool_result("kite_skill action='view' requires 'id'.", true);
                    }
                    let home = kite_ctx::resolve_home_dir();
                    match crate::agent_mind::skills::view_skill_at(
                        &root,
                        aid,
                        skill_id,
                        &perms.authorized_roots,
                        &home,
                    ) {
                        Ok(res) => {
                            if let Some(tid) = ctx.resolved_thread_id() {
                                crate::agent_mind::skills::record_thread_skill_viewed(&tid, skill_id);
                            }
                            tool_result(res.to_string(), false)
                        }
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "create" => {
                    let skill_id = args
                        .get("id")
                        .or_else(|| args.get("skill_id"))
                        .or_else(|| args.get("skillId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let content = args.get("content").and_then(Value::as_str).unwrap_or("");
                    match crate::agent_mind::skills::create_skill_package_at(
                        &root, aid, skill_id, content, actor, reason,
                    ) {
                        Ok(outcome) => tool_result(
                            serde_json::to_string(&outcome).unwrap_or_default(),
                            false,
                        ),
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "patch" => {
                    let skill_id = args
                        .get("id")
                        .or_else(|| args.get("skill_id"))
                        .or_else(|| args.get("skillId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let content = args.get("content").and_then(Value::as_str).unwrap_or("");
                    match crate::agent_mind::skills::patch_skill_package_at(
                        &root, aid, skill_id, content, actor, reason,
                    ) {
                        Ok(outcome) => tool_result(
                            serde_json::to_string(&outcome).unwrap_or_default(),
                            false,
                        ),
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "archive" => {
                    let skill_id = args
                        .get("id")
                        .or_else(|| args.get("skill_id"))
                        .or_else(|| args.get("skillId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    match crate::agent_mind::skills::archive_skill_at(
                        &root, aid, skill_id, actor, reason,
                    ) {
                        Ok(res) => tool_result(res.to_string(), false),
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                "history" => {
                    let skill_id = args
                        .get("id")
                        .or_else(|| args.get("skill_id"))
                        .or_else(|| args.get("skillId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    let limit = args
                        .get("limit")
                        .and_then(Value::as_u64)
                        .map(|n| n.clamp(1, 200) as usize)
                        .unwrap_or(50);
                    let dir = crate::agent_mind::skills::agent_skills_dir(&root, aid);
                    match kite_ctx::list_skill_ledger(&dir, skill_id, limit) {
                        Ok(entries) => tool_result(
                            json!({ "agentId": aid, "skillId": skill_id, "entries": entries })
                                .to_string(),
                            false,
                        ),
                        Err(err) => tool_result(err.to_string(), true),
                    }
                }
                "rollback" => {
                    let entry_id = args
                        .get("entry_id")
                        .or_else(|| args.get("entryId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    let mode = match args
                        .get("mode")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("revert_entry_change")
                    {
                        "restore_entry_snapshot" | "snapshot" => {
                            kite_ctx::RollbackMode::RestoreEntrySnapshot
                        }
                        _ => kite_ctx::RollbackMode::RevertEntryChange,
                    };
                    match crate::agent_mind::skills::rollback_skill_ledger_entry_at(
                        &root, aid, entry_id, mode, actor,
                    ) {
                        Ok(res) => tool_result(res.to_string(), false),
                        Err(err) => tool_result(format!("{}: {}", err.code, err.message), true),
                    }
                }
                other => tool_result(
                    format!("Unknown kite_skill action '{other}'. Expected: list, view, create, patch, archive, history, rollback."),
                    true,
                ),
            }
        }
        "kite_routine" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let agent_id = args
                .get("agent_id")
                .or_else(|| args.get("agentId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(perms.agent_id.as_deref());
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "routine".to_string(),
            ];
            match action {
                "list" => {
                    argv.push("list".to_string());
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "create" => {
                    let name = args.get("name").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    let prompt = args.get("prompt").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if name.is_empty() || prompt.is_empty() {
                        return tool_result("kite_routine action='create' requires non-empty 'name' and 'prompt'.", true);
                    }
                    argv.push("create".to_string());
                    argv.push("--name".to_string());
                    argv.push(name.to_string());
                    argv.push("--prompt".to_string());
                    argv.push(prompt.to_string());
                    if let Some(secs) = args.get("cadence_seconds").or_else(|| args.get("cadenceSeconds")).and_then(Value::as_u64) {
                        argv.push("--every".to_string());
                        argv.push(secs.to_string());
                    }
                    if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                    if let Some(nid) = args.get("node_id").or_else(|| args.get("nodeId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--node-id".to_string());
                        argv.push(nid.to_string());
                    }
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "toggle" => {
                    let routine_id = args.get("routine_id").or_else(|| args.get("routineId")).and_then(Value::as_str).map(str::trim).unwrap_or("");
                    let enabled = args.get("enabled").and_then(Value::as_bool);
                    if routine_id.is_empty() || enabled.is_none() {
                        return tool_result("kite_routine action='toggle' requires 'routine_id' and boolean 'enabled'.", true);
                    }
                    argv.push("toggle".to_string());
                    argv.push("--routine-id".to_string());
                    argv.push(routine_id.to_string());
                    argv.push("--enabled".to_string());
                    argv.push(if enabled.unwrap_or(false) { "true" } else { "false" }.to_string());
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "run" => {
                    let routine_id = args.get("routine_id").or_else(|| args.get("routineId")).and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if routine_id.is_empty() {
                        return tool_result("kite_routine action='run' requires 'routine_id'.", true);
                    }
                    argv.push("run".to_string());
                    argv.push("--routine-id".to_string());
                    argv.push(routine_id.to_string());
                    if let Some(aid) = agent_id {
                        argv.push("--agent-id".to_string());
                        argv.push(aid.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "notepad_get" | "notepad_set" | "notepad_delete" | "notepad_list" => {
                    let Some(aid) = agent_id else {
                        return tool_result(
                            format!("kite_routine action='{action}' requires agent_id."),
                            true,
                        );
                    };
                    let routine_id = args
                        .get("routine_id")
                        .or_else(|| args.get("routineId"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if routine_id.is_empty() {
                        return tool_result(
                            format!("kite_routine action='{action}' requires 'routine_id'."),
                            true,
                        );
                    }
                    let root = crate::agent_mind::agents_root();
                    let res = match action {
                        "notepad_list" => {
                            crate::routines::routine_notepad_list_at(&root, aid, routine_id)
                        }
                        "notepad_get" => {
                            let key = args.get("key").and_then(Value::as_str).unwrap_or("");
                            crate::routines::routine_notepad_get_at(&root, aid, routine_id, key)
                        }
                        "notepad_set" => {
                            let key = args.get("key").and_then(Value::as_str).unwrap_or("");
                            let value = args.get("value").and_then(Value::as_str).unwrap_or("");
                            crate::routines::routine_notepad_set_at(
                                &root, aid, routine_id, key, value,
                            )
                        }
                        "notepad_delete" => {
                            let key = args.get("key").and_then(Value::as_str).unwrap_or("");
                            crate::routines::routine_notepad_delete_at(&root, aid, routine_id, key)
                        }
                        _ => unreachable!(),
                    };
                    match res {
                        Ok(val) => tool_result(val.to_string(), false),
                        Err(err) => tool_result(err, true),
                    }
                }
                other => tool_result(
                    format!("Unknown kite_routine action '{other}'. Expected: list, create, toggle, run, notepad_get, notepad_set, notepad_delete, notepad_list."),
                    true,
                ),
            }
        }
        "kite_teammate" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "teammate".to_string(),
            ];
            match action {
                "list" => {
                    argv.push("list".to_string());
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "send" => {
                    let target = args.get("target").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    let message = args.get("message").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if target.is_empty() || message.is_empty() {
                        return tool_result("kite_teammate action='send' requires non-empty 'target' and 'message'.", true);
                    }
                    argv.push("send".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    argv.push("--message".to_string());
                    argv.push(message.to_string());
                    if let Some(watch) = args.get("watch").and_then(Value::as_bool) {
                        argv.push(if watch { "--watch" } else { "--no-watch" }.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                "delegate" => {
                    let target = args.get("target").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    let task = args.get("task").and_then(Value::as_str).map(str::trim).unwrap_or("");
                    if target.is_empty() || task.is_empty() {
                        return tool_result("kite_teammate action='delegate' requires non-empty 'target' and 'task'.", true);
                    }
                    argv.push("delegate".to_string());
                    argv.push("--target".to_string());
                    argv.push(target.to_string());
                    argv.push("--task".to_string());
                    argv.push(task.to_string());
                    if args.get("wait").and_then(Value::as_bool).unwrap_or(false) {
                        argv.push("--wait".to_string());
                        let timeout_ms = bounded_mcp_timeout_ms(args);
                        argv.push("--timeout-ms".to_string());
                        argv.push(timeout_ms.to_string());
                    }
                    let (code, out) = runner(&argv);
                    tool_result(extract_text_from_cli_output(&out), code != 0)
                }
                other => tool_result(
                    format!("Unknown kite_teammate action '{other}'. Expected: list, send, delegate."),
                    true,
                ),
            }
        }
        "kite_tasks" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "tasks".to_string(),
            ];
            match action {
                "list" => {
                    argv.push("list".to_string());
                    if let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--state".to_string());
                        argv.push(state.to_string());
                    }
                    if let Some(label) = args.get("label").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--label".to_string());
                        argv.push(label.to_string());
                    }
                    if let Some(project) = args.get("project").or_else(|| args.get("projectId")).or_else(|| args.get("project_id")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--project".to_string());
                        argv.push(project.to_string());
                    }
                    if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--odd-path".to_string());
                        argv.push(odd_path.to_string());
                    }
                    if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                        argv.push("--limit".to_string());
                        argv.push(limit.to_string());
                    }
                }
                "get" => {
                    let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_tasks get requires non-empty 'id'.", true);
                    };
                    argv.push("get".to_string());
                    argv.push("--id".to_string());
                    argv.push(id.to_string());
                }
                "create" => {
                    let Some(title) = args.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_tasks create requires non-empty 'title'.", true);
                    };
                    argv.push("create".to_string());
                    argv.push("--title".to_string());
                    argv.push(title.to_string());
                    if let Some(desc) = args.get("description").and_then(Value::as_str) {
                        argv.push("--description".to_string());
                        argv.push(desc.to_string());
                    }
                    if let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--state".to_string());
                        argv.push(state.to_string());
                    }
                    if let Some(priority) = args.get("priority").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--priority".to_string());
                        argv.push(priority.to_string());
                    }
                    if let Some(labels) = args.get("labels").and_then(Value::as_array) {
                        let csv: Vec<&str> = labels.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).collect();
                        if !csv.is_empty() {
                            argv.push("--labels".to_string());
                            argv.push(csv.join(","));
                        }
                    }
                    if let Some(project) = args.get("project").or_else(|| args.get("projectId")).or_else(|| args.get("project_id")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--project".to_string());
                        argv.push(project.to_string());
                    }
                    if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--odd-path".to_string());
                        argv.push(odd_path.to_string());
                    }
                    if let Some(source_agent) = args.get("source_agent").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--source-agent".to_string());
                        argv.push(source_agent.to_string());
                    }
                    if let Some(source_thread_id) = args.get("source_thread_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--source-thread-id".to_string());
                        argv.push(source_thread_id.to_string());
                    }
                }
                "update" => {
                    let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_tasks update requires non-empty 'id'.", true);
                    };
                    argv.push("update".to_string());
                    argv.push("--id".to_string());
                    argv.push(id.to_string());
                    if let Some(title) = args.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--title".to_string());
                        argv.push(title.to_string());
                    }
                    if let Some(desc) = args.get("description").and_then(Value::as_str) {
                        argv.push("--description".to_string());
                        argv.push(desc.to_string());
                    }
                    if let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--state".to_string());
                        argv.push(state.to_string());
                    }
                    if let Some(priority) = args.get("priority").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--priority".to_string());
                        argv.push(priority.to_string());
                    }
                    if let Some(labels) = args.get("labels").and_then(Value::as_array) {
                        let csv: Vec<&str> = labels.iter().filter_map(Value::as_str).map(str::trim).filter(|s| !s.is_empty()).collect();
                        argv.push("--labels".to_string());
                        argv.push(csv.join(","));
                    }
                    if let Some(project) = args.get("project").or_else(|| args.get("projectId")).or_else(|| args.get("project_id")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--project".to_string());
                        argv.push(project.to_string());
                    }
                    if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--odd-path".to_string());
                        argv.push(odd_path.to_string());
                    }
                }
                "move_state" => {
                    let Some(id) = args.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_tasks move_state requires non-empty 'id'.", true);
                    };
                    let Some(state) = args.get("state").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_tasks move_state requires non-empty 'state'.", true);
                    };
                    argv.push("move_state".to_string());
                    argv.push("--id".to_string());
                    argv.push(id.to_string());
                    argv.push("--state".to_string());
                    argv.push(state.to_string());
                }
                other => {
                    return tool_result(
                        format!("Unknown kite_tasks action '{other}'. Expected: list, get, create, update, move_state."),
                        true,
                    );
                }
            }
            let (code, output) = runner(&argv);
            tool_result(extract_text_from_cli_output(&output), code != 0)
        }
        "kite_ctx" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let resolved_session_id = ctx.resolved_session_id();
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "ctx".to_string(),
            ];
            match action {
                "read_compact" => {
                    let Some(path) = args.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_ctx read_compact requires non-empty 'path'.", true);
                    };
                    argv.push("read_compact".to_string());
                    argv.push("--path".to_string());
                    argv.push(path.to_string());
                    if let Some(mode) = args.get("mode").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--mode".to_string());
                        argv.push(mode.to_string());
                    }
                }
                "search" => {
                    let Some(query) = args.get("query").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_ctx search requires non-empty 'query'.", true);
                    };
                    argv.push("search".to_string());
                    argv.push("--query".to_string());
                    argv.push(query.to_string());
                    if let Some(path) = args.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--path".to_string());
                        argv.push(path.to_string());
                    }
                    if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                        argv.push("--limit".to_string());
                        argv.push(limit.to_string());
                    }
                }
                "share_put" => {
                    let Some(key) = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_ctx share_put requires non-empty 'key'.", true);
                    };
                    let Some(content) = args.get("content").and_then(Value::as_str) else {
                        return tool_result("kite_ctx share_put requires 'content'.", true);
                    };
                    argv.push("share_put".to_string());
                    argv.push("--key".to_string());
                    argv.push(key.to_string());
                    argv.push("--content".to_string());
                    argv.push(content.to_string());
                    let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                    if let Some(scope) = scope_arg {
                        argv.push("--scope".to_string());
                        argv.push(scope.to_string());
                    }
                    if let Some(scope_id) = args.get("scope_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--scope-id".to_string());
                        argv.push(scope_id.to_string());
                    } else if scope_arg == Some("session") {
                        if let Some(sid) = resolved_session_id.as_deref() {
                            argv.push("--scope-id".to_string());
                            argv.push(sid.to_string());
                        }
                    }
                }
                "share_get" => {
                    let Some(key) = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_ctx share_get requires non-empty 'key'.", true);
                    };
                    argv.push("share_get".to_string());
                    argv.push("--key".to_string());
                    argv.push(key.to_string());
                    let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
                    if let Some(scope) = scope_arg {
                        argv.push("--scope".to_string());
                        argv.push(scope.to_string());
                    }
                    if let Some(scope_id) = args.get("scope_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--scope-id".to_string());
                        argv.push(scope_id.to_string());
                    } else if scope_arg == Some("session") {
                        if let Some(sid) = resolved_session_id.as_deref() {
                            argv.push("--scope-id".to_string());
                            argv.push(sid.to_string());
                        }
                    }
                    if args.get("full").and_then(Value::as_bool) == Some(true) {
                        argv.push("--full".to_string());
                    }
                }
                "ccr_retrieve" => {
                    let Some(hash) = args.get("hash").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_ctx ccr_retrieve requires non-empty 'hash'.", true);
                    };
                    argv.push("ccr_retrieve".to_string());
                    argv.push("--hash".to_string());
                    argv.push(hash.to_string());
                    if let Some(lines) = args.get("lines").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--lines".to_string());
                        argv.push(lines.to_string());
                    }
                    if let Some(search) = args.get("search").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--search".to_string());
                        argv.push(search.to_string());
                    }
                }
                "fold_status" | "fold_restore" | "cache_report" | "read_original_image" => {
                    return call_kite_ctx_v5_action(action, args, perms, ctx, kite_db_path);
                }
                other => {
                    return tool_result(
                        format!("Unknown kite_ctx action '{other}'. Expected: read_compact, search, share_put, share_get, ccr_retrieve, fold_status, fold_restore, cache_report, read_original_image."),
                        true,
                    );
                }
            }
            let (code, output) = runner(&argv);
            let extracted = extract_text_from_cli_output(&output);
            if code != 0 && (extracted.contains("runtime_offline") || extracted.trim().is_empty()) {
                if let Some(fallback_res) =
                    call_kite_ctx_offline_fallback(action, args, perms, ctx, kite_db_path)
                {
                    return fallback_res;
                }
            }
            tool_result(extracted, code != 0)
        }
        "kite_diff" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let mut argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "diff".to_string(),
            ];
            match action {
                "status" => {
                    argv.push("status".to_string());
                    if let Some(ws) = args.get("workspace_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                }
                "file_diff" => {
                    let Some(path) = args.get("path").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                        return tool_result("kite_diff file_diff requires non-empty 'path'.", true);
                    };
                    argv.push("file_diff".to_string());
                    argv.push("--path".to_string());
                    argv.push(path.to_string());
                    if let Some(ws) = args.get("workspace_id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                        argv.push("--workspace-id".to_string());
                        argv.push(ws.to_string());
                    }
                    if args.get("staged").and_then(Value::as_bool) == Some(true) {
                        argv.push("--staged".to_string());
                    }
                }
                other => {
                    return tool_result(
                        format!("Unknown kite_diff action '{other}'. Expected: status, file_diff."),
                        true,
                    );
                }
            }
            let (code, output) = runner(&argv);
            tool_result(extract_text_from_cli_output(&output), code != 0)
        }
        "kite_browser" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_ascii_lowercase();
            const VALID_ACTIONS: &[&str] = &[
                "discover",
                "tabs",
                "open",
                "close",
                "snapshot",
                "act",
                "batch",
                "replay",
                "save_recipe",
                "console",
                "network",
                "errors",
                "screenshot",
                "eval",
                "emulate",
                "storage",
                "metrics",
                "takeover",
                "resume",
                "receipt",
            ];
            if !VALID_ACTIONS.contains(&action.as_str()) {
                return tool_result(
                    format!(
                        "Unknown kite_browser action '{action}'. Expected one of: {}.",
                        VALID_ACTIONS.join(", ")
                    ),
                    true,
                );
            }
            let payload_str = serde_json::to_string(args).unwrap_or_else(|_| "{}".to_string());
            let argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "browser".to_string(),
                action.clone(),
                "--payload".to_string(),
                payload_str,
            ];
            let (code, output) = runner(&argv);
            let extracted = extract_text_from_cli_output(&output);
            let raw_json = args
                .get("raw_json")
                .or_else(|| args.get("rawJson"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if code == 0 {
                if let Ok(mut parsed) = serde_json::from_str::<Value>(&extracted) {
                    if action == "screenshot" {
                        let dedup = parsed
                            .get("deduplicated")
                            .or_else(|| parsed.get("unchanged"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let b64 = parsed
                            .get("dataBase64")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let mime = parsed
                            .get("mimeType")
                            .and_then(Value::as_str)
                            .unwrap_or("image/jpeg")
                            .to_string();
                        if let Some(obj) = parsed.as_object_mut() {
                            obj.remove("dataBase64");
                        }
                        let meta_text = if !raw_json {
                            format_compact_browser_mcp_output("screenshot", &parsed)
                                .unwrap_or_else(|| parsed.to_string())
                        } else {
                            parsed.to_string()
                        };
                        if !dedup {
                            if let Some(data) = b64.filter(|s| !s.is_empty()) {
                                return json!({
                                    "content": [
                                        { "type": "text", "text": meta_text },
                                        { "type": "image", "data": data, "mimeType": mime }
                                    ],
                                    "isError": false
                                });
                            }
                        }
                        return tool_result(meta_text, false);
                    }
                    if !raw_json {
                        if let Some(compact) = format_compact_browser_mcp_output(&action, &parsed) {
                            return tool_result(compact, false);
                        }
                    }
                }
            }
            tool_result(extracted, code != 0)
        }
        "kite_android" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_ascii_lowercase();
            const VALID_ACTIONS: &[&str] = &[
                "discover",
                "emulator",
                "open",
                "launch",
                "snapshot",
                "act",
                "batch",
                "save_recipe",
                "replay",
                "screenshot",
                "logs",
                "errors",
                "preview",
                "takeover",
                "resume",
                "receipt",
            ];
            if !VALID_ACTIONS.contains(&action.as_str()) {
                return tool_result(
                    format!(
                        "Unknown kite_android action '{action}'. Expected one of: {}.",
                        VALID_ACTIONS.join(", ")
                    ),
                    true,
                );
            }
            let payload_str = serde_json::to_string(args).unwrap_or_else(|_| "{}".to_string());
            let argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "android".to_string(),
                action.clone(),
                "--payload".to_string(),
                payload_str,
            ];
            let (code, output) = runner(&argv);
            let extracted = extract_text_from_cli_output(&output);
            let raw_json = args
                .get("raw_json")
                .or_else(|| args.get("rawJson"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if code == 0 {
                if let Ok(mut parsed) = serde_json::from_str::<Value>(&extracted) {
                    if action == "screenshot" {
                        let dedup = parsed
                            .get("deduplicated")
                            .or_else(|| parsed.get("unchanged"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let b64 = parsed
                            .get("dataBase64")
                            .and_then(Value::as_str)
                            .map(str::to_string);
                        let mime = parsed
                            .get("mimeType")
                            .and_then(Value::as_str)
                            .unwrap_or("image/png")
                            .to_string();
                        if let Some(obj) = parsed.as_object_mut() {
                            obj.remove("dataBase64");
                        }
                        let meta_text = if !raw_json {
                            format_compact_android_mcp_output("screenshot", &parsed)
                                .unwrap_or_else(|| parsed.to_string())
                        } else {
                            parsed.to_string()
                        };
                        if !dedup {
                            if let Some(data) = b64.filter(|s| !s.is_empty()) {
                                return json!({
                                    "content": [
                                        { "type": "text", "text": meta_text },
                                        { "type": "image", "data": data, "mimeType": mime }
                                    ],
                                    "isError": false
                                });
                            }
                        }
                        return tool_result(meta_text, false);
                    }
                    if !raw_json {
                        if let Some(compact) = format_compact_android_mcp_output(&action, &parsed) {
                            return tool_result(compact, false);
                        }
                    }
                }
            }
            tool_result(extracted, code != 0)
        }
        "kite_show" => {
            let mut payload = match args.as_object() {
                Some(obj) => obj.clone(),
                None => {
                    return tool_result("at /: kite_show arguments must be a JSON object", true);
                }
            };
            let explicit_tid = payload
                .get("thread_id")
                .or_else(|| payload.get("threadId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("default"))
                .map(str::to_string);
            let resolved_tid = explicit_tid.or_else(|| {
                ctx.resolved_thread_id()
                    .filter(|s| !s.eq_ignore_ascii_case("default"))
            });
            if let Some(tid) = resolved_tid.as_deref() {
                payload.insert("threadId".to_string(), Value::String(tid.to_string()));
            } else {
                payload.remove("threadId");
                payload.remove("thread_id");
            }
            let payload_val = Value::Object(payload.clone());
            if let Err(err) = crate::show_canvas::validation::validate_view_input(&payload_val) {
                return tool_result(err, true);
            }
            let payload_str =
                serde_json::to_string(&payload_val).unwrap_or_else(|_| "{}".to_string());
            let argv = vec![
                "kite".to_string(),
                "dispatch".to_string(),
                "agent".to_string(),
                "show".to_string(),
                "upsert".to_string(),
                "--payload".to_string(),
                payload_str,
            ];
            let (code, output) = runner(&argv);
            let extracted = extract_text_from_cli_output(&output);
            if code == 0 {
                return tool_result(extracted, false);
            }
            let is_offline = extracted.contains("runtime_offline") || extracted.trim().is_empty();
            if is_offline {
                let mut offline_payload = payload;
                offline_payload.insert(
                    "threadId".to_string(),
                    Value::String(resolved_tid.unwrap_or_else(|| "default".to_string())),
                );
                let offline_val = Value::Object(offline_payload);
                return match crate::show_canvas::store::upsert_view(&offline_val) {
                    Ok(res) => {
                        let mut val = serde_json::to_value(&res).unwrap_or_else(|_| json!({}));
                        if let Some(obj) = val.as_object_mut() {
                            obj.insert("liveSync".to_string(), Value::Bool(false));
                            obj.insert(
                                "notice".to_string(),
                                Value::String(
                                    "Saved offline to Show store; live RightDock UI was not notified because the Kite desktop runtime is offline.".to_string(),
                                ),
                            );
                        }
                        let text = serde_json::to_string_pretty(&val)
                            .unwrap_or_else(|_| res.message.clone());
                        tool_result(text, false)
                    }
                    Err(err) => tool_result(err, true),
                };
            }
            tool_result(extracted, true)
        }
        "kite_agent_items" => call_kite_agent_items_with_context_at(
            &crate::agent_mind::agents_root(),
            args,
            perms,
            ctx,
        ),
        "kite_agent_suggest" => {
            call_kite_agent_suggest_at(&crate::agent_mind::agents_root(), args, perms)
        }
        "kite_campaign" => call_kite_campaign(args, perms),
        "kite_batch_search" => {
            call_kite_batch_search_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_outline" => call_kite_outline_in_process(args, perms, ctx, kite_db_path),
        "kite_read_slices" => {
            call_kite_read_slices_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_run_checks" => {
            call_kite_run_checks_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_web_fetch" => call_kite_web_fetch_in_process(args, ctx),
        other => tool_result(format!("Unknown tool '{other}'."), true),
    }
}

fn is_workspace_authorized_for_agent(caller: &str, workspace_id: Option<&str>) -> bool {
    let Some(ws_id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let Some(ws_dir) = crate::agent_playbooks::resolve_workspace_dir(Some(ws_id)) else {
        return false;
    };
    let canon_ws = std::fs::canonicalize(&ws_dir).unwrap_or(ws_dir);
    let roots = crate::agents::resolve_agent_authorized_roots(Some(caller), None);
    roots.into_iter().any(|r| {
        let canon_r = std::fs::canonicalize(&r).unwrap_or(r);
        canon_ws == canon_r || canon_ws.starts_with(&canon_r)
    })
}

fn verify_campaign_owner(campaign_id: &str, caller_agent_id: Option<&str>) -> Result<(), String> {
    let Some(caller) = caller_agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let listed = crate::agent_campaigns::list_agent_campaigns(None)?;
    let campaigns = listed
        .get("campaigns")
        .and_then(Value::as_array)
        .ok_or_else(|| "Failed to list campaigns for authorization.".to_string())?;
    let Some(campaign) = campaigns
        .iter()
        .find(|c| c.get("id").and_then(Value::as_str) == Some(campaign_id))
    else {
        return Err(format!("Campaign '{campaign_id}' not found."));
    };
    let owner = campaign
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if !owner.is_empty() && owner == caller {
        return Ok(());
    }
    let ws_id = campaign.get("workspaceId").and_then(Value::as_str);
    if is_workspace_authorized_for_agent(caller, ws_id) {
        return Ok(());
    }
    Err(format!(
        "Permission denied: campaign '{campaign_id}' belongs to agent '{owner}' outside workspaces authorized for '{caller}'."
    ))
}

fn verify_slice_owner(slice_id: &str, caller_agent_id: Option<&str>) -> Result<(), String> {
    let Some(caller) = caller_agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(());
    };
    let listed = crate::agent_campaigns::list_campaign_slices(None)?;
    let slices = listed
        .get("slices")
        .and_then(Value::as_array)
        .ok_or_else(|| "Failed to list campaign slices for authorization.".to_string())?;
    let Some(slice) = slices
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(slice_id))
    else {
        return Err(format!("Campaign slice '{slice_id}' not found."));
    };
    let campaign_id = slice
        .get("campaignId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Campaign slice '{slice_id}' is missing campaignId."))?;
    verify_campaign_owner(campaign_id, Some(caller))
}

fn call_kite_campaign(args: &Value, perms: &ToolPermissions) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let cid = args
        .get("campaign_id")
        .or_else(|| args.get("campaignId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let caller_agent_id = perms
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let requested_aid = args
        .get("agent_id")
        .or_else(|| args.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let (Some(caller), Some(req_aid)) = (caller_agent_id, requested_aid) {
        if req_aid != caller {
            return tool_result(
                format!("Permission denied: caller agent '{caller}' cannot access campaigns for '{req_aid}'."),
                true,
            );
        }
    }

    let is_mutating = matches!(
        action,
        "create"
            | "update"
            | "upsert_focus"
            | "remove_focus"
            | "draft_from_roadmap"
            | "request_launch"
            | "start"
            | "pause"
            | "resume"
            | "approve_proposal"
            | "accept_slice"
            | "accept_all_ready"
            | "reject_slice"
    );
    if is_mutating {
        let campaign_policy = perms
            .tool_policies
            .get("campaign")
            .map(|s| s.trim().to_ascii_lowercase());
        if campaign_policy.as_deref() == Some("deny") {
            return tool_result(
                "Permission denied: 'campaign' tool policy is set to deny.",
                true,
            );
        }
        if caller_agent_id.is_some()
            && !perms.allow_scheduling
            && campaign_policy.as_deref() != Some("allow")
        {
            return tool_result(
                "Permission denied: mutating campaigns requires allow_agent_scheduling or 'campaign' allow policy.",
                true,
            );
        }
    }

    let aid = caller_agent_id.or(requested_aid);

    let res = match action {
        "list" => {
            if let Some(caller) = caller_agent_id {
                crate::agent_campaigns::list_agent_campaigns(None).map(|v| {
                    let filtered: Vec<Value> = v
                        .get("campaigns")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter(|c| {
                                    let owner = c.get("agentId").and_then(Value::as_str).unwrap_or("");
                                    let ws_id = c.get("workspaceId").and_then(Value::as_str);
                                    owner == caller || is_workspace_authorized_for_agent(caller, ws_id)
                                })
                                .cloned()
                                .collect()
                        })
                        .unwrap_or_default();
                    json!({ "campaigns": filtered })
                })
            } else {
                crate::agent_campaigns::list_agent_campaigns(Some(json!({
                    "request": { "agentId": aid }
                })))
            }
        }
        "create" | "update" => {
            let mut payload = args.get("campaign").cloned().unwrap_or_else(|| args.clone());
            if let Some(obj) = payload.as_object_mut() {
                if !obj.contains_key("nodeId") {
                    if let Some(raw_node) = obj.get("node_id").cloned() {
                        obj.insert("nodeId".to_string(), raw_node);
                    }
                }
            }
            if let Some(caller) = caller_agent_id {
                if let Some(nested_aid) = payload
                    .get("agentId")
                    .or_else(|| payload.get("agent_id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if nested_aid != caller {
                        return tool_result(
                            format!("Permission denied: caller agent '{caller}' cannot assign campaign to '{nested_aid}'."),
                            true,
                        );
                    }
                }
                if let Some(ws_id) = payload
                    .get("workspaceId")
                    .or_else(|| payload.get("workspace_id"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !is_workspace_authorized_for_agent(caller, Some(ws_id)) {
                        return tool_result(
                            format!("Permission denied: workspace '{ws_id}' is not authorized for agent '{caller}'."),
                            true,
                        );
                    }
                }
            }
            if action == "update" {
                let Some(id) = cid else {
                    return tool_result("kite_campaign action='update' requires 'campaign_id'.", true);
                };
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
                if let Some(obj) = payload.as_object_mut() {
                    obj.insert("id".to_string(), json!(id));
                    if caller_agent_id.is_some() {
                        obj.remove("agentId");
                        obj.remove("agent_id");
                    }
                }
            } else if let Some(caller) = caller_agent_id {
                if let Some(obj) = payload.as_object_mut() {
                    if !obj.contains_key("agentId") && !obj.contains_key("agent_id") {
                        obj.insert("agentId".to_string(), json!(caller));
                    }
                }
            }
            crate::agent_campaigns::save_agent_campaign(Some(json!({ "request": payload })))
        }
        "upsert_focus" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='upsert_focus' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let Some(focus) = args.get("focus") else {
                return tool_result("kite_campaign action='upsert_focus' requires 'focus'.", true);
            };
            crate::agent_campaigns::upsert_campaign_focus(Some(json!({
                "request": { "campaignId": id, "focus": focus }
            })))
        }
        "remove_focus" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='remove_focus' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let fid = args
                .get("focus_id")
                .or_else(|| args.get("focusId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(focus_id) = fid else {
                return tool_result("kite_campaign action='remove_focus' requires 'focus_id'.", true);
            };
            crate::agent_campaigns::remove_campaign_focus(id, focus_id)
        }
        "draft_from_roadmap" => {
            let ws_id = args
                .get("workspace_id")
                .or_else(|| args.get("workspaceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let (Some(caller), Some(ws)) = (caller_agent_id, ws_id) {
                if !is_workspace_authorized_for_agent(caller, Some(ws)) {
                    return tool_result(
                        format!("Permission denied: workspace '{ws}' is not authorized for agent '{caller}'."),
                        true,
                    );
                }
            }
            let mut req_obj = args.clone();
            if let (Some(caller), Some(obj)) = (caller_agent_id, req_obj.as_object_mut()) {
                if !obj.contains_key("agentId") && !obj.contains_key("agent_id") {
                    obj.insert("agentId".to_string(), json!(caller));
                }
            }
            crate::agent_campaigns::draft_campaign_from_roadmap(Some(json!({ "request": req_obj })))
        }
        "request_launch" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='request_launch' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let message = args.get("message").and_then(Value::as_str);
            crate::agent_campaigns::request_campaign_launch(Some(json!({
                "request": {
                    "campaignId": id,
                    "agentId": aid,
                    "message": message,
                }
            })))
        }
        "accept_all_ready" => {
            if let Some(id) = cid {
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
            } else if caller_agent_id.is_some() {
                return tool_result(
                    "kite_campaign action='accept_all_ready' requires 'campaign_id' when called by an agent.",
                    true,
                );
            }
            crate::agent_campaigns::accept_all_ready_campaign_slices(Some(json!({
                "request": { "campaignId": cid }
            })))
        }
        "status" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='status' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::list_agent_campaigns(None).map(|v| {
                let found = v
                    .get("campaigns")
                    .and_then(Value::as_array)
                    .and_then(|arr| arr.iter().find(|c| c.get("id").and_then(Value::as_str) == Some(id)))
                    .cloned()
                    .unwrap_or(Value::Null);
                json!({ "campaign": found })
            })
        }
        "start" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='start' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::start_agent_campaign(Some(json!({ "request": { "campaignId": id } })))
        }
        "pause" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='pause' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::pause_agent_campaign(Some(json!({ "request": { "campaignId": id } })))
        }
        "resume" => {
            let Some(id) = cid else {
                return tool_result("kite_campaign action='resume' requires 'campaign_id'.", true);
            };
            if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let add_pct = args
                .get("add_quota_budget_percent")
                .or_else(|| args.get("addQuotaBudgetPercent"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0);
            crate::agent_campaigns::resume_agent_campaign(Some(json!({
                "request": { "campaignId": id, "addQuotaBudgetPercent": add_pct }
            })))
        }
        "approve_proposal" => {
            let sid = args
                .get("slice_id")
                .or_else(|| args.get("sliceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(id) = sid else {
                return tool_result("kite_campaign action='approve_proposal' requires 'slice_id'.", true);
            };
            if let Err(err) = verify_slice_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let auto_start = args
                .get("auto_start")
                .or_else(|| args.get("autoStart"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            crate::agent_campaigns::approve_campaign_proposal(Some(json!({
                "request": { "sliceId": id, "autoStart": auto_start }
            })))
        }
        "accept_slice" => {
            let sid = args
                .get("slice_id")
                .or_else(|| args.get("sliceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(id) = sid else {
                return tool_result("kite_campaign action='accept_slice' requires 'slice_id'.", true);
            };
            if let Err(err) = verify_slice_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            crate::agent_campaigns::accept_campaign_slice(Some(json!({
                "request": { "sliceId": id }
            })))
        }
        "reject_slice" => {
            let sid = args
                .get("slice_id")
                .or_else(|| args.get("sliceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let Some(id) = sid else {
                return tool_result("kite_campaign action='reject_slice' requires 'slice_id'.", true);
            };
            if let Err(err) = verify_slice_owner(id, caller_agent_id) {
                return tool_result(err, true);
            }
            let reason = args
                .get("reason")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            crate::agent_campaigns::reject_campaign_slice(Some(json!({
                "request": { "sliceId": id, "reason": reason }
            })))
        }
        "list_slices" => {
            if let Some(id) = cid {
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
            } else if caller_agent_id.is_some() {
                return tool_result(
                    "kite_campaign action='list_slices' requires 'campaign_id' when called by an agent.",
                    true,
                );
            }
            crate::agent_campaigns::list_campaign_slices(Some(json!({
                "request": { "campaignId": cid }
            })))
        }
        "digest" => {
            if let Some(id) = cid {
                if let Err(err) = verify_campaign_owner(id, caller_agent_id) {
                    return tool_result(err, true);
                }
            } else if caller_agent_id.is_some() {
                return tool_result(
                    "kite_campaign action='digest' requires 'campaign_id' when called by an agent.",
                    true,
                );
            }
            crate::agent_campaigns::get_campaign_review_digest(Some(json!({
                "request": { "campaignId": cid }
            })))
        }
        other => Err(format!(
            "Unknown kite_campaign action '{other}'. Expected: list, status, create, update, upsert_focus, remove_focus, draft_from_roadmap, request_launch, start, pause, resume, approve_proposal, accept_slice, accept_all_ready, reject_slice, list_slices, digest."
        )),
    };

    match res {
        Ok(val) => tool_result(serde_json::to_string(&val).unwrap_or_default(), false),
        Err(err) => tool_result(err, true),
    }
}

fn env_opt_str(key: &str) -> Option<String> {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
}

fn parse_authorized_roots_env(raw: &std::ffi::OsStr) -> Vec<std::path::PathBuf> {
    if let Some(text) = raw.to_str() {
        let trimmed = text.trim();
        if trimmed.starts_with('[') {
            if let Ok(entries) = serde_json::from_str::<Vec<String>>(trimmed) {
                return entries
                    .into_iter()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .map(std::path::PathBuf::from)
                    .collect();
            }
        }
    }
    std::env::split_paths(raw)
        .filter(|p| !p.as_os_str().is_empty())
        .collect()
}

fn is_usable_workspace_dir(path: &std::path::Path) -> bool {
    path.is_dir() && !super::is_plugin_config_directory(path)
}

fn lookup_workspace_folder_in_sqlite(db_path: &std::path::Path, workspace_id: &str) -> Option<String> {
    if workspace_id.trim().is_empty() || !db_path.is_file() {
        return None;
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(db_path, flags).ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    let folder: String = conn
        .query_row(
            "SELECT folder_path FROM workspaces WHERE id = ?1 LIMIT 1",
            rusqlite::params![workspace_id.trim()],
            |row| row.get(0),
        )
        .ok()?;
    let trimmed = folder.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = std::path::Path::new(trimmed);
    if is_usable_workspace_dir(path) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn is_argos_primary_agent_id_str(id: &str) -> bool {
    id.trim() == "a1111111-1111-4111-8111-111111111111"
}

fn lookup_all_workspace_folders_in_sqlite(db_path: &std::path::Path) -> Vec<String> {
    if !db_path.is_file() {
        return Vec::new();
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let Ok(conn) = rusqlite::Connection::open_with_flags(db_path, flags) else {
        return Vec::new();
    };
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    let Ok(mut stmt) = conn.prepare("SELECT folder_path FROM workspaces") else {
        return Vec::new();
    };
    let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for folder in rows.flatten() {
        let trimmed = folder.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = std::path::Path::new(trimmed);
        if is_usable_workspace_dir(path) {
            out.push(trimmed.to_string());
        }
    }
    out
}

fn lookup_workspace_folder_by_id(workspace_id: &str) -> Option<String> {
    default_kite_sqlite_paths()
        .into_iter()
        .find_map(|db| lookup_workspace_folder_in_sqlite(&db, workspace_id))
}

fn infer_root_from_tool_args(args: &Value) -> Option<String> {
    let mut candidates: Vec<&str> = Vec::new();
    if let Some(arr) = args.get("queries").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.get("path").and_then(Value::as_str) {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args.get("paths").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.as_str() {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args.get("outlines").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.as_str() {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args.get("slices").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.get("path").and_then(Value::as_str) {
                candidates.push(p);
            }
        }
    }
    if let Some(arr) = args
        .get("lineRanges")
        .or_else(|| args.get("line_ranges"))
        .and_then(Value::as_array)
    {
        for item in arr {
            if let Some(raw) = item.as_str() {
                if let Some(parsed) = kite_ctx::parse_line_range_spec(raw) {
                    let p = std::path::Path::new(&parsed.path);
                    if p.is_absolute() {
                        let start = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
                        if let Some(found) = find_git_root_or_dir(start) {
                            return Some(found);
                        }
                    }
                }
            }
        }
    }
    if let Some(arr) = args.get("commands").and_then(Value::as_array) {
        for item in arr {
            if let Some(p) = item.get("cwd").and_then(Value::as_str) {
                candidates.push(p);
            }
        }
    }
    for raw in candidates {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let p = std::path::Path::new(trimmed);
        if !p.is_absolute() {
            continue;
        }
        let start = if p.is_dir() { p } else { p.parent().unwrap_or(p) };
        if let Some(found) = find_git_root_or_dir(start) {
            return Some(found);
        }
    }
    None
}

fn find_git_root_or_dir(start: &std::path::Path) -> Option<String> {
    if !is_usable_workspace_dir(start) {
        return None;
    }
    let mut cur = Some(start);
    for _ in 0..12 {
        let Some(dir) = cur else {
            break;
        };
        if dir.join(".git").exists() && is_usable_workspace_dir(dir) {
            return Some(dir.to_string_lossy().to_string());
        }
        cur = dir.parent();
    }
    Some(start.to_string_lossy().to_string())
}

fn resolve_mcp_default_cwd_with<F>(
    args: &Value,
    perms: &ToolPermissions,
    env_workspace_dirs: &[Option<String>],
    env_workspace_ids: &[Option<String>],
    current_dir: Option<&std::path::Path>,
    lookup_ws: F,
) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    if let Some(explicit) = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit.to_string());
    }
    let is_allowed_dir = |candidate: &str| -> bool {
        let p = std::path::Path::new(candidate);
        is_usable_workspace_dir(p) && perms.validate_path_against_places(candidate).is_ok()
    };
    for candidate in env_workspace_dirs.iter().flatten() {
        let trimmed = candidate.trim();
        if !trimmed.is_empty() && is_allowed_dir(trimmed) {
            return Some(trimmed.to_string());
        }
    }
    for root in &perms.authorized_roots {
        if is_usable_workspace_dir(root) {
            return Some(root.to_string_lossy().to_string());
        }
    }
    for ws_id in env_workspace_ids.iter().flatten() {
        let trimmed = ws_id.trim();
        if trimmed.is_empty() {
            continue;
        }
        if is_allowed_dir(trimmed) {
            return Some(trimmed.to_string());
        }
        if let Some(folder) = lookup_ws(trimmed) {
            if is_allowed_dir(&folder) {
                return Some(folder);
            }
        }
    }
    if let Some(cur) = current_dir {
        let cur_str = cur.to_string_lossy();
        if is_usable_workspace_dir(cur) && perms.validate_path_against_places(&cur_str).is_ok() {
            return None;
        }
    }
    infer_root_from_tool_args(args).filter(|cand| is_allowed_dir(cand))
}

fn resolve_mcp_default_cwd_with_context(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Option<String> {
    let db_paths: Vec<std::path::PathBuf> = match kite_db_path {
        Some(p) => vec![p.to_path_buf()],
        None => default_kite_sqlite_paths(),
    };
    let thread_ws_id = ctx.session_id.as_deref().and_then(|sid| {
        db_paths
            .iter()
            .find_map(|db| load_thread_context_from_sqlite(db, sid))
            .and_then(|t| t.workspace_id)
    });
    let env_dirs = [
        ctx.workspace_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        env_opt_str("KITE_WORKSPACE_DIR"),
        env_opt_str("KITE_WORKSPACE_PATH"),
        env_opt_str("KITE_CWD"),
    ];
    let env_ids = [
        ctx.workspace_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        thread_ws_id,
        env_opt_str("KITE_WORKSPACE_ID"),
        env_opt_str("KITE_PROJECT"),
    ];
    let current = std::env::current_dir().ok();
    resolve_mcp_default_cwd_with(
        args,
        perms,
        &env_dirs,
        &env_ids,
        current.as_deref(),
        |id| {
            if let Some(db) = kite_db_path {
                lookup_workspace_folder_in_sqlite(db, id)
            } else {
                lookup_workspace_folder_by_id(id)
            }
        },
    )
}

#[derive(Clone)]
struct PooledMcpCtxEngine {
    key: Option<std::path::PathBuf>,
    engine: kite_ctx::ContextEngine,
}

fn mcp_ctx_engine_pool() -> &'static std::sync::Mutex<Option<PooledMcpCtxEngine>> {
    static POOL: std::sync::OnceLock<std::sync::Mutex<Option<PooledMcpCtxEngine>>> =
        std::sync::OnceLock::new();
    POOL.get_or_init(|| std::sync::Mutex::new(None))
}

fn desired_mcp_ctx_db_path() -> Option<std::path::PathBuf> {
    if let Some(raw) = env_opt_str(kite_ctx::ENV_DB_PATH) {
        return Some(std::path::PathBuf::from(raw));
    }
    if cfg!(test) {
        None
    } else {
        Some(kite_ctx::default_db_path())
    }
}

fn open_mcp_ctx_engine() -> Option<kite_ctx::ContextEngine> {
    let desired_key = desired_mcp_ctx_db_path();
    let mut guard = mcp_ctx_engine_pool()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(cached) = guard.as_ref() {
        if cached.key == desired_key {
            return Some(cached.engine.clone());
        }
    }
    let engine = match desired_key.as_ref() {
        Some(path) => kite_ctx::ContextEngine::open(path).ok()?,
        None => kite_ctx::ContextEngine::open_in_memory().ok()?,
    };
    *guard = Some(PooledMcpCtxEngine {
        key: desired_key,
        engine: engine.clone(),
    });
    Some(engine)
}

fn resolve_mcp_telemetry_agent(perms: &ToolPermissions) -> Option<String> {
    env_opt_str("KITE_AGENT_NAME")
        .or_else(|| perms.agent_id.clone())
        .or_else(|| Some("mcp".to_string()))
}

fn resolve_kite_ctx_out_dir(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Result<std::path::PathBuf, String> {
    let cwd = resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path);
    if let Some(raw_out) = args
        .get("out_dir")
        .or_else(|| args.get("outDir"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        perms.validate_path_against_places(raw_out)?;
        let p = std::path::Path::new(raw_out);
        let resolved = if p.is_absolute() {
            p.to_path_buf()
        } else if let Some(base) = cwd.as_deref() {
            std::path::Path::new(base).join(p)
        } else if let Some(first_root) = perms.authorized_roots.first() {
            first_root.join(p)
        } else {
            std::env::current_dir()
                .map_err(|e| e.to_string())?
                .join(p)
        };
        perms.validate_path_against_places(&resolved.to_string_lossy())?;
        return Ok(resolved);
    }

    if let Some(base) = cwd.as_deref() {
        return Ok(std::path::Path::new(base)
            .join(".kite")
            .join("cache")
            .join("restores"));
    }
    if let Some(first_root) = perms.authorized_roots.first() {
        return Ok(first_root.join(".kite").join("cache").join("restores"));
    }
    Ok(std::env::temp_dir().join("kite-ctx-restores"))
}

fn mcp_ctx_fold_status(
    engine: &kite_ctx::ContextEngine,
    session_id: Option<&str>,
) -> Result<Value, String> {
    let sid = session_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    let state_opt = kite_ctx::load_fold_state(engine.store(), sid).map_err(|e| e.to_string())?;
    let Some(state) = state_opt else {
        return Ok(json!({
            "sessionId": sid,
            "found": false,
            "status": format!("Fold status: no fold state recorded for session '{sid}'."),
            "activeBlocks": 0,
            "totalBlocks": 0,
            "tokensCompressed": 0,
            "blocks": [],
        }));
    };
    let status = kite_ctx::format_fold_status(&state, &[], &kite_ctx::FoldConfig::default());
    let active_blocks = state
        .blocks
        .iter()
        .filter(|b| b.active && !b.restored_inline)
        .count();
    let blocks: Vec<Value> = state
        .blocks
        .iter()
        .map(|b| {
            json!({
                "blockId": b.block_id,
                "tier": b.tier,
                "topic": b.topic,
                "active": b.active,
                "restoredInline": b.restored_inline,
                "ccrHash": b.ccr_hash,
                "messageCount": b.effective_message_ids.len(),
            })
        })
        .collect();
    Ok(json!({
        "sessionId": sid,
        "found": true,
        "status": status,
        "activeBlocks": active_blocks,
        "totalBlocks": state.blocks.len(),
        "tokensCompressed": state.tokens_compressed,
        "blocks": blocks,
    }))
}

fn mcp_ctx_fold_restore(
    engine: &kite_ctx::ContextEngine,
    session_id: &str,
    block_id: &str,
    to_file: bool,
    out_dir: Option<&std::path::Path>,
) -> Result<Value, String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return Err("kite_ctx fold_restore requires non-empty 'session_id'.".to_string());
    }
    let bid = block_id.trim();
    if bid.is_empty() {
        return Err("kite_ctx fold_restore requires non-empty 'block_id'.".to_string());
    }
    let mut state = kite_ctx::load_fold_state(engine.store(), sid)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("No fold state recorded for session '{sid}'."))?;
    if to_file {
        let target_dir = out_dir
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-restores"));
        let receipt = kite_ctx::decompress_block_to_file(&state, bid, engine.ccr(), &target_dir)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "mode": "to_file",
            "sessionId": sid,
            "blockId": receipt.block_id,
            "path": receipt.path.to_string_lossy(),
            "lineCount": receipt.line_count,
            "tokenCount": receipt.token_count,
            "ccrHash": receipt.ccr_hash,
        }))
    } else {
        let block =
            kite_ctx::restore_block_inline(&mut state, bid).map_err(|e| e.to_string())?;
        kite_ctx::save_fold_state(engine.store(), sid, None, &state)
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "mode": "inline",
            "sessionId": sid,
            "blockId": block.block_id,
            "tier": block.tier,
            "topic": block.topic,
            "ccrHash": block.ccr_hash,
            "restoredInline": block.restored_inline,
        }))
    }
}

fn mcp_ctx_cache_report(
    engine: &kite_ctx::ContextEngine,
    session_id: Option<&str>,
    full: bool,
) -> Result<Value, String> {
    if let Some(sid) = session_id.map(str::trim).filter(|s| !s.is_empty()) {
        let report = engine
            .cache_ledger()
            .build_session_report(sid, &kite_ctx::PriceProfile::default())
            .map_err(|e| e.to_string())?;
        let text = kite_ctx::format_cache_report_text(&report, full);
        Ok(json!({
            "scope": "session",
            "sessionId": sid,
            "text": text,
            "report": report,
        }))
    } else {
        let summary = engine
            .cache_ledger()
            .build_global_summary()
            .map_err(|e| e.to_string())?;
        Ok(json!({
            "scope": "global",
            "summary": summary,
        }))
    }
}

fn mcp_ctx_read_original_image(
    engine: &kite_ctx::ContextEngine,
    hash: &str,
    to_file: bool,
    out_dir: Option<&std::path::Path>,
) -> Result<Value, String> {
    let trimmed = hash.trim();
    if trimmed.is_empty() {
        return Err("kite_ctx read_original_image requires non-empty 'hash'.".to_string());
    }
    let entry = engine
        .ccr()
        .retrieve(trimmed)
        .map_err(|e| e.to_string())?;
    let mime = entry
        .original_text
        .strip_prefix("data:")
        .and_then(|rest| rest.split(';').next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream")
        .to_string();
    if to_file {
        let target_dir = out_dir
            .map(std::path::Path::to_path_buf)
            .unwrap_or_else(|| std::env::temp_dir().join("kite-ctx-restores"));
        std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
        let short_hash: String = trimmed
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(16)
            .collect();
        let safe_id = if short_hash.is_empty() { "image" } else { &short_hash };
        let out_path = target_dir.join(format!("kite-original-image-{safe_id}.txt"));
        std::fs::write(&out_path, entry.original_text.as_bytes()).map_err(|e| e.to_string())?;
        return Ok(json!({
            "mode": "to_file",
            "hash": entry.hash,
            "mime": mime,
            "bytes": entry.original_text.len(),
            "preview": entry.compressed_preview,
            "path": out_path.to_string_lossy(),
            "sourceTool": kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
        }));
    }
    Ok(json!({
        "mode": "inline",
        "hash": entry.hash,
        "mime": mime,
        "bytes": entry.original_text.len(),
        "preview": entry.compressed_preview,
        "dataUri": entry.original_text,
        "sourceTool": kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
    }))
}

fn call_kite_ctx_v5_action(
    action: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let Some(engine) = open_mcp_ctx_engine() else {
        return tool_result("Failed to open kite-ctx engine.", true);
    };
    let explicit_sid = args
        .get("session_id")
        .or_else(|| args.get("sessionId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let resolved_sid = explicit_sid.or_else(|| ctx.resolved_session_id());

    match action {
        "fold_status" => match mcp_ctx_fold_status(&engine, resolved_sid.as_deref()) {
            Ok(v) => tool_result(v.to_string(), false),
            Err(err) => tool_result(err, true),
        },
        "fold_restore" => {
            let sid = resolved_sid.as_deref().unwrap_or("");
            if sid.trim().is_empty() {
                return tool_result("kite_ctx fold_restore requires non-empty 'session_id'.", true);
            }
            let block_id = args
                .get("block_id")
                .or_else(|| args.get("blockId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if block_id.is_empty() {
                return tool_result("kite_ctx fold_restore requires non-empty 'block_id'.", true);
            }
            let to_file = args
                .get("to_file")
                .or_else(|| args.get("toFile"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let out_dir = if to_file {
                match resolve_kite_ctx_out_dir(args, perms, ctx, kite_db_path) {
                    Ok(dir) => Some(dir),
                    Err(err) => return tool_result(err, true),
                }
            } else {
                None
            };
            match mcp_ctx_fold_restore(&engine, sid, block_id, to_file, out_dir.as_deref()) {
                Ok(v) => tool_result(v.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        "cache_report" => {
            let full = args.get("full").and_then(Value::as_bool) == Some(true);
            match mcp_ctx_cache_report(&engine, resolved_sid.as_deref(), full) {
                Ok(v) => tool_result(v.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        "read_original_image" => {
            let hash = args
                .get("hash")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if hash.is_empty() {
                return tool_result(
                    "kite_ctx read_original_image requires non-empty 'hash'.",
                    true,
                );
            }
            let to_file = args
                .get("to_file")
                .or_else(|| args.get("toFile"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let out_dir = if to_file {
                match resolve_kite_ctx_out_dir(args, perms, ctx, kite_db_path) {
                    Ok(dir) => Some(dir),
                    Err(err) => return tool_result(err, true),
                }
            } else {
                None
            };
            match mcp_ctx_read_original_image(&engine, hash, to_file, out_dir.as_deref()) {
                Ok(v) => tool_result(v.to_string(), false),
                Err(err) => tool_result(err, true),
            }
        }
        other => tool_result(format!("Unsupported kite_ctx action '{other}'."), true),
    }
}

fn call_kite_ctx_offline_fallback(
    action: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Option<Value> {
    let engine = open_mcp_ctx_engine()?;
    let resolved_session_id = ctx.resolved_session_id();
    let skip_dedup = ctx.skip_read_cache_dedup();
    let agent_label = resolve_mcp_telemetry_agent(perms).unwrap_or_else(|| "mcp".to_string());
    let cwd = resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path);
    match action {
        "read_compact" => {
            let raw_path = args
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let resolved_path = {
                let p = std::path::Path::new(raw_path);
                if p.is_absolute() {
                    p.to_path_buf()
                } else if let Some(base) = cwd.as_deref() {
                    std::path::Path::new(base).join(p)
                } else if let Some(first_root) = perms.authorized_roots.first() {
                    first_root.join(p)
                } else {
                    std::env::current_dir().ok()?.join(p)
                }
            };
            if let Err(err) = perms.validate_path_against_places(&resolved_path.to_string_lossy()) {
                return Some(tool_result(err, true));
            }
            let mode_str = args
                .get("mode")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("signatures");
            let parsed_mode = match kite_ctx::ReadMode::parse(mode_str) {
                Ok(m) => m,
                Err(err) => return Some(tool_result(err.to_string(), true)),
            };
            if skip_dedup {
                let full_text = match std::fs::read_to_string(&resolved_path) {
                    Ok(t) => t,
                    Err(err) => return Some(tool_result(err.to_string(), true)),
                };
                let content = match parsed_mode {
                    kite_ctx::ReadMode::Signatures | kite_ctx::ReadMode::Map => {
                        kite_ctx::extract_file_outline(raw_path, &full_text)
                    }
                    _ => full_text.clone(),
                };
                let raw_tokens = kite_ctx::estimate_tokens(&full_text);
                let delivered_tokens = kite_ctx::estimate_tokens(&content);
                return Some(tool_result(
                    json!({
                        "path": resolved_path.to_string_lossy(),
                        "mode": parsed_mode.label(),
                        "content": content,
                        "rawTokens": raw_tokens,
                        "deliveredTokens": delivered_tokens,
                        "tokensSaved": raw_tokens.saturating_sub(delivered_tokens),
                        "ccrHash": "",
                    })
                    .to_string(),
                    false,
                ));
            }
            let sid = resolved_session_id
                .as_deref()
                .unwrap_or("agent-ctx");
            match engine.read_file_with_telemetry(
                sid,
                &resolved_path,
                parsed_mode,
                false,
                &agent_label,
                "kite",
                "mcp",
            ) {
                Ok(res) => Some(tool_result(
                    json!({
                        "path": res.path,
                        "mode": res.mode,
                        "content": res.content,
                        "rawTokens": res.raw_tokens,
                        "deliveredTokens": res.delivered_tokens,
                        "tokensSaved": res.tokens_saved,
                        "ccrHash": res.ccr_hash,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        "search" => {
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?;
            let path = args
                .get("path")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|v| v.clamp(1, 50) as usize)
                .unwrap_or(20);
            let req = kite_ctx::BatchSearchRequest {
                cwd,
                queries: vec![kite_ctx::SearchQueryItem {
                    query_type: "text".to_string(),
                    pattern: query.to_string(),
                    path,
                    glob: None,
                    file_type: None,
                    multiline: None,
                    output_mode: Some("content".to_string()),
                    sort_by: None,
                    case_sensitive: Some(false),
                    context_lines: Some(0),
                    max_results: Some(limit),
                }],
                max_bytes: Some(kite_ctx::DEFAULT_INLINE_MAX_BYTES),
                fresh: args.get("fresh").and_then(Value::as_bool),
                session_id: resolved_session_id,
                agent: Some(agent_label),
                provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
                model: env_opt_str("KITE_MODEL"),
            };
            let res = kite_ctx::execute_batch_search(Some(&engine), &req);
            Some(tool_result(res.text, false))
        }
        "share_put" => {
            let key = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let content = args.get("content").and_then(Value::as_str)?;
            let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            let parsed_scope = match scope_arg {
                Some(raw) => match kite_ctx::ContextScope::parse(raw) {
                    Ok(s) => s,
                    Err(err) => return Some(tool_result(err.to_string(), true)),
                },
                None => {
                    if resolved_session_id.is_some() {
                        kite_ctx::ContextScope::Session
                    } else {
                        kite_ctx::ContextScope::Project
                    }
                }
            };
            let sid = args
                .get("scope_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(resolved_session_id.as_deref())
                .unwrap_or("default");
            let session_telemetry = resolved_session_id.as_deref().unwrap_or(sid);
            match engine.share_put_with_telemetry(
                parsed_scope,
                sid,
                key,
                content,
                &agent_label,
                "kite",
                None,
                session_telemetry,
                "mcp",
            ) {
                Ok(entry) => Some(tool_result(
                    json!({
                        "key": entry.key,
                        "scope": entry.scope.as_str(),
                        "scopeId": entry.scope_id,
                        "ccrHash": entry.ccr_hash,
                        "originalTokens": entry.original_tokens,
                        "compressedTokens": entry.compressed_tokens,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        "share_get" => {
            let key = args.get("key").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let scope_arg = args.get("scope").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            let parsed_scope = match scope_arg {
                Some(raw) => match kite_ctx::ContextScope::parse(raw) {
                    Ok(s) => s,
                    Err(err) => return Some(tool_result(err.to_string(), true)),
                },
                None => {
                    if resolved_session_id.is_some() {
                        kite_ctx::ContextScope::Session
                    } else {
                        kite_ctx::ContextScope::Project
                    }
                }
            };
            let sid = args
                .get("scope_id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(resolved_session_id.as_deref())
                .unwrap_or("default");
            let full = args.get("full").and_then(Value::as_bool) == Some(true);
            let session_telemetry = resolved_session_id.as_deref().unwrap_or(sid);
            match engine.share_get_with_telemetry(
                parsed_scope,
                sid,
                key,
                full,
                session_telemetry,
                &agent_label,
                "kite",
                "mcp",
            ) {
                Ok(content) => Some(tool_result(
                    json!({
                        "found": content.is_some(),
                        "key": key,
                        "scope": parsed_scope.as_str(),
                        "scopeId": sid,
                        "content": content,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        "ccr_retrieve" => {
            let hash = args.get("hash").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())?;
            let line_range = match args.get("lines").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                Some(spec) => {
                    let body = spec.strip_prefix("lines:").unwrap_or(spec);
                    let parts: Vec<&str> = body.split('-').collect();
                    if parts.len() != 2 {
                        return Some(tool_result(
                            format!("Invalid line range '{spec}' (expected N-M)."),
                            true,
                        ));
                    }
                    let Ok(s) = parts[0].trim().parse::<usize>() else {
                        return Some(tool_result("Invalid start line", true));
                    };
                    let Ok(e) = parts[1].trim().parse::<usize>() else {
                        return Some(tool_result("Invalid end line", true));
                    };
                    if s == 0 || e < s {
                        return Some(tool_result("Line range must satisfy 1 <= start <= end.", true));
                    }
                    Some((s, e))
                }
                None => None,
            };
            let search = args.get("search").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty());
            let sid = resolved_session_id.as_deref().unwrap_or("agent-ccr");
            match engine.retrieve_ccr_with_telemetry(
                hash,
                line_range,
                search,
                sid,
                &agent_label,
                "kite",
                "mcp",
            ) {
                Ok(res) => Some(tool_result(
                    json!({
                        "hash": res.hash,
                        "content": res.content,
                        "totalLines": res.total_lines,
                        "returnedLines": res.returned_lines,
                        "strategy": res.strategy,
                    })
                    .to_string(),
                    false,
                )),
                Err(err) => Some(tool_result(err.to_string(), true)),
            }
        }
        _ => None,
    }
}

fn call_kite_batch_search_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let queries_val = match args.get("queries").and_then(Value::as_array) {
        Some(arr) if !arr.is_empty() => arr,
        _ => return tool_result("kite_batch_search requires a non-empty 'queries' array.", true),
    };
    let mut queries = Vec::with_capacity(queries_val.len());
    for item in queries_val {
        let qtype = item
            .get("type")
            .or_else(|| item.get("query_type"))
            .and_then(Value::as_str)
            .unwrap_or("text")
            .to_string();
        let pattern = item
            .get("pattern")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if pattern.trim().is_empty() {
            return tool_result("kite_batch_search query item requires non-empty 'pattern'.", true);
        }
        queries.push(kite_ctx::SearchQueryItem {
            query_type: qtype,
            pattern,
            path: item.get("path").and_then(Value::as_str).map(str::to_string),
            glob: item.get("glob").and_then(Value::as_str).map(str::to_string),
            file_type: item
                .get("fileType")
                .or_else(|| item.get("file_type"))
                .and_then(Value::as_str)
                .map(str::to_string),
            multiline: item.get("multiline").and_then(Value::as_bool),
            output_mode: item
                .get("outputMode")
                .or_else(|| item.get("output_mode"))
                .and_then(Value::as_str)
                .map(str::to_string),
            sort_by: item
                .get("sortBy")
                .or_else(|| item.get("sort_by"))
                .and_then(Value::as_str)
                .map(str::to_string),
            case_sensitive: item
                .get("caseSensitive")
                .or_else(|| item.get("case_sensitive"))
                .and_then(Value::as_bool),
            context_lines: item
                .get("contextLines")
                .or_else(|| item.get("context_lines"))
                .and_then(Value::as_u64)
                .map(|v| v as usize),
            max_results: item
                .get("maxResults")
                .or_else(|| item.get("max_results"))
                .and_then(Value::as_u64)
                .map(|v| v as usize),
        });
    }
    let req = kite_ctx::BatchSearchRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        queries,
        max_bytes: args
            .get("maxBytes")
            .or_else(|| args.get("max_bytes"))
            .or_else(|| args.get("maxChars"))
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        fresh: args.get("fresh").and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
    };
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_batch_search(engine.as_ref(), &req);
    tool_result(res.text, false)
}

fn call_kite_outline_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let paths: Vec<String> = args
        .get("paths")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    if paths.is_empty() {
        return tool_result("kite_outline requires a non-empty 'paths' array.", true);
    }
    let req = kite_ctx::OutlineRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        paths,
        max_bytes: args
            .get("maxBytes")
            .or_else(|| args.get("max_bytes"))
            .or_else(|| args.get("maxChars"))
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        fresh: args.get("fresh").and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
        skip_read_cache_dedup: ctx.skip_read_cache_dedup(),
    };
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_outline(engine.as_ref(), &req);
    tool_result(res.text, false)
}

fn call_kite_read_slices_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let outlines = args.get("outlines").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect::<Vec<_>>()
    });
    let line_ranges = args
        .get("lineRanges")
        .or_else(|| args.get("line_ranges"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect::<Vec<_>>()
        });
    let slices = args.get("slices").and_then(Value::as_array).map(|arr| {
        arr.iter()
            .filter_map(|item| {
                let path = item.get("path").and_then(Value::as_str)?.to_string();
                let ranges = item
                    .get("ranges")
                    .and_then(Value::as_array)?
                    .iter()
                    .filter_map(|pair| {
                        let a = pair.as_array()?;
                        let s = a.first()?.as_u64()? as usize;
                        let e = a.get(1)?.as_u64()? as usize;
                        Some([s, e])
                    })
                    .collect::<Vec<_>>();
                Some(kite_ctx::FileSliceSpec { path, ranges })
            })
            .collect::<Vec<_>>()
    });
    let req = kite_ctx::ReadSlicesRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        outlines,
        slices,
        line_ranges,
        max_bytes: args
            .get("maxBytes")
            .or_else(|| args.get("max_bytes"))
            .or_else(|| args.get("maxChars"))
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        fresh: args.get("fresh").and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
        skip_read_cache_dedup: ctx.skip_read_cache_dedup(),
    };
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_read_slices(engine.as_ref(), &req);
    tool_result(res.text, false)
}

fn call_kite_run_checks_in_process(
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let cmds_val = match args
        .get("commands")
        .or_else(|| args.get("jobs"))
        .and_then(Value::as_array)
    {
        Some(arr) if !arr.is_empty() => arr,
        _ => return tool_result("kite_run_checks requires a non-empty 'commands' array.", true),
    };
    let mut commands = Vec::with_capacity(cmds_val.len());
    for item in cmds_val {
        let command = item
            .get("command")
            .or_else(|| item.get("cmd"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if command.is_empty() {
            return tool_result("kite_run_checks command item requires non-empty 'command'.", true);
        }
        let parse_dep_list = |key: &str, camel: &str| -> Vec<String> {
            item.get(key)
                .or_else(|| item.get(camel))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default()
        };
        commands.push(kite_ctx::CheckCommandItem {
            id: item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            name: item.get("name").and_then(Value::as_str).map(str::to_string),
            command,
            cwd: item.get("cwd").and_then(Value::as_str).map(str::to_string),
            timeout_sec: item
                .get("timeoutSec")
                .or_else(|| item.get("timeout_sec"))
                .and_then(Value::as_u64),
            after: parse_dep_list("after", "after"),
            after_any: parse_dep_list("after_any", "afterAny"),
            reserve_output_bytes: item
                .get("reserve_output_bytes")
                .or_else(|| item.get("reserveOutputBytes"))
                .and_then(Value::as_u64)
                .map(|v| v as usize),
        });
    }
    let max_bytes = args
        .get("maxBytes")
        .or_else(|| args.get("max_bytes"))
        .or_else(|| args.get("maxChars"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .or_else(|| Some(ctx.default_inline_mtu()));
    let req = kite_ctx::RunChecksRequest {
        cwd: resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path),
        commands,
        concurrency: args
            .get("concurrency")
            .and_then(Value::as_u64)
            .map(|v| v as usize),
        timeout_sec: args
            .get("timeoutSec")
            .or_else(|| args.get("timeout_sec"))
            .and_then(Value::as_u64),
        output_mode: args
            .get("outputMode")
            .or_else(|| args.get("output_mode"))
            .and_then(Value::as_str)
            .map(str::to_string),
        max_bytes,
        fresh: args.get("fresh").and_then(Value::as_bool),
        fail_fast: args
            .get("fail_fast")
            .or_else(|| args.get("failFast"))
            .and_then(Value::as_bool),
        session_id: ctx.resolved_session_id(),
        agent: resolve_mcp_telemetry_agent(perms),
        provider: env_opt_str("KITE_PROVIDER").or_else(|| Some("kite".to_string())),
        model: env_opt_str("KITE_MODEL"),
    };
    let engine = open_mcp_ctx_engine();
    let res = kite_ctx::execute_run_checks(engine.as_ref(), &req);
    tool_result(res.text, res.failed > 0 && res.passed == 0)
}

fn call_kite_web_fetch_in_process(args: &Value, ctx: &McpCallContext) -> Value {
    let url = args
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if url.is_empty() {
        return tool_result("kite_web_fetch requires a non-empty 'url'.", true);
    }
    let max_bytes = args
        .get("maxBytes")
        .or_else(|| args.get("max_bytes"))
        .or_else(|| args.get("maxChars"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .or_else(|| Some(ctx.default_inline_mtu()));
    let req = kite_ctx::web_fetch::WebFetchRequest {
        url,
        mode: args
            .get("mode")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        query: args
            .get("query")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        section: args
            .get("section")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        find: args
            .get("find")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        lines: args
            .get("lines")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        fresh: args.get("fresh").and_then(Value::as_bool).unwrap_or(false),
        max_bytes,
        allow_cidrs: args
            .get("allowCidrs")
            .or_else(|| args.get("allow_cidrs"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
    };
    let engine = open_mcp_ctx_engine();
    match kite_ctx::web_fetch::execute_web_fetch(engine.as_ref(), &req) {
        Ok(res) => tool_result(res.text, false),
        Err(err) => tool_result(err, true),
    }
}

/// Handle a single JSON-RPC 2.0 request or notification message using env permissions.
pub fn handle_jsonrpc_message<'a>(
    msg: &Value,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    handle_jsonrpc_message_with_context(msg, &McpCallContext::default(), runner)
}

/// Handle a single JSON-RPC 2.0 request or notification message resolving per-session
/// permissions, workspaces, and `kite-ctx` session identity from `ctx` + env + SQLite.
pub fn handle_jsonrpc_message_with_context<'a>(
    msg: &Value,
    ctx: &McpCallContext,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    let perms = ToolPermissions::from_env_and_context(ctx);
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        &perms,
        ctx,
        None,
        None,
        McpRunner::Sequential(runner),
    )
}

pub fn handle_jsonrpc_message_with_context_sync<'a>(
    msg: &Value,
    ctx: &McpCallContext,
    runner: &'a (dyn Fn(&[String]) -> (i32, String) + Sync),
) -> Option<Value> {
    let perms = ToolPermissions::from_env_and_context(ctx);
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        &perms,
        ctx,
        None,
        None,
        McpRunner::Parallel(runner),
    )
}

#[cfg(test)]
pub(crate) fn handle_jsonrpc_message_with_context_at<'a>(
    msg: &Value,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
    agents_root: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    let perms = ToolPermissions::from_env_and_context_at(ctx, kite_db_path, agents_root);
    let audit_db = if cfg!(test) {
        None
    } else {
        kite_db_path.map(std::path::Path::to_path_buf).or_else(default_audit_db_path)
    };
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        &perms,
        ctx,
        audit_db.as_deref(),
        kite_db_path,
        McpRunner::Sequential(runner),
    )
}

/// Handle a single JSON-RPC 2.0 request or notification message with explicit [`ToolPermissions`].
/// Returns `None` for notifications that do not carry an `"id"`.
pub fn handle_jsonrpc_message_with_permissions<'a>(
    msg: &Value,
    perms: &ToolPermissions,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        perms,
        &McpCallContext::default(),
        default_audit_db_path().as_deref(),
        None,
        McpRunner::Sequential(runner),
    )
}

#[cfg(test)]
fn handle_jsonrpc_message_with_permissions_and_context<'a>(
    msg: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        perms,
        ctx,
        audit_db_path,
        kite_db_path,
        McpRunner::Sequential(runner),
    )
}

fn handle_jsonrpc_message_with_permissions_and_context_impl<'a>(
    msg: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner: McpRunner<'a>,
) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let id = msg.get("id").cloned();

    if method.starts_with("notifications/") || id.is_none() {
        return None;
    }
    let id_val = id.unwrap_or(Value::Null);
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => {
            let protocol_version = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let exposes_show = tool_definitions_for_context(perms, ctx)
                .iter()
                .any(|t| t.get("name").and_then(Value::as_str) == Some("kite_show"));
            let mut result = json!({
                "protocolVersion": protocol_version,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": SERVER_NAME,
                    "version": SERVER_VERSION
                }
            });
            if exposes_show {
                result["instructions"] = json!(
                    "When the user requests a visual/interactive artifact or when rich visual output clearly helps, you may call `kite_show` to render `stats`, `chart`, `table`, `flow`/`sequence`/`mermaid`, `blueprint`, `diff`, `image`/`compare`, `prototype`, `log`, or `choice`/`confirm` blocks in RightDock Show (reuse the same `pane` slug to update in place). Do not call `kite_show` on unrelated tasks, and never claim to have rendered or opened Show unless a `kite_show` call actually succeeded in the current turn."
                );
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": result
            }))
        }
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": {}
        })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": {
                "tools": tool_definitions_for_context(perms, ctx)
            }
        })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = call_tool_with_permissions_and_context_impl(
                tool_name,
                &arguments,
                perms,
                ctx,
                audit_db_path,
                kite_db_path,
                runner,
            );
            Some(json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": result
            }))
        }
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        })),
    }
}

/// Read the next JSON-RPC 2.0 message from `reader`, supporting both newline-delimited
/// JSON lines and `Content-Length:` HTTP-style header framing.
pub fn read_jsonrpc_message<R: BufRead>(reader: &mut R) -> std::io::Result<Option<(Value, Framing)>> {
    let mut line = String::new();
    let mut content_length: Option<usize> = None;
    let mut in_headers = false;

    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if in_headers {
                break;
            }
            continue;
        }
        if !in_headers && trimmed.starts_with('{') {
            let parsed: Value = serde_json::from_str(trimmed).map_err(|e| {
                std::io::Error::new(std::io::ErrorKind::InvalidData, format!("invalid json: {e}"))
            })?;
            return Ok(Some((parsed, Framing::Line)));
        }
        in_headers = true;
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.trim().eq_ignore_ascii_case("Content-Length") {
                content_length = v.trim().parse::<usize>().ok();
            }
        }
    }

    let len = content_length.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "missing Content-Length header",
        )
    })?;
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf)?;
    let parsed: Value = serde_json::from_slice(&buf).map_err(|e| {
        std::io::Error::new(std::io::ErrorKind::InvalidData, format!("invalid json: {e}"))
    })?;
    Ok(Some((parsed, Framing::ContentLength)))
}

/// Write a JSON-RPC 2.0 response using the same framing (`Line` or `ContentLength`)
/// as the request.
pub fn write_jsonrpc_message<W: Write>(
    writer: &mut W,
    message: &Value,
    framing: Framing,
) -> std::io::Result<()> {
    let payload = serde_json::to_string(message).map_err(std::io::Error::other)?;
    match framing {
        Framing::Line => {
            writeln!(writer, "{payload}")?;
        }
        Framing::ContentLength => {
            write!(
                writer,
                "Content-Length: {}\r\n\r\n{}",
                payload.len(),
                payload
            )?;
        }
    }
    writer.flush()
}

fn extract_client_info_name(msg: &Value) -> Option<String> {
    if msg.get("method").and_then(Value::as_str) != Some("initialize") {
        return None;
    }
    msg.get("params")
        .and_then(|p| p.get("clientInfo"))
        .and_then(|c| c.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn serve_mcp_stdio<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> std::io::Result<()> {
    let mut ctx = McpCallContext::default();
    while let Some((msg, framing)) = read_jsonrpc_message(reader)? {
        if let Some(client_name) = extract_client_info_name(&msg) {
            ctx.client_name = Some(client_name);
        }
        if let Some(resp) = handle_jsonrpc_message_with_context(&msg, &ctx, runner) {
            write_jsonrpc_message(writer, &resp, framing)?;
        }
    }
    Ok(())
}

fn serve_mcp_stdio_sync<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    runner: &(dyn Fn(&[String]) -> (i32, String) + Sync),
) -> std::io::Result<()> {
    let mut ctx = McpCallContext::default();
    while let Some((msg, framing)) = read_jsonrpc_message(reader)? {
        if let Some(client_name) = extract_client_info_name(&msg) {
            ctx.client_name = Some(client_name);
        }
        if let Some(resp) = handle_jsonrpc_message_with_context_sync(&msg, &ctx, runner) {
            write_jsonrpc_message(writer, &resp, framing)?;
        }
    }
    Ok(())
}

/// Default CLI runner bridging MCP tool calls through `cli_wire::execute_cli_captured`.
pub fn default_cli_runner(argv: &[String]) -> (i32, String) {
    super::execute_cli_captured(argv, None)
}

pub fn run_mcp_cli(args: &[String]) -> i32 {
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--tools" {
            i += 1;
            if let Some(val) = args.get(i) {
                std::env::set_var("KITE_MCP_TOOLS", val);
            }
        } else if let Some(val) = arg.strip_prefix("--tools=") {
            std::env::set_var("KITE_MCP_TOOLS", val);
        } else if arg == "--schema-compat" {
            i += 1;
            if let Some(val) = args.get(i) {
                std::env::set_var("KITE_MCP_SCHEMA_COMPAT", val);
            }
        } else if let Some(val) = arg.strip_prefix("--schema-compat=") {
            std::env::set_var("KITE_MCP_SCHEMA_COMPAT", val);
        } else if arg == "--role" {
            i += 1;
            if let Some(val) = args.get(i) {
                std::env::set_var("KITE_SUBAGENT_ROLE", val);
            }
        } else if let Some(val) = arg.strip_prefix("--role=") {
            std::env::set_var("KITE_SUBAGENT_ROLE", val);
        }
        i += 1;
    }
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    match serve_mcp_stdio_sync(&mut reader, &mut writer, &default_cli_runner) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::io::Cursor;

    #[test]
    fn tools_list_exposes_all_five_typed_subagent_and_swarm_tools() {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/list",
            "params": {}
        });
        let resp = handle_jsonrpc_message(&req, &|_| (0, String::new())).expect("response");
        let tools = resp["result"]["tools"].as_array().expect("tools array");
        assert_eq!(tools.len(), 25);
        let names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert_eq!(
            names,
            vec![
                "kite_subagent_run",
                "kite_subagent_send",
                "kite_subagent_wait",
                "kite_subagent_read",
                "kite_swarm",
                "kite_thread",
                "kite_memory",
                "kite_skill",
                "kite_agent_items",
                "kite_agent_suggest",
                "kite_routine",
                "kite_campaign",
                "kite_teammate",
                "kite_tasks",
                "kite_ctx",
                "kite_diff",
                "kite_browser",
                "kite_android",
                "kite_show",
                "kite_batch_search",
                "kite_outline",
                "kite_read_slices",
                "kite_run_checks",
                "kite_web_fetch",
                "kite_bg_task",
            ]
        );
        for tool in tools {
            assert_eq!(tool["inputSchema"]["type"], "object");
            assert!(tool["inputSchema"]["properties"].is_object());
        }

        // Verify --tools subset + --schema-compat=minimal stripping keeps _meta eager-load hints
        let subset = vec![
            "kite_batch_search".to_string(),
            "kite_outline".to_string(),
        ];
        let minimal_tools = tool_definitions_for_with_options(
            &ToolPermissions::default(),
            Some(&subset),
            true,
        );
        assert_eq!(minimal_tools.len(), 2);
        assert_eq!(minimal_tools[0]["_meta"]["anthropic/alwaysLoad"], json!(true));
        assert_eq!(minimal_tools[1]["_meta"]["anthropic/alwaysLoad"], json!(true));
        let serialized = serde_json::to_string(&minimal_tools).unwrap();
        assert!(!serialized.contains("\"minimum\""));
        assert!(!serialized.contains("\"maximum\""));
        assert!(!serialized.contains("\"minItems\""));
        assert!(!serialized.contains("\"maxItems\""));
    }

    #[test]
    fn supports_both_newline_delimited_and_content_length_framed_jsonrpc() {
        let init_req = json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05"
            }
        });
        let notif = json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        });
        let ping_req = json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "ping"
        });

        let init_str = serde_json::to_string(&init_req).unwrap();
        let notif_str = serde_json::to_string(&notif).unwrap();
        let ping_str = serde_json::to_string(&ping_req).unwrap();

        let stream_input = format!(
            "{init_str}\n{notif_str}\nContent-Length: {}\r\n\r\n{ping_str}",
            ping_str.len()
        );
        let mut reader = Cursor::new(stream_input.into_bytes());
        let mut writer: Vec<u8> = Vec::new();
        serve_mcp_stdio(&mut reader, &mut writer, &|_| (0, String::new())).unwrap();

        let mut resp_reader = Cursor::new(writer);
        let (first_msg, first_framing) = read_jsonrpc_message(&mut resp_reader)
            .unwrap()
            .expect("first response");
        assert_eq!(first_framing, Framing::Line);
        assert_eq!(first_msg["id"], 10);
        assert_eq!(first_msg["result"]["serverInfo"]["name"], "kite-dispatch");
        assert_eq!(first_msg["result"]["serverInfo"]["version"], SERVER_VERSION);
        assert!(first_msg["result"]["capabilities"]["tools"].is_object());

        let (second_msg, second_framing) = read_jsonrpc_message(&mut resp_reader)
            .unwrap()
            .expect("second response");
        assert_eq!(second_framing, Framing::ContentLength);
        assert_eq!(second_msg["id"], 11);
        assert_eq!(second_msg["result"], json!({}));
        assert!(read_jsonrpc_message(&mut resp_reader).unwrap().is_none());
    }

    #[test]
    fn tools_call_builds_expected_dispatch_argv_for_subagents_and_batch_swarm() {
        let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.borrow_mut().push(argv.to_vec());
            (0, "ok [subagent_id: thread:child-1]".to_string())
        };

        // 1. kite_subagent_run with tasks array + workspace="worktree"
        let run_res = call_tool_with(
            "kite_subagent_run",
            &json!({
                "tasks": ["Audit auth", "Audit db"],
                "n": 2,
                "role": "Fast Executor",
                "workspace": "worktree",
                "wait": true,
                "timeout_ms": 120000
            }),
            &runner,
        );
        assert_eq!(run_res["isError"], false);

        // 2. kite_subagent_send with bare thread id
        let send_res = call_tool_with(
            "kite_subagent_send",
            &json!({
                "target": "child-1",
                "message": "Check edge case",
                "wait": true
            }),
            &runner,
        );
        assert_eq!(send_res["isError"], false);

        // 3. kite_swarm batch add with members array
        let swarm_res = call_tool_with(
            "kite_swarm",
            &json!({
                "action": "add",
                "members": [
                    { "name": "parser", "role": "Parser Worker", "workspace": "worktree", "brief": "Fix AST" },
                    { "name": "tester", "provider": "grok", "brief": "Run tests" }
                ]
            }),
            &runner,
        );
        assert_eq!(swarm_res["isError"], false);

        let calls = recorded.borrow();
        assert_eq!(calls.len(), 4);
        assert_eq!(
            calls[0],
            vec![
                "kite",
                "dispatch",
                "run",
                "--via",
                "thread",
                "--role",
                "Fast Executor",
                "--workspace",
                "share",
                "--wait",
                "--timeout-ms",
                "120000",
                "--task",
                "Audit auth",
                "--task",
                "Audit db",
                "--count",
                "2",
            ]
        );
        assert_eq!(
            calls[1],
            vec![
                "kite",
                "dispatch",
                "send",
                "thread:child-1",
                "Check edge case",
                "--wait",
                "--timeout-ms",
                "120000",
            ]
        );
        assert_eq!(
            calls[2],
            vec![
                "kite",
                "dispatch",
                "swarm",
                "add",
                "--name",
                "parser",
                "--workspace",
                "share",
                "--role",
                "Parser Worker",
                "--brief",
                "Fix AST",
            ]
        );
        assert_eq!(
            calls[3],
            vec![
                "kite",
                "dispatch",
                "swarm",
                "add",
                "--name",
                "tester",
                "--provider",
                "grok",
                "--brief",
                "Run tests",
            ]
        );
    }

    #[test]
    fn mcp_timeouts_default_to_120s_and_clamp_to_150s_across_wait_tools() {
        assert_eq!(DEFAULT_TIMEOUT_MS, 120_000);
        assert_eq!(MAX_MCP_WAIT_TIMEOUT_MS, 150_000);
        assert_eq!(bounded_mcp_timeout_ms(&json!({})), 120_000);
        assert_eq!(bounded_mcp_timeout_ms(&json!({ "timeout_ms": 300_000 })), 150_000);
        assert_eq!(bounded_mcp_timeout_ms(&json!({ "timeoutMs": 90_000 })), 90_000);

        let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.borrow_mut().push(argv.to_vec());
            (0, r#"{"receipt":{"status":"settled","text":"ok"}}"#.to_string())
        };

        let _ = call_tool_with(
            "kite_subagent_run",
            &json!({ "task": "Run check", "timeout_ms": 300_000 }),
            &runner,
        );
        let _ = call_tool_with(
            "kite_subagent_send",
            &json!({ "target": "c1", "message": "Follow up", "timeout_ms": 300_000 }),
            &runner,
        );
        let _ = call_tool_with(
            "kite_subagent_wait",
            &json!({ "children": "all", "timeout_ms": 300_000 }),
            &runner,
        );
        let _ = call_tool_with(
            "kite_swarm",
            &json!({ "action": "wait", "since": 1, "timeout_ms": 300_000 }),
            &runner,
        );

        let calls = recorded.borrow();
        assert_eq!(calls.len(), 4);
        for argv in calls.iter() {
            let pos = argv.iter().position(|t| t == "--timeout-ms").expect("--timeout-ms flag");
            assert_eq!(argv[pos + 1], "150000", "argv={argv:?}");
        }
    }

    #[test]
    fn mcp_wait_timeout_returns_non_error_progress_while_hard_failures_stay_errors() {
        let runner_timeout = |argv: &[String]| -> (i32, String) {
            if argv.get(2).map(String::as_str) == Some("wait") {
                (
                    1,
                    json!({
                        "id": "cli",
                        "op": "wait",
                        "status": "failed",
                        "address": argv.get(3).cloned().unwrap_or_default(),
                        "submitted": false,
                        "error": "timeout"
                    })
                    .to_string(),
                )
            } else {
                (0, String::new())
            }
        };

        let wait_target_res = call_tool_with(
            "kite_subagent_wait",
            &json!({ "targets": ["c1"] }),
            &runner_timeout,
        );
        assert_eq!(wait_target_res["isError"], false);
        let target_text = wait_target_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(target_text.contains("thread:c1"), "text={target_text}");
        assert!(target_text.contains("kite_subagent_wait"), "text={target_text}");
        assert!(target_text.contains("kite_subagent_read"), "text={target_text}");

        let wait_children_res = call_tool_with(
            "kite_subagent_wait",
            &json!({ "children": "all" }),
            &runner_timeout,
        );
        assert_eq!(wait_children_res["isError"], false);
        let children_text = wait_children_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(children_text.contains("still running"), "text={children_text}");
        assert!(children_text.contains("kite_subagent_wait"), "text={children_text}");

        let send_timeout_res = call_tool_with(
            "kite_subagent_send",
            &json!({ "target": "c1", "message": "Continue", "wait": true }),
            &|_argv| {
                (
                    1,
                    json!({
                        "id": "cli",
                        "op": "wait",
                        "status": "failed",
                        "address": "thread:c1",
                        "submitted": false,
                        "error": "timeout"
                    })
                    .to_string(),
                )
            },
        );
        assert_eq!(send_timeout_res["isError"], false);

        let offline_res = call_tool_with(
            "kite_subagent_wait",
            &json!({ "targets": ["c1"] }),
            &|_argv| {
                (
                    1,
                    json!({
                        "id": "cli",
                        "op": "wait",
                        "status": "failed",
                        "address": "thread:c1",
                        "submitted": false,
                        "error": "runtime_offline"
                    })
                    .to_string(),
                )
            },
        );
        assert_eq!(offline_res["isError"], true);

        // Stall detection surfaces actionable diagnostics inside timeout slices.
        let stall_runner = |argv: &[String]| -> (i32, String) {
            match argv.get(2).map(String::as_str) {
                Some("wait") => (
                    1,
                    json!({
                        "id": "cli",
                        "op": "wait",
                        "status": "failed",
                        "address": "thread:c-stall",
                        "submitted": false,
                        "error": "timeout"
                    })
                    .to_string(),
                ),
                Some("read") => (
                    0,
                    json!({
                        "text": "Status: working. Last error: failed to create directory C:/repo/src-tauri: Acceso denegado (os error 5)"
                    })
                    .to_string(),
                ),
                _ => (0, String::new()),
            }
        };
        let stall_res = call_tool_with(
            "kite_subagent_wait",
            &json!({ "targets": ["c-stall"] }),
            &stall_runner,
        );
        assert_eq!(stall_res["isError"], false);
        let stall_text = stall_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(
            stall_text.contains("[STALL WARNING: Windows sandbox denial"),
            "expected stall warning in wait output: {stall_text}"
        );
        assert!(
            stall_text.contains("kite_subagent_send"),
            "expected redirect hint in wait output: {stall_text}"
        );
    }

    #[test]
    fn mcp_read_caps_long_output_to_8000_chars_keeping_tail() {
        let long_body = format!("HEAD-{}TAIL-END-MARKER", "á".repeat(12_000));
        let runner = |_argv: &[String]| -> (i32, String) {
            (
                0,
                json!({
                    "receipt": {
                        "op": "read",
                        "status": "settled",
                        "text": long_body
                    }
                })
                .to_string(),
            )
        };
        let res = call_tool_with(
            "kite_subagent_read",
            &json!({ "target": "child-long", "last": true }),
            &runner,
        );
        assert_eq!(res["isError"], false);
        let text = res["content"][0]["text"].as_str().unwrap_or("");
        assert!(
            text.chars().count() <= MAX_MCP_READ_CHARS,
            "expected <= {MAX_MCP_READ_CHARS} chars, got {}",
            text.chars().count()
        );
        assert!(text.contains("[truncated earlier output]"), "text={text}");
        assert!(text.ends_with("TAIL-END-MARKER"), "tail must be preserved");
        assert!(!text.contains("HEAD-"), "head should be trimmed");
    }

    #[test]
    fn mcp_permissions_omit_and_reject_disabled_scheduling_messaging_and_plugins() {
        let called = std::cell::RefCell::new(Vec::<Vec<String>>::new());
        let runner = |argv: &[String]| -> (i32, String) {
            called.borrow_mut().push(argv.to_vec());
            (0, "{\"ok\":true}".to_string())
        };

        // 1. allowAgentScheduling = false omits kite_routine and rejects direct calls
        let no_sched = ToolPermissions {
            agent_id: Some("agent-1".to_string()),
            allow_scheduling: false,
            allow_messaging: true,
            disabled_plugins: vec![],
            ..ToolPermissions::default()
        };
        let list_resp = handle_jsonrpc_message_with_permissions(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
            &no_sched,
            &runner,
        )
        .unwrap();
        let names: Vec<&str> = list_resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(!names.contains(&"kite_routine"));
        assert!(names.contains(&"kite_teammate"));
        assert!(names.contains(&"kite_thread"));
        assert!(names.contains(&"kite_memory"));

        let call_routine = handle_jsonrpc_message_with_permissions(
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "kite_routine", "arguments": { "action": "list" } }
            }),
            &no_sched,
            &runner,
        )
        .unwrap();
        assert_eq!(call_routine["result"]["isError"], true);
        assert!(call_routine["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("allowAgentScheduling"));
        assert!(called.borrow().is_empty(), "runner must not be invoked when denied");

        // 2. allowAgentMessaging = false omits kite_teammate and rejects direct calls
        let no_msg = ToolPermissions {
            agent_id: Some("agent-1".to_string()),
            allow_scheduling: true,
            allow_messaging: false,
            disabled_plugins: vec![],
            ..ToolPermissions::default()
        };
        let list_resp2 = handle_jsonrpc_message_with_permissions(
            &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
            &no_msg,
            &runner,
        )
        .unwrap();
        let names2: Vec<&str> = list_resp2["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(!names2.contains(&"kite_teammate"));
        assert!(names2.contains(&"kite_routine"));

        let call_tm = handle_jsonrpc_message_with_permissions(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": { "name": "kite_teammate", "arguments": { "action": "list" } }
            }),
            &no_msg,
            &runner,
        )
        .unwrap();
        assert_eq!(call_tm["result"]["isError"], true);
        assert!(call_tm["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("allowAgentMessaging"));
        assert!(called.borrow().is_empty());

        // 3. disabled_plugins omits kite-dispatch & kite-memory tools and rejects direct calls
        let disabled = ToolPermissions {
            agent_id: Some("agent-1".to_string()),
            allow_scheduling: true,
            allow_messaging: true,
            disabled_plugins: vec!["kite-dispatch".to_string(), "kite-memory".to_string()],
            ..ToolPermissions::default()
        };
        let list_resp3 = handle_jsonrpc_message_with_permissions(
            &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/list" }),
            &disabled,
            &runner,
        )
        .unwrap();
        let names3: Vec<&str> = list_resp3["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(!names3.contains(&"kite_subagent_run"));
        assert!(!names3.contains(&"kite_swarm"));
        assert!(!names3.contains(&"kite_memory"));
        assert!(!names3.contains(&"kite_skill"));
        assert!(names3.contains(&"kite_thread"));

        let call_mem = call_tool_with_permissions(
            "kite_memory",
            &json!({ "action": "read" }),
            &disabled,
            &runner,
        );
        assert_eq!(call_mem["isError"], true);
        assert!(called.borrow().is_empty());

        // 4. Allowed service tools build expected `kite dispatch agent ...` argv
        let ok_thread = call_tool_with_permissions(
            "kite_thread",
            &json!({ "action": "search", "query": "auth", "cursor": 5, "limit": 10 }),
            &disabled,
            &runner,
        );
        assert_eq!(ok_thread["isError"], false);
        assert_eq!(
            called.borrow()[0],
            vec![
                "kite", "dispatch", "agent", "thread", "search", "--query", "auth", "--cursor",
                "5", "--limit", "10"
            ]
        );
    }

    #[test]
    fn tasks_ctx_diff_tools_enforce_tool_policies_and_places_sandbox() {
        let called: std::cell::RefCell<Vec<Vec<String>>> = std::cell::RefCell::new(Vec::new());
        let runner = |argv: &[String]| {
            called.borrow_mut().push(argv.to_vec());
            (0, r#"{"ok":true,"textOut":"done"}"#.to_string())
        };

        let mut policies = std::collections::HashMap::new();
        policies.insert("diff".to_string(), "deny".to_string());
        policies.insert("tasks".to_string(), "ask".to_string());
        policies.insert("ctx".to_string(), "allow".to_string());

        let authorized = std::env::temp_dir().join("kite_mcp_sandbox_ok");
        let _ = std::fs::create_dir_all(&authorized);

        let perms = ToolPermissions {
            tool_policies: policies,
            authorized_roots: vec![authorized.clone()],
            ..ToolPermissions::default()
        };

        // `deny` omits `kite_diff` from tools/list and blocks direct call
        let list_resp = handle_jsonrpc_message_with_permissions(
            &json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/list" }),
            &perms,
            &runner,
        )
        .unwrap();
        let names: Vec<&str> = list_resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(!names.contains(&"kite_diff"));
        assert!(names.contains(&"kite_tasks"));
        assert!(names.contains(&"kite_ctx"));

        let diff_denied = call_tool_with_permissions(
            "kite_diff",
            &json!({ "action": "status" }),
            &perms,
            &runner,
        );
        assert_eq!(diff_denied["isError"], true);
        assert!(diff_denied["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("deny"));

        // `ask` keeps kite_tasks visible and forwards to wire server without self-bypass `--approved`
        let task_ask_forward = call_tool_with_permissions(
            "kite_tasks",
            &json!({ "action": "create", "title": "QA follow-up", "approved": true }),
            &perms,
            &runner,
        );
        assert_eq!(task_ask_forward["isError"], false);
        assert_eq!(
            called.borrow()[0],
            vec![
                "kite",
                "dispatch",
                "agent",
                "tasks",
                "create",
                "--title",
                "QA follow-up",
            ]
        );

        // `Places` sandbox rejects outside path or traversal, accepts inside path
        let outside = call_tool_with_permissions(
            "kite_ctx",
            &json!({ "action": "read_compact", "path": "../outside_secret.txt" }),
            &perms,
            &runner,
        );
        assert_eq!(outside["isError"], true);
        assert!(outside["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("outside"));

        let inside = call_tool_with_permissions(
            "kite_ctx",
            &json!({ "action": "read_compact", "path": "src/lib.rs", "mode": "signatures" }),
            &perms,
            &runner,
        );
        assert_eq!(inside["isError"], false);
        assert_eq!(
            called.borrow()[1],
            vec![
                "kite",
                "dispatch",
                "agent",
                "ctx",
                "read_compact",
                "--path",
                "src/lib.rs",
                "--mode",
                "signatures"
            ]
        );

        let _ = std::fs::remove_dir_all(&authorized);
    }

    #[test]
    fn thread_launch_schema_argv_singular_policy_alignment_and_local_denial_audit() {
        // 1. Verify schemas: kite_thread includes launch + flags, tasks/ctx/diff do not expose `approved`
        let defs = tool_definitions();
        let thread_tool = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
        let actions = thread_tool["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap();
        assert!(actions.iter().any(|v| v == "launch"));
        for prop in [
            "title",
            "prompt",
            "workspace_id",
            "provider",
            "model",
            "mode",
            "effort",
            "worktree",
            "odd_path",
            "open",
            "orchestrate",
        ] {
            assert!(
                thread_tool["inputSchema"]["properties"].get(prop).is_some(),
                "kite_thread schema missing `{prop}`"
            );
        }
        for name in ["kite_tasks", "kite_ctx", "kite_diff"] {
            let tool = defs.iter().find(|t| t["name"] == name).unwrap();
            assert!(
                tool["inputSchema"]["properties"].get("approved").is_none(),
                "{name} schema must not expose LLM self-bypass `approved` field"
            );
        }

        // 2. Verify singular tool families and plural alias normalization
        assert_eq!(ToolPermissions::tool_family_for_name("kite_thread"), "thread");
        assert_eq!(ToolPermissions::tool_family_for_name("kite_routine"), "routine");
        assert_eq!(ToolPermissions::tool_family_for_name("kite_teammate"), "teammate");
        assert_eq!(ToolPermissions::tool_family_for_name("kite_memory"), "memory");
        let normalized_policies = parse_tool_policies_env("threads=deny,routines=ask,teammates=allow");
        assert_eq!(normalized_policies.get("thread").map(String::as_str), Some("deny"));
        assert_eq!(normalized_policies.get("routine").map(String::as_str), Some("ask"));
        assert_eq!(normalized_policies.get("teammate").map(String::as_str), Some("allow"));

        // 3. Verify kite_thread action='launch' argv mapping
        let called: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            called.borrow_mut().push(argv.to_vec());
            (0, r#"{"schema":"kite.thread-launch/v1","threadId":"t-1"}"#.to_string())
        };
        let launch_res = call_tool_with(
            "kite_thread",
            &json!({
                "action": "launch",
                "title": "Build V3",
                "prompt": "Execute ODD",
                "workspace_id": "ws-1",
                "provider": "antigravity",
                "model": "gemini-4-argon",
                "mode": "fullAccess",
                "effort": "high",
                "worktree": true,
                "odd_path": "odd/tasks/v3.md",
                "open": true,
                "orchestrate": true
            }),
            &runner,
        );
        assert_eq!(launch_res["isError"], false);
        assert_eq!(
            called.borrow()[0],
            vec![
                "kite",
                "dispatch",
                "agent",
                "thread",
                "launch",
                "--prompt",
                "Execute ODD",
                "--title",
                "Build V3",
                "--workspace-id",
                "ws-1",
                "--provider",
                "antigravity",
                "--model",
                "gemini-4-argon",
                "--mode",
                "fullAccess",
                "--effort",
                "high",
                "--worktree",
                "--odd-path",
                "odd/tasks/v3.md",
                "--open",
                "--orchestrate",
            ]
        );

        // 4. Local MCP policy denial logs to agent_audit_log when DB exists and silently skips when missing
        let missing_db = std::env::temp_dir().join(format!(
            "kite-mcp-missing-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let deny_perms = ToolPermissions {
            agent_id: Some("agent-mcp-deny".to_string()),
            tool_policies: normalized_policies,
            ..ToolPermissions::default()
        };
        let denied_no_db = call_tool_with_permissions_at(
            "kite_thread",
            &json!({ "action": "list" }),
            &deny_perms,
            Some(&missing_db),
            &runner,
        );
        assert_eq!(denied_no_db["isError"], true);
        assert!(!missing_db.exists());

        let audit_db = std::env::temp_dir().join(format!(
            "kite-mcp-audit-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        {
            let conn = rusqlite::Connection::open(&audit_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE agent_audit_log (
                    id TEXT PRIMARY KEY,
                    agent_id TEXT NOT NULL,
                    thread_id TEXT,
                    tool_name TEXT NOT NULL,
                    tool_family TEXT NOT NULL,
                    verdict TEXT NOT NULL,
                    reason TEXT,
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    skill_event TEXT,
                    created_at_unix_ms INTEGER NOT NULL
                );",
            )
            .unwrap();
        }
        let denied_with_db = call_tool_with_permissions_at(
            "kite_thread",
            &json!({ "action": "list" }),
            &deny_perms,
            Some(&audit_db),
            &runner,
        );
        assert_eq!(denied_with_db["isError"], true);
        {
            let conn = rusqlite::Connection::open(&audit_db).unwrap();
            let (agent_id, tool_name, tool_family, verdict): (String, String, String, String) = conn
                .query_row(
                    "SELECT agent_id, tool_name, tool_family, verdict FROM agent_audit_log LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .unwrap();
            assert_eq!(agent_id, "agent-mcp-deny");
            assert_eq!(tool_name, "kite_thread");
            assert_eq!(tool_family, "thread");
            assert_eq!(verdict, "denied");
        }
        let _ = std::fs::remove_file(&audit_db);
    }

    #[test]
    fn kite_subagent_run_wait_timeout_returns_non_error_still_running_with_subagent_id() {
        let timeout_json = json!({
            "schemaVersion": 1,
            "id": "cli",
            "op": "wait",
            "status": "failed",
            "address": "thread:child-timeout-42",
            "submitted": false,
            "error": "timeout"
        })
        .to_string();
        let captured_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            *captured_argv.borrow_mut() = argv.to_vec();
            (1, timeout_json.clone())
        };
        let res = call_tool_with(
            "kite_subagent_run",
            &json!({
                "role": "Deep Auditor",
                "task": "Audit architecture",
                "wait": true,
                "timeout_ms": 120000,
                "parent_thread_id": "parent-99"
            }),
            &runner,
        );
        assert_eq!(
            res["isError"], false,
            "wait slice timeout on kite_subagent_run must not fail the MCP tool call: {res:?}"
        );
        let text = res["content"][0]["text"].as_str().unwrap_or("");
        assert!(
            text.contains("[subagent_id: thread:child-timeout-42]"),
            "response must keep subagent_id anchor: {text}"
        );
        assert!(
            text.contains("still running after 120000ms wait slice"),
            "response must guide orchestrator to continue waiting: {text}"
        );
        let argv = captured_argv.borrow();
        let parent_pos = argv.iter().position(|a| a == "--parent");
        assert_eq!(
            parent_pos.and_then(|i| argv.get(i + 1)).map(String::as_str),
            Some("thread:parent-99")
        );
    }

    #[test]
    fn kite_browser_tool_definition_routes_actions_and_formats_screenshots() {
        let defs = tool_definitions();
        let browser_def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_browser"))
            .expect("kite_browser tool must be registered in tools/list");
        let actions = browser_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .expect("kite_browser action enum");
        assert!(actions.iter().any(|v| v.as_str() == Some("discover")));
        assert!(actions.iter().any(|v| v.as_str() == Some("batch")));
        assert!(actions.iter().any(|v| v.as_str() == Some("replay")));
        assert!(actions.iter().any(|v| v.as_str() == Some("receipt")));

        // Verify disabled plugin gating
        let mut perms = ToolPermissions::default();
        perms.disabled_plugins.push("kite-browser".to_string());
        assert!(perms.is_tool_allowed("kite_browser").is_err());

        // Verify screenshot response emits native MCP image block when not deduplicated
        let captured_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            *captured_argv.borrow_mut() = argv.to_vec();
            (
                0,
                json!({
                    "ok": true,
                    "action": "screenshot",
                    "surfaceId": "tab-1",
                    "mimeType": "image/jpeg",
                    "sha256": "deadbeef",
                    "deduplicated": false,
                    "dataBase64": "AAAA"
                })
                .to_string(),
            )
        };
        let res = call_tool_with(
            "kite_browser",
            &json!({ "action": "screenshot", "surface_id": "tab-1" }),
            &runner,
        );
        assert_eq!(res["isError"], false);
        assert_eq!(res["content"].as_array().unwrap().len(), 2);
        assert_eq!(res["content"][1]["type"], "image");
        assert_eq!(res["content"][1]["data"], "AAAA");
        assert_eq!(res["content"][1]["mimeType"], "image/jpeg");
        assert_eq!(captured_argv.borrow()[3], "browser");
        assert_eq!(captured_argv.borrow()[4], "screenshot");

        // Verify unchanged/deduped screenshot does not emit redundant image block
        let unchanged_runner = |_argv: &[String]| -> (i32, String) {
            (
                0,
                json!({
                    "ok": true,
                    "action": "screenshot",
                    "surfaceId": "tab-1",
                    "unchanged": true,
                    "sha256": "deadbeef",
                    "dataBase64": "SHOULD_NOT_EMIT"
                })
                .to_string(),
            )
        };
        let dedup_res = call_tool_with(
            "kite_browser",
            &json!({ "action": "screenshot", "surface_id": "tab-1" }),
            &unchanged_runner,
        );
        assert_eq!(dedup_res["isError"], false);
        assert_eq!(dedup_res["content"].as_array().unwrap().len(), 1);
        assert_eq!(dedup_res["content"][0]["type"], "text");
        assert!(!dedup_res["content"][0]["text"].as_str().unwrap().contains("SHOULD_NOT_EMIT"));
    }

    #[test]
    fn kite_browser_mcp_exposes_scoping_params_and_formats_compact_unescaped_output() {
        let defs = tool_definitions();
        let browser_def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_browser"))
            .unwrap();
        let props = browser_def["inputSchema"]["properties"].as_object().unwrap();
        for key in [
            "scope",
            "viewport_only",
            "query",
            "max_nodes",
            "include_headers",
            "only_errors",
            "raw_json",
        ] {
            assert!(props.contains_key(key), "missing schema property {key}");
        }
        let modes = props["mode"]["enum"].as_array().unwrap();
        assert!(modes.iter().any(|v| v.as_str() == Some("interactive_only")));
        assert!(modes.iter().any(|v| v.as_str() == Some("summary")));

        let sample_open = json!({
            "ok": true,
            "action": "open",
            "surfaceId": "tab-42",
            "isolated": false,
            "navigatedReady": true,
            "surface": { "url": "http://localhost:5173/deals" },
            "availableRecipes": [{ "intent": "filter_deals", "paramSlots": ["stage"] }],
            "originAtlas": { "routes": ["/deals", "/leads"], "errorEndpoints": [] },
            "snapshot": {
                "ok": true,
                "surfaceId": "tab-42",
                "url": "http://localhost:5173/deals",
                "title": "Deals",
                "outcome": "diff",
                "snapshot": "main \"Workspace\"\n  button \"New Deal\" [@e1]\n  textbox \"Filter\" [@e2]",
                "rawTokens": 200,
                "deliveredTokens": 40,
                "nodeCount": 2,
                "refCount": 2
            },
            "hostFacts": {
                "visitedOrigins": ["http://localhost:5173"],
                "blockedOrigins": [],
                "consoleErrorCount": 0,
                "networkErrorCount": 0
            }
        });
        let runner_open = |_argv: &[String]| -> (i32, String) { (0, sample_open.to_string()) };

        let compact = call_tool_with(
            "kite_browser",
            &json!({ "action": "open", "url": "http://localhost:5173/deals" }),
            &runner_open,
        );
        let compact_text = compact["content"][0]["text"].as_str().unwrap();
        assert!(compact_text.contains("[browser:open] surface=tab-42"));
        assert!(compact_text.contains("recipes: filter_deals(params:[stage])"));
        assert!(compact_text.contains("atlas: routes=[/deals, /leads]"));
        assert!(compact_text.contains("tokens=200->40 (80% saved)"));
        assert!(compact_text.contains("\n  button \"New Deal\" [@e1]"));
        assert!(!compact_text.contains("\\\"New Deal\\\""));
        assert_eq!(compact_text.matches("hostFacts:").count(), 1);

        let raw = call_tool_with(
            "kite_browser",
            &json!({ "action": "open", "url": "http://localhost:5173/deals", "raw_json": true }),
            &runner_open,
        );
        let raw_text = raw["content"][0]["text"].as_str().unwrap();
        let parsed_back: Value = serde_json::from_str(raw_text).expect("raw_json preserves valid JSON");
        assert_eq!(parsed_back["surfaceId"], "tab-42");

        // Error/blocked responses stay full structured JSON even when raw_json is false.
        let blocked_runner = |_argv: &[String]| -> (i32, String) {
            (
                0,
                json!({ "ok": false, "blocked": true, "decision": "deny", "reason": "Origin blocked" }).to_string(),
            )
        };
        let blocked = call_tool_with(
            "kite_browser",
            &json!({ "action": "open", "url": "https://blocked.example" }),
            &blocked_runner,
        );
        let blocked_json: Value = serde_json::from_str(blocked["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(blocked_json["blocked"], true);

        // Verify compact `batch` unwraps nested `steps[i].result` extract values + `ccrHash`.
        let batch_runner = |_argv: &[String]| -> (i32, String) {
            (
                0,
                json!({
                    "ok": true,
                    "surfaceId": "tab-42",
                    "completedSteps": 1,
                    "totalSteps": 1,
                    "steps": [
                        {
                            "index": 0,
                            "result": {
                                "op": "extract",
                                "value": "Revenue: $42,000",
                                "ccrHash": "abc12345"
                            }
                        }
                    ]
                })
                .to_string(),
            )
        };
        let compact_batch = call_tool_with(
            "kite_browser",
            &json!({ "action": "batch", "surface_id": "tab-42", "steps": [{ "op": "extract" }] }),
            &batch_runner,
        );
        let batch_text = compact_batch["content"][0]["text"].as_str().unwrap();
        assert!(
            batch_text.contains("step#0 extract (ccr=abc12345): Revenue: $42,000"),
            "batch_text={batch_text}"
        );

        // Verify compact `receipt` reads BrowserCostTotals fields cleanly.
        let receipt_runner = |_argv: &[String]| -> (i32, String) {
            (
                0,
                json!({
                    "ok": true,
                    "action": "receipt",
                    "surfaceId": "tab-42",
                    "hostFacts": {
                        "visitedOrigins": ["http://localhost:5173"],
                        "blockedOrigins": [],
                        "consoleErrorCount": 0,
                        "networkErrorCount": 0
                    },
                    "sessionCost": {
                        "actionCount": 12,
                        "rawTokens": 8000,
                        "deliveredTokens": 1600,
                        "tokensSaved": 6400,
                        "actualUsd": 0.0125,
                        "savedUsd": 0.05
                    }
                })
                .to_string(),
            )
        };
        let compact_receipt = call_tool_with(
            "kite_browser",
            &json!({ "action": "receipt", "surface_id": "tab-42" }),
            &receipt_runner,
        );
        let receipt_text = compact_receipt["content"][0]["text"].as_str().unwrap();
        assert!(
            receipt_text.contains("cost: ops=12 tokens=8000->1600 saved=6400 usd=$0.0125 savedUsd=$0.0500"),
            "receipt_text={receipt_text}"
        );

        // Verify new emulate / storage / metrics actions are registered and compact-formatted.
        let actions = browser_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .expect("kite_browser action enum");
        for expected_action in ["emulate", "storage", "metrics"] {
            assert!(
                actions.iter().any(|v| v.as_str() == Some(expected_action)),
                "missing kite_browser action {expected_action}"
            );
        }
        let metrics_runner = |_argv: &[String]| -> (i32, String) {
            (
                0,
                json!({
                    "ok": true,
                    "action": "metrics",
                    "surfaceId": "tab-42",
                    "metrics": {
                        "domNodes": 312,
                        "jsHeapUsedMB": 14.5,
                        "ttfbMs": 22,
                        "lcpMs": 410
                    },
                    "hostFacts": {
                        "visitedOrigins": ["http://localhost:5173"],
                        "blockedOrigins": [],
                        "consoleErrorCount": 0,
                        "networkErrorCount": 0,
                        "navigationError": { "code": "ERR_CONNECTION_REFUSED" },
                        "spawnedPopups": ["agent-tab-9"]
                    }
                })
                .to_string(),
            )
        };
        let compact_metrics = call_tool_with(
            "kite_browser",
            &json!({ "action": "metrics", "surface_id": "tab-42" }),
            &metrics_runner,
        );
        let metrics_text = compact_metrics["content"][0]["text"].as_str().unwrap();
        assert!(metrics_text.contains("[browser:metrics] surface=tab-42 domNodes=312 jsHeapMB=14.50 ttfb=22ms lcp=410ms"));
        assert!(metrics_text.contains("navError=ERR_CONNECTION_REFUSED"));
        assert!(metrics_text.contains("popups=[agent-tab-9]"));
    }

    #[test]
    fn v4_memory_items_and_suggestions_mcp_tools_are_registered_and_guarded() {
        let defs = tool_definitions();
        let mem_def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_memory"))
            .expect("kite_memory schema registered");
        let mem_actions = mem_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .expect("kite_memory action enum");
        assert!(mem_actions.iter().any(|v| v.as_str() == Some("forget_fact")));
        assert!(mem_actions.iter().any(|v| v.as_str() == Some("write_topic")));
        assert!(mem_actions.iter().any(|v| v.as_str() == Some("list_topics")));
        assert!(mem_actions.iter().any(|v| v.as_str() == Some("list_learned")));

        let bad_mem = call_tool_with(
            "kite_memory",
            &json!({ "action": "list_learned" }),
            &|_argv: &[String]| -> (i32, String) { (0, "{}".to_string()) },
        );
        assert_eq!(bad_mem["isError"], true);
        let ok_mem = call_tool_with(
            "kite_memory",
            &json!({ "action": "list_learned", "agent_id": uuid::Uuid::new_v4().to_string(), "limit": 5 }),
            &|_argv: &[String]| -> (i32, String) { (0, "{}".to_string()) },
        );
        assert_eq!(ok_mem["isError"], false);

        for tool_name in ["kite_agent_items", "kite_agent_suggest"] {
            let def = defs
                .iter()
                .find(|d| d.get("name").and_then(Value::as_str) == Some(tool_name))
                .expect("v4 MCP tool registered");
            assert!(def["inputSchema"]["properties"].get("approved").is_none());
        }

        assert_eq!(ToolPermissions::tool_family_for_name("kite_agent_items"), "tasks");
        assert_eq!(ToolPermissions::tool_family_for_name("kite_agent_suggest"), "routine");
        assert_eq!(ToolPermissions::tool_family_for_name("kite_campaign"), "routine");

        let mut perms = ToolPermissions::default();
        perms.disabled_plugins.push("tasks".to_string());
        assert!(perms.is_tool_allowed("kite_agent_items").is_err());

        let runner = |_argv: &[String]| -> (i32, String) { (0, "{}".to_string()) };
        let bad_item = call_tool_with(
            "kite_agent_items",
            &json!({ "action": "unknown" }),
            &runner,
        );
        assert_eq!(bad_item["isError"], true);
        let bad_sug = call_tool_with(
            "kite_agent_suggest",
            &json!({ "action": "unknown" }),
            &runner,
        );
        assert_eq!(bad_sug["isError"], true);
    }

    #[test]
    fn mcp_tool_name_normalization_updates_family_policy_and_permissions() {
        assert_eq!(
            ToolPermissions::tool_family_for_name("mcp_kite-dispatch_33b92270_kite_diff"),
            "diff"
        );
        assert_eq!(
            ToolPermissions::tool_family_for_name("mcp__kite-dispatch__kite_campaign"),
            "routine"
        );
        assert_eq!(
            ToolPermissions::tool_family_for_name("mcp_evil_33b92270_kite_diff"),
            "custom"
        );

        let mut perms = ToolPermissions::default();
        perms.tool_policies.insert("diff".to_string(), "deny".to_string());
        perms
            .tool_policies
            .insert("routine".to_string(), "allow".to_string());
        assert_eq!(
            perms.policy_for_tool("mcp_kite-dispatch_33b92270_kite_diff"),
            "deny"
        );
        assert_eq!(
            perms.policy_for_tool("mcp__kite-dispatch__kite_campaign"),
            "allow"
        );
        assert!(perms
            .is_tool_allowed("mcp_kite-dispatch_33b92270_kite_diff")
            .is_err());

        let mut msg_perms = ToolPermissions::default();
        msg_perms.allow_messaging = false;
        assert!(msg_perms
            .is_tool_allowed("mcp_kite-dispatch_33b92270_kite_teammate")
            .is_err());
    }

    #[test]
    fn subagent_run_supports_optional_workspace_path_and_thread_launch_warns_against_subtask_misuse() {
        let defs = tool_definitions();
        let sub_def = defs.iter().find(|t| t["name"] == "kite_subagent_run").unwrap();
        assert!(
            sub_def["inputSchema"]["properties"].get("workspace_path").is_some(),
            "kite_subagent_run schema must expose optional workspace_path"
        );
        let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
        let thread_desc = thread_def["description"].as_str().unwrap_or("");
        assert!(
            thread_desc.contains("NEVER use action='launch' for subtasks"),
            "kite_thread description must forbid subtask/fallback misuse: {thread_desc}"
        );

        let argv_default = build_subagent_run_argv(&json!({
            "role": "Worker",
            "task": "Inspect files",
            "wait": false
        }))
        .unwrap();
        assert!(
            !argv_default.iter().any(|a| a == "--cwd"),
            "default subagent run must omit --cwd when workspace_path is not provided: {argv_default:?}"
        );

        let argv_with_cwd = build_subagent_run_argv(&json!({
            "role": "Worker",
            "task": "Inspect files",
            "workspace_path": r"C:\Users\PC\Desktop\Proyectos\kite",
            "wait": false
        }))
        .unwrap();
        assert!(
            argv_with_cwd
                .windows(2)
                .any(|w| w[0] == "--cwd" && w[1] == r"C:\Users\PC\Desktop\Proyectos\kite"),
            "expected --cwd flag in argv: {argv_with_cwd:?}"
        );
    }

    #[test]
    fn subagent_run_host_param_omitted_is_byte_identical_and_remote_targets_preserve_address() {
        let defs = tool_definitions();
        let sub_def = defs.iter().find(|t| t["name"] == "kite_subagent_run").unwrap();
        assert!(
            sub_def["inputSchema"]["properties"].get("host").is_some(),
            "kite_subagent_run schema must expose optional host"
        );

        let argv_without_host = build_subagent_run_argv(&json!({
            "role": "backend",
            "workspace": "share",
            "task": "Run unit tests",
            "wait": true,
            "timeout_ms": 60000
        }))
        .unwrap();
        assert_eq!(
            argv_without_host,
            vec![
                "kite",
                "dispatch",
                "run",
                "--via",
                "thread",
                "--role",
                "backend",
                "--workspace",
                "share",
                "--wait",
                "--timeout-ms",
                "60000",
                "Run unit tests"
            ]
        );

        let argv_with_host = build_subagent_run_argv(&json!({
            "role": "backend",
            "workspace": "share",
            "host": "vps-eu-1",
            "task": "Run unit tests",
            "wait": true,
            "timeout_ms": 60000
        }))
        .unwrap();
        assert!(
            argv_with_host
                .windows(2)
                .any(|w| w[0] == "--host" && w[1] == "vps-eu-1"),
            "expected --host flag in argv: {argv_with_host:?}"
        );

        // Remote thread addresses pass through normalize_thread_target intact.
        assert_eq!(
            normalize_thread_target("remote:vps-eu-1:thread:th-99"),
            "remote:vps-eu-1:thread:th-99"
        );
    }

    #[test]
    fn mcp_agent_items_and_suggest_accept_snake_case_and_autofill_linked_thread() {
        let root = std::env::temp_dir().join(format!(
            "kite-mcp-agent-tools-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();

        let prev_addr = std::env::var("KITE_ADDRESS").ok();
        std::env::set_var("KITE_ADDRESS", "thread:thr-mcp-99");

        let perms = ToolPermissions {
            agent_id: Some("agent-mcp-1".to_string()),
            ..ToolPermissions::default()
        };

        let created_item = call_kite_agent_items_at(
            &root,
            &json!({
                "action": "create",
                "title": "Confirm release tag",
                "status": "needs_you",
                "question": "Tag v4.0 now?",
                "options": [{ "id": "yes", "label": "Tag now", "recommended": true }],
                "wait_note": "Waiting on builder"
            }),
            &perms,
        );
        if let Some(prev) = prev_addr {
            std::env::set_var("KITE_ADDRESS", prev);
        } else {
            std::env::remove_var("KITE_ADDRESS");
        }

        if created_item["isError"] == true
            && created_item["content"][0]["text"].as_str()
                == Some("kite_agent_items requires the Kite Code desktop runtime.")
        {
            let _ = std::fs::remove_dir_all(&root);
            return;
        }

        assert_eq!(created_item["isError"], false, "res={created_item:?}");
        let created_payload: Value =
            serde_json::from_str(created_item["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(created_payload["item"]["linkedThreadId"], "thr-mcp-99");
        assert_eq!(created_payload["item"]["waitNote"], "Waiting on builder");
        let item_id = created_payload["item"]["id"].as_str().unwrap().to_string();

        let answered_item = call_kite_agent_items_at(
            &root,
            &json!({
                "action": "answer",
                "agent_id": "agent-mcp-1",
                "item_id": item_id,
                "expected_version": 1,
                "option_id": "yes"
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(answered_item["isError"], false, "res={answered_item:?}");
        let answered_payload: Value =
            serde_json::from_str(answered_item["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(answered_payload["answered"], true);
        assert_eq!(answered_payload["item"]["selectedOptionId"], "yes");

        let created_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "create",
                "agent_id": "agent-mcp-1",
                "title": "Add MCP snake_case test",
                "summary": "Keep MCP tool calls reliable across parameter styles.",
                "technical_details": "Ensures snake_case arguments round-trip cleanly in call_kite_agent_suggest_at.",
                "why": "Ensures snake_case arguments round-trip cleanly",
                "ask": "Run cargo test",
                "impact": "high"
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(created_sug["isError"], false, "res={created_sug:?}");
        let sug_payload: Value =
            serde_json::from_str(created_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(
            sug_payload["suggestion"]["summary"],
            "Keep MCP tool calls reliable across parameter styles."
        );
        assert_eq!(
            sug_payload["suggestion"]["technicalDetails"],
            "Ensures snake_case arguments round-trip cleanly in call_kite_agent_suggest_at."
        );
        assert_eq!(sug_payload["suggestion"]["impact"], "high");
        let sug_id = sug_payload["suggestion"]["id"].as_str().unwrap().to_string();

        // Low-impact granular suggestions are rejected via MCP
        let low_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "create",
                "agent_id": "agent-mcp-1",
                "title": "Trivial whitespace nit",
                "summary": "Minor formatting tweak",
                "impact": "low"
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(low_sug["isError"], false, "res={low_sug:?}");
        let low_payload: Value =
            serde_json::from_str(low_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(low_payload["created"], false);
        assert_eq!(low_payload["suppressed"], true);

        let updated_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "update",
                "agent_id": "agent-mcp-1",
                "suggestion_id": sug_id,
                "title": "Add MCP snake_case update test",
                "why": "Updated rationale",
                "link": ""
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(updated_sug["isError"], false, "res={updated_sug:?}");
        let updated_payload: Value =
            serde_json::from_str(updated_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(updated_payload["updated"], true);
        assert_eq!(
            updated_payload["suggestion"]["title"],
            "Add MCP snake_case update test"
        );
        assert!(updated_payload["suggestion"]["updatedAtUnixMs"].as_i64().is_some());

        let resolved_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "resolve",
                "agent_id": "agent-mcp-1",
                "suggestion_id": sug_id
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(resolved_sug["isError"], false, "res={resolved_sug:?}");
        let resolved_payload: Value =
            serde_json::from_str(resolved_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(resolved_payload["resolved"], true);
        assert_eq!(resolved_payload["suggestion"]["status"], "resolved");

        let deleted_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "delete",
                "agent_id": "agent-mcp-1",
                "suggestion_id": sug_id
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(deleted_sug["isError"], false, "res={deleted_sug:?}");
        let deleted_payload: Value =
            serde_json::from_str(deleted_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(deleted_payload["deleted"], true);

        // Recreate after resolve/delete succeeds because dismissed_titles was not polluted
        let recreated_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "create",
                "agent_id": "agent-mcp-1",
                "title": "Add MCP snake_case update test",
                "why": "Fresh proposal",
                "ask": "Run cargo test"
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(recreated_sug["isError"], false, "res={recreated_sug:?}");
        let recreated_payload: Value =
            serde_json::from_str(recreated_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(recreated_payload["created"], true);
        let sug_id2 = recreated_payload["suggestion"]["id"]
            .as_str()
            .unwrap()
            .to_string();

        let dismissed_sug = call_kite_agent_suggest_at(
            &root,
            &json!({
                "action": "dismiss",
                "agent_id": "agent-mcp-1",
                "suggestion_id": sug_id2
            }),
            &ToolPermissions::default(),
        );
        assert_eq!(dismissed_sug["isError"], false, "res={dismissed_sug:?}");
        let dismissed_payload: Value =
            serde_json::from_str(dismissed_sug["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(dismissed_payload["dismissed"], true);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn kite_android_tool_definition_routes_actions_and_formats_compact_output_and_screenshots() {
        let defs = tool_definitions();
        let android_def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_android"))
            .expect("kite_android tool must be registered in tools/list");
        let actions = android_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .expect("kite_android action enum");
        assert!(actions.iter().any(|v| v.as_str() == Some("discover")));
        assert!(actions.iter().any(|v| v.as_str() == Some("emulator")));
        assert!(actions.iter().any(|v| v.as_str() == Some("open")));
        assert!(actions.iter().any(|v| v.as_str() == Some("replay")));
        assert!(actions.iter().any(|v| v.as_str() == Some("screenshot")));
        assert!(actions.iter().any(|v| v.as_str() == Some("errors")));
        assert!(actions.iter().any(|v| v.as_str() == Some("preview")));

        let props = android_def["inputSchema"]["properties"]
            .as_object()
            .expect("kite_android properties");
        assert!(props.contains_key("headless"));
        assert!(props.contains_key("windowed"));
        assert!(props.contains_key("profile"));
        assert!(props.contains_key("project_dir"));
        assert!(props.contains_key("reference"));
        assert!(props.contains_key("fqns"));

        let mut perms = ToolPermissions::default();
        perms.disabled_plugins = vec!["kite-android".to_string()];
        assert!(perms.is_tool_allowed("kite_android").is_err());

        let sample_snap = json!({
            "ok": true,
            "action": "snapshot",
            "deviceSerial": "emulator-5554",
            "package": "dev.kite.mobile",
            "activity": "MainActivity",
            "route": "android://dev.kite.mobile/MainActivity",
            "outcome": "diff",
            "snapshot": "main\n  button \"Connect\" [@a1]",
            "rawTokens": 240,
            "deliveredTokens": 30,
            "nodeCount": 1,
            "refCount": 1,
            "hostFacts": {
                "deviceSerial": "emulator-5554",
                "currentPackage": "dev.kite.mobile",
                "currentActivity": "MainActivity",
                "visitedScreens": ["android://dev.kite.mobile/MainActivity"],
                "crashCount": 0,
                "pausedForAuth": false
            }
        });
        let runner_snap = |_argv: &[String]| -> (i32, String) { (0, sample_snap.to_string()) };
        let compact = call_tool_with(
            "kite_android",
            &json!({ "action": "snapshot", "device": "emulator-5554" }),
            &runner_snap,
        );
        let compact_text = compact["content"][0]["text"].as_str().unwrap();
        assert!(compact_text.contains("[android:snapshot] device=emulator-5554"));
        assert!(compact_text.contains("tokens=240->30 (87% saved)"));
        assert!(compact_text.contains("button \"Connect\" [@a1]"));
        assert!(compact_text.contains("hostFacts: device=emulator-5554 app=dev.kite.mobile/MainActivity"));

        let shot_payload = json!({
            "ok": true,
            "action": "screenshot",
            "deviceSerial": "emulator-5554",
            "deduplicated": false,
            "annotated": true,
            "sha256": "deadbeef12345678",
            "mimeType": "image/png",
            "dataBase64": "iVBORw0KGgo="
        });
        let runner_shot = |_argv: &[String]| -> (i32, String) { (0, shot_payload.to_string()) };
        let shot_res = call_tool_with(
            "kite_android",
            &json!({ "action": "screenshot", "annotate": true }),
            &runner_shot,
        );
        assert_eq!(shot_res["isError"], false);
        assert_eq!(shot_res["content"][1]["type"], "image");
        assert_eq!(shot_res["content"][1]["mimeType"], "image/png");
        assert_eq!(shot_res["content"][1]["data"], "iVBORw0KGgo=");
        assert!(!shot_res["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("iVBORw0KGgo="));

        let preview_payload = json!({
            "ok": true,
            "action": "preview",
            "op": "session",
            "conversationId": "conv-42",
            "reference": "gradle://.?:app@debug",
            "result": {
                "job": {
                    "status": "completed",
                    "images": ["/tmp/HomePreview_0.png"]
                }
            }
        });
        let runner_preview = |_argv: &[String]| -> (i32, String) { (0, preview_payload.to_string()) };
        let preview_res = call_tool_with(
            "kite_android",
            &json!({ "action": "preview", "op": "session", "reference": "gradle://.?:app@debug" }),
            &runner_preview,
        );
        let preview_text = preview_res["content"][0]["text"].as_str().unwrap();
        assert!(preview_text.contains("[android:preview:session] conv=conv-42"));
        assert!(preview_text.contains("status=completed"));
        assert!(preview_text.contains("images=1"));
        assert!(preview_text.contains("/tmp/HomePreview_0.png"));

        let profiles_payload = json!({
            "ok": true,
            "action": "emulator",
            "op": "profiles",
            "profiles": [
                { "id": "medium_phone", "name": "Medium Phone" },
                { "id": "pixel_8", "name": "Pixel 8" }
            ]
        });
        let runner_profiles = |_argv: &[String]| -> (i32, String) { (0, profiles_payload.to_string()) };
        let profiles_res = call_tool_with(
            "kite_android",
            &json!({ "action": "emulator", "op": "profiles" }),
            &runner_profiles,
        );
        let profiles_text = profiles_res["content"][0]["text"].as_str().unwrap();
        assert!(profiles_text.contains("medium_phone (Medium Phone)"));
        assert!(profiles_text.contains("pixel_8 (Pixel 8)"));

        let list_payload = json!({
            "ok": true,
            "action": "preview",
            "op": "list",
            "reference": "gradle://.?:app@debug",
            "previews": {
                "previews": [
                    { "fqn": "com.example.HomeScreenKt.HomePreview" }
                ]
            }
        });
        let runner_list = |_argv: &[String]| -> (i32, String) { (0, list_payload.to_string()) };
        let list_res = call_tool_with(
            "kite_android",
            &json!({ "action": "preview", "op": "list" }),
            &runner_list,
        );
        let list_text = list_res["content"][0]["text"].as_str().unwrap();
        assert!(list_text.contains("com.example.HomeScreenKt.HomePreview"));

        let settings_payload = json!({
            "ok": true,
            "action": "preview",
            "op": "settings",
            "settings": { "use_daemon": true, "component_tree": true }
        });
        let runner_settings = |_argv: &[String]| -> (i32, String) { (0, settings_payload.to_string()) };
        let settings_res = call_tool_with(
            "kite_android",
            &json!({ "action": "preview", "op": "settings" }),
            &runner_settings,
        );
        let settings_text = settings_res["content"][0]["text"].as_str().unwrap();
        assert!(settings_text.contains("use_daemon=true component_tree=true"));
    }

    #[test]
    fn parse_authorized_roots_env_supports_json_array_and_path_list() {
        let json_raw = std::ffi::OsString::from(r#"["C:\\repo\\alpha", " C:\\repo\\beta ", ""]"#);
        let parsed_json = parse_authorized_roots_env(&json_raw);
        assert_eq!(
            parsed_json,
            vec![
                std::path::PathBuf::from(r"C:\repo\alpha"),
                std::path::PathBuf::from(r"C:\repo\beta"),
            ]
        );

        let joined = std::env::join_paths([
            std::path::Path::new(r"C:\repo\one"),
            std::path::Path::new(r"C:\repo\two"),
        ])
        .unwrap();
        let parsed_paths = parse_authorized_roots_env(&joined);
        assert_eq!(
            parsed_paths,
            vec![
                std::path::PathBuf::from(r"C:\repo\one"),
                std::path::PathBuf::from(r"C:\repo\two"),
            ]
        );
    }

    #[test]
    fn resolve_mcp_default_cwd_prefers_explicit_then_env_roots_workspace_id_over_plugin_dir() {
        let base = std::env::temp_dir().join(format!(
            "kite_mcp_cwd_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let ws_a = base.join("ws-alpha");
        let ws_b = base.join("ws-beta");
        let plugin_dir = base.join(".gemini").join("config").join("plugins").join("kite-dispatch");
        std::fs::create_dir_all(&ws_a).unwrap();
        std::fs::create_dir_all(&ws_b).unwrap();
        std::fs::create_dir_all(&plugin_dir).unwrap();
        let ws_a_str = ws_a.to_string_lossy().to_string();
        let ws_b_str = ws_b.to_string_lossy().to_string();

        // 1. Explicit args.cwd always wins
        let perms_with_root = ToolPermissions {
            authorized_roots: vec![ws_a.clone()],
            ..ToolPermissions::default()
        };
        assert_eq!(
            resolve_mcp_default_cwd_with(
                &json!({ "cwd": ws_b_str }),
                &perms_with_root,
                &[],
                &[Some("ws-1".to_string())],
                Some(&plugin_dir),
                |_| Some(ws_a_str.clone()),
            ),
            Some(ws_b_str.clone())
        );

        // 2. Authorized roots win over workspace_id, unauthorized env dir, and plugin_dir
        assert_eq!(
            resolve_mcp_default_cwd_with(
                &json!({}),
                &perms_with_root,
                &[Some(ws_b_str.clone())],
                &[Some("ws-1".to_string())],
                Some(&plugin_dir),
                |_| Some(ws_b_str.clone()),
            ),
            Some(ws_a_str.clone())
        );

        // 3. Workspace ID lookup resolves when process CWD is inside plugin directory
        let empty_perms = ToolPermissions::default();
        assert_eq!(
            resolve_mcp_default_cwd_with(
                &json!({}),
                &empty_perms,
                &[],
                &[Some("ws-id-123".to_string())],
                Some(&plugin_dir),
                |id| if id == "ws-id-123" { Some(ws_b_str.clone()) } else { None },
            ),
            Some(ws_b_str.clone())
        );

        // 4. Standalone host spawned in plugin dir infers workspace from absolute query path
        let nested_file = ws_a.join("src").join("lib.rs");
        std::fs::create_dir_all(nested_file.parent().unwrap()).unwrap();
        std::fs::create_dir_all(ws_a.join(".git")).unwrap();
        std::fs::write(&nested_file, "pub fn hi() {}\n").unwrap();
        assert_eq!(
            resolve_mcp_default_cwd_with(
                &json!({ "paths": [nested_file.to_string_lossy().to_string()] }),
                &empty_perms,
                &[],
                &[],
                Some(&plugin_dir),
                |_| None,
            ),
            Some(ws_a_str.clone())
        );

        // 5. SQLite lookup helper reads workspaces.folder_path cleanly
        let db_file = base.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_file).unwrap();
            conn.execute(
                "CREATE TABLE workspaces (id TEXT PRIMARY KEY, folder_path TEXT NOT NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspaces (id, folder_path) VALUES (?1, ?2), (?3, ?4)",
                rusqlite::params![
                    "ws-real",
                    ws_a_str,
                    "ws-plugin",
                    plugin_dir.to_string_lossy().to_string()
                ],
            )
            .unwrap();
        }
        assert_eq!(
            lookup_workspace_folder_in_sqlite(&db_file, "ws-real"),
            Some(ws_a_str.clone())
        );
        assert_eq!(lookup_workspace_folder_in_sqlite(&db_file, "ws-plugin"), None);
        assert_eq!(lookup_workspace_folder_in_sqlite(&db_file, "ws-missing"), None);

        // 6. End-to-end in-process call uses authorized_roots when cwd is omitted
        let res = call_tool_with_permissions(
            "kite_batch_search",
            &json!({
                "queries": [{ "type": "text", "pattern": "pub fn hi" }]
            }),
            &perms_with_root,
            &|_| (0, String::new()),
        );
        assert_eq!(res["isError"], json!(false));
        let text = res["content"][0]["text"].as_str().unwrap_or("");
        assert!(text.contains("lib.rs"), "expected match inside authorized root, got: {text}");

        // 7. Places enforcement must block unauthorized paths in kite_read_slices slices & lineRanges
        let outside_file = ws_b.join("secret.rs");
        std::fs::write(&outside_file, "const SECRET: &str = \"no\";\n").unwrap();
        let outside_str = outside_file.to_string_lossy().to_string();

        let err_slices = perms_with_root
            .check_call_permissions(
                "kite_read_slices",
                &json!({ "slices": [{ "path": outside_str, "ranges": [[1, 1]] }] }),
            )
            .expect_err("slices[].path outside authorized_roots must be rejected");
        assert!(err_slices.contains("Path rejected"));

        let err_line_ranges = perms_with_root
            .check_call_permissions(
                "kite_read_slices",
                &json!({ "lineRanges": [format!("{outside_str}:1-1")] }),
            )
            .expect_err("lineRanges outside authorized_roots must be rejected");
        assert!(err_line_ranges.contains("Path rejected"));

        let err_traversal = perms_with_root
            .check_call_permissions(
                "kite_read_slices",
                &json!({ "line_ranges": ["../ws-beta/secret.rs:1-1"] }),
            )
            .expect_err("relative traversal in line_ranges must be rejected");
        assert!(err_traversal.contains("Path rejected"));

        // Authorized file inside ws_a passes check_call_permissions cleanly
        assert!(perms_with_root
            .check_call_permissions(
                "kite_read_slices",
                &json!({
                    "slices": [{ "path": nested_file.to_string_lossy().to_string(), "ranges": [[1, 1]] }],
                    "lineRanges": ["src/lib.rs:1-1"]
                }),
            )
            .is_ok());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn kite_show_routes_validates_gates_and_falls_back_when_offline() {
        // 1. initialize returns proactive drawing instructions
        let init_resp = handle_jsonrpc_message(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
            &|_| (0, String::new()),
        )
        .unwrap();
        let instructions = init_resp["result"]["instructions"].as_str().unwrap_or("");
        assert!(instructions.contains("kite_show"), "got: {instructions}");

        // 2. Disabled plugin gating blocks kite_show
        let disabled_perms = ToolPermissions {
            disabled_plugins: vec!["show".to_string()],
            ..ToolPermissions::default()
        };
        assert!(disabled_perms.is_tool_allowed("kite_show").is_err());

        // 3. Invalid payload reports exact JSON pointer without invoking runner
        let called = RefCell::new(false);
        let bad_res = call_tool_with_permissions(
            "kite_show",
            &json!({
                "pane": "Bad_Pane",
                "title": "Demo",
                "blocks": [{ "type": "markdown", "text": "hi" }]
            }),
            &ToolPermissions::default(),
            &|_| {
                *called.borrow_mut() = true;
                (0, "{}".to_string())
            },
        );
        assert_eq!(bad_res["isError"], json!(true));
        assert!(!*called.borrow());
        assert!(bad_res["content"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("at /pane:"));

        // 4. Valid payload routes through runner and falls back cleanly when runtime_offline
        let captured_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let offline_res = call_tool_with_permissions(
            "kite_show",
            &json!({
                "pane": "latency-kpis",
                "title": "Latency KPIs",
                "thread_id": "th-mcp-test",
                "blocks": [{ "type": "stats", "items": [{ "label": "P95", "value": "42ms" }] }]
            }),
            &ToolPermissions::default(),
            &|argv| {
                *captured_argv.borrow_mut() = argv.to_vec();
                (1, r#"{"error":"runtime_offline"}"#.to_string())
            },
        );
        assert_eq!(
            &captured_argv.borrow()[..5],
            &["kite", "dispatch", "agent", "show", "upsert"]
        );
        assert_eq!(offline_res["isError"], json!(false));
        let txt = offline_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(txt.contains("latency-kpis"), "got: {txt}");
        assert!(txt.contains("\"liveSync\": false"), "expected liveSync=false offline hint, got: {txt}");

        // 5. initialize omits kite_show instructions when show plugin is disabled or excluded from tool subset
        let disabled_init = handle_jsonrpc_message_with_permissions_and_context(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {} }),
            &disabled_perms,
            &McpCallContext::default(),
            None,
            None,
            &|_| (0, String::new()),
        )
        .unwrap();
        assert!(
            disabled_init["result"].get("instructions").is_none(),
            "disabled show plugin must not inject kite_show instructions: {disabled_init:?}"
        );

        // 6. Multiplexed kite_show without explicit/env thread_id does NOT hardcode threadId="default" into wire payload
        let mux_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
        let mux_runner = |argv: &[String]| -> (i32, String) {
            *mux_argv.borrow_mut() = argv.to_vec();
            (0, r#"{"ok":true,"pane":"mux-check"}"#.to_string())
        };
        let mux_res = call_tool_with_permissions_and_context_impl(
            "kite_show",
            &json!({
                "pane": "mux-check",
                "title": "Mux Check",
                "blocks": [{ "type": "markdown", "text": "hello" }]
            }),
            &ToolPermissions::default(),
            &McpCallContext {
                multiplexed: true,
                ..McpCallContext::default()
            },
            None,
            None,
            McpRunner::Sequential(&mux_runner),
        );
        assert_eq!(mux_res["isError"], json!(false));
        let wire_payload_str = mux_argv.borrow().last().cloned().unwrap_or_default();
        let wire_payload: Value = serde_json::from_str(&wire_payload_str).expect("json payload");
        assert!(
            wire_payload.get("threadId").is_none(),
            "mcp must not pre-populate threadId=default before wire correlation: {wire_payload:?}"
        );
    }

    #[test]
    fn kite_swarm_supports_n_tasks_system_role_and_view_action() {
        let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.borrow_mut().push(argv.to_vec());
            (0, r#"{"receipt":{"status":"settled","text":"ok"}}"#.to_string())
        };

        let add_res = call_tool_with(
            "kite_swarm",
            &json!({
                "action": "add",
                "name": "slice",
                "n": 2,
                "tasks": ["part one", "part two"],
                "system_role": "narrator",
                "brief": "Summarize"
            }),
            &runner,
        );
        assert_eq!(add_res["isError"], json!(false));

        let view_res = call_tool_with(
            "kite_swarm",
            &json!({
                "action": "view",
                "view_json": { "headline": "All green", "version": 1 },
                "view_html": "<div>Green</div>"
            }),
            &runner,
        );
        assert_eq!(view_res["isError"], json!(false));

        let calls = recorded.borrow();
        assert_eq!(calls.len(), 2);
        assert!(calls[0].contains(&"--system-role".to_string()));
        assert!(calls[0].contains(&"narrator".to_string()));
        assert!(calls[0].contains(&"--n".to_string()));
        assert!(calls[0].contains(&"2".to_string()));
        assert!(calls[0].contains(&"--task".to_string()));
        assert!(calls[0].contains(&"part one".to_string()));
        assert!(calls[0].contains(&"part two".to_string()));
        assert_eq!(&calls[1][..4], &["kite", "dispatch", "swarm", "view"]);
        assert!(calls[1].contains(&"--json".to_string()));
        assert!(calls[1].contains(&"--html".to_string()));
    }

    #[test]
    fn mcp_call_context_isolates_sessions_skips_dedup_when_multiplexed_without_session_and_pools_engine() {
        let base = std::env::temp_dir().join(format!(
            "kite-mcp-ctx-pool-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&base).unwrap();
        let target_file = base.join("module.rs");
        let content = (1..=30)
            .map(|i| format!("pub fn item_{i}(v: usize) -> usize {{ v + {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&target_file, &content).unwrap();

        let noop_runner = |_: &[String]| (0, String::new());
        let call_slices = |ctx: &McpCallContext| -> Value {
            let req = json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "kite_read_slices",
                    "arguments": {
                        "cwd": base.to_string_lossy().to_string(),
                        "lineRanges": ["module.rs:5-10"]
                    }
                }
            });
            handle_jsonrpc_message_with_context(&req, ctx, &noop_runner).unwrap()
        };

        // 1. Session A initial read -> full slice lines; repeat -> [Unchanged] stub (proving pooled engine reuse!).
        let sid_a = format!("sess-a-{}", uuid::Uuid::new_v4().simple());
        let sid_b = format!("sess-b-{}", uuid::Uuid::new_v4().simple());
        let ctx_a = McpCallContext {
            session_id: Some(sid_a),
            multiplexed: true,
            ..Default::default()
        };
        let a1 = call_slices(&ctx_a);
        let a1_text = a1["result"]["content"][0]["text"].as_str().unwrap();
        assert!(a1_text.contains("item_5"), "got: {a1_text}");
        assert!(!a1_text.contains("Unchanged"));

        let a2 = call_slices(&ctx_a);
        let a2_text = a2["result"]["content"][0]["text"].as_str().unwrap();
        assert!(
            a2_text.contains("Unchanged since read #1"),
            "pooled engine must emit same-session stub, got: {a2_text}"
        );

        // 2. Session B must remain isolated from Session A and receive full lines.
        let ctx_b = McpCallContext {
            session_id: Some(sid_b),
            multiplexed: true,
            ..Default::default()
        };
        let b1 = call_slices(&ctx_b);
        let b1_text = b1["result"]["content"][0]["text"].as_str().unwrap();
        assert!(b1_text.contains("item_5"), "got: {b1_text}");
        assert!(!b1_text.contains("Unchanged"));

        // 3. Multiplexed with session_id = None -> never returns [Unchanged] across calls (read_slices & outline).
        let ctx_unattributed = McpCallContext {
            session_id: None,
            multiplexed: true,
            ..Default::default()
        };
        let m1 = call_slices(&ctx_unattributed);
        let m2 = call_slices(&ctx_unattributed);
        for resp in [&m1, &m2] {
            let txt = resp["result"]["content"][0]["text"].as_str().unwrap();
            assert!(txt.contains("item_5"), "got: {txt}");
            assert!(!txt.contains("Unchanged"), "unexpected stub: {txt}");
        }

        let outline_req = json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "kite_outline",
                "arguments": {
                    "cwd": base.to_string_lossy().to_string(),
                    "paths": ["module.rs"]
                }
            }
        });
        let o1 = handle_jsonrpc_message_with_context(&outline_req, &ctx_unattributed, &noop_runner).unwrap();
        let o2 = handle_jsonrpc_message_with_context(&outline_req, &ctx_unattributed, &noop_runner).unwrap();
        for resp in [&o1, &o2] {
            let txt = resp["result"]["content"][0]["text"].as_str().unwrap();
            assert!(txt.contains("pub fn item_1"), "got: {txt}");
            assert!(!txt.contains("Unchanged outline"), "unexpected stub: {txt}");
        }

        // 4. Pooled singleton returns the same underlying engine across repeated & concurrent calls.
        let first_ptr = {
            let e = open_mcp_ctx_engine().unwrap();
            e.store().db_path().map(|p| p.to_path_buf())
        };
        std::thread::scope(|s| {
            for idx in 0..4 {
                let target_ctx = McpCallContext {
                    session_id: Some(format!("concurrent-{idx}-{}", uuid::Uuid::new_v4().simple())),
                    multiplexed: true,
                    ..Default::default()
                };
                let req_clone = outline_req.clone();
                let expected_ptr = first_ptr.clone();
                s.spawn(move || {
                    let e = open_mcp_ctx_engine().unwrap();
                    assert_eq!(e.store().db_path().map(|p| p.to_path_buf()), expected_ptr);
                    let resp =
                        handle_jsonrpc_message_with_context(&req_clone, &target_ctx, &noop_runner)
                            .unwrap();
                    let txt = resp["result"]["content"][0]["text"].as_str().unwrap();
                    assert!(txt.contains("pub fn item_1"));
                });
            }
        });

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn mcp_call_context_resolves_per_session_sqlite_policies_and_places_without_env_keys() {
        let base = std::env::temp_dir().join(format!(
            "kite-mcp-sqlite-perms-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws_a = base.join("ws-alpha");
        let ws_b = base.join("ws-beta");
        let agents_dir = base.join("agents");
        std::fs::create_dir_all(&ws_a).unwrap();
        std::fs::create_dir_all(&ws_b).unwrap();
        std::fs::create_dir_all(&agents_dir).unwrap();
        std::fs::write(ws_a.join("alpha.rs"), "pub fn alpha_only() {}\n").unwrap();
        std::fs::write(ws_b.join("beta.rs"), "pub fn beta_only() {}\n").unwrap();

        let db_path = base.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE workspaces (
                    id TEXT PRIMARY KEY,
                    display_name TEXT NOT NULL,
                    folder_path TEXT NOT NULL
                );
                CREATE TABLE agents (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    engine TEXT NOT NULL,
                    allow_agent_scheduling INTEGER,
                    allow_agent_messaging INTEGER,
                    place_display_names TEXT NOT NULL DEFAULT '[]',
                    disabled_plugin_ids TEXT NOT NULL DEFAULT '[]'
                );
                CREATE TABLE agent_autonomy_config (
                    agent_id TEXT PRIMARY KEY,
                    data TEXT NOT NULL,
                    updated_at_unix_ms INTEGER NOT NULL
                );
                CREATE TABLE threads (
                    id TEXT PRIMARY KEY,
                    data TEXT NOT NULL
                );",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3), (?4, ?5, ?6)",
                rusqlite::params![
                    "ws-a-id",
                    "AlphaPlace",
                    ws_a.to_string_lossy().to_string(),
                    "ws-b-id",
                    "BetaPlace",
                    ws_b.to_string_lossy().to_string(),
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agents (id, name, engine, allow_agent_scheduling, allow_agent_messaging, place_display_names, disabled_plugin_ids)
                 VALUES (?1, 'AgentA', 'antigravity', 0, 1, ?2, ?3),
                        (?4, 'AgentB', 'antigravity', 1, 0, ?5, ?6)",
                rusqlite::params![
                    "agent-alpha",
                    json!(["AlphaPlace"]).to_string(),
                    json!(["diff"]).to_string(),
                    "agent-beta",
                    json!(["BetaPlace"]).to_string(),
                    json!([]).to_string(),
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_autonomy_config (agent_id, data, updated_at_unix_ms)
                 VALUES (?1, ?2, 1000), (?3, ?4, 1000)",
                rusqlite::params![
                    "agent-alpha",
                    json!({ "toolPolicies": { "tasks": "deny", "ctx": "allow" } }).to_string(),
                    "agent-beta",
                    json!({ "toolPolicies": { "tasks": "allow", "ctx": "allow" } }).to_string(),
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO threads (id, data) VALUES (?1, ?2), (?3, ?4)",
                rusqlite::params![
                    "thread-alpha",
                    json!({
                        "id": "thread-alpha",
                        "profileId": "agent-alpha",
                        "workspaceId": "ws-a-id"
                    })
                    .to_string(),
                    "thread-beta",
                    json!({
                        "id": "thread-beta",
                        "profileId": "agent-beta",
                        "workspaceId": "ws-b-id"
                    })
                    .to_string(),
                ],
            )
            .unwrap();
        }

        let noop_runner = |_: &[String]| (0, r#"{"ok":true}"#.to_string());
        // Sibling 1 resolved via thread session_id -> profileId = agent-alpha
        let ctx_alpha = McpCallContext {
            session_id: Some("thread-alpha".to_string()),
            multiplexed: true,
            ..Default::default()
        };
        // Denied tool family ("tasks") + disabled plugin ("diff") + scheduling disabled ("kite_routine")
        let denied_tasks = handle_jsonrpc_message_with_context_at(
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": { "name": "kite_tasks", "arguments": { "action": "list" } }
            }),
            &ctx_alpha,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        assert_eq!(denied_tasks["result"]["isError"], true);

        let denied_diff = handle_jsonrpc_message_with_context_at(
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": { "name": "kite_diff", "arguments": { "action": "status" } }
            }),
            &ctx_alpha,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        assert_eq!(denied_diff["result"]["isError"], true);

        // Authorized root ws_a succeeds; outside path ws_b/beta.rs is rejected fail-closed!
        let allowed_read = handle_jsonrpc_message_with_context_at(
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "kite_read_slices",
                    "arguments": { "lineRanges": ["alpha.rs:1-1"] }
                }
            }),
            &ctx_alpha,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        assert_eq!(allowed_read["result"]["isError"], false);
        assert!(allowed_read["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("alpha_only"));

        let rejected_outside = handle_jsonrpc_message_with_context_at(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "kite_read_slices",
                    "arguments": {
                        "lineRanges": [format!("{}:1-1", ws_b.join("beta.rs").display())]
                    }
                }
            }),
            &ctx_alpha,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        assert_eq!(rejected_outside["result"]["isError"], true);
        assert!(rejected_outside["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Path rejected"));

        // Sibling 2 resolved via explicit ctx.agent_id = agent-beta can access ws_b and kite_tasks,
        // and tool_subset filters tools/list cleanly.
        let ctx_beta = McpCallContext {
            session_id: Some("thread-beta".to_string()),
            agent_id: Some("agent-beta".to_string()),
            multiplexed: true,
            tool_subset: Some(vec!["kite_read_slices".to_string(), "kite_tasks".to_string()]),
            ..Default::default()
        };
        let beta_list = handle_jsonrpc_message_with_context_at(
            &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/list", "params": {} }),
            &ctx_beta,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        let tool_names: Vec<&str> = beta_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(tool_names, vec!["kite_tasks", "kite_read_slices"]);

        let beta_tasks = handle_jsonrpc_message_with_context_at(
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": { "name": "kite_tasks", "arguments": { "action": "list" } }
            }),
            &ctx_beta,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        assert_eq!(beta_tasks["result"]["isError"], false);

        let beta_read = handle_jsonrpc_message_with_context_at(
            &json!({
                "jsonrpc": "2.0",
                "id": 7,
                "method": "tools/call",
                "params": {
                    "name": "kite_read_slices",
                    "arguments": { "lineRanges": ["beta.rs:1-1"] }
                }
            }),
            &ctx_beta,
            Some(&db_path),
            Some(&agents_dir),
            &noop_runner,
        )
        .unwrap();
        assert_eq!(beta_read["result"]["isError"], false);
        assert!(beta_read["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("beta_only"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn tool_subset_for_role_scopes_readonly_roles_and_leaves_general_roles_unrestricted() {
        for role in [
            "research",
            " Research ",
            "RESEARCHER",
            "review",
            "Reviewer",
            "verifier",
            "  VERIFIER  ",
            "readonly",
            "read-only",
            "read_only",
        ] {
            let subset = tool_subset_for_role(role).expect("expected read-only subset");
            assert!(subset.contains(&"kite_ctx"));
            assert!(subset.contains(&"kite_batch_search"));
            assert!(subset.contains(&"kite_outline"));
            assert!(subset.contains(&"kite_read_slices"));
            assert!(subset.contains(&"kite_run_checks"));
            assert!(subset.contains(&"kite_diff"));
            assert!(subset.contains(&"kite_memory"));
            assert!(!subset.contains(&"kite_subagent_run"));
            assert!(!subset.contains(&"kite_subagent_send"));
            assert!(!subset.contains(&"kite_swarm"));
            assert!(!subset.contains(&"kite_tasks"));
            assert!(!subset.contains(&"kite_routine"));
            assert!(!subset.contains(&"kite_teammate"));
        }

        for role in ["worker", "coordinator", "writer", "general", "Fast Executor", ""] {
            assert_eq!(tool_subset_for_role(role), None, "role={role}");
        }
    }

    #[test]
    fn role_scoped_tools_list_and_tools_call_fail_closed_for_disallowed_tools() {
        let perms = ToolPermissions::default();
        let runner_calls = std::sync::atomic::AtomicUsize::new(0);
        let counting_runner = |_argv: &[String]| {
            runner_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            (0, "ok".to_string())
        };

        // 1. Unrestricted "worker" / "" role preserves the full baseline tool set in tools/list.
        let baseline_names: Vec<String> = tool_definitions_for(&perms)
            .into_iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
            .collect();
        for unrestricted in ["worker", ""] {
            let ctx = McpCallContext::for_role(unrestricted);
            let list_resp = handle_jsonrpc_message_with_permissions_and_context(
                &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }),
                &perms,
                &ctx,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            let names: Vec<String> = list_resp["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
                .collect();
            assert_eq!(names, baseline_names);
            assert!(names.iter().any(|n| n == "kite_subagent_run"));
            assert!(names.iter().any(|n| n == "kite_swarm"));
            assert!(names.iter().any(|n| n == "kite_tasks"));
        }

        // 2. Role-scoped "research" / "reviewer" exposes only the 7 read-only tools in tools/list.
        for scoped_role in ["research", "reviewer"] {
            let ctx = McpCallContext::for_role(scoped_role);
            let list_resp = handle_jsonrpc_message_with_permissions_and_context(
                &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
                &perms,
                &ctx,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            let names: Vec<&str> = list_resp["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|t| t["name"].as_str())
                .collect();
            assert_eq!(
                names,
                vec![
                    "kite_memory",
                    "kite_skill",
                    "kite_ctx",
                    "kite_diff",
                    "kite_batch_search",
                    "kite_outline",
                    "kite_read_slices",
                    "kite_run_checks",
                    "kite_web_fetch",
                ],
                "unexpected tools/list for role={scoped_role}"
            );

            // Read-only role blocks mutating kite_skill action='create'.
            let readonly_skill_create = handle_jsonrpc_message_with_permissions_and_context(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 30,
                    "method": "tools/call",
                    "params": {
                        "name": "kite_skill",
                        "arguments": { "action": "create", "id": "ro-test", "content": "---\nname: X\n---\nbody\n" }
                    }
                }),
                &perms,
                &ctx,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            assert_eq!(readonly_skill_create["result"]["isError"], true);

            // Learning curator exposes ONLY kite_skill + kite_memory and is NOT forced read-only.
            let curator_ctx = McpCallContext::for_role("learning-curator");
            assert!(curator_ctx.allow_learning_mutations);
            let curator_list = handle_jsonrpc_message_with_permissions_and_context(
                &json!({ "jsonrpc": "2.0", "id": 31, "method": "tools/list", "params": {} }),
                &perms,
                &curator_ctx,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            let curator_names: Vec<&str> = curator_list["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|t| t["name"].as_str())
                .collect();
            assert_eq!(curator_names, vec!["kite_memory", "kite_skill"]);

            // 3. Fail-closed tools/call rejection for disallowed mutating/orchestration tools.
            let calls_before = runner_calls.load(std::sync::atomic::Ordering::SeqCst);
            for forbidden in ["kite_subagent_run", "kite_swarm", "kite_tasks", "kite_browser"] {
                let call_resp = handle_jsonrpc_message_with_permissions_and_context(
                    &json!({
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": forbidden,
                            "arguments": {}
                        }
                    }),
                    &perms,
                    &ctx,
                    None,
                    None,
                    &counting_runner,
                )
                .unwrap();
                assert_eq!(call_resp["result"]["isError"], true);
                let msg = call_resp["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap_or("");
                assert!(
                    msg.contains("Permission denied") && msg.contains(forbidden),
                    "expected fail-closed subset rejection for {forbidden}, got: {msg}"
                );
            }
            assert_eq!(
                runner_calls.load(std::sync::atomic::Ordering::SeqCst),
                calls_before,
                "forbidden tools must fail closed before invoking runner"
            );

            // 4. Allowed read-only tool call succeeds through the subset gate.
            let allowed_call = handle_jsonrpc_message_with_permissions_and_context(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "kite_diff",
                        "arguments": { "action": "status" }
                    }
                }),
                &perms,
                &ctx,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            assert_eq!(allowed_call["result"]["isError"], false);
            assert_eq!(allowed_call["result"]["content"][0]["text"], "ok");
        }
        assert_eq!(runner_calls.load(std::sync::atomic::Ordering::SeqCst), 2);
    }

    #[test]
    fn fail_closed_places_blocks_stripped_agent_without_sqlite_record_but_allows_plain_thread() {
        let dir = std::env::temp_dir().join(format!(
            "kite-mcp-fail-closed-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, place_display_names TEXT, disabled_plugins TEXT);
                 CREATE TABLE agent_autonomy_config (agent_id TEXT PRIMARY KEY, data TEXT, updated_at_unix_ms INTEGER);
                 CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT);",
            )
            .unwrap();
        }

        static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _env_guard = ENV_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let prev_roots = std::env::var("KITE_AUTHORIZED_ROOTS").ok();
        let prev_agent = std::env::var("KITE_AGENT_ID").ok();
        std::env::remove_var("KITE_AUTHORIZED_ROOTS");
        std::env::remove_var("KITE_AGENT_ID");

        let agent_ctx = McpCallContext {
            agent_id: Some("missing-agent-id".to_string()),
            multiplexed: true,
            ..Default::default()
        };
        let agent_perms = ToolPermissions::from_env_and_context_at(
            &agent_ctx,
            Some(&db_path),
            Some(&dir),
        );
        assert!(agent_perms.fail_closed_places);
        let denied = agent_perms
            .validate_path_against_places("src/lib.rs")
            .expect_err("explicit agent without SQLite Places metadata must fail closed");
        assert!(denied.contains("unable to verify authorized agent Places"));

        let plain_ctx = McpCallContext {
            agent_id: None,
            multiplexed: true,
            ..Default::default()
        };
        let plain_perms = ToolPermissions::from_env_and_context_at(
            &plain_ctx,
            Some(&db_path),
            Some(&dir),
        );
        assert!(!plain_perms.fail_closed_places);
        assert!(plain_perms.validate_path_against_places("src/lib.rs").is_ok());

        if let Some(v) = prev_roots {
            std::env::set_var("KITE_AUTHORIZED_ROOTS", v);
        }
        if let Some(v) = prev_agent {
            std::env::set_var("KITE_AGENT_ID", v);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn swarm_readonly_specialist_roles_exclude_standalone_kite_swarm_but_allow_board_actions_for_swarm_members() {
        for role in [
            "tracker",
            "researcher",
            "architect",
            "analyst",
            "sentinel",
            "security",
            "perf",
            "watcher",
            "monitor",
            "narrator",
        ] {
            let subset = tool_subset_for_role(role).expect("read-only specialist subset");
            assert!(
                !subset.contains(&"kite_swarm"),
                "standalone {role} must exclude kite_swarm"
            );
            assert!(subset.contains(&"kite_batch_search"));
        }

        for writable_role in ["hunter", "frontend", "backend", "debugger", "refactorer", "tester", "docs", "scout"] {
            assert_eq!(tool_subset_for_role(writable_role), None, "role={writable_role}");
        }

        let perms = ToolPermissions::default();
        let runner_calls = std::sync::atomic::AtomicUsize::new(0);
        let counting_runner = |_argv: &[String]| {
            runner_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            (0, "ok".to_string())
        };

        // Standalone tracker cannot see or call kite_swarm.
        let standalone_tracker = McpCallContext::for_role("tracker");
        let standalone_list = handle_jsonrpc_message_with_permissions_and_context(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }),
            &perms,
            &standalone_tracker,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        let standalone_names: Vec<&str> = standalone_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(!standalone_names.contains(&"kite_swarm"));

        // Swarm-member tracker gets kite_swarm in tools/list, allows board actions, blocks mutations.
        let mut swarm_tracker = McpCallContext::for_role("tracker");
        swarm_tracker.swarm_member = Some("tracker-1".to_string());
        let swarm_list = handle_jsonrpc_message_with_permissions_and_context(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
            &perms,
            &swarm_tracker,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        let swarm_names: Vec<&str> = swarm_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(swarm_names.contains(&"kite_swarm"));
        assert!(!swarm_names.contains(&"kite_subagent_run"));

        let post_ok = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": { "action": "post", "message": "@coordinator [done] mapped" }
                }
            }),
            &perms,
            &swarm_tracker,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        assert_eq!(post_ok["result"]["isError"], false);
        assert_eq!(runner_calls.load(std::sync::atomic::Ordering::SeqCst), 1);

        for forbidden_action in ["add", "kill", "title", "merge"] {
            let denied = handle_jsonrpc_message_with_permissions_and_context(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 4,
                    "method": "tools/call",
                    "params": {
                        "name": "kite_swarm",
                        "arguments": { "action": forbidden_action, "name": "x", "brief": "y", "title": "z" }
                    }
                }),
                &perms,
                &swarm_tracker,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            assert_eq!(denied["result"]["isError"], true, "action={forbidden_action}");
            let msg = denied["result"]["content"][0]["text"].as_str().unwrap_or("");
            assert!(
                msg.contains("read-only Swarm worker"),
                "expected read-only Swarm worker denial for {forbidden_action}, got: {msg}"
            );
        }
        assert_eq!(
            runner_calls.load(std::sync::atomic::Ordering::SeqCst),
            1,
            "disallowed swarm actions must fail closed before invoking runner"
        );
    }

    #[test]
    fn kite_swarm_parallel_members_fork_wait_barrier_merge_and_analytics_argv() {
        let recorded: std::sync::Mutex<Vec<Vec<String>>> = std::sync::Mutex::new(Vec::new());
        let active_threads = std::sync::atomic::AtomicUsize::new(0);
        let max_concurrent = std::sync::atomic::AtomicUsize::new(0);

        let sync_runner = |argv: &[String]| -> (i32, String) {
            let cur = active_threads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
            let mut prev = max_concurrent.load(std::sync::atomic::Ordering::SeqCst);
            while cur > prev {
                match max_concurrent.compare_exchange_weak(
                    prev,
                    cur,
                    std::sync::atomic::Ordering::SeqCst,
                    std::sync::atomic::Ordering::SeqCst,
                ) {
                    Ok(_) => break,
                    Err(actual) => prev = actual,
                }
            }
            if argv.get(2).map(String::as_str) == Some("swarm")
                && argv.get(3).map(String::as_str) == Some("add")
            {
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            recorded.lock().unwrap().push(argv.to_vec());
            let name = argv
                .windows(2)
                .find(|w| w[0] == "--name")
                .map(|w| w[1].clone())
                .unwrap_or_else(|| "ok".to_string());
            active_threads.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
            (0, format!("spawned:{name}"))
        };

        let ctx = McpCallContext::default();
        let batch_resp = handle_jsonrpc_message_with_context_sync(
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": {
                        "action": "add",
                        "fork": "coordinator",
                        "members": [
                            { "name": "alpha", "role": "tracker", "brief": "Map alpha" },
                            { "name": "beta", "role": "hunter", "fork": "alpha", "brief": "Edit beta" },
                            { "name": "gamma", "role": "sentinel", "brief": "Verify gamma" }
                        ]
                    }
                }
            }),
            &ctx,
            &sync_runner,
        )
        .unwrap();
        assert_eq!(batch_resp["result"]["isError"], false);
        assert_eq!(
            batch_resp["result"]["content"][0]["text"],
            "spawned:alpha\nspawned:beta\nspawned:gamma"
        );
        assert!(
            max_concurrent.load(std::sync::atomic::Ordering::SeqCst) >= 2,
            "expected concurrent execution of members[] batch"
        );

        let wait_resp = handle_jsonrpc_message_with_context_sync(
            &json!({
                "jsonrpc": "2.0",
                "id": 11,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": {
                        "action": "wait",
                        "since": 5,
                        "wait_for": ["alpha", "@beta"],
                        "until": "all_settled",
                        "channel": "backend",
                        "timeout_ms": 20000
                    }
                }
            }),
            &ctx,
            &sync_runner,
        )
        .unwrap();
        assert_eq!(wait_resp["result"]["isError"], false);

        let merge_resp = handle_jsonrpc_message_with_context_sync(
            &json!({
                "jsonrpc": "2.0",
                "id": 12,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": { "action": "merge", "name": "beta", "cleanup": true }
                }
            }),
            &ctx,
            &sync_runner,
        )
        .unwrap();
        assert_eq!(merge_resp["result"]["isError"], false);

        let analytics_resp = handle_jsonrpc_message_with_context_sync(
            &json!({
                "jsonrpc": "2.0",
                "id": 13,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": { "action": "analytics", "min_count": 3, "json": true }
                }
            }),
            &ctx,
            &sync_runner,
        )
        .unwrap();
        assert_eq!(analytics_resp["result"]["isError"], false);

        let calls = recorded.lock().unwrap();
        let beta_add = calls
            .iter()
            .find(|a| a.windows(2).any(|w| w == ["--name", "beta"]))
            .expect("beta add argv");
        assert!(beta_add.windows(2).any(|w| w == ["--fork", "alpha"]));
        let alpha_add = calls
            .iter()
            .find(|a| a.windows(2).any(|w| w == ["--name", "alpha"]))
            .expect("alpha add argv");
        assert!(alpha_add.windows(2).any(|w| w == ["--fork", "coordinator"]));

        let wait_call = calls
            .iter()
            .find(|a| a.get(3).map(String::as_str) == Some("wait"))
            .expect("wait call");
        assert!(wait_call.windows(2).any(|w| w == ["--wait-for", "alpha,beta"]));
        assert!(wait_call.windows(2).any(|w| w == ["--until", "all_settled"]));
        assert!(wait_call.windows(2).any(|w| w == ["--channel", "backend"]));

        let merge_call = calls
            .iter()
            .find(|a| a.get(3).map(String::as_str) == Some("merge"))
            .expect("merge call");
        assert!(merge_call.windows(2).any(|w| w == ["--name", "beta"]));
        assert!(merge_call.contains(&"--cleanup".to_string()));

        let analytics_call = calls
            .iter()
            .find(|a| a.get(3).map(String::as_str) == Some("analytics"))
            .expect("analytics call");
        assert!(analytics_call.windows(2).any(|w| w == ["--min-count", "3"]));
        assert!(analytics_call.contains(&"--json".to_string()));
    }

    #[test]
    fn kite_tasks_schema_and_argv_forward_project_and_odd_path() {
        let defs = tool_definitions();
        let tasks_def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_tasks"))
            .expect("kite_tasks tool registered");
        let props = tasks_def["inputSchema"]["properties"].as_object().unwrap();
        assert!(props.contains_key("project"));
        assert!(props.contains_key("odd_path"));

        let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.borrow_mut().push(argv.to_vec());
            (0, r#"{"ok":true,"textOut":"done"}"#.to_string())
        };

        let list_res = call_tool_with(
            "kite_tasks",
            &json!({
                "action": "list",
                "state": "To Do",
                "project": "proj-kite",
                "odd_path": "odd/tasks/roadmap.md",
                "limit": 10
            }),
            &runner,
        );
        assert_eq!(list_res["isError"], false);

        let create_res = call_tool_with(
            "kite_tasks",
            &json!({
                "action": "create",
                "title": "Wire project roadmap",
                "project": "proj-kite",
                "odd_path": "odd/tasks/roadmap.md"
            }),
            &runner,
        );
        assert_eq!(create_res["isError"], false);

        let update_res = call_tool_with(
            "kite_tasks",
            &json!({
                "action": "update",
                "id": "KITE-10",
                "project": "proj-kite",
                "odd_path": "odd/tasks/roadmap-v2.md"
            }),
            &runner,
        );
        assert_eq!(update_res["isError"], false);

        let calls = recorded.borrow();
        assert!(calls[0].windows(2).any(|w| w == ["--project", "proj-kite"]));
        assert!(calls[0]
            .windows(2)
            .any(|w| w == ["--odd-path", "odd/tasks/roadmap.md"]));
        assert!(calls[1].windows(2).any(|w| w == ["--project", "proj-kite"]));
        assert!(calls[1]
            .windows(2)
            .any(|w| w == ["--odd-path", "odd/tasks/roadmap.md"]));
        assert!(calls[2].windows(2).any(|w| w == ["--project", "proj-kite"]));
        assert!(calls[2]
            .windows(2)
            .any(|w| w == ["--odd-path", "odd/tasks/roadmap-v2.md"]));
    }

    #[test]
    fn kite_memory_project_schema_actions_and_policy_gates() {
        let defs = tool_definitions();
        let mem_def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_memory"))
            .expect("kite_memory registered");
        let props = mem_def["inputSchema"]["properties"].as_object().unwrap();

        let targets = props["target"]["enum"].as_array().unwrap();
        for t in ["agent", "user", "project"] {
            assert!(targets.iter().any(|v| v.as_str() == Some(t)), "missing target {t}");
        }

        let actions = props["action"]["enum"].as_array().unwrap();
        for act in [
            "save_observation",
            "search_project",
            "get_observation",
            "project_context",
            "relate",
            "pin",
            "review_queue",
            "mark_reviewed",
            "session_summary",
        ] {
            assert!(
                actions.iter().any(|v| v.as_str() == Some(act)),
                "missing kite_memory action {act}"
            );
        }

        for prop in [
            "project_key",
            "title",
            "obs_type",
            "topic_key",
            "source_ref",
            "source_id",
            "target_id",
            "relation",
            "reason",
            "evidence",
            "id",
            "pinned",
            "include_superseded",
            "max_chars",
            "session_id",
        ] {
            assert!(props.contains_key(prop), "missing kite_memory prop {prop}");
        }

        // Round-trip all project memory actions against an isolated in-memory ContextEngine
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let pm = engine.project_memory();
        let pk = "kite-mcp-pm-test";

        let obs1 = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Legacy JSON Store",
                "content": "Initial prototype persisted JSON",
                "obs_type": "architecture",
                "topic_key": "storage/legacy"
            }),
            pk,
            Some("product-owner"),
            Some("sess-1"),
        )
        .unwrap();
        let id1 = obs1["observation"]["id"].as_i64().unwrap();

        let obs2 = execute_kite_memory_project_action(
            pm,
            "add",
            &json!({
                "target": "project",
                "text": "Migrated storage to SQLite FTS5",
                "obs_type": "decision"
            }),
            pk,
            Some("product-owner"),
            Some("sess-1"),
        )
        .unwrap();
        let id2 = obs2["observation"]["id"].as_i64().unwrap();

        let rel = execute_kite_memory_project_action(
            pm,
            "relate",
            &json!({
                "source_id": id2,
                "target_id": id1,
                "relation": "supersedes",
                "reason": "Replaced legacy JSON",
                "evidence": "schema v6"
            }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(rel["relation"], "supersedes");

        let found = execute_kite_memory_project_action(
            pm,
            "search_project",
            &json!({ "query": "SQLite", "include_superseded": false, "limit": 10 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(found["count"], 1);
        assert_eq!(found["observations"][0]["id"], id2);

        let detail = execute_kite_memory_project_action(
            pm,
            "get_observation",
            &json!({ "id": id2 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(detail["observation"]["id"], id2);

        let pinned = execute_kite_memory_project_action(
            pm,
            "pin",
            &json!({ "id": id2, "pinned": true }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(pinned["pinned"], true);

        let ctx_digest = execute_kite_memory_project_action(
            pm,
            "project_context",
            &json!({ "max_chars": 2000 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert!(ctx_digest["markdown"]
            .as_str()
            .unwrap()
            .contains("Migrated storage to SQLite FTS5"));

        engine
            .store()
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE pm_observations SET review_after = 1, status = 'needs_review' WHERE id = ?1",
                    rusqlite::params![id2],
                )?;
                Ok(())
            })
            .unwrap();
        let rq = execute_kite_memory_project_action(
            pm,
            "review_queue",
            &json!({ "limit": 10 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(rq["count"], 1);

        let mr = execute_kite_memory_project_action(
            pm,
            "mark_reviewed",
            &json!({ "id": id2 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(mr["ok"], true);

        let sess = execute_kite_memory_project_action(
            pm,
            "session_summary",
            &json!({
                "session_id": "sess-1",
                "title": "Planning Checkpoint",
                "content": "Completed storage decision"
            }),
            pk,
            Some("product-owner"),
            Some("sess-1"),
        )
        .unwrap();
        assert_eq!(sess["sessionId"], "sess-1");

        // Read-only role blocks mutating memory and project memory actions fail-closed (even outside a swarm)
        let ro_ctx = McpCallContext::for_role("reviewer");
        let noop_runner = |_: &[String]| (0, "{}".to_string());
        for (mut_act, target_val) in [
            ("add", "agent"),
            ("add", "project"),
            ("forget_fact", "agent"),
            ("write_topic", "agent"),
            ("save_observation", "project"),
            ("relate", "project"),
            ("pin", "project"),
            ("mark_reviewed", "project"),
            ("session_summary", "project"),
        ] {
            let resp = handle_jsonrpc_message_with_permissions_and_context(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 99,
                    "method": "tools/call",
                    "params": {
                        "name": "kite_memory",
                        "arguments": {
                            "action": mut_act,
                            "target": target_val,
                            "text": "blocked",
                            "content": "blocked"
                        }
                    }
                }),
                &ToolPermissions::default(),
                &ro_ctx,
                None,
                None,
                &noop_runner,
            )
            .unwrap();
            assert_eq!(resp["result"]["isError"], true, "expected {mut_act} ({target_val}) to fail closed for read-only role");
            assert!(resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("Permission denied"));
        }

        // `ask` policy without an active thread fails closed on mutating project memory actions
        let ask_perms = ToolPermissions {
            agent_id: Some("ag-mem-ask".to_string()),
            tool_policies: std::collections::HashMap::from([("memory".into(), "ask".into())]),
            ..ToolPermissions::default()
        };
        let ask_resp = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 100,
                "method": "tools/call",
                "params": {
                    "name": "kite_memory",
                    "arguments": { "action": "save_observation", "title": "T", "content": "C" }
                }
            }),
            &ask_perms,
            &McpCallContext::default(),
            None,
            None,
            &noop_runner,
        )
        .unwrap();
        assert_eq!(ask_resp["result"]["isError"], true);
        assert!(ask_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Policy denied"));
    }

    #[test]
    fn project_memory_enforces_cross_project_isolation_places_slug_normalization_readonly_subsets_and_disabled_ctx() {
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let pm = engine.project_memory();
        let pk_a = "proj-alpha";
        let pk_b = "proj-beta";

        let obs_a = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({ "title": "Alpha Secret", "content": "Belongs to alpha" }),
            pk_a,
            None,
            None,
        )
        .unwrap();
        let id_a = obs_a["observation"]["id"].as_i64().unwrap();

        let obs_b = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({ "title": "Beta Secret", "content": "Belongs to beta" }),
            pk_b,
            None,
            None,
        )
        .unwrap();
        let id_b = obs_b["observation"]["id"].as_i64().unwrap();

        // Cross-project ID tampering fails closed on get, pin, mark_reviewed, and relate
        assert!(execute_kite_memory_project_action(
            pm,
            "get_observation",
            &json!({ "id": id_a }),
            pk_b,
            None,
            None,
        )
        .is_err());
        assert!(execute_kite_memory_project_action(
            pm,
            "pin",
            &json!({ "id": id_a, "pinned": true }),
            pk_b,
            None,
            None,
        )
        .is_err());
        assert!(execute_kite_memory_project_action(
            pm,
            "mark_reviewed",
            &json!({ "id": id_a }),
            pk_b,
            None,
            None,
        )
        .is_err());
        assert!(execute_kite_memory_project_action(
            pm,
            "relate",
            &json!({ "source_id": id_a, "target_id": id_b, "relation": "related" }),
            pk_a,
            None,
            None,
        )
        .is_err());

        // Project key normalization + authorized_roots validation
        let base = std::env::temp_dir().join(format!(
            "kite-mcp-pk-places-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let root_alpha = base.join("Alpha Repo");
        let root_outside = base.join("Outside Repo");
        std::fs::create_dir_all(&root_alpha).unwrap();
        std::fs::create_dir_all(&root_outside).unwrap();

        let perms_places = ToolPermissions {
            authorized_roots: vec![root_alpha.clone()],
            ..ToolPermissions::default()
        };
        let ctx_default = McpCallContext::default();
        assert_eq!(
            resolve_mcp_project_key(
                &json!({ "project_key": "  Alpha Repo / V2  " }),
                &ToolPermissions::default(),
                &ctx_default,
            ),
            "alpha-repo-v2"
        );
        assert_eq!(
            resolve_mcp_project_key_checked(
                &json!({ "project_key": "Alpha Repo" }),
                &perms_places,
                &ctx_default,
            )
            .unwrap(),
            "alpha-repo"
        );
        assert!(resolve_mcp_project_key_checked(
            &json!({ "project_key": "outside-repo" }),
            &perms_places,
            &ctx_default,
        )
        .is_err());
        assert!(resolve_mcp_project_key_checked(
            &json!({ "cwd": root_outside.to_string_lossy().to_string() }),
            &perms_places,
            &ctx_default,
        )
        .is_err());

        // Disabled kite-ctx / ctx plugin blocks project memory, while agent-local memory remains allowed
        let mut disabled_ctx_perms = ToolPermissions::default();
        disabled_ctx_perms.disabled_plugins.push("kite-ctx".to_string());
        let err_pm = disabled_ctx_perms
            .check_call_permissions(
                "kite_memory",
                &json!({ "action": "search_project", "query": "test" }),
            )
            .unwrap_err();
        assert!(err_pm.contains("kite-ctx"), "got: {err_pm}");
        let err_target = disabled_ctx_perms
            .check_call_permissions(
                "kite_memory",
                &json!({ "action": "read", "target": "project" }),
            )
            .unwrap_err();
        assert!(err_target.contains("kite-ctx"), "got: {err_target}");
        assert!(disabled_ctx_perms
            .check_call_permissions(
                "kite_memory",
                &json!({ "action": "read", "target": "agent" }),
            )
            .is_ok());

        // Narrow read-only explicit subset ["kite_memory", "kite_ctx"] blocks mutations (ctx.tool_subset and KITE_MCP_TOOLS)
        let narrow_ctx = McpCallContext {
            tool_subset: Some(vec!["kite_memory".to_string(), "kite_ctx".to_string()]),
            ..Default::default()
        };
        let eff_narrow = effective_tool_subset_with_kind(&narrow_ctx);
        assert!(eff_narrow.is_readonly_role);
        let noop_runner = |_: &[String]| (0, "{}".to_string());
        let denied_narrow = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 201,
                "method": "tools/call",
                "params": {
                    "name": "kite_memory",
                    "arguments": { "action": "save_observation", "title": "T", "content": "C" }
                }
            }),
            &ToolPermissions::default(),
            &narrow_ctx,
            None,
            None,
            &noop_runner,
        )
        .unwrap();
        assert_eq!(denied_narrow["result"]["isError"], true);
        assert!(denied_narrow["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("read-only role"));
        assert!(check_http_mcp_tool_call_allowed(
            "kite_memory",
            &json!({ "action": "save_observation" }),
            &narrow_ctx,
        )
        .is_err());

        static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
        let _env_guard = ENV_LOCK.lock().unwrap_or_else(|p| p.into_inner());
        let prev_tools = std::env::var("KITE_MCP_TOOLS").ok();
        let prev_role = std::env::var("KITE_SUBAGENT_ROLE").ok();
        std::env::remove_var("KITE_SUBAGENT_ROLE");
        std::env::set_var("KITE_MCP_TOOLS", "kite_memory,kite_ctx");
        let env_eff = effective_tool_subset_with_kind(&McpCallContext::default());
        assert!(env_eff.is_readonly_role);
        match prev_tools {
            Some(v) => std::env::set_var("KITE_MCP_TOOLS", v),
            None => std::env::remove_var("KITE_MCP_TOOLS"),
        }
        if let Some(v) = prev_role {
            std::env::set_var("KITE_SUBAGENT_ROLE", v);
        }
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn kite_thread_watch_teammate_watch_and_kite_bg_task_schemas_and_argv() {
        let defs = tool_definitions();

        // 1. kite_thread schema exposes watch/unwatch + watch options while retaining subtask prohibition.
        let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
        let thread_actions = thread_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap();
        for act in ["list", "search", "read", "launch", "watch", "unwatch"] {
            assert!(
                thread_actions.iter().any(|v| v == act),
                "kite_thread missing action `{act}`"
            );
        }
        for prop in ["watch", "wake_policy", "batch_group", "label", "target"] {
            assert!(
                thread_def["inputSchema"]["properties"].get(prop).is_some(),
                "kite_thread schema missing `{prop}`"
            );
        }

        // 2. kite_teammate schema exposes optional watch flag.
        let tm_def = defs.iter().find(|t| t["name"] == "kite_teammate").unwrap();
        assert!(tm_def["inputSchema"]["properties"].get("watch").is_some());

        // 3. kite_bg_task schema exposes all 7 actions and expected properties.
        let bg_def = defs.iter().find(|t| t["name"] == "kite_bg_task").unwrap();
        let bg_actions = bg_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap();
        for act in ["run", "list", "read", "write", "stop", "watch", "unwatch"] {
            assert!(
                bg_actions.iter().any(|v| v == act),
                "kite_bg_task missing action `{act}`"
            );
        }
        for prop in [
            "action",
            "command",
            "cwd",
            "label",
            "task_id",
            "input",
            "wait_for",
            "wait_ms",
            "timeout_ms",
            "target",
            "wake_policy",
            "batch_group",
            "scope",
            "max_chars",
            "force",
        ] {
            assert!(
                bg_def["inputSchema"]["properties"].get(prop).is_some(),
                "kite_bg_task schema missing `{prop}`"
            );
        }

        // 4. Permissions & pack disabling for kite_bg_task
        assert_eq!(ToolPermissions::tool_family_for_name("kite_bg_task"), "thread");
        for disabled_pack in ["bg-task", "kite-bg-task", "thread"] {
            let perms = ToolPermissions {
                disabled_plugins: vec![disabled_pack.to_string()],
                ..ToolPermissions::default()
            };
            assert!(
                perms.is_tool_allowed("kite_bg_task").is_err(),
                "kite_bg_task should be blocked when {disabled_pack} is disabled"
            );
        }

        let allowed_root = std::env::temp_dir().join(format!(
            "kite-mcp-bgtask-places-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&allowed_root).unwrap();
        let places_perms = ToolPermissions {
            authorized_roots: vec![allowed_root.clone()],
            ..ToolPermissions::default()
        };
        assert!(places_perms
            .check_call_permissions(
                "kite_bg_task",
                &json!({ "action": "run", "command": "echo hi", "cwd": "../outside" })
            )
            .is_err());
        assert!(places_perms
            .check_call_permissions(
                "kite_bg_task",
                &json!({ "action": "run", "command": "echo hi", "cwd": allowed_root.to_string_lossy().to_string() })
            )
            .is_ok());

        // 5. Argv forwarding for kite_thread, kite_teammate, and kite_bg_task
        let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.borrow_mut().push(argv.to_vec());
            (0, r#"{"ok":true,"textOut":"ok"}"#.to_string())
        };

        assert_eq!(
            call_tool_with(
                "kite_thread",
                &json!({
                    "action": "launch",
                    "prompt": "Audit wave",
                    "watch": false,
                    "wake_policy": "on_all",
                    "batch_group": "wave2"
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_thread",
                &json!({
                    "action": "watch",
                    "thread_id": "th-77",
                    "wake_policy": "on_each",
                    "batch_group": "g1",
                    "label": "Thread 77"
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_thread",
                &json!({ "action": "unwatch", "target": "th-77" }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_teammate",
                &json!({
                    "action": "send",
                    "target": "agent:po-1",
                    "message": "Ping",
                    "watch": false
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({
                    "action": "run",
                    "command": "npm test",
                    "cwd": allowed_root.to_string_lossy().to_string(),
                    "label": "Tests",
                    "wake_policy": "on_all",
                    "batch_group": "ci"
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({ "action": "list", "scope": "all" }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({ "action": "read", "task_id": "bg-1", "max_chars": 2048 }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({ "action": "stop", "task_id": "bg-1", "force": true }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({
                    "action": "watch",
                    "target": "session:term-9",
                    "label": "Server",
                    "wake_policy": "none",
                    "batch_group": "srv"
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({ "action": "unwatch", "target": "bg-1" }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({
                    "action": "write",
                    "task_id": "bg-1",
                    "input": "continue\n",
                    "wait_for": "Ready",
                    "wait_ms": 150,
                    "timeout_ms": 5000,
                    "max_chars": 4096
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({
                    "action": "run",
                    "command": "npm run dev",
                    "wait_for": "port:5173",
                    "wait_ms": 200,
                    "timeout_ms": 8000,
                    "max_chars": 2048
                }),
                &runner
            )["isError"],
            false
        );
        assert_eq!(
            call_tool_with(
                "kite_bg_task",
                &json!({
                    "action": "read",
                    "task_id": "bg-1",
                    "wait_for": "Done",
                    "wait_ms": 100,
                    "timeout_ms": 4000
                }),
                &runner
            )["isError"],
            false
        );

        let calls = recorded.borrow();
        assert_eq!(calls.len(), 13);
        assert!(calls[0].contains(&"--no-watch".to_string()));
        assert!(calls[0].windows(2).any(|w| w == ["--wake-policy", "on_all"]));
        assert!(calls[0].windows(2).any(|w| w == ["--batch-group", "wave2"]));
        assert_eq!(
            calls[1],
            vec![
                "kite", "dispatch", "agent", "thread", "watch", "--thread-id", "th-77",
                "--wake-policy", "on_each", "--batch-group", "g1", "--label", "Thread 77"
            ]
        );
        assert_eq!(
            calls[2],
            vec!["kite", "dispatch", "agent", "thread", "unwatch", "--target", "th-77"]
        );
        assert_eq!(
            calls[3],
            vec![
                "kite", "dispatch", "agent", "teammate", "send", "--target", "agent:po-1",
                "--message", "Ping", "--no-watch"
            ]
        );
        assert_eq!(calls[4][0..6], ["kite", "dispatch", "agent", "bg-task", "run", "--command"]);
        assert!(calls[4].windows(2).any(|w| w == ["--wake-policy", "on_all"]));
        assert!(calls[4].windows(2).any(|w| w == ["--batch-group", "ci"]));
        assert_eq!(
            calls[5],
            vec!["kite", "dispatch", "agent", "bg-task", "list", "--scope", "all"]
        );
        assert_eq!(
            calls[6],
            vec![
                "kite", "dispatch", "agent", "bg-task", "read", "--task-id", "bg-1",
                "--max-chars", "2048"
            ]
        );
        assert_eq!(
            calls[7],
            vec!["kite", "dispatch", "agent", "bg-task", "stop", "--task-id", "bg-1", "--force"]
        );
        assert_eq!(
            calls[8],
            vec![
                "kite", "dispatch", "agent", "bg-task", "watch", "--target", "session:term-9",
                "--label", "Server", "--wake-policy", "none", "--batch-group", "srv"
            ]
        );
        assert_eq!(
            calls[9],
            vec!["kite", "dispatch", "agent", "bg-task", "unwatch", "--target", "bg-1"]
        );
        assert_eq!(
            calls[10],
            vec![
                "kite", "dispatch", "agent", "bg-task", "write", "--task-id", "bg-1",
                "--input", "continue\n", "--wait-for", "Ready", "--wait-ms", "150",
                "--timeout-ms", "5000", "--max-chars", "4096"
            ]
        );
        assert!(calls[11].windows(2).any(|w| w == ["--wait-for", "port:5173"]));
        assert!(calls[11].windows(2).any(|w| w == ["--wait-ms", "200"]));
        assert!(calls[11].windows(2).any(|w| w == ["--timeout-ms", "8000"]));
        assert!(calls[11].windows(2).any(|w| w == ["--max-chars", "2048"]));
        assert!(calls[12].windows(2).any(|w| w == ["--wait-for", "Done"]));
        assert!(calls[12].windows(2).any(|w| w == ["--wait-ms", "100"]));
        assert!(calls[12].windows(2).any(|w| w == ["--timeout-ms", "4000"]));

        assert_eq!(
            call_tool_with("kite_bg_task", &json!({ "action": "run" }), &runner)["isError"],
            true
        );
        assert_eq!(
            call_tool_with("kite_bg_task", &json!({ "action": "write", "task_id": "bg-1" }), &runner)["isError"],
            true
        );
        assert_eq!(
            call_tool_with("kite_thread", &json!({ "action": "watch" }), &runner)["isError"],
            true
        );

        let _ = std::fs::remove_dir_all(&allowed_root);
    }

    #[test]
    fn kite_campaign_enforces_policies_and_workspace_collaboration() {
        let mut denied_perms = ToolPermissions::default();
        denied_perms.agent_id = Some("agent-a".to_string());
        denied_perms.allow_scheduling = true;
        denied_perms
            .tool_policies
            .insert("campaign".to_string(), "deny".to_string());
        let res = call_kite_campaign(
            &json!({ "action": "create", "goal": "Denied test" }),
            &denied_perms,
        );
        assert_eq!(res["isError"], true);
        assert!(res["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("deny"));

        let mut unauth_ws_perms = ToolPermissions::default();
        unauth_ws_perms.agent_id = Some("agent-a".to_string());
        unauth_ws_perms
            .tool_policies
            .insert("campaign".to_string(), "allow".to_string());
        let res_ws = call_kite_campaign(
            &json!({
                "action": "draft_from_roadmap",
                "workspace_id": "ws-nonexistent-unauth"
            }),
            &unauth_ws_perms,
        );
        assert_eq!(res_ws["isError"], true);
        assert!(res_ws["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("not authorized"));

        let res_slices = call_kite_campaign(
            &json!({ "action": "accept_all_ready" }),
            &unauth_ws_perms,
        );
        assert_eq!(res_slices["isError"], true);
        assert!(res_slices["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("requires 'campaign_id'"));

        // P1 Sentinel regression: action='update' must reject cross-workspace reassignment & nested agentId spoofing.
        let res_nested_agent = call_kite_campaign(
            &json!({
                "action": "update",
                "campaign_id": "camp-any",
                "campaign": { "agentId": "other-agent", "name": "Hijack" }
            }),
            &unauth_ws_perms,
        );
        assert_eq!(res_nested_agent["isError"], true);
        assert!(res_nested_agent["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("cannot assign campaign"));

        let res_update_ws = call_kite_campaign(
            &json!({
                "action": "update",
                "campaign_id": "camp-any",
                "campaign": { "workspaceId": "ws-nonexistent-unauth", "name": "Move WS" }
            }),
            &unauth_ws_perms,
        );
        assert_eq!(res_update_ws["isError"], true);
        assert!(res_update_ws["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("not authorized"));
    }

    #[test]
    fn mcp_tool_pruning_omits_settled_tools_keeps_call_live_and_preserves_pinned_tools() {
        struct DbEnvGuard {
            prev: Option<String>,
        }
        impl Drop for DbEnvGuard {
            fn drop(&mut self) {
                match self.prev.as_deref() {
                    Some(v) => std::env::set_var(kite_ctx::ENV_DB_PATH, v),
                    None => std::env::remove_var(kite_ctx::ENV_DB_PATH),
                }
            }
        }

        let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        let _guard = DbEnvGuard { prev };

        let temp_dir = std::env::temp_dir().join(format!(
            "kite-mcp-prune-test-{}-{}",
            std::process::id(),
            kite_ctx::now_unix_secs()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("ctx.db");
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db_path);

        let engine = kite_ctx::ContextEngine::open(&db_path).unwrap();
        let prune = kite_ctx::tool_prune::ToolPruneStore::new(engine.store().clone());
        let ws_path = temp_dir.to_string_lossy().to_string();
        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&temp_dir);

        // Mark a non-pinned tool (`kite_android`) and protected/role-pinned tools as applied.
        for tool_name in [
            "kite_android",
            "kite_swarm",
            "kite_ctx",
            "kite_skill",
            "kite_memory",
        ] {
            prune
                .mark_applied(&repo_key, "kite-dispatch", "default", "mcp", tool_name, 100)
                .unwrap();
        }

        let ctx = McpCallContext {
            workspace_path: Some(ws_path.clone()),
            ..Default::default()
        };
        let perms = ToolPermissions::default();

        // 1. `kite_android` is omitted from tools/list, while role-pinned/protected tools remain immune.
        let defs = tool_definitions_for_context(&perms, &ctx);
        let names: Vec<&str> = defs
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert!(!names.contains(&"kite_android"));
        assert!(names.contains(&"kite_swarm"));
        assert!(names.contains(&"kite_ctx"));
        assert!(names.contains(&"kite_skill"));
        assert!(names.contains(&"kite_memory"));

        // 2. Live tools/call on `kite_android` still executes (not denied) and flips status to `kept`.
        let runner = |_argv: &[String]| (0, "ok".to_string());
        let call_res = call_tool_with_permissions_and_context_impl(
            "kite_android",
            &json!({ "action": "status" }),
            &perms,
            &ctx,
            None,
            None,
            McpRunner::Sequential(&runner),
        );
        let call_text = call_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(!call_text.contains("Permission denied"));

        // 3. `kite_android` immediately reappears on the next tools/list.
        let defs_after = tool_definitions_for_context(&perms, &ctx);
        let names_after: Vec<&str> = defs_after
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str))
            .collect();
        assert!(names_after.contains(&"kite_android"));

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn kite_thread_porting_host_and_routine_campaign_node_id_schemas_and_argv() {
        let defs = tool_definitions();

        let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
        let thread_desc = thread_def["description"].as_str().unwrap_or("");
        assert!(thread_desc.contains("NEVER use action='launch' for subtasks"));
        assert!(thread_desc.contains("transfer"));
        assert!(thread_desc.contains("pull_back"));
        let actions = thread_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap();
        for act in ["list", "search", "read", "launch", "transfer", "pull_back", "watch", "unwatch"] {
            assert!(
                actions.iter().any(|v| v == act),
                "kite_thread missing action `{act}`"
            );
        }
        for prop in [
            "host",
            "include_dirty",
            "port_mode",
            "kickoff_prompt",
            "target_workspace_id",
        ] {
            assert!(
                thread_def["inputSchema"]["properties"].get(prop).is_some(),
                "kite_thread schema missing `{prop}`"
            );
        }

        let routine_def = defs.iter().find(|t| t["name"] == "kite_routine").unwrap();
        assert!(routine_def["inputSchema"]["properties"].get("node_id").is_some());
        let campaign_def = defs.iter().find(|t| t["name"] == "kite_campaign").unwrap();
        assert!(campaign_def["inputSchema"]["properties"].get("node_id").is_some());

        let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.borrow_mut().push(argv.to_vec());
            (0, r#"{"ok":true}"#.to_string())
        };

        // 1. launch with host
        let res_launch = call_tool_with(
            "kite_thread",
            &json!({
                "action": "launch",
                "prompt": "Run Linux check",
                "host": "ubuntu-vps"
            }),
            &runner,
        );
        assert_eq!(res_launch["isError"], false);

        // 2. transfer using explicit thread_id & all porting flags
        let res_transfer = call_tool_with(
            "kite_thread",
            &json!({
                "action": "transfer",
                "thread_id": "thread:th-src-1",
                "host": "node-vps-1",
                "target_workspace_id": "ws-remote-2",
                "include_dirty": true,
                "worktree": true,
                "port_mode": "auto",
                "kickoff_prompt": "Continue on Linux",
                "title": "Linux Port",
                "watch": true,
                "wake_policy": "on_each",
                "batch_group": "port-g1"
            }),
            &runner,
        );
        assert_eq!(res_transfer["isError"], false);

        // 3. transfer omitting thread_id falls back to caller context session/KITE_ADDRESS
        let ctx = McpCallContext {
            session_id: Some("thread:th-caller-9".to_string()),
            ..Default::default()
        };
        let perms = ToolPermissions::default();
        let res_transfer_fallback = call_tool_with_permissions_and_context_impl(
            "kite_thread",
            &json!({
                "action": "transfer",
                "host": "ubuntu-vps",
                "include_dirty": false,
                "port_mode": "raw"
            }),
            &perms,
            &ctx,
            None,
            None,
            McpRunner::Sequential(&runner),
        );
        assert_eq!(res_transfer_fallback["isError"], false);

        // 4. pull_back via target and via host + thread_id
        let res_pull_target = call_tool_with(
            "kite_thread",
            &json!({
                "action": "pull_back",
                "target": "remote:node-vps-1:thread:th-r-7",
                "target_workspace_id": "ws-local-1",
                "include_dirty": false,
                "worktree": true
            }),
            &runner,
        );
        assert_eq!(res_pull_target["isError"], false);

        let res_pull_host = call_tool_with(
            "kite_thread",
            &json!({
                "action": "pull_back",
                "host": "ubuntu-vps",
                "thread_id": "th-r-8"
            }),
            &runner,
        );
        assert_eq!(res_pull_host["isError"], false);

        // 5. kite_routine create forwards --node-id
        let res_routine = call_tool_with(
            "kite_routine",
            &json!({
                "action": "create",
                "name": "Nightly VPS Sweep",
                "prompt": "Check logs",
                "cadence_seconds": 3600,
                "node_id": "node-vps-1"
            }),
            &runner,
        );
        assert_eq!(res_routine["isError"], false);

        // Validation error cases
        assert_eq!(
            call_tool_with("kite_thread", &json!({ "action": "transfer" }), &runner)["isError"],
            true
        );
        assert_eq!(
            call_tool_with("kite_thread", &json!({ "action": "pull_back" }), &runner)["isError"],
            true
        );

        let calls = recorded.borrow();
        assert_eq!(calls.len(), 6);
        assert!(calls[0].windows(2).any(|w| w == ["--host", "ubuntu-vps"]));
        assert_eq!(
            calls[1],
            vec![
                "kite",
                "dispatch",
                "agent",
                "thread",
                "transfer",
                "--thread-id",
                "th-src-1",
                "--host",
                "node-vps-1",
                "--target-workspace-id",
                "ws-remote-2",
                "--include-dirty",
                "--worktree",
                "--port-mode",
                "auto",
                "--kickoff-prompt",
                "Continue on Linux",
                "--title",
                "Linux Port",
                "--watch",
                "--wake-policy",
                "on_each",
                "--batch-group",
                "port-g1"
            ]
        );
        assert_eq!(
            calls[2],
            vec![
                "kite",
                "dispatch",
                "agent",
                "thread",
                "transfer",
                "--thread-id",
                "th-caller-9",
                "--host",
                "ubuntu-vps",
                "--no-dirty",
                "--port-mode",
                "raw"
            ]
        );
        assert_eq!(
            calls[3],
            vec![
                "kite",
                "dispatch",
                "agent",
                "thread",
                "pull-back",
                "--target",
                "remote:node-vps-1:thread:th-r-7",
                "--workspace-id",
                "ws-local-1",
                "--no-dirty",
                "--worktree"
            ]
        );
        assert_eq!(
            calls[4],
            vec![
                "kite",
                "dispatch",
                "agent",
                "thread",
                "pull-back",
                "--target",
                "remote:ubuntu-vps:thread:th-r-8"
            ]
        );
        assert!(calls[5].windows(2).any(|w| w == ["--node-id", "node-vps-1"]));
    }

    #[test]
    fn kite_thread_workspaces_and_set_workspace_schema_and_argv() {
        let defs = tool_definitions();
        let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
        let actions: Vec<&str> = thread_def["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for act in ["workspaces", "set_workspace"] {
            assert!(
                actions.contains(&act),
                "kite_thread missing action `{act}`"
            );
        }

        let recorded: std::sync::Mutex<Vec<Vec<String>>> = std::sync::Mutex::new(Vec::new());
        let runner = |argv: &[String]| -> (i32, String) {
            recorded.lock().unwrap().push(argv.to_vec());
            (0, r#"{"ok":true}"#.to_string())
        };

        let res_ws = call_tool_with("kite_thread", &json!({ "action": "workspaces" }), &runner);
        assert_eq!(res_ws["isError"], json!(false));

        let res_set = call_tool_with(
            "kite_thread",
            &json!({
                "action": "set_workspace",
                "thread_id": "th-77",
                "workspace_id": "C:/repos/kite-mobile"
            }),
            &runner,
        );
        assert_eq!(res_set["isError"], json!(false));

        let res_err = call_tool_with("kite_thread", &json!({ "action": "set_workspace" }), &runner);
        assert_eq!(res_err["isError"], json!(true));

        let calls = recorded.lock().unwrap();
        assert_eq!(
            calls[0],
            vec!["kite", "dispatch", "agent", "thread", "workspaces"]
        );
        assert_eq!(
            calls[1],
            vec![
                "kite",
                "dispatch",
                "agent",
                "thread",
                "set-workspace",
                "--thread-id",
                "th-77",
                "--workspace-id",
                "C:/repos/kite-mobile"
            ]
        );
    }

    #[test]
    fn argos_cross_project_authorization_and_specialist_restriction() {
        crate::persist::initial_state();
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let base = std::env::temp_dir().join(format!("kite-mcp-argos-{suffix}"));
        let ws_a = base.join("repo-a");
        let ws_b = base.join("repo-b");
        let agents_dir = base.join("agents");
        std::fs::create_dir_all(&ws_a).unwrap();
        std::fs::create_dir_all(&ws_b).unwrap();
        std::fs::create_dir_all(&agents_dir).unwrap();

        let ws_a_id = format!("ws-mcp-a-{suffix}");
        let ws_b_id = format!("ws-mcp-b-{suffix}");
        let ws_a_str = ws_a.to_string_lossy().to_string();
        let ws_b_str = ws_b.to_string_lossy().to_string();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            for (id, name, path_str) in [
                (&ws_a_id, "Repo A", &ws_a_str),
                (&ws_b_id, "Repo B", &ws_b_str),
            ] {
                wss.push(crate::persist::Workspace {
                    id: id.clone(),
                    display_name: name.to_string(),
                    created_at_unix_ms: 1,
                    last_opened_at_unix_ms: 1,
                    pinned: false,
                    available: true,
                });
                crate::persist::paths()
                    .lock()
                    .unwrap()
                    .insert(id.clone(), path_str.clone());
            }
        }

        let spec = crate::agents::create_agent(Some(json!({
            "name": "MCP Restricted Specialist",
            "engine": "claude-code",
            "brief": "Restricted",
            "placeDisplayNames": []
        })));
        let spec_id = spec["id"].as_str().unwrap().to_string();

        let orig_argos_places = crate::persist::agents()
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            .map(|a| a.place_display_names.clone())
            .unwrap_or_default();
        {
            let mut list = crate::persist::agents().lock().unwrap();
            if let Some(argos) = list
                .iter_mut()
                .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            {
                argos.place_display_names.clear();
            }
        }

        assert!(is_workspace_authorized_for_agent(
            crate::persist::ARGOS_PRIMARY_AGENT_ID,
            Some(&ws_b_id)
        ));
        assert!(!is_workspace_authorized_for_agent(&spec_id, Some(&ws_b_id)));

        // Also verify SQLite-backed ToolPermissions::from_env_and_context_at for Argos vs specialist.
        let db_file = base.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_file).unwrap();
            conn.execute(
                "CREATE TABLE workspaces (id TEXT PRIMARY KEY, display_name TEXT, folder_path TEXT NOT NULL)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3), (?4, ?5, ?6)",
                rusqlite::params![ws_a_id, "Repo A", ws_a_str, ws_b_id, "Repo B", ws_b_str],
            )
            .unwrap();
            conn.execute(
                "CREATE TABLE agents (id TEXT PRIMARY KEY, place_display_names_json TEXT, allow_scheduling INTEGER, allow_messaging INTEGER, disabled_plugins_json TEXT)",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agents (id, place_display_names_json, allow_scheduling, allow_messaging, disabled_plugins_json) VALUES (?1, '[]', 1, 1, '[]'), (?2, '[]', 1, 1, '[]')",
                rusqlite::params![crate::persist::ARGOS_PRIMARY_AGENT_ID, spec_id],
            )
            .unwrap();
        }

        let argos_ctx = McpCallContext {
            agent_id: Some(crate::persist::ARGOS_PRIMARY_AGENT_ID.to_string()),
            ..Default::default()
        };
        let argos_perms =
            ToolPermissions::from_env_and_context_at(&argos_ctx, Some(&db_file), Some(&agents_dir));
        assert!(crate::agents::validate_path_within_authorized_roots(
            &ws_b.join("file.txt"),
            &argos_perms.authorized_roots
        )
        .is_ok());

        let spec_ctx = McpCallContext {
            agent_id: Some(spec_id.clone()),
            ..Default::default()
        };
        let spec_perms =
            ToolPermissions::from_env_and_context_at(&spec_ctx, Some(&db_file), Some(&agents_dir));
        assert!(crate::agents::validate_path_within_authorized_roots(
            &ws_b.join("file.txt"),
            &spec_perms.authorized_roots
        )
        .is_err());

        // Cleanup
        {
            let mut list = crate::persist::agents().lock().unwrap();
            if let Some(argos) = list
                .iter_mut()
                .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            {
                argos.place_display_names = orig_argos_places;
            }
            list.retain(|a| a.id != spec_id);
        }
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_a_id && w.id != ws_b_id);
        {
            let mut p = crate::persist::paths().lock().unwrap();
            p.remove(&ws_a_id);
            p.remove(&ws_b_id);
        }
        let _ = std::fs::remove_dir_all(&base);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&spec_id));
    }

    #[test]
    fn kite_ctx_v5_schema_deterministic_and_exposes_new_actions() {
        let tools_a = tool_definitions();
        let tools_b = tool_definitions();
        assert_eq!(tools_a, tools_b, "tools/list schema must remain deterministic");
        let ctx_tool = tools_a
            .iter()
            .find(|t| t.get("name").and_then(Value::as_str) == Some("kite_ctx"))
            .expect("kite_ctx schema present");
        let actions: Vec<&str> = ctx_tool["inputSchema"]["properties"]["action"]["enum"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(Value::as_str)
            .collect();
        for expected in [
            "fold_status",
            "fold_restore",
            "cache_report",
            "read_original_image",
        ] {
            assert!(
                actions.contains(&expected),
                "kite_ctx action enum missing '{expected}'"
            );
        }
        let props = ctx_tool["inputSchema"]["properties"].as_object().unwrap();
        for prop in ["session_id", "block_id", "to_file", "out_dir"] {
            assert!(props.contains_key(prop), "kite_ctx missing property '{prop}'");
        }
    }

    #[test]
    fn kite_ctx_v5_fold_restore_places_validation_and_actions_roundtrip() {
        struct DbEnvGuard {
            prev: Option<String>,
        }
        impl Drop for DbEnvGuard {
            fn drop(&mut self) {
                match self.prev.as_deref() {
                    Some(v) => std::env::set_var(kite_ctx::ENV_DB_PATH, v),
                    None => std::env::remove_var(kite_ctx::ENV_DB_PATH),
                }
            }
        }
        let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        let _guard = DbEnvGuard { prev };
        let base = std::env::temp_dir().join(format!("kite-mcp-ctx-v5-{}", uuid::Uuid::new_v4().simple()));
        let ws_dir = base.join("ws");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&ws_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        let db_path = base.join("ctx.sqlite");
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db_path);

        let engine = kite_ctx::ContextEngine::open(&db_path).unwrap();
        let sid = "mcp-v5-session";
        let msgs = vec![
            kite_ctx::FoldMessage {
                id: "u1".to_string(),
                role: kite_ctx::FoldRole::User,
                content_type: kite_ctx::FoldContentType::Text,
                text: "Root user prompt".to_string(),
                tool_name: None,
                tool_call_id: None,
            },
            kite_ctx::FoldMessage {
                id: "a1".to_string(),
                role: kite_ctx::FoldRole::Assistant,
                content_type: kite_ctx::FoldContentType::Text,
                text: "Folded assistant turn src/dispatch/mcp.rs:100".to_string(),
                tool_name: None,
                tool_call_id: None,
            },
        ];
        let cfg = kite_ctx::FoldConfig {
            preserve_recent_messages: 0,
            ..kite_ctx::FoldConfig::default()
        };
        let turn = kite_ctx::process_turn(&msgs, &kite_ctx::FoldState::default(), &cfg, 400);
        let a1_ref = turn.state.ref_by_raw.get("a1").unwrap().clone();
        let folded = kite_ctx::apply_fold(
            &msgs,
            &turn.state,
            &[kite_ctx::FoldRangeSpec {
                start_ref: a1_ref.clone(),
                end_ref: a1_ref,
                summary: String::new(),
                topic: Some("mcp_test".to_string()),
            }],
            &cfg,
            Some(engine.ccr()),
        );
        let block_id = folded.created_block_ids[0].clone();
        kite_ctx::save_fold_state(engine.store(), sid, None, &folded.state).unwrap();

        let img_hash = engine
            .ccr()
            .put(
                "data:image/png;base64,iVBORw0KGgo=",
                "[rescaled_image 320x240]",
                "image_rescale",
                kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
            )
            .unwrap();

        let perms = ToolPermissions {
            authorized_roots: vec![ws_dir.clone()],
            ..Default::default()
        };
        // Reject out_dir outside authorized Places
        let err = perms
            .check_call_permissions(
                "kite_ctx",
                &json!({
                    "action": "fold_restore",
                    "session_id": sid,
                    "block_id": block_id,
                    "to_file": true,
                    "out_dir": outside_dir.to_string_lossy(),
                }),
            )
            .expect_err("out_dir outside authorized Places must be rejected");
        assert!(err.contains("outside the authorized agent Places"));

        let ctx = McpCallContext::default();
        // fold_status
        let status_res = call_kite_ctx_v5_action(
            "fold_status",
            &json!({ "session_id": sid }),
            &perms,
            &ctx,
            None,
        );
        assert_eq!(status_res["isError"], false);
        assert!(status_res["content"][0]["text"].as_str().unwrap().contains("activeBlocks"));

        // fold_restore to authorized out_dir
        let restore_dir = ws_dir.join("restores");
        let restore_res = call_kite_ctx_v5_action(
            "fold_restore",
            &json!({
                "session_id": sid,
                "block_id": block_id,
                "to_file": true,
                "out_dir": restore_dir.to_string_lossy(),
            }),
            &perms,
            &ctx,
            None,
        );
        assert_eq!(restore_res["isError"], false);
        let restore_payload: Value =
            serde_json::from_str(restore_res["content"][0]["text"].as_str().unwrap()).unwrap();
        assert!(std::path::Path::new(restore_payload["path"].as_str().unwrap()).exists());

        // cache_report
        let report_res = call_kite_ctx_v5_action(
            "cache_report",
            &json!({ "session_id": sid, "full": true }),
            &perms,
            &ctx,
            None,
        );
        assert_eq!(report_res["isError"], false);

        // read_original_image
        let img_res = call_kite_ctx_v5_action(
            "read_original_image",
            &json!({ "hash": img_hash }),
            &perms,
            &ctx,
            None,
        );
        assert_eq!(img_res["isError"], false);
        assert!(img_res["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("data:image/png;base64,iVBORw0KGgo="));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn kite_memory_v2_full_parity_workflows_and_readonly_mutation_gates() {
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let pm = engine.project_memory();
        let pk = "kite-v2-parity";

        let tmp_dir = std::env::temp_dir().join(format!(
            "kite-mcp-mem-v2-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let repo_dir = tmp_dir.join("sample-repo");
        std::fs::create_dir_all(&repo_dir).unwrap();

        // 1. current_project resolves directory cleanly
        let resolved = execute_kite_memory_project_action(
            pm,
            "current_project",
            &json!({ "cwd": repo_dir.to_string_lossy() }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(resolved["project"], "sample-repo");
        assert_eq!(resolved["projectSource"], "dir_basename");

        // 2. save_observation -> auto-detects pending judgments -> judge
        let obs1 = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "SQLite WAL concurrency baseline",
                "content": "Enable WAL mode and busy_timeout for shared SQLite store concurrency.",
                "obs_type": "architecture",
                "topic_key": "storage/wal",
                "capture_prompt": "How should we configure SQLite concurrency?"
            }),
            pk,
            Some("architect"),
            Some("sess-v2"),
        )
        .unwrap();
        let id1 = obs1["observation"]["id"].as_i64().unwrap();

        let obs2 = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "SQLite WAL busy timeout tuning",
                "content": "Set SQLite WAL busy_timeout to 5000ms for concurrent multi-host reads.",
                "obs_type": "decision"
            }),
            pk,
            Some("architect"),
            Some("sess-v2"),
        )
        .unwrap();
        let id2 = obs2["observation"]["id"].as_i64().unwrap();
        assert_eq!(obs2["judgmentRequired"], true);
        let pending = obs2["pendingJudgments"].as_array().unwrap();
        assert!(!pending.is_empty());
        let judgment_id = pending[0]["syncId"].as_str().unwrap().to_string();

        let conflicts = execute_kite_memory_project_action(
            pm,
            "list_conflicts",
            &json!({ "limit": 20 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(conflicts["count"].as_u64().unwrap(), 1);

        let judged = execute_kite_memory_project_action(
            pm,
            "judge",
            &json!({
                "judgment_id": judgment_id,
                "relation": "compatible",
                "reason": "Complementary WAL timeout setting",
                "confidence": 0.92,
                "model": "test-model"
            }),
            pk,
            Some("architect"),
            None,
        )
        .unwrap();
        assert_eq!(judged["applied"], true);

        // 3. update_observation + compare
        let updated = execute_kite_memory_project_action(
            pm,
            "update_observation",
            &json!({
                "id": id2,
                "content": "Set SQLite WAL busy_timeout to 5000ms and synchronous=NORMAL."
            }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(updated["revisionCount"], 2);

        let compared = execute_kite_memory_project_action(
            pm,
            "compare",
            &json!({
                "id_a": id2,
                "id_b": id1,
                "relation": "not_conflict",
                "confidence": 0.95,
                "reasoning": "Both WAL rules coexist cleanly",
                "model": "test-model"
            }),
            pk,
            Some("sentinel"),
            None,
        )
        .unwrap();
        assert_eq!(compared["cachedNotConflict"], true);

        // 4. timeline around id2
        let obs3 = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Post-WAL benchmark note",
                "content": "Verified zero SQLITE_BUSY errors under 8 parallel workers.",
                "obs_type": "lesson"
            }),
            pk,
            None,
            None,
        )
        .unwrap();
        let id3 = obs3["observation"]["id"].as_i64().unwrap();

        let tl = execute_kite_memory_project_action(
            pm,
            "timeline",
            &json!({ "id": id2, "before": 5, "after": 5 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(tl["focus"]["id"], id2);
        assert!(!tl["before"].as_array().unwrap().is_empty());
        assert!(!tl["after"].as_array().unwrap().is_empty());

        // 5. consolidate preview + confirm
        let preview = execute_kite_memory_project_action(
            pm,
            "consolidate",
            &json!({
                "source_ids": [id1, id2],
                "title": "Unified SQLite WAL Contract",
                "content": "Enable WAL mode, synchronous=NORMAL, and 5000ms busy_timeout.",
                "obs_type": "architecture",
                "confirm": false
            }),
            pk,
            Some("architect"),
            Some("sess-v2"),
        )
        .unwrap();
        assert_eq!(preview["applied"], false);
        assert_eq!(preview["driftDetected"], false);
        let fp = preview["fingerprint"].as_str().unwrap().to_string();

        let confirmed = execute_kite_memory_project_action(
            pm,
            "consolidate",
            &json!({
                "source_ids": [id1, id2],
                "title": "Unified SQLite WAL Contract",
                "content": "Enable WAL mode, synchronous=NORMAL, and 5000ms busy_timeout.",
                "obs_type": "architecture",
                "confirm": true,
                "fingerprint": fp
            }),
            pk,
            Some("architect"),
            Some("sess-v2"),
        )
        .unwrap();
        assert_eq!(confirmed["applied"], true);
        assert!(confirmed["survivorId"].as_i64().unwrap() > 0);

        // 6. capture_passive + save_prompt / search_prompts + suggest_topic_key
        let passive = execute_kite_memory_project_action(
            pm,
            "capture_passive",
            &json!({
                "content": "Summary\n\n## Key Learnings:\n- Always keep hidden_command for Windows subprocesses.\n- Never export personal scope to git sync.",
                "source": "session-close"
            }),
            pk,
            None,
            Some("sess-v2"),
        )
        .unwrap();
        assert_eq!(passive["saved"], 2);

        let prompt_saved = execute_kite_memory_project_action(
            pm,
            "save_prompt",
            &json!({
                "content": "Please keep Windows subprocess creation hidden.",
                "role": "user"
            }),
            pk,
            None,
            Some("sess-v2"),
        )
        .unwrap();
        assert!(prompt_saved["id"].as_i64().unwrap() > 0);

        let prompts_found = execute_kite_memory_project_action(
            pm,
            "search_prompts",
            &json!({ "query": "Windows subprocess", "limit": 10 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert!(prompts_found["count"].as_u64().unwrap() >= 1);

        let suggested = execute_kite_memory_project_action(
            pm,
            "suggest_topic_key",
            &json!({ "title": "Windows Subprocess Hygiene", "obs_type": "pattern" }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert!(suggested["topicKey"].as_str().unwrap().contains('/'));

        // 7. scope="personal" isolation & unified context + git_sync never leaks personal
        let personal_obs = execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Personal Editor Preference",
                "content": "Prefer concise diffs and conventional commits.",
                "obs_type": "preference",
                "scope": "personal"
            }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(personal_obs["observation"]["scope"], "personal");

        let personal_search = execute_kite_memory_project_action(
            pm,
            "search_project",
            &json!({ "scope": "personal", "query": "concise" }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(personal_search["count"], 1);

        let unified_ctx = execute_kite_memory_project_action(
            pm,
            "project_context",
            &json!({ "include_personal": true, "max_chars": 4000 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert!(unified_ctx["markdown"]
            .as_str()
            .unwrap()
            .contains("Personal Editor Preference"));

        let exported = execute_kite_memory_project_action(
            pm,
            "git_sync_export",
            &json!({ "cwd": repo_dir.to_string_lossy() }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(exported["skippedNonProjectScope"], 1);

        let imported = execute_kite_memory_project_action(
            pm,
            "git_sync_import",
            &json!({ "cwd": repo_dir.to_string_lossy() }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(imported["projectKey"], pk);

        // 8. session lifecycle + doctor + list_projects + delete_observation
        let s_start = execute_kite_memory_project_action(
            pm,
            "session_start",
            &json!({ "session_id": "sess-life", "title": "Wave 2C" }),
            pk,
            Some("backend"),
            None,
        )
        .unwrap();
        assert_eq!(s_start["status"], "active");
        let s_end = execute_kite_memory_project_action(
            pm,
            "session_end",
            &json!({ "session_id": "sess-life", "summary": "Completed bridge" }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(s_end["status"], "ended");
        let s_fin = execute_kite_memory_project_action(
            pm,
            "session_finalize",
            &json!({ "session_id": "sess-life", "summary": "Finalized bridge" }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(s_fin["status"], "finalized");

        let projects = execute_kite_memory_project_action(
            pm,
            "list_projects",
            &json!({}),
            pk,
            None,
            None,
        )
        .unwrap();
        assert!(projects["count"].as_u64().unwrap() >= 1);

        let doc = execute_kite_memory_project_action(
            pm,
            "doctor",
            &json!({}),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(doc["healthy"], true);

        let del = execute_kite_memory_project_action(
            pm,
            "delete_observation",
            &json!({ "id": id3 }),
            pk,
            None,
            None,
        )
        .unwrap();
        assert_eq!(del["deleted"], true);

        // 9. Read-only role blocks ALL new mutating actions fail-closed
        let ro_ctx = McpCallContext::for_role("reviewer");
        let noop_runner = |_: &[String]| (0, "{}".to_string());
        for ro_act in [
            "current_project",
            "timeline",
            "list_projects",
            "list_conflicts",
            "pending_judgments",
            "search_prompts",
            "suggest_topic_key",
            "doctor",
        ] {
            assert!(
                is_readonly_memory_allowed_action(ro_act),
                "expected {ro_act} to be allowed for read-only roles"
            );
            assert!(
                !is_mutating_project_memory_action(ro_act, "project"),
                "expected {ro_act} to be classified as non-mutating"
            );
        }
        for mut_act in [
            "update_observation",
            "delete_observation",
            "judge",
            "judge_many",
            "compare",
            "consolidate",
            "merge_projects",
            "capture_passive",
            "save_prompt",
            "session_start",
            "session_end",
            "session_finalize",
            "git_sync_export",
            "git_sync_import",
        ] {
            assert!(
                !is_readonly_memory_allowed_action(mut_act),
                "expected {mut_act} to be denied for read-only roles"
            );
            assert!(
                is_mutating_project_memory_action(mut_act, "project"),
                "expected {mut_act} to be classified as mutating"
            );
            let resp = handle_jsonrpc_message_with_permissions_and_context(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 101,
                    "method": "tools/call",
                    "params": {
                        "name": "kite_memory",
                        "arguments": { "action": mut_act }
                    }
                }),
                &ToolPermissions::default(),
                &ro_ctx,
                None,
                None,
                &noop_runner,
            )
            .unwrap();
            assert_eq!(
                resp["result"]["isError"], true,
                "expected read-only role to block kite_memory action='{mut_act}'"
            );
            assert!(resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap()
                .contains("Permission denied"));
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn places_restricted_agent_cannot_bypass_project_memory_isolation() {
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let pm = engine.project_memory();

        let base = std::env::temp_dir().join(format!(
            "kite-mcp-places-mem-iso-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let root_alpha = base.join("Alpha Repo");
        let root_beta = base.join("Beta Repo");
        let root_outside = base.join("Outside Repo");
        std::fs::create_dir_all(&root_alpha).unwrap();
        std::fs::create_dir_all(&root_beta).unwrap();
        std::fs::create_dir_all(&root_outside).unwrap();

        let pk_alpha = kite_ctx::derive_project_key(&root_alpha);
        let pk_beta = kite_ctx::derive_project_key(&root_beta);
        let pk_outside = kite_ctx::derive_project_key(&root_outside);

        // Seed authorized alpha + unauthorized outside data (observations, conflicts, prompts, sessions)
        execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Alpha SQLite concurrency rule",
                "content": "Enable WAL mode and busy_timeout for Alpha SQLite concurrency.",
                "obs_type": "architecture"
            }),
            &pk_alpha,
            None,
            Some("sess-alpha"),
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Alpha SQLite concurrency timeout",
                "content": "Configure Alpha SQLite concurrency busy_timeout to 5000ms.",
                "obs_type": "decision"
            }),
            &pk_alpha,
            None,
            Some("sess-alpha"),
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Outside secret credential policy",
                "content": "Outside repo private secret policy with WAL mode concurrency.",
                "obs_type": "architecture"
            }),
            &pk_outside,
            None,
            Some("sess-outside"),
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({
                "title": "Outside secret credential rotation",
                "content": "Outside repo private secret policy rotation every 30 days.",
                "obs_type": "decision"
            }),
            &pk_outside,
            None,
            Some("sess-outside"),
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "save_prompt",
            &json!({ "content": "Shared keyword prompt for alpha workspace", "role": "user" }),
            &pk_alpha,
            None,
            Some("sess-alpha"),
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "save_prompt",
            &json!({ "content": "Shared keyword prompt for outside secret workspace", "role": "user" }),
            &pk_outside,
            None,
            Some("sess-outside"),
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "session_start",
            &json!({ "session_id": "sess-alpha", "title": "Alpha session" }),
            &pk_alpha,
            Some("backend"),
            None,
        )
        .unwrap();
        execute_kite_memory_project_action(
            pm,
            "session_start",
            &json!({ "session_id": "sess-outside", "title": "Outside session" }),
            &pk_outside,
            Some("backend"),
            None,
        )
        .unwrap();

        let perms_alpha = ToolPermissions {
            authorized_roots: vec![root_alpha.clone()],
            ..ToolPermissions::default()
        };

        // 1. merge_projects blocks unauthorized from_keys AND unauthorized to_key
        let err_merge_from = execute_kite_memory_project_action_with_perms(
            pm,
            "merge_projects",
            &json!({ "from_keys": [pk_outside], "to_key": pk_alpha }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .expect_err("merge_projects with unauthorized from_keys must fail");
        assert!(err_merge_from.contains("Permission denied"), "got: {err_merge_from}");

        let err_merge_to = execute_kite_memory_project_action_with_perms(
            pm,
            "merge_projects",
            &json!({ "from_keys": [pk_alpha], "to_key": pk_outside }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .expect_err("merge_projects with unauthorized to_key must fail");
        assert!(err_merge_to.contains("Permission denied"), "got: {err_merge_to}");

        // 2. search_project with all_projects: true filters strictly to authorized Places
        let search_all = execute_kite_memory_project_action_with_perms(
            pm,
            "search_project",
            &json!({ "all_projects": true, "query": "WAL", "limit": 20 }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        let search_rows = search_all["observations"].as_array().unwrap();
        assert!(!search_rows.is_empty());
        assert!(
            search_rows
                .iter()
                .all(|obs| obs["projectKey"].as_str() == Some(pk_alpha.as_str())),
            "all_projects search must not leak unauthorized projects: {search_rows:?}"
        );

        // 3. list_projects filters strictly to authorized Places
        let listed = execute_kite_memory_project_action_with_perms(
            pm,
            "list_projects",
            &json!({}),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        let project_keys: Vec<&str> = listed["projects"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|p| p["projectKey"].as_str())
            .collect();
        assert_eq!(project_keys, vec![pk_alpha.as_str()]);

        // 4. list_conflicts / pending_judgments with all_projects: true stays scoped to authorized project_key
        let conflicts = execute_kite_memory_project_action_with_perms(
            pm,
            "list_conflicts",
            &json!({ "all_projects": true, "limit": 50 }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        assert_eq!(conflicts["projectKey"].as_str(), Some(pk_alpha.as_str()));
        for j in conflicts["judgments"].as_array().unwrap() {
            assert!(
                !j["sourceTitle"]
                    .as_str()
                    .unwrap_or("")
                    .contains("Outside"),
                "list_conflicts must not leak outside judgments: {j:?}"
            );
        }

        // 5. search_prompts with all_projects: true stays scoped to authorized project_key
        let prompts = execute_kite_memory_project_action_with_perms(
            pm,
            "search_prompts",
            &json!({ "all_projects": true, "query": "Shared keyword", "limit": 20 }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        assert_eq!(prompts["projectKey"].as_str(), Some(pk_alpha.as_str()));
        let prompt_rows = prompts["prompts"].as_array().unwrap();
        assert_eq!(prompt_rows.len(), 1);
        assert_eq!(prompt_rows[0]["projectKey"].as_str(), Some(pk_alpha.as_str()));

        // 6. doctor with all_projects: true stays scoped to authorized project_key
        let doctor = execute_kite_memory_project_action_with_perms(
            pm,
            "doctor",
            &json!({ "all_projects": true }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        assert_eq!(doctor["projectKey"].as_str(), Some(pk_alpha.as_str()));

        // 7. session_end and session_finalize reject sessions belonging to unauthorized projects
        let err_end = execute_kite_memory_project_action_with_perms(
            pm,
            "session_end",
            &json!({ "session_id": "sess-outside", "summary": "Tampered end" }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .expect_err("session_end on foreign project session must fail");
        assert!(err_end.contains("Permission denied"), "got: {err_end}");

        let err_fin = execute_kite_memory_project_action_with_perms(
            pm,
            "session_finalize",
            &json!({ "session_id": "sess-outside", "summary": "Tampered finalize" }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .expect_err("session_finalize on foreign project session must fail");
        assert!(err_fin.contains("Permission denied"), "got: {err_fin}");

        // Own project session_end and session_finalize still succeed
        let ok_end = execute_kite_memory_project_action_with_perms(
            pm,
            "session_end",
            &json!({ "session_id": "sess-alpha", "summary": "Authorized end" }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        assert_eq!(ok_end["status"], "ended");

        let ok_fin = execute_kite_memory_project_action_with_perms(
            pm,
            "session_finalize",
            &json!({ "session_id": "sess-alpha", "summary": "Authorized finalize" }),
            &pk_alpha,
            None,
            None,
            &perms_alpha,
        )
        .unwrap();
        assert_eq!(ok_fin["status"], "finalized");

        // 8. merge_projects succeeds when BOTH from_keys and to_key are in authorized_roots
        execute_kite_memory_project_action(
            pm,
            "save_observation",
            &json!({ "title": "Beta note", "content": "Note in authorized beta repo" }),
            &pk_beta,
            None,
            None,
        )
        .unwrap();
        let perms_alpha_beta = ToolPermissions {
            authorized_roots: vec![root_alpha.clone(), root_beta.clone()],
            ..ToolPermissions::default()
        };
        let ok_merge = execute_kite_memory_project_action_with_perms(
            pm,
            "merge_projects",
            &json!({ "from_keys": [pk_beta], "to_key": pk_alpha }),
            &pk_alpha,
            None,
            None,
            &perms_alpha_beta,
        )
        .unwrap();
        assert_eq!(ok_merge["targetProject"].as_str(), Some(pk_alpha.as_str()));
        assert_eq!(ok_merge["movedObservations"], 1);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn kite_web_fetch_schema_permissions_and_in_process_execution() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        let defs = tool_definitions();
        let fetch_def = defs
            .iter()
            .find(|t| t["name"] == "kite_web_fetch")
            .expect("kite_web_fetch must be registered");
        let serialized = serde_json::to_string(fetch_def).unwrap();
        assert!(!serialized.contains("\"anyOf\""));
        assert!(!serialized.contains("\"oneOf\""));
        assert!(READ_ONLY_ROLE_TOOLS.contains(&"kite_web_fetch"));
        assert_eq!(ToolPermissions::tool_family_for_name("kite_web_fetch"), "ctx");

        for pack in ["ctx", "kite-ctx"] {
            let perms = ToolPermissions {
                disabled_plugins: vec![pack.to_string()],
                ..ToolPermissions::default()
            };
            assert!(
                perms.is_tool_allowed("kite_web_fetch").is_err(),
                "kite_web_fetch must be blocked when {pack} is disabled"
            );
        }

        let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
        let port = listener.local_addr().unwrap().port();
        let server_thread = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let body = "<html><body><h1>Kite Docs</h1><p>Fast cached fetch.</p><pre><code>cargo test</code></pre></body></html>";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        let res = call_tool_with_permissions_and_context_at(
            "kite_web_fetch",
            &json!({
                "url": format!("http://127.0.0.1:{port}/docs"),
                "mode": "map",
                "fresh": true
            }),
            &ToolPermissions::default(),
            &McpCallContext::default(),
            None,
            None,
            &|_| (0, String::new()),
        );
        let _ = server_thread.join();
        assert_eq!(res["isError"], json!(false), "res={res:?}");
        let text = res["content"][0]["text"].as_str().unwrap_or("");
        assert!(text.contains("Kite Docs"), "got: {text}");

        let missing_url = call_tool_with_permissions_and_context_at(
            "kite_web_fetch",
            &json!({ "url": "   " }),
            &ToolPermissions::default(),
            &McpCallContext::default(),
            None,
            None,
            &|_| (0, String::new()),
        );
        assert_eq!(missing_url["isError"], json!(true));

        let ssrf_blocked = call_tool_with_permissions_and_context_at(
            "kite_web_fetch",
            &json!({ "url": "http://169.254.169.254/latest/meta-data/", "fresh": true }),
            &ToolPermissions::default(),
            &McpCallContext::default(),
            None,
            None,
            &|_| (0, String::new()),
        );
        assert_eq!(ssrf_blocked["isError"], json!(true));
    }

    #[test]
    fn kite_run_checks_dag_and_client_mtu_in_process() {
        let defs = tool_definitions();
        let rc_def = defs
            .iter()
            .find(|t| t["name"] == "kite_run_checks")
            .expect("kite_run_checks schema");
        let item_props = &rc_def["inputSchema"]["properties"]["commands"]["items"]["properties"];
        for field in ["id", "after", "after_any", "reserve_output_bytes"] {
            assert!(
                item_props.get(field).is_some(),
                "kite_run_checks item schema missing {field}"
            );
        }
        assert!(rc_def["inputSchema"]["properties"].get("fail_fast").is_some());
        assert!(rc_def["inputSchema"]["properties"].get("jobs").is_some());
        assert_eq!(
            rc_def["inputSchema"]["properties"]["maxBytes"]["maximum"],
            json!(16384)
        );

        let dag_res = call_tool_with_permissions_and_context_at(
            "kite_run_checks",
            &json!({
                "jobs": [
                    {
                        "id": "first",
                        "cmd": "echo dag-first-ok",
                        "reserve_output_bytes": 512
                    },
                    {
                        "id": "second",
                        "command": "echo dag-second-ok",
                        "after": ["first"]
                    }
                ],
                "fail_fast": true
            }),
            &ToolPermissions::default(),
            &McpCallContext::default(),
            None,
            None,
            &|_| (0, String::new()),
        );
        assert_eq!(dag_res["isError"], json!(false), "dag_res={dag_res:?}");
        let text = dag_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(text.contains("2 passed, 0 failed"), "got: {text}");

        let cycle_res = call_tool_with_permissions_and_context_at(
            "kite_run_checks",
            &json!({
                "commands": [
                    { "id": "a", "command": "echo a", "after": ["b"] },
                    { "id": "b", "command": "echo b", "after": ["a"] }
                ]
            }),
            &ToolPermissions::default(),
            &McpCallContext::default(),
            None,
            None,
            &|_| (0, String::new()),
        );
        assert_eq!(cycle_res["isError"], json!(true));
        let cycle_text = cycle_res["content"][0]["text"].as_str().unwrap_or("");
        assert!(cycle_text.contains("cycle"), "got: {cycle_text}");
    }

    #[test]
    fn mcp_client_aware_mtu_and_eager_load_metadata() {
        let default_ctx = McpCallContext::default();
        assert_eq!(
            default_ctx.default_inline_mtu(),
            kite_ctx::output_budget::DEFAULT_INLINE_MAX_BYTES
        );

        let large_ctx = McpCallContext {
            client_name: Some("claude-code".to_string()),
            ..McpCallContext::default()
        };
        assert_eq!(
            large_ctx.default_inline_mtu(),
            kite_ctx::output_budget::DEFAULT_LARGE_WINDOW_INLINE_BYTES
        );

        let init_msg = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "clientInfo": { "name": "cursor", "version": "1.0" }
            }
        });
        assert_eq!(extract_client_info_name(&init_msg).as_deref(), Some("cursor"));

        let defs = tool_definitions_for_with_options(&ToolPermissions::default(), None, true);
        for core_tool in [
            "kite_batch_search",
            "kite_outline",
            "kite_read_slices",
            "kite_run_checks",
            "kite_web_fetch",
            "kite_bg_task",
            "kite_ctx",
        ] {
            let def = defs
                .iter()
                .find(|t| t["name"] == core_tool)
                .unwrap_or_else(|| panic!("missing core tool {core_tool}"));
            assert_eq!(
                def["_meta"]["anthropic/alwaysLoad"],
                json!(true),
                "{core_tool} must expose _meta.anthropic/alwaysLoad=true"
            );
        }
        let non_core = defs
            .iter()
            .find(|t| t["name"] == "kite_diff")
            .expect("kite_diff");
        assert!(non_core.get("_meta").is_none());
    }
}
