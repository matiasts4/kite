//! Panel interactive surface kinds: `table`, `form`, `checklist`, plus re-exports for `kanban`, `chart`, and `html`.

use std::collections::HashSet;
use std::path::Path;
use serde_json::{json, Map, Value};
use super::{apply_nullable_field, insert_opt, insert_opt_str, opt_bool, opt_f64, opt_str, parse_ref_field, req_str};
pub use super::panels_extra::{normalize_chart, normalize_html, normalize_kanban, patch_chart, patch_html, patch_kanban, summarize_chart, summarize_html, summarize_kanban, MAX_HTML_BYTES};
const MAX_TABLE_COLS: usize = 30;
const MAX_TABLE_ROWS: usize = 500;
const MAX_FORM_FIELDS: usize = 50;
const MAX_CHECKLIST_ITEMS: usize = 200;

// ---------------------------------------------------------------------------
// TABLE
// ---------------------------------------------------------------------------

pub fn normalize_table(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: table spec must be an object".to_string())?;
    let raw_cols = obj
        .get("columns")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/columns: table requires 'columns' array".to_string())?;
    if raw_cols.is_empty() || raw_cols.len() > MAX_TABLE_COLS {
        return Err(format!(
            "at /spec/columns: expected 1..={MAX_TABLE_COLS} columns (got {})",
            raw_cols.len()
        ));
    }

    let mut columns = Vec::with_capacity(raw_cols.len());
    let mut col_keys = HashSet::new();
    for (i, c) in raw_cols.iter().enumerate() {
        let ptr = format!("/spec/columns/{i}");
        let c_obj = c
            .as_object()
            .ok_or_else(|| format!("at {ptr}: column must be an object"))?;
        let key = req_str(c_obj, "key", &format!("{ptr}/key"))?;
        if !col_keys.insert(key.clone()) {
            return Err(format!("at {ptr}/key: duplicate column key '{key}'"));
        }
        let label = opt_str(c_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| key.clone());
        let col_type = match opt_str(c_obj, "type", &format!("{ptr}/type"))? {
            None => "text".to_string(),
            Some(t) => {
                let l = t.to_ascii_lowercase();
                if !matches!(l.as_str(), "text" | "number" | "date" | "status" | "link") {
                    return Err(format!(
                        "at {ptr}/type: invalid column type '{t}'; expected text, number, date, status, link"
                    ));
                }
                l
            }
        };
        let align = match opt_str(c_obj, "align", &format!("{ptr}/align"))? {
            None => None,
            Some(a) => {
                let l = a.to_ascii_lowercase();
                if !matches!(l.as_str(), "left" | "center" | "right") {
                    return Err(format!(
                        "at {ptr}/align: invalid align '{a}'; expected left, center, right"
                    ));
                }
                Some(l)
            }
        };
        let mut out = Map::new();
        out.insert("key".to_string(), Value::String(key));
        out.insert("label".to_string(), Value::String(label));
        out.insert("type".to_string(), Value::String(col_type));
        insert_opt_str(&mut out, "align", align);
        columns.push(Value::Object(out));
    }

    let raw_rows = obj
        .get("rows")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/rows: table requires 'rows' array".to_string())?;
    if raw_rows.len() > MAX_TABLE_ROWS {
        return Err(format!(
            "at /spec/rows: at most {MAX_TABLE_ROWS} rows allowed (got {})",
            raw_rows.len()
        ));
    }
    let mut rows = Vec::with_capacity(raw_rows.len());
    let mut row_ids = HashSet::new();
    for (i, r) in raw_rows.iter().enumerate() {
        let ptr = format!("/spec/rows/{i}");
        let r_obj = r
            .as_object()
            .ok_or_else(|| format!("at {ptr}: row must be an object"))?;
        let id = opt_str(r_obj, "id", &format!("{ptr}/id"))?
            .unwrap_or_else(|| format!("r{}", i + 1));
        if !row_ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate row id '{id}'"));
        }
        let cells = r_obj
            .get("cells")
            .and_then(Value::as_object)
            .cloned()
            .unwrap_or_default();
        let code_ref = parse_ref_field(r_obj, workspace_root, &format!("{ptr}/ref"))?;
        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("cells".to_string(), Value::Object(cells));
        insert_opt(&mut out, "ref", code_ref);
        rows.push(Value::Object(out));
    }

    let sort = match obj.get("sort") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let s_obj = v
                .as_object()
                .ok_or_else(|| "at /spec/sort: expected {key, dir}".to_string())?;
            let key = req_str(s_obj, "key", "/spec/sort/key")?;
            if !col_keys.contains(&key) {
                return Err(format!("at /spec/sort/key: unknown column '{key}'"));
            }
            let dir = opt_str(s_obj, "dir", "/spec/sort/dir")?
                .unwrap_or_else(|| "asc".to_string())
                .to_ascii_lowercase();
            if !matches!(dir.as_str(), "asc" | "desc") {
                return Err(format!("at /spec/sort/dir: invalid dir '{dir}'"));
            }
            Some(json!({ "key": key, "dir": dir }))
        }
    };

    let selectable = opt_bool(obj, "selectable", "/spec/selectable")?.unwrap_or(true);
    let editable = opt_bool(obj, "editable", "/spec/editable")?.unwrap_or(false);
    let selection: Vec<String> = obj
        .get("selection")
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(Value::as_str)
                .filter(|id| row_ids.contains(*id))
                .map(String::from)
                .collect()
        })
        .unwrap_or_default();

    let mut out = Map::new();
    out.insert("columns".to_string(), Value::Array(columns));
    out.insert("rows".to_string(), Value::Array(rows));
    insert_opt(&mut out, "sort", sort);
    out.insert("selectable".to_string(), Value::Bool(selectable));
    out.insert("editable".to_string(), Value::Bool(editable));
    out.insert("selection".to_string(), json!(selection));
    Ok(Value::Object(out))
}

pub fn patch_table(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current table spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm = p.get("remove").and_then(Value::as_object);
    let rm_cols: HashSet<String> = rm
        .and_then(|r| r.get("columns"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_rows: HashSet<String> = rm
        .and_then(|r| r.get("rows"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut next = cur.clone();
    for k in ["sort", "selectable", "editable", "selection"] {
        apply_nullable_field(&mut next, p, k);
    }

    let mut columns: Vec<Value> = next
        .get("columns")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| {
            c.get("key")
                .and_then(Value::as_str)
                .is_none_or(|k| !rm_cols.contains(k))
        })
        .collect();
    if let Some(pc) = p.get("columns").and_then(Value::as_array) {
        for item in pc {
            if let Some(key) = item.get("key").and_then(Value::as_str) {
                if let Some(ex) = columns
                    .iter_mut()
                    .find(|c| c.get("key").and_then(Value::as_str) == Some(key))
                {
                    if let (Some(t), Some(io)) = (ex.as_object_mut(), item.as_object()) {
                        for k in ["label", "type", "align"] {
                            apply_nullable_field(t, io, k);
                        }
                    }
                    continue;
                }
            }
            columns.push(item.clone());
        }
    }

    let mut rows: Vec<Value> = next
        .get("rows")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|r| {
            r.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_rows.contains(id))
        })
        .collect();
    if let Some(pr) = p.get("rows").and_then(Value::as_array) {
        for item in pr {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                if let Some(ex) = rows
                    .iter_mut()
                    .find(|r| r.get("id").and_then(Value::as_str) == Some(id))
                {
                    if let (Some(t), Some(io)) = (ex.as_object_mut(), item.as_object()) {
                        if let Some(p_cells) = io.get("cells").and_then(Value::as_object) {
                            let cells = t
                                .entry("cells".to_string())
                                .or_insert_with(|| Value::Object(Map::new()));
                            if let Some(cm) = cells.as_object_mut() {
                                for (ck, cv) in p_cells {
                                    if cv.is_null() {
                                        cm.remove(ck);
                                    } else {
                                        cm.insert(ck.clone(), cv.clone());
                                    }
                                }
                            }
                        }
                        apply_nullable_field(t, io, "ref");
                    }
                    continue;
                }
            }
            rows.push(item.clone());
        }
    }

    next.insert("columns".to_string(), Value::Array(columns));
    next.insert("rows".to_string(), Value::Array(rows));
    normalize_table(&Value::Object(next), workspace_root)
}

pub fn summarize_table(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let cols = spec
        .get("columns")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let rows = spec
        .get("rows")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let sel = spec
        .get("selection")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    format!("Table \"{title}\" ({id}, v{version}): {cols} column(s), {rows} row(s), {sel} selected.")
}

// ---------------------------------------------------------------------------
// FORM
// ---------------------------------------------------------------------------

const FORM_FIELD_TYPES: &[&str] = &[
    "text",
    "textarea",
    "number",
    "select",
    "multiselect",
    "checkbox",
    "radio",
    "slider",
    "date",
];

pub fn normalize_form(raw: &Value) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: form spec must be an object".to_string())?;
    let description = opt_str(obj, "description", "/spec/description")?;
    let submit_label = opt_str(obj, "submitLabel", "/spec/submitLabel")?
        .unwrap_or_else(|| "Submit".to_string());
    let raw_fields = obj
        .get("fields")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/fields: form requires 'fields' array".to_string())?;
    if raw_fields.is_empty() || raw_fields.len() > MAX_FORM_FIELDS {
        return Err(format!(
            "at /spec/fields: expected 1..={MAX_FORM_FIELDS} fields (got {})",
            raw_fields.len()
        ));
    }

    let mut fields = Vec::with_capacity(raw_fields.len());
    let mut field_ids = HashSet::new();
    let mut values = obj
        .get("values")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();

    for (i, f) in raw_fields.iter().enumerate() {
        let ptr = format!("/spec/fields/{i}");
        let f_obj = f
            .as_object()
            .ok_or_else(|| format!("at {ptr}: field must be an object"))?;
        let id = opt_str(f_obj, "id", &format!("{ptr}/id"))?
            .or_else(|| opt_str(f_obj, "name", &format!("{ptr}/name")).ok().flatten())
            .ok_or_else(|| format!("at {ptr}/id: field requires 'id' or 'name'"))?;
        if !field_ids.insert(id.clone()) {
            return Err(format!("at {ptr}/id: duplicate field id '{id}'"));
        }
        let ftype = opt_str(f_obj, "type", &format!("{ptr}/type"))?
            .unwrap_or_else(|| "text".to_string())
            .to_ascii_lowercase();
        if !FORM_FIELD_TYPES.contains(&ftype.as_str()) {
            return Err(format!(
                "at {ptr}/type: invalid field type '{ftype}'; expected one of: {}",
                FORM_FIELD_TYPES.join(", ")
            ));
        }
        let label =
            opt_str(f_obj, "label", &format!("{ptr}/label"))?.unwrap_or_else(|| id.clone());
        let help = opt_str(f_obj, "help", &format!("{ptr}/help"))?;
        let placeholder = opt_str(f_obj, "placeholder", &format!("{ptr}/placeholder"))?;
        let required = opt_bool(f_obj, "required", &format!("{ptr}/required"))?.unwrap_or(false);
        let custom = opt_bool(f_obj, "custom", &format!("{ptr}/custom"))?.unwrap_or(false);
        let min = opt_f64(f_obj, "min", &format!("{ptr}/min"))?;
        let max = opt_f64(f_obj, "max", &format!("{ptr}/max"))?;
        let step = opt_f64(f_obj, "step", &format!("{ptr}/step"))?;

        let options = match f_obj.get("options") {
            None | Some(Value::Null) => None,
            Some(Value::Array(arr)) => Some(Value::Array(arr.clone())),
            Some(_) => return Err(format!("at {ptr}/options: expected array")),
        };
        if matches!(ftype.as_str(), "select" | "multiselect" | "radio") && options.is_none() {
            return Err(format!(
                "at {ptr}/options: field type '{ftype}' requires an 'options' array"
            ));
        }

        let default_val = f_obj.get("default").filter(|v| !v.is_null()).cloned();
        if !values.contains_key(&id) {
            if let Some(ref dv) = default_val {
                values.insert(id.clone(), dv.clone());
            }
        }

        let mut out = Map::new();
        out.insert("id".to_string(), Value::String(id));
        out.insert("type".to_string(), Value::String(ftype));
        out.insert("label".to_string(), Value::String(label));
        insert_opt_str(&mut out, "help", help);
        insert_opt_str(&mut out, "placeholder", placeholder);
        if required {
            out.insert("required".to_string(), Value::Bool(true));
        }
        if custom {
            out.insert("custom".to_string(), Value::Bool(true));
        }
        insert_opt(&mut out, "options", options);
        insert_opt(&mut out, "min", min.map(|v| json!(v)));
        insert_opt(&mut out, "max", max.map(|v| json!(v)));
        insert_opt(&mut out, "step", step.map(|v| json!(v)));
        insert_opt(&mut out, "default", default_val);
        fields.push(Value::Object(out));
    }

    let submitted = opt_bool(obj, "submitted", "/spec/submitted")?.unwrap_or(false);
    let mut out = Map::new();
    insert_opt_str(&mut out, "description", description);
    out.insert("submitLabel".to_string(), Value::String(submit_label));
    out.insert("fields".to_string(), Value::Array(fields));
    out.insert("values".to_string(), Value::Object(values));
    out.insert("submitted".to_string(), Value::Bool(submitted));
    Ok(Value::Object(out))
}

pub fn patch_form(current: &Value, patch_val: &Value) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current form spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let mut next = cur.clone();
    apply_nullable_field(&mut next, p, "description");
    apply_nullable_field(&mut next, p, "submitLabel");
    if let Some(p_fields) = p.get("fields").and_then(Value::as_array) {
        let mut fields = next
            .get("fields")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();
        for pf in p_fields {
            if let Some(id) = pf.get("id").and_then(Value::as_str) {
                if let Some(ex) = fields
                    .iter_mut()
                    .find(|f| f.get("id").and_then(Value::as_str) == Some(id))
                {
                    *ex = pf.clone();
                    continue;
                }
            }
            fields.push(pf.clone());
        }
        next.insert("fields".to_string(), Value::Array(fields));
    }
    if let Some(p_vals) = p.get("values").and_then(Value::as_object) {
        let vals = next
            .entry("values".to_string())
            .or_insert_with(|| Value::Object(Map::new()));
        if let Some(vm) = vals.as_object_mut() {
            for (k, v) in p_vals {
                if v.is_null() {
                    vm.remove(k);
                } else {
                    vm.insert(k.clone(), v.clone());
                }
            }
        }
    }
    // Reopen submitted unless patch explicitly sets submitted: true
    let keep_submitted = p.get("submitted").and_then(Value::as_bool) == Some(true);
    next.insert("submitted".to_string(), Value::Bool(keep_submitted));
    normalize_form(&Value::Object(next))
}

pub fn summarize_form(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let count = spec
        .get("fields")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let submitted = spec
        .get("submitted")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let state = if submitted { "submitted" } else { "open" };
    format!("Form \"{title}\" ({id}, v{version}): {count} field(s) [{state}].")
}

// ---------------------------------------------------------------------------
// CHECKLIST
// ---------------------------------------------------------------------------

fn normalize_checklist_item(
    raw: &Value,
    idx: usize,
    depth: usize,
    ptr: &str,
    workspace_root: Option<&Path>,
    total_count: &mut usize,
    seen_ids: &mut HashSet<String>,
) -> Result<Value, String> {
    *total_count += 1;
    if *total_count > MAX_CHECKLIST_ITEMS {
        return Err(format!(
            "at {ptr}: checklist exceeds maximum of {MAX_CHECKLIST_ITEMS} items"
        ));
    }
    let obj = raw
        .as_object()
        .ok_or_else(|| format!("at {ptr}: checklist item must be an object"))?;
    let id = opt_str(obj, "id", &format!("{ptr}/id"))?
        .unwrap_or_else(|| format!("i{depth}_{}", idx + 1));
    if !seen_ids.insert(id.clone()) {
        return Err(format!("at {ptr}/id: duplicate checklist item id '{id}'"));
    }
    let label = opt_str(obj, "label", &format!("{ptr}/label"))?
        .or_else(|| opt_str(obj, "text", &format!("{ptr}/text")).ok().flatten())
        .ok_or_else(|| format!("at {ptr}/label: checklist item requires 'label'"))?;
    let status_opt = match opt_str(obj, "status", &format!("{ptr}/status"))? {
        None => None,
        Some(s) => {
            let l = s.to_ascii_lowercase();
            if !matches!(
                l.as_str(),
                "pending" | "running" | "done" | "failed" | "skipped"
            ) {
                return Err(format!(
                    "at {ptr}/status: invalid status '{s}'; expected pending, running, done, failed, skipped"
                ));
            }
            Some(l)
        }
    };
    let done = opt_bool(obj, "done", &format!("{ptr}/done"))?
        .unwrap_or_else(|| status_opt.as_deref() == Some("done"));
    let status = status_opt.unwrap_or_else(|| {
        if done {
            "done".to_string()
        } else {
            "pending".to_string()
        }
    });
    let note = opt_str(obj, "note", &format!("{ptr}/note"))?;
    let code_ref = parse_ref_field(obj, workspace_root, &format!("{ptr}/ref"))?;

    let mut sub_items = Vec::new();
    if let Some(raw_sub) = obj.get("items").and_then(Value::as_array) {
        if !raw_sub.is_empty() && depth >= 1 {
            return Err(format!(
                "at {ptr}/items: checklist supports at most 1 level of nested sub-items"
            ));
        }
        for (j, sub) in raw_sub.iter().enumerate() {
            sub_items.push(normalize_checklist_item(
                sub,
                j,
                depth + 1,
                &format!("{ptr}/items/{j}"),
                workspace_root,
                total_count,
                seen_ids,
            )?);
        }
    }

    let mut out = Map::new();
    out.insert("id".to_string(), Value::String(id));
    out.insert("label".to_string(), Value::String(label));
    out.insert("done".to_string(), Value::Bool(done || status == "done"));
    out.insert("status".to_string(), Value::String(status));
    insert_opt_str(&mut out, "note", note);
    insert_opt(&mut out, "ref", code_ref);
    if !sub_items.is_empty() {
        out.insert("items".to_string(), Value::Array(sub_items));
    }
    Ok(Value::Object(out))
}

pub fn normalize_checklist(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: checklist spec must be an object".to_string())?;
    let raw_items = obj
        .get("items")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/items: checklist requires 'items' array".to_string())?;
    let mut total = 0usize;
    let mut seen = HashSet::new();
    let mut items = Vec::with_capacity(raw_items.len());
    for (i, item) in raw_items.iter().enumerate() {
        items.push(normalize_checklist_item(
            item,
            i,
            0,
            &format!("/spec/items/{i}"),
            workspace_root,
            &mut total,
            &mut seen,
        )?);
    }

    let mut run = match obj.get("run") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => None,
        Some(Value::Bool(true)) => Some("idle".to_string()),
        Some(Value::String(s)) => {
            let l = s.trim().to_ascii_lowercase();
            if !matches!(l.as_str(), "idle" | "all" | "step") {
                return Err(format!(
                    "at /spec/run: invalid run mode '{s}'; expected idle, all, step"
                ));
            }
            Some(l)
        }
        Some(_) => return Err("at /spec/run: expected 'idle', 'all', 'step', or boolean".to_string()),
    };

    // Settle run to "idle" once every item is finished (done/failed/skipped)
    let any_active = items.iter().any(|it| {
        matches!(
            it.get("status").and_then(Value::as_str),
            Some("pending" | "running")
        )
    });
    if !any_active && matches!(run.as_deref(), Some("all" | "step")) {
        run = Some("idle".to_string());
    }

    let mut out = Map::new();
    out.insert("items".to_string(), Value::Array(items));
    insert_opt_str(&mut out, "run", run);
    Ok(Value::Object(out))
}

pub fn patch_checklist(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current checklist spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm_items: HashSet<String> = p
        .get("remove")
        .and_then(Value::as_object)
        .and_then(|r| r.get("items"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut next = cur.clone();
    apply_nullable_field(&mut next, p, "run");

    let mut items: Vec<Value> = next
        .get("items")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|it| {
            it.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_items.contains(id))
        })
        .map(|mut it| {
            if let Some(sub) = it.get_mut("items").and_then(Value::as_array_mut) {
                sub.retain(|s| {
                    s.get("id")
                        .and_then(Value::as_str)
                        .is_none_or(|id| !rm_items.contains(id))
                });
            }
            it
        })
        .collect();

    if let Some(p_items) = p.get("items").and_then(Value::as_array) {
        for pi in p_items {
            let Some(pi_obj) = pi.as_object() else {
                continue;
            };
            let Some(pid) = pi_obj.get("id").and_then(Value::as_str) else {
                items.push(pi.clone());
                continue;
            };
            let mut merged = false;
            for existing in &mut items {
                if existing.get("id").and_then(Value::as_str) == Some(pid) {
                    if let Some(t) = existing.as_object_mut() {
                        for k in ["label", "done", "status", "note", "ref", "items"] {
                            apply_nullable_field(t, pi_obj, k);
                        }
                        if let Some(st) = pi_obj.get("status").and_then(Value::as_str) {
                            t.insert("done".to_string(), Value::Bool(st == "done"));
                        }
                    }
                    merged = true;
                    break;
                }
                if let Some(subs) = existing.get_mut("items").and_then(Value::as_array_mut) {
                    if let Some(sub_ex) = subs
                        .iter_mut()
                        .find(|s| s.get("id").and_then(Value::as_str) == Some(pid))
                    {
                        if let Some(t) = sub_ex.as_object_mut() {
                            for k in ["label", "done", "status", "note", "ref"] {
                                apply_nullable_field(t, pi_obj, k);
                            }
                            if let Some(st) = pi_obj.get("status").and_then(Value::as_str) {
                                t.insert("done".to_string(), Value::Bool(st == "done"));
                            }
                        }
                        merged = true;
                        break;
                    }
                }
            }
            if !merged {
                items.push(pi.clone());
            }
        }
    }

    next.insert("items".to_string(), Value::Array(items));
    normalize_checklist(&Value::Object(next), workspace_root)
}

pub fn summarize_checklist(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let items = spec
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let done = items
        .iter()
        .filter(|i| i.get("done").and_then(Value::as_bool) == Some(true))
        .count();
    let run = spec
        .get("run")
        .and_then(Value::as_str)
        .map(|r| format!(", run: {r}"))
        .unwrap_or_default();
    format!(
        "Checklist \"{title}\" ({id}, v{version}): {done}/{} done{run}.",
        items.len()
    )
}

