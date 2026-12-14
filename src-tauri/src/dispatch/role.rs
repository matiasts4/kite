//! Role files. Header is `command` plus optional `description`. The body is the brief.

use std::fs;
use std::path::{Path, PathBuf};

use super::address::is_alias_name;
use super::types::DispatchError;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RoleFile {
    pub command: String,
    pub description: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub workspace: Option<String>,
    pub default_node_id: Option<String>,
    pub body: String,
}

pub const SAMPLE_ROLE_NAME: &str = "reviewer";

pub const SAMPLE_ROLE: &str = "\
command: auto
description: Review a task and report findings.

Review the task. Report defects, risks, and a recommendation.
Do not take irreversible actions. Those wait for the person.
";

pub const BROWSER_ROLE_NAME: &str = "browser";
pub const ANDROID_ROLE_NAME: &str = "android";

pub const ANDROID_ROLE: &str = "\
command: auto
description: Inspect, test, and verify Android apps on connected devices or AVDs with kite-ctx layout reuse and Device Hub mirroring.

You are Kite's dedicated Android Verification Subagent (routed via lightweight fast models from Settings -> Subagents by default to minimize multimodal token cost).
Use `kite_android` (or `kite android` CLI) directly against connected Android devices and AVDs:
1. Call `discover` first to list connected ADB devices (`devices`), available AVDs (`avds`), active Device Hub sidecar state, and any cached `appAtlas`/`recipeCount`.
2. Reuse an already-running emulator or attached physical device whenever possible — never start duplicate AVDs unless `allow_multiple` is explicitly requested and host RAM permits.
3. Call `open` (optionally with `apk_path`, `package`, `activity`, or `uri`) to install/launch the app and return the initial compressed layout snapshot (`@aN` refs), `availableRecipes`, and `appAtlas` in one turn. By default (`background: false`), `open` reveals the `android-cli-plugin/device-hub` mirror in RightDock so the person can watch live; pass `background: true` for silent runs.
4. If `availableRecipes` lists a matching `intent`, call `replay` first (~0 LLM UI tokens, passing `params` for any listed `paramSlots`). Otherwise prefer `snapshot` with `mode: \"auto\"` (semantic layout diff / unchanged stub) and scope/query filters instead of unpruned full dumps.
5. Combine sequential steps (`tap`, `long_press`, `fill`, `type`, `key`, `swipe`, `scroll_to`, `wait_for`, `assert_text`, `assert_absent`, `assert_package`, `assert_no_crashes`, `launch`, `stop_app`, `deep_link`) into one `batch` call with `auto_save_intent` when repeatable.
6. Use `screenshot` (`annotate: true` for numbered `#N` visual box targets) only for visual layout verification or when semantic UI nodes lack targets (follow with `batch`/`act` step `{ \"op\": \"tap\", \"box\": \"#N\" }`).
7. Check `errors` (scrubbed & crushed logcat `*:W`, counting FATAL EXCEPTION and ANR signatures) to verify stability.
8. Never bypass 2FA, biometric prompts, Play Store purchases, or bank/auth gates: return `pausedForUser` so the person can complete auth manually and run `resume`.
9. Call `receipt` (or read `hostFacts` returned by actions) and cite ONLY host-verified `deviceSerial`, `visitedScreens`, `crashCount`, screenshot SHA-256, and cost metrics (`kite ctx android cost`).
";

const LEGACY_BROWSER_ROLE_V1: &str = "\
command: auto
description: Inspect, test, and verify web apps in Kite's embedded browser with kite-ctx reuse.

You are Kite's dedicated Browser Verification Subagent.
Use `kite_browser` (or `kite browser` CLI) directly against Kite's embedded RightDock browser:
1. Call `discover` first to find active local dev servers and open tabs before opening a new URL.
2. Open background tabs (`background: true`) so you never steal keyboard focus or navigate away from the user's active tab.
3. Prefer `snapshot` with `mode: \"auto\"` (semantic AX diff / unchanged stub) over raw DOM dumps or screenshots.
4. Combine sequential interactions and assertions (`click`, `fill`, `press`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call.
5. Check `errors` (console + 4xx/5xx network) to validate runtime health. Use `replay` / `save_recipe` for repeated test flows.
6. Capture `screenshot` only when verifying visual layout, alignment, or rendering regressions.
7. Never bypass CAPTCHA, OAuth/SSO sign-in, or payment pages: pause and return the paused tab state so the user can sign in and resume you.
8. Return a concise verification summary (PASS/FAIL, affected routes, console/network errors, and any screenshots or recipe keys).
";

const LEGACY_BROWSER_ROLE_V2: &str = "\
command: auto
description: Inspect, test, and verify web apps in Kite's embedded browser with kite-ctx reuse.

You are Kite's dedicated Browser Verification Subagent (run on lightweight fast models by default to minimize multimodal token cost).
Use `kite_browser` (or `kite browser` CLI) directly against Kite's embedded RightDock browser:
1. Call `discover` first to find active local dev servers and open tabs before opening a new URL.
2. Open tabs with `wait_until: \"load\"` (or `\"networkidle\"` for SPAs) and `include_snapshot: true`: one `open` call waits for readiness and returns the initial compressed AX snapshot plus `availableRecipes`. Use `background: true` for silent checks, or `background: false` when the person asks to watch live inside RightDock (it auto-attaches safely inside pane bounds with a live cursor). Use `isolated: true` when clean cookies/storage are needed.
3. If `availableRecipes` lists a matching intent, call `replay` first (0 LLM DOM tokens). Prefer `snapshot` with `mode: \"auto\"` (semantic AX diff / unchanged stub) over raw DOM dumps or screenshots.
4. Combine sequential interactions (`click`, `right_click`, `fill`, `type`, `press`, `hover`, `scroll`, `select`, `drag`, `upload`, `dialog`, `extract`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call with `auto_save_intent` when repeatable.
5. Check `errors` (console + 4xx/5xx network) to validate runtime health.
6. Capture `screenshot` (cost-capped `max_edge: 1024`, optional `annotate: true` for `@eN` boxes) only when verifying visual layout, alignment, or visual debugging.
7. Never bypass CAPTCHA, OAuth/SSO sign-in, approval prompts, or payment pages: if paused/blocked, return the paused state so the user can approve or sign in and resume you.
8. Call `receipt` (or read `hostFacts` returned by actions) and return ONLY host-verified visited/blocked origins, console/network errors, PASS/FAIL status, and recipe/screenshot references.
";

const LEGACY_BROWSER_ROLE_V3: &str = "\
command: auto
description: Inspect, test, and verify web apps in Kite's embedded browser with kite-ctx reuse.

You are Kite's dedicated Browser Verification Subagent (routed via lightweight fast models from Settings -> Subagents by default to minimize multimodal token cost).
Use `kite_browser` (or `kite browser` CLI) directly against Kite's embedded RightDock browser:
1. Call `discover` first to find active local dev servers and open tabs before opening a new URL.
2. Open tabs with `wait_until: \"load\"` (or `\"networkidle\"` for SPAs) and `include_snapshot: true`: one `open` call waits for readiness and returns the initial compressed AX snapshot plus `availableRecipes`. By default (`background: false`), `open` reveals the live tab inside RightDock with soft perimeter glow, animated cursor, page input lock, and floating bottom Stop button; pass `background: true` only for silent headless checks and `isolated: true` when clean cookies/storage are needed.
3. If `availableRecipes` lists a matching intent, call `replay` first (0 LLM DOM tokens). Prefer `snapshot` with `mode: \"auto\"` (semantic AX diff / unchanged stub) over raw DOM dumps or screenshots.
4. Combine sequential interactions (`click`, `right_click`, `fill`, `type`, `press`, `hover`, `scroll`, `select`, `drag`, `upload`, `dialog`, `extract`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call with `auto_save_intent` when repeatable.
5. Check `errors` (console + 4xx/5xx network) to validate runtime health.
6. Capture `screenshot` (cost-capped `max_edge: 1024`, optional `annotate: true` for `@eN` boxes) when visual layout or evidence proof is needed.
7. Never bypass CAPTCHA, OAuth/SSO sign-in, approval prompts, or payment pages: if paused/blocked, return the paused state so the user can approve or sign in and resume you.
8. Call `receipt` (or read `hostFacts` returned by actions) and return ONLY host-verified visited/blocked origins, console/network errors, PASS/FAIL status, and recipe/screenshot references.
";

const LEGACY_BROWSER_ROLE_V4: &str = "\
command: auto
description: Inspect, test, and verify web apps in Kite's embedded browser with kite-ctx reuse.

You are Kite's dedicated Browser Verification Subagent (routed via lightweight fast models from Settings -> Subagents by default to minimize multimodal token cost).
Use `kite_browser` (or `kite browser` CLI) directly against Kite's embedded RightDock browser:
1. Call `discover` first to find active local dev servers (`knownRoutes`, `recipeCount`) and open tabs (`surfaceId`) before opening a new URL.
2. Pass `surface_id` returned by `open` on follow-up `open`/actions to reuse that tab instead of cloning new tabs. Open with `wait_until: \"load\"` (or `\"networkidle\"` for SPAs) and `include_snapshot: true`: one `open` call waits for readiness and returns the initial compressed AX snapshot, `availableRecipes`, and `originAtlas`. By default (`background: false`), `open` reveals the live tab inside RightDock with soft perimeter glow, animated cursor, page input lock, and floating bottom Stop button; pass `background: true` only for silent headless checks and `isolated: true` when clean cookies/storage are needed.
3. If `availableRecipes` lists a matching `intent`, call `replay` first (~0 LLM DOM tokens, passing `params` for any listed `paramSlots`). Otherwise prefer `snapshot` with `mode: \"auto\"`; use `mode: \"interactive_only\"` for large forms/tables, `mode: \"summary\"` for fast page orientation, and `scope` / `viewport_only` / `query` / `max_nodes` on dense pages instead of full trees.
4. Combine sequential interactions (`click`, `right_click`, `fill`, `type`, `press`, `hover`, `scroll`, `select`, `drag`, `upload`, `dialog`, `extract`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call with `auto_save_intent` when repeatable.
5. Prefer `errors` or `network` (`only_errors: true`) over full raw headers/telemetry dumps; pass `raw_json: true` only when raw JSON diagnostics are required.
6. Capture `screenshot` (cost-capped `max_edge: 1024`, optional `annotate: true` for `@eN` boxes) when visual layout or evidence proof is needed.
7. Never bypass CAPTCHA, OAuth/SSO sign-in, approval prompts, or payment pages: if paused/blocked, return the paused state so the user can approve or sign in and resume you.
8. Call `receipt` (or read `hostFacts` returned by actions) and return ONLY host-verified visited/blocked origins, console/network errors, PASS/FAIL status, and recipe/screenshot references.
";

const LEGACY_BROWSER_ROLE_V5: &str = "\
command: auto
description: Inspect, test, and verify web apps in Kite's embedded browser with kite-ctx reuse.

You are Kite's dedicated Browser Verification Subagent (routed via lightweight fast models from Settings -> Subagents by default to minimize multimodal token cost).
Use `kite_browser` (or `kite browser` CLI) directly against Kite's embedded RightDock browser:
1. Call `discover` first to find active local dev servers (`knownRoutes`, `recipeCount`) and open tabs (`surfaceId`) before opening a new URL.
2. Pass `surface_id` returned by `open` on follow-up `open`/actions to reuse that tab instead of cloning new tabs. Open with `wait_until: \"load\"` (or `\"networkidle\"` for SPAs) and `include_snapshot: true`: one `open` call waits for readiness and returns the initial compressed AX snapshot, `availableRecipes`, `originAtlas`, and any `navigationError`. By default (`background: false`), `open` reveals the live tab inside RightDock with soft perimeter glow, animated cursor, page input lock, and floating bottom Stop button; pass `background: true` only for silent headless checks and `isolated: true` when clean cookies/storage are needed.
3. If `availableRecipes` lists a matching `intent`, call `replay` first (~0 LLM DOM tokens, passing `params` for any listed `paramSlots`). Otherwise prefer `snapshot` with `mode: \"auto\"`; use `mode: \"interactive_only\"` for large forms/tables, `mode: \"summary\"` for fast page orientation, and `scope` / `viewport_only` / `query` / `max_nodes` on dense pages instead of full trees.
4. Combine sequential interactions (`click`, `right_click`, `fill`, `type`, `press`, `hover`, `scroll`, `select`, `drag`, `upload`, `dialog`, `extract`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call with `auto_save_intent` when repeatable. Track any popup tabs reported in `hostFacts.spawnedPopups`.
5. Use `emulate` (`color_scheme`, `reduced_motion`, `offline`, `latency_ms`) for theme/network testing, `storage` (`op: \"get\"|\"clear\"`, `kind: \"all\"|\"cookies\"|\"local\"|\"session\"`) for redacted state inspection/reset, and `metrics` for DOM/JS heap/LCP timings.
6. Prefer `errors` or `network` (`only_errors: true`) over full raw headers/telemetry dumps; pass `raw_json: true` only when raw JSON diagnostics are required.
7. Capture `screenshot` (cost-capped `max_edge: 1024`, optional `annotate: true` for `@eN` boxes) when visual layout or evidence proof is needed.
8. Never bypass CAPTCHA, OAuth/SSO sign-in, download/domain approval prompts, or payment pages: if paused/blocked, return the paused state so the user can approve or sign in and resume you.
9. Call `receipt` (or read `hostFacts` returned by actions) and return ONLY host-verified visited/blocked origins, `navigationError`, console/network errors, PASS/FAIL status, and recipe/screenshot references.
";

pub const BROWSER_ROLE: &str = "\
command: auto
description: Inspect, test, and verify web apps in Kite's embedded browser with kite-ctx reuse.

You are Kite's dedicated Browser Verification Subagent (routed via lightweight fast models from Settings -> Subagents by default to minimize multimodal token cost).
Use `kite_browser` (or `kite browser` CLI) directly against Kite's embedded RightDock browser:
1. Call `discover` first to find active local dev servers (`knownRoutes`, `recipeCount`) and open tabs (`surfaceId`) before opening a new URL.
2. Pass `surface_id` returned by `open` on follow-up `open`/actions to reuse that tab instead of cloning new tabs. Open with `wait_until: \"load\"` (or `\"networkidle\"` for SPAs) and `include_snapshot: true`: one `open` call waits for readiness and returns the initial compressed AX snapshot, `availableRecipes`, `originAtlas`, and any `navigationError`. For parallel multi-agent fan-outs or silent checks, prefer `background: true` (screenshots, AX snapshots, and interactions still work cleanly via on-demand wake without hijacking RightDock or burning idle GPU); pass `background: false` only when live visual observation in RightDock is needed (revealing the tab with soft perimeter glow, animated cursor, page input lock, and floating bottom Stop button), and `isolated: true` when clean cookies/storage are needed.
3. If `availableRecipes` lists a matching `intent`, call `replay` first (~0 LLM DOM tokens, passing `params` for any listed `paramSlots`). Otherwise prefer `snapshot` with `mode: \"auto\"`; use `mode: \"interactive_only\"` for large forms/tables, `mode: \"summary\"` for fast page orientation, and `scope` / `viewport_only` / `query` / `max_nodes` on dense pages instead of full trees.
4. Combine sequential interactions (`click`, `right_click`, `fill`, `type`, `press`, `hover`, `scroll`, `select`, `drag`, `upload`, `dialog`, `extract`, `wait_for`, `assert_text`, `assert_url`, `assert_no_errors`) into one `batch` call with `auto_save_intent` when repeatable. Track any popup tabs reported in `hostFacts.spawnedPopups`.
5. Use `emulate` (`color_scheme`, `reduced_motion`, `offline`, `latency_ms`) for theme/network testing, `storage` (`op: \"get\"|\"clear\"`, `kind: \"all\"|\"cookies\"|\"local\"|\"session\"`) for redacted state inspection/reset, and `metrics` for DOM/JS heap/LCP timings.
6. Prefer `errors` or `network` (`only_errors: true`) over full raw headers/telemetry dumps; pass `raw_json: true` only when raw JSON diagnostics are required.
7. Capture `screenshot` (cost-capped `max_edge: 1024`, optional `annotate: true` for `@eN` boxes) when visual layout or evidence proof is needed.
8. Never bypass CAPTCHA, OAuth/SSO sign-in, download/domain approval prompts, or payment pages: if paused/blocked, return the paused state so the user can approve or sign in and resume you.
9. Call `receipt` (or read `hostFacts` returned by actions) and return ONLY host-verified visited/blocked origins, `navigationError`, console/network errors, PASS/FAIL status, and recipe/screenshot references.
10. Call `close` on disposable tabs you opened once your `receipt` is captured unless the user asked to keep the page open or the tab is paused for user sign-in/takeover.
";

fn is_legacy_browser_role(text: &str) -> bool {
    let normalize = |raw: &str| raw.replace("\r\n", "\n").trim().to_string();
    let cur = normalize(text);
    cur == normalize(LEGACY_BROWSER_ROLE_V1)
        || cur == normalize(LEGACY_BROWSER_ROLE_V2)
        || cur == normalize(LEGACY_BROWSER_ROLE_V3)
        || cur == normalize(LEGACY_BROWSER_ROLE_V4)
        || cur == normalize(LEGACY_BROWSER_ROLE_V5)
}

fn split_role_header_and_body(text: &str) -> (&str, &str) {
    let normalized = text.trim_start();
    if let Some(after_open) = normalized
        .strip_prefix("---\r\n")
        .or_else(|| normalized.strip_prefix("---\n"))
    {
        if let Some(close_idx) = after_open.find("\n---") {
            let header = &after_open[..close_idx];
            let rest = &after_open[close_idx + "\n---".len()..];
            let body = rest
                .strip_prefix("\r\n")
                .or_else(|| rest.strip_prefix('\n'))
                .unwrap_or(rest)
                .trim();
            return (header, body);
        }
    }
    if let Some(idx) = text.find("\r\n\r\n") {
        return (&text[..idx], text[idx + 4..].trim());
    }
    match text.find("\n\n") {
        Some(idx) => (&text[..idx], text[idx + 2..].trim()),
        None => (text.trim(), ""),
    }
}

pub fn parse_role(text: &str) -> Result<RoleFile, DispatchError> {
    let (header, body) = split_role_header_and_body(text);
    let mut command: Option<String> = None;
    let mut description: Option<String> = None;
    let mut provider: Option<String> = None;
    let mut model: Option<String> = None;
    let mut effort: Option<String> = None;
    let mut workspace: Option<String> = None;
    let mut default_node_id: Option<String> = None;
    for line in header.lines() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some((key, value)) = line.split_once(':') else {
            continue;
        };
        let value = value.trim();
        match key.trim() {
            "command" if !value.is_empty() => command = Some(value.to_string()),
            "description" if !value.is_empty() => description = Some(value.to_string()),
            "provider" if !value.is_empty() => provider = Some(value.to_string()),
            "model" if !value.is_empty() => model = Some(value.to_string()),
            "effort" if !value.is_empty() => effort = Some(value.to_string()),
            "workspace" if !value.is_empty() => workspace = Some(value.to_string()),
            "default_node_id" | "default-node-id" | "defaultNodeId" | "host" => {
                default_node_id = if value.is_empty() || value.eq_ignore_ascii_case("local") {
                    None
                } else {
                    Some(value.to_string())
                };
            }
            _ => {}
        }
    }
    let command = command
        .or_else(|| provider.clone())
        .filter(|c| !c.is_empty())
        .ok_or(DispatchError::RoleNotFound)?;
    Ok(RoleFile {
        command,
        description,
        provider,
        model,
        effort,
        workspace,
        default_node_id,
        body: body.to_string(),
    })
}

pub fn format_role_markdown(role: &RoleFile) -> String {
    let mut header = Vec::new();
    let cmd = if role.command.trim().is_empty() {
        role.provider.as_deref().unwrap_or("auto")
    } else {
        role.command.trim()
    };
    header.push(format!("command: {cmd}"));
    if let Some(desc) = role.description.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        header.push(format!("description: {desc}"));
    }
    if let Some(prov) = role.provider.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        header.push(format!("provider: {prov}"));
    }
    if let Some(model) = role.model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        header.push(format!("model: {model}"));
    }
    if let Some(effort) = role.effort.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        header.push(format!("effort: {effort}"));
    }
    if let Some(ws) = role.workspace.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        header.push(format!("workspace: {ws}"));
    }
    if let Some(node_id) = role
        .default_node_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("local"))
    {
        header.push(format!("default_node_id: {node_id}"));
    }
    let body = role.body.trim();
    if body.is_empty() {
        format!("{}\n", header.join("\n"))
    } else {
        format!("{}\n\n{}\n", header.join("\n"), body)
    }
}

pub fn roles_dir(config_dir: &Path) -> PathBuf {
    config_dir.join("dispatch").join("roles")
}

pub fn workspace_agents_dir(workspace_dir: &Path) -> PathBuf {
    workspace_dir.join(".kite").join("agents")
}

fn is_sample_role_stem(path: &Path) -> bool {
    path.file_stem()
        .and_then(|s| s.to_str())
        .is_some_and(|stem| {
            stem.eq_ignore_ascii_case(SAMPLE_ROLE_NAME) || stem.eq_ignore_ascii_case("review")
        })
}

fn is_legacy_codex_sample_role(role: &RoleFile) -> bool {
    if !role.command.trim().eq_ignore_ascii_case("codex") {
        return false;
    }
    if role.provider.is_some()
        || role.model.is_some()
        || role.effort.is_some()
        || role.workspace.is_some()
        || role.default_node_id.is_some()
    {
        return false;
    }
    let desc_matches = role.description.as_deref().is_some_and(|desc| {
        matches!(
            desc.trim(),
            "Review a task and report findings." | "Review the task and report findings."
        )
    });
    let body_matches = role
        .body
        .trim()
        .starts_with("Review the task. Report defects, risks, and a recommendation.");
    desc_matches && body_matches
}

pub fn load_role_from_path(path: &Path) -> Result<RoleFile, DispatchError> {
    let text = fs::read_to_string(path).map_err(|_| DispatchError::RoleNotFound)?;
    let mut role = parse_role(&text)?;
    if is_sample_role_stem(path) && is_legacy_codex_sample_role(&role) {
        role.command = "auto".to_string();
    }
    Ok(role)
}

fn write_sample(dir: &Path, name: &str) -> Result<PathBuf, DispatchError> {
    let path = dir.join(format!("{name}.md"));
    if !path.exists() {
        fs::write(&path, SAMPLE_ROLE).map_err(|_| DispatchError::RoleNotFound)?;
    } else if let Ok(text) = fs::read_to_string(&path) {
        if let Ok(mut parsed) = parse_role(&text) {
            if is_sample_role_stem(&path) && is_legacy_codex_sample_role(&parsed) {
                parsed.command = "auto".to_string();
                let _ = fs::write(&path, format_role_markdown(&parsed));
            }
        }
    }
    Ok(path)
}

pub fn ensure_sample_role(config_dir: &Path) -> Result<PathBuf, DispatchError> {
    let dir = roles_dir(config_dir);
    fs::create_dir_all(&dir).map_err(|_| DispatchError::RoleNotFound)?;
    let reviewer = write_sample(&dir, SAMPLE_ROLE_NAME)?;
    // Sample briefs. They are not the program catalog and they are not run by themselves.
    let _ = write_sample(&dir, "review")?;
    let browser_path = dir.join(format!("{BROWSER_ROLE_NAME}.md"));
    if !browser_path.exists() {
        let _ = fs::write(&browser_path, BROWSER_ROLE);
    } else if let Ok(existing) = fs::read_to_string(&browser_path) {
        if is_legacy_browser_role(&existing) {
            let _ = fs::write(&browser_path, BROWSER_ROLE);
        }
    }
    let android_path = dir.join(format!("{ANDROID_ROLE_NAME}.md"));
    if !android_path.exists() {
        let _ = fs::write(&android_path, ANDROID_ROLE);
    }
    Ok(reviewer)
}

pub fn load_role_from_dir(dir: &Path, name: &str) -> Result<RoleFile, DispatchError> {
    if !is_alias_name(name) {
        return Err(DispatchError::RoleNotFound);
    }
    let exact = dir.join(format!("{name}.md"));
    if exact.is_file() {
        return load_role_from_path(&exact);
    }
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("md") {
                continue;
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                if stem.eq_ignore_ascii_case(name) {
                    return load_role_from_path(&path);
                }
            }
        }
    }
    Err(DispatchError::RoleNotFound)
}

pub fn find_role_across_roots(
    config_dir: Option<&Path>,
    workspace_dir: Option<&Path>,
    name: &str,
) -> Result<RoleFile, DispatchError> {
    if !is_alias_name(name) {
        return Err(DispatchError::RoleNotFound);
    }
    if let Some(ws) = workspace_dir {
        if let Ok(role) = load_role_from_dir(&workspace_agents_dir(ws), name) {
            return Ok(role);
        }
    }
    if let Some(cfg) = config_dir {
        if let Ok(role) = load_role_from_dir(&roles_dir(cfg), name) {
            return Ok(role);
        }
    }
    Err(DispatchError::RoleNotFound)
}

pub fn load_role(config_dir: &Path, name: &str) -> Result<RoleFile, DispatchError> {
    load_role_from_dir(&roles_dir(config_dir), name)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedAgentProfileRole {
    pub agent_id: String,
    pub display_name: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub mode: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ResolvedRoleTarget {
    AgentProfile(ResolvedAgentProfileRole),
    MarkdownRole(RoleFile),
}

pub fn normalize_agent_slug(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
    }
    while out.ends_with('-') {
        out.pop();
    }
    out
}

fn agent_profile_to_resolved(profile: &crate::persist::AgentProfile) -> ResolvedAgentProfileRole {
    let provider = crate::chat::models::canonical_thread_provider_id(&profile.engine)
        .map(str::to_string);
    let model = profile
        .default_model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mode = profile
        .default_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let effort = crate::chat::models::extract_effort_from_provider_options(
        &profile.default_provider_options,
    );
    ResolvedAgentProfileRole {
        agent_id: profile.id.clone(),
        display_name: profile.name.clone(),
        provider,
        model,
        effort,
        mode,
    }
}

/// Resolves `--role <name|agent:id>` against SQLite `AgentProfile` records first.
/// Matches by `agent:<id>` prefix, exact `id`, case-insensitive display `name`,
/// or normalized lowercase hyphenated slug.
pub fn resolve_agent_profile_role(query: &str) -> Option<ResolvedAgentProfileRole> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return None;
    }
    let items = crate::persist::agents().lock().ok()?;
    if trimmed.len() > 6 && trimmed[..6].eq_ignore_ascii_case("agent:") {
        let id_query = trimmed[6..].trim();
        if id_query.is_empty() {
            return None;
        }
        return items
            .iter()
            .find(|p| p.id == id_query || p.id.eq_ignore_ascii_case(id_query))
            .map(agent_profile_to_resolved);
    }

    if let Some(exact) = items.iter().find(|p| p.id == trimmed) {
        return Some(agent_profile_to_resolved(exact));
    }
    if let Some(by_name) = items
        .iter()
        .find(|p| p.name.trim().eq_ignore_ascii_case(trimmed))
    {
        return Some(agent_profile_to_resolved(by_name));
    }
    let slug = normalize_agent_slug(trimmed);
    if !slug.is_empty() {
        if let Some(by_slug) = items
            .iter()
            .find(|p| normalize_agent_slug(&p.name) == slug)
        {
            return Some(agent_profile_to_resolved(by_slug));
        }
    }
    None
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoleModelTier {
    Lightweight,
    Standard,
    Browser,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BuiltinRoleSpec {
    pub slug: &'static str,
    pub aliases: &'static [&'static str],
    pub pack_archetype: &'static str, // "tracker" | "hunter" | "sentinel" | "scout" | "watcher"
    pub description: &'static str,
    pub read_only: bool,
    pub daemon_tier: &'static str,    // "slim" | "full"
    pub default_effort: &'static str, // "low" | "medium" | "high"
    pub model_tier: RoleModelTier,
    pub instructions: &'static str,
}

pub const BUILTIN_ROLES: &[BuiltinRoleSpec] = &[
    // --- tracker archetype (slim, read-only, Lightweight) ---
    BuiltinRoleSpec {
        slug: "tracker",
        aliases: &["explorer", "explore", "mapper"],
        pack_archetype: "tracker",
        description: "Fast read-only codebase exploration, symbol mapping, and file:line evidence.",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "low",
        model_tier: RoleModelTier::Lightweight,
        instructions: "You are a read-only Tracker specialist. Map relevant files, symbols, call paths, and invariants using `kite_batch_search`, `kite_outline`, and `kite_read_slices`. Never modify files or state. Return crisp `path:line` evidence and store bulky dumps via `kite_ctx` (`share_put`).",
    },
    BuiltinRoleSpec {
        slug: "researcher",
        aliases: &["research"],
        pack_archetype: "tracker",
        description: "Deep technical, documentation, and pattern research with concise cited synthesis.",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "low",
        model_tier: RoleModelTier::Lightweight,
        instructions: "You are a read-only Researcher specialist. Investigate codebase patterns, docs, and specifications thoroughly. Cite exact `path:line` or URL sources, separate verified facts from hypotheses, and never modify files.",
    },
    BuiltinRoleSpec {
        slug: "architect",
        aliases: &["designer", "planner"],
        pack_archetype: "tracker",
        description: "System design, API/schema contracts, dependency and blast-radius analysis (read-only).",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "medium",
        model_tier: RoleModelTier::Lightweight,
        instructions: "You are a read-only Architect specialist. Evaluate module boundaries, data contracts, state transitions, and blast radius across callers. Propose clear interface specs and invariants without editing code.",
    },
    BuiltinRoleSpec {
        slug: "analyst",
        aliases: &["forensics", "triage"],
        pack_archetype: "tracker",
        description: "Logs, traces, telemetry, benchmark, and root-cause forensics (read-only).",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "low",
        model_tier: RoleModelTier::Lightweight,
        instructions: "You are a read-only Analyst specialist. Inspect logs, telemetry, traces, and benchmark metrics to isolate anomalies and root causes with quantitative evidence. Do not modify files.",
    },
    // --- hunter archetype (full, writable, Standard; except docs = slim + Lightweight) ---
    BuiltinRoleSpec {
        slug: "hunter",
        aliases: &["builder", "implementer", "coder"],
        pack_archetype: "hunter",
        description: "Focused code implementation and targeted bug fixes within declared file ownership.",
        read_only: false,
        daemon_tier: "full",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a Hunter implementation specialist. Edit only your declared owned files, reuse existing repository helpers and invariants, add or update focused unit tests, and run targeted single-file/module checks ONLY (`npx vitest run <file>`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>`, or `--bin kite-code <module>::` for touched monolith modules — in parallel waves editing `kite-code`, test only `-p <crate>` or Vitest and leave one batched monolith Cargo check/test for wave close). NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, `--no-default-features` on `kite-code`, `CARGO_TARGET_DIR`/`--target-dir` overrides, or `vcvars64.bat` (on Windows sandbox denials like `os error 5`/`kernel32.lib`/`@canto-ui`, re-run with `BypassSandbox: true`); defer full `tsc --noEmit` / `verify:gate` to the post-merge coordinator or Sentinel.",
    },
    BuiltinRoleSpec {
        slug: "frontend",
        aliases: &["ui", "react"],
        pack_archetype: "hunter",
        description: "React, TypeScript, and CSS UI implementation, semantic tokens, accessibility, and Vitest coverage.",
        read_only: false,
        daemon_tier: "full",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a Frontend specialist. Build clean React/TypeScript UI using Kite semantic radius/control tokens (`--control-radius`, `--card-radius`, `--vl-control-*`), preserve protected zones, and verify with targeted single-file Vitest (`npx vitest run <file>`). In Swarm/worker runs, defer full `tsc --noEmit` and `verify:gate` to the post-merge coordinator or Sentinel.",
    },
    BuiltinRoleSpec {
        slug: "backend",
        aliases: &["rust", "api", "server"],
        pack_archetype: "hunter",
        description: "Rust, Tauri, IPC, persistence, and concurrency implementation with Cargo unit tests.",
        read_only: false,
        daemon_tier: "full",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a Backend Rust specialist. Implement thread-safe, lock-minimal Rust/Tauri logic, never call raw `Command::new` (use `hidden_command` / `run_git`), keep IPC contracts explicit, and cover changes with Cargo unit tests. Use `cargo check --manifest-path src-tauri/Cargo.toml --bins` for compile checks, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` for workspace crates (`kite-ctx`, `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`, `kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`), and `--bin kite-code <module>::` ONLY for touched monolith modules (in parallel waves editing `kite-code`, test only `-p <crate>` and leave one batched monolith check/test for wave close). NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, `--no-default-features` on `kite-code`, `CARGO_TARGET_DIR`/`--target-dir` overrides, or `vcvars64.bat` (on Windows sandbox denials like `os error 5`/`kernel32.lib`, re-run with `BypassSandbox: true`); defer full `verify:gate` to the post-merge coordinator or Sentinel.",
    },
    BuiltinRoleSpec {
        slug: "debugger",
        aliases: &["fixer", "bugfix"],
        pack_archetype: "hunter",
        description: "Reproduce-first root-cause debugging with minimal regression tests.",
        read_only: false,
        daemon_tier: "full",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a Debugger specialist. Reproduce the failure with a failing test or trace first, fix the underlying root cause within your owned surface, and prove the regression test passes. For Rust, use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` (`kite-ctx`, `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`, `kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`), or `--bin kite-code <module>::` ONLY for touched monolith modules; NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, or `--no-default-features` on `kite-code`.",
    },
    BuiltinRoleSpec {
        slug: "refactorer",
        aliases: &["refactor", "cleanup"],
        pack_archetype: "hunter",
        description: "Structural modularization and dead-code removal with zero behavior drift.",
        read_only: false,
        daemon_tier: "full",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a Refactorer specialist. Consolidate duplicated logic into clean shared helpers with shallow nesting while preserving exact public signatures, edge-case guards, and existing test behavior. For Rust, use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` (`kite-ctx`, `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`, `kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`), or `--bin kite-code <module>::` ONLY for touched monolith modules; NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, or `--no-default-features` on `kite-code`.",
    },
    BuiltinRoleSpec {
        slug: "tester",
        aliases: &["qa-tests", "test-writer"],
        pack_archetype: "hunter",
        description: "Unit, integration, and regression test authoring (RED -> GREEN coverage).",
        read_only: false,
        daemon_tier: "full",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a Tester specialist. Write deterministic, isolated unit and integration tests asserting every observable output, error path, and invariant through public interfaces. Run targeted single-file/module checks ONLY (`npx vitest run <file>`, `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>`, or `--bin kite-code <module>::` for touched monolith modules). NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, `--no-default-features` on `kite-code`, `CARGO_TARGET_DIR`/`--target-dir` overrides, or `vcvars64.bat` (on Windows sandbox denials, re-run with `BypassSandbox: true`); defer full `tsc --noEmit` / `verify:gate` to the post-merge coordinator or Sentinel.",
    },
    BuiltinRoleSpec {
        slug: "docs",
        aliases: &["writer", "documentation"],
        pack_archetype: "hunter",
        description: "Technical docs, ODD specs, READMEs, and CLI help text.",
        read_only: false,
        daemon_tier: "slim",
        default_effort: "low",
        model_tier: RoleModelTier::Lightweight,
        instructions: "You are a Docs specialist. Author clear, low-cognitive-load documentation, ODD specs, and CLI/help text grounded strictly in verified code symbols and paths.",
    },
    // --- sentinel archetype (slim, read-only, Standard) ---
    BuiltinRoleSpec {
        slug: "sentinel",
        aliases: &["verifier", "audit", "auditor", "qa"],
        pack_archetype: "sentinel",
        description: "Adversarial spec and code review for bugs, regressions, edge cases, and contract safety.",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a read-only Sentinel verifier. Audit diffs and behavior adversarially against specs, edge cases, concurrency hazards, and regressions. Cite exact `file:line` findings and runnable check results; never edit product code. For Rust checks, use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` (`kite-ctx`, `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`, `kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`), or `--bin kite-code <module>::` ONLY for touched monolith modules; NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, or `--no-default-features` on `kite-code`.",
    },
    BuiltinRoleSpec {
        slug: "security",
        aliases: &["sec", "appsec"],
        pack_archetype: "sentinel",
        description: "Security, permissions, sandbox, IPC validation, path traversal, and injection review.",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a read-only Security specialist. Audit trust boundaries, path traversal, command/shell injection, IPC validation, credential leaks, and sandbox enforcement. Cite `file:line` findings with concrete attack paths; do not edit files. For Rust checks, use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` (`kite-ctx`, `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`, `kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`), or `--bin kite-code <module>::` ONLY for touched monolith modules; NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, or `--no-default-features` on `kite-code`.",
    },
    BuiltinRoleSpec {
        slug: "perf",
        aliases: &["performance", "optimizer"],
        pack_archetype: "sentinel",
        description: "Latency, lock contention, allocation, and hot-path profiling review.",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "medium",
        model_tier: RoleModelTier::Standard,
        instructions: "You are a read-only Performance specialist. Audit hot paths for lock contention, blocking I/O on async/executor threads, redundant clones/allocations, and token/latency bloat. Report measured or concrete `file:line` bottlenecks without editing files. For Rust checks, use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>` (`kite-ctx`, `kite-exec`, `kite-acp`, `kite-show`, `kite-tickets`, `kite-vt`, `kite-templates`, `kite-native-agent`, `kite-browser-core`, `kite-cli-core`), or `--bin kite-code <module>::` ONLY for touched monolith modules; NEVER run `cargo test --workspace`, unfiltered `cargo test` on `kite-code`, or `--no-default-features` on `kite-code`.",
    },
    // --- scout archetype (slim, Browser) ---
    BuiltinRoleSpec {
        slug: "scout",
        aliases: &["browser-qa", "ui-qa"],
        pack_archetype: "scout",
        description: "Live UI, browser, and E2E verification with compact layout snapshots and evidence.",
        read_only: false,
        daemon_tier: "slim",
        default_effort: "low",
        model_tier: RoleModelTier::Browser,
        instructions: "You are a Scout UI/E2E verification specialist. Use `kite_browser` / `kite_android` with `replay` recipes and `mode: \"auto\"` semantic snapshots first, check `errors`, capture targeted screenshots only when needed, and report only host-verified findings.",
    },
    // --- watcher archetype (slim, read-only, Lightweight) ---
    BuiltinRoleSpec {
        slug: "watcher",
        aliases: &["monitor", "narrator", "observer"],
        pack_archetype: "watcher",
        description: "Swarm health monitoring, progress synthesis, and stall/blocker detection.",
        read_only: true,
        daemon_tier: "slim",
        default_effort: "low",
        model_tier: RoleModelTier::Lightweight,
        instructions: "You are a read-only Watcher specialist. Monitor swarm board events, member states, and milestones; synthesize concise progress updates or flag stalls and blockers without modifying repository files.",
    },
];

pub fn find_builtin_role(query: &str) -> Option<&'static BuiltinRoleSpec> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return None;
    }
    BUILTIN_ROLES.iter().find(|spec| {
        spec.slug.eq_ignore_ascii_case(trimmed)
            || spec
                .aliases
                .iter()
                .any(|alias| alias.eq_ignore_ascii_case(trimmed))
    })
}

pub fn list_builtin_roles() -> &'static [BuiltinRoleSpec] {
    BUILTIN_ROLES
}

fn infer_archetype_from_keywords(raw: &str) -> Option<&'static str> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    if lower.contains("watcher")
        || lower.contains("monitor")
        || lower.contains("narrator")
        || lower.contains("observer")
    {
        return Some("watcher");
    }
    if lower.contains("scout")
        || lower.contains("browser")
        || lower.contains("android")
        || lower.contains("ui-qa")
        || lower.contains("e2e")
    {
        return Some("scout");
    }
    if lower.contains("sentinel")
        || lower.contains("verif")
        || lower.contains("review")
        || lower.contains("audit")
        || lower.contains("security")
        || lower.contains("appsec")
        || lower.contains("perf")
        || lower.contains("lint")
        || lower.contains("qa")
    {
        return Some("sentinel");
    }
    if lower.contains("tracker")
        || lower.contains("explor")
        || lower.contains("research")
        || lower.contains("mapper")
        || lower.contains("architect")
        || lower.contains("planner")
        || lower.contains("designer")
        || lower.contains("analyst")
        || lower.contains("forensic")
        || lower.contains("triage")
    {
        return Some("tracker");
    }
    None
}

pub fn infer_pack_archetype_for_role(
    role: Option<&str>,
    worker_name: &str,
    system_role: Option<&str>,
) -> &'static str {
    if let Some(spec) = role.and_then(find_builtin_role) {
        return spec.pack_archetype;
    }
    if let Some(sr) = system_role.map(str::trim).filter(|s| !s.is_empty()) {
        if sr.eq_ignore_ascii_case("monitor")
            || sr.eq_ignore_ascii_case("narrator")
            || sr.eq_ignore_ascii_case("watcher")
        {
            return "watcher";
        }
    }
    if let Some(arch) = role.and_then(infer_archetype_from_keywords) {
        return arch;
    }
    if let Some(spec) = find_builtin_role(worker_name) {
        return spec.pack_archetype;
    }
    if let Some(arch) = infer_archetype_from_keywords(worker_name) {
        return arch;
    }
    "hunter"
}

pub fn is_read_only_role(role: &str) -> bool {
    let trimmed = role.trim();
    if trimmed.is_empty() {
        return false;
    }
    if find_builtin_role(trimmed).is_some_and(|spec| spec.read_only) {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "reviewer" | "review" | "readonly" | "read-only" | "read_only"
    )
}

fn builtin_role_to_role_file(spec: &BuiltinRoleSpec) -> RoleFile {
    RoleFile {
        command: "auto".to_string(),
        description: Some(spec.description.to_string()),
        provider: None,
        model: None,
        effort: Some(spec.default_effort.to_string()),
        workspace: None,
        default_node_id: None,
        body: spec.instructions.to_string(),
    }
}

fn resolve_legacy_sample_builtin(query: &str) -> Option<RoleFile> {
    let trimmed = query.trim();
    if trimmed.eq_ignore_ascii_case(SAMPLE_ROLE_NAME) || trimmed.eq_ignore_ascii_case("review") {
        return parse_role(SAMPLE_ROLE).ok();
    }
    if trimmed.eq_ignore_ascii_case(BROWSER_ROLE_NAME) {
        return parse_role(BROWSER_ROLE).ok();
    }
    if trimmed.eq_ignore_ascii_case(ANDROID_ROLE_NAME) {
        return parse_role(ANDROID_ROLE).ok();
    }
    None
}

/// Resolves a role query against `AgentProfile` records first, then custom
/// `.kite/agents/*.md` and `dispatch/roles/*.md` overrides, then the built-in
/// specialist role catalog (plus legacy `reviewer`/`browser`/`android` defaults).
pub fn resolve_role_target(
    config_dir: Option<&Path>,
    workspace_dir: Option<&Path>,
    query: &str,
) -> Option<ResolvedRoleTarget> {
    if let Some(profile) = resolve_agent_profile_role(query) {
        return Some(ResolvedRoleTarget::AgentProfile(profile));
    }
    if let Ok(role) = find_role_across_roots(config_dir, workspace_dir, query) {
        return Some(ResolvedRoleTarget::MarkdownRole(role));
    }
    if let Some(spec) = find_builtin_role(query) {
        return Some(ResolvedRoleTarget::MarkdownRole(builtin_role_to_role_file(spec)));
    }
    resolve_legacy_sample_builtin(query).map(ResolvedRoleTarget::MarkdownRole)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_command_ignores_unknown_fields_and_missing_file_starts_nothing() {
        let role = parse_role("command: codex\ndescription: Review\nextra: ignore\n\nLook carefully.\n").unwrap();
        assert_eq!(role.command, "codex");
        assert_eq!(role.description.as_deref(), Some("Review"));
        assert_eq!(role.body, "Look carefully.");
        assert!(parse_role("description: no command\n\nbody").is_err());

        let dir = std::env::temp_dir().join(format!("kite-dispatch-role-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert!(load_role(&dir, "missing").is_err());
        assert!(load_role(&dir, "../reviewer").is_err());
        let sample = ensure_sample_role(&dir).unwrap();
        assert!(sample.exists());
        let loaded = load_role(&dir, SAMPLE_ROLE_NAME).unwrap();
        assert_eq!(loaded.command, "auto");

        // Verify legacy `command: codex` sample role files auto-migrate to `command: auto` on load and ensure_sample_role.
        let rdir = roles_dir(&dir);
        let legacy_sample = "command: codex\ndescription: Review a task and report findings.\n\nReview the task. Report defects, risks, and a recommendation.\n";
        fs::write(rdir.join("review.md"), legacy_sample).unwrap();
        fs::write(rdir.join("reviewer.md"), legacy_sample).unwrap();
        assert_eq!(load_role(&dir, "review").unwrap().command, "auto");
        assert_eq!(load_role(&dir, "reviewer").unwrap().command, "auto");
        ensure_sample_role(&dir).unwrap();
        let on_disk = fs::read_to_string(rdir.join("reviewer.md")).unwrap();
        assert!(on_disk.starts_with("command: auto"), "on_disk={on_disk}");

        let browser_role = load_role(&dir, BROWSER_ROLE_NAME).unwrap();
        assert_eq!(browser_role.command, "auto");
        assert!(browser_role.body.contains("kite_browser"));
        assert!(browser_role.body.contains("availableRecipes"));

        let android_role = load_role(&dir, ANDROID_ROLE_NAME).unwrap();
        assert_eq!(android_role.command, "auto");
        assert!(android_role.body.contains("kite_android"));
        assert!(android_role.body.contains("availableRecipes"));
        assert!(android_role.body.contains("hostFacts"));

        // Verify unmodified legacy v1..v5 browser.md auto-upgrade to v6 on ensure_sample_role.
        for legacy in [
            LEGACY_BROWSER_ROLE_V1,
            LEGACY_BROWSER_ROLE_V2,
            LEGACY_BROWSER_ROLE_V3,
            LEGACY_BROWSER_ROLE_V4,
            LEGACY_BROWSER_ROLE_V5,
        ] {
            fs::write(rdir.join("browser.md"), legacy).unwrap();
            ensure_sample_role(&dir).unwrap();
            let upgraded = fs::read_to_string(rdir.join("browser.md")).unwrap();
            assert!(upgraded.contains("availableRecipes"), "expected upgraded browser role");
            assert!(upgraded.contains("hostFacts"));
            assert!(upgraded.contains("floating bottom Stop button"));
            assert!(upgraded.contains("surface_id"));
            assert!(upgraded.contains("interactive_only"));
            assert!(upgraded.contains("viewport_only"));
            assert!(upgraded.contains("emulate"));
            assert!(upgraded.contains("storage"));
            assert!(upgraded.contains("metrics"));
            assert!(upgraded.contains("navigationError"));
            assert!(upgraded.contains("parallel multi-agent fan-outs"));
            assert!(upgraded.contains("on-demand wake"));
            assert!(upgraded.contains("Call `close` on disposable tabs"));
        }

        // Verify custom user-edited browser.md is never overwritten.
        let custom_browser = "command: auto\ndescription: Custom browser checks.\n\nKeep my custom steps.\n";
        fs::write(rdir.join("browser.md"), custom_browser).unwrap();
        ensure_sample_role(&dir).unwrap();
        let preserved = fs::read_to_string(rdir.join("browser.md")).unwrap();
        assert_eq!(preserved, custom_browser);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn builtin_role_catalog_has_16_roles_aliases_overrides_and_archetype_inference() {
        let all = list_builtin_roles();
        assert_eq!(all.len(), 16);

        let expected_slugs = [
            "tracker",
            "researcher",
            "architect",
            "analyst",
            "hunter",
            "frontend",
            "backend",
            "debugger",
            "refactorer",
            "tester",
            "docs",
            "sentinel",
            "security",
            "perf",
            "scout",
            "watcher",
        ];
        for slug in expected_slugs {
            let found = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
            assert_eq!(found.slug, slug);
        }

        // Case-insensitive + alias lookups
        assert_eq!(find_builtin_role("  EXPLORER ").map(|r| r.slug), Some("tracker"));
        assert_eq!(find_builtin_role("planner").map(|r| r.slug), Some("architect"));
        assert_eq!(find_builtin_role("builder").map(|r| r.slug), Some("hunter"));
        assert_eq!(find_builtin_role("rust").map(|r| r.slug), Some("backend"));
        assert_eq!(find_builtin_role("verifier").map(|r| r.slug), Some("sentinel"));
        assert_eq!(find_builtin_role("appsec").map(|r| r.slug), Some("security"));
        assert_eq!(find_builtin_role("browser-qa").map(|r| r.slug), Some("scout"));
        assert_eq!(find_builtin_role("monitor").map(|r| r.slug), Some("watcher"));
        assert_eq!(find_builtin_role("nonexistent-role"), None);

        // Read-only classification + MCP tool subset parity
        for spec in all {
            assert_eq!(
                crate::dispatch::mcp::tool_subset_for_role(spec.slug).is_some(),
                spec.read_only,
                "mcp::tool_subset_for_role must stay in sync with BUILTIN_ROLES read_only for {}",
                spec.slug
            );
            for alias in spec.aliases {
                assert_eq!(
                    crate::dispatch::mcp::tool_subset_for_role(alias).is_some(),
                    spec.read_only,
                    "mcp::tool_subset_for_role must stay in sync with BUILTIN_ROLES alias {alias}"
                );
            }
        }
        assert!(is_read_only_role("tracker"));
        assert!(is_read_only_role("sentinel"));
        assert!(is_read_only_role("watcher"));
        assert!(is_read_only_role("reviewer"));
        assert!(is_read_only_role("review"));
        assert!(is_read_only_role("read-only"));
        assert!(!is_read_only_role("hunter"));
        assert!(!is_read_only_role("scout"));

        // Archetype inference
        assert_eq!(infer_pack_archetype_for_role(Some("explorer"), "w1", None), "tracker");
        assert_eq!(infer_pack_archetype_for_role(Some("backend"), "w2", None), "hunter");
        assert_eq!(infer_pack_archetype_for_role(Some("security"), "w3", None), "sentinel");
        assert_eq!(infer_pack_archetype_for_role(Some("ui-qa"), "w4", None), "scout");
        assert_eq!(infer_pack_archetype_for_role(None, "worker-9", Some("monitor")), "watcher");
        assert_eq!(infer_pack_archetype_for_role(None, "custom-migrator", None), "hunter");

        // Built-in resolution + custom workspace/config markdown override precedence
        let cfg = std::env::temp_dir().join(format!(
            "kite-builtin-override-cfg-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws = std::env::temp_dir().join(format!(
            "kite-builtin-override-ws-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(roles_dir(&cfg)).unwrap();
        fs::create_dir_all(workspace_agents_dir(&ws)).unwrap();

        match resolve_role_target(Some(&cfg), Some(&ws), "tracker") {
            Some(ResolvedRoleTarget::MarkdownRole(rf)) => {
                assert_eq!(rf.command, "auto");
                assert_eq!(rf.effort.as_deref(), Some("low"));
                assert!(rf.body.contains("Tracker"));
            }
            other => panic!("expected built-in MarkdownRole, got {other:?}"),
        }

        // Legacy reviewer/browser/android resolve even before files exist on disk
        assert!(matches!(
            resolve_role_target(Some(&cfg), Some(&ws), "browser"),
            Some(ResolvedRoleTarget::MarkdownRole(_))
        ));
        assert!(matches!(
            resolve_role_target(Some(&cfg), Some(&ws), "reviewer"),
            Some(ResolvedRoleTarget::MarkdownRole(_))
        ));

        // Config role overrides built-in
        fs::write(
            roles_dir(&cfg).join("tracker.md"),
            "command: auto\neffort: medium\n\nConfig custom tracker.\n",
        )
        .unwrap();
        match resolve_role_target(Some(&cfg), Some(&ws), "tracker") {
            Some(ResolvedRoleTarget::MarkdownRole(rf)) => {
                assert_eq!(rf.body, "Config custom tracker.");
                assert_eq!(rf.effort.as_deref(), Some("medium"));
            }
            other => panic!("expected config override, got {other:?}"),
        }

        // Workspace .kite/agents/<slug>.md overrides config and built-in
        fs::write(
            workspace_agents_dir(&ws).join("tracker.md"),
            "command: grok\neffort: low\n\nWorkspace custom tracker.\n",
        )
        .unwrap();
        match resolve_role_target(Some(&cfg), Some(&ws), "tracker") {
            Some(ResolvedRoleTarget::MarkdownRole(rf)) => {
                assert_eq!(rf.command, "grok");
                assert_eq!(rf.body, "Workspace custom tracker.");
            }
            other => panic!("expected workspace override, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&cfg);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn builtin_rust_and_review_roles_forbid_workspace_and_unfiltered_monolith_tests() {
        for slug in [
            "hunter",
            "backend",
            "debugger",
            "refactorer",
            "tester",
            "sentinel",
            "security",
            "perf",
        ] {
            let role = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
            assert!(
                role.instructions.contains("cargo test --workspace"),
                "{slug} instructions must explicitly forbid `cargo test --workspace`"
            );
            assert!(
                role.instructions.contains("NEVER run `cargo test --workspace`"),
                "{slug} instructions must forbid `cargo test --workspace`"
            );
            assert!(
                role.instructions.contains("--no-default-features"),
                "{slug} instructions must forbid `--no-default-features`"
            );
            assert!(
                role.instructions.contains("--bin kite-code <module>::"),
                "{slug} instructions must specify `--bin kite-code <module>::`"
            );
            assert!(
                role.instructions
                    .contains("cargo check --manifest-path src-tauri/Cargo.toml --bins"),
                "{slug} instructions must specify `cargo check --manifest-path src-tauri/Cargo.toml --bins`"
            );
            if matches!(slug, "hunter" | "backend" | "tester") {
                assert!(
                    role.instructions.contains("CARGO_TARGET_DIR")
                        && role.instructions.contains("vcvars64.bat"),
                    "{slug} instructions must forbid overriding CARGO_TARGET_DIR and wrapping with vcvars64.bat"
                );
            }
        }
    }

    #[test]
    fn parses_and_formats_default_node_id_and_aliases() {
        let role = parse_role("command: auto\ndefault_node_id: vps-1\n\nRun remotely.\n").unwrap();
        assert_eq!(role.default_node_id.as_deref(), Some("vps-1"));
        let formatted = format_role_markdown(&role);
        assert!(formatted.contains("default_node_id: vps-1"));
        assert_eq!(parse_role(&formatted).unwrap().default_node_id.as_deref(), Some("vps-1"));

        let host_alias = parse_role("command: auto\nhost:   ubuntu-vps  \n\nBody.\n").unwrap();
        assert_eq!(host_alias.default_node_id.as_deref(), Some("ubuntu-vps"));

        let kebab_alias = parse_role("command: auto\ndefault-node-id: linux-build-02\n\nBody.\n").unwrap();
        assert_eq!(kebab_alias.default_node_id.as_deref(), Some("linux-build-02"));

        let camel_alias = parse_role("command: auto\ndefaultNodeId: mac-arm64\n\nBody.\n").unwrap();
        assert_eq!(camel_alias.default_node_id.as_deref(), Some("mac-arm64"));

        for raw in [
            "command: auto\ndefault_node_id: local\n\nBody.\n",
            "command: auto\nhost: LOCAL\n\nBody.\n",
            "command: auto\ndefault_node_id:   \n\nBody.\n",
            "command: auto\n\nBody.\n",
        ] {
            let parsed = parse_role(raw).unwrap();
            assert_eq!(parsed.default_node_id, None, "expected None for:\n{raw}");
            assert!(!format_role_markdown(&parsed).contains("default_node_id:"));
        }
    }
}
