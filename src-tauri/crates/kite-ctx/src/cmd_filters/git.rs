use std::collections::{BTreeMap, HashMap};

use crate::ccr_store::CcrStore;
use crate::lossless::diff_strip_index;

use super::{fs::filter_search_with_ccr, resolve_subcommand_index, GIT_VALUE_FLAGS};

const SMALL_STATUS_THRESHOLD: usize = 25;
const LARGE_STATUS_CAP_PER_DIR: usize = 10;
const SMALL_DIFF_MAX_LINES: usize = 160;
const SMALL_DIFF_MAX_BYTES: usize = 8_000;
const FOLDED_DIFF_MAX_LINES: usize = 220;
const FOLDED_DIFF_MAX_BYTES: usize = 9_500;
const STAT_DIFF_HUNK_BUDGET_CHARS: usize = 5_500;

pub fn filter_git(args: &[String], output: &str, exit_code: i32) -> Option<(&'static str, String)> {
    filter_git_with_ccr(args, output, exit_code, None)
}

pub fn filter_git_with_ccr(
    args: &[String],
    output: &str,
    _exit_code: i32,
    ccr: Option<&CcrStore>,
) -> Option<(&'static str, String)> {
    let idx = resolve_subcommand_index(args, GIT_VALUE_FLAGS, false)?;
    let sub = args[idx].as_str();
    match sub {
        "status" => Some(("git_status", compact_git_status(output, ccr))),
        "diff" => Some(("git_diff", compact_git_diff(output, ccr))),
        "show" => (output.contains("diff --git ")
            || output.contains("diff --cc ")
            || output.contains("diff --combined "))
            .then(|| ("git_show", compact_git_diff(output, ccr))),
        "grep" => filter_search_with_ccr(output, ccr).map(|(_, txt)| ("git_grep", txt)),
        "log" => Some(("git_log", compact_git_log(output))),
        _ => None,
    }
}

fn compact_git_status(output: &str, ccr: Option<&CcrStore>) -> String {
    let mut branch: Option<String> = None;
    let mut staged: Vec<String> = Vec::new();
    let mut modified: Vec<String> = Vec::new();
    let mut untracked: Vec<String> = Vec::new();

    #[derive(Clone, Copy, PartialEq, Eq)]
    enum Section {
        None,
        Staged,
        Unstaged,
        Untracked,
    }
    let mut section = Section::None;
    let verbose_mode = output.contains("Changes to be committed")
        || output.contains("Changes not staged")
        || output.contains("Untracked files")
        || output.contains("On branch ")
        || output.contains("nothing to commit");

    for raw in output.lines() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with("(use \"git ") {
            continue;
        }
        if let Some(rest) = line.strip_prefix("On branch ") {
            branch = Some(rest.to_string());
            continue;
        }
        if let Some(rest) = line.strip_prefix("## ") {
            branch = Some(rest.split("...").next().unwrap_or(rest).trim().to_string());
            continue;
        }
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            branch = Some(rest.trim().to_string());
            continue;
        }
        if line.starts_with("# ") {
            continue;
        }
        if line.starts_with("HEAD detached") {
            branch = Some(line.to_string());
            continue;
        }
        if line.starts_with("Changes to be committed") {
            section = Section::Staged;
            continue;
        }
        if line.starts_with("Changes not staged") || line.starts_with("Unmerged paths") {
            section = Section::Unstaged;
            continue;
        }
        if line.starts_with("Untracked files") {
            section = Section::Untracked;
            continue;
        }
        if line.starts_with("nothing to commit") || line.starts_with("no changes added") {
            continue;
        }

        if !verbose_mode {
            if let Some(rest) = raw.strip_prefix("? ") {
                untracked.push(rest.trim().to_string());
                continue;
            }
            if raw.starts_with("! ") {
                continue;
            }
            if raw.starts_with("1 ") {
                let fields: Vec<&str> = raw.splitn(9, ' ').collect();
                if fields.len() == 9 && fields[1].len() == 2 {
                    let b = fields[1].as_bytes();
                    let x = b[0] as char;
                    let y = b[1] as char;
                    let path = fields[8].trim();
                    if x != '.' && x != '?' {
                        staged.push(format!("{x} {path}"));
                    }
                    if y != '.' && y != '?' {
                        modified.push(format!("{y} {path}"));
                    }
                    continue;
                }
            }
            if raw.starts_with("2 ") {
                let fields: Vec<&str> = raw.splitn(10, ' ').collect();
                if fields.len() == 10 && fields[1].len() == 2 {
                    let b = fields[1].as_bytes();
                    let x = b[0] as char;
                    let y = b[1] as char;
                    let path_part = fields[9].trim();
                    let display_path = match path_part.split_once('\t') {
                        Some((new_p, orig_p)) => format!("{orig_p} -> {new_p}"),
                        None => path_part.to_string(),
                    };
                    if x != '.' && x != '?' {
                        staged.push(format!("{x} {display_path}"));
                    }
                    if y != '.' && y != '?' {
                        modified.push(format!("{y} {display_path}"));
                    }
                    continue;
                }
            }
            if raw.starts_with("u ") {
                let fields: Vec<&str> = raw.splitn(11, ' ').collect();
                if fields.len() == 11 && fields[1].len() == 2 {
                    modified.push(format!("{} {}", fields[1], fields[10].trim()));
                    continue;
                }
            }
            if raw.len() >= 4 {
                let bytes = raw.as_bytes();
                if bytes[2] == b' ' {
                    let x = bytes[0] as char;
                    let y = bytes[1] as char;
                    let path = raw[3..].trim();
                    if x == '?' && y == '?' {
                        untracked.push(path.to_string());
                        continue;
                    }
                    if x != ' ' && x != '?' {
                        staged.push(format!("{x} {path}"));
                    }
                    if y != ' ' && y != '?' {
                        modified.push(format!("{y} {path}"));
                    }
                    continue;
                }
            }
        }

        match section {
            Section::Staged => staged.push(compact_status_entry(line)),
            Section::Unstaged => modified.push(compact_status_entry(line)),
            Section::Untracked => untracked.push(line.to_string()),
            Section::None => {
                if !line.starts_with("Your branch") {
                    modified.push(line.to_string());
                }
            }
        }
    }

    let total_entries = staged.len() + modified.len() + untracked.len();
    if total_entries == 0 {
        if let Some(b) = branch {
            return format!("{b}: clean");
        }
        return output.trim().to_string();
    }

    let mut out = Vec::new();
    if let Some(b) = branch {
        out.push(format!("branch: {b}"));
    }

    if total_entries <= SMALL_STATUS_THRESHOLD {
        if !staged.is_empty() {
            out.push(format!("staged ({}): {}", staged.len(), staged.join(", ")));
        }
        if !modified.is_empty() {
            out.push(format!(
                "modified ({}): {}",
                modified.len(),
                modified.join(", ")
            ));
        }
        if !untracked.is_empty() {
            out.push(format!(
                "untracked ({}): {}",
                untracked.len(),
                untracked.join(", ")
            ));
        }
        return out.join("\n");
    }

    let cap = if total_entries > 80 {
        LARGE_STATUS_CAP_PER_DIR
    } else {
        usize::MAX
    };
    if !staged.is_empty() {
        push_grouped_status_section("staged", &staged, cap, &mut out);
    }
    if !modified.is_empty() {
        push_grouped_status_section("modified", &modified, cap, &mut out);
    }
    if !untracked.is_empty() {
        push_grouped_status_section("untracked", &untracked, cap, &mut out);
    }

    let mut rendered = out.join("\n");
    if total_entries > 80 {
        if let Some(hash) = ccr.and_then(|s| s.put(output, &rendered, "cmd_filter", "git status").ok()) {
            rendered.push_str(&format!(
                "\n... [full status ({total_entries} files) in CCR — run `kite ctx retrieve {hash} --search <dir>`] <<ccr:{hash}>>"
            ));
        }
    }
    rendered
}

fn push_grouped_status_section(
    label: &str,
    items: &[String],
    cap_per_dir: usize,
    out: &mut Vec<String>,
) {
    out.push(format!("{label} ({}):", items.len()));
    let mut dirs: Vec<(String, Vec<String>)> = Vec::new();
    let mut dir_idx: HashMap<String, usize> = HashMap::new();

    for item in items {
        let (prefix, path_part) = split_status_prefix(item);
        let norm = path_part.replace('\\', "/");
        let (dir_key, base) = match norm.rfind('/') {
            Some(cut) => (norm[..=cut].to_string(), &norm[cut + 1..]),
            None => ("./".to_string(), norm.as_str()),
        };
        let entry_label = if prefix.is_empty() {
            base.to_string()
        } else {
            format!("{prefix} {base}")
        };
        if let Some(&idx) = dir_idx.get(&dir_key) {
            dirs[idx].1.push(entry_label);
        } else {
            let idx = dirs.len();
            dir_idx.insert(dir_key.clone(), idx);
            dirs.push((dir_key, vec![entry_label]));
        }
    }

    for (dir, names) in dirs {
        if names.len() > cap_per_dir {
            let head = names[..cap_per_dir].join(", ");
            let rem = names.len() - cap_per_dir;
            out.push(format!("  {dir} ({}): {head}, ... (+{rem} more)", names.len()));
        } else {
            out.push(format!("  {dir} ({}): {}", names.len(), names.join(", ")));
        }
    }
}

fn split_status_prefix(item: &str) -> (&str, &str) {
    let bytes = item.as_bytes();
    if bytes.len() >= 3 && bytes[1] == b' ' {
        (&item[..1], item[2..].trim())
    } else if bytes.len() >= 4 && bytes[2] == b' ' {
        (&item[..2], item[3..].trim())
    } else {
        ("", item.trim())
    }
}

fn compact_git_diff(output: &str, ccr: Option<&CcrStore>) -> String {
    let stripped = diff_strip_index(output);
    let sections = parse_diff_sections(&stripped);
    if sections.files.is_empty() {
        return stripped;
    }

    let has_generated = sections.files.iter().any(|s| is_lock_or_generated_path(&s.path));
    if !has_generated
        && stripped.lines().count() <= SMALL_DIFF_MAX_LINES
        && stripped.len() <= SMALL_DIFF_MAX_BYTES
    {
        return stripped;
    }

    let mut folded_parts: Vec<String> = Vec::new();
    if !sections.preamble.trim().is_empty() {
        folded_parts.push(sections.preamble.trim_end().to_string());
    }
    for sec in &sections.files {
        if is_lock_or_generated_path(&sec.path) && sec.line_count > 12 {
            folded_parts.push(format!(
                "{}\n[folded generated/lockfile diff: +{}/-{} lines]",
                sec.header, sec.adds, sec.dels
            ));
        } else {
            folded_parts.push(sec.body.trim_end().to_string());
        }
    }

    let folded = folded_parts.join("\n");
    if folded.lines().count() <= FOLDED_DIFF_MAX_LINES && folded.len() <= FOLDED_DIFF_MAX_BYTES {
        return folded;
    }

    // Stat-first summary + bounded code hunks + CCR recovery
    let total_adds: usize = sections.files.iter().map(|s| s.adds).sum();
    let total_dels: usize = sections.files.iter().map(|s| s.dels).sum();
    let mut out = Vec::new();
    if !sections.preamble.trim().is_empty() {
        out.push(sections.preamble.trim_end().to_string());
    }
    out.push(format!(
        "[git diff: {} files (+{total_adds}/-{total_dels})]",
        sections.files.len()
    ));

    let mut stats_by_file: BTreeMap<usize, String> = BTreeMap::new();
    for (i, sec) in sections.files.iter().enumerate() {
        if i < 40 {
            stats_by_file.insert(i, format!("  {} (+{}/-{})", sec.path, sec.adds, sec.dels));
        }
    }
    for (_, row) in stats_by_file {
        out.push(row);
    }
    if sections.files.len() > 40 {
        out.push(format!("  ... (+{} more files)", sections.files.len() - 40));
    }

    let mut hunk_chars = 0usize;
    let mut included_sections = 0usize;
    for sec in &sections.files {
        if is_lock_or_generated_path(&sec.path) {
            continue;
        }
        let body = sec.body.trim_end();
        if hunk_chars + body.len() <= STAT_DIFF_HUNK_BUDGET_CHARS || included_sections == 0 {
            if body.len() > STAT_DIFF_HUNK_BUDGET_CHARS && included_sections == 0 {
                let clipped: String = body.chars().take(STAT_DIFF_HUNK_BUDGET_CHARS).collect();
                out.push(clipped);
                included_sections += 1;
                break;
            }
            out.push(body.to_string());
            hunk_chars += body.len();
            included_sections += 1;
        } else {
            break;
        }
    }

    let preview = out.join("\n");
    if let Some(hash) = ccr.and_then(|s| s.put(output, &preview, "cmd_filter", "git diff").ok()) {
        format!(
            "{preview}\n... [full diff ({} lines, {} files) stored in CCR — run `kite ctx retrieve {hash} --search <file>` for specific hunks] <<ccr:{hash}>>",
            output.lines().count(),
            sections.files.len()
        )
    } else {
        format!(
            "{preview}\n... [diff truncated at {} files — showing first {included_sections} file hunks]",
            sections.files.len()
        )
    }
}

struct ParsedDiff {
    preamble: String,
    files: Vec<DiffSection>,
}

struct DiffSection {
    header: String,
    path: String,
    adds: usize,
    dels: usize,
    line_count: usize,
    body: String,
}

fn parse_diff_header(line: &str) -> Option<String> {
    if let Some(rest) = line.strip_prefix("diff --git ") {
        return Some(extract_diff_path(rest));
    }
    if let Some(rest) = line
        .strip_prefix("diff --cc ")
        .or_else(|| line.strip_prefix("diff --combined "))
    {
        return Some(
            rest.trim()
                .trim_start_matches("a/")
                .trim_start_matches("b/")
                .to_string(),
        );
    }
    None
}

fn parse_diff_sections(text: &str) -> ParsedDiff {
    let mut preamble = String::new();
    let mut files: Vec<DiffSection> = Vec::new();
    let mut current_lines: Vec<&str> = Vec::new();
    let mut current_header = String::new();
    let mut current_path = String::new();

    let flush = |lines: &mut Vec<&str>,
                 header: &mut String,
                 path: &mut String,
                 out: &mut Vec<DiffSection>| {
        if lines.is_empty() {
            return;
        }
        let mut adds = 0usize;
        let mut dels = 0usize;
        for line in lines.iter() {
            if line.starts_with('+') && !line.starts_with("+++ ") {
                adds += 1;
            } else if line.starts_with('-') && !line.starts_with("--- ") {
                dels += 1;
            }
        }
        out.push(DiffSection {
            header: std::mem::take(header),
            path: std::mem::take(path),
            adds,
            dels,
            line_count: lines.len(),
            body: lines.join("\n"),
        });
        lines.clear();
    };

    for line in text.lines() {
        if let Some(path) = parse_diff_header(line) {
            flush(&mut current_lines, &mut current_header, &mut current_path, &mut files);
            current_header = line.to_string();
            current_path = path;
            current_lines.push(line);
        } else if current_lines.is_empty() && files.is_empty() {
            preamble.push_str(line);
            preamble.push('\n');
        } else {
            current_lines.push(line);
        }
    }
    flush(&mut current_lines, &mut current_header, &mut current_path, &mut files);

    ParsedDiff { preamble, files }
}

fn extract_diff_path(header_rest: &str) -> String {
    if let Some((_, b_part)) = header_rest.rsplit_once(" b/") {
        return b_part.trim().to_string();
    }
    header_rest
        .split_whitespace()
        .last()
        .unwrap_or("unknown")
        .trim_start_matches("a/")
        .trim_start_matches("b/")
        .to_string()
}

fn is_lock_or_generated_path(path: &str) -> bool {
    let lower = path.to_ascii_lowercase().replace('\\', "/");
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    matches!(
        file_name,
        "package-lock.json"
            | "cargo.lock"
            | "yarn.lock"
            | "pnpm-lock.yaml"
            | "bun.lock"
            | "bun.lockb"
            | "composer.lock"
            | "poetry.lock"
            | "gemfile.lock"
    ) || lower.ends_with(".min.js")
        || lower.ends_with(".min.css")
        || lower.ends_with(".map")
        || lower.starts_with("dist/")
        || lower.contains("/dist/")
}

fn compact_status_entry(line: &str) -> String {
    for (prefix, code) in [
        ("modified:", "M"),
        ("new file:", "A"),
        ("deleted:", "D"),
        ("renamed:", "R"),
        ("copied:", "C"),
        ("typechange:", "T"),
        ("both modified:", "UU"),
        ("both added:", "AA"),
        ("both deleted:", "DD"),
        ("added by us:", "AU"),
        ("added by them:", "UA"),
        ("deleted by us:", "DU"),
        ("deleted by them:", "UD"),
    ] {
        if let Some(rest) = line.strip_prefix(prefix) {
            return format!("{code} {}", rest.trim());
        }
    }
    line.to_string()
}

const MAX_GIT_LOG_BODY_LINES: usize = 5;

fn compact_git_log(output: &str) -> String {
    if !output.contains("commit ") {
        return output.to_string();
    }
    let mut entries = Vec::new();
    let mut sha = String::new();
    let mut author = String::new();
    let mut subject = String::new();
    let mut body: Vec<String> = Vec::new();
    let mut omitted_body = 0usize;

    let flush = |entries: &mut Vec<String>,
                 sha: &mut String,
                 author: &mut String,
                 subject: &mut String,
                 body: &mut Vec<String>,
                 omitted_body: &mut usize| {
        if !sha.is_empty() {
            let short: String = sha.chars().take(7).collect();
            if author.is_empty() {
                entries.push(format!("{short} {}", subject.trim()));
            } else {
                entries.push(format!("{short} {} ({})", subject.trim(), author.trim()));
            }
            for b in body.iter() {
                entries.push(format!("  {b}"));
            }
            if *omitted_body > 0 {
                entries.push(format!("  ... (+{} more lines)", *omitted_body));
            }
            sha.clear();
            author.clear();
            subject.clear();
            body.clear();
            *omitted_body = 0;
        }
    };

    for line in output.lines() {
        if let Some(rest) = line.strip_prefix("commit ") {
            flush(
                &mut entries,
                &mut sha,
                &mut author,
                &mut subject,
                &mut body,
                &mut omitted_body,
            );
            sha = rest.split_whitespace().next().unwrap_or("").to_string();
        } else if let Some(rest) = line.strip_prefix("Author:") {
            author = rest
                .split('<')
                .next()
                .unwrap_or(rest)
                .trim()
                .to_string();
        } else if line.starts_with("Date:")
            || line.starts_with("Merge:")
            || line.starts_with("AuthorDate:")
            || line.starts_with("Commit:")
            || line.starts_with("CommitDate:")
        {
            continue;
        } else if !line.trim().is_empty() && !sha.is_empty() {
            if subject.is_empty() {
                subject = line.trim().to_string();
            } else if body.len() < MAX_GIT_LOG_BODY_LINES {
                body.push(line.trim().to_string());
            } else {
                omitted_body += 1;
            }
        }
    }
    flush(
        &mut entries,
        &mut sha,
        &mut author,
        &mut subject,
        &mut body,
        &mut omitted_body,
    );

    if entries.is_empty() {
        output.to_string()
    } else {
        entries.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compacts_verbose_git_log_to_oneline() {
        let log = "\
commit abcdef1234567890
Author: Alice <alice@example.com>
Date:   Mon Nov 18 01:00:00 2026 -0300

    feat(ctx): add lossless pipeline

commit 1234567abcdef890
Author: Bob <bob@example.com>
Date:   Mon Nov 18 00:00:00 2026 -0300

    fix(ctx): handle trailing newline
";
        let compact = compact_git_log(log);
        assert_eq!(
            compact,
            "abcdef1 feat(ctx): add lossless pipeline (Alice)\n1234567 fix(ctx): handle trailing newline (Bob)"
        );
    }

    #[test]
    fn folds_lockfiles_in_diff_routes_grep_and_groups_large_status() {
        let mut lock_body = String::from(
            "diff --git a/package-lock.json b/package-lock.json\nindex 111..222 100644\n--- a/package-lock.json\n+++ b/package-lock.json\n@@ -1,5 +1,180 @@\n",
        );
        for i in 0..180 {
            lock_body.push_str(&format!("+    \"pkg-{i}\": {{ \"version\": \"1.0.{i}\" }},\n"));
        }
        lock_body.push_str(
            "diff --git a/src/app.rs b/src/app.rs\nindex 333..444 100644\n--- a/src/app.rs\n+++ b/src/app.rs\n@@ -1,2 +1,2 @@\n-old();\n+new();\n",
        );
        let (_, diff_out) = filter_git(&["diff".to_string()], &lock_body, 0).unwrap();
        assert!(diff_out.contains("folded generated/lockfile diff"));
        assert!(diff_out.contains("+new();"));
        assert!(diff_out.len() < lock_body.len() / 2);

        let mut grep_lines = String::new();
        for f in 0..10 {
            for l in 1..=15 {
                grep_lines.push_str(&format!("src/mod_{f}/file.rs:{l}:let match_item_{l} = {f};\n"));
            }
        }
        let (_, grep_out) = filter_git(&["grep".to_string()], &grep_lines, 0).unwrap();
        assert!(grep_out.contains("src/mod_9/file.rs"));
        assert!(grep_out.lines().count() < 100);

        let mut short_status = String::from("## feat/test\n");
        for i in 0..45 {
            let dir = match i % 3 {
                0 => "src/components/views",
                1 => "src-tauri/src/chat",
                _ => "odd/tasks",
            };
            short_status.push_str(&format!(" M {dir}/file_{i}.rs\n"));
        }
        let (_, status_out) = filter_git(&["status".to_string()], &short_status, 0).unwrap();
        assert!(status_out.contains("src/components/views/"));
        assert!(status_out.len() < short_status.len() * 3 / 4);
    }

    #[test]
    fn parses_git_status_porcelain_v2_and_extended_verbose_entries() {
        let v2 = "\
# branch.oid 1234567890abcdef
# branch.head feat/v3
# branch.upstream origin/feat/v3
# branch.ab +1 -0
1 .M N... 100644 100644 100644 abc def src/lib.rs
1 A. N... 000000 100644 100644 000 abc src/new.rs
2 R. N... 100644 100644 100644 abc def R100 src/renamed.rs\tsrc/old.rs
u UU N... 100644 100644 100644 100644 abc def ghi src/conflict.rs
? scratch.txt
";
        let (_, v2_out) =
            filter_git(&["status".to_string(), "--porcelain=v2".to_string()], v2, 0).unwrap();
        assert!(v2_out.contains("branch: feat/v3"), "v2_out:\n{v2_out}");
        assert!(v2_out.contains("A src/new.rs"), "v2_out:\n{v2_out}");
        assert!(
            v2_out.contains("R src/old.rs -> src/renamed.rs"),
            "v2_out:\n{v2_out}"
        );
        assert!(v2_out.contains("M src/lib.rs"), "v2_out:\n{v2_out}");
        assert!(v2_out.contains("UU src/conflict.rs"), "v2_out:\n{v2_out}");
        assert!(v2_out.contains("scratch.txt"), "v2_out:\n{v2_out}");
        assert!(!v2_out.contains("branch.oid"), "v2_out:\n{v2_out}");

        let verbose = "\
On branch main
Changes to be committed:
\tcopied:     src/a.rs -> src/b.rs
\ttypechange: scripts/run.sh
Unmerged paths:
\tboth modified:   src/merge.rs
";
        let (_, verbose_out) = filter_git(&["status".to_string()], verbose, 0).unwrap();
        assert!(verbose_out.contains("C src/a.rs -> src/b.rs"), "verbose_out:\n{verbose_out}");
        assert!(verbose_out.contains("T scripts/run.sh"), "verbose_out:\n{verbose_out}");
        assert!(verbose_out.contains("UU src/merge.rs"), "verbose_out:\n{verbose_out}");
    }

    #[test]
    fn supports_diff_cc_and_no_prefix_headers_in_compact_git_diff() {
        let mut cc_diff = String::from(
            "diff --cc package-lock.json\nindex 111,222..333\n--- a/package-lock.json\n+++ b/package-lock.json\n@@@ -1,2 -1,2 +1,180 @@@\n",
        );
        for i in 0..180 {
            cc_diff.push_str(&format!("++  \"dep-{i}\": \"1.0.0\",\n"));
        }
        cc_diff.push_str(
            "diff --cc src/merge.rs\nindex 444,555..666\n--- a/src/merge.rs\n+++ b/src/merge.rs\n@@@ -1,2 -1,2 +1,2 @@@\n++merged();\n",
        );
        let (_, cc_out) = filter_git(&["diff".to_string()], &cc_diff, 0).unwrap();
        assert!(cc_out.contains("diff --cc package-lock.json"), "cc_out:\n{cc_out}");
        assert!(cc_out.contains("folded generated/lockfile diff"), "cc_out:\n{cc_out}");
        assert!(cc_out.contains("++merged();"), "cc_out:\n{cc_out}");

        let mut no_prefix = String::from(
            "diff --git package-lock.json package-lock.json\nindex 111..222 100644\n--- package-lock.json\n+++ package-lock.json\n@@ -1,2 +1,180 @@\n",
        );
        for i in 0..180 {
            no_prefix.push_str(&format!("+  \"dep-{i}\": \"1.0.0\",\n"));
        }
        no_prefix.push_str(
            "diff --git src/app.rs src/app.rs\nindex 333..444 100644\n--- src/app.rs\n+++ src/app.rs\n@@ -1,2 +1,2 @@\n-old();\n+new();\n",
        );
        let (_, np_out) =
            filter_git(&["diff".to_string(), "--no-prefix".to_string()], &no_prefix, 0).unwrap();
        assert!(
            np_out.contains("diff --git package-lock.json package-lock.json"),
            "np_out:\n{np_out}"
        );
        assert!(np_out.contains("+new();"), "np_out:\n{np_out}");
    }

    #[test]
    fn preserves_concise_multiline_git_log_body_while_compacting_metadata() {
        let log = "\
commit abcdef1234567890
Author: Alice <alice@example.com>
Date:   Mon Nov 18 01:00:00 2026 -0300

    feat(ctx): preserve error diagnostics

    - Keep --> file:line:col blocks intact
    - Avoid dropping compiler notes
";
        let compact = compact_git_log(log);
        assert!(compact.contains("abcdef1 feat(ctx): preserve error diagnostics (Alice)"));
        assert!(compact.contains("Keep --> file:line:col blocks intact"));
        assert!(compact.contains("Avoid dropping compiler notes"));
        assert!(!compact.contains("Date:"));
        assert!(!compact.contains("alice@example.com"));
    }
}
