use serde_json::{json, Value};

use super::client::send_core_daemon_rpc;
use super::server::AsyncRpcCompletion;
use crate::remote::auth::{PairedDeviceInfo, PairingInfo};
use crate::remote::relay_client::RemoteRelayStatus;
use crate::remote::RemoteGatewayStatus;

pub(crate) fn is_remote_gateway_rpc(method: &str) -> bool {
    matches!(
        method,
        "remote.gateway.status"
            | "remote.gateway.configure"
            | "remote.gateway.configure_tailscale"
            | "remote.gateway.create_pairing"
            | "remote.gateway.list_devices"
            | "remote.gateway.revoke_device"
            | "remote.gateway.sync_relay"
    )
}

fn sync_optional_relay_param(params: &Value) {
    if let Some(relay_val) = params.get("relay") {
        if let Ok(relay) = serde_json::from_value::<RemoteRelayStatus>(relay_val.clone()) {
            crate::remote::relay_client::set_mirrored_relay_status(relay);
        }
    }
}

pub(crate) async fn execute_remote_gateway_rpc(
    method: &str,
    params: Option<Value>,
) -> Result<Value, String> {
    let p = params.unwrap_or_else(|| json!({}));
    match method {
        "remote.gateway.status" => {
            sync_optional_relay_param(&p);
            let status = crate::remote::local_gateway_status().await;
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        "remote.gateway.configure" => {
            sync_optional_relay_param(&p);
            let enabled = p.get("enabled").and_then(Value::as_bool);
            let port = p
                .get("port")
                .and_then(Value::as_u64)
                .and_then(|v| u16::try_from(v).ok());
            let bind_mode = p
                .get("bindMode")
                .and_then(Value::as_str)
                .map(str::to_string);
            let auto_start = p.get("autoStart").and_then(Value::as_bool);
            let public_url = p
                .get("publicUrl")
                .and_then(Value::as_str)
                .map(str::to_string);
            let tailscale_mode = p
                .get("tailscaleMode")
                .and_then(Value::as_str)
                .map(str::to_string);
            let status = crate::remote::local_gateway_configure(
                enabled,
                port,
                bind_mode,
                auto_start,
                public_url,
                tailscale_mode,
            )
            .await?;
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        "remote.gateway.configure_tailscale" => {
            let mode = p
                .get("mode")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing mode in remote.gateway.configure_tailscale".to_string())?
                .to_string();
            let status = crate::remote::local_gateway_configure_tailscale(mode).await?;
            serde_json::to_value(status).map_err(|e| e.to_string())
        }
        "remote.gateway.create_pairing" => {
            sync_optional_relay_param(&p);
            let pairing = crate::remote::local_gateway_create_pairing().await?;
            serde_json::to_value(pairing).map_err(|e| e.to_string())
        }
        "remote.gateway.list_devices" => {
            let devices = crate::remote::local_gateway_list_devices();
            serde_json::to_value(devices).map_err(|e| e.to_string())
        }
        "remote.gateway.revoke_device" => {
            let device_id = p
                .get("deviceId")
                .and_then(Value::as_str)
                .ok_or_else(|| "Missing deviceId in remote.gateway.revoke_device".to_string())?
                .to_string();
            let devices = crate::remote::local_gateway_revoke_device(device_id).await?;
            serde_json::to_value(devices).map_err(|e| e.to_string())
        }
        "remote.gateway.sync_relay" => {
            sync_optional_relay_param(&p);
            crate::remote::publish_local_endpoints_changed();
            Ok(json!({ "synced": true }))
        }
        _ => Err(format!("Unknown remote gateway RPC method: {method}")),
    }
}

pub(crate) fn spawn_async_remote_gateway_rpc(
    method: &str,
    id: Value,
    params: Option<Value>,
    tx: tokio::sync::mpsc::UnboundedSender<AsyncRpcCompletion>,
) {
    let method_owned = method.to_string();
    tokio::spawn(async move {
        let outcome = execute_remote_gateway_rpc(&method_owned, params).await;
        let _ = tx.send(AsyncRpcCompletion {
            id,
            channel_binding: None,
            result: outcome,
        });
    });
}

/// Extracts a clean human-readable message from JSON-RPC error strings produced
/// by `CoreConnection::call_rpc` (which serializes `{"code":-32000,"message":"..."}`).
pub(crate) fn extract_rpc_error_message(raw: &str) -> String {
    if let Ok(val) = serde_json::from_str::<Value>(raw) {
        if let Some(msg) = val.get("message").and_then(Value::as_str) {
            return msg.to_string();
        }
    }
    raw.to_string()
}

async fn call_daemon_json(method: &'static str, params: Option<Value>) -> Result<Value, String> {
    tokio::task::spawn_blocking(move || send_core_daemon_rpc(method, params))
        .await
        .map_err(|e| format!("Failed joining kite-core RPC {method}: {e}"))?
        .map_err(|e| extract_rpc_error_message(&e))
}

pub async fn proxy_gateway_status(relay: RemoteRelayStatus) -> Result<RemoteGatewayStatus, String> {
    let val = call_daemon_json("remote.gateway.status", Some(json!({ "relay": relay }))).await?;
    serde_json::from_value(val).map_err(|e| format!("Invalid daemon gateway status: {e}"))
}

pub async fn proxy_gateway_configure(
    enabled: Option<bool>,
    port: Option<u16>,
    bind_mode: Option<String>,
    auto_start: Option<bool>,
    public_url: Option<String>,
    tailscale_mode: Option<String>,
    relay: RemoteRelayStatus,
) -> Result<RemoteGatewayStatus, String> {
    let val = call_daemon_json(
        "remote.gateway.configure",
        Some(json!({
            "enabled": enabled,
            "port": port,
            "bindMode": bind_mode,
            "autoStart": auto_start,
            "publicUrl": public_url,
            "tailscaleMode": tailscale_mode,
            "relay": relay,
        })),
    )
    .await?;
    serde_json::from_value(val).map_err(|e| format!("Invalid daemon gateway configure reply: {e}"))
}

pub async fn proxy_gateway_configure_tailscale(mode: String) -> Result<RemoteGatewayStatus, String> {
    let val = call_daemon_json(
        "remote.gateway.configure_tailscale",
        Some(json!({ "mode": mode })),
    )
    .await?;
    serde_json::from_value(val)
        .map_err(|e| format!("Invalid daemon tailscale configure reply: {e}"))
}

pub async fn proxy_gateway_create_pairing(
    relay: RemoteRelayStatus,
) -> Result<PairingInfo, String> {
    let val = call_daemon_json(
        "remote.gateway.create_pairing",
        Some(json!({ "relay": relay })),
    )
    .await?;
    serde_json::from_value(val).map_err(|e| format!("Invalid daemon pairing reply: {e}"))
}

pub async fn proxy_gateway_list_devices() -> Result<Vec<PairedDeviceInfo>, String> {
    let val = call_daemon_json("remote.gateway.list_devices", None).await?;
    serde_json::from_value(val).map_err(|e| format!("Invalid daemon device list: {e}"))
}

pub async fn proxy_gateway_revoke_device(
    device_id: String,
) -> Result<Vec<PairedDeviceInfo>, String> {
    let val = call_daemon_json(
        "remote.gateway.revoke_device",
        Some(json!({ "deviceId": device_id })),
    )
    .await?;
    serde_json::from_value(val).map_err(|e| format!("Invalid daemon revoke reply: {e}"))
}

pub fn notify_daemon_relay_status_background(relay: RemoteRelayStatus) {
    let _ = std::thread::Builder::new()
        .name("kite-relay-daemon-sync".to_string())
        .spawn(move || {
            let _ = send_core_daemon_rpc("remote.gateway.sync_relay", Some(json!({ "relay": relay })));
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_all_remote_gateway_rpc_methods() {
        for m in [
            "remote.gateway.status",
            "remote.gateway.configure",
            "remote.gateway.configure_tailscale",
            "remote.gateway.create_pairing",
            "remote.gateway.list_devices",
            "remote.gateway.revoke_device",
            "remote.gateway.sync_relay",
        ] {
            assert!(is_remote_gateway_rpc(m), "expected {m} to be recognized");
        }
        assert!(!is_remote_gateway_rpc("remote.gateway.sync"));
        assert!(!is_remote_gateway_rpc("session.list"));
    }

    #[test]
    fn extracts_clean_message_from_jsonrpc_error_blob() {
        let raw = r#"{"code":-32000,"message":"Port 17420 busy"}"#;
        assert_eq!(extract_rpc_error_message(raw), "Port 17420 busy");
        assert_eq!(extract_rpc_error_message("plain error"), "plain error");
    }

    #[tokio::test]
    async fn sync_relay_mirrors_relay_url_into_daemon_status_and_candidates() {
        let relay = RemoteRelayStatus {
            state: "connected".to_string(),
            hub_node_id: Some("hub-1".to_string()),
            hub_node_name: Some("VPS".to_string()),
            hub_base_url: Some("https://tunnel.kitecode.dev".to_string()),
            peer_node_id: Some("peer-test-box".to_string()),
            public_relay_url: Some("https://tunnel.kitecode.dev/r/peer-test-box".to_string()),
            active_streams: 0,
            last_error: None,
        };
        let res = execute_remote_gateway_rpc("remote.gateway.sync_relay", Some(json!({ "relay": relay })))
            .await
            .expect("sync_relay ok");
        assert_eq!(res["synced"], json!(true));
        assert_eq!(
            crate::remote::relay_client::active_public_relay_url().as_deref(),
            Some("https://tunnel.kitecode.dev/r/peer-test-box")
        );
        // Clean up global mirrored state so sibling tests stay isolated.
        crate::remote::relay_client::set_mirrored_relay_status(RemoteRelayStatus::default());
    }
}
