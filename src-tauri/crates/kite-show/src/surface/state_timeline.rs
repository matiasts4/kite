//! `state` and `timeline` interactive canvas surfaces.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};
use serde_json::{json, Map, Value};
use super::{apply_nullable_field, insert_opt, insert_opt_str, opt_bool, opt_f64, opt_str, parse_color_field, parse_icon_field, parse_ref_field, req_str};
const MAX_STATES: usize = 150;
const MAX_TRANSITIONS: usize = 300;
const MAX_TIMELINE_TASKS: usize = 200;
const MAX_TIMELINE_SPAN_DAYS: i64 = 1825;

// ---------------------------------------------------------------------------
// STATE
// ---------------------------------------------------------------------------

pub fn normalize_state(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: state spec must be an object".to_string())?;
    let direction = match opt_str(obj, "direction", "/spec/direction")? {
        None => "LR".to_string(),
        Some(d) => match d.to_ascii_uppercase().as_str() {
            "LR" | "RL" => "LR".to_string(),
            "TB" | "TD" | "BT" => "TB".to_string(),
            _ => {
                return Err(format!(
                    "at /spec/direction: invalid direction '{d}'; expected 'LR' or 'TB'"
                ))
            }
        },
    };

    let mut groups = Vec::new();
    let mut group_ids = HashSet::new();
    if let Some(raw_groups) = obj.get("groups").and_then(Value::as_array) {
        for (i, g) in raw_groups.iter().enumerate() {
            let ptr = format!("/spec/groups/{i}");
            let g_obj = g
                .as_object()
                .ok_or_else(|| format!("at {ptr}: group must be an object"))?;
            let id = req_str(g_obj, "id", &format!("{ptr}/id"))?;
            if !group_ids.insert(id.clone()) {
                return Err(format!("at {ptr}/id: duplicate group id '{id}'"));
            }
            let label =
                opt_str(g_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
            let color = parse_color_field(g_obj, "color", &format!("{ptr}/color"))?;
            let mut out = Map::new();
            out.insert("id".to_string(), Value::String(id));
            out.insert("label".to_string(), Value::String(label));
            insert_opt_str(&mut out, "color", color);
            groups.push(Value::Object(out));
        }
    }

    let raw_states = obj
        .get("states")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/states: state diagram requires 'states' array".to_string())?;
    if raw_states.is_empty() || raw_states.len() > MAX_STATES {
        return Err(format!(
            "at /spec/states: expected 1..={MAX_STATES} states (got {})",
            raw_states.len()
        ));
    }

    let mut states = Vec::with_capacity(raw_states.len());
    let mut state_ids = HashSet::new();
    for (i, s) in raw_states.iter().enumerate() {
        let ptr = format!("/spec/states/{i}");
        let s_obj = s
            .as_object()
            .ok_or_else(|| format!("at {ptr}: state must be an object"))?;
        let id = req_str(s_obj, "id", &format!("{ptr}/id"))?;
        if !state_ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate state id '{id}'"));
        }
        let label =
            opt_str(s_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
        let kind = match opt_str(s_obj, "kind", &format!("{ptr}/kind"))? {
            None => "normal".to_string(),
            Some(k) => {
                let l = k.to_ascii_lowercase();
                if !matches!(l.as_str(), "initial" | "normal" | "final" | "choice") {
                    return Err(format!(
                        "at {ptr}/kind: invalid state kind '{k}'; expected initial, normal, final, choice"
                    ));
                }
                l
            }
        };
        let group = opt_str(s_obj, "group", &format!("{ptr}/group"))?;
        if let Some(ref gid) = group {
            if !group_ids.contains(gid) {
                return Err(format!("at {ptr}/group: unknown group '{gid}'"));
            }
        }
        let description = opt_str(s_obj, "description", &format!("{ptr}/description"))?;
        let x = opt_f64(s_obj, "x", &format!("{ptr}/x"))?;
        let y = opt_f64(s_obj, "y", &format!("{ptr}/y"))?;
        let color = parse_color_field(s_obj, "color", &format!("{ptr}/color"))?;
        let icon = parse_icon_field(s_obj, "icon", &format!("{ptr}/icon"))?;
        let code_ref = parse_ref_field(s_obj, workspace_root, &format!("{ptr}/ref"))?;

        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("label".to_string(), Value::String(label));
        out.insert("kind".to_string(), Value::String(kind));
        insert_opt_str(&mut out, "group", group);
        insert_opt_str(&mut out, "description", description);
        insert_opt(&mut out, "x", x.map(|v| json!(v)));
        insert_opt(&mut out, "y", y.map(|v| json!(v)));
        insert_opt_str(&mut out, "color", color);
        insert_opt_str(&mut out, "icon", icon);
        insert_opt(&mut out, "ref", code_ref);
        states.push(Value::Object(out));
    }

    let mut transitions = Vec::new();
    if let Some(raw_trans) = obj.get("transitions").and_then(Value::as_array) {
        if raw_trans.len() > MAX_TRANSITIONS {
            return Err(format!(
                "at /spec/transitions: at most {MAX_TRANSITIONS} transitions allowed"
            ));
        }
        for (i, t) in raw_trans.iter().enumerate() {
            let ptr = format!("/spec/transitions/{i}");
            let t_obj = t
                .as_object()
                .ok_or_else(|| format!("at {ptr}: transition must be an object"))?;
            let from = req_str(t_obj, "from", &format!("{ptr}/from"))?;
            let to = req_str(t_obj, "to", &format!("{ptr}/to"))?;
            if !state_ids.contains(&from) {
                return Err(format!("at {ptr}/from: unknown state '{from}'"));
            }
            if !state_ids.contains(&to) {
                return Err(format!("at {ptr}/to: unknown state '{to}'"));
            }
            let id = opt_str(t_obj, "id", &format!("{ptr}/id"))?
                .unwrap_or_else(|| format!("t{}:{from}->{to}", i + 1));
            let event = opt_str(t_obj, "event", &format!("{ptr}/event"))?;
            let guard = opt_str(t_obj, "guard", &format!("{ptr}/guard"))?;
            let action = opt_str(t_obj, "action", &format!("{ptr}/action"))?;
            let color = parse_color_field(t_obj, "color", &format!("{ptr}/color"))?;
            let mut out = Map::new();
            out.insert("id".to_string(), Value::String(id));
            out.insert("from".to_string(), Value::String(from));
            out.insert("to".to_string(), Value::String(to));
            insert_opt_str(&mut out, "event", event);
            insert_opt_str(&mut out, "guard", guard);
            insert_opt_str(&mut out, "action", action);
            insert_opt_str(&mut out, "color", color);
            transitions.push(Value::Object(out));
        }
    }

    let current = opt_str(obj, "current", "/spec/current")?;
    if let Some(ref cur_id) = current {
        if !state_ids.contains(cur_id) {
            return Err(format!("at /spec/current: unknown state '{cur_id}'"));
        }
    }

    let mut out = Map::new();
    out.insert("direction".to_string(), Value::String(direction));
    out.insert("groups".to_string(), Value::Array(groups));
    out.insert("states".to_string(), Value::Array(states));
    out.insert("transitions".to_string(), Value::Array(transitions));
    insert_opt_str(&mut out, "current", current);
    Ok(Value::Object(out))
}

pub fn patch_state(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current state spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm = p.get("remove").and_then(Value::as_object);
    let rm_groups: HashSet<String> = rm
        .and_then(|r| r.get("groups"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_states: HashSet<String> = rm
        .and_then(|r| r.get("states"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_trans: HashSet<String> = rm
        .and_then(|r| r.get("transitions"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut next = cur.clone();
    apply_nullable_field(&mut next, p, "direction");
    apply_nullable_field(&mut next, p, "current");

    let mut groups: Vec<Value> = next
        .get("groups")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|g| {
            g.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_groups.contains(id))
        })
        .collect();
    if let Some(pg) = p.get("groups").and_then(Value::as_array) {
        for item in pg {
            let Some(io) = item.as_object() else {
                continue;
            };
            let id = req_str(io, "id", "/patch/groups/id")?;
            if let Some(ex) = groups
                .iter_mut()
                .find(|g| g.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(t) = ex.as_object_mut() {
                    for k in ["label", "color"] {
                        apply_nullable_field(t, io, k);
                    }
                }
            } else {
                groups.push(item.clone());
            }
        }
    }

    let mut states: Vec<Value> = next
        .get("states")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|s| {
            s.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_states.contains(id))
        })
        .map(|mut s| {
            if let Some(so) = s.as_object_mut() {
                if so
                    .get("group")
                    .and_then(Value::as_str)
                    .is_some_and(|gid| rm_groups.contains(gid))
                {
                    so.remove("group");
                }
            }
            s
        })
        .collect();
    if let Some(ps) = p.get("states").and_then(Value::as_array) {
        for item in ps {
            let Some(io) = item.as_object() else {
                continue;
            };
            let id = req_str(io, "id", "/patch/states/id")?;
            if let Some(ex) = states
                .iter_mut()
                .find(|s| s.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(t) = ex.as_object_mut() {
                    for k in [
                        "label",
                        "kind",
                        "group",
                        "description",
                        "x",
                        "y",
                        "color",
                        "icon",
                        "ref",
                    ] {
                        apply_nullable_field(t, io, k);
                    }
                }
            } else {
                states.push(item.clone());
            }
        }
    }

    let mut transitions: Vec<Value> = next
        .get("transitions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|t| {
            let id = t.get("id").and_then(Value::as_str).unwrap_or("");
            let from = t.get("from").and_then(Value::as_str).unwrap_or("");
            let to = t.get("to").and_then(Value::as_str).unwrap_or("");
            !rm_trans.contains(id) && !rm_states.contains(from) && !rm_states.contains(to)
        })
        .collect();
    if let Some(pt) = p.get("transitions").and_then(Value::as_array) {
        for item in pt {
            transitions.push(item.clone());
        }
    }

    if next
        .get("current")
        .and_then(Value::as_str)
        .is_some_and(|c| rm_states.contains(c))
    {
        next.remove("current");
    }
    next.insert("groups".to_string(), Value::Array(groups));
    next.insert("states".to_string(), Value::Array(states));
    next.insert("transitions".to_string(), Value::Array(transitions));
    normalize_state(&Value::Object(next), workspace_root)
}

pub fn summarize_state(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let states = spec
        .get("states")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let trans = spec
        .get("transitions")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let cur = spec
        .get("current")
        .and_then(Value::as_str)
        .map(|c| format!(", current: {c}"))
        .unwrap_or_default();
    format!("State diagram \"{title}\" ({id}, v{version}): {states} state(s), {trans} transition(s){cur}.")
}

// ---------------------------------------------------------------------------
// TIMELINE
// ---------------------------------------------------------------------------

fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0)
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Converts YYYY-MM-DD to days since Unix epoch (1970-01-01) using Howard Hinnant's algorithm.
pub(crate) fn parse_ymd_days(raw: &str) -> Result<i64, String> {
    let parts: Vec<&str> = raw.trim().split('-').collect();
    if parts.len() != 3 || parts[0].len() != 4 || parts[1].len() != 2 || parts[2].len() != 2 {
        return Err(format!("invalid date '{raw}'; expected YYYY-MM-DD"));
    }
    let y: i32 = parts[0]
        .parse()
        .map_err(|_| format!("invalid year in '{raw}'"))?;
    let m: u32 = parts[1]
        .parse()
        .map_err(|_| format!("invalid month in '{raw}'"))?;
    let d: u32 = parts[2]
        .parse()
        .map_err(|_| format!("invalid day in '{raw}'"))?;
    if !(1..=12).contains(&m) || d == 0 || d > days_in_month(y, m) {
        return Err(format!("invalid calendar date '{raw}'"));
    }
    let y_adj = i64::from(y) - if m <= 2 { 1 } else { 0 };
    let era = if y_adj >= 0 { y_adj } else { y_adj - 399 } / 400;
    let yoe = y_adj - era * 400;
    let m_i = i64::from(m);
    let doy = (153 * (m_i + if m_i > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(d) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Ok(era * 146_097 + doe - 719_468)
}

fn format_days_ymd(z: i64) -> String {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y_final = y + if m <= 2 { 1 } else { 0 };
    format!("{y_final:04}-{m:02}-{d:02}")
}

fn find_dependency_cycle(deps: &HashMap<String, Vec<String>>) -> Option<Vec<String>> {
    // 0 = unvisited, 1 = visiting, 2 = visited
    let mut state: HashMap<&str, u8> = HashMap::new();
    let mut stack: Vec<String> = Vec::new();
    let mut keys: Vec<&str> = deps.keys().map(String::as_str).collect();
    keys.sort_unstable();

    fn dfs<'a>(
        node: &'a str,
        deps: &'a HashMap<String, Vec<String>>,
        state: &mut HashMap<&'a str, u8>,
        stack: &mut Vec<String>,
    ) -> Option<Vec<String>> {
        state.insert(node, 1);
        stack.push(node.to_string());
        if let Some(nexts) = deps.get(node) {
            for nxt in nexts {
                match state.get(nxt.as_str()).copied().unwrap_or(0) {
                    1 => {
                        if let Some(pos) = stack.iter().position(|x| x == nxt) {
                            let mut cycle = stack[pos..].to_vec();
                            cycle.push(nxt.clone());
                            return Some(cycle);
                        }
                    }
                    0 => {
                        if let Some(c) = dfs(nxt.as_str(), deps, state, stack) {
                            return Some(c);
                        }
                    }
                    _ => {}
                }
            }
        }
        stack.pop();
        state.insert(node, 2);
        None
    }

    for k in keys {
        if state.get(k).copied().unwrap_or(0) == 0 {
            if let Some(c) = dfs(k, deps, &mut state, &mut stack) {
                return Some(c);
            }
        }
    }
    None
}

pub fn normalize_timeline(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: timeline spec must be an object".to_string())?;
    let raw_tasks = obj
        .get("tasks")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/tasks: timeline requires a 'tasks' array".to_string())?;
    if raw_tasks.is_empty() || raw_tasks.len() > MAX_TIMELINE_TASKS {
        return Err(format!(
            "at /spec/tasks: expected 1..={MAX_TIMELINE_TASKS} tasks (got {})",
            raw_tasks.len()
        ));
    }

    let mut tasks = Vec::with_capacity(raw_tasks.len());
    let mut ids = HashSet::new();
    let mut deps_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut min_day = i64::MAX;
    let mut max_day = i64::MIN;

    for (i, t) in raw_tasks.iter().enumerate() {
        let ptr = format!("/spec/tasks/{i}");
        let t_obj = t
            .as_object()
            .ok_or_else(|| format!("at {ptr}: task must be an object"))?;
        let id = req_str(t_obj, "id", &format!("{ptr}/id"))?;
        if !ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate task id '{id}'"));
        }
        let label =
            opt_str(t_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
        let start_s = req_str(t_obj, "start", &format!("{ptr}/start"))?;
        let start_day = parse_ymd_days(&start_s).map_err(|e| format!("at {ptr}/start: {e}"))?;
        let milestone =
            opt_bool(t_obj, "milestone", &format!("{ptr}/milestone"))?.unwrap_or(false);

        let end_day = if let Some(end_s) = opt_str(t_obj, "end", &format!("{ptr}/end"))? {
            parse_ymd_days(&end_s).map_err(|e| format!("at {ptr}/end: {e}"))?
        } else if let Some(dur) = opt_f64(t_obj, "duration", &format!("{ptr}/duration"))? {
            if dur < 0.0 {
                return Err(format!("at {ptr}/duration: duration cannot be negative"));
            }
            let days = dur.round() as i64;
            if milestone {
                start_day
            } else {
                start_day + (days.max(1) - 1)
            }
        } else if milestone {
            start_day
        } else {
            start_day
        };

        if end_day < start_day {
            return Err(format!(
                "at {ptr}/end: end date cannot be earlier than start date '{start_s}'"
            ));
        }
        min_day = min_day.min(start_day);
        max_day = max_day.max(end_day);

        let progress = match opt_f64(t_obj, "progress", &format!("{ptr}/progress"))? {
            None => None,
            Some(v) => {
                if !(0.0..=100.0).contains(&v) {
                    return Err(format!(
                        "at {ptr}/progress: expected 0..=100 (or 0..=1), got {v}"
                    ));
                }
                let pct = if v > 0.0 && v <= 1.0 { v * 100.0 } else { v };
                Some(pct.round() as u32)
            }
        };

        let group = opt_str(t_obj, "group", &format!("{ptr}/group"))?;
        let color = parse_color_field(t_obj, "color", &format!("{ptr}/color"))?;
        let code_ref = parse_ref_field(t_obj, workspace_root, &format!("{ptr}/ref"))?;
        let depends_on: Vec<String> = match t_obj.get("dependsOn") {
            None | Some(Value::Null) => Vec::new(),
            Some(Value::Array(arr)) => arr
                .iter()
                .map(|v| {
                    v.as_str()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from)
                        .ok_or_else(|| format!("at {ptr}/dependsOn: expected task id strings"))
                })
                .collect::<Result<Vec<_>, _>>()?,
            Some(_) => return Err(format!("at {ptr}/dependsOn: expected array of task ids")),
        };
        deps_map.insert(id.clone(), depends_on.clone());

        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("label".to_string(), Value::String(label));
        out.insert("start".to_string(), Value::String(format_days_ymd(start_day)));
        out.insert("end".to_string(), Value::String(format_days_ymd(end_day)));
        out.insert("duration".to_string(), json!((end_day - start_day + 1).max(1)));
        insert_opt(&mut out, "progress", progress.map(|p| json!(p)));
        insert_opt_str(&mut out, "group", group);
        if !depends_on.is_empty() {
            out.insert("dependsOn".to_string(), json!(depends_on));
        }
        if milestone {
            out.insert("milestone".to_string(), Value::Bool(true));
        }
        insert_opt_str(&mut out, "color", color);
        insert_opt(&mut out, "ref", code_ref);
        tasks.push(Value::Object(out));
    }

    if max_day - min_day > MAX_TIMELINE_SPAN_DAYS {
        return Err(format!(
            "at /spec/tasks: timeline span of {} days exceeds maximum of {MAX_TIMELINE_SPAN_DAYS} days",
            max_day - min_day
        ));
    }

    for (tid, deps) in &deps_map {
        for dep in deps {
            if !ids.contains(dep) {
                return Err(format!(
                    "at /spec/tasks: task '{tid}' depends on unknown task '{dep}'"
                ));
            }
        }
    }
    if let Some(cycle) = find_dependency_cycle(&deps_map) {
        return Err(format!(
            "at /spec/tasks: dependency cycle detected: {}",
            cycle.join(" -> ")
        ));
    }

    Ok(json!({ "tasks": tasks }))
}

pub fn patch_timeline(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current timeline spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm_tasks: HashSet<String> = p
        .get("remove")
        .and_then(Value::as_object)
        .and_then(|r| r.get("tasks"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut tasks: Vec<Value> = cur
        .get("tasks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|t| {
            t.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_tasks.contains(id))
        })
        .map(|mut t| {
            if let Some(deps) = t.get_mut("dependsOn").and_then(Value::as_array_mut) {
                deps.retain(|d| d.as_str().is_none_or(|id| !rm_tasks.contains(id)));
            }
            t
        })
        .collect();

    if let Some(p_tasks) = p.get("tasks").and_then(Value::as_array) {
        for pt in p_tasks {
            let Some(pt_obj) = pt.as_object() else {
                return Err("at /patch/tasks: expected task object".to_string());
            };
            let id = req_str(pt_obj, "id", "/patch/tasks/id")?;
            if let Some(ex) = tasks
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(t) = ex.as_object_mut() {
                    // If patch supplies duration without end, clear old end so duration takes effect.
                    if pt_obj.contains_key("duration") && !pt_obj.contains_key("end") {
                        t.remove("end");
                    }
                    for k in [
                        "label",
                        "start",
                        "end",
                        "duration",
                        "progress",
                        "group",
                        "dependsOn",
                        "milestone",
                        "color",
                        "ref",
                    ] {
                        apply_nullable_field(t, pt_obj, k);
                    }
                }
            } else {
                tasks.push(pt.clone());
            }
        }
    }

    normalize_timeline(&json!({ "tasks": tasks }), workspace_root)
}

pub fn summarize_timeline(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let tasks = spec
        .get("tasks")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    // Compute critical path (longest duration chain) & late tasks
    let mut dur_map: HashMap<String, i64> = HashMap::new();
    let mut deps_map: HashMap<String, Vec<String>> = HashMap::new();
    let mut late: Vec<String> = Vec::new();
    let today_days = (SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        / 86_400) as i64;

    for t in tasks {
        let tid = t.get("id").and_then(Value::as_str).unwrap_or("").to_string();
        let dur = t.get("duration").and_then(Value::as_i64).unwrap_or(1).max(1);
        dur_map.insert(tid.clone(), dur);
        let deps: Vec<String> = t
            .get("dependsOn")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default();
        deps_map.insert(tid.clone(), deps);
        let prog = t.get("progress").and_then(Value::as_u64).unwrap_or(0);
        if prog < 100 {
            if let Some(end_s) = t.get("end").and_then(Value::as_str) {
                if let Ok(end_d) = parse_ymd_days(end_s) {
                    if end_d < today_days {
                        late.push(tid);
                    }
                }
            }
        }
    }

    fn longest(
        id: &str,
        dur_map: &HashMap<String, i64>,
        deps_map: &HashMap<String, Vec<String>>,
        memo: &mut HashMap<String, (i64, Vec<String>)>,
    ) -> (i64, Vec<String>) {
        if let Some(res) = memo.get(id) {
            return res.clone();
        }
        let self_dur = dur_map.get(id).copied().unwrap_or(1);
        let mut best_prev: (i64, Vec<String>) = (0, Vec::new());
        if let Some(deps) = deps_map.get(id) {
            for dep in deps {
                let cand = longest(dep, dur_map, deps_map, memo);
                if cand.0 > best_prev.0 {
                    best_prev = cand;
                }
            }
        }
        let mut path = best_prev.1;
        path.push(id.to_string());
        let res = (best_prev.0 + self_dur, path);
        memo.insert(id.to_string(), res.clone());
        res
    }

    let mut memo = HashMap::new();
    let mut crit: (i64, Vec<String>) = (0, Vec::new());
    for tid in dur_map.keys() {
        let cand = longest(tid, &dur_map, &deps_map, &mut memo);
        if cand.0 > crit.0 {
            crit = cand;
        }
    }

    let mut lines = vec![format!(
        "Timeline \"{title}\" ({id}, v{version}): {} task(s).",
        tasks.len()
    )];
    if !crit.1.is_empty() {
        lines.push(format!(
            "Critical path ({}d): {}",
            crit.0,
            crit.1.join(" -> ")
        ));
    }
    if !late.is_empty() {
        lines.push(format!("Late tasks: {}", late.join(", ")));
    }
    lines.join("\n")
}
