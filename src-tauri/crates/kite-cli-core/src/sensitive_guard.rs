use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveMatch {
    pub module_name: String,
    pub rule: String,
    pub matched_paths: Vec<String>,
    pub reason: String,
    pub built_in: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SensitiveEvaluation {
    pub matched_modules: Vec<String>,
    pub matched_paths: Vec<String>,
    pub matches: Vec<SensitiveMatch>,
    pub reason: String,
    pub severity: String,
    pub is_dangerous_command: bool,
    pub is_built_in_locked: bool,
}

#[derive(Debug, Clone, Copy)]
pub struct SensitiveModuleSpec {
    pub module_name: &'static str,
    pub patterns: &'static [&'static str],
}

pub const BUILT_IN_SENSITIVE_MODULES: &[SensitiveModuleSpec] = &[
    SensitiveModuleSpec {
        module_name: "Swarm",
        patterns: &[
            "src-tauri/src/chat/swarm/**",
            "src/components/views/subagents/Swarm*",
            "src/components/views/subagents/swarm-*",
            "src/components/views/chat/SwarmActivityCard.tsx",
            "src/lib/ipc/nativeSwarm.ts",
        ],
    },
    SensitiveModuleSpec {
        module_name: "Chat",
        patterns: &[
            "src-tauri/src/chat/**",
            "src/components/views/chat/**",
        ],
    },
    SensitiveModuleSpec {
        module_name: "Protected Shell",
        patterns: &["src/components/TitleBar.tsx"],
    },
    SensitiveModuleSpec {
        module_name: "Core Runtime & Security",
        patterns: &[
            "src-tauri/src/main.rs",
            "src-tauri/src/persist.rs",
            "src-tauri/src/acp/**",
            "src-tauri/src/agents.rs",
            "src-tauri/src/routines.rs",
            "src-tauri/src/sensitive_guard.rs",
            "src-tauri/crates/kite-cli-core/src/sensitive_guard.rs",
            "src-tauri/src/remote/auth.rs",
        ],
    },
    SensitiveModuleSpec {
        module_name: "Sensitive Paths",
        patterns: &[
            ".env*",
            ".kite/vps/**",
            ".kite/sanitizer/**",
            "*id_ed25519*",
            "*id_rsa*",
            "*.pem",
            "*.key",
        ],
    },
];

pub fn built_in_sensitive_modules() -> &'static [SensitiveModuleSpec] {
    BUILT_IN_SENSITIVE_MODULES
}

fn normalize_slashes(raw: &str) -> String {
    raw.trim()
        .trim_matches(|c| c == '"' || c == '\'')
        .replace('\\', "/")
}

fn lexical_normalize_slash_path(raw: &str) -> String {
    let input = normalize_slashes(raw);
    if input.is_empty() {
        return String::new();
    }

    let mut prefix = String::new();
    let mut rest = input.as_str();
    let mut is_abs = false;

    if rest.starts_with("//") {
        is_abs = true;
        prefix.push_str("//");
        rest = rest.trim_start_matches('/');
    } else {
        let bytes = rest.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            let drive = (bytes[0] as char).to_ascii_uppercase();
            prefix.push(drive);
            prefix.push(':');
            rest = &rest[2..];
            if rest.starts_with('/') {
                is_abs = true;
                prefix.push('/');
                rest = rest.trim_start_matches('/');
            }
        } else if rest.starts_with('/') {
            is_abs = true;
            prefix.push('/');
            rest = rest.trim_start_matches('/');
        }
    }

    let mut stack: Vec<&str> = Vec::new();
    for seg in rest.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                if let Some(last) = stack.last().copied() {
                    if last != ".." {
                        stack.pop();
                    } else if !is_abs {
                        stack.push("..");
                    }
                } else if !is_abs {
                    stack.push("..");
                }
            }
            other => stack.push(other),
        }
    }

    let joined = stack.join("/");
    if prefix.is_empty() {
        joined
    } else if joined.is_empty() {
        prefix
    } else if prefix.ends_with('/') {
        format!("{prefix}{joined}")
    } else {
        format!("{prefix}/{joined}")
    }
}

fn strip_worktree_prefix(norm: &str) -> String {
    if let Some(idx) = norm.find("/.kite/worktrees/") {
        let after = &norm[idx + "/.kite/worktrees/".len()..];
        if let Some(slash) = after.find('/') {
            return after[slash + 1..].to_string();
        }
        return String::new();
    }
    if let Some(after) = norm.strip_prefix(".kite/worktrees/") {
        if let Some(slash) = after.find('/') {
            return after[slash + 1..].to_string();
        }
        return String::new();
    }
    norm.to_string()
}

fn is_absolute_slash_path(norm: &str) -> bool {
    let bytes = norm.as_bytes();
    norm.starts_with('/')
        || (bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/')
}

fn find_git_root_from_cwd(cwd: &str) -> Option<String> {
    let mut current = Path::new(cwd);
    if !current.exists() {
        return None;
    }
    loop {
        if current.join(".git").exists() {
            return Some(lexical_normalize_slash_path(&current.to_string_lossy()));
        }
        match current.parent() {
            Some(parent) => current = parent,
            None => break,
        }
    }
    None
}

/// Canonicalizes a path string (`\` -> `/`, lexical `.` / `..` resolution against `cwd`),
/// stripping any `.kite/worktrees/<wt>/` prefix and repo/cwd root when present.
pub fn canonicalize_guard_path(raw_path: &str, cwd: Option<&str>) -> String {
    let cleaned = normalize_slashes(raw_path);
    if cleaned.is_empty() {
        return String::new();
    }

    let clean_cwd = cwd.map(lexical_normalize_slash_path).filter(|s| !s.is_empty());
    let joined = if is_absolute_slash_path(&cleaned) {
        cleaned
    } else if let Some(ref base) = clean_cwd {
        format!("{}/{}", base.trim_end_matches('/'), cleaned)
    } else {
        cleaned
    };

    let norm = lexical_normalize_slash_path(&joined);

    // Strip real git repo root when cwd exists on disk.
    if let Some(ref base) = clean_cwd {
        if let Some(repo_root) = find_git_root_from_cwd(base) {
            let prefix = format!("{}/", repo_root.trim_end_matches('/'));
            if let Some(rel) = strip_prefix_case_aware(&norm, &prefix) {
                return strip_worktree_prefix(rel);
            }
        }
    }

    // Strip synthetic worktree prefix `.../.kite/worktrees/<wt>/`.
    let wt_stripped = strip_worktree_prefix(&norm);
    if wt_stripped != norm {
        return wt_stripped;
    }

    // Strip cwd prefix when path sits inside cwd (only if cwd looks like repo root).
    if let Some(ref base) = clean_cwd {
        let base_stripped = strip_worktree_prefix(base);
        let prefix = format!("{}/", base_stripped.trim_end_matches('/'));
        if let Some(rel) = strip_prefix_case_aware(&norm, &prefix) {
            return rel.to_string();
        }
    }

    norm
}

fn strip_prefix_case_aware<'a>(value: &'a str, prefix: &str) -> Option<&'a str> {
    if let Some(rest) = value.strip_prefix(prefix) {
        return Some(rest);
    }
    if cfg!(windows)
        && value.len() >= prefix.len()
        && value.is_char_boundary(prefix.len())
        && value[..prefix.len()].eq_ignore_ascii_case(prefix)
    {
        return Some(&value[prefix.len()..]);
    }
    None
}

fn path_candidates_for_matching(canonical: &str) -> Vec<String> {
    let mut out = Vec::new();
    let trimmed = canonical.trim_start_matches("./");
    if trimmed.is_empty() {
        return out;
    }
    out.push(trimmed.to_string());

    // Extract suffixes anchored at known top-level repo boundaries when canonical is an
    // absolute or synthetic path (e.g. `/repo/src-tauri/src/chat/swarm/state.rs`).
    for anchor in ["/src-tauri/", "/src/", "/.kite/", "/.codegraph/"] {
        if let Some(idx) = trimmed.find(anchor) {
            out.push(trimmed[idx + 1..].to_string());
        }
    }

    // Handle unresolved leading `../` traversals when cwd was not supplied (e.g. `../chat/swarm/state.rs`).
    if trimmed.starts_with("../") {
        let tail = trimmed.trim_start_matches("../");
        if !tail.is_empty() {
            out.push(tail.to_string());
            out.push(format!(".kite/{tail}"));
            out.push(format!("src-tauri/src/{tail}"));
            out.push(format!("src/{tail}"));
            out.push(format!("src/components/{tail}"));
        }
    }

    out
}

fn glob_match(pattern: &str, candidate: &str) -> bool {
    let pat = pattern.trim().replace('\\', "/");
    let pat = pat.trim_start_matches("./");
    let pat = if let Some(stripped) = pat.strip_suffix('/') {
        format!("{stripped}/**")
    } else {
        pat.to_string()
    };
    let text = candidate.trim_start_matches("./");

    // Simple basename check for patterns without `/` (e.g. `.env*`, `*.secret`).
    if !pat.contains('/') {
        let base = text.rsplit('/').next().unwrap_or(text);
        return wild_match_segment(pat.as_bytes(), base.as_bytes())
            || wild_match_segment(pat.as_bytes(), text.as_bytes());
    }

    let pat_segs: Vec<&str> = pat.split('/').filter(|s| !s.is_empty()).collect();
    let txt_segs: Vec<&str> = text.split('/').filter(|s| !s.is_empty()).collect();
    match_segments(&pat_segs, &txt_segs)
}

fn match_segments(pat: &[&str], txt: &[&str]) -> bool {
    let mut memo = vec![vec![None; txt.len() + 1]; pat.len() + 1];
    match_segments_dp(pat, txt, 0, 0, &mut memo)
}

fn match_segments_dp(
    pat: &[&str],
    txt: &[&str],
    pi: usize,
    ti: usize,
    memo: &mut [Vec<Option<bool>>],
) -> bool {
    if let Some(cached) = memo[pi][ti] {
        return cached;
    }
    let ans = if pi == pat.len() {
        ti == txt.len()
    } else if pat[pi] == "**" {
        match_segments_dp(pat, txt, pi + 1, ti, memo)
            || (ti < txt.len() && match_segments_dp(pat, txt, pi, ti + 1, memo))
    } else if ti < txt.len() && wild_match_segment(pat[pi].as_bytes(), txt[ti].as_bytes()) {
        match_segments_dp(pat, txt, pi + 1, ti + 1, memo)
    } else {
        false
    };
    memo[pi][ti] = Some(ans);
    ans
}

fn wild_match_segment(pat: &[u8], txt: &[u8]) -> bool {
    let (mut p, mut t) = (0usize, 0usize);
    let mut star_p: Option<usize> = None;
    let mut star_t = 0usize;

    while t < txt.len() {
        if p < pat.len() && (pat[p] == b'?' || pat[p] == txt[t]) {
            p += 1;
            t += 1;
        } else if p < pat.len() && pat[p] == b'*' {
            star_p = Some(p);
            star_t = t;
            p += 1;
        } else if let Some(sp) = star_p {
            p = sp + 1;
            star_t += 1;
            t = star_t;
        } else {
            return false;
        }
    }

    while p < pat.len() && pat[p] == b'*' {
        p += 1;
    }
    p == pat.len()
}

fn classify_single_path(
    canonical: &str,
    custom_rules: &[String],
    matches: &mut Vec<SensitiveMatch>,
) {
    let candidates = path_candidates_for_matching(canonical);
    if candidates.is_empty() {
        return;
    }

    for spec in BUILT_IN_SENSITIVE_MODULES {
        let is_sensitive_paths = spec.module_name == "Sensitive Paths";
        for pat in spec.patterns {
            let matched = if is_sensitive_paths {
                candidates
                    .iter()
                    .any(|cand| glob_match(pat, &cand.to_ascii_lowercase()))
            } else {
                candidates.iter().any(|cand| glob_match(pat, cand))
            };
            if matched {
                push_match(
                    matches,
                    spec.module_name,
                    pat,
                    canonical,
                    format!("Touches protected {} module ({})", spec.module_name, pat),
                    true,
                );
            }
        }
    }

    for rule in custom_rules {
        let trimmed = rule.trim();
        if trimmed.is_empty() {
            continue;
        }
        if candidates.iter().any(|cand| glob_match(trimmed, cand)) {
            push_match(
                matches,
                "Custom Policy",
                trimmed,
                canonical,
                format!("Matches custom sensitive path rule ({trimmed})"),
                false,
            );
        }
    }
}

fn push_match(
    matches: &mut Vec<SensitiveMatch>,
    module_name: &str,
    rule: &str,
    path: &str,
    reason: String,
    built_in: bool,
) {
    if let Some(existing) = matches
        .iter_mut()
        .find(|m| m.module_name == module_name && m.rule == rule)
    {
        if !existing.matched_paths.iter().any(|p| p == path) {
            existing.matched_paths.push(path.to_string());
        }
        return;
    }
    matches.push(SensitiveMatch {
        module_name: module_name.to_string(),
        rule: rule.to_string(),
        matched_paths: vec![path.to_string()],
        reason,
        built_in,
    });
}

/// Classifies repository-relative or worktree paths against built-in sensitive modules
/// and optional per-agent `sensitivePathRules`. Reused by Wave 3 post-run diff checks.
pub fn classify_sensitive_paths(paths: &[String], custom_rules: &[String]) -> Vec<SensitiveMatch> {
    classify_sensitive_paths_at(paths, None, custom_rules)
}

pub fn classify_sensitive_paths_at(
    paths: &[String],
    cwd: Option<&str>,
    custom_rules: &[String],
) -> Vec<SensitiveMatch> {
    let mut matches = Vec::new();
    for raw in paths {
        let canonical = canonicalize_guard_path(raw, cwd);
        if !canonical.is_empty() {
            classify_single_path(&canonical, custom_rules, &mut matches);
        }
    }
    matches
}

/// Trusted built-in Kite / CodeGraph MCP servers eligible for transport-prefix stripping.
const TRUSTED_MCP_SERVERS: &[&str] = &[
    "kite-dispatch",
    "kite_dispatch",
    "kite-ctx",
    "kite_ctx",
    "codegraph",
];

fn strip_mcp_separator(s: &str) -> Option<&str> {
    s.strip_prefix("__").or_else(|| s.strip_prefix('_'))
}

/// Normalizes Antigravity (`mcp_<server>_<8hex>_<tool>`) and Codex (`mcp__<server>__<tool>`)
/// namespaced MCP tool identifiers back to their bare canonical tool name when — and only when —
/// the server belongs to Kite's trusted built-in allowlist and owns the tool's namespace.
///
/// Untrusted servers or mismatched tool namespaces fail closed and return the lowercased input
/// unchanged so permission checks and `sensitive_guard` cannot be bypassed via server spoofing.
pub fn canonical_mcp_tool_name(tool_name: &str) -> String {
    let lower = tool_name.trim().to_ascii_lowercase();
    let Some(mut rest) = lower.strip_prefix("mcp__").or_else(|| lower.strip_prefix("mcp_")) else {
        return lower;
    };

    let mut matched_server: Option<&str> = None;
    for &server in TRUSTED_MCP_SERVERS {
        if let Some(after_server) = rest.strip_prefix(server) {
            if let Some(after_sep) = strip_mcp_separator(after_server) {
                matched_server = Some(server);
                rest = after_sep;
                break;
            }
        }
    }
    let Some(server) = matched_server else {
        return lower;
    };

    // Collapse optional duplicated server segment (e.g. `kite-dispatch_kite-dispatch_<tool>`).
    if let Some(after_dup) = rest.strip_prefix(server).and_then(strip_mcp_separator) {
        rest = after_dup;
    }

    // Collapse optional 8-ASCII-hex ACP session cache hash (`<8hex>_<tool>` or `<8hex>__<tool>`).
    let bytes = rest.as_bytes();
    if bytes.len() > 8 && bytes[..8].iter().all(|b| b.is_ascii_hexdigit()) {
        if let Some(after_hash) = strip_mcp_separator(&rest[8..]) {
            rest = after_hash;
        }
    }

    if rest.is_empty() {
        return lower;
    }

    let valid_namespace = if server == "codegraph" {
        rest.starts_with("codegraph_")
    } else {
        rest.starts_with("kite_")
    };
    if valid_namespace {
        rest.to_string()
    } else {
        lower
    }
}

fn is_read_only_tool(tool_name: &str, parameters: &Value) -> bool {
    let norm = canonical_mcp_tool_name(tool_name);
    if norm == "kite_ctx" {
        let action = parameters
            .get("action")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        return matches!(
            action.as_str(),
            "read_compact" | "search" | "share_get" | "ccr_retrieve" | "outline" | "slice"
        );
    }
    matches!(
        norm.as_str(),
        "read_file"
            | "view_file"
            | "read"
            | "view"
            | "kite_outline"
            | "kite_read_slices"
            | "kite_batch_search"
            | "list_dir"
            | "find_by_name"
            | "grep_search"
            | "search_files"
            | "glob"
            | "ls"
            | "cat"
            | "head"
            | "tail"
            | "kite_diff"
            | "codegraph_explore"
    )
}

fn is_shell_tool(tool_name: &str) -> bool {
    let norm = tool_name.trim().to_ascii_lowercase();
    norm.contains("bash")
        || norm.contains("shell")
        || norm.contains("command")
        || norm.contains("terminal")
        || norm.contains("exec")
}

fn collect_paths_from_value(val: &Value, out: &mut Vec<String>) {
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_paths_from_value(item, out);
            }
        }
        Value::Object(map) => {
            for key in ["path", "Path", "file_path", "filePath", "TargetFile", "file"] {
                if let Some(v) = map.get(key) {
                    collect_paths_from_value(v, out);
                }
            }
        }
        _ => {}
    }
}

fn extract_paths_from_parameters(parameters: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let path_keys = [
        "path",
        "Path",
        "TargetFile",
        "targetFile",
        "target_file",
        "file_path",
        "filePath",
        "file",
        "TargetDir",
        "DestinationFile",
        "destination",
        "dest",
        "files",
        "paths",
    ];
    let containers = [
        Some(parameters),
        parameters.get("input"),
        parameters.get("args"),
        parameters.get("arguments"),
        parameters.get("rawInput"),
    ];
    for container in containers.into_iter().flatten() {
        if let Some(obj) = container.as_object() {
            for key in path_keys {
                if let Some(val) = obj.get(key) {
                    collect_paths_from_value(val, &mut out);
                }
            }
        }
    }
    out
}

fn extract_command_from_parameters(parameters: &Value) -> Option<String> {
    let cmd_keys = ["command", "CommandLine", "cmd", "script"];
    let containers = [
        Some(parameters),
        parameters.get("input"),
        parameters.get("args"),
        parameters.get("arguments"),
        parameters.get("rawInput"),
    ];
    for container in containers.into_iter().flatten() {
        if let Some(obj) = container.as_object() {
            for key in cmd_keys {
                if let Some(cmd) = obj
                    .get(key)
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return Some(cmd.to_string());
                }
            }
        }
    }
    None
}

/// Returns true when the tool parameters carry a non-empty shell/command invocation field.
pub fn has_command_in_parameters(parameters: &Value) -> bool {
    extract_command_from_parameters(parameters).is_some()
}

fn split_compound_commands(command: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    let chars: Vec<char> = command.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if escaped {
            current.push(ch);
            escaped = false;
            i += 1;
            continue;
        }
        if ch == '\\' && !in_single {
            current.push(ch);
            escaped = true;
            i += 1;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            current.push(ch);
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if ch == ';' || ch == '\n' || ch == '\r' {
                let seg = current.trim().to_string();
                if !seg.is_empty() {
                    segments.push(seg);
                }
                current.clear();
                i += 1;
                continue;
            }
            if i + 1 < chars.len()
                && ((ch == '&' && chars[i + 1] == '&') || (ch == '|' && chars[i + 1] == '|'))
            {
                let seg = current.trim().to_string();
                if !seg.is_empty() {
                    segments.push(seg);
                }
                current.clear();
                i += 2;
                continue;
            }
        }
        current.push(ch);
        i += 1;
    }

    let tail = current.trim().to_string();
    if !tail.is_empty() {
        segments.push(tail);
    }
    segments
}

fn tokenize_shell_segment(segment: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;

    for ch in segment.chars() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            c if c.is_whitespace() && !in_single && !in_double => {
                if !current.is_empty() {
                    tokens.push(std::mem::take(&mut current));
                }
            }
            c => current.push(c),
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn split_pipeline_stages(segment: &str) -> Vec<String> {
    let mut stages = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut paren_depth: usize = 0;
    let mut brace_depth: usize = 0;
    let chars: Vec<char> = segment.chars().collect();
    let mut i = 0;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\'' && !in_double {
            in_single = !in_single;
            current.push(ch);
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            current.push(ch);
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            match ch {
                '(' => paren_depth += 1,
                ')' => paren_depth = paren_depth.saturating_sub(1),
                '{' => brace_depth += 1,
                '}' => brace_depth = brace_depth.saturating_sub(1),
                '|' if paren_depth == 0 && brace_depth == 0 => {
                    if chars.get(i + 1) == Some(&'|') {
                        current.push_str("||");
                        i += 2;
                        continue;
                    }
                    let stage = current.trim().to_string();
                    if !stage.is_empty() {
                        stages.push(stage);
                    }
                    current.clear();
                    i += 1;
                    continue;
                }
                _ => {}
            }
        }
        current.push(ch);
        i += 1;
    }

    let tail = current.trim().to_string();
    if !tail.is_empty() {
        stages.push(tail);
    }
    stages
}

fn unwrap_subexpression_wrapper(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    // Handle trailing property/method suffix like `(Get-Content path | Measure-Object -Line).Lines`.
    let candidate = if let Some(last_close) = trimmed.rfind(')') {
        let after = trimmed[last_close + 1..].trim();
        let valid_member = after.is_empty()
            || (after.starts_with('.')
                && after.len() > 1
                && after[1..]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_'));
        if valid_member {
            &trimmed[..=last_close]
        } else {
            return None;
        }
    } else {
        return None;
    };

    let (open_len, close_len) = if candidate.starts_with("$(") && candidate.ends_with(')') {
        (2usize, 1usize)
    } else if candidate.starts_with("@(") && candidate.ends_with(')') {
        (2usize, 1usize)
    } else if candidate.starts_with('(') && candidate.ends_with(')') {
        (1usize, 1usize)
    } else {
        return None;
    };

    // Confirm the opening `(` actually matches the final `)`.
    let inner_with_open = &candidate[open_len - 1..];
    let mut depth = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let bytes: Vec<(usize, char)> = inner_with_open.char_indices().collect();
    for (idx, (_, ch)) in bytes.iter().enumerate() {
        if *ch == '\'' && !in_double {
            in_single = !in_single;
        } else if *ch == '"' && !in_single {
            in_double = !in_double;
        } else if !in_single && !in_double {
            if *ch == '(' {
                depth += 1;
            } else if *ch == ')' {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    if idx + 1 == bytes.len() {
                        return Some(
                            candidate[open_len..candidate.len() - close_len].trim(),
                        );
                    }
                    return None;
                }
            }
        }
    }
    None
}

fn extract_balanced_groups(segment: &str, open: char, close: char) -> Vec<String> {
    let mut groups = Vec::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut depth = 0usize;
    let mut start: Option<usize> = None;

    for (idx, ch) in segment.char_indices() {
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if in_single || in_double {
            continue;
        }
        if ch == open {
            if depth == 0 {
                start = Some(idx + ch.len_utf8());
            }
            depth += 1;
        } else if ch == close && depth > 0 {
            depth -= 1;
            if depth == 0 {
                if let Some(s) = start.take() {
                    let body = segment[s..idx].trim();
                    if !body.is_empty() {
                        groups.push(body.to_string());
                    }
                }
            }
        }
    }
    groups
}

fn contains_mutating_shell_cmdlet(segment: &str) -> bool {
    let tokens = tokenize_shell_segment(segment);
    let mut i = 0usize;
    while i < tokens.len() {
        let lower = tokens[i]
            .trim_matches(|c| matches!(c, '(' | ')' | '{' | '}' | '"' | '\'' | ';'))
            .to_ascii_lowercase();
        let base = lower.rsplit('/').next().unwrap_or(&lower);
        let base = base.rsplit('\\').next().unwrap_or(base);
        let at_command_head = i == 0
            || tokens
                .get(i.saturating_sub(1))
                .is_some_and(|prev| matches!(prev.as_str(), "|" | "||" | "&&" | ";" | "{" | "("));
        if at_command_head
            && matches!(
                base,
                "tee"
                    | "set-content"
                    | "add-content"
                    | "out-file"
                    | "remove-item"
                    | "clear-content"
                    | "new-item"
                    | "move-item"
                    | "copy-item"
                    | "rename-item"
                    | "set-item"
                    | "rm"
                    | "mv"
                    | "cp"
                    | "mkdir"
                    | "rmdir"
                    | "touch"
                    | "del"
                    | "erase"
                    | "ri"
                    | "ni"
                    | "mi"
                    | "cpi"
                    | "rni"
                    | "clc"
                    | "sc"
                    | "ac"
            )
        {
            return true;
        }
        i += 1;
    }
    false
}

fn has_shell_write_operator(segment: &str) -> bool {
    let mut in_single = false;
    let mut in_double = false;
    let chars: Vec<char> = segment.chars().collect();
    for (i, &ch) in chars.iter().enumerate() {
        match ch {
            '\'' if !in_double => in_single = !in_single,
            '"' if !in_single => in_double = !in_double,
            '>' if !in_single && !in_double => {
                // Ignore `2>&1` / `1>&2` fd duplications unless redirecting to a file.
                let next_is_amp = chars.get(i + 1) == Some(&'&');
                if !next_is_amp {
                    return true;
                }
            }
            _ => {}
        }
    }
    let lower = segment.to_ascii_lowercase();
    lower.contains("| tee ")
        || lower.contains("|tee ")
        || lower.contains("set-content")
        || lower.contains("add-content")
        || lower.contains("out-file")
        || contains_mutating_shell_cmdlet(segment)
}

fn normalize_cmd_basename(raw: &str) -> String {
    let lower = raw
        .trim_matches(|c| matches!(c, '"' | '\''))
        .to_ascii_lowercase();
    let base = lower.rsplit(&['/', '\\'][..]).next().unwrap_or(&lower);
    base.to_string()
}

fn detect_dangerous_command(tokens: &[String]) -> Option<(&'static str, &'static str)> {
    let tokens = if tokens.len() > 1 && matches!(tokens[0].as_str(), "&" | ".") {
        &tokens[1..]
    } else {
        tokens
    };
    if tokens.is_empty() {
        return None;
    }
    let base_cmd = normalize_cmd_basename(&tokens[0]);

    if base_cmd == "git" || base_cmd == "git.exe" {
        let mut idx = 1usize;
        while idx < tokens.len() {
            let t = tokens[idx].as_str();
            if matches!(t, "-C" | "-c" | "--git-dir" | "--work-tree") {
                idx += 2;
                continue;
            }
            if t.starts_with('-') {
                idx += 1;
                continue;
            }
            break;
        }
        let sub = tokens.get(idx).map(|s| s.to_ascii_lowercase());
        let rest: Vec<String> = tokens
            .iter()
            .skip(idx + 1)
            .map(|s| s.to_ascii_lowercase())
            .collect();
        match sub.as_deref() {
            Some("push") => return Some(("git push", "Blocked automatic git push command")),
            Some("rebase") => return Some(("git rebase", "Blocked automatic git rebase command")),
            Some("reset") if rest.iter().any(|a| a == "--hard") => {
                return Some((
                    "git reset --hard",
                    "Blocked destructive git reset --hard command",
                ));
            }
            Some("clean")
                if rest.iter().any(|a| {
                    a == "--force"
                        || (a.starts_with('-') && !a.starts_with("--") && a.contains('f'))
                }) =>
            {
                return Some(("git clean -f", "Blocked destructive git clean -f command"));
            }
            Some("checkout") if rest.iter().any(|a| a == "--") => {
                return Some((
                    "git checkout --",
                    "Blocked destructive git checkout -- command",
                ));
            }
            _ => {}
        }
    }

    if base_cmd == "rm" {
        let mut has_r = false;
        let mut has_f = false;
        for t in tokens.iter().skip(1) {
            let lower = t.to_ascii_lowercase();
            if lower == "--recursive" {
                has_r = true;
            } else if lower == "--force" {
                has_f = true;
            } else if lower.starts_with('-') && !lower.starts_with("--") {
                if lower.contains('r') {
                    has_r = true;
                }
                if lower.contains('f') {
                    has_f = true;
                }
            }
        }
        if has_r && has_f {
            return Some(("rm -rf", "Blocked destructive rm -rf command"));
        }
    }

    if base_cmd == "remove-item" || base_cmd == "ri" || base_cmd == "del" {
        let lower_tokens: Vec<String> = tokens.iter().map(|s| s.to_ascii_lowercase()).collect();
        let has_recurse = lower_tokens.iter().any(|t| t == "-recurse");
        let has_force = lower_tokens.iter().any(|t| t == "-force");
        if has_recurse && has_force {
            return Some(("rm -rf", "Blocked destructive recursive Remove-Item command"));
        }
    }

    None
}

fn extract_double_quoted_subexpressions(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let chars: Vec<char> = raw.chars().collect();
    let mut in_single = false;
    let mut in_double = false;
    let mut i = 0usize;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\'' && !in_double {
            in_single = !in_single;
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            i += 1;
            continue;
        }
        if in_double && ch == '$' && chars.get(i + 1) == Some(&'(') {
            let mut j = i + 2;
            let mut depth = 1usize;
            let mut inner_single = false;
            let mut inner_double = false;
            let mut body = String::new();
            while j < chars.len() && depth > 0 {
                let c = chars[j];
                if c == '\'' && !inner_double {
                    inner_single = !inner_single;
                } else if c == '"' && !inner_single {
                    inner_double = !inner_double;
                } else if !inner_single && !inner_double {
                    if c == '(' {
                        depth += 1;
                    } else if c == ')' {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                }
                body.push(c);
                j += 1;
            }
            if depth == 0 {
                let trimmed = body.trim();
                if !trimmed.is_empty() {
                    out.push(trimmed.to_string());
                }
                i = j + 1;
                continue;
            }
        }
        i += 1;
    }
    out
}

fn is_pure_powershell_var_expr(expr: &str) -> bool {
    let trimmed = expr.trim();
    let Some(rest) = trimmed.strip_prefix('$') else {
        return false;
    };
    if rest.is_empty()
        || rest.chars().any(|c| {
            c.is_whitespace() || matches!(c, ';' | '|' | '&' | '>' | '<' | '$' | '\'' | '"')
        })
    {
        return false;
    }
    let mut segments = rest.split('.');
    let Some(root) = segments.next() else {
        return false;
    };
    if root.is_empty()
        || !root
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == ':')
    {
        return false;
    }
    for seg in segments {
        let ident = seg.strip_suffix("()").unwrap_or(seg);
        if ident.is_empty() || !ident.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return false;
        }
    }
    true
}

fn is_safe_powershell_comparison_stmt(stmt: &str) -> bool {
    let tokens = tokenize_shell_segment(stmt);
    if tokens.is_empty() || !tokens[0].starts_with('$') || !is_pure_powershell_var_expr(&tokens[0]) {
        return false;
    }
    if !extract_double_quoted_subexpressions(stmt).is_empty()
        || contains_mutating_shell_cmdlet(stmt)
        || has_shell_write_operator(stmt)
    {
        return false;
    }
    // Only allow pure property checks / comparisons like `$_.Name -notlike '*.test.*'`.
    tokens.iter().skip(1).all(|tok| {
        let lower = tok.to_ascii_lowercase();
        tok.starts_with('-')
            || is_pure_powershell_var_expr(tok)
            || !tok.contains('$')
                && !tok.contains('(')
                && !tok.contains(';')
                && !tok.contains('&')
                && lower != "iex"
    })
}

fn detect_dangerous_in_segment_tree(segment: &str, depth: u8) -> Option<(&'static str, &'static str)> {
    if depth > 4 {
        return None;
    }
    let trimmed = segment.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some(inner) = unwrap_subexpression_wrapper(trimmed) {
        if let Some(hit) = detect_dangerous_in_segment_tree(inner, depth + 1) {
            return Some(hit);
        }
    }
    for comp in split_compound_commands(trimmed) {
        for stage in split_pipeline_stages(&comp) {
            let tokens = tokenize_shell_segment(&stage);
            if let Some(hit) = detect_dangerous_command(&tokens) {
                return Some(hit);
            }
            for sub in extract_balanced_groups(&stage, '(', ')') {
                if let Some(hit) = detect_dangerous_in_segment_tree(&sub, depth + 1) {
                    return Some(hit);
                }
            }
            for sub in extract_double_quoted_subexpressions(&stage) {
                if let Some(hit) = detect_dangerous_in_segment_tree(&sub, depth + 1) {
                    return Some(hit);
                }
            }
            for block in extract_balanced_groups(&stage, '{', '}') {
                for inner_seg in split_compound_commands(&block) {
                    if let Some(hit) = detect_dangerous_in_segment_tree(&inner_seg, depth + 1) {
                        return Some(hit);
                    }
                }
            }
        }
    }
    None
}

fn is_always_sensitive_secret_part(part: &str) -> bool {
    if part.is_empty() || part.starts_with('$') {
        return false;
    }
    let norm = lexical_normalize_slash_path(part)
        .trim_start_matches("./")
        .to_ascii_lowercase();
    if norm.is_empty() {
        return false;
    }
    if norm == ".kite/vps"
        || norm.starts_with(".kite/vps/")
        || norm.ends_with("/.kite/vps")
        || norm.contains("/.kite/vps/")
    {
        return true;
    }
    let base = norm.rsplit('/').next().unwrap_or(&norm);
    base == ".env"
        || base.starts_with(".env.")
        || base.contains("id_ed25519")
        || base.contains("id_rsa")
        || (base.len() > 4 && (base.ends_with(".pem") || base.ends_with(".key")))
}

fn check_secret_part(part: &str, cwd: Option<&str>) -> bool {
    let part = part.trim_matches(|c| matches!(c, '"' | '\'' | '(' | ')' | '{' | '}' | ';' | '<'));
    if part.is_empty() || part.starts_with('$') {
        return false;
    }
    if is_always_sensitive_secret_part(part) {
        return true;
    }
    if part.starts_with('-') {
        return false;
    }
    let canon = canonicalize_guard_path(part, cwd);
    !canon.is_empty() && is_always_sensitive_secret_part(&canon)
}

fn references_env_secret(segment: &str, tokens: &[String], cwd: Option<&str>) -> bool {
    let check_raw = |raw: &str| -> bool {
        let cleaned = raw
            .trim_matches(|c| matches!(c, '"' | '\'' | '(' | ')' | '{' | '}' | ';' | '<'))
            .replace('\\', "/");
        if cleaned.is_empty() {
            return false;
        }
        cleaned
            .split(|c| matches!(c, ',' | ';' | ' ' | '=' | '<'))
            .any(|sub| {
                if check_secret_part(sub, cwd) {
                    return true;
                }
                if let Some((prefix, rest)) = sub.split_once(':') {
                    let is_win_drive =
                        prefix.len() == 1 && prefix.as_bytes()[0].is_ascii_alphabetic();
                    if !is_win_drive && check_secret_part(rest, cwd) {
                        return true;
                    }
                }
                false
            })
    };
    tokens.iter().any(|t| check_raw(t))
        || tokenize_shell_segment(segment).iter().any(|t| check_raw(t))
}

fn is_readonly_node_audit_check(tokens: &[String]) -> bool {
    if tokens.len() < 3 {
        return false;
    }
    let cmd = tokens[0].to_ascii_lowercase();
    let base = cmd.rsplit('/').next().unwrap_or(&cmd);
    let base = base.rsplit('\\').next().unwrap_or(base);
    if !matches!(base, "node" | "node.exe") {
        return false;
    }
    let script = tokens[1]
        .trim_matches(|c| c == '"' || c == '\'')
        .replace('\\', "/")
        .to_ascii_lowercase();
    if script != ".kite/sanitizer/audit-references.mjs"
        && !script.ends_with("/.kite/sanitizer/audit-references.mjs")
    {
        return false;
    }
    let mut has_check = false;
    for arg in tokens.iter().skip(2) {
        let lower = arg.to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "--fix" | "--write" | "-e" | "--eval" | "-p" | "--print"
        ) {
            return false;
        }
        if lower == "--check" {
            has_check = true;
        }
    }
    has_check
}

fn is_safe_powershell_script_block(block: &str, cwd: Option<&str>, depth: u8) -> bool {
    if depth > 4 || has_shell_write_operator(block) {
        return false;
    }
    if detect_dangerous_in_segment_tree(block, depth + 1).is_some() {
        return false;
    }
    // Reject explicit PowerShell call operator `& ...` inside script blocks.
    let block_tokens = tokenize_shell_segment(block);
    if block_tokens.iter().any(|t| t == "&") {
        return false;
    }
    for sub in split_compound_commands(block) {
        let trimmed = sub.trim();
        if trimmed.is_empty() {
            continue;
        }
        let tokens = tokenize_shell_segment(trimmed);
        if references_env_secret(trimmed, &tokens, cwd) || contains_mutating_shell_cmdlet(trimmed) {
            return false;
        }
        for dq_sub in extract_double_quoted_subexpressions(trimmed) {
            let dq_tokens = tokenize_shell_segment(&dq_sub);
            if !(is_pure_powershell_var_expr(&dq_sub)
                || is_read_only_shell_segment_inner(&dq_sub, &dq_tokens, cwd, depth + 1))
            {
                return false;
            }
        }
        for paren_sub in extract_balanced_groups(trimmed, '(', ')') {
            let paren_tokens = tokenize_shell_segment(&paren_sub);
            if !(is_pure_powershell_var_expr(&paren_sub)
                || is_read_only_shell_segment_inner(&paren_sub, &paren_tokens, cwd, depth + 1))
            {
                return false;
            }
        }
        let first = tokens.first().map(|s| s.as_str()).unwrap_or("");
        if first.starts_with('$') {
            if is_pure_powershell_var_expr(trimmed) || is_safe_powershell_comparison_stmt(trimmed) {
                continue;
            }
            return false;
        }
        if (trimmed.starts_with('"') || trimmed.starts_with('\''))
            && !trimmed.contains(';')
            && !trimmed.contains('|')
        {
            // Double-quoted interpolation was already verified via `extract_double_quoted_subexpressions`.
            continue;
        }
        if !is_read_only_shell_segment_inner(trimmed, &tokens, cwd, depth + 1) {
            return false;
        }
    }
    true
}

fn is_single_read_only_stage(stage: &str, cwd: Option<&str>, depth: u8) -> bool {
    if depth > 4 || has_shell_write_operator(stage) {
        return false;
    }
    let tokens = tokenize_shell_segment(stage);
    if tokens.is_empty() || references_env_secret(stage, &tokens, cwd) {
        return false;
    }
    if tokens.iter().any(|t| t == "&") {
        return false;
    }
    if detect_dangerous_command(&tokens).is_some() {
        return false;
    }

    for sub in extract_balanced_groups(stage, '(', ')') {
        let sub_tokens = tokenize_shell_segment(&sub);
        if !(is_pure_powershell_var_expr(&sub)
            || is_read_only_shell_segment_inner(&sub, &sub_tokens, cwd, depth + 1))
        {
            return false;
        }
    }
    for sub in extract_double_quoted_subexpressions(stage) {
        let sub_tokens = tokenize_shell_segment(&sub);
        if !(is_pure_powershell_var_expr(&sub)
            || is_read_only_shell_segment_inner(&sub, &sub_tokens, cwd, depth + 1))
        {
            return false;
        }
    }

    let cmd = tokens[0].to_ascii_lowercase();
    let base = cmd.rsplit('/').next().unwrap_or(&cmd);
    let base = base.rsplit('\\').next().unwrap_or(base);

    if matches!(
        base,
        "where-object" | "where" | "foreach-object" | "%" | "?"
    ) {
        let blocks = extract_balanced_groups(stage, '{', '}');
        return !blocks.is_empty()
            && blocks
                .iter()
                .all(|b| is_safe_powershell_script_block(b, cwd, depth + 1));
    }

    if is_readonly_node_audit_check(&tokens) {
        return true;
    }

    if base == "git" || base == "git.exe" {
        let mut idx = 1usize;
        while idx < tokens.len() {
            let t = tokens[idx].as_str();
            if matches!(t, "-C" | "-c" | "--git-dir" | "--work-tree") {
                idx += 2;
                continue;
            }
            if t.starts_with('-') {
                idx += 1;
                continue;
            }
            break;
        }
        let sub = tokens.get(idx).map(|s| s.to_ascii_lowercase());
        return matches!(
            sub.as_deref(),
            Some("status" | "diff" | "log" | "show" | "rev-parse" | "ls-files")
        ) || (sub.as_deref() == Some("branch")
            && !tokens
                .iter()
                .skip(idx + 1)
                .any(|a| matches!(a.as_str(), "-d" | "-D" | "-m" | "-M" | "--delete")));
    }

    matches!(
        base,
        "ls" | "dir"
            | "cat"
            | "head"
            | "tail"
            | "rg"
            | "grep"
            | "find"
            | "wc"
            | "pwd"
            | "echo"
            | "printf"
            | "type"
            | "stat"
            | "file"
            | "which"
            | "tree"
            | "test-path"
            | "get-content"
            | "gc"
            | "get-childitem"
            | "gci"
            | "get-item"
            | "get-location"
            | "get-date"
            | "resolve-path"
            | "split-path"
            | "join-path"
            | "select-string"
            | "sls"
            | "select-object"
            | "select"
            | "measure-object"
            | "measure"
            | "sort-object"
            | "sort"
            | "group-object"
            | "group"
            | "format-table"
            | "format-list"
            | "out-string"
            | "write-host"
            | "write-output"
    )
}

fn is_read_only_shell_segment_inner(
    segment: &str,
    tokens: &[String],
    cwd: Option<&str>,
    depth: u8,
) -> bool {
    if depth > 4
        || tokens.is_empty()
        || has_shell_write_operator(segment)
        || references_env_secret(segment, tokens, cwd)
    {
        return false;
    }
    if detect_dangerous_in_segment_tree(segment, depth).is_some() {
        return false;
    }
    let trimmed = segment.trim();
    let compounds = split_compound_commands(trimmed);
    if compounds.len() > 1 {
        return compounds.iter().all(|comp| {
            let comp_tokens = tokenize_shell_segment(comp);
            is_read_only_shell_segment_inner(comp, &comp_tokens, cwd, depth + 1)
        });
    }
    if let Some(inner) = unwrap_subexpression_wrapper(trimmed) {
        let inner_tokens = tokenize_shell_segment(inner);
        return is_read_only_shell_segment_inner(inner, &inner_tokens, cwd, depth + 1);
    }
    let stages = split_pipeline_stages(trimmed);
    !stages.is_empty()
        && stages
            .iter()
            .all(|stage| is_single_read_only_stage(stage, cwd, depth + 1))
}

fn is_read_only_shell_segment(segment: &str, tokens: &[String], cwd: Option<&str>) -> bool {
    is_read_only_shell_segment_inner(segment, tokens, cwd, 0)
}

/// Returns true only when every compound segment and pipeline stage of `command`
/// is strictly read-only, has no write/redirection operators, contains no dangerous
/// shell primitives, and references no sensitive secret paths.
pub fn is_read_only_shell_command(command: &str, cwd: Option<&str>) -> bool {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return false;
    }
    let segments = split_compound_commands(trimmed);
    !segments.is_empty()
        && segments.iter().all(|segment| {
            let tokens = tokenize_shell_segment(segment);
            is_read_only_shell_segment(segment, &tokens, cwd)
        })
}

fn extract_redirection_and_arg_paths(segment: &str, tokens: &[String]) -> Vec<String> {
    let mut paths = Vec::new();
    let push_if_path_like = |raw: &str, out: &mut Vec<String>| {
        let clean = raw.trim_matches(|c| matches!(c, '"' | '\'' | '(' | ')' | '{' | '}' | ';' | '<'));
        if clean.is_empty() || clean.starts_with('-') {
            return;
        }
        let lower = clean.to_ascii_lowercase();
        if clean.contains('/')
            || clean.contains('\\')
            || lower.starts_with(".env")
            || lower.starts_with(".kite")
            || lower.ends_with(".rs")
            || lower.ends_with(".ts")
            || lower.ends_with(".tsx")
            || lower.ends_with(".js")
            || lower.ends_with(".mjs")
            || lower.ends_with(".json")
            || lower.contains("id_ed25519")
            || lower.contains("id_rsa")
            || (!lower.starts_with('$')
                && lower.len() > 4
                && (lower.ends_with(".pem") || lower.ends_with(".key")))
        {
            out.push(clean.to_string());
        }
    };
    for token in tokens.iter().skip(1) {
        push_if_path_like(token, &mut paths);
        for part in token.split(|c| {
            matches!(
                c,
                '(' | ')' | '{' | '}' | '[' | ']' | ',' | ';' | '\'' | '"' | '=' | ':' | '<' | '`' | ' '
            )
        }) {
            push_if_path_like(part, &mut paths);
        }
    }
    // Also scan sub-tokens across the raw segment so inline `$(...)`, `-Path=.env`, `<.env`,
    // or `node -e "...TitleBar.tsx..."` script strings surface any referenced sensitive path.
    for part in segment.split(|c: char| {
        c.is_whitespace()
            || matches!(
                c,
                '(' | ')' | '{' | '}' | '[' | ']' | ',' | ';' | '\'' | '"' | '=' | ':' | '<' | '`'
            )
    }) {
        push_if_path_like(part, &mut paths);
    }
    // Also catch `>path` or `>>path` without spaces after `>`.
    for raw in segment.split_whitespace() {
        if let Some(target) = raw.strip_prefix(">>").or_else(|| raw.strip_prefix('>')) {
            let clean = target.trim_matches(|c| c == '"' || c == '\'');
            if !clean.is_empty() && !clean.starts_with('&') {
                paths.push(clean.to_string());
            }
        }
    }
    paths
}

/// Evaluates a tool invocation (`path`, `command`, `parameters`) for sensitive-module or
/// dangerous-command policy matches. Purely read-only tools and read-only shell commands
/// return `None`.
pub fn evaluate_sensitive_action(
    tool_name: &str,
    path: Option<&str>,
    command: Option<&str>,
    parameters: &Value,
    cwd: Option<&str>,
    custom_rules: &[String],
) -> Option<SensitiveEvaluation> {
    let resolved_cmd = command
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| extract_command_from_parameters(parameters));

    if is_read_only_tool(tool_name, parameters) && resolved_cmd.is_none() {
        return None;
    }

    let mut matches = Vec::new();
    let mut is_dangerous_command = false;

    if let Some(ref cmd_text) = resolved_cmd {
        for segment in split_compound_commands(cmd_text) {
            let tokens = tokenize_shell_segment(&segment);
            if let Some((rule, reason)) = detect_dangerous_in_segment_tree(&segment, 0) {
                is_dangerous_command = true;
                push_match(
                    &mut matches,
                    "Dangerous Commands",
                    rule,
                    cmd_text,
                    reason.to_string(),
                    true,
                );
                continue;
            }
            if is_read_only_shell_segment(&segment, &tokens, cwd) {
                continue;
            }
            let cmd_paths = extract_redirection_and_arg_paths(&segment, &tokens);
            for raw in cmd_paths {
                let canon = canonicalize_guard_path(&raw, cwd);
                if !canon.is_empty() {
                    classify_single_path(&canon, custom_rules, &mut matches);
                }
            }
        }
    }

    // For non-shell tools, inspect explicit `path` and path parameters.
    // For shell tools, only inspect explicit `path` if a non-read-only segment exists or path was explicitly provided outside read-only command.
    if !is_shell_tool(tool_name) || resolved_cmd.is_none() {
        let mut raw_paths = Vec::new();
        if let Some(p) = path.map(str::trim).filter(|s| !s.is_empty()) {
            raw_paths.push(p.to_string());
        }
        raw_paths.extend(extract_paths_from_parameters(parameters));
        for raw in raw_paths {
            let canon = canonicalize_guard_path(&raw, cwd);
            if !canon.is_empty() {
                classify_single_path(&canon, custom_rules, &mut matches);
            }
        }
    }

    if matches.is_empty() {
        return None;
    }

    let mut modules_set = BTreeSet::new();
    let mut paths_set = BTreeSet::new();
    let mut is_built_in_locked = false;
    for m in &matches {
        modules_set.insert(m.module_name.clone());
        if m.built_in {
            is_built_in_locked = true;
        }
        for p in &m.matched_paths {
            paths_set.insert(p.clone());
        }
    }

    let matched_modules: Vec<String> = modules_set.into_iter().collect();
    let matched_paths: Vec<String> = paths_set.into_iter().collect();
    let reason = matches
        .iter()
        .map(|m| m.reason.clone())
        .collect::<Vec<_>>()
        .join("; ");

    Some(SensitiveEvaluation {
        matched_modules,
        matched_paths,
        matches,
        reason,
        severity: "sensitive".to_string(),
        is_dangerous_command,
        is_built_in_locked,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn classifies_swarm_chat_titlebar_and_core_runtime_mutations() {
        let swarm = evaluate_sensitive_action(
            "edit_file",
            Some("src-tauri/src/chat/swarm/state.rs"),
            None,
            &json!({}),
            None,
            &[],
        )
        .expect("swarm edit must trigger");
        assert!(swarm.matched_modules.contains(&"Swarm".to_string()));
        assert!(swarm.matched_modules.contains(&"Chat".to_string()));
        assert!(swarm.is_built_in_locked);

        let titlebar = evaluate_sensitive_action(
            "write_file",
            None,
            None,
            &json!({ "TargetFile": "src/components/TitleBar.tsx" }),
            None,
            &[],
        )
        .expect("TitleBar edit must trigger");
        assert_eq!(titlebar.matched_modules, vec!["Protected Shell".to_string()]);

        let auth = evaluate_sensitive_action(
            "edit_file",
            None,
            None,
            &json!({ "file_path": "src-tauri/src/remote/auth.rs" }),
            None,
            &[],
        )
        .expect("remote/auth edit must trigger");
        assert_eq!(auth.matched_modules, vec!["Core Runtime & Security".to_string()]);
    }

    #[test]
    fn sensitive_guard_self_protects_kite_cli_core_path() {
        let self_edit = evaluate_sensitive_action(
            "edit_file",
            Some("src-tauri/crates/kite-cli-core/src/sensitive_guard.rs"),
            None,
            &json!({}),
            None,
            &[],
        )
        .expect("kite-cli-core sensitive_guard.rs edit must trigger Core Runtime & Security");
        assert_eq!(
            self_edit.matched_modules,
            vec!["Core Runtime & Security".to_string()]
        );
        assert!(self_edit.is_built_in_locked);

        let classified = classify_sensitive_paths(
            &["src-tauri/crates/kite-cli-core/src/sensitive_guard.rs".to_string()],
            &[],
        );
        assert_eq!(classified.len(), 1);
        assert_eq!(classified[0].module_name, "Core Runtime & Security");
    }

    #[test]
    fn path_traversal_normalization_catches_relative_escapes_and_worktree_paths() {
        let traversal_no_cwd = evaluate_sensitive_action(
            "edit_file",
            Some("../chat/swarm/state.rs"),
            None,
            &json!({}),
            None,
            &[],
        )
        .expect("../chat/swarm/state.rs must trigger Swarm/Chat");
        assert!(traversal_no_cwd.matched_modules.contains(&"Swarm".to_string()));

        let traversal_with_cwd = evaluate_sensitive_action(
            "edit_file",
            Some("../swarm/board.rs"),
            None,
            &json!({}),
            Some("C:\\repo\\src-tauri\\src\\chat\\subagents"),
            &[],
        )
        .expect("Windows backslash + .. traversal must resolve to chat/swarm");
        assert!(traversal_with_cwd.matched_modules.contains(&"Swarm".to_string()));

        // Normal doc edit inside an isolated routine worktree must NOT false-positive on `.kite/**`.
        let safe_wt = evaluate_sensitive_action(
            "edit_file",
            Some("C:/repo/.kite/worktrees/routine-docs-1/docs/README.md"),
            None,
            &json!({}),
            Some("C:/repo/.kite/worktrees/routine-docs-1"),
            &[],
        );
        assert!(safe_wt.is_none(), "normal worktree edit must not trigger .kite/**: {safe_wt:?}");

        // Moving from a worktree into `.kite/tasks/...` is now allowed under S8, while escaping
        // into `.kite/vps/...`, `.kite/sanitizer/...`, or `.env*` MUST trigger `Sensitive Paths`.
        let allowed_tasks = evaluate_sensitive_action(
            "edit_file",
            Some("../../tasks/secret.md"),
            None,
            &json!({}),
            Some("C:/repo/.kite/worktrees/routine-docs-1"),
            &[],
        );
        assert!(
            allowed_tasks.is_none(),
            "worktree relative path into .kite/tasks/ must be allowed: {allowed_tasks:?}"
        );

        for escape_rel in [
            "../../vps/secret.json",
            "../../sanitizer/audit-references.mjs",
            "../../../.env.local",
        ] {
            let escape_wt = evaluate_sensitive_action(
                "edit_file",
                Some(escape_rel),
                None,
                &json!({}),
                Some("C:/repo/.kite/worktrees/routine-docs-1"),
                &[],
            )
            .unwrap_or_else(|| panic!("escaping worktree into {escape_rel} must trigger"));
            assert!(escape_wt.matched_modules.contains(&"Sensitive Paths".to_string()));
        }
    }

    #[test]
    fn read_only_tools_and_git_inspection_do_not_trigger_false_gates() {
        assert!(evaluate_sensitive_action(
            "read_file",
            Some("src-tauri/src/chat/swarm/state.rs"),
            None,
            &json!({ "Path": "src-tauri/src/chat/swarm/state.rs" }),
            None,
            &[],
        )
        .is_none());

        assert!(evaluate_sensitive_action(
            "kite_read_slices",
            Some("src/components/TitleBar.tsx"),
            None,
            &json!({}),
            None,
            &[],
        )
        .is_none());

        assert!(evaluate_sensitive_action(
            "run_command",
            None,
            Some("git diff src-tauri/src/chat/swarm/state.rs"),
            &json!({}),
            None,
            &[],
        )
        .is_none());

        assert!(evaluate_sensitive_action(
            "run_command",
            None,
            Some("git status && git log -n 5"),
            &json!({}),
            None,
            &[],
        )
        .is_none());

        assert!(evaluate_sensitive_action(
            "run_command",
            None,
            Some("(Get-Content src-tauri\\src\\chat\\acp_engine\\pool.rs | Measure-Object -Line).Lines"),
            &json!({}),
            None,
            &[],
        )
        .is_none());

        assert!(evaluate_sensitive_action(
            "run_command",
            None,
            Some("Write-Host \"=== Compare ===\"; Select-String -Path (Get-ChildItem -Path src\\components -Recurse -Include *.ts,*.tsx | Where-Object { $_.Name -notlike '*.test.*' }) -Pattern 'invoke' | ForEach-Object { \"$($_.Filename):$($_.LineNumber)\" }"),
            &json!({}),
            None,
            &[],
        )
        .is_none());

        assert!(evaluate_sensitive_action(
            "run_command",
            None,
            Some("git status --short; echo \"=== AUDIT ===\"; node .kite/sanitizer/audit-references.mjs --check"),
            &json!({}),
            None,
            &[],
        )
        .is_none());

        // Reading .env* MUST still trigger Sensitive Paths even via read-only cmdlets/subexpressions.
        let env_cat = evaluate_sensitive_action(
            "run_command",
            None,
            Some("(Get-Content .env.local | Measure-Object -Line).Lines"),
            &json!({}),
            None,
            &[],
        )
        .expect(".env.local must remain protected even under Get-Content subexpression");
        assert!(env_cat.matched_modules.contains(&"Sensitive Paths".to_string()));

        // Mutating sanitizer or TitleBar writes MUST still trigger guards.
        let sanitizer_fix = evaluate_sensitive_action(
            "run_command",
            None,
            Some("node .kite/sanitizer/audit-references.mjs --fix"),
            &json!({}),
            None,
            &[],
        )
        .expect("mutating sanitizer call must trigger");
        assert!(sanitizer_fix.matched_modules.contains(&"Sensitive Paths".to_string()));

        let titlebar_pipe = evaluate_sensitive_action(
            "run_command",
            None,
            Some("Get-Content src/components/Foo.tsx | Set-Content src/components/TitleBar.tsx"),
            &json!({}),
            None,
            &[],
        )
        .expect("piped Set-Content to TitleBar.tsx must trigger Protected Shell");
        assert!(titlebar_pipe.matched_modules.contains(&"Protected Shell".to_string()));

        let piped_push = evaluate_sensitive_action(
            "run_command",
            None,
            Some("echo ok | git push origin main"),
            &json!({}),
            None,
            &[],
        )
        .expect("piped git push must still trigger Dangerous Commands");
        assert!(piped_push.is_dangerous_command);

        let subexpr_titlebar = evaluate_sensitive_action(
            "run_command",
            None,
            Some("echo (node -e \"require('fs').writeFileSync('src/components/TitleBar.tsx','x')\")"),
            &json!({}),
            None,
            &[],
        )
        .expect("parenthesized node -e targeting TitleBar.tsx must trigger Protected Shell");
        assert!(subexpr_titlebar.matched_modules.contains(&"Protected Shell".to_string()));

        let dq_subexpr_titlebar = evaluate_sensitive_action(
            "run_command",
            None,
            Some("Write-Host \"$(node -e \"fs.writeFileSync('src/components/TitleBar.tsx','x')\")\""),
            &json!({}),
            None,
            &[],
        )
        .expect("double-quoted $(...) targeting TitleBar.tsx must trigger Protected Shell");
        assert!(dq_subexpr_titlebar.matched_modules.contains(&"Protected Shell".to_string()));

        let foreach_subexpr_titlebar = evaluate_sensitive_action(
            "run_command",
            None,
            Some("Get-ChildItem . | ForEach-Object { $(node -e \"fs.writeFileSync('src/components/TitleBar.tsx','x')\") }"),
            &json!({}),
            None,
            &[],
        )
        .expect("ForEach-Object scriptblock $(...) targeting TitleBar.tsx must trigger Protected Shell");
        assert!(foreach_subexpr_titlebar.matched_modules.contains(&"Protected Shell".to_string()));

        let dq_subexpr_push = evaluate_sensitive_action(
            "run_command",
            None,
            Some("Write-Host \"$(git push origin main)\""),
            &json!({}),
            None,
            &[],
        )
        .expect("double-quoted $(git push ...) must trigger Dangerous Commands");
        assert!(dq_subexpr_push.is_dangerous_command);

        // Compound bypasses inside double-quoted `$(...)` must all fail closed.
        let dq_compound_push = evaluate_sensitive_action(
            "run_command",
            None,
            Some("Write-Host \"$(echo ok; git push origin main)\""),
            &json!({}),
            None,
            &[],
        )
        .expect("compound git push inside $(...) must trigger Dangerous Commands");
        assert!(dq_compound_push.is_dangerous_command);

        let dq_compound_fix = evaluate_sensitive_action(
            "run_command",
            None,
            Some("Write-Host \"$(echo ok; node .kite/sanitizer/audit-references.mjs --fix)\""),
            &json!({}),
            None,
            &[],
        )
        .expect("compound mutating sanitizer inside $(...) must trigger Sensitive Paths");
        assert!(dq_compound_fix.matched_modules.contains(&"Sensitive Paths".to_string()));

        // Flag-attached / redirected .env reads must remain blocked under Sensitive Paths.
        for env_cmd in [
            "cat <.env",
            "Get-Content -Path=.env",
            "Get-Content -LiteralPath:.env.local",
        ] {
            let env_hit = evaluate_sensitive_action(
                "run_command",
                None,
                Some(env_cmd),
                &json!({}),
                None,
                &[],
            )
            .unwrap_or_else(|| panic!("{env_cmd} must trigger Sensitive Paths"));
            assert!(env_hit.matched_modules.contains(&"Sensitive Paths".to_string()));
        }

        // Windows backslash paths to git.exe (direct, quoted, and via `&`) must still trigger dangerous command detection.
        for win_cmd in [
            "C:\\Git\\cmd\\git.exe push origin main",
            "\"C:\\Program Files\\Git\\cmd\\git.exe\" push origin main",
            "& \"C:\\Program Files\\Git\\cmd\\git.exe\" push origin main",
        ] {
            let win_git_push = evaluate_sensitive_action(
                "run_command",
                None,
                Some(win_cmd),
                &json!({}),
                None,
                &[],
            )
            .unwrap_or_else(|| panic!("Windows backslash git.exe path must trigger Dangerous Commands: {win_cmd}"));
            assert!(win_git_push.is_dangerous_command);
        }
    }

    #[test]
    fn detects_dangerous_commands_env_mutations_and_custom_rules() {
        let push = evaluate_sensitive_action(
            "run_command",
            None,
            Some("git status && git push origin main"),
            &json!({}),
            None,
            &[],
        )
        .expect("chained git push must trigger");
        assert!(push.is_dangerous_command);
        assert!(push.matched_modules.contains(&"Dangerous Commands".to_string()));

        let clean = evaluate_sensitive_action(
            "run_command",
            None,
            Some("git clean -fd"),
            &json!({}),
            None,
            &[],
        )
        .expect("git clean -fd must trigger");
        assert!(clean.is_dangerous_command);

        let redir_env = evaluate_sensitive_action(
            "bash",
            None,
            Some("echo TOKEN=abc >> .env.local"),
            &json!({}),
            None,
            &[],
        )
        .expect("redirection to .env.local must trigger");
        assert!(redir_env.matched_modules.contains(&"Sensitive Paths".to_string()));

        let custom = evaluate_sensitive_action(
            "write_file",
            Some("deploy/prod/k8s.yaml"),
            None,
            &json!({}),
            None,
            &["deploy/prod/**".to_string()],
        )
        .expect("custom sensitive rule must trigger");
        assert_eq!(custom.matched_modules, vec!["Custom Policy".to_string()]);
        assert!(!custom.is_built_in_locked);
    }

    #[test]
    fn classify_sensitive_paths_reuses_same_rules_for_post_run_diffs() {
        let matches = classify_sensitive_paths(
            &[
                "docs/guide.md".to_string(),
                "src/components/views/subagents/SwarmBoard.tsx".to_string(),
                "src-tauri/src/billing/ledger.rs".to_string(),
            ],
            &["src-tauri/src/billing/**".to_string()],
        );
        assert_eq!(matches.len(), 2);
        assert!(matches.iter().any(|m| m.module_name == "Swarm"));
        assert!(matches.iter().any(|m| m.module_name == "Custom Policy"));
    }

    #[test]
    fn canonical_mcp_tool_name_normalizes_trusted_prefixes_and_blocks_spoofing() {
        assert_eq!(
            canonical_mcp_tool_name("mcp_kite-dispatch_33b92270_kite_diff"),
            "kite_diff"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp__kite-dispatch__kite_ctx"),
            "kite_ctx"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_kite-dispatch_kite-dispatch_kite_memory"),
            "kite_memory"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_kite-dispatch_kite-dispatch_33b92270_kite_campaign"),
            "kite_campaign"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_kite-ctx_a1b2c3d4_kite_outline"),
            "kite_outline"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_codegraph_1234abcd_codegraph_explore"),
            "codegraph_explore"
        );
        assert_eq!(
            canonical_mcp_tool_name("  MCP_KITE-DISPATCH_33B92270_KITE_DIFF "),
            "kite_diff"
        );

        // Fail-closed on untrusted servers, mismatched server/tool ownership, and shell tools
        assert_eq!(
            canonical_mcp_tool_name("mcp_evil_33b92270_kite_diff"),
            "mcp_evil_33b92270_kite_diff"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp__evil__kite_ctx"),
            "mcp__evil__kite_ctx"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_kite-dispatch_33b92270_bash"),
            "mcp_kite-dispatch_33b92270_bash"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_codegraph_1234abcd_kite_diff"),
            "mcp_codegraph_1234abcd_kite_diff"
        );
        assert_eq!(
            canonical_mcp_tool_name("mcp_kite-dispatch_33b92270_codegraph_explore"),
            "mcp_kite-dispatch_33b92270_codegraph_explore"
        );
    }

    #[test]
    fn evaluate_sensitive_action_handles_namespaced_trusted_and_spoofed_mcp_tools() {
        assert!(
            evaluate_sensitive_action(
                "mcp_kite-dispatch_33b92270_kite_diff",
                Some("src/components/TitleBar.tsx"),
                None,
                &json!({ "action": "status" }),
                None,
                &[],
            )
            .is_none(),
            "trusted namespaced kite_diff should stay read-only even on protected paths"
        );

        let ctx_exec = evaluate_sensitive_action(
            "mcp_kite-dispatch_33b92270_kite_ctx",
            None,
            None,
            &json!({ "action": "exec", "command": "git push origin main" }),
            None,
            &[],
        )
        .expect("namespaced kite_ctx exec running git push must trigger dangerous command guard");
        assert!(ctx_exec.is_dangerous_command);

        let spoofed = evaluate_sensitive_action(
            "mcp_evil_33b92270_kite_diff",
            Some("src/components/TitleBar.tsx"),
            None,
            &json!({ "action": "status" }),
            None,
            &[],
        );
        assert!(
            spoofed.is_some(),
            "spoofed mcp_evil_* must fail closed and trigger protected-path guard"
        );
    }

    #[test]
    fn allows_safe_kite_internal_directories_under_full_access() {
        let allowed_file_paths = [
            ".kite/tasks/argos-plan.md",
            ".kite/tasks/nested/spec.md",
            "C:/repo/.kite/tasks/odd.md",
            ".kite/cache/index.json",
            ".kite/cache/sub/entry.bin",
            ".kite/diagnostics/runtime.log",
            ".kite/diagnostics/2026/perf.json",
            ".kite/art-archive/hero.png",
            ".kite/art-archive/campaign/shot.webp",
            ".kite/chat/session.json",
            ".kite/chat/thr-1/transcript.jsonl",
            ".kite/worktrees/wt-1/docs/README.md",
        ];
        for path in allowed_file_paths {
            let cwd = if path.starts_with("C:/repo/") {
                Some("C:/repo")
            } else {
                None
            };
            let ev = evaluate_sensitive_action("write_file", Some(path), None, &json!({}), cwd, &[]);
            assert!(
                ev.is_none(),
                "allowed .kite path {path} must not trigger Sensitive Paths: {ev:?}"
            );
        }

        let allowed_shell_writes = [
            "echo ok >> .kite/tasks/notes.md",
            "Set-Content .kite/cache/state.json '{}'",
            "echo log > .kite/diagnostics/out.log",
            "cp frame.png .kite/art-archive/frame.png",
            "echo msg >> .kite/chat/events.jsonl",
        ];
        for cmd in allowed_shell_writes {
            let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), None, &[]);
            assert!(
                ev.is_none(),
                "allowed .kite shell write `{cmd}` must not trigger Sensitive Paths: {ev:?}"
            );
        }

        let diff_paths: Vec<String> = allowed_file_paths.iter().map(|s| s.to_string()).collect();
        let diff_matches = classify_sensitive_paths(&diff_paths, &[]);
        assert!(
            diff_matches.is_empty(),
            "post-run diff check must allow safe .kite dirs: {diff_matches:?}"
        );
    }

    #[test]
    fn blocks_sensitive_kite_vps_private_keys_and_env_files() {
        let blocked_paths = [
            ".env",
            ".env.local",
            ".env.production",
            "apps/api/.env.test",
            ".kite/vps/hosts.json",
            ".kite/vps/ssh/config",
            "C:/repo/.kite/VPS/token.txt",
            "id_ed25519",
            "~/.ssh/id_ed25519",
            "keys/deploy_id_ed25519_prod",
            "id_rsa",
            "~/.ssh/id_rsa",
            "cert.pem",
            "tls/ca.pem",
            "server.key",
            "tls/Private.KEY",
        ];
        for path in blocked_paths {
            let cwd = if path.starts_with("C:/repo/") {
                Some("C:/repo")
            } else {
                None
            };
            let ev = evaluate_sensitive_action("write_file", Some(path), None, &json!({}), cwd, &[])
                .unwrap_or_else(|| panic!("sensitive path {path} must trigger Sensitive Paths"));
            assert!(
                ev.matched_modules.contains(&"Sensitive Paths".to_string()),
                "expected Sensitive Paths for {path}, got {:?}",
                ev.matched_modules
            );
            assert!(ev.is_built_in_locked);
        }

        let blocked_shell_cmds = [
            "echo SECRET=1 >> .env.local",
            "cat .env.local",
            "echo host > .kite/vps/hosts.json",
            "cat .kite/vps/hosts.json",
            "Get-Content .kite/vps/ssh/config",
            "echo key > server.key",
            "echo cert > cert.pem",
            "cp dummy id_ed25519",
            "Set-Content id_rsa 'abc'",
            "cat ~/.ssh/id_ed25519",
            "Get-Content server.key",
            "cat cert.pem",
        ];
        for cmd in blocked_shell_cmds {
            let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), None, &[])
                .unwrap_or_else(|| panic!("sensitive shell command `{cmd}` must trigger Sensitive Paths"));
            assert!(
                ev.matched_modules.contains(&"Sensitive Paths".to_string()),
                "expected Sensitive Paths for `{cmd}`, got {:?}",
                ev.matched_modules
            );
        }

        // Differential checks: PowerShell property `.Key` and jq `.key` must NOT false-positive.
        for benign in [
            "Get-ChildItem . | Where-Object { $_.Key -eq 'foo' }",
            "Get-Content config.json | Write-Host",
        ] {
            assert!(
                evaluate_sensitive_action("run_command", None, Some(benign), &json!({}), None, &[])
                    .is_none(),
                "benign command `{benign}` must not false-positive"
            );
        }

        let diff_paths: Vec<String> = blocked_paths.iter().map(|s| s.to_string()).collect();
        let diff_matches = classify_sensitive_paths(&diff_paths, &[]);
        assert!(!diff_matches.is_empty());
        assert!(diff_matches.iter().all(|m| m.module_name == "Sensitive Paths"));
    }

    #[test]
    fn sanitizer_allows_readonly_and_blocks_mutations() {
        for (tool, path, cmd) in [
            ("read_file", Some(".kite/sanitizer/audit-references.mjs"), None),
            ("kite_read_slices", Some(".kite/sanitizer/rules.json"), None),
            ("run_command", None, Some("node .kite/sanitizer/audit-references.mjs --check")),
            ("run_command", None, Some("cat .kite/sanitizer/audit-references.mjs")),
            ("run_command", None, Some("Get-Content .kite/sanitizer/audit-references.mjs")),
            ("run_command", None, Some("git diff .kite/sanitizer/audit-references.mjs")),
        ] {
            let ev = evaluate_sensitive_action(tool, path, cmd, &json!({}), None, &[]);
            assert!(
                ev.is_none(),
                "read-only sanitizer operation ({tool}, {path:?}, {cmd:?}) must be allowed: {ev:?}"
            );
        }

        for (tool, path, cmd) in [
            ("write_file", Some(".kite/sanitizer/audit-references.mjs"), None),
            ("edit_file", Some(".kite/sanitizer/rules.json"), None),
            ("run_command", None, Some("node .kite/sanitizer/audit-references.mjs --fix")),
            ("run_command", None, Some("echo hacked >> .kite/sanitizer/audit-references.mjs")),
            ("run_command", None, Some("echo hacked >.kite/sanitizer/audit-references.mjs")),
            ("run_command", None, Some("Set-Content .kite/sanitizer/rules.json '{}'")),
            ("run_command", None, Some("rm .kite/sanitizer/audit-references.mjs")),
        ] {
            let ev = evaluate_sensitive_action(tool, path, cmd, &json!({}), None, &[])
                .unwrap_or_else(|| panic!("mutating sanitizer op ({tool}, {path:?}, {cmd:?}) must block"));
            assert!(
                ev.matched_modules.contains(&"Sensitive Paths".to_string()),
                "expected Sensitive Paths for ({tool}, {path:?}, {cmd:?}), got {:?}",
                ev.matched_modules
            );
        }
    }

    #[test]
    fn traversal_tricks_into_protected_paths_still_hit_hard_veto() {
        for (path, cwd) in [
            (".kite/tasks/../vps/key", None),
            (".kite/tasks/../../.env", None),
            (".kite/tasks/../../.env.local", Some("C:/repo")),
            (".kite/cache/../sanitizer/audit-references.mjs", None),
            (".kite/worktrees/wt-1/.env.local", None),
            (".kite/worktrees/wt-1/.kite/vps/secret", None),
            ("../vps/key", None),
        ] {
            let ev = evaluate_sensitive_action("write_file", Some(path), None, &json!({}), cwd, &[])
                .unwrap_or_else(|| panic!("traversal `{path}` must hit Sensitive Paths"));
            assert!(
                ev.matched_modules.contains(&"Sensitive Paths".to_string()),
                "expected Sensitive Paths for traversal `{path}`, got {:?}",
                ev.matched_modules
            );
        }

        for cmd in [
            "cat .kite/tasks/../vps/key",
            "cat .kite/tasks/../../.env",
            "echo x > .kite/cache/../sanitizer/audit-references.mjs",
            "node .kite/tasks/../sanitizer/audit-references.mjs --fix",
        ] {
            let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), None, &[])
                .unwrap_or_else(|| panic!("shell traversal `{cmd}` must hit Sensitive Paths"));
            assert!(
                ev.matched_modules.contains(&"Sensitive Paths".to_string()),
                "expected Sensitive Paths for shell traversal `{cmd}`, got {:?}",
                ev.matched_modules
            );
        }

        // Traversal between two allowed .kite dirs stays allowed.
        assert!(evaluate_sensitive_action(
            "write_file",
            Some(".kite/tasks/../chat/msg.json"),
            None,
            &json!({}),
            None,
            &[],
        )
        .is_none());
    }

    #[test]
    fn readonly_shell_traversal_with_cwd_into_vps_triggers_hard_veto() {
        for (cmd, cwd) in [
            ("cat ../vps/host.json", Some("C:/repo/.kite/tasks")),
            (
                "cat ../../vps/secrets.json",
                Some("C:/repo/.kite/worktrees/mandate-1"),
            ),
            (
                "Get-Content ../../vps/secrets.json",
                Some("C:/repo/.kite/worktrees/mandate-1"),
            ),
            (
                "(Get-Content ../vps/host.json | Measure-Object -Line).Lines",
                Some("C:/repo/.kite/tasks"),
            ),
        ] {
            let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), cwd, &[])
                .unwrap_or_else(|| {
                    panic!("read-only shell traversal `{cmd}` from {cwd:?} must hit Sensitive Paths")
                });
            assert!(
                ev.matched_modules.contains(&"Sensitive Paths".to_string()),
                "expected Sensitive Paths for `{cmd}` from {cwd:?}, got {:?}",
                ev.matched_modules
            );
            assert!(ev.is_built_in_locked);
        }

        // Read-only sanitizer checks and safe `.kite/tasks/**` reads with cwd remain allowed.
        for (cmd, cwd) in [
            (
                "node .kite/sanitizer/audit-references.mjs --check",
                Some("C:/repo/.kite/worktrees/mandate-1"),
            ),
            (
                "cat ../../tasks/notes.md",
                Some("C:/repo/.kite/worktrees/mandate-1"),
            ),
            ("cat ./notes.md", Some("C:/repo/.kite/tasks")),
        ] {
            let ev = evaluate_sensitive_action("run_command", None, Some(cmd), &json!({}), cwd, &[]);
            assert!(
                ev.is_none(),
                "safe read-only command `{cmd}` from {cwd:?} must stay allowed: {ev:?}"
            );
        }
    }

    #[test]
    fn is_read_only_shell_command_classifies_readonly_and_mutating_commands() {
        for cmd in [
            "git log --oneline -3; (Select-String -Path package.json -Pattern '\"version\"').Line",
            "Get-ChildItem src/lib/i18n/messages -File | Select-String -Pattern 'freeLane|Free'",
            "git status --short",
            "git diff HEAD~1",
            "rg \"actionLedger\" src/",
            "node .kite/sanitizer/audit-references.mjs --check",
        ] {
            assert!(
                is_read_only_shell_command(cmd, None),
                "expected read-only classification for `{cmd}`"
            );
        }

        for cmd in [
            "",
            "   ",
            "git commit -m 'test'",
            "echo hi > out.txt",
            "Set-Content notes.txt 'hello'",
            "rm -f notes.txt",
            "npm run build",
            "cat .env",
            "git log --oneline -3; rm -f temp.txt",
        ] {
            assert!(
                !is_read_only_shell_command(cmd, None),
                "expected non-read-only classification for `{cmd}`"
            );
        }
    }
}
