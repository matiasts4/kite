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
        patterns: &[".env*", ".kite/**"],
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
        for pat in spec.patterns {
            if candidates.iter().any(|cand| glob_match(pat, cand)) {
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
}

fn detect_dangerous_command(tokens: &[String]) -> Option<(&'static str, &'static str)> {
    if tokens.is_empty() {
        return None;
    }
    let cmd = tokens[0].to_ascii_lowercase();
    let base_cmd = cmd.rsplit('/').next().unwrap_or(&cmd);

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

fn is_read_only_shell_segment(segment: &str, tokens: &[String]) -> bool {
    if tokens.is_empty() || has_shell_write_operator(segment) {
        return false;
    }
    let cmd = tokens[0].to_ascii_lowercase();
    let base = cmd.rsplit('/').next().unwrap_or(&cmd);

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
            | "test-path"
            | "get-content"
            | "get-childitem"
            | "select-string"
    )
}

fn extract_redirection_and_arg_paths(segment: &str, tokens: &[String]) -> Vec<String> {
    let mut paths = Vec::new();
    for token in tokens.iter().skip(1) {
        let clean = token.trim_matches(|c| c == '"' || c == '\'');
        if clean.is_empty() || clean.starts_with('-') {
            continue;
        }
        if clean.contains('/')
            || clean.contains('\\')
            || clean.starts_with(".env")
            || clean.starts_with(".kite")
            || clean.ends_with(".rs")
            || clean.ends_with(".ts")
            || clean.ends_with(".tsx")
            || clean.ends_with(".json")
        {
            paths.push(clean.to_string());
        }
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
            if let Some((rule, reason)) = detect_dangerous_command(&tokens) {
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
            if is_read_only_shell_segment(&segment, &tokens) {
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

        // Escaping a worktree into `.kite/tasks/...` MUST still trigger `.kite/**`.
        let escape_wt = evaluate_sensitive_action(
            "edit_file",
            Some("../../tasks/secret.md"),
            None,
            &json!({}),
            Some("C:/repo/.kite/worktrees/routine-docs-1"),
            &[],
        )
        .expect("escaping worktree into .kite/ must trigger");
        assert!(escape_wt.matched_modules.contains(&"Sensitive Paths".to_string()));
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
}
