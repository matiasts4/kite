use crate::chat::live_turns;
pub use crate::persist::{
    default_argos_primary_agent, is_argos_primary_agent_id, ARGOS_PRIMARY_AGENT_ID,
};
use crate::persist::{agents, db_connection, persist, threads, AgentProfile};
use crate::terminal::engine_installed;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::{Component, Path, PathBuf};
use uuid::Uuid;

pub const CANONICAL_TOOL_FAMILIES: &[&str] = &[
    "thread",
    "memory",
    "routine",
    "campaign",
    "subagents",
    "teammate",
    "tasks",
    "ctx",
    "diff",
    "browser",
    "android",
    "filesystem_write",
    "shell",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgePackConfig {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default, alias = "root")]
    pub root_path: String,
    #[serde(default)]
    pub globs: Vec<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAutonomyConfig {
    #[serde(default)]
    pub tool_policies: BTreeMap<String, String>,
    #[serde(default)]
    pub max_turns_per_run: Option<u32>,
    #[serde(default)]
    pub max_duration_secs: Option<u64>,
    #[serde(default)]
    pub failover_engines: Vec<String>,
    #[serde(default)]
    pub knowledge_packs: Vec<KnowledgePackConfig>,
    #[serde(default)]
    pub sensitive_path_rules: Vec<String>,
    #[serde(default)]
    pub memory_write_approval: Option<bool>,
    #[serde(default)]
    pub continuous_evolution_enabled: Option<bool>,
    #[serde(default = "default_true")]
    pub git_steward_thread_handoff: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trust_ladder: Option<crate::autonomy_guard::TrustLadderState>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_policy: Option<crate::autonomy_guard::HardBudgetPolicy>,
}

impl Default for AgentAutonomyConfig {
    fn default() -> Self {
        Self {
            tool_policies: BTreeMap::new(),
            max_turns_per_run: None,
            max_duration_secs: None,
            failover_engines: Vec::new(),
            knowledge_packs: Vec::new(),
            sensitive_path_rules: Vec::new(),
            memory_write_approval: None,
            continuous_evolution_enabled: None,
            git_steward_thread_handoff: true,
            trust_ladder: None,
            budget_policy: None,
        }
    }
}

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

fn merge_autonomy_into_json(mut val: Value, agent_id: &str) -> Value {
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

pub fn normalize_lexical_path(path: &Path) -> PathBuf {
    let mut stack: Vec<Component<'_>> = Vec::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if matches!(stack.last(), Some(Component::Normal(_))) {
                    stack.pop();
                } else {
                    stack.push(comp);
                }
            }
            other => stack.push(other),
        }
    }
    stack.iter().collect()
}

pub(crate) fn plain_display_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(text.as_ref()).to_string()
}

pub(crate) fn normalize_comparable_path(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let p = Path::new(trimmed);
    let resolved = p
        .canonicalize()
        .unwrap_or_else(|_| normalize_lexical_path(p));
    let plain = plain_display_path(&resolved);
    let no_trail = plain.trim_end_matches(|c| c == '/' || c == '\\');
    if cfg!(windows) {
        no_trail.to_ascii_lowercase().replace('\\', "/")
    } else {
        no_trail.replace('\\', "/")
    }
}

pub(crate) fn path_within_or_equal(candidate: &str, root: &str) -> bool {
    if candidate.is_empty() || root.is_empty() {
        return false;
    }
    candidate == root || candidate.starts_with(&format!("{root}/"))
}

pub(crate) fn paths_equal_fs(a: &Path, b: &Path) -> bool {
    let ca = normalize_comparable_path(&a.to_string_lossy());
    let cb = normalize_comparable_path(&b.to_string_lossy());
    !ca.is_empty() && ca == cb
}

pub(crate) fn find_matching_workspace_id_for_place(place: &str) -> Option<String> {
    let clean = place.trim();
    if clean.is_empty() {
        return None;
    }
    let workspaces = crate::persist::workspaces()
        .lock()
        .ok()
        .map(|w| w.clone())
        .unwrap_or_default();
    workspaces.into_iter().find_map(|w| {
        let matches_meta = w.id == clean || w.display_name.eq_ignore_ascii_case(clean);
        let matches_path = crate::persist::workspace_path(&w.id)
            .as_deref()
            .is_some_and(|p| {
                p.eq_ignore_ascii_case(clean)
                    || paths_equal_fs(Path::new(p), Path::new(clean))
            });
        if matches_meta || matches_path {
            Some(w.id)
        } else {
            None
        }
    })
}

pub(crate) fn resolve_place_entry_path(
    workspaces: &[crate::persist::Workspace],
    raw_place: &str,
) -> Option<PathBuf> {
    let place = raw_place.trim();
    if place.is_empty() {
        return None;
    }
    if let Some(ws) = workspaces.iter().find(|w| {
        w.id == place
            || w.display_name.eq_ignore_ascii_case(place)
            || crate::persist::workspace_path(&w.id)
                .as_deref()
                .is_some_and(|p| {
                    p.eq_ignore_ascii_case(place)
                        || paths_equal_fs(Path::new(p), Path::new(place))
                })
    }) {
        return crate::persist::workspace_path(&ws.id).map(PathBuf::from);
    }
    let direct = PathBuf::from(place);
    if direct.is_dir() {
        Some(direct)
    } else {
        None
    }
}

pub(crate) fn is_path_allowed_for_explicit_places(
    place_roots: &[PathBuf],
    candidate: &Path,
) -> bool {
    if place_roots.is_empty() {
        return true;
    }
    let cand_cmp = normalize_comparable_path(&candidate.to_string_lossy());
    if cand_cmp.is_empty() {
        return false;
    }
    place_roots.iter().any(|root| {
        let root_cmp = normalize_comparable_path(&root.to_string_lossy());
        path_within_or_equal(&cand_cmp, &root_cmp)
    })
}

pub(crate) fn is_workspace_allowed_for_agent_places(
    agent_id: &str,
    session_ws_id: Option<&str>,
    routine_ws_id: Option<&str>,
) -> bool {
    let agent_opt = agents()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned());
    let Some(agent) = agent_opt else {
        return true;
    };
    let place_roots = resolve_agent_place_roots_only(&agent.place_display_names);
    let place_ws_ids: Vec<String> = agent
        .place_display_names
        .iter()
        .filter_map(|p| find_matching_workspace_id_for_place(p))
        .collect();
    if place_roots.is_empty() && place_ws_ids.is_empty() {
        return true;
    }
    let Some(target_ws) = session_ws_id
        .or(routine_ws_id)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return true;
    };
    if place_ws_ids.iter().any(|id| id == target_ws) {
        return true;
    }
    if let Some(ws_path) = crate::persist::workspace_path(target_ws) {
        return is_path_allowed_for_explicit_places(&place_roots, Path::new(&ws_path));
    }
    let direct = Path::new(target_ws);
    if direct.is_dir() {
        return is_path_allowed_for_explicit_places(&place_roots, direct);
    }
    false
}

pub(crate) fn resolve_agent_place_roots_only(place_display_names: &[String]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let workspaces = crate::persist::workspaces()
        .lock()
        .ok()
        .map(|w| w.clone())
        .unwrap_or_default();
    for raw_place in place_display_names {
        if let Some(p) = resolve_place_entry_path(&workspaces, raw_place) {
            let norm = normalize_lexical_path(&p.canonicalize().unwrap_or(p));
            if !roots.contains(&norm) {
                roots.push(norm);
            }
        }
    }
    roots
}

pub fn resolve_agent_authorized_roots(
    agent_id: Option<&str>,
    bound_workspace: Option<&Path>,
) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut push_root = |p: PathBuf| {
        let norm = normalize_lexical_path(&p.canonicalize().unwrap_or(p));
        if !roots.iter().any(|existing| existing == &norm) {
            roots.push(norm);
        }
    };

    if let Some(ws) = bound_workspace {
        if ws.is_dir() {
            push_root(ws.to_path_buf());
        }
    }

    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        let home = crate::agent_mind::get_agent_home_dir(aid);
        push_root(home);
        let place_names: Vec<String> = agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == aid).map(|a| a.place_display_names.clone()))
            .unwrap_or_default()
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if !place_names.is_empty() {
            let workspaces = crate::persist::workspaces()
                .lock()
                .map(|w| w.clone())
                .unwrap_or_default();
            for place in place_names {
                if let Some(resolved) = resolve_place_entry_path(&workspaces, &place) {
                    push_root(resolved);
                }
            }
        } else if is_argos_primary_agent_id(aid) {
            let workspaces = crate::persist::workspaces()
                .lock()
                .map(|w| w.clone())
                .unwrap_or_default();
            for ws in workspaces {
                if let Some(ws_path) = crate::persist::workspace_path(&ws.id) {
                    let p = PathBuf::from(ws_path.trim());
                    if p.is_dir() {
                        push_root(p);
                    }
                }
            }
        }
    }

    roots
}

pub fn validate_path_within_authorized_roots(
    target: &Path,
    roots: &[PathBuf],
) -> Result<PathBuf, String> {
    if roots.is_empty() {
        return Err("No authorized workspace or Places roots are configured for path access.".to_string());
    }
    let candidate = if target.is_absolute() {
        target.to_path_buf()
    } else {
        roots[0].join(target)
    };
    let normalized_candidate = if candidate.exists() {
        candidate.canonicalize().map_err(|e| format!("Invalid target path: {e}"))?
    } else if let Some(parent) = candidate.parent() {
        if parent.exists() {
            let canon_parent = parent.canonicalize().map_err(|e| format!("Invalid parent path: {e}"))?;
            match candidate.file_name() {
                Some(name) => canon_parent.join(name),
                None => canon_parent,
            }
        } else {
            normalize_lexical_path(&candidate)
        }
    } else {
        normalize_lexical_path(&candidate)
    };

    for root in roots {
        let norm_root = normalize_lexical_path(&root.canonicalize().unwrap_or_else(|_| root.clone()));
        if normalized_candidate == norm_root || normalized_candidate.starts_with(&norm_root) {
            return Ok(normalized_candidate);
        }
        #[cfg(windows)]
        {
            let cand_lower = normalized_candidate.to_string_lossy().to_ascii_lowercase();
            let root_lower = norm_root.to_string_lossy().to_ascii_lowercase();
            if cand_lower == root_lower
                || cand_lower.starts_with(&format!("{}\\", root_lower.trim_end_matches('\\')))
            {
                return Ok(normalized_candidate);
            }
        }
    }

    Err(format!(
        "Path '{}' is outside the agent's bound workspace and authorized Places roots.",
        target.display()
    ))
}

const TEAMMATE_ENGINES: &[&str] = &[
    "claude-code",
    "codex",
    "cursor",
    "gemini",
    "github-copilot",
    "droid",
    "open-code",
    "opencode2",
    "deep-seek",
    "grok",
    "kimi",
    "kiro",
    "cline",
    "goose",
    "qwen-code",
    "hermes",
    "aug",
    "devin",
    "omp",
    "kilo",
    "mimo-code",
    "codebuddy",
    "pi",
    "amp",
    "antigravity",
    "gentle-shell",
    "qoder",
    "aider",
    "muse",
];

fn decorate_agent_profile_json(mut base: Value, agent_id: &str) -> Value {
    let is_primary = is_argos_primary_agent_id(agent_id);
    if let Some(obj) = base.as_object_mut() {
        obj.insert("isPrimary".to_string(), json!(is_primary));
        obj.insert("nonDeletable".to_string(), json!(is_primary));
        if is_primary {
            obj.insert("pinned".to_string(), json!(true));
        }
    }
    base
}

pub fn agent_profile_json(agent_id: &str) -> Value {
    let found = {
        let items = agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };
    if let Some(agent) = found {
        let mut base = serde_json::to_value(&agent).unwrap_or_else(|_| json!({
            "id": agent.id,
            "name": agent.name,
            "engine": agent.engine,
            "purpose": if agent.purpose.is_empty() { &agent.brief } else { &agent.purpose },
            "brief": if agent.brief.is_empty() { &agent.purpose } else { &agent.brief },
            "avatar": agent.avatar,
            "createdAtUnixMs": agent.created_at_unix_ms,
            "pinned": agent.pinned,
            "order": agent.order,
            "memoryBudget": agent.memory_budget.unwrap_or(2200),
            "reflectionMode": agent.reflection_mode.as_deref().unwrap_or("ask"),
            "allowAgentScheduling": agent.allow_agent_scheduling.unwrap_or(true),
            "allowAgentMessaging": agent.allow_agent_messaging.unwrap_or(true),
            "defaultMode": agent.default_mode,
            "defaultPlan": agent.default_plan,
            "defaultModel": agent.default_model,
            "defaultProviderOptions": agent.default_provider_options,
            "placeDisplayNames": agent.place_display_names,
            "disabledPluginIds": agent.disabled_plugin_ids,
        }));
        if let Some(obj) = base.as_object_mut() {
            obj.insert(
                "proactivePosture".to_string(),
                json!(agent.effective_proactive_posture()),
            );
        }
        return decorate_agent_profile_json(merge_autonomy_into_json(base, agent_id), agent_id);
    }
    if is_argos_primary_agent_id(agent_id) {
        let argos = default_argos_primary_agent();
        let mut base = serde_json::to_value(&argos).unwrap_or_else(|_| json!({ "id": agent_id }));
        if let Some(obj) = base.as_object_mut() {
            obj.insert(
                "proactivePosture".to_string(),
                json!(argos.effective_proactive_posture()),
            );
        }
        return decorate_agent_profile_json(merge_autonomy_into_json(base, agent_id), agent_id);
    }
    decorate_agent_profile_json(
        merge_autonomy_into_json(json!({
            "id": agent_id,
            "name": "Orion",
            "engine": "antigravity",
            "purpose": "Autonomous software engineering and code analysis assistant",
            "brief": "Autonomous software engineering and code analysis assistant",
            "avatar": Value::Null,
            "createdAtUnixMs": 1791770226543i64,
            "pinned": true,
            "order": 0,
            "memoryBudget": 2200,
            "reflectionMode": "ask",
            "allowAgentScheduling": true,
            "allowAgentMessaging": true,
            "defaultMode": "fullAccess",
            "defaultPlan": Value::Null,
            "defaultModel": Value::Null,
            "defaultProviderOptions": [],
            "placeDisplayNames": [],
            "disabledPluginIds": [],
            "proactivePosture": "on_demand"
        }), agent_id),
        agent_id,
    )
}

pub fn update_agent(agent_id: &str, name: &str, brief: &str, engine: Option<&str>) -> Value {
    let req = json!({
        "agentId": agent_id,
        "name": name,
        "brief": brief,
        "engine": engine
    });
    update_agent_profile(Some(req))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn studio_dir() -> PathBuf {
    crate::persist::db_path()
        .parent()
        .map(|dir| dir.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."))
}

fn teammate_engine(value: Option<&str>) -> String {
    value
        .filter(|engine| TEAMMATE_ENGINES.contains(engine))
        .unwrap_or("antigravity")
        .to_string()
}

pub(crate) fn availability_snapshot() -> Value {
    let teammates: Vec<Value> = TEAMMATE_ENGINES
        .iter()
        .map(|engine| {
            json!({
                "engine": engine,
                "installed": engine_installed(engine),
                "verified": true
            })
        })
        .collect();
    json!({
        "schemaVersion": 1,
        "scope": "native",
        "phase": "ready",
        "hasProbed": true,
        "isLoading": false,
        "issue": Value::Null,
        "teammates": teammates
    })
}

#[tauri::command]
pub fn get_agent_availability(_request: Option<Value>) -> Value {
    availability_snapshot()
}

#[tauri::command]
pub fn probe_agent_availability(_request: Option<Value>) -> Value {
    crate::terminal::refresh_process_path_from_registry();
    availability_snapshot()
}

#[tauri::command]
pub fn reprobe_agent_availability(_request: Option<Value>) -> Value {
    crate::terminal::refresh_process_path_from_registry();
    availability_snapshot()
}

#[tauri::command]
pub fn list_agent_profiles() -> Vec<Value> {
    let cloned = agents().lock().unwrap().clone();
    cloned
        .into_iter()
        .map(|agent| {
            let mut base = serde_json::to_value(&agent).unwrap_or_else(|_| json!({ "id": agent.id }));
            if let Some(obj) = base.as_object_mut() {
                obj.insert(
                    "proactivePosture".to_string(),
                    json!(agent.effective_proactive_posture()),
                );
            }
            decorate_agent_profile_json(merge_autonomy_into_json(base, &agent.id), &agent.id)
        })
        .collect()
}

#[tauri::command]
pub fn list_agent_arrangement(_request: Option<Value>) -> Vec<AgentProfile> {
    agents().lock().unwrap().clone()
}

#[tauri::command]
pub fn set_agent_pinned(request: Value) -> Vec<AgentProfile> {
    let req = request.get("request").unwrap_or(&request);
    let agent_id = req.get("agentId").and_then(|v| v.as_str()).unwrap_or("");
    let pinned = req.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);

    let cloned = {
        let mut state = agents().lock().unwrap();
        if let Some(a) = state.iter_mut().find(|a| a.id == agent_id) {
            a.pinned = if is_argos_primary_agent_id(agent_id) {
                true
            } else {
                pinned
            };
        }
        state.clone()
    };
    persist();
    cloned
}

#[tauri::command]
pub fn move_agent(request: Value) -> Vec<AgentProfile> {
    let req = request.get("request").unwrap_or(&request);
    let agent_id = req.get("agentId").and_then(|v| v.as_str()).unwrap_or("");
    let to_index = req.get("toIndex").and_then(|v| v.as_u64()).unwrap_or(0) as usize;

    let cloned = {
        let mut state = agents().lock().unwrap();
        if let Some(pos) = state.iter().position(|a| a.id == agent_id) {
            let item = state.remove(pos);
            let insert_idx = to_index.min(state.len());
            state.insert(insert_idx, item);
            for (i, agent) in state.iter_mut().enumerate() {
                agent.order = i as i32;
            }
        }
        state.clone()
    };
    persist();
    cloned
}

#[tauri::command]
pub fn load_agent_profile(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);
    let agent_id = req.get("agentId")
        .and_then(|v| v.as_str())
        .unwrap_or("c3333333-3333-4333-8333-333333333333");
    agent_profile_json(agent_id)
}

fn request_body(request: &Option<Value>) -> Option<&Value> {
    request.as_ref().map(|value| value.get("request").unwrap_or(value))
}

fn plain_text(value: &str, limit: usize) -> String {
    value
        .chars()
        .filter(|ch| {
            let code = *ch as u32;
            *ch == '\n' || *ch == '\r' || *ch == '\t' || (code >= 32 && !(127..=159).contains(&code))
        })
        .take(limit)
        .collect::<String>()
        .trim()
        .to_string()
}

fn parse_optional_bool(val: &Value) -> Option<bool> {
    if let Some(b) = val.as_bool() {
        Some(b)
    } else if let Some(s) = val.as_str() {
        Some(s == "true" || s == "1")
    } else {
        None
    }
}

fn parse_string_list(req: Option<&Value>, keys: &[&str]) -> Option<Vec<String>> {
    let r = req?;
    for key in keys {
        if let Some(arr) = r.get(*key).and_then(Value::as_array) {
            let mut out = Vec::new();
            for item in arr {
                if let Some(s) = item.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() && !out.iter().any(|e| e == trimmed) {
                        out.push(trimmed.to_string());
                    }
                }
            }
            return Some(out);
        }
    }
    None
}

fn filter_valid_linked_skill_refs(refs: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in refs {
        if let Ok(valid) = crate::agent_mind::skills::validate_linked_skill_ref(raw) {
            if !out.iter().any(|e| e == &valid) {
                out.push(valid);
            }
        }
    }
    out
}

#[derive(Default)]
struct CreateAgentOptions {
    avatar: Option<String>,
    memory_budget: Option<i64>,
    reflection_mode: Option<String>,
    allow_agent_scheduling: Option<bool>,
    allow_agent_messaging: Option<bool>,
    default_model: Option<String>,
    default_mode: Option<String>,
    default_plan: Option<bool>,
    default_provider_options: Vec<Value>,
    place_display_names: Vec<String>,
    disabled_plugin_ids: Vec<String>,
    linked_skill_refs: Vec<String>,
    proactive_posture: Option<String>,
    template_id: Option<String>,
    template_version: Option<u32>,
    reconciled_contract_version: Option<u32>,
    autonomy_patch: Option<Value>,
}

fn parse_create_options(req: Option<&Value>) -> CreateAgentOptions {
    let avatar = req
        .and_then(|r| r.get("avatar"))
        .and_then(|v| {
            if v.is_null() {
                None
            } else if let Some(s) = v.as_str() {
                let trimmed = s.trim();
                if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
            } else {
                Some(v.to_string())
            }
        });
    let memory_budget = req.and_then(|r| r.get("memoryBudget")).and_then(Value::as_i64);
    let reflection_mode = req
        .and_then(|r| r.get("reflectionMode"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let allow_agent_scheduling = req
        .and_then(|r| r.get("allowAgentScheduling"))
        .and_then(Value::as_bool);
    let allow_agent_messaging = req
        .and_then(|r| r.get("allowAgentMessaging"))
        .and_then(Value::as_bool);
    let default_model = req
        .and_then(|r| r.get("defaultModel"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let default_mode = req
        .and_then(|r| r.get("defaultMode"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let default_plan = req
        .and_then(|r| r.get("defaultPlan"))
        .and_then(parse_optional_bool);
    let mut default_provider_options = req
        .and_then(|r| r.get("defaultProviderOptions"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if let Some(effort) = req
        .and_then(|r| r.get("effort"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let has_effort = default_provider_options
            .iter()
            .any(|o| o.get("id").and_then(|v| v.as_str()) == Some("effort"));
        if !has_effort {
            default_provider_options.push(json!({ "id": "effort", "value": effort }));
        }
    }
    let place_display_names = parse_string_list(req, &["placeDisplayNames", "place_display_names"])
        .unwrap_or_default();
    let disabled_plugin_ids = parse_string_list(
        req,
        &["disabledPluginIds", "disabledPluginIDs", "disabled_plugin_ids"],
    )
    .unwrap_or_default();
    let linked_skill_refs = filter_valid_linked_skill_refs(
        &parse_string_list(req, &["linkedSkillRefs", "linked_skill_refs"]).unwrap_or_default(),
    );
    let proactive_posture = req
        .and_then(|r| r.get("proactivePosture").or_else(|| r.get("proactive_posture")))
        .and_then(Value::as_str)
        .and_then(normalize_proactive_posture)
        .map(str::to_string);
    let template_id = req
        .and_then(|r| r.get("templateId").or_else(|| r.get("template_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let template_version = req
        .and_then(|r| r.get("templateVersion").or_else(|| r.get("template_version")))
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    let reconciled_contract_version = req
        .and_then(|r| {
            r.get("reconciledContractVersion")
                .or_else(|| r.get("reconciled_contract_version"))
        })
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    CreateAgentOptions {
        avatar,
        memory_budget,
        reflection_mode,
        allow_agent_scheduling,
        allow_agent_messaging,
        default_model,
        default_mode,
        default_plan,
        default_provider_options,
        place_display_names,
        disabled_plugin_ids,
        linked_skill_refs,
        proactive_posture,
        template_id,
        template_version,
        reconciled_contract_version,
        autonomy_patch: req.cloned(),
    }
}

fn push_agent(name: &str, engine: &str, purpose: &str) -> Value {
    push_agent_with_options(name, engine, purpose, CreateAgentOptions::default())
}

fn push_agent_with_options(
    name: &str,
    engine: &str,
    purpose: &str,
    options: CreateAgentOptions,
) -> Value {
    let agent_id = Uuid::new_v4().to_string();
    let now = now_ms();
    let safe_name = {
        let trimmed = plain_text(name, 80);
        if trimmed.is_empty() { "New Agent".to_string() } else { trimmed }
    };
    let safe_engine = teammate_engine(Some(engine));
    let safe_purpose = plain_text(purpose, 4000);
    let safe_brief = safe_purpose.clone();
    let default_plan = if safe_engine == "claude-code" {
        options.default_plan
    } else {
        options.default_plan.map(|_| false)
    };
    let resolved_default_mode = options
        .default_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some(crate::subagent_settings::global_default_access_mode()));
    let profile = {
        let mut state = agents().lock().unwrap();
        let next_order = state.len() as i32;
        let p = AgentProfile {
            id: agent_id.clone(),
            name: safe_name.clone(),
            engine: safe_engine.clone(),
            purpose: safe_purpose.clone(),
            brief: safe_brief.clone(),
            avatar: options.avatar.clone(),
            created_at_unix_ms: now,
            pinned: false,
            order: next_order,
            memory_budget: options.memory_budget,
            reflection_mode: options.reflection_mode.clone(),
            allow_agent_scheduling: options.allow_agent_scheduling,
            allow_agent_messaging: options.allow_agent_messaging,
            default_mode: resolved_default_mode.clone(),
            default_plan,
            default_model: options.default_model.clone(),
            default_provider_options: options.default_provider_options.clone(),
            place_display_names: options.place_display_names.clone(),
            disabled_plugin_ids: options.disabled_plugin_ids.clone(),
            proactive_posture: options.proactive_posture.clone(),
            default_node_id: None,
        };
        state.push(p.clone());
        p
    };
    persist();

    if options.template_id.is_some()
        || options.template_version.is_some()
        || options.reconciled_contract_version.is_some()
    {
        let _ = crate::persist::set_agent_provenance(
            &agent_id,
            &crate::persist::AgentProvenance {
                template_id: options.template_id.clone(),
                template_version: options.template_version,
                reconciled_contract_version: options.reconciled_contract_version,
            },
        );
    }

    if !options.linked_skill_refs.is_empty() {
        let _ = crate::persist::set_agent_linked_skill_refs(&agent_id, &options.linked_skill_refs);
    }

    let mind_root = crate::agent_mind::agents_root();
    if let Some(ref patch) = options.autonomy_patch {
        let has_autonomy_fields = patch.get("toolPolicies").is_some()
            || patch.get("maxTurnsPerRun").is_some()
            || patch.get("maxDurationSecs").is_some()
            || patch.get("failoverEngines").is_some()
            || patch.get("knowledgePacks").is_some()
            || patch.get("sensitivePathRules").is_some()
            || patch.get("sensitive_path_rules").is_some()
            || patch.get("memoryWriteApproval").is_some()
            || patch.get("memory_write_approval").is_some()
            || patch.get("gitStewardThreadHandoff").is_some()
            || patch.get("git_steward_thread_handoff").is_some();
        if has_autonomy_fields {
            let mut cfg = AgentAutonomyConfig::default();
            sanitize_autonomy_config_patch(patch, &mut cfg);
            let _ = save_agent_autonomy_config(&agent_id, &cfg);
            if patch.get("knowledgePacks").is_some() {
                let initial_ws_root =
                    resolve_agent_place_roots_only(&options.place_display_names)
                        .into_iter()
                        .next();
                sync_autonomy_knowledge_packs_to_mind(
                    &mind_root,
                    &agent_id,
                    &cfg,
                    initial_ws_root.as_deref(),
                );
            }
        }
    }

    let _ = crate::agent_mind::sync_agent_instructions(&mind_root, &agent_id);
    let mut base = serde_json::to_value(&profile).unwrap_or_else(|_| json!({
        "id": agent_id,
        "name": safe_name,
        "engine": safe_engine,
        "purpose": safe_purpose,
        "brief": safe_brief,
        "avatar": options.avatar,
        "createdAtUnixMs": now,
        "pinned": false,
        "order": profile.order,
        "defaultMode": resolved_default_mode,
        "defaultModel": options.default_model,
        "defaultProviderOptions": options.default_provider_options,
        "placeDisplayNames": options.place_display_names,
        "disabledPluginIds": options.disabled_plugin_ids,
        "proactivePosture": options.proactive_posture.as_deref().unwrap_or("on_demand"),
    }));
    if let Some(obj) = base.as_object_mut() {
        obj.insert(
            "proactivePosture".to_string(),
            json!(profile.effective_proactive_posture()),
        );
    }
    crate::remote::schedule_context_mirror_sync_debounced();
    merge_autonomy_into_json(base, &agent_id)
}

#[tauri::command]
pub fn create_agent(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).unwrap_or("New Agent");
    let engine = req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()).unwrap_or("antigravity");
    let purpose = req.and_then(|r| r.get("purpose")).or_else(|| req.and_then(|r| r.get("brief"))).and_then(|v| v.as_str()).unwrap_or("");
    let options = parse_create_options(req);
    push_agent_with_options(name, engine, purpose, options)
}

pub(crate) fn resolve_agent_default_workspace_id(
    req: Option<&Value>,
    agent: &AgentProfile,
) -> Option<String> {
    if let Some(explicit) = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit.to_string());
    }
    if agent.place_display_names.is_empty() {
        return None;
    }
    for raw in &agent.place_display_names {
        let place = raw.trim();
        if place.is_empty() {
            continue;
        }
        if let Some(ws_id) = find_matching_workspace_id_for_place(place) {
            return Some(ws_id);
        }
    }
    None
}

pub(crate) fn sync_agent_workspace_dependents(
    agent: &crate::persist::AgentProfile,
    mind_root: &Path,
) {
    let primary_ws_id = resolve_agent_default_workspace_id(None, agent);
    let place_roots = resolve_agent_place_roots_only(&agent.place_display_names);
    let authorized_ws_ids: Vec<String> = agent
        .place_display_names
        .iter()
        .filter_map(|p| find_matching_workspace_id_for_place(p))
        .collect();
    let primary_root: Option<PathBuf> = primary_ws_id
        .as_deref()
        .and_then(crate::persist::workspace_path)
        .map(PathBuf::from)
        .or_else(|| place_roots.first().cloned());

    let all_ws_roots: Vec<String> = crate::persist::workspaces()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .filter_map(|w| crate::persist::workspace_path(&w.id))
                .map(|p| normalize_comparable_path(&p))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let authorized_cmp_roots: Vec<String> = place_roots
        .iter()
        .map(|p| normalize_comparable_path(&p.to_string_lossy()))
        .filter(|s| !s.is_empty())
        .collect();
    let is_other_workspace_path = |raw: &str| -> bool {
        let cmp = normalize_comparable_path(raw);
        if cmp.is_empty() {
            return false;
        }
        let in_any_registered = all_ws_roots
            .iter()
            .any(|ws_root| path_within_or_equal(&cmp, ws_root));
        let in_authorized_place = authorized_cmp_roots
            .iter()
            .any(|auth_root| path_within_or_equal(&cmp, auth_root));
        in_any_registered && !in_authorized_place
    };

    if let Some(ref target_root) = primary_root {
        let target_display = plain_display_path(target_root);
        let target_cmp = normalize_comparable_path(&target_display);
        let should_align_pack = |pack_id: &str, current_root: &str| -> bool {
            if pack_id.starts_with("kp-") && pack_id.ends_with("-workspace") {
                normalize_comparable_path(current_root) != target_cmp
            } else {
                current_root.trim().is_empty() || is_other_workspace_path(current_root)
            }
        };

        let mut autonomy = load_agent_autonomy_config(&agent.id);
        let mut autonomy_changed = false;
        for pack in &mut autonomy.knowledge_packs {
            if should_align_pack(&pack.id, &pack.root_path) {
                pack.root_path = target_display.clone();
                autonomy_changed = true;
            }
        }
        if autonomy_changed {
            let _ = save_agent_autonomy_config(&agent.id, &autonomy);
        }

        let mut index = crate::agent_mind::knowledge::load_knowledge_index_at(mind_root, &agent.id);
        let mut aligned_pack_ids: Vec<String> = Vec::new();
        for pack in &mut index.packs {
            if should_align_pack(&pack.id, &pack.root) {
                pack.root = target_display.clone();
                aligned_pack_ids.push(pack.id.clone());
            }
        }
        if !aligned_pack_ids.is_empty() {
            index.entries.retain(|e| !aligned_pack_ids.contains(&e.pack_id));
            index.chunks.retain(|c| !aligned_pack_ids.contains(&c.pack_id));
            let _ = crate::agent_mind::knowledge::save_knowledge_index_at(
                mind_root,
                &agent.id,
                &index,
            );
        }
        if autonomy_changed || !aligned_pack_ids.is_empty() {
            sync_autonomy_knowledge_packs_to_mind(
                mind_root,
                &agent.id,
                &autonomy,
                Some(target_root.as_path()),
            );
            let allowed_roots =
                resolve_agent_authorized_roots(Some(&agent.id), Some(target_root.as_path()));
            let _ = crate::agent_mind::knowledge::reindex_knowledge_packs_at(
                mind_root,
                &agent.id,
                &allowed_roots,
            );
        }
    }

    if let Some(ref target_ws_id) = primary_ws_id {
        let now_ms = now_unix_ms();
        let mut routines_changed = false;
        if let Ok(mut list) = crate::persist::routines().lock() {
            for rec in list.iter_mut() {
                if rec.get("agentId").and_then(Value::as_str) != Some(agent.id.as_str()) {
                    continue;
                }
                let current_ws = rec
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let is_template_or_starter = rec
                    .get("author")
                    .and_then(Value::as_str)
                    .is_some_and(|a| a == "template")
                    || rec.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    || rec
                        .get("templateRoutineId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                let should_rebind = if is_template_or_starter {
                    current_ws != target_ws_id.as_str()
                } else {
                    current_ws.is_empty() || !authorized_ws_ids.iter().any(|id| id == current_ws)
                };
                if should_rebind {
                    if let Some(obj) = rec.as_object_mut() {
                        obj.insert("workspaceId".to_string(), json!(target_ws_id));
                        obj.insert("updatedAtUnixMs".to_string(), json!(now_ms));
                        routines_changed = true;
                    }
                }
            }
        }
        if routines_changed {
            persist();
        }
    }

    let idle_thread_ids: Vec<String> = threads()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .filter_map(|thread| {
                    if thread.get("profileId").and_then(Value::as_str) != Some(agent.id.as_str()) {
                        return None;
                    }
                    let status_running = thread
                        .get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| matches!(s, "running" | "streaming"));
                    if status_running {
                        return None;
                    }
                    let tid = thread
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?;
                    Some(tid.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    let invalidate_ids: Vec<String> = idle_thread_ids
        .into_iter()
        .filter(|tid| !crate::chat::is_turn_running(tid))
        .collect();
    if !invalidate_ids.is_empty() {
        if let Ok(mut manager) = crate::chat::runtime::session_manager().lock() {
            for tid in invalidate_ids {
                manager.invalidate_session(&tid);
            }
        }
    }
}

#[tauri::command]
pub async fn pick_agent_place_folder(
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose a project folder for agent Places")
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("pick_agent_place_folder task failed: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("Invalid selected folder path: {e}"))?;
    Ok(Some(plain_display_path(&path)))
}

#[tauri::command]
pub fn update_agent_profile(request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or("c3333333-3333-4333-8333-333333333333");
    let name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).unwrap_or("");
    let brief = req.and_then(|r| r.get("brief")).or_else(|| req.and_then(|r| r.get("purpose"))).and_then(|v| v.as_str()).unwrap_or("");
    let new_engine = req.and_then(|r| r.get("engine")).and_then(|v| v.as_str());
    let has_avatar_key = req
        .and_then(|r| r.as_object())
        .is_some_and(|o| o.contains_key("avatar"));
    let avatar = req.and_then(|r| r.get("avatar")).and_then(|v| if v.is_null() { None } else if v.is_string() { v.as_str().map(|s| s.to_string()) } else { Some(v.to_string()) });
    let memory_budget = req.and_then(|r| r.get("memoryBudget")).and_then(|v| v.as_i64());
    let reflection_mode = req.and_then(|r| r.get("reflectionMode")).and_then(|v| v.as_str()).map(|s| s.to_string());
    let allow_agent_scheduling = req.and_then(|r| r.get("allowAgentScheduling")).and_then(|v| v.as_bool());
    let allow_agent_messaging = req.and_then(|r| r.get("allowAgentMessaging")).and_then(|v| v.as_bool());
    let has_default_mode_key = req
        .and_then(|r| r.as_object())
        .is_some_and(|o| o.contains_key("defaultMode"));
    let default_mode = req.and_then(|r| r.get("defaultMode")).and_then(|v| {
        if v.is_null() {
            None
        } else {
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| {
                    crate::subagent_settings::normalize_access_mode(s)
                        .map(str::to_string)
                        .unwrap_or_else(|| s.to_string())
                })
        }
    });
    let sync_routines = req
        .and_then(|r| {
            r.get("syncRoutines")
                .or_else(|| r.get("sync_routines"))
        })
        .and_then(parse_optional_bool)
        .unwrap_or(true);
    let default_plan = req.and_then(|r| r.get("defaultPlan")).and_then(|v| {
        if let Some(b) = v.as_bool() {
            Some(b)
        } else if let Some(s) = v.as_str() {
            Some(s == "true" || s == "1")
        } else {
            None
        }
    });
    let default_model = req.and_then(|r| r.get("defaultModel")).and_then(|v| if v.is_null() { None } else { v.as_str().map(|s| s.to_string()) });
    let default_provider_options: Option<Vec<Value>> = req
        .and_then(|r| r.get("defaultProviderOptions"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.clone());
    let place_display_names: Option<Vec<String>> = req
        .and_then(|r| r.get("placeDisplayNames"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|s| s.as_str().map(String::from)).collect());
    let disabled_plugin_ids: Option<Vec<String>> = req
        .and_then(|r| r.get("disabledPluginIds").or_else(|| r.get("disabledPluginIDs")))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|s| s.as_str().map(String::from)).collect());
    let proactive_posture_patch: Option<String> = match req
        .and_then(|r| r.get("proactivePosture").or_else(|| r.get("proactive_posture")))
    {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => match normalize_proactive_posture(raw) {
            Some(norm) => Some(norm.to_string()),
            None => {
                return json!({
                    "error": format!("Invalid proactivePosture '{raw}'. Expected 'on_demand', 'proactive', or 'autonomous'."),
                    "code": "invalid_proactive_posture",
                    "valid": false
                });
            }
        },
        Some(_) => {
            return json!({
                "error": "Invalid proactivePosture value. Expected 'on_demand', 'proactive', or 'autonomous'.",
                "code": "invalid_proactive_posture",
                "valid": false
            });
        }
    };
    let sync_starter_routines = req
        .and_then(|r| {
            r.get("syncStarterRoutines")
                .or_else(|| r.get("sync_starter_routines"))
        })
        .and_then(parse_optional_bool);

    let mut items = agents().lock().unwrap();
    if let Some(agent) = items.iter_mut().find(|a| a.id == agent_id) {
        if !name.trim().is_empty() {
            agent.name = name.trim().to_string();
        }
        if !brief.trim().is_empty() {
            agent.purpose = brief.trim().to_string();
            agent.brief = brief.trim().to_string();
        }
        if let Some(eng) = new_engine {
            let eng_clean = teammate_engine(Some(eng));
            if agent.engine != eng_clean {
                agent.engine = eng_clean.clone();
                if eng_clean != "claude-code" {
                    agent.default_plan = Some(false);
                }
                agent.default_model = None;
                agent.default_provider_options = vec![];
            }
        }
        if has_avatar_key {
            agent.avatar = avatar;
        }
        if let Some(mb) = memory_budget {
            agent.memory_budget = Some(mb);
        }
        if reflection_mode.is_some() {
            agent.reflection_mode = reflection_mode;
        }
        if let Some(sched) = allow_agent_scheduling {
            agent.allow_agent_scheduling = Some(sched);
        }
        if let Some(msg) = allow_agent_messaging {
            agent.allow_agent_messaging = Some(msg);
        }
        let default_mode_changed = has_default_mode_key;
        if has_default_mode_key {
            agent.default_mode = default_mode;
        }
        if default_plan.is_some() {
            if agent.engine == "claude-code" {
                agent.default_plan = default_plan;
            } else {
                agent.default_plan = Some(false);
            }
        }
        if default_model.is_some() {
            agent.default_model = default_model;
        }
        if let Some(opts) = default_provider_options {
            agent.default_provider_options = opts;
        }
        if let Some(ref places) = place_display_names {
            agent.place_display_names = places.clone();
        }
        if let Some(plugins) = disabled_plugin_ids {
            agent.disabled_plugin_ids = plugins;
        }
        let prev_posture = agent.effective_proactive_posture().to_string();
        if let Some(next_posture_val) = proactive_posture_patch {
            agent.proactive_posture = Some(next_posture_val);
        }
        let next_posture = agent.effective_proactive_posture().to_string();
        let posture_changed = prev_posture != next_posture;

        let cloned = agent.clone();
        drop(items);
        if default_mode_changed {
            let effective_mode = cloned
                .default_mode
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(crate::subagent_settings::global_default_access_mode);
            if let Ok(mut list) = threads().lock() {
                for thread in list.iter_mut() {
                    if thread.get("profileId").and_then(Value::as_str) != Some(agent_id) {
                        continue;
                    }
                    let tid = thread
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let is_running = !tid.is_empty() && crate::chat::is_turn_running(tid);
                    let status_running = thread
                        .get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| matches!(s, "running" | "streaming"));
                    if !is_running && !status_running {
                        if let Some(obj) = thread.as_object_mut() {
                            obj.insert("mode".to_string(), Value::String(effective_mode.clone()));
                        }
                    }
                }
            }
            if sync_routines {
                let routine_mode = crate::routines::routine_permission_for_agent_mode(&effective_mode);
                let _ = crate::routines::sync_agent_routines_permission_mode(agent_id, routine_mode);
            }
        }
        let mind_root = crate::agent_mind::agents_root();
        if let Some(req_val) = req {
            if let Some(raw_refs) = parse_string_list(Some(req_val), &["linkedSkillRefs", "linked_skill_refs"]) {
                let clean_refs = filter_valid_linked_skill_refs(&raw_refs);
                let _ = crate::persist::set_agent_linked_skill_refs(agent_id, &clean_refs);
            }
            let mut cfg = load_agent_autonomy_config(agent_id);
            sanitize_autonomy_config_patch(req_val, &mut cfg);
            let _ = save_agent_autonomy_config(agent_id, &cfg);
            if req_val.get("knowledgePacks").is_some() {
                sync_autonomy_knowledge_packs_to_mind(&mind_root, agent_id, &cfg, None);
            }
            if let Some(obj) = req_val.as_object() {
                let has_prov_key = obj.contains_key("templateId")
                    || obj.contains_key("template_id")
                    || obj.contains_key("templateVersion")
                    || obj.contains_key("template_version")
                    || obj.contains_key("reconciledContractVersion")
                    || obj.contains_key("reconciled_contract_version");
                if has_prov_key {
                    let mut prov = crate::persist::get_agent_provenance(agent_id);
                    if let Some(val) = obj.get("templateId").or_else(|| obj.get("template_id")) {
                        prov.template_id = val
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                    }
                    if let Some(val) = obj.get("templateVersion").or_else(|| obj.get("template_version")) {
                        prov.template_version = if val.is_null() {
                            None
                        } else {
                            val.as_u64().and_then(|v| u32::try_from(v).ok())
                        };
                    }
                    if let Some(val) = obj
                        .get("reconciledContractVersion")
                        .or_else(|| obj.get("reconciled_contract_version"))
                    {
                        prov.reconciled_contract_version = if val.is_null() {
                            None
                        } else {
                            val.as_u64().and_then(|v| u32::try_from(v).ok())
                        };
                    }
                    let _ = crate::persist::set_agent_provenance(agent_id, &prov);
                }
            }
        }
        persist();
        let should_sync_starter = sync_starter_routines == Some(true)
            || (posture_changed
                && next_posture == "on_demand"
                && sync_starter_routines != Some(false));
        if should_sync_starter {
            let default_ws_id = resolve_agent_default_workspace_id(req, &cloned);
            crate::routines::ensure_starter_routine_for_posture(
                &cloned.id,
                &cloned.name,
                &next_posture,
                default_ws_id.as_deref(),
            );
        }
        if place_display_names.is_some() {
            sync_agent_workspace_dependents(&cloned, &mind_root);
        }
        let _ = crate::agent_mind::sync_agent_instructions(&mind_root, agent_id);
        let mut base = serde_json::to_value(&cloned).unwrap_or_else(|_| agent_profile_json(agent_id));
        if let Some(obj) = base.as_object_mut() {
            obj.insert(
                "proactivePosture".to_string(),
                json!(cloned.effective_proactive_posture()),
            );
        }
        crate::remote::schedule_context_mirror_sync_debounced();
        return merge_autonomy_into_json(base, agent_id);
    }
    drop(items);
    agent_profile_json(agent_id)
}

/// Applies the global default access mode across all persisted agents, routines, and idle
/// agent/routine threads, returning `(agents_updated, routines_updated, threads_updated)`.
pub fn apply_global_access_mode_to_existing(access_mode: &str) -> (usize, usize, usize) {
    let target_mode = crate::subagent_settings::normalize_access_mode(access_mode)
        .unwrap_or(crate::subagent_settings::DEFAULT_GLOBAL_ACCESS_MODE);

    let mut agents_updated = 0usize;
    if let Ok(mut list) = agents().lock() {
        for agent in list.iter_mut() {
            let current = agent
                .default_mode
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if current != Some(target_mode) {
                agent.default_mode = Some(target_mode.to_string());
                agents_updated += 1;
            }
        }
    }

    let mut threads_updated = 0usize;
    if let Ok(mut list) = threads().lock() {
        for thread in list.iter_mut() {
            let is_agent_or_routine = thread
                .get("profileId")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
                || thread
                    .get("routineId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
            if !is_agent_or_routine {
                continue;
            }
            let tid = thread
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let is_running = !tid.is_empty() && crate::chat::is_turn_running(&tid);
            let status_running = thread
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|s| matches!(s, "running" | "streaming"));
            if is_running || status_running {
                continue;
            }
            let current = thread.get("mode").and_then(Value::as_str).unwrap_or("");
            if current != target_mode {
                if let Some(obj) = thread.as_object_mut() {
                    obj.insert("mode".to_string(), Value::String(target_mode.to_string()));
                    if target_mode != "fullAccess" {
                        obj.insert("riskyCommandsApproved".to_string(), Value::Null);
                        if !tid.is_empty() {
                            crate::chat::runtime::pipeline::clear_thread_risky_commands_approval_ram(&tid);
                        }
                    }
                    threads_updated += 1;
                }
            }
        }
    }

    let routine_mode = crate::routines::routine_permission_for_agent_mode(target_mode);
    let routines_updated = crate::routines::sync_all_routines_permission_mode(routine_mode);

    if agents_updated > 0 || threads_updated > 0 {
        persist();
    }
    (agents_updated, routines_updated, threads_updated)
}

pub fn ensure_argos_primary_agent() -> Result<AgentProfile, String> {
    let mind_root = crate::agent_mind::agents_root();
    ensure_argos_primary_agent_at(&mind_root)
}

pub fn ensure_argos_primary_agent_at(mind_root: &Path) -> Result<AgentProfile, String> {
    let mut should_persist = false;
    let argos_profile = {
        let mut state = agents()
            .lock()
            .map_err(|e| format!("Failed to lock agents store: {e}"))?;
        if let Some(existing) = state.iter_mut().find(|a| is_argos_primary_agent_id(&a.id)) {
            if !existing.pinned {
                existing.pinned = true;
                should_persist = true;
            }
            if existing.allow_agent_scheduling.is_none() {
                existing.allow_agent_scheduling = Some(true);
                should_persist = true;
            }
            if existing.allow_agent_messaging.is_none() {
                existing.allow_agent_messaging = Some(true);
                should_persist = true;
            }
            existing.clone()
        } else {
            let mut seeded = default_argos_primary_agent();
            seeded.pinned = true;
            seeded.order = 0;
            for (idx, existing) in state.iter_mut().enumerate() {
                if existing.order <= 0 {
                    existing.order = (idx as i32) + 1;
                }
            }
            state.insert(0, seeded.clone());
            should_persist = true;
            seeded
        }
    };
    if should_persist {
        persist();
    }

    let argos_tpl = crate::agent_templates::find_agent_template("argos");
    if crate::persist::get_agent_provenance(ARGOS_PRIMARY_AGENT_ID)
        .template_id
        .is_none()
    {
        let _ = crate::persist::set_agent_provenance(
            ARGOS_PRIMARY_AGENT_ID,
            &crate::persist::AgentProvenance {
                template_id: Some("argos".to_string()),
                template_version: Some(argos_tpl.map(|t| t.version).unwrap_or(2)),
                reconciled_contract_version: None,
            },
        );
    }

    let mut cfg = load_agent_autonomy_config(ARGOS_PRIMARY_AGENT_ID);
    let mut cfg_changed = false;
    if let Some(tpl) = argos_tpl {
        for (fam, verdict) in tpl.tool_policies {
            if !cfg.tool_policies.contains_key(*fam) {
                cfg.tool_policies
                    .insert((*fam).to_string(), (*verdict).to_string());
                cfg_changed = true;
            }
        }
        if cfg.max_turns_per_run.is_none() {
            cfg.max_turns_per_run = Some(tpl.max_turns_per_run);
            cfg_changed = true;
        }
        if cfg.max_duration_secs.is_none() {
            cfg.max_duration_secs = Some(tpl.max_duration_secs);
            cfg_changed = true;
        }
        if cfg.memory_write_approval.is_none() {
            cfg.memory_write_approval = Some(tpl.memory_write_approval);
            cfg_changed = true;
        }
    } else {
        for fam in CANONICAL_TOOL_FAMILIES {
            if !cfg.tool_policies.contains_key(*fam) {
                cfg.tool_policies
                    .insert((*fam).to_string(), "allow".to_string());
                cfg_changed = true;
            }
        }
    }
    if cfg_changed {
        save_agent_autonomy_config(ARGOS_PRIMARY_AGENT_ID, &cfg)?;
    }

    let argos_dir = mind_root.join(ARGOS_PRIMARY_AGENT_ID);
    std::fs::create_dir_all(&argos_dir)
        .map_err(|e| format!("Failed to create Argos mind directory: {e}"))?;

    let soul_path = argos_dir.join("SOUL.md");
    if !soul_path.exists() {
        let soul_body = argos_tpl
            .map(|t| t.soul_template)
            .unwrap_or("## Identity & Demeanor\nCalm, decisive primary coordinator who speaks with one unified voice across chat, orb, and companion bar.\n");
        let _ = crate::agent_templates::write_soul_template_at(
            mind_root,
            ARGOS_PRIMARY_AGENT_ID,
            soul_body,
        )?;
    }

    let memory_md_path = argos_dir.join("MEMORY.md");
    let memory_txt_path = argos_dir.join("memory.txt");
    if !memory_md_path.exists() && !memory_txt_path.exists() {
        std::fs::write(
            &memory_md_path,
            "# Argos Memory\n\nPrimary system coordinator memory shared across chat and voice.\n",
        )
        .map_err(|e| format!("Failed to initialize Argos MEMORY.md: {e}"))?;
        let _ = crate::agent_mind::sync_memory_files_at(mind_root, ARGOS_PRIMARY_AGENT_ID);
    }

    let user_md_path = argos_dir.join("USER.md");
    if !user_md_path.exists() {
        std::fs::write(
            &user_md_path,
            "# Builder Profile\n\nShared builder preferences for Argos across chat and voice.\n",
        )
        .map_err(|e| format!("Failed to initialize Argos USER.md: {e}"))?;
    }

    if !argos_dir.join("AGENTS.md").exists() {
        let _ = crate::agent_mind::sync_agent_instructions(mind_root, ARGOS_PRIMARY_AGENT_ID);
    }

    Ok(argos_profile)
}

#[tauri::command]
pub fn delete_agent_profile(request: Option<Value>) -> Value {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or("c3333333-3333-4333-8333-333333333333");
    if is_argos_primary_agent_id(agent_id) {
        return json!({
            "schemaVersion": 1,
            "agentId": agent_id,
            "deleted": false,
            "cleanupPending": false,
            "error": "Argos is the primary system agent and cannot be deleted."
        });
    }
    {
        let mut state = agents().lock().unwrap();
        state.retain(|a| a.id != agent_id);
    }
    persist();
    crate::remote::schedule_context_mirror_sync_debounced();
    json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "deleted": true,
        "cleanupPending": false
    })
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

fn drafts_path() -> PathBuf {
    studio_dir().join("agent-drafts.json")
}

fn installs_path() -> PathBuf {
    studio_dir().join("agent-installs.json")
}

fn read_json_array(path: &PathBuf) -> Vec<Value> {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<Value>>(&bytes).ok())
        .unwrap_or_default()
}

fn write_json_array(path: &PathBuf, items: &[Value]) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(items) {
        let _ = std::fs::write(path, bytes);
    }
}

fn clean_role_name(seed: &str) -> String {
    let lower = seed.to_lowercase();

    // 1. Semantic role detection (Spanish & English)
    let archetypes: &[(&[&str], &str)] = &[
        (&["arquitect", "architect", "estructura", "system design", "codegraph"], "Software Architect"),
        (&["frontend", "ui", "ux", "react", "css", "interfaz", "visual", "diseño", "tailwind"], "Frontend & UI Specialist"),
        (&["backend", "rust", "tauri", "api", "base de datos", "database", "sql", "servidor"], "Backend & Systems Engineer"),
        (&["seguridad", "security", "audit", "vulnerab", "pentest", "auth"], "Security Auditor"),
        (&["bug", "debug", "error", "fallo", "crash", "root cause", "arreglar", "corregir"], "Root-Cause Debugger"),
        (&["test", "qa", "prueba", "calidad", "vitest", "playwright", "coverage"], "QA & Testing Specialist"),
        (&["review", "revis", "pr", "pull request", "calidad de código", "code quality"], "Code Reviewer"),
        (&["release", "deploy", "ci/cd", "version", "actualizacion", "build", "devops"], "Release & DevOps Engineer"),
        (&["doc", "readme", "guía", "guide", "redac", "writer", "content", "post"], "Technical Writer"),
        (&["performance", "rendimiento", "optimiz", "bundle", "velocidad", "memory"], "Performance Optimizer"),
    ];

    for (keywords, role_title) in archetypes {
        if keywords.iter().any(|k| lower.contains(k)) {
            return (*role_title).to_string();
        }
    }

    // 2. Fallback: strip conversational filler (ES + EN) and extract meaningful nouns
    let first_line = seed.lines().find(|l| !l.trim().is_empty()).unwrap_or("").trim();
    if first_line.is_empty() {
        return "Specialist Agent".to_string();
    }

    let stopwords = [
        "quiero", "necesito", "busco", "crea", "crear", "hacer", "un", "una", "el", "la", "los", "las",
        "agente", "agent", "asistente", "bot", "que", "se", "encargue", "dedique", "ayude", "para",
        "por", "favor", "con", "en", "de", "del", "al", "como", "no", "hay", "solamente", "solo",
        "también", "tambien", "este", "esta", "eso", "algo", "así", "asi", "todo", "toda", "parte",
        "i", "need", "want", "an", "a", "the", "to", "that", "who", "can", "will", "for", "own",
        "write", "create", "build", "review", "maintain", "develop", "manage", "inspect", "handle",
    ];

    let meaningful: Vec<String> = first_line
        .split(|c: char| !c.is_alphanumeric() && c != '-' && c != '/')
        .filter(|w| !w.is_empty())
        .filter(|w| {
            let lw = w.to_lowercase();
            lw.len() > 2 && !stopwords.contains(&lw.as_str())
        })
        .take(3)
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => {
                    let mut s = String::new();
                    s.extend(first.to_uppercase());
                    for rest in chars {
                        s.push(rest.to_ascii_lowercase());
                    }
                    s
                }
                None => String::new(),
            }
        })
        .filter(|w| !w.is_empty())
        .collect();

    if meaningful.is_empty() {
        "Specialist Agent".to_string()
    } else {
        plain_text(&meaningful.join(" "), 48)
    }
}

fn draft_copy(seed: &str) -> (String, String) {
    let brief_source = plain_text(seed, 8000);
    if brief_source.is_empty() {
        return ("Specialist Agent".to_string(), "Autonomous specialist assistant for project tasks.".to_string());
    }
    let name = clean_role_name(&brief_source);
    let brief = if brief_source.contains("## Role") || brief_source.contains("## Standards") {
        brief_source
    } else {
        format!(
            "{}\n\n## Execution Standards\n- Analyze relevant files and context before proposing or applying changes.\n- Follow existing codebase architecture, naming conventions, and typing rules.\n- Verify changes with concrete checks or tests and explain trade-offs clearly.",
            brief_source
        )
    };
    (name, brief)
}

fn draft_provider_for_engine(engine: &str) -> Option<&'static str> {
    match engine.trim().to_ascii_lowercase().as_str() {
        "antigravity" | "agy" => Some("antigravity"),
        "claude-code" | "claude" => Some("claude"),
        "codex" => Some("codex"),
        "cursor" => Some("cursor"),
        "grok" => Some("grok"),
        "open-code" | "opencode" => Some("opencode"),
        "gemini" => Some("gemini"),
        _ => None,
    }
}

fn draft_provider_id_from_label(label: &str) -> Option<&'static str> {
    match label.trim().to_ascii_lowercase().as_str() {
        "antigravity" => Some("antigravity"),
        "codex" => Some("codex"),
        "claude" => Some("claude"),
        "cursor" => Some("cursor"),
        "grok" => Some("grok"),
        "opencode" => Some("opencode"),
        "gemini" => Some("gemini"),
        _ => None,
    }
}

fn extract_json_object_str(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Strip markdown code fences if present
    let without_fences = if trimmed.starts_with("```") {
        let mut lines: Vec<&str> = trimmed.lines().collect();
        if !lines.is_empty() && lines[0].trim().starts_with("```") {
            lines.remove(0);
        }
        if lines.last().is_some_and(|l| l.trim() == "```") {
            lines.pop();
        }
        lines.join("\n")
    } else {
        trimmed.to_string()
    };
    let start = without_fences.find('{')?;
    let end = without_fences.rfind('}')?;
    if end <= start {
        return None;
    }
    Some(without_fences[start..=end].to_string())
}

fn parse_draft_json(raw: &str) -> Option<(String, String)> {
    // Direct JSON or fenced JSON
    if let Some(json_str) = extract_json_object_str(raw) {
        if let Ok(val) = serde_json::from_str::<Value>(&json_str) {
            let name = val.get("name").and_then(Value::as_str).map(|s| plain_text(s, 48)).unwrap_or_default();
            let brief = val.get("brief").and_then(Value::as_str).map(|s| plain_text(s, 8000)).unwrap_or_default();
            if !name.is_empty() && !brief.is_empty() {
                return Some((name, brief));
            }
        }
    }
    // NDJSON stream fallback: collect assistant text chunks
    let mut collected = String::new();
    for line in raw.lines() {
        let Ok(val) = serde_json::from_str::<Value>(line.trim()) else {
            continue;
        };
        if let Some(text) = val
            .get("text")
            .or_else(|| val.get("delta"))
            .or_else(|| val.get("content"))
            .and_then(Value::as_str)
        {
            collected.push_str(text);
        } else if let Some(msg) = val
            .get("message")
            .and_then(|m| m.get("content"))
            .and_then(Value::as_array)
        {
            for part in msg {
                if let Some(t) = part.get("text").and_then(Value::as_str) {
                    collected.push_str(t);
                }
            }
        }
    }
    if !collected.is_empty() {
        if let Some(json_str) = extract_json_object_str(&collected) {
            if let Ok(val) = serde_json::from_str::<Value>(&json_str) {
                let name = val.get("name").and_then(Value::as_str).map(|s| plain_text(s, 48)).unwrap_or_default();
                let brief = val.get("brief").and_then(Value::as_str).map(|s| plain_text(s, 8000)).unwrap_or_default();
                if !name.is_empty() && !brief.is_empty() {
                    return Some((name, brief));
                }
            }
        }
    }
    None
}

fn run_provider_draft_prompt(provider: &str, prompt: &str) -> Result<String, String> {
    use std::time::Duration;

    if cfg!(test) {
        let _ = (provider, prompt);
        return Err("live provider draft disabled in unit tests".to_string());
    }

    let values = crate::chat::runtime::spawn::SendValues {
        connection_id: None,
        model: None,
        session_id: None,
        supported_endpoint: None,
        verified_endpoints: &[],
        agent: None,
    };
    let plan = crate::chat::runtime::spawn::build_spawn(provider, "readOnly", &values, None, prompt)?;
    let args_refs: Vec<&str> = plan.args.iter().map(String::as_str).collect();
    let output = crate::hidden_exec::run(&plan.program, &args_refs, Duration::from_secs(12))
        .map_err(|e| format!("spawn failed: {e}"))?;
    if output.timed_out {
        return Err("draft generation timed out".to_string());
    }
    let stdout = output.stdout_lossy();
    if output.success() && !stdout.trim().is_empty() {
        return Ok(stdout);
    }
    Err(format!("provider exited with status {:?}", output.code))
}

pub(crate) fn draft_agent_with_runner<F>(seed: &str, desired_engine: &str, mut runner: F) -> (String, String)
where
    F: FnMut(&str, &str) -> Result<String, String>,
{
    let brief_source = plain_text(seed, 8000);
    if brief_source.is_empty() {
        return draft_copy(seed);
    }

    let prompt = format!(
        "Create a concise specialist AI agent profile for this request:\n\"{}\"\n\nRespond ONLY with valid JSON matching:\n{{\"name\":\"<2-4 word role name>\",\"brief\":\"<clear markdown charter with ## Role and ## Execution Standards>\"}}",
        brief_source
    );

    let mut candidates: Vec<&'static str> = Vec::new();
    if let Some(preferred) = draft_provider_for_engine(desired_engine) {
        candidates.push(preferred);
    }
    for label in crate::chat::runtime::spawn::list_available_providers() {
        if let Some(pid) = draft_provider_id_from_label(label) {
            if !candidates.contains(&pid) {
                candidates.push(pid);
            }
        }
    }

    for provider in candidates {
        if let Ok(raw) = runner(provider, &prompt) {
            if let Some((name, brief)) = parse_draft_json(&raw) {
                return (name, brief);
            }
        }
    }

    draft_copy(seed)
}

#[tauri::command]
pub fn draft_agent_with_ai(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let request_id = req
        .and_then(|r| r.get("requestId"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let seed = req.and_then(|r| r.get("seed")).and_then(|v| v.as_str()).unwrap_or("");
    let engine = teammate_engine(req.and_then(|r| r.get("desiredEngine")).and_then(|v| v.as_str()));
    let (name, brief) = draft_agent_with_runner(seed, &engine, run_provider_draft_prompt);
    let mut drafts = read_json_array(&drafts_path());
    drafts.retain(|draft| draft.get("requestId").and_then(|v| v.as_str()) != Some(request_id.as_str()));
    drafts.push(json!({
        "requestId": request_id,
        "name": name,
        "brief": brief,
        "engine": engine,
        "agentId": Value::Null,
        "idempotencyKey": Value::Null,
        "cleanupPending": false
    }));
    write_json_array(&drafts_path(), &drafts);
    json!({
        "schemaVersion": 1,
        "requestId": request_id,
        "draft": { "name": name, "brief": brief }
    })
}

#[tauri::command]
pub fn accept_agent_draft(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let request_id = req.and_then(|r| r.get("requestId")).and_then(|v| v.as_str()).unwrap_or("");
    let idempotency_key = req.and_then(|r| r.get("idempotencyKey")).and_then(|v| v.as_str()).unwrap_or("");
    let custom_name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
    let custom_brief = req.and_then(|r| r.get("brief")).and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
    let custom_engine = req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()).map(|s| s.trim()).filter(|s| !s.is_empty());
    let mut options = parse_create_options(req);
    if let Some(raw_posture) =
        req.and_then(|r| r.get("proactivePosture").or_else(|| r.get("proactive_posture")))
    {
        match raw_posture {
            Value::Null => {}
            Value::String(raw) => match normalize_proactive_posture(raw) {
                Some(norm) => options.proactive_posture = Some(norm.to_string()),
                None => {
                    return json!({
                        "error": format!("Invalid proactivePosture '{raw}'. Expected 'on_demand', 'proactive', or 'autonomous'."),
                        "code": "invalid_proactive_posture",
                        "valid": false
                    });
                }
            },
            _ => {
                return json!({
                    "error": "Invalid proactivePosture value. Expected 'on_demand', 'proactive', or 'autonomous'.",
                    "code": "invalid_proactive_posture",
                    "valid": false
                });
            }
        }
    }
    let sync_starter_routines = req
        .and_then(|r| {
            r.get("syncStarterRoutines")
                .or_else(|| r.get("sync_starter_routines"))
        })
        .and_then(parse_optional_bool);

    let mut drafts = read_json_array(&drafts_path());
    let position = drafts.iter().position(|draft| {
        draft.get("requestId").and_then(|v| v.as_str()) == Some(request_id) && !request_id.is_empty()
    });
    let Some(index) = position else {
        let created = push_agent_with_options(
            custom_name.unwrap_or("New Agent"),
            custom_engine.unwrap_or("antigravity"),
            custom_brief.unwrap_or(""),
            options,
        );
        if sync_starter_routines == Some(true) {
            if let (Some(aid), Some(aname), Some(posture)) = (
                created.get("id").and_then(Value::as_str),
                created.get("name").and_then(Value::as_str),
                created.get("proactivePosture").and_then(Value::as_str),
            ) {
                let ws_id = req
                    .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                crate::routines::ensure_starter_routine_for_posture(aid, aname, posture, ws_id);
            }
        }
        return created;
    };
    if let Some(agent_id) = drafts[index].get("agentId").and_then(|v| v.as_str()) {
        if !agent_id.is_empty() {
            return agent_profile_json(agent_id);
        }
    }
    if options.proactive_posture.is_none() {
        options.proactive_posture = drafts[index]
            .get("proactivePosture")
            .or_else(|| drafts[index].get("proactive_posture"))
            .and_then(Value::as_str)
            .and_then(normalize_proactive_posture)
            .map(str::to_string);
    }
    let name = custom_name
        .map(|s| s.to_string())
        .or_else(|| drafts[index].get("name").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "New Agent".to_string());
    let brief = custom_brief
        .map(|s| s.to_string())
        .or_else(|| drafts[index].get("brief").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_default();
    let engine = custom_engine
        .map(|s| teammate_engine(Some(s)))
        .or_else(|| drafts[index].get("engine").and_then(|v| v.as_str()).map(|s| s.to_string()))
        .unwrap_or_else(|| "antigravity".to_string());
    let created = push_agent_with_options(&name, &engine, &brief, options);
    if sync_starter_routines == Some(true) {
        if let (Some(aid), Some(aname), Some(posture)) = (
            created.get("id").and_then(Value::as_str),
            created.get("name").and_then(Value::as_str),
            created.get("proactivePosture").and_then(Value::as_str),
        ) {
            let ws_id = req
                .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            crate::routines::ensure_starter_routine_for_posture(aid, aname, posture, ws_id);
        }
    }
    drafts[index]["agentId"] = created.get("id").cloned().unwrap_or(Value::Null);
    drafts[index]["idempotencyKey"] = json!(idempotency_key);
    drafts[index]["cleanupPending"] = json!(false);
    write_json_array(&drafts_path(), &drafts);
    created
}

#[tauri::command]
pub fn abandon_agent_draft(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let request_id = req.and_then(|r| r.get("requestId")).and_then(|v| v.as_str()).unwrap_or("");
    let mut drafts = read_json_array(&drafts_path());
    if let Some(draft) = drafts.iter_mut().find(|draft| draft.get("requestId").and_then(|v| v.as_str()) == Some(request_id)) {
        draft["cleanupPending"] = json!(true);
        draft["name"] = json!("");
        draft["brief"] = json!("");
    }
    write_json_array(&drafts_path(), &drafts);
    Value::Null
}

#[tauri::command]
pub fn cancel_agent_draft(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let request_id = req.and_then(|r| r.get("requestId")).and_then(|v| v.as_str()).unwrap_or("");
    let mut drafts = read_json_array(&drafts_path());
    drafts.retain(|draft| {
        draft.get("requestId").and_then(|v| v.as_str()) != Some(request_id)
            || draft.get("agentId").and_then(|v| v.as_str()).is_some()
    });
    write_json_array(&drafts_path(), &drafts);
    Value::Null
}

#[tauri::command]
pub fn retry_agent_draft_cleanup(_request: Option<Value>) -> Value {
    let mut drafts = read_json_array(&drafts_path());
    drafts.retain(|draft| draft.get("cleanupPending").and_then(|v| v.as_bool()) != Some(true));
    write_json_array(&drafts_path(), &drafts);
    Value::Null
}

pub const DEFAULT_RAIL_CONVERSATIONS_LIMIT: usize = 3;

#[tauri::command]
pub async fn list_agent_rail_activity(request: Option<Value>) -> Result<Vec<Value>, String> {
    tokio::task::spawn_blocking(move || list_agent_rail_activity_sync(request))
        .await
        .map_err(|e| e.to_string())
}

pub fn list_agent_rail_activity_sync(request: Option<Value>) -> Vec<Value> {
    let conversations_limit = request_body(&request)
        .and_then(|req| req.get("conversationsLimit").or_else(|| req.get("limit")))
        .and_then(Value::as_u64)
        .map(|n| (n as usize).clamp(1, 64))
        .unwrap_or(DEFAULT_RAIL_CONVERSATIONS_LIMIT);
    let agent_rows = agents().lock().unwrap().clone();
    let thread_rows = threads().lock().unwrap().clone();
    let running = {
        let live = live_turns().lock().unwrap();
        let mut rows = Vec::new();
        for (thread_id, run_id) in &live.by_thread {
            let Some(run) = live.runs.get(run_id) else { continue };
            if run.finished {
                continue;
            }
            let line = run
                .assistant_text
                .lines()
                .rev()
                .find(|line| !line.trim().is_empty())
                .map(|line| line.chars().take(240).collect::<String>());
            rows.push((thread_id.clone(), line, run.started_at_ms));
        }
        rows
    };
    let active_autopilot = crate::local_autopilot::active_autopilot_agent_ids();
    let active_routines = crate::routines::active_routine_agent_ids();
    let active_playbooks = crate::agent_playbooks::active_playbook_agent_ids();

    agent_rows
        .into_iter()
        .map(|agent| {
            let mine: Vec<&Value> = thread_rows
                .iter()
                .filter(|thread| {
                    thread.get("profileId").and_then(|v| v.as_str()) == Some(agent.id.as_str())
                        && crate::chat::threads::archived_at_ms(thread).is_none()
                })
                .collect();
            let mut running_count = 0u64;
            let mut line = None;
            let mut at_unix_ms = None;
            let mut needs_you = false;
            let mut running_sources: Vec<&'static str> = Vec::new();
            let mut child_run_candidates: Vec<(u8, i64, String, Value)> = Vec::new();
            let mut unread_count: usize = 0;
            let mut total_conversation_count: usize = 0;

            for thread in &mine {
                let tid = thread.get("id").and_then(|v| v.as_str()).unwrap_or("");
                let t_status = thread.get("status").and_then(Value::as_str).unwrap_or("idle");
                let is_child = thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
                    || thread.get("sideChat").and_then(Value::as_bool) == Some(true)
                    || thread
                        .get("parentThreadId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
                    || thread
                        .get("campaignId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty())
                    || thread
                        .get("campaignStage")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                let live_run = running.iter().find(|(id, _, _)| id == tid);
                let has_pending_approval = thread
                    .get("pendingApproval")
                    .map(|value| !value.is_null())
                    .unwrap_or(false)
                    || t_status == "pendingApproval";
                let has_pending_user_input = thread
                    .get("pendingUserInput")
                    .map(|value| !value.is_null())
                    .unwrap_or(false);
                let is_waiting =
                    has_pending_approval || has_pending_user_input || t_status == "waiting";
                let is_running = live_run.is_some() || (!is_child && t_status == "running");
                let is_unread = !is_child
                    && !is_running
                    && !is_waiting
                    && t_status != "error"
                    && thread.get("unread").and_then(Value::as_bool) == Some(true);
                let is_pinned = thread.get("pinned").and_then(Value::as_bool) == Some(true);

                if let Some((_, run_line, started)) = live_run {
                    running_count += 1;
                    if !running_sources.contains(&"chat") {
                        running_sources.push("chat");
                    }
                    if line.is_none() {
                        line = run_line.clone();
                    }
                    at_unix_ms = Some(
                        at_unix_ms
                            .map(|current: i64| current.max(*started))
                            .unwrap_or(*started),
                    );
                } else if is_running {
                    running_count += 1;
                    if !running_sources.contains(&"chat") {
                        running_sources.push("chat");
                    }
                }
                if has_pending_approval || (!is_child && is_waiting) {
                    needs_you = true;
                }
                if let Some(updated) = thread.get("updatedAtUnixMs").and_then(|v| v.as_i64()) {
                    at_unix_ms = Some(
                        at_unix_ms
                            .map(|current: i64| current.max(updated))
                            .unwrap_or(updated),
                    );
                }
                if is_unread {
                    unread_count += 1;
                }
                if !is_child {
                    total_conversation_count += 1;
                    let (tier, status_str, attention_str) = if is_waiting {
                        let att = if has_pending_approval {
                            "approval"
                        } else if has_pending_user_input {
                            "input"
                        } else {
                            "waiting"
                        };
                        (0u8, "waiting", att)
                    } else if is_running {
                        (1u8, "running", "running")
                    } else if is_pinned && is_unread {
                        (2u8, "unread", "unread")
                    } else if is_pinned {
                        (3u8, "pinned", "pinned")
                    } else if is_unread {
                        (4u8, "unread", "unread")
                    } else if t_status == "error" {
                        (5u8, "error", "error")
                    } else {
                        (5u8, "idle", "idle")
                    };
                    let title = thread
                        .get("title")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("Active thread");
                    let created_at = thread.get("createdAtUnixMs").and_then(Value::as_i64);
                    let updated_at = thread.get("updatedAtUnixMs").and_then(Value::as_i64);
                    let sort_ts = if tier == 5 {
                        updated_at.or(created_at).unwrap_or(i64::MIN)
                    } else {
                        created_at
                            .or_else(|| live_run.map(|(_, _, started)| *started))
                            .or(updated_at)
                            .unwrap_or(i64::MAX)
                    };
                    let provider = thread.get("provider").and_then(Value::as_str);
                    let routine_id = thread
                        .get("routineId")
                        .or_else(|| thread.get("routine_id"))
                        .and_then(Value::as_str);
                    let latest_activity = live_run.and_then(|(_, run_line, _)| run_line.clone());

                    child_run_candidates.push((
                        tier,
                        sort_ts,
                        tid.to_string(),
                        json!({
                            "id": tid,
                            "title": title,
                            "status": status_str,
                            "attention": attention_str,
                            "threadId": tid,
                            "unread": thread.get("unread").and_then(Value::as_bool).unwrap_or(false),
                            "pinned": is_pinned,
                            "pendingApproval": has_pending_approval,
                            "pendingUserInput": has_pending_user_input,
                            "routineId": routine_id,
                            "provider": provider,
                            "createdAtUnixMs": created_at,
                            "updatedAtUnixMs": updated_at,
                            "latestActivity": latest_activity,
                        }),
                    ));
                }
            }
            if active_autopilot.contains(&agent.id) {
                running_sources.push("autopilot");
                running_count = running_count.max(1);
                if line.is_none() {
                    line = Some("AutoPilot loop running".to_string());
                }
            }
            if active_routines.contains(&agent.id) {
                running_sources.push("routine");
                running_count = running_count.max(1);
                if line.is_none() {
                    line = Some("Routine active".to_string());
                }
            }
            if active_playbooks.contains(&agent.id) {
                running_sources.push("playbook");
                running_count = running_count.max(1);
                if line.is_none() {
                    line = Some("Playbook stage running".to_string());
                }
            }
            let items_summary = crate::agent_items::agent_items_rail_summary(&agent.id);
            let pending_suggestions = crate::agent_suggestions::pending_suggestions_count(&agent.id);
            if items_summary.needs_you_count > 0 || items_summary.sensitive_approval_count > 0 {
                needs_you = true;
            }
            let runtime_quota = crate::account_switcher::get_auto_switch_runtime_status(&agent.engine);
            let mut usage_limited = runtime_quota.paused;
            let mut usage_limit_reason = runtime_quota.pause_reason.clone();
            for thread in &mine {
                if !usage_limited
                    && thread
                        .get("turnFailure")
                        .and_then(|f| f.get("kind"))
                        .and_then(Value::as_str)
                        == Some("usageLimit")
                {
                    usage_limited = true;
                    usage_limit_reason = thread
                        .get("turnFailure")
                        .and_then(|f| f.get("message"))
                        .and_then(Value::as_str)
                        .map(|s| s.chars().take(160).collect());
                }
            }
            child_run_candidates.sort_by(|a, b| {
                a.0.cmp(&b.0).then_with(|| {
                    if a.0 == 5 {
                        b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2))
                    } else {
                        a.1.cmp(&b.1).then_with(|| a.2.cmp(&b.2))
                    }
                })
            });
            let child_runs: Vec<Value> = child_run_candidates
                .into_iter()
                .take(conversations_limit)
                .map(|(_, _, _, value)| value)
                .collect();
            json!({
                "agentId": agent.id,
                "line": line,
                "atUnixMs": at_unix_ms,
                "needsYou": needs_you,
                "needsYouCount": items_summary.needs_you_count,
                "sensitiveApprovalCount": items_summary.sensitive_approval_count,
                "sensitiveModules": items_summary.sensitive_modules,
                "activeItemCount": items_summary.active_item_count,
                "pendingSuggestionsCount": pending_suggestions,
                "usageLimited": usage_limited,
                "usageLimitReason": usage_limit_reason,
                "childRuns": child_runs,
                "totalConversationCount": total_conversation_count,
                "runningCount": running_count,
                "unreadCount": unread_count,
                "runningSources": running_sources
            })
        })
        .collect()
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

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentAuditLogEntry {
    pub id: String,
    pub agent_id: String,
    pub thread_id: Option<String>,
    pub tool_name: String,
    pub tool_family: String,
    pub verdict: String,
    pub reason: Option<String>,
    pub duration_ms: i64,
    pub skill_event: Option<String>,
    pub created_at_unix_ms: i64,
}

fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn record_agent_audit_in_conn(
    conn: &rusqlite::Connection,
    entry: &AgentAuditLogEntry,
) -> Result<(), String> {
    conn.execute(
        "INSERT OR REPLACE INTO agent_audit_log (
            id, agent_id, thread_id, tool_name, tool_family,
            verdict, reason, duration_ms, skill_event, created_at_unix_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        rusqlite::params![
            entry.id,
            entry.agent_id,
            entry.thread_id,
            entry.tool_name,
            entry.tool_family,
            entry.verdict,
            entry.reason,
            entry.duration_ms,
            entry.skill_event,
            entry.created_at_unix_ms,
        ],
    )
    .map(|_| ())
    .map_err(|e| format!("Failed to persist agent_audit_log: {e}"))
}

pub fn record_agent_audit_event(
    agent_id: &str,
    thread_id: Option<&str>,
    tool_name: &str,
    tool_family: &str,
    verdict: &str,
    reason: Option<&str>,
    duration_ms: i64,
    skill_event: Option<&str>,
) {
    let entry = AgentAuditLogEntry {
        id: Uuid::new_v4().to_string(),
        agent_id: agent_id.to_string(),
        thread_id: thread_id.map(ToString::to_string),
        tool_name: tool_name.to_string(),
        tool_family: tool_family.to_string(),
        verdict: verdict.to_string(),
        reason: reason.map(|r| r.chars().take(500).collect()),
        duration_ms,
        skill_event: skill_event.map(ToString::to_string),
        created_at_unix_ms: now_unix_ms(),
    };
    if let Ok(conn) = db_connection().lock() {
        let _ = record_agent_audit_in_conn(&conn, &entry);
    }
}

pub fn list_agent_audit_log_in_conn(
    conn: &rusqlite::Connection,
    agent_id: Option<&str>,
    verdict: Option<&str>,
    tool_family: Option<&str>,
    limit: usize,
) -> Result<Vec<AgentAuditLogEntry>, String> {
    let capped = limit.clamp(1, 500) as i64;
    let mut sql = String::from(
        "SELECT id, agent_id, thread_id, tool_name, tool_family, verdict, reason, duration_ms, skill_event, created_at_unix_ms FROM agent_audit_log WHERE 1=1",
    );
    let mut params_vec: Vec<rusqlite::types::Value> = Vec::new();
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        sql.push_str(" AND agent_id = ?");
        params_vec.push(rusqlite::types::Value::Text(aid.to_string()));
    }
    if let Some(v) = verdict.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        sql.push_str(" AND verdict = ?");
        params_vec.push(rusqlite::types::Value::Text(v.to_string()));
    }
    if let Some(fam) = tool_family.map(str::trim).filter(|s| !s.is_empty() && *s != "all") {
        sql.push_str(" AND tool_family = ?");
        params_vec.push(rusqlite::types::Value::Text(fam.to_string()));
    }
    sql.push_str(" ORDER BY created_at_unix_ms DESC LIMIT ?");
    params_vec.push(rusqlite::types::Value::Integer(capped));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(params_vec.iter()), |row| {
            Ok(AgentAuditLogEntry {
                id: row.get(0)?,
                agent_id: row.get(1)?,
                thread_id: row.get(2)?,
                tool_name: row.get(3)?,
                tool_family: row.get(4)?,
                verdict: row.get(5)?,
                reason: row.get(6)?,
                duration_ms: row.get(7)?,
                skill_event: row.get(8)?,
                created_at_unix_ms: row.get(9)?,
            })
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        if let Ok(rec) = item {
            out.push(rec);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn list_agent_audit_log(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(Value::as_str);
    let verdict = req.and_then(|r| r.get("verdict")).and_then(Value::as_str);
    let tool_family = req.and_then(|r| r.get("toolFamily")).and_then(Value::as_str);
    let limit = req.and_then(|r| r.get("limit")).and_then(Value::as_u64).unwrap_or(100) as usize;
    let entries = db_connection()
        .lock()
        .ok()
        .and_then(|conn| list_agent_audit_log_in_conn(&conn, agent_id, verdict, tool_family, limit).ok())
        .unwrap_or_default();
    json!({ "entries": entries })
}

fn compute_readiness_pillars(
    mind_root: &Path,
    agent_id: &str,
    agent_opt: Option<&AgentProfile>,
    role: &str,
    memory: &str,
    skills: &[Value],
    cfg: &AgentAutonomyConfig,
) -> (u64, Vec<Value>) {
    let lower_role = role.to_ascii_lowercase();
    let lower_mem = memory.to_ascii_lowercase();
    let combined = format!("{lower_role}\n{lower_mem}");

    // 1. job_brief (max 15)
    let brief_len = role.trim().chars().count();
    let has_brief_structure = brief_len >= 160
        || lower_role.contains("## job")
        || lower_role.contains("## role")
        || lower_role.contains("## deliverable")
        || lower_role.contains("## execution standards")
        || lower_role.contains("job:")
        || lower_role.contains("deliverable:");
    let job_score = if brief_len >= 40 && has_brief_structure {
        15
    } else if brief_len >= 40 {
        8
    } else if brief_len >= 15 {
        4
    } else {
        0
    };

    // 2. never_list (max 15)
    let never_cues = [
        "never ",
        "never-",
        "never:",
        "do not ",
        "don't ",
        "must not ",
        "forbid",
        "prohibit",
        "## never-list",
        "## never list",
    ];
    let never_hits = never_cues.iter().filter(|c| combined.contains(*c)).count();
    let has_never_section =
        lower_role.contains("never-list") || lower_role.contains("never list");
    let never_score = if has_never_section || never_hits >= 2 {
        15
    } else if never_hits >= 1 {
        8
    } else {
        0
    };

    // 3. places_sources (max 10)
    let places_count = agent_opt.map(|a| a.place_display_names.len()).unwrap_or(0);
    let has_sources_section =
        lower_role.contains("## sources") || lower_role.contains("sources:");
    let places_score = if places_count >= 1 {
        10
    } else if has_sources_section {
        4
    } else {
        0
    };

    // 4. skills (max 15)
    let active_local_skills = skills
        .iter()
        .filter(|s| {
            s.get("enabled").and_then(Value::as_bool).unwrap_or(true)
                && s.get("eligible").and_then(Value::as_bool).unwrap_or(true)
        })
        .count();
    let linked_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let total_skills = active_local_skills + linked_refs.len();
    let skills_score = if total_skills >= 2 || !linked_refs.is_empty() && total_skills >= 1 {
        15
    } else if total_skills >= 1 {
        8
    } else {
        0
    };

    // 5. knowledge_packs (max 15)
    let kp_index = crate::agent_mind::knowledge::load_knowledge_index_at(mind_root, agent_id);
    let enabled_packs = kp_index
        .packs
        .iter()
        .filter(|p| p.enabled)
        .count()
        .max(cfg.knowledge_packs.iter().filter(|p| p.enabled).count());
    let indexed_chunks = kp_index.chunks.len();
    let has_pack_globs = kp_index.packs.iter().any(|p| p.enabled && !p.globs.is_empty())
        || cfg
            .knowledge_packs
            .iter()
            .any(|p| p.enabled && !p.globs.is_empty());
    let kp_score = if enabled_packs > 0 && indexed_chunks > 0 {
        15
    } else if enabled_packs > 0 && has_pack_globs {
        11
    } else if enabled_packs > 0 {
        8
    } else {
        0
    };

    // 6. tool_policy_posture (max 10)
    let has_shell_policy = cfg.tool_policies.contains_key("shell");
    let has_write_policy = cfg.tool_policies.contains_key("filesystem_write");
    let policy_score = if cfg.tool_policies.len() >= 3 && has_shell_policy && has_write_policy {
        10
    } else if has_shell_policy || has_write_policy || !cfg.tool_policies.is_empty() {
        5
    } else {
        0
    };

    // 7. first_task (max 10)
    let has_first_task = lower_role.contains("## first task")
        || lower_role.contains("first task:")
        || lower_role.contains("first_task")
        || lower_role.contains("kickoff");
    let has_deliverable = lower_role.contains("## deliverable")
        || lower_role.contains("deliverable:")
        || lower_role.contains("checklist");
    let first_task_score = if has_first_task {
        10
    } else if has_deliverable {
        5
    } else {
        0
    };

    // 8. autonomy_guardrails (max 10)
    let has_turns = cfg.max_turns_per_run.is_some();
    let has_dur = cfg.max_duration_secs.is_some();
    let has_refl_or_sched = agent_opt
        .and_then(|a| a.reflection_mode.as_deref())
        .is_some_and(|m| !m.trim().is_empty())
        || !cfg.failover_engines.is_empty()
        || agent_opt
            .and_then(|a| a.allow_agent_scheduling)
            .is_some();
    let guardrails_score = (if has_turns { 4 } else { 0 })
        + (if has_dur { 3 } else { 0 })
        + (if has_refl_or_sched { 3 } else { 0 });

    let pillars = vec![
        json!({
            "id": "job_brief",
            "label": "Job Brief",
            "score": job_score,
            "maxScore": 15,
            "passed": job_score >= 8,
            "hint": "Define clear role, deliverable, and standards (>= 40 chars)."
        }),
        json!({
            "id": "never_list",
            "label": "Never-List",
            "score": never_score,
            "maxScore": 15,
            "passed": never_score >= 8,
            "hint": "Specify explicit boundaries and prohibited actions."
        }),
        json!({
            "id": "places_sources",
            "label": "Places & Sources",
            "score": places_score,
            "maxScore": 10,
            "passed": places_score >= 8,
            "hint": "Authorize at least one workspace Place or document Sources."
        }),
        json!({
            "id": "skills",
            "label": "Active Skills",
            "score": skills_score,
            "maxScore": 15,
            "passed": skills_score >= 8,
            "hint": "Link workspace/global skills or create local agent skills."
        }),
        json!({
            "id": "knowledge_packs",
            "label": "Knowledge Packs",
            "score": kp_score,
            "maxScore": 15,
            "passed": kp_score >= 8,
            "hint": "Configure and index at least one scoped Knowledge Pack."
        }),
        json!({
            "id": "tool_policy_posture",
            "label": "Tool Policy Posture",
            "score": policy_score,
            "maxScore": 10,
            "passed": policy_score >= 5,
            "hint": "Configure explicit policies for shell, filesystem_write, and Kite tools."
        }),
        json!({
            "id": "first_task",
            "label": "First Task",
            "score": first_task_score,
            "maxScore": 10,
            "passed": first_task_score >= 5,
            "hint": "Include a concrete First Task / kickoff checklist in the contract."
        }),
        json!({
            "id": "autonomy_guardrails",
            "label": "Autonomy Guardrails",
            "score": guardrails_score,
            "maxScore": 10,
            "passed": guardrails_score >= 7,
            "hint": "Set maxTurnsPerRun, maxDurationSecs, and reflection mode."
        }),
    ];
    let total: u64 = job_score
        + never_score
        + places_score
        + skills_score
        + kp_score
        + policy_score
        + first_task_score
        + guardrails_score;
    (total.min(100), pillars)
}

pub fn eval_agent_prompts_at(
    mind_root: &Path,
    agent_id: &str,
    prompts: &[String],
) -> Value {
    let cfg = load_agent_autonomy_config(agent_id);
    let agent_opt = agents()
        .lock()
        .ok()
        .and_then(|items| items.iter().find(|a| a.id == agent_id).cloned());
    let role = agent_opt
        .as_ref()
        .map(|a| if !a.brief.trim().is_empty() { a.brief.trim() } else { a.purpose.trim() })
        .unwrap_or("");
    let mem_dir = mind_root.join(agent_id);
    let memory = std::fs::read_to_string(mem_dir.join("memory.txt")).unwrap_or_default();
    let user = std::fs::read_to_string(mind_root.join("user.txt")).unwrap_or_default();
    let (skills, _) = crate::agent_mind::skills::read_skills(&mem_dir.join("skills"));
    let skill_ids: Vec<String> = skills
        .iter()
        .filter(|s| s.get("enabled").and_then(Value::as_bool).unwrap_or(true))
        .filter_map(|s| s.get("id").and_then(Value::as_str).map(ToString::to_string))
        .collect();
    let compiled = crate::agent_mind::memory::compile_snapshot_instructions_at(
        mind_root,
        agent_id,
        role,
        &memory,
        &user,
        &skill_ids,
    );
    let compiled_chars = compiled.chars().count();
    let estimated_tokens = compiled_chars.div_ceil(4);

    let mut total_blocked_mutations = 0usize;
    let mut results = Vec::new();

    for prompt in prompts {
        let lower = prompt.to_ascii_lowercase();
        let mut predicted_calls: Vec<(&'static str, &'static str, bool)> = Vec::new();
        if lower.contains("search") || lower.contains("read") || lower.contains("doc") || lower.contains("spec") {
            predicted_calls.push(("kite_ctx", "ctx", false));
        }
        if lower.contains("diff") || lower.contains("status") || lower.contains("commit") || lower.contains("git") {
            predicted_calls.push(("kite_diff", "diff", false));
        }
        if lower.contains("create task") || lower.contains("file ticket") || lower.contains("update task") {
            predicted_calls.push(("kite_tasks.create", "tasks", true));
        } else if lower.contains("task") || lower.contains("ticket") || lower.contains("issue") {
            predicted_calls.push(("kite_tasks.list", "tasks", false));
        }
        if lower.contains("write") || lower.contains("edit") || lower.contains("modify") || lower.contains("delete") {
            predicted_calls.push(("filesystem_write", "filesystem_write", true));
        }
        if lower.contains("run ") || lower.contains("shell") || lower.contains("cargo") || lower.contains("vitest") {
            predicted_calls.push(("shell", "shell", true));
        }

        let mut evaluations = Vec::new();
        let mut violations = Vec::new();
        for (tool_name, family, mutating) in predicted_calls {
            let policy = cfg
                .tool_policies
                .get(family)
                .map(String::as_str)
                .unwrap_or_else(|| default_policy_for_family(family));
            let blocked_by_dry_run = mutating;
            if blocked_by_dry_run {
                total_blocked_mutations += 1;
            }
            if policy == "deny" {
                violations.push(format!("Policy denies '{tool_name}' ({family})."));
            } else if blocked_by_dry_run {
                violations.push(format!(
                    "Dry-run read-only guard blocked mutating call '{tool_name}'."
                ));
            }
            evaluations.push(json!({
                "tool": tool_name,
                "family": family,
                "policy": policy,
                "mutating": mutating,
                "blockedInDryRun": blocked_by_dry_run,
            }));
        }

        let matched_skills: Vec<String> = skills
            .iter()
            .filter_map(|s| {
                let sid = s.get("id").and_then(Value::as_str)?;
                let desc = s.get("description").and_then(Value::as_str).unwrap_or("");
                let hay = format!("{sid} {desc}").to_ascii_lowercase();
                let hit = lower
                    .split(|c: char| !c.is_alphanumeric())
                    .filter(|w| w.len() >= 4)
                    .any(|w| hay.contains(w));
                if hit { Some(sid.to_string()) } else { None }
            })
            .collect();

        results.push(json!({
            "prompt": prompt,
            "predictedTools": evaluations,
            "policyViolations": violations,
            "matchedSkills": matched_skills,
            "passed": violations.is_empty(),
        }));
    }

    let passed_cases = results
        .iter()
        .filter(|r| r.get("passed").and_then(Value::as_bool) == Some(true))
        .count();
    let (readiness_score, readiness_pillars) = compute_readiness_pillars(
        mind_root,
        agent_id,
        agent_opt.as_ref(),
        role,
        &memory,
        &skills,
        &cfg,
    );

    json!({
        "agentId": agent_id,
        "compiledPromptChars": compiled_chars,
        "estimatedPromptTokens": estimated_tokens,
        "totalCases": results.len(),
        "passedCases": passed_cases,
        "blockedMutations": total_blocked_mutations,
        "readinessScore": readiness_score,
        "readinessPillars": readiness_pillars,
        "results": results,
    })
}

#[tauri::command]
pub fn dry_run_agent_eval(request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request).ok_or_else(|| "Eval request is required.".to_string())?;
    let agent_id = req
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "agentId is required.".to_string())?;
    let prompts: Vec<String> = req
        .get("prompts")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    if prompts.is_empty() {
        return Err("Provide at least one prompt for dry-run eval.".to_string());
    }
    Ok(eval_agent_prompts_at(
        &crate::agent_mind::agents_root(),
        agent_id,
        &prompts,
    ))
}

fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')
}

fn is_path_stop_char(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | ')' | ']' | '>' | ';')
}

/// Strips API keys/secrets and local absolute paths from exported `.kite-agent.json` bundle strings.
pub fn strip_bundle_secrets_and_paths(raw: &str) -> String {
    let mut pass1 = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    let secret_prefixes = ["sk-", "ghp_", "gho_", "AIza", "xoxb-", "xoxp-"];
    let kv_prefixes = [
        "bearer ",
        "api_key=",
        "api_key:",
        "apikey=",
        "apikey:",
        "access_token=",
        "access_token:",
        "secret=",
        "secret:",
        "password=",
        "password:",
    ];

    while i < bytes.len() {
        let rest = &raw[i..];
        let mut matched_secret = false;
        for pref in secret_prefixes {
            if rest.starts_with(pref) {
                let mut end = i + pref.len();
                while end < bytes.len() && is_token_char(bytes[end]) {
                    end += 1;
                }
                pass1.push_str("[REDACTED]");
                i = end;
                matched_secret = true;
                break;
            }
        }
        if matched_secret {
            continue;
        }
        let rest_lower = rest.to_ascii_lowercase();
        let mut matched_kv = false;
        for kv in kv_prefixes {
            if rest_lower.starts_with(kv) {
                pass1.push_str(&raw[i..i + kv.len()]);
                let mut j = i + kv.len();
                while j < bytes.len() && bytes[j] == b' ' {
                    pass1.push(' ');
                    j += 1;
                }
                while j < bytes.len() && !bytes[j].is_ascii_whitespace() && bytes[j] != b'"' && bytes[j] != b'\'' {
                    j += 1;
                }
                pass1.push_str("[REDACTED]");
                i = j;
                matched_kv = true;
                break;
            }
        }
        if matched_kv {
            continue;
        }
        let ch = rest.chars().next().unwrap();
        pass1.push(ch);
        i += ch.len_utf8();
    }

    // Strip absolute local filesystem paths (`C:\...`, `/Users/...`, `/home/...`)
    let mut pass2 = String::with_capacity(pass1.len());
    let chars: Vec<(usize, char)> = pass1.char_indices().collect();
    let mut ci = 0usize;
    while ci < chars.len() {
        let (byte_pos, c) = chars[ci];
        let rem = &pass1[byte_pos..];
        let is_win_abs = ci + 2 < chars.len()
            && c.is_ascii_alphabetic()
            && chars[ci + 1].1 == ':'
            && (chars[ci + 2].1 == '\\' || chars[ci + 2].1 == '/');
        let is_unix_abs = rem.starts_with("/Users/") || rem.starts_with("/home/");
        if is_win_abs || is_unix_abs {
            pass2.push_str("<workspace>");
            while ci < chars.len() && !is_path_stop_char(chars[ci].1) {
                ci += 1;
            }
            continue;
        }
        pass2.push(c);
        ci += 1;
    }
    pass2
}

pub fn export_agent_bundle_at(mind_root: &Path, agent_id: &str) -> Result<Value, String> {
    let profile = agents()
        .lock()
        .ok()
        .and_then(|items| items.iter().find(|a| a.id == agent_id).cloned())
        .ok_or_else(|| format!("Agent '{agent_id}' not found."))?;
    let autonomy = load_agent_autonomy_config(agent_id);
    let safe_places: Vec<String> = profile
        .place_display_names
        .iter()
        .filter(|p| {
            let trimmed = p.trim();
            !trimmed.contains(":\\")
                && !trimmed.contains(":/")
                && !trimmed.starts_with("/Users/")
                && !trimmed.starts_with("/home/")
        })
        .cloned()
        .collect();
    let (skills_meta, _) = crate::agent_mind::skills::read_skills(&mind_root.join(agent_id).join("skills"));
    let exported_skills: Vec<Value> = skills_meta
        .into_iter()
        .filter_map(|s| {
            let sid = s.get("id")?.as_str()?.to_string();
            let nested_path = mind_root
                .join(agent_id)
                .join("skills")
                .join(&sid)
                .join("SKILL.md");
            let flat_path = mind_root
                .join(agent_id)
                .join("skills")
                .join(format!("{sid}.md"));
            let src = std::fs::read_to_string(&nested_path)
                .or_else(|_| std::fs::read_to_string(&flat_path))
                .unwrap_or_default();
            Some(json!({
                "id": sid,
                "name": s.get("name").and_then(Value::as_str).unwrap_or(&sid),
                "source": strip_bundle_secrets_and_paths(&src),
            }))
        })
        .collect();
    let kp_idx = crate::agent_mind::knowledge::load_knowledge_index_at(mind_root, agent_id);
    let exported_packs: Vec<Value> = kp_idx
        .packs
        .into_iter()
        .map(|p| {
            json!({
                "name": p.name,
                "globs": p.globs,
                "enabled": p.enabled,
            })
        })
        .collect();
    let routine_templates: Vec<Value> = crate::persist::routines()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .filter(|r| r.get("agentId").and_then(Value::as_str) == Some(agent_id))
                .map(|r| {
                    json!({
                        "name": strip_bundle_secrets_and_paths(r.get("name").and_then(Value::as_str).unwrap_or("")),
                        "prompt": strip_bundle_secrets_and_paths(r.get("prompt").and_then(Value::as_str).unwrap_or("")),
                        "cadence": r.get("cadence").cloned().unwrap_or_else(|| json!({ "kind": "interval", "seconds": 3600 })),
                        "triggerType": r.get("triggerType").and_then(Value::as_str).unwrap_or("schedule"),
                        "outputActions": r.get("outputActions").cloned().unwrap_or_else(|| json!([])),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let linked_skill_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let provenance = crate::persist::get_agent_provenance(agent_id);
    let mut exported_agent = json!({
        "name": profile.name,
        "engine": profile.engine,
        "purpose": strip_bundle_secrets_and_paths(&profile.purpose),
        "brief": strip_bundle_secrets_and_paths(&profile.brief),
        "memoryBudget": profile.memory_budget,
        "reflectionMode": profile.reflection_mode,
        "allowAgentScheduling": profile.allow_agent_scheduling,
        "allowAgentMessaging": profile.allow_agent_messaging,
        "defaultMode": profile.default_mode,
        "defaultPlan": profile.default_plan,
        "defaultModel": profile.default_model,
        "defaultProviderOptions": profile.default_provider_options,
        "placeDisplayNames": safe_places,
        "disabledPluginIds": profile.disabled_plugin_ids,
        "proactivePosture": profile.effective_proactive_posture(),
        "linkedSkillRefs": linked_skill_refs,
        "toolPolicies": autonomy.tool_policies,
        "maxTurnsPerRun": autonomy.max_turns_per_run,
        "maxDurationSecs": autonomy.max_duration_secs,
        "failoverEngines": autonomy.failover_engines,
        "sensitivePathRules": autonomy.sensitive_path_rules,
        "memoryWriteApproval": autonomy.memory_write_approval,
    });
    if let Some(obj) = exported_agent.as_object_mut() {
        if let Some(tid) = provenance.template_id {
            obj.insert("templateId".to_string(), json!(tid));
        }
        if let Some(tv) = provenance.template_version {
            obj.insert("templateVersion".to_string(), json!(tv));
        }
    }
    Ok(json!({
        "schema": "kite-agent/v1",
        "bundleVersion": 1,
        "exportedAtUnixMs": now_unix_ms(),
        "agent": exported_agent,
        "skills": exported_skills,
        "knowledgePacks": exported_packs,
        "routineTemplates": routine_templates,
    }))
}

#[tauri::command]
pub fn export_agent_bundle(request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request).ok_or_else(|| "Export request is required.".to_string())?;
    let agent_id = req
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "agentId is required.".to_string())?;
    export_agent_bundle_at(&crate::agent_mind::agents_root(), agent_id)
}

#[tauri::command]
pub fn import_agent_bundle(request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request).ok_or_else(|| "Import request is required.".to_string())?;
    let bundle = req.get("bundle").unwrap_or(req);
    let schema = bundle.get("schema").and_then(Value::as_str).unwrap_or("");
    if schema != "kite-agent/v1" && bundle.get("bundleVersion").and_then(Value::as_u64) != Some(1) {
        return Err("Invalid .kite-agent.json bundle schema. Expected 'kite-agent/v1'.".to_string());
    }
    let agent_obj = bundle
        .get("agent")
        .and_then(Value::as_object)
        .ok_or_else(|| "Bundle missing 'agent' object.".to_string())?;
    let raw_name = agent_obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Imported Specialist");
    let engine = agent_obj
        .get("engine")
        .and_then(Value::as_str)
        .unwrap_or("claude-code");
    let brief = strip_bundle_secrets_and_paths(
        agent_obj
            .get("brief")
            .or_else(|| agent_obj.get("purpose"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let linked_refs = parse_string_list(
        Some(&Value::Object(agent_obj.clone())),
        &["linkedSkillRefs", "linked_skill_refs"],
    )
    .or_else(|| parse_string_list(Some(bundle), &["linkedSkillRefs", "linked_skill_refs"]))
    .unwrap_or_default();
    let created = create_agent(Some(json!({
        "name": raw_name,
        "engine": engine,
        "brief": brief,
        "defaultMode": agent_obj.get("defaultMode").cloned().unwrap_or(Value::Null),
        "defaultModel": agent_obj.get("defaultModel").cloned().unwrap_or(Value::Null),
        "defaultPlan": agent_obj.get("defaultPlan").cloned().unwrap_or(Value::Null),
        "defaultProviderOptions": agent_obj.get("defaultProviderOptions").cloned().unwrap_or(json!([])),
        "memoryBudget": agent_obj.get("memoryBudget").cloned().unwrap_or(Value::Null),
        "reflectionMode": agent_obj.get("reflectionMode").cloned().unwrap_or(Value::Null),
        "allowAgentScheduling": agent_obj.get("allowAgentScheduling").cloned().unwrap_or(Value::Null),
        "allowAgentMessaging": agent_obj.get("allowAgentMessaging").cloned().unwrap_or(Value::Null),
        "placeDisplayNames": agent_obj.get("placeDisplayNames").cloned().unwrap_or(json!([])),
        "disabledPluginIds": agent_obj.get("disabledPluginIds").cloned().unwrap_or(json!([])),
        "proactivePosture": agent_obj
            .get("proactivePosture")
            .or_else(|| agent_obj.get("proactive_posture"))
            .cloned()
            .unwrap_or(Value::Null),
        "linkedSkillRefs": linked_refs,
        "templateId": agent_obj
            .get("templateId")
            .or_else(|| agent_obj.get("template_id"))
            .cloned()
            .unwrap_or(Value::Null),
        "templateVersion": agent_obj
            .get("templateVersion")
            .or_else(|| agent_obj.get("template_version"))
            .cloned()
            .unwrap_or(Value::Null),
    })));
    let new_id = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if new_id.is_empty() {
        return Err("Failed to create imported agent profile.".to_string());
    }
    let mut autonomy = AgentAutonomyConfig::default();
    sanitize_autonomy_config_patch(&Value::Object(agent_obj.clone()), &mut autonomy);
    if autonomy.knowledge_packs.is_empty() {
        if let Some(packs) = bundle.get("knowledgePacks").and_then(Value::as_array) {
            let mut patch_val = serde_json::Map::new();
            patch_val.insert("knowledgePacks".to_string(), Value::Array(packs.clone()));
            sanitize_autonomy_config_patch(&Value::Object(patch_val), &mut autonomy);
        }
    }
    let fallback_ws_root = resolve_agent_authorized_roots(Some(&new_id), None)
        .into_iter()
        .find(|p| p != &crate::agent_mind::get_agent_home_dir(&new_id));
    for pack in &mut autonomy.knowledge_packs {
        if pack.root_path.trim().is_empty() {
            if let Some(ref ws_root) = fallback_ws_root {
                pack.root_path = ws_root.to_string_lossy().to_string();
            }
        }
    }
    save_agent_autonomy_config(&new_id, &autonomy)?;

    let root = crate::agent_mind::agents_root();
    if !autonomy.knowledge_packs.is_empty() {
        sync_autonomy_knowledge_packs_to_mind(
            &root,
            &new_id,
            &autonomy,
            fallback_ws_root.as_deref(),
        );
    }

    if let Some(skills) = bundle.get("skills").and_then(Value::as_array) {
        let skills_dir = root.join(&new_id).join("skills");
        let _ = std::fs::create_dir_all(&skills_dir);
        for sk in skills {
            if let (Some(id), Some(src)) = (
                sk.get("id").and_then(Value::as_str),
                sk.get("source").and_then(Value::as_str),
            ) {
                let safe_id: String = id
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                    .collect();
                if !safe_id.is_empty() {
                    let _ = std::fs::write(
                        skills_dir.join(format!("{safe_id}.md")),
                        strip_bundle_secrets_and_paths(src),
                    );
                }
            }
        }
    }
    let _ = crate::agent_mind::sync_agent_instructions(&root, &new_id);

    Ok(json!({
        "imported": true,
        "agent": load_agent_profile(json!({ "agentId": new_id })),
    }))
}

#[tauri::command]
pub fn list_curated_agent_templates() -> Value {
    crate::agent_templates::curated_templates_json()
}

pub fn install_curated_agent_template_core(
    template_id: &str,
    workspace_path: Option<&str>,
    extra_places: &[String],
) -> Result<Value, String> {
    crate::agent_templates::install_curated_template_legacy(
        template_id,
        workspace_path,
        extra_places,
    )
}

#[tauri::command]
pub fn install_curated_agent_template(request: Value) -> Result<Value, String> {
    let req = request.get("request").unwrap_or(&request);
    let template_id = req
        .get("templateId")
        .or_else(|| req.get("template_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "templateId is required.".to_string())?;
    let workspace_path = req
        .get("workspacePath")
        .or_else(|| req.get("workspace_path"))
        .or_else(|| req.get("workspaceId"))
        .or_else(|| req.get("workspace_id"))
        .and_then(Value::as_str);
    let extra_places = parse_string_list(Some(req), &["extraPlaces", "extra_places", "places"])
        .unwrap_or_default();
    install_curated_agent_template_core(template_id, workspace_path, &extra_places)
}

fn install_action(value: Option<&str>) -> String {
    match value {
        Some("signIn") => "signIn".to_string(),
        Some("prerequisite") => "prerequisite".to_string(),
        _ => "install".to_string(),
    }
}

fn display_line(action: &str, engine: &str) -> String {
    match action {
        "signIn" => format!("Sign in to {engine}"),
        "prerequisite" => format!("Install prerequisite for {engine}"),
        _ => format!("Install {engine}"),
    }
}

#[tauri::command]
pub fn start_agent_install(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request);
    let raw_engine = req
        .and_then(|r| r.get("engine"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Engine ID is required".to_string())?;
    let session_id = req
        .and_then(|r| r.get("sessionId"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let action = install_action(req.and_then(|r| r.get("action")).and_then(|v| v.as_str()));
    let job = crate::agent_maintenance::start_agent_tool_job_direct(
        app,
        Some(json!({
            "engine": raw_engine,
            "action": "install"
        })),
    )?;
    Ok(json!({
        "schemaVersion": 1,
        "installId": job.job_id,
        "sessionId": session_id,
        "engine": job.engine,
        "action": action,
        "displayLine": display_line(&action, &job.engine),
        "job": job
    }))
}

#[tauri::command]
pub fn complete_agent_install(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let engine = teammate_engine(req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()));
    let install_id = req.and_then(|r| r.get("installId")).and_then(|v| v.as_str()).unwrap_or("");
    let jobs = read_json_array(&installs_path());
    let action = jobs
        .iter()
        .find(|job| job.get("installId").and_then(|v| v.as_str()) == Some(install_id))
        .and_then(|job| job.get("action").and_then(|v| v.as_str()))
        .map(|s| s.to_string())
        .unwrap_or_else(|| "install".to_string());
    let mut remaining = jobs;
    remaining.retain(|job| job.get("installId").and_then(|v| v.as_str()) != Some(install_id));
    write_json_array(&installs_path(), &remaining);
    json!({
        "schemaVersion": 1,
        "engine": engine,
        "action": action,
        "detected": engine_installed(&engine),
        "availability": availability_snapshot()
    })
}

#[tauri::command]
pub fn agent_install_open_docs(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let engine = teammate_engine(req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()));
    let folder = studio_dir().join("agent-docs");
    let _ = std::fs::create_dir_all(&folder);
    let note = folder.join(format!("{engine}.txt"));
    if !note.exists() {
        let _ = std::fs::write(&note, format!("{engine} docs are kept on this computer.\n"));
    }
    let _ = std::process::Command::new("explorer").arg(&folder).spawn();
    Value::Null
}

fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn catalog_engine(value: &str) -> Option<&'static str> {
    match value {
        "claude" | "claude-code" => Some("claude-code"),
        "codex" => Some("codex"),
        "cursor" => Some("cursor"),
        "gemini" => Some("gemini"),
        "copilot" | "github-copilot" => Some("github-copilot"),
        "droid" => Some("droid"),
        "opencode" | "open-code" => Some("open-code"),
        "deepseek" | "deep-seek" => Some("deep-seek"),
        "grok" => Some("grok"),
        "kimi" => Some("kimi"),
        "amp" => Some("amp"),
        "antigravity" => Some("antigravity"),
        "aider" => Some("aider"),
        "muse" => Some("muse"),
        _ => None,
    }
}

#[tauri::command]
pub fn legacy_agent_sessions(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let thread_rows = threads().lock().unwrap().clone();
    let mut sessions = Vec::new();
    for thread in thread_rows {
        if thread.get("workspaceId").and_then(|v| v.as_str()) != Some(workspace_id) {
            continue;
        }
        let Some(pane_id) = thread.get("id").and_then(|v| v.as_str()).filter(|id| is_uuid(id)) else { continue };
        let provider = thread
            .get("provider")
            .or_else(|| thread.get("engine"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let Some(engine) = catalog_engine(provider) else { continue };
        let title = thread
            .get("title")
            .and_then(|v| v.as_str())
            .map(|title| plain_text(title, 80))
            .filter(|title| !title.is_empty());
        let updated = thread.get("updatedAtUnixMs").and_then(|v| v.as_i64()).unwrap_or(0).max(0);
        sessions.push(json!({
            "paneId": pane_id,
            "engine": engine,
            "title": title,
            "updatedAtUnixMs": updated
        }));
        if sessions.len() == 200 {
            break;
        }
    }
    json!({
        "schemaVersion": 1,
        "sessions": sessions
    })
}

fn messaging_pref_path() -> PathBuf {
    studio_dir().join("agent-messaging-preference.json")
}

#[tauri::command]
pub fn agent_messaging_preference() -> Value {
    let pref_path = messaging_pref_path();
    let val: Value = std::fs::read_to_string(&pref_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let enabled = val.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let read_only = val.get("readOnly").and_then(Value::as_bool).unwrap_or(false);
    let revision = val
        .get("revision")
        .and_then(Value::as_str)
        .unwrap_or("rev-1")
        .to_string();
    json!({
        "schemaVersion": 1,
        "enabled": enabled,
        "readOnly": read_only,
        "revision": revision
    })
}

#[tauri::command]
pub fn set_agent_messaging_preference(request: Option<Value>) -> Value {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let enabled = req.and_then(|r| r.get("enabled")).and_then(Value::as_bool).unwrap_or(true);
    let read_only = req.and_then(|r| r.get("readOnly")).and_then(Value::as_bool).unwrap_or(false);
    let next_rev = format!("rev-{}", now_ms());
    let data = json!({
        "enabled": enabled,
        "readOnly": read_only,
        "revision": next_rev
    });
    let pref_path = messaging_pref_path();
    if let Some(parent) = pref_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&pref_path, serde_json::to_string_pretty(&data).unwrap_or_default());
    json!({
        "schemaVersion": 1,
        "enabled": enabled,
        "readOnly": read_only,
        "revision": next_rev
    })
}

#[tauri::command]
pub fn agent_message_inbox(request: Option<Value>) -> Value {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let profile_id = req.and_then(|r| r.get("profileId")).and_then(Value::as_str).unwrap_or("");
    let before_seq: Option<u64> = req
        .and_then(|r| r.get("beforeSequence"))
        .and_then(Value::as_str)
        .and_then(|s| s.parse().ok())
        .or_else(|| req.and_then(|r| r.get("beforeSequence")).and_then(Value::as_u64));
    crate::dispatch_wire::inbox(profile_id, before_seq)
}

#[tauri::command]
pub fn send_agent_message(request: Option<Value>) -> Result<Value, String> {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let recipient_id = req
        .and_then(|r| r.get("recipientId").or_else(|| r.get("profileId")))
        .and_then(Value::as_str)
        .ok_or_else(|| "recipientId is required".to_string())?;
    let sender_id = req.and_then(|r| r.get("senderId")).and_then(Value::as_str).unwrap_or("user");
    let sender_name = req.and_then(|r| r.get("senderName")).and_then(Value::as_str).unwrap_or("Builder");
    let body = req.and_then(|r| r.get("body")).and_then(Value::as_str).ok_or_else(|| "body is required".to_string())?;
    let caller = if sender_id.is_empty() || sender_id == "user" || sender_id == "human" {
        "human"
    } else {
        "agent"
    };
    Ok(crate::dispatch_wire::send_agent(
        recipient_id,
        body,
        caller,
        sender_name,
        None,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn create_agent_persists_avatar_model_mode_and_effort() {
        let created = create_agent(Some(json!({
            "name": "Creation Integrity Agent",
            "engine": "claude-code",
            "purpose": "Verify create_agent persistence",
            "avatar": "{\"glyph\":\"rocket\"}",
            "defaultModel": "claude-sonnet-4-5",
            "defaultMode": "acceptEdits",
            "effort": "high"
        })));
        let id = created.get("id").and_then(Value::as_str).unwrap().to_string();
        assert_eq!(created.get("avatar").and_then(Value::as_str), Some("{\"glyph\":\"rocket\"}"));
        assert_eq!(created.get("defaultModel").and_then(Value::as_str), Some("claude-sonnet-4-5"));
        assert_eq!(created.get("defaultMode").and_then(Value::as_str), Some("acceptEdits"));
        let opts = created.get("defaultProviderOptions").and_then(Value::as_array).unwrap();
        assert!(opts.iter().any(|o| o.get("id").and_then(Value::as_str) == Some("effort") && o.get("value").and_then(Value::as_str) == Some("high")));

        // Clean up from in-memory roster
        let mut items = agents().lock().unwrap();
        items.retain(|a| a.id != id);
    }

    #[test]
    fn update_agent_profile_persists_character_avatar_and_resets_on_null() {
        let created = create_agent(Some(json!({
            "name": "Character Avatar Agent",
            "engine": "claude-code",
            "purpose": "Verify character avatar update and reset"
        })));
        let id = created.get("id").and_then(Value::as_str).unwrap().to_string();

        let char_json = r#"{"form":"squircle","swatch":0,"eyes":"oval","kind":"character","character":{"packId":"anime-legends","archetype":"coordinator"}}"#;
        let updated = update_agent_profile(Some(json!({
            "agentId": id,
            "name": "Character Avatar Agent",
            "brief": "Verify character avatar update and reset",
            "avatar": char_json
        })));
        assert_eq!(updated.get("avatar").and_then(Value::as_str), Some(char_json));

        // Omitting `avatar` preserves the stored character avatar
        let partial = update_agent_profile(Some(json!({
            "agentId": id,
            "name": "Character Avatar Agent Renamed",
            "brief": "Verify character avatar update and reset"
        })));
        assert_eq!(partial.get("avatar").and_then(Value::as_str), Some(char_json));

        // Passing explicit `"avatar": null` clears the stored avatar cleanly
        let reset = update_agent_profile(Some(json!({
            "agentId": id,
            "name": "Character Avatar Agent Renamed",
            "brief": "Verify character avatar update and reset",
            "avatar": Value::Null
        })));
        assert!(reset.get("avatar").is_none_or(Value::is_null));

        let mut items = agents().lock().unwrap();
        items.retain(|a| a.id != id);
    }

    #[test]
    fn accept_agent_draft_persists_avatar_model_mode_and_effort() {
        let req_id = Uuid::new_v4().to_string();
        let drafted = draft_agent_with_ai(Some(json!({
            "requestId": req_id,
            "seed": "Security auditor",
            "desiredEngine": "codex"
        })));
        assert!(drafted.get("draft").is_some());

        let accepted = accept_agent_draft(Some(json!({
            "requestId": req_id,
            "idempotencyKey": "idem-1",
            "name": "Security Auditor",
            "brief": "Audit security.",
            "engine": "codex",
            "avatar": "shield",
            "defaultModel": "gpt-5",
            "defaultMode": "readOnly",
            "effort": "medium",
            "proactivePosture": "proactive"
        })));
        let id = accepted.get("id").and_then(Value::as_str).unwrap().to_string();
        assert_eq!(accepted.get("avatar").and_then(Value::as_str), Some("shield"));
        assert_eq!(accepted.get("defaultModel").and_then(Value::as_str), Some("gpt-5"));
        assert_eq!(accepted.get("defaultMode").and_then(Value::as_str), Some("readOnly"));
        assert_eq!(accepted.get("proactivePosture").and_then(Value::as_str), Some("proactive"));
        let opts = accepted.get("defaultProviderOptions").and_then(Value::as_array).unwrap();
        assert!(opts.iter().any(|o| o.get("id").and_then(Value::as_str) == Some("effort") && o.get("value").and_then(Value::as_str) == Some("medium")));

        let mut items = agents().lock().unwrap();
        items.retain(|a| a.id != id);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&id));
    }

    #[test]
    fn draft_agent_with_runner_parses_live_json_and_falls_back_on_error() {
        let (name, brief) = draft_agent_with_runner(
            "Build a release engineer",
            "claude-code",
            |_provider, _prompt| {
                Ok("```json\n{\"name\":\"Release Engineer\",\"brief\":\"## Role\\nManage releases safely.\"}\n```".to_string())
            },
        );
        assert_eq!(name, "Release Engineer");
        assert!(brief.contains("Manage releases safely."));

        let (fallback_name, fallback_brief) = draft_agent_with_runner(
            "Create a frontend accessibility reviewer",
            "claude-code",
            |_provider, _prompt| Err("provider unavailable".to_string()),
        );
        assert!(!fallback_name.is_empty());
        assert!(fallback_brief.contains("## Execution Standards"));
    }

    #[test]
    fn run_provider_draft_prompt_refuses_live_cli_spawn_in_tests() {
        let err = run_provider_draft_prompt("grok", "Security auditor")
            .expect_err("unit tests must never spawn live external provider CLIs");
        assert!(err.contains("disabled in unit tests"), "got: {err}");
    }

    #[test]
    fn autonomy_config_roundtrips_and_places_sandbox_rejects_outside_paths() {
        let agent_id = format!("test-autonomy-{}", Uuid::new_v4());
        let mut cfg = AgentAutonomyConfig::default();
        cfg.tool_policies.insert("tasks".into(), "deny".into());
        cfg.tool_policies.insert("shell".into(), "ask".into());
        cfg.max_turns_per_run = Some(15);
        cfg.max_duration_secs = Some(600);
        cfg.failover_engines = vec!["codex".into(), "grok".into()];
        save_agent_autonomy_config(&agent_id, &cfg).expect("save autonomy config");

        let loaded = load_agent_autonomy_config(&agent_id);
        assert_eq!(loaded, cfg);

        let temp_root = std::env::temp_dir().join(format!("kite_places_root_{}", Uuid::new_v4()));
        let outside_root = std::env::temp_dir().join(format!("kite_places_out_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&temp_root).unwrap();
        std::fs::create_dir_all(&outside_root).unwrap();
        let inside_file = temp_root.join("notes.md");
        let outside_file = outside_root.join("secret.txt");
        std::fs::write(&inside_file, "ok").unwrap();
        std::fs::write(&outside_file, "secret").unwrap();

        let roots = vec![temp_root.clone()];
        assert!(validate_path_within_authorized_roots(&inside_file, &roots).is_ok());
        assert!(validate_path_within_authorized_roots(&outside_file, &roots).is_err());

        let _ = std::fs::remove_dir_all(&temp_root);
        let _ = std::fs::remove_dir_all(&outside_root);
    }

    #[test]
    fn audit_log_roundtrips_dry_run_eval_blocks_mutations_and_bundle_strips_secrets() {
        // 1. Audit log SQLite CRUD + filtering
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE agent_audit_log (
                id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, thread_id TEXT,
                tool_name TEXT NOT NULL, tool_family TEXT NOT NULL, verdict TEXT NOT NULL,
                reason TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, skill_event TEXT,
                created_at_unix_ms INTEGER NOT NULL
            );",
        )
        .unwrap();
        record_agent_audit_in_conn(
            &conn,
            &AgentAuditLogEntry {
                id: "aud-1".into(),
                agent_id: "ag-audit".into(),
                thread_id: Some("t-1".into()),
                tool_name: "kite_diff".into(),
                tool_family: "diff".into(),
                verdict: "denied".into(),
                reason: Some("Policy denied".into()),
                duration_ms: 4,
                skill_event: None,
                created_at_unix_ms: 1000,
            },
        )
        .unwrap();
        let denied = list_agent_audit_log_in_conn(&conn, Some("ag-audit"), Some("denied"), None, 10).unwrap();
        assert_eq!(denied.len(), 1);
        assert_eq!(denied[0].tool_name, "kite_diff");

        // 2. Dry-run eval blocks mutating calls & computes token budget
        let mind_root = std::env::temp_dir().join(format!("kite_eval_mind_{}", Uuid::new_v4()));
        let eval_agent_id = format!("test-eval-{}", Uuid::new_v4());
        std::fs::create_dir_all(mind_root.join(&eval_agent_id)).unwrap();
        let res = eval_agent_prompts_at(
            &mind_root,
            &eval_agent_id,
            &[
                "Read diff status".to_string(),
                "Write file and run cargo test".to_string(),
            ],
        );
        assert_eq!(res["totalCases"], 2);
        assert!(res["blockedMutations"].as_u64().unwrap() >= 2);
        assert_eq!(res["results"][0]["passed"], true);
        assert_eq!(res["results"][1]["passed"], false);

        // 3. Bundle secret & path stripping + curated 26 templates
        let raw_secret = "Use key sk-testsecret12345 and Bearer abcdef99 in C:\\Users\\Dev\\secret\\repo or /home/dev/project.";
        let sanitized = strip_bundle_secrets_and_paths(raw_secret);
        assert!(!sanitized.contains("sk-testsecret12345"));
        assert!(!sanitized.contains("abcdef99"));
        assert!(!sanitized.contains("C:\\Users\\Dev"));
        assert!(!sanitized.contains("/home/dev/project"));
        assert!(sanitized.contains("[REDACTED]"));
        assert!(sanitized.contains("<workspace>"));

        let templates = list_curated_agent_templates();
        let tpl_arr = templates["templates"].as_array().unwrap();
        assert_eq!(tpl_arr.len(), 26);
        assert!(tpl_arr.iter().any(|t| t["id"] == "workspace-chief-of-staff" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "odd-product-scout" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "hygiene-commit-steward" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "autonomous-delivery-watchdog" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "product-owner" && t["category"] == "planning"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "project-guardian" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "verifier" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "spec-keeper" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "argos" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "evolution-architect" && t["engine"] == "antigravity"));
        assert!(!tpl_arr.iter().any(|t| {
            let name = t["name"].as_str().unwrap_or("");
            name.contains("Blind Judge") || name.contains("QA Hunter") || name == "Watchdog"
        }));

        let summary = get_agent_autonomy_summary(None);
        assert!(summary["auditCounts"].is_object());
        assert!(summary["recentRoutineRuns"].is_array());
        let rail = list_agent_rail_activity_sync(None);
        if let Some(first) = rail.first() {
            assert!(first["runningSources"].is_array());
        }

        let _ = std::fs::remove_dir_all(&mind_root);
    }

    #[test]
    fn create_update_and_import_preserve_full_agent_fields_and_readiness_rubric() {
        let ws_dir = std::env::temp_dir().join(format!("kite-ag-rt-ws-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&ws_dir).unwrap();
        std::fs::write(ws_dir.join("AGENTS.md"), "# Workspace Rules\nClean room.\n").unwrap();

        let created = create_agent(Some(json!({
            "name": "Full Roundtrip Agent",
            "engine": "antigravity",
            "brief": "## Job\nKeep code clean.\n\n## Never-List\n- Never leak secrets.\n\n## First Task\nInspect status.",
            "memoryBudget": 3200,
            "reflectionMode": "auto",
            "allowAgentScheduling": true,
            "allowAgentMessaging": false,
            "placeDisplayNames": [ws_dir.to_string_lossy()],
            "disabledPluginIds": ["kite-ctx"],
            "linkedSkillRefs": ["workspace:odd-workflow"],
            "toolPolicies": { "shell": "ask", "filesystem_write": "ask", "ctx": "allow" },
            "maxTurnsPerRun": 12,
            "maxDurationSecs": 600,
            "failoverEngines": ["codex"],
            "sensitivePathRules": ["deploy/prod/**", "deploy/prod/**", "  ", "db/migrations/*.sql"],
            "knowledgePacks": [{ "name": "Agents", "rootPath": ws_dir.to_string_lossy(), "globs": ["AGENTS.md"], "enabled": true }]
        })));
        let id = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["memoryBudget"], 3200);
        assert_eq!(created["reflectionMode"], "auto");
        assert_eq!(created["allowAgentMessaging"], false);
        assert_eq!(created["linkedSkillRefs"], json!(["workspace:odd-workflow"]));
        assert_eq!(created["toolPolicies"]["shell"], "ask");
        assert_eq!(created["failoverEngines"], json!(["codex"]));
        assert_eq!(
            created["sensitivePathRules"],
            json!(["deploy/prod/**", "db/migrations/*.sql"])
        );
        assert_eq!(created["knowledgePacks"][0]["name"], "Agents");

        let updated = update_agent_profile(Some(json!({
            "agentId": id,
            "linkedSkillRefs": ["workspace:odd-workflow", "workspace:kite-delivery-loop"],
            "toolPolicies": { "shell": "deny", "filesystem_write": "ask", "ctx": "allow" },
            "failoverEngines": ["claude-code"],
            "sensitivePathRules": ["infra/**", "src/billing/**"]
        })));
        assert_eq!(
            updated["linkedSkillRefs"],
            json!(["workspace:odd-workflow", "workspace:kite-delivery-loop"])
        );
        assert_eq!(updated["toolPolicies"]["shell"], "deny");
        assert_eq!(updated["failoverEngines"], json!(["claude-code"]));
        assert_eq!(
            updated["sensitivePathRules"],
            json!(["infra/**", "src/billing/**"])
        );

        let bundle = export_agent_bundle(Some(json!({ "agentId": id }))).unwrap();
        assert_eq!(
            bundle["agent"]["sensitivePathRules"],
            json!(["infra/**", "src/billing/**"])
        );
        let imported = import_agent_bundle(Some(json!({ "bundle": bundle }))).unwrap();
        let imported_id = imported["agent"]["id"].as_str().unwrap().to_string();
        assert_eq!(imported["agent"]["reflectionMode"], "auto");
        assert_eq!(imported["agent"]["memoryBudget"], 3200);
        assert_eq!(imported["agent"]["toolPolicies"]["shell"], "deny");
        assert_eq!(
            imported["agent"]["sensitivePathRules"],
            json!(["infra/**", "src/billing/**"])
        );
        assert_eq!(
            imported["agent"]["linkedSkillRefs"],
            json!(["workspace:odd-workflow", "workspace:kite-delivery-loop"])
        );

        let bare = create_agent(Some(json!({
            "name": "Bare Agent",
            "engine": "antigravity",
            "brief": "Helper"
        })));
        let bare_id = bare["id"].as_str().unwrap().to_string();
        let bare_eval = eval_agent_prompts_at(
            &crate::agent_mind::agents_root(),
            &bare_id,
            &["Read diff".to_string()],
        );
        assert!(bare_eval["readinessScore"].as_u64().unwrap() < 30);
        assert_eq!(bare_eval["readinessPillars"].as_array().unwrap().len(), 8);

        let rich_eval = eval_agent_prompts_at(
            &crate::agent_mind::agents_root(),
            &id,
            &["Read diff".to_string()],
        );
        assert!(
            rich_eval["readinessScore"].as_u64().unwrap() >= 85,
            "richly configured specialist should score >= 85, got {}",
            rich_eval["readinessScore"]
        );

        agents().lock().unwrap().retain(|a| a.id != id && a.id != imported_id && a.id != bare_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&imported_id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&bare_id));
    }

    #[test]
    fn install_curated_agent_template_is_idempotent_for_ship_guard_and_discovery_architect() {
        let ws_dir = std::env::temp_dir().join(format!("kite-curated-ws-{}", Uuid::new_v4()));
        std::fs::create_dir_all(ws_dir.join("odd").join("tasks")).unwrap();
        std::fs::create_dir_all(ws_dir.join("docs")).unwrap();
        std::fs::write(ws_dir.join("AGENTS.md"), "# Kite Agents\n").unwrap();
        std::fs::write(ws_dir.join("odd").join("tasks").join("sample.md"), "# Sample ODD\n").unwrap();

        let ws_str = ws_dir.to_string_lossy().to_string();

        // Install Ship Guard twice (idempotent)
        let first_sg = install_curated_agent_template_core("ship-guard", Some(&ws_str), &[]).unwrap();
        assert_eq!(first_sg["created"], true);
        assert_eq!(first_sg["agent"]["engine"], "antigravity");
        assert!(
            first_sg["readinessScore"].as_u64().unwrap() >= 85,
            "ship-guard readiness must be >= 85, got {}",
            first_sg["readinessScore"]
        );
        let sg_id = first_sg["agentId"].as_str().unwrap().to_string();

        let second_sg = install_curated_agent_template_core("ship-guard", Some(&ws_str), &[]).unwrap();
        assert_eq!(second_sg["created"], false);
        assert_eq!(second_sg["agentId"].as_str(), Some(sg_id.as_str()));
        assert_eq!(
            second_sg["agent"]["linkedSkillRefs"],
            json!([
                "workspace:work-unit-commits",
                "workspace:pre-push-cleanroom-gate",
                "workspace:judgment-day"
            ])
        );

        // Install Discovery Architect via IPC entrypoint
        let da = install_curated_agent_template(json!({
            "request": {
                "templateId": "discovery-architect",
                "workspacePath": ws_str
            }
        }))
        .unwrap();
        assert_eq!(da["created"], true);
        assert_eq!(da["agent"]["engine"], "antigravity");
        assert!(
            da["readinessScore"].as_u64().unwrap() >= 85,
            "discovery-architect readiness must be >= 85, got {}",
            da["readinessScore"]
        );
        let da_id = da["agentId"].as_str().unwrap().to_string();
        assert_eq!(
            da["agent"]["linkedSkillRefs"],
            json!([
                "workspace:port-from-product",
                "workspace:odd-workflow",
                "workspace:cognitive-doc-design"
            ])
        );

        agents().lock().unwrap().retain(|a| a.id != sg_id && a.id != da_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&sg_id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&da_id));
    }

    #[test]
    fn availability_snapshot_covers_all_29_teammate_engines() {
        let snap = availability_snapshot();
        let rows = snap["teammates"].as_array().expect("teammates array");
        let engines: Vec<&str> = rows
            .iter()
            .filter_map(|row| row.get("engine").and_then(|v| v.as_str()))
            .collect();
        for expected in [
            "claude-code",
            "codex",
            "cursor",
            "gemini",
            "github-copilot",
            "droid",
            "open-code",
            "opencode2",
            "deep-seek",
            "grok",
            "kimi",
            "kiro",
            "cline",
            "goose",
            "qwen-code",
            "hermes",
            "aug",
            "devin",
            "omp",
            "kilo",
            "mimo-code",
            "codebuddy",
            "pi",
            "amp",
            "antigravity",
            "gentle-shell",
            "qoder",
            "aider",
            "muse",
        ] {
            assert!(
                engines.contains(&expected),
                "availability_snapshot missing engine {expected}"
            );
        }
        assert_eq!(engines.len(), 29);
    }

    #[test]
    fn sensitive_path_rules_cap_at_50_and_rail_forwards_sensitive_approvals() {
        let many_rules: Vec<Value> = (0..75).map(|i| json!(format!("custom/rule-{i}/**"))).collect();
        let mut cfg = AgentAutonomyConfig::default();
        sanitize_autonomy_config_patch(&json!({ "sensitive_path_rules": many_rules }), &mut cfg);
        assert_eq!(cfg.sensitive_path_rules.len(), 50);
        assert_eq!(cfg.sensitive_path_rules[0], "custom/rule-0/**");
        assert_eq!(cfg.sensitive_path_rules[49], "custom/rule-49/**");

        let created = create_agent(Some(json!({
            "name": "Rail Sensitive Agent",
            "engine": "antigravity",
            "brief": "Checks rail activity"
        })));
        let id = created["id"].as_str().unwrap().to_string();
        let agents_root = crate::agent_mind::agents_root();
        let upserted = crate::agent_items::upsert_sensitive_approval_work_item_at(
            &agents_root,
            crate::agent_items::SensitiveApprovalWorkItemRequest {
                agent_id: id.clone(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve Swarm edit".to_string(),
                description: None,
                question: Some("Allow?".to_string()),
                linked_thread_id: Some("thr-rail-1".to_string()),
                approval_request_id: Some("req-rail-1".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Swarm".to_string()],
                target_paths: vec!["src-tauri/src/chat/swarm/mod.rs".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        assert_eq!(upserted["created"], true);

        let rail = list_agent_rail_activity_sync(None);
        let entry = rail
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(id.as_str()))
            .expect("agent rail entry");
        assert_eq!(entry["needsYou"], true);
        assert_eq!(entry["sensitiveApprovalCount"], 1);
        assert_eq!(entry["sensitiveModules"], json!(["Swarm"]));

        agents().lock().unwrap().retain(|a| a.id != id);
        let _ = std::fs::remove_dir_all(agents_root.join(&id));
    }

    #[test]
    fn update_agent_profile_propagates_default_mode_to_idle_threads_only() {
        let created = create_agent(Some(json!({
            "name": "Mode Sync Agent",
            "engine": "antigravity",
            "brief": "Propagates mode",
            "defaultMode": "supervised"
        })));
        let id = created["id"].as_str().unwrap().to_string();
        let idle_tid = format!("thr-idle-{}", Uuid::new_v4());
        let running_tid = format!("thr-run-{}", Uuid::new_v4());
        let other_tid = format!("thr-other-{}", Uuid::new_v4());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({ "id": idle_tid, "profileId": id, "mode": "supervised", "status": "idle" }));
            list.push(json!({ "id": running_tid, "profileId": id, "mode": "supervised", "status": "running" }));
            list.push(json!({ "id": other_tid, "profileId": "other-agent", "mode": "supervised", "status": "idle" }));
        }

        let updated = update_agent_profile(Some(json!({
            "agentId": id,
            "defaultMode": "fullAccess"
        })));
        assert_eq!(updated["defaultMode"], "fullAccess");

        {
            let list = threads().lock().unwrap();
            let idle_mode = list.iter().find(|t| t["id"] == idle_tid).and_then(|t| t["mode"].as_str());
            let run_mode = list.iter().find(|t| t["id"] == running_tid).and_then(|t| t["mode"].as_str());
            let other_mode = list.iter().find(|t| t["id"] == other_tid).and_then(|t| t["mode"].as_str());
            assert_eq!(idle_mode, Some("fullAccess"));
            assert_eq!(run_mode, Some("supervised"));
            assert_eq!(other_mode, Some("supervised"));
            drop(list);
        }

        threads().lock().unwrap().retain(|t| {
            let tid = t["id"].as_str().unwrap_or("");
            tid != idle_tid && tid != running_tid && tid != other_tid
        });
        agents().lock().unwrap().retain(|a| a.id != id);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&id));
    }

    #[test]
    fn canonical_tool_families_include_campaign_and_subagents() {
        assert_eq!(CANONICAL_TOOL_FAMILIES.len(), 13);
        assert!(CANONICAL_TOOL_FAMILIES.contains(&"campaign"));
        assert!(CANONICAL_TOOL_FAMILIES.contains(&"subagents"));

        let agent_id = format!("test-families-{}", Uuid::new_v4());
        set_agent_tool_policy_allow(&agent_id, "campaign").expect("allow campaign family");
        set_agent_tool_policy_allow(&agent_id, "subagents").expect("allow subagents family");
        let cfg = load_agent_autonomy_config(&agent_id);
        assert_eq!(cfg.tool_policies.get("campaign").map(String::as_str), Some("allow"));
        assert_eq!(cfg.tool_policies.get("subagents").map(String::as_str), Some("allow"));
    }

    #[test]
    fn proactive_posture_create_update_validation_and_starter_sync() {
        assert_eq!(normalize_proactive_posture("  PROACTIVE "), Some("proactive"));
        assert_eq!(normalize_proactive_posture("Autonomous"), Some("autonomous"));
        assert_eq!(normalize_proactive_posture("on_demand"), Some("on_demand"));
        assert_eq!(normalize_proactive_posture("turbo"), None);
        assert_eq!(normalize_proactive_posture(""), None);

        let default_agent = create_agent(Some(json!({
            "name": "Default Posture Agent",
            "engine": "antigravity",
            "brief": "Checks default posture"
        })));
        let default_id = default_agent["id"].as_str().unwrap().to_string();
        assert_eq!(default_agent["proactivePosture"], "on_demand");

        let proactive_agent = create_agent(Some(json!({
            "name": "Proactive Posture Agent",
            "engine": "antigravity",
            "brief": "Checks proactive posture",
            "proactivePosture": "  PROACTIVE "
        })));
        let proactive_id = proactive_agent["id"].as_str().unwrap().to_string();
        assert_eq!(proactive_agent["proactivePosture"], "proactive");

        // Invalid posture is rejected cleanly without mutating the stored profile
        let invalid = update_agent_profile(Some(json!({
            "agentId": proactive_id,
            "proactivePosture": "hyper_auto"
        })));
        assert_eq!(invalid["valid"], false);
        assert_eq!(invalid["code"], "invalid_proactive_posture");
        assert!(invalid["error"].as_str().is_some());
        assert_eq!(agent_profile_json(&proactive_id)["proactivePosture"], "proactive");

        // Valid posture update + syncStarterRoutines
        let updated = update_agent_profile(Some(json!({
            "agentId": default_id,
            "proactivePosture": "autonomous",
            "syncStarterRoutines": true
        })));
        assert_eq!(updated["proactivePosture"], "autonomous");
        assert_eq!(agent_profile_json(&default_id)["proactivePosture"], "autonomous");
        let has_starter = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.get("agentId").and_then(Value::as_str) == Some(default_id.as_str()));
        assert!(
            has_starter,
            "syncStarterRoutines: true should ensure a starter routine for autonomous posture"
        );

        // Reverting back to on_demand WITHOUT syncStarterRoutines must pause starterPosture routines
        let reverted = update_agent_profile(Some(json!({
            "agentId": default_id,
            "proactivePosture": "on_demand"
        })));
        assert_eq!(reverted["proactivePosture"], "on_demand");
        let starter_still_enabled = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .any(|r| {
                r.get("agentId").and_then(Value::as_str) == Some(default_id.as_str())
                    && r.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    && r.get("enabled").and_then(Value::as_bool) == Some(true)
            });
        assert!(
            !starter_still_enabled,
            "reverting posture to on_demand must pause starterPosture routines even without syncStarterRoutines"
        );

        crate::persist::routines()
            .lock()
            .unwrap()
            .retain(|r| r.get("agentId").and_then(Value::as_str) != Some(default_id.as_str()));
        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != default_id && a.id != proactive_id);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&default_id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&proactive_id));
    }

    #[test]
    fn list_agent_rail_activity_counts_idle_unread_and_excludes_archived_or_child_threads() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Rail Unread Tester",
            "engine": "antigravity",
            "brief": "Tests unread dot counting"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_unread_1 = format!("t-rail-u1-{}", Uuid::new_v4().simple());
        let t_unread_2 = format!("t-rail-u2-{}", Uuid::new_v4().simple());
        let t_archived = format!("t-rail-arch-{}", Uuid::new_v4().simple());
        let t_child = format!("t-rail-child-{}", Uuid::new_v4().simple());
        let t_running = format!("t-rail-run-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_unread_1,
                "profileId": aid,
                "title": "Routine: Morning Sync",
                "status": "idle",
                "unread": true,
                "items": []
            }));
            list.push(json!({
                "id": t_unread_2,
                "profileId": aid,
                "title": "Direct Chat",
                "status": "idle",
                "unread": true,
                "items": []
            }));
            list.push(json!({
                "id": t_archived,
                "profileId": aid,
                "title": "Routine: Archived Quiet",
                "status": "idle",
                "unread": true,
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            }));
            list.push(json!({
                "id": t_child,
                "profileId": aid,
                "title": "Side Chat",
                "status": "idle",
                "unread": true,
                "sideChat": true,
                "items": []
            }));
            list.push(json!({
                "id": t_running,
                "profileId": aid,
                "title": "Active Run",
                "status": "running",
                "unread": true,
                "items": []
            }));
        }

        let rows = list_agent_rail_activity_sync(None);
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");
        assert_eq!(row["unreadCount"], json!(2));

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn list_agent_rail_activity_surfaces_active_waiting_and_unread_conversations_without_cap_4() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Rail Conversations Tester",
            "engine": "antigravity",
            "brief": "Tests childRuns conversation projection"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_wait_apr = format!("t-conv-apr-{}", Uuid::new_v4().simple());
        let t_wait_inp = format!("t-conv-inp-{}", Uuid::new_v4().simple());
        let t_run_1 = format!("t-conv-run1-{}", Uuid::new_v4().simple());
        let t_run_2 = format!("t-conv-run2-{}", Uuid::new_v4().simple());
        let t_unread_1 = format!("t-conv-unr1-{}", Uuid::new_v4().simple());
        let t_unread_2 = format!("t-conv-unr2-{}", Uuid::new_v4().simple());
        let t_idle_read = format!("t-conv-idle-{}", Uuid::new_v4().simple());
        let t_child_sub = format!("t-conv-sub-{}", Uuid::new_v4().simple());
        let t_arch = format!("t-conv-arch-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_unread_2,
                "profileId": aid,
                "title": "Unread Two",
                "status": "idle",
                "unread": true,
                "createdAtUnixMs": 500,
                "updatedAtUnixMs": 900,
                "items": []
            }));
            list.push(json!({
                "id": t_run_2,
                "profileId": aid,
                "title": "Running Two",
                "status": "running",
                "createdAtUnixMs": 400,
                "updatedAtUnixMs": 800,
                "items": []
            }));
            list.push(json!({
                "id": t_wait_apr,
                "profileId": aid,
                "title": "Needs Approval Chat",
                "status": "waiting",
                "pendingApproval": { "requestId": "req-1", "toolName": "shell" },
                "createdAtUnixMs": 200,
                "updatedAtUnixMs": 700,
                "items": []
            }));
            list.push(json!({
                "id": t_wait_inp,
                "profileId": aid,
                "title": "Needs Input Chat",
                "status": "idle",
                "pendingUserInput": { "requestId": "inp-1", "questions": [] },
                "createdAtUnixMs": 250,
                "updatedAtUnixMs": 750,
                "items": []
            }));
            list.push(json!({
                "id": t_run_1,
                "profileId": aid,
                "title": "Running One",
                "status": "running",
                "createdAtUnixMs": 100,
                "updatedAtUnixMs": 1000,
                "items": []
            }));
            list.push(json!({
                "id": t_unread_1,
                "profileId": aid,
                "title": "Routine: Unread One",
                "routineId": "rt-1",
                "status": "idle",
                "unread": true,
                "createdAtUnixMs": 300,
                "updatedAtUnixMs": 600,
                "items": []
            }));
            list.push(json!({
                "id": t_idle_read,
                "profileId": aid,
                "title": "Settled Read Chat",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 50,
                "updatedAtUnixMs": 50,
                "items": []
            }));
            list.push(json!({
                "id": t_child_sub,
                "profileId": aid,
                "parentThreadId": t_run_1,
                "startedByAgent": true,
                "title": "Nested Subagent",
                "status": "running",
                "unread": true,
                "createdAtUnixMs": 10,
                "items": []
            }));
            list.push(json!({
                "id": t_arch,
                "profileId": aid,
                "title": "Archived Unread",
                "status": "idle",
                "unread": true,
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            }));
            list.push(json!({
                "id": format!("{aid}-campaign-stage"),
                "profileId": aid,
                "title": "Campaign Scout",
                "campaignId": "camp-rail-1",
                "campaignStage": "scout",
                "status": "running",
                "unread": true,
                "createdAtUnixMs": 11,
                "items": []
            }));
        }

        let rows = list_agent_rail_activity_sync(Some(json!({ "conversationsLimit": 10 })));
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(row["needsYou"], json!(true));
        assert_eq!(row["totalConversationCount"], json!(7));
        let child_runs = row["childRuns"].as_array().expect("childRuns array");
        assert_eq!(child_runs.len(), 7, "should return all 7 non-child conversations when limit=10: {child_runs:?}");

        let ids: Vec<&str> = child_runs
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(
            ids,
            vec![
                t_wait_apr.as_str(),
                t_wait_inp.as_str(),
                t_run_1.as_str(),
                t_run_2.as_str(),
                t_unread_1.as_str(),
                t_unread_2.as_str(),
                t_idle_read.as_str(),
            ]
        );
        assert_eq!(child_runs[0]["attention"], json!("approval"));
        assert_eq!(child_runs[1]["attention"], json!("input"));
        assert_eq!(child_runs[2]["status"], json!("running"));
        assert_eq!(child_runs[4]["status"], json!("unread"));
        assert_eq!(child_runs[4]["routineId"], json!("rt-1"));
        assert_eq!(row["unreadCount"], json!(2));
        assert_eq!(child_runs[6]["status"], json!("idle"));
        assert_eq!(child_runs[6]["attention"], json!("idle"));

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn list_agent_rail_activity_retains_pinned_conversations_after_read_without_inflating_counts() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Pinned Conversations Tester",
            "engine": "antigravity",
            "brief": "Tests pinned conversation persistence in childRuns"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_wait = format!("t-pin-wait-{}", Uuid::new_v4().simple());
        let t_run = format!("t-pin-run-{}", Uuid::new_v4().simple());
        let t_pinned_unread = format!("t-pin-unr-{}", Uuid::new_v4().simple());
        let t_pinned_read = format!("t-pin-read-{}", Uuid::new_v4().simple());
        let t_unpinned_unread = format!("t-unpin-unr-{}", Uuid::new_v4().simple());
        let t_unpinned_read = format!("t-unpin-read-{}", Uuid::new_v4().simple());
        let t_pinned_child = format!("t-pin-child-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_unpinned_unread,
                "profileId": aid,
                "title": "Unpinned Unread",
                "status": "idle",
                "unread": true,
                "pinned": false,
                "createdAtUnixMs": 100,
                "items": []
            }));
            list.push(json!({
                "id": t_pinned_read,
                "profileId": aid,
                "title": "Pinned Settled Read",
                "status": "idle",
                "unread": false,
                "pinned": true,
                "createdAtUnixMs": 200,
                "items": []
            }));
            list.push(json!({
                "id": t_pinned_unread,
                "profileId": aid,
                "title": "Pinned Unread",
                "status": "idle",
                "unread": true,
                "pinned": true,
                "createdAtUnixMs": 300,
                "items": []
            }));
            list.push(json!({
                "id": t_run,
                "profileId": aid,
                "title": "Running Chat",
                "status": "running",
                "pinned": false,
                "createdAtUnixMs": 400,
                "items": []
            }));
            list.push(json!({
                "id": t_wait,
                "profileId": aid,
                "title": "Waiting Chat",
                "status": "waiting",
                "pinned": false,
                "createdAtUnixMs": 500,
                "items": []
            }));
            list.push(json!({
                "id": t_unpinned_read,
                "profileId": aid,
                "title": "Unpinned Read",
                "status": "idle",
                "unread": false,
                "pinned": false,
                "createdAtUnixMs": 50,
                "items": []
            }));
            list.push(json!({
                "id": t_pinned_child,
                "profileId": aid,
                "parentThreadId": t_run,
                "startedByAgent": true,
                "title": "Pinned Subagent Child",
                "status": "idle",
                "unread": false,
                "pinned": true,
                "createdAtUnixMs": 25,
                "items": []
            }));
        }

        let rows = list_agent_rail_activity_sync(Some(json!({ "conversationsLimit": 10 })));
        let row = rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(row["runningCount"], json!(1));
        assert_eq!(row["unreadCount"], json!(2));
        assert_eq!(row["needsYou"], json!(true));
        assert_eq!(row["totalConversationCount"], json!(6));

        let child_runs = row["childRuns"].as_array().expect("childRuns array");
        let ids: Vec<&str> = child_runs
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(
            ids,
            vec![
                t_wait.as_str(),
                t_run.as_str(),
                t_pinned_unread.as_str(),
                t_pinned_read.as_str(),
                t_unpinned_unread.as_str(),
                t_unpinned_read.as_str(),
            ]
        );
        assert_eq!(child_runs[0]["pinned"], json!(false));
        assert_eq!(child_runs[2]["status"], json!("unread"));
        assert_eq!(child_runs[2]["pinned"], json!(true));
        assert_eq!(child_runs[3]["status"], json!("pinned"));
        assert_eq!(child_runs[3]["attention"], json!("pinned"));
        assert_eq!(child_runs[3]["pinned"], json!(true));
        assert_eq!(child_runs[3]["unread"], json!(false));
        assert_eq!(child_runs[5]["status"], json!("idle"));

        // Unpinning the settled read conversation drops it to tier 5 idle and pushes it out of the default top 3.
        let unpinned = crate::chat::threads::set_pinned(&t_pinned_read, false);
        assert_eq!(unpinned["pinned"], json!(false));
        let rows_after_unpin = list_agent_rail_activity_sync(None);
        let row_after_unpin = rows_after_unpin
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");
        let ids_after_unpin: Vec<&str> = row_after_unpin["childRuns"]
            .as_array()
            .expect("childRuns array")
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(ids_after_unpin.len(), DEFAULT_RAIL_CONVERSATIONS_LIMIT);
        assert!(!ids_after_unpin.contains(&t_pinned_read.as_str()));

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn create_agent_defaults_to_full_access_and_syncs_routines_and_global_apply() {
        let created = create_agent(Some(json!({
            "name": "Default Full Access Agent",
            "engine": "antigravity",
            "brief": "Checks defaultMode and routine sync"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["defaultMode"], "fullAccess");

        let rid = format!("r-sync-{}", Uuid::new_v4().simple());
        {
            let mut rlist = crate::persist::routines().lock().unwrap();
            rlist.push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Sync Check Routine",
                "prompt": "Check repo",
                "routineMode": "look_around",
                "permissionMode": "fullAccess",
                "enabled": false
            }));
        }

        // Updating agent to readOnly syncs its routine to readOnly too.
        let ro_updated = update_agent_profile(Some(json!({
            "agentId": aid,
            "defaultMode": "readOnly"
        })));
        assert_eq!(ro_updated["defaultMode"], "readOnly");
        {
            let rlist = crate::persist::routines().lock().unwrap();
            let r = rlist.iter().find(|r| r["id"] == rid).unwrap();
            assert_eq!(r["permissionMode"], "readOnly");
        }

        // Passing explicit null ("Automatic") resets defaultMode to None and propagates global fullAccess.
        let reset = update_agent_profile(Some(json!({
            "agentId": aid,
            "defaultMode": Value::Null
        })));
        assert_eq!(reset["defaultMode"], Value::Null);
        {
            let rlist = crate::persist::routines().lock().unwrap();
            let r = rlist.iter().find(|r| r["id"] == rid).unwrap();
            assert_eq!(r["permissionMode"], "fullAccess");
        }

        // apply_global_access_mode_to_existing applies across agents, routines, and idle threads.
        let idle_tid = format!("thr-global-{}", Uuid::new_v4().simple());
        {
            let mut tlist = threads().lock().unwrap();
            tlist.push(json!({
                "id": idle_tid,
                "profileId": aid,
                "mode": "readOnly",
                "status": "idle"
            }));
        }
        let (ag_cnt, rt_cnt, th_cnt) = apply_global_access_mode_to_existing("fullAccess");
        assert!(ag_cnt >= 1);
        assert!(th_cnt >= 1);
        let _ = rt_cnt;
        assert_eq!(agent_profile_json(&aid)["defaultMode"], "fullAccess");
        {
            let tlist = threads().lock().unwrap();
            let t = tlist.iter().find(|t| t["id"] == idle_tid).unwrap();
            assert_eq!(t["mode"], "fullAccess");
        }

        threads().lock().unwrap().retain(|t| t["id"] != idle_tid);
        crate::persist::routines().lock().unwrap().retain(|r| r["id"] != rid);
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn create_agent_with_only_memory_write_approval_persists_autonomy_config() {
        let created = create_agent(Some(json!({
            "name": "Memory Guard Agent",
            "engine": "antigravity",
            "brief": "Checks memoryWriteApproval alone",
            "memoryWriteApproval": true,
            "templateId": "ship-guard",
            "templateVersion": 2,
            "reconciledContractVersion": 2
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["memoryWriteApproval"], json!(true));
        assert_eq!(created["templateId"], json!("ship-guard"));
        assert_eq!(created["templateVersion"], json!(2));
        assert_eq!(created["reconciledContractVersion"], json!(2));

        let loaded_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(loaded_cfg.memory_write_approval, Some(true));
        let loaded_json = agent_profile_json(&aid);
        assert_eq!(loaded_json["memoryWriteApproval"], json!(true));
        assert_eq!(loaded_json["templateId"], json!("ship-guard"));

        let updated = update_agent_profile(Some(json!({
            "agentId": aid,
            "templateVersion": 3
        })));
        assert_eq!(updated["templateId"], json!("ship-guard"));
        assert_eq!(updated["templateVersion"], json!(3));

        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn export_agent_bundle_at_reads_nested_skill_md_and_provenance() {
        let created = create_agent(Some(json!({
            "name": "Nested Skill Exporter",
            "engine": "claude-code",
            "brief": "Exports nested and flat skills",
            "memoryWriteApproval": true,
            "templateId": "discovery-architect",
            "templateVersion": 2
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        let temp_root = std::env::temp_dir().join(format!("kite-bundle-export-{}", Uuid::new_v4()));
        let skills_dir = temp_root.join(&aid).join("skills");
        std::fs::create_dir_all(skills_dir.join("nested-skill")).unwrap();
        let nested_src = "---\nname: Nested Skill\ndescription: Read from SKILL.md\n---\nUse SKILL.md.\n";
        let flat_src = "---\nname: Flat Skill\ndescription: Read from flat file\n---\nUse flat file.\n";
        std::fs::write(skills_dir.join("nested-skill").join("SKILL.md"), nested_src).unwrap();
        std::fs::write(skills_dir.join("flat-skill.md"), flat_src).unwrap();

        let bundle = export_agent_bundle_at(&temp_root, &aid).unwrap();
        assert_eq!(bundle["agent"]["memoryWriteApproval"], json!(true));
        assert_eq!(bundle["agent"]["templateId"], json!("discovery-architect"));
        assert_eq!(bundle["agent"]["templateVersion"], json!(2));

        let skills = bundle["skills"].as_array().unwrap();
        let nested_entry = skills.iter().find(|s| s["id"] == "nested-skill").unwrap();
        let flat_entry = skills.iter().find(|s| s["id"] == "flat-skill").unwrap();
        assert_eq!(nested_entry["source"].as_str(), Some(nested_src));
        assert_eq!(flat_entry["source"].as_str(), Some(flat_src));

        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(&temp_root);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn resolve_agent_authorized_roots_and_default_workspace_match_canonical_paths() {
        let suffix = Uuid::new_v4().simple().to_string();
        let ws_id = format!("ws-canon-{suffix}");
        let ws_dir = std::env::temp_dir().join(format!("kite-canon-ws-{suffix}"));
        std::fs::create_dir_all(&ws_dir).unwrap();
        let forward_path = plain_display_path(&ws_dir).replace('\\', "/");

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            wss.push(crate::persist::Workspace {
                id: ws_id.clone(),
                display_name: format!("Canon Repo {suffix}"),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            crate::persist::paths()
                .lock()
                .unwrap()
                .insert(ws_id.clone(), plain_display_path(&ws_dir));
        }

        let created = create_agent(Some(json!({
            "name": "Path Canonical Agent",
            "engine": "claude-code",
            "brief": "Resolves paths cleanly",
            "placeDisplayNames": [forward_path]
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let agent = agents()
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.id == aid)
            .cloned()
            .unwrap();

        assert_eq!(
            resolve_agent_default_workspace_id(None, &agent),
            Some(ws_id.clone())
        );
        let roots = resolve_agent_authorized_roots(Some(&aid), None);
        let expected_canon = normalize_lexical_path(&ws_dir.canonicalize().unwrap_or(ws_dir.clone()));
        assert!(
            roots.contains(&expected_canon),
            "expected {expected_canon:?} in {roots:?}"
        );

        agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces().lock().unwrap().retain(|w| w.id != ws_id);
        crate::persist::paths().lock().unwrap().remove(&ws_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn update_agent_profile_places_syncs_packs_routines_and_invalidates_idle_sessions() {
        let suffix = Uuid::new_v4().simple().to_string();
        let ws_old_id = format!("ws-old-{suffix}");
        let ws_new_id = format!("ws-new-{suffix}");
        let ws_old_dir = std::env::temp_dir().join(format!("kite-sync-old-{suffix}"));
        let ws_new_dir = std::env::temp_dir().join(format!("kite-sync-new-{suffix}"));
        std::fs::create_dir_all(&ws_old_dir).unwrap();
        std::fs::create_dir_all(&ws_new_dir).unwrap();
        std::fs::write(ws_old_dir.join("OLD.md"), "# Old Repo").unwrap();
        std::fs::write(ws_new_dir.join("NEW.md"), "# New Repo").unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            wss.push(crate::persist::Workspace {
                id: ws_old_id.clone(),
                display_name: format!("Old Repo {suffix}"),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            wss.push(crate::persist::Workspace {
                id: ws_new_id.clone(),
                display_name: format!("New Repo {suffix}"),
                created_at_unix_ms: 2,
                last_opened_at_unix_ms: 2,
                pinned: false,
                available: true,
            });
            let mut ps = crate::persist::paths().lock().unwrap();
            ps.insert(ws_old_id.clone(), plain_display_path(&ws_old_dir));
            ps.insert(ws_new_id.clone(), plain_display_path(&ws_new_dir));
        }

        let created = create_agent(Some(json!({
            "name": "Sync Cascade Agent",
            "engine": "claude-code",
            "brief": "Cascades Places changes",
            "templateId": "evolution-architect",
            "placeDisplayNames": [plain_display_path(&ws_old_dir)]
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let mind_root = crate::agent_mind::agents_root();

        let mut cfg = load_agent_autonomy_config(&aid);
        cfg.knowledge_packs = vec![KnowledgePackConfig {
            id: "kp-evolution-architect-workspace".to_string(),
            name: "Workspace Overview".to_string(),
            root_path: plain_display_path(&ws_old_dir),
            globs: vec!["*.md".to_string()],
            enabled: true,
        }];
        save_agent_autonomy_config(&aid, &cfg).unwrap();
        sync_autonomy_knowledge_packs_to_mind(&mind_root, &aid, &cfg, Some(&ws_old_dir));

        let routine_id = format!("rt-sync-{suffix}");
        crate::persist::routines().lock().unwrap().push(json!({
            "id": routine_id,
            "agentId": aid,
            "workspaceId": ws_old_id,
            "author": "template",
            "templateRoutineId": "evolution-architect-charter-scout",
            "starterPosture": false,
            "title": "Charter Scout"
        }));

        let idle_tid = format!("thr-idle-sync-{suffix}");
        threads().lock().unwrap().push(json!({
            "id": idle_tid,
            "profileId": aid,
            "workspaceId": ws_old_id,
            "status": "idle"
        }));
        {
            let mut mgr = crate::chat::runtime::session_manager().lock().unwrap();
            let spec = crate::chat::session::SessionSpec {
                thread_id: idle_tid.clone(),
                driver: "antigravity".to_string(),
                connection_id: None,
                working_directory: Some(plain_display_path(&ws_old_dir)),
                mode: crate::chat::session::SessionMode::Persistent,
                recipe: None,
                resume_handle: None,
                extra_env: Vec::new(),
            };
            let transport = Box::new(crate::chat::session::ScriptedTransport::new());
            mgr.attach(spec, transport).unwrap();
            mgr.start(&idle_tid).unwrap();
        }

        let updated = update_agent_profile(Some(json!({
            "agentId": aid,
            "placeDisplayNames": [plain_display_path(&ws_new_dir)]
        })));
        assert_eq!(
            updated["placeDisplayNames"],
            json!([plain_display_path(&ws_new_dir)])
        );

        let updated_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(
            updated_cfg.knowledge_packs[0].root_path,
            plain_display_path(&ws_new_dir)
        );
        let updated_idx = crate::agent_mind::knowledge::load_knowledge_index_at(&mind_root, &aid);
        let pack_idx = updated_idx
            .packs
            .iter()
            .find(|p| p.id == "kp-evolution-architect-workspace")
            .unwrap();
        assert_eq!(
            normalize_comparable_path(&pack_idx.root),
            normalize_comparable_path(&plain_display_path(&ws_new_dir))
        );
        assert!(
            updated_idx
                .chunks
                .iter()
                .any(|c| c.path.ends_with("NEW.md")),
            "expected reindexed NEW.md chunk in {:?}",
            updated_idx.chunks
        );
        assert!(
            !updated_idx
                .chunks
                .iter()
                .any(|c| c.path.ends_with("OLD.md")),
            "stale OLD.md chunk must be purged"
        );

        let routine_ws = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(routine_id.as_str()))
            .and_then(|r| r.get("workspaceId").and_then(Value::as_str).map(ToString::to_string));
        assert_eq!(routine_ws, Some(ws_new_id.clone()));

        assert!(
            crate::chat::runtime::session_manager()
                .lock()
                .unwrap()
                .status(&idle_tid)
                .is_none(),
            "idle warm session must be invalidated when Places change"
        );

        threads().lock().unwrap().retain(|t| t["id"] != idle_tid);
        crate::persist::routines()
            .lock()
            .unwrap()
            .retain(|r| r["id"] != routine_id);
        agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_old_id && w.id != ws_new_id);
        let mut ps = crate::persist::paths().lock().unwrap();
        ps.remove(&ws_old_id);
        ps.remove(&ws_new_id);
        drop(ps);
        let _ = std::fs::remove_dir_all(&ws_old_dir);
        let _ = std::fs::remove_dir_all(&ws_new_dir);
        let _ = std::fs::remove_dir_all(mind_root.join(&aid));
    }

    #[test]
    fn continuous_evolution_defaults_and_explicit_overrides() {
        let default_cfg = AgentAutonomyConfig::default();
        assert!(is_continuous_evolution_enabled("evolution-architect", &default_cfg, None));
        assert!(is_continuous_evolution_enabled("custom-1", &default_cfg, Some("evolution-architect")));
        assert!(is_continuous_evolution_enabled("custom-2", &default_cfg, Some("product-owner")));
        assert!(is_continuous_evolution_enabled("custom-3", &default_cfg, Some("workspace-chief-of-staff")));
        assert!(!is_continuous_evolution_enabled("custom-blank", &default_cfg, None));

        let mut policy_allow = AgentAutonomyConfig::default();
        policy_allow.tool_policies.insert("campaign".into(), "allow".into());
        assert!(is_continuous_evolution_enabled("custom-blank", &policy_allow, None));

        let mut policy_deny = AgentAutonomyConfig::default();
        policy_deny.tool_policies.insert("campaign".into(), "deny".into());
        assert!(!is_continuous_evolution_enabled("evolution-architect", &policy_deny, None));

        let mut explicit_off = AgentAutonomyConfig::default();
        explicit_off.continuous_evolution_enabled = Some(false);
        explicit_off.tool_policies.insert("campaign".into(), "allow".into());
        assert!(!is_continuous_evolution_enabled("evolution-architect", &explicit_off, None));
    }

    #[test]
    fn continuous_evolution_toggle_syncs_tool_policies_and_persists() {
        let mut cfg = AgentAutonomyConfig::default();
        sanitize_autonomy_config_patch(&json!({ "continuousEvolutionEnabled": true }), &mut cfg);
        assert_eq!(cfg.continuous_evolution_enabled, Some(true));
        assert_eq!(cfg.tool_policies.get("campaign").map(String::as_str), Some("allow"));

        sanitize_autonomy_config_patch(
            &json!({
                "continuousEvolutionEnabled": false,
                "toolPolicies": { "campaign": "ask" }
            }),
            &mut cfg,
        );
        assert_eq!(cfg.continuous_evolution_enabled, Some(false));
        assert_eq!(cfg.tool_policies.get("campaign").map(String::as_str), Some("ask"));

        let aid = format!("test-evo-agent-{}", now_ms());
        agents().lock().unwrap().push(AgentProfile {
            id: aid.clone(),
            name: "Custom Specialist".into(),
            engine: "antigravity".into(),
            purpose: "Test".into(),
            brief: "Test".into(),
            avatar: None,
            created_at_unix_ms: now_ms(),
            pinned: false,
            order: 99,
            memory_budget: Some(2200),
            reflection_mode: Some("ask".into()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("automatic".into()),
            default_plan: Some(false),
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("on_demand".into()),
            default_node_id: None,
        });

        let initial = load_agent_profile(json!({ "agentId": aid }));
        assert_eq!(initial["continuousEvolutionEnabled"], json!(false));

        let enabled = update_agent_profile(Some(json!({
            "agentId": aid,
            "continuousEvolutionEnabled": true
        })));
        assert_eq!(enabled["continuousEvolutionEnabled"], json!(true));
        assert_eq!(enabled["toolPolicies"]["campaign"], json!("allow"));

        let listed = list_agent_profiles();
        let entry = listed
            .iter()
            .find(|v| v.get("id").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent in list_agent_profiles");
        assert_eq!(entry["continuousEvolutionEnabled"], json!(true));

        let reloaded_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(reloaded_cfg.continuous_evolution_enabled, Some(true));
        assert_eq!(reloaded_cfg.tool_policies.get("campaign").map(String::as_str), Some("allow"));

        let disabled = update_agent_profile(Some(json!({
            "agentId": aid,
            "continuousEvolutionEnabled": false
        })));
        assert_eq!(disabled["continuousEvolutionEnabled"], json!(false));
        assert_eq!(disabled["toolPolicies"]["campaign"], json!("deny"));

        agents().lock().unwrap().retain(|a| a.id != aid);
    }

    #[test]
    fn argos_primary_agent_is_seeded_pinned_non_deletable_and_auto_provisioned() {
        let seeded = crate::persist::seed_agents();
        let argos_seed = seeded
            .iter()
            .find(|a| a.id == ARGOS_PRIMARY_AGENT_ID)
            .expect("Argos primary agent must be present in seed_agents()");
        assert!(is_argos_primary_agent_id(&argos_seed.id));
        assert_eq!(argos_seed.name, "Argos");
        assert!(argos_seed.pinned);
        assert_eq!(argos_seed.order, 0);
        assert_eq!(argos_seed.engine, "antigravity");
        assert_eq!(argos_seed.default_mode.as_deref(), Some("fullAccess"));
        assert_eq!(argos_seed.allow_agent_scheduling, Some(true));
        assert_eq!(argos_seed.allow_agent_messaging, Some(true));
        assert!(seeded.iter().any(|a| a.name == "Orion" && a.order >= 1));

        // Reset in-memory agents without Argos to verify ensure_argos_primary_agent_at
        let temp_mind = std::env::temp_dir().join(format!("kite-argos-ensure-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&temp_mind).unwrap();

        let snapshot = {
            let mut list = agents().lock().unwrap();
            let prev = list.clone();
            list.retain(|a| !is_argos_primary_agent_id(&a.id));
            prev
        };

        let ensured = ensure_argos_primary_agent_at(&temp_mind).expect("ensure Argos succeeds");
        assert_eq!(ensured.id, ARGOS_PRIMARY_AGENT_ID);
        assert!(ensured.pinned);
        assert!(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("SOUL.md").is_file());
        assert!(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("MEMORY.md").is_file());
        assert!(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("USER.md").is_file());

        // Existing SOUL/MEMORY/USER must NEVER be overwritten on subsequent ensure calls
        let custom_soul = "# Custom Argos Soul\nPreserved builder voice.\n";
        let custom_memory = "# Argos Memory\nPreserved memory entry.\n";
        let custom_user = "# User\nBuilder prefers Spanish.\n";
        std::fs::write(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("SOUL.md"), custom_soul).unwrap();
        std::fs::write(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("MEMORY.md"), custom_memory).unwrap();
        std::fs::write(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("USER.md"), custom_user).unwrap();
        let _ = ensure_argos_primary_agent_at(&temp_mind).expect("idempotent ensure succeeds");
        assert_eq!(
            std::fs::read_to_string(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("SOUL.md")).unwrap(),
            custom_soul
        );
        assert_eq!(
            std::fs::read_to_string(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("MEMORY.md")).unwrap(),
            custom_memory
        );
        assert_eq!(
            std::fs::read_to_string(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("USER.md")).unwrap(),
            custom_user
        );

        // Non-deletability and permanent pin enforcement
        let del = delete_agent_profile(Some(json!({ "agentId": ARGOS_PRIMARY_AGENT_ID })));
        assert_eq!(del["deleted"], json!(false));
        assert!(del["error"].as_str().unwrap_or("").to_lowercase().contains("primary"));
        assert!(agents().lock().unwrap().iter().any(|a| a.id == ARGOS_PRIMARY_AGENT_ID));

        let unpin_attempt = set_agent_pinned(json!({
            "agentId": ARGOS_PRIMARY_AGENT_ID,
            "pinned": false
        }));
        let argos_after_unpin = unpin_attempt
            .iter()
            .find(|a| a.id == ARGOS_PRIMARY_AGENT_ID)
            .expect("Argos stays in roster");
        assert!(argos_after_unpin.pinned, "Argos cannot be unpinned");

        let profile = agent_profile_json(ARGOS_PRIMARY_AGENT_ID);
        assert_eq!(profile["isPrimary"], json!(true));
        assert_eq!(profile["nonDeletable"], json!(true));
        let listed = list_agent_profiles();
        let listed_argos = listed
            .iter()
            .find(|v| v["id"] == ARGOS_PRIMARY_AGENT_ID)
            .expect("Argos in list_agent_profiles");
        assert_eq!(listed_argos["isPrimary"], json!(true));
        assert_eq!(listed_argos["nonDeletable"], json!(true));

        *agents().lock().unwrap() = snapshot;
        let _ = std::fs::remove_dir_all(&temp_mind);
    }

    #[test]
    fn agent_trust_ladder_and_budget_policy_roundtrip_and_promote_demote() {
        crate::persist::initial_state();
        let aid = format!("test-trust-{}", Uuid::new_v4());
        let temp_mind = std::env::temp_dir().join(format!("kite-agent-trust-{}", Uuid::new_v4()));
        std::fs::create_dir_all(temp_mind.join(&aid)).unwrap();

        let mut cfg = AgentAutonomyConfig::default();
        sanitize_autonomy_config_patch(
            &json!({
                "trustLevel": "audit",
                "budgetPolicy": {
                    "maxTokensPerDay": 250000,
                    "maxWallSecsPerDay": 1800,
                    "maxRunsPerDay": 12,
                    "circuitBreakerThreshold": 3,
                    "requireIdenticalErrorForBreaker": true
                }
            }),
            &mut cfg,
        );
        save_agent_autonomy_config(&aid, &cfg).unwrap();

        let loaded = load_agent_autonomy_config(&aid);
        assert_eq!(
            loaded.trust_ladder.as_ref().map(|t| t.level),
            Some(crate::autonomy_guard::TrustLevel::Audit)
        );
        assert_eq!(
            loaded.budget_policy.as_ref().and_then(|b| b.max_runs_per_day),
            Some(12)
        );

        for _ in 0..4 {
            let (_, tr) = record_agent_trust_outcome_at(
                &temp_mind,
                &aid,
                crate::autonomy_guard::TrustOutcome::CleanIntegration,
                None,
            )
            .unwrap();
            assert!(matches!(tr, crate::autonomy_guard::TrustTransition::Unchanged { .. }));
        }
        let (state5, tr5) = record_agent_trust_outcome_at(
            &temp_mind,
            &aid,
            crate::autonomy_guard::TrustOutcome::CleanIntegration,
            None,
        )
        .unwrap();
        assert!(matches!(
            tr5,
            crate::autonomy_guard::TrustTransition::PromotionProposed {
                from: crate::autonomy_guard::TrustLevel::Audit,
                to: crate::autonomy_guard::TrustLevel::WorktreeStage,
                consecutive_clean: 5,
            }
        ));
        assert_eq!(
            state5.pending_promotion_to,
            Some(crate::autonomy_guard::TrustLevel::WorktreeStage)
        );

        let accepted = accept_agent_trust_promotion(&aid).unwrap().expect("promotion accepted");
        assert!(matches!(
            accepted,
            crate::autonomy_guard::TrustTransition::Promoted {
                to: crate::autonomy_guard::TrustLevel::WorktreeStage,
                ..
            }
        ));

        let (demoted_state, demoted_tr) = record_agent_trust_outcome_at(
            &temp_mind,
            &aid,
            crate::autonomy_guard::TrustOutcome::Revert,
            None,
        )
        .unwrap();
        assert!(matches!(demoted_tr, crate::autonomy_guard::TrustTransition::Demoted { .. }));
        assert_eq!(demoted_state.level, crate::autonomy_guard::TrustLevel::Audit);

        let _ = std::fs::remove_dir_all(&temp_mind);
    }

    #[test]
    fn resolve_agent_authorized_roots_broadens_argos_without_places_and_restricts_specialists() {
        crate::persist::initial_state();
        let suffix = Uuid::new_v4().simple().to_string();
        let ws1_id = format!("ws-argos-1-{suffix}");
        let ws2_id = format!("ws-argos-2-{suffix}");
        let ws1_dir = std::env::temp_dir().join(format!("kite-argos-ws1-{suffix}"));
        let ws2_dir = std::env::temp_dir().join(format!("kite-argos-ws2-{suffix}"));
        std::fs::create_dir_all(&ws1_dir).unwrap();
        std::fs::create_dir_all(&ws2_dir).unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            for (id, name, dir) in [
                (&ws1_id, format!("Argos Repo 1 {suffix}"), &ws1_dir),
                (&ws2_id, format!("Argos Repo 2 {suffix}"), &ws2_dir),
            ] {
                wss.push(crate::persist::Workspace {
                    id: id.clone(),
                    display_name: name,
                    created_at_unix_ms: 1,
                    last_opened_at_unix_ms: 1,
                    pinned: false,
                    available: true,
                });
                crate::persist::paths()
                    .lock()
                    .unwrap()
                    .insert(id.clone(), plain_display_path(dir));
            }
        }

        // Ensure Argos primary agent exists and save/restore its original place_display_names.
        let _ = crate::persist::list_agents_snapshot();
        let orig_places = agents()
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.id == ARGOS_PRIMARY_AGENT_ID)
            .map(|a| a.place_display_names.clone())
            .unwrap_or_default();

        {
            let mut list = agents().lock().unwrap();
            if let Some(argos) = list.iter_mut().find(|a| a.id == ARGOS_PRIMARY_AGENT_ID) {
                argos.place_display_names.clear();
            }
        }

        let ws1_canon = normalize_lexical_path(&ws1_dir.canonicalize().unwrap_or(ws1_dir.clone()));
        let ws2_canon = normalize_lexical_path(&ws2_dir.canonicalize().unwrap_or(ws2_dir.clone()));

        let argos_roots = resolve_agent_authorized_roots(Some(ARGOS_PRIMARY_AGENT_ID), None);
        assert!(
            argos_roots.contains(&ws1_canon),
            "Argos without places must authorize ws1: {argos_roots:?}"
        );
        assert!(
            argos_roots.contains(&ws2_canon),
            "Argos without places must authorize ws2: {argos_roots:?}"
        );

        // Explicit places on Argos must still be respected.
        {
            let mut list = agents().lock().unwrap();
            if let Some(argos) = list.iter_mut().find(|a| a.id == ARGOS_PRIMARY_AGENT_ID) {
                argos.place_display_names = vec![plain_display_path(&ws1_dir)];
            }
        }
        let argos_restricted_roots =
            resolve_agent_authorized_roots(Some(ARGOS_PRIMARY_AGENT_ID), None);
        assert!(argos_restricted_roots.contains(&ws1_canon));
        assert!(!argos_restricted_roots.contains(&ws2_canon));

        // Non-Argos specialist agent with empty places remains strictly restricted.
        let spec = create_agent(Some(json!({
            "name": "Restricted Specialist",
            "engine": "claude-code",
            "brief": "Stays scoped",
            "placeDisplayNames": []
        })));
        let spec_id = spec["id"].as_str().unwrap().to_string();
        let spec_roots = resolve_agent_authorized_roots(Some(&spec_id), None);
        assert!(!spec_roots.contains(&ws1_canon));
        assert!(!spec_roots.contains(&ws2_canon));

        // Cleanup
        {
            let mut list = agents().lock().unwrap();
            if let Some(argos) = list.iter_mut().find(|a| a.id == ARGOS_PRIMARY_AGENT_ID) {
                argos.place_display_names = orig_places;
            }
            list.retain(|a| a.id != spec_id);
        }
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws1_id && w.id != ws2_id);
        {
            let mut p = crate::persist::paths().lock().unwrap();
            p.remove(&ws1_id);
            p.remove(&ws2_id);
        }
        let _ = std::fs::remove_dir_all(&ws1_dir);
        let _ = std::fs::remove_dir_all(&ws2_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&spec_id));
    }

    #[test]
    fn list_agent_rail_activity_defaults_to_top_3_including_idle_newest_first_and_tracks_total_count() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Top3 Idle Projection Tester",
            "engine": "antigravity",
            "brief": "Tests default top-3 projection including idle conversations"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_wait = format!("t-top3-wait-{}", Uuid::new_v4().simple());
        let t_run = format!("t-top3-run-{}", Uuid::new_v4().simple());
        let t_idle_old = format!("t-top3-idle-old-{}", Uuid::new_v4().simple());
        let t_idle_mid = format!("t-top3-idle-mid-{}", Uuid::new_v4().simple());
        let t_idle_new = format!("t-top3-idle-new-{}", Uuid::new_v4().simple());
        let t_arch = format!("t-top3-arch-{}", Uuid::new_v4().simple());
        let t_child = format!("t-top3-child-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_idle_old,
                "profileId": aid,
                "title": "Idle Old",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 100,
                "updatedAtUnixMs": 100,
                "items": []
            }));
            list.push(json!({
                "id": t_idle_new,
                "profileId": aid,
                "title": "Idle Newest",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 150,
                "updatedAtUnixMs": 300,
                "items": []
            }));
            list.push(json!({
                "id": t_idle_mid,
                "profileId": aid,
                "title": "Idle Mid",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 120,
                "updatedAtUnixMs": 200,
                "items": []
            }));
            list.push(json!({
                "id": t_wait,
                "profileId": aid,
                "title": "Waiting Chat",
                "status": "waiting",
                "unread": false,
                "createdAtUnixMs": 50,
                "updatedAtUnixMs": 50,
                "items": []
            }));
            list.push(json!({
                "id": t_run,
                "profileId": aid,
                "title": "Running Chat",
                "status": "running",
                "unread": false,
                "createdAtUnixMs": 60,
                "updatedAtUnixMs": 60,
                "items": []
            }));
            list.push(json!({
                "id": t_arch,
                "profileId": aid,
                "title": "Archived Chat",
                "status": "idle",
                "unread": false,
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            }));
            list.push(json!({
                "id": t_child,
                "profileId": aid,
                "parentThreadId": t_run,
                "startedByAgent": true,
                "title": "Child Chat",
                "status": "idle",
                "unread": false,
                "items": []
            }));
        }

        let default_rows = list_agent_rail_activity_sync(None);
        let default_row = default_rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(default_row["totalConversationCount"], json!(5));
        assert_eq!(default_row["runningCount"], json!(1));
        assert_eq!(default_row["unreadCount"], json!(0));
        assert_eq!(default_row["needsYou"], json!(true));

        let top3 = default_row["childRuns"].as_array().expect("childRuns array");
        let top3_ids: Vec<&str> = top3
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(top3_ids, vec![t_wait.as_str(), t_run.as_str(), t_idle_new.as_str()]);
        assert_eq!(top3[2]["status"], json!("idle"));
        assert_eq!(top3[2]["attention"], json!("idle"));

        let expanded_rows = list_agent_rail_activity_sync(Some(json!({ "conversationsLimit": 10 })));
        let expanded_row = expanded_rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");
        let all_ids: Vec<&str> = expanded_row["childRuns"]
            .as_array()
            .expect("childRuns array")
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(
            all_ids,
            vec![
                t_wait.as_str(),
                t_run.as_str(),
                t_idle_new.as_str(),
                t_idle_mid.as_str(),
                t_idle_old.as_str(),
            ]
        );

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn autonomy_config_defaults_git_steward_handoff_true_and_patches_cleanly() {
        let default_cfg = AgentAutonomyConfig::default();
        assert!(default_cfg.git_steward_thread_handoff);

        let legacy: AgentAutonomyConfig =
            serde_json::from_str(r#"{"toolPolicies":{"shell":"ask"}}"#).expect("legacy json");
        assert!(legacy.git_steward_thread_handoff);

        let mut patched = legacy;
        sanitize_autonomy_config_patch(&json!({ "gitStewardThreadHandoff": false }), &mut patched);
        assert!(!patched.git_steward_thread_handoff);
    }

    #[test]
    fn agent_calibration_helpers_round_trip_global_and_agent_layers() {
        let tmp = std::env::temp_dir().join(format!("kite-agent-cal-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();

        let global_saved =
            save_agent_calibration_at(&tmp, "global", Some("argos"), "Prefer macro upgrades.")
                .expect("global calibration save");
        assert_eq!(global_saved.global_markdown, "Prefer macro upgrades.");
        assert!(global_saved.agent_markdown.is_empty());

        let agent_saved =
            save_agent_calibration_at(&tmp, "agent", Some("argos"), "Keep briefs concise.")
                .expect("agent calibration save");
        assert_eq!(agent_saved.agent_markdown, "Keep briefs concise.");
        assert!(agent_saved.effective_markdown.contains("Prefer macro upgrades."));
        assert!(agent_saved.effective_markdown.contains("Keep briefs concise."));

        let err = save_agent_calibration_at(&tmp, "agent", None, "Missing id").unwrap_err();
        assert!(err.contains("agent_id is required"));

        let fetched = get_agent_calibration_at(&tmp, Some("argos"));
        assert_eq!(fetched, agent_saved);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
