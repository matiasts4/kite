//! `diagram` interactive surface: architecture nodes, groups, edges, patching, and summary.

use std::collections::{HashMap, HashSet};
use std::path::Path;

use serde_json::{json, Map, Value};

use super::{
    apply_nullable_field, insert_opt, insert_opt_str, opt_f64, opt_str, parse_color_field,
    parse_icon_field, parse_ref_field, req_str,
};

const MAX_GROUPS: usize = 50;
const MAX_NODES: usize = 200;
const MAX_EDGES: usize = 400;

const NODE_KINDS: &[&str] = &[
    "service", "database", "queue", "cache", "client", "external", "storage", "function", "note",
];
const NODE_STATUSES: &[&str] = &["planned", "existing", "deprecated", "risk"];
const EDGE_STYLES: &[&str] = &["sync", "async", "data", "dependency"];

fn expand_node_value(val: &Value, ptr: &str) -> Result<Map<String, Value>, String> {
    if let Some(obj) = val.as_object() {
        return Ok(obj.clone());
    }
    let Some(raw) = val.as_str() else {
        return Err(format!(
            "at {ptr}: node must be an object or shorthand string \"id[kind]: Label\""
        ));
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("at {ptr}: shorthand node cannot be empty"));
    }
    let (head, label_opt) = match trimmed.split_once(':') {
        Some((h, l)) => (h.trim(), Some(l.trim())),
        None => (trimmed, None),
    };
    let (id_part, kind_opt) = if let Some(open) = head.find('[') {
        if let Some(rest) = head[open + 1..].strip_suffix(']') {
            (head[..open].trim(), Some(rest.trim()))
        } else {
            return Err(format!(
                "at {ptr}: malformed bracket kind in shorthand node '{raw}'"
            ));
        }
    } else {
        (head, None)
    };
    if id_part.is_empty() {
        return Err(format!("at {ptr}: shorthand node requires a non-empty id"));
    }
    let mut map = Map::new();
    map.insert("id".to_string(), Value::String(id_part.to_string()));
    if let Some(lbl) = label_opt.filter(|s| !s.is_empty()) {
        map.insert("label".to_string(), Value::String(lbl.to_string()));
    }
    if let Some(kind) = kind_opt.filter(|s| !s.is_empty()) {
        map.insert("kind".to_string(), Value::String(kind.to_string()));
    }
    Ok(map)
}

fn expand_edge_value(val: &Value, ptr: &str) -> Result<Map<String, Value>, String> {
    if let Some(obj) = val.as_object() {
        return Ok(obj.clone());
    }
    let Some(raw) = val.as_str() else {
        return Err(format!(
            "at {ptr}: edge must be an object or shorthand string \"from->to[: label]\""
        ));
    };
    let trimmed = raw.trim();
    let (conn_part, label_opt) = match trimmed.split_once(':') {
        Some((c, l)) => (c.trim(), Some(l.trim())),
        None => (trimmed, None),
    };
    let (arrow, style) = if conn_part.contains("-->") {
        ("-->", "async")
    } else if conn_part.contains("==>") {
        ("==>", "data")
    } else if conn_part.contains("->") {
        ("->", "sync")
    } else {
        return Err(format!(
            "at {ptr}: shorthand edge '{raw}' must use '->', '-->', or '==>'"
        ));
    };
    let Some((left, right)) = conn_part.split_once(arrow) else {
        return Err(format!("at {ptr}: invalid shorthand edge '{raw}'"));
    };
    let from = left.trim();
    let to = right.trim();
    if from.is_empty() || to.is_empty() {
        return Err(format!(
            "at {ptr}: shorthand edge '{raw}' requires non-empty 'from' and 'to' node ids"
        ));
    }
    let mut map = Map::new();
    map.insert("from".to_string(), Value::String(from.to_string()));
    map.insert("to".to_string(), Value::String(to.to_string()));
    map.insert("style".to_string(), Value::String(style.to_string()));
    if let Some(lbl) = label_opt.filter(|s| !s.is_empty()) {
        map.insert("label".to_string(), Value::String(lbl.to_string()));
    }
    Ok(map)
}

pub fn normalize(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: diagram spec must be an object".to_string())?;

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

    // Groups
    let mut groups = Vec::new();
    let mut group_ids = HashSet::new();
    if let Some(raw_groups) = obj.get("groups") {
        if !raw_groups.is_null() {
            let arr = raw_groups
                .as_array()
                .ok_or_else(|| "at /spec/groups: expected array".to_string())?;
            if arr.len() > MAX_GROUPS {
                return Err(format!(
                    "at /spec/groups: at most {MAX_GROUPS} groups allowed (got {})",
                    arr.len()
                ));
            }
            for (i, g) in arr.iter().enumerate() {
                let ptr = format!("/spec/groups/{i}");
                let g_obj = g
                    .as_object()
                    .ok_or_else(|| format!("at {ptr}: group must be an object"))?;
                let id = req_str(g_obj, "id", &format!("{ptr}/id"))?;
                if !group_ids.insert(id.clone()) {
                    return Err(format!("at {ptr}/id: duplicate group id '{id}'"));
                }
                let label = opt_str(g_obj, "label", &format!("{ptr}/label"))?
                    .unwrap_or_else(|| id.clone());
                let description = opt_str(g_obj, "description", &format!("{ptr}/description"))?;
                let color = parse_color_field(g_obj, "color", &format!("{ptr}/color"))?;
                let mut out = Map::new();
                out.insert("id".to_string(), Value::String(id));
                out.insert("label".to_string(), Value::String(label));
                insert_opt_str(&mut out, "description", description);
                insert_opt_str(&mut out, "color", color);
                groups.push(Value::Object(out));
            }
        }
    }

    // Nodes
    let raw_nodes = obj
        .get("nodes")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/nodes: diagram requires a 'nodes' array".to_string())?;
    if raw_nodes.is_empty() {
        return Err("at /spec/nodes: diagram requires at least one node".to_string());
    }
    if raw_nodes.len() > MAX_NODES {
        return Err(format!(
            "at /spec/nodes: at most {MAX_NODES} nodes allowed (got {})",
            raw_nodes.len()
        ));
    }

    let mut nodes = Vec::with_capacity(raw_nodes.len());
    let mut node_ids = HashSet::new();
    for (i, n) in raw_nodes.iter().enumerate() {
        let ptr = format!("/spec/nodes/{i}");
        let n_obj_owned = expand_node_value(n, &ptr)?;
        let n_obj = &n_obj_owned;
        let id = req_str(n_obj, "id", &format!("{ptr}/id"))?;
        if !node_ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate node id '{id}'"));
        }
        let label =
            opt_str(n_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
        let kind = match opt_str(n_obj, "kind", &format!("{ptr}/kind"))? {
            None => "service".to_string(),
            Some(k) => {
                let lower = k.to_ascii_lowercase();
                if !NODE_KINDS.contains(&lower.as_str()) {
                    return Err(format!(
                        "at {ptr}/kind: invalid node kind '{k}'; expected one of: {}",
                        NODE_KINDS.join(", ")
                    ));
                }
                lower
            }
        };
        let group = opt_str(n_obj, "group", &format!("{ptr}/group"))?;
        if let Some(ref gid) = group {
            if !group_ids.contains(gid) {
                return Err(format!(
                    "at {ptr}/group: unknown group '{gid}' (define it in spec.groups)"
                ));
            }
        }
        let description = opt_str(n_obj, "description", &format!("{ptr}/description"))?;
        let tech = opt_str(n_obj, "tech", &format!("{ptr}/tech"))?;
        let status = match opt_str(n_obj, "status", &format!("{ptr}/status"))? {
            None => None,
            Some(s) => {
                let lower = s.to_ascii_lowercase();
                if !NODE_STATUSES.contains(&lower.as_str()) {
                    return Err(format!(
                        "at {ptr}/status: invalid status '{s}'; expected one of: {}",
                        NODE_STATUSES.join(", ")
                    ));
                }
                Some(lower)
            }
        };
        let x = opt_f64(n_obj, "x", &format!("{ptr}/x"))?;
        let y = opt_f64(n_obj, "y", &format!("{ptr}/y"))?;
        let code_ref = parse_ref_field(n_obj, workspace_root, &format!("{ptr}/ref"))?;
        let color = parse_color_field(n_obj, "color", &format!("{ptr}/color"))?;
        let icon = parse_icon_field(n_obj, "icon", &format!("{ptr}/icon"))?;

        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("label".to_string(), Value::String(label));
        out.insert("kind".to_string(), Value::String(kind));
        insert_opt_str(&mut out, "group", group);
        insert_opt_str(&mut out, "description", description);
        insert_opt_str(&mut out, "tech", tech);
        insert_opt_str(&mut out, "status", status);
        insert_opt(&mut out, "x", x.map(|v| json!(v)));
        insert_opt(&mut out, "y", y.map(|v| json!(v)));
        insert_opt(&mut out, "ref", code_ref);
        insert_opt_str(&mut out, "color", color);
        insert_opt_str(&mut out, "icon", icon);
        nodes.push(Value::Object(out));
    }

    // Edges
    let mut edges = Vec::new();
    let mut used_edge_ids = HashSet::new();
    if let Some(raw_edges) = obj.get("edges") {
        if !raw_edges.is_null() {
            let arr = raw_edges
                .as_array()
                .ok_or_else(|| "at /spec/edges: expected array".to_string())?;
            if arr.len() > MAX_EDGES {
                return Err(format!(
                    "at /spec/edges: at most {MAX_EDGES} edges allowed (got {})",
                    arr.len()
                ));
            }
            for (i, e) in arr.iter().enumerate() {
                let ptr = format!("/spec/edges/{i}");
                let e_obj_owned = expand_edge_value(e, &ptr)?;
                let e_obj = &e_obj_owned;
                let from = req_str(e_obj, "from", &format!("{ptr}/from"))?;
                let to = req_str(e_obj, "to", &format!("{ptr}/to"))?;
                if !node_ids.contains(&from) {
                    return Err(format!("at {ptr}/from: unknown node '{from}'"));
                }
                if !node_ids.contains(&to) {
                    return Err(format!("at {ptr}/to: unknown node '{to}'"));
                }
                let base_id = opt_str(e_obj, "id", &format!("{ptr}/id"))?
                    .unwrap_or_else(|| format!("{from}->{to}"));
                let mut id = base_id.clone();
                let mut suffix = 2usize;
                while !used_edge_ids.insert(id.clone()) {
                    id = format!("{base_id}#{suffix}");
                    suffix += 1;
                }
                let label = opt_str(e_obj, "label", &format!("{ptr}/label"))?;
                let style = match opt_str(e_obj, "style", &format!("{ptr}/style"))? {
                    None => "sync".to_string(),
                    Some(s) => {
                        let lower = s.to_ascii_lowercase();
                        if !EDGE_STYLES.contains(&lower.as_str()) {
                            return Err(format!(
                                "at {ptr}/style: invalid edge style '{s}'; expected one of: {}",
                                EDGE_STYLES.join(", ")
                            ));
                        }
                        lower
                    }
                };
                let color = parse_color_field(e_obj, "color", &format!("{ptr}/color"))?;
                let mut out = Map::new();
                out.insert("id".to_string(), Value::String(id));
                out.insert("from".to_string(), Value::String(from));
                out.insert("to".to_string(), Value::String(to));
                insert_opt_str(&mut out, "label", label);
                out.insert("style".to_string(), Value::String(style));
                insert_opt_str(&mut out, "color", color);
                edges.push(Value::Object(out));
            }
        }
    }

    Ok(json!({
        "direction": direction,
        "groups": groups,
        "nodes": nodes,
        "edges": edges,
    }))
}

pub fn patch(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current diagram spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;

    let mut next = cur.clone();
    if let Some(dir) = p.get("direction") {
        if !dir.is_null() {
            next.insert("direction".to_string(), dir.clone());
        }
    }

    // Parse remove sets first
    let remove_obj = p.get("remove").and_then(Value::as_object);
    let rm_groups: HashSet<String> = remove_obj
        .and_then(|r| r.get("groups"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_nodes: HashSet<String> = remove_obj
        .and_then(|r| r.get("nodes"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_edges: HashSet<String> = remove_obj
        .and_then(|r| r.get("edges"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    // Merge groups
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
    if let Some(p_groups) = p.get("groups").and_then(Value::as_array) {
        for pg in p_groups {
            let Some(pg_obj) = pg.as_object() else {
                return Err("at /patch/groups: expected group object".to_string());
            };
            let id = req_str(pg_obj, "id", "/patch/groups/id")?;
            if let Some(existing) = groups
                .iter_mut()
                .find(|g| g.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(target) = existing.as_object_mut() {
                    for key in ["label", "description", "color"] {
                        apply_nullable_field(target, pg_obj, key);
                    }
                }
            } else {
                groups.push(pg.clone());
            }
        }
    }

    // Merge nodes (and cascade removed groups)
    let mut nodes: Vec<Value> = next
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|n| {
            n.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_nodes.contains(id))
        })
        .map(|mut n| {
            if let Some(obj) = n.as_object_mut() {
                if obj
                    .get("group")
                    .and_then(Value::as_str)
                    .is_some_and(|gid| rm_groups.contains(gid))
                {
                    obj.remove("group");
                }
            }
            n
        })
        .collect();
    if let Some(p_nodes) = p.get("nodes").and_then(Value::as_array) {
        for (i, pn) in p_nodes.iter().enumerate() {
            let pn_obj_owned = expand_node_value(pn, &format!("/patch/nodes/{i}"))?;
            let pn_obj = &pn_obj_owned;
            let id = req_str(pn_obj, "id", "/patch/nodes/id")?;
            if let Some(existing) = nodes
                .iter_mut()
                .find(|n| n.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(target) = existing.as_object_mut() {
                    for key in [
                        "label",
                        "kind",
                        "group",
                        "description",
                        "tech",
                        "status",
                        "x",
                        "y",
                        "ref",
                        "color",
                        "icon",
                    ] {
                        apply_nullable_field(target, pn_obj, key);
                    }
                }
            } else {
                nodes.push(Value::Object(pn_obj_owned));
            }
        }
    }

    // Merge edges (cascade removed nodes, match by id or from+to)
    let mut edges: Vec<Value> = next
        .get("edges")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|e| {
            let id = e.get("id").and_then(Value::as_str).unwrap_or("");
            let from = e.get("from").and_then(Value::as_str).unwrap_or("");
            let to = e.get("to").and_then(Value::as_str).unwrap_or("");
            !rm_edges.contains(id) && !rm_nodes.contains(from) && !rm_nodes.contains(to)
        })
        .collect();
    if let Some(p_edges) = p.get("edges").and_then(Value::as_array) {
        for (i, pe) in p_edges.iter().enumerate() {
            let pe_obj_owned = expand_edge_value(pe, &format!("/patch/edges/{i}"))?;
            let pe_obj = &pe_obj_owned;
            let pid = pe_obj.get("id").and_then(Value::as_str);
            let pfrom = pe_obj.get("from").and_then(Value::as_str);
            let pto = pe_obj.get("to").and_then(Value::as_str);
            let existing = edges.iter_mut().find(|e| {
                if let Some(id) = pid {
                    if e.get("id").and_then(Value::as_str) == Some(id) {
                        return true;
                    }
                }
                if let (Some(f), Some(t)) = (pfrom, pto) {
                    return e.get("from").and_then(Value::as_str) == Some(f)
                        && e.get("to").and_then(Value::as_str) == Some(t);
                }
                false
            });
            if let Some(existing) = existing {
                if let Some(target) = existing.as_object_mut() {
                    for key in ["from", "to", "label", "style", "color"] {
                        apply_nullable_field(target, pe_obj, key);
                    }
                }
            } else {
                edges.push(Value::Object(pe_obj_owned));
            }
        }
    }

    next.insert("groups".to_string(), Value::Array(groups));
    next.insert("nodes".to_string(), Value::Array(nodes));
    next.insert("edges".to_string(), Value::Array(edges));
    normalize(&Value::Object(next), workspace_root)
}

pub fn summarize(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let dir = spec.get("direction").and_then(Value::as_str).unwrap_or("LR");
    let groups = spec
        .get("groups")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let nodes = spec
        .get("nodes")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let edges = spec
        .get("edges")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);

    let mut lines = vec![format!(
        "Diagram \"{title}\" ({id}, v{version}, {dir}): {} node(s), {} edge(s), {} group(s).",
        nodes.len(),
        edges.len(),
        groups.len()
    )];

    if !groups.is_empty() {
        let g_names: Vec<String> = groups
            .iter()
            .filter_map(|g| {
                let gid = g.get("id")?.as_str()?;
                let glabel = g.get("label").and_then(Value::as_str).unwrap_or(gid);
                Some(format!("{gid} ({glabel})"))
            })
            .collect();
        lines.push(format!("Groups: {}", g_names.join(", ")));
    }

    let mut kind_counts: HashMap<&str, usize> = HashMap::new();
    for n in nodes {
        let k = n.get("kind").and_then(Value::as_str).unwrap_or("service");
        *kind_counts.entry(k).or_insert(0) += 1;
    }
    let mut node_preview = Vec::new();
    for n in nodes.iter().take(12) {
        let nid = n.get("id").and_then(Value::as_str).unwrap_or("?");
        let nlabel = n.get("label").and_then(Value::as_str).unwrap_or(nid);
        let nkind = n.get("kind").and_then(Value::as_str).unwrap_or("service");
        node_preview.push(format!("{nid} [{nkind}: {nlabel}]"));
    }
    if nodes.len() > 12 {
        node_preview.push(format!("+{} more", nodes.len() - 12));
    }
    lines.push(format!("Nodes: {}", node_preview.join(", ")));

    if !edges.is_empty() {
        let mut edge_preview = Vec::new();
        for e in edges.iter().take(12) {
            let from = e.get("from").and_then(Value::as_str).unwrap_or("?");
            let to = e.get("to").and_then(Value::as_str).unwrap_or("?");
            let label = e.get("label").and_then(Value::as_str);
            match label {
                Some(l) if !l.is_empty() => edge_preview.push(format!("{from}->{to} ({l})")),
                _ => edge_preview.push(format!("{from}->{to}")),
            }
        }
        if edges.len() > 12 {
            edge_preview.push(format!("+{} more", edges.len() - 12));
        }
        lines.push(format!("Edges: {}", edge_preview.join(", ")));
    }

    lines.join("\n")
}
