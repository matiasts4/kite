use crate::remote::auth::{host_name, now_unix_ms, PairedDeviceInfo};
use crate::remote::events::{thread_summary_snapshot, RemoteEventBus};
use crate::remote::notify::{global_ntfy_store, send_ntfy_notice};
use crate::remote::push::{
    build_zero_content_notice, global_active_viewers, global_push_store, global_vapid_keys,
    send_web_push_notice, PushSubscription,
};
use crate::remote::rpc::{
    blocking, opt_str, req_str, RpcContext, RpcDesktopPolicy, RpcError, RpcMethodSpec,
    RpcScopeRequirement,
};
use serde_json::{json, Value};
use std::sync::Arc;

pub const PUSH_QUOTA_RPC_REGISTRY: &[RpcMethodSpec] = &[
    RpcMethodSpec { method: "push.vapid_key", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "push.subscribe", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "push.unsubscribe", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "push.status", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "push.test", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "push.focus_thread", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "notify.config.get", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "notify.config.set", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Admin },
    RpcMethodSpec { method: "notify.test", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Steer },
    RpcMethodSpec { method: "quota.snapshot", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
    RpcMethodSpec { method: "quota.refresh", desktop_policy: RpcDesktopPolicy::DesktopAllowed, required_scope: RpcScopeRequirement::Observe },
];

pub fn find_push_quota_rpc_spec(method: &str) -> Option<&'static RpcMethodSpec> {
    PUSH_QUOTA_RPC_REGISTRY
        .iter()
        .find(|spec| spec.method == method)
}

pub fn tone_for_usage_percent(usage_percent: f64, is_exhausted: bool) -> &'static str {
    if is_exhausted || usage_percent >= 95.0 {
        "danger"
    } else if usage_percent >= 80.0 {
        "warning"
    } else {
        "ok"
    }
}

pub fn normalize_quota_snapshot_for_mobile(raw: &Value, cached_at_ms: i64) -> Value {
    let mut providers = Vec::new();
    let mut warning_count = 0usize;
    let mut danger_count = 0usize;
    let mut latest_updated_ms = 0i64;

    if let Some(obj) = raw.as_object() {
        let mut keys: Vec<&String> = obj.keys().collect();
        keys.sort();
        for key in keys {
            let Some(entry) = obj.get(key) else {
                continue;
            };
            let provider_id = entry
                .get("providerId")
                .and_then(Value::as_str)
                .unwrap_or(key.as_str());
            let display_name = entry
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or(provider_id);
            let is_available = entry
                .get("isAvailable")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let is_auth = entry
                .get("isAuth")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let usage_percent = entry
                .get("primaryUsagePercent")
                .and_then(Value::as_f64)
                .unwrap_or(0.0)
                .clamp(0.0, 100.0);
            let remaining_percent = entry
                .get("primaryRemainingPercent")
                .and_then(Value::as_f64)
                .unwrap_or((100.0 - usage_percent).max(0.0))
                .clamp(0.0, 100.0);
            let last_updated_ms = entry
                .get("lastUpdatedMs")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if last_updated_ms > latest_updated_ms {
                latest_updated_ms = last_updated_ms;
            }

            let mut any_exhausted = false;
            let windows: Vec<Value> = entry
                .get("windows")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .map(|w| {
                            let w_usage = w
                                .get("usagePercent")
                                .and_then(Value::as_f64)
                                .unwrap_or(0.0)
                                .clamp(0.0, 100.0);
                            let w_exhausted = w
                                .get("isExhausted")
                                .and_then(Value::as_bool)
                                .unwrap_or(false);
                            if w_exhausted {
                                any_exhausted = true;
                            }
                            let w_tone = tone_for_usage_percent(w_usage, w_exhausted);
                            let w_name = w.get("name").and_then(Value::as_str).unwrap_or("Window");
                            let w_remaining_pct = (100.0 - w_usage).clamp(0.0, 100.0);
                            json!({
                                "name": w_name,
                                "windowName": w_name,
                                "usagePercent": w_usage,
                                "usedPercent": w_usage,
                                "remainingFraction": w.get("remainingFraction").and_then(Value::as_f64).unwrap_or(w_remaining_pct / 100.0),
                                "remainingPercent": w_remaining_pct,
                                "resetsAt": w.get("resetsAt").cloned().unwrap_or(Value::Null),
                                "timeUntilResetMs": w.get("timeUntilResetMs").cloned().unwrap_or(Value::Null),
                                "isExhausted": w_exhausted,
                                "tone": w_tone,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            let tone = tone_for_usage_percent(usage_percent, any_exhausted);
            if is_available && is_auth {
                match tone {
                    "danger" => danger_count += 1,
                    "warning" => warning_count += 1,
                    _ => {}
                }
            }

            providers.push(json!({
                "providerId": provider_id,
                "displayName": display_name,
                "isAvailable": is_available,
                "isAuth": is_auth,
                "primaryUsagePercent": usage_percent,
                "primaryUsedPercent": usage_percent,
                "primaryRemainingPercent": remaining_percent,
                "primaryResetAt": entry.get("primaryResetAt").cloned().unwrap_or(Value::Null),
                "timeUntilResetMs": entry.get("timeUntilResetMs").cloned().unwrap_or(Value::Null),
                "lastUpdatedMs": last_updated_ms,
                "error": entry.get("error").cloned().unwrap_or(Value::Null),
                "tone": tone,
                "windows": windows,
            }));
        }
    }

    let effective_cached_ms = if latest_updated_ms > 0 {
        latest_updated_ms
    } else {
        cached_at_ms
    };

    json!({
        "cachedAtMs": effective_cached_ms,
        "fetchedAtMs": effective_cached_ms,
        "cached": true,
        "providers": providers,
        "summary": {
            "total": providers.len(),
            "warningCount": warning_count,
            "dangerCount": danger_count,
        }
    })
}

pub async fn handle_push_quota_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "push.vapid_key" => handle_vapid_key(),
        "push.subscribe" => handle_push_subscribe(&params),
        "push.unsubscribe" => handle_push_unsubscribe(&params),
        "push.status" => handle_push_status(),
        "push.test" => handle_push_test().await,
        "push.focus_thread" => {
            let tid = opt_str(&params, "threadId");
            global_active_viewers().set_focused_thread(&ctx.device_id, tid.as_deref(), now_unix_ms());
            Ok(json!({ "ok": true, "threadId": tid }))
        }
        "notify.config.get" => Ok(json!(global_ntfy_store().get_public_status())),
        "notify.config.set" => handle_notify_config_set(&params),
        "notify.test" => handle_notify_test().await,
        "quota.snapshot" => {
            let raw = crate::quota::service::get_subscription_quotas(None, Some(false)).await;
            Ok(normalize_quota_snapshot_for_mobile(&raw, now_unix_ms()))
        }
        "quota.refresh" => {
            let raw = crate::quota::service::get_subscription_quotas(None, Some(true)).await;
            let mut normalized = normalize_quota_snapshot_for_mobile(&raw, now_unix_ms());
            if let Some(obj) = normalized.as_object_mut() {
                obj.insert("cached".to_string(), json!(false));
            }
            Ok(normalized)
        }
        _ => Err(RpcError::new("method_not_found", format!("Unknown method '{method}'."))),
    }
}

fn handle_vapid_key() -> Result<Value, RpcError> {
    let key = global_vapid_keys().map_err(RpcError::internal)?;
    Ok(json!({ "publicKey": key.public_key_b64url }))
}

fn handle_push_subscribe(params: &Value) -> Result<Value, RpcError> {
    let sub = PushSubscription {
        endpoint: req_str(params, "endpoint")?,
        p256dh: req_str(params, "p256dh")?,
        auth: req_str(params, "auth")?,
        device_name: opt_str(params, "deviceName").unwrap_or_else(|| "Mobile Device".to_string()),
        created_at_ms: now_unix_ms(),
    };
    let count = global_push_store().upsert(sub).map_err(RpcError::invalid_params)?;
    Ok(json!({ "ok": true, "subscriptionCount": count }))
}

fn handle_push_unsubscribe(params: &Value) -> Result<Value, RpcError> {
    let endpoint = req_str(params, "endpoint")?;
    let removed = global_push_store().unsubscribe(&endpoint).map_err(RpcError::internal)?;
    Ok(json!({ "ok": true, "removed": removed }))
}

fn handle_push_status() -> Result<Value, RpcError> {
    let key = global_vapid_keys().map_err(RpcError::internal)?;
    Ok(json!({ "subscriptionCount": global_push_store().count(), "vapidPublicKey": key.public_key_b64url }))
}

async fn handle_push_test() -> Result<Value, RpcError> {
    let notice = build_zero_content_notice("test", &host_name(), "Kite Push Test", "test", None);
    Ok(json!(send_web_push_notice(&notice, true).await.map_err(RpcError::internal)?))
}

fn handle_notify_config_set(params: &Value) -> Result<Value, RpcError> {
    let status = global_ntfy_store()
        .update_config(
            params.get("enabled").and_then(Value::as_bool),
            params.get("topicUrl").and_then(Value::as_str).map(str::to_string),
            params.get("accessToken").and_then(Value::as_str).map(str::to_string),
            params.get("clearToken").and_then(Value::as_bool).unwrap_or(false),
            params.get("includeClickUrl").and_then(Value::as_bool),
            params.get("clickBaseUrl").map(|v| v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)),
        )
        .map_err(RpcError::invalid_params)?;
    Ok(json!(status))
}

async fn handle_notify_test() -> Result<Value, RpcError> {
    let notice = build_zero_content_notice("test", &host_name(), "Kite ntfy Test", "test", None);
    Ok(json!(send_ntfy_notice(&notice, true).await.map_err(RpcError::internal)?))
}

pub fn build_oob_notice_for_event(
    event: &str,
    thread_id: Option<&str>,
    payload: &Value,
) -> Option<crate::remote::push::ZeroContentPushNotice> {
    let tid = thread_id
        .or_else(|| payload.get("threadId").and_then(Value::as_str))
        .unwrap_or("")
        .trim();
    let title = payload
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Kite Thread");
    let machine = host_name();

    match event {
        "thread.approval_required" => {
            if tid.is_empty() {
                return None;
            }
            let approval_id = payload
                .get("approval")
                .and_then(|a| a.get("id").or_else(|| a.get("requestId")))
                .and_then(Value::as_str);
            Some(build_zero_content_notice("needs_you", &machine, title, tid, approval_id))
        }
        "thread.finished" => {
            if tid.is_empty() {
                return None;
            }
            let raw_status = payload
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("finished");
            let state = if raw_status.eq_ignore_ascii_case("error")
                || raw_status.eq_ignore_ascii_case("failed")
            {
                "failed"
            } else {
                "finished"
            };
            Some(build_zero_content_notice(state, &machine, title, tid, None))
        }
        "agent_items_changed" | "agent.items_updated" => {
            let needs_you = payload
                .get("needsYouCount")
                .or_else(|| payload.get("pendingCount"))
                .and_then(Value::as_u64)
                .unwrap_or(0)
                > 0
                || payload.get("needsYou").and_then(Value::as_bool).unwrap_or(false);
            if !needs_you {
                return None;
            }
            let scope_id = if !tid.is_empty() {
                tid
            } else {
                payload
                    .get("itemId")
                    .or_else(|| payload.get("agentId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("agent-items")
            };
            Some(build_zero_content_notice("needs_you", &machine, title, scope_id, None))
        }
        "campaign.needs_you" => {
            let scope_id = if !tid.is_empty() {
                tid
            } else {
                payload
                    .get("campaignId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("campaign")
            };
            Some(build_zero_content_notice("needs_you", &machine, title, scope_id, None))
        }
        "estop_changed" => {
            if payload.get("active").and_then(Value::as_bool) != Some(true) {
                return None;
            }
            Some(build_zero_content_notice("estop", &machine, "Kite ESTOP", "estop", None))
        }
        _ => None,
    }
}

pub fn dispatch_oob_push_for_event(event: &str, thread_id: Option<&str>, payload: &Value) {
    let Some(notice) = build_oob_notice_for_event(event, thread_id, payload) else {
        return;
    };

    if global_push_store().count() == 0 && !global_ntfy_store().get_config().enabled {
        return;
    }

    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async move {
            let _ = tokio::join!(
                send_web_push_notice(&notice, false),
                send_ntfy_notice(&notice, false),
            );
        });
    }
}

fn device_has_scope(device: &PairedDeviceInfo, required: &str) -> bool {
    device
        .scopes
        .iter()
        .any(|s| s.eq_ignore_ascii_case("admin") || s.eq_ignore_ascii_case(required))
}

fn forbidden_resp(required: &str, path: &str) -> (u16, &'static str, Value) {
    (
        403,
        "Forbidden",
        json!({
            "error": format!("Device lacks required '{required}' scope for '{path}'."),
            "code": "forbidden",
        }),
    )
}

fn rpc_result_to_http(res: Result<Value, RpcError>) -> (u16, &'static str, Value) {
    match res {
        Ok(val) => (200, "OK", val),
        Err(err) => {
            let status = match err.code.as_str() {
                "invalid_params" => (400, "Bad Request"),
                _ => (500, "Internal Server Error"),
            };
            (
                status.0,
                status.1,
                json!({ "error": err.message, "code": err.code }),
            )
        }
    }
}

fn parse_approval_decide_id(path: &str) -> Option<String> {
    let raw = path
        .strip_prefix("/api/v1/approvals/")?
        .strip_suffix("/decide")?
        .trim();
    if raw.is_empty() || raw.contains('/') || raw.contains('\\') {
        return None;
    }
    let decoded = crate::remote::auth::percent_decode(raw);
    let clean = decoded.trim();
    if clean.is_empty() || clean.contains('/') || clean.contains('\\') || clean.chars().any(char::is_control) {
        None
    } else {
        Some(clean.to_string())
    }
}

pub async fn try_handle_push_or_approval_http(
    method: &str,
    path: &str,
    body: &[u8],
    device: &PairedDeviceInfo,
    events: &Arc<RemoteEventBus>,
) -> Option<(u16, &'static str, Value)> {
    let parse_json = || {
        serde_json::from_slice::<Value>(body)
            .map_err(|_| (400u16, "Bad Request", json!({ "error": "Invalid JSON body." })))
    };
    match (method, path) {
        ("GET", "/api/v1/watch/digest") => {
            if !device_has_scope(device, "observe") { return Some(forbidden_resp("observe", path)); }
            Some(rpc_result_to_http(crate::remote::watch_digest::build_watch_digest(events).await))
        }
        ("GET", "/api/v1/push/vapid-key") => {
            if !device_has_scope(device, "observe") { return Some(forbidden_resp("observe", path)); }
            Some(rpc_result_to_http(handle_vapid_key()))
        }
        ("POST", "/api/v1/push/subscribe") => {
            if !device_has_scope(device, "observe") { return Some(forbidden_resp("observe", path)); }
            Some(match parse_json() { Ok(p) => rpc_result_to_http(handle_push_subscribe(&p)), Err(r) => r })
        }
        ("POST", "/api/v1/push/unsubscribe") => {
            if !device_has_scope(device, "observe") { return Some(forbidden_resp("observe", path)); }
            Some(match parse_json() { Ok(p) => rpc_result_to_http(handle_push_unsubscribe(&p)), Err(r) => r })
        }
        ("POST", "/api/v1/push/test") => {
            if !device_has_scope(device, "steer") { return Some(forbidden_resp("steer", path)); }
            Some(rpc_result_to_http(handle_push_test().await))
        }
        ("GET", "/api/v1/notify/config") => {
            if !device_has_scope(device, "observe") { return Some(forbidden_resp("observe", path)); }
            Some((200, "OK", json!(global_ntfy_store().get_public_status())))
        }
        ("POST", "/api/v1/notify/config") => {
            if !device_has_scope(device, "admin") { return Some(forbidden_resp("admin", path)); }
            Some(match parse_json() { Ok(p) => rpc_result_to_http(handle_notify_config_set(&p)), Err(r) => r })
        }
        ("POST", "/api/v1/notify/test") => {
            if !device_has_scope(device, "steer") { return Some(forbidden_resp("steer", path)); }
            Some(rpc_result_to_http(handle_notify_test().await))
        }
        ("POST", p) => {
            let approval_id = parse_approval_decide_id(p)?;
            if !device_has_scope(device, "approve") { return Some(forbidden_resp("approve", path)); }
            let mut params = match parse_json() { Ok(v) => v, Err(r) => return Some(r) };
            let tid = match req_str(&params, "threadId") { Ok(v) => v, Err(e) => return Some(rpc_result_to_http(Err(e))) };
            let decision = match req_str(&params, "decision") { Ok(v) => v, Err(e) => return Some(rpc_result_to_http(Err(e))) };
            if crate::chat::approval::parse_decision(&decision).is_none() {
                return Some((400, "Bad Request", json!({ "error": format!("Invalid approval decision '{decision}'.") })));
            }
            if let Some(body_id) = opt_str(&params, "approvalId").or_else(|| opt_str(&params, "requestId")) {
                if body_id != approval_id {
                    return Some((400, "Bad Request", json!({ "error": "Body approvalId/requestId does not match URL approval_id." })));
                }
            }
            params["requestId"] = json!(approval_id);
            let _updated = crate::chat_commands::respond_chat_approval(Some(params)).await;
            let tid_c = tid.clone();
            if let Ok(Some(summary)) = blocking(move || thread_summary_snapshot(&tid_c)).await {
                events.publish_thread_summary_updated(&tid, summary);
            }
            events.ensure_thread_watcher(tid.clone());
            Some((200, "OK", json!({ "ok": true, "approvalId": approval_id, "threadId": tid, "decision": decision })))
        }
        _ => None,
    }
}
