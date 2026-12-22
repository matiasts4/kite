use super::*;

#[test]
fn install_antigravity_plugin_skips_when_managed_by_kite_harness() {
    let tmp = tempfile::TempDir::new().unwrap();
    let plugins_dir = tmp.path().join(".gemini").join("config").join("plugins");
    let harness_dir = plugins_dir.join("kite-harness");
    let kite_ctx_dir = plugins_dir.join("kite-ctx");
    std::fs::create_dir_all(&harness_dir).unwrap();
    std::fs::write(harness_dir.join("hooks.json"), r#"{"hooks":{}}"#).unwrap();

    let action = install_antigravity_plugin(&kite_ctx_dir, false, false).unwrap();
    assert_eq!(action.status, "skipped_managed_by_harness");
    assert!(!kite_ctx_dir.join("hooks.json").exists());
    assert!(!kite_ctx_dir.join("rules").join("AGENTS.md").exists());
    assert!(!kite_ctx_dir.join("plugin.json").exists());
}
