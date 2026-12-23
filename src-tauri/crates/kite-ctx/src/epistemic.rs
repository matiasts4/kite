//! Epistemic ledger: per-session, parent-session, and swarm-inherited tracking of
//! delivered semantic symbols for 1-line unchanged stubs and symbol-level diffs.

use std::collections::HashMap;
use std::sync::Arc;

use parking_lot::RwLock;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::Result;
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::estimate_tokens;

/// Maximum number of epistemic entries kept in the hot in-memory write-through cache.
pub const MAX_EPISTEMIC_CACHE_ENTRIES: usize = 4096;

/// Derive the canonical logical `repo_key` for epistemic deduplication from `cwd`.
///
/// Uses the shared git common-dir workspace root (`--git-common-dir`) so the main
/// repository and parallel isolated slots/worktrees share one logical namespace while
/// per-symbol `body_blake3` hashes differentiate locally edited symbols.
pub fn logical_repo_key_for(cwd: &std::path::Path) -> String {
    let canonical = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    crate::shared_ctx::canonical_git_workspace_root(&canonical)
        .to_string_lossy()
        .replace('\\', "/")
}

/// Hierarchical lookup scope for epistemic deduplication.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EpistemicScope {
    pub session_id: String,
    pub parent_session_id: Option<String>,
    pub swarm_id: Option<String>,
}

impl EpistemicScope {
    pub fn session(session_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            parent_session_id: None,
            swarm_id: None,
        }
    }

    pub fn with_parent(mut self, parent_session_id: Option<String>) -> Self {
        self.parent_session_id = parent_session_id.filter(|s| !s.trim().is_empty());
        self
    }

    pub fn with_swarm(mut self, swarm_id: Option<String>) -> Self {
        self.swarm_id = swarm_id.filter(|s| !s.trim().is_empty());
        self
    }

    fn lookup_chain(&self) -> Vec<(&'static str, &str)> {
        let mut chain = Vec::with_capacity(3);
        let sid = self.session_id.trim();
        if !sid.is_empty() {
            chain.push(("session", sid));
        }
        if let Some(ref pid) = self.parent_session_id {
            let p = pid.trim();
            if !p.is_empty() && p != sid {
                chain.push(("session", p));
            }
        }
        if let Some(ref sw) = self.swarm_id {
            let s = sw.trim();
            if !s.is_empty() {
                chain.push(("swarm", s));
            }
        }
        chain
    }
}

/// Persisted snapshot of a previously delivered symbol.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct EpistemicRecord {
    pub rel_path: String,
    pub symbol_fqn: String,
    pub body_blake3: String,
    pub sig_blake3: String,
    pub body_snapshot: String,
    pub delivered_turn: u32,
    pub seen_at: i64,
    pub via_scope: String,
}

/// Outcome returned by [`EpistemicStore::deliver_symbol`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub enum EpistemicDelivery {
    Full {
        content: String,
        turn: u32,
    },
    UnchangedStub {
        stub: String,
        prior_turn: u32,
        via_scope: String,
    },
    SymbolDiff {
        diff: String,
        prior_turn: u32,
        new_turn: u32,
    },
}

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
struct CacheKey {
    scope_kind: String,
    scope_id: String,
    repo_key: String,
    rel_path: String,
    symbol_fqn: String,
}

/// Write-through RAM + SQLite store backing hierarchical symbol deduplication.
#[derive(Clone)]
pub struct EpistemicStore {
    store: ContextStore,
    cache: Arc<RwLock<HashMap<CacheKey, EpistemicRecord>>>,
    turn_counters: Arc<RwLock<HashMap<String, u32>>>,
}

impl EpistemicStore {
    pub fn new(store: ContextStore) -> Self {
        Self {
            store,
            cache: Arc::new(RwLock::new(HashMap::new())),
            turn_counters: Arc::new(RwLock::new(HashMap::new())),
        }
    }

    /// Resolve how a symbol should be delivered to `scope`:
    /// full body (unseen / `fresh`), 1-line stub (unchanged hash, zero DB write),
    /// or compact line unified diff (when smaller than the full body).
    #[allow(clippy::too_many_arguments)]
    pub fn deliver_symbol(
        &self,
        scope: &EpistemicScope,
        repo_key: &str,
        rel_path: &str,
        symbol_fqn: &str,
        start_line: u32,
        end_line: u32,
        body_blake3: &str,
        sig_blake3: &str,
        current_body: &str,
        fresh: bool,
    ) -> Result<EpistemicDelivery> {
        let norm_rel = rel_path.replace('\\', "/");

        if !fresh {
            if let Some(prior) = self.lookup_hierarchy(scope, repo_key, &norm_rel, symbol_fqn)? {
                if prior.body_blake3 == body_blake3 {
                    let stub = format!(
                        "[Seen, unchanged: {norm_rel}:{start_line}-{end_line} {symbol_fqn} (t#{}, pass fresh=true for full)]",
                        prior.delivered_turn
                    );
                    return Ok(EpistemicDelivery::UnchangedStub {
                        stub,
                        prior_turn: prior.delivered_turn,
                        via_scope: prior.via_scope,
                    });
                }

                let diff = compute_symbol_unified_diff(
                    &norm_rel,
                    symbol_fqn,
                    start_line,
                    &prior.body_snapshot,
                    current_body,
                    prior.delivered_turn,
                );
                let new_turn = self.next_turn(&scope.session_id)?;
                let rec = EpistemicRecord {
                    rel_path: norm_rel.clone(),
                    symbol_fqn: symbol_fqn.to_string(),
                    body_blake3: body_blake3.to_string(),
                    sig_blake3: sig_blake3.to_string(),
                    body_snapshot: current_body.to_string(),
                    delivered_turn: new_turn,
                    seen_at: now_unix_secs(),
                    via_scope: format!("session:{}", scope.session_id.trim()),
                };
                self.persist_for_scope(scope, repo_key, &rec)?;

                if estimate_tokens(&diff) < estimate_tokens(current_body) {
                    return Ok(EpistemicDelivery::SymbolDiff {
                        diff,
                        prior_turn: prior.delivered_turn,
                        new_turn,
                    });
                }
                return Ok(EpistemicDelivery::Full {
                    content: current_body.to_string(),
                    turn: new_turn,
                });
            }
        }

        let new_turn = self.next_turn(&scope.session_id)?;
        let rec = EpistemicRecord {
            rel_path: norm_rel,
            symbol_fqn: symbol_fqn.to_string(),
            body_blake3: body_blake3.to_string(),
            sig_blake3: sig_blake3.to_string(),
            body_snapshot: current_body.to_string(),
            delivered_turn: new_turn,
            seen_at: now_unix_secs(),
            via_scope: format!("session:{}", scope.session_id.trim()),
        };
        self.persist_for_scope(scope, repo_key, &rec)?;

        Ok(EpistemicDelivery::Full {
            content: current_body.to_string(),
            turn: new_turn,
        })
    }

    /// Read-only planning step for symbol delivery: computes `Full`, `UnchangedStub`, or
    /// `SymbolDiff` WITHOUT mutating RAM or SQLite yet so callers that truncate/drop blocks
    /// under tight token budgets can commit only the symbols that actually survived packing.
    #[allow(clippy::too_many_arguments)]
    pub fn plan_symbol_delivery(
        &self,
        scope: &EpistemicScope,
        repo_key: &str,
        rel_path: &str,
        symbol_fqn: &str,
        start_line: u32,
        end_line: u32,
        body_blake3: &str,
        sig_blake3: &str,
        current_body: &str,
        fresh: bool,
    ) -> Result<(EpistemicDelivery, Option<EpistemicRecord>)> {
        let norm_rel = rel_path.replace('\\', "/");
        if !fresh {
            if let Some(prior) = self.lookup_hierarchy(scope, repo_key, &norm_rel, symbol_fqn)? {
                if prior.body_blake3 == body_blake3 {
                    let stub = format!(
                        "[Seen, unchanged: {norm_rel}:{start_line}-{end_line} {symbol_fqn} (t#{}, pass fresh=true for full)]",
                        prior.delivered_turn
                    );
                    return Ok((
                        EpistemicDelivery::UnchangedStub {
                            stub,
                            prior_turn: prior.delivered_turn,
                            via_scope: prior.via_scope,
                        },
                        None,
                    ));
                }
                let diff = compute_symbol_unified_diff(
                    &norm_rel,
                    symbol_fqn,
                    start_line,
                    &prior.body_snapshot,
                    current_body,
                    prior.delivered_turn,
                );
                let next_t = self.peek_next_turn(&scope.session_id)?;
                let rec = EpistemicRecord {
                    rel_path: norm_rel,
                    symbol_fqn: symbol_fqn.to_string(),
                    body_blake3: body_blake3.to_string(),
                    sig_blake3: sig_blake3.to_string(),
                    body_snapshot: current_body.to_string(),
                    delivered_turn: next_t,
                    seen_at: now_unix_secs(),
                    via_scope: format!("session:{}", scope.session_id.trim()),
                };
                if estimate_tokens(&diff) < estimate_tokens(current_body) {
                    return Ok((
                        EpistemicDelivery::SymbolDiff {
                            diff,
                            prior_turn: prior.delivered_turn,
                            new_turn: next_t,
                        },
                        Some(rec),
                    ));
                }
                return Ok((
                    EpistemicDelivery::Full {
                        content: current_body.to_string(),
                        turn: next_t,
                    },
                    Some(rec),
                ));
            }
        }
        let next_t = self.peek_next_turn(&scope.session_id)?;
        let rec = EpistemicRecord {
            rel_path: norm_rel,
            symbol_fqn: symbol_fqn.to_string(),
            body_blake3: body_blake3.to_string(),
            sig_blake3: sig_blake3.to_string(),
            body_snapshot: current_body.to_string(),
            delivered_turn: next_t,
            seen_at: now_unix_secs(),
            via_scope: format!("session:{}", scope.session_id.trim()),
        };
        Ok((
            EpistemicDelivery::Full {
                content: current_body.to_string(),
                turn: next_t,
            },
            Some(rec),
        ))
    }

    /// Commit a planned epistemic record after budget packing confirms the symbol survived.
    pub fn commit_planned_delivery(
        &self,
        scope: &EpistemicScope,
        repo_key: &str,
        mut rec: EpistemicRecord,
    ) -> Result<()> {
        rec.delivered_turn = self.next_turn(&scope.session_id)?;
        self.persist_for_scope(scope, repo_key, &rec)
    }

    fn peek_next_turn(&self, session_id: &str) -> Result<u32> {
        let sid = session_id.trim();
        if let Some(cur) = self.turn_counters.read().get(sid) {
            return Ok(cur.saturating_add(1));
        }
        let max_db: i64 = self.store.with_conn(|conn| {
            let m: i64 = conn.query_row(
                "SELECT COALESCE(MAX(delivered_turn), 0)
                 FROM epistemic_seen
                 WHERE scope_kind = 'session' AND scope_id = ?1",
                params![sid],
                |r| r.get(0),
            )?;
            Ok(m)
        })?;
        Ok((max_db.max(0) as u32).saturating_add(1))
    }

    /// Explicitly mark a symbol as already seen in `scope` (and `swarm_id` if set).
    #[allow(clippy::too_many_arguments)]
    pub fn mark_seen(
        &self,
        scope: &EpistemicScope,
        repo_key: &str,
        rel_path: &str,
        symbol_fqn: &str,
        body_blake3: &str,
        sig_blake3: &str,
        body_snapshot: &str,
    ) -> Result<u32> {
        let turn = self.next_turn(&scope.session_id)?;
        let rec = EpistemicRecord {
            rel_path: rel_path.replace('\\', "/"),
            symbol_fqn: symbol_fqn.to_string(),
            body_blake3: body_blake3.to_string(),
            sig_blake3: sig_blake3.to_string(),
            body_snapshot: body_snapshot.to_string(),
            delivered_turn: turn,
            seen_at: now_unix_secs(),
            via_scope: format!("session:{}", scope.session_id.trim()),
        };
        self.persist_for_scope(scope, repo_key, &rec)?;
        Ok(turn)
    }

    /// Delete all recorded epistemic rows for `(scope_kind, scope_id)`.
    pub fn clear_scope(&self, scope_kind: &str, scope_id: &str) -> Result<usize> {
        let deleted = self.store.with_conn(|conn| {
            let n = conn.execute(
                "DELETE FROM epistemic_seen WHERE scope_kind = ?1 AND scope_id = ?2",
                params![scope_kind, scope_id],
            )?;
            Ok(n)
        })?;
        self.cache
            .write()
            .retain(|k, _| !(k.scope_kind == scope_kind && k.scope_id == scope_id));
        if scope_kind == "session" {
            self.turn_counters.write().remove(scope_id);
        }
        Ok(deleted)
    }

    fn next_turn(&self, session_id: &str) -> Result<u32> {
        let sid = session_id.trim();
        if let Some(cur) = self.turn_counters.write().get_mut(sid) {
            *cur = cur.saturating_add(1);
            return Ok(*cur);
        }
        let max_db: i64 = self.store.with_conn(|conn| {
            let m: i64 = conn.query_row(
                "SELECT COALESCE(MAX(delivered_turn), 0)
                 FROM epistemic_seen
                 WHERE scope_kind = 'session' AND scope_id = ?1",
                params![sid],
                |r| r.get(0),
            )?;
            Ok(m)
        })?;
        let next = (max_db.max(0) as u32).saturating_add(1);
        self.turn_counters.write().insert(sid.to_string(), next);
        Ok(next)
    }

    fn lookup_hierarchy(
        &self,
        scope: &EpistemicScope,
        repo_key: &str,
        rel_path: &str,
        symbol_fqn: &str,
    ) -> Result<Option<EpistemicRecord>> {
        for (kind, id) in scope.lookup_chain() {
            let key = CacheKey {
                scope_kind: kind.to_string(),
                scope_id: id.to_string(),
                repo_key: repo_key.to_string(),
                rel_path: rel_path.to_string(),
                symbol_fqn: symbol_fqn.to_string(),
            };
            if let Some(hit) = self.cache.read().get(&key) {
                return Ok(Some(hit.clone()));
            }
            let db_hit = self.store.with_conn(|conn| {
                conn.query_row(
                    "SELECT rel_path, symbol_fqn, body_blake3, sig_blake3, body_snapshot, delivered_turn, seen_at
                     FROM epistemic_seen
                     WHERE scope_kind = ?1 AND scope_id = ?2 AND repo_key = ?3 AND rel_path = ?4 AND symbol_fqn = ?5",
                    params![kind, id, repo_key, rel_path, symbol_fqn],
                    |r| {
                        Ok(EpistemicRecord {
                            rel_path: r.get(0)?,
                            symbol_fqn: r.get(1)?,
                            body_blake3: r.get(2)?,
                            sig_blake3: r.get(3)?,
                            body_snapshot: r.get(4)?,
                            delivered_turn: r.get::<_, i64>(5)?.max(0) as u32,
                            seen_at: r.get(6)?,
                            via_scope: format!("{kind}:{id}"),
                        })
                    },
                )
                .optional()
                .map_err(Into::into)
            })?;
            if let Some(rec) = db_hit {
                self.insert_cache(key, rec.clone());
                return Ok(Some(rec));
            }
        }
        Ok(None)
    }

    fn persist_for_scope(
        &self,
        scope: &EpistemicScope,
        repo_key: &str,
        rec: &EpistemicRecord,
    ) -> Result<()> {
        let mut targets: Vec<(&'static str, &str)> = Vec::with_capacity(2);
        let sid = scope.session_id.trim();
        if !sid.is_empty() {
            targets.push(("session", sid));
        }
        if let Some(ref sw) = scope.swarm_id {
            let s = sw.trim();
            if !s.is_empty() {
                targets.push(("swarm", s));
            }
        }
        if targets.is_empty() {
            return Ok(());
        }

        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare_cached(
                "INSERT INTO epistemic_seen (
                    scope_kind, scope_id, repo_key, rel_path, symbol_fqn,
                    body_blake3, sig_blake3, body_snapshot, delivered_turn, seen_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
                 ON CONFLICT(scope_kind, scope_id, repo_key, rel_path, symbol_fqn)
                 DO UPDATE SET
                    body_blake3 = excluded.body_blake3,
                    sig_blake3 = excluded.sig_blake3,
                    body_snapshot = excluded.body_snapshot,
                    delivered_turn = excluded.delivered_turn,
                    seen_at = excluded.seen_at",
            )?;
            for (kind, id) in &targets {
                stmt.execute(params![
                    kind,
                    id,
                    repo_key,
                    rec.rel_path,
                    rec.symbol_fqn,
                    rec.body_blake3,
                    rec.sig_blake3,
                    rec.body_snapshot,
                    rec.delivered_turn as i64,
                    rec.seen_at,
                ])?;
            }
            Ok(())
        })?;

        for (kind, id) in targets {
            let mut cached = rec.clone();
            cached.via_scope = format!("{kind}:{id}");
            self.insert_cache(
                CacheKey {
                    scope_kind: kind.to_string(),
                    scope_id: id.to_string(),
                    repo_key: repo_key.to_string(),
                    rel_path: rec.rel_path.clone(),
                    symbol_fqn: rec.symbol_fqn.clone(),
                },
                cached,
            );
        }
        Ok(())
    }

    fn insert_cache(&self, key: CacheKey, rec: EpistemicRecord) {
        let mut cache = self.cache.write();
        if cache.len() >= MAX_EPISTEMIC_CACHE_ENTRIES && !cache.contains_key(&key) {
            // Drop oldest seen_at quarter to keep eviction bounded and O(N) rare.
            let drop_count = (MAX_EPISTEMIC_CACHE_ENTRIES / 4).max(1);
            let mut entries: Vec<(CacheKey, i64)> =
                cache.iter().map(|(k, v)| (k.clone(), v.seen_at)).collect();
            entries.sort_unstable_by_key(|(_, ts)| *ts);
            for (k, _) in entries.into_iter().take(drop_count) {
                cache.remove(&k);
            }
        }
        cache.insert(key, rec);
    }
}

/// Compute a compact symbol-level unified diff with 1 line of surrounding context.
pub fn compute_symbol_unified_diff(
    rel_path: &str,
    symbol_fqn: &str,
    start_line: u32,
    old_body: &str,
    new_body: &str,
    prior_turn: u32,
) -> String {
    let old_lines: Vec<&str> = old_body.lines().collect();
    let new_lines: Vec<&str> = new_body.lines().collect();
    let m = old_lines.len();
    let n = new_lines.len();

    // Trim common prefix and suffix before LCS so large unchanged symbols stay instant.
    let mut prefix = 0usize;
    while prefix < m && prefix < n && old_lines[prefix] == new_lines[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < (m - prefix)
        && suffix < (n - prefix)
        && old_lines[m - 1 - suffix] == new_lines[n - 1 - suffix]
    {
        suffix += 1;
    }

    let old_mid = &old_lines[prefix..m - suffix];
    let new_mid = &new_lines[prefix..n - suffix];

    let mut out = format!(
        "[Diff: {rel_path}:{start_line} {symbol_fqn} (since t#{prior_turn})]\n"
    );

    if prefix > 0 {
        out.push_str(&format!("  {}\n", old_lines[prefix - 1]));
    }

    if old_mid.len() * new_mid.len() <= 20_000 {
        let om = old_mid.len();
        let nm = new_mid.len();
        let mut dp = vec![vec![0u32; nm + 1]; om + 1];
        for i in (0..om).rev() {
            for j in (0..nm).rev() {
                dp[i][j] = if old_mid[i] == new_mid[j] {
                    dp[i + 1][j + 1] + 1
                } else {
                    dp[i + 1][j].max(dp[i][j + 1])
                };
            }
        }
        let (mut i, mut j) = (0usize, 0usize);
        while i < om && j < nm {
            if old_mid[i] == new_mid[j] {
                out.push_str(&format!("  {}\n", old_mid[i]));
                i += 1;
                j += 1;
            } else if dp[i + 1][j] >= dp[i][j + 1] {
                out.push_str(&format!("- {}\n", old_mid[i]));
                i += 1;
            } else {
                out.push_str(&format!("+ {}\n", new_mid[j]));
                j += 1;
            }
        }
        while i < om {
            out.push_str(&format!("- {}\n", old_mid[i]));
            i += 1;
        }
        while j < nm {
            out.push_str(&format!("+ {}\n", new_mid[j]));
            j += 1;
        }
    } else {
        for line in old_mid {
            out.push_str(&format!("- {line}\n"));
        }
        for line in new_mid {
            out.push_str(&format!("+ {line}\n"));
        }
    }

    if suffix > 0 {
        out.push_str(&format!("  {}\n", old_lines[m - suffix]));
    }
    out.trim_end().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hash(s: &str) -> String {
        blake3::hash(s.as_bytes()).to_hex().to_string()
    }

    #[test]
    fn turn1_full_turn2_stub_and_post_edit_diff() {
        let store = ContextStore::open_in_memory().unwrap();
        let epi = EpistemicStore::new(store);
        let scope = EpistemicScope::session("s1");

        let v1 = "pub fn compute(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 3;\n    let d = c * 4;\n    let e = d + 5;\n    e\n}";
        let v1_h = hash(v1);

        // Turn 1 -> Full
        match epi
            .deliver_symbol(&scope, "repo", "src/lib.rs", "compute", 1, 8, &v1_h, "sig1", v1, false)
            .unwrap()
        {
            EpistemicDelivery::Full { content, turn } => {
                assert_eq!(content, v1);
                assert_eq!(turn, 1);
            }
            other => panic!("expected Full, got {other:?}"),
        }

        // Turn 2 (unchanged) -> 1-line stub
        match epi
            .deliver_symbol(&scope, "repo", "src/lib.rs", "compute", 1, 8, &v1_h, "sig1", v1, false)
            .unwrap()
        {
            EpistemicDelivery::UnchangedStub { stub, prior_turn, via_scope } => {
                assert_eq!(prior_turn, 1);
                assert_eq!(via_scope, "session:s1");
                assert!(stub.contains("[Seen, unchanged: src/lib.rs:1-8 compute (t#1, pass fresh=true for full)]"));
            }
            other => panic!("expected UnchangedStub, got {other:?}"),
        }

        // Post-edit -> compact SymbolDiff
        let v2 = "pub fn compute(x: i32) -> i32 {\n    let a = x + 1;\n    let b = a * 2;\n    let c = b + 99;\n    let d = c * 4;\n    let e = d + 5;\n    e\n}";
        let v2_h = hash(v2);
        match epi
            .deliver_symbol(&scope, "repo", "src/lib.rs", "compute", 1, 8, &v2_h, "sig1", v2, false)
            .unwrap()
        {
            EpistemicDelivery::SymbolDiff { diff, prior_turn, new_turn } => {
                assert_eq!(prior_turn, 1);
                assert_eq!(new_turn, 2);
                assert!(diff.contains("-     let c = b + 3;"));
                assert!(diff.contains("+     let c = b + 99;"));
            }
            other => panic!("expected SymbolDiff, got {other:?}"),
        }

        // fresh=true bypasses stub
        match epi
            .deliver_symbol(&scope, "repo", "src/lib.rs", "compute", 1, 8, &v2_h, "sig1", v2, true)
            .unwrap()
        {
            EpistemicDelivery::Full { content, turn } => {
                assert_eq!(content, v2);
                assert_eq!(turn, 3);
            }
            other => panic!("expected Full on fresh=true, got {other:?}"),
        }
    }

    #[test]
    fn parent_session_and_swarm_inheritance() {
        let store = ContextStore::open_in_memory().unwrap();
        let epi = EpistemicStore::new(store);
        let body = "pub fn shared_fn() -> bool { true }";
        let h = hash(body);

        let parent_scope = EpistemicScope::session("parent").with_swarm(Some("swarm-alpha".into()));
        let res = epi
            .deliver_symbol(&parent_scope, "repo", "src/a.rs", "shared_fn", 1, 1, &h, "s", body, false)
            .unwrap();
        assert!(matches!(res, EpistemicDelivery::Full { .. }));

        // Child inherits via parent_session_id
        let child_scope = EpistemicScope::session("child").with_parent(Some("parent".into()));
        match epi
            .deliver_symbol(&child_scope, "repo", "src/a.rs", "shared_fn", 1, 1, &h, "s", body, false)
            .unwrap()
        {
            EpistemicDelivery::UnchangedStub { via_scope, .. } => {
                assert_eq!(via_scope, "session:parent");
            }
            other => panic!("expected parent UnchangedStub, got {other:?}"),
        }

        // Sibling worker inherits via swarm_id
        let sibling_scope = EpistemicScope::session("worker-2").with_swarm(Some("swarm-alpha".into()));
        match epi
            .deliver_symbol(&sibling_scope, "repo", "src/a.rs", "shared_fn", 1, 1, &h, "s", body, false)
            .unwrap()
        {
            EpistemicDelivery::UnchangedStub { via_scope, .. } => {
                assert_eq!(via_scope, "swarm:swarm-alpha");
            }
            other => panic!("expected swarm UnchangedStub, got {other:?}"),
        }
    }

    #[test]
    fn persists_across_fresh_epistemic_store_instance() {
        let store = ContextStore::open_in_memory().unwrap();
        let body = "pub fn durable() { let _ = 1; }";
        let h = hash(body);
        let scope = EpistemicScope::session("sess-persist");

        {
            let epi1 = EpistemicStore::new(store.clone());
            let first = epi1
                .deliver_symbol(&scope, "repo", "src/p.rs", "durable", 10, 12, &h, "sig", body, false)
                .unwrap();
            assert!(matches!(first, EpistemicDelivery::Full { turn: 1, .. }));
        }

        let epi2 = EpistemicStore::new(store);
        match epi2
            .deliver_symbol(&scope, "repo", "src/p.rs", "durable", 10, 12, &h, "sig", body, false)
            .unwrap()
        {
            EpistemicDelivery::UnchangedStub { prior_turn, .. } => assert_eq!(prior_turn, 1),
            other => panic!("expected persisted UnchangedStub, got {other:?}"),
        }
    }
}
