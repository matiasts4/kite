use super::audit_eval::{list_agent_audit_log_in_conn, now_unix_ms};
use super::availability::{now_ms, teammate_engine};
use super::crud::{parse_optional_bool, parse_string_list, request_body};
use super::paths::{resolve_agent_authorized_roots, validate_path_within_authorized_roots};
use super::types::*;
use crate::persist::{agents, db_connection, persist};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::Path;
use uuid::Uuid;

pub fn is_continuous_evolution_enabled(
    agent_id: &str,
    cfg: &AgentAutonomyConfig,
    template_id: Option<&str>,
) -> bool {
    if let Some(enabled) = cfg.continuous_evolution_enabled {
        return enabled;
    }
    match cfg.tool_policies.get("campaign").map(String::as_str) {
        Some("allow") => true,
        Some("deny") => false,
        _ => {
            matches!(
                template_id,
                Some("evolution-architect" | "product-owner" | "workspace-chief-of-staff")
            ) || agent_id == "evolution-architect"
        }
    }
}

pub fn normalize_tool_policy_value(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow" => Some("allow"),
        "ask" => Some("ask"),
        "deny" => Some("deny"),
        _ => None,
    }
}

pub fn normalize_proactive_posture(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "on_demand" => Some("on_demand"),
        "proactive" => Some("proactive"),
        "autonomous" => Some("autonomous"),
        _ => None,
    }
}

pub fn default_policy_for_family(family: &str) -> &'static str {
    match family {
        "filesystem_write" | "shell" => "ask",
        _ => "allow",
    }
}

pub(crate) fn load_agent_autonomy_config_from_conn(
    conn: &rusqlite::Connection,
    agent_id: &str,
) -> AgentAutonomyConfig {
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM agent_autonomy_config WHERE agent_id = ?1 LIMIT 1",
            rusqlite::params![agent_id],
            |row| row.get(0),
        )
        .ok();
    raw.and_then(|text| serde_json::from_str::<AgentAutonomyConfig>(&text).ok())
        .unwrap_or_default()
}

pub(crate) fn save_agent_autonomy_config_to_conn(
    conn: &rusqlite::Connection,
    agent_id: &str,
    cfg: &AgentAutonomyConfig,
) -> Result<(), String> {
    let _ = conn.execute(
        "CREATE TABLE IF NOT EXISTS agent_autonomy_config (
            agent_id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            updated_at_unix_ms INTEGER NOT NULL
        )",
        [],
    );
    let data = serde_json::to_string(cfg).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO agent_autonomy_config (agent_id, data, updated_at_unix_ms)
         VALUES (?1, ?2, ?3)
         ON CONFLICT(agent_id) DO UPDATE SET
             data = excluded.data,
             updated_at_unix_ms = excluded.updated_at_unix_ms",
        rusqlite::params![agent_id, data, now_ms()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_agent_autonomy_config(agent_id: &str) -> AgentAutonomyConfig {
    if agent_id.trim().is_empty() {
        return AgentAutonomyConfig::default();
    }
    let Ok(conn) = db_connection().lock() else {
        return AgentAutonomyConfig::default();
    };
    load_agent_autonomy_config_from_conn(&conn, agent_id)
}

pub fn save_agent_autonomy_config(agent_id: &str, cfg: &AgentAutonomyConfig) -> Result<(), String> {
    if agent_id.trim().is_empty() {
        return Err("agent_id is required".to_string());
    }
    {
        let conn = db_connection().lock().map_err(|e| e.to_string())?;
        save_agent_autonomy_config_to_conn(&conn, agent_id, cfg)?;
    }
    crate::remote::schedule_context_mirror_sync_debounced();
    Ok(())
}

pub fn set_agent_tool_policy_allow(agent_id: &str, family: &str) -> Result<(), String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Err("agent_id is required".to_string());
    }
    let fam = family.trim().to_ascii_lowercase();
    if !CANONICAL_TOOL_FAMILIES.contains(&fam.as_str()) {
        return Err(format!("Unsupported tool family '{family}'."));
    }
    let mut cfg = load_agent_autonomy_config(aid);
    cfg.tool_policies.insert(fam, "allow".to_string());
    save_agent_autonomy_config(aid, &cfg)
}

pub(crate) fn sanitize_autonomy_config_patch(req: &Value, cfg: &mut AgentAutonomyConfig) {
    let explicit_campaign_override = req
        .get("toolPolicies")
        .and_then(Value::as_object)
        .is_some_and(|obj| obj.keys().any(|k| k.trim().eq_ignore_ascii_case("campaign")));
    if let Some(policies_obj) = req.get("toolPolicies").and_then(Value::as_object) {
        let mut next = BTreeMap::new();
        for (k, v) in policies_obj {
            let fam = k.trim().to_ascii_lowercase();
            if CANONICAL_TOOL_FAMILIES.contains(&fam.as_str()) {
                if let Some(decision) = v.as_str().and_then(normalize_tool_policy_value) {
                    next.insert(fam, decision.to_string());
                }
            }
        }
        cfg.tool_policies = next;
    }
    if let Some(turns_val) = req.get("maxTurnsPerRun") {
        cfg.max_turns_per_run = turns_val.as_u64().map(|n| n.clamp(1, 100) as u32);
    }
    if let Some(dur_val) = req.get("maxDurationSecs") {
        cfg.max_duration_secs = dur_val.as_u64().map(|n| n.clamp(30, 7200));
    }
    if let Some(failovers) = req.get("failoverEngines").and_then(Value::as_array) {
        let mut list = Vec::new();
        for item in failovers {
            if let Some(raw) = item.as_str() {
                let norm = teammate_engine(Some(raw));
                if !list.contains(&norm) {
                    list.push(norm);
                }
            }
        }
        cfg.failover_engines = list;
    }
    if let Some(packs) = req.get("knowledgePacks").and_then(Value::as_array) {
        let mut parsed_packs = Vec::new();
        for (idx, item) in packs.iter().enumerate() {
            if let Ok(mut p) = serde_json::from_value::<KnowledgePackConfig>(item.clone()) {
                if p.id.trim().is_empty() {
                    let slug: String = p
                        .name
                        .to_ascii_lowercase()
                        .chars()
                        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
                        .collect();
                    p.id = format!("kp-{}-{}", slug.trim_matches('-'), idx + 1);
                }
                parsed_packs.push(p);
            }
        }
        cfg.knowledge_packs = parsed_packs;
    }
    if let Some(rules) = req
        .get("sensitivePathRules")
        .or_else(|| req.get("sensitive_path_rules"))
        .and_then(Value::as_array)
    {
        let mut clean = Vec::new();
        for entry in rules {
            if let Some(raw) = entry.as_str() {
                let trimmed = raw.trim();
                if !trimmed.is_empty() && !clean.iter().any(|existing| existing == trimmed) {
                    clean.push(trimmed.to_string());
                    if clean.len() >= 50 {
                        break;
                    }
                }
            }
        }
        cfg.sensitive_path_rules = clean;
    }
    if let Some(mwa) = req
        .get("memoryWriteApproval")
        .or_else(|| req.get("memory_write_approval"))
    {
        cfg.memory_write_approval = mwa.as_bool();
    }
    if let Some(enabled) = req
        .get("continuousEvolutionEnabled")
        .or_else(|| req.get("continuous_evolution_enabled"))
        .and_then(parse_optional_bool)
    {
        cfg.continuous_evolution_enabled = Some(enabled);
        if !explicit_campaign_override {
            cfg.tool_policies.insert(
                "campaign".to_string(),
                if enabled { "allow" } else { "deny" }.to_string(),
            );
        }
    }
    if let Some(tl_val) = req
        .get("trustLadder")
        .or_else(|| req.get("trust_ladder"))
    {
        if let Ok(parsed) = serde_json::from_value::<crate::autonomy_guard::TrustLadderState>(tl_val.clone()) {
            cfg.trust_ladder = Some(parsed);
        }
    } else if let Some(level_raw) = req
        .get("trustLevel")
        .or_else(|| req.get("trust_level"))
        .and_then(Value::as_str)
    {
        if let Some(level) = crate::autonomy_guard::TrustLevel::from_str(level_raw) {
            let mut next = cfg.trust_ladder.clone().unwrap_or_default();
            next.level = level;
            cfg.trust_ladder = Some(next);
        }
    }
    if let Some(bp_val) = req
        .get("budgetPolicy")
        .or_else(|| req.get("budget_policy"))
    {
        if let Ok(parsed) = serde_json::from_value::<crate::autonomy_guard::HardBudgetPolicy>(bp_val.clone()) {
            cfg.budget_policy = Some(parsed);
        }
    }
    if let Some(enabled) = req
        .get("gitStewardThreadHandoff")
        .or_else(|| req.get("git_steward_thread_handoff"))
        .and_then(parse_optional_bool)
    {
        cfg.git_steward_thread_handoff = enabled;
    }
}

/// Records an integration/discard/revert outcome on an agent's Trust Ladder, persists the
/// updated autonomy config, and emits a `Needs You` promotion proposal when `N = 5` is reached.
pub fn record_agent_trust_outcome_at(
    mind_root: &Path,
    agent_id: &str,
    outcome: crate::autonomy_guard::TrustOutcome,
    linked_routine_id: Option<&str>,
) -> Result<(crate::autonomy_guard::TrustLadderState, crate::autonomy_guard::TrustTransition), String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Err("agent_id is required".to_string());
    }
    let mut cfg = load_agent_autonomy_config(aid);
    let mut state = cfg.trust_ladder.clone().unwrap_or_default();
    let transition = crate::autonomy_guard::record_trust_outcome(
        &mut state,
        outcome,
        crate::autonomy_guard::TRUST_PROMOTION_THRESHOLD,
    );
    cfg.trust_ladder = Some(state.clone());
    save_agent_autonomy_config(aid, &cfg)?;
    if let crate::autonomy_guard::TrustTransition::PromotionProposed {
        from,
        to,
        consecutive_clean,
    } = transition
    {
        let _ = crate::autonomy_guard::record_trust_promotion_needs_you_at(
            mind_root,
            aid,
            aid,
            from,
            to,
            consecutive_clean,
            linked_routine_id,
        );
    }
    Ok((state, transition))
}

/// Applies a builder-confirmed pending trust promotion for `agent_id`.
pub fn accept_agent_trust_promotion(
    agent_id: &str,
) -> Result<Option<crate::autonomy_guard::TrustTransition>, String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Err("agent_id is required".to_string());
    }
    let mut cfg = load_agent_autonomy_config(aid);
    let mut state = cfg.trust_ladder.clone().unwrap_or_default();
    let transition = crate::autonomy_guard::accept_pending_trust_promotion(&mut state);
    if transition.is_some() {
        cfg.trust_ladder = Some(state);
        save_agent_autonomy_config(aid, &cfg)?;
    }
    Ok(transition)
}

/// Dismisses a pending trust promotion for `agent_id` while keeping its current trust level.
pub fn decline_agent_trust_promotion(agent_id: &str) -> Result<(), String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Err("agent_id is required".to_string());
    }
    let mut cfg = load_agent_autonomy_config(aid);
    let mut state = cfg.trust_ladder.clone().unwrap_or_default();
    crate::autonomy_guard::decline_pending_trust_promotion(&mut state);
    cfg.trust_ladder = Some(state);
    save_agent_autonomy_config(aid, &cfg)
}

pub(crate) fn sync_autonomy_knowledge_packs_to_mind(
    mind_root: &Path,
    agent_id: &str,
    cfg: &AgentAutonomyConfig,
    fallback_workspace: Option<&Path>,
) {
    let mut index = crate::agent_mind::knowledge::load_knowledge_index_at(mind_root, agent_id);
    let created_map: BTreeMap<String, i64> = index
        .packs
        .iter()
        .map(|p| (p.id.clone(), p.created_at_unix_ms))
        .collect();
    let now = now_unix_ms();
    index.packs = cfg
        .knowledge_packs
        .iter()
        .map(|p| crate::agent_mind::knowledge::KnowledgePackDef {
            id: p.id.clone(),
            name: p.name.clone(),
            root: p.root_path.clone(),
            globs: p.globs.clone(),
            enabled: p.enabled,
            created_at_unix_ms: created_map.get(&p.id).copied().unwrap_or(now),
        })
        .collect();
    let _ = crate::agent_mind::knowledge::save_knowledge_index_at(mind_root, agent_id, &index);
    let roots = resolve_agent_authorized_roots(Some(agent_id), fallback_workspace);
    let can_reindex = index.packs.iter().all(|p| {
        !p.enabled
            || (!p.root.trim().is_empty()
                && validate_path_within_authorized_roots(Path::new(&p.root), &roots).is_ok()
                && Path::new(&p.root).exists())
    });
    if can_reindex && !index.packs.is_empty() {
        let _ = crate::agent_mind::knowledge::reindex_knowledge_packs_at(
            mind_root,
            agent_id,
            &roots,
        );
    }
}

pub(super) fn merge_autonomy_into_json(mut val: Value, agent_id: &str) -> Value {
    let mut cfg = load_agent_autonomy_config(agent_id);
    if cfg.knowledge_packs.is_empty() {
        let idx = crate::agent_mind::knowledge::load_knowledge_index_at(
            &crate::agent_mind::agents_root(),
            agent_id,
        );
        if !idx.packs.is_empty() {
            cfg.knowledge_packs = idx
                .packs
                .into_iter()
                .map(|p| KnowledgePackConfig {
                    id: p.id,
                    name: p.name,
                    root_path: p.root,
                    globs: p.globs,
                    enabled: p.enabled,
                })
                .collect();
        }
    }
    let linked_skill_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    if let Some(obj) = val.as_object_mut() {
        obj.insert("toolPolicies".to_string(), json!(cfg.tool_policies));
        obj.insert("maxTurnsPerRun".to_string(), json!(cfg.max_turns_per_run));
        obj.insert("maxDurationSecs".to_string(), json!(cfg.max_duration_secs));
        obj.insert("failoverEngines".to_string(), json!(cfg.failover_engines));
        obj.insert("knowledgePacks".to_string(), json!(cfg.knowledge_packs));
        obj.insert("linkedSkillRefs".to_string(), json!(linked_skill_refs));
        obj.insert("sensitivePathRules".to_string(), json!(cfg.sensitive_path_rules));
        obj.insert("memoryWriteApproval".to_string(), json!(cfg.memory_write_approval));
        obj.insert(
            "gitStewardThreadHandoff".to_string(),
            json!(cfg.git_steward_thread_handoff),
        );
        let provenance = crate::persist::get_agent_provenance(agent_id);
        let evolution_enabled = is_continuous_evolution_enabled(
            agent_id,
            &cfg,
            provenance.template_id.as_deref(),
        );
        obj.insert(
            "continuousEvolutionEnabled".to_string(),
            json!(evolution_enabled),
        );
        let trust_ladder = cfg.trust_ladder.clone().unwrap_or_default();
        obj.insert("trustLevel".to_string(), json!(trust_ladder.level.as_str()));
        obj.insert("trustLadder".to_string(), json!(trust_ladder));
        obj.insert(
            "budgetPolicy".to_string(),
            json!(cfg.budget_policy.clone().unwrap_or_default()),
        );
        if let Some(tid) = provenance.template_id {
            obj.insert("templateId".to_string(), json!(tid));
        }
        if let Some(tv) = provenance.template_version {
            obj.insert("templateVersion".to_string(), json!(tv));
        }
        if let Some(rcv) = provenance.reconciled_contract_version {
            obj.insert("reconciledContractVersion".to_string(), json!(rcv));
        }
    }
    val
}

pub fn get_agent_calibration_at(
    root: &Path,
    agent_id: Option<&str>,
) -> crate::agent_mind::calibration::AgentCalibrationBundle {
    crate::agent_mind::calibration::read_calibration_bundle_at(root, agent_id)
}

pub fn save_agent_calibration_at(
    root: &Path,
    scope: &str,
    agent_id: Option<&str>,
    content: &str,
) -> Result<crate::agent_mind::calibration::AgentCalibrationBundle, String> {
    match scope.trim().to_ascii_lowercase().as_str() {
        "global" => {
            crate::agent_mind::calibration::save_global_calibration_at(root, content)
                .map_err(|e| e.message)?;
        }
        "agent" => {
            let aid = agent_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "agent_id is required when scope is 'agent'.".to_string())?;
            crate::agent_mind::calibration::save_agent_calibration_at(root, aid, content)
                .map_err(|e| e.message)?;
        }
        other => {
            return Err(format!(
                "Unsupported calibration scope '{other}'. Expected 'global' or 'agent'."
            ));
        }
    }
    Ok(crate::agent_mind::calibration::read_calibration_bundle_at(
        root, agent_id,
    ))
}

#[tauri::command]
pub fn get_agent_calibration(
    agent_id: Option<String>,
) -> Result<crate::agent_mind::calibration::AgentCalibrationBundle, String> {
    Ok(get_agent_calibration_at(
        &crate::agent_mind::utils::agents_root(),
        agent_id.as_deref(),
    ))
}

#[tauri::command]
pub fn save_agent_calibration(
    scope: String,
    agent_id: Option<String>,
    content: String,
) -> Result<crate::agent_mind::calibration::AgentCalibrationBundle, String> {
    match scope.trim().to_ascii_lowercase().as_str() {
        "global" => {
            crate::agent_mind::calibration::save_global_calibration(&content)
                .map_err(|e| e.message)?;
        }
        "agent" => {
            let aid = agent_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "agent_id is required when scope is 'agent'.".to_string())?;
            crate::agent_mind::calibration::save_agent_calibration(aid, &content)
                .map_err(|e| e.message)?;
        }
        other => {
            return Err(format!(
                "Unsupported calibration scope '{other}'. Expected 'global' or 'agent'."
            ));
        }
    }
    Ok(crate::agent_mind::calibration::read_calibration_bundle_at(
        &crate::agent_mind::utils::agents_root(),
        agent_id.as_deref(),
    ))
}

#[tauri::command]
pub fn get_agent_autonomy_summary(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let agent_id = req
        .and_then(|r| r.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (recent_routine_runs, audit_entries) = db_connection()
        .lock()
        .ok()
        .map(|conn| {
            let runs = crate::routines::list_routine_runs_in_conn(&conn, None, agent_id, 10)
                .unwrap_or_default();
            let audits = list_agent_audit_log_in_conn(&conn, agent_id, None, None, 50)
                .unwrap_or_default();
            (runs, audits)
        })
        .unwrap_or_default();

    let allowed_count = audit_entries.iter().filter(|a| a.verdict == "allowed").count();
    let asked_count = audit_entries.iter().filter(|a| a.verdict == "asked").count();
    let denied_count = audit_entries.iter().filter(|a| a.verdict == "denied").count();

    let playbooks = crate::agent_playbooks::list_agent_playbooks();
    let playbook_runs = crate::agent_playbooks::list_playbook_runs(None);

    json!({
        "agentId": agent_id,
        "activeAutopilotCount": crate::local_autopilot::active_autopilot_agent_ids().len(),
        "activeRoutineCount": crate::routines::active_routine_agent_ids().len(),
        "activePlaybookAgentCount": crate::agent_playbooks::active_playbook_agent_ids().len(),
        "recentRoutineRuns": recent_routine_runs,
        "auditCounts": {
            "allowed": allowed_count,
            "asked": asked_count,
            "denied": denied_count,
            "total": audit_entries.len(),
        },
        "playbooksCount": playbooks.get("playbooks").and_then(Value::as_array).map(|a| a.len()).unwrap_or(0),
        "recentPlaybookRuns": playbook_runs.get("runs").and_then(Value::as_array).map(|a| a.iter().take(5).cloned().collect::<Vec<_>>()).unwrap_or_default(),
    })
}
