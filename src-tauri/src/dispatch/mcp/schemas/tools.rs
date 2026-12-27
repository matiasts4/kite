use serde_json::{json, Value};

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
                "rotate",
                "permissions",
                "shake",
                "open_url",
                "button",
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
        "orientation": { "type": "string", "enum": ["portrait", "landscape_left", "portrait_upside_down", "landscape_right"], "description": "Target device orientation for action='rotate'." },
        "permission": { "type": "string", "description": "Android runtime permission name (e.g. android.permission.CAMERA) for action='permissions'." },
        "button": { "type": "string", "description": "Hardware/nav button name (back|home|recents|power|volume_up|volume_down) for action='button'." },
        "url": { "type": "string", "description": "URL or deep link to open for action='open_url'." },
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
        "description": "Render interactive surfaces natively inline inside the active chat thread (default placement: 'inline', no sidebar needed). Supports 12 unified kinds via action='show'|'update'|'close' with id, kind, title, spec, and patch: diagram, sequence, erd, state, timeline, table, form, checklist (run:true), kanban (starts:true), chart, review, html (plus legacy blocks[]). FAST PATH: Emit directly from the inline spec templates below without reading internal source files to discover schemas. For codebase visuals, ground key symbols with at most 1-2 kite_batch_search or kite_outline calls (NEVER run codegraph sync or read full files just to draw a diagram), keep diagrams crisp (5-10 high-signal nodes with concise labels/descriptions and repo-relative 'path:line' refs), and reuse the same id with action='update' + patch instead of duplicating.",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {
                    "type": "string",
                    "enum": ["show", "update", "close"],
                    "default": "show",
                    "description": "Unified surface lifecycle action: 'show' creates/replaces a surface (requires kind, title, spec), 'update' mutates an open surface by id (accepts patch, spec, or title), 'close' marks an open surface closed."
                },
                "id": {
                    "type": "string",
                    "description": "Stable lowercase surface slug matching ^[a-z0-9][a-z0-9-]{0,39}$ (alias for 'pane'; auto-generated as ui-<n> on action='show' when omitted; required for 'update' and 'close')."
                },
                "pane": {
                    "type": "string",
                    "description": "Alias for 'id' (also used by legacy blocks[] views)."
                },
                "kind": {
                    "type": "string",
                    "enum": [
                        "diagram", "sequence", "erd", "state", "timeline",
                        "table", "form", "checklist", "kanban", "chart", "review", "html"
                    ],
                    "description": "Unified inline surface kind (required for action='show')."
                },
                "title": {
                    "type": "string",
                    "description": "Concise surface title (required for action='show' and legacy blocks[] views)."
                },
                "spec": {
                    "type": "object",
                    "description": "Kind-specific spec for action='show' (or full replace on 'update'). Colors: blue|green|yellow|red|purple|teal|pink|gold|gray. Key icons: server|database|globe|shield|cpu|zap|layers|workflow|plug|hard-drive|message-square|sparkles. Refs: 'path:line' or 'path:start-end'. Compact 1-line templates:\n- diagram: {direction:'LR'|'TB', groups?:[{id,label,color?}], nodes:[{id,label,kind?:'service|database|queue|cache|client|external|storage|function|note',group?,tech?,description?,status?:'planned|existing|deprecated|risk',color?,icon?,ref?} | 'id[kind]: Label'], edges:[{from,to,label?,style?:'sync|async|data|dependency'} | 'from->to: Label' | 'from-->to: Async' | 'from==>to: Data']}\n- sequence: {participants?:[{id,label,kind?:'actor|service|db|external',color?,icon?}], messages:[{id?,from,to,label,kind?:'sync|async|return|self'}], fragments?:[{kind:'alt|opt|loop|par',label,from,to}]}\n- erd: {tables:[{id,label?,color?,columns:[{name,type?,pk?,fk?:'table.col',nullable?}]}]}\n- state: {direction?:'LR'|'TB', groups?:[{id,label,color?}], states:[{id,label?,kind?:'initial|normal|final|choice',group?,color?}], transitions:[{from,to,event?}], current?:'id'}\n- timeline: {tasks:[{id,label,start:'YYYY-MM-DD',end?:'YYYY-MM-DD',duration?:5,progress?:0..100,dependsOn?:['id'],color?}]}\n- table: {columns:[{key,label?,type?:'text|number|date|status|link',align?}], rows:[{id,cells:{k:v},ref?}], selectable?:true, editable?:false}\n- form: {description?, submitLabel?, fields:[{id,type:'text|textarea|number|select|multiselect|checkbox|radio|slider|date',label,options?:['a','b'],default?,required?}]}\n- checklist: {run?:true, items:[{id,label,done?:false,status?:'pending|running|done|failed',items?:[{id,label,done?}]}]}\n- kanban: {columns:[{id,label,starts?:false,limit?:3}], cards:[{id,title,column,description?,tags?:['p0'],ref?}]}\n- chart: {type:'bar|line|area|pie|donut|scatter', labels?:['A','B'], series:[{name,values?:[1,2],points?:[{x,y}],color?}], unit?:'ms'}\n- review: {summary?, files:[{path,before?,after?,hunks?:[{id,oldStart,newStart,lines:['-old','+new',' ctx']}]}]}\n- html: {html:'<div>...</div>', height?:240, data?:{}}"
                },
                "patch": {
                    "type": "object",
                    "description": "Incremental patch for action='update' (updates nodes/edges/items/cards/hunks/fields by id without resending the full spec)."
                },
                "placement": {
                    "type": "string",
                    "enum": ["inline", "right", "down", "zoomed", "browser"],
                    "default": "inline",
                    "description": "Target presentation surface: 'inline' (native inline chat card, default), 'right' (RightDock Show tab), 'down' (compact layout), 'zoomed' (expanded view), or 'browser' (self-contained HTML export)."
                },
                "url": {
                    "type": "string",
                    "description": "Optional related http(s) URL associated with the view."
                },
                "cwd": {
                    "type": "string",
                    "description": "Optional workspace root directory used for resolving relative code refs or log commands."
                },
                "thread_id": {
                    "type": "string",
                    "description": "Optional target thread ID (defaults to calling KITE_ADDRESS thread:<id> or 'default')."
                },
                "blocks": {
                    "type": "array",
                    "minItems": 1,
                    "description": "Backward-compatible legacy visual blocks (omit when using unified kind+spec). Supported types: markdown, stats, table, chart, flow, sequence, mermaid, blueprint, image, compare, diff, log, prototype, choice, confirm.",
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
            "required": []
        }
    })
}

/// Return the MCP tool catalog for `tools/list`.

pub(super) fn tool_and_ctx_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "kite_ctx",
            "description": "Compact context reader, native semantic graph capsules (capsule, explore, impact, affected), workspace/knowledge search, shared context handoffs, and CCR retrieval.",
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
                            "read_original_image",
                            "capsule",
                            "explore",
                            "impact",
                            "affected"
                        ]
                    },
                    "path": { "type": "string", "description": "File or directory path inside authorized agent Places." },
                    "mode": { "type": "string", "description": "Compact read mode (signatures, map, lines:N-M, full)." },
                    "query": { "type": "string", "description": "Search query across workspace and knowledge packs." },
                    "limit": { "type": "integer", "description": "Maximum search matches." },
                    "budget_tokens": { "type": "integer", "description": "Token budget cap for capsule or explore (256-16000)." },
                    "symbols": { "type": "array", "items": { "type": "string" }, "description": "Optional seed symbol names for capsule." },
                    "files": { "type": "array", "items": { "type": "string" }, "description": "Optional file paths for capsule or affected." },
                    "target": { "type": "string", "description": "Target symbol or file path for impact." },
                    "max_depth": { "type": "integer", "description": "Maximum traversal depth for impact (1-6)." },
                    "include_tests": { "type": "boolean", "description": "Include affected test discovery in capsule." },
                    "include_git_diff": { "type": "boolean", "description": "Include compact git diff in capsule." },
                    "fresh": { "type": "boolean", "description": "Bypass epistemic/read cache for capsule or explore." },
                    "swarm_id": { "type": "string", "description": "Optional swarm identifier for epistemic scoping." },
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
            "description": "Control Kite's embedded browser (Workbench split or RightDock) via native in-process CDP with kite-ctx semantic AX diffs, batched actions, deterministic replay recipes, automatic per-thread tab reuse, and console/network diagnostics.",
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
                        "description": "Browser operation. Start with discover/tabs to inspect open surfaces and dev servers. open auto-reuses this thread's existing browser tab unless new_tab=true or isolated=true, and returns an initial compressed AX snapshot + availableRecipes in 1 turn; prefer discover -> open -> replay or batch(autoSaveIntent) -> errors -> receipt -> close (for disposable tabs); use screenshot only for visual checks."
                    },
                    "url": { "type": "string", "description": "Target URL (for action='open')." },
                    "surface_id": { "type": "string", "description": "Target browser tab/surface ID. Pass to target a specific tab; omitted on action='open' automatically reuses this thread's existing tab unless new_tab=true." },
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
                    "wait_for_approval": { "type": "boolean", "default": true, "description": "When blocked by an `ask` policy rule, wait for the user's browser approval decision instead of failing immediately." },
                    "background": { "type": "boolean", "default": false, "description": "Set true to keep tab hidden in background (auto-reaped on turn settle); default false reveals the live tab inside the active Workbench or RightDock browser pane." },
                    "new_tab": { "type": "boolean", "default": false, "description": "Set true on action='open' to explicitly open a brand-new tab instead of auto-reusing this thread's existing browser tab." },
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
                                "type": { "type": "string", "enum": ["text", "regex", "glob", "fuzzy", "git", "codegraph", "graph", "explore"] },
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
