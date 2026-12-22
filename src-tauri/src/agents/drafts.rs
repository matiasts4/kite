use super::autonomy::{
    load_agent_autonomy_config, normalize_proactive_posture, sanitize_autonomy_config_patch,
    save_agent_autonomy_config,
};
use super::availability::{now_ms, studio_dir, teammate_engine};
use super::crud::{
    agent_profile_json, parse_create_options, parse_optional_bool, plain_text,
    push_agent_with_options, request_body,
};
use super::types::*;
use crate::persist::{agents, db_connection, persist};
use serde_json::{json, Value};
use std::path::PathBuf;
use uuid::Uuid;

pub(super) fn drafts_path() -> PathBuf {
    studio_dir().join("agent-drafts.json")
}

pub(super) fn installs_path() -> PathBuf {
    studio_dir().join("agent-installs.json")
}

pub(super) fn read_json_array(path: &PathBuf) -> Vec<Value> {
    std::fs::read(path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Vec<Value>>(&bytes).ok())
        .unwrap_or_default()
}

pub(super) fn write_json_array(path: &PathBuf, items: &[Value]) {
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(bytes) = serde_json::to_vec_pretty(items) {
        let _ = std::fs::write(path, bytes);
    }
}

pub(super) fn clean_role_name(seed: &str) -> String {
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

pub(super) fn draft_copy(seed: &str) -> (String, String) {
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

pub(super) fn draft_provider_for_engine(engine: &str) -> Option<&'static str> {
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

pub(super) fn draft_provider_id_from_label(label: &str) -> Option<&'static str> {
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

pub(super) fn extract_json_object_str(raw: &str) -> Option<String> {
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

pub(super) fn parse_draft_json(raw: &str) -> Option<(String, String)> {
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

pub(super) fn run_provider_draft_prompt(provider: &str, prompt: &str) -> Result<String, String> {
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
