use rusqlite::{params, OptionalExtension};

use crate::error::{CtxError, Result};
use crate::store::now_unix_secs;

use super::observations::map_summary_row;
use super::sanitize::{normalize_expected_project, redact_sensitive_memory_text, MAX_SEARCH_LIMIT};
use super::types::{ObservationSummary, ProjectSessionSummary, SessionRecord, TimelineResult};
use super::{get_node_id, next_change_seq, ProjectMemoryStore};

impl ProjectMemoryStore {
    /// Return chronological neighbors (`before` and `after`) around `obs_id` within its project.
    pub fn get_timeline(
        &self,
        obs_id: i64,
        project_key: Option<&str>,
        before: usize,
        after: usize,
    ) -> Result<Option<TimelineResult>> {
        let expected = normalize_expected_project(project_key)?;
        let capped_before = before.min(MAX_SEARCH_LIMIT) as i64;
        let capped_after = after.min(MAX_SEARCH_LIMIT) as i64;
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let focus: Option<ObservationSummary> = conn
                .query_row(
                    "SELECT o.id, o.sync_id, o.project_key, o.obs_type, o.topic_key, o.title, o.summary,
                            o.source_kind, o.source_ref, o.pinned, o.status, o.review_after,
                            o.revision_count,
                            (SELECT COUNT(*) FROM pm_relations r WHERE r.source_id = o.id OR r.target_id = o.id) AS rel_count,
                            o.created_at, o.updated_at
                     FROM pm_observations o
                     WHERE o.id = ?1 AND o.deleted_at IS NULL",
                    params![obs_id],
                    |r| map_summary_row(r, now),
                )
                .optional()?;

            let Some(focus) = focus else {
                return Ok(None);
            };
            if let Some(ref exp) = expected {
                if focus.project_key != *exp {
                    return Err(CtxError::InvalidInput(format!(
                        "observation {obs_id} belongs to project '{}', not '{exp}'",
                        focus.project_key
                    )));
                }
            }

            let mut before_rows: Vec<ObservationSummary> = if capped_before > 0 {
                let mut stmt = conn.prepare(
                    "SELECT o.id, o.sync_id, o.project_key, o.obs_type, o.topic_key, o.title, o.summary,
                            o.source_kind, o.source_ref, o.pinned, o.status, o.review_after,
                            o.revision_count,
                            (SELECT COUNT(*) FROM pm_relations r WHERE r.source_id = o.id OR r.target_id = o.id) AS rel_count,
                            o.created_at, o.updated_at
                     FROM pm_observations o
                     WHERE o.project_key = ?1
                       AND o.deleted_at IS NULL
                       AND (o.created_at < ?2 OR (o.created_at = ?2 AND o.id < ?3))
                     ORDER BY o.created_at DESC, o.id DESC
                     LIMIT ?4",
                )?;
                let mut rows = stmt
                    .query_map(
                        params![focus.project_key, focus.created_at, focus.id, capped_before],
                        |r| map_summary_row(r, now),
                    )?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows.reverse();
                rows
            } else {
                Vec::new()
            };

            let after_rows: Vec<ObservationSummary> = if capped_after > 0 {
                let mut stmt = conn.prepare(
                    "SELECT o.id, o.sync_id, o.project_key, o.obs_type, o.topic_key, o.title, o.summary,
                            o.source_kind, o.source_ref, o.pinned, o.status, o.review_after,
                            o.revision_count,
                            (SELECT COUNT(*) FROM pm_relations r WHERE r.source_id = o.id OR r.target_id = o.id) AS rel_count,
                            o.created_at, o.updated_at
                     FROM pm_observations o
                     WHERE o.project_key = ?1
                       AND o.deleted_at IS NULL
                       AND (o.created_at > ?2 OR (o.created_at = ?2 AND o.id > ?3))
                     ORDER BY o.created_at ASC, o.id ASC
                     LIMIT ?4",
                )?;
                let rows = stmt
                    .query_map(
                        params![focus.project_key, focus.created_at, focus.id, capped_after],
                        |r| map_summary_row(r, now),
                    )?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                rows
            } else {
                Vec::new()
            };

            let total_in_project: usize = conn
                .query_row(
                    "SELECT COUNT(*) FROM pm_observations WHERE project_key = ?1 AND deleted_at IS NULL",
                    params![focus.project_key],
                    |r| r.get::<_, i64>(0),
                )?
                .max(0) as usize;

            // Ensure `before_rows` is strictly chronological ascending.
            before_rows.sort_by_key(|o| (o.created_at, o.id));

            Ok(Some(TimelineResult {
                project_key: focus.project_key.clone(),
                focus,
                before: before_rows,
                after: after_rows,
                total_in_project,
            }))
        })
    }

    pub fn session_start(
        &self,
        session_id: &str,
        project_key: &str,
        agent_id: Option<&str>,
        title: Option<&str>,
    ) -> Result<SessionRecord> {
        let sid = session_id.trim();
        let pk = project_key.trim();
        if sid.is_empty() || pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "session_id and project_key are required".to_string(),
            ));
        }
        let clean_title = redact_sensitive_memory_text(title.unwrap_or("Session").trim());
        let clean_agent = agent_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let origin_node = get_node_id(&tx)?;
            let seq = next_change_seq(&tx)?;
            tx.execute(
                "INSERT INTO pm_sessions (
                    session_id, project_key, agent_id, title, summary, status,
                    origin_node, updated_seq, started_at, ended_at
                 ) VALUES (?1, ?2, ?3, ?4, '', 'active', ?5, ?6, ?7, ?7)
                 ON CONFLICT(session_id) DO UPDATE SET
                    project_key = excluded.project_key,
                    agent_id = COALESCE(excluded.agent_id, pm_sessions.agent_id),
                    title = CASE WHEN excluded.title != '' THEN excluded.title ELSE pm_sessions.title END,
                    status = 'active',
                    origin_node = excluded.origin_node,
                    updated_seq = excluded.updated_seq",
                params![sid, pk, clean_agent, clean_title, origin_node, seq, now],
            )?;
            let rec = query_session_record(&tx, sid)?.ok_or_else(|| {
                CtxError::NotFound(format!("session '{sid}' missing after start"))
            })?;
            tx.commit()?;
            Ok(rec)
        })
    }

    pub fn session_end(
        &self,
        session_id: &str,
        summary: Option<&str>,
    ) -> Result<Option<SessionRecord>> {
        let sid = session_id.trim();
        if sid.is_empty() {
            return Err(CtxError::InvalidInput(
                "session_id cannot be empty".to_string(),
            ));
        }
        let clean_summary = summary
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(redact_sensitive_memory_text);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let exists: i64 = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM pm_sessions WHERE session_id = ?1)",
                params![sid],
                |r| r.get(0),
            )?;
            if exists == 0 {
                return Ok(None);
            }
            let seq = next_change_seq(&tx)?;
            let origin_node = get_node_id(&tx)?;
            tx.execute(
                "UPDATE pm_sessions
                 SET status = 'ended',
                     summary = COALESCE(?1, summary),
                     origin_node = ?2,
                     updated_seq = ?3,
                     ended_at = ?4
                 WHERE session_id = ?5",
                params![clean_summary, origin_node, seq, now, sid],
            )?;
            let rec = query_session_record(&tx, sid)?;
            tx.commit()?;
            Ok(rec)
        })
    }

    pub fn session_finalize(
        &self,
        session_id: &str,
        title: Option<&str>,
        summary: &str,
    ) -> Result<Option<SessionRecord>> {
        let sid = session_id.trim();
        if sid.is_empty() {
            return Err(CtxError::InvalidInput(
                "session_id cannot be empty".to_string(),
            ));
        }
        let clean_title = title
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(redact_sensitive_memory_text);
        let clean_summary = redact_sensitive_memory_text(summary.trim());
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let exists: i64 = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM pm_sessions WHERE session_id = ?1)",
                params![sid],
                |r| r.get(0),
            )?;
            if exists == 0 {
                return Ok(None);
            }
            let seq = next_change_seq(&tx)?;
            let origin_node = get_node_id(&tx)?;
            tx.execute(
                "UPDATE pm_sessions
                 SET status = 'finalized',
                     title = COALESCE(?1, title),
                     summary = ?2,
                     origin_node = ?3,
                     updated_seq = ?4,
                     ended_at = ?5
                 WHERE session_id = ?6",
                params![clean_title, clean_summary, origin_node, seq, now, sid],
            )?;
            let rec = query_session_record(&tx, sid)?;
            tx.commit()?;
            Ok(rec)
        })
    }

    pub fn save_session_summary(
        &self,
        session_id: &str,
        project_key: &str,
        agent_id: Option<&str>,
        title: &str,
        summary: &str,
    ) -> Result<ProjectSessionSummary> {
        let sid = session_id.trim();
        let pk = project_key.trim();
        if sid.is_empty() || pk.is_empty() {
            return Err(CtxError::InvalidInput(
                "session_id and project_key are required".to_string(),
            ));
        }
        let clean_title = redact_sensitive_memory_text(title.trim());
        let clean_summary = redact_sensitive_memory_text(summary.trim());
        let clean_agent = agent_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            let tx = conn.transaction()?;
            let origin_node = get_node_id(&tx)?;
            let seq = next_change_seq(&tx)?;
            tx.execute(
                "INSERT INTO pm_sessions (
                    session_id, project_key, agent_id, title, summary, status,
                    origin_node, updated_seq, started_at, ended_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, 'summarized', ?6, ?7, ?8, ?9)
                 ON CONFLICT(session_id) DO UPDATE SET
                    project_key = excluded.project_key,
                    agent_id = COALESCE(excluded.agent_id, pm_sessions.agent_id),
                    title = excluded.title,
                    summary = excluded.summary,
                    status = CASE WHEN pm_sessions.status = 'finalized' THEN 'finalized' ELSE 'summarized' END,
                    origin_node = excluded.origin_node,
                    updated_seq = excluded.updated_seq,
                    ended_at = excluded.ended_at",
                params![
                    sid,
                    pk,
                    clean_agent,
                    clean_title,
                    clean_summary,
                    origin_node,
                    seq,
                    now,
                    now
                ],
            )?;
            let row = tx.query_row(
                "SELECT session_id, project_key, agent_id, title, summary, started_at, ended_at
                 FROM pm_sessions WHERE session_id = ?1",
                params![sid],
                |r| {
                    Ok(ProjectSessionSummary {
                        session_id: r.get(0)?,
                        project_key: r.get(1)?,
                        agent_id: r.get(2)?,
                        title: r.get(3)?,
                        summary: r.get(4)?,
                        started_at: r.get(5)?,
                        ended_at: r.get(6)?,
                    })
                },
            )?;
            tx.commit()?;
            Ok(row)
        })
    }

    pub fn recent_sessions(
        &self,
        project_key: &str,
        limit: usize,
    ) -> Result<Vec<ProjectSessionSummary>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let capped = limit.clamp(1, MAX_SEARCH_LIMIT) as i64;
        let pk = project_key.trim();
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT session_id, project_key, agent_id, title, summary, started_at, ended_at
                 FROM pm_sessions
                 WHERE project_key = ?1
                 ORDER BY ended_at DESC, started_at DESC
                 LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![pk, capped], |r| {
                    Ok(ProjectSessionSummary {
                        session_id: r.get(0)?,
                        project_key: r.get(1)?,
                        agent_id: r.get(2)?,
                        title: r.get(3)?,
                        summary: r.get(4)?,
                        started_at: r.get(5)?,
                        ended_at: r.get(6)?,
                    })
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            Ok(rows)
        })
    }
}

fn query_session_record(
    conn: &rusqlite::Connection,
    session_id: &str,
) -> Result<Option<SessionRecord>> {
    let row = conn
        .query_row(
            "SELECT session_id, project_key, agent_id, title, summary, status, origin_node, started_at, ended_at
             FROM pm_sessions WHERE session_id = ?1",
            params![session_id],
            |r| {
                Ok(SessionRecord {
                    session_id: r.get(0)?,
                    project_key: r.get(1)?,
                    agent_id: r.get(2)?,
                    title: r.get(3)?,
                    summary: r.get(4)?,
                    status: r.get(5)?,
                    origin_node: r.get(6)?,
                    started_at: r.get(7)?,
                    ended_at: r.get(8)?,
                })
            },
        )
        .optional()?;
    Ok(row)
}
