use super::*;

#[test]
fn initializes_sqlite_schema_and_respects_path_override() {
    let dir = tempfile::tempdir().unwrap();
    let db_path = dir.path().join("nested").join("ctx.db");
    let engine = ContextEngine::open(&db_path).unwrap();
    assert_eq!(engine.store().db_path(), Some(db_path.as_path()));
    assert!(db_path.is_file());

    let table_count: i64 = engine
        .store()
        .with_conn(|conn| {
            let count = conn.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
                    'ccr_entries', 'read_records', 'shared_entries', 'tool_cache', 'kv_sessions', 'ledger_events'
                )",
                [],
                |row| row.get(0),
            )?;
            Ok(count)
        })
        .unwrap();
    assert_eq!(table_count, 6);
}

#[test]
fn detects_content_kinds_without_ml() {
    assert_eq!(
        detect_content_kind(r#"[{"id":1,"name":"a"}]"#),
        ContentKind::Json
    );
    assert_eq!(
        detect_content_kind("diff --git a/x.rs b/x.rs\nindex 123..456 100644\n@@ -1 +1 @@"),
        ContentKind::Diff
    );
    assert_eq!(
        detect_content_kind("src/a.rs:10:foo\nsrc/a.rs:12:bar\nsrc/b.rs:4:baz"),
        ContentKind::Grep
    );
}

#[test]
fn end_to_end_engine_tracks_reads_compression_and_shared_handoffs() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("sample.rs");
    std::fs::write(
        &file,
        "pub fn alpha() -> i32 {\n    1 + 1\n}\npub fn beta() -> i32 {\n    2 + 2\n}\n",
    )
    .unwrap();

    let engine = ContextEngine::open_in_memory().unwrap();
    let r1 = engine
        .read_file_with_telemetry(
            "s1",
            &file,
            ReadMode::Full,
            false,
            "Orion",
            "anthropic",
            "claude-sonnet-4-5",
        )
        .unwrap();
    assert!(!r1.deduplicated);

    let r2 = engine
        .read_file_with_telemetry(
            "s1",
            &file,
            ReadMode::Full,
            false,
            "Orion",
            "anthropic",
            "claude-sonnet-4-5",
        )
        .unwrap();
    assert!(r2.deduplicated);

    let snap = engine.ledger().snapshot(Some("s1")).unwrap();
    assert_eq!(snap.session.requests, 2);
    assert_eq!(snap.session.cache_hits, 1);

    let repeated = "alpha line\n".repeat(40);
    let shared = engine
        .share_put_with_telemetry(
            ContextScope::Project,
            "kite",
            "notes",
            &repeated,
            "Orion",
            "anthropic",
            None,
            "s1",
            "claude-sonnet-4-5",
        )
        .unwrap();
    assert!(shared.compressed_tokens < shared.original_tokens);

    let retrieved_shared = engine
        .share_get_with_telemetry(
            ContextScope::Project,
            "kite",
            "notes",
            false,
            "s1",
            "Orion",
            "anthropic",
            "claude-sonnet-4-5",
        )
        .unwrap()
        .unwrap();
    assert_eq!(retrieved_shared, shared.compressed_text);

    let ccr_slice = engine
        .retrieve_ccr_with_telemetry(
            &shared.ccr_hash,
            Some((1, 3)),
            None,
            "s1",
            "Orion",
            "anthropic",
            "claude-sonnet-4-5",
        )
        .unwrap();
    assert_eq!(ccr_slice.returned_lines, 3);

    let after = engine.ledger().snapshot(Some("s1")).unwrap();
    assert!(after.features.iter().any(|f| f.feature == "share:put"));
    assert!(after.features.iter().any(|f| f.feature == "share:get"));
    assert!(after.features.iter().any(|f| f.feature == "ccr:retrieve"));

    let oversized_turn = format!(
        "HEAD_ANCHOR: initial diagnosis\n{}\nTAIL_ANCHOR: final conclusion",
        "verbose log entry from compiler pass\n".repeat(120)
    );
    let compressed_turn = engine
        .compress_runtime_segment(
            &oversized_turn,
            400,
            "runtime:thread_history",
            "s1",
            "Orion",
            "anthropic",
            "claude-sonnet-4-5",
        )
        .unwrap();
    assert!(compressed_turn.contains("HEAD_ANCHOR: initial diagnosis"));
    assert!(compressed_turn.contains("TAIL_ANCHOR: final conclusion"));
    assert!(compressed_turn.len() < oversized_turn.len());

    let final_snap = engine.ledger().snapshot(Some("s1")).unwrap();
    assert!(final_snap
        .features
        .iter()
        .any(|f| f.feature == "runtime:thread_history"));
}

#[test]
fn spills_oversized_exec_output_to_auto_ccr_and_normalizes_feature_labels() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let mut huge = String::from("HEAD_LINE_1: boot sequence started\n");
    for i in 0..450 {
        if i == 220 {
            huge.push_str("ERROR: critical failure at module 220\n");
        } else {
            huge.push_str(&format!(
                "diagnostic line {i:03}: verbose uncompressible payload token_{i}_alpha_beta_gamma\n"
            ));
        }
    }
    huge.push_str("TAIL_LINE_END: finished with status 1\n");

    let cmd = vec![
        "npx".to_string(),
        "--prefix".to_string(),
        "frontend".to_string(),
        "custom-tool".to_string(),
    ];
    let res = engine
        .filter_command_with_telemetry(
            &cmd,
            &huge,
            "",
            1,
            "s-auto-ccr",
            "Orion",
            "antigravity",
            "gemini-4",
        )
        .unwrap();

    assert!(res.text.chars().count() <= 16_000);
    assert!(res.text.contains("HEAD_LINE_1: boot sequence started"));
    assert!(res.text.contains("ERROR: critical failure at module 220"));
    assert!(res.text.contains("TAIL_LINE_END: finished with status 1"));
    assert!(res.text.contains("<<ccr:"));

    let marker_start = res.text.find("<<ccr:").unwrap() + 6;
    let marker_end = res.text[marker_start..].find(">>").unwrap() + marker_start;
    let hash = &res.text[marker_start..marker_end];
    let full = engine.ccr().retrieve(hash).unwrap();
    assert_eq!(full.original_text, huge);

    let snap = engine.ledger().snapshot(Some("s-auto-ccr")).unwrap();
    assert!(
        snap.features.iter().any(|f| f.feature == "exec:npx custom-tool"),
        "expected canonical feature label exec:npx custom-tool, got {:?}",
        snap.features
    );
}

#[test]
fn packs_voice_context_below_250_tokens_with_lossless_and_crusher() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let raw = format!(
        "Workspace: kite\nChanges:\n{}\n{}\nActive terminal: cargo test ok\n",
        "src\\lib\\operator\\index.ts\nsrc\\lib\\operator\\prompt.ts\nsrc\\lib\\operator\\contract.ts\n",
        "diagnostic verbose line from background worker\n".repeat(90)
    );
    let packed = engine.pack_voice_context(&raw).unwrap();
    let tokens = estimate_tokens(&packed);
    assert!(tokens < 250, "expected < 250 tokens, got {tokens}");
    assert!(packed.contains("Workspace: kite"));
    assert!(packed.contains("Active terminal: cargo test ok"));

    let pack_meta = engine.pack_voice_context_with_budget(&raw, Some(180)).unwrap();
    assert!(pack_meta.compressed_tokens <= 180);
    assert!(pack_meta.original_tokens > pack_meta.compressed_tokens);
}

#[test]
fn caches_head_immutable_git_reads_and_invalidates_when_head_changes() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path();
    let git_dir = repo.join(".git");
    std::fs::create_dir_all(git_dir.join("refs").join("heads")).unwrap();
    std::fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
    std::fs::write(
        git_dir.join("refs").join("heads").join("main"),
        "1111111111111111111111111111111111111111\n",
    )
    .unwrap();

    let engine = ContextEngine::open_in_memory().unwrap();
    let cmd = vec!["git".into(), "log".into(), "-n".into(), "5".into()];

    assert!(engine
        .try_exec_tool_cache(&cmd, repo, "s-cache", "cli", "local", "gemini-4")
        .unwrap()
        .is_none());

    assert!(engine
        .store_exec_tool_cache(&cmd, repo, "abc1234 feat: initial\n", 400)
        .unwrap());

    let hit = engine
        .try_exec_tool_cache(&cmd, repo, "s-cache", "cli", "local", "gemini-4")
        .unwrap();
    assert_eq!(hit.as_deref(), Some("abc1234 feat: initial\n"));

    let snap = engine.ledger().snapshot(Some("s-cache")).unwrap();
    assert_eq!(snap.session.cache_hits, 1);
    assert!(snap.features.iter().any(|f| f.feature == "exec:cache:git log"));

    // Mutating branch ref must invalidate the tool cache immediately.
    std::fs::write(
        git_dir.join("refs").join("heads").join("main"),
        "2222222222222222222222222222222222222222\n",
    )
    .unwrap();
    assert!(engine
        .try_exec_tool_cache(&cmd, repo, "s-cache", "cli", "local", "gemini-4")
        .unwrap()
        .is_none());

    // Subdirectory cwd (`git ls-files` from `repo/src` vs `repo`) must not collide.
    let sub_dir = repo.join("src");
    std::fs::create_dir_all(&sub_dir).unwrap();
    let ls_cmd = vec!["git".into(), "ls-files".into()];
    assert!(engine
        .store_exec_tool_cache(&ls_cmd, &sub_dir, "lib.rs\n", 40)
        .unwrap());
    assert!(engine
        .try_exec_tool_cache(&ls_cmd, repo, "s-cache", "cli", "local", "gemini-4")
        .unwrap()
        .is_none());
    assert_eq!(
        engine
            .try_exec_tool_cache(&ls_cmd, &sub_dir, "s-cache", "cli", "local", "gemini-4")
            .unwrap()
            .as_deref(),
        Some("lib.rs\n")
    );

    // Mutable non-HEAD refs must bypass tool_cache.
    let origin_log = vec!["git".into(), "log".into(), "origin/main".into()];
    assert!(!engine
        .store_exec_tool_cache(&origin_log, repo, "origin commit\n", 40)
        .unwrap());
    let stash_show = vec!["git".into(), "show".into(), "stash@{0}".into()];
    assert!(!engine
        .store_exec_tool_cache(&stash_show, repo, "stash diff\n", 40)
        .unwrap());

    // Linked worktrees resolve refs via `commondir`.
    let wt_root = tmp.path().join("wt_checkout");
    let wt_git = git_dir.join("worktrees").join("wt1");
    std::fs::create_dir_all(&wt_root).unwrap();
    std::fs::create_dir_all(&wt_git).unwrap();
    std::fs::write(
        wt_root.join(".git"),
        format!("gitdir: {}\n", wt_git.display()),
    )
    .unwrap();
    std::fs::write(wt_git.join("commondir"), "../..\n").unwrap();
    std::fs::write(wt_git.join("HEAD"), "ref: refs/heads/wt-feat\n").unwrap();
    std::fs::write(
        git_dir.join("refs").join("heads").join("wt-feat"),
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
    )
    .unwrap();
    assert!(engine
        .store_exec_tool_cache(&cmd, &wt_root, "wt commit 1\n", 100)
        .unwrap());
    assert_eq!(
        engine
            .try_exec_tool_cache(&cmd, &wt_root, "s-cache", "cli", "local", "gemini-4")
            .unwrap()
            .as_deref(),
        Some("wt commit 1\n")
    );
    std::fs::write(
        git_dir.join("refs").join("heads").join("wt-feat"),
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
    )
    .unwrap();
    assert!(engine
        .try_exec_tool_cache(&cmd, &wt_root, "s-cache", "cli", "local", "gemini-4")
        .unwrap()
        .is_none());
}

#[test]
fn browser_engine_accessors_and_shared_handoffs_round_trip() {
    let engine = ContextEngine::open_in_memory().unwrap();

    let handoff = engine
        .share_put_with_telemetry(
            ContextScope::Session,
            "s-handoff",
            "browser:tab:t1",
            "GET 200 https://localhost:5173/api/a 12ms\nGET 200 https://localhost:5173/api/a 12ms\nGET 200 https://localhost:5173/api/a 12ms\n",
            "Browser",
            "google",
            None,
            "s-handoff",
            "gemini-4",
        )
        .unwrap();
    let got = engine
        .share_get_with_telemetry(
            ContextScope::Session,
            "s-handoff",
            "browser:tab:t1",
            false,
            "s-handoff",
            "Orion",
            "google",
            "gemini-4",
        )
        .unwrap()
        .unwrap();
    assert_eq!(got, handoff.compressed_text);

    let origin_list = engine
        .browser_recipes()
        .list_for_origin("http://localhost:5173")
        .unwrap();
    assert!(origin_list.is_empty());

    let invalidated = engine.browser_cache().invalidate_tab("s-handoff", "t1").unwrap();
    assert_eq!(invalidated, 0);

    assert_eq!(
        detect_content_kind("RootWebArea \"Home\"\n  button \"Go\" [@e1]\n  link \"Docs\" [@e2]"),
        ContentKind::AxTree
    );
    assert_eq!(
        detect_content_kind("<html>\n<body>\n<div class=\"card\">hi</div>\n</body>\n</html>"),
        ContentKind::Dom
    );
    assert_eq!(
        detect_content_kind("GET 200 https://localhost:5173/a 10ms\nPOST 201 https://localhost:5173/b 20ms"),
        ContentKind::NetworkWaterfall
    );
}

#[test]
fn exec_tool_cache_caches_readonly_verification_checks_and_invalidates_on_dirty_edit() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path();
    let init_ok = hidden_command("git")
        .args(["init"])
        .current_dir(repo)
        .status()
        .is_ok_and(|s| s.success());
    if !init_ok {
        return;
    }
    let _ = hidden_command("git")
        .args(["config", "user.email", "test@kite.local"])
        .current_dir(repo)
        .status();
    let _ = hidden_command("git")
        .args(["config", "user.name", "Kite Test"])
        .current_dir(repo)
        .status();
    std::fs::write(repo.join("sample.ts"), "export const v = 1;\n").unwrap();
    let _ = hidden_command("git")
        .args(["add", "."])
        .current_dir(repo)
        .status();
    let _ = hidden_command("git")
        .args(["commit", "-m", "init"])
        .current_dir(repo)
        .status();

    let engine = ContextEngine::open_in_memory().unwrap();
    let verify_cmd = vec![
        "node".to_string(),
        "scripts/quality/verify-ipc.mjs".to_string(),
    ];
    let mutating_cmd = vec![
        "node".to_string(),
        "scripts/quality/verify-design.mjs".to_string(),
        "--fix".to_string(),
    ];
    assert!(is_cacheable_readonly_check_command(&verify_cmd));
    assert!(!is_cacheable_readonly_check_command(&mutating_cmd));

    assert!(engine
        .store_exec_tool_cache(&verify_cmd, repo, "[PASS] ipc\n", 120)
        .unwrap());
    assert_eq!(
        engine
            .try_exec_tool_cache(&verify_cmd, repo, "s-1", "cli", "local", "gemini-4")
            .unwrap()
            .as_deref(),
        Some("[PASS] ipc\n")
    );

    // Editing any tracked file must invalidate the cached check immediately.
    std::fs::write(repo.join("sample.ts"), "export const v = 2;\n").unwrap();
    assert!(engine
        .try_exec_tool_cache(&verify_cmd, repo, "s-1", "cli", "local", "gemini-4")
        .unwrap()
        .is_none());
}
