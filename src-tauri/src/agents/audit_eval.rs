use super::autonomy::{default_policy_for_family, load_agent_autonomy_config};
use super::crud::request_body;
use super::types::*;
use crate::persist::{agents, db_connection, AgentProfile};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

pub(super) fn now_unix_ms() -> i64 {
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

pub(super) fn compute_readiness_pillars(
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
