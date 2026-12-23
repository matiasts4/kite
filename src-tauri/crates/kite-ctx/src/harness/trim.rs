//! Transactional always-on rule budget trimming for single-file coding-agent hosts.
//!
//! Losslessly externalizes oversized inline markdown sections into `<host_dir>/references/<slug>.md`,
//! deduplicates repeated managed comment-delimited blocks, and records a full `BackupManifest`
//! compatible with [`crate::harness::rollback_backup`].

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{CtxError, Result};
use crate::harness::backup::{atomic_write_bytes, backups_root_dir, validate_path_within_root};
use crate::harness::rules::{compute_host_rule_budget, host_rule_root};
use crate::harness::types::{
    BackupFileEntry, BackupManifest, HarnessHost, HarnessProfile, PlanActionKind,
};
use crate::store::now_unix_secs;

/// Default post-trim target budget (36 KiB), safely below the 40 KiB over-budget threshold.
pub const DEFAULT_TRIM_MAX_BYTES: usize = 36_864;

/// Default minimum section size (3,500 B) eligible for externalization to `references/*.md`.
pub const DEFAULT_MIN_SECTION_BYTES: usize = 3_500;

static TRIM_BACKUP_SEQ: AtomicU64 = AtomicU64::new(1);

const SINGLE_FILE_HOSTS: &[HarnessHost] = &[
    HarnessHost::Claude,
    HarnessHost::Codex,
    HarnessHost::OpenCode,
    HarnessHost::Gemini,
    HarnessHost::Grok,
];

const PROTECTED_START_PREFIXES: &[&str] = &[
    "<!-- kite-harness:",
    "<!-- kite-dispatch:",
    "<!-- gentle-ai:persona",
];

/// Options controlling [`trim_host_always_on_rules`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimRulesOptions {
    /// Target hosts; when empty, auto-detects installed single-file hosts exceeding `max_bytes`.
    pub hosts: Vec<HarnessHost>,
    /// Target maximum byte size for each host's always-on rule file.
    pub max_bytes: usize,
    /// Minimum section byte size eligible for externalization.
    pub min_section_bytes: usize,
    /// When true, computes the exact trim report without writing any files or backups.
    pub dry_run: bool,
}

impl Default for TrimRulesOptions {
    fn default() -> Self {
        Self {
            hosts: Vec::new(),
            max_bytes: DEFAULT_TRIM_MAX_BYTES,
            min_section_bytes: DEFAULT_MIN_SECTION_BYTES,
            dry_run: false,
        }
    }
}

/// One oversized inline section externalized to an on-demand reference file.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtractedSection {
    pub heading: String,
    pub slug: String,
    pub reference_path: String,
    pub original_bytes: usize,
    pub pointer_bytes: usize,
}

/// Per-host trimming outcome returned inside [`TrimRulesReport`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostTrimResult {
    pub host: HarnessHost,
    pub rule_path: String,
    pub bytes_before: usize,
    pub bytes_after: usize,
    pub over_budget_before: bool,
    pub over_budget_after: bool,
    pub deduped_blocks: usize,
    pub extracted: Vec<ExtractedSection>,
    pub skipped_reason: Option<String>,
}

/// Aggregate result returned by [`trim_host_always_on_rules`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrimRulesReport {
    pub dry_run: bool,
    pub backup_id: Option<String>,
    pub backup_manifest_path: Option<String>,
    pub results: Vec<HostTrimResult>,
}

struct PendingFileWrite {
    host: HarnessHost,
    target_path: PathBuf,
    new_bytes: Vec<u8>,
}

struct MarkdownSection {
    start: usize,
    end: usize,
    heading: String,
    eligible: bool,
}

struct DelimitedSpan {
    key: String,
    start: usize,
    end: usize,
}

fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn next_trim_backup_id(now: i64) -> String {
    let seq = TRIM_BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("trim-{now}-{seq:04}")
}

fn is_single_file_host(host: HarnessHost) -> bool {
    SINGLE_FILE_HOSTS.contains(&host)
}

fn slugify_heading(heading: &str) -> String {
    let stripped = heading.trim().trim_start_matches('#').trim();
    let mut slug = String::with_capacity(stripped.len().min(64));
    let mut prev_dash = true;
    for ch in stripped.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 64 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "section".to_string()
    } else {
        trimmed
    }
}

fn is_fence_toggle(line: &str) -> Option<char> {
    let trimmed = line.trim_start_matches(' ');
    let leading_spaces = line.len() - trimmed.len();
    if leading_spaces > 3 {
        return None;
    }
    if trimmed.starts_with("```") {
        Some('`')
    } else if trimmed.starts_with("~~~") {
        Some('~')
    } else {
        None
    }
}

fn is_top_level_heading(line: &str) -> bool {
    let bytes = line.as_bytes();
    (bytes.len() >= 2 && bytes[0] == b'#' && bytes[1] == b' ')
        || (bytes.len() >= 3 && bytes[0] == b'#' && bytes[1] == b'#' && bytes[2] == b' ')
}

fn line_has_protected_marker(line: &str) -> bool {
    PROTECTED_START_PREFIXES
        .iter()
        .any(|prefix| line.contains(prefix))
}

fn parse_managed_start_key(trimmed: &str) -> Option<String> {
    if trimmed == "<!-- kite-dispatch:start -->" {
        return Some("kite-dispatch".to_string());
    }
    if let Some(rest) = trimmed.strip_prefix("<!-- kite-harness:") {
        if let Some(id) = rest.strip_suffix(":start -->") {
            if !id.is_empty()
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Some(format!("kite-harness:{id}"));
            }
        }
    }
    None
}

fn managed_end_marker_for(key: &str) -> String {
    format!("<!-- {key}:end -->")
}

fn collapse_excess_blank_lines(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut blank_run = 0usize;
    for chunk in input.split_inclusive('\n') {
        if chunk.trim().is_empty() {
            blank_run += 1;
            if blank_run <= 2 {
                out.push_str(chunk);
            }
        } else {
            blank_run = 0;
            out.push_str(chunk);
        }
    }
    out
}

/// Remove duplicate occurrences of `<!-- kite-dispatch:start -->..end` and
/// `<!-- kite-harness:<id>:start -->..end`, retaining only the latest occurrence of each key.
fn dedupe_delimited_blocks(input: &str) -> (String, usize) {
    let mut spans: Vec<DelimitedSpan> = Vec::new();
    let mut active_fence: Option<char> = None;
    let mut offset = 0usize;
    let mut open_block: Option<(String, usize, String)> = None;

    for chunk in input.split_inclusive('\n') {
        let line = chunk.trim_end_matches(&['\r', '\n'][..]);
        let trimmed = line.trim();

        if let Some((ref key, start, ref end_marker)) = open_block {
            if trimmed == end_marker {
                spans.push(DelimitedSpan {
                    key: key.clone(),
                    start,
                    end: offset + chunk.len(),
                });
                open_block = None;
            }
        } else if let Some(ch) = is_fence_toggle(line) {
            if active_fence == Some(ch) {
                active_fence = None;
            } else if active_fence.is_none() {
                active_fence = Some(ch);
            }
        } else if active_fence.is_none() {
            if let Some(key) = parse_managed_start_key(trimmed) {
                let end_marker = managed_end_marker_for(&key);
                open_block = Some((key, offset, end_marker));
            }
        }
        offset += chunk.len();
    }

    let mut latest_by_key: BTreeMap<String, usize> = BTreeMap::new();
    for (idx, span) in spans.iter().enumerate() {
        latest_by_key.insert(span.key.clone(), idx);
    }

    let mut remove_ranges: Vec<(usize, usize)> = Vec::new();
    for (idx, span) in spans.iter().enumerate() {
        if latest_by_key.get(&span.key).copied() != Some(idx) {
            remove_ranges.push((span.start, span.end));
        }
    }

    if remove_ranges.is_empty() {
        return (input.to_string(), 0);
    }

    remove_ranges.sort_by_key(|&(start, _)| start);
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    for (start, end) in &remove_ranges {
        if *start >= cursor {
            out.push_str(&input[cursor..*start]);
            cursor = *end;
        }
    }
    out.push_str(&input[cursor..]);
    (collapse_excess_blank_lines(&out), remove_ranges.len())
}

fn parse_top_level_sections(content: &str) -> Vec<MarkdownSection> {
    let mut heading_starts: Vec<(usize, String)> = Vec::new();
    let mut active_fence: Option<char> = None;
    let mut in_managed_end: Option<String> = None;
    let mut in_persona = false;
    let mut offset = 0usize;

    for chunk in content.split_inclusive('\n') {
        let line = chunk.trim_end_matches(&['\r', '\n'][..]);
        let trimmed = line.trim();

        if let Some(ref end_marker) = in_managed_end {
            if trimmed == end_marker {
                in_managed_end = None;
            }
        } else if in_persona {
            if trimmed.contains("<!-- /gentle-ai:persona")
                || trimmed.contains("<!-- gentle-ai:persona:end -->")
            {
                in_persona = false;
            }
        } else if let Some(ch) = is_fence_toggle(line) {
            if active_fence == Some(ch) {
                active_fence = None;
            } else if active_fence.is_none() {
                active_fence = Some(ch);
            }
        } else if active_fence.is_none() {
            if let Some(key) = parse_managed_start_key(trimmed) {
                in_managed_end = Some(managed_end_marker_for(&key));
            } else if trimmed.contains("<!-- gentle-ai:persona")
                && !trimmed.contains("<!-- /gentle-ai:persona")
                && !trimmed.contains("<!-- gentle-ai:persona:end -->")
            {
                in_persona = true;
            } else if is_top_level_heading(line) {
                heading_starts.push((offset, line.trim_end().to_string()));
            }
        }

        offset += chunk.len();
    }

    let mut sections = Vec::with_capacity(heading_starts.len());
    for (idx, (start, heading)) in heading_starts.iter().enumerate() {
        let end = heading_starts
            .get(idx + 1)
            .map(|(next_start, _)| *next_start)
            .unwrap_or(content.len());
        let slice = &content[*start..end];
        let has_protected = slice.lines().any(line_has_protected_marker);
        sections.push(MarkdownSection {
            start: *start,
            end,
            heading: heading.clone(),
            eligible: !has_protected,
        });
    }
    sections
}

fn format_pointer(heading: &str, reference_path: &Path) -> String {
    let display_path = reference_path.to_string_lossy().replace('\\', "/");
    format!(
        "{heading}\n\n> Externalized for Turn-0 token budget: read `{display_path}` on demand when executing this workflow.\n\n"
    )
}

fn trim_single_host(
    home: &Path,
    host: HarnessHost,
    opts: &TrimRulesOptions,
) -> Result<(HostTrimResult, Vec<PendingFileWrite>)> {
    let rule_path = host_rule_root(host, home);
    let rule_path_str = rule_path.to_string_lossy().into_owned();

    if !is_single_file_host(host) {
        return Ok((
            HostTrimResult {
                host,
                rule_path: rule_path_str,
                bytes_before: 0,
                bytes_after: 0,
                over_budget_before: false,
                over_budget_after: false,
                deduped_blocks: 0,
                extracted: Vec::new(),
                skipped_reason: Some("host uses directory-based rules, not a single file".to_string()),
            },
            Vec::new(),
        ));
    }

    // Validate target path for symlink escapes and traversal even before reading.
    validate_path_within_root(home, &rule_path)?;

    if !rule_path.is_file() {
        return Ok((
            HostTrimResult {
                host,
                rule_path: rule_path_str,
                bytes_before: 0,
                bytes_after: 0,
                over_budget_before: false,
                over_budget_after: false,
                deduped_blocks: 0,
                extracted: Vec::new(),
                skipped_reason: Some("rule file does not exist".to_string()),
            },
            Vec::new(),
        ));
    }

    let budget_before = compute_host_rule_budget(host, home, &BTreeMap::new());
    let original = fs::read_to_string(&rule_path)?;
    let bytes_before = original.len();

    // Step A: Deduplicate repeated Kite managed delimited blocks.
    let (mut current, deduped_blocks) = dedupe_delimited_blocks(&original);

    // Step B: Losslessly externalize largest eligible non-protected sections until <= max_bytes.
    let refs_dir = rule_path
        .parent()
        .ok_or_else(|| {
            CtxError::InvalidInput(format!("rule path '{}' has no parent", rule_path.display()))
        })?
        .join("references");

    let mut used_slugs: BTreeSet<String> = BTreeSet::new();
    let mut extracted: Vec<ExtractedSection> = Vec::new();
    let mut pending_writes: Vec<PendingFileWrite> = Vec::new();

    while current.len() > opts.max_bytes {
        let sections = parse_top_level_sections(&current);
        let candidate = sections
            .into_iter()
            .filter(|s| s.eligible && (s.end - s.start) >= opts.min_section_bytes)
            .max_by_key(|s| s.end - s.start);

        let Some(section) = candidate else {
            break;
        };

        let base_slug = slugify_heading(&section.heading);
        let mut slug = base_slug.clone();
        let mut suffix = 2usize;
        while used_slugs.contains(&slug) {
            slug = format!("{base_slug}-{suffix}");
            suffix += 1;
        }
        used_slugs.insert(slug.clone());

        let ref_path = refs_dir.join(format!("{slug}.md"));
        validate_path_within_root(home, &ref_path)?;

        let original_section = current[section.start..section.end].to_string();
        let pointer = format_pointer(&section.heading, &ref_path);
        if pointer.len() >= original_section.len() {
            break;
        }

        let mut next = String::with_capacity(current.len() - original_section.len() + pointer.len());
        next.push_str(&current[..section.start]);
        next.push_str(&pointer);
        next.push_str(&current[section.end..]);
        current = next;

        extracted.push(ExtractedSection {
            heading: section.heading,
            slug,
            reference_path: ref_path.to_string_lossy().into_owned(),
            original_bytes: original_section.len(),
            pointer_bytes: pointer.len(),
        });

        pending_writes.push(PendingFileWrite {
            host,
            target_path: ref_path,
            new_bytes: original_section.into_bytes(),
        });
    }

    let bytes_after = current.len();
    let changed = current != original;

    if changed {
        pending_writes.push(PendingFileWrite {
            host,
            target_path: rule_path,
            new_bytes: current.clone().into_bytes(),
        });
    }

    let mut override_map = BTreeMap::new();
    override_map.insert(PathBuf::from(&rule_path_str), Some(current));
    let budget_after = compute_host_rule_budget(host, home, &override_map);

    let skipped_reason = if !changed && bytes_before <= opts.max_bytes {
        Some("already within budget".to_string())
    } else if !changed && bytes_before > opts.max_bytes {
        Some("no eligible oversized non-protected sections found".to_string())
    } else {
        None
    };

    Ok((
        HostTrimResult {
            host,
            rule_path: rule_path_str,
            bytes_before,
            bytes_after,
            over_budget_before: budget_before.over_budget,
            over_budget_after: budget_after.over_budget,
            deduped_blocks,
            extracted,
            skipped_reason,
        },
        if changed { pending_writes } else { Vec::new() },
    ))
}

/// Losslessly trim oversized single-file host `always_on` rule documents below `opts.max_bytes`
/// by deduplicating managed blocks and externalizing large inline sections to `references/*.md`.
///
/// When `!opts.dry_run` and at least one file changes, writes a transactional [`BackupManifest`]
/// compatible with [`crate::harness::rollback_backup`] before atomically writing any files.
pub fn trim_host_always_on_rules(
    home: &Path,
    kite_home: &Path,
    opts: &TrimRulesOptions,
) -> Result<TrimRulesReport> {
    let target_hosts: Vec<HarnessHost> = if opts.hosts.is_empty() {
        let empty = BTreeMap::new();
        SINGLE_FILE_HOSTS
            .iter()
            .copied()
            .filter(|host| {
                let path = host_rule_root(*host, home);
                if !path.is_file() {
                    return false;
                }
                let budget = compute_host_rule_budget(*host, home, &empty);
                budget.total_bytes > opts.max_bytes
            })
            .collect()
    } else {
        opts.hosts.clone()
    };

    let mut results = Vec::with_capacity(target_hosts.len());
    let mut all_writes: Vec<PendingFileWrite> = Vec::new();

    for host in target_hosts {
        let (result, writes) = trim_single_host(home, host, opts)?;
        results.push(result);
        all_writes.extend(writes);
    }

    if opts.dry_run || all_writes.is_empty() {
        return Ok(TrimRulesReport {
            dry_run: opts.dry_run,
            backup_id: None,
            backup_manifest_path: None,
            results,
        });
    }

    // Re-validate every target path before creating backup artifacts or writing files.
    for write in &all_writes {
        validate_path_within_root(home, &write.target_path)?;
    }

    // Step C: Persist full transactional backup manifest before mutating any host files.
    let now = now_unix_secs();
    let backup_id = next_trim_backup_id(now);
    let backup_dir = backups_root_dir(kite_home).join(&backup_id);
    let files_dir = backup_dir.join("files");
    fs::create_dir_all(&files_dir)?;

    let mut manifest_entries = Vec::with_capacity(all_writes.len());
    for (entry_idx, write) in all_writes.iter().enumerate() {
        let existed = write.target_path.is_file();
        let (backup_file, sha256_before, action) = if existed {
            let raw = fs::read(&write.target_path)?;
            let digest = sha256_bytes(&raw);
            let rel_bak = format!("files/{entry_idx:03}.bak");
            atomic_write_bytes(&backup_dir.join(&rel_bak), &raw)?;
            (Some(rel_bak), Some(digest), PlanActionKind::Update)
        } else {
            (None, None, PlanActionKind::Create)
        };

        manifest_entries.push(BackupFileEntry {
            index: entry_idx,
            host: write.host,
            action,
            target_path: write.target_path.to_string_lossy().into_owned(),
            backup_file,
            existed,
            sha256_before,
            sha256_after: Some(sha256_bytes(&write.new_bytes)),
        });
    }

    let manifest = BackupManifest {
        backup_id: backup_id.clone(),
        created_at: now,
        home_dir: home.to_string_lossy().into_owned(),
        profile: HarnessProfile::Balanced,
        replace_external_memory: false,
        reason: "harness_trim_rules".to_string(),
        files: manifest_entries,
    };

    let manifest_path = backup_dir.join("manifest.json");
    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    atomic_write_bytes(&manifest_path, &manifest_bytes)?;

    // Write reference files and updated rule files atomically; auto-rollback on any error.
    for write in &all_writes {
        if let Err(err) = validate_path_within_root(home, &write.target_path)
            .and_then(|_| atomic_write_bytes(&write.target_path, &write.new_bytes))
        {
            let _ = crate::harness::backup::rollback_backup(kite_home, &backup_id);
            return Err(err);
        }
    }

    Ok(TrimRulesReport {
        dry_run: false,
        backup_id: Some(backup_id),
        backup_manifest_path: Some(manifest_path.to_string_lossy().into_owned()),
        results,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::harness::backup::rollback_backup;

    fn make_synthetic_rule(title: &str) -> String {
        let mut out = String::new();
        out.push_str(&format!("# {title}\n\n"));
        out.push_str("<!-- gentle-ai:persona -->\n");
        out.push_str("## Persona\n\nKeep responses concise and grounded in evidence.\n");
        out.push_str("<!-- /gentle-ai:persona -->\n\n");

        out.push_str("<!-- kite-dispatch:start -->\n");
        out.push_str("## Kite Dispatch\n\nUse Kite subagents when KITE_DISPATCH=1.\n");
        out.push_str("<!-- kite-dispatch:end -->\n\n");

        out.push_str("<!-- kite-harness:memory:start -->\n");
        out.push_str("## Kite Memory\n\nResolve project key before reading memory.\n");
        out.push_str("<!-- kite-harness:memory:end -->\n\n");

        // Large inline sections totaling > 95 KB
        let sections = [
            ("Implementation Routing", 32_000usize),
            ("Agent Teams Orchestrator", 22_000usize),
            ("General Delegation Rules", 16_000usize),
            ("Delivery Policy Details", 14_000usize),
            ("Atomic Lifecycle Manual", 7_000usize),
            ("CodeGraph Reference Guide", 5_000usize),
        ];
        for (name, size) in sections {
            out.push_str(&format!("## {name}\n\n"));
            out.push_str("```markdown\n## Not A Real Heading Inside Fence\n```\n\n");
            let line = format!("Detailed rule instruction for {name} keeping all nuance intact.\n");
            let repeats = size / line.len();
            for _ in 0..repeats {
                out.push_str(&line);
            }
            out.push('\n');
        }
        out
    }

    #[test]
    fn dry_run_reports_exact_bytes_without_touching_disk() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let kite_home = home.join(".kite");
        let claude_dir = home.join(".claude");
        fs::create_dir_all(&claude_dir).unwrap();

        let rule_path = claude_dir.join("CLAUDE.md");
        let content = make_synthetic_rule("Claude Instructions");
        assert!(content.len() > 90_000);
        fs::write(&rule_path, &content).unwrap();

        let report = trim_host_always_on_rules(
            &home,
            &kite_home,
            &TrimRulesOptions {
                hosts: vec![HarnessHost::Claude],
                max_bytes: DEFAULT_TRIM_MAX_BYTES,
                min_section_bytes: DEFAULT_MIN_SECTION_BYTES,
                dry_run: true,
            },
        )
        .unwrap();

        assert!(report.dry_run);
        assert!(report.backup_id.is_none());
        assert_eq!(report.results.len(), 1);
        let res = &report.results[0];
        assert_eq!(res.bytes_before, content.len());
        assert!(res.bytes_after <= DEFAULT_TRIM_MAX_BYTES);
        assert!(res.over_budget_before);
        assert!(!res.over_budget_after);
        assert!(!res.extracted.is_empty());

        // Disk remains completely untouched.
        assert_eq!(fs::read_to_string(&rule_path).unwrap(), content);
        assert!(!claude_dir.join("references").exists());
        assert!(!backups_root_dir(&kite_home).exists());
    }

    #[test]
    fn real_run_trims_claude_and_codex_and_rollback_restores_byte_for_byte() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let kite_home = home.join(".kite");
        let claude_dir = home.join(".claude");
        let codex_dir = home.join(".codex");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::create_dir_all(&codex_dir).unwrap();

        let claude_path = claude_dir.join("CLAUDE.md");
        let codex_path = codex_dir.join("AGENTS.md");
        let claude_orig = make_synthetic_rule("Claude Instructions");
        let codex_orig = make_synthetic_rule("Codex Instructions");
        fs::write(&claude_path, &claude_orig).unwrap();
        fs::write(&codex_path, &codex_orig).unwrap();

        let report = trim_host_always_on_rules(
            &home,
            &kite_home,
            &TrimRulesOptions {
                hosts: Vec::new(), // auto-detect single-file over-budget hosts
                max_bytes: DEFAULT_TRIM_MAX_BYTES,
                min_section_bytes: DEFAULT_MIN_SECTION_BYTES,
                dry_run: false,
            },
        )
        .unwrap();

        assert!(!report.dry_run);
        let backup_id = report.backup_id.clone().expect("backup_id must be set");
        assert!(report.backup_manifest_path.is_some());
        assert_eq!(report.results.len(), 2);

        for res in &report.results {
            assert!(res.over_budget_before);
            assert!(!res.over_budget_after);
            assert!(res.bytes_after <= DEFAULT_TRIM_MAX_BYTES);
            assert!(!res.extracted.is_empty());

            let trimmed = fs::read_to_string(&res.rule_path).unwrap();
            assert!(trimmed.contains("<!-- gentle-ai:persona -->"));
            assert!(trimmed.contains("<!-- kite-dispatch:start -->"));
            assert!(trimmed.contains("<!-- kite-harness:memory:start -->"));
            assert!(!trimmed.contains("Detailed rule instruction for Implementation Routing"));

            for sec in &res.extracted {
                let ref_bytes = fs::read_to_string(&sec.reference_path).unwrap();
                assert!(ref_bytes.starts_with(&sec.heading));
                assert_eq!(ref_bytes.len(), sec.original_bytes);
            }

            let budget = compute_host_rule_budget(res.host, &home, &BTreeMap::new());
            assert!(!budget.over_budget);
        }

        // Verify rollback restores exact original files and deletes created references.
        let created_refs: Vec<PathBuf> = report
            .results
            .iter()
            .flat_map(|r| r.extracted.iter().map(|e| PathBuf::from(&e.reference_path)))
            .collect();
        for ref_p in &created_refs {
            assert!(ref_p.is_file());
        }

        let rb = rollback_backup(&kite_home, &backup_id).unwrap();
        assert_eq!(rb.restored_files.len(), 2);
        assert_eq!(rb.removed_files.len(), created_refs.len());

        assert_eq!(fs::read_to_string(&claude_path).unwrap(), claude_orig);
        assert_eq!(fs::read_to_string(&codex_path).unwrap(), codex_orig);
        for ref_p in &created_refs {
            assert!(!ref_p.exists());
        }
    }

    #[test]
    fn dedupes_duplicate_managed_blocks_keeping_latest() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let kite_home = home.join(".kite");
        let claude_dir = home.join(".claude");
        fs::create_dir_all(&claude_dir).unwrap();

        let content = "\
# Rules

<!-- kite-harness:memory:start -->
OLD MEMORY BLOCK
<!-- kite-harness:memory:end -->

<!-- kite-dispatch:start -->
OLD DISPATCH BLOCK
<!-- kite-dispatch:end -->

## User Notes
Keep me verbatim.

<!-- kite-harness:memory:start -->
NEW MEMORY BLOCK
<!-- kite-harness:memory:end -->

<!-- kite-dispatch:start -->
NEW DISPATCH BLOCK
<!-- kite-dispatch:end -->
";
        let rule_path = claude_dir.join("CLAUDE.md");
        fs::write(&rule_path, content).unwrap();

        let report = trim_host_always_on_rules(
            &home,
            &kite_home,
            &TrimRulesOptions {
                hosts: vec![HarnessHost::Claude],
                max_bytes: DEFAULT_TRIM_MAX_BYTES,
                min_section_bytes: DEFAULT_MIN_SECTION_BYTES,
                dry_run: false,
            },
        )
        .unwrap();

        assert_eq!(report.results[0].deduped_blocks, 2);
        let after = fs::read_to_string(&rule_path).unwrap();
        assert!(!after.contains("OLD MEMORY BLOCK"));
        assert!(!after.contains("OLD DISPATCH BLOCK"));
        assert!(after.contains("NEW MEMORY BLOCK"));
        assert!(after.contains("NEW DISPATCH BLOCK"));
        assert!(after.contains("Keep me verbatim."));
    }

    #[test]
    fn symlink_target_is_rejected_without_mutations() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let kite_home = home.join(".kite");
        let claude_dir = home.join(".claude");
        let outside_dir = tmp.path().join("outside");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::create_dir_all(&outside_dir).unwrap();

        let outside_file = outside_dir.join("real.md");
        let outside_content = "# Real\n\nDo not touch.\n";
        fs::write(&outside_file, outside_content).unwrap();

        let symlink_path = claude_dir.join("CLAUDE.md");
        #[cfg(unix)]
        let linked = std::os::unix::fs::symlink(&outside_file, &symlink_path).is_ok();
        #[cfg(windows)]
        let linked = std::os::windows::fs::symlink_file(&outside_file, &symlink_path).is_ok();

        if !linked {
            // Windows without Developer Mode / elevated symlink privilege: verify helper directly
            // remains tested by non-symlink refusal paths and skip OS symlink creation.
            return;
        }

        let err = trim_host_always_on_rules(
            &home,
            &kite_home,
            &TrimRulesOptions {
                hosts: vec![HarnessHost::Claude],
                max_bytes: DEFAULT_TRIM_MAX_BYTES,
                min_section_bytes: DEFAULT_MIN_SECTION_BYTES,
                dry_run: false,
            },
        );
        assert!(err.is_err());
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), outside_content);
        assert!(!backups_root_dir(&kite_home).exists());
    }
}
