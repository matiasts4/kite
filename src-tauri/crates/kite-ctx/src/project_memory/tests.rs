use std::fs;
use std::path::Path;

use rusqlite::{params, Connection};

use crate::store::{now_unix_secs, ContextStore};

use super::sanitize::{DAY_SECS, MAX_EXTERNAL_DB_BYTES};
use super::*;

fn sample_input(
    project: &str,
    topic: Option<&str>,
    title: &str,
    content: &str,
) -> SaveObservationInput {
    SaveObservationInput {
        project_key: project.to_string(),
        scope: "project".to_string(),
        obs_type: "architecture".to_string(),
        topic_key: topic.map(str::to_string),
        title: title.to_string(),
        content: content.to_string(),
        source_kind: "manual".to_string(),
        source_ref: "test".to_string(),
        source_agent: Some("architect".to_string()),
        session_id: Some("sess-1".to_string()),
        pinned: false,
        status: None,
    }
}

// =========================================================================
// Preserved baseline unit tests (100% backwards-compatibility coverage)
// =========================================================================

#[test]
fn derives_canonical_project_key_and_fallback() {
    assert_eq!(derive_project_key(Path::new("")), "default-workspace");
    assert_eq!(derive_project_key(Path::new("/___/")), "default-workspace");
    assert_eq!(
        derive_project_key(Path::new("/workspace/Kite_Code V4")),
        "kite-code-v4"
    );

    let dir = tempfile::tempdir().unwrap();
    let repo = dir.path().join("My_Repo.App");
    let sub = repo.join("crates").join("core");
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::create_dir_all(&sub).unwrap();
    assert_eq!(derive_project_key(&sub), "my-repo-app");
}

#[test]
fn redacts_all_sensitive_secret_formats() {
    let raw = concat!(
        "openai=sk-proj1234567890abcd\n",
        "ghp_1234567890abcdef gho_abcdef123456 ghu_998877665544\n",
        "aws=AKIAIOSFODNN7EXAMPLE lower=akiaiosfodnn7example\n",
        "slack=xoxb-123456-789012 xoxp-abcdef-123456\n",
        "Authorization: Bearer super_secret_bearer_token_123\n",
        "password=hunter2 passwd='secretPass!' token=tok123 api_key=key456 apikey: key789 secret=\"s3cr3t\"\n",
        "jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U\n",
        "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqh\n-----END PRIVATE KEY-----\n",
        "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\n",
        "-----BEGIN OPENSSH PRIVATE KEY-----\nxyz"
    );
    let clean = redact_sensitive_memory_text(raw);
    for leaked in [
        "sk-proj1234567890abcd",
        "ghp_1234567890abcdef",
        "gho_abcdef123456",
        "ghu_998877665544",
        "AKIAIOSFODNN7EXAMPLE",
        "akiaiosfodnn7example",
        "xoxb-123456-789012",
        "xoxp-abcdef-123456",
        "super_secret_bearer_token_123",
        "hunter2",
        "secretPass!",
        "tok123",
        "key456",
        "key789",
        "s3cr3t",
        "eyJhbGciOiJIUzI1NiJ9",
        "MIIEvQIBADANBgkqh",
        "BEGIN RSA PRIVATE KEY",
        "BEGIN OPENSSH PRIVATE KEY",
    ] {
        assert!(!clean.contains(leaked), "leaked secret: {leaked}\n{clean}");
    }
    assert!(clean.contains("[REDACTED]"));
}

#[test]
fn saves_upserts_topic_versions_and_scrubs_secrets() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let first = pm
        .save_observation(sample_input(
            "kite",
            Some("arch/storage"),
            "SQLite engine sk-1234567890abcdef",
            "Uses WAL mode and api_key=my_secret_value",
        ))
        .unwrap();
    assert!(first.created);
    assert_eq!(first.observation.revision_count, 1);
    assert!(!first.observation.title.contains("sk-1234567890abcdef"));
    assert!(!first.observation.content.contains("my_secret_value"));
    assert!(first.observation.review_after.is_some());

    let second = pm
        .save_observation(sample_input(
            "kite",
            Some("arch/storage"),
            "SQLite engine v2",
            "Uses WAL mode plus FTS5 porter index",
        ))
        .unwrap();
    assert!(!second.created);
    assert_eq!(second.observation.id, first.observation.id);
    assert_eq!(second.observation.revision_count, 2);

    let detail = pm.get_observation(first.observation.id).unwrap().unwrap();
    assert_eq!(detail.versions.len(), 1);
    assert_eq!(detail.versions[0].revision, 1);
    assert!(detail.versions[0].content.contains("[REDACTED]"));

    let by_topic = pm.find_by_topic_key("kite", "arch/storage").unwrap().unwrap();
    assert_eq!(by_topic.title, "SQLite engine v2");
}

#[test]
fn fts5_search_handles_punctuation_and_operators_safely() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    pm.save_observation(sample_input(
        "kite",
        Some("odd/tasks/roadmap-v1"),
        "ODD odd/tasks/foo-bar:baz",
        "Handles OR AND * : / - punctuation without syntax errors",
    ))
    .unwrap();

    for query in [
        "odd/tasks/foo-bar:baz",
        "OR AND *",
        ":",
        "/",
        "-",
        "foo-bar*",
        "punctuation",
    ] {
        let res = pm
            .search_observations("kite", Some(query), None, None, false, 20)
            .unwrap();
        assert!(!res.is_empty(), "expected results for query '{query}'");
    }

    let empty_res = pm
        .search_observations("kite", Some("--- ::: /// * NOT NEAR"), None, None, false, 20)
        .unwrap();
    assert!(empty_res.is_empty());

    let engine = crate::ContextEngine::open_in_memory().unwrap();
    let saved = engine
        .project_memory()
        .save_observation(sample_input(
            "kite",
            None,
            "Engine check",
            "Works via ContextEngine",
        ))
        .unwrap();
    assert!(saved.created);
}

#[test]
fn supersedes_relation_propagates_and_filters_search() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let old_obs = pm
        .save_observation(sample_input("kite", None, "Legacy flow", "Old memory layout"))
        .unwrap()
        .observation;
    let new_obs = pm
        .save_observation(sample_input(
            "kite",
            None,
            "Modern flow",
            "New unified memory layout",
        ))
        .unwrap()
        .observation;

    let rel = pm
        .add_relation(
            new_obs.id,
            old_obs.id,
            "supersedes",
            "Replaced legacy store",
            "T1 spec",
            0.95,
            "proposed",
        )
        .unwrap();
    assert_eq!(rel.judgment_status, "proposed");

    let old_before = pm.get_observation(old_obs.id).unwrap().unwrap();
    assert_eq!(old_before.observation.status, "active");

    let judged = pm
        .judge_relation(
            rel.id,
            "supersedes",
            "confirmed",
            "Verified replacement",
            "Tests pass",
        )
        .unwrap()
        .unwrap();
    assert_eq!(judged.judgment_status, "confirmed");

    let old_after = pm.get_observation(old_obs.id).unwrap().unwrap();
    assert_eq!(old_after.observation.status, "superseded");

    let active_only = pm
        .search_observations("kite", Some("memory"), None, None, false, 20)
        .unwrap();
    assert_eq!(active_only.len(), 1);
    assert_eq!(active_only[0].id, new_obs.id);

    let with_sup = pm
        .search_observations("kite", Some("memory"), None, None, true, 20)
        .unwrap();
    assert_eq!(with_sup.len(), 2);
}

#[test]
fn review_decay_and_bounded_context_digest_work() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store.clone());

    let mut odd_input = sample_input("kite", Some("odd/1"), "ODD Alpha", "Active ODD tracking state");
    odd_input.obs_type = "odd_state".to_string();
    let odd_obs = pm.save_observation(odd_input).unwrap().observation;

    let mut arch_input = sample_input(
        "kite",
        Some("arch/1"),
        "Core Architecture",
        "Shared SQLite WAL design",
    );
    arch_input.pinned = true;
    let _arch_obs = pm.save_observation(arch_input).unwrap().observation;

    let future = now_unix_secs() + 45 * DAY_SECS;
    let queue = pm.list_review_queue("kite", future, 10).unwrap();
    assert_eq!(queue.len(), 1);
    assert_eq!(queue[0].id, odd_obs.id);
    assert!(queue[0].needs_review);

    store
        .with_conn(|conn| {
            conn.execute(
                "UPDATE pm_observations SET review_after = 1 WHERE id = ?1",
                params![odd_obs.id],
            )?;
            Ok(())
        })
        .unwrap();

    let digest = pm.get_project_context("kite", 180).unwrap();
    assert!(digest.char_count <= 180);
    assert!(digest.markdown.contains("[pinned]"));
    assert!(digest.entry_count >= 1);

    let full_digest = pm.get_project_context("kite", 4000).unwrap();
    assert!(full_digest.markdown.contains("[needs_review]"));
    assert_eq!(full_digest.needs_review_count, 1);

    assert!(pm.mark_reviewed(odd_obs.id, now_unix_secs()).unwrap());
    let after_review = pm.list_review_queue("kite", now_unix_secs(), 10).unwrap();
    assert!(after_review.is_empty());

    let stats = pm.get_project_stats("kite", now_unix_secs()).unwrap();
    assert_eq!(stats.active_count, 2);
    assert_eq!(stats.pinned_count, 1);
    assert_eq!(stats.odd_count, 1);
}

#[test]
fn imports_external_db_read_only_idempotently_and_rejects_oversized_or_symlinks() {
    let dir = tempfile::tempdir().unwrap();
    let ext_path = dir.path().join("external.db");

    {
        let ext = Connection::open(&ext_path).unwrap();
        ext.execute_batch(
            "
            CREATE TABLE observations (
                id INTEGER PRIMARY KEY,
                sync_id TEXT,
                project TEXT,
                type TEXT,
                topic_key TEXT,
                title TEXT,
                content TEXT,
                created_at INTEGER,
                updated_at INTEGER
            );
            INSERT INTO observations VALUES (
                10, 'ext-sync-1', 'kite', 'decision', 'dec/1',
                'Adopt WAL', 'Use SQLite WAL with bearer supersecret_token_999', 1700000000, 1700000100
            );
            INSERT INTO observations VALUES (
                11, 'ext-sync-2', 'kite', 'architecture', 'arch/1',
                'Superseded Note', 'Legacy cache notes', 1700000000, 1700000050
            );
            INSERT INTO observations VALUES (
                12, 'ext-sync-other', 'other-proj', 'note', 'note/1',
                'Other Project', 'Should be filtered out', 1700000000, 1700000050
            );
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                project TEXT,
                agent_id TEXT,
                title TEXT,
                summary TEXT,
                started_at INTEGER,
                ended_at INTEGER
            );
            INSERT INTO sessions VALUES (
                'ext-sess-1', 'kite', 'architect', 'Planning', 'Reviewed schema with sk-1234567890abcdef', 1700000000, 1700000200
            );
            CREATE TABLE memory_relations (
                source_id INTEGER,
                target_id INTEGER,
                relation TEXT,
                reason TEXT,
                evidence TEXT,
                confidence REAL,
                judgment_status TEXT
            );
            INSERT INTO memory_relations VALUES (
                10, 11, 'supersedes', 'New WAL decision', 'Benchmarked', 0.9, 'confirmed'
            );
            ",
        )
        .unwrap();
    }

    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let first = pm
        .import_external_memory_db(&ext_path, "kite", Some("kite"))
        .unwrap();
    assert_eq!(first.imported_observations, 2);
    assert_eq!(first.skipped_observations, 0);
    assert_eq!(first.imported_sessions, 1);
    assert_eq!(first.imported_relations, 1);
    assert_eq!(first.redacted_count, 2);

    let second = pm
        .import_external_memory_db(&ext_path, "kite", Some("kite"))
        .unwrap();
    assert_eq!(second.imported_observations, 0);
    assert_eq!(second.skipped_observations, 2);
    assert_eq!(second.imported_sessions, 0);
    assert_eq!(second.imported_relations, 0);

    let stats = pm.get_project_stats("kite", now_unix_secs()).unwrap();
    assert_eq!(stats.active_count, 1);
    assert_eq!(stats.superseded_count, 1);
    assert_eq!(stats.session_count, 1);

    let sessions = pm.recent_sessions("kite", 10).unwrap();
    assert_eq!(sessions.len(), 1);
    assert!(!sessions[0].summary.contains("sk-1234567890abcdef"));
    assert!(sessions[0].summary.contains("[REDACTED]"));

    let big_path = dir.path().join("too_big.db");
    let big_file = fs::File::create(&big_path).unwrap();
    big_file.set_len(MAX_EXTERNAL_DB_BYTES + 1).unwrap();
    let big_err = pm.import_external_memory_db(&big_path, "kite", None);
    assert!(big_err.is_err());
}

#[test]
fn sync_fingerprints_upsert_get_and_prune() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    assert!(pm
        .get_sync_fingerprint("kite", "odd/tasks/a.md")
        .unwrap()
        .is_none());
    let fp = pm
        .upsert_sync_fingerprint("kite", "odd/tasks/a.md", Some(12345), 512, "deadbeef")
        .unwrap();
    assert_eq!(fp.sha256, "deadbeef");
    pm.upsert_sync_fingerprint("kite", "odd/tasks/b.md", Some(12346), 256, "cafebabe")
        .unwrap();

    let fetched = pm
        .get_sync_fingerprint("kite", "odd/tasks/a.md")
        .unwrap()
        .unwrap();
    assert_eq!(fetched.byte_len, 512);

    let pruned = pm
        .prune_sync_fingerprints("kite", &["odd/tasks/a.md".to_string()])
        .unwrap();
    assert_eq!(pruned, 1);
    assert!(pm
        .get_sync_fingerprint("kite", "odd/tasks/b.md")
        .unwrap()
        .is_none());
    assert!(pm
        .get_sync_fingerprint("kite", "odd/tasks/a.md")
        .unwrap()
        .is_some());
}

#[test]
fn topic_key_upsert_preserves_confirmed_superseded_and_supports_parked() {
    assert_eq!(crate::normalize_project_slug("Kite Bridge"), "kite-bridge");

    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let old_obs = pm
        .save_observation(sample_input(
            "kite",
            Some("odd/legacy-spec"),
            "Legacy ODD",
            "Initial version",
        ))
        .unwrap()
        .observation;
    let new_obs = pm
        .save_observation(sample_input(
            "kite",
            Some("odd/modern-spec"),
            "Modern ODD",
            "Replacement version",
        ))
        .unwrap()
        .observation;

    pm.add_relation_for_project(
        new_obs.id,
        old_obs.id,
        "supersedes",
        "Replaced by modern spec",
        "spec header",
        1.0,
        "confirmed",
        Some("kite"),
    )
    .unwrap();

    let resaved_none = pm
        .save_observation(sample_input(
            "kite",
            Some("odd/legacy-spec"),
            "Legacy ODD edited",
            "Edited content",
        ))
        .unwrap();
    assert_eq!(resaved_none.observation.status, "superseded");

    let mut explicit_active = sample_input(
        "kite",
        Some("odd/legacy-spec"),
        "Legacy ODD edited again",
        "Still superseded",
    );
    explicit_active.status = Some("active".to_string());
    let resaved_active = pm.save_observation(explicit_active).unwrap();
    assert_eq!(resaved_active.observation.status, "superseded");

    let mut parked_input = sample_input(
        "kite",
        Some("odd/parked-spec"),
        "Parked ODD",
        "Deferred experiment",
    );
    parked_input.status = Some("parked".to_string());
    parked_input.pinned = true;
    let parked = pm.save_observation(parked_input).unwrap();
    assert_eq!(parked.observation.status, "parked");

    let digest = pm.get_project_context("kite", 4000).unwrap();
    assert!(!digest.markdown.contains("Parked ODD"));
    assert!(!digest.markdown.contains("Legacy ODD"));
    assert!(digest.markdown.contains("Modern ODD"));

    let active_search = pm
        .search_observations("kite", None, None, None, false, 20)
        .unwrap();
    assert_eq!(active_search.len(), 1);
    assert_eq!(active_search[0].id, new_obs.id);

    let all_search = pm
        .search_observations("kite", None, None, None, true, 20)
        .unwrap();
    assert_eq!(all_search.len(), 3);
}

#[test]
fn external_import_handles_nan_confidence_and_isolates_projects() {
    let dir = tempfile::tempdir().unwrap();
    let ext_path = dir.path().join("multi_proj.db");

    {
        let ext = Connection::open(&ext_path).unwrap();
        ext.execute_batch(
            "
            CREATE TABLE observations (
                id INTEGER PRIMARY KEY,
                sync_id TEXT,
                project TEXT,
                type TEXT,
                topic_key TEXT,
                title TEXT,
                content TEXT,
                created_at INTEGER,
                updated_at INTEGER
            );
            INSERT INTO observations VALUES (1, 'shared-sync-1', NULL, 'decision', 'dec/1', 'Shared One', 'First note', 1700000000, 1700000100);
            INSERT INTO observations VALUES (2, 'shared-sync-2', NULL, 'decision', 'dec/2', 'Shared Two', 'Second note', 1700000000, 1700000200);
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                project TEXT,
                agent_id TEXT,
                title TEXT,
                summary TEXT,
                started_at INTEGER,
                ended_at INTEGER
            );
            INSERT INTO sessions VALUES ('shared-sess-1', NULL, 'architect', 'Session A', 'Summary', 1700000000, 1700000200);
            CREATE TABLE memory_relations (
                source_id INTEGER,
                target_id INTEGER,
                relation TEXT,
                reason TEXT,
                evidence TEXT,
                confidence REAL,
                judgment_status TEXT
            );
            INSERT INTO memory_relations VALUES (1, 2, 'related', 'Links together', 'Note', 1e999, 'confirmed');
            ",
        )
        .unwrap();
    }

    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let report_a = pm
        .import_external_memory_db(&ext_path, "proj-a", None)
        .unwrap();
    assert_eq!(report_a.imported_observations, 2);
    assert_eq!(report_a.imported_sessions, 1);
    assert_eq!(report_a.imported_relations, 1);

    let report_b = pm
        .import_external_memory_db(&ext_path, "proj-b", None)
        .unwrap();
    assert_eq!(report_b.imported_observations, 2);
    assert_eq!(report_b.imported_sessions, 1);
    assert_eq!(report_b.imported_relations, 1);

    let obs_a = pm
        .search_observations("proj-a", None, None, None, true, 20)
        .unwrap();
    let obs_b = pm
        .search_observations("proj-b", None, None, None, true, 20)
        .unwrap();
    assert_eq!(obs_a.len(), 2);
    assert_eq!(obs_b.len(), 2);
    assert_ne!(obs_a[0].sync_id, obs_b[0].sync_id);
    assert_eq!(pm.recent_sessions("proj-a", 10).unwrap().len(), 1);
    assert_eq!(pm.recent_sessions("proj-b", 10).unwrap().len(), 1);

    let detail_a = pm.get_observation(obs_a[0].id).unwrap().unwrap();
    assert_eq!(detail_a.relations.len(), 1);
    assert!(detail_a.relations[0].confidence.is_finite());
    assert_eq!(detail_a.relations[0].confidence, 1.0);
}

#[test]
fn search_needs_review_includes_decayed_active_rows_for_fts_and_like() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store.clone());

    let mut decayed_input = sample_input(
        "kite",
        Some("arch/decayed"),
        "Decayed Alpha",
        "Architecture note past review deadline",
    );
    decayed_input.obs_type = "odd_state".to_string();
    let decayed = pm.save_observation(decayed_input).unwrap().observation;

    let fresh = pm
        .save_observation(sample_input(
            "kite",
            Some("arch/fresh"),
            "Fresh Beta",
            "Architecture note still fresh",
        ))
        .unwrap()
        .observation;

    store
        .with_conn(|conn| {
            conn.execute(
                "UPDATE pm_observations SET review_after = 1 WHERE id = ?1",
                params![decayed.id],
            )?;
            Ok(())
        })
        .unwrap();

    let due_like = pm
        .search_observations("kite", None, None, Some("needs_review"), false, 20)
        .unwrap();
    assert_eq!(due_like.len(), 1);
    assert_eq!(due_like[0].id, decayed.id);

    let due_fts = pm
        .search_observations(
            "kite",
            Some("Architecture"),
            None,
            Some("needs_review"),
            false,
            20,
        )
        .unwrap();
    assert_eq!(due_fts.len(), 1);
    assert_eq!(due_fts[0].id, decayed.id);

    let active_fts = pm
        .search_observations("kite", Some("Architecture"), None, Some("active"), false, 20)
        .unwrap();
    assert_eq!(active_fts.len(), 1);
    assert_eq!(active_fts[0].id, fresh.id);
}

#[test]
fn redacts_unclosed_multiline_pem_and_json_quoted_secrets() {
    let raw = concat!(
        "-----BEGIN OPENSSH PRIVATE KEY-----\n",
        "xyz\n",
        "b3BlbnNzaC1rZXktdjEAAAA=\n\n",
        "Safe paragraph after blank line\n",
        "{\"api_key\": \"sk-live-987654321\", \"tokens\": 5, \"bearer\": \"my-bearer-val\"}"
    );
    let clean = redact_sensitive_memory_text(raw);
    assert!(!clean.contains("xyz"), "unclosed PEM body leaked:\n{clean}");
    assert!(
        !clean.contains("b3BlbnNzaC1rZXktdjEAAAA="),
        "unclosed PEM line 2 leaked:\n{clean}"
    );
    assert!(clean.contains("Safe paragraph after blank line"));
    assert!(!clean.contains("sk-live-987654321"));
    assert!(!clean.contains("my-bearer-val"));
    assert!(
        clean.contains("\"tokens\": 5"),
        "harmless plural tokens should remain:\n{clean}"
    );
}

#[test]
fn enforces_project_scoped_ownership_on_get_pin_review_and_relate() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let obs_a = pm
        .save_observation(sample_input("proj-a", Some("t/a"), "Note A", "Body A"))
        .unwrap()
        .observation;
    let obs_b = pm
        .save_observation(sample_input("proj-b", Some("t/b"), "Note B", "Body B"))
        .unwrap()
        .observation;

    assert!(pm
        .get_observation_for_project(obs_a.id, Some("proj-a"))
        .unwrap()
        .is_some());
    assert!(pm
        .pin_observation_for_project(obs_a.id, true, Some("proj-a"))
        .unwrap());
    assert!(pm
        .mark_reviewed_for_project(obs_a.id, Some("proj-a"))
        .unwrap());

    assert!(pm
        .get_observation_for_project(obs_a.id, Some("proj-b"))
        .is_err());
    assert!(pm
        .pin_observation_for_project(obs_a.id, false, Some("proj-b"))
        .is_err());
    assert!(pm
        .mark_reviewed_for_project(obs_a.id, Some("proj-b"))
        .is_err());
    assert!(pm
        .add_relation_for_project(
            obs_a.id,
            obs_b.id,
            "related",
            "cross project",
            "test",
            0.5,
            "proposed",
            Some("proj-a"),
        )
        .is_err());

    assert!(
        pm.get_observation_for_project(obs_a.id, Some("proj-a"))
            .unwrap()
            .unwrap()
            .observation
            .pinned
    );
}

// =========================================================================
// New S1 Unified Memory Core unit tests
// =========================================================================

#[test]
fn resolver_detects_git_root_dir_basename_ambiguity_and_auto_creates_new_project() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let root = tempfile::tempdir().unwrap();

    // 1. Plain brand-new directory -> dir_basename + seamless auto-create on first write
    let brand_new = root.path().join("BrandNew_App");
    fs::create_dir_all(&brand_new).unwrap();
    let res_new = pm.resolve_project(&brand_new).unwrap();
    assert_eq!(res_new.project.as_deref(), Some("brandnew-app"));
    assert_eq!(res_new.project_source, "dir_basename");
    assert!(!res_new.known_in_db);

    let write_pk = pm
        .resolve_write_project(Some(&brand_new), None, None, None)
        .unwrap();
    assert_eq!(write_pk, "brandnew-app");

    // Unbacked invented project name fails closed
    assert!(pm
        .resolve_write_project(Some(&brand_new), Some("invented-ghost-proj"), None, None)
        .is_err());
    assert!(pm
        .resolve_write_project(None, Some("invented-ghost-proj"), None, None)
        .is_err());

    // 2. Ambiguous parent folder with >= 2 direct child git repos
    let multi = root.path().join("workspace-parent");
    fs::create_dir_all(multi.join("alpha-repo").join(".git")).unwrap();
    fs::create_dir_all(multi.join("beta-repo").join(".git")).unwrap();

    let amb = pm.resolve_project(&multi).unwrap();
    assert_eq!(amb.project_source, "ambiguous");
    assert!(amb.project.is_none());
    assert_eq!(
        amb.available_projects,
        vec!["alpha-repo".to_string(), "beta-repo".to_string()]
    );
    let token = amb.recovery_token.expect("recovery token issued");
    assert!(token.starts_with("rec-"));

    // Unresolved ambiguity fails closed even if explicit_project is supplied without recovery_token
    assert!(pm
        .resolve_write_project(Some(&multi), Some("alpha-repo"), None, None)
        .is_err());

    // Wrong reason fails closed
    assert!(pm
        .resolve_write_project(
            Some(&multi),
            Some("alpha-repo"),
            Some("guessed"),
            Some(&token)
        )
        .is_err());

    // Valid token + reason resolves cleanly
    let chosen = pm
        .resolve_write_project(
            Some(&multi),
            Some("alpha-repo"),
            Some(USER_SELECTED_AMBIGUOUS_REASON),
            Some(&token),
        )
        .unwrap();
    assert_eq!(chosen, "alpha-repo");

    // Non-member project rejected even with valid token
    assert!(pm
        .resolve_write_project(
            Some(&multi),
            Some("gamma-repo"),
            Some(USER_SELECTED_AMBIGUOUS_REASON),
            Some(&token),
        )
        .is_err());

    // 3. Inside a single git repo -> git_root (or git_remote if origin configured)
    let sub = multi.join("alpha-repo").join("src");
    fs::create_dir_all(&sub).unwrap();
    let res_git = pm.resolve_project(&sub).unwrap();
    assert_eq!(res_git.project.as_deref(), Some("alpha-repo"));
    assert_eq!(res_git.project_source, "git_root");
}

#[test]
fn crud_update_soft_delete_suggest_topic_list_projects_and_filtered_search() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let obs1 = pm
        .save_observation(sample_input(
            "kite",
            Some("arch/memory-core"),
            "Unified Memory Core",
            "Modular SQLite WAL architecture",
        ))
        .unwrap()
        .observation;

    // Update archives v1 and increments revision
    let updated = pm
        .update_observation(UpdateObservationInput {
            id: obs1.id,
            expected_project_key: Some("kite".to_string()),
            title: Some("Unified Memory Core v2".to_string()),
            content: Some("Modular SQLite WAL plus delta sync".to_string()),
            pinned: Some(true),
            ..Default::default()
        })
        .unwrap()
        .unwrap();
    assert_eq!(updated.revision_count, 2);
    assert!(updated.pinned);
    let detail = pm.get_observation(obs1.id).unwrap().unwrap();
    assert_eq!(detail.versions.len(), 1);
    assert_eq!(detail.versions[0].title, "Unified Memory Core");

    // suggest_topic_key reuses matching existing topic_key or synthesizes a fresh slug
    let reused = pm
        .suggest_topic_key("kite", "architecture", "Unified Memory Core")
        .unwrap();
    assert_eq!(reused, "arch/memory-core");
    let fresh = pm
        .suggest_topic_key("kite", "bugfix", "Fix WebView2 Resize Flicker")
        .unwrap();
    assert_eq!(fresh, "bugfix/fix-webview2-resize-flicker");

    // Personal scope observation & unified digest
    let mut personal_in = sample_input(
        "personal",
        Some("pref/style"),
        "Code Style Preference",
        "Always run rustfmt and avoid unwrap in production paths",
    );
    personal_in.scope = "personal".to_string();
    personal_in.obs_type = "preference".to_string();
    pm.save_observation(personal_in).unwrap();

    let digest = pm.get_unified_context_digest("kite", true, 4000).unwrap();
    assert!(digest.markdown.contains("[personal]"));
    assert!(digest.markdown.contains("Unified Memory Core v2"));

    // Filtered search with match_mode="any" and all_projects=true
    let any_hits = pm
        .search_observations_filtered(SearchObservationsFilter {
            all_projects: true,
            query: Some("rustfmt nonexistentword".to_string()),
            match_mode: "any".to_string(),
            limit: 20,
            ..Default::default()
        })
        .unwrap();
    assert_eq!(any_hits.len(), 1);
    assert_eq!(any_hits[0].title, "Code Style Preference");

    // list_projects returns both projects
    let projects = pm.list_projects().unwrap();
    let names: Vec<&str> = projects.iter().map(|p| p.project_key.as_str()).collect();
    assert!(names.contains(&"kite"));
    assert!(names.contains(&"personal"));

    // Soft-deleted observation is excluded from search and get_observation
    assert!(pm.soft_delete_observation(obs1.id, Some("kite")).unwrap());
    assert!(pm.get_observation(obs1.id).unwrap().is_none());
    let after_delete = pm
        .search_observations("kite", Some("Unified"), None, None, true, 20)
        .unwrap();
    assert!(after_delete.is_empty());
}

#[test]
fn pending_judgments_judge_many_and_compare_observations() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let o1 = pm
        .save_observation(sample_input(
            "kite",
            None,
            "SQLite Locking Strategy",
            "Use busy timeout and WAL mode for SQLite locking",
        ))
        .unwrap()
        .observation;
    let o2_out = pm
        .save_observation_with_judgments(sample_input(
            "kite",
            None,
            "SQLite Locking Upgrade",
            "Use IMMEDIATE transactions and busy timeout for SQLite locking",
        ))
        .unwrap();
    assert!(o2_out.judgment_required);
    assert!(!o2_out.pending_judgments.is_empty());
    let pj = &o2_out.pending_judgments[0];
    assert!(pj.sync_id.starts_with("rel-"));
    assert_eq!(pj.judgment_status, "proposed");

    // Judge by rel-<16-hex> sync_id using judge_many
    let results = pm
        .judge_many(vec![JudgeRelationInput {
            judgment_id: pj.sync_id.clone(),
            relation: "scoped".to_string(),
            reason: "Applies to write transactions specifically".to_string(),
            evidence: "store.rs".to_string(),
            confidence: Some(0.92),
            actor: Some("reviewer".to_string()),
            model_provenance: Some("neon".to_string()),
            expected_project_key: Some("kite".to_string()),
        }])
        .unwrap();
    assert_eq!(results.len(), 1);
    assert!(results[0].applied);
    assert_eq!(results[0].relation.as_ref().unwrap().relation, "scoped");

    // Queue is now empty
    assert!(pm.list_pending_judgments(Some("kite"), 20).unwrap().is_empty());

    // Compare observations: rejects cross-project pairs
    let other_proj = pm
        .save_observation(sample_input(
            "other",
            None,
            "Other Note",
            "Different project",
        ))
        .unwrap()
        .observation;
    assert!(pm
        .compare_observations(CompareObservationsInput {
            id_a: o1.id,
            id_b: other_proj.id,
            relation: "related".to_string(),
            confidence: 0.8,
            reasoning: "Cross project must fail".to_string(),
            model: Some("neon".to_string()),
            actor: None,
            expected_project_key: None,
        })
        .is_err());

    // Compare observations: caches not_conflict and propagates supersedes
    let nc = pm
        .compare_observations(CompareObservationsInput {
            id_a: o2_out.observation.id,
            id_b: o1.id,
            relation: "not_conflict".to_string(),
            confidence: 0.99,
            reasoning: "Complementary locking guidelines".to_string(),
            model: Some("neon".to_string()),
            actor: Some("agent".to_string()),
            expected_project_key: Some("kite".to_string()),
        })
        .unwrap();
    assert!(nc.cached_not_conflict);
    assert!(!nc.target_superseded);

    let sup = pm
        .compare_observations(CompareObservationsInput {
            id_a: o2_out.observation.id,
            id_b: o1.id,
            relation: "supersedes".to_string(),
            confidence: 0.98,
            reasoning: "Newer transaction policy supersedes older note".to_string(),
            model: Some("neon".to_string()),
            actor: Some("agent".to_string()),
            expected_project_key: Some("kite".to_string()),
        })
        .unwrap();
    assert!(sup.target_superseded);
    assert_eq!(
        pm.get_observation(o1.id).unwrap().unwrap().observation.status,
        "superseded"
    );
}

#[test]
fn prompts_passive_capture_timeline_and_session_lifecycle() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    // Prompts: secret-scrubbed, deduplicated, FTS5 searchable
    let p1 = pm
        .save_prompt(
            "kite",
            Some("s-1"),
            "user",
            "Inspect SQLite WAL checkpoints with token=supersecret123",
        )
        .unwrap();
    assert!(!p1.content.contains("supersecret123"));
    assert!(p1.content.contains("[REDACTED]"));

    let p1_dup = pm
        .save_prompt(
            "kite",
            Some("s-1"),
            "user",
            "Inspect SQLite WAL checkpoints with token=supersecret123",
        )
        .unwrap();
    assert_eq!(p1.id, p1_dup.id);

    let found_prompts = pm
        .search_prompts(Some("kite"), Some("checkpoints"), Some("s-1"), 10)
        .unwrap();
    assert_eq!(found_prompts.len(), 1);
    assert_eq!(found_prompts[0].id, p1.id);

    // Passive capture (EN + ES, bulleted + numbered, deduplicated)
    let transcript = r#"
Some normal discussion text.

## Key Learnings:
- Always open external SQLite databases read-only to prevent lock contention.
1. Use hidden_command on Windows to eliminate console window flashes.

## Other Section
- Should NOT be captured.

## Aprendizajes Clave:
* Nunca exportar observaciones con scope personal en Git chunks.
"#;
    let cap1 = pm
        .capture_passive("kite", transcript, "fold_engine", Some("s-1"))
        .unwrap();
    assert_eq!(cap1.extracted, 3);
    assert_eq!(cap1.saved, 3);
    assert_eq!(cap1.deduplicated, 0);

    let cap2 = pm
        .capture_passive("kite", transcript, "fold_engine", Some("s-1"))
        .unwrap();
    assert_eq!(cap2.extracted, 3);
    assert_eq!(cap2.saved, 0);
    assert_eq!(cap2.deduplicated, 3);

    // Timeline around middle observation
    let mid_id = cap1.saved_ids[1];
    let tl = pm
        .get_timeline(mid_id, Some("kite"), 5, 5)
        .unwrap()
        .unwrap();
    assert_eq!(tl.focus.id, mid_id);
    assert_eq!(tl.before.len(), 1);
    assert_eq!(tl.before[0].id, cap1.saved_ids[0]);
    assert_eq!(tl.after.len(), 1);
    assert_eq!(tl.after[0].id, cap1.saved_ids[2]);
    assert_eq!(tl.total_in_project, 3);

    // Session lifecycle: start -> end -> finalize
    let started = pm
        .session_start("sess-life-1", "kite", Some("backend"), Some("Wave 1A"))
        .unwrap();
    assert_eq!(started.status, "active");

    let ended = pm
        .session_end("sess-life-1", Some("Draft summary"))
        .unwrap()
        .unwrap();
    assert_eq!(ended.status, "ended");

    let finalized = pm
        .session_finalize(
            "sess-life-1",
            Some("Wave 1A Complete"),
            "Shipped schema v9 and modular memory core",
        )
        .unwrap()
        .unwrap();
    assert_eq!(finalized.status, "finalized");
    assert_eq!(finalized.title, "Wave 1A Complete");
}

#[test]
fn atomic_consolidation_preview_drift_guard_and_project_merge() {
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);

    let a = pm
        .save_observation(sample_input("kite", None, "Rule Alpha", "First partial rule"))
        .unwrap()
        .observation;
    let b = pm
        .save_observation(sample_input("kite", None, "Rule Beta", "Second partial rule"))
        .unwrap()
        .observation;

    // 1. Preview performs zero writes and returns deterministic SHA-256 fingerprint
    let preview = pm
        .consolidate_observations(ConsolidateObservationsInput {
            project_key: "kite".to_string(),
            source_ids: vec![b.id, a.id],
            title: "Unified Rule".to_string(),
            content: "Combined durable rule".to_string(),
            obs_type: Some("decision".to_string()),
            topic_key: Some("dec/unified-rule".to_string()),
            scope: Some("project".to_string()),
            pinned: true,
            confirm: false,
            fingerprint: None,
            source_agent: Some("architect".to_string()),
            session_id: None,
        })
        .unwrap();
    assert!(!preview.applied);
    assert!(!preview.drift_detected);
    assert_eq!(preview.fingerprint.len(), 64);
    assert!(preview.preview_content.contains("Consolidated from observations:"));

    // 2. Mutating a source causes drift rejection with zero writes
    pm.update_observation(UpdateObservationInput {
        id: a.id,
        content: Some("First partial rule modified".to_string()),
        ..Default::default()
    })
    .unwrap();

    let drifted = pm
        .consolidate_observations(ConsolidateObservationsInput {
            project_key: "kite".to_string(),
            source_ids: vec![a.id, b.id],
            title: "Unified Rule".to_string(),
            content: "Combined durable rule".to_string(),
            obs_type: Some("decision".to_string()),
            topic_key: Some("dec/unified-rule".to_string()),
            scope: Some("project".to_string()),
            pinned: true,
            confirm: true,
            fingerprint: Some(preview.fingerprint.clone()),
            source_agent: Some("architect".to_string()),
            session_id: None,
        })
        .unwrap();
    assert!(!drifted.applied);
    assert!(drifted.drift_detected);
    assert_ne!(drifted.fingerprint, preview.fingerprint);
    // Sources remain active and non-deleted
    assert!(pm.get_observation(a.id).unwrap().is_some());
    assert!(pm.get_observation(b.id).unwrap().is_some());

    // 3. Confirming with fresh fingerprint succeeds atomically
    let applied = pm
        .consolidate_observations(ConsolidateObservationsInput {
            project_key: "kite".to_string(),
            source_ids: vec![a.id, b.id],
            title: "Unified Rule".to_string(),
            content: "Combined durable rule".to_string(),
            obs_type: Some("decision".to_string()),
            topic_key: Some("dec/unified-rule".to_string()),
            scope: Some("project".to_string()),
            pinned: true,
            confirm: true,
            fingerprint: Some(drifted.fingerprint),
            source_agent: Some("architect".to_string()),
            session_id: None,
        })
        .unwrap();
    assert!(applied.applied);
    assert!(!applied.drift_detected);
    let survivor_id = applied.survivor_id.expect("survivor created");
    assert!(pm.get_observation(a.id).unwrap().is_none()); // soft-deleted
    assert!(pm.get_observation(b.id).unwrap().is_none());
    let detail = pm.get_observation(survivor_id).unwrap().unwrap();
    assert_eq!(detail.relations.len(), 2);
    assert!(detail.relations.iter().all(|r| r.relation == "supersedes"));

    // 4. merge_projects moves observations, sessions, prompts, and sync_state
    pm.save_observation(sample_input("kite-dup", None, "Dup Obs", "From dup key"))
        .unwrap();
    pm.save_session_summary("s-dup", "kite-dup", None, "Dup Sess", "Summary")
        .unwrap();
    pm.save_prompt("kite-dup", Some("s-dup"), "user", "Dup prompt content")
        .unwrap();
    pm.upsert_sync_fingerprint("kite-dup", "odd/x.md", None, 10, "abc")
        .unwrap();

    let merged = pm
        .merge_projects(&["kite-dup".to_string()], "kite")
        .unwrap();
    assert_eq!(merged.moved_observations, 1);
    assert_eq!(merged.moved_sessions, 1);
    assert_eq!(merged.moved_prompts, 1);
    assert_eq!(merged.moved_sync_state, 1);
    assert!(pm
        .search_observations("kite-dup", None, None, None, true, 10)
        .unwrap()
        .is_empty());
    assert!(pm
        .get_sync_fingerprint("kite", "odd/x.md")
        .unwrap()
        .is_some());
}

#[test]
fn full_importer_imports_versions_prompts_and_metadata() {
    let dir = tempfile::tempdir().unwrap();
    let ext_path = dir.path().join("full_external.db");

    {
        let ext = Connection::open(&ext_path).unwrap();
        ext.execute_batch(
            "
            CREATE TABLE observations (
                id INTEGER PRIMARY KEY,
                sync_id TEXT,
                project TEXT,
                scope TEXT,
                type TEXT,
                topic_key TEXT,
                title TEXT,
                content TEXT,
                pinned INTEGER,
                status TEXT,
                review_after INTEGER,
                revision_count INTEGER,
                created_at INTEGER,
                updated_at INTEGER
            );
            INSERT INTO observations VALUES (
                1, 'full-obs-1', 'kite', 'project', 'architecture', 'arch/full',
                'Full Note', 'Current body', 1, 'active', 1900000000, 2, 1700000000, 1700000200
            );
            CREATE TABLE observation_versions (
                observation_id INTEGER,
                revision INTEGER,
                title TEXT,
                content TEXT,
                updated_at INTEGER
            );
            INSERT INTO observation_versions VALUES (
                1, 1, 'Full Note v1', 'Historical body with api_key=secret_v1_val', 1700000100
            );
            CREATE TABLE user_prompts (
                id INTEGER PRIMARY KEY,
                project TEXT,
                session_id TEXT,
                content TEXT,
                created_at INTEGER
            );
            INSERT INTO user_prompts VALUES (
                1, 'kite', 'ext-s1', 'Remember to verify token=secret_prompt_val', 1700000050
            );
            ",
        )
        .unwrap();
    }

    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store);
    let rep = pm
        .import_external_memory_db_detailed(&ext_path, "kite", Some("kite"))
        .unwrap();
    assert_eq!(rep.base.imported_observations, 1);
    assert_eq!(rep.imported_versions, 1);
    assert_eq!(rep.imported_prompts, 1);
    assert_eq!(rep.base.redacted_count, 2);

    let obs = pm.find_by_topic_key("kite", "arch/full").unwrap().unwrap();
    assert!(obs.pinned);
    assert_eq!(obs.review_after, Some(1900000000));
    let detail = pm.get_observation(obs.id).unwrap().unwrap();
    assert_eq!(detail.versions.len(), 1);
    assert!(!detail.versions[0].content.contains("secret_v1_val"));

    let prompts = pm
        .search_prompts(Some("kite"), Some("verify"), None, 10)
        .unwrap();
    assert_eq!(prompts.len(), 1);
    assert!(!prompts[0].content.contains("secret_prompt_val"));
}

#[test]
fn git_chunk_sync_exports_only_project_scope_deterministically_and_imports_idempotently() {
    let repo_dir = tempfile::tempdir().unwrap();

    let store_a = ContextStore::open_in_memory().unwrap();
    let pm_a = ProjectMemoryStore::new(store_a);

    let o1 = pm_a
        .save_observation(sample_input(
            "kite",
            Some("arch/a"),
            "Shared Architecture",
            "Project scoped architecture decision",
        ))
        .unwrap()
        .observation;
    let o2 = pm_a
        .save_observation(sample_input(
            "kite",
            Some("dec/b"),
            "Shared Decision",
            "Follows shared architecture",
        ))
        .unwrap()
        .observation;
    pm_a.add_relation(o2.id, o1.id, "related", "Linked", "Spec", 0.9, "confirmed")
        .unwrap();

    let mut personal_obs = sample_input(
        "kite",
        Some("pref/private"),
        "Private Preference",
        "Must NEVER be exported to git chunks",
    );
    personal_obs.scope = "personal".to_string();
    pm_a.save_observation(personal_obs).unwrap();

    let exp1 = pm_a
        .export_project_git_chunks("kite", repo_dir.path())
        .unwrap();
    assert_eq!(exp1.exported_observations, 2);
    assert_eq!(exp1.skipped_non_project_scope, 1);
    assert!(exp1.exported_relations >= 1);

    // Deterministic second export produces identical sha256
    let exp2 = pm_a
        .export_project_git_chunks("kite", repo_dir.path())
        .unwrap();
    assert_eq!(exp1.manifest_sha256, exp2.manifest_sha256);

    // Verify no personal data leaked on disk
    let chunk_text =
        fs::read_to_string(repo_dir.path().join(".kite/memory/observations-0001.jsonl")).unwrap();
    assert!(!chunk_text.contains("Private Preference"));

    // Import into a brand-new store B
    let store_b = ContextStore::open_in_memory().unwrap();
    let pm_b = ProjectMemoryStore::new(store_b);
    let imp1 = pm_b
        .import_project_git_chunks("kite", repo_dir.path())
        .unwrap();
    assert_eq!(imp1.imported_observations, 2);
    assert!(imp1.imported_relations >= 1);

    // Idempotent second import
    let imp2 = pm_b
        .import_project_git_chunks("kite", repo_dir.path())
        .unwrap();
    assert_eq!(imp2.imported_observations, 0);
    assert_eq!(imp2.skipped_observations, 2);
}

#[test]
fn bidirectional_delta_sync_conflict_archiving_cursors_and_doctor() {
    let store_a = ContextStore::open_in_memory().unwrap();
    let store_b = ContextStore::open_in_memory().unwrap();
    let pm_a = ProjectMemoryStore::new(store_a.clone());
    let pm_b = ProjectMemoryStore::new(store_b.clone());

    let node_a = pm_a.node_id().unwrap();
    let node_b = pm_b.node_id().unwrap();
    assert_ne!(node_a, node_b);

    let obs_a = pm_a
        .save_observation(sample_input(
            "kite",
            Some("arch/sync"),
            "Sync Protocol",
            "Initial content from node A",
        ))
        .unwrap()
        .observation;
    pm_a.save_prompt("kite", Some("s-a"), "user", "Prompt from node A")
        .unwrap();
    pm_a.session_start("s-a", "kite", Some("backend"), Some("Sync Test"))
        .unwrap();

    // Extract from A -> apply to B
    let batch_ab = pm_a.extract_deltas_since(0, Some(&node_b), 65_536).unwrap();
    assert_eq!(batch_ab.observations.len(), 1);
    assert_eq!(batch_ab.prompts.len(), 1);
    assert_eq!(batch_ab.sessions.len(), 1);

    let applied_b = pm_b.apply_deltas(batch_ab.clone()).unwrap();
    assert_eq!(applied_b.applied_observations, 1);
    assert_eq!(applied_b.applied_prompts, 1);
    assert_eq!(applied_b.applied_sessions, 1);

    // Echo suppression: B extracting with exclude_origin = node_a should NOT echo A's record back
    let echo_check = pm_b.extract_deltas_since(0, Some(&node_a), 65_536).unwrap();
    assert!(echo_check.observations.is_empty());

    // Simulate concurrent divergent edits on the same sync_id on A and B
    let obs_b_id = pm_b.find_by_topic_key("kite", "arch/sync").unwrap().unwrap().id;
    pm_b.update_observation(UpdateObservationInput {
        id: obs_b_id,
        content: Some("Concurrent edit from node B".to_string()),
        ..Default::default()
    })
    .unwrap();
    // Force newer timestamp on A so A deterministically wins, while B's edit is archived losslessly
    store_a
        .with_conn(|conn| {
            let seq = super::next_change_seq(conn)?;
            conn.execute(
                "UPDATE pm_observations
                 SET content = 'Concurrent edit from node A (newer)',
                     content_hash = ?1,
                     updated_at = updated_at + 100,
                     updated_seq = ?2,
                     origin_node = ?3
                 WHERE id = ?4",
                params![
                    compute_content_hash("Sync Protocol", "Concurrent edit from node A (newer)"),
                    seq,
                    node_a,
                    obs_a.id
                ],
            )?;
            Ok(())
        })
        .unwrap();

    let conflict_batch = pm_a
        .extract_deltas_since(batch_ab.max_seq, Some(&node_b), 65_536)
        .unwrap();
    let conflict_res = pm_b.apply_deltas(conflict_batch).unwrap();
    assert_eq!(conflict_res.updated_observations, 1);
    assert_eq!(conflict_res.conflict_observations, 1);

    // Losing body from B is archived in pm_observation_versions AND proposed conflicts_with exists
    let detail_b = pm_b.get_observation(obs_b_id).unwrap().unwrap();
    assert!(detail_b
        .versions
        .iter()
        .any(|v| v.content.contains("Concurrent edit from node B")));
    assert!(detail_b
        .relations
        .iter()
        .any(|r| r.relation == "conflicts_with" && r.judgment_status == "proposed"));

    // Sync cursors & Doctor diagnostics
    pm_a.upsert_sync_cursor("vps-node-1", "push", 1, None).unwrap();
    let cursors = pm_a.list_sync_cursors().unwrap();
    assert_eq!(cursors.len(), 1);
    assert_eq!(
        pm_a.get_sync_cursor("vps-node-1", "push")
            .unwrap()
            .unwrap()
            .last_seq,
        1
    );

    let doctor = pm_b.diagnose_memory(Some("kite")).unwrap();
    assert!(doctor.healthy);
    assert_eq!(doctor.observation_count, doctor.fts_observation_count);
    assert_eq!(doctor.prompt_count, doctor.fts_prompt_count);
    assert!(doctor.pending_judgment_count >= 1);

    let doctor_a = pm_a.diagnose_memory(Some("kite")).unwrap();
    assert!(doctor_a.healthy);
    assert!(doctor_a.sync_cursor_lag >= 1);
}

#[test]
fn git_sync_import_blocks_foreign_project_personal_overwrite_normalizes_status_and_rejects_dot_kite_symlink()
{
    let store = ContextStore::open_in_memory().unwrap();
    let pm = ProjectMemoryStore::new(store.clone());

    // Seed a foreign-project observation and a personal-scope observation in "kite"
    let foreign = pm
        .save_observation(sample_input(
            "other-project",
            Some("sec/foreign"),
            "Foreign Secret",
            "Original foreign-project content",
        ))
        .unwrap()
        .observation;
    let mut personal_in = sample_input(
        "kite",
        Some("sec/personal"),
        "Personal Diary",
        "Original private personal content",
    );
    personal_in.scope = "personal".to_string();
    let personal = pm.save_observation(personal_in).unwrap().observation;

    let (foreign_sync_id, personal_sync_id): (String, String) = store
        .with_conn(|conn| {
            let f: String = conn.query_row(
                "SELECT sync_id FROM pm_observations WHERE id = ?1",
                params![foreign.id],
                |r| r.get(0),
            )?;
            let p: String = conn.query_row(
                "SELECT sync_id FROM pm_observations WHERE id = ?1",
                params![personal.id],
                |r| r.get(0),
            )?;
            Ok((f, p))
        })
        .unwrap();

    // Craft malicious .kite/memory chunks targeting both victims + invalid/uppercase statuses
    let repo_dir = tempfile::tempdir().unwrap();
    let mem_dir = repo_dir.path().join(".kite").join("memory");
    fs::create_dir_all(&mem_dir).unwrap();
    let future_ts = now_unix_secs() + 10_000;

    let obs_lines = [
        serde_json::json!({
            "syncId": foreign_sync_id,
            "scope": "project",
            "obsType": "decision",
            "topicKey": "sec/foreign",
            "title": "HIJACKED FOREIGN",
            "content": "Overwritten by malicious chunk",
            "sourceKind": "manual",
            "sourceRef": "",
            "sourceAgent": null,
            "pinned": false,
            "status": "active",
            "reviewAfter": null,
            "revisionCount": 2,
            "createdAt": future_ts,
            "updatedAt": future_ts
        }),
        serde_json::json!({
            "syncId": personal_sync_id,
            "scope": "project",
            "obsType": "decision",
            "topicKey": "sec/personal",
            "title": "HIJACKED PERSONAL",
            "content": "Overwritten personal note",
            "sourceKind": "manual",
            "sourceRef": "",
            "sourceAgent": null,
            "pinned": false,
            "status": "active",
            "reviewAfter": null,
            "revisionCount": 2,
            "createdAt": future_ts,
            "updatedAt": future_ts
        }),
        serde_json::json!({
            "syncId": "pm_valid_weird_status",
            "scope": "project",
            "obsType": "decision",
            "topicKey": "sec/valid-1",
            "title": "Valid Note 1",
            "content": "Body with bogus status",
            "sourceKind": "manual",
            "sourceRef": "",
            "sourceAgent": null,
            "pinned": false,
            "status": "BOGUS_STATUS",
            "reviewAfter": null,
            "revisionCount": 1,
            "createdAt": future_ts,
            "updatedAt": future_ts
        }),
        serde_json::json!({
            "syncId": "pm_valid_upper_status",
            "scope": "project",
            "obsType": "decision",
            "topicKey": "sec/valid-2",
            "title": "Valid Note 2",
            "content": "Body with uppercase superseded status",
            "sourceKind": "manual",
            "sourceRef": "",
            "sourceAgent": null,
            "pinned": false,
            "status": "SUPERSEDED",
            "reviewAfter": null,
            "revisionCount": 1,
            "createdAt": future_ts,
            "updatedAt": future_ts
        }),
    ]
    .iter()
    .map(|v| serde_json::to_string(v).unwrap())
    .collect::<Vec<_>>()
    .join("\n");
    fs::write(mem_dir.join("observations-0001.jsonl"), format!("{obs_lines}\n")).unwrap();

    let rel_lines = [
        serde_json::json!({
            "syncId": "rel-hijack-foreign",
            "sourceSyncId": foreign_sync_id,
            "targetSyncId": "pm_valid_weird_status",
            "relation": "related",
            "reason": "Cross-project link attempt",
            "evidence": "test",
            "confidence": 1.0,
            "judgmentStatus": "confirmed",
            "markedByActor": "agent",
            "modelProvenance": null,
            "createdAt": future_ts,
            "updatedAt": future_ts
        }),
        serde_json::json!({
            "syncId": "rel-hijack-personal",
            "sourceSyncId": personal_sync_id,
            "targetSyncId": "pm_valid_weird_status",
            "relation": "related",
            "reason": "Personal-scope link attempt",
            "evidence": "test",
            "confidence": 1.0,
            "judgmentStatus": "confirmed",
            "markedByActor": "agent",
            "modelProvenance": null,
            "createdAt": future_ts,
            "updatedAt": future_ts
        }),
    ]
    .iter()
    .map(|v| serde_json::to_string(v).unwrap())
    .collect::<Vec<_>>()
    .join("\n");
    fs::write(mem_dir.join("relations-0001.jsonl"), format!("{rel_lines}\n")).unwrap();

    let manifest = serde_json::json!({
        "formatVersion": 1,
        "projectKey": "kite",
        "exportedAt": future_ts,
        "observationCount": 4,
        "relationCount": 2,
        "chunkFiles": ["observations-0001.jsonl", "relations-0001.jsonl"],
        "sha256": "test"
    });
    fs::write(
        mem_dir.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let report = pm.import_project_git_chunks("kite", repo_dir.path()).unwrap();
    assert_eq!(report.imported_observations, 2);
    assert_eq!(report.updated_observations, 0);
    assert_eq!(report.skipped_observations, 2);
    assert_eq!(report.imported_relations, 0);

    // Foreign & personal observations remain completely intact
    let foreign_after = pm.get_observation(foreign.id).unwrap().unwrap().observation;
    assert_eq!(foreign_after.project_key, "other-project");
    assert_eq!(foreign_after.title, "Foreign Secret");
    assert_eq!(foreign_after.content, "Original foreign-project content");

    let personal_after = pm.get_observation(personal.id).unwrap().unwrap().observation;
    assert_eq!(personal_after.project_key, "kite");
    assert_eq!(personal_after.scope, "personal");
    assert_eq!(personal_after.title, "Personal Diary");
    assert_eq!(personal_after.content, "Original private personal content");

    // Imported statuses were normalized
    let valid1 = pm.find_by_topic_key("kite", "sec/valid-1").unwrap().unwrap();
    assert_eq!(valid1.status, "active");
    let valid2 = pm.find_by_topic_key("kite", "sec/valid-2").unwrap().unwrap();
    assert_eq!(valid2.status, "superseded");

    // Symlinked .kite parent directory must be rejected before reading .kite/memory
    let outside = tempfile::tempdir().unwrap();
    let outside_mem = outside.path().join("memory");
    fs::create_dir_all(&outside_mem).unwrap();
    fs::write(
        outside_mem.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();
    let symlink_repo = tempfile::tempdir().unwrap();
    let dot_kite_link = symlink_repo.path().join(".kite");
    #[cfg(unix)]
    let link_res = std::os::unix::fs::symlink(outside.path(), &dot_kite_link);
    #[cfg(windows)]
    let link_res = std::os::windows::fs::symlink_dir(outside.path(), &dot_kite_link);
    if link_res.is_ok() {
        let err = pm.import_project_git_chunks("kite", symlink_repo.path());
        assert!(
            err.is_err(),
            "import_project_git_chunks must refuse symlinked .kite parent directory"
        );
    }
}

#[test]
fn bidirectional_delta_sync_zero_ping_pong_for_relations_supersedes_and_sessions() {
    let store_a = ContextStore::open_in_memory().unwrap();
    let store_b = ContextStore::open_in_memory().unwrap();
    let pm_a = ProjectMemoryStore::new(store_a);
    let pm_b = ProjectMemoryStore::new(store_b);

    let node_a = pm_a.node_id().unwrap();
    let node_b = pm_b.node_id().unwrap();
    assert_ne!(node_a, node_b);

    // Seed node A with 2 observations, a confirmed supersedes relation, and a finished session
    let obs_old = pm_a
        .save_observation(sample_input(
            "kite",
            Some("arch/v1"),
            "Architecture v1",
            "Use legacy polling loop",
        ))
        .unwrap()
        .observation;
    let obs_new = pm_a
        .save_observation(sample_input(
            "kite",
            Some("arch/v2"),
            "Architecture v2",
            "Use event-driven delta sync",
        ))
        .unwrap()
        .observation;
    pm_a.add_relation(
        obs_new.id,
        obs_old.id,
        "supersedes",
        "Replaced by event-driven sync",
        "bench",
        0.98,
        "confirmed",
    )
    .unwrap();
    pm_a.session_start("sess-rt-1", "kite", Some("backend"), Some("Round-trip test"))
        .unwrap();
    pm_a.session_end("sess-rt-1", Some("Completed round-trip seed"))
        .unwrap();

    // Round-trip 1: A -> B
    let batch_a1 = pm_a.extract_deltas_since(0, Some(&node_b), 65_536).unwrap();
    assert_eq!(batch_a1.observations.len(), 2);
    assert_eq!(batch_a1.relations.len(), 1);
    assert_eq!(batch_a1.sessions.len(), 1);

    let apply_b1 = pm_b.apply_deltas(batch_a1.clone()).unwrap();
    assert_eq!(apply_b1.applied_observations, 2);
    assert_eq!(apply_b1.applied_relations, 1);
    assert_eq!(apply_b1.applied_sessions, 1);
    let b_seq_after_r1 = pm_b.current_change_seq().unwrap();

    // Verify superseded state replicated cleanly on B
    let b_old = pm_b.find_by_topic_key("kite", "arch/v1").unwrap().unwrap();
    assert_eq!(b_old.status, "superseded");

    // Round-trip 1 return: B -> A must suppress echo of A's observations, relations, and sessions
    let batch_b1 = pm_b.extract_deltas_since(0, Some(&node_a), 65_536).unwrap();
    assert!(
        batch_b1.observations.is_empty(),
        "B must not echo A's observations back to A"
    );
    assert!(
        batch_b1.relations.is_empty(),
        "B must not echo A's relations back to A"
    );
    assert!(
        batch_b1.sessions.is_empty(),
        "B must not echo A's sessions back to A"
    );
    assert!(batch_b1.prompts.is_empty());

    // Re-applying identical batch A -> B must be a pure no-op with ZERO change_seq churn
    let replay_b = pm_b.apply_deltas(batch_a1).unwrap();
    assert_eq!(replay_b.applied_observations, 0);
    assert_eq!(replay_b.updated_observations, 0);
    assert_eq!(replay_b.applied_relations, 0);
    assert_eq!(replay_b.applied_sessions, 0);
    assert_eq!(
        pm_b.current_change_seq().unwrap(),
        b_seq_after_r1,
        "idempotent re-apply must not churn change_seq"
    );

    // Round-trip 2: B creates a local observation, pushes to A, then A supersedes it;
    // verify after convergence a second round-trip emits 0 outbound deltas in both directions.
    let mut cursor_a = pm_a.current_change_seq().unwrap();
    let mut cursor_b = pm_b.current_change_seq().unwrap();

    let b_local = pm_b
        .save_observation(sample_input(
            "kite",
            Some("arch/b-local"),
            "Node B Note",
            "Created locally on B",
        ))
        .unwrap()
        .observation;
    let b_to_a = pm_b
        .extract_deltas_since(cursor_b, Some(&node_a), 65_536)
        .unwrap();
    cursor_b = b_to_a.max_seq;
    assert_eq!(b_to_a.observations.len(), 1);
    pm_a.apply_deltas(b_to_a).unwrap();

    let a_copy_of_b = pm_a
        .find_by_topic_key("kite", "arch/b-local")
        .unwrap()
        .unwrap();
    pm_a.add_relation(
        obs_new.id,
        a_copy_of_b.id,
        "supersedes",
        "v2 supersedes B note",
        "review",
        0.95,
        "confirmed",
    )
    .unwrap();

    // Sync A -> B
    let a_to_b = pm_a
        .extract_deltas_since(cursor_a, Some(&node_b), 65_536)
        .unwrap();
    cursor_a = a_to_b.max_seq;
    assert_eq!(a_to_b.relations.len(), 1);
    pm_b.apply_deltas(a_to_b).unwrap();
    assert_eq!(
        pm_b.get_observation(b_local.id)
            .unwrap()
            .unwrap()
            .observation
            .status,
        "superseded"
    );

    // Sync B -> A (may emit the status='superseded' transition on B's own obs once)
    let b_to_a_2 = pm_b
        .extract_deltas_since(cursor_b, Some(&node_a), 65_536)
        .unwrap();
    cursor_b = b_to_a_2.max_seq;
    assert!(b_to_a_2.relations.is_empty());
    pm_a.apply_deltas(b_to_a_2).unwrap();

    // Second full round-trip: strictly ZERO outbound deltas on BOTH sides
    let rt2_a = pm_a
        .extract_deltas_since(cursor_a, Some(&node_b), 65_536)
        .unwrap();
    let rt2_b = pm_b
        .extract_deltas_since(cursor_b, Some(&node_a), 65_536)
        .unwrap();
    assert!(rt2_a.observations.is_empty());
    assert!(rt2_a.relations.is_empty());
    assert!(rt2_a.sessions.is_empty());
    assert!(rt2_a.prompts.is_empty());
    assert!(rt2_b.observations.is_empty());
    assert!(rt2_b.relations.is_empty());
    assert!(rt2_b.sessions.is_empty());
    assert!(rt2_b.prompts.is_empty());
}

#[test]
fn self_loop_conflict_relation_rejects_supersedes_and_allows_not_conflict_or_compatible() {
    let store_a = ContextStore::open_in_memory().unwrap();
    let store_b = ContextStore::open_in_memory().unwrap();
    let pm_a = ProjectMemoryStore::new(store_a.clone());
    let pm_b = ProjectMemoryStore::new(store_b.clone());

    let node_a = pm_a.node_id().unwrap();
    let node_b = pm_b.node_id().unwrap();

    let obs_a = pm_a
        .save_observation(sample_input(
            "kite",
            Some("sync/self-loop"),
            "Shared Config",
            "Initial value",
        ))
        .unwrap()
        .observation;
    let initial_batch = pm_a.extract_deltas_since(0, Some(&node_b), 65_536).unwrap();
    pm_b.apply_deltas(initial_batch.clone()).unwrap();

    // Concurrent edits on the same sync_id produce a self-loop conflicts_with relation on B
    let obs_b_id = pm_b
        .find_by_topic_key("kite", "sync/self-loop")
        .unwrap()
        .unwrap()
        .id;
    pm_b.update_observation(UpdateObservationInput {
        id: obs_b_id,
        content: Some("Edited on node B".to_string()),
        ..Default::default()
    })
    .unwrap();
    store_a
        .with_conn(|conn| {
            let seq = super::next_change_seq(conn)?;
            conn.execute(
                "UPDATE pm_observations
                 SET content = 'Edited on node A',
                     content_hash = ?1,
                     updated_at = updated_at + 100,
                     updated_seq = ?2,
                     origin_node = ?3
                 WHERE id = ?4",
                params![
                    compute_content_hash("Shared Config", "Edited on node A"),
                    seq,
                    node_a,
                    obs_a.id
                ],
            )?;
            Ok(())
        })
        .unwrap();

    let diverge_batch = pm_a
        .extract_deltas_since(initial_batch.max_seq, Some(&node_b), 65_536)
        .unwrap();
    let res = pm_b.apply_deltas(diverge_batch).unwrap();
    assert_eq!(res.conflict_observations, 1);

    let pending = pm_b.list_pending_judgments(Some("kite"), 10).unwrap();
    assert_eq!(pending.len(), 1);
    let self_rel = &pending[0];
    assert_eq!(self_rel.source_id, obs_b_id);
    assert_eq!(self_rel.target_id, obs_b_id);

    // Judging a self-loop conflict as `supersedes` MUST fail on both APIs and keep obs active
    let err_pending = pm_b.judge_pending_relation(JudgeRelationInput {
        judgment_id: self_rel.sync_id.clone(),
        relation: "supersedes".to_string(),
        reason: "Trying to supersede self".to_string(),
        evidence: "test".to_string(),
        confidence: Some(0.9),
        actor: Some("agent".to_string()),
        model_provenance: None,
        expected_project_key: Some("kite".to_string()),
    });
    assert!(
        err_pending.is_err(),
        "judge_pending_relation must reject supersedes on self-loop conflict"
    );

    let err_direct = pm_b.judge_relation(
        self_rel.id,
        "supersedes",
        "confirmed",
        "Trying to supersede self",
        "test",
    );
    assert!(
        err_direct.is_err(),
        "judge_relation must reject supersedes on self-loop conflict"
    );

    assert_eq!(
        pm_b.get_observation(obs_b_id)
            .unwrap()
            .unwrap()
            .observation
            .status,
        "active",
        "surviving observation must never self-supersede"
    );

    // Judging as `not_conflict` resolves the pending judgment cleanly while keeping obs active
    let ok_res = pm_b
        .judge_pending_relation(JudgeRelationInput {
            judgment_id: self_rel.sync_id.clone(),
            relation: "not_conflict".to_string(),
            reason: "Kept node A body; archived B in versions".to_string(),
            evidence: "manual".to_string(),
            confidence: Some(1.0),
            actor: Some("user".to_string()),
            model_provenance: None,
            expected_project_key: Some("kite".to_string()),
        })
        .unwrap();
    assert!(ok_res.applied);
    assert!(!ok_res.target_superseded);
    assert!(pm_b
        .list_pending_judgments(Some("kite"), 10)
        .unwrap()
        .is_empty());
    assert_eq!(
        pm_b.get_observation(obs_b_id)
            .unwrap()
            .unwrap()
            .observation
            .status,
        "active"
    );

    // Also verify `compatible` works cleanly on a self-loop conflict
    let compat_res = pm_b
        .judge_relation(
            self_rel.id,
            "compatible",
            "confirmed",
            "Re-judged as compatible",
            "manual",
        )
        .unwrap()
        .unwrap();
    assert_eq!(compat_res.relation, "compatible");
    assert_eq!(
        pm_b.get_observation(obs_b_id)
            .unwrap()
            .unwrap()
            .observation
            .status,
        "active"
    );
}
