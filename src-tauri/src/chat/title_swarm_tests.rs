use serde_json::{json, Value};

use super::*;
use crate::chat::threads::{apply_derived_title_if_needed, chat_item};
use crate::chat::title_gen::{clean_heuristic_title, is_background_title_excluded_thread};
use crate::persist::threads;

struct RemoveThread(String);
impl Drop for RemoveThread {
    fn drop(&mut self) {
        if let Ok(mut list) = threads().lock() {
            list.retain(|t| t.get("id").and_then(Value::as_str) != Some(self.0.as_str()));
        }
    }
}

#[test]
fn clean_heuristic_title_strips_swarm_slash_commands_and_legacy_envelope() {
    assert_eq!(
        clean_heuristic_title(
            "/kite-swarm Quiero que hagamos un análisis exhaustivo de la aplicación",
            60
        )
        .as_deref(),
        Some("Hagamos un análisis exhaustivo de la aplicación")
    );
    assert_eq!(
        clean_heuristic_title("/SWARM   Audit build and test latency", 60).as_deref(),
        Some("Audit build and test latency")
    );
    assert_eq!(
        clean_heuristic_title("/swarm_custom keep custom slash name", 60).as_deref(),
        Some("/swarm_custom keep custom slash name")
    );
    assert_eq!(clean_heuristic_title("/kite-swarm", 60), None);

    let legacy = "[Kite Cross-Provider Swarm Mode]\n1. Do swarm steps\n\nUser goal:\nOptimize desktop bundle size";
    assert_eq!(
        clean_heuristic_title(legacy, 60).as_deref(),
        Some("Optimize desktop bundle size")
    );
}

#[test]
fn background_exclusion_allows_coordinator_with_swarm_state_but_blocks_workers() {
    let coordinator = json!({
        "id": "coord-1",
        "swarmId": "swarm_1",
        "swarmState": { "swarmId": "swarm_1", "title": "Build Audit", "members": [] }
    });
    assert!(!is_background_title_excluded_thread(&coordinator));

    let worker_without_state = json!({
        "id": "worker-1",
        "swarmId": "swarm_1"
    });
    assert!(is_background_title_excluded_thread(&worker_without_state));

    let worker_with_member_name = json!({
        "id": "worker-2",
        "swarmId": "swarm_1",
        "swarmMemberName": "scout",
        "swarmState": { "swarmId": "swarm_1" }
    });
    assert!(is_background_title_excluded_thread(&worker_with_member_name));
}

#[test]
fn apply_swarm_title_promotes_provisional_and_respects_protected_origins() {
    let tid_prov = format!("swarm-title-prov-{}", uuid::Uuid::new_v4().simple());
    let tid_user = format!("swarm-title-user-{}", uuid::Uuid::new_v4().simple());
    let _c1 = RemoveThread(tid_prov.clone());
    let _c2 = RemoveThread(tid_user.clone());

    {
        let mut list = threads().lock().unwrap();
        list.push(json!({
            "id": tid_prov,
            "title": "/kite-swarm Quiero revisar builds",
            "titleOrigin": "provisional",
            "updatedAtUnixMs": 9_876_543,
            "swarmId": "swarm_a",
            "swarmState": { "swarmId": "swarm_a", "title": "Kite Build, Test & Velocity Audit" },
            "items": [chat_item("u1", "user", "/kite-swarm Quiero revisar builds", false)]
        }));
        list.push(json!({
            "id": tid_user,
            "title": "My Pinned Swarm",
            "titleOrigin": "user",
            "updatedAtUnixMs": 9_876_543,
            "swarmId": "swarm_b",
            "swarmState": { "swarmId": "swarm_b", "title": "Should Not Overwrite" },
            "items": [chat_item("u1", "user", "/kite-swarm Something", false)]
        }));
    }

    assert!(!apply_swarm_title_if_eligible(&tid_prov, "Swarm"));
    assert!(!apply_swarm_title_if_eligible(&tid_prov, "/kite-swarm raw"));
    assert!(apply_swarm_title_if_eligible(
        &tid_prov,
        "Kite Build, Test & Velocity Audit"
    ));
    assert!(!apply_swarm_title_if_eligible(&tid_user, "New Swarm Title"));

    let list = threads().lock().unwrap();
    let prov = list
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_prov.as_str()))
        .unwrap();
    assert_eq!(
        prov.get("title").and_then(Value::as_str),
        Some("Kite Build, Test & Velocity Audit")
    );
    assert_eq!(prov.get("titleOrigin").and_then(Value::as_str), Some("swarm"));
    assert_eq!(
        prov.get("titleAutoAttempted").and_then(Value::as_bool),
        Some(true)
    );
    assert_eq!(prov.get("updatedAtUnixMs").and_then(Value::as_i64), Some(9_876_543));
    assert_eq!(
        crate::chat::title_gen::classify_title_job(prov),
        None,
        "swarm coordinator title must not be overwritten by background title_gen"
    );
    drop(list);
    assert!(
        !crate::chat::title_gen::apply_provider_title_if_eligible(
            &tid_prov,
            "Provider Overwrite Attempt"
        ),
        "provider title must not overwrite swarm coordinator title"
    );

    let list = threads().lock().unwrap();
    let user = list
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_user.as_str()))
        .unwrap();
    assert_eq!(user.get("title").and_then(Value::as_str), Some("My Pinned Swarm"));
}

#[test]
fn apply_derived_title_heals_persisted_slash_swarm_titles() {
    let mut with_swarm_title = json!({
        "id": "heal-1",
        "title": "/kite-swarm Quiero optimizar builds",
        "titleOrigin": "provisional",
        "swarmState": { "swarmId": "sw-1", "title": "Build Speed Audit" },
        "items": [chat_item("u1", "user", "/kite-swarm Quiero optimizar builds", false)]
    });
    assert!(apply_derived_title_if_needed(&mut with_swarm_title, "generated", false));
    assert_eq!(
        with_swarm_title.get("title").and_then(Value::as_str),
        Some("Build Speed Audit")
    );

    let mut without_swarm_title = json!({
        "id": "heal-2",
        "title": "/kite-swarm Quiero optimizar builds",
        "titleOrigin": "provisional",
        "items": [chat_item("u1", "user", "/kite-swarm Quiero optimizar builds", false)]
    });
    assert!(apply_derived_title_if_needed(&mut without_swarm_title, "generated", false));
    assert_eq!(
        without_swarm_title.get("title").and_then(Value::as_str),
        Some("Optimizar builds")
    );

    let mut manual_user_title = json!({
        "id": "heal-3",
        "title": "/kite-swarm custom manual",
        "titleOrigin": "user",
        "items": [chat_item("u1", "user", "/kite-swarm Quiero optimizar builds", false)]
    });
    assert!(!apply_derived_title_if_needed(&mut manual_user_title, "generated", true));
    assert_eq!(
        manual_user_title.get("title").and_then(Value::as_str),
        Some("/kite-swarm custom manual")
    );
}
