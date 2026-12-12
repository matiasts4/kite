//! Idempotent session folding, KV-cache-safe injection replay, and hidden Windows breakaway worker.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::env_facts::families::{
    apply_observation_to_facts, forget_facts, load_facts, load_forgotten, render_facts_block,
    select_and_render_facts, unforget_facts, upsert_fact, EnvFactRecord, FactFamily, MAX_FACTS,
    MAX_TOKENS,
};
use crate::env_facts::proposer::{
    accept_proposed_candidates, build_proposer_view, CompiledDetector, DetectorSpec,
    ProposerBackend, PROPOSE_CADENCE,
};
use crate::env_facts::observe::{observe_trace, TaskObservation};
use crate::error::Result;
use crate::store::{now_unix_secs, ContextStore};
use crate::trace::{discover_host_sessions, AgentHost, HostFilter, SessionTrace};

/// Default stale threshold (seconds) for catching up unfolded sessions on `SessionStart`.
pub const DEFAULT_STALE_SESSION_SECS: u64 = 600;

/// Result of rendering environment facts for a `SessionStart` hook or envelope.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionFactsRender {
    pub injected_ids: Vec<String>,
    pub rendered_block: String,
    pub replayed: bool,
}

/// Summary returned after folding a session trace into `repo_env_facts`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FoldSummary {
    pub session_id: String,
    pub host: String,
    pub repo_key: String,
    pub facts_updated: usize,
    pub proposed_added: usize,
    pub imported: bool,
}

/// Candidate unfolded session discovered for catch-up folding.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingStaleSession {
    pub session_id: String,
    pub host: String,
    pub transcript_path: Option<PathBuf>,
    pub from_pending_queue: bool,
}

/// High-level SQLite-backed store for environment facts, session injections, and folding.
#[derive(Clone)]
pub struct EnvFactsStore {
    store: ContextStore,
}

impl EnvFactsStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    /// Render environment facts for `session_id`, replaying the exact persisted block from
    /// `session_injections` when present so resumed sessions preserve the provider KV cache.
    pub fn render_for_session(
        &self,
        session_id: &str,
        host: &str,
        repo_key: &str,
        is_fresh: bool,
    ) -> Result<Option<SessionFactsRender>> {
        let existing: Option<(String, String)> = self.store.with_conn(|conn| {
            conn.query_row(
                "SELECT injected_ids_json, rendered_block
                 FROM session_injections
                 WHERE session_id = ?1 AND host = ?2",
                params![session_id, host],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(Into::into)
        })?;

        if let Some((ids_json, rendered_block)) = existing {
            let injected_ids: Vec<String> = serde_json::from_str(&ids_json).unwrap_or_default();
            return Ok(Some(SessionFactsRender {
                injected_ids,
                rendered_block,
                replayed: true,
            }));
        }

        if !is_fresh {
            return Ok(None);
        }

        let facts = load_facts(&self.store, repo_key, host)?;
        let selected = select_and_render_facts(&facts, MAX_FACTS, MAX_TOKENS);
        if selected.is_empty() {
            return Ok(None);
        }

        let injected_ids: Vec<String> = selected.iter().map(|s| s.fact_id.clone()).collect();
        let rendered_block = render_facts_block(&selected);
        let ids_json = serde_json::to_string(&injected_ids)?;
        let now = now_unix_secs();

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO session_injections (
                    session_id, host, repo_key, injected_ids_json, rendered_block, created_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(session_id, host) DO NOTHING",
                params![
                    session_id,
                    host,
                    repo_key,
                    ids_json,
                    rendered_block,
                    now
                ],
            )?;
            Ok(())
        })?;

        Ok(Some(SessionFactsRender {
            injected_ids,
            rendered_block,
            replayed: false,
        }))
    }

    /// Idempotently fold a [`SessionTrace`] into `repo_env_facts` and record it in
    /// `folded_sessions`. A session with `status = 'folded'` never folds twice.
    pub fn fold_trace(
        &self,
        trace: &SessionTrace,
        repo_key: &str,
        imported: bool,
        proposer_backend: Option<&dyn ProposerBackend>,
    ) -> Result<Option<FoldSummary>> {
        let host = trace.host.as_str();
        let existing_status: Option<String> = self.store.with_conn(|conn| {
            conn.query_row(
                "SELECT status FROM folded_sessions WHERE session_id = ?1 AND host = ?2",
                params![trace.session_id, host],
                |r| r.get(0),
            )
            .optional()
            .map_err(Into::into)
        })?;

        if matches!(existing_status.as_deref(), Some("folded")) {
            return Ok(None);
        }

        let injected_ids: BTreeSet<String> = self
            .store
            .with_conn(|conn| {
                let raw: Option<String> = conn
                    .query_row(
                        "SELECT injected_ids_json FROM session_injections
                         WHERE session_id = ?1 AND host = ?2",
                        params![trace.session_id, host],
                        |r| r.get(0),
                    )
                    .optional()?;
                Ok(raw)
            })?
            .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
            .map(|v| v.into_iter().collect())
            .unwrap_or_default();

        let obs = observe_trace(trace);
        let now = now_unix_secs();
        let mut facts_map: BTreeMap<String, EnvFactRecord> = load_facts(&self.store, repo_key, host)?
            .into_iter()
            .map(|f| (f.fact_id.clone(), f))
            .collect();
        let forgotten = load_forgotten(&self.store, repo_key, host)?;

        let mut facts_updated = apply_observation_to_facts(
            &obs,
            repo_key,
            host,
            &mut facts_map,
            &forgotten,
            &injected_ids,
            now,
        );

        // Evaluate host-executable detectors on any existing Proposed facts
        facts_updated += evaluate_proposed_detectors(&obs, &mut facts_map, now);

        for rec in facts_map.values() {
            upsert_fact(&self.store, rec)?;
        }

        // Optional Stage-2 proposer
        let mut proposed_added = 0usize;
        if let Some(backend) = proposer_backend {
            if !imported {
                let folded_count: usize = self.store.with_conn(|conn| {
                    let cnt: i64 = conn.query_row(
                        "SELECT COUNT(*) FROM folded_sessions
                         WHERE repo_key = ?1 AND host = ?2 AND status = 'folded'",
                        params![repo_key, host],
                        |r| r.get(0),
                    )?;
                    Ok(cnt.max(0) as usize)
                })?;

                if (folded_count + 1) % PROPOSE_CADENCE == 0 {
                    let all_facts: Vec<EnvFactRecord> = facts_map.values().cloned().collect();
                    let view = build_proposer_view(repo_key, host, &[obs], &all_facts);
                    if let Ok(resp) = backend.propose(&view) {
                        let accepted = accept_proposed_candidates(
                            repo_key,
                            host,
                            resp.candidates,
                            &all_facts,
                            &forgotten,
                            now,
                        );
                        proposed_added = accepted.len();
                        for rec in accepted {
                            upsert_fact(&self.store, &rec)?;
                        }
                    }
                }
            }
        }

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO folded_sessions (
                    session_id, host, repo_key, transcript_path, status, imported,
                    prompts, effective_tokens, priced_by, optimizer_tokens, folded_at
                 ) VALUES (?1, ?2, ?3, NULL, 'folded', ?4, ?5, NULL, NULL, 0, ?6)
                 ON CONFLICT(session_id, host) DO UPDATE SET
                    repo_key = excluded.repo_key,
                    status = 'folded',
                    imported = excluded.imported,
                    prompts = excluded.prompts,
                    folded_at = excluded.folded_at",
                params![
                    trace.session_id,
                    host,
                    repo_key,
                    i64::from(imported),
                    trace.prompts as i64,
                    now
                ],
            )?;
            Ok(())
        })?;

        Ok(Some(FoldSummary {
            session_id: trace.session_id.clone(),
            host: host.to_string(),
            repo_key: repo_key.to_string(),
            facts_updated,
            proposed_added,
            imported,
        }))
    }

    pub fn list_facts(&self, repo_key: &str, host: &str) -> Result<Vec<EnvFactRecord>> {
        load_facts(&self.store, repo_key, host)
    }

    pub fn forget_facts(&self, repo_key: &str, host: &str, ids: &[String]) -> Result<usize> {
        forget_facts(&self.store, repo_key, host, ids)
    }

    pub fn unforget_facts(&self, repo_key: &str, host: &str, ids: &[String]) -> Result<usize> {
        unforget_facts(&self.store, repo_key, host, ids)
    }
}

fn evaluate_proposed_detectors(
    obs: &TaskObservation,
    facts_map: &mut BTreeMap<String, EnvFactRecord>,
    now_ts: i64,
) -> usize {
    let mut updated = 0usize;
    for rec in facts_map.values_mut() {
        if rec.family != FactFamily::Proposed {
            continue;
        }
        let Some(ref det_json) = rec.detector_json else {
            continue;
        };
        let Ok(spec) = serde_json::from_str::<DetectorSpec>(det_json) else {
            continue;
        };
        let Ok(compiled) = CompiledDetector::compile(spec) else {
            continue;
        };
        if !compiled.matches_scope(obs) {
            continue;
        }
        if compiled.matches_contradict(obs) {
            rec.lifecycle.update(false, &obs.session_id, "proposed", now_ts, false);
            rec.lifecycle.record_firing(false);
            rec.updated_at = now_ts;
            updated += 1;
        } else if compiled.matches_confirm(obs) {
            rec.lifecycle.update(true, &obs.session_id, "proposed", now_ts, false);
            rec.lifecycle.record_firing(compiled.matches_fired(obs));
            rec.updated_at = now_ts;
            updated += 1;
        } else if compiled.matches_fired(obs) {
            rec.lifecycle.record_firing(true);
            rec.updated_at = now_ts;
            updated += 1;
        }
    }
    updated
}

/// Spawn a detached background fold process (`kite ctx fold run ...`) using [`crate::hidden_command`]
/// with `CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB` on Windows.
///
/// If spawning fails (for example, when a restricted parent Windows Job Object denies breakaway),
/// queues a `status = 'pending'` row in `folded_sessions` and returns `Ok(false)`.
pub fn spawn_detached_fold(
    store: &ContextStore,
    session_id: &str,
    host: &str,
    repo_root: &Path,
    transcript_path: &Path,
) -> Result<bool> {
    let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("kite"));
    let mut cmd = crate::hidden_command(exe);
    cmd.args(["ctx", "fold", "run", "--session", session_id, "--host", host])
        .arg("--cwd")
        .arg(repo_root)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
        cmd.creation_flags(
            CREATE_NO_WINDOW | CREATE_NEW_PROCESS_GROUP | CREATE_BREAKAWAY_FROM_JOB,
        );
    }

    match cmd.spawn() {
        Ok(_child) => Ok(true),
        Err(_) => {
            let repo_key = crate::economy_config::derive_canonical_repo_key(repo_root);
            let now = now_unix_secs();
            let tpath = transcript_path.to_string_lossy().to_string();
            store.with_conn(|conn| {
                conn.execute(
                    "INSERT INTO folded_sessions (
                        session_id, host, repo_key, transcript_path, status, imported,
                        prompts, effective_tokens, priced_by, optimizer_tokens, folded_at
                     ) VALUES (?1, ?2, ?3, ?4, 'pending', 0, NULL, NULL, NULL, 0, ?5)
                     ON CONFLICT(session_id, host) DO NOTHING",
                    params![session_id, host, repo_key, tpath, now],
                )?;
                Ok(())
            })?;
            Ok(false)
        }
    }
}

/// Find pending queued sessions and stale unfolded sessions on disk (older than `stale_secs`,
/// default `600`) for catch-up folding on `SessionStart`.
pub fn pending_stale_sessions(
    store: &ContextStore,
    home: &Path,
    host: &str,
    repo_key: &str,
    exclude_session_id: Option<&str>,
    stale_secs: u64,
) -> Result<Vec<PendingStaleSession>> {
    let mut out = Vec::new();
    let mut seen_ids = BTreeSet::new();

    // 1. Pending rows from `folded_sessions`
    store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT session_id, transcript_path
             FROM folded_sessions
             WHERE host = ?1 AND repo_key = ?2 AND status = 'pending'",
        )?;
        let mut rows = stmt.query(params![host, repo_key])?;
        while let Some(r) = rows.next()? {
            let sid: String = r.get(0)?;
            if exclude_session_id == Some(sid.as_str()) {
                continue;
            }
            let tpath: Option<String> = r.get(1)?;
            seen_ids.insert(sid.clone());
            out.push(PendingStaleSession {
                session_id: sid,
                host: host.to_string(),
                transcript_path: tpath.map(PathBuf::from),
                from_pending_queue: true,
            });
        }
        Ok(())
    })?;

    // 2. Unfolded stale sessions on disk
    let filter = AgentHost::parse(host)
        .map(HostFilter::Single)
        .unwrap_or(HostFilter::All);
    let now = now_unix_secs().max(0) as u64;
    let discovered = discover_host_sessions(home, filter, Some(32));

    let already_folded: BTreeSet<String> = store.with_conn(|conn| {
        let mut stmt = conn.prepare(
            "SELECT session_id FROM folded_sessions WHERE host = ?1 AND status != 'pending'",
        )?;
        let mut rows = stmt.query(params![host])?;
        let mut set = BTreeSet::new();
        while let Some(r) = rows.next()? {
            set.insert(r.get::<_, String>(0)?);
        }
        Ok(set)
    })?;

    for item in discovered {
        if exclude_session_id == Some(item.session_id.as_str()) {
            continue;
        }
        if seen_ids.contains(&item.session_id) || already_folded.contains(&item.session_id) {
            continue;
        }
        if now.saturating_sub(item.modified_unix_secs) >= stale_secs {
            seen_ids.insert(item.session_id.clone());
            out.push(PendingStaleSession {
                session_id: item.session_id,
                host: item.host.as_str().to_string(),
                transcript_path: Some(item.path),
                from_pending_queue: false,
            });
        }
    }

    Ok(out)
}
