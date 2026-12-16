//! Read-only preflight inspection and transactional reversible external SQLite memory cutover.

use std::collections::{BTreeSet, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};

use crate::error::{CtxError, Result};
use crate::harness::backup::apply_harness;
use crate::harness::planner::plan_harness;
use crate::harness::types::{CutoverPreflight, CutoverReport, HarnessOptions};
use crate::project_memory::normalize_project_slug;

/// Maximum external SQLite memory database size accepted for inspection or import (64 MiB).
pub const MAX_EXTERNAL_MEMORY_DB_BYTES: u64 = 64 * 1024 * 1024;

/// Detect a local external SQLite memory database under `home` without mutating disk.
/// Refuses symlinked database files.
pub fn detect_external_memory_db(home: &Path) -> Option<PathBuf> {
    let candidates = [
        home.join(".engram").join("engram.db"),
        home.join(".local")
            .join("share")
            .join("engram")
            .join("engram.db"),
        home.join("AppData")
            .join("Roaming")
            .join("engram")
            .join("engram.db"),
        home.join(".mcp-memory").join("memory.db"),
    ];

    for path in candidates {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() || meta.len() == 0 {
            continue;
        }
        return Some(path);
    }
    None
}

/// Inspect an external SQLite memory database strictly read-only (`SQLITE_OPEN_READ_ONLY | SQLITE_OPEN_NO_MUTEX`)
/// and build a cutover [`crate::harness::types::HarnessPlan`] (`replace_external_memory: true`).
pub fn preflight_external_memory_cutover(
    home: &Path,
    custom_db_path: Option<&Path>,
) -> Result<CutoverPreflight> {
    let resolved_db = custom_db_path
        .map(Path::to_path_buf)
        .or_else(|| detect_external_memory_db(home));

    let plan_options = HarnessOptions {
        replace_external_memory: true,
        ..HarnessOptions::default()
    };
    let harness_plan = plan_harness(home, &plan_options)?;
    let mut warnings = harness_plan.warnings.clone();

    let Some(db_path) = resolved_db else {
        warnings.push("no external SQLite memory database detected under home".to_string());
        return Ok(CutoverPreflight {
            db_path: None,
            db_exists: false,
            db_bytes: 0,
            discovered_projects: Vec::new(),
            observation_count: 0,
            session_count: 0,
            relation_count: 0,
            prompt_count: 0,
            harness_plan,
            warnings,
        });
    };

    if !db_path.exists() {
        warnings.push(format!(
            "external SQLite memory database not found at {}",
            db_path.display()
        ));
        return Ok(CutoverPreflight {
            db_path: Some(db_path.to_string_lossy().into_owned()),
            db_exists: false,
            db_bytes: 0,
            discovered_projects: Vec::new(),
            observation_count: 0,
            session_count: 0,
            relation_count: 0,
            prompt_count: 0,
            harness_plan,
            warnings,
        });
    }

    let meta = fs::symlink_metadata(&db_path)?;
    if meta.file_type().is_symlink() {
        return Err(CtxError::InvalidInput(format!(
            "refusing to inspect symlinked external SQLite memory database '{}'",
            db_path.display()
        )));
    }
    if !meta.is_file() {
        return Err(CtxError::InvalidInput(format!(
            "external SQLite memory database path '{}' is not a regular file",
            db_path.display()
        )));
    }
    let db_bytes = meta.len();
    if db_bytes > MAX_EXTERNAL_MEMORY_DB_BYTES {
        return Err(CtxError::InvalidInput(format!(
            "external SQLite memory database '{}' exceeds {} MiB limit",
            db_path.display(),
            MAX_EXTERNAL_MEMORY_DB_BYTES / (1024 * 1024)
        )));
    }

    let conn = Connection::open_with_flags(
        &db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;

    let tables = list_sqlite_tables(&conn)?;
    let mut projects: BTreeSet<String> = BTreeSet::new();

    let obs_table = pick_table(&tables, &["observations", "pm_observations"]);
    let sess_table = pick_table(&tables, &["sessions", "pm_sessions"]);
    let rel_table = pick_table(&tables, &["memory_relations", "pm_relations"]);
    let prompt_table = pick_table(&tables, &["user_prompts", "prompts", "pm_prompts"]);

    let observation_count = if let Some(tbl) = obs_table {
        let cols = list_table_columns(&conn, tbl)?;
        collect_distinct_projects(&conn, tbl, &cols, &mut projects)?;
        count_active_rows(&conn, tbl, &cols)?
    } else {
        warnings.push("external SQLite database contains no observations table".to_string());
        0
    };

    let session_count = if let Some(tbl) = sess_table {
        let cols = list_table_columns(&conn, tbl)?;
        collect_distinct_projects(&conn, tbl, &cols, &mut projects)?;
        count_all_rows(&conn, tbl)?
    } else {
        0
    };

    let relation_count = if let Some(tbl) = rel_table {
        count_all_rows(&conn, tbl)?
    } else {
        0
    };

    let prompt_count = if let Some(tbl) = prompt_table {
        count_all_rows(&conn, tbl)?
    } else {
        0
    };

    Ok(CutoverPreflight {
        db_path: Some(db_path.to_string_lossy().into_owned()),
        db_exists: true,
        db_bytes,
        discovered_projects: projects.into_iter().collect(),
        observation_count,
        session_count,
        relation_count,
        prompt_count,
        harness_plan,
        warnings,
    })
}

/// Execute a verified, reversible cutover from an external SQLite memory database into Kite Unified Memory:
/// 1. Preflights the database read-only and enumerates all projects.
/// 2. Imports every discovered project via `engine.project_memory().import_external_memory_db(...)`.
/// 3. Verifies imported counts in Kite's SQLite store before touching any host config.
/// 4. Applies the harness with `replace_external_memory: true`, creating an atomic backup for 1-command rollback.
pub fn execute_memory_cutover(
    engine: &crate::ContextEngine,
    home: &Path,
    kite_home: &Path,
    custom_db_path: Option<&Path>,
    target_project_key: Option<&str>,
    options: &HarnessOptions,
) -> Result<CutoverReport> {
    let preflight = preflight_external_memory_cutover(home, custom_db_path)?;
    if !preflight.db_exists {
        return Err(CtxError::NotFound(
            "no external SQLite memory database available for cutover".to_string(),
        ));
    }
    let db_path_str = preflight
        .db_path
        .clone()
        .ok_or_else(|| CtxError::NotFound("external SQLite memory database path missing".to_string()))?;
    let db_path = PathBuf::from(&db_path_str);

    let explicit_target = target_project_key
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut imported_observations = 0usize;
    let mut skipped_observations = 0usize;
    let mut imported_sessions = 0usize;
    let mut imported_relations = 0usize;
    let mut redacted_count = 0usize;
    let mut imported_projects_set: BTreeSet<String> = BTreeSet::new();

    if preflight.discovered_projects.is_empty() {
        let project_key = explicit_target
            .clone()
            .unwrap_or_else(|| "default-workspace".to_string());
        let rep = engine
            .project_memory()
            .import_external_memory_db(&db_path, &project_key, None)?;
        imported_observations += rep.imported_observations;
        skipped_observations += rep.skipped_observations;
        imported_sessions += rep.imported_sessions;
        imported_relations += rep.imported_relations;
        redacted_count += rep.redacted_count;
        imported_projects_set.insert(project_key);
    } else {
        for source_project in &preflight.discovered_projects {
            let project_key = explicit_target
                .clone()
                .unwrap_or_else(|| normalize_project_slug(source_project));
            let rep = engine.project_memory().import_external_memory_db(
                &db_path,
                &project_key,
                Some(source_project.as_str()),
            )?;
            imported_observations += rep.imported_observations;
            skipped_observations += rep.skipped_observations;
            imported_sessions += rep.imported_sessions;
            imported_relations += rep.imported_relations;
            redacted_count += rep.redacted_count;
            imported_projects_set.insert(project_key);
        }

        if external_db_has_unattributed_rows(&db_path)? {
            let fallback_project_key = explicit_target
                .clone()
                .unwrap_or_else(|| "default-workspace".to_string());
            let rep = engine
                .project_memory()
                .import_external_memory_db_unattributed(&db_path, &fallback_project_key)?;
            imported_observations += rep.imported_observations;
            skipped_observations += rep.skipped_observations;
            imported_sessions += rep.imported_sessions;
            imported_relations += rep.imported_relations;
            redacted_count += rep.redacted_count;
            imported_projects_set.insert(fallback_project_key);
        }
    }

    if preflight.observation_count > 0 && imported_observations + skipped_observations == 0 {
        return Err(CtxError::InvalidInput(
            "external memory import verified 0 observations against non-empty source DB; aborting host cutover"
                .to_string(),
        ));
    }

    let imported_projects: Vec<String> = imported_projects_set.into_iter().collect();
    let mut verified_observation_count = 0usize;
    let now = crate::store::now_unix_secs();
    for pk in &imported_projects {
        let stats = engine.project_memory().get_project_stats(pk, now)?;
        verified_observation_count += stats.active_count + stats.superseded_count;
    }

    if preflight.observation_count > 0 && verified_observation_count == 0 {
        return Err(CtxError::InvalidInput(
            "post-import verification found 0 stored observations; aborting host cutover"
                .to_string(),
        ));
    }

    let mut cutover_options = options.clone();
    cutover_options.replace_external_memory = true;
    let apply_report = apply_harness(home, kite_home, &cutover_options)?;
    let backup_id = apply_report.backup_id.clone();

    Ok(CutoverReport {
        db_path: db_path_str,
        imported_projects,
        imported_observations,
        skipped_observations,
        imported_sessions,
        imported_relations,
        redacted_count,
        verified_observation_count,
        backup_id,
        apply_report,
    })
}

fn list_sqlite_tables(conn: &Connection) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    Ok(rows)
}

fn list_table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>> {
    let sql = format!("PRAGMA table_info(\"{}\")", table.replace('"', "\"\""));
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows.into_iter().map(|s| s.to_ascii_lowercase()).collect())
}

fn pick_table<'a>(tables: &HashSet<String>, candidates: &[&'a str]) -> Option<&'a str> {
    candidates.iter().copied().find(|c| tables.contains(*c))
}

fn count_active_rows(conn: &Connection, table: &str, cols: &HashSet<String>) -> Result<usize> {
    let escaped = table.replace('"', "\"\"");
    let sql = if cols.contains("deleted_at") {
        format!("SELECT COUNT(*) FROM \"{escaped}\" WHERE deleted_at IS NULL OR deleted_at = 0")
    } else {
        format!("SELECT COUNT(*) FROM \"{escaped}\"")
    };
    let count: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
    Ok(count.max(0) as usize)
}

fn count_all_rows(conn: &Connection, table: &str) -> Result<usize> {
    let escaped = table.replace('"', "\"\"");
    let sql = format!("SELECT COUNT(*) FROM \"{escaped}\"");
    let count: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
    Ok(count.max(0) as usize)
}

fn collect_distinct_projects(
    conn: &Connection,
    table: &str,
    cols: &HashSet<String>,
    out: &mut BTreeSet<String>,
) -> Result<()> {
    let proj_col = if cols.contains("project_key") {
        "project_key"
    } else if cols.contains("project") {
        "project"
    } else {
        return Ok(());
    };
    let escaped_tbl = table.replace('"', "\"\"");
    let sql = if cols.contains("deleted_at") {
        format!(
            "SELECT DISTINCT \"{proj_col}\" FROM \"{escaped_tbl}\"
             WHERE (deleted_at IS NULL OR deleted_at = 0)
               AND \"{proj_col}\" IS NOT NULL
               AND TRIM(\"{proj_col}\") != ''"
        )
    } else {
        format!(
            "SELECT DISTINCT \"{proj_col}\" FROM \"{escaped_tbl}\"
             WHERE \"{proj_col}\" IS NOT NULL
               AND TRIM(\"{proj_col}\") != ''"
        )
    };
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    for item in rows {
        let trimmed = item.trim();
        if !trimmed.is_empty() {
            out.insert(trimmed.to_string());
        }
    }
    Ok(())
}

fn external_db_has_unattributed_rows(db_path: &Path) -> Result<bool> {
    let conn = Connection::open_with_flags(
        db_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let tables = list_sqlite_tables(&conn)?;
    for candidates in [
        &["observations", "pm_observations"][..],
        &["sessions", "pm_sessions"][..],
        &["user_prompts", "prompts", "pm_prompts"][..],
    ] {
        if let Some(tbl) = pick_table(&tables, candidates) {
            let cols = list_table_columns(&conn, tbl)?;
            if has_unattributed_rows(&conn, tbl, &cols)? {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn has_unattributed_rows(
    conn: &Connection,
    table: &str,
    cols: &HashSet<String>,
) -> Result<bool> {
    let proj_col = if cols.contains("project_key") {
        "project_key"
    } else if cols.contains("project") {
        "project"
    } else {
        return Ok(false);
    };
    let escaped_tbl = table.replace('"', "\"\"");
    let sql = if cols.contains("deleted_at") {
        format!(
            "SELECT EXISTS(
                 SELECT 1 FROM \"{escaped_tbl}\"
                 WHERE (deleted_at IS NULL OR deleted_at = 0)
                   AND (\"{proj_col}\" IS NULL OR TRIM(\"{proj_col}\") = '')
             )"
        )
    } else {
        format!(
            "SELECT EXISTS(
                 SELECT 1 FROM \"{escaped_tbl}\"
                 WHERE \"{proj_col}\" IS NULL OR TRIM(\"{proj_col}\") = ''
             )"
        )
    };
    let exists: i64 = conn.query_row(&sql, [], |r| r.get(0))?;
    Ok(exists != 0)
}
