//! Tauri IPC telemetry bridge backed directly by `kite_ctx::SavingsLedger`.
//!
//! Reads directly from `~/.kite/ctx/store.db` (or `KITE_CTX_DB_PATH`) so every
//! CLI and desktop agent session contributes to live telemetry without relying on
//! external HTTP proxies.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use kite_ctx::{
    analyze_local_transcripts, audit_host_prompts, discover_from_host, BenchmarkOptions,
    BenchmarkSummary, ContextEngine, DiscoverySummary, ModelPricingRow, PromptAuditSummary,
};
use serde_json::{json, Value};

const HOST_SCAN_CACHE_TTL: Duration = Duration::from_secs(30);
const CONTEXT_MONITOR_EVENT: &str = "kite:context-monitor-updated";
const CONTEXT_MONITOR_DEBOUNCE: Duration = Duration::from_millis(450);

static DEBOUNCE_DIRTY: AtomicBool = AtomicBool::new(false);
static DEBOUNCE_EMIT_COUNT: AtomicU64 = AtomicU64::new(0);

fn debounce_signal() -> &'static (Mutex<bool>, Condvar) {
    static SIGNAL: OnceLock<(Mutex<bool>, Condvar)> = OnceLock::new();
    SIGNAL.get_or_init(|| (Mutex::new(false), Condvar::new()))
}

fn ensure_debounce_worker() {
    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| {
        let _ = std::thread::Builder::new()
            .name("kite-ctx-monitor-debounce".to_string())
            .spawn(|| loop {
                let (lock, cvar) = debounce_signal();
                let mut wake = lock.lock().unwrap_or_else(|e| e.into_inner());
                while !*wake && !DEBOUNCE_DIRTY.load(Ordering::Acquire) {
                    wake = cvar.wait(wake).unwrap_or_else(|e| e.into_inner());
                }
                *wake = false;
                drop(wake);

                std::thread::sleep(CONTEXT_MONITOR_DEBOUNCE);
                DEBOUNCE_DIRTY.store(false, Ordering::Release);
                emit_context_monitor_updated();
            });
    });
}

fn schedule_context_monitor_updated() {
    ensure_debounce_worker();
    DEBOUNCE_DIRTY.store(true, Ordering::Release);
    let (lock, cvar) = debounce_signal();
    if let Ok(mut wake) = lock.lock() {
        *wake = true;
        cvar.notify_one();
    }
}

fn emit_context_monitor_updated() {
    DEBOUNCE_EMIT_COUNT.fetch_add(1, Ordering::SeqCst);
    let ts = crate::chat::utils::now_ms();
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(CONTEXT_MONITOR_EVENT, json!({ "ts": ts }));
    }
}

/// Process-wide shared `Arc<ContextEngine>` keyed by the resolved SQLite DB path so
/// production callers reuse a single pooled engine while isolated tests using `KITE_CTX_DB_PATH`
/// never collide across temp databases.
pub fn shared_context_engine() -> Result<Arc<ContextEngine>, String> {
    static ENGINE_CACHE: OnceLock<Mutex<Option<(PathBuf, Arc<ContextEngine>)>>> = OnceLock::new();
    let target_path = kite_ctx::default_db_path();
    let lock = ENGINE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ref cached_path, ref eng)) = *guard {
            if cached_path == &target_path {
                return Ok(Arc::clone(eng));
            }
        }
    }
    let opened = Arc::new(
        ContextEngine::open(&target_path)
            .map_err(|e| format!("failed to open kite-ctx store: {e}"))?,
    );
    opened.set_on_savings_hook(Some(Arc::new(schedule_context_monitor_updated)));
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((target_path, Arc::clone(&opened)));
    }
    Ok(opened)
}

struct CachedHostScan {
    captured_at: Instant,
    discovery: DiscoverySummary,
    audit: PromptAuditSummary,
    benchmark: BenchmarkSummary,
}

fn scan_cache() -> &'static Mutex<Option<CachedHostScan>> {
    static CACHE: OnceLock<Mutex<Option<CachedHostScan>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn invalidate_scan_cache() {
    if let Ok(mut guard) = scan_cache().lock() {
        *guard = None;
    }
}

fn get_host_scans(
    force_refresh: bool,
) -> (DiscoverySummary, PromptAuditSummary, BenchmarkSummary) {
    if !force_refresh {
        if let Ok(guard) = scan_cache().lock() {
            if let Some(ref cached) = *guard {
                if cached.captured_at.elapsed() < HOST_SCAN_CACHE_TTL {
                    return (
                        cached.discovery.clone(),
                        cached.audit.clone(),
                        cached.benchmark.clone(),
                    );
                }
            }
        }
    }

    let home = kite_ctx::resolve_home_dir();
    let workspace = std::env::current_dir().unwrap_or_else(|_| home.clone());
    let discovery = discover_from_host(&home, &workspace);
    let audit = audit_host_prompts(&home, &workspace);
    let benchmark = analyze_local_transcripts(
        &home,
        &BenchmarkOptions {
            recent: Some(15),
            since_iso: None,
        },
    );

    if let Ok(mut guard) = scan_cache().lock() {
        *guard = Some(CachedHostScan {
            captured_at: Instant::now(),
            discovery: discovery.clone(),
            audit: audit.clone(),
            benchmark: benchmark.clone(),
        });
    }

    (discovery, audit, benchmark)
}

fn build_context_monitor_payload(force_refresh: bool) -> Value {
    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };

    match engine.ledger().snapshot(None) {
        Ok(mut snapshot) => {
            let (discovery, audit, benchmark) = get_host_scans(force_refresh);
            snapshot.discovery = discovery;
            snapshot.audit = audit;
            snapshot.benchmark = benchmark;
            let android_cost = engine
                .browser_cost()
                .summary_for_origin_prefix(
                    "android://",
                    snapshot.active_session_id.as_deref(),
                    20,
                )
                .ok();
            match serde_json::to_value(snapshot) {
                Ok(mut val) => {
                    if let (Some(obj), Some(android_summary)) = (val.as_object_mut(), android_cost)
                    {
                        if let Ok(android_val) = serde_json::to_value(android_summary) {
                            obj.insert("android_cost".to_string(), android_val);
                        }
                    }
                    val
                }
                Err(err) => json!({
                    "ok": false,
                    "error": format!("serialize_failed: {err}")
                }),
            }
        }
        Err(err) => json!({
            "ok": false,
            "error": format!("snapshot_failed: {err}")
        }),
    }
}

#[tauri::command]
pub async fn fetch_context_monitor() -> Value {
    tauri::async_runtime::spawn_blocking(|| build_context_monitor_payload(false))
        .await
        .unwrap_or_else(|err| {
            json!({
                "ok": false,
                "error": format!("context_monitor_join_failed: {err}")
            })
        })
}

#[tauri::command]
pub async fn refresh_context_monitor() -> Value {
    invalidate_scan_cache();
    tauri::async_runtime::spawn_blocking(|| build_context_monitor_payload(true))
        .await
        .unwrap_or_else(|err| {
            json!({
                "ok": false,
                "error": format!("context_monitor_join_failed: {err}")
            })
        })
}

#[tauri::command]
pub fn reset_context_monitor() -> Value {
    invalidate_scan_cache();
    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };

    match engine.ledger().reset() {
        Ok(()) => {
            schedule_context_monitor_updated();
            json!({ "ok": true })
        }
        Err(err) => json!({
            "ok": false,
            "error": format!("reset_failed: {err}")
        }),
    }
}

#[tauri::command]
pub fn get_browser_cost_metrics(request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let session_id = req
        .and_then(|r| r.get("sessionId").or_else(|| r.get("session_id")))
        .and_then(Value::as_str);
    let limit = req
        .and_then(|r| r.get("limit"))
        .and_then(Value::as_u64)
        .unwrap_or(20) as usize;
    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };
    match engine.browser_cost().summary(session_id, limit) {
        Ok(summary) => {
            let mut val = serde_json::to_value(&summary).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert("ok".to_string(), json!(true));
            }
            val
        }
        Err(err) => json!({
            "ok": false,
            "error": format!("browser_cost_failed: {err}")
        }),
    }
}

#[tauri::command]
pub fn get_android_cost_metrics(request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let session_id = req
        .and_then(|r| r.get("sessionId").or_else(|| r.get("session_id")))
        .and_then(Value::as_str);
    let limit = req
        .and_then(|r| r.get("limit"))
        .and_then(Value::as_u64)
        .unwrap_or(20) as usize;
    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };
    match engine
        .browser_cost()
        .summary_for_origin_prefix("android://", session_id, limit)
    {
        Ok(summary) => {
            let mut val = serde_json::to_value(&summary).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert("ok".to_string(), json!(true));
            }
            val
        }
        Err(err) => json!({
            "ok": false,
            "error": format!("android_cost_failed: {err}")
        }),
    }
}

#[tauri::command]
pub fn save_model_pricing(request: Option<Value>) -> Value {
    let Some(req) = crate::persist::body(&request) else {
        return json!({ "ok": false, "error": "missing pricing payload" });
    };
    let model_pattern = req
        .get("modelPattern")
        .or_else(|| req.get("model_pattern"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let input_usd_per_1m = req
        .get("inputUsdPer1m")
        .or_else(|| req.get("input_usd_per_1m"))
        .and_then(Value::as_f64)
        .unwrap_or(-1.0);
    let cached_input_usd_per_1m = req
        .get("cachedInputUsdPer1m")
        .or_else(|| req.get("cached_input_usd_per_1m"))
        .and_then(Value::as_f64)
        .unwrap_or(input_usd_per_1m * 0.25);
    let output_usd_per_1m = req
        .get("outputUsdPer1m")
        .or_else(|| req.get("output_usd_per_1m"))
        .and_then(Value::as_f64)
        .unwrap_or(input_usd_per_1m * 4.0);
    let image_tokens_per_shot = req
        .get("imageTokensPerShot")
        .or_else(|| req.get("image_tokens_per_shot"))
        .and_then(Value::as_u64)
        .unwrap_or(1300) as usize;

    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };

    let saved = match engine.browser_cost().upsert_pricing(ModelPricingRow {
        model_pattern,
        input_usd_per_1m,
        cached_input_usd_per_1m,
        output_usd_per_1m,
        image_tokens_per_shot,
        updated_at: 0,
    }) {
        Ok(row) => row,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("invalid_pricing: {err}")
            });
        }
    };

    match engine.browser_cost().summary(None, 20) {
        Ok(summary) => {
            schedule_context_monitor_updated();
            json!({
                "ok": true,
                "saved": saved,
                "summary": summary
            })
        }
        Err(err) => json!({
            "ok": false,
            "error": format!("browser_cost_failed: {err}")
        }),
    }
}

#[cfg(test)]
pub(crate) fn ctx_db_env_lock() -> &'static std::sync::Mutex<()> {
    static LOCK: std::sync::OnceLock<std::sync::Mutex<()>> = std::sync::OnceLock::new();
    LOCK.get_or_init(|| std::sync::Mutex::new(()))
}

#[cfg(test)]
pub(crate) fn context_monitor_emit_count() -> u64 {
    DEBOUNCE_EMIT_COUNT.load(Ordering::SeqCst)
}

#[cfg(test)]
mod tests {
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

        let metrics = get_browser_cost_metrics(Some(json!({ "request": { "sessionId": "bc-1" } })));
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
}
