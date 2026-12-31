use super::*;

pub(super) fn format_subagent_settings_section(
    settings: &crate::subagent_settings::SubagentSettings,
    roles: &[crate::subagent_settings::SubagentRoleRecord],
) -> String {
    let enabled: Vec<&crate::subagent_settings::SubagentStackEntry> =
        settings.stack.iter().filter(|e| e.enabled).collect();
    if enabled.is_empty()
        && settings.default_delegation.is_none()
        && settings.lightweight_delegation.is_none()
        && settings.browser_delegation.is_none()
        && settings.override_policy == crate::subagent_settings::OverridePolicy::Allow
        && roles.is_empty()
    {
        return String::new();
    }
    let mut out = vec!["\nConfigured Subagents Stack & Roles:".to_string()];
    out.push(format!(
        "- Override policy: `{}` (`--override-stack` for explicit models under `ask`).",
        settings.override_policy.as_str()
    ));
    if let Some(def) = settings.default_delegation.as_ref() {
        let eff = def
            .effort
            .as_deref()
            .map(|e| format!(" (effort: {e})"))
            .unwrap_or_default();
        out.push(format!(
            "- Default subagent delegation: `{}/{}`{eff}",
            def.provider, def.model
        ));
    }
    if let Some(lw) = settings.lightweight_delegation.as_ref() {
        let eff = lw
            .effort
            .as_deref()
            .map(|e| format!(" (effort: {e})"))
            .unwrap_or_default();
        out.push(format!(
            "- Lightweight delegation: `{}/{}`{eff}",
            lw.provider, lw.model
        ));
    }
    if let Some(bd) = settings.browser_delegation.as_ref() {
        let eff = bd
            .effort
            .as_deref()
            .map(|e| format!(" (effort: {e})"))
            .unwrap_or_default();
        out.push(format!(
            "- Browser subagent delegation (`--role browser`): `{}/{}`{eff}",
            bd.provider, bd.model
        ));
    }
    if !enabled.is_empty() {
        let items: Vec<String> = enabled
            .iter()
            .map(|e| match e.effort.as_deref() {
                Some(eff) => format!("{}/{} ({eff})", e.provider, e.model),
                None => format!("{}/{}", e.provider, e.model),
            })
            .collect();
        out.push(format!("- Curated enabled stack: {}", items.join(", ")));
    }
    if settings.default_delegation.is_some() || !enabled.is_empty() {
        out.push(
            "- Omit `--provider`/`--model` on `kite dispatch run --via thread` to use the default/stack above unless explicitly requested."
                .to_string(),
        );
    }
    if !roles.is_empty() {
        let role_lines: Vec<String> = roles
            .iter()
            .map(|r| {
                let target = match (&r.provider, &r.model) {
                    (Some(p), Some(m)) => format!(" [{p}/{m}]"),
                    (Some(p), None) => format!(" [{p}]"),
                    (None, _) if r.command.eq_ignore_ascii_case("auto") => {
                        " [inherit stack]".to_string()
                    }
                    _ => format!(" [{}]", r.command),
                };
                let desc = r
                    .description
                    .as_deref()
                    .map(|d| format!(" — {d}"))
                    .unwrap_or_default();
                format!("`{}` ({}){target}{desc}", r.slug, r.scope)
            })
            .collect();
        out.push(format!(
            "- Role profiles (`--role <slug>`): {}",
            role_lines.join("; ")
        ));
    }
    out.push(String::new());
    out.join("\n")
}

pub fn compose_manual_with(
    settings: &crate::subagent_settings::SubagentSettings,
    roles: &[crate::subagent_settings::SubagentRoleRecord],
) -> String {
    let names = crate::dispatch::programs::lines();
    let config_section = format_subagent_settings_section(settings, roles);
    format!(
        "\
Kite Dispatch

Call this CLI when KITE_DISPATCH=1 or KITE_THREAD_MODE=1 is set in the environment (even when KITE_ADDRESS is empty in multiplexed daemons); never fall back to native `invoke_subagent`.
Outside that environment the CLI still works for a person.

Start another agent in one line:
  kite dispatch run <program> \"<task>\"
Example: kite dispatch run grok \"Look at the login bug.\"
The first word is the program. For a known agent, the remaining words are the task.
A word that is neither a known agent nor a role file starts that program. The remaining words are its arguments, and they are not typed as a second prompt.
An agent does not get a pane unless --pane. A person gets a pane unless --hidden. --hidden wins.
This text is the complete manual. Do not search the repository for these commands. Do not open a file to learn them. The task arrives when the process starts.
A parent hears when a child enters blocked, done, error, or gone.
Inbox files do not open panes. Delivery is this command.

Programs:
{names}

Commands:
  kite dispatch ls
  kite dispatch programs
  kite dispatch providers [--refresh]
  kite dispatch models [<provider>] [--refresh]
  kite dispatch run <program> \"<task>\"
  kite dispatch run --via thread [--provider <provider>] [--model <model>] [--effort <level>] [--role <slug>] [--title \"<mission>\"] [--workspace inherit|share|branch] [--task \"<t1>\" --task \"<t2>\"] [--count <1..8>] [--override-stack] [--wait] [--timeout-ms <ms>] [\"<task>\"]
  kite dispatch run --via terminal --engine <engine> --name <alias> [--parent <address>] [--file <path>] [--pane] [--hidden]
  kite dispatch run --role <name> --name <alias> [--file <path>]
  kite dispatch send <address> \"<text>\" [--file <path>] [--if ready] [--force] [--wait] [--timeout-ms <ms>]
  kite dispatch wait [<address>] [--until idle,done,blocked] [--timeout-ms <ms>] [--children all|any]
  kite dispatch read <address> [--lines 80] [--last]
  kite dispatch report --to <address> --body \"<text>\"
  kite dispatch kill <address>
  kite dispatch interrupt <address>
  kite dispatch keys <address> <key...>
  kite dispatch attach <address>
  kite dispatch swarm <title|add|post|read|wait|status|model|kill|channel|view|merge|analytics|radar|claim|inspect-peer|check-overlap> ...
  kite dispatch mcp
  kite dispatch hook-subagent [--agent <name>]
  kite dispatch skill

Inside a Kite terminal the command is `kite` on PATH.
`run` returns the address when the session exists. It does not wait for a pane and it does not start a second process for that pane.
An agent does not get a pane unless --pane. A person gets a pane unless --hidden. --hidden wins.
`ls` lines are `address`, then `alias:<name>` when set, then the engine when the run recorded one, then the state.
When `--parent` is omitted and KITE_ADDRESS is `session:`, `thread:`, or `alias:`, that address is the parent. The words human and agent are not parents.
`read` returns the screen text or child thread output (`--last` extracts the final assistant response, or a concise bounded live summary while running). It does not type.
`wait` blocks until the destination (or `--children all|any`) matches or the timeout elapses. The default CLI `wait` timeout is 30000 ms (MCP waits default to 120000 ms, max 150000 ms). A CLI `wait` timeout exits 1 with error timeout.
`interrupt` writes Ctrl+C and does not press Enter.
`keys` writes the named keys and presses Enter only when the key is enter.
`kill` ends that session and the children that do not outlive it.
`attach` asks the desktop to show that session.
`kill`, `interrupt`, `keys`, and `attach` work while the destination is working or blocked.

Live Provider & Model Discovery (Run Before Picking a Custom Provider):
- Thread providers (`--via thread --provider <name>`): `antigravity`, `grok`, `codex`, `claude`, `cursor`, `opencode`, `gemini` (aliases: `agy`, `claude-code`, `open-code`, `cursor-agent`). Use `programs` only for `--via terminal` CLI tools.
- If `Default subagent delegation` or `Curated enabled stack` is listed below in `Configured Subagents Stack & Roles`, OMIT `--provider` and `--model` (do NOT run `kite dispatch providers` to hunt for another provider) unless you are picking among multiple enabled stack entries or the user explicitly asked for a different provider/model.
- When no default/stack is configured or you need live model IDs, inspect connected providers first (never invent or hardcode legacy model IDs):
  kite dispatch providers [--refresh]
  kite dispatch models <provider> [--refresh]
- If a connected provider's CLI manages models dynamically (`claude`, `gemini`) or when using the configured default delegation, omit `--model`.
- When the user explicitly requests a specific model or provider outside the curated stack (`ask` override policy), pass `--override-stack` (or `override_stack: true` in MCP); if an explicit model/provider is unavailable, Kite automatically falls back to configured defaults.{config_section}

Cross-provider subagents (`--via thread` & `kite_subagent_*` MCP tools):
- First-class MCP tools (`kite dispatch mcp`; schemas under `mcp/kite-dispatch/`): prefer `kite_subagent_run` (`task`, `tasks`, `n`, `title`, `titles`, `role`, `host` [optional paired remote node ID/name; omit for local], `provider`, `model`, `effort`, `workspace`, `wait`, `timeout_ms` [default 120000, max 150000], `override_stack`), `kite_subagent_send` (`target`, `message`, `wait`, `timeout_ms`), `kite_subagent_wait` (`targets`, `children`, `timeout_ms` — if a wait slice elapses while subagents are still active, call `kite_subagent_wait` again instead of polling `kite_subagent_read`), `kite_subagent_read` (`target`, `last`, `lines`; bounded to 8000 chars), `kite_subagent_stop` (`target`, `reason`; cleanly cancels stalled/abandoned workers), and `kite_swarm` (`action`, `members`, `fork`, `wait_for`, `until`, `merge`, `analytics`) when available.
- Inside Thread Mode (`KITE_DISPATCH=1` / `KITE_THREAD_MODE=1`, even if `KITE_ADDRESS` is empty), `--via` defaults to `thread` (or pass `--via thread` explicitly) and never falls back to native `invoke_subagent`. Keep the main orchestrator on a heavy reasoning model and delegate focused tasks to the user's configured default subagent or curated stack (`--provider`, `--model`, optional `--effort minimal|low|medium|high|xhigh|max|ultra`).
- Pass a concise 2-6 word mission `--title \"<what it will do>\"` (`title` / `titles` in MCP) alongside `--role <slug>` (execution profile from `Settings -> Subagents`), so parallel workers show distinct task-oriented names instead of repeating the same role slug; quote prompts cleanly (never embed shell redirections like `2>&1` or pipes as unquoted prompt words).
- Single blocking call using configured default (`--wait` prints the child's final reply and `[subagent_id: thread:<id>]`):
  kite dispatch run --via thread --role hunter --title \"Fix draft tab spinner\" --workspace inherit --wait \"<task>\"
- Single blocking call with explicit stack provider/model (when multiple stack entries exist or user requested a specific model):
  kite dispatch run --via thread --provider <provider> [--model <fast_model_id>] --role hunter --title \"Implement API handler\" --workspace share --wait \"<task>\"
- Batch parallel fan-out in one call (`--task` or `--count 1..8`) or multi-turn follow-up (`send --wait`):
  kite dispatch run --via thread --role hunter --title \"Update schema\" --title \"Add tests\" --workspace share --task \"<task 1>\" --task \"<task 2>\" --wait
  kite dispatch send thread:<id> \"<task>\" --wait
- Parallel fan-out without `--wait`: launch multiple child threads (use `--workspace share` or `branch` for isolated git worktrees when editing files concurrently; `inherit` shares the workspace), then wait and inspect:
  kite dispatch wait thread:<id>   # or: kite dispatch wait --children all
  kite dispatch read thread:<id> --last
- Compact handoffs (`kite_ctx` + `<<ccr:HASH>>`): avoid pasting bulky file dumps, diffs, or full logs into subagent prompts or board messages. Store large artifacts once with `kite_ctx` `action=\"share_put\"` (`key`, `content`, `scope=\"workspace\"|\"session\"`) or pass `<<ccr:HASH>>` handles, then pull only needed slices via `kite_ctx` (`share_get`, `ccr_retrieve`), `kite_batch_search`, `kite_outline`, `kite_read_slices`, `kite_run_checks`, or `kite_diff`.

Cross-provider swarm (`kite dispatch swarm`):
- Coordinate multi-agent teams across providers/models on a monotonic `#seq` board:
  kite dispatch swarm title \"<title>\"
  kite dispatch swarm add --name <role> [--provider <provider>] [--model <model>] [--effort <level>] [--workspace inherit|share|branch] [--channels <ch1,ch2>] [--fork <member|coordinator>] [--role <slug>] [--title \"<mission>\"] [--override-stack] --brief \"<assignment>\"
  kite dispatch swarm post [--channel <channel>] \"<message>\"
  kite dispatch swarm read [--since <seq>] [--channel <channel|*>]
  kite dispatch swarm wait [--since <seq>] [--mentions-only] [--wait-for <csv>] [--until any|all_settled] [--channel <ch>] [--timeout-ms <ms>]
  kite dispatch swarm status
  kite dispatch swarm model --name <role> [--provider <provider>] --model <new_model> [--effort <level>] [--override-stack]
  kite dispatch swarm kill <role>
  kite dispatch swarm merge <role> [--no-cleanup]   # recycles clean KiteSpace slot by default; preserves on conflict
  kite dispatch swarm radar [--since-seq <n>] [--max-tokens <n>] [--json]
  kite dispatch swarm claim --target <path|glob|symbol> [--kind path|glob|symbol] [--mode write|read_dep|contract]
  kite dispatch swarm inspect-peer --tx-id <tx> [--mode summary|diff|file] [--file <path>]
  kite dispatch swarm check-overlap [--paths <csv>] [--pre-land]
  kite dispatch swarm analytics [--min-count <n>] [--json]
  kite dispatch swarm channel <create|subscribe|unsubscribe|archive|list> [--channel <name>] [--topic \"<text>\"] [--name <role>]
- Extensible Pack roles (`--role <slug>`): built-in specialists (`tracker`, `researcher`, `architect`, `analyst`, `hunter`, `frontend`, `backend`, `debugger`, `refactorer`, `tester`, `docs`, `sentinel`, `security`, `perf`, `scout`, `watcher`) plus custom `.kite/agents/<slug>.md` overrides or unrestricted ad-hoc workers (patterns tracked via `analytics`).
- Reactive `@mention` wakeup: `waiting` workers sleep at zero token cost and wake only when a post mentions `@<role>`, `@<prefix>`, `@#<channel>`, or `@all` (e.g. `kite dispatch swarm post \"@verifier check #2\"`). Park without polling using `kite dispatch swarm wait --since <seq>`.
- Quota failover: swap a stalled or rate-limited worker's provider/model while keeping its conversation history intact via `kite dispatch swarm model --name <role> --provider <provider> --model <new_model>`.
- Native Antigravity `/swarm` precedence: when the user explicitly invokes `/swarm` on an Antigravity thread (loading Antigravity's native `swarm` skill), use Antigravity's native `swarm`, `post_message`, `read_board`, and `swarm_wait` tools exclusively for that swarm instead of `kite_swarm`; continue using `kite_swarm` and `kite_subagent_run` for cross-provider swarms and non-`/swarm` orchestration.

Agent service tools (`kite agent` / `kite dispatch agent` or MCP `kite_thread`, `kite_memory`, `kite_agent_items`, `kite_agent_suggest`, `kite_campaign`, `kite_routine`, `kite_teammate`, `kite_tasks`, `kite_ctx`, `kite_diff`, `kite_bg_task`):
- `kite agent thread list [--workspace-id <id>] [--agent-id <id>] [--cursor <n>] [--limit <n>]`
- `kite agent thread search --query \"<text>\" [--workspace-id <id>] [--agent-id <id>] [--cursor <n>] [--limit <n>]`
- `kite agent thread read --thread-id <id> [--cursor <n>] [--limit <n>]`
- `kite agent thread launch --prompt \"<task>\" [--title \"<title>\"] [--workspace <id|path>] [--host <node>] [--provider <p>] [--model <m>] [--mode <m>] [--effort <e>] [--worktree] [--odd <path>] [--open] [--orchestrate] [--watch|--no-watch] [--wake-policy on_each|on_all|none] [--batch-group <key>]` (ONLY when the user explicitly requests opening a separate top-level conversation — NEVER for subtasks, parallel ODD tasks, reviews, or fallback when subagents fail; use `kite_subagent_run` / `kite dispatch run --via thread` or `kite_swarm` for all subtasks)
- `kite agent thread transfer --thread-id <id> --host <node> [--target-workspace-id <id>] [--include-dirty|--no-dirty] [--worktree|--no-worktree] [--port-mode auto|raw] [--kickoff-prompt \"<text>\"] [--title \"<title>\"] [--watch|--no-watch] [--wake-policy on_each|on_all|none] [--batch-group <key>]` (`kite_thread` `transfer`; cross-OS full thread porting to a paired node)
- `kite agent thread pull-back --target <remote:node:thread:id> [--workspace-id <id>] [--include-dirty|--no-dirty] [--worktree|--no-worktree]` (`kite_thread` `pull_back`; pull remote thread back to local)
- `kite agent thread watch --thread-id <id> [--wake-policy on_each|on_all|none] [--batch-group <key>] [--label \"<text>\"]` & `kite agent thread unwatch --target <id>` (`kite_thread` watch/unwatch; reactive completion wakeup)
- `kite agent thread workspaces` (`kite_thread` `workspaces`; list registered local Kite projects with id/name/folderPath before launching or switching) & `kite agent thread set-workspace [--thread-id <id>] --workspace-id <id|name|path|none>` (`kite_thread` `set_workspace`; rebind a thread's workspace or working directory without auto-registering new projects)
- `kite agent memory read [--target agent|user|project] [--agent-id <id>] [--project-key <key>]` (`kite_memory`; also `kite agent memory <save-observation|search-project|get-observation|project-context|relate|pin|review-queue|mark-reviewed|session-summary> [--project-key <key>] ...`)
- `kite agent memory add --text \"<fact>\" [--target agent|user|project] [--agent-id <id>] [--project-key <key>]`
- `kite agent memory search --query \"<text>\" [--target agent|user|project] [--agent-id <id>] [--project-key <key>] [--limit <n>]`
- `kite_agent_items` (MCP: `action=list|create|update|answer`, `title`, `status=planned|working|waiting|needs_you|done|canceled`, `question`, `options`, `wait_note`, `linked_thread_id`, `expected_version`) — track deliverables and post structured `needs_you` decision prompts (auto-linked to `KITE_ADDRESS` on `create`) that resume the thread when answered in Control Panel
- `kite_agent_suggest` (MCP: `action=list|create|update|resolve|delete|dismiss`, `suggestion_id`, `title`, `why`, `ask`, `link`) — emit and self-maintain proactive Look-Around suggestions (`update`/`resolve`/`delete` without polluting user `dismissed_titles`; `dismiss` for user rejections)
- `kite_campaign` (MCP: `action=list|status|create|update|upsert_focus|remove_focus|draft_from_roadmap|request_launch|start|pause|resume|approve_proposal|accept_slice|accept_all_ready|reject_slice|list_slices|digest`, `campaign_id`, `slice_id`, `focus_id`, `agent_id`, `workspace_id`, `node_id`, `name`, `goal`, `execution_mode`, `debate_mode`, `require_visual_pair`, `focus`, `focuses`, `module_slug`, `request_approval`, `message`, `auto_start`, `reason`, `add_quota_budget_percent`) / CLI `kite agent campaign <list|status|digest|create|draft-from-roadmap|upsert-focus|request-launch|start|pause|resume|approve-proposal|accept-slice|accept-all-ready|reject-slice> [--campaign-id <id>] [--slice-id <id>] [--agent-id <id>] [--workspace-id <id>] [--node-id <id>] [--name \"<text>\"] [--goal \"<text>\"] [--module-slug <slug>] [--auto-start] [--request-approval] [--reason \"<text>\"] [--add-quota <pct>]` — inspect, create, draft, or control continuous Focus Evolution Campaigns and morning review digests
- `kite agent routine list [--agent-id <id>]` (requires `allowAgentScheduling`)
- `kite agent routine create --name \"<name>\" --prompt \"<prompt>\" [--every <seconds>] [--workspace-id <id>] [--node-id <id>]` (requires `allowAgentScheduling`)
- `kite agent routine toggle --routine-id <id> --enabled <true|false>` (requires `allowAgentScheduling`)
- `kite agent routine run --routine-id <id>` (requires `allowAgentScheduling`)
- `kite agent teammate list` (requires `allowAgentMessaging`)
- `kite agent teammate send --target <agent_id|name> --message \"<text>\" [--watch|--no-watch]` (requires `allowAgentMessaging`)
- `kite agent teammate delegate --target <agent_id|name> --task \"<task>\" [--wait] [--timeout-ms <ms>]` (requires `allowAgentMessaging`)
- `kite agent bg-task <run|list|read|write|stop|watch|unwatch> [--command \"<cmd>\"] [--cwd <dir>] [--label \"<text>\"] [--task-id <id>] [--target <id>] [--input \"<text>\"] [--wait-for <regex|port:N>] [--wait-ms <ms>] [--timeout-ms <ms>] [--wake-policy on_each|on_all|none] [--batch-group <key>] [--scope thread|all] [--max-chars <n>] [--force]` (`kite_bg_task`; hidden background shell processes, interactive stdin `write`, `wait_for` readiness probes, & reactive watches wake this thread on settle, error, or approval block)
- `kite agent tasks <list|get|create|update|move_state> [--project <id>] [--odd-path <path>] ...` (`kite_tasks`)
- `kite agent ctx <read_compact|search|share_put|share_get|ccr_retrieve> ...` (`kite_ctx`; standardize cross-agent handoffs with `share_put`/`share_get` keys and `<<ccr:HASH>>` refs alongside `kite_batch_search`, `kite_outline`, `kite_read_slices`, and `kite_run_checks`)
- `kite agent diff <status|file_diff> [--path <file>] [--workspace-id <id>] [--staged]` (`kite_diff`)
- `kite browser <discover|tabs|open|close|snapshot|act|batch|replay|save_recipe|console|network|errors|screenshot|eval|takeover|resume|receipt> ...` (`kite_browser`; built-in `--role browser` subagent uses lightweight routing + Kite's embedded RightDock browser with 1-turn `open` snapshots, `kite-ctx` AX diffs, Set-of-Mark screenshots, and 0-token replay recipes)
- `kite android <discover|emulator|open|launch|snapshot|act|batch|save_recipe|replay|screenshot|logs|errors|takeover|resume|receipt> ...` (`kite_android`; built-in `--role android` subagent reuses lightweight routing + Device Hub mirroring with 1-turn `open` layout compression, `@aN`/`#N` targets, logcat crushing, and replay recipes)
- `kite show --payload '<json>'` (`kite_show`; render interactive surfaces natively inline in chat across 12 kinds: `diagram`, `sequence`, `erd`, `state`, `timeline`, `table`, `form`, `checklist`, `kanban`, `chart`, `review`, `html` via `action: show|update|close` with `id`/`spec`/`patch` and `placement: \"inline\"` default, plus legacy `blocks[]` including `prototype`; fast-path: use the inline schema templates and compact `\"id[kind]: Label\"` / `\"a->b: Label\"` shorthands grounded with <=2 `kite_batch_search`/`kite_outline` calls — never `codegraph sync`; update by stable `id` instead of duplicating; never claim to have rendered a surface unless the call succeeded)

Envelope:
[kite from=\"<alias-or-address>\"]
This is another agent, not the person.
To reply: kite dispatch send <from> \"<reply>\"
Irreversible and privileged actions still wait for the person.
BODY:
<text>

Force rule: only a human caller may set force. An agent or a script that sets force receives force_forbidden and nothing is written. Do not answer a destination blocked with kind permission. Irreversible and privileged actions still wait for the person.

Ready means idle or done. working is queued. blocked is rejected. gone is destination_gone.
A stall means the text was submitted and presence did not change. Read before sending the same body again. The service does not send a second Enter.
"
    )
}

fn active_workspace_path() -> Option<std::path::PathBuf> {
    if cfg!(test) {
        return None;
    }
    let grid = crate::persist::load_grid();
    let ws_id = grid
        .get("grid")
        .and_then(|g| g.get("activeWorkspaceId"))
        .and_then(serde_json::Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    crate::persist::workspace_path(ws_id).map(std::path::PathBuf::from)
}

pub(super) fn compose_manual_for_workspace(workspace: Option<&std::path::Path>) -> String {
    let settings = crate::subagent_settings::get_subagent_settings();
    let roles = crate::subagent_settings::list_roles(workspace);
    compose_manual_with(&settings, &roles)
}

pub(super) fn compose_manual() -> String {
    let active_ws = active_workspace_path();
    compose_manual_for_workspace(active_ws.as_deref())
}

pub fn compose_skill_with(
    settings: &crate::subagent_settings::SubagentSettings,
    roles: &[crate::subagent_settings::SubagentRoleRecord],
) -> String {
    let manual = compose_manual_with(settings, roles);
    let has_configured =
        settings.default_delegation.is_some() || settings.stack.iter().any(|e| e.enabled);
    let description = if has_configured {
        "Trigger: kite dispatch, spawn agent, subagent, swarm, KITE_DISPATCH. Omit --provider/--model to use the configured Settings -> Subagents default/stack before probing providers or spawning subagents (--via thread) or swarms."
    } else {
        "Trigger: kite dispatch, spawn agent, subagent, swarm, KITE_DISPATCH. Run kite dispatch providers and kite dispatch models <provider> before spawning cross-provider subagents (--via thread) or swarms (kite dispatch swarm)."
    };
    format!(
        "\
---
name: kite-dispatch
description: \"{description}\"
---

{manual}"
    )
}

pub fn skill_text_for_workspace(workspace: Option<&std::path::Path>) -> String {
    let settings = crate::subagent_settings::get_subagent_settings();
    let roles = crate::subagent_settings::list_roles(workspace);
    compose_skill_with(&settings, &roles)
}

pub(super) fn compose_skill() -> String {
    let active_ws = active_workspace_path();
    skill_text_for_workspace(active_ws.as_deref())
}

pub fn manual_text() -> String {
    compose_manual()
}

pub fn skill_text() -> String {
    compose_skill()
}

/// Returns the on-demand `kite-browser/SKILL.md` playbook packaged inside `kite-dispatch`.
pub fn compose_browser_skill() -> String {
    "\
---
name: kite-browser
description: \"Trigger: browser, web UI, test web app, localhost, kite_browser, --role browser, screenshot, recipe, browser cost. Control Kite's embedded browser (Workbench or RightDock) with kite-ctx compression, auto-reused tabs, recipes, live cursor, approvals, and cost telemetry.\"
---

# Kite Embedded Browser (`kite_browser` & `--role browser`)

## 1. Delegate Multi-Step Web QA (Cost Optimization)
- When a thread uses a heavier reasoning/orchestrator model, delegate web UI verification, E2E testing, and evidence capture to `kite_subagent_run` with `role: \"browser\"` — and OMIT `provider`/`model` so Kite automatically selects the configured lightweight Browser / Default Subagent model from `Settings -> Subagents`.
- Use `kite_browser` directly only inside the browser worker or for a quick single read-only check (`discover`, `tabs`, `errors`, `receipt`).

## 2. Low-Cost Execution Loop (`kite-ctx`)
1. `discover` / `tabs`: inspect active localhost dev servers (`knownRoutes`, `recipeCount`) and already-open `surfaceId`s (with live URL and `ownerThreadId`) before opening a new URL.
2. `open`: runs in Kite's **Built-in Isolated Browser** by default (dedicated WebView2 host profile with native occlusion throttling, automatic tab discarding, and hidden-tab tracker/media blocking) or attaches directly to the user's **Local Chrome Profile** (`DevToolsActivePort` over `127.0.0.1`, configured in `Settings -> Navegador`), and automatically reuses your thread's existing browser tab when `surface_id` is omitted (pass `surface_id` to target a specific tab, or `new_tab: true` only when a second tab is genuinely required). Pass `wait_until: \"load\"` (or `\"networkidle\"` for SPAs) and `include_snapshot: true` to receive the compressed AX tree, `availableRecipes`, and `originAtlas` in **one turn**.
   - `background: true`: preferred for parallel multi-agent fan-outs and silent checks — blocks ads/trackers/video/fonts while hidden, screenshots/AX snapshots/interactions still work cleanly via on-demand wake without hijacking the active pane or burning idle GPU, and settled tabs automatically discard to reclaim RAM.
   - `background: false` (default): use when live visual observation is needed (reveals the single active Workbench or RightDock browser pane with subtle edge highlight, live animated cursor, top-center intent status pill, and instant `Esc`/click human takeover).
   - `isolated: true`: clean InPrivate profile (no inherited cookies/storage; never auto-reused).
3. `replay`: if `availableRecipes` lists a matching `intent`, replay first (~0 LLM DOM tokens) with `params` for any `paramSlots` listed; failed locators auto-heal from the refreshed AX tree.
4. `snapshot`: prefer `mode: \"auto\"` (semantic AX diff / unchanged stub); use `mode: \"interactive_only\"` for action-heavy forms/tables, `mode: \"summary\"` for quick orientation, and `scope` (`'main'`|`'dialog'`|`'@eN'`), `viewport_only: true`, `query`, or `max_nodes` on dense pages.
5. `batch` (over single `act`): group sequential UI steps (`click`, `right_click`, `fill`, `type`, `press`, `hover`, `scroll`, `select`, `drag`, `upload`, `dialog`, `extract`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call and pass `auto_save_intent` when repeatable. New-window/`target=\"_blank\"` tabs appear in `hostFacts.spawnedPopups`.
6. `emulate` / `storage` / `metrics`: test dark/light themes & reduced-motion or offline/latency via `emulate` (`color_scheme`, `reduced_motion`, `offline`, `latency_ms`, `reset: true`), inspect or clear secret-redacted cookies/`localStorage`/`sessionStorage` via `storage` (`op: \"get\"|\"clear\"`, `kind: \"all\"|\"cookies\"|\"local\"|\"session\"`), and collect DOM/JS heap/LCP timings via `metrics`.
7. `errors` / `network` / `console`: prefer `errors` or `network` (`only_errors: true`, headers omitted by default unless `include_headers: true`); `kite_browser` returns compact unescaped plain text by default (`raw_json: true` opts into raw JSON diagnostics).
8. `screenshot`: cost-capped (`max_edge: 1024`, `format: \"jpeg\"`). Pass `annotate: true` for Set-of-Mark `@eN` boxes ONLY when visual layout/alignment inspection is needed. Live overlay elements auto-hide during capture.
9. `receipt`: cite ONLY host-verified `hostFacts` (`visitedOrigins`, `blockedOrigins`, `navigationError`, `spawnedPopups`, error counts, screenshot SHA-256). Never claim unvisited routes passed.
10. `close`: close disposable tabs you opened once your `receipt` is captured unless the user asked to keep them open or they are paused for sign-in/takeover.

## 3. Interactive Approvals & Safety Gates
- Keep `wait_for_approval: true` when navigating restricted origins, non-discovered `localhost:<port>` targets, or running `eval`: Kite automatically surfaces an app-wide approval card + Notification Center alert (`Allow Once`, `Allow Domain`, `Deny`) even when BrowserView is closed, coalesces concurrent identical requests, and canonicalizes `www.`/apex rules so redirects never double-prompt. Per-port `localhost` isolation keeps `localhost:3000` separate from `localhost:8080`. Download guardrails auto-block executables/active markup under agent control and prompt for unallowlisted origins or `blob:`/`data:` URLs (configurable in `Settings -> Navegador`).
- Never attempt to bypass CAPTCHA, OAuth/SSO sign-in, 2FA, or payment pages: return the paused state so the person can sign in and resume.
- Pass `quiet_overlay: true` only when testing pixel visuals where no in-page cursor indicator should appear between steps.

## 4. Parameterized Cost Audit (`kite ctx`)
- Inspect per-run/session token savings and dynamic USD estimates: `kite ctx browser cost [--session <id>] [--json]`
- Inspect or tune per-1M token & screenshot pricing profiles: `kite ctx pricing list [--json]` / `kite ctx pricing set --model <pattern> --input <usd> [--cached <usd>] [--output <usd>] [--image-tokens <n>]`
"
    .to_string()
}

/// Returns the on-demand `kite-android/SKILL.md` playbook packaged inside `kite-dispatch`.
pub fn compose_android_skill() -> String {
    "\
---
name: kite-android
description: \"Trigger: android, apk, adb, emulator, avd, device hub, kite_android, --role android, logcat, android cost. Control Android devices and AVDs with kite-ctx layout compression, semantic diffs, #N box targeting, recipes, and cost telemetry.\"
---

# Kite Agentic Android QA (`kite_android` & `--role android`)

## 1. Delegate Multi-Step Android QA (Cost Optimization)
- Delegate mobile UI testing, logcat inspection, and screenshot evidence to `kite_subagent_run` with `role: \"android\"` — and OMIT `provider`/`model` so Kite routes via the configured lightweight QA / Default Subagent model in `Settings -> Subagents`.
- Use `kite_android` directly only inside the Android worker or for a quick single read-only check (`discover`, `errors`, `receipt`).

## 2. Low-Cost Execution Loop (`kite-ctx`)
1. `discover`: inspect connected ADB devices (`devices`), AVDs (`avds`), active Device Hub & Compose Preview sidecar states, and any cached `appAtlas` / `recipeCount` before starting anything.
2. **Embedded Headless Emulators & RAM Guard**: `emulator` `op: \"start\"` launches headless by default (zero external OS window) and reveals Kite's native **Mobile** panel (H.264 `<canvas>` streaming + live touch/keyboard control across RightDock and Workbench splits) so the person can watch or take over. Reuse an already-running emulator or physical phone; never start duplicate AVDs unless `allow_multiple: true`. Also supports `op: \"profiles\" | \"create\" | \"remove\"`.
3. `open`: launch (`package`, optional `activity`, or `uri` deep link) or install (`apk_path`) and return the compressed layout tree (`@aN` refs), `availableRecipes`, and `appAtlas` in **one turn**, revealing the native **Mobile** panel (`background: false`).
4. `replay`: if `availableRecipes` lists a matching `intent`, replay first (~0 UI tokens) with `params` for listed `paramSlots`. Otherwise use `snapshot` (`mode: \"auto\"` for semantic layout diff/stub reuse & per-app chrome stripping, plus `scope`, `query`, `max_nodes` filters).
5. `batch` (over single `act`): combine sequential steps (`tap`, `long_press`, `fill`, `type`, `key`, `swipe`, `scroll_to`, `wait_for`, `assert_text`, `assert_absent`, `assert_package`, `assert_no_crashes`) into one call and pass `auto_save_intent` when repeatable. When the native Mobile stream is active, `tap`/`type`/`key`/`swipe` execute directly over the low-latency binary control socket with automatic `adb` fallback. Additional verbs: `rotate`, `permissions` (`grant|revoke|reset`), `shake`, `open_url`, `button`.
6. `screenshot`: capture cost-capped PNG with SHA-256 deduplication; pass `annotate: true` to draw Set-of-Mark `#N` boxes for visual checks or fallback steps (`{ \"op\": \"tap\", \"box\": \"#N\" }`).
7. `preview`: drive **Android Compose Preview** directly inside RightDock (`op: \"list\" | \"session\" | \"render\" | \"state\" | \"settings\"`) with `project_dir`, `reference`, and `fqns`.
8. `errors` / `logs`: inspect scrubbed & SmartCrusher-compressed logcat (`FATAL EXCEPTION` / `ANR in` signatures counted).
9. `receipt`: cite ONLY host-verified `hostFacts` (`deviceSerial`, `visitedScreens`, `crashCount`, screenshot SHA-256).

## 3. Safety & Sensitive Screens
- Never bypass 2FA, biometrics, Play Store checkout, or payment screens: pause and return `pausedForUser` so the person completes auth manually before `resume`.

## 4. Parameterized Cost Audit (`kite ctx`)
- Inspect Android token savings & USD estimates: `kite ctx android cost [--session <id>] [--json]`
- Inspect/tune pricing profiles: `kite ctx pricing list [--json]`
"
    .to_string()
}

pub fn compose_thread_rules_markdown_with(
    settings: &crate::subagent_settings::SubagentSettings,
    roles: &[crate::subagent_settings::SubagentRoleRecord],
) -> String {
    let config_section = format_subagent_settings_section(settings, roles);
    format!(
        "\
<!-- kite-dispatch:start -->
## Kite Subagents & Swarms (`kite-dispatch`)
When `KITE_DISPATCH=1` or `KITE_THREAD_MODE=1` (even if `KITE_ADDRESS` is empty), use Kite; never `invoke_subagent`. Omit `provider`/`model` for defaults; use `override_stack: true` for explicit models.
- MCP (`mcp/kite-dispatch/`): `kite_subagent_run` (`task|tasks`, `n`, `title|titles`, `role`, `host`, `workspace`, `wait`, `effort`, `override_stack`), `kite_subagent_send`, `kite_subagent_wait`, `kite_subagent_read`, `kite_subagent_stop`, `kite_swarm` (`fork`, `wait_for`/`until`, `merge` [recycles clean slot by default], `radar`/`claim`/`inspect_peer`/`check_overlap`, `analytics`; Pack roles). Pass a concise mission `title` per worker. On `/swarm`, use `swarm`/`post_message`/`read_board`/`swarm_wait` instead of `kite_swarm`.
- Tools: `kite_ctx` (`share_put`/`share_get`, `<<ccr:HASH>>`), `kite_thread`, `kite_memory`, `kite_tasks`, `kite_diff`, `kite_bg_task`, `kite_browser`, `kite_android`, `kite_show`.
- CLI: `kite dispatch run --via thread` (`--title`/`--task`/`--count`) | `kite dispatch send thread:<id>` | `kite dispatch swarm`. UI QA: `kite-browser`/`kite-android`, cite `hostFacts`.
- Economy: keep 1-2 file edits inline on warm parent cache; reuse workers via `kite_subagent_send`; pass large context via `share_put`/`share_get`.{config_section}
<!-- kite-dispatch:end -->"
    )
}

pub fn compose_thread_rules_markdown() -> String {
    let active_ws = active_workspace_path();
    let settings = crate::subagent_settings::get_subagent_settings();
    let roles = crate::subagent_settings::list_roles(active_ws.as_deref());
    compose_thread_rules_markdown_with(&settings, &roles)
}

/// Strips a leading YAML frontmatter block (`---\n...\n---\n`) when present so
/// CLI flags like `--system-prompt-override` never receive a leading hyphen token.
pub fn strip_skill_frontmatter(text: &str) -> &str {
    let trimmed = text.trim_start();
    if let Some(after_open) = trimmed
        .strip_prefix("---\r\n")
        .or_else(|| trimmed.strip_prefix("---\n"))
    {
        if let Some(close_idx) = after_open.find("\n---") {
            let rest = &after_open[close_idx + "\n---".len()..];
            if let Some(body) = rest
                .strip_prefix("\r\n")
                .or_else(|| rest.strip_prefix('\n'))
            {
                return body.trim_start();
            }
        }
    }
    trimmed
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thread_rules_and_manual_include_native_swarm_precedence_and_keep_kite_swarm_docs() {
        let settings = crate::subagent_settings::SubagentSettings::default();
        let rules = compose_thread_rules_markdown_with(&settings, &[]);
        assert!(rules.contains("kite_swarm"));
        assert!(rules.contains("kite_subagent_run"));
        assert!(rules.contains("kite dispatch swarm"));
        assert!(rules.contains("wait_for"));
        assert!(rules.contains("until"));
        assert!(rules.contains("merge"));
        assert!(rules.contains("analytics"));
        assert!(rules.contains("fork"));
        assert!(rules.contains("Pack roles"));
        assert!(rules.contains("/swarm"));
        assert!(rules.contains("post_message"));
        assert!(rules.contains("read_board"));
        assert!(rules.contains("swarm_wait"));
        assert!(rules.contains("instead of `kite_swarm`"));
        assert!(
            rules.len() < 2048,
            "thread rules markdown must stay under 2 KB, got {} bytes",
            rules.len()
        );

        let manual = compose_manual_with(&settings, &[]);
        assert!(manual.contains("kite_swarm"));
        assert!(manual.contains("kite dispatch swarm"));
        assert!(manual.contains("wait_for"));
        assert!(manual.contains("merge"));
        assert!(manual.contains("analytics"));
        assert!(manual.contains("Pack roles"));
        assert!(manual.contains("instead of `kite_swarm`"));
    }

    #[test]
    fn thread_rules_and_manual_standardize_compact_ctx_handoffs_within_budget() {
        let settings = crate::subagent_settings::SubagentSettings::default();
        let rules = compose_thread_rules_markdown_with(&settings, &[]);
        assert!(rules.contains("share_put"));
        assert!(rules.contains("share_get"));
        assert!(rules.contains("<<ccr:HASH>>"));
        assert!(
            rules.len() < 2048,
            "thread rules markdown must stay under 2 KB, got {} bytes",
            rules.len()
        );

        let manual = compose_manual_with(&settings, &[]);
        assert!(manual.contains("share_put"));
        assert!(manual.contains("share_get"));
        assert!(manual.contains("<<ccr:HASH>>"));
        assert!(manual.contains("kite_batch_search"));
        assert!(manual.contains("kite_read_slices"));
    }

    #[test]
    fn browser_skill_documents_parallel_background_wake_and_tab_close_hygiene() {
        let skill = compose_browser_skill();
        assert!(skill.contains("background: true"));
        assert!(skill.contains("parallel multi-agent fan-outs"));
        assert!(skill.contains("on-demand wake"));
        assert!(skill.contains("automatically reuses your thread's existing browser tab"));
        assert!(skill.contains("new_tab: true"));
        assert!(skill.contains("10. `close`: close disposable tabs"));
    }

    #[test]
    fn thread_rules_and_manual_document_thread_mode_env_override_stack_and_budget() {
        let settings = crate::subagent_settings::SubagentSettings::default();
        let rules = compose_thread_rules_markdown_with(&settings, &[]);
        assert!(rules.contains("KITE_THREAD_MODE=1"));
        assert!(rules.contains("KITE_ADDRESS"));
        assert!(rules.contains("override_stack"));
        assert!(rules.contains("mcp/kite-dispatch/"));
        assert!(
            rules.len() < 2048,
            "thread rules markdown must stay under 2 KB, got {} bytes",
            rules.len()
        );

        let manual = compose_manual_with(&settings, &[]);
        assert!(manual.contains("KITE_THREAD_MODE=1"));
        assert!(manual.contains("KITE_ADDRESS"));
        assert!(manual.contains("override_stack"));
    }

    #[test]
    fn thread_rules_include_delegation_economy_and_stay_under_budget() {
        let settings = crate::subagent_settings::SubagentSettings::default();
        let rules = compose_thread_rules_markdown_with(&settings, &[]);
        assert!(rules.contains("Economy:"));
        assert!(rules.contains("warm parent cache"));
        assert!(rules.contains("kite_subagent_send"));
        assert!(rules.contains("share_put"));
        assert!(
            rules.len() < 2048,
            "thread rules markdown must stay under 2 KB, got {} bytes",
            rules.len()
        );
    }
}

