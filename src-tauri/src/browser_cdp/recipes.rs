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

/// Checks whether a live DOM element's tag/name/role signature has drifted from the
/// captured `LocatorSpec` during a multi-step batch.
pub fn has_locator_drifted(
    expected_role: &str,
    expected_name: &str,
    live_tag: &str,
    live_name: &str,
    live_role: &str,
) -> bool {
    let exp_role = expected_role.trim().to_ascii_lowercase();
    let exp_name = expected_name.trim().to_ascii_lowercase();
    let l_tag = live_tag.trim().to_ascii_lowercase();
    let l_role = live_role.trim().to_ascii_lowercase();
    let l_name = live_name.trim().to_ascii_lowercase();

    if l_tag.is_empty() {
        return true;
    }
    if !exp_name.is_empty() && !l_name.is_empty() && l_name != exp_name && !l_name.contains(&exp_name) && !exp_name.contains(&l_name) {
        return true;
    }
    if !exp_role.is_empty() && !l_role.is_empty() && l_role != exp_role {
        return true;
    }
    false
}

/// Runs a batched multi-step action sequence in one round-trip, stopping immediately
/// on user takeover, sensitive page transition, or unrecoverable failure.
#[allow(clippy::too_many_arguments)]
pub async fn execute_batch(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    steps: &[Value],
    include_final_snapshot: bool,
    auto_save_intent: Option<&str>,
    quiet_overlay: bool,
    agent: &str,
    provider: &str,
    model: &str,
    app: Option<&tauri::AppHandle>,
) -> Value {
    let mut results: Vec<Value> = Vec::with_capacity(steps.len());
    let mut captured_recipe_steps: Vec<BrowserActionStep> = Vec::with_capacity(steps.len());
    let mut healed_steps: Vec<usize> = Vec::new();
    let mut used_slots: HashSet<String> = HashSet::new();
    let total_steps = steps.len();

    for (idx, step) in steps.iter().enumerate() {
        let step_started = Instant::now();
        let label = step
            .get("op")
            .or_else(|| step.get("action"))
            .and_then(Value::as_str)
            .unwrap_or("step");
        let base_banner = format_step_overlay_label(surface_id, label, step);
        let banner_text = if total_steps > 1 {
            format!("{}/{} · {}", idx + 1, total_steps, base_banner)
        } else {
            base_banner.clone()
        };
        let target_summary = resolve_step_target_display_name(surface_id, step)
            .or_else(|| step.get("selector").and_then(Value::as_str).map(str::to_string))
            .or_else(|| step.get("ref").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        browser::set_browser_surface_agent_state(surface_id, true, Some(&banner_text));
        emit_browser_agent_step(
            app,
            surface_id,
            idx,
            total_steps,
            label,
            &banner_text,
            "running",
            0,
            &target_summary,
        );

        if quiet_overlay {
            let _ = call_cdp(
                webview,
                "Runtime.evaluate",
                json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                1500,
            )
            .await;
        } else if browser::is_surface_attached_visible(surface_id) {
            ensure_live_overlay_navigation_persistence(webview, surface_id).await;
        }

        let mut rec_step_opt =
            step_to_recipe_action(idx, surface_id, step, &mut used_slots, true);

        // Mid-batch @eN drift guard on steps > 0: verify the target signature against live DOM
        // and re-resolve via LocatorSpec if a DOM mutation shifted the ref.
        let mut active_step = step.clone();
        if idx > 0 {
            let has_ref = step.get("ref").or_else(|| step.get("refId")).and_then(Value::as_str).is_some();
            if has_ref {
                if let Some(ref rec_step) = rec_step_opt {
                    if let Some(ref css) = rec_step.primary_locator.css_fallback {
                        let check_expr = build_fused_actionability_and_box_script(css, false, false);
                        if let Ok(check_res) = call_cdp(
                            webview,
                            "Runtime.evaluate",
                            json!({ "expression": check_expr, "returnByValue": true }),
                            2000,
                        )
                        .await
                        {
                            let val = check_res.get("result").and_then(|r| r.get("value")).unwrap_or(&Value::Null);
                            let parsed = parse_actionability_result(val);
                            let drifted = parsed.reason.as_deref() == Some("element_not_found")
                                || has_locator_drifted(
                                    &rec_step.primary_locator.role,
                                    &rec_step.primary_locator.name,
                                    &parsed.tag,
                                    &parsed.name,
                                    &parsed.role,
                                );
                            if drifted {
                                let _ = capture_ax_snapshot(
                                    webview,
                                    surface_id,
                                    session_id,
                                    BrowserReadMode::Diff,
                                    false,
                                    agent,
                                    provider,
                                    model,
                                )
                                .await;
                                if let Some(obj) = active_step.as_object_mut() {
                                    obj.entry("locator".to_string()).or_insert_with(|| {
                                        serde_json::to_value(&rec_step.primary_locator).unwrap_or(Value::Null)
                                    });
                                }
                                healed_steps.push(idx);
                            }
                        }
                    }
                }
            }
        }

        let mut step_result = execute_single_step_with_overlay(
            webview,
            surface_id,
            &active_step,
            Some(&banner_text),
            quiet_overlay,
            app,
        )
        .await;
        if let Err(ref err) = step_result {
            if idx > 0 && is_recoverable_locator_err(err) {
                let _ = capture_ax_snapshot(
                    webview,
                    surface_id,
                    session_id,
                    BrowserReadMode::Diff,
                    false,
                    agent,
                    provider,
                    model,
                )
                .await;
                let mut retry_payload = step.clone();
                if let Some(ref mut rec_step) = rec_step_opt {
                    if let Some(obj) = retry_payload.as_object_mut() {
                        obj.entry("locator".to_string()).or_insert_with(|| {
                            serde_json::to_value(&rec_step.primary_locator).unwrap_or(Value::Null)
                        });
                    }
                } else if let Some(refreshed) =
                    step_to_recipe_action(idx, surface_id, step, &mut used_slots, true)
                {
                    rec_step_opt = Some(refreshed);
                }
                let retried = execute_single_step_with_overlay(
                    webview,
                    surface_id,
                    &retry_payload,
                    Some(&banner_text),
                    quiet_overlay,
                    app,
                )
                .await;
                if retried.is_ok() {
                    healed_steps.push(idx);
                }
                step_result = retried;
            }
        }

        if let Some(rec_step) = rec_step_opt.or_else(|| {
            step_to_recipe_action(idx, surface_id, step, &mut used_slots, true)
        }) {
            captured_recipe_steps.push(rec_step);
        }

        match step_result {
            Ok(mut res) => {
                if res.get("op").and_then(Value::as_str) == Some("extract") {
                    if let Some(val) = res.get("value").cloned() {
                        let url_now = browser::surface_url_of(surface_id).unwrap_or_default();
                        let (comp_val, ccr_h) = compress_browser_value_payload(
                            val,
                            "extract",
                            session_id,
                            agent,
                            provider,
                            model,
                            &extract_origin(&url_now),
                        );
                        if let Some(obj) = res.as_object_mut() {
                            obj.insert("value".to_string(), comp_val);
                            if let Some(h) = ccr_h {
                                obj.insert("ccrHash".to_string(), json!(h));
                            }
                        }
                    }
                }
                results.push(json!({ "index": idx, "result": res }));
                emit_browser_agent_step(
                    app,
                    surface_id,
                    idx,
                    total_steps,
                    label,
                    &banner_text,
                    "done",
                    step_started.elapsed().as_millis() as u64,
                    &target_summary,
                );
            }
            Err(err) => {
                emit_browser_agent_step(
                    app,
                    surface_id,
                    idx,
                    total_steps,
                    label,
                    &banner_text,
                    "error",
                    step_started.elapsed().as_millis() as u64,
                    &target_summary,
                );
                let _ = call_cdp(
                    webview,
                    "Runtime.evaluate",
                    json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                    1500,
                )
                .await;
                browser::set_browser_surface_agent_state(surface_id, false, None);
                let snap = if include_final_snapshot {
                    strip_nested_host_facts(
                        capture_ax_snapshot(
                            webview,
                            surface_id,
                            session_id,
                            BrowserReadMode::Diff,
                            false,
                            agent,
                            provider,
                            model,
                        )
                        .await
                        .ok(),
                    )
                } else {
                    None
                };
                let current_url = browser::surface_url_of(surface_id).unwrap_or_default();
                return json!({
                    "ok": false,
                    "surfaceId": surface_id,
                    "completedSteps": idx,
                    "totalSteps": steps.len(),
                    "failedStepIndex": idx,
                    "error": err,
                    "steps": results,
                    "healedSteps": healed_steps,
                    "snapshot": snap,
                    "hostFacts": build_tab_host_facts(surface_id, &current_url)
                });
            }
        }
    }

    if quiet_overlay {
        let _ = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
            1500,
        )
        .await;
    }
    browser::set_browser_surface_agent_state(surface_id, false, None);

    let mut saved_recipe_key: Option<String> = None;
    if let Some(intent) = auto_save_intent.map(str::trim).filter(|s| !s.is_empty()) {
        if captured_recipe_steps.len() >= 2 {
            let saved = save_recipe_for_surface(surface_id, intent, None, captured_recipe_steps);
            if saved.get("ok").and_then(Value::as_bool) == Some(true) {
                saved_recipe_key = saved
                    .get("recipeKey")
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
        }
    } else {
        saved_recipe_key = maybe_mine_implicit_recipe(surface_id, &captured_recipe_steps);
    }

    let snap = if include_final_snapshot {
        strip_nested_host_facts(
            capture_ax_snapshot(
                webview,
                surface_id,
                session_id,
                BrowserReadMode::Diff,
                false,
                agent,
                provider,
                model,
            )
            .await
            .ok(),
        )
    } else {
        None
    };

    let current_url = browser::surface_url_of(surface_id).unwrap_or_default();
    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
            session_id: session_id.to_string(),
            thread_id: None,
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
            origin: extract_origin(&current_url),
            op_kind: "batch".to_string(),
            raw_tokens: 0,
            delivered_tokens: 0,
            ..Default::default()
        });
    }

    json!({
        "ok": true,
        "surfaceId": surface_id,
        "completedSteps": steps.len(),
        "totalSteps": steps.len(),
        "steps": results,
        "healedSteps": healed_steps,
        "savedRecipeKey": saved_recipe_key,
        "snapshot": snap,
        "hostFacts": build_tab_host_facts(surface_id, &current_url)
    })
}

/// Executes a verified `BrowserRecipe` deterministically at ~0 LLM tokens with 2-strike
/// quarantine and structured self-healing diagnostics if a step fails.
#[allow(clippy::too_many_arguments)]
pub async fn replay_recipe_on_surface(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    intent: &str,
    params: &HashMap<String, String>,
    quiet_overlay: bool,
    agent: &str,
    provider: &str,
    model: &str,
    app: Option<&tauri::AppHandle>,
) -> Value {
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return json!({ "ok": false, "error": "kite-ctx store unavailable for recipe replay" });
    };

    let (url, _) = read_page_meta(webview).await;
    let effective_url = if url.is_empty() {
        browser::surface_url_of(surface_id).unwrap_or_default()
    } else {
        url
    };
    let origin = extract_origin(&effective_url);
    let route = canonicalize_route(&effective_url);

    let (structure_hash, landmark_keys) = {
        let map = ax_index_map().lock().unwrap();
        map.get(surface_id)
            .map(|idx| (idx.structure_hash.clone(), idx.landmark_keys.clone()))
            .unwrap_or_default()
    };

    let lookup = match engine.browser_recipes().resolve(
        &origin,
        &route,
        intent,
        &structure_hash,
        &landmark_keys,
    ) {
        Ok(r) => r,
        Err(err) => return json!({ "ok": false, "error": format!("recipe lookup failed: {err}") }),
    };

    let recipe = match lookup {
        RecipeLookupResult::Hit { recipe, .. } => recipe,
        RecipeLookupResult::Quarantined { recipe_key, reason } => {
            return json!({
                "ok": false,
                "status": "quarantined",
                "recipeKey": recipe_key,
                "reason": reason
            });
        }
        RecipeLookupResult::StructureMismatch {
            recipe_key,
            similarity,
            threshold,
        } => {
            return json!({
                "ok": false,
                "status": "structure_mismatch",
                "recipeKey": recipe_key,
                "similarity": similarity,
                "threshold": threshold
            });
        }
        RecipeLookupResult::Miss => {
            return json!({
                "ok": false,
                "status": "miss",
                "origin": origin,
                "route": route,
                "intent": intent
            });
        }
    };

    let resolved_steps = match engine
        .browser_recipes()
        .substitute_params(&recipe.steps, params)
    {
        Ok(steps) => steps,
        Err(err) => {
            return json!({
                "ok": false,
                "status": "param_error",
                "recipeKey": recipe.recipe_key,
                "error": format!("Recipe parameter substitution failed: {err}")
            });
        }
    };
    let step_count = resolved_steps.len();
    let mut healed_steps: Vec<usize> = Vec::new();

    let build_step_payload = |step: &BrowserActionStep, loc: &LocatorSpec| -> Value {
        let mut payload = json!({
            "op": step.action,
            "locator": loc,
        });
        if let Some(ref val) = step.value_or_param {
            payload["value"] = json!(val);
            match step.action.as_str() {
                "type" => {
                    payload["text"] = json!(val);
                }
                "assert_text" => {
                    payload["text"] = json!(val);
                    payload["expected"] = json!(val);
                }
                "assert_url" => {
                    payload["expected"] = json!(val);
                    payload["urlContains"] = json!(val);
                }
                "press" => {
                    payload["key"] = json!(val);
                }
                "wait_for" => {
                    payload["text"] = json!(val);
                }
                _ => {}
            }
        }
        if let Some(ref css) = loc.css_fallback {
            payload["selector"] = json!(css);
        }
        payload
    };

    for (idx, step) in resolved_steps.iter().enumerate() {
        let step_started = Instant::now();
        let base_replay_label = format_step_overlay_label(
            surface_id,
            &step.action,
            &json!({ "locator": &step.primary_locator }),
        );
        let replay_label = if step_count > 1 {
            format!("{}/{} · {}", idx + 1, step_count, base_replay_label)
        } else {
            base_replay_label
        };
        let target_summary = step.primary_locator.name.clone();
        browser::set_browser_surface_agent_state(
            surface_id,
            true,
            Some(&replay_label),
        );
        emit_browser_agent_step(
            app,
            surface_id,
            idx,
            step_count,
            &step.action,
            &replay_label,
            "running",
            0,
            &target_summary,
        );
        let mut candidates: Vec<&LocatorSpec> = Vec::with_capacity(1 + step.fallback_locators.len());
        candidates.push(&step.primary_locator);
        for fb in &step.fallback_locators {
            candidates.push(fb);
        }

        let mut last_err = String::new();
        let mut step_ok = false;
        let mut healed_loc: Option<LocatorSpec> = None;
        for (cand_idx, loc) in candidates.into_iter().enumerate() {
            let payload = build_step_payload(step, loc);
            match execute_single_step_with_overlay(
                webview,
                surface_id,
                &payload,
                Some(&replay_label),
                quiet_overlay,
                app,
            )
            .await
            {
                Ok(_) => {
                    step_ok = true;
                    if cand_idx > 0 {
                        healed_loc = Some(loc.clone());
                    }
                    break;
                }
                Err(err) => last_err = err,
            }
        }

        if !step_ok && is_recoverable_locator_err(&last_err) {
            let _ = capture_ax_snapshot(
                webview,
                surface_id,
                session_id,
                BrowserReadMode::Diff,
                false,
                agent,
                provider,
                model,
            )
            .await;
            let refreshed = {
                ax_index_map().lock().ok().and_then(|map| {
                    map.get(surface_id).and_then(|idx_map| {
                        resolve_locator_in_index(idx_map, None, Some(&step.primary_locator)).map(|r| {
                            LocatorSpec {
                                role: r.role.clone(),
                                name: r.name.clone(),
                                landmark: r.landmark.clone(),
                                stable_key: Some(r.stable_key.clone()),
                                css_fallback: r.css_fallback.clone(),
                            }
                        })
                    })
                })
            };
            if let Some(new_loc) = refreshed {
                let payload = build_step_payload(step, &new_loc);
                if execute_single_step_with_overlay(
                    webview,
                    surface_id,
                    &payload,
                    Some(&replay_label),
                    quiet_overlay,
                    app,
                )
                .await
                .is_ok()
                {
                    step_ok = true;
                    healed_loc = Some(new_loc);
                }
            }
        }

        if let Some(new_loc) = healed_loc {
            let (cur_sh, cur_lm) = {
                ax_index_map()
                    .lock()
                    .ok()
                    .and_then(|m| {
                        m.get(surface_id)
                            .map(|i| (i.structure_hash.clone(), i.landmark_keys.clone()))
                    })
                    .unwrap_or_default()
            };
            let _ = engine.browser_recipes().patch_step_and_heal(
                &recipe.recipe_key,
                step.step_index,
                new_loc,
                Some(cur_sh.as_str()).filter(|s| !s.is_empty()),
                if cur_lm.is_empty() { None } else { Some(&cur_lm) },
            );
            healed_steps.push(idx);
        }

        if !step_ok {
            emit_browser_agent_step(
                app,
                surface_id,
                idx,
                step_count,
                &step.action,
                &replay_label,
                "error",
                step_started.elapsed().as_millis() as u64,
                &target_summary,
            );
            browser::set_browser_surface_agent_state(surface_id, false, None);
            let quarantined = engine
                .browser_recipes()
                .record_failure(&recipe.recipe_key)
                .unwrap_or(false);
            let delta = strip_nested_host_facts(
                capture_ax_snapshot(
                    webview,
                    surface_id,
                    session_id,
                    BrowserReadMode::Diff,
                    false,
                    agent,
                    provider,
                    model,
                )
                .await
                .ok(),
            );
            return json!({
                "ok": false,
                "status": "needs_self_heal",
                "recipeKey": recipe.recipe_key,
                "failedStepIndex": idx,
                "failedStep": step,
                "error": last_err,
                "quarantined": quarantined,
                "healedSteps": healed_steps,
                "snapshot": delta
            });
        }
        emit_browser_agent_step(
            app,
            surface_id,
            idx,
            step_count,
            &step.action,
            &replay_label,
            "done",
            step_started.elapsed().as_millis() as u64,
            &target_summary,
        );
    }

    browser::set_browser_surface_agent_state(surface_id, false, None);
    let _ = engine.browser_recipes().record_success(&recipe.recipe_key);
    let estimated_saved = (step_count as usize).saturating_mul(2200).max(1500);
    let _ = engine.ledger().record(&LedgerEventInput {
        session_id: session_id.to_string(),
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        category: "browser".to_string(),
        command_or_tool: "browser:recipe_replay".to_string(),
        raw_tokens: estimated_saved,
        compressed_tokens: 0,
        cache_hit: true,
        overhead_ms: 1,
    });
    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
        session_id: session_id.to_string(),
        thread_id: None,
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        origin: origin.clone(),
        op_kind: "replay".to_string(),
        raw_tokens: estimated_saved,
        delivered_tokens: 0,
        is_recipe_replay: true,
        ..Default::default()
    });

    json!({
        "ok": true,
        "status": "replayed",
        "recipeKey": recipe.recipe_key,
        "intent": intent,
        "stepsExecuted": step_count,
        "healedSteps": healed_steps,
        "tokensSaved": estimated_saved,
        "hostFacts": build_tab_host_facts(surface_id, &effective_url)
    })
}

/// Saves a verified multi-step flow into `kite-ctx` `BrowserRecipeStore` for 0-token replay.
pub fn save_recipe_for_surface(
    surface_id: &str,
    intent: &str,
    route_pattern: Option<&str>,
    steps: Vec<BrowserActionStep>,
) -> Value {
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return json!({ "ok": false, "error": "kite-ctx store unavailable" });
    };
    let (url, structure_hash, landmark_keys) = {
        let map = ax_index_map().lock().unwrap();
        if let Some(idx) = map.get(surface_id) {
            (
                idx.url.clone(),
                idx.structure_hash.clone(),
                idx.landmark_keys.clone(),
            )
        } else {
            (
                browser::surface_url_of(surface_id).unwrap_or_default(),
                String::new(),
                Vec::new(),
            )
        }
    };
    let origin = extract_origin(&url);
    let canonical_route = canonicalize_route(&url);
    let pattern = route_pattern
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&canonical_route)
        .to_string();

    let recipe = BrowserRecipe {
        recipe_key: BrowserRecipeStore::make_recipe_key(&origin, &pattern, intent),
        origin,
        route_pattern: pattern,
        structure_hash,
        landmark_keys,
        intent: intent.to_string(),
        steps,
        success_count: 1,
        failure_count: 0,
        consecutive_failures: 0,
        quarantined: false,
        last_verified_at: 0,
        expires_at: 0,
        created_at: 0,
    };

    match engine.browser_recipes().upsert_recipe(recipe) {
        Ok(saved) => json!({
            "ok": true,
            "recipeKey": saved.recipe_key,
            "origin": saved.origin,
            "routePattern": saved.route_pattern,
            "intent": saved.intent,
            "steps": saved.steps.len()
        }),
        Err(err) => json!({ "ok": false, "error": format!("Failed to save recipe: {err}") }),
    }
}

