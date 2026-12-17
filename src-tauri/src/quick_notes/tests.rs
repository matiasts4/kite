use super::commands::{
    create_quick_note_sync_at, delete_quick_note_sync_at, list_quick_notes_sync_at,
    quick_notes_status_at, update_quick_note_sync_at,
};
use super::dispatch::{
    build_quick_note_investigation_prompt, resolve_target_agent_from_candidates,
    ResolvedAgentCandidate,
};
use super::mcp::{call_kite_notes_at, is_readonly_notes_allowed_action};
use super::prompt::render_quick_notes_prompt_section_at;
use super::rpc::find_quick_notes_rpc_spec;
use super::store::{
    create_quick_note_at, delete_quick_note_at, is_quick_notes_mod_installed_in,
    list_quick_notes_at, update_quick_note_at, CreateQuickNoteInput, ListQuickNotesFilter,
    QuickNoteStatus, UpdateQuickNoteInput, QUICK_NOTES_MOD_ID,
};
use crate::dispatch::mcp::{McpCallContext, ToolPermissions};
use crate::persist::ARGOS_PRIMARY_AGENT_ID;
use crate::remote::rpc::RpcScopeRequirement;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn install_fake_quick_notes_mod(&self) {
        let mod_dir = self.0.join("mods").join(QUICK_NOTES_MOD_ID);
        fs::create_dir_all(&mod_dir).expect("create fake mod dir");
        let manifest = json!({
            "schemaVersion": 3,
            "id": QUICK_NOTES_MOD_ID,
            "name": "Quick Notes & Ideas",
            "version": "1.0.0",
            "description": "Fast idea inbox for Desktop, Mobile, and Agents.",
            "author": "Kite Code",
            "minKiteVersion": "0.1.0",
            "category": "workflow",
            "runtimeKind": "declarative",
            "iconName": "notebook-pen",
            "allowedRegions": ["titlebar.pill", "right-dock"],
            "defaultRegion": "titlebar.pill",
            "allowedSlots": ["titlebar.pill", "right-dock"],
            "defaultSlots": ["titlebar.pill", "right-dock"],
            "dataSources": ["agents"],
            "widgets": [{
                "id": "quick-notes-pill",
                "kind": "status-pill",
                "label": "Quick Notes",
                "tone": "accent",
                "slots": ["titlebar.pill"]
            }]
        });
        fs::write(
            mod_dir.join("mod.json"),
            serde_json::to_vec_pretty(&manifest).unwrap(),
        )
        .expect("write mod.json");
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn quick_notes_crud_lifecycle_and_counts_work() {
    let dir = TempDirGuard::new("qn-crud");
    let created = create_quick_note_at(
        &dir.0,
        CreateQuickNoteInput {
            text: "Improve queued messages component UI with compact status rows".to_string(),
            title: None,
            workspace_id: Some("ws-kite".to_string()),
            target_agent: Some("evolution-architect".to_string()),
            source: Some("desktop".to_string()),
        },
    )
    .expect("create note");

    assert_eq!(created.status, QuickNoteStatus::Open);
    assert_eq!(created.workspace_id.as_deref(), Some("ws-kite"));
    assert_eq!(created.target_agent.as_deref(), Some("evolution-architect"));
    assert_eq!(created.source, "desktop");

    let global_note = create_quick_note_at(
        &dir.0,
        CreateQuickNoteInput {
            text: "Add keyboard shortcut to toggle mobile sync".to_string(),
            title: Some("Mobile sync shortcut".to_string()),
            workspace_id: None,
            target_agent: None,
            source: Some("mobile".to_string()),
        },
    )
    .expect("create global note");

    let (ws_notes, ws_counts) = list_quick_notes_at(
        &dir.0,
        &ListQuickNotesFilter {
            workspace_id: Some("ws-kite".to_string()),
            include_global: true,
            ..Default::default()
        },
    );
    assert_eq!(ws_notes.len(), 2);
    assert_eq!(ws_counts.open, 2);

    let (ws_only, _) = list_quick_notes_at(
        &dir.0,
        &ListQuickNotesFilter {
            workspace_id: Some("ws-kite".to_string()),
            include_global: false,
            ..Default::default()
        },
    );
    assert_eq!(ws_only.len(), 1);
    assert_eq!(ws_only[0].id, created.id);

    let updated = update_quick_note_at(
        &dir.0,
        &created.id,
        UpdateQuickNoteInput {
            status: Some(QuickNoteStatus::Suggested),
            linked_suggestion_id: Some(Some("sug-42".to_string())),
            agent_feedback: Some(Some("Drafted queued message layout upgrade proposal.".to_string())),
            ..Default::default()
        },
    )
    .expect("update note");
    assert_eq!(updated.status, QuickNoteStatus::Suggested);
    assert_eq!(updated.linked_suggestion_id.as_deref(), Some("sug-42"));

    assert!(delete_quick_note_at(&dir.0, &global_note.id).expect("delete note"));
    assert!(!delete_quick_note_at(&dir.0, &global_note.id).expect("idempotent delete"));
}

#[test]
fn prompt_injection_is_strictly_gated_on_mod_installation_and_agent_target() {
    let dir = TempDirGuard::new("qn-prompt");
    let evo_note = create_quick_note_at(
        &dir.0,
        CreateQuickNoteInput {
            text: "Polish queued message stack animations".to_string(),
            target_agent: Some("evolution-architect".to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    let shared_note = create_quick_note_at(
        &dir.0,
        CreateQuickNoteInput {
            text: "Audit mobile header spacing".to_string(),
            target_agent: None,
            ..Default::default()
        },
    )
    .unwrap();

    // Mod not installed -> strictly empty prompt section (zero prompt overhead).
    assert!(!is_quick_notes_mod_installed_in(&dir.0));
    let before_install = render_quick_notes_prompt_section_at(
        &dir.0,
        "agent-evo",
        Some("evolution-architect"),
        6,
        900,
    );
    assert!(before_install.is_empty());

    // After installing quick-notes mod -> Evolution sees both its targeted note and unassigned note.
    dir.install_fake_quick_notes_mod();
    assert!(is_quick_notes_mod_installed_in(&dir.0));

    let evo_section = render_quick_notes_prompt_section_at(
        &dir.0,
        "agent-evo",
        Some("evolution-architect"),
        6,
        900,
    );
    assert!(evo_section.contains(&evo_note.id));
    assert!(evo_section.contains(&shared_note.id));

    // Argos sees unassigned note, NOT the evolution-targeted note.
    let argos_section = render_quick_notes_prompt_section_at(
        &dir.0,
        ARGOS_PRIMARY_AGENT_ID,
        Some("argos"),
        6,
        900,
    );
    assert!(argos_section.contains(&shared_note.id));
    assert!(!argos_section.contains(&evo_note.id));
}

#[test]
fn mcp_kite_notes_enforces_readonly_and_supports_voice_create_and_link() {
    let dir = TempDirGuard::new("qn-mcp");
    let perms = ToolPermissions::default();
    let ctx = McpCallContext {
        agent_id: Some("evo-agent-1".to_string()),
        ..Default::default()
    };
    let policy = perms.policy_for_tool("kite_notes");
    let agent = ctx.agent_id.as_deref();

    assert!(is_readonly_notes_allowed_action("list"));
    assert!(is_readonly_notes_allowed_action("get"));
    assert!(!is_readonly_notes_allowed_action("create"));

    let denied = call_kite_notes_at(
        &dir.0,
        &json!({ "action": "create", "text": "Blocked for readonly" }),
        policy,
        agent,
        true,
    );
    assert_eq!(denied["isError"], json!(true));

    let created = call_kite_notes_at(
        &dir.0,
        &json!({
            "action": "create",
            "text": "Voice idea from Argos: polish queued messages card",
            "source": "voice",
            "target_agent": "evolution-architect"
        }),
        policy,
        agent,
        false,
    );
    assert_eq!(created["isError"], json!(false));
    let parsed: Value = serde_json::from_str(created["content"][0]["text"].as_str().unwrap()).unwrap();
    let note_id = parsed["note"]["id"].as_str().unwrap().to_string();
    assert_eq!(parsed["note"]["source"], json!("voice"));

    let updated = call_kite_notes_at(
        &dir.0,
        &json!({
            "action": "update",
            "id": note_id,
            "status": "suggested",
            "linked_suggestion_id": "sug-99",
            "agent_feedback": "Submitted UI suggestion for queued messages."
        }),
        policy,
        agent,
        false,
    );
    assert_eq!(updated["isError"], json!(false));
    let upd_parsed: Value =
        serde_json::from_str(updated["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(upd_parsed["note"]["status"], json!("suggested"));
    assert_eq!(upd_parsed["note"]["linkedAgentId"], json!("evo-agent-1"));
    assert_eq!(upd_parsed["note"]["linkedSuggestionId"], json!("sug-99"));

    // Read-only role can still list/get.
    let listed = call_kite_notes_at(&dir.0, &json!({ "action": "list" }), policy, agent, true);
    assert_eq!(listed["isError"], json!(false));
}

#[test]
fn rpc_specs_and_sync_handlers_report_mod_installed_and_enforce_scopes() {
    let dir = TempDirGuard::new("qn-rpc");
    assert_eq!(
        find_quick_notes_rpc_spec("notes.status").unwrap().required_scope,
        RpcScopeRequirement::Observe
    );
    assert_eq!(
        find_quick_notes_rpc_spec("notes.list").unwrap().required_scope,
        RpcScopeRequirement::Observe
    );
    assert_eq!(
        find_quick_notes_rpc_spec("notes.create").unwrap().required_scope,
        RpcScopeRequirement::Steer
    );
    assert_eq!(
        find_quick_notes_rpc_spec("notes.dispatch").unwrap().required_scope,
        RpcScopeRequirement::Steer
    );

    let status_before = quick_notes_status_at(&dir.0);
    assert_eq!(status_before["modInstalled"], json!(false));
    assert_eq!(status_before["openCount"], json!(0));

    dir.install_fake_quick_notes_mod();
    let created = create_quick_note_sync_at(
        &dir.0,
        Some(&json!({ "text": "Mobile quick idea", "source": "mobile" })),
    )
    .unwrap();
    let id = created["note"]["id"].as_str().unwrap().to_string();

    let listed = list_quick_notes_sync_at(&dir.0, None).unwrap();
    assert_eq!(listed["modInstalled"], json!(true));
    assert_eq!(listed["notes"].as_array().unwrap().len(), 1);

    let _ = update_quick_note_sync_at(
        &dir.0,
        Some(&json!({ "id": id, "status": "done" })),
    )
    .unwrap();
    let del = delete_quick_note_sync_at(&dir.0, Some(&json!({ "id": id }))).unwrap();
    assert_eq!(del["deleted"], json!(true));
}

#[test]
fn dispatch_target_resolution_prefers_explicit_then_evolution_then_argos() {
    let argos = ResolvedAgentCandidate {
        id: ARGOS_PRIMARY_AGENT_ID.to_string(),
        name: "Argos".to_string(),
        template_id: Some("argos".to_string()),
    };
    let evo = ResolvedAgentCandidate {
        id: "evo-uuid".to_string(),
        name: "Evolution Architect".to_string(),
        template_id: Some("evolution-architect".to_string()),
    };

    let both = vec![argos.clone(), evo.clone()];
    assert_eq!(
        resolve_target_agent_from_candidates(&both, None).unwrap().id,
        "evo-uuid"
    );
    assert_eq!(
        resolve_target_agent_from_candidates(&both, Some("argos"))
            .unwrap()
            .id,
        ARGOS_PRIMARY_AGENT_ID
    );
    assert_eq!(
        resolve_target_agent_from_candidates(&[argos.clone()], None)
            .unwrap()
            .id,
        ARGOS_PRIMARY_AGENT_ID
    );

    let sample_dir = TempDirGuard::new("qn-prompt-build");
    let note = create_quick_note_at(
        &sample_dir.0,
        CreateQuickNoteInput {
            text: "Upgrade queued message UI".to_string(),
            workspace_id: Some("ws-1".to_string()),
            ..Default::default()
        },
    )
    .unwrap();
    let prompt = build_quick_note_investigation_prompt(&note);
    assert!(prompt.contains(&note.id));
    assert!(prompt.contains("kite_agent_suggest"));
    assert!(prompt.contains("kite_notes"));
}
