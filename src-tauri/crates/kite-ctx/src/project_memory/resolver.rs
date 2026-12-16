use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;

use super::sanitize::{next_recovery_token, RECOVERY_TOKEN_TTL_SECS};
use super::types::ProjectResolution;
use super::ProjectMemoryStore;

const AMBIGUOUS_CHILD_SCAN_CAP: usize = 64;
pub const USER_SELECTED_AMBIGUOUS_REASON: &str = "user_selected_after_ambiguous_project";

/// Derive a canonical normalized `[a-z0-9-]` project slug from `dir` (preferring git root basename
/// when inside a git worktree, otherwise `dir` basename, falling back to `"default-workspace"`).
pub fn derive_project_key(dir: &Path) -> String {
    if dir.as_os_str().is_empty() {
        return "default-workspace".to_string();
    }

    let resolved = if dir.exists() {
        fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf())
    } else {
        dir.to_path_buf()
    };

    let base_dir = if resolved.is_file() {
        resolved.parent().unwrap_or(resolved.as_path())
    } else {
        resolved.as_path()
    };

    let mut target_name = None;
    for ancestor in base_dir.ancestors() {
        if ancestor.join(".git").exists() {
            if let Some(name) = ancestor.file_name().and_then(|s| s.to_str()) {
                target_name = Some(name.to_string());
                break;
            }
        }
    }

    let raw = target_name.unwrap_or_else(|| {
        base_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_string()
    });

    normalize_project_slug(&raw)
}

pub fn normalize_project_slug(raw: &str) -> String {
    let mut slug = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_lowercase() || lower.is_ascii_digit() {
            slug.push(lower);
            prev_dash = false;
        } else if !slug.is_empty() && !prev_dash {
            slug.push('-');
            prev_dash = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.is_empty() {
        "default-workspace".to_string()
    } else {
        slug
    }
}

pub(crate) fn parse_git_remote_repo_slug(remote_url: &str) -> Option<String> {
    let trimmed = remote_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let last_segment = trimmed
        .rsplit(['/', ':'])
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    let without_git = last_segment
        .strip_suffix(".git")
        .or_else(|| last_segment.strip_suffix(".GIT"))
        .unwrap_or(last_segment);
    let slug = normalize_project_slug(without_git);
    if slug == "default-workspace" {
        None
    } else {
        Some(slug)
    }
}

fn find_git_root(base_dir: &Path) -> Option<PathBuf> {
    for ancestor in base_dir.ancestors() {
        if ancestor.join(".git").exists() {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

fn read_git_remote_origin(git_root: &Path) -> Option<String> {
    let output = crate::hidden_command("git")
        .arg("-C")
        .arg(git_root)
        .args(["config", "--get", "remote.origin.url"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let url = String::from_utf8_lossy(&output.stdout).trim().to_string();
    parse_git_remote_repo_slug(&url)
}

fn scan_direct_child_git_repos(parent_dir: &Path) -> Vec<String> {
    let Ok(read_dir) = fs::read_dir(parent_dir) else {
        return Vec::new();
    };
    let mut repos = BTreeSet::new();
    for entry in read_dir.take(AMBIGUOUS_CHILD_SCAN_CAP).flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let child_path = entry.path();
        if child_path.join(".git").exists() {
            let slug = read_git_remote_origin(&child_path).unwrap_or_else(|| {
                let raw = child_path
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                normalize_project_slug(raw)
            });
            if slug != "default-workspace" {
                repos.insert(slug);
            }
        }
    }
    repos.into_iter().collect()
}

pub(crate) fn project_exists_in_db(conn: &Connection, project_key: &str) -> Result<bool> {
    let found: i64 = conn.query_row(
        "SELECT EXISTS(
            SELECT 1 FROM pm_observations WHERE project_key = ?1 AND deleted_at IS NULL
            UNION ALL
            SELECT 1 FROM pm_sessions WHERE project_key = ?1
            UNION ALL
            SELECT 1 FROM pm_prompts WHERE project_key = ?1
        )",
        params![project_key],
        |r| r.get(0),
    )?;
    Ok(found != 0)
}

fn find_existing_db_project_key(conn: &Connection, candidate: &str) -> Result<Option<String>> {
    let trimmed = candidate.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if project_exists_in_db(conn, trimmed)? {
        return Ok(Some(trimmed.to_string()));
    }
    let normalized = normalize_project_slug(trimmed);
    if normalized != trimmed && project_exists_in_db(conn, &normalized)? {
        return Ok(Some(normalized));
    }
    Ok(None)
}

impl ProjectMemoryStore {
    /// Resolve a canonical project key from `cwd` (`git_remote` -> `git_root` -> `dir_basename`).
    /// If `cwd` is not a git repository and contains >= 2 direct child git repositories
    /// (depth 1, scan cap 64), returns `project_source = "ambiguous"` with `available_projects`
    /// and stores a 15-minute `recovery_token` in `pm_recovery_tokens`.
    pub fn resolve_project(&self, cwd: &Path) -> Result<ProjectResolution> {
        if cwd.as_os_str().is_empty() {
            return Ok(ProjectResolution {
                cwd: String::new(),
                project: None,
                project_source: "none".to_string(),
                available_projects: Vec::new(),
                recovery_token: None,
                known_in_db: false,
            });
        }

        let resolved_path = if cwd.exists() {
            fs::canonicalize(cwd).unwrap_or_else(|_| cwd.to_path_buf())
        } else {
            cwd.to_path_buf()
        };
        let base_dir = if resolved_path.is_file() {
            resolved_path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| resolved_path.clone())
        } else {
            resolved_path.clone()
        };
        let cwd_display = base_dir.to_string_lossy().into_owned();

        // 1. Inside a git repo -> git_remote -> git_root
        if let Some(git_root) = find_git_root(&base_dir) {
            let (slug, source) = if let Some(remote_slug) = read_git_remote_origin(&git_root) {
                (remote_slug, "git_remote")
            } else {
                let raw = git_root
                    .file_name()
                    .and_then(|s| s.to_str())
                    .unwrap_or("");
                (normalize_project_slug(raw), "git_root")
            };

            let known_in_db = self
                .store
                .with_conn(|conn| project_exists_in_db(conn, &slug))?;
            return Ok(ProjectResolution {
                cwd: cwd_display,
                project: Some(slug),
                project_source: source.to_string(),
                available_projects: Vec::new(),
                recovery_token: None,
                known_in_db,
            });
        }

        // 2. Not a git repo -> check direct child git repos for multi-repo workspace ambiguity
        if base_dir.is_dir() {
            let child_repos = scan_direct_child_git_repos(&base_dir);
            if child_repos.len() >= 2 {
                let now = now_unix_secs();
                let token = next_recovery_token(&cwd_display, now);
                let expires_at = now + RECOVERY_TOKEN_TTL_SECS;
                let avail_json = serde_json::to_string(&child_repos)?;
                self.store.with_conn(|conn| {
                    let _ = conn.execute(
                        "DELETE FROM pm_recovery_tokens WHERE expires_at < ?1",
                        params![now],
                    );
                    conn.execute(
                        "INSERT INTO pm_recovery_tokens (
                            token, cwd, available_projects_json, created_at, expires_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5)",
                        params![token, cwd_display, avail_json, now, expires_at],
                    )?;
                    Ok(())
                })?;

                return Ok(ProjectResolution {
                    cwd: cwd_display,
                    project: None,
                    project_source: "ambiguous".to_string(),
                    available_projects: child_repos,
                    recovery_token: Some(token),
                    known_in_db: false,
                });
            }
        }

        // 3. Single folder fallback -> dir_basename
        let raw_name = base_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        let slug = normalize_project_slug(raw_name);
        if raw_name.trim().is_empty() || slug == "default-workspace" {
            return Ok(ProjectResolution {
                cwd: cwd_display,
                project: None,
                project_source: "none".to_string(),
                available_projects: Vec::new(),
                recovery_token: None,
                known_in_db: false,
            });
        }

        let known_in_db = self
            .store
            .with_conn(|conn| project_exists_in_db(conn, &slug))?;
        Ok(ProjectResolution {
            cwd: cwd_display,
            project: Some(slug),
            project_source: "dir_basename".to_string(),
            available_projects: Vec::new(),
            recovery_token: None,
            known_in_db,
        })
    }

    /// Resolve and validate the target project key for write operations.
    ///
    /// - Seamlessly auto-creates brand-new project keys when backed by a detected `cwd`.
    /// - Accepts explicit project keys that match the detected `cwd` or already exist in DB.
    /// - Resolves ambiguous multi-repo parent directories ONLY when supplied with a valid
    ///   unexpired `recovery_token` and `project_choice_reason == "user_selected_after_ambiguous_project"`.
    /// - Fails closed on unresolved ambiguity or unbacked invented project names.
    pub fn resolve_write_project(
        &self,
        cwd: Option<&Path>,
        explicit_project: Option<&str>,
        project_choice_reason: Option<&str>,
        recovery_token: Option<&str>,
    ) -> Result<String> {
        let explicit = explicit_project
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let token = recovery_token
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let reason = project_choice_reason
            .map(str::trim)
            .filter(|s| !s.is_empty());

        // Branch 1: Explicit recovery token after ambiguous project detection
        if let Some(tok) = token {
            if reason != Some(USER_SELECTED_AMBIGUOUS_REASON) {
                return Err(CtxError::InvalidInput(format!(
                    "recovery_token requires project_choice_reason='{USER_SELECTED_AMBIGUOUS_REASON}'"
                )));
            }
            let chosen = explicit.ok_or_else(|| {
                CtxError::InvalidInput(
                    "explicit_project is required when supplying recovery_token".to_string(),
                )
            })?;
            let now = now_unix_secs();
            let avail_json: Option<(String, i64)> = self.store.with_conn(|conn| {
                let row = conn
                    .query_row(
                        "SELECT available_projects_json, expires_at FROM pm_recovery_tokens WHERE token = ?1",
                        params![tok],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                Ok(row)
            })?;
            let Some((json_str, expires_at)) = avail_json else {
                return Err(CtxError::InvalidInput(
                    "invalid or unknown recovery_token".to_string(),
                ));
            };
            if expires_at < now {
                return Err(CtxError::InvalidInput(
                    "recovery_token has expired; call resolve_project again".to_string(),
                ));
            }
            let available: Vec<String> = serde_json::from_str(&json_str)?;
            let chosen_norm = normalize_project_slug(chosen);
            if let Some(matched) = available
                .iter()
                .find(|p| p.as_str() == chosen || p.as_str() == chosen_norm)
            {
                return Ok(matched.clone());
            }
            return Err(CtxError::InvalidInput(format!(
                "selected project '{chosen}' is not in available_projects ({})",
                available.join(", ")
            )));
        }

        // Branch 2: Backed by cwd
        if let Some(cwd_path) = cwd.filter(|p| !p.as_os_str().is_empty()) {
            let res = self.resolve_project(cwd_path)?;
            if res.project_source == "ambiguous" {
                return Err(CtxError::InvalidInput(format!(
                    "ambiguous_project: multiple repositories found ({}); choose one with recovery_token '{}' and project_choice_reason='{}'",
                    res.available_projects.join(", "),
                    res.recovery_token.as_deref().unwrap_or(""),
                    USER_SELECTED_AMBIGUOUS_REASON
                )));
            }
            if let Some(detected) = res.project {
                match explicit {
                    None => return Ok(detected),
                    Some(exp) => {
                        let exp_norm = normalize_project_slug(exp);
                        if exp == detected || exp_norm == detected {
                            return Ok(detected);
                        }
                        if let Some(existing) = self
                            .store
                            .with_conn(|conn| find_existing_db_project_key(conn, exp))?
                        {
                            return Ok(existing);
                        }
                        return Err(CtxError::InvalidInput(format!(
                            "unbacked project '{exp}' does not match detected cwd project '{detected}' and does not exist in memory store"
                        )));
                    }
                }
            }
        }

        // Branch 3: No usable cwd -> allow ONLY existing known DB projects (never unbacked invented names)
        if let Some(exp) = explicit {
            if let Some(existing) = self
                .store
                .with_conn(|conn| find_existing_db_project_key(conn, exp))?
            {
                return Ok(existing);
            }
            return Err(CtxError::InvalidInput(format!(
                "unbacked project '{exp}' cannot be created without a verified cwd or recovery_token"
            )));
        }

        Err(CtxError::InvalidInput(
            "cannot resolve project: provide a valid cwd or an existing explicit_project"
                .to_string(),
        ))
    }
}
