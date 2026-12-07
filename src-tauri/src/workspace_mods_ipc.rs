//! Strictly read-only workspace introspection IPC commands for interactive Mods
//! (`scripts-runner` and `git-timeline`). Zero shell execution, bounded file reads,
//! canonical directory validation, and hidden git invocation via `crate::git::run_git`.

use crate::git::{parse_porcelain_v2, run_git};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

const MAX_MANIFEST_READ_BYTES: usize = 64 * 1024;
const DEFAULT_TIMELINE_LIMIT: u32 = 24;
const MIN_TIMELINE_LIMIT: u32 = 1;
const MAX_TIMELINE_LIMIT: u32 = 50;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceScriptEntry {
    pub id: String,
    pub name: String,
    pub command: String,
    pub runner: String,
    pub source_file: String,
    pub category: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceScriptsDto {
    pub workspace_path: String,
    pub scripts: Vec<WorkspaceScriptEntry>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitBranchSummary {
    pub name: String,
    pub is_current: bool,
    pub commit_short_hash: Option<String>,
    pub upstream: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitWorktreeSummary {
    pub path: String,
    pub branch: Option<String>,
    pub head_short_hash: Option<String>,
    pub is_bare: bool,
    pub is_detached: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitNode {
    pub hash: String,
    pub short_hash: String,
    pub subject: String,
    pub author: String,
    pub relative_time: String,
    pub refs: Vec<String>,
    pub parents: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitTimelineSnapshotDto {
    pub workspace_path: String,
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub ahead: u32,
    pub behind: u32,
    pub dirty_count: u32,
    pub branches: Vec<GitBranchSummary>,
    pub worktrees: Vec<GitWorktreeSummary>,
    pub commits: Vec<GitCommitNode>,
}

fn clean_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(stripped) = raw.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{stripped}");
        }
        if let Some(stripped) = raw.strip_prefix(r"\\?\") {
            return stripped.to_string();
        }
    }
    raw.into_owned()
}

fn validate_workspace_dir(workspace_path: &str) -> Result<PathBuf, String> {
    let trimmed = workspace_path.trim();
    if trimmed.is_empty() {
        return Err("Workspace path cannot be empty.".to_string());
    }
    let candidate = Path::new(trimmed);
    let canonical = fs::canonicalize(candidate)
        .map_err(|err| format!("Invalid workspace directory '{trimmed}': {err}"))?;
    let meta = fs::metadata(&canonical)
        .map_err(|err| format!("Unable to inspect workspace directory '{trimmed}': {err}"))?;
    if !meta.is_dir() {
        return Err(format!("Workspace path '{trimmed}' is not a directory."));
    }
    Ok(canonical)
}

fn read_bounded_workspace_file(canon_dir: &Path, filename: &str) -> Result<Option<String>, String> {
    let candidate = canon_dir.join(filename);
    if !candidate.exists() {
        return Ok(None);
    }
    let canon_file = match fs::canonicalize(&candidate) {
        Ok(p) => p,
        Err(_) => return Ok(None),
    };
    if !canon_file.starts_with(canon_dir) {
        return Err(format!(
            "Refusing to read '{filename}' outside canonical workspace root."
        ));
    }
    let meta = match fs::metadata(&canon_file) {
        Ok(m) => m,
        Err(_) => return Ok(None),
    };
    if !meta.is_file() {
        return Ok(None);
    }
    if meta.len() > MAX_MANIFEST_READ_BYTES as u64 {
        return Ok(None);
    }

    let file = File::open(&canon_file)
        .map_err(|err| format!("Failed opening '{filename}': {err}"))?;
    let mut buf = Vec::with_capacity(meta.len() as usize);
    file.take((MAX_MANIFEST_READ_BYTES + 1) as u64)
        .read_to_end(&mut buf)
        .map_err(|err| format!("Failed reading '{filename}': {err}"))?;

    if buf.len() > MAX_MANIFEST_READ_BYTES {
        return Ok(None);
    }

    Ok(String::from_utf8(buf).ok())
}

fn has_token(haystack_lower: &str, token: &str) -> bool {
    haystack_lower
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|part| part == token)
}

pub(crate) fn classify_script_category(name: &str, body: Option<&str>) -> String {
    let name_lower = name.trim().to_ascii_lowercase();
    let body_lower = body.unwrap_or("").trim().to_ascii_lowercase();

    for tok in ["test", "spec", "e2e", "vitest", "jest", "pytest", "playwright", "verify"] {
        if has_token(&name_lower, tok) || has_token(&body_lower, tok) {
            return "test".to_string();
        }
    }
    for tok in [
        "lint", "check", "typecheck", "tsc", "fmt", "format", "clippy", "eslint", "prettier",
        "audit",
    ] {
        if has_token(&name_lower, tok) || has_token(&body_lower, tok) {
            return "lint".to_string();
        }
    }
    for tok in ["dev", "start", "serve", "watch", "preview", "run"] {
        if has_token(&name_lower, tok) {
            return "dev".to_string();
        }
    }
    for tok in ["build", "compile", "bundle", "package", "release", "dist", "clean"] {
        if has_token(&name_lower, tok) || has_token(&body_lower, tok) {
            return "build".to_string();
        }
    }
    "other".to_string()
}

fn parse_package_json_scripts(raw: &str, out: &mut Vec<WorkspaceScriptEntry>) {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw) else {
        return;
    };
    let Some(scripts_obj) = val.get("scripts").and_then(|v| v.as_object()) else {
        return;
    };
    for (name, cmd_val) in scripts_obj {
        let trimmed_name = name.trim();
        let Some(cmd_body) = cmd_val.as_str().map(str::trim) else {
            continue;
        };
        if trimmed_name.is_empty() || cmd_body.is_empty() {
            continue;
        }
        out.push(WorkspaceScriptEntry {
            id: format!("npm:{trimmed_name}"),
            name: trimmed_name.to_string(),
            command: format!("npm run {trimmed_name}"),
            runner: "npm".to_string(),
            source_file: "package.json".to_string(),
            category: classify_script_category(trimmed_name, Some(cmd_body)),
        });
    }
}

fn strip_toml_line_comment(line: &str) -> &str {
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;
    for (idx, ch) in line.char_indices() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_double {
            if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_double = false;
            }
            continue;
        }
        if in_single {
            if ch == '\'' {
                in_single = false;
            }
            continue;
        }
        match ch {
            '"' => in_double = true,
            '\'' => in_single = true,
            '#' => return &line[..idx],
            _ => {}
        }
    }
    line
}

fn is_safe_identifier(raw: &str) -> bool {
    static IDENT_RE: OnceLock<Regex> = OnceLock::new();
    let re = IDENT_RE.get_or_init(|| {
        Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,48}$").expect("valid identifier regex")
    });
    re.is_match(raw)
}

fn parse_cargo_toml_scripts(raw: &str, out: &mut Vec<WorkspaceScriptEntry>) {
    let mut has_package = false;
    let mut has_workspace = false;
    let mut in_bin_section = false;
    let mut bin_names: Vec<String> = Vec::new();
    let mut seen_bins = HashSet::new();

    for raw_line in raw.lines() {
        let line = strip_toml_line_comment(raw_line).trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with("[[") && line.ends_with("]]") {
            let section = line[2..line.len() - 2].trim();
            in_bin_section = section == "bin";
            continue;
        }
        if line.starts_with('[') && line.ends_with(']') {
            let section = line[1..line.len() - 1].trim();
            in_bin_section = false;
            if section == "package" {
                has_package = true;
            } else if section == "workspace" {
                has_workspace = true;
            }
            continue;
        }
        if in_bin_section {
            if let Some((key, val)) = line.split_once('=') {
                if key.trim() == "name" {
                    let unquoted = val.trim().trim_matches('"').trim_matches('\'').trim();
                    if is_safe_identifier(unquoted) && seen_bins.insert(unquoted.to_string()) {
                        bin_names.push(unquoted.to_string());
                    }
                }
            }
        }
    }

    if !has_package && !has_workspace && bin_names.is_empty() {
        return;
    }

    out.push(WorkspaceScriptEntry {
        id: "cargo:check".to_string(),
        name: "check".to_string(),
        command: "cargo check".to_string(),
        runner: "cargo".to_string(),
        source_file: "Cargo.toml".to_string(),
        category: "lint".to_string(),
    });
    out.push(WorkspaceScriptEntry {
        id: "cargo:test".to_string(),
        name: "test".to_string(),
        command: "cargo test".to_string(),
        runner: "cargo".to_string(),
        source_file: "Cargo.toml".to_string(),
        category: "test".to_string(),
    });
    out.push(WorkspaceScriptEntry {
        id: "cargo:build".to_string(),
        name: "build".to_string(),
        command: "cargo build".to_string(),
        runner: "cargo".to_string(),
        source_file: "Cargo.toml".to_string(),
        category: "build".to_string(),
    });

    if !bin_names.is_empty() {
        for bin in bin_names {
            out.push(WorkspaceScriptEntry {
                id: format!("cargo:run:{bin}"),
                name: format!("run:{bin}"),
                command: format!("cargo run --bin {bin}"),
                runner: "cargo".to_string(),
                source_file: "Cargo.toml".to_string(),
                category: "dev".to_string(),
            });
        }
    } else if has_package {
        out.push(WorkspaceScriptEntry {
            id: "cargo:run".to_string(),
            name: "run".to_string(),
            command: "cargo run".to_string(),
            runner: "cargo".to_string(),
            source_file: "Cargo.toml".to_string(),
            category: "dev".to_string(),
        });
    }
}

fn parse_makefile_scripts(raw: &str, out: &mut Vec<WorkspaceScriptEntry>) {
    static TARGET_RE: OnceLock<Regex> = OnceLock::new();
    let re = TARGET_RE.get_or_init(|| {
        Regex::new(r"^([a-zA-Z0-9][a-zA-Z0-9_.-]{0,48}):(?:[^=]|$)").expect("valid makefile regex")
    });

    let mut seen = HashSet::new();
    for line in raw.lines() {
        if line.starts_with(['\t', ' ', '#']) {
            continue;
        }
        let Some(caps) = re.captures(line) else {
            continue;
        };
        let Some(target_match) = caps.get(1) else {
            continue;
        };
        let target = target_match.as_str();
        if !seen.insert(target.to_string()) {
            continue;
        }
        out.push(WorkspaceScriptEntry {
            id: format!("make:{target}"),
            name: target.to_string(),
            command: format!("make {target}"),
            runner: "make".to_string(),
            source_file: "Makefile".to_string(),
            category: classify_script_category(target, None),
        });
    }
}

pub fn list_workspace_scripts_sync(workspace_path: &str) -> Result<WorkspaceScriptsDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let display_path = clean_display_path(&canon_dir);
    let mut scripts = Vec::new();

    if let Some(pkg_raw) = read_bounded_workspace_file(&canon_dir, "package.json")? {
        parse_package_json_scripts(&pkg_raw, &mut scripts);
    }
    if let Some(cargo_raw) = read_bounded_workspace_file(&canon_dir, "Cargo.toml")? {
        parse_cargo_toml_scripts(&cargo_raw, &mut scripts);
    }
    if let Some(make_raw) = read_bounded_workspace_file(&canon_dir, "Makefile")? {
        parse_makefile_scripts(&make_raw, &mut scripts);
    }

    Ok(WorkspaceScriptsDto {
        workspace_path: display_path,
        scripts,
    })
}

fn parse_branches_output(raw: &str) -> Vec<GitBranchSummary> {
    let mut branches = Vec::new();
    for line in raw.lines() {
        if line.trim().is_empty() {
            continue;
        }
        let mut parts = line.splitn(4, '\t');
        let head_flag = parts.next().unwrap_or("").trim();
        let name = parts.next().unwrap_or("").trim();
        let short_hash = parts.next().unwrap_or("").trim();
        let upstream = parts.next().unwrap_or("").trim();

        if name.is_empty() {
            continue;
        }

        branches.push(GitBranchSummary {
            name: name.to_string(),
            is_current: head_flag == "*",
            commit_short_hash: if short_hash.is_empty() {
                None
            } else {
                Some(short_hash.to_string())
            },
            upstream: if upstream.is_empty() {
                None
            } else {
                Some(upstream.to_string())
            },
        });
    }
    branches
}

fn parse_worktrees_porcelain(raw: &str) -> Vec<GitWorktreeSummary> {
    let mut worktrees = Vec::new();
    let mut current: Option<GitWorktreeSummary> = None;

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if let Some(wt) = current.take() {
                worktrees.push(wt);
            }
            continue;
        }

        if let Some(path) = trimmed.strip_prefix("worktree ") {
            if let Some(wt) = current.take() {
                worktrees.push(wt);
            }
            current = Some(GitWorktreeSummary {
                path: path.trim().to_string(),
                branch: None,
                head_short_hash: None,
                is_bare: false,
                is_detached: false,
            });
        } else if let Some(wt) = current.as_mut() {
            if let Some(head) = trimmed.strip_prefix("HEAD ") {
                let sha = head.trim();
                if !sha.is_empty() {
                    wt.head_short_hash = Some(sha.chars().take(7).collect());
                }
            } else if let Some(branch_ref) = trimmed.strip_prefix("branch ") {
                let b = branch_ref.trim();
                let short = b.strip_prefix("refs/heads/").unwrap_or(b);
                if !short.is_empty() {
                    wt.branch = Some(short.to_string());
                }
            } else if trimmed == "bare" {
                wt.is_bare = true;
            } else if trimmed == "detached" {
                wt.is_detached = true;
            }
        }
    }

    if let Some(wt) = current.take() {
        worktrees.push(wt);
    }
    worktrees
}

fn parse_git_log_records(raw: &str) -> Vec<GitCommitNode> {
    let mut commits = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed_record = record.trim_matches(['\r', '\n']);
        if trimmed_record.is_empty() {
            continue;
        }
        let fields: Vec<&str> = trimmed_record.split('\x1f').collect();
        if fields.len() < 7 {
            continue;
        }
        let hash = fields[0].trim();
        if hash.is_empty() {
            continue;
        }
        let short_hash = fields[1].trim();
        let subject = fields[2].trim();
        let author = fields[3].trim();
        let relative_time = fields[4].trim();
        let refs = fields[5]
            .split(',')
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .map(ToString::to_string)
            .collect();
        let parents = fields[6]
            .split_whitespace()
            .filter(|p| !p.is_empty())
            .map(ToString::to_string)
            .collect();

        commits.push(GitCommitNode {
            hash: hash.to_string(),
            short_hash: short_hash.to_string(),
            subject: subject.to_string(),
            author: author.to_string(),
            relative_time: relative_time.to_string(),
            refs,
            parents,
        });
    }
    commits
}

pub fn list_git_timeline_snapshot_sync(
    workspace_path: &str,
    limit: Option<u32>,
) -> Result<GitTimelineSnapshotDto, String> {
    let canon_dir = validate_workspace_dir(workspace_path)?;
    let display_path = clean_display_path(&canon_dir);
    let effective_limit = limit
        .unwrap_or(DEFAULT_TIMELINE_LIMIT)
        .clamp(MIN_TIMELINE_LIMIT, MAX_TIMELINE_LIMIT);

    let inside = run_git(&canon_dir, &["rev-parse", "--is-inside-work-tree"])
        .map_err(|err| err.message)?;
    let is_repo = inside.status.success()
        && String::from_utf8_lossy(&inside.stdout).trim() == "true";

    if !is_repo {
        return Ok(GitTimelineSnapshotDto {
            workspace_path: display_path,
            is_git_repo: false,
            branch: None,
            ahead: 0,
            behind: 0,
            dirty_count: 0,
            branches: Vec::new(),
            worktrees: Vec::new(),
            commits: Vec::new(),
        });
    }

    let status_out = run_git(&canon_dir, &["status", "--porcelain=v2", "--branch"])
        .map_err(|err| err.message)?;
    let (branch, upstream, dirty_files) = if status_out.status.success() {
        parse_porcelain_v2(&String::from_utf8_lossy(&status_out.stdout))
    } else {
        (None, None, Vec::new())
    };

    let branches_out = run_git(
        &canon_dir,
        &[
            "for-each-ref",
            "--format=%(HEAD)\t%(refname:short)\t%(objectname:short)\t%(upstream:short)",
            "refs/heads",
        ],
    )
    .map_err(|err| err.message)?;
    let branches = if branches_out.status.success() {
        parse_branches_output(&String::from_utf8_lossy(&branches_out.stdout))
    } else {
        Vec::new()
    };

    let worktrees_out =
        run_git(&canon_dir, &["worktree", "list", "--porcelain"]).map_err(|err| err.message)?;
    let worktrees = if worktrees_out.status.success() {
        parse_worktrees_porcelain(&String::from_utf8_lossy(&worktrees_out.stdout))
    } else {
        Vec::new()
    };

    let limit_str = effective_limit.to_string();
    let log_out = run_git(
        &canon_dir,
        &[
            "log",
            "--date=relative",
            "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%cr%x1f%D%x1f%P%x1e",
            "-n",
            &limit_str,
        ],
    )
    .map_err(|err| err.message)?;
    let commits = if log_out.status.success() {
        parse_git_log_records(&String::from_utf8_lossy(&log_out.stdout))
    } else {
        Vec::new()
    };

    Ok(GitTimelineSnapshotDto {
        workspace_path: display_path,
        is_git_repo: true,
        branch,
        ahead: upstream.as_ref().map(|u| u.ahead as u32).unwrap_or(0),
        behind: upstream.as_ref().map(|u| u.behind as u32).unwrap_or(0),
        dirty_count: dirty_files.len() as u32,
        branches,
        worktrees,
        commits,
    })
}

#[tauri::command]
pub async fn list_workspace_scripts(
    workspace_path: String,
) -> Result<WorkspaceScriptsDto, String> {
    tauri::async_runtime::spawn_blocking(move || list_workspace_scripts_sync(&workspace_path))
        .await
        .map_err(|err| format!("list_workspace_scripts task failed: {err}"))?
}

#[tauri::command]
pub async fn list_git_timeline_snapshot(
    workspace_path: String,
    limit: Option<u32>,
) -> Result<GitTimelineSnapshotDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        list_git_timeline_snapshot_sync(&workspace_path, limit)
    })
    .await
    .map_err(|err| format!("list_git_timeline_snapshot task failed: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    struct TempDirGuard {
        path: PathBuf,
    }

    impl TempDirGuard {
        fn new(label: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "kite-workspace-mods-{label}-{}-{}",
                std::process::id(),
                Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self { path: dir }
        }
    }

    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    #[test]
    fn parses_package_json_cargo_toml_and_makefile_scripts_with_categories() {
        let tmp = TempDirGuard::new("scripts");
        fs::write(
            tmp.path.join("package.json"),
            r#"{
              "name": "demo",
              "scripts": {
                "dev": "vite",
                "test": "vitest run",
                "build": "vite build",
                "lint": "eslint .",
                "seed": "node scripts/seed.mjs"
              }
            }"#,
        )
        .unwrap();
        fs::write(
            tmp.path.join("Cargo.toml"),
            r#"[workspace]
members = ["."]

[package]
name = "demo-crate"
version = "0.1.0"

[[bin]]
name = "demo-cli"
path = "src/main.rs"
"#,
        )
        .unwrap();
        fs::write(
            tmp.path.join("Makefile"),
            r#".PHONY: build test
CC := gcc
dev-up:
	echo up
verify-all:
	echo ok
build_release:
	cargo build --release
"#,
        )
        .unwrap();

        let dto = list_workspace_scripts_sync(tmp.path.to_string_lossy().as_ref())
            .expect("scripts should parse");
        assert!(!dto.workspace_path.is_empty());

        let find = |id: &str| dto.scripts.iter().find(|s| s.id == id).cloned();
        assert_eq!(find("npm:dev").unwrap().category, "dev");
        assert_eq!(find("npm:dev").unwrap().runner, "npm");
        assert_eq!(find("npm:dev").unwrap().source_file, "package.json");
        assert_eq!(find("npm:test").unwrap().category, "test");
        assert_eq!(find("npm:build").unwrap().category, "build");
        assert_eq!(find("npm:lint").unwrap().category, "lint");
        assert_eq!(find("npm:seed").unwrap().category, "other");

        assert_eq!(find("cargo:check").unwrap().command, "cargo check");
        assert_eq!(find("cargo:test").unwrap().command, "cargo test");
        assert_eq!(find("cargo:build").unwrap().command, "cargo build");
        assert_eq!(
            find("cargo:run:demo-cli").unwrap().command,
            "cargo run --bin demo-cli"
        );

        assert_eq!(find("make:dev-up").unwrap().command, "make dev-up");
        assert_eq!(find("make:dev-up").unwrap().category, "dev");
        assert_eq!(find("make:verify-all").unwrap().category, "test");
        assert_eq!(find("make:build_release").unwrap().category, "build");
        // Variable assignment `CC := gcc` must NOT be parsed as a Makefile target.
        assert!(find("make:CC").is_none());
    }

    #[test]
    fn skips_oversized_manifests_and_rejects_invalid_workspace_paths() {
        let missing = std::env::temp_dir().join(format!("does-not-exist-{}", Uuid::new_v4()));
        assert!(list_workspace_scripts_sync(missing.to_string_lossy().as_ref()).is_err());
        assert!(list_workspace_scripts_sync("   ").is_err());

        let tmp = TempDirGuard::new("oversized");
        let file_path = tmp.path.join("not-a-dir.txt");
        fs::write(&file_path, "hello").unwrap();
        assert!(list_workspace_scripts_sync(file_path.to_string_lossy().as_ref()).is_err());

        let oversized_pkg = format!(
            "{{\"name\":\"big\",\"scripts\":{{\"dev\":\"{}\"}}}}",
            "x".repeat(MAX_MANIFEST_READ_BYTES + 128)
        );
        fs::write(tmp.path.join("package.json"), oversized_pkg).unwrap();
        let dto = list_workspace_scripts_sync(tmp.path.to_string_lossy().as_ref()).unwrap();
        assert!(dto.scripts.is_empty());
    }

    #[test]
    fn handles_non_git_directory_gracefully_without_panicking() {
        let tmp = TempDirGuard::new("non-git");
        let snapshot = list_git_timeline_snapshot_sync(tmp.path.to_string_lossy().as_ref(), None)
            .expect("non-git directory should return Ok(is_git_repo: false)");
        assert!(!snapshot.is_git_repo);
        assert_eq!(snapshot.branch, None);
        assert_eq!(snapshot.ahead, 0);
        assert_eq!(snapshot.behind, 0);
        assert_eq!(snapshot.dirty_count, 0);
        assert!(snapshot.branches.is_empty());
        assert!(snapshot.worktrees.is_empty());
        assert!(snapshot.commits.is_empty());
    }

    #[test]
    fn reads_real_git_repo_timeline_branches_worktrees_dirty_count_and_limit_clamping() {
        let tmp = TempDirGuard::new("real-git");
        let run = |args: &[&str]| {
            let out = run_git(&tmp.path, args).expect("run git");
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        };

        run(&["init", "-b", "main"]);
        run(&["config", "user.name", "Kite Tester"]);
        run(&["config", "user.email", "tester@kitecode.dev"]);

        fs::write(tmp.path.join("README.md"), "# Demo\n").unwrap();
        run(&["add", "README.md"]);
        run(&["commit", "-m", "chore: initial commit"]);

        fs::write(tmp.path.join("src.txt"), "v1\n").unwrap();
        run(&["add", "src.txt"]);
        run(&["commit", "-m", "feat: add src file"]);

        run(&["branch", "feature/timeline"]);
        // Create an untracked dirty file.
        fs::write(tmp.path.join("dirty.tmp"), "untracked").unwrap();

        let full = list_git_timeline_snapshot_sync(tmp.path.to_string_lossy().as_ref(), Some(100))
            .expect("git timeline snapshot should succeed");
        assert!(full.is_git_repo);
        assert_eq!(full.branch.as_deref(), Some("main"));
        assert_eq!(full.dirty_count, 1);
        assert_eq!(full.commits.len(), 2);
        assert_eq!(full.commits[0].subject, "feat: add src file");
        assert_eq!(full.commits[0].author, "Kite Tester");
        assert_eq!(full.commits[0].parents.len(), 1);
        assert_eq!(full.commits[1].subject, "chore: initial commit");
        assert!(full.commits[1].parents.is_empty());
        assert!(full.branches.iter().any(|b| b.name == "main" && b.is_current));
        assert!(full
            .branches
            .iter()
            .any(|b| b.name == "feature/timeline" && !b.is_current));
        assert!(!full.worktrees.is_empty());

        // Limit = 0 clamps to 1 commit.
        let clamped = list_git_timeline_snapshot_sync(tmp.path.to_string_lossy().as_ref(), Some(0))
            .expect("clamped limit should succeed");
        assert_eq!(clamped.commits.len(), 1);
        assert_eq!(clamped.commits[0].subject, "feat: add src file");

        // Async Tauri command entry points work end-to-end.
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let scripts_res =
                list_workspace_scripts(tmp.path.to_string_lossy().to_string()).await;
            assert!(scripts_res.is_ok());
            let timeline_res =
                list_git_timeline_snapshot(tmp.path.to_string_lossy().to_string(), Some(5)).await;
            assert!(timeline_res.unwrap().is_git_repo);
        });
    }
}
