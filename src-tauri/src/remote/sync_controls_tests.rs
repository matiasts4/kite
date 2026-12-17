use super::sync_controls::{
    find_sync_controls_rpc_spec, load_or_migrate_policy, RemoteSyncPolicy, RemoteSyncPolicyStore,
    SYNC_CONTROLS_RPC_REGISTRY,
};
use crate::remote::rpc::{RpcDesktopPolicy, RpcScopeRequirement};
use std::path::{Path, PathBuf};

struct TestDir(PathBuf);

impl TestDir {
    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn tempdir() -> std::io::Result<TestDir> {
    let dir = std::env::temp_dir().join(format!(
        "kite-sync-ctrl-test-{}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir)?;
    Ok(TestDir(dir))
}

#[test]
fn brand_new_install_defaults_remote_control_off_and_granular_flags_on() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("remote-sync-policy.json");

    let policy = load_or_migrate_policy(&path, false, false);
    assert!(!policy.remote_control_enabled);
    assert!(policy.auto_connect_remote_nodes);
    assert!(policy.background_context_sync);
    assert!(policy.background_memory_sync);
    assert!(!policy.migrated_from_existing);
    assert!(path.exists());
}

#[test]
fn existing_gateway_or_paired_nodes_migrates_always_on_and_persists() {
    let dir = tempdir().expect("tempdir");
    let gateway_path = dir.path().join("gateway-only.json");
    let p1 = load_or_migrate_policy(&gateway_path, true, false);
    assert!(p1.remote_control_enabled);
    assert!(p1.auto_connect_remote_nodes);
    assert!(p1.background_context_sync);
    assert!(p1.background_memory_sync);
    assert!(p1.migrated_from_existing);
    assert!(gateway_path.exists());

    let nodes_path = dir.path().join("nodes-only.json");
    let p2 = load_or_migrate_policy(&nodes_path, false, true);
    assert!(p2.remote_control_enabled);
    assert!(p2.migrated_from_existing);
    assert!(nodes_path.exists());

    // Subsequent load preserves the persisted file even if flags change.
    let reloaded = load_or_migrate_policy(&nodes_path, false, false);
    assert_eq!(reloaded, p2);
}

#[test]
fn existing_persisted_policy_is_respected_over_migration_hints() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("remote-sync-policy.json");
    let initial = RemoteSyncPolicy {
        remote_control_enabled: false,
        auto_connect_remote_nodes: false,
        background_context_sync: true,
        background_memory_sync: false,
        migrated_from_existing: true,
    };
    std::fs::write(&path, serde_json::to_string_pretty(&initial).unwrap()).unwrap();

    let loaded = load_or_migrate_policy(&path, true, true);
    assert_eq!(loaded, initial);
}

#[test]
fn fast_path_atomics_gate_granular_flags_by_master_toggle() {
    let dir = tempdir().expect("tempdir");
    let path = dir.path().join("remote-sync-policy.json");
    let store = RemoteSyncPolicyStore::new(path.clone(), RemoteSyncPolicy::default());

    assert!(!store.is_remote_control_enabled());
    assert!(!store.is_auto_connect_remote_nodes_enabled());
    assert!(!store.is_background_context_sync_enabled());
    assert!(!store.is_background_memory_sync_enabled());

    store
        .update_local(Some(true), None, None, None)
        .expect("enable master");
    assert!(store.is_remote_control_enabled());
    assert!(store.is_auto_connect_remote_nodes_enabled());
    assert!(store.is_background_context_sync_enabled());
    assert!(store.is_background_memory_sync_enabled());

    store
        .update_local(None, Some(false), Some(false), None)
        .expect("disable granular");
    assert!(store.is_remote_control_enabled());
    assert!(!store.is_auto_connect_remote_nodes_enabled());
    assert!(!store.is_background_context_sync_enabled());
    assert!(store.is_background_memory_sync_enabled());

    store
        .update_local(Some(false), None, None, None)
        .expect("disable master");
    assert!(!store.is_background_memory_sync_enabled());

    let persisted: RemoteSyncPolicy =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert!(!persisted.remote_control_enabled);
    assert!(!persisted.auto_connect_remote_nodes);
    assert!(!persisted.background_context_sync);
    assert!(persisted.background_memory_sync);
}

#[test]
fn sync_controls_rpc_registry_exposes_expected_specs() {
    assert_eq!(SYNC_CONTROLS_RPC_REGISTRY.len(), 2);

    let get_spec = find_sync_controls_rpc_spec("remote.sync_policy.get").expect("get spec");
    assert_eq!(get_spec.desktop_policy, RpcDesktopPolicy::DesktopAllowed);
    assert_eq!(get_spec.required_scope, RpcScopeRequirement::Observe);

    let set_spec = find_sync_controls_rpc_spec("remote.sync_policy.set").expect("set spec");
    assert_eq!(set_spec.desktop_policy, RpcDesktopPolicy::DesktopAllowed);
    assert_eq!(set_spec.required_scope, RpcScopeRequirement::Admin);

    assert!(find_sync_controls_rpc_spec("remote.sync_policy.unknown").is_none());
}
