use crate::remote::hub::{
    can_host_hub_on_os, merge_shared_nodes, HubNodeDigest, HubStore, PeerCheckinRecord,
    SharedNodeEntry, PEER_STALE_AFTER_MS,
};
use serde_json::json;

fn make_entry(id: &str, name: &str, updated_at_ms: i64) -> SharedNodeEntry {
    SharedNodeEntry {
        id: id.to_string(),
        name: name.to_string(),
        base_url: format!("https://{id}.example.ts.net:41420"),
        host_os: Some("linux".to_string()),
        role_hint: None,
        updated_at_ms,
        removed: false,
    }
}

fn temp_hub_path(suffix: &str) -> std::path::PathBuf {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir().join(format!("kite-hub-test-{suffix}-{nanos}.json"))
}

#[test]
fn platform_policy_rejects_windows_and_accepts_linux_macos() {
    assert_eq!(can_host_hub_on_os("windows"), Err("windows_cannot_host_hub"));
    assert_eq!(can_host_hub_on_os("Windows"), Err("windows_cannot_host_hub"));
    assert!(can_host_hub_on_os("linux").is_ok());
    assert!(can_host_hub_on_os("macos").is_ok());
}

#[test]
fn merge_shared_nodes_handles_all_offline_reconciliation_cases() {
    let base = vec![
        make_entry("n-keep", "Keep", 100),
        make_entry("n-local-del", "LocalDel", 100),
        make_entry("n-hub-del", "HubDel", 100),
        make_entry("n-rename", "Before", 100),
        make_entry("n-conflict", "BaseConflict", 100),
        make_entry("n-tie", "BaseTie", 100),
    ];

    let local = vec![
        make_entry("n-keep", "Keep", 100),
        // n-local-del omitted locally
        make_entry("n-hub-del", "HubDel", 100),
        make_entry("n-rename", "RenamedLocally", 200),
        make_entry("n-conflict", "LocalOlder", 250),
        make_entry("n-tie", "LocalTie", 300),
        make_entry("n-local-add", "LocalAdded", 150),
    ];

    let hub = vec![
        make_entry("n-keep", "Keep", 100),
        make_entry("n-local-del", "LocalDel", 100),
        // n-hub-del omitted on hub
        make_entry("n-rename", "Before", 100),
        make_entry("n-conflict", "HubNewer", 400),
        make_entry("n-tie", "HubTie", 300),
    ];

    let merged = merge_shared_nodes(&base, &local, &hub);
    let by_id: std::collections::HashMap<_, _> =
        merged.iter().map(|e| (e.id.as_str(), e.name.as_str())).collect();

    assert_eq!(by_id.get("n-keep"), Some(&"Keep"));
    assert_eq!(by_id.get("n-local-add"), Some(&"LocalAdded"));
    assert!(!by_id.contains_key("n-local-del"));
    assert!(!by_id.contains_key("n-hub-del"));
    assert_eq!(by_id.get("n-rename"), Some(&"RenamedLocally"));
    assert_eq!(by_id.get("n-conflict"), Some(&"HubNewer"));
    assert_eq!(by_id.get("n-tie"), Some(&"HubTie"));
}

#[test]
fn hub_store_promote_conflict_merge_step_down_and_reload() {
    let path = temp_hub_path("lifecycle");
    let store = HubStore::new(path.clone());

    let win_err = store.promote("windows", None, 1000).unwrap_err();
    assert_eq!(win_err.code, "windows_cannot_host_hub");

    let initial = vec![make_entry("node-a", "Node A", 1000)];
    let promoted = store.promote("linux", Some(initial.clone()), 1000).unwrap();
    assert!(promoted.is_hub);
    assert_eq!(promoted.revision, 1);
    assert_eq!(promoted.nodes.len(), 1);

    let conflict = store
        .put_nodes(0, vec![make_entry("node-b", "Node B", 1100)], None, 1100)
        .unwrap_err();
    assert_eq!(conflict.code, "revision_conflict");

    let merged = store
        .put_nodes(
            0,
            vec![
                make_entry("node-a", "Node A", 1000),
                make_entry("node-b", "Node B", 1200),
            ],
            Some(initial),
            1200,
        )
        .unwrap();
    assert_eq!(merged.revision, 2);
    assert_eq!(merged.nodes.len(), 2);

    let stepped = store
        .step_down(Some("vps-west".to_string()), 1300)
        .unwrap();
    assert!(!stepped.is_hub);
    assert_eq!(stepped.host_moved_to.as_deref(), Some("vps-west"));
    assert_eq!(stepped.revision, 3);

    let reloaded = HubStore::new(path.clone());
    let loaded_state = reloaded.state_snapshot();
    assert!(!loaded_state.is_hub);
    assert_eq!(loaded_state.revision, 3);
    assert_eq!(loaded_state.host_moved_to.as_deref(), Some("vps-west"));
    assert_eq!(loaded_state.nodes.len(), 2);

    let _ = std::fs::remove_file(path);
}

#[test]
fn build_snapshot_freezes_unreachable_peer_live_runs_and_preserves_last_seen() {
    let local = HubNodeDigest {
        node_id: "self".to_string(),
        name: "Hub".to_string(),
        base_url: "local".to_string(),
        candidate_urls: Vec::new(),
        host_os: Some("linux".to_string()),
        reachable: true,
        last_seen_unix_ms: Some(5000),
        live_run_count: 1,
        pending_approval_count: 0,
        error_count: 0,
        workspace_count: 2,
        threads: vec![json!({ "id": "t-local", "status": "running" })],
        approvals: Vec::new(),
    };

    let offline_peer = HubNodeDigest {
        node_id: "peer-1".to_string(),
        name: "Laptop".to_string(),
        base_url: "https://laptop.ts.net:41420".to_string(),
        candidate_urls: vec!["https://laptop.ts.net:41420".to_string()],
        host_os: Some("macos".to_string()),
        reachable: false,
        last_seen_unix_ms: Some(4200),
        live_run_count: 3,
        pending_approval_count: 1,
        error_count: 0,
        workspace_count: 1,
        threads: vec![json!({ "id": "t-peer", "status": "running" })],
        approvals: Vec::new(),
    };

    let snap = HubStore::build_snapshot(local, vec![offline_peer], 5000);
    assert_eq!(snap["totalLiveRuns"], 1);
    assert_eq!(snap["reachableNodes"], 1);
    assert_eq!(snap["totalNodes"], 2);

    let peer_json = &snap["nodes"][1];
    assert_eq!(peer_json["reachable"], false);
    assert_eq!(peer_json["liveRunCount"], 0);
    assert_eq!(peer_json["lastSeenUnixMs"], 4200);
    assert_eq!(peer_json["threads"][0]["status"], "offline");
    assert_eq!(peer_json["threads"][0]["lastSeenUnixMs"], 4200);
}

#[test]
fn peer_checkin_persists_sanitizes_urls_expires_on_ttl_and_honors_offline() {
    let path = temp_hub_path("peer-checkin");
    let store = HubStore::new(path.clone());
    store.promote("linux", None, 1_000).unwrap();

    // Reject reserved self/local IDs so peers cannot spoof the Hub itself.
    let err_self = store
        .record_peer_checkin(
            PeerCheckinRecord {
                node_id: "self".to_string(),
                name: "Spoof".to_string(),
                base_url: "https://desktop.ts.net".to_string(),
                candidate_urls: Vec::new(),
                host_os: Some("windows".to_string()),
                online: true,
                last_seen_unix_ms: 0,
                live_run_count: 0,
                pending_approval_count: 0,
                error_count: 0,
                workspace_count: 0,
                threads: Vec::new(),
                approvals: Vec::new(),
            },
            2_000,
        )
        .unwrap_err();
    assert_eq!(err_self.code, "invalid_params");

    // Check-in sanitizes credentials/invalid schemes out of URLs and preserves live state.
    let digest = store
        .record_peer_checkin(
            PeerCheckinRecord {
                node_id: "peer-win-pc".to_string(),
                name: "Desktop PC".to_string(),
                base_url: "https://user:secret@bad.example.com".to_string(),
                candidate_urls: vec![
                    "http://192.168.1.40:17420/".to_string(),
                    "https://pc.tail1234.ts.net/".to_string(),
                    "javascript:alert(1)".to_string(),
                    "https://user:pass@leak.ts.net".to_string(),
                ],
                host_os: Some("windows".to_string()),
                online: true,
                last_seen_unix_ms: 0,
                live_run_count: 2,
                pending_approval_count: 1,
                error_count: 0,
                workspace_count: 4,
                threads: vec![json!({ "id": "t-pc-1", "title": "Main task", "status": "running" })],
                approvals: vec![json!({ "threadId": "t-pc-1", "title": "Approve tool" })],
            },
            10_000,
        )
        .unwrap();
    assert!(digest.reachable);
    assert_eq!(digest.base_url, "http://192.168.1.40:17420");
    assert_eq!(
        digest.candidate_urls,
        vec![
            "http://192.168.1.40:17420".to_string(),
            "https://pc.tail1234.ts.net".to_string(),
        ]
    );
    assert_eq!(digest.live_run_count, 2);

    // Reload from disk and verify fresh check-in is reachable within TTL.
    let reloaded = HubStore::new(path.clone());
    let fresh = reloaded.peer_digests_at(10_000 + PEER_STALE_AFTER_MS);
    assert_eq!(fresh.len(), 1);
    assert!(fresh[0].reachable);
    assert_eq!(fresh[0].live_run_count, 2);

    // Past TTL: automatically transitions to unreachable and freezes running threads.
    let stale = reloaded.peer_digests_at(10_000 + PEER_STALE_AFTER_MS + 1);
    assert_eq!(stale.len(), 1);
    assert!(!stale[0].reachable);
    assert_eq!(stale[0].live_run_count, 0);
    assert_eq!(stale[0].last_seen_unix_ms, Some(10_000));
    assert_eq!(stale[0].threads[0]["status"], "offline");
    assert_eq!(stale[0].threads[0]["lastSeenUnixMs"], 10_000);

    // Explicit offline overrides online immediately even inside TTL.
    assert!(reloaded.mark_peer_offline("peer-win-pc", 11_000).unwrap());
    let after_offline = reloaded.peer_digests_at(12_000);
    assert!(!after_offline[0].reachable);
    assert_eq!(after_offline[0].live_run_count, 0);
    assert_eq!(after_offline[0].last_seen_unix_ms, Some(10_000));

    let _ = std::fs::remove_file(path);
}
