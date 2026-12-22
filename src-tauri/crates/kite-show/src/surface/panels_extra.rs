//! Panel interactive surface kinds: `kanban`, `chart`, and sandboxed `html`.

use std::collections::HashSet;
use std::path::Path;
use serde_json::{json, Map, Value};
use super::{apply_nullable_field, insert_opt, insert_opt_str, opt_bool, opt_f64, opt_str, parse_color_field, parse_ref_field, req_str};
const MAX_KANBAN_COLS: usize = 12;
const MAX_KANBAN_CARDS: usize = 300;
const MAX_CHART_SERIES: usize = 12;
const MAX_CHART_POINTS: usize = 1000;
pub const MAX_HTML_BYTES: usize = 512 * 1024;
const MAX_CSP_DOMAINS_PER_KEY: usize = 20;

// ---------------------------------------------------------------------------
// KANBAN
// ---------------------------------------------------------------------------

pub fn normalize_kanban(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: kanban spec must be an object".to_string())?;
    let raw_cols = obj
        .get("columns")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/columns: kanban requires 'columns' array".to_string())?;
    if raw_cols.is_empty() || raw_cols.len() > MAX_KANBAN_COLS {
        return Err(format!(
            "at /spec/columns: expected 1..={MAX_KANBAN_COLS} columns (got {})",
            raw_cols.len()
        ));
    }

    let mut columns = Vec::with_capacity(raw_cols.len());
    let mut col_ids = HashSet::new();
    for (i, c) in raw_cols.iter().enumerate() {
        let ptr = format!("/spec/columns/{i}");
        let c_obj = c
            .as_object()
            .ok_or_else(|| format!("at {ptr}: column must be an object"))?;
        let id = req_str(c_obj, "id", &format!("{ptr}/id"))?;
        if !col_ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate column id '{id}'"));
        }
        let label =
            opt_str(c_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
        let limit = match c_obj.get("limit") {
            None | Some(Value::Null) => None,
            Some(v) => Some(
                v.as_u64()
                    .filter(|&n| n >= 1)
                    .ok_or_else(|| format!("at {ptr}/limit: expected positive integer"))?,
            ),
        };
        let starts = opt_bool(c_obj, "starts", &format!("{ptr}/starts"))?.unwrap_or(false);
        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("label".to_string(), Value::String(label));
        insert_opt(&mut out, "limit", limit.map(|n| json!(n)));
        if starts {
            out.insert("starts".to_string(), Value::Bool(true));
        }
        columns.push(Value::Object(out));
    }

    let raw_cards = obj
        .get("cards")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    if raw_cards.len() > MAX_KANBAN_CARDS {
        return Err(format!(
            "at /spec/cards: at most {MAX_KANBAN_CARDS} cards allowed (got {})",
            raw_cards.len()
        ));
    }
    let mut cards = Vec::with_capacity(raw_cards.len());
    let mut card_ids = HashSet::new();
    for (i, card) in raw_cards.iter().enumerate() {
        let ptr = format!("/spec/cards/{i}");
        let c_obj = card
            .as_object()
            .ok_or_else(|| format!("at {ptr}: card must be an object"))?;
        let id = req_str(c_obj, "id", &format!("{ptr}/id"))?;
        if !card_ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate card id '{id}'"));
        }
        let title = req_str(c_obj, "title", &format!("{ptr}/title"))?;
        let column = req_str(c_obj, "column", &format!("{ptr}/column"))?;
        if !col_ids.contains(&column) {
            return Err(format!("at {ptr}/column: unknown column '{column}'"));
        }
        let description = opt_str(c_obj, "description", &format!("{ptr}/description"))?;
        let assignee = opt_str(c_obj, "assignee", &format!("{ptr}/assignee"))?;
        let agent_id = opt_str(c_obj, "agentId", &format!("{ptr}/agentId"))?;
        let code_ref = parse_ref_field(c_obj, workspace_root, &format!("{ptr}/ref"))?;
        let tags: Option<Vec<String>> = match c_obj.get("tags") {
            None | Some(Value::Null) => None,
            Some(Value::Array(arr)) => Some(
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .collect(),
            ),
            Some(_) => return Err(format!("at {ptr}/tags: expected array of strings")),
        };
        let agent = match c_obj.get("agent") {
            None | Some(Value::Null) => None,
            Some(Value::Object(ao)) => {
                let mut a_out = Map::new();
                insert_opt_str(&mut a_out, "name", opt_str(ao, "name", &format!("{ptr}/agent/name"))?);
                insert_opt_str(&mut a_out, "task", opt_str(ao, "task", &format!("{ptr}/agent/task"))?);
                Some(Value::Object(a_out))
            }
            Some(_) => return Err(format!("at {ptr}/agent: expected object {{name?, task?}}")),
        };

        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("title".to_string(), Value::String(title));
        out.insert("column".to_string(), Value::String(column));
        insert_opt_str(&mut out, "description", description);
        insert_opt(&mut out, "tags", tags.map(|t| json!(t)));
        insert_opt_str(&mut out, "assignee", assignee);
        insert_opt(&mut out, "ref", code_ref);
        insert_opt(&mut out, "agent", agent);
        insert_opt_str(&mut out, "agentId", agent_id);
        cards.push(Value::Object(out));
    }

    Ok(json!({ "columns": columns, "cards": cards }))
}

pub fn patch_kanban(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current kanban spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm = p.get("remove").and_then(Value::as_object);
    let rm_cols: HashSet<String> = rm
        .and_then(|r| r.get("columns"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_cards: HashSet<String> = rm
        .and_then(|r| r.get("cards"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut columns: Vec<Value> = cur
        .get("columns")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| {
            c.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_cols.contains(id))
        })
        .collect();
    if let Some(pc) = p.get("columns").and_then(Value::as_array) {
        for item in pc {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                if let Some(ex) = columns
                    .iter_mut()
                    .find(|c| c.get("id").and_then(Value::as_str) == Some(id))
                {
                    if let (Some(t), Some(io)) = (ex.as_object_mut(), item.as_object()) {
                        for k in ["label", "limit", "starts"] {
                            apply_nullable_field(t, io, k);
                        }
                    }
                    continue;
                }
            }
            columns.push(item.clone());
        }
    }

    let mut cards: Vec<Value> = cur
        .get("cards")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| {
            let id = c.get("id").and_then(Value::as_str).unwrap_or("");
            let col = c.get("column").and_then(Value::as_str).unwrap_or("");
            !rm_cards.contains(id) && !rm_cols.contains(col)
        })
        .collect();
    if let Some(pc) = p.get("cards").and_then(Value::as_array) {
        for item in pc {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                if let Some(ex) = cards
                    .iter_mut()
                    .find(|c| c.get("id").and_then(Value::as_str) == Some(id))
                {
                    if let (Some(t), Some(io)) = (ex.as_object_mut(), item.as_object()) {
                        for k in [
                            "title",
                            "column",
                            "description",
                            "tags",
                            "assignee",
                            "ref",
                            "agent",
                            "agentId",
                        ] {
                            apply_nullable_field(t, io, k);
                        }
                    }
                    continue;
                }
            }
            cards.push(item.clone());
        }
    }

    normalize_kanban(&json!({ "columns": columns, "cards": cards }), workspace_root)
}

pub fn summarize_kanban(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let cols = spec
        .get("columns")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let cards = spec
        .get("cards")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let breakdown: Vec<String> = cols
        .iter()
        .map(|c| {
            let cid = c.get("id").and_then(Value::as_str).unwrap_or("?");
            let clabel = c.get("label").and_then(Value::as_str).unwrap_or(cid);
            let n = cards
                .iter()
                .filter(|card| card.get("column").and_then(Value::as_str) == Some(cid))
                .count();
            format!("{clabel}: {n}")
        })
        .collect();
    format!(
        "Kanban \"{title}\" ({id}, v{version}): {} card(s) ({}).",
        cards.len(),
        breakdown.join(", ")
    )
}

// ---------------------------------------------------------------------------
// CHART
// ---------------------------------------------------------------------------

pub fn normalize_chart(raw: &Value) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: chart spec must be an object".to_string())?;
    let ctype = req_str(obj, "type", "/spec/type")?.to_ascii_lowercase();
    if !matches!(
        ctype.as_str(),
        "bar" | "line" | "area" | "pie" | "donut" | "scatter"
    ) {
        return Err(format!(
            "at /spec/type: invalid chart type '{ctype}'; expected bar, line, area, pie, donut, scatter"
        ));
    }

    let labels: Option<Vec<String>> = match obj.get("labels") {
        None | Some(Value::Null) => None,
        Some(Value::Array(arr)) => Some(
            arr.iter()
                .map(|v| {
                    v.as_str()
                        .map(String::from)
                        .unwrap_or_else(|| v.to_string())
                })
                .collect(),
        ),
        Some(_) => return Err("at /spec/labels: expected array".to_string()),
    };

    let raw_series = obj
        .get("series")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/series: chart requires 'series' array".to_string())?;
    if raw_series.is_empty() || raw_series.len() > MAX_CHART_SERIES {
        return Err(format!(
            "at /spec/series: expected 1..={MAX_CHART_SERIES} series (got {})",
            raw_series.len()
        ));
    }

    let is_pie_like = matches!(ctype.as_str(), "pie" | "donut");
    let is_scatter = ctype == "scatter";
    let mut total_points = 0usize;
    let mut series = Vec::with_capacity(raw_series.len());

    for (i, s) in raw_series.iter().enumerate() {
        let ptr = format!("/spec/series/{i}");
        let s_obj = s
            .as_object()
            .ok_or_else(|| format!("at {ptr}: series entry must be an object"))?;
        let name = opt_str(s_obj, "name", &format!("{ptr}/name"))?
            .unwrap_or_else(|| format!("Series {}", i + 1));
        let color = parse_color_field(s_obj, "color", &format!("{ptr}/color"))?;

        let mut out = Map::new();
        out.insert("name".to_string(), Value::String(name));
        insert_opt_str(&mut out, "color", color);

        if is_scatter {
            let pts = s_obj
                .get("points")
                .and_then(Value::as_array)
                .ok_or_else(|| format!("at {ptr}/points: scatter series requires 'points' array"))?;
            total_points += pts.len();
            if total_points > MAX_CHART_POINTS {
                return Err(format!(
                    "at {ptr}/points: total points exceed maximum of {MAX_CHART_POINTS}"
                ));
            }
            let mut norm_pts = Vec::with_capacity(pts.len());
            for (j, pt) in pts.iter().enumerate() {
                let pt_ptr = format!("{ptr}/points/{j}");
                let pt_obj = pt
                    .as_object()
                    .ok_or_else(|| format!("at {pt_ptr}: point must be {{x, y, label?}}"))?;
                let x = opt_f64(pt_obj, "x", &format!("{pt_ptr}/x"))?
                    .ok_or_else(|| format!("at {pt_ptr}/x: required finite number"))?;
                let y = opt_f64(pt_obj, "y", &format!("{pt_ptr}/y"))?
                    .ok_or_else(|| format!("at {pt_ptr}/y: required finite number"))?;
                let plabel = opt_str(pt_obj, "label", &format!("{pt_ptr}/label"))?;
                let mut po = Map::new();
                po.insert("x".to_string(), json!(x));
                po.insert("y".to_string(), json!(y));
                insert_opt_str(&mut po, "label", plabel);
                norm_pts.push(Value::Object(po));
            }
            out.insert("points".to_string(), Value::Array(norm_pts));
        } else {
            let vals = s_obj
                .get("values")
                .and_then(Value::as_array)
                .ok_or_else(|| format!("at {ptr}/values: series requires 'values' array"))?;
            total_points += vals.len();
            if total_points > MAX_CHART_POINTS {
                return Err(format!(
                    "at {ptr}/values: total points exceed maximum of {MAX_CHART_POINTS}"
                ));
            }
            let mut norm_vals = Vec::with_capacity(vals.len());
            for (j, v) in vals.iter().enumerate() {
                let n = v
                    .as_f64()
                    .filter(|n| n.is_finite())
                    .ok_or_else(|| format!("at {ptr}/values/{j}: expected finite number"))?;
                if is_pie_like && n < 0.0 {
                    return Err(format!(
                        "at {ptr}/values/{j}: negative value ({n}) is not allowed in '{ctype}' charts"
                    ));
                }
                norm_vals.push(json!(n));
            }
            out.insert("values".to_string(), Value::Array(norm_vals));
        }
        series.push(Value::Object(out));
    }

    let x_title = opt_str(obj, "xTitle", "/spec/xTitle")?;
    let y_title = opt_str(obj, "yTitle", "/spec/yTitle")?;
    let unit = opt_str(obj, "unit", "/spec/unit")?;
    let stacked = opt_bool(obj, "stacked", "/spec/stacked")?.unwrap_or(false);

    let mut out = Map::new();
    out.insert("type".to_string(), Value::String(ctype));
    insert_opt(&mut out, "labels", labels.map(|l| json!(l)));
    out.insert("series".to_string(), Value::Array(series));
    insert_opt_str(&mut out, "xTitle", x_title);
    insert_opt_str(&mut out, "yTitle", y_title);
    insert_opt_str(&mut out, "unit", unit);
    if stacked {
        out.insert("stacked".to_string(), Value::Bool(true));
    }
    Ok(Value::Object(out))
}

pub fn patch_chart(current: &Value, patch_val: &Value) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current chart spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let mut next = cur.clone();
    for k in ["type", "labels", "series", "xTitle", "yTitle", "unit", "stacked"] {
        apply_nullable_field(&mut next, p, k);
    }
    normalize_chart(&Value::Object(next))
}

pub fn summarize_chart(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let ctype = spec.get("type").and_then(Value::as_str).unwrap_or("bar");
    let series = spec
        .get("series")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    format!("Chart \"{title}\" ({id}, v{version}, {ctype}): {series} series.")
}

// ---------------------------------------------------------------------------
// HTML (SANDBOXED)
// ---------------------------------------------------------------------------

fn validate_csp_origin(raw: &str, ptr: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return Err(format!("at {ptr}: CSP origin cannot be empty or contain whitespace"));
    }
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return Err(format!(
            "at {ptr}: CSP origin '{trimmed}' must include an explicit scheme (https:// or wss://)"
        ));
    };
    let scheme_l = scheme.to_ascii_lowercase();
    if rest.contains('/') || rest.contains('?') || rest.contains('#') || rest.contains('@') {
        return Err(format!(
            "at {ptr}: CSP origin '{trimmed}' must be an origin only (no path, query, or userinfo)"
        ));
    }
    let (host, port_opt) = match rest.rsplit_once(':') {
        Some((h, p)) if !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()) => (h, Some(p)),
        _ => (rest, None),
    };
    if let Some(p) = port_opt {
        let port_num: u32 = p
            .parse()
            .map_err(|_| format!("at {ptr}: invalid port in '{trimmed}'"))?;
        if port_num == 0 || port_num > 65535 {
            return Err(format!("at {ptr}: port out of range in '{trimmed}'"));
        }
    }
    let host_l = host.to_ascii_lowercase();
    let is_loopback = host_l == "localhost" || host_l == "127.0.0.1";
    match scheme_l.as_str() {
        "https" | "wss" => {}
        "http" | "ws" if is_loopback => {}
        _ => {
            return Err(format!(
                "at {ptr}: scheme '{scheme_l}://' is only allowed for loopback (localhost/127.0.0.1); use https:// or wss://"
            ));
        }
    }

    if let Some(wild_host) = host_l.strip_prefix("*.") {
        // Reject wildcard TLDs like https://*.com or https://*.co.uk (require at least 2 dot-separated labels after *., and no other *)
        let labels: Vec<&str> = wild_host.split('.').collect();
        if wild_host.contains('*') || labels.len() < 2 || labels.iter().any(|l| l.is_empty()) {
            return Err(format!(
                "at {ptr}: overly broad wildcard origin '{trimmed}' is rejected"
            ));
        }
    } else if host_l.contains('*') {
        return Err(format!("at {ptr}: invalid wildcard host in '{trimmed}'"));
    } else if !is_loopback {
        let labels: Vec<&str> = host_l.split('.').collect();
        if labels.len() < 2 || labels.iter().any(|l| l.is_empty()) {
            return Err(format!("at {ptr}: invalid host '{host_l}' in CSP origin"));
        }
    }

    Ok(match port_opt {
        Some(p) => format!("{scheme_l}://{host_l}:{p}"),
        None => format!("{scheme_l}://{host_l}"),
    })
}

pub fn normalize_html(raw: &Value) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: html spec must be an object".to_string())?;
    let html = obj
        .get("html")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "at /spec/html: expected non-empty HTML string".to_string())?;
    if html.len() > MAX_HTML_BYTES {
        return Err(format!(
            "at /spec/html: HTML payload ({} bytes) exceeds 512 KiB limit ({MAX_HTML_BYTES} bytes)",
            html.len()
        ));
    }

    let height = opt_f64(obj, "height", "/spec/height")?
        .map(|h| (h.round() as i64).clamp(120, 2000) as u32);
    let data = match obj.get("data") {
        None | Some(Value::Null) => None,
        Some(Value::Object(m)) => Some(Value::Object(m.clone())),
        Some(_) => return Err("at /spec/data: expected JSON object".to_string()),
    };

    let csp = match obj.get("csp") {
        None | Some(Value::Null) => None,
        Some(Value::Object(csp_obj)) => {
            let mut norm_csp = Map::new();
            for key in [
                "connectDomains",
                "resourceDomains",
                "frameDomains",
                "baseUriDomains",
            ] {
                if let Some(arr_val) = csp_obj.get(key) {
                    if arr_val.is_null() {
                        continue;
                    }
                    let arr = arr_val.as_array().ok_or_else(|| {
                        format!("at /spec/csp/{key}: expected array of origin strings")
                    })?;
                    if arr.len() > MAX_CSP_DOMAINS_PER_KEY {
                        return Err(format!(
                            "at /spec/csp/{key}: at most {MAX_CSP_DOMAINS_PER_KEY} origins allowed"
                        ));
                    }
                    let mut origins = Vec::with_capacity(arr.len());
                    for (i, item) in arr.iter().enumerate() {
                        let raw_origin = item.as_str().ok_or_else(|| {
                            format!("at /spec/csp/{key}/{i}: expected origin string")
                        })?;
                        origins.push(Value::String(validate_csp_origin(
                            raw_origin,
                            &format!("/spec/csp/{key}/{i}"),
                        )?));
                    }
                    norm_csp.insert(key.to_string(), Value::Array(origins));
                }
            }
            Some(Value::Object(norm_csp))
        }
        Some(_) => return Err("at /spec/csp: expected object".to_string()),
    };

    let mut out = Map::new();
    out.insert("html".to_string(), Value::String(html.to_string()));
    insert_opt(&mut out, "height", height.map(|h| json!(h)));
    insert_opt(&mut out, "data", data);
    insert_opt(&mut out, "csp", csp);
    Ok(Value::Object(out))
}

pub fn patch_html(current: &Value, patch_val: &Value) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current html spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let mut next = cur.clone();
    for k in ["html", "height", "csp"] {
        apply_nullable_field(&mut next, p, k);
    }
    // Merge data 1-level on patch
    if let Some(p_data) = p.get("data") {
        if p_data.is_null() {
            next.remove("data");
        } else if let Some(p_obj) = p_data.as_object() {
            let mut merged = next
                .get("data")
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            for (k, v) in p_obj {
                if v.is_null() {
                    merged.remove(k);
                } else {
                    merged.insert(k.clone(), v.clone());
                }
            }
            next.insert("data".to_string(), Value::Object(merged));
        } else {
            return Err("at /patch/data: expected JSON object".to_string());
        }
    }
    normalize_html(&Value::Object(next))
}

pub fn summarize_html(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let bytes = spec
        .get("html")
        .and_then(Value::as_str)
        .map(str::len)
        .unwrap_or(0);
    format!("Interactive HTML surface \"{title}\" ({id}, v{version}): {bytes} bytes.")
}
