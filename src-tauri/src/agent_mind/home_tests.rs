use super::home::*;
use crate::persist::{set_agent_provenance, AgentProvenance};
use serde_json::{json, Value};
use std::fs;
use uuid::Uuid;

#[test]
fn baseline_hashes_persist_across_turn_deltas_and_agent_json_mirrors_provenance() {
    let root = std::env::temp_dir().join(format!("kite-home-baseline-{}", Uuid::new_v4()));
    let aid = Uuid::new_v4().to_string();
    fs::create_dir_all(root.join(&aid)).unwrap();

    assert_eq!(get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap(), None);
    set_mind_baseline_hash_at(&root, &aid, "SOUL.md", "abc123").unwrap();
    set_mind_baseline_hash_at(&root, &aid, "brief", "def456").unwrap();
    assert_eq!(
        get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap().as_deref(),
        Some("abc123")
    );

    write_agent_soul_at(&root, &aid, "# Soul\nStay focused.\n", None).unwrap();
    let _ = compute_agent_mind_turn_delta_at(&root, &aid, true).unwrap();
    assert_eq!(
        get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap().as_deref(),
        Some("abc123")
    );
    assert_eq!(
        get_mind_baseline_hash_at(&root, &aid, "brief").unwrap().as_deref(),
        Some("def456")
    );

    set_agent_provenance(
        &aid,
        &AgentProvenance {
            template_id: Some("ship-guard".to_string()),
            template_version: Some(2),
            reconciled_contract_version: Some(2),
        },
    )
    .unwrap();
    sync_agent_home_metadata_at(&root, &aid).unwrap();
    let raw = fs::read_to_string(agent_metadata_path(&root, &aid)).unwrap();
    let meta: Value = serde_json::from_str(&raw).unwrap();
    assert_eq!(meta["templateId"], json!("ship-guard"));
    assert_eq!(meta["templateVersion"], json!(2));
    assert_eq!(meta["reconciledContractVersion"], json!(2));

    let _ = set_agent_provenance(&aid, &AgentProvenance::default());
    let _ = fs::remove_dir_all(&root);
}
