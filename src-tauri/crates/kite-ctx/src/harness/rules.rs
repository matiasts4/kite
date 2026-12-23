//! Budget-safe `always_on` rule modules, host wrappers, idempotent block merging,
//! and per-host Turn-0 rule token-budget telemetry.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use crate::harness::types::{HarnessHost, HostRuleBudget, RuleFileStat};
use crate::tokens::estimate_tokens;

/// Warning threshold (24 KiB) for a host's active `always_on` rule surface.
pub const HOST_RULE_WARNING_BYTES: usize = 24_576;

/// Over-budget threshold (40 KiB) where hosts begin truncating or dropping `always_on` rules.
pub const HOST_RULE_OVER_BUDGET_BYTES: usize = 40_960;

/// Compact (~3.3 KB) Kite Unified Memory protocol rule kept inline across hosts.
pub const KITE_MEMORY_PROTOCOL_RULE: &str = r#"## Kite Unified Memory — Session & Persistence Protocol

Use Kite Unified Memory (`kite-memory` MCP tools) as the single persistent memory store across sessions, hosts, and compactions.

### 1. Startup & Project Resolution (Mandatory)
- Before any initial `mem_context`, `mem_search`, or `mem_review`, call `mem_current_project(cwd)` with the active workspace directory and wait for its result.
- **Workspace check**: If `cwd` is missing, mismatches the workspace, or the tool fails, skip project-scoped reads and report the workspace mismatch.
- **Ambiguity guard**: If `project_source` is `"ambiguous"` or `available_projects` is non-empty, NEVER guess and do not read memory yet. Ask the user to select one repository root; on retry of write tools pass `project`, `project_choice_reason="user_selected_after_ambiguous_project"`, and `recovery_token`.
- **Canonical key & auto-creation**: Once uniquely resolved, pass that exact `project` key to all memory reads and writes. Opening a brand-new repository auto-creates its project key cleanly on the first verified `mem_save`. Never invent unbacked project names or fall back to unscoped `all_projects` unless the user explicitly asks to search across projects.

### 2. Proactive Save Triggers
Call `mem_save` without waiting to be asked after:
- Architectural or design decisions, established conventions, or workflow agreements.
- Completed bug fixes (always capture root cause), non-obvious discoveries, or edge-case gotchas.
- Tooling/config setup or durable user preferences (`scope: "personal"` for cross-project preferences; `"project"` default).
- Format: short searchable `title` (verb + what), `type` (`bugfix|decision|architecture|discovery|pattern|config|preference`), stable `topic_key` for evolving topics (call `mem_suggest_topic_key` when unsure; use `mem_update` to edit an exact ID), and concise `content`:
  `What: <one sentence> | Why: <motivation> | Where: <files/paths> | Learned: <gotchas>`

### 3. Conflict Judgment & Lifecycle Review
- When `mem_save` returns `judgment_required` with pending `candidates`, resolve them via parallel singular `mem_judge` calls (`supersedes | fixes | conflicts_with | compatible | related | not_conflict`), or compare proactively with `mem_compare`. Avoid `mem_judge_many` over tool-proxy bridges (known upstream HTTP 400 `INVALID_ARGUMENT` abort trigger).
- Before architecture-sensitive work, call `mem_review(action="list")`. Treat `needs_review` memories as stale context and verify them against current code before relying on them. NEVER call `mark_reviewed` automatically without explicit user confirmation.

### 4. Delivery Guarantee (Saving Is Not Replying)
- Saving to memory is internal bookkeeping; the user never sees memory writes as an answer.
- Run `mem_save` / `mem_judge` BEFORE composing your final reply, and always end with the complete user-facing response. A failed or slow memory call never blocks or truncates the reply.

### 5. Compaction Recovery & Session Close
- After compaction, immediately call `mem_session_summary` with the compacted summary, then call `mem_context` before resuming work.
- Before ending a session or declaring completion, persist a structured `mem_session_summary` covering: `Goal`, `Instructions`, `Discoveries`, `Accomplished`, `Next Steps`, and `Relevant Files`."#;

/// Compact (~3.3 KB) Organic Driven Development (ODD) default workflow rule.
pub const KITE_ODD_WORKFLOW_RULE: &str = r#"## Kite Organic Driven Development (ODD) — Default Execution Workflow

Follow Organic Driven Development as the default engineering loop so requirements, risk, and verification stay grounded in observed evidence.

### 1. Authorize & Explore Proportionately
- Do not write or mutate code until scope and intent are clear. Ask at most one focused question when a real ambiguity or architectural fork exists, then wait.
- Explore only in proportion to task size: inspect the owning modules, callers, and tests needed to define the change boundary, then move to tracking or implementation.

### 2. Classify Using the Resume Test
- **Small / Bounded**: Self-contained fix or micro-change (1–2 files, no cross-module risk, trivially resumable in one turn) -> implement directly with focused verification.
- **Large / Tracked**: Multi-file feature, schema/API/IPC change, external config mutation, or multi-step work that must survive compaction or handoff -> track in ODD before the first code edit.

### 3. Track Before First Write
- Author or update `odd/tasks/<slug>.md` AND mirror live task state in Kite Unified Memory (`topic_key: "odd/<slug>/tasks"`).
- Required document structure:
  `Header (Slug, Status, Module, Scope Tier, Risk, Test runner) -> ## Specs -> ## Tasks -> ## Log`
- Record user requirements verbatim (sanitized of external donor names) under `## Specs` and `## Log`. When a user corrects behavior or adds scope mid-flight, update `## Log`, rewrite affected `S#` specs, and add or reopen linked tasks in the same change.

### 4. Mandatory `Risk:` Line (6 High-Risk Items)
Every tracked spec and task MUST evaluate these 6 risk categories and state `Risk: none` or `Risk: item N (...)`:
1. **Data / Schema**: Storage migrations, destructive writes, or conflict/versioning integrity.
2. **Security / Safety**: Secret redaction, permissions, sandboxing, auth, or symlink/path traversal guards.
3. **Public Contracts**: Exported library APIs, MCP tool schemas, CLI flags, or desktop IPC contracts.
4. **Concurrency / Sync**: Multi-process SQLite WAL contention, locking, or bidirectional sync races.
5. **Host / Process Hygiene**: External host config backups/rollback and zero hidden-console regressions.
6. **Verification Gates**: Cross-view UI/E2E matrices, sabotage checks, or release-critical sign-off.

### 5. Task-by-Task RED / GREEN Execution
- Work one task slice at a time: write or run a failing test/reproduction first (RED), implement the minimal clean solution (GREEN), then simplify without behavior drift.
- Never silently swallow errors, invent fallbacks that hide broken contracts, or edit outside declared ownership.

### 6. Evidence-Based Closeout
- Mark a task `[x]` only after running its declared verification commands and directly observing passing output.
- Group changes into reviewable Conventional Commits with zero AI attribution trailers."#;

/// Compact (~1.5 KB) Kite Context Engine (`kite ctx`) hybrid routing and cache hygiene rule.
pub const KITE_CTX_ROUTING_RULE: &str = r#"## Kite Context Engine (`kite ctx`) — Hybrid Routing & Cache Hygiene

- **Tier-1 native reads first**: Keep 1–2 small files (`<= 800` lines) and known line ranges on built-in `read_file` for lowest latency. Do not shell out `kite ctx read` for single small files.
- **Semantic graph first**: Use native `kite_ctx(action="capsule"|"explore"|"impact"|"affected")` or `kite_batch_search(type="graph")` for symbol exploration, blast-radius analysis, and affected-test discovery before reading raw files.
- **Batch multi-op work (`1/N` turns)**:
  - `>= 2` text/regex/glob/fuzzy/git/graph queries -> `kite_batch_search` (or `kite ctx tool search`).
  - Unknown file `> 800` lines or `>= 3` unknown `> 300`-line files -> `kite_outline` / `kite_read_slices` (with session `read_cache` deduplication; or `kite ctx tool outline|slice`).
  - `>= 2` independent build/lint/test commands or noisy `> 10 KB` logs -> `kite_run_checks` (compact pass summaries + head-tail failure folding; or `kite ctx tool check`).
- **Multimodal & cache hygiene**: In `>= 150k`-token sessions or bulk UI QA, delegate screenshot inspection to a subagent returning text-only findings so prompt caches stay warm. Read the `SessionStart` workspace snapshot before running `ls` or `git status`.
- **Noisy shell & CCR**: Wrap noisy commands with `kite ctx exec -- <cmd>` and retrieve `<<ccr:HASH>>` blocks with `kite ctx retrieve <hash> [--search <term>] [--lines N-M]`.
- **Local overrides preserved**: User-authored `AGENTS.local.md` files and custom prose outside `<!-- kite-harness:* -->` blocks are always preserved across `kite harness sync`."#;

/// Descriptor for one managed Kite Harness `always_on` rule module.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuleModuleSpec {
    pub id: &'static str,
    pub antigravity_file: &'static str,
    pub cursor_file: &'static str,
    pub description: &'static str,
    pub body: &'static str,
}

const RULE_MODULES: &[RuleModuleSpec] = &[
    RuleModuleSpec {
        id: "memory",
        antigravity_file: "kite-01-memory.md",
        cursor_file: "kite-memory.mdc",
        description: "Kite Unified Memory session, persistence, conflict judgment, and compaction protocol.",
        body: KITE_MEMORY_PROTOCOL_RULE,
    },
    RuleModuleSpec {
        id: "odd",
        antigravity_file: "kite-02-odd.md",
        cursor_file: "kite-odd.mdc",
        description: "Kite Organic Driven Development (ODD) default engineering workflow and risk discipline.",
        body: KITE_ODD_WORKFLOW_RULE,
    },
    RuleModuleSpec {
        id: "ctx",
        antigravity_file: "kite-03-ctx.md",
        cursor_file: "kite-ctx.mdc",
        description: "Kite Context Engine hybrid tool routing, CCR retrieval, and prompt cache hygiene.",
        body: KITE_CTX_ROUTING_RULE,
    },
];

/// Return all 3 managed `always_on` rule modules in canonical order.
pub fn managed_rule_modules() -> &'static [RuleModuleSpec] {
    RULE_MODULES
}

/// Total raw byte length across the 3 managed rule bodies.
pub fn total_managed_rule_bytes() -> usize {
    RULE_MODULES.iter().map(|m| m.body.len()).sum()
}

/// Render an Antigravity `always_on` rule file with YAML frontmatter.
pub fn render_antigravity_rule(module: &RuleModuleSpec) -> String {
    format!(
        "---\ntrigger: always_on\n---\n\n{}\n",
        module.body.trim()
    )
}

/// Render a Cursor `.mdc` rule file with `alwaysApply: true` YAML frontmatter.
pub fn render_cursor_rule(module: &RuleModuleSpec) -> String {
    format!(
        "---\ndescription: {}\nalwaysApply: true\n---\n\n{}\n",
        module.description,
        module.body.trim()
    )
}

/// Render a single idempotent delimited block for single-file hosts (`CLAUDE.md`, `AGENTS.md`, etc.).
pub fn render_delimited_block(id: &str, body: &str) -> String {
    format!(
        "<!-- kite-harness:{id}:start -->\n{}\n<!-- kite-harness:{id}:end -->",
        body.trim()
    )
}

/// Insert or replace a single `<!-- kite-harness:<id>:start -->` .. `<!-- kite-harness:<id>:end -->`
/// block inside `existing`, preserving all user-authored content outside the markers.
pub fn upsert_delimited_block(existing: &str, id: &str, body: &str) -> String {
    let start_marker = format!("<!-- kite-harness:{id}:start -->");
    let end_marker = format!("<!-- kite-harness:{id}:end -->");
    let block = render_delimited_block(id, body);

    if let (Some(start_idx), Some(end_rel)) =
        (existing.find(&start_marker), existing.find(&end_marker))
    {
        if start_idx <= end_rel {
            let end_idx = end_rel + end_marker.len();
            let mut out = String::with_capacity(existing.len() + block.len());
            out.push_str(&existing[..start_idx]);
            out.push_str(&block);
            out.push_str(&existing[end_idx..]);
            if !out.ends_with('\n') {
                out.push('\n');
            }
            return out;
        }
    }

    let trimmed = existing.trim_end();
    if trimmed.is_empty() {
        format!("{block}\n")
    } else {
        format!("{trimmed}\n\n{block}\n")
    }
}

/// Upsert all 3 managed Kite Harness rule blocks (`memory`, `odd`, `ctx`) into a single-file
/// host instruction document while preserving all user-authored text.
pub fn upsert_all_managed_blocks(existing: &str) -> String {
    let mut current = existing.to_string();
    for module in managed_rule_modules() {
        current = upsert_delimited_block(&current, module.id, module.body);
    }
    current
}

/// Return true if a filename represents a Kite Harness managed rule file.
pub fn is_kite_managed_rule_path(path: &Path) -> bool {
    let name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    name.starts_with("kite-")
        || name == "kite-harness.md"
        || path
            .to_string_lossy()
            .replace('\\', "/")
            .to_ascii_lowercase()
            .contains("/kite-harness/")
}

/// Return the canonical active rule directory or single rule file root for a host.
pub fn host_rule_root(host: HarnessHost, home: &Path) -> PathBuf {
    match host {
        HarnessHost::Antigravity => home.join(".gemini").join("config").join("rules"),
        HarnessHost::Claude => home.join(".claude").join("CLAUDE.md"),
        HarnessHost::OpenCode => home.join(".config").join("opencode").join("AGENTS.md"),
        HarnessHost::Cursor => home.join(".cursor").join("rules"),
        HarnessHost::Codex => home.join(".codex").join("AGENTS.md"),
        HarnessHost::Gemini => home.join(".gemini").join("GEMINI.md"),
        HarnessHost::Copilot => home.join(".copilot").join("instructions"),
        HarnessHost::Grok => home.join(".grok").join("GROK.md"),
    }
}

/// Compute `always_on` rule budget telemetry for a host, incorporating optional planned
/// content overrides (`Some(content)` for Create/Update, `None` for Disable/removal).
pub fn compute_host_rule_budget(
    host: HarnessHost,
    home: &Path,
    planned_overrides: &BTreeMap<PathBuf, Option<String>>,
) -> HostRuleBudget {
    let root = host_rule_root(host, home);
    let mut candidate_paths: BTreeSet<PathBuf> = BTreeSet::new();

    match host {
        HarnessHost::Antigravity | HarnessHost::Cursor | HarnessHost::Copilot => {
            if root.is_dir() {
                if let Ok(entries) = std::fs::read_dir(&root) {
                    for entry in entries.flatten() {
                        let p = entry.path();
                        let ext_ok = p
                            .extension()
                            .and_then(|e| e.to_str())
                            .is_some_and(|e| {
                                e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("mdc")
                            });
                        if p.is_file() && ext_ok {
                            candidate_paths.insert(p);
                        }
                    }
                }
            }
            for (path, desired) in planned_overrides {
                if path.starts_with(&root) && desired.is_some() {
                    candidate_paths.insert(path.clone());
                }
            }
        }
        HarnessHost::Claude
        | HarnessHost::OpenCode
        | HarnessHost::Codex
        | HarnessHost::Gemini
        | HarnessHost::Grok => {
            if root.is_file() || planned_overrides.contains_key(&root) {
                candidate_paths.insert(root.clone());
            }
        }
    }

    let mut files = Vec::new();
    let mut total_bytes = 0usize;
    let mut total_tokens = 0usize;

    for path in candidate_paths {
        let content = if let Some(override_opt) = planned_overrides.get(&path) {
            match override_opt {
                Some(text) => text.clone(),
                None => continue, // File scheduled for removal/disable.
            }
        } else {
            match std::fs::read_to_string(&path) {
                Ok(text) => text,
                Err(_) => continue,
            }
        };

        let bytes = content.len();
        let tokens = estimate_tokens(&content);
        total_bytes += bytes;
        total_tokens += tokens;

        let managed_by_kite = is_kite_managed_rule_path(&path)
            || content.contains("<!-- kite-harness:memory:start -->");
        files.push(RuleFileStat {
            path: path.to_string_lossy().into_owned(),
            bytes,
            estimated_tokens: tokens,
            managed_by_kite,
        });
    }

    HostRuleBudget {
        host,
        rule_dir: root.to_string_lossy().into_owned(),
        total_bytes,
        estimated_tokens: total_tokens,
        warning_threshold_bytes: HOST_RULE_WARNING_BYTES,
        over_budget_threshold_bytes: HOST_RULE_OVER_BUDGET_BYTES,
        warning: total_bytes > HOST_RULE_WARNING_BYTES,
        over_budget: total_bytes > HOST_RULE_OVER_BUDGET_BYTES,
        files,
    }
}
