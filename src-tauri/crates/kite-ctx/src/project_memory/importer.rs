use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;

use rusqlite::{params, types::ValueRef, Connection, OpenFlags, OptionalExtension};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;
use crate::tokens::sha256_hex;

use super::sanitize::{
    build_summary, compute_content_hash, default_decay_secs, next_relation_sync_id,
    normalize_external_relation, normalize_judgment_status, normalize_obs_type, normalize_scope,
    redact_sensitive_memory_text, MAX_EXTERNAL_DB_BYTES,
};
use super::types::{ExternalImportReport, FullExternalImportReport};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

#[derive(Clone, Copy)]
pub(crate) enum SourceProjectFilter<'a> {
    All,
    Named(&'a str),
    UnattributedOnly,
}

impl SourceProjectFilter<'_> {
    fn matches(self, has_proj_col: bool, row_project: Option<&str>) -> bool {
        match self {
            Self::All => true,
            Self::Named(filter) => {
                if !has_proj_col {
                    return true;
                }
                row_project.is_some_and(|rp| rp.trim().eq_ignore_ascii_case(filter))
            }
            Self::UnattributedOnly => {
                if !has_proj_col {
                    return false;
                }
                row_project.map(str::trim).is_none_or(str::is_empty)
            }
        }
    }
}

impl ProjectMemoryStore {
    /// Import observations, versions, relations, prompts, and sessions from an external
    /// SQLite memory database (read-only, symlink-safe, <= 64 MiB, secret-scrubbed, idempotent).
    pub fn import_external_memory_db(
        &self,
        db_path: &Path,
        target_project_key: &str,
        source_project_filter: Option<&str>,
    ) -> Result<ExternalImportReport> {
        let detailed = self.import_external_memory_db_detailed(
            db_path,
            target_project_key,
            source_project_filter,
        )?;
        Ok(detailed.base)
    }

    /// Import only rows whose `project`/`project_key` column is `NULL` or empty/whitespace.
    pub(crate) fn import_external_memory_db_unattributed(
        &self,
        db_path: &Path,
        target_project_key: &str,
    ) -> Result<ExternalImportReport> {
        let detailed = self.import_external_memory_db_with_filter(
            db_path,
            target_project_key,
            SourceProjectFilter::UnattributedOnly,
        )?;
        Ok(detailed.base)
    }

    /// Detailed variant returning imported version and prompt counts alongside `ExternalImportReport`.
    pub fn import_external_memory_db_detailed(
        &self,
        db_path: &Path,
        target_project_key: &str,
        source_project_filter: Option<&str>,
    ) -> Result<FullExternalImportReport> {
        let filter = match source_project_filter
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(name) => SourceProjectFilter::Named(name),
            None => SourceProjectFilter::All,
        };
        self.import_external_memory_db_with_filter(db_path, target_project_key, filter)
    }

    fn import_external_memory_db_with_filter(
        &self,
        db_path: &Path,
        target_project_key: &str,
        filter: SourceProjectFilter<'_>,
    ) -> Result<FullExternalImportReport> {
        let target_pk = target_project_key.trim();
        if target_pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "target_project_key cannot be empty".to_string(),
            ));
        }
        let meta = fs::symlink_metadata(db_path)?;
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(
                "refusing to import symlinked SQLite database".to_string(),
            ));
        }
        if !meta.is_file() {
            return Err(CtxError::InvalidInput(
                "external database path is not a regular file".to_string(),
            ));
        }
        if meta.len() > MAX_EXTERNAL_DB_BYTES {
            return Err(CtxError::InvalidInput(format!(
                "external database exceeds {} MiB limit",
                MAX_EXTERNAL_DB_BYTES / (1024 * 1024)
            )));
        }

        let ext_conn = Connection::open_with_flags(
            db_path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let tables = inspect_sqlite_tables(&ext_conn)?;

        let obs_table = ["observations", "pm_observations"]
            .into_iter()
            .find(|t| tables.contains(*t));
        let ver_table = ["observation_versions", "pm_observation_versions", "versions"]
            .into_iter()
            .find(|t| tables.contains(*t));
        let sess_table = ["sessions", "pm_sessions"]
            .into_iter()
            .find(|t| tables.contains(*t));
        let rel_table = ["memory_relations", "relations", "pm_relations"]
            .into_iter()
            .find(|t| tables.contains(*t));
        let prompt_table = ["prompts", "user_prompts", "pm_prompts"]
            .into_iter()
            .find(|t| tables.contains(*t));

        let mut report = FullExternalImportReport::default();
        let source_label = db_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("external.db")
            .to_string();
        let now = now_unix_secs();

        let ext_obs = if let Some(tbl) = obs_table {
            read_external_observations(&ext_conn, tbl, filter, &source_label, now)?
        } else {
            Vec::new()
        };
        let ext_versions = if let Some(tbl) = ver_table {
            read_external_versions(&ext_conn, tbl, now)?
        } else {
            Vec::new()
        };
        let ext_sessions = if let Some(tbl) = sess_table {
            read_external_sessions(&ext_conn, tbl, filter, now)?
        } else {
            Vec::new()
        };
        let ext_relations = if let Some(tbl) = rel_table {
            read_external_relations(&ext_conn, tbl, now)?
        } else {
            Vec::new()
        };
        let ext_prompts = if let Some(tbl) = prompt_table {
            read_external_prompts(&ext_conn, tbl, filter, &source_label, now)?
        } else {
            Vec::new()
        };

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let origin_node = get_node_id(&tx)?;
            let mut id_map: HashMap<i64, i64> = HashMap::new();

            for row in ext_obs {
                let scoped_sync_id = format!(
                    "ext_{}",
                    &sha256_hex(&format!("{target_pk}|{}", row.sync_id))[..24]
                );
                let existing_id: Option<i64> = tx
                    .query_row(
                        "SELECT id FROM pm_observations WHERE sync_id = ?1",
                        params![scoped_sync_id],
                        |r| r.get(0),
                    )
                    .optional()?;
                if let Some(eid) = existing_id {
                    if let Some(old_id) = row.old_id {
                        id_map.insert(old_id, eid);
                    }
                    report.base.skipped_observations += 1;
                    continue;
                }

                let scrubbed_title = redact_sensitive_memory_text(&row.title);
                let scrubbed_content = redact_sensitive_memory_text(&row.content);
                if scrubbed_title != row.title || scrubbed_content != row.content {
                    report.base.redacted_count += 1;
                }
                let summary = build_summary(&scrubbed_content);
                let content_hash = compute_content_hash(&scrubbed_title, &scrubbed_content);
                let obs_type = normalize_obs_type(&row.obs_type);
                let scope = normalize_scope(&row.scope);
                let review_after = row
                    .review_after
                    .or_else(|| Some(row.updated_at + default_decay_secs(&obs_type)));
                let seq = next_change_seq(&tx)?;

                tx.execute(
                    "INSERT INTO pm_observations (
                        sync_id, project_key, scope, obs_type, topic_key, title, content, summary,
                        source_kind, source_ref, source_agent, session_id, pinned, status,
                        review_after, revision_count, origin_node, updated_seq, content_hash,
                        deleted_at, created_at, updated_at
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, NULL, ?20, ?21)",
                    params![
                        scoped_sync_id,
                        target_pk,
                        scope,
                        obs_type,
                        row.topic_key,
                        scrubbed_title,
                        scrubbed_content,
                        summary,
                        row.source_kind,
                        row.source_ref,
                        row.source_agent,
                        row.session_id,
                        i64::from(row.pinned),
                        row.status,
                        review_after,
                        row.revision_count.max(1),
                        origin_node,
                        seq,
                        content_hash,
                        row.created_at,
                        row.updated_at
                    ],
                )?;
                let new_id = tx.last_insert_rowid();
                if let Some(old_id) = row.old_id {
                    id_map.insert(old_id, new_id);
                }
                report.base.imported_observations += 1;
            }

            // Import observation versions mapped via id_map
            for ver in ext_versions {
                let Some(&new_obs_id) = id_map.get(&ver.observation_id) else {
                    continue;
                };
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM pm_observation_versions
                        WHERE observation_id = ?1 AND revision = ?2
                    )",
                    params![new_obs_id, ver.revision],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let clean_title = redact_sensitive_memory_text(&ver.title);
                let clean_content = redact_sensitive_memory_text(&ver.content);
                if clean_title != ver.title || clean_content != ver.content {
                    report.base.redacted_count += 1;
                }
                tx.execute(
                    "INSERT INTO pm_observation_versions (observation_id, revision, title, content, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![new_obs_id, ver.revision, clean_title, clean_content, ver.updated_at],
                )?;
                report.imported_versions += 1;
            }

            // Import sessions
            for sess in ext_sessions {
                let scoped_sid = format!(
                    "ext_{}",
                    &sha256_hex(&format!("{target_pk}|{}", sess.session_id))[..24]
                );
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pm_sessions WHERE session_id = ?1)",
                    params![scoped_sid],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let scrubbed_title = redact_sensitive_memory_text(&sess.title);
                let scrubbed_summary = redact_sensitive_memory_text(&sess.summary);
                if scrubbed_title != sess.title || scrubbed_summary != sess.summary {
                    report.base.redacted_count += 1;
                }
                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_sessions (
                        session_id, project_key, agent_id, title, summary, status,
                        origin_node, updated_seq, started_at, ended_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        scoped_sid,
                        target_pk,
                        sess.agent_id,
                        scrubbed_title,
                        scrubbed_summary,
                        sess.status,
                        origin_node,
                        seq,
                        sess.started_at,
                        sess.ended_at
                    ],
                )?;
                report.base.imported_sessions += 1;
            }

            // Import relations
            for rel in ext_relations {
                let Some(&new_src) = id_map.get(&rel.source_id) else {
                    continue;
                };
                let Some(&new_dst) = id_map.get(&rel.target_id) else {
                    continue;
                };
                if new_src == new_dst {
                    continue;
                }
                let Some(norm_rel) = normalize_external_relation(&rel.relation) else {
                    continue;
                };
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(
                        SELECT 1 FROM pm_relations
                        WHERE source_id = ?1 AND target_id = ?2 AND relation = ?3
                    )",
                    params![new_src, new_dst, norm_rel],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let clean_reason = redact_sensitive_memory_text(&rel.reason);
                let clean_evidence = redact_sensitive_memory_text(&rel.evidence);
                if clean_reason != rel.reason || clean_evidence != rel.evidence {
                    report.base.redacted_count += 1;
                }
                let safe_confidence = if rel.confidence.is_finite() {
                    rel.confidence.clamp(0.0, 1.0)
                } else {
                    1.0
                };
                let rel_sync_id = rel
                    .sync_id
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| format!("rel-{}", &sha256_hex(&format!("{target_pk}|{s}"))[..16]))
                    .unwrap_or_else(|| next_relation_sync_id(new_src, new_dst, &norm_rel, now));
                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_relations (
                        source_id, target_id, relation, reason, evidence, confidence,
                        judgment_status, sync_id, marked_by_actor, model_provenance,
                        updated_seq, created_at, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        new_src,
                        new_dst,
                        norm_rel,
                        clean_reason,
                        clean_evidence,
                        safe_confidence,
                        rel.judgment_status,
                        rel_sync_id,
                        rel.marked_by_actor,
                        rel.model_provenance,
                        seq,
                        rel.created_at,
                        rel.updated_at
                    ],
                )?;
                if norm_rel == "supersedes" && rel.judgment_status == "confirmed" {
                    let dst_seq = next_change_seq(&tx)?;
                    tx.execute(
                        "UPDATE pm_observations SET status = 'superseded', updated_seq = ?1, updated_at = ?2 WHERE id = ?3",
                        params![dst_seq, now, new_dst],
                    )?;
                }
                report.base.imported_relations += 1;
            }

            // Import prompts
            for prm in ext_prompts {
                let scoped_sync_id = format!(
                    "extprm_{}",
                    &sha256_hex(&format!("{target_pk}|{}", prm.sync_id))[..24]
                );
                let exists: i64 = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM pm_prompts WHERE sync_id = ?1)",
                    params![scoped_sync_id],
                    |r| r.get(0),
                )?;
                if exists != 0 {
                    continue;
                }
                let scrubbed_content = redact_sensitive_memory_text(&prm.content);
                if scrubbed_content != prm.content {
                    report.base.redacted_count += 1;
                }
                let content_hash = sha256_hex(&scrubbed_content);
                let seq = next_change_seq(&tx)?;
                tx.execute(
                    "INSERT INTO pm_prompts (
                        sync_id, project_key, session_id, role, content, content_hash,
                        origin_node, updated_seq, created_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        scoped_sync_id,
                        target_pk,
                        prm.session_id,
                        prm.role,
                        scrubbed_content,
                        content_hash,
                        origin_node,
                        seq,
                        prm.created_at
                    ],
                )?;
                report.imported_prompts += 1;
            }

            tx.commit()?;
            Ok(report)
        })
    }
}

fn inspect_sqlite_tables(conn: &Connection) -> Result<HashSet<String>> {
    let mut stmt = conn.prepare("SELECT name FROM sqlite_master WHERE type = 'table'")?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(0))?
        .collect::<rusqlite::Result<HashSet<_>>>()?;
    Ok(rows)
}

fn inspect_table_columns(conn: &Connection, table: &str) -> Result<HashSet<String>> {
    let sql = format!("PRAGMA table_info(\"{}\")", table.replace('"', "\"\""));
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows
        .into_iter()
        .map(|s| s.to_ascii_lowercase())
        .collect())
}

struct ImportedObservationRow {
    old_id: Option<i64>,
    sync_id: String,
    scope: String,
    obs_type: String,
    topic_key: Option<String>,
    title: String,
    content: String,
    source_kind: String,
    source_ref: String,
    source_agent: Option<String>,
    session_id: Option<String>,
    pinned: bool,
    status: String,
    review_after: Option<i64>,
    revision_count: i64,
    created_at: i64,
    updated_at: i64,
}

struct ImportedVersionRow {
    observation_id: i64,
    revision: i64,
    title: String,
    content: String,
    updated_at: i64,
}

struct ImportedSessionRow {
    session_id: String,
    agent_id: Option<String>,
    title: String,
    summary: String,
    status: String,
    started_at: i64,
    ended_at: i64,
}

struct ImportedRelationRow {
    source_id: i64,
    target_id: i64,
    relation: String,
    reason: String,
    evidence: String,
    confidence: f64,
    judgment_status: String,
    sync_id: Option<String>,
    marked_by_actor: String,
    model_provenance: Option<String>,
    created_at: i64,
    updated_at: i64,
}

struct ImportedPromptRow {
    sync_id: String,
    session_id: Option<String>,
    role: String,
    content: String,
    created_at: i64,
}

fn pick_col(cols: &HashSet<String>, candidates: &[&str]) -> Option<String> {
    for c in candidates {
        if cols.contains(&c.to_ascii_lowercase()) {
            return Some((*c).to_string());
        }
    }
    None
}

fn sel_expr(col: Option<&str>, fallback: &str) -> String {
    match col {
        Some(c) => format!("\"{c}\""),
        None => fallback.to_string(),
    }
}

fn normalize_epoch_secs(raw: Option<i64>, fallback: i64) -> i64 {
    match raw {
        Some(v) if v > 10_000_000_000 => v / 1000,
        Some(v) if v > 0 => v,
        _ => fallback,
    }
}

fn read_opt_string(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<Option<String>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Text(b) => Ok(Some(String::from_utf8_lossy(b).into_owned())),
        ValueRef::Integer(i) => Ok(Some(i.to_string())),
        ValueRef::Real(f) => Ok(Some(f.to_string())),
        ValueRef::Blob(_) => Ok(None),
    }
}

fn read_opt_i64(row: &rusqlite::Row<'_>, idx: usize) -> rusqlite::Result<Option<i64>> {
    match row.get_ref(idx)? {
        ValueRef::Null => Ok(None),
        ValueRef::Integer(i) => Ok(Some(i)),
        ValueRef::Real(f) => Ok(Some(f as i64)),
        ValueRef::Text(b) => Ok(String::from_utf8_lossy(b).trim().parse::<i64>().ok()),
        ValueRef::Blob(_) => Ok(None),
    }
}

fn read_external_observations(
    conn: &Connection,
    table: &str,
    source_project_filter: SourceProjectFilter<'_>,
    source_label: &str,
    now: i64,
) -> Result<Vec<ImportedObservationRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let id_col = pick_col(&cols, &["id"]);
    let sync_col = pick_col(&cols, &["sync_id"]);
    let proj_col = pick_col(&cols, &["project_key", "project"]);
    let scope_col = pick_col(&cols, &["scope"]);
    let type_col = pick_col(&cols, &["obs_type", "type", "category"]);
    let topic_col = pick_col(&cols, &["topic_key"]);
    let title_col = pick_col(&cols, &["title"]);
    let content_col = pick_col(&cols, &["content", "text", "body"]);
    let sk_col = pick_col(&cols, &["source_kind"]);
    let sr_col = pick_col(&cols, &["source_ref"]);
    let agent_col = pick_col(&cols, &["source_agent", "agent", "agent_id"]);
    let sess_col = pick_col(&cols, &["session_id"]);
    let pinned_col = pick_col(&cols, &["pinned"]);
    let status_col = pick_col(&cols, &["status", "lifecycle_status"]);
    let review_col = pick_col(&cols, &["review_after"]);
    let rev_col = pick_col(&cols, &["revision_count"]);
    let created_col = pick_col(&cols, &["created_at", "created_at_epoch"]);
    let updated_col = pick_col(&cols, &["updated_at", "updated_at_epoch"]);

    let mut sql = format!(
        "SELECT {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {} FROM \"{}\"",
        sel_expr(id_col.as_deref(), "NULL"),
        sel_expr(sync_col.as_deref(), "NULL"),
        sel_expr(proj_col.as_deref(), "NULL"),
        sel_expr(scope_col.as_deref(), "'project'"),
        sel_expr(type_col.as_deref(), "'discovery'"),
        sel_expr(topic_col.as_deref(), "NULL"),
        sel_expr(title_col.as_deref(), "''"),
        sel_expr(content_col.as_deref(), "''"),
        sel_expr(sk_col.as_deref(), "'external_import'"),
        sel_expr(sr_col.as_deref(), "''"),
        sel_expr(agent_col.as_deref(), "NULL"),
        sel_expr(sess_col.as_deref(), "NULL"),
        sel_expr(pinned_col.as_deref(), "0"),
        sel_expr(status_col.as_deref(), "'active'"),
        sel_expr(created_col.as_deref(), "NULL"),
        sel_expr(updated_col.as_deref(), "NULL"),
        sel_expr(review_col.as_deref(), "NULL"),
        sel_expr(rev_col.as_deref(), "1"),
        table.replace('"', "\"\"")
    );

    if cols.contains("deleted_at") {
        sql.push_str(" WHERE deleted_at IS NULL OR deleted_at = 0");
    }

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let row_project = read_opt_string(r, 2)?;
        if !source_project_filter.matches(proj_col.is_some(), row_project.as_deref()) {
            continue;
        }
        let old_id = read_opt_i64(r, 0)?;
        let title = read_opt_string(r, 6)?.unwrap_or_default();
        let content = read_opt_string(r, 7)?.unwrap_or_default();
        if title.trim().is_empty() && content.trim().is_empty() {
            continue;
        }
        let sync_id = read_opt_string(r, 1)?
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| {
                let basis = format!(
                    "ext|{source_label}|{}|{}|{title}|{content}",
                    row_project.as_deref().unwrap_or(""),
                    old_id.unwrap_or(0)
                );
                format!("ext_{}", &sha256_hex(&basis)[..24])
            });
        let created_at = normalize_epoch_secs(read_opt_i64(r, 14)?, now);
        let updated_at = normalize_epoch_secs(read_opt_i64(r, 15)?, created_at);
        let review_after = read_opt_i64(r, 16)?.map(|v| normalize_epoch_secs(Some(v), updated_at));
        let revision_count = read_opt_i64(r, 17)?.unwrap_or(1).max(1);
        let raw_status = read_opt_string(r, 13)?
            .unwrap_or_else(|| "active".to_string())
            .trim()
            .to_ascii_lowercase();
        let status = match raw_status.as_str() {
            "active" | "superseded" | "parked" | "needs_review" => raw_status,
            _ => "active".to_string(),
        };
        let source_ref = read_opt_string(r, 9)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| source_label.to_string());

        let final_title = if title.trim().is_empty() {
            content.lines().next().unwrap_or("Imported note").to_string()
        } else {
            title.clone()
        };
        let final_content = if content.trim().is_empty() {
            title
        } else {
            content
        };

        out.push(ImportedObservationRow {
            old_id,
            sync_id,
            scope: read_opt_string(r, 3)?.unwrap_or_else(|| "project".to_string()),
            obs_type: read_opt_string(r, 4)?.unwrap_or_else(|| "discovery".to_string()),
            topic_key: read_opt_string(r, 5)?.filter(|s| !s.trim().is_empty()),
            title: final_title,
            content: final_content,
            source_kind: read_opt_string(r, 8)?
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "external_import".to_string()),
            source_ref,
            source_agent: read_opt_string(r, 10)?.filter(|s| !s.trim().is_empty()),
            session_id: read_opt_string(r, 11)?.filter(|s| !s.trim().is_empty()),
            pinned: read_opt_i64(r, 12)?.unwrap_or(0) != 0,
            status,
            review_after,
            revision_count,
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

fn read_external_versions(
    conn: &Connection,
    table: &str,
    now: i64,
) -> Result<Vec<ImportedVersionRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let obs_col = pick_col(&cols, &["observation_id", "obs_id"]);
    let rev_col = pick_col(&cols, &["revision", "version", "version_number"]);
    let title_col = pick_col(&cols, &["title"]);
    let content_col = pick_col(&cols, &["content", "text", "body"]);
    let updated_col = pick_col(&cols, &["updated_at", "created_at"]);

    let (Some(obs_col), Some(content_col)) = (obs_col, content_col) else {
        return Ok(Vec::new());
    };

    let sql = format!(
        "SELECT \"{}\", {}, {}, \"{}\", {} FROM \"{}\"",
        obs_col,
        sel_expr(rev_col.as_deref(), "1"),
        sel_expr(title_col.as_deref(), "''"),
        content_col,
        sel_expr(updated_col.as_deref(), "NULL"),
        table.replace('"', "\"\"")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let Some(observation_id) = read_opt_i64(r, 0)? else {
            continue;
        };
        let revision = read_opt_i64(r, 1)?.unwrap_or(1).max(1);
        let title = read_opt_string(r, 2)?.unwrap_or_default();
        let content = read_opt_string(r, 3)?.unwrap_or_default();
        let updated_at = normalize_epoch_secs(read_opt_i64(r, 4)?, now);
        out.push(ImportedVersionRow {
            observation_id,
            revision,
            title,
            content,
            updated_at,
        });
    }
    Ok(out)
}

fn read_external_sessions(
    conn: &Connection,
    table: &str,
    source_project_filter: SourceProjectFilter<'_>,
    now: i64,
) -> Result<Vec<ImportedSessionRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let sid_col = pick_col(&cols, &["session_id", "id"]);
    let proj_col = pick_col(&cols, &["project_key", "project"]);
    let agent_col = pick_col(&cols, &["agent_id", "agent"]);
    let title_col = pick_col(&cols, &["title", "directory"]);
    let summary_col = pick_col(&cols, &["summary", "goal"]);
    let status_col = pick_col(&cols, &["status"]);
    let start_col = pick_col(&cols, &["started_at", "created_at"]);
    let end_col = pick_col(&cols, &["ended_at", "updated_at"]);

    let Some(sid_col) = sid_col else {
        return Ok(Vec::new());
    };

    let sql = format!(
        "SELECT \"{}\", {}, {}, {}, {}, {}, {}, {} FROM \"{}\"",
        sid_col,
        sel_expr(proj_col.as_deref(), "NULL"),
        sel_expr(agent_col.as_deref(), "NULL"),
        sel_expr(title_col.as_deref(), "''"),
        sel_expr(summary_col.as_deref(), "''"),
        sel_expr(start_col.as_deref(), "NULL"),
        sel_expr(end_col.as_deref(), "NULL"),
        sel_expr(status_col.as_deref(), "'ended'"),
        table.replace('"', "\"\"")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let row_project = read_opt_string(r, 1)?;
        if !source_project_filter.matches(proj_col.is_some(), row_project.as_deref()) {
            continue;
        }
        let Some(sid) = read_opt_string(r, 0)?.filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        let title = read_opt_string(r, 3)?.unwrap_or_default();
        let summary = read_opt_string(r, 4)?.unwrap_or_default();
        let started_at = normalize_epoch_secs(read_opt_i64(r, 5)?, now);
        let ended_at = normalize_epoch_secs(read_opt_i64(r, 6)?, started_at);
        let status = read_opt_string(r, 7)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "ended".to_string());
        out.push(ImportedSessionRow {
            session_id: sid,
            agent_id: read_opt_string(r, 2)?.filter(|s| !s.trim().is_empty()),
            title: if title.trim().is_empty() {
                "Imported session".to_string()
            } else {
                title
            },
            summary,
            status,
            started_at,
            ended_at,
        });
    }
    Ok(out)
}

fn read_external_relations(
    conn: &Connection,
    table: &str,
    now: i64,
) -> Result<Vec<ImportedRelationRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let src_col = pick_col(&cols, &["source_id", "from_id"]);
    let dst_col = pick_col(&cols, &["target_id", "to_id"]);
    let rel_col = pick_col(&cols, &["relation", "relation_type"]);
    let (Some(src_col), Some(dst_col), Some(rel_col)) = (src_col, dst_col, rel_col) else {
        return Ok(Vec::new());
    };
    let reason_col = pick_col(&cols, &["reason", "reasoning"]);
    let evidence_col = pick_col(&cols, &["evidence"]);
    let conf_col = pick_col(&cols, &["confidence"]);
    let status_col = pick_col(&cols, &["judgment_status", "status"]);
    let sync_col = pick_col(&cols, &["sync_id"]);
    let actor_col = pick_col(&cols, &["marked_by_actor", "actor"]);
    let model_col = pick_col(&cols, &["model_provenance", "model"]);
    let created_col = pick_col(&cols, &["created_at"]);
    let updated_col = pick_col(&cols, &["updated_at"]);

    let sql = format!(
        "SELECT \"{}\", \"{}\", \"{}\", {}, {}, {}, {}, {}, {}, {}, {}, {} FROM \"{}\"",
        src_col,
        dst_col,
        rel_col,
        sel_expr(reason_col.as_deref(), "''"),
        sel_expr(evidence_col.as_deref(), "''"),
        sel_expr(conf_col.as_deref(), "1.0"),
        sel_expr(status_col.as_deref(), "'proposed'"),
        sel_expr(created_col.as_deref(), "NULL"),
        sel_expr(updated_col.as_deref(), "NULL"),
        sel_expr(sync_col.as_deref(), "NULL"),
        sel_expr(actor_col.as_deref(), "'agent'"),
        sel_expr(model_col.as_deref(), "NULL"),
        table.replace('"', "\"\"")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let Some(source_id) = read_opt_i64(r, 0)? else {
            continue;
        };
        let Some(target_id) = read_opt_i64(r, 1)? else {
            continue;
        };
        let Some(relation) = read_opt_string(r, 2)?.filter(|s| !s.trim().is_empty()) else {
            continue;
        };
        let confidence = match r.get_ref(5)? {
            ValueRef::Real(f) => f,
            ValueRef::Integer(i) => i as f64,
            _ => 1.0,
        };
        let created_at = normalize_epoch_secs(read_opt_i64(r, 7)?, now);
        let updated_at = normalize_epoch_secs(read_opt_i64(r, 8)?, created_at);
        out.push(ImportedRelationRow {
            source_id,
            target_id,
            relation,
            reason: read_opt_string(r, 3)?.unwrap_or_default(),
            evidence: read_opt_string(r, 4)?.unwrap_or_default(),
            confidence,
            judgment_status: read_opt_string(r, 6)?
                .map(|s| normalize_judgment_status(&s))
                .unwrap_or_else(|| "proposed".to_string()),
            sync_id: read_opt_string(r, 9)?.filter(|s| !s.trim().is_empty()),
            marked_by_actor: read_opt_string(r, 10)?
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "agent".to_string()),
            model_provenance: read_opt_string(r, 11)?.filter(|s| !s.trim().is_empty()),
            created_at,
            updated_at,
        });
    }
    Ok(out)
}

fn read_external_prompts(
    conn: &Connection,
    table: &str,
    source_project_filter: SourceProjectFilter<'_>,
    source_label: &str,
    now: i64,
) -> Result<Vec<ImportedPromptRow>> {
    let cols = inspect_table_columns(conn, table)?;
    let id_col = pick_col(&cols, &["id"]);
    let sync_col = pick_col(&cols, &["sync_id"]);
    let proj_col = pick_col(&cols, &["project_key", "project"]);
    let sess_col = pick_col(&cols, &["session_id"]);
    let role_col = pick_col(&cols, &["role"]);
    let content_col = pick_col(&cols, &["content", "prompt", "text", "body"]);
    let created_col = pick_col(&cols, &["created_at", "created_at_epoch"]);

    let Some(content_col) = content_col else {
        return Ok(Vec::new());
    };

    let sql = format!(
        "SELECT {}, {}, {}, {}, {}, \"{}\", {} FROM \"{}\"",
        sel_expr(id_col.as_deref(), "NULL"),
        sel_expr(sync_col.as_deref(), "NULL"),
        sel_expr(proj_col.as_deref(), "NULL"),
        sel_expr(sess_col.as_deref(), "NULL"),
        sel_expr(role_col.as_deref(), "'user'"),
        content_col,
        sel_expr(created_col.as_deref(), "NULL"),
        table.replace('"', "\"\"")
    );

    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query([])?;
    let mut out = Vec::new();
    while let Some(r) = rows.next()? {
        let row_project = read_opt_string(r, 2)?;
        if !source_project_filter.matches(proj_col.is_some(), row_project.as_deref()) {
            continue;
        }
        let content = read_opt_string(r, 5)?.unwrap_or_default();
        if content.trim().is_empty() {
            continue;
        }
        let old_id = read_opt_i64(r, 0)?;
        let sync_id = read_opt_string(r, 1)?
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                let basis = format!(
                    "extprm|{source_label}|{}|{}|{content}",
                    row_project.as_deref().unwrap_or(""),
                    old_id.unwrap_or(0)
                );
                format!("prm_{}", &sha256_hex(&basis)[..24])
            });
        let created_at = normalize_epoch_secs(read_opt_i64(r, 6)?, now);
        out.push(ImportedPromptRow {
            sync_id,
            session_id: read_opt_string(r, 3)?.filter(|s| !s.trim().is_empty()),
            role: read_opt_string(r, 4)?
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| "user".to_string()),
            content,
            created_at,
        });
    }
    Ok(out)
}
