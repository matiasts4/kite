//! Interactive canvas surface kinds: `sequence`, plus re-exports for `erd`, `state`, and `timeline`.

use std::collections::HashSet;
use std::path::Path;
use serde_json::{json, Map, Value};
use super::{apply_nullable_field, insert_opt, insert_opt_str, opt_str, parse_color_field, parse_icon_field, parse_ref_field, req_str};
pub use super::erd::{normalize_erd, patch_erd, summarize_erd};
pub use super::state_timeline::{normalize_state, normalize_timeline, patch_state, patch_timeline, summarize_state, summarize_timeline};
const MAX_PARTICIPANTS: usize = 30;
const MAX_MESSAGES: usize = 200;
const MAX_FRAGMENTS: usize = 40;

// ---------------------------------------------------------------------------
// SEQUENCE
// ---------------------------------------------------------------------------

fn resolve_msg_ref(val: &Value, msg_ids: &[String], ptr: &str) -> Result<String, String> {
    if let Some(s) = val.as_str() {
        let trimmed = s.trim();
        if msg_ids.iter().any(|id| id == trimmed) {
            return Ok(trimmed.to_string());
        }
        return Err(format!("at {ptr}: unknown message id '{trimmed}'"));
    }
    if let Some(n) = val.as_u64() {
        let idx = n as usize;
        if idx >= 1 && idx <= msg_ids.len() {
            return Ok(msg_ids[idx - 1].clone());
        }
        return Err(format!(
            "at {ptr}: message index {idx} out of range (1..={})",
            msg_ids.len()
        ));
    }
    Err(format!(
        "at {ptr}: expected message id string or 1-based message index"
    ))
}

pub fn normalize_sequence(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: sequence spec must be an object".to_string())?;

    let raw_messages = obj
        .get("messages")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/messages: sequence requires a 'messages' array".to_string())?;
    if raw_messages.len() > MAX_MESSAGES {
        return Err(format!(
            "at /spec/messages: at most {MAX_MESSAGES} messages allowed (got {})",
            raw_messages.len()
        ));
    }

    let mut participants: Vec<Value> = Vec::new();
    let mut part_ids: HashSet<String> = HashSet::new();
    if let Some(raw_parts) = obj.get("participants").and_then(Value::as_array) {
        if raw_parts.len() > MAX_PARTICIPANTS {
            return Err(format!(
                "at /spec/participants: at most {MAX_PARTICIPANTS} participants allowed (got {})",
                raw_parts.len()
            ));
        }
        for (i, p) in raw_parts.iter().enumerate() {
            let ptr = format!("/spec/participants/{i}");
            let p_obj = p
                .as_object()
                .ok_or_else(|| format!("at {ptr}: participant must be an object"))?;
            let id = req_str(p_obj, "id", &format!("{ptr}/id"))?;
            if !part_ids.insert(id.clone()) {
                return Err(format!("at {ptr}/id: duplicate participant id '{id}'"));
            }
            let label =
                opt_str(p_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
            let kind = match opt_str(p_obj, "kind", &format!("{ptr}/kind"))? {
                None => "service".to_string(),
                Some(k) => {
                    let l = k.to_ascii_lowercase();
                    if !matches!(l.as_str(), "actor" | "service" | "db" | "external") {
                        return Err(format!(
                            "at {ptr}/kind: invalid participant kind '{k}'; expected actor, service, db, external"
                        ));
                    }
                    l
                }
            };
            let color = parse_color_field(p_obj, "color", &format!("{ptr}/color"))?;
            let icon = parse_icon_field(p_obj, "icon", &format!("{ptr}/icon"))?;
            let code_ref = parse_ref_field(p_obj, workspace_root, &format!("{ptr}/ref"))?;
            let mut out = Map::new();
            out.insert("id".to_string(), Value::String(id));
            out.insert("label".to_string(), Value::String(label));
            out.insert("kind".to_string(), Value::String(kind));
            insert_opt_str(&mut out, "color", color);
            insert_opt_str(&mut out, "icon", icon);
            insert_opt(&mut out, "ref", code_ref);
            participants.push(Value::Object(out));
        }
    }

    let auto_derive = participants.is_empty();
    let mut messages = Vec::with_capacity(raw_messages.len());
    let mut msg_ids = Vec::with_capacity(raw_messages.len());
    let mut msg_id_set = HashSet::new();

    for (i, m) in raw_messages.iter().enumerate() {
        let ptr = format!("/spec/messages/{i}");
        let m_obj = m
            .as_object()
            .ok_or_else(|| format!("at {ptr}: message must be an object"))?;
        let id = opt_str(m_obj, "id", &format!("{ptr}/id"))?
            .unwrap_or_else(|| format!("m{}", i + 1));
        if !msg_id_set.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate message id '{id}'"));
        }
        let from = req_str(m_obj, "from", &format!("{ptr}/from"))?;
        let to = req_str(m_obj, "to", &format!("{ptr}/to"))?;
        for pid in [&from, &to] {
            if !part_ids.contains(pid) {
                if auto_derive {
                    if participants.len() >= MAX_PARTICIPANTS {
                        return Err(format!(
                            "at {ptr}: derived participants exceed maximum of {MAX_PARTICIPANTS}"
                        ));
                    }
                    part_ids.insert(pid.clone());
                    participants.push(json!({
                        "id": pid,
                        "label": pid,
                        "kind": "service",
                    }));
                } else {
                    return Err(format!("at {ptr}: unknown participant '{pid}'"));
                }
            }
        }
        let label = req_str(m_obj, "label", &format!("{ptr}/label"))?;
        let default_kind = if from == to { "self" } else { "sync" };
        let kind = match opt_str(m_obj, "kind", &format!("{ptr}/kind"))? {
            None => default_kind.to_string(),
            Some(k) => {
                let l = k.to_ascii_lowercase();
                if !matches!(l.as_str(), "sync" | "async" | "return" | "self") {
                    return Err(format!(
                        "at {ptr}/kind: invalid message kind '{k}'; expected sync, async, return, self"
                    ));
                }
                l
            }
        };
        let note = opt_str(m_obj, "note", &format!("{ptr}/note"))?;
        let color = parse_color_field(m_obj, "color", &format!("{ptr}/color"))?;
        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id.clone()));
        out.insert("from".to_string(), Value::String(from));
        out.insert("to".to_string(), Value::String(to));
        out.insert("label".to_string(), Value::String(label));
        out.insert("kind".to_string(), Value::String(kind));
        insert_opt_str(&mut out, "note", note);
        insert_opt_str(&mut out, "color", color);
        msg_ids.push(id);
        messages.push(Value::Object(out));
    }

    if participants.is_empty() {
        return Err("at /spec/participants: sequence requires at least one participant".to_string());
    }

    // Fragments
    let mut fragments = Vec::new();
    if let Some(raw_frags) = obj.get("fragments").and_then(Value::as_array) {
        if raw_frags.len() > MAX_FRAGMENTS {
            return Err(format!(
                "at /spec/fragments: at most {MAX_FRAGMENTS} fragments allowed (got {})",
                raw_frags.len()
            ));
        }
        for (i, f) in raw_frags.iter().enumerate() {
            let ptr = format!("/spec/fragments/{i}");
            let f_obj = f
                .as_object()
                .ok_or_else(|| format!("at {ptr}: fragment must be an object"))?;
            let id = opt_str(f_obj, "id", &format!("{ptr}/id"))?
                .unwrap_or_else(|| format!("f{}", i + 1));
            let kind = req_str(f_obj, "kind", &format!("{ptr}/kind"))?.to_ascii_lowercase();
            if !matches!(kind.as_str(), "alt" | "opt" | "loop" | "par") {
                return Err(format!(
                    "at {ptr}/kind: invalid fragment kind '{kind}'; expected alt, opt, loop, par"
                ));
            }
            let label = opt_str(f_obj, "label", &format!("{ptr}/label"))?;
            let from_val = f_obj
                .get("from")
                .ok_or_else(|| format!("at {ptr}/from: fragment requires 'from'"))?;
            let to_val = f_obj
                .get("to")
                .ok_or_else(|| format!("at {ptr}/to: fragment requires 'to'"))?;
            let from = resolve_msg_ref(from_val, &msg_ids, &format!("{ptr}/from"))?;
            let to = resolve_msg_ref(to_val, &msg_ids, &format!("{ptr}/to"))?;

            let mut else_branches = Vec::new();
            if let Some(raw_else) = f_obj.get("else").and_then(Value::as_array) {
                for (j, eb) in raw_else.iter().enumerate() {
                    let e_ptr = format!("{ptr}/else/{j}");
                    let eb_obj = eb
                        .as_object()
                        .ok_or_else(|| format!("at {e_ptr}: else branch must be an object"))?;
                    let eb_from = eb_obj
                        .get("from")
                        .ok_or_else(|| format!("at {e_ptr}/from: else branch requires 'from'"))?;
                    let resolved = resolve_msg_ref(eb_from, &msg_ids, &format!("{e_ptr}/from"))?;
                    let eb_label = opt_str(eb_obj, "label", &format!("{e_ptr}/label"))?;
                    let mut e_out = Map::new();
                    e_out.insert("from".to_string(), Value::String(resolved));
                    insert_opt_str(&mut e_out, "label", eb_label);
                    else_branches.push(Value::Object(e_out));
                }
            }
            let mut out = Map::new();
            out.insert("id".to_string(), Value::String(id));
            out.insert("kind".to_string(), Value::String(kind));
            insert_opt_str(&mut out, "label", label);
            out.insert("from".to_string(), Value::String(from));
            out.insert("to".to_string(), Value::String(to));
            if !else_branches.is_empty() {
                out.insert("else".to_string(), Value::Array(else_branches));
            }
            fragments.push(Value::Object(out));
        }
    }

    // Activations
    let mut activations = Vec::new();
    if let Some(raw_acts) = obj.get("activations").and_then(Value::as_array) {
        for (i, a) in raw_acts.iter().enumerate() {
            let ptr = format!("/spec/activations/{i}");
            let a_obj = a
                .as_object()
                .ok_or_else(|| format!("at {ptr}: activation must be an object"))?;
            let participant = req_str(a_obj, "participant", &format!("{ptr}/participant"))?;
            if !part_ids.contains(&participant) {
                return Err(format!(
                    "at {ptr}/participant: unknown participant '{participant}'"
                ));
            }
            let from = resolve_msg_ref(
                a_obj
                    .get("from")
                    .ok_or_else(|| format!("at {ptr}/from: required"))?,
                &msg_ids,
                &format!("{ptr}/from"),
            )?;
            let to = resolve_msg_ref(
                a_obj
                    .get("to")
                    .ok_or_else(|| format!("at {ptr}/to: required"))?,
                &msg_ids,
                &format!("{ptr}/to"),
            )?;
            activations.push(json!({
                "participant": participant,
                "from": from,
                "to": to,
            }));
        }
    }

    Ok(json!({
        "participants": participants,
        "messages": messages,
        "fragments": fragments,
        "activations": activations,
    }))
}

pub fn patch_sequence(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current sequence spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm = p.get("remove").and_then(Value::as_object);
    let rm_parts: HashSet<String> = rm
        .and_then(|r| r.get("participants"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_msgs: HashSet<String> = rm
        .and_then(|r| r.get("messages"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_frags: HashSet<String> = rm
        .and_then(|r| r.get("fragments"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut participants: Vec<Value> = cur
        .get("participants")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|x| {
            x.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_parts.contains(id))
        })
        .collect();
    if let Some(p_parts) = p.get("participants").and_then(Value::as_array) {
        for pp in p_parts {
            let Some(pp_obj) = pp.as_object() else {
                return Err("at /patch/participants: expected object".to_string());
            };
            let id = req_str(pp_obj, "id", "/patch/participants/id")?;
            if let Some(ex) = participants
                .iter_mut()
                .find(|x| x.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(t) = ex.as_object_mut() {
                    for k in ["label", "kind", "color", "icon", "ref"] {
                        apply_nullable_field(t, pp_obj, k);
                    }
                }
            } else {
                participants.push(pp.clone());
            }
        }
    }

    let mut messages: Vec<Value> = cur
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|m| {
            let id = m.get("id").and_then(Value::as_str).unwrap_or("");
            let from = m.get("from").and_then(Value::as_str).unwrap_or("");
            let to = m.get("to").and_then(Value::as_str).unwrap_or("");
            !rm_msgs.contains(id) && !rm_parts.contains(from) && !rm_parts.contains(to)
        })
        .collect();
    if let Some(p_msgs) = p.get("messages").and_then(Value::as_array) {
        for pm in p_msgs {
            let Some(pm_obj) = pm.as_object() else {
                return Err("at /patch/messages: expected object".to_string());
            };
            let at_pos = pm_obj
                .get("at")
                .and_then(Value::as_u64)
                .map(|n| (n as usize).saturating_sub(1));
            let pid = pm_obj.get("id").and_then(Value::as_str);
            if let Some(id) = pid {
                if let Some(pos) = messages
                    .iter()
                    .position(|m| m.get("id").and_then(Value::as_str) == Some(id))
                {
                    if let Some(t) = messages[pos].as_object_mut() {
                        for k in ["from", "to", "label", "kind", "note", "color"] {
                            apply_nullable_field(t, pm_obj, k);
                        }
                    }
                    if let Some(target_idx) = at_pos {
                        let item = messages.remove(pos);
                        let clamped = target_idx.min(messages.len());
                        messages.insert(clamped, item);
                    }
                    continue;
                }
            }
            let mut clean = pm_obj.clone();
            clean.remove("at");
            let new_val = Value::Object(clean);
            if let Some(target_idx) = at_pos {
                let clamped = target_idx.min(messages.len());
                messages.insert(clamped, new_val);
            } else {
                messages.push(new_val);
            }
        }
    }

    let remaining_msg_ids: HashSet<String> = messages
        .iter()
        .filter_map(|m| m.get("id").and_then(Value::as_str).map(String::from))
        .collect();
    let mut fragments: Vec<Value> = cur
        .get("fragments")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|f| {
            let id = f.get("id").and_then(Value::as_str).unwrap_or("");
            let from = f.get("from").and_then(Value::as_str).unwrap_or("");
            let to = f.get("to").and_then(Value::as_str).unwrap_or("");
            !rm_frags.contains(id)
                && remaining_msg_ids.contains(from)
                && remaining_msg_ids.contains(to)
        })
        .collect();
    if let Some(p_frags) = p.get("fragments").and_then(Value::as_array) {
        for pf in p_frags {
            let Some(pf_obj) = pf.as_object() else {
                return Err("at /patch/fragments: expected object".to_string());
            };
            if let Some(id) = pf_obj.get("id").and_then(Value::as_str) {
                if let Some(ex) = fragments
                    .iter_mut()
                    .find(|f| f.get("id").and_then(Value::as_str) == Some(id))
                {
                    if let Some(t) = ex.as_object_mut() {
                        for k in ["kind", "label", "from", "to", "else"] {
                            apply_nullable_field(t, pf_obj, k);
                        }
                    }
                    continue;
                }
            }
            fragments.push(pf.clone());
        }
    }

    let activations: Vec<Value> = p
        .get("activations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_else(|| {
            cur.get("activations")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default()
                .into_iter()
                .filter(|a| {
                    let part = a.get("participant").and_then(Value::as_str).unwrap_or("");
                    let from = a.get("from").and_then(Value::as_str).unwrap_or("");
                    let to = a.get("to").and_then(Value::as_str).unwrap_or("");
                    !rm_parts.contains(part)
                        && remaining_msg_ids.contains(from)
                        && remaining_msg_ids.contains(to)
                })
                .collect()
        });

    normalize_sequence(
        &json!({
            "participants": participants,
            "messages": messages,
            "fragments": fragments,
            "activations": activations,
        }),
        workspace_root,
    )
}

pub fn summarize_sequence(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let parts = spec
        .get("participants")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let msgs = spec
        .get("messages")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let frags = spec
        .get("fragments")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let mut lines = vec![format!(
        "Sequence \"{title}\" ({id}, v{version}): {parts} participant(s), {} message(s), {frags} fragment(s).",
        msgs.len()
    )];
    let preview: Vec<String> = msgs
        .iter()
        .take(10)
        .map(|m| {
            format!(
                "{} -> {}: {}",
                m.get("from").and_then(Value::as_str).unwrap_or("?"),
                m.get("to").and_then(Value::as_str).unwrap_or("?"),
                m.get("label").and_then(Value::as_str).unwrap_or("")
            )
        })
        .collect();
    if !preview.is_empty() {
        lines.push(format!("Flow: {}", preview.join(" | ")));
    }
    lines.join("\n")
}

