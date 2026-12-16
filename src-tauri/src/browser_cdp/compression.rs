#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use kite_ctx::browser_cache::{
    canonicalize_route, extract_origin, redact_sensitive_browser_text, AxNode, BrowserReadMode,
    BrowserSnapshotInput, BrowserSnapshotOutcome,
};
use kite_ctx::browser_recipes::{
    derive_param_slot_name, is_secret_locator, BrowserActionStep, BrowserRecipe,
    BrowserRecipeStore, LocatorSpec, RecipeLookupResult,
};
use kite_ctx::{
    compact_lossless, estimate_tokens, BrowserCostOpInput, ContentKind, ContextEngine,
    ContextScope, LedgerEventInput, SmartCrusher,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::browser;
use crate::browser_cdp_dom::{
    build_controlled_input_fallback_script, build_element_picker_script, build_find_in_page_script,
    build_fused_actionability_and_box_script, build_host_facts_receipt,
    build_live_agent_cursor_script, build_live_agent_lock_script,
    build_live_agent_persistence_script, build_live_agent_shield_passthrough_script,
    build_som_overlay_script, compute_downscale_factor, deep_query_center_script,
    deep_select_script, parse_actionability_result, parse_key_combo,
    reconcile_ax_with_dom_geometry, structured_extract_script, DomInteractiveRect, JsDialogState,
    SomBox, TabHostFacts, CLEAR_WEB_STORAGE_JS, HIDE_LIVE_AGENT_OVERLAY_FOR_CAPTURE_JS,
    REACT_SAFE_CLEAR_AND_FOCUS_JS, READ_PAGE_SELECTION_JS, READ_PERFORMANCE_TIMING_JS,
    READ_WEB_STORAGE_JS, REMOVE_ELEMENT_PICKER_JS, REMOVE_LIVE_AGENT_OVERLAY_JS,
    REMOVE_SOM_OVERLAY_JS, SCAN_INTERACTIVE_GEOMETRY_JS, SHOW_LIVE_AGENT_OVERLAY_AFTER_CAPTURE_JS,
};
use tauri::Emitter;
use crate::browser_discovery::{self, DiscoveredServer};
use crate::browser_policy::{
    self, cancel_pending_approval, enqueue_approval, evaluate_js_eval, evaluate_navigation_url,
    is_session_approved, load_policy_from_disk, scrub_headers, scrub_text_secrets, ApprovalKind,
    ApprovalResolution, PolicyDecision,
};
#[allow(unused_imports)]
use super::*;

pub(super) fn push_bounded_unique(vec: &mut Vec<String>, item: String, max_len: usize) {
    let trimmed = item.trim();
    if trimmed.is_empty() {
        return;
    }
    if !vec.iter().any(|existing| existing == trimmed) {
        if vec.len() >= max_len {
            vec.remove(0);
        }
        vec.push(trimmed.to_string());
    }
}

pub(super) fn read_origin_atlas(engine: &ContextEngine, origin: &str) -> Option<Value> {
    if origin.trim().is_empty() || origin == "local" {
        return None;
    }
    if let Ok(cache) = origin_atlas_cache().lock() {
        if let Some(state) = cache.get(origin) {
            return serde_json::to_value(state).ok();
        }
    }
    let key = format!("browser:origin:{origin}:atlas");
    let raw = engine
        .shared()
        .get(ContextScope::Project, "browser-atlas", &key, true)
        .ok()
        .flatten()?;
    let state = serde_json::from_str::<OriginAtlasState>(&raw).ok()?;
    if let Ok(mut cache) = origin_atlas_cache().lock() {
        cache.insert(origin.to_string(), state.clone());
    }
    serde_json::to_value(state).ok()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn update_origin_atlas(
    engine: &ContextEngine,
    origin: &str,
    canonical_route: &str,
    chrome_hash: Option<&str>,
    surface_id: &str,
    agent: &str,
    provider: &str,
    model: &str,
) {
    if origin.trim().is_empty() || origin == "local" {
        return;
    }
    let route_path = canonical_route
        .strip_prefix(origin)
        .filter(|s| !s.is_empty())
        .unwrap_or(canonical_route)
        .to_string();

    let net_errors: Vec<String> = telemetry_map()
        .lock()
        .ok()
        .and_then(|m| {
            m.get(surface_id).map(|st| {
                st.network
                    .iter()
                    .filter(|n| n.failed || n.status.is_some_and(|s| s >= 400))
                    .map(|n| format!("{} {} ({})", n.method, n.url.strip_prefix(origin).unwrap_or(&n.url), n.status.unwrap_or(0)))
                    .collect()
            })
        })
        .unwrap_or_default();

    let key = format!("browser:origin:{origin}:atlas");
    let mut state = origin_atlas_cache()
        .lock()
        .ok()
        .and_then(|m| m.get(origin).cloned())
        .or_else(|| {
            engine
                .shared()
                .get(ContextScope::Project, "browser-atlas", &key, true)
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<OriginAtlasState>(&raw).ok())
        })
        .unwrap_or_else(|| OriginAtlasState {
            origin: origin.to_string(),
            ..Default::default()
        });

    let before = state.clone();
    push_bounded_unique(&mut state.routes, route_path, 20);
    if let Some(ch) = chrome_hash {
        push_bounded_unique(&mut state.chrome_hashes, ch.to_string(), 8);
    }
    for ep in net_errors {
        push_bounded_unique(&mut state.error_endpoints, ep, 10);
    }
    if state == before {
        return;
    }

    if let Ok(mut cache) = origin_atlas_cache().lock() {
        cache.insert(origin.to_string(), state.clone());
    }
    if let Ok(serialized) = serde_json::to_string(&state) {
        let _ = engine.share_put_with_telemetry(
            ContextScope::Project,
            "browser-atlas",
            &key,
            &serialized,
            agent,
            provider,
            None,
            "browser-atlas",
            model,
        );
    }
}

pub(super) fn strip_nested_host_facts(snap: Option<Value>) -> Option<Value> {
    snap.map(|mut v| {
        if let Some(obj) = v.as_object_mut() {
            obj.remove("hostFacts");
        }
        v
    })
}

pub(super) fn compress_browser_value_payload(
    val: Value,
    kind_label: &str,
    session_id: &str,
    agent: &str,
    provider: &str,
    model: &str,
    origin: &str,
) -> (Value, Option<String>) {
    let serialized = match &val {
        Value::String(s) => s.clone(),
        _ => serde_json::to_string(&val).unwrap_or_default(),
    };
    if serialized.len() <= 1500 {
        return (val, None);
    }
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return (val, None);
    };
    let raw_tokens = estimate_tokens(&serialized);
    let preview: String = serialized.chars().take(240).collect();
    let ccr_hash = engine
        .ccr()
        .put(&serialized, &preview, &format!("browser_{kind_label}"), origin)
        .ok();

    let compressed_str = if !matches!(val, Value::String(_)) {
        SmartCrusher::default()
            .crush(&serialized, Some(engine.ccr()))
            .map(|c| c.output)
            .unwrap_or_else(|_| compact_lossless(&serialized, ContentKind::Json))
    } else {
        let folded = compact_lossless(&serialized, ContentKind::Text);
        if folded.chars().count() > 1200 {
            let head: String = folded.chars().take(750).collect();
            let tail: String = folded
                .chars()
                .rev()
                .take(250)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            let ccr_tag = ccr_hash
                .as_deref()
                .map(|h| format!("<<ccr:{h}>>"))
                .unwrap_or_default();
            format!("{head}\n... [truncated {} chars {ccr_tag}] ...\n{tail}", folded.chars().count().saturating_sub(1000))
        } else {
            folded
        }
    };

    let comp_tokens = estimate_tokens(&compressed_str);
    if comp_tokens >= raw_tokens && compressed_str.len() >= serialized.len() {
        return (val, ccr_hash);
    }

    let _ = engine.ledger().record(&LedgerEventInput {
        session_id: session_id.to_string(),
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        category: "browser".to_string(),
        command_or_tool: format!("browser:{kind_label}_crush"),
        raw_tokens,
        compressed_tokens: comp_tokens,
        cache_hit: false,
        overhead_ms: 1,
    });
    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
        session_id: session_id.to_string(),
        thread_id: None,
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        origin: origin.to_string(),
        op_kind: format!("{kind_label}_crush"),
        raw_tokens,
        delivered_tokens: comp_tokens,
        ..Default::default()
    });

    (Value::String(compressed_str), ccr_hash)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct LeanNetworkItem {
    method: String,
    status: Option<u16>,
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    resource_type: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    failed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_text: Option<String>,
}

pub(super) fn is_static_asset_type(resource_type: Option<&str>) -> bool {
    resource_type.is_some_and(|rt| {
        matches!(
            rt.to_ascii_lowercase().as_str(),
            "script" | "stylesheet" | "font" | "image" | "media" | "manifest" | "other"
        )
    })
}

pub(super) fn build_lean_network_payload(
    entries: &[NetworkEntry],
    include_headers: bool,
    only_errors: bool,
) -> Value {
    let filtered: Vec<&NetworkEntry> = if only_errors {
        entries
            .iter()
            .filter(|n| n.failed || n.status.is_some_and(|s| s >= 400))
            .collect()
    } else {
        entries.iter().collect()
    };

    if include_headers {
        return json!(filtered);
    }

    let mut items = Vec::new();
    let mut omitted_static = 0usize;
    for entry in filtered {
        let is_err = entry.failed || entry.status.is_some_and(|s| s >= 400);
        if !only_errors && !is_err && is_static_asset_type(entry.resource_type.as_deref()) {
            omitted_static += 1;
            continue;
        }
        items.push(LeanNetworkItem {
            method: entry.method.clone(),
            status: entry.status,
            url: entry.url.clone(),
            resource_type: entry.resource_type.clone(),
            failed: entry.failed,
            error_text: entry.error_text.clone(),
        });
    }
    json!({
        "entries": items,
        "omittedStaticAssets": omitted_static,
    })
}

pub(super) fn dedup_console_entries(entries: &[ConsoleEntry]) -> Value {
    let mut out: Vec<Value> = Vec::new();
    let mut index_by_key: HashMap<(String, String, Option<String>), usize> = HashMap::new();
    for entry in entries {
        let key = (
            entry.level.clone(),
            entry.text.clone(),
            entry.source.clone(),
        );
        if let Some(&idx) = index_by_key.get(&key) {
            if let Some(obj) = out[idx].as_object_mut() {
                let prev = obj.get("count").and_then(Value::as_u64).unwrap_or(1);
                obj.insert("count".to_string(), json!(prev + 1));
            }
        } else {
            index_by_key.insert(key, out.len());
            out.push(json!({
                "level": entry.level,
                "text": entry.text,
                "source": entry.source,
                "line": entry.line,
                "count": 1
            }));
        }
    }
    Value::Array(out)
}

/// Captures a snapshot via in-process CDP and compresses/diffs it through `kite-ctx`.
pub(super) fn record_telemetry_compression(
    kind: &str,
    session_id: &str,
    thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
    origin: &str,
    raw_tokens: usize,
    delivered_tokens: usize,
) {
    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        if raw_tokens > 0 && delivered_tokens < raw_tokens {
            let _ = engine.ledger().record(&LedgerEventInput {
                session_id: session_id.to_string(),
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                category: "browser".to_string(),
                command_or_tool: format!("browser:{kind}_crush"),
                raw_tokens,
                compressed_tokens: delivered_tokens,
                cache_hit: false,
                overhead_ms: 1,
            });
        }
        let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
            session_id: session_id.to_string(),
            thread_id: thread_id.map(str::to_string),
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
            origin: origin.to_string(),
            op_kind: kind.to_string(),
            raw_tokens,
            delivered_tokens,
            ..Default::default()
        });
    }
}

pub(super) fn format_telemetry_action_response(
    action: &str,
    surface_id: &str,
    raw_entries_json: &str,
    lean_payload: Value,
    origin: &str,
    deduplicated: bool,
    session_id: &str,
    thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    let raw_tokens = estimate_tokens(raw_entries_json);
    let lean_json = serde_json::to_string(&lean_payload).unwrap_or_default();
    let lean_tokens = estimate_tokens(&lean_json);
    let engine_opt = crate::context_monitor::shared_context_engine().ok();

    let raw_ccr_hash = if raw_entries_json.len() >= 512 && lean_json.len() < raw_entries_json.len() {
        engine_opt.as_ref().and_then(|eng| {
            let preview: String = raw_entries_json.chars().take(240).collect();
            eng.ccr()
                .put(raw_entries_json, &preview, &format!("browser_{action}_raw"), origin)
                .ok()
        })
    } else {
        None
    };

    if lean_json.len() >= 1024 {
        if let Some(ref eng) = engine_opt {
            if let Ok(crushed) = SmartCrusher::default().crush(&lean_json, Some(eng.ccr())) {
                if crushed.compressed_tokens < lean_tokens {
                    record_telemetry_compression(
                        action,
                        session_id,
                        thread_id,
                        agent,
                        provider,
                        model,
                        origin,
                        raw_tokens,
                        crushed.compressed_tokens,
                    );
                    return json!({
                        "ok": true,
                        "action": action,
                        "surfaceId": surface_id,
                        "compressed": true,
                        "stage": crushed.stage,
                        "ccrHash": crushed.ccr_hash.or(raw_ccr_hash),
                        "output": crushed.output
                    });
                }
            }
        }
    }

    record_telemetry_compression(
        action,
        session_id,
        thread_id,
        agent,
        provider,
        model,
        origin,
        raw_tokens,
        lean_tokens,
    );
    let mut resp = json!({
        "ok": true,
        "action": action,
        "surfaceId": surface_id,
        "compressed": lean_tokens < raw_tokens,
        "deduplicated": deduplicated,
        "data": lean_payload
    });
    if let (Some(h), Some(obj)) = (raw_ccr_hash, resp.as_object_mut()) {
        obj.insert("ccrHash".to_string(), json!(h));
    }
    resp
}

