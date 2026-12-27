//! Coordinates active context occupancy facts, throttled persistence, provider
//! compaction boundaries, and the idle prompt-cache compaction watcher.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use uuid::Uuid;

use crate::chat::normalize::{
    parse_claude_context_report, parse_claude_model_usage_window, parse_omp_context_report,
    ContextTokenEstimate, ContextUsageFacts, ContextUsageUsed, ContextUsageWindow,
    ThrottleDecision, TurnContextUsageThrottle, UsageReport,
};
use crate::chat::runtime::compaction_settings::current_compaction_settings;
pub use super::auto_compaction::{
    maybe_schedule_post_turn_auto_compaction, start_idle_compaction_watcher,
};
use crate::chat::runtime::prompt_cache_clock::idle_compaction_registry;
use crate::chat::runtime::state::{live_cv, live_turns};
use crate::chat::runtime::thread_compaction_ipc::{
    emit_thread_repaired_event, CompactionTrigger,
};
use crate::chat::thread_cache::invalidate_thread_projection_cache;
use crate::chat::threads::{touch, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::threads;

#[derive(Debug, Clone)]
struct ActiveCompactionRun {
    thread_id: String,
    divider_item_id: String,
    tokens_before: Option<u64>,
    observed_post_tokens: Option<u64>,
    observed_summary_output_tokens: Option<u64>,
    started_at_ms: i64,
    trigger: CompactionTrigger,
    native_boundary_finalized: bool,
    finalized_tokens_after: Option<u64>,
}

fn active_compaction_runs() -> &'static Mutex<HashMap<String, ActiveCompactionRun>> {
    static ACTIVE: OnceLock<Mutex<HashMap<String, ActiveCompactionRun>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn active_compaction_trigger_for_thread(thread_id: &str) -> Option<&'static str> {
    active_compaction_runs().lock().ok().and_then(|runs| {
        runs.values()
            .find(|r| r.thread_id == thread_id)
            .map(|r| match r.trigger {
                CompactionTrigger::Manual => "manual",
                CompactionTrigger::Idle => "idle",
                CompactionTrigger::Auto => "auto",
            })
    })
}

pub fn active_compaction_run_id_for_thread(thread_id: &str) -> Option<String> {
    active_compaction_runs().lock().ok().and_then(|runs| {
        runs.iter()
            .find(|(_, r)| r.thread_id == thread_id)
            .map(|(run_id, _)| run_id.clone())
    })
}

pub fn is_compaction_active_for_thread(thread_id: &str) -> bool {
    active_compaction_trigger_for_thread(thread_id).is_some()
}

pub(crate) fn read_thread_active_tokens(thread: &Value) -> Option<u64> {
    thread
        .get("contextUsage")
        .and_then(|v| serde_json::from_value::<ContextUsageFacts>(v.clone()).ok())
        .and_then(|f| f.active_used_tokens())
        .or_else(|| thread.pointer("/usage/contextUsedTokens").and_then(Value::as_u64))
        .or_else(|| thread.pointer("/usage/inputTokens").and_then(Value::as_u64))
        .filter(|&n| n > 0)
}

fn compaction_divider_label(trigger: CompactionTrigger, state: &str) -> &'static str {
    if state == "running" {
        return "Compacting context…";
    }
    if state == "failed" {
        return "Compaction failed";
    }
    match trigger {
        CompactionTrigger::Idle => "Compacted while idle",
        CompactionTrigger::Auto => "Auto-compacted",
        CompactionTrigger::Manual => "Context compacted",
    }
}

fn build_compaction_divider_item(
    item_id: &str,
    tokens_before: Option<u64>,
    tokens_after: Option<u64>,
    trigger: CompactionTrigger,
    state: &str,
    detail: Option<&str>,
    created_at_ms: i64,
) -> Value {
    json!({
        "id": item_id,
        "kind": "compaction",
        "text": compaction_divider_label(trigger, state),
        "streaming": state == "running",
        "createdAtUnixMs": created_at_ms,
        "compaction": {
            "tokensBefore": tokens_before,
            "tokensAfter": tokens_after,
            "mode": "native",
            "idle": matches!(trigger, CompactionTrigger::Idle),
            "auto": matches!(trigger, CompactionTrigger::Auto),
            "state": state,
            "detail": detail,
        }
    })
}

/// Registers an active native compaction turn and creates its initial shimmering
/// `CompactionDividerRow` item (`state: "running"`).
pub(crate) fn begin_compaction_run(
    thread_id: &str,
    run_id: &str,
    trigger: CompactionTrigger,
    thread: &Value,
) -> Value {
    let divider_item_id = format!("cmp-{}", Uuid::new_v4().simple());
    let tokens_before = read_thread_active_tokens(thread);
    let now = now_ms();
    if let Ok(mut runs) = active_compaction_runs().lock() {
        runs.insert(
            run_id.to_string(),
            ActiveCompactionRun {
                thread_id: thread_id.to_string(),
                divider_item_id: divider_item_id.clone(),
                tokens_before,
                observed_post_tokens: None,
                observed_summary_output_tokens: None,
                started_at_ms: now,
                trigger,
                native_boundary_finalized: false,
                finalized_tokens_after: None,
            },
        );
    }
    build_compaction_divider_item(
        &divider_item_id,
        tokens_before,
        None,
        trigger,
        "running",
        None,
        now,
    )
}

/// Applies compaction-turn metadata to `user_item`, tracks genuine human turns for
/// auto-compaction anti-thrash rules, and returns the initial running divider item when
/// `prompt` is a standalone compaction command.
pub(crate) fn prepare_turn_compaction(
    thread_id: &str,
    run_id: &str,
    prompt: &str,
    attachments: &[Value],
    is_internal_dispatch: bool,
    thread: &Value,
    user_item: &mut Value,
    user_item_meta: Option<&Value>,
) -> Option<Value> {
    let is_compaction_turn =
        attachments.is_empty() && super::compact_prompt::is_bare_compaction_command(prompt);
    if !is_compaction_turn {
        if !is_internal_dispatch {
            idle_compaction_registry().record_human_turn(thread_id);
        }
        return None;
    }
    user_item["internalCompaction"] = json!(true);
    let trigger = match user_item_meta
        .and_then(|m| m.get("compactionTrigger"))
        .and_then(Value::as_str)
    {
        Some("auto") => CompactionTrigger::Auto,
        Some("idle") => CompactionTrigger::Idle,
        _ => CompactionTrigger::Manual,
    };
    Some(begin_compaction_run(thread_id, run_id, trigger, thread))
}

/// Returns true when a compaction divider belongs to a background (`auto` or `idle`)
/// compaction turn rather than an explicit human `/compact` command.
pub(crate) fn is_background_compaction_divider(item: Option<&Value>) -> bool {
    item.is_some_and(|it| {
        it.pointer("/compaction/auto").and_then(Value::as_bool) == Some(true)
            || it.pointer("/compaction/idle").and_then(Value::as_bool) == Some(true)
    })
}

fn usage_throttle() -> &'static Mutex<TurnContextUsageThrottle> {
    static THROTTLE: OnceLock<Mutex<TurnContextUsageThrottle>> = OnceLock::new();
    THROTTLE.get_or_init(|| Mutex::new(TurnContextUsageThrottle::new()))
}

fn pending_live_facts() -> &'static Mutex<HashMap<String, ContextUsageFacts>> {
    static LIVE: OnceLock<Mutex<HashMap<String, ContextUsageFacts>>> = OnceLock::new();
    LIVE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn codex_compaction_before() -> &'static Mutex<HashMap<String, u64>> {
    static BEFORE: OnceLock<Mutex<HashMap<String, u64>>> = OnceLock::new();
    BEFORE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn emit_live_context_usage(run_id: &str, facts: &ContextUsageFacts) {
    let Ok(val) = serde_json::to_value(facts) else {
        return;
    };
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            run.events.push(json!({
                "kind": "contextUsage",
                "contextUsage": val,
            }));
        }
    }
    live_cv().notify_all();
}

fn merge_and_persist_thread_context(
    thread_id: &str,
    facts: &ContextUsageFacts,
    persist_disk: bool,
) -> Option<ContextUsageFacts> {
    let mut merged_out = None;
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            let existing = thread
                .get("contextUsage")
                .and_then(|v| serde_json::from_value::<ContextUsageFacts>(v.clone()).ok())
                .unwrap_or_default();
            let merged = existing.merge_newer(facts);
            if let Ok(val) = serde_json::to_value(&merged) {
                thread["contextUsage"] = val;
            }
            if let Some(used) = merged.active_used_tokens() {
                if let Some(obj) = thread.get_mut("usage").and_then(Value::as_object_mut) {
                    obj.insert("contextUsedTokens".to_string(), json!(used));
                }
            }
            if let Some(window) = merged.active_window_tokens() {
                if let Some(obj) = thread.get_mut("usage").and_then(Value::as_object_mut) {
                    obj.insert("contextWindowTokens".to_string(), json!(window));
                }
            }
            merged_out = Some(merged);
        }
    }
    if persist_disk {
        crate::persist::persist_thread_async(thread_id);
    }
    merged_out
}

/// Handles one normalized `UsageUpdated` turn event without conflating cumulative
/// billing totals (`billing_only`) with active context window occupancy.
pub fn record_usage_event(thread_id: &str, run_id: &str, usage: &UsageReport) {
    let compaction_active = is_compaction_active_for_thread(thread_id);
    let suppress_active_usage = usage.billing_only || compaction_active;
    if let Ok(value) = serde_json::to_value(usage) {
        crate::usage_ledger::capture_live_run_usage(run_id, &value);
        if !suppress_active_usage {
            super::pipeline::set_thread_field(thread_id, "usage", value);
        }
    }
    if compaction_active {
        if let Ok(mut runs) = active_compaction_runs().lock() {
            let entry = if runs.contains_key(run_id) {
                runs.get_mut(run_id)
            } else {
                runs.values_mut().find(|r| r.thread_id == thread_id)
            };
            if let Some(active) = entry {
                // Capture generated summary output_tokens even on `billing_only` result frames
                // so providers that omit a post-compaction usage_update still resolve an estimate.
                if usage.output_tokens > 0 {
                    active.observed_summary_output_tokens = Some(usage.output_tokens as u64);
                }
                if !usage.billing_only {
                    if let Some(used) = usage
                        .context_usage
                        .as_ref()
                        .and_then(ContextUsageFacts::active_used_tokens)
                        .filter(|&n| n > 0)
                    {
                        // Reject stale pre-compaction usage_update frames (>= 90% of pre-compaction
                        // occupancy) while capturing genuine shrunk post-compaction readings.
                        let is_shrunk = active
                            .tokens_before
                            .map_or(true, |before| used < before.saturating_mul(9) / 10);
                        if is_shrunk {
                            active.observed_post_tokens = Some(used);
                        }
                    }
                }
            }
        }
    }
    if suppress_active_usage {
        return;
    }
    let Some(facts) = usage.context_usage.as_ref() else {
        return;
    };
    let now = now_ms();
    let decision = usage_throttle()
        .lock()
        .unwrap()
        .record(thread_id, facts, now, false);
    match decision {
        ThrottleDecision::Unchanged => {}
        ThrottleDecision::Persist => {
            if let Ok(mut pending) = pending_live_facts().lock() {
                pending.remove(thread_id);
            }
            if let Some(merged) = merge_and_persist_thread_context(thread_id, facts, false) {
                emit_live_context_usage(run_id, &merged);
            }
        }
        ThrottleDecision::Hold => {
            if let Ok(mut pending) = pending_live_facts().lock() {
                let merged = pending
                    .get(thread_id)
                    .map(|prev| prev.merge_newer(facts))
                    .unwrap_or_else(|| facts.clone());
                emit_live_context_usage(run_id, &merged);
                pending.insert(thread_id.to_string(), merged);
            }
        }
    }
}

/// Records one-shot ACP result usage into the billing ledger without letting
/// cumulative turn totals overwrite an already-tracked active context reading.
pub fn record_oneshot_result_usage(thread_id: &str, run_id: &str, usage_val: &Value) {
    crate::usage_ledger::capture_live_run_usage(run_id, usage_val);
    {
        let mut live = live_turns().lock().unwrap();
        if let Some(run) = live.runs.get_mut(run_id) {
            run.events
                .push(json!({ "kind": "usage", "usage": usage_val.clone() }));
        }
    }
    live_cv().notify_all();
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items
        .iter_mut()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
    {
        let has_active_facts = thread
            .get("contextUsage")
            .and_then(|v| v.get("used"))
            .and_then(|u| u.get("kind"))
            .and_then(Value::as_str)
            .is_some_and(|k| k != "unknown");
        if !has_active_facts {
            thread["usage"] = usage_val.clone();
        }
    }
}

/// Updates active context occupancy right after compaction: stores a fresh `Estimate`
/// when `tokens_after` is known (`> 0`) so the ring displays live post-compaction usage
/// immediately, falling back to `unknown` only when the provider gave no post-token count.
pub fn set_thread_context_after_compaction(
    thread_id: &str,
    run_id: Option<&str>,
    tokens_after: Option<u64>,
    preserve_window: bool,
) {
    let Some(after) = tokens_after.filter(|&n| n > 0) else {
        mark_thread_context_unknown(thread_id, run_id, preserve_window);
        return;
    };
    let now = now_ms();
    usage_throttle().lock().unwrap().clear_turn(thread_id);
    if let Ok(mut pending) = pending_live_facts().lock() {
        pending.remove(thread_id);
    }
    let mut updated = None;
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            let window = if preserve_window {
                thread
                    .get("contextUsage")
                    .and_then(|v| v.get("window"))
                    .and_then(|w| serde_json::from_value::<ContextUsageWindow>(w.clone()).ok())
            } else {
                None
            };
            let facts = ContextUsageFacts {
                window,
                used: Some(ContextUsageUsed::Estimate {
                    usage: ContextTokenEstimate {
                        input_tokens: after,
                        ..Default::default()
                    },
                    captured_at: now,
                }),
            };
            if let Ok(val) = serde_json::to_value(&facts) {
                thread["contextUsage"] = val;
            }
            if let Some(obj) = thread.get_mut("usage").and_then(Value::as_object_mut) {
                obj.insert("contextUsedTokens".to_string(), json!(after));
            }
            updated = Some(facts);
        }
    }
    if let (Some(rid), Some(facts)) = (run_id, updated.as_ref()) {
        emit_live_context_usage(rid, facts);
    }
}

/// Marks active context occupancy as `unknown` (after compaction, `/clear`, or model switch).
pub fn mark_thread_context_unknown(
    thread_id: &str,
    run_id: Option<&str>,
    preserve_window: bool,
) {
    let now = now_ms();
    usage_throttle().lock().unwrap().clear_turn(thread_id);
    if let Ok(mut pending) = pending_live_facts().lock() {
        pending.remove(thread_id);
    }
    let mut updated = None;
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            let window = if preserve_window {
                thread
                    .get("contextUsage")
                    .and_then(|v| v.get("window"))
                    .and_then(|w| serde_json::from_value::<ContextUsageWindow>(w.clone()).ok())
            } else {
                None
            };
            let facts = ContextUsageFacts::unknown(now, window);
            if let Ok(val) = serde_json::to_value(&facts) {
                thread["contextUsage"] = val;
            }
            updated = Some(facts);
        }
    }
    if let (Some(rid), Some(facts)) = (run_id, updated.as_ref()) {
        emit_live_context_usage(rid, facts);
    }
}

/// Mutates a thread JSON value in place on `/clear`, `freshContext`, or provider switch.
pub fn reset_thread_context_value(
    thread: &mut Value,
    switched_provider: bool,
    fresh_context: bool,
) {
    let now = now_ms();
    let preserve_window = !switched_provider;
    let window = if preserve_window {
        thread
            .get("contextUsage")
            .and_then(|v| v.get("window"))
            .and_then(|w| serde_json::from_value::<ContextUsageWindow>(w.clone()).ok())
    } else {
        None
    };
    let facts = ContextUsageFacts::unknown(now, window);
    if let Ok(val) = serde_json::to_value(&facts) {
        thread["contextUsage"] = val;
    }
    if fresh_context {
        thread["compactionCheckpoint"] = Value::Null;
    }
    if let Some(id) = thread.get("id").and_then(Value::as_str) {
        usage_throttle().lock().unwrap().clear_turn(id);
        idle_compaction_registry().clear_thread(id);
    }
}

/// Emits or updates a structured editorial compaction divider row in the thread and live run.
pub fn emit_compaction_divider_item(
    thread_id: &str,
    run_id: Option<&str>,
    tokens_before: Option<u64>,
    tokens_after: Option<u64>,
    idle: bool,
    state: &str,
    detail: Option<&str>,
) {
    let trigger = if idle {
        CompactionTrigger::Idle
    } else {
        CompactionTrigger::Manual
    };
    upsert_compaction_divider_item(
        thread_id,
        run_id,
        None,
        tokens_before,
        tokens_after,
        trigger,
        state,
        detail,
    );
}

fn upsert_compaction_divider_item(
    thread_id: &str,
    run_id: Option<&str>,
    existing_item_id: Option<&str>,
    tokens_before: Option<u64>,
    tokens_after: Option<u64>,
    trigger: CompactionTrigger,
    state: &str,
    detail: Option<&str>,
) {
    let item_id = existing_item_id
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("cmp-{}", Uuid::new_v4().simple()));
    let item = build_compaction_divider_item(
        &item_id,
        tokens_before,
        tokens_after,
        trigger,
        state,
        detail,
        now_ms(),
    );
    if let Some(rid) = run_id {
        {
            let mut live = live_turns().lock().unwrap();
            if let Some(run) = live.runs.get_mut(rid) {
                run.events
                    .push(json!({ "kind": "upsert", "item": item.clone() }));
            }
        }
        live_cv().notify_all();
    }
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            upsert_item(thread, &item);
            touch(thread);
        }
    }
    invalidate_thread_projection_cache(thread_id);
    crate::persist::persist_thread_async(thread_id);
}

fn resolve_post_tokens_for_thread(
    thread_id: &str,
    tokens_before: Option<u64>,
    observed_post_tokens: Option<u64>,
    observed_summary_output_tokens: Option<u64>,
    started_at_ms: i64,
) -> (Option<u64>, &'static str) {
    let (provider, provider_session_id) = threads()
        .lock()
        .ok()
        .and_then(|store| {
            store
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .map(|t| {
                    let provider = t
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let sid = t
                        .get("providerSessionId")
                        .and_then(Value::as_str)
                        .map(ToString::to_string);
                    (provider, sid)
                })
        })
        .unwrap_or_default();
    super::compaction_post_tokens::resolve_native_post_compaction_tokens_with_source(
        &provider,
        provider_session_id.as_deref(),
        tokens_before,
        observed_post_tokens,
        observed_summary_output_tokens,
        started_at_ms,
    )
}

fn finalize_active_native_boundary(
    thread_id: &str,
    run_id: &str,
    tokens_before: Option<u64>,
    tokens_after: Option<u64>,
) {
    let matched = active_compaction_runs()
        .lock()
        .ok()
        .and_then(|mut runs| {
            runs.get_mut(run_id).map(|entry| {
                entry.native_boundary_finalized = true;
                (
                    entry.divider_item_id.clone(),
                    tokens_before.or(entry.tokens_before),
                    tokens_after.or(entry.observed_post_tokens),
                    entry.observed_summary_output_tokens,
                    entry.started_at_ms,
                    entry.trigger,
                )
            })
        });
    let resolved_after = if let Some((
        item_id,
        resolved_before,
        wire_after,
        summary_out,
        started_at_ms,
        trigger,
    )) = matched
    {
        let (effective_after, post_source) = resolve_post_tokens_for_thread(
            thread_id,
            resolved_before,
            wire_after,
            summary_out,
            started_at_ms,
        );
        if let Ok(mut runs) = active_compaction_runs().lock() {
            if let Some(entry) = runs.get_mut(run_id) {
                entry.finalized_tokens_after = effective_after;
            }
        }
        // Update contextUsage BEFORE upsert_compaction_divider_item so touch/invalidate/persist
        // commit both the new occupancy and the compacted divider atomically.
        set_thread_context_after_compaction(thread_id, Some(run_id), effective_after, true);
        upsert_compaction_divider_item(
            thread_id,
            Some(run_id),
            Some(&item_id),
            resolved_before,
            effective_after,
            trigger,
            "compacted",
            None,
        );
        super::compaction_audit::record_native_compacted(
            &item_id, thread_id, trigger, resolved_before, effective_after, post_source, started_at_ms,
        );
        effective_after
    } else {
        set_thread_context_after_compaction(thread_id, Some(run_id), tokens_after, true);
        upsert_compaction_divider_item(
            thread_id,
            Some(run_id),
            None,
            tokens_before,
            tokens_after,
            CompactionTrigger::Manual,
            "compacted",
            None,
        );
        let src = if tokens_after.is_some() { "wire" } else { "unknown" };
        super::compaction_audit::record_native_compacted(
            &format!("cmp-boundary-{run_id}"), thread_id, CompactionTrigger::Manual, tokens_before, tokens_after, src, 0,
        );
        tokens_after
    };
    idle_compaction_registry().record_compaction_completed(thread_id, resolved_after, now_ms());
}

/// Observes raw provider frames for cache clocks, model windows, and compaction boundaries.
pub fn observe_provider_frame(thread_id: &str, run_id: &str, frame: &Value) {
    let now = now_ms();
    // 1. Claude prompt cache clock + compact_boundary + modelUsage window + get_context_usage control report.
    idle_compaction_registry().observe_claude_frame(thread_id, frame, now);

    let frame_type = frame.get("type").and_then(Value::as_str).unwrap_or("");
    let subtype = frame.get("subtype").and_then(Value::as_str).unwrap_or("");
    if frame_type == "system" && subtype == "compact_boundary" {
        let meta = frame
            .get("compact_metadata")
            .or_else(|| frame.get("compactMetadata"));
        let before = meta
            .and_then(|m| m.get("pre_tokens").or_else(|| m.get("preTokens")))
            .and_then(Value::as_u64);
        let after = meta
            .and_then(|m| m.get("post_tokens").or_else(|| m.get("postTokens")))
            .and_then(Value::as_u64);
        finalize_active_native_boundary(thread_id, run_id, before, after);
        return;
    }
    if frame_type == "result" {
        if let Some(window) = parse_claude_model_usage_window(frame, None) {
            let facts = ContextUsageFacts {
                window: Some(ContextUsageWindow { tokens: window, captured_at: now }),
                used: None,
            };
            if let Some(merged) = merge_and_persist_thread_context(thread_id, &facts, false) {
                emit_live_context_usage(run_id, &merged);
            }
        }
    }
    if let Some(report) = parse_claude_context_report(frame, now) {
        let mut backfill_divider: Option<(String, Option<u64>, u64, CompactionTrigger)> = None;
        if let Some(ContextUsageUsed::Report(ref r)) = report.used {
            idle_compaction_registry()
                .set_auto_compact_disabled(thread_id, r.auto_compact_at_tokens.is_none());
            if r.used_tokens > 0 {
                if let Ok(mut runs) = active_compaction_runs().lock() {
                    let entry = if runs.contains_key(run_id) {
                        runs.get_mut(run_id)
                    } else {
                        runs.values_mut().find(|a| a.thread_id == thread_id)
                    };
                    if let Some(active) = entry {
                        active.observed_post_tokens = Some(r.used_tokens);
                        if active.native_boundary_finalized && active.finalized_tokens_after.is_none() {
                            active.finalized_tokens_after = Some(r.used_tokens);
                            backfill_divider = Some((
                                active.divider_item_id.clone(),
                                active.tokens_before,
                                r.used_tokens,
                                active.trigger,
                            ));
                        }
                    }
                }
            }
        }
        if let Some(merged) = merge_and_persist_thread_context(thread_id, &report, false) {
            emit_live_context_usage(run_id, &merged);
        }
        if let Some((item_id, tokens_before, post_tokens, trigger)) = backfill_divider {
            upsert_compaction_divider_item(
                thread_id,
                Some(run_id),
                Some(&item_id),
                tokens_before,
                Some(post_tokens),
                trigger,
                "compacted",
                None,
            );
            super::compaction_audit::record_native_compacted(
                &item_id, thread_id, trigger, tokens_before, Some(post_tokens), "claude_report", 0,
            );
            idle_compaction_registry().record_compaction_completed(
                thread_id,
                Some(post_tokens),
                now,
            );
        }
        return;
    }

    // 2. Codex compaction lifecycle (`item/started` -> `item/completed` contextCompaction or `thread/compacted`).
    if let Some(method) = frame.get("method").and_then(Value::as_str) {
        let item_type = frame
            .pointer("/params/item/type")
            .and_then(Value::as_str)
            .unwrap_or("");
        if method == "item/started" && item_type == "contextCompaction" {
            let current_used = threads()
                .lock()
                .unwrap()
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .and_then(|t| t.get("contextUsage"))
                .and_then(|v| serde_json::from_value::<ContextUsageFacts>(v.clone()).ok())
                .and_then(|f| f.active_used_tokens());
            if let Some(before) = current_used {
                codex_compaction_before()
                    .lock()
                    .unwrap()
                    .insert(thread_id.to_string(), before);
            }
        } else if method == "thread/compacted"
            || (method == "item/completed" && item_type == "contextCompaction")
        {
            let before = codex_compaction_before().lock().unwrap().remove(thread_id);
            finalize_active_native_boundary(thread_id, run_id, before, None);
        }
    }

    // 3. OMP `/context` text breakdown report.
    if let Some(text) = frame
        .pointer("/params/update/content/text")
        .and_then(Value::as_str)
    {
        if let Some(facts) = parse_omp_context_report(text, now) {
            if let Some(merged) = merge_and_persist_thread_context(thread_id, &facts, false) {
                emit_live_context_usage(run_id, &merged);
            }
        }
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct CompactionSettleOutcome { pub was_compaction: bool, pub needs_auto_fallback: bool, pub tokens_before_hint: Option<u64> }

/// Flushes throttled live context facts on turn settlement, finalizes active native
/// compaction runs, and arms idle compaction. Returns `true` when `run_id` was a compaction run.
pub fn on_turn_settled(thread_id: &str, run_id: &str, succeeded: bool, error_detail: Option<&str>) -> bool {
    on_turn_settled_with_handoff(thread_id, run_id, succeeded, error_detail, false).was_compaction
}

pub(crate) fn on_turn_settled_with_handoff(thread_id: &str, run_id: &str, succeeded: bool, error_detail: Option<&str>, defer_auto_fallback_to_caller: bool) -> CompactionSettleOutcome {
    let active_compact = active_compaction_runs()
        .lock()
        .ok()
        .and_then(|mut runs| runs.remove(run_id));
    if let Some(active) = active_compact {
        if let Ok(mut pending) = pending_live_facts().lock() {
            pending.remove(thread_id);
        }
        if succeeded {
            let (post_tokens, post_source) = resolve_post_tokens_for_thread(
                thread_id,
                active.tokens_before,
                active.observed_post_tokens,
                active.observed_summary_output_tokens,
                active.started_at_ms,
            );
            let should_backfill_finalized = active.native_boundary_finalized
                && active.finalized_tokens_after.is_none()
                && post_tokens.is_some();
            if !active.native_boundary_finalized || should_backfill_finalized {
                // Update contextUsage BEFORE upsert_compaction_divider_item so touch/invalidate/persist
                // write both the fresh post-compaction estimate and the divider atomically before
                // `chat-thread-repaired` triggers frontend reconciliation.
                set_thread_context_after_compaction(thread_id, Some(run_id), post_tokens, true);
                upsert_compaction_divider_item(
                    thread_id,
                    Some(run_id),
                    Some(&active.divider_item_id),
                    active.tokens_before,
                    post_tokens,
                    active.trigger,
                    "compacted",
                    None,
                );
                super::compaction_audit::record_native_compacted(
                    &active.divider_item_id, thread_id, active.trigger, active.tokens_before, post_tokens, post_source, active.started_at_ms,
                );
                idle_compaction_registry()
                    .record_compaction_completed(thread_id, post_tokens, now_ms());
            }
            let rev = threads()
                .lock()
                .ok()
                .and_then(|store| {
                    store
                        .iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                        .and_then(|t| t.get("revision").and_then(Value::as_str))
                        .map(ToString::to_string)
                })
                .unwrap_or_default();
            invalidate_thread_projection_cache(thread_id);
            emit_thread_repaired_event(thread_id, &rev, "compacted");
        } else {
            upsert_compaction_divider_item(
                thread_id,
                Some(run_id),
                Some(&active.divider_item_id),
                active.tokens_before,
                None,
                active.trigger,
                "failed",
                error_detail,
            );
            super::compaction_audit::record_native_failed(
                &active.divider_item_id, thread_id, active.trigger, active.tokens_before, active.started_at_ms, error_detail,
            );
            idle_compaction_registry().clear_auto_compaction_in_flight(thread_id);
            if matches!(active.trigger, CompactionTrigger::Auto) {
                if defer_auto_fallback_to_caller {
                    return CompactionSettleOutcome {
                        was_compaction: true,
                        needs_auto_fallback: true,
                        tokens_before_hint: active.tokens_before,
                    };
                }
                super::compaction_queue::spawn_delayed_auto_fallback(
                    thread_id.to_string(),
                    active.tokens_before,
                );
            }
        }
        return CompactionSettleOutcome {
            was_compaction: true,
            needs_auto_fallback: false,
            tokens_before_hint: active.tokens_before,
        };
    }

    if let Ok(mut pending) = pending_live_facts().lock() {
        if let Some(facts) = pending.remove(thread_id) {
            let _ = usage_throttle()
                .lock()
                .unwrap()
                .record(thread_id, &facts, now_ms(), true);
            if let Some(merged) = merge_and_persist_thread_context(thread_id, &facts, false) {
                emit_live_context_usage(run_id, &merged);
            }
        }
    }
    if succeeded {
        idle_compaction_registry().mark_turn_completed(thread_id, run_id);
        let (provider, context_tokens) = {
            let store = threads().lock().unwrap();
            store
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .map(|t| {
                    let prov = t
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let used = read_thread_active_tokens(t).unwrap_or(0);
                    (prov, used)
                })
                .unwrap_or_default()
        };
        if !provider.is_empty() {
            idle_compaction_registry().observe_thread_activity(
                thread_id,
                &provider,
                context_tokens,
                now_ms(),
            );
        }
    } else {
        idle_compaction_registry().mark_turn_started(thread_id);
    }
    CompactionSettleOutcome::default()
}

/// Tags a Claude `result` JSON frame with `billingOnly: true` when it carries cumulative
/// turn `usage` so `usage_ledger` records billing without overwriting active context occupancy.
pub fn tag_claude_result_activity(raw: &str, value: &Value) -> String {
    if value.get("usage").is_none() {
        return raw.to_string();
    }
    let mut tagged = value.clone();
    if let Some(obj) = tagged.as_object_mut() {
        obj.insert("billingOnly".to_string(), json!(true));
    }
    tagged.to_string()
}

/// Returns the Claude control request payload to enable native background compaction when configured.
pub fn claude_background_compaction_request() -> Option<Value> {
    current_compaction_settings()
        .background_compaction_enabled
        .then(|| json!({ "subtype": "apply_flag_settings", "settings": { "precomputeCompactionEnabled": true } }))
}

#[cfg(test)]
#[path = "context_pipeline_tests.rs"]
mod tests;
