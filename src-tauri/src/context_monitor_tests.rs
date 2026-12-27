use super::*;
use kite_ctx::LedgerEventInput;
use std::sync::Mutex;

fn env_lock() -> &'static Mutex<()> {
    super::ctx_db_env_lock()
}

struct TestDir(std::path::PathBuf);
impl TestDir {
    fn new(tag: &str) -> Self {
        let p = std::env::temp_dir().join(format!(
            "kite_{tag}_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&p).unwrap();
        Self(p)
    }
    fn path(&self) -> &std::path::Path {
        &self.0
    }
}
impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

#[test]
fn fetches_and_resets_context_monitor_snapshot_from_sqlite() {
    let _guard = env_lock().lock().unwrap();
    let dir = TestDir::new("ctx_mon");
    let db = dir.path().join("monitor.db");
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    let engine = ContextEngine::open_default().unwrap();
    engine
        .ledger()
        .record(&LedgerEventInput {
            session_id: "mon-s1".to_string(),
            agent: "Orion".to_string(),
            provider: "google".to_string(),
            model: "gemini-2.5-pro".to_string(),
            category: "exec".to_string(),
            command_or_tool: "cargo test".to_string(),
            raw_tokens: 2000,
            compressed_tokens: 200,
            cache_hit: false,
            overhead_ms: 2,
        })
        .unwrap();

    let payload = tauri::async_runtime::block_on(fetch_context_monitor());
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["lifetime"]["tokens_saved"], 1800);
    assert_eq!(payload["session"]["requests"], 1);
    assert_eq!(payload["agents"][0]["agent"], "Orion");
    assert!(payload["android_cost"].is_object());

    let refreshed = tauri::async_runtime::block_on(refresh_context_monitor());
    assert_eq!(refreshed["ok"], true);
    assert!(refreshed["audit"].is_object());
    assert!(refreshed["android_cost"].is_object());

    let reset = reset_context_monitor();
    assert_eq!(reset["ok"], true);
    let after = tauri::async_runtime::block_on(fetch_context_monitor());
    assert_eq!(after["lifetime"]["requests"], 0);

    if let Some(val) = prev {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
}

#[test]
fn gets_browser_cost_metrics_and_saves_custom_model_pricing() {
    let _guard = env_lock().lock().unwrap();
    let dir = TestDir::new("ctx_browser_cost");
    let db = dir.path().join("browser_cost.db");
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    let engine = ContextEngine::open_default().unwrap();
    engine
        .browser_cost()
        .record_op(&kite_ctx::BrowserCostOpInput {
            session_id: "bc-1".to_string(),
            thread_id: Some("t-bc".to_string()),
            agent: "browser".to_string(),
            provider: "google".to_string(),
            model: "gemini-2.5-flash".to_string(),
            origin: "http://localhost:5173".to_string(),
            op_kind: "snapshot".to_string(),
            raw_tokens: 4000,
            delivered_tokens: 400,
            is_ax_diff: true,
            ..Default::default()
        })
        .unwrap();

    let metrics = get_browser_cost_metrics_sync(Some(json!({ "request": { "sessionId": "bc-1" } })));
    assert_eq!(metrics["ok"], true);
    assert_eq!(metrics["session"]["rawTokens"], 4000);
    assert_eq!(metrics["session"]["deliveredTokens"], 400);

    let updated = save_model_pricing(Some(json!({
        "request": {
            "modelPattern": "flash",
            "inputUsdPer1m": 0.90,
            "cachedInputUsdPer1m": 0.15,
            "outputUsdPer1m": 3.0,
            "imageTokensPerShot": 900
        }
    })));
    assert_eq!(updated["ok"], true);
    assert_eq!(updated["saved"]["modelPattern"], "flash");
    assert_eq!(updated["saved"]["imageTokensPerShot"], 900);

    if let Some(val) = prev {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
}

#[test]
fn includes_android_cost_and_debounces_savings_hook() {
    let _guard = env_lock().lock().unwrap();
    let dir = TestDir::new("ctx_android_debounce");
    let db = dir.path().join("android_debounce.db");
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    let before_emits = DEBOUNCE_EMIT_COUNT.load(Ordering::SeqCst);
    let engine = shared_context_engine().unwrap();
    engine
        .browser_cost()
        .record_op(&kite_ctx::BrowserCostOpInput {
            session_id: "and-1".to_string(),
            thread_id: Some("t-and".to_string()),
            agent: "android".to_string(),
            provider: "google".to_string(),
            model: "gemini-2.5-flash".to_string(),
            origin: "android://com.example.app".to_string(),
            op_kind: "layout".to_string(),
            raw_tokens: 3000,
            delivered_tokens: 300,
            is_ax_diff: true,
            ..Default::default()
        })
        .unwrap();
    engine
        .ledger()
        .record(&LedgerEventInput {
            session_id: "and-1".to_string(),
            agent: "android".to_string(),
            provider: "google".to_string(),
            model: "gemini-2.5-flash".to_string(),
            category: "android".to_string(),
            command_or_tool: "android:layout_diff".to_string(),
            raw_tokens: 3000,
            compressed_tokens: 300,
            cache_hit: true,
            overhead_ms: 3,
        })
        .unwrap();

    let payload = tauri::async_runtime::block_on(fetch_context_monitor());
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["android_cost"]["session"]["rawTokens"], 3000);
    assert_eq!(payload["android_cost"]["session"]["deliveredTokens"], 300);

    std::thread::sleep(Duration::from_millis(650));
    let after_emits = DEBOUNCE_EMIT_COUNT.load(Ordering::SeqCst);
    assert!(
        after_emits > before_emits,
        "debounced savings hook should emit after burst (before={before_emits}, after={after_emits})"
    );

    if let Some(val) = prev {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
}

#[test]
fn economy_config_ipc_roundtrip_and_monitor_summary() {
    let _guard = env_lock().lock().unwrap();
    let dir = TestDir::new("ctx_economy_ipc");
    let db = dir.path().join("economy_ipc.db");
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    let initial = tauri::async_runtime::block_on(get_ctx_economy_config(Some(json!({
        "cwd": dir.path().to_string_lossy().to_string(),
    }))));
    assert_eq!(initial["ok"], true);
    assert_eq!(initial["config"]["loop_guard"], "on");
    assert_eq!(initial["config"]["env_facts"], "envfacts");
    assert_eq!(initial["config"]["tool_prune"], "auto");

    let updated = tauri::async_runtime::block_on(set_ctx_economy_config(Some(json!({
        "cwd": dir.path().to_string_lossy().to_string(),
        "scope": "repo",
        "updates": {
            "loopGuardLevel": "aggressive",
            "envFacts": "on",
            "toolPrune": "propose",
            "toolPruneQuietMinutes": 45,
            "shadow": true
        }
    }))));
    assert_eq!(updated["ok"], true);
    assert_eq!(updated["config"]["loop_guard_level"], "aggressive");
    assert_eq!(updated["config"]["env_facts"], "on");
    assert_eq!(updated["config"]["tool_prune"], "propose");
    assert_eq!(updated["config"]["tool_prune_quiet_minutes"], 45);
    assert_eq!(updated["config"]["shadow"], true);

    let monitor = tauri::async_runtime::block_on(fetch_context_monitor());
    assert_eq!(monitor["ok"], true);
    assert!(monitor["economy"].is_object());
    assert_eq!(monitor["economy"]["activeEnvFacts"], 0);
    assert_eq!(monitor["economy"]["loopNudges"], 0);

    if let Some(val) = prev {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
}

#[test]
fn economy_config_v8_roundtrip_and_cache_ledger_in_monitor() {
    let _guard = env_lock().lock().unwrap();
    let dir = TestDir::new("ctx_economy_v8_ipc");
    let db = dir.path().join("economy_v8_ipc.db");
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    let engine = ContextEngine::open_default().unwrap();
    let fold = kite_ctx::cache_ledger::FoldEventSample {
        fold_seq: 1,
        block_id: "blk-1".to_string(),
        at_ms: 1000,
        removed_tokens: 5000,
        summary_tokens: 500,
        divergence_start_tokens: 2000,
        view_before: 7000,
        view_after: 2500,
    };
    engine.cache_ledger().record_fold("s-v8", &fold).unwrap();
    engine
        .cache_ledger()
        .record_sample(
            "s-v8",
            &kite_ctx::cache_ledger::CacheSample {
                at_ms: 1100,
                input_tokens: 3000,
                cached_tokens: 2000,
                output_tokens: 150,
            },
            &kite_ctx::cache_ledger::SampleMeta::default(),
        )
        .unwrap();

    let updated = tauri::async_runtime::block_on(set_ctx_economy_config(Some(json!({
        "cwd": dir.path().to_string_lossy().to_string(),
        "scope": "repo",
        "updates": {
            "foldMode": "off",
            "outputSteering": false,
            "verbosityLevel": 3,
            "effortRouting": false,
            "reasoningDrop": false,
            "imageRescale": false,
            "imageRescaleMaxDim": 1024
        }
    }))));
    assert_eq!(updated["ok"], true);
    assert_eq!(updated["config"]["fold_mode"], "off");
    assert_eq!(updated["config"]["foldMode"], "off");
    assert_eq!(updated["config"]["output_steering"], false);
    assert_eq!(updated["config"]["outputSteering"], false);
    assert_eq!(updated["config"]["verbosity_level"], 3);
    assert_eq!(updated["config"]["verbosityLevel"], 3);
    assert_eq!(updated["config"]["effort_routing"], false);
    assert_eq!(updated["config"]["effortRouting"], false);
    assert_eq!(updated["config"]["reasoning_drop"], false);
    assert_eq!(updated["config"]["reasoningDrop"], false);
    assert_eq!(updated["config"]["image_rescale"], false);
    assert_eq!(updated["config"]["imageRescale"], false);
    assert_eq!(updated["config"]["image_rescale_max_dim"], 1024);
    assert_eq!(updated["config"]["imageRescaleMaxDim"], 1024);

    let monitor = tauri::async_runtime::block_on(fetch_context_monitor());
    assert_eq!(monitor["ok"], true);
    assert!(monitor["cacheLedger"].is_object());
    assert_eq!(monitor["cacheLedger"]["requests"], 1);
    assert_eq!(monitor["cacheLedger"]["inputTokens"], 3000);
    assert_eq!(monitor["cacheLedger"]["cachedTokens"], 2000);
    assert_eq!(monitor["cacheLedger"]["residual"], 0);
    assert_eq!(monitor["cacheLedger"]["foldCount"], 1);

    if let Some(val) = prev {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
}

#[test]
fn counts_legacy_duplicate_rules_and_hooks() {
    let dir = TestDir::new("ctx_dup_rules");
    let home = dir.path();
    assert_eq!(count_duplicate_rules(home), 0);

    std::fs::create_dir_all(home.join(".gemini/config/plugins/kite-dispatch/rules")).unwrap();
    std::fs::create_dir_all(home.join(".gemini/config/rules")).unwrap();
    std::fs::write(home.join(".gemini/config/plugins/kite-dispatch/rules/AGENTS.md"), "# canonical dispatch").unwrap();
    std::fs::write(home.join(".gemini/config/rules/kite-03-ctx.md"), "# canonical ctx").unwrap();
    std::fs::write(home.join(".gemini/GEMINI.md"), "<!-- CODEGRAPH_START -->\n## CodeGraph\n<!-- CODEGRAPH_END -->\n").unwrap();
    // Clean deduplicated host with canonical dispatch plugin + rules dir must report 0 duplicates.
    assert_eq!(count_duplicate_rules(home), 0);

    std::fs::create_dir_all(home.join(".gemini/config/plugins/kite-ctx/rules")).unwrap();
    std::fs::write(home.join(".gemini/config/plugins/kite-ctx/hooks.json"), "{}").unwrap();
    std::fs::write(home.join(".gemini/config/plugins/kite-ctx/rules/AGENTS.md"), "# dup").unwrap();
    std::fs::write(
        home.join(".gemini/GEMINI.md"),
        "<!-- kite-harness:ctx:start -->\n<!-- kite-dispatch:start -->\n",
    )
    .unwrap();

    assert_eq!(count_duplicate_rules(home), 4);
}

#[test]
fn exposes_v1_engine_telemetry_and_v1_version() {
    let _guard = env_lock().lock().unwrap();
    let dir = TestDir::new("ctx_v1_telemetry");
    let db = dir.path().join("ctx.db");
    let mem_db = dir.path().join("memory.db");
    let prev_db = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    let prev_daemon = std::env::var(kite_ctx::daemon::lifecycle::ENV_NO_DAEMON).ok();
    let prev_graph_dir = std::env::var(kite_ctx::graph_pool::ENV_GRAPH_CACHE_DIR).ok();

    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);
    std::env::set_var(kite_ctx::daemon::lifecycle::ENV_NO_DAEMON, "1");
    let graph_dir = dir.path().join("graphs");
    std::fs::create_dir_all(&graph_dir).unwrap();
    std::fs::write(graph_dir.join("repo.kgraph"), vec![0u8; 4096]).unwrap();
    std::env::set_var(kite_ctx::graph_pool::ENV_GRAPH_CACHE_DIR, &graph_dir);
    let _mem_store = kite_ctx::store::ContextStore::open(&mem_db).unwrap();

    let engine = ContextEngine::open_default().unwrap();
    let scope = kite_ctx::epistemic::EpistemicScope::session("s-v1");
    engine
        .epistemic()
        .mark_seen(&scope, "repo-v1", "src/lib.rs", "demo::fn_a", "b1", "s1", "fn fn_a() {}")
        .unwrap();
    engine
        .cache_ledger()
        .record_fold(
            "s-v1",
            &kite_ctx::cache_ledger::FoldEventSample {
                fold_seq: 1,
                block_id: "blk-1".to_string(),
                at_ms: 1000,
                removed_tokens: 12000,
                summary_tokens: 300,
                divergence_start_tokens: 0,
                view_before: 12000,
                view_after: 300,
            },
        )
        .unwrap();

    let payload = tauri::async_runtime::block_on(fetch_context_monitor());
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["engine_version"], "1.0.0");
    let v1 = &payload["v1Engine"];
    assert_eq!(v1["daemon"]["online"], false);
    assert_eq!(v1["storage"]["splitActive"], true);
    assert!(v1["storage"]["ctxDbBytes"].as_u64().unwrap_or(0) > 0);
    assert!(v1["storage"]["memoryDbBytes"].as_u64().unwrap_or(0) > 0);
    assert_eq!(v1["graph"]["snapshotsOnDisk"], 1);
    assert_eq!(v1["graph"]["diskBytes"], 4096);
    assert_eq!(v1["graph"]["epistemicTrackedSymbols"], 1);
    assert_eq!(v1["graph"]["epistemicSessions"], 1);
    assert_eq!(v1["kvPlane"]["freeRideFolds"], 1);
    assert_eq!(v1["kvPlane"]["totalFolds"], 1);
    assert_eq!(v1["kvPlane"]["wireProxyLoopbackReady"], true);
    assert_eq!(v1["kvPlane"]["wireProxyProviders"], 3);

    match prev_db {
        Some(v) => std::env::set_var(kite_ctx::ENV_DB_PATH, v),
        None => std::env::remove_var(kite_ctx::ENV_DB_PATH),
    }
    match prev_daemon {
        Some(v) => std::env::set_var(kite_ctx::daemon::lifecycle::ENV_NO_DAEMON, v),
        None => std::env::remove_var(kite_ctx::daemon::lifecycle::ENV_NO_DAEMON),
    }
    match prev_graph_dir {
        Some(v) => std::env::set_var(kite_ctx::graph_pool::ENV_GRAPH_CACHE_DIR, v),
        None => std::env::remove_var(kite_ctx::graph_pool::ENV_GRAPH_CACHE_DIR),
    }
}
