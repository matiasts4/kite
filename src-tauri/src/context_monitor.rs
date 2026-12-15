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
            ..Default::default()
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

fn build_economy_summary(store: &kite_ctx::ContextStore, fallback_priced_sessions: usize) -> Value {
    let summary = store
        .with_conn(|conn| {
            let active_facts: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM repo_env_facts WHERE state = 'active'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let candidate_facts: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM repo_env_facts WHERE state = 'candidate'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let pruned_tools: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM tool_prune_applied WHERE status = 'applied'",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let mut pending_stmt = conn
                .prepare("SELECT items_json FROM tool_prune_pending")
                .ok();
            let mut pending_prune_count: usize = 0;
            if let Some(ref mut stmt) = pending_stmt {
                if let Ok(mut rows) = stmt.query([]) {
                    while let Ok(Some(row)) = rows.next() {
                        if let Ok(raw) = row.get::<_, String>(0) {
                            if let Ok(items) = serde_json::from_str::<Vec<Value>>(&raw) {
                                pending_prune_count += items.len();
                            }
                        }
                    }
                }
            }
            let loop_nudges: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM loop_guard_events WHERE kind = 'nudge' AND shadow = 0",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let loop_aborts: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM loop_guard_events WHERE kind = 'abort' AND shadow = 0",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            Ok(json!({
                "activeEnvFacts": active_facts.max(0) as usize,
                "candidateEnvFacts": candidate_facts.max(0) as usize,
                "prunedToolsCount": pruned_tools.max(0) as usize,
                "pendingPruneCount": pending_prune_count,
                "loopNudges": loop_nudges.max(0) as usize,
                "loopAborts": loop_aborts.max(0) as usize,
                "fallbackPricedSessions": fallback_priced_sessions,
            }))
        })
        .unwrap_or_else(|_| {
            json!({
                "activeEnvFacts": 0,
                "candidateEnvFacts": 0,
                "prunedToolsCount": 0,
                "pendingPruneCount": 0,
                "loopNudges": 0,
                "loopAborts": 0,
                "fallbackPricedSessions": fallback_priced_sessions,
            })
        });
    summary
}

fn build_cache_ledger_payload(engine: &ContextEngine) -> Option<Value> {
    let summary = engine.cache_ledger().build_global_summary().ok()?;
    let accounted = summary
        .total_cached_tokens
        .saturating_add(summary.total_new_content)
        .saturating_add(summary.total_comp_repay)
        .saturating_add(summary.total_ttl_repay);
    let residual = summary.total_input_tokens.saturating_sub(accounted);

    let (folds_paid_back, top_cause): (usize, Option<String>) = engine
        .store()
        .with_conn(|conn| {
            let profile = kite_ctx::cache_ledger::PriceProfile::default();
            let mut paid_back = 0usize;
            if let Ok(mut stmt) = conn.prepare(
                "SELECT fold_seq, block_id, removed_tokens, summary_tokens, repay_tokens,
                        requests_after, turns_to_next_fold
                 FROM cache_ledger_folds",
            ) {
                if let Ok(mut rows) = stmt.query([]) {
                    while let Ok(Some(row)) = rows.next() {
                        let fold_seq = row.get::<_, i64>(0).unwrap_or(0).max(0) as u64;
                        let block_id: String = row.get(1).unwrap_or_default();
                        let removed_tokens = row.get::<_, i64>(2).unwrap_or(0).max(0) as u64;
                        let summary_tokens = row.get::<_, i64>(3).unwrap_or(0).max(0) as u64;
                        let repay_tokens = row.get::<_, i64>(4).unwrap_or(0).max(0) as u64;
                        let requests_after = row.get::<_, i64>(5).unwrap_or(0).max(0) as u64;
                        let turns_to_next_fold = row
                            .get::<_, Option<i64>>(6)
                            .ok()
                            .flatten()
                            .map(|v| v.max(0) as u64);
                        let econ = kite_ctx::cache_ledger::compute_fold_economics(
                            removed_tokens,
                            summary_tokens,
                            repay_tokens,
                            requests_after,
                            turns_to_next_fold,
                            &profile,
                            fold_seq,
                            &block_id,
                        );
                        if econ.paid_back == Some(true) {
                            paid_back += 1;
                        }
                    }
                }
            }

            let cause: Option<String> = conn
                .query_row(
                    "SELECT primary_cause
                     FROM cache_ledger_lines
                     WHERE primary_cause IS NOT NULL AND primary_cause != ''
                     GROUP BY primary_cause
                     ORDER BY COUNT(*) DESC, primary_cause ASC
                     LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .ok();

            Ok((paid_back, cause))
        })
        .unwrap_or((0, None));

    let fold_payback_ratio = if summary.total_folds == 0 {
        0.0
    } else {
        folds_paid_back as f64 / summary.total_folds as f64
    };

    Some(json!({
        "requests": summary.total_samples,
        "inputTokens": summary.total_input_tokens,
        "cachedTokens": summary.total_cached_tokens,
        "cacheHitPct": summary.cache_hit_pct,
        "newContentTokens": summary.total_new_content,
        "compRepayTokens": summary.total_comp_repay,
        "ttlRepayTokens": summary.total_ttl_repay,
        "residual": residual,
        "foldCount": summary.total_folds,
        "foldsPaidBack": folds_paid_back,
        "foldPaybackRatio": fold_payback_ratio,
        "topAttributionCause": top_cause,
    }))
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
            let fallback_priced_sessions = snapshot.lifetime.fallback_priced_sessions;
            let android_cost = engine
                .browser_cost()
                .summary_for_origin_prefix(
                    "android://",
                    snapshot.active_session_id.as_deref(),
                    20,
                )
                .ok();
            let economy_summary = build_economy_summary(engine.store(), fallback_priced_sessions);
            let cache_ledger_summary = build_cache_ledger_payload(&engine);
            match serde_json::to_value(snapshot) {
                Ok(mut val) => {
                    if let Some(obj) = val.as_object_mut() {
                        if let Some(android_summary) = android_cost {
                            if let Ok(android_val) = serde_json::to_value(android_summary) {
                                obj.insert("android_cost".to_string(), android_val);
                            }
                        }
                        obj.insert("economy".to_string(), economy_summary);
                        if let Some(ledger_val) = cache_ledger_summary {
                            obj.insert("cacheLedger".to_string(), ledger_val);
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
    let cache_write_5m_usd_per_1m = req
        .get("cacheWrite5mUsdPer1m")
        .or_else(|| req.get("cache_write_5m_usd_per_1m"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    let cache_write_1h_usd_per_1m = req
        .get("cacheWrite1hUsdPer1m")
        .or_else(|| req.get("cache_write_1h_usd_per_1m"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);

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
        cache_write_5m_usd_per_1m,
        cache_write_1h_usd_per_1m,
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

fn resolve_repo_key_from_request(req: Option<&Value>) -> String {
    let cwd = req
        .and_then(|r| r.get("cwd").or_else(|| r.get("repoPath")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| kite_ctx::resolve_home_dir()));
    kite_ctx::economy_config::derive_canonical_repo_key(&cwd)
}

fn build_economy_config_payload(
    engine: &kite_ctx::ContextEngine,
    repo_key: &str,
    host: &str,
    role: &str,
) -> Value {
    let store = engine.store();
    let config_store = kite_ctx::economy_config::EconomyConfigStore::new(store.clone());
    let cfg = config_store
        .resolve(Some(repo_key), None)
        .unwrap_or_default();
    let global_overrides = config_store
        .list_keys(&kite_ctx::economy_config::ConfigScope::Global)
        .unwrap_or_default();
    let repo_overrides = config_store
        .list_keys(&kite_ctx::economy_config::ConfigScope::Repo(
            repo_key.to_string(),
        ))
        .unwrap_or_default();

    let folder = kite_ctx::env_facts::fold::EnvFactsStore::new(store.clone());
    let facts = folder.list_facts(repo_key, host).unwrap_or_default();
    let forgotten_facts =
        kite_ctx::env_facts::families::load_forgotten(store, repo_key, host).unwrap_or_default();

    let prune_store = kite_ctx::tool_prune::evidence::ToolPruneStore::new(store.clone());
    let prune_summary = prune_store
        .status_summary(repo_key, "kite-dispatch", role)
        .unwrap_or(kite_ctx::tool_prune::evidence::ToolPruneStatusSummary {
            tracked_tools: 0,
            applied_count: 0,
            kept_count: 0,
            pending_count: 0,
        });
    let applied_tools = prune_store
        .list_applied(repo_key, "kite-dispatch", role)
        .unwrap_or_default();
    let pending_prune = prune_store
        .list_pending(repo_key, "kite-dispatch", role)
        .ok()
        .flatten();

    let guard_store = kite_ctx::loop_guard::turn::LoopGuardStore::new(store.clone());
    let loop_stats = guard_store
        .repo_stats(repo_key, Some(host))
        .unwrap_or(kite_ctx::loop_guard::turn::LoopGuardRepoStats {
            nudges: 0,
            aborts: 0,
            shadow_events: 0,
            resolved_samples: 0,
            envelope: None,
        });

    let mut config_val = serde_json::to_value(&cfg).unwrap_or_else(|_| json!({}));
    if let Some(obj) = config_val.as_object_mut() {
        obj.insert("foldMode".to_string(), json!(cfg.fold_mode));
        obj.insert("outputSteering".to_string(), json!(cfg.output_steering));
        obj.insert("verbosityLevel".to_string(), json!(cfg.verbosity_level));
        obj.insert("effortRouting".to_string(), json!(cfg.effort_routing));
        obj.insert("reasoningDrop".to_string(), json!(cfg.reasoning_drop));
        obj.insert("imageRescale".to_string(), json!(cfg.image_rescale));
        obj.insert(
            "imageRescaleMaxDim".to_string(),
            json!(cfg.image_rescale_max_dim),
        );
    }

    json!({
        "ok": true,
        "repoKey": repo_key,
        "host": host,
        "role": role,
        "config": config_val,
        "globalOverrides": global_overrides,
        "repoOverrides": repo_overrides,
        "facts": facts,
        "forgottenFacts": forgotten_facts,
        "toolPrune": {
            "summary": prune_summary,
            "appliedTools": applied_tools,
            "pending": pending_prune,
        },
        "loopGuard": loop_stats,
    })
}

fn get_ctx_economy_config_sync(request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let repo_key = resolve_repo_key_from_request(req);
    let host = req
        .and_then(|r| r.get("host"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("kite");
    let role = req
        .and_then(|r| r.get("role"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");

    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };

    build_economy_config_payload(&engine, &repo_key, host, role)
}

fn json_value_to_config_str(val: &Value) -> Option<String> {
    match val {
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => Some(s.trim().to_string()),
        _ => None,
    }
}

fn set_ctx_economy_config_sync(request: Option<Value>) -> Value {
    let Some(req) = crate::persist::body(&request) else {
        return json!({ "ok": false, "error": "missing economy config payload" });
    };
    let repo_key = resolve_repo_key_from_request(Some(req));
    let host = req
        .get("host")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("kite");
    let role = req
        .get("role")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("default");
    let scope_mode = req
        .get("scope")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("global");
    let config_scope = if scope_mode.eq_ignore_ascii_case("repo") {
        kite_ctx::economy_config::ConfigScope::Repo(repo_key.clone())
    } else {
        kite_ctx::economy_config::ConfigScope::Global
    };

    let engine = match shared_context_engine() {
        Ok(e) => e,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("store_unavailable: {err}")
            });
        }
    };

    let store = engine.store();
    let config_store = kite_ctx::economy_config::EconomyConfigStore::new(store.clone());

    const KEY_ALIASES: &[(&str, &str)] = &[
        ("enabled", "enabled"),
        ("shadow", "shadow"),
        ("loop_guard", "loop_guard"),
        ("loopGuard", "loop_guard"),
        ("loop_guard_level", "loop_guard_level"),
        ("loopGuardLevel", "loop_guard_level"),
        ("loop_guard_nudges", "loop_guard_nudges"),
        ("loopGuardNudges", "loop_guard_nudges"),
        ("env_facts", "env_facts"),
        ("envFacts", "env_facts"),
        ("tool_prune", "tool_prune"),
        ("toolPrune", "tool_prune"),
        ("tool_prune_quiet_minutes", "tool_prune_quiet_minutes"),
        ("toolPruneQuietMinutes", "tool_prune_quiet_minutes"),
        ("history_import", "history_import"),
        ("historyImport", "history_import"),
        ("fold_mode", "fold_mode"),
        ("foldMode", "fold_mode"),
        ("output_steering", "output_steering"),
        ("outputSteering", "output_steering"),
        ("verbosity_level", "verbosity_level"),
        ("verbosityLevel", "verbosity_level"),
        ("effort_routing", "effort_routing"),
        ("effortRouting", "effort_routing"),
        ("reasoning_drop", "reasoning_drop"),
        ("reasoningDrop", "reasoning_drop"),
        ("image_rescale", "image_rescale"),
        ("imageRescale", "image_rescale"),
        ("image_rescale_max_dim", "image_rescale_max_dim"),
        ("imageRescaleMaxDim", "image_rescale_max_dim"),
    ];

    let updates_obj = req
        .get("updates")
        .and_then(Value::as_object)
        .or_else(|| req.as_object());

    if let Some(updates_map) = updates_obj {
        for &(input_key, canonical_key) in KEY_ALIASES {
            if let Some(raw_val) = updates_map.get(input_key) {
                if let Some(val_str) = json_value_to_config_str(raw_val) {
                    if let Err(err) = config_store.set_key(&config_scope, canonical_key, &val_str) {
                        return json!({
                            "ok": false,
                            "error": format!("invalid_config_{canonical_key}: {err}")
                        });
                    }
                }
            }
        }
    }

    if let Some(forget_ids) = req.get("forgetFactIds").and_then(Value::as_array) {
        let ids: Vec<String> = forget_ids
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        if !ids.is_empty() {
            let folder = kite_ctx::env_facts::fold::EnvFactsStore::new(store.clone());
            if let Err(err) = folder.forget_facts(&repo_key, host, &ids) {
                return json!({ "ok": false, "error": format!("forget_facts_failed: {err}") });
            }
        }
    }

    if let Some(unforget_ids) = req.get("unforgetFactIds").and_then(Value::as_array) {
        let ids: Vec<String> = unforget_ids
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .collect();
        if !ids.is_empty() {
            let folder = kite_ctx::env_facts::fold::EnvFactsStore::new(store.clone());
            if let Err(err) = folder.unforget_facts(&repo_key, host, &ids) {
                return json!({ "ok": false, "error": format!("unforget_facts_failed: {err}") });
            }
        }
    }

    let restore_all = req
        .get("restoreAllTools")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let restore_list: Option<Vec<String>> = req
        .get("restoreTools")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        });
    if restore_all || restore_list.as_ref().is_some_and(|v| !v.is_empty()) {
        let prune_store = kite_ctx::tool_prune::evidence::ToolPruneStore::new(store.clone());
        let targets: Vec<(String, String)> = if restore_all {
            prune_store
                .list_applied(&repo_key, "kite-dispatch", role)
                .unwrap_or_default()
                .into_iter()
                .map(|row| (row.target_path, row.item_name))
                .collect()
        } else {
            restore_list
                .unwrap_or_default()
                .into_iter()
                .map(|name| (String::new(), name))
                .collect()
        };
        let now = kite_ctx::now_unix_secs();
        for (target_path, tool_name) in targets {
            if let Err(err) = prune_store.mark_kept(
                &repo_key,
                "kite-dispatch",
                role,
                &target_path,
                &tool_name,
                now,
            ) {
                return json!({ "ok": false, "error": format!("restore_tool_failed: {err}") });
            }
        }
    }

    if req
        .get("resetEnvelope")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        if let Err(err) = store.with_conn(|conn| {
            conn.execute(
                "DELETE FROM repo_envelopes WHERE repo_key = ?1",
                [&repo_key],
            )?;
            Ok(())
        }) {
            return json!({ "ok": false, "error": format!("reset_envelope_failed: {err}") });
        }
    }

    schedule_context_monitor_updated();
    build_economy_config_payload(&engine, &repo_key, host, role)
}

#[tauri::command]
pub async fn get_ctx_economy_config(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || get_ctx_economy_config_sync(request))
        .await
        .unwrap_or_else(|err| {
            json!({
                "ok": false,
                "error": format!("get_ctx_economy_config_join_failed: {err}")
            })
        })
}

#[tauri::command]
pub async fn set_ctx_economy_config(request: Option<Value>) -> Value {
    tauri::async_runtime::spawn_blocking(move || set_ctx_economy_config_sync(request))
        .await
        .unwrap_or_else(|err| {
            json!({
                "ok": false,
                "error": format!("set_ctx_economy_config_join_failed: {err}")
            })
        })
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
}
