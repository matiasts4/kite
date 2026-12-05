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

pub const BROWSER_ROLE: &str = "\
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

fn is_legacy_browser_role(text: &str) -> bool {
    let normalize = |raw: &str| raw.replace("\r\n", "\n").trim().to_string();
    let cur = normalize(text);
    cur == normalize(LEGACY_BROWSER_ROLE_V1)
        || cur == normalize(LEGACY_BROWSER_ROLE_V2)
        || cur == normalize(LEGACY_BROWSER_ROLE_V3)
        || cur == normalize(LEGACY_BROWSER_ROLE_V4)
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
    let effort = profile
        .default_provider_options
        .iter()
        .find(|opt| opt.get("id").and_then(serde_json::Value::as_str) == Some("effort"))
        .and_then(|opt| opt.get("value").and_then(serde_json::Value::as_str))
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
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

/// Resolves a role query against `AgentProfile` records first, falling back to
/// `.kite/agents/*.md` and `dispatch/roles/*.md` only when no profile matches.
pub fn resolve_role_target(
    config_dir: Option<&Path>,
    workspace_dir: Option<&Path>,
    query: &str,
) -> Option<ResolvedRoleTarget> {
    if let Some(profile) = resolve_agent_profile_role(query) {
        return Some(ResolvedRoleTarget::AgentProfile(profile));
    }
    find_role_across_roots(config_dir, workspace_dir, query)
        .ok()
        .map(ResolvedRoleTarget::MarkdownRole)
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

        // Verify unmodified legacy v1, v2, v3, and v4 browser.md auto-upgrade to v5 on ensure_sample_role.
        for legacy in [
            LEGACY_BROWSER_ROLE_V1,
            LEGACY_BROWSER_ROLE_V2,
            LEGACY_BROWSER_ROLE_V3,
            LEGACY_BROWSER_ROLE_V4,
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
        }

        // Verify custom user-edited browser.md is never overwritten.
        let custom_browser = "command: auto\ndescription: Custom browser checks.\n\nKeep my custom steps.\n";
        fs::write(rdir.join("browser.md"), custom_browser).unwrap();
        ensure_sample_role(&dir).unwrap();
        let preserved = fs::read_to_string(rdir.join("browser.md")).unwrap();
        assert_eq!(preserved, custom_browser);

        let _ = fs::remove_dir_all(&dir);
    }
}
