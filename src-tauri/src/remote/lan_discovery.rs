use crate::remote::auth::host_name;
use crate::remote::lan::{detect_lan_ipv4s, is_private_lan_ipv4};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::time::{Duration, Instant};
use tokio::net::UdpSocket;
use tokio::sync::watch;

pub const LAN_DISCOVERY_PORT: u16 = 17421;
pub const LAN_DISCOVERY_MAGIC_PROBE: &str = "kite-discover-v1";
pub const LAN_DISCOVERY_MAGIC_ANNOUNCE: &str = "kite-announce-v1";

const MAX_UDP_PROBE_BYTES: usize = 512;
const PER_IP_MIN_INTERVAL: Duration = Duration::from_millis(250);
const MAX_RATE_LIMIT_IPS: usize = 128;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LanDiscoveryAnnounce {
    #[serde(rename = "type")]
    pub kind: String,
    pub protocol: String,
    pub host_name: String,
    pub peer_node_id: String,
    pub port: u16,
    pub is_hub: bool,
    pub lan_ips: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relay_url: Option<String>,
}

pub(crate) fn is_allowed_discovery_peer(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback() || is_private_lan_ipv4(v4),
        IpAddr::V6(v6) => v6.is_loopback(),
    }
}

pub(crate) fn is_valid_discovery_probe(raw: &[u8]) -> bool {
    if raw.is_empty() || raw.len() > MAX_UDP_PROBE_BYTES {
        return false;
    }
    let Ok(val) = serde_json::from_slice::<Value>(raw) else {
        return false;
    };
    val.get("type")
        .and_then(Value::as_str)
        .is_some_and(|t| t == LAN_DISCOVERY_MAGIC_PROBE)
}

pub(crate) fn build_discovery_announce(gateway_port: u16) -> LanDiscoveryAnnounce {
    let lan_ips = detect_lan_ipv4s();
    let is_hub = crate::remote::hub::global_hub_store().state_snapshot().is_hub;
    let relay_url = crate::remote::relay_client::active_public_relay_url();
    LanDiscoveryAnnounce {
        kind: LAN_DISCOVERY_MAGIC_ANNOUNCE.to_string(),
        protocol: "kite-remote/v1".to_string(),
        host_name: host_name(),
        peer_node_id: crate::remote::hub::stable_local_peer_node_id(),
        port: gateway_port,
        is_hub,
        lan_ips,
        relay_url,
    }
}

/// Spawns a best-effort UDP LAN discovery responder on `0.0.0.0:17421`.
///
/// If port `17421` is unavailable, logs and exits cleanly without impacting the
/// TCP gateway listener.
pub fn spawn_lan_discovery_responder(
    gateway_port: u16,
    shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    let bind_addr = SocketAddr::from(([0, 0, 0, 0], LAN_DISCOVERY_PORT));
    spawn_lan_discovery_responder_on(bind_addr, gateway_port, shutdown_rx)
}

pub(crate) fn spawn_lan_discovery_responder_on(
    bind_addr: SocketAddr,
    gateway_port: u16,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let socket = match UdpSocket::bind(bind_addr).await {
            Ok(sock) => sock,
            Err(err) => {
                crate::logger::log_trace(&format!(
                    "lan_discovery: skipping UDP responder on {bind_addr}: {err}"
                ));
                return;
            }
        };
        run_discovery_loop(socket, gateway_port, &mut shutdown_rx).await;
    })
}

async fn run_discovery_loop(
    socket: UdpSocket,
    gateway_port: u16,
    shutdown_rx: &mut watch::Receiver<bool>,
) {
    let mut buf = [0u8; MAX_UDP_PROBE_BYTES];
    let mut last_reply_by_ip: HashMap<IpAddr, Instant> = HashMap::new();

    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    break;
                }
            }
            recv = socket.recv_from(&mut buf) => {
                let Ok((len, src)) = recv else {
                    tokio::time::sleep(Duration::from_millis(20)).await;
                    continue;
                };
                if !is_allowed_discovery_peer(src.ip()) {
                    continue;
                }
                if !is_valid_discovery_probe(&buf[..len]) {
                    continue;
                }
                let now = Instant::now();
                if let Some(prev) = last_reply_by_ip.get(&src.ip()) {
                    if now.duration_since(*prev) < PER_IP_MIN_INTERVAL {
                        continue;
                    }
                }
                if last_reply_by_ip.len() >= MAX_RATE_LIMIT_IPS {
                    last_reply_by_ip.retain(|_, ts| now.duration_since(*ts) < Duration::from_secs(60));
                }
                last_reply_by_ip.insert(src.ip(), now);

                let announce = tokio::task::spawn_blocking(move || build_discovery_announce(gateway_port))
                    .await
                    .unwrap_or_else(|_| LanDiscoveryAnnounce {
                        kind: LAN_DISCOVERY_MAGIC_ANNOUNCE.to_string(),
                        protocol: "kite-remote/v1".to_string(),
                        host_name: host_name(),
                        peer_node_id: crate::remote::hub::stable_local_peer_node_id(),
                        port: gateway_port,
                        is_hub: false,
                        lan_ips: Vec::new(),
                        relay_url: None,
                    });
                if let Ok(payload) = serde_json::to_vec(&announce) {
                    let _ = socket.send_to(&payload, src).await;
                }
            }
        }
    }
}

pub fn probe_payload_bytes() -> Vec<u8> {
    serde_json::to_vec(&json!({ "type": LAN_DISCOVERY_MAGIC_PROBE })).unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::Ipv4Addr;

    #[test]
    fn discovery_peer_allowlist_permits_private_lan_and_loopback_only() {
        assert!(is_allowed_discovery_peer(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))));
        assert!(is_allowed_discovery_peer(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42))));
        assert!(is_allowed_discovery_peer(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 15))));
        assert!(is_allowed_discovery_peer(IpAddr::V4(Ipv4Addr::new(172, 16, 4, 9))));
        assert!(!is_allowed_discovery_peer(IpAddr::V4(Ipv4Addr::new(8, 8, 8, 8))));
        assert!(!is_allowed_discovery_peer(IpAddr::V4(Ipv4Addr::new(100, 64, 0, 5))));
    }

    #[test]
    fn discovery_probe_validation_requires_exact_magic_type() {
        assert!(is_valid_discovery_probe(br#"{"type":"kite-discover-v1"}"#));
        assert!(!is_valid_discovery_probe(br#"{"type":"other"}"#));
        assert!(!is_valid_discovery_probe(b"not-json"));
        assert!(!is_valid_discovery_probe(b""));
    }

    #[tokio::test]
    async fn udp_discovery_responder_replies_with_gateway_metadata_and_ignores_garbage() {
        let server_sock = UdpSocket::bind("127.0.0.1:0").await.expect("bind server");
        let server_addr = server_sock.local_addr().expect("server addr");
        let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
        let server_task = tokio::spawn(async move {
            run_discovery_loop(server_sock, 17420, &mut shutdown_rx).await;
        });

        let client = UdpSocket::bind("127.0.0.1:0").await.expect("bind client");
        client.send_to(b"garbage", server_addr).await.unwrap();
        let mut buf = [0u8; 1024];
        let garbage_res =
            tokio::time::timeout(Duration::from_millis(80), client.recv_from(&mut buf)).await;
        assert!(garbage_res.is_err(), "malformed probe must not trigger reply");

        client
            .send_to(&probe_payload_bytes(), server_addr)
            .await
            .unwrap();
        let (n, _) = tokio::time::timeout(Duration::from_secs(2), client.recv_from(&mut buf))
            .await
            .expect("announce timeout")
            .expect("announce recv");
        let parsed: LanDiscoveryAnnounce =
            serde_json::from_slice(&buf[..n]).expect("valid announce json");
        assert_eq!(parsed.kind, LAN_DISCOVERY_MAGIC_ANNOUNCE);
        assert_eq!(parsed.protocol, "kite-remote/v1");
        assert_eq!(parsed.port, 17420);
        assert!(!parsed.host_name.trim().is_empty());
        assert!(parsed.peer_node_id.starts_with("peer-"));

        let _ = shutdown_tx.send(true);
        let _ = server_task.await;
    }
}
