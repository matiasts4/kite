use std::sync::atomic::{AtomicU32, Ordering};
use serde_json::{json, Value};

use crate::core_wire::ChannelAttachMode;

pub(crate) struct AsyncRpcCompletion {
    pub(crate) id: Value,
    pub(crate) channel_binding: Option<(u32, String, ChannelAttachMode)>,
    pub(crate) result: Result<Value, String>,
}

pub(crate) fn execute_session_create_rpc(
    params: Option<Value>,
    next_channel_id: &AtomicU32,
) -> Result<(Value, u32, String), String> {
    let p = params.unwrap_or_else(|| json!({}));
    let session_id = p
        .get("sessionId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let effective_id = if session_id.is_empty() {
        format!("term-{}", uuid::Uuid::new_v4())
    } else {
        session_id
    };

    let mut start_payload = p.clone();
    start_payload["sessionId"] = json!(effective_id);

    let res = crate::terminal::start_terminal_local_sync(start_payload);
    if res.get("error").is_some() {
        return Err(res["error"]
            .as_str()
            .unwrap_or("Failed to start terminal")
            .to_string());
    }

    let channel_id = next_channel_id.fetch_add(1, Ordering::SeqCst);
    let root_pid = res.get("rootPid").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let spawned_at = res
        .get("spawnedAtUnixMs")
        .and_then(|v| v.as_i64())
        .unwrap_or_else(|| {
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis() as i64
        });

    let value = json!({
        "sessionId": effective_id,
        "channelId": channel_id,
        "rootPid": root_pid,
        "spawnedAtUnixMs": spawned_at,
        "effectiveEngine": res.get("effectiveEngine").cloned().unwrap_or(serde_json::Value::Null),
        "fallbackShell": res.get("fallbackShell").cloned().unwrap_or(serde_json::Value::Bool(false)),
    });
    Ok((value, channel_id, effective_id))
}

pub(crate) fn execute_session_attach_rpc(
    params: Option<Value>,
    next_channel_id: &AtomicU32,
) -> Result<(Value, u32, String), String> {
    let p = params.unwrap_or_else(|| json!({}));
    let session_id = p
        .get("sessionId")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let mut combined = crate::terminal::attach_terminal_local_sync(p);
    let channel_id = next_channel_id.fetch_add(1, Ordering::SeqCst);
    combined["channelId"] = json!(channel_id);
    Ok((combined, channel_id, session_id))
}

pub(crate) fn spawn_async_session_rpc(
    method: &str,
    id: Value,
    params: Option<Value>,
    next_channel_id: &'static AtomicU32,
    tx: tokio::sync::mpsc::UnboundedSender<AsyncRpcCompletion>,
) {
    let is_create = method == "session.create";
    tokio::task::spawn_blocking(move || {
        let outcome = if is_create {
            execute_session_create_rpc(params, next_channel_id)
        } else {
            execute_session_attach_rpc(params, next_channel_id)
        };
        let completion = match outcome {
            Ok((value, ch_id, sid)) => AsyncRpcCompletion {
                id,
                channel_binding: Some((ch_id, sid, ChannelAttachMode::SnapshotBin)),
                result: Ok(value),
            },
            Err(err_msg) => AsyncRpcCompletion {
                id,
                channel_binding: None,
                result: Err(err_msg),
            },
        };
        let _ = tx.send(completion);
    });
}

