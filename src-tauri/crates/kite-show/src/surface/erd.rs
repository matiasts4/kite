//! `erd` interactive canvas surface: tables, columns, FK inference, and patching.

use std::collections::{HashMap, HashSet};
use std::path::Path;
use serde_json::{json, Map, Value};
use super::{apply_nullable_field, insert_opt, insert_opt_str, opt_bool, opt_f64, opt_str, parse_color_field, parse_icon_field, parse_ref_field, req_str};
const MAX_ERD_TABLES: usize = 100;

// ---------------------------------------------------------------------------
// ERD
// ---------------------------------------------------------------------------

fn parse_table_col_ref(val: &Value, ptr: &str) -> Result<(String, String), String> {
    if let Some(s) = val.as_str() {
        let Some((t, c)) = s.trim().split_once('.') else {
            return Err(format!("at {ptr}: expected 'table.column' format (got '{s}')"));
        };
        let (t, c) = (t.trim(), c.trim());
        if t.is_empty() || c.is_empty() {
            return Err(format!("at {ptr}: invalid table.column reference '{s}'"));
        }
        return Ok((t.to_string(), c.to_string()));
    }
    if let Some(obj) = val.as_object() {
        let t = req_str(obj, "table", &format!("{ptr}/table"))?;
        let c = req_str(obj, "column", &format!("{ptr}/column"))?;
        return Ok((t, c));
    }
    Err(format!(
        "at {ptr}: expected 'table.column' string or {{table, column}} object"
    ))
}

pub fn normalize_erd(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: erd spec must be an object".to_string())?;
    let raw_tables = obj
        .get("tables")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/tables: erd requires a 'tables' array".to_string())?;
    if raw_tables.is_empty() {
        return Err("at /spec/tables: erd requires at least one table".to_string());
    }
    if raw_tables.len() > MAX_ERD_TABLES {
        return Err(format!(
            "at /spec/tables: at most {MAX_ERD_TABLES} tables allowed (got {})",
            raw_tables.len()
        ));
    }

    let mut tables = Vec::with_capacity(raw_tables.len());
    let mut table_cols: HashMap<String, HashMap<String, (bool, bool)>> = HashMap::new();
    let mut fk_links: Vec<(String, String, String, String)> = Vec::new();

    for (i, t) in raw_tables.iter().enumerate() {
        let ptr = format!("/spec/tables/{i}");
        let t_obj = t
            .as_object()
            .ok_or_else(|| format!("at {ptr}: table must be an object"))?;
        let id = req_str(t_obj, "id", &format!("{ptr}/id"))?;
        if table_cols.contains_key(&id) {
            return Err(format!("at {ptr}/id: duplicate table id '{id}'"));
        }
        let name = opt_str(t_obj, "name", &format!("{ptr}/name"))?.unwrap_or_else(|| id.clone());
        let raw_cols = t_obj
            .get("columns")
            .and_then(Value::as_array)
            .ok_or_else(|| format!("at {ptr}/columns: table '{id}' requires 'columns' array"))?;
        let mut cols = Vec::with_capacity(raw_cols.len());
        let mut col_map = HashMap::new();

        for (j, c) in raw_cols.iter().enumerate() {
            let c_ptr = format!("{ptr}/columns/{j}");
            let c_obj = c
                .as_object()
                .ok_or_else(|| format!("at {c_ptr}: column must be an object"))?;
            let col_name = req_str(c_obj, "name", &format!("{c_ptr}/name"))?;
            let col_type = opt_str(c_obj, "type", &format!("{c_ptr}/type"))?;
            let pk = opt_bool(c_obj, "pk", &format!("{c_ptr}/pk"))?.unwrap_or(false);
            let nullable =
                opt_bool(c_obj, "nullable", &format!("{c_ptr}/nullable"))?.unwrap_or(false);
            let unique = opt_bool(c_obj, "unique", &format!("{c_ptr}/unique"))?.unwrap_or(false);
            let note = opt_str(c_obj, "note", &format!("{c_ptr}/note"))?;
            let fk = match c_obj.get("fk") {
                None | Some(Value::Null) => None,
                Some(v) => {
                    let (ft, fc) = parse_table_col_ref(v, &format!("{c_ptr}/fk"))?;
                    fk_links.push((id.clone(), col_name.clone(), ft.clone(), fc.clone()));
                    Some(json!({ "table": ft, "column": fc }))
                }
            };
            col_map.insert(col_name.clone(), (pk, unique));

            let mut c_out = Map::new();
            c_out.insert("name".to_string(), Value::String(col_name));
            insert_opt_str(&mut c_out, "type", col_type);
            if pk {
                c_out.insert("pk".to_string(), Value::Bool(true));
            }
            if nullable {
                c_out.insert("nullable".to_string(), Value::Bool(true));
            }
            if unique {
                c_out.insert("unique".to_string(), Value::Bool(true));
            }
            insert_opt(&mut c_out, "fk", fk);
            insert_opt_str(&mut c_out, "note", note);
            cols.push(Value::Object(c_out));
        }

        let code_ref = parse_ref_field(t_obj, workspace_root, &format!("{ptr}/ref"))?;
        let x = opt_f64(t_obj, "x", &format!("{ptr}/x"))?;
        let y = opt_f64(t_obj, "y", &format!("{ptr}/y"))?;
        let color = parse_color_field(t_obj, "color", &format!("{ptr}/color"))?;
        let icon = parse_icon_field(t_obj, "icon", &format!("{ptr}/icon"))?;

        table_cols.insert(id.clone(), col_map);
        let mut t_out = Map::new();
        t_out.insert("id".to_string(), Value::String(id));
        t_out.insert("name".to_string(), Value::String(name));
        t_out.insert("columns".to_string(), Value::Array(cols));
        insert_opt(&mut t_out, "ref", code_ref);
        insert_opt(&mut t_out, "x", x.map(|v| json!(v)));
        insert_opt(&mut t_out, "y", y.map(|v| json!(v)));
        insert_opt_str(&mut t_out, "color", color);
        insert_opt_str(&mut t_out, "icon", icon);
        tables.push(Value::Object(t_out));
    }

    // Validate FKs point to real tables
    for (src_t, src_c, dst_t, _dst_c) in &fk_links {
        if !table_cols.contains_key(dst_t) {
            return Err(format!(
                "at /spec/tables: FK on '{src_t}.{src_c}' references unknown table '{dst_t}'"
            ));
        }
    }

    let mut relations = Vec::new();
    let mut existing_pairs: HashSet<(String, String)> = HashSet::new();
    if let Some(raw_rels) = obj.get("relations").and_then(Value::as_array) {
        for (i, r) in raw_rels.iter().enumerate() {
            let ptr = format!("/spec/relations/{i}");
            let r_obj = r
                .as_object()
                .ok_or_else(|| format!("at {ptr}: relation must be an object"))?;
            let (ft, fc) = parse_table_col_ref(
                r_obj
                    .get("from")
                    .ok_or_else(|| format!("at {ptr}/from: required"))?,
                &format!("{ptr}/from"),
            )?;
            let (tt, tc) = parse_table_col_ref(
                r_obj
                    .get("to")
                    .ok_or_else(|| format!("at {ptr}/to: required"))?,
                &format!("{ptr}/to"),
            )?;
            if !table_cols.contains_key(&ft) {
                return Err(format!("at {ptr}/from: unknown table '{ft}'"));
            }
            if !table_cols.contains_key(&tt) {
                return Err(format!("at {ptr}/to: unknown table '{tt}'"));
            }
            let from_key = format!("{ft}.{fc}");
            let to_key = format!("{tt}.{tc}");
            let inferred_card = infer_erd_cardinality(&table_cols, &ft, &fc, &tt, &tc);
            let cardinality = match opt_str(r_obj, "cardinality", &format!("{ptr}/cardinality"))? {
                None => inferred_card.to_string(),
                Some(c) => {
                    let l = c.to_ascii_lowercase();
                    if !matches!(l.as_str(), "1-1" | "1-n" | "n-1" | "n-n") {
                        return Err(format!(
                            "at {ptr}/cardinality: invalid '{c}'; expected 1-1, 1-n, n-1, n-n"
                        ));
                    }
                    l
                }
            };
            let id = opt_str(r_obj, "id", &format!("{ptr}/id"))?
                .unwrap_or_else(|| format!("{from_key}->{to_key}"));
            let label = opt_str(r_obj, "label", &format!("{ptr}/label"))?;
            existing_pairs.insert((from_key.clone(), to_key.clone()));
            existing_pairs.insert((to_key.clone(), from_key.clone()));
            let mut out = Map::new();
            out.insert("id".to_string(), Value::String(id));
            out.insert("from".to_string(), Value::String(from_key));
            out.insert("to".to_string(), Value::String(to_key));
            out.insert("cardinality".to_string(), Value::String(cardinality));
            insert_opt_str(&mut out, "label", label);
            relations.push(Value::Object(out));
        }
    }

    // Auto-create relations for FKs not explicitly listed
    for (src_t, src_c, dst_t, dst_c) in fk_links {
        let from_key = format!("{src_t}.{src_c}");
        let to_key = format!("{dst_t}.{dst_c}");
        if existing_pairs.contains(&(from_key.clone(), to_key.clone())) {
            continue;
        }
        let card = infer_erd_cardinality(&table_cols, &src_t, &src_c, &dst_t, &dst_c);
        existing_pairs.insert((from_key.clone(), to_key.clone()));
        relations.push(json!({
            "id": format!("{from_key}->{to_key}"),
            "from": from_key,
            "to": to_key,
            "cardinality": card,
        }));
    }

    Ok(json!({
        "tables": tables,
        "relations": relations,
    }))
}

fn infer_erd_cardinality(
    table_cols: &HashMap<String, HashMap<String, (bool, bool)>>,
    ft: &str,
    fc: &str,
    tt: &str,
    tc: &str,
) -> &'static str {
    let from_unique = table_cols
        .get(ft)
        .and_then(|m| m.get(fc))
        .is_some_and(|&(pk, u)| pk || u);
    let to_unique = table_cols
        .get(tt)
        .and_then(|m| m.get(tc))
        .is_some_and(|&(pk, u)| pk || u);
    match (from_unique, to_unique) {
        (true, true) => "1-1",
        (false, true) => "n-1",
        (true, false) => "1-n",
        (false, false) => "n-n",
    }
}

pub fn patch_erd(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current erd spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;
    let rm = p.get("remove").and_then(Value::as_object);
    let rm_tables: HashSet<String> = rm
        .and_then(|r| r.get("tables"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_rels: HashSet<String> = rm
        .and_then(|r| r.get("relations"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_cols: HashSet<String> = rm
        .and_then(|r| r.get("columns"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut tables: Vec<Value> = cur
        .get("tables")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|t| {
            t.get("id")
                .and_then(Value::as_str)
                .is_none_or(|id| !rm_tables.contains(id))
        })
        .map(|mut t| {
            let tid = t.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            if let Some(cols) = t.get_mut("columns").and_then(Value::as_array_mut) {
                cols.retain(|c| {
                    let cname = c.get("name").and_then(Value::as_str).unwrap_or("");
                    !rm_cols.contains(&format!("{tid}.{cname}"))
                });
                // Clear dangling FKs pointing to removed tables/columns
                for c in cols.iter_mut() {
                    if let Some(obj) = c.as_object_mut() {
                        let drop_fk = obj.get("fk").is_some_and(|fk| {
                            let ft = fk.get("table").and_then(Value::as_str).unwrap_or("");
                            let fc = fk.get("column").and_then(Value::as_str).unwrap_or("");
                            rm_tables.contains(ft) || rm_cols.contains(&format!("{ft}.{fc}"))
                        });
                        if drop_fk {
                            obj.remove("fk");
                        }
                    }
                }
            }
            t
        })
        .collect();

    if let Some(p_tables) = p.get("tables").and_then(Value::as_array) {
        for pt in p_tables {
            let Some(pt_obj) = pt.as_object() else {
                return Err("at /patch/tables: expected table object".to_string());
            };
            let id = req_str(pt_obj, "id", "/patch/tables/id")?;
            if let Some(ex) = tables
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(id.as_str()))
            {
                if let Some(t_obj) = ex.as_object_mut() {
                    for k in ["name", "ref", "x", "y", "color", "icon"] {
                        apply_nullable_field(t_obj, pt_obj, k);
                    }
                    if let Some(p_cols) = pt_obj.get("columns").and_then(Value::as_array) {
                        let cols = t_obj
                            .entry("columns".to_string())
                            .or_insert_with(|| Value::Array(Vec::new()));
                        if let Some(col_arr) = cols.as_array_mut() {
                            for pc in p_cols {
                                if let Some(cname) = pc.get("name").and_then(Value::as_str) {
                                    if let Some(ec) = col_arr.iter_mut().find(|c| {
                                        c.get("name").and_then(Value::as_str) == Some(cname)
                                    }) {
                                        if let (Some(et), Some(po)) =
                                            (ec.as_object_mut(), pc.as_object())
                                        {
                                            for k in
                                                ["type", "pk", "fk", "nullable", "unique", "note"]
                                            {
                                                apply_nullable_field(et, po, k);
                                            }
                                        }
                                        continue;
                                    }
                                }
                                col_arr.push(pc.clone());
                            }
                        }
                    }
                }
            } else {
                tables.push(pt.clone());
            }
        }
    }

    let mut relations: Vec<Value> = cur
        .get("relations")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|r| {
            let id = r.get("id").and_then(Value::as_str).unwrap_or("");
            let from = r.get("from").and_then(Value::as_str).unwrap_or("");
            let to = r.get("to").and_then(Value::as_str).unwrap_or("");
            let ft = from.split('.').next().unwrap_or("");
            let tt = to.split('.').next().unwrap_or("");
            !rm_rels.contains(id)
                && !rm_tables.contains(ft)
                && !rm_tables.contains(tt)
                && !rm_cols.contains(from)
                && !rm_cols.contains(to)
        })
        .collect();
    if let Some(p_rels) = p.get("relations").and_then(Value::as_array) {
        for pr in p_rels {
            relations.push(pr.clone());
        }
    }

    normalize_erd(
        &json!({ "tables": tables, "relations": relations }),
        workspace_root,
    )
}

pub fn summarize_erd(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let tables = spec
        .get("tables")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let rels = spec
        .get("relations")
        .and_then(Value::as_array)
        .map(Vec::len)
        .unwrap_or(0);
    let names: Vec<String> = tables
        .iter()
        .take(12)
        .map(|t| {
            let n = t.get("name").and_then(Value::as_str).unwrap_or("?");
            let c = t
                .get("columns")
                .and_then(Value::as_array)
                .map(Vec::len)
                .unwrap_or(0);
            format!("{n} ({c} cols)")
        })
        .collect();
    format!(
        "ERD \"{title}\" ({id}, v{version}): {} table(s), {rels} relation(s).\nTables: {}",
        tables.len(),
        names.join(", ")
    )
}

