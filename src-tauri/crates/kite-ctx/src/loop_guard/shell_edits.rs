//! Shell-command edit target extraction, heredoc stripping, and git-revert detection.

use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;

use crate::loop_guard::state::normalize_basename;

fn heredoc_open_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"<<(-?)\s*(?:'([A-Za-z_][A-Za-z0-9_]*)'|"([A-Za-z_][A-Za-z0-9_]*)"|([A-Za-z_][A-Za-z0-9_]*))"#,
        )
        .expect("valid heredoc_open_re")
    })
}

/// Strip heredoc bodies (`<<EOF ... EOF`, `<<-'EOF' ... EOF`, etc.) from a shell command
/// while keeping the command lines themselves so heredoc payloads never masquerade as commands.
pub fn strip_heredocs(cmd: &str) -> String {
    let mut out = Vec::new();
    let mut active_delims: Vec<(String, bool)> = Vec::new();

    for line in cmd.lines() {
        if let Some((delim, strip_tabs)) = active_delims.first() {
            let candidate = if *strip_tabs {
                line.trim_start_matches('\t').trim_end_matches('\r')
            } else {
                line.trim_end_matches('\r')
            };
            if candidate == delim {
                active_delims.remove(0);
            }
            continue;
        }

        out.push(line);
        for cap in heredoc_open_re().captures_iter(line) {
            let strip_tabs = cap.get(1).is_some_and(|m| m.as_str() == "-");
            let delim = cap
                .get(2)
                .or_else(|| cap.get(3))
                .or_else(|| cap.get(4))
                .map(|m| m.as_str().to_string());
            if let Some(d) = delim {
                active_delims.push((d, strip_tabs));
            }
        }
    }

    out.join("\n")
}

fn apply_patch_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?m)^\*\*\*\s+(?:Update|Add|Delete)\s+File:\s*(.+?)\s*$"#)
            .expect("valid apply_patch_re")
    })
}

fn redirect_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[\s;|&])(?:\d*>>?)\s*([^\s;&|<>]+)"#).expect("valid redirect_re")
    })
}

fn tee_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[;&|]\s*|\s)tee\b([^;&|\n]*)"#).expect("valid tee_re")
    })
}

fn sed_inplace_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[;&|]\s*|\s)sed\b([^;&|\n]*)"#).expect("valid sed_inplace_re")
    })
}

fn inline_write_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?x)
            (?:
                \bopen\s*\(\s*['"]([^'"]+)['"]\s*,\s*['"][wax+][^'"]*['"]
              | \bPath\s*\(\s*['"]([^'"]+)['"]\s*\)\s*\.\s*write_(?:text|bytes)\s*\(
              | \b(?:fs\.)?(?:writeFileSync|writeFile|appendFileSync|appendFile)\s*\(\s*['"]([^'"]+)['"]
              | \bFile\.(?:write|open)\s*\(\s*['"]([^'"]+)['"]
              | \bopen\s*\([^,]+,\s*['"]>>?['"]\s*,\s*['"]([^'"]+)['"]
            )
            "#,
        )
        .expect("valid inline_write_re")
    })
}

fn perl_inplace_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[;&|]\s*|\s)perl\b([^;&|\n]*)"#).expect("valid perl_inplace_re")
    })
}

fn git_checkout_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[;&|]\s*|\s)git\s+checkout\s+(?:[^;&|\n]*?\s)?--\s+([^;&|\n]+)"#)
            .expect("valid git_checkout_re")
    })
}

fn git_restore_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r#"(?:^|[;&|]\s*|\s)git\s+restore\b([^;&|\n]+)"#).expect("valid git_restore_re")
    })
}

fn push_unique_basename(out: &mut Vec<String>, seen: &mut HashSet<String>, raw: &str) {
    let trimmed = raw.trim().trim_matches(|c| c == '"' || c == '\'');
    if trimmed.is_empty()
        || trimmed == "-"
        || trimmed.starts_with('&')
        || trimmed.eq_ignore_ascii_case("/dev/null")
        || trimmed.eq_ignore_ascii_case("/dev/stderr")
        || trimmed.eq_ignore_ascii_case("/dev/stdout")
        || trimmed.eq_ignore_ascii_case("nul")
    {
        return;
    }
    if let Some(base) = normalize_basename(trimmed) {
        if seen.insert(base.clone()) {
            out.push(base);
        }
    }
}

/// Extract basenames of files mutated by shell commands (`sed -i`, `>`/`>>`, `tee`,
/// inline Python/Node/Ruby/Perl file writes, and `apply_patch` headers).
pub fn shell_edit_targets(cmd: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    // Extract apply_patch headers from the raw command (may appear inside a heredoc).
    for cap in apply_patch_re().captures_iter(cmd) {
        if let Some(path) = cap.get(1) {
            push_unique_basename(&mut out, &mut seen, path.as_str());
        }
    }

    let stripped = strip_heredocs(cmd);

    // Inline Python / Node / Ruby / Perl file writes.
    for cap in inline_write_re().captures_iter(&stripped) {
        for idx in 1..=5 {
            if let Some(m) = cap.get(idx) {
                push_unique_basename(&mut out, &mut seen, m.as_str());
            }
        }
    }

    // Shell redirections (`>` / `>>`).
    for cap in redirect_re().captures_iter(&stripped) {
        if let Some(target) = cap.get(1) {
            push_unique_basename(&mut out, &mut seen, target.as_str());
        }
    }

    // `tee [-a] <file>...`
    for cap in tee_re().captures_iter(&stripped) {
        if let Some(args) = cap.get(1) {
            for tok in split_shell_tokens(args.as_str()) {
                if !tok.starts_with('-') {
                    push_unique_basename(&mut out, &mut seen, &tok);
                }
            }
        }
    }

    // `sed -i ... <file>...`
    for cap in sed_inplace_re().captures_iter(&stripped) {
        if let Some(args) = cap.get(1) {
            for target in extract_inplace_sed_or_perl_targets(args.as_str(), true) {
                push_unique_basename(&mut out, &mut seen, &target);
            }
        }
    }

    // `perl -i ... <file>...`
    for cap in perl_inplace_re().captures_iter(&stripped) {
        if let Some(args) = cap.get(1) {
            for target in extract_inplace_sed_or_perl_targets(args.as_str(), false) {
                push_unique_basename(&mut out, &mut seen, &target);
            }
        }
    }

    out
}

/// Extract basenames reverted via `git checkout -- <paths>` or `git restore <paths>`.
///
/// Callers should count a revert as an edit ONLY if that basename was already edited
/// earlier in the current turn.
pub fn shell_revert_targets(cmd: &str) -> Vec<String> {
    let stripped = strip_heredocs(cmd);
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    for cap in git_checkout_re().captures_iter(&stripped) {
        if let Some(rest) = cap.get(1) {
            for tok in split_shell_tokens(rest.as_str()) {
                if !tok.starts_with('-') {
                    push_unique_basename(&mut out, &mut seen, &tok);
                }
            }
        }
    }

    for cap in git_restore_re().captures_iter(&stripped) {
        if let Some(rest) = cap.get(1) {
            let mut after_double_dash = false;
            let tokens = split_shell_tokens(rest.as_str());
            let mut idx = 0;
            while idx < tokens.len() {
                let tok = &tokens[idx];
                if tok == "--" {
                    after_double_dash = true;
                    idx += 1;
                    continue;
                }
                if !after_double_dash && tok.starts_with('-') {
                    if tok == "-s" || tok == "--source" {
                        idx += 2;
                        continue;
                    }
                    idx += 1;
                    continue;
                }
                push_unique_basename(&mut out, &mut seen, tok);
                idx += 1;
            }
        }
    }

    out
}

fn extract_inplace_sed_or_perl_targets(args: &str, is_sed: bool) -> Vec<String> {
    let tokens = split_shell_tokens(args);
    let mut has_inplace = false;
    let mut skip_next = false;
    let mut seen_expr = false;
    let mut files = Vec::new();

    for tok in &tokens {
        if skip_next {
            skip_next = false;
            seen_expr = true;
            continue;
        }
        if tok == "--" {
            continue;
        }
        if tok.starts_with('-') && tok.len() > 1 {
            if tok == "-i" || tok.starts_with("-i") || tok == "--in-place" || tok.starts_with("--in-place=") {
                has_inplace = true;
                // BSD `sed -i ''` passes backup suffix as separate token.
                if is_sed && tok == "-i" {
                    // Only treat next token as suffix if it's empty quotes or `.bak` style, handled below.
                }
                continue;
            }
            if tok == "-e" || tok == "-f" || (is_sed && tok == "--expression") || (is_sed && tok == "--file") {
                skip_next = true;
                continue;
            }
            continue;
        }
        if is_sed && has_inplace && !seen_expr && tok.is_empty() {
            // `sed -i '' 's/a/b/' file`
            continue;
        }
        if !seen_expr {
            seen_expr = true;
            continue;
        }
        files.push(tok.clone());
    }

    if has_inplace {
        files
    } else {
        Vec::new()
    }
}

fn split_shell_tokens(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let mut escape = false;
    let mut had_token = false;

    for ch in input.chars() {
        if escape {
            current.push(ch);
            escape = false;
            had_token = true;
            continue;
        }
        if ch == '\\' && quote != Some('\'') {
            escape = true;
            had_token = true;
            continue;
        }
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            } else {
                current.push(ch);
            }
            had_token = true;
            continue;
        }
        if ch == '\'' || ch == '"' {
            quote = Some(ch);
            had_token = true;
            continue;
        }
        if ch.is_whitespace() {
            if had_token {
                tokens.push(std::mem::take(&mut current));
                had_token = false;
            }
        } else {
            current.push(ch);
            had_token = true;
        }
    }
    if had_token {
        tokens.push(current);
    }
    tokens
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strip_heredocs_ignores_body_commands() {
        let cmd = "cat <<'EOF' > notes.txt\nsed -i 's/a/b/' fake.rs\nrm -rf /tmp/fake\nEOF\necho done";
        let stripped = strip_heredocs(cmd);
        assert!(stripped.contains("cat <<'EOF' > notes.txt"));
        assert!(stripped.contains("echo done"));
        assert!(!stripped.contains("fake.rs"));
    }

    #[test]
    fn extracts_shell_edits_across_tools_and_ignores_dev_null() {
        let cmd = "sed -i 's/foo/bar/' src/app.rs && echo x > /dev/null && tee -a out.log && python3 -c \"open('cfg.json', 'w').write('{}')\"";
        let mut edits = shell_edit_targets(cmd);
        edits.sort();
        assert_eq!(edits, vec!["app.rs", "cfg.json", "out.log"]);
    }

    #[test]
    fn extracts_apply_patch_and_node_writes() {
        let cmd = "apply_patch <<'EOF'\n*** Begin Patch\n*** Update File: src/lib/foo.ts\n*** Add File: src\\lib\\bar.ts\n*** End Patch\nEOF";
        let edits = shell_edit_targets(cmd);
        assert_eq!(edits, vec!["foo.ts", "bar.ts"]);

        let node_cmd = "node -e \"fs.writeFileSync('pkg/index.js', 'hi')\"";
        assert_eq!(shell_edit_targets(node_cmd), vec!["index.js"]);
    }

    #[test]
    fn extracts_git_revert_targets() {
        let cmd = "git checkout -- src/dev.log && git restore --worktree -- src/state.rs";
        let reverts = shell_revert_targets(cmd);
        assert_eq!(reverts, vec!["dev.log", "state.rs"]);
    }
}
