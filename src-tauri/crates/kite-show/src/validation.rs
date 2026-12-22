//! Strict schema validator for Interactive Show Canvas views and all 15 core blocks.
//! Reports the first broken rule with its exact JSON pointer path and remediation hint.

use std::collections::HashSet;

use serde_json::{Map, Value};

pub const MAX_TABLE_ROWS: usize = 5_000;
pub const MAX_FLOW_NODES: usize = 60;
pub const MAX_STATS_ITEMS: usize = 8;
pub const MAX_DIFF_PATCH_CHARS: usize = 500_000;
pub const MAX_PROTOTYPE_HTML_BYTES: usize = 2 * 1024 * 1024;
pub const MIN_PROTOTYPE_DIMENSION: u64 = 100;
pub const MAX_PROTOTYPE_DIMENSION: u64 = 4096;

pub const CORE_BLOCK_TYPES: &[&str] = &[
    "markdown",
    "stats",
    "table",
    "chart",
    "flow",
    "sequence",
    "mermaid",
    "blueprint",
    "image",
    "compare",
    "diff",
    "log",
    "prototype",
    "choice",
    "confirm",
];

fn err_at(pointer: &str, msg: impl std::fmt::Display) -> String {
    format!("at {pointer}: {msg}")
}

pub fn is_valid_pane_slug(pane: &str) -> bool {
    let bytes = pane.as_bytes();
    if bytes.is_empty() || bytes.len() > 40 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|&b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

pub fn is_http_or_https_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let rest = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"));
    let Some(rest) = rest else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("");
    !host.is_empty()
}

pub fn is_absolute_local_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with("http://") || trimmed.starts_with("https://") {
        return false;
    }
    if trimmed.starts_with('/') || trimmed.starts_with("\\\\") {
        return true;
    }
    let bytes = trimmed.as_bytes();
    bytes.len() >= 3
        && bytes[0].is_ascii_alphabetic()
        && bytes[1] == b':'
        && (bytes[2] == b'\\' || bytes[2] == b'/')
}

fn require_non_empty_str<'a>(
    obj: &'a Map<String, Value>,
    key: &str,
    pointer: &str,
    hint: &str,
) -> Result<&'a str, String> {
    let Some(val) = obj.get(key) else {
        return Err(err_at(pointer, hint));
    };
    let Some(s) = val.as_str() else {
        return Err(err_at(pointer, format!("expected string; {hint}")));
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Err(err_at(pointer, format!("cannot be empty; {hint}")));
    }
    Ok(trimmed)
}

fn check_optional_str(
    obj: &Map<String, Value>,
    key: &str,
    pointer: &str,
) -> Result<Option<String>, String> {
    let Some(val) = obj.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    let Some(s) = val.as_str() else {
        return Err(err_at(pointer, "expected a string"));
    };
    Ok(Some(s.to_string()))
}

fn check_optional_bool(obj: &Map<String, Value>, key: &str, pointer: &str) -> Result<Option<bool>, String> {
    let Some(val) = obj.get(key) else {
        return Ok(None);
    };
    if val.is_null() {
        return Ok(None);
    }
    val.as_bool()
        .map(Some)
        .ok_or_else(|| err_at(pointer, "expected a boolean (true or false)"))
}

fn is_plain_cell_value(v: &Value) -> bool {
    match v {
        Value::Null | Value::Bool(_) | Value::String(_) => true,
        Value::Number(n) => n.as_f64().is_some_and(f64::is_finite),
        Value::Array(_) | Value::Object(_) => false,
    }
}

fn is_finite_number(v: &Value) -> bool {
    v.as_f64().is_some_and(f64::is_finite)
}

fn validate_stats_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let items_ptr = format!("{base}/items");
    let Some(items) = obj.get("items").and_then(Value::as_array) else {
        return Err(err_at(
            &items_ptr,
            "stats block requires an 'items' array with 1 to 8 KPI entries",
        ));
    };
    if items.is_empty() || items.len() > MAX_STATS_ITEMS {
        return Err(err_at(
            &items_ptr,
            format!("stats 'items' must contain 1..={MAX_STATS_ITEMS} items (got {})", items.len()),
        ));
    }
    for (j, item) in items.iter().enumerate() {
        let item_ptr = format!("{items_ptr}/{j}");
        let Some(item_obj) = item.as_object() else {
            return Err(err_at(&item_ptr, "each stat item must be an object {label, value, ...}"));
        };
        require_non_empty_str(
            item_obj,
            "label",
            &format!("{item_ptr}/label"),
            "provide a non-empty KPI label",
        )?;
        let val_ptr = format!("{item_ptr}/value");
        match item_obj.get("value") {
            Some(Value::String(s)) if !s.trim().is_empty() => {}
            Some(v) if is_finite_number(v) => {}
            _ => {
                return Err(err_at(
                    &val_ptr,
                    "provide a non-empty string or finite numeric 'value'",
                ));
            }
        }
        check_optional_str(item_obj, "note", &format!("{item_ptr}/note"))?;
        if let Some(delta) = item_obj.get("delta").filter(|v| !v.is_null()) {
            if !(delta.is_string() || is_finite_number(delta)) {
                return Err(err_at(
                    &format!("{item_ptr}/delta"),
                    "'delta' must be a string or finite number",
                ));
            }
        }
        check_optional_bool(item_obj, "good", &format!("{item_ptr}/good"))?;
        if let Some(spark) = item_obj.get("spark").filter(|v| !v.is_null()) {
            let spark_ptr = format!("{item_ptr}/spark");
            let Some(arr) = spark.as_array() else {
                return Err(err_at(&spark_ptr, "'spark' must be an array of finite numbers"));
            };
            if arr.is_empty() {
                return Err(err_at(&spark_ptr, "'spark' cannot be empty"));
            }
            for (k, pt) in arr.iter().enumerate() {
                if !is_finite_number(pt) {
                    return Err(err_at(
                        &format!("{spark_ptr}/{k}"),
                        "sparkline point must be a finite number",
                    ));
                }
            }
        }
    }
    Ok(())
}

fn validate_table_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let cols_ptr = format!("{base}/columns");
    let Some(cols) = obj.get("columns").and_then(Value::as_array) else {
        return Err(err_at(
            &cols_ptr,
            "table block requires a non-empty 'columns' array",
        ));
    };
    if cols.is_empty() {
        return Err(err_at(&cols_ptr, "table 'columns' cannot be empty"));
    }
    for (j, col) in cols.iter().enumerate() {
        let col_ptr = format!("{cols_ptr}/{j}");
        match col {
            Value::String(s) if !s.trim().is_empty() => {}
            Value::Object(cobj) => {
                let has_key = cobj
                    .get("key")
                    .or_else(|| cobj.get("label"))
                    .and_then(Value::as_str)
                    .is_some_and(|s| !s.trim().is_empty());
                if !has_key {
                    return Err(err_at(
                        &col_ptr,
                        "column object must include a non-empty 'key' or 'label' string",
                    ));
                }
            }
            _ => {
                return Err(err_at(
                    &col_ptr,
                    "column must be a non-empty string or {key, label} object",
                ));
            }
        }
    }

    let rows_ptr = format!("{base}/rows");
    let Some(rows) = obj.get("rows").and_then(Value::as_array) else {
        return Err(err_at(&rows_ptr, "table block requires a 'rows' array"));
    };
    if rows.len() > MAX_TABLE_ROWS {
        return Err(err_at(
            &rows_ptr,
            format!("table supports at most {MAX_TABLE_ROWS} rows (got {})", rows.len()),
        ));
    }
    for (r_idx, row) in rows.iter().enumerate() {
        let row_ptr = format!("{rows_ptr}/{r_idx}");
        match row {
            Value::Array(cells) => {
                for (c_idx, cell) in cells.iter().enumerate() {
                    if !is_plain_cell_value(cell) {
                        return Err(err_at(
                            &format!("{row_ptr}/{c_idx}"),
                            "table cell must be a plain value (string, number, boolean, or null)",
                        ));
                    }
                }
            }
            Value::Object(map) => {
                for (k, cell) in map {
                    if !is_plain_cell_value(cell) {
                        return Err(err_at(
                            &format!("{row_ptr}/{k}"),
                            "table cell must be a plain value (string, number, boolean, or null)",
                        ));
                    }
                }
            }
            _ => {
                return Err(err_at(
                    &row_ptr,
                    "table row must be an array of plain cells or an object of plain values",
                ));
            }
        }
    }
    Ok(())
}

fn validate_numeric_y_array(arr: &[Value], ptr: &str) -> Result<(), String> {
    if arr.is_empty() {
        return Err(err_at(ptr, "chart Y series cannot be empty"));
    }
    for (i, val) in arr.iter().enumerate() {
        if !is_finite_number(val) {
            return Err(err_at(
                &format!("{ptr}/{i}"),
                "chart Y value must be a finite number",
            ));
        }
    }
    Ok(())
}

fn validate_chart_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let kind = require_non_empty_str(
        obj,
        "kind",
        &format!("{base}/kind"),
        "chart 'kind' must be one of: line, area, bar, donut",
    )?;
    if !matches!(kind, "line" | "area" | "bar" | "donut") {
        return Err(err_at(
            &format!("{base}/kind"),
            format!("unsupported chart kind '{kind}'; expected line, area, bar, or donut"),
        ));
    }

    let horizontal = check_optional_bool(obj, "horizontal", &format!("{base}/horizontal"))?;
    check_optional_bool(obj, "stacked", &format!("{base}/stacked"))?;
    check_optional_bool(obj, "percent", &format!("{base}/percent"))?;
    if obj.contains_key("show_values") {
        check_optional_bool(obj, "show_values", &format!("{base}/show_values"))?;
    }
    if obj.contains_key("showValues") {
        check_optional_bool(obj, "showValues", &format!("{base}/showValues"))?;
    }
    if horizontal == Some(true) && kind != "bar" {
        return Err(err_at(
            &format!("{base}/horizontal"),
            format!("'horizontal: true' is only valid when chart kind is 'bar' (got '{kind}')"),
        ));
    }
    check_optional_str(obj, "unit", &format!("{base}/unit"))?;

    // Mode 1: Tabular columns + rows (tuple rows or object rows), matching MCP schema
    if let Some(rows_val) = obj.get("rows").filter(|v| !v.is_null()) {
        let rows_ptr = format!("{base}/rows");
        let Some(rows) = rows_val.as_array() else {
            return Err(err_at(&rows_ptr, "chart 'rows' must be an array"));
        };
        if rows.len() > MAX_TABLE_ROWS {
            return Err(err_at(
                &rows_ptr,
                format!("chart 'rows' exceeds limit of {MAX_TABLE_ROWS} rows"),
            ));
        }

        if let Some(cols_val) = obj.get("columns").filter(|v| !v.is_null()) {
            let cols_ptr = format!("{base}/columns");
            let Some(cols_arr) = cols_val.as_array() else {
                return Err(err_at(&cols_ptr, "chart 'columns' must be a non-empty array of strings"));
            };
            let cols: Vec<&str> = cols_arr
                .iter()
                .filter_map(|c| c.as_str().map(str::trim).filter(|s| !s.is_empty()))
                .collect();
            if cols.is_empty() || cols.len() != cols_arr.len() {
                return Err(err_at(&cols_ptr, "chart 'columns' must be non-empty strings"));
            }
            for (r_idx, row) in rows.iter().enumerate() {
                let Some(cells) = row.as_array() else {
                    return Err(err_at(
                        &format!("{rows_ptr}/{r_idx}"),
                        format!("each chart row must be an array of {} plain values", cols.len()),
                    ));
                };
                if cells.len() != cols.len() || !cells.iter().all(is_plain_cell_value) {
                    return Err(err_at(
                        &format!("{rows_ptr}/{r_idx}"),
                        format!("each chart row must have {} plain values", cols.len()),
                    ));
                }
            }
            let x_col = if let Some(x_val) = obj.get("x").filter(|v| !v.is_null()) {
                let Some(xs) = x_val.as_str() else {
                    return Err(err_at(&format!("{base}/x"), "chart 'x' must name one of the columns"));
                };
                if !cols.contains(&xs) {
                    return Err(err_at(
                        &format!("{base}/x"),
                        format!("'{xs}' is not one of the columns"),
                    ));
                }
                xs
            } else {
                cols[0]
            };
            let y_cols: Vec<&str> = match obj.get("y").filter(|v| !v.is_null()) {
                None => cols.iter().copied().filter(|c| *c != x_col).collect(),
                Some(Value::String(s)) => vec![s.as_str()],
                Some(Value::Array(arr)) if !arr.is_empty() => {
                    let mut out = Vec::with_capacity(arr.len());
                    for (yi, item) in arr.iter().enumerate() {
                        let Some(s) = item.as_str() else {
                            return Err(err_at(&format!("{base}/y/{yi}"), "expected column name string"));
                        };
                        out.push(s);
                    }
                    out
                }
                Some(_) => {
                    return Err(err_at(&format!("{base}/y"), "chart 'y' must be a column name or non-empty list of column names"));
                }
            };
            if y_cols.is_empty() {
                return Err(err_at(&format!("{base}/y"), "chart requires at least one numeric Y column"));
            }
            for y_col in &y_cols {
                let Some(col_idx) = cols.iter().position(|c| c == y_col) else {
                    return Err(err_at(
                        &format!("{base}/y"),
                        format!("'{y_col}' is not one of the columns"),
                    ));
                };
                for (r_idx, row) in rows.iter().enumerate() {
                    if let Some(cell) = row.as_array().and_then(|r| r.get(col_idx)) {
                        if !cell.is_null() && !is_finite_number(cell) {
                            return Err(err_at(
                                &format!("{rows_ptr}/{r_idx}/{col_idx}"),
                                format!("column '{y_col}' holds non-numeric values"),
                            ));
                        }
                    }
                }
            }
            return Ok(());
        }

        // Object rows format: [{ xKey: ..., yKey: ... }]
        let x_col = require_non_empty_str(
            obj,
            "x",
            &format!("{base}/x"),
            "object-row charts require 'x' column name",
        )?;
        let _ = x_col;
        let y_cols: Vec<&str> = match obj.get("y").filter(|v| !v.is_null()) {
            Some(Value::String(s)) if !s.trim().is_empty() => vec![s.as_str()],
            Some(Value::Array(arr)) if !arr.is_empty() => {
                let mut out = Vec::with_capacity(arr.len());
                for (yi, item) in arr.iter().enumerate() {
                    let Some(s) = item.as_str().filter(|s| !s.trim().is_empty()) else {
                        return Err(err_at(&format!("{base}/y/{yi}"), "expected non-empty Y column name"));
                    };
                    out.push(s);
                }
                out
            }
            _ => {
                return Err(err_at(&format!("{base}/y"), "object-row charts require 'y' column name(s)"));
            }
        };
        for (r_idx, row) in rows.iter().enumerate() {
            let Some(robj) = row.as_object() else {
                return Err(err_at(&format!("{rows_ptr}/{r_idx}"), "expected row object"));
            };
            for y_col in &y_cols {
                if let Some(val) = robj.get(*y_col) {
                    if !val.is_null() && !is_finite_number(val) {
                        return Err(err_at(
                            &format!("{rows_ptr}/{r_idx}/{y_col}"),
                            format!("column '{y_col}' holds non-numeric values"),
                        ));
                    }
                }
            }
        }
        return Ok(());
    }

    // Mode 2: Parallel x/y arrays
    if let Some(x_val) = obj.get("x").filter(|v| !v.is_null()) {
        let x_ptr = format!("{base}/x");
        let Some(x_arr) = x_val.as_array() else {
            return Err(err_at(&x_ptr, "chart 'x' must be an array of labels or numbers"));
        };
        for (j, item) in x_arr.iter().enumerate() {
            if !(item.is_string() || is_finite_number(item)) {
                return Err(err_at(
                    &format!("{x_ptr}/{j}"),
                    "chart 'x' entry must be a string or finite number",
                ));
            }
        }
    }

    let y_ptr = format!("{base}/y");
    let Some(y_val) = obj.get("y") else {
        return Err(err_at(
            &y_ptr,
            "chart block requires 'y' (array of numbers or series objects {name?, values|data})",
        ));
    };
    let Some(y_arr) = y_val.as_array() else {
        return Err(err_at(
            &y_ptr,
            "chart 'y' must be an array of numbers or series definitions",
        ));
    };
    if y_arr.is_empty() {
        return Err(err_at(&y_ptr, "chart 'y' cannot be empty"));
    }

    let first = &y_arr[0];
    if is_finite_number(first) {
        validate_numeric_y_array(y_arr, &y_ptr)?;
    } else if first.is_array() {
        for (s_idx, series) in y_arr.iter().enumerate() {
            let s_ptr = format!("{y_ptr}/{s_idx}");
            let Some(vals) = series.as_array() else {
                return Err(err_at(&s_ptr, "expected an array of numeric Y values"));
            };
            validate_numeric_y_array(vals, &s_ptr)?;
        }
    } else if first.is_object() {
        for (s_idx, series) in y_arr.iter().enumerate() {
            let s_ptr = format!("{y_ptr}/{s_idx}");
            let Some(s_obj) = series.as_object() else {
                return Err(err_at(&s_ptr, "expected a series object {name?, values|data}"));
            };
            let vals_key = if s_obj.contains_key("values") {
                "values"
            } else {
                "data"
            };
            let vals_ptr = format!("{s_ptr}/{vals_key}");
            let Some(vals) = s_obj.get(vals_key).and_then(Value::as_array) else {
                return Err(err_at(
                    &vals_ptr,
                    "series object requires a numeric 'values' or 'data' array",
                ));
            };
            validate_numeric_y_array(vals, &vals_ptr)?;
        }
    } else {
        return Err(err_at(
            &format!("{y_ptr}/0"),
            "chart Y value must be a finite number, number array, or series object",
        ));
    }

    Ok(())
}

fn validate_flow_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    if let Some(dir) = check_optional_str(obj, "direction", &format!("{base}/direction"))? {
        if !matches!(dir.trim(), "down" | "right") {
            return Err(err_at(
                &format!("{base}/direction"),
                format!("invalid flow direction '{dir}'; expected 'down' or 'right'"),
            ));
        }
    }
    let nodes_ptr = format!("{base}/nodes");
    let Some(nodes) = obj.get("nodes").and_then(Value::as_array) else {
        return Err(err_at(
            &nodes_ptr,
            "flow block requires a 'nodes' array (1..=60 nodes)",
        ));
    };
    if nodes.is_empty() || nodes.len() > MAX_FLOW_NODES {
        return Err(err_at(
            &nodes_ptr,
            format!(
                "flow 'nodes' must contain 1..={MAX_FLOW_NODES} nodes (got {})",
                nodes.len()
            ),
        ));
    }
    let mut seen_ids = HashSet::new();
    for (j, node) in nodes.iter().enumerate() {
        let n_ptr = format!("{nodes_ptr}/{j}");
        let Some(n_obj) = node.as_object() else {
            return Err(err_at(&n_ptr, "flow node must be an object {id, label, kind?}"));
        };
        let id = require_non_empty_str(
            n_obj,
            "id",
            &format!("{n_ptr}/id"),
            "each flow node requires a unique non-empty 'id'",
        )?;
        if !seen_ids.insert(id.to_string()) {
            return Err(err_at(
                &format!("{n_ptr}/id"),
                format!("duplicate flow node id '{id}'; node ids must be unique"),
            ));
        }
        require_non_empty_str(
            n_obj,
            "label",
            &format!("{n_ptr}/label"),
            "each flow node requires a non-empty 'label'",
        )?;
        if let Some(kind) = check_optional_str(n_obj, "kind", &format!("{n_ptr}/kind"))? {
            if !matches!(kind.trim(), "box" | "round" | "decision") {
                return Err(err_at(
                    &format!("{n_ptr}/kind"),
                    format!("invalid node kind '{kind}'; expected box, round, or decision"),
                ));
            }
        }
    }

    if let Some(edges_val) = obj.get("edges").filter(|v| !v.is_null()) {
        let edges_ptr = format!("{base}/edges");
        let Some(edges) = edges_val.as_array() else {
            return Err(err_at(&edges_ptr, "flow 'edges' must be an array"));
        };
        for (j, edge) in edges.iter().enumerate() {
            let e_ptr = format!("{edges_ptr}/{j}");
            let Some(e_obj) = edge.as_object() else {
                return Err(err_at(&e_ptr, "flow edge must be an object {from, to, label?}"));
            };
            let from = require_non_empty_str(
                e_obj,
                "from",
                &format!("{e_ptr}/from"),
                "flow edge requires a source node id 'from'",
            )?;
            if !seen_ids.contains(from) {
                return Err(err_at(
                    &format!("{e_ptr}/from"),
                    format!("edge 'from' references unknown node id '{from}'"),
                ));
            }
            let to = require_non_empty_str(
                e_obj,
                "to",
                &format!("{e_ptr}/to"),
                "flow edge requires a target node id 'to'",
            )?;
            if !seen_ids.contains(to) {
                return Err(err_at(
                    &format!("{e_ptr}/to"),
                    format!("edge 'to' references unknown node id '{to}'"),
                ));
            }
            check_optional_str(e_obj, "label", &format!("{e_ptr}/label"))?;
        }
    }
    Ok(())
}

fn validate_sequence_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    if let Some(actors_val) = obj.get("actors").filter(|v| !v.is_null()) {
        let actors_ptr = format!("{base}/actors");
        let Some(actors) = actors_val.as_array() else {
            return Err(err_at(&actors_ptr, "sequence 'actors' must be an array"));
        };
        for (j, actor) in actors.iter().enumerate() {
            let a_ptr = format!("{actors_ptr}/{j}");
            match actor {
                Value::String(s) if !s.trim().is_empty() => {}
                Value::Object(a_obj) => {
                    let ok = a_obj
                        .get("id")
                        .or_else(|| a_obj.get("label"))
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                    if !ok {
                        return Err(err_at(
                            &a_ptr,
                            "sequence actor object requires a non-empty 'id' or 'label'",
                        ));
                    }
                }
                _ => {
                    return Err(err_at(
                        &a_ptr,
                        "sequence actor must be a non-empty string or {id, label} object",
                    ));
                }
            }
        }
    }

    let msgs_ptr = format!("{base}/messages");
    let Some(messages) = obj.get("messages").and_then(Value::as_array) else {
        return Err(err_at(
            &msgs_ptr,
            "sequence block requires a non-empty 'messages' array",
        ));
    };
    if messages.is_empty() {
        return Err(err_at(&msgs_ptr, "sequence 'messages' cannot be empty"));
    }
    for (j, msg) in messages.iter().enumerate() {
        let m_ptr = format!("{msgs_ptr}/{j}");
        let Some(m_obj) = msg.as_object() else {
            return Err(err_at(
                &m_ptr,
                "sequence message must be {from, to, label?, reply?} or {note, over}",
            ));
        };
        if m_obj.contains_key("note") {
            require_non_empty_str(
                m_obj,
                "note",
                &format!("{m_ptr}/note"),
                "sequence note requires non-empty 'note' text",
            )?;
            let over_ptr = format!("{m_ptr}/over");
            match m_obj.get("over") {
                Some(Value::String(s)) if !s.trim().is_empty() => {}
                Some(Value::Array(arr))
                    if !arr.is_empty()
                        && arr.iter().all(|v| v.as_str().is_some_and(|s| !s.trim().is_empty())) => {}
                _ => {
                    return Err(err_at(
                        &over_ptr,
                        "sequence note requires 'over' as an actor name or non-empty array of actor names",
                    ));
                }
            }
        } else {
            require_non_empty_str(
                m_obj,
                "from",
                &format!("{m_ptr}/from"),
                "sequence message requires 'from' actor",
            )?;
            require_non_empty_str(
                m_obj,
                "to",
                &format!("{m_ptr}/to"),
                "sequence message requires 'to' actor",
            )?;
            check_optional_str(m_obj, "label", &format!("{m_ptr}/label"))?;
            check_optional_bool(m_obj, "reply", &format!("{m_ptr}/reply"))?;
        }
    }
    Ok(())
}

pub fn has_valid_blueprint_header(text: &str) -> bool {
    let mut s = text.trim_start_matches('\u{feff}');
    // Strip optional leading YAML frontmatter `--- ... ---`
    if let Some(after_open) = s.strip_prefix("---\r\n").or_else(|| s.strip_prefix("---\n")) {
        if let Some(close_idx) = after_open.find("\n---") {
            let after_close = &after_open[close_idx + "\n---".len()..];
            s = after_close.trim_start_matches(['\r', '\n']);
        }
    }
    for line in s.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("%%") {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        return lower == "flowchart"
            || lower.starts_with("flowchart ")
            || lower.starts_with("flowchart\t")
            || lower == "graph"
            || lower.starts_with("graph ")
            || lower.starts_with("graph\t");
    }
    false
}

fn validate_image_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let path_opt = check_optional_str(obj, "path", &format!("{base}/path"))?
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let url_opt = check_optional_str(obj, "url", &format!("{base}/url"))?
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    match (path_opt, url_opt) {
        (Some(_), Some(_)) => {
            return Err(err_at(
                &base,
                "image block must specify either 'path' or 'url', not both",
            ));
        }
        (None, None) => {
            return Err(err_at(
                &base,
                "image block requires either an absolute 'path' or an http(s) 'url'",
            ));
        }
        (Some(p), None) => {
            if !is_absolute_local_path(&p) {
                return Err(err_at(
                    &format!("{base}/path"),
                    format!("image 'path' must be an absolute path (got '{p}')"),
                ));
            }
        }
        (None, Some(u)) => {
            if !is_http_or_https_url(&u) {
                return Err(err_at(
                    &format!("{base}/url"),
                    format!("image 'url' must start with http:// or https:// (got '{u}')"),
                ));
            }
        }
    }
    if let Some(width_val) = obj.get("width").filter(|v| !v.is_null()) {
        let Some(w) = width_val.as_f64() else {
            return Err(err_at(&format!("{base}/width"), "image 'width' must be a number >= 1"));
        };
        if !w.is_finite() || w < 1.0 {
            return Err(err_at(&format!("{base}/width"), "image 'width' must be >= 1"));
        }
    }
    Ok(())
}

fn validate_compare_endpoint(raw: &str, pointer: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if is_http_or_https_url(trimmed) || is_absolute_local_path(trimmed) {
        Ok(())
    } else {
        Err(err_at(
            pointer,
            format!("compare endpoint must be an absolute file path or http(s) URL (got '{trimmed}')"),
        ))
    }
}

fn validate_compare_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let before = require_non_empty_str(
        obj,
        "before",
        &format!("{base}/before"),
        "compare requires 'before' as an absolute path or http(s) URL",
    )?;
    validate_compare_endpoint(before, &format!("{base}/before"))?;
    let after = require_non_empty_str(
        obj,
        "after",
        &format!("{base}/after"),
        "compare requires 'after' as an absolute path or http(s) URL",
    )?;
    validate_compare_endpoint(after, &format!("{base}/after"))?;
    Ok(())
}

fn is_valid_git_ref(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 200 || trimmed.starts_with('-') {
        return false;
    }
    !trimmed.chars().any(|c| {
        c.is_whitespace() || c.is_control() || matches!(c, ';' | '|' | '&' | '$' | '`' | '\0')
    }) && !trimmed.contains("@{")
}

fn validate_diff_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let patch_opt = check_optional_str(obj, "patch", &format!("{base}/patch"))?
        .filter(|s| !s.is_empty());
    let repo_opt = check_optional_str(obj, "repo", &format!("{base}/repo"))?
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    match (patch_opt, repo_opt) {
        (Some(_), Some(_)) => {
            return Err(err_at(
                &base,
                "diff block must specify either 'patch' or 'repo', not both",
            ));
        }
        (None, None) => {
            return Err(err_at(
                &base,
                "diff block requires either a unified 'patch' string or an absolute 'repo' path",
            ));
        }
        (Some(patch), None) => {
            if patch.chars().count() > MAX_DIFF_PATCH_CHARS {
                return Err(err_at(
                    &format!("{base}/patch"),
                    format!("diff 'patch' exceeds maximum of {MAX_DIFF_PATCH_CHARS} characters"),
                ));
            }
        }
        (None, Some(repo)) => {
            if !is_absolute_local_path(&repo) {
                return Err(err_at(
                    &format!("{base}/repo"),
                    format!("diff 'repo' must be an absolute path (got '{repo}')"),
                ));
            }
        }
    }
    if let Some(git_base) = check_optional_str(obj, "base", &format!("{base}/base"))? {
        if !git_base.trim().is_empty() && !is_valid_git_ref(&git_base) {
            return Err(err_at(
                &format!("{base}/base"),
                format!("invalid git ref '{git_base}' for diff 'base'"),
            ));
        }
    }
    Ok(())
}

fn validate_log_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    require_non_empty_str(
        obj,
        "command",
        &format!("{base}/command"),
        "log block requires a non-empty shell 'command'",
    )?;
    if let Some(every_val) = obj.get("every").filter(|v| !v.is_null()) {
        let Some(every) = every_val.as_u64() else {
            return Err(err_at(&format!("{base}/every"), "log 'every' must be an integer >= 1"));
        };
        if every < 1 {
            return Err(err_at(&format!("{base}/every"), "log 'every' must be >= 1 second"));
        }
    }
    if let Some(lines_val) = obj.get("lines").filter(|v| !v.is_null()) {
        let Some(lines) = lines_val.as_u64() else {
            return Err(err_at(&format!("{base}/lines"), "log 'lines' must be an integer >= 1"));
        };
        if lines < 1 {
            return Err(err_at(&format!("{base}/lines"), "log 'lines' must be >= 1"));
        }
    }
    Ok(())
}

fn validate_choice_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let opts_ptr = format!("{base}/options");
    let Some(options) = obj.get("options").and_then(Value::as_array) else {
        return Err(err_at(
            &opts_ptr,
            "choice block requires an 'options' array with at least 2 options",
        ));
    };
    if options.len() < 2 {
        return Err(err_at(
            &opts_ptr,
            format!("choice 'options' must contain at least 2 options (got {})", options.len()),
        ));
    }
    for (j, opt) in options.iter().enumerate() {
        let o_ptr = format!("{opts_ptr}/{j}");
        let Some(o_obj) = opt.as_object() else {
            return Err(err_at(
                &o_ptr,
                "each choice option must be an object {label, preview?}",
            ));
        };
        require_non_empty_str(
            o_obj,
            "label",
            &format!("{o_ptr}/label"),
            "each choice option requires a non-empty 'label' string",
        )?;
        check_optional_str(o_obj, "preview", &format!("{o_ptr}/preview"))?;
    }
    Ok(())
}

fn validate_confirm_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    require_non_empty_str(
        obj,
        "summary",
        &format!("{base}/summary"),
        "confirm block requires a non-empty 'summary' string",
    )?;
    Ok(())
}

fn has_parent_traversal(raw: &str) -> bool {
    raw.split(['/', '\\']).any(|seg| seg == "..")
}

fn has_html_extension(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    lower.ends_with(".html") || lower.ends_with(".htm")
}

fn has_image_extension(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".avif"]
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn validate_prototype_html_path(raw: &str, pointer: &str) -> Result<(), String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(err_at(pointer, "prototype HTML path cannot be empty"));
    }
    if has_parent_traversal(trimmed) {
        return Err(err_at(
            pointer,
            "prototype HTML path must not contain '..' path segments",
        ));
    }
    if !is_absolute_local_path(trimmed) {
        return Err(err_at(
            pointer,
            format!("prototype HTML path must be an absolute path (got '{trimmed}')"),
        ));
    }
    if !has_html_extension(trimmed) {
        return Err(err_at(
            pointer,
            format!("prototype HTML path must end in .html or .htm (got '{trimmed}')"),
        ));
    }
    Ok(())
}

fn validate_prototype_block(obj: &Map<String, Value>, idx: usize) -> Result<(), String> {
    let base = format!("/blocks/{idx}");
    let html_opt = check_optional_str(obj, "html", &format!("{base}/html"))?;
    let html_path_opt = check_optional_str(obj, "htmlPath", &format!("{base}/htmlPath"))?;
    let path_opt = check_optional_str(obj, "path", &format!("{base}/path"))?;

    let mut has_source = false;

    if let Some(ref html) = html_opt {
        if html.trim().is_empty() {
            return Err(err_at(
                &format!("{base}/html"),
                "prototype 'html' cannot be empty when provided",
            ));
        }
        if html.len() > MAX_PROTOTYPE_HTML_BYTES {
            return Err(err_at(
                &format!("{base}/html"),
                format!(
                    "prototype 'html' exceeds maximum of {MAX_PROTOTYPE_HTML_BYTES} bytes (got {} bytes)",
                    html.len()
                ),
            ));
        }
        has_source = true;
    }

    if let Some(ref hp) = html_path_opt {
        validate_prototype_html_path(hp, &format!("{base}/htmlPath"))?;
        has_source = true;
    }

    if let Some(ref p) = path_opt {
        validate_prototype_html_path(p, &format!("{base}/path"))?;
        has_source = true;
    }

    if !has_source {
        return Err(err_at(
            &base,
            "prototype block requires either non-empty 'html' (<= 2 MiB) or an absolute 'htmlPath'/'path' ending in .html/.htm",
        ));
    }

    if let Some(sp) = check_optional_str(obj, "screenshotPath", &format!("{base}/screenshotPath"))? {
        let trimmed = sp.trim();
        if trimmed.is_empty() {
            return Err(err_at(
                &format!("{base}/screenshotPath"),
                "prototype 'screenshotPath' cannot be empty when provided",
            ));
        }
        if has_parent_traversal(trimmed) {
            return Err(err_at(
                &format!("{base}/screenshotPath"),
                "prototype 'screenshotPath' must not contain '..' path segments",
            ));
        }
        if !is_absolute_local_path(trimmed) {
            return Err(err_at(
                &format!("{base}/screenshotPath"),
                format!("prototype 'screenshotPath' must be an absolute path (got '{trimmed}')"),
            ));
        }
        if !has_image_extension(trimmed) {
            return Err(err_at(
                &format!("{base}/screenshotPath"),
                format!("prototype 'screenshotPath' must be a valid image file (.png, .jpg, .jpeg, .gif, .webp, .svg, .avif); got '{trimmed}'"),
            ));
        }
    }

    if let Some(su) = check_optional_str(obj, "screenshotUrl", &format!("{base}/screenshotUrl"))? {
        let trimmed = su.trim();
        if trimmed.is_empty() {
            return Err(err_at(
                &format!("{base}/screenshotUrl"),
                "prototype 'screenshotUrl' cannot be empty when provided",
            ));
        }
        if !is_http_or_https_url(trimmed) {
            return Err(err_at(
                &format!("{base}/screenshotUrl"),
                format!("prototype 'screenshotUrl' must start with http:// or https:// (got '{trimmed}')"),
            ));
        }
    }

    if let Some(vp) = check_optional_str(obj, "viewport", &format!("{base}/viewport"))? {
        let lower = vp.trim().to_ascii_lowercase();
        if !matches!(lower.as_str(), "desktop" | "tablet" | "mobile") {
            return Err(err_at(
                &format!("{base}/viewport"),
                format!("invalid viewport '{vp}'; expected one of: desktop, tablet, mobile"),
            ));
        }
    }

    for dim_key in ["width", "height"] {
        if let Some(val) = obj.get(dim_key).filter(|v| !v.is_null()) {
            let ptr = format!("{base}/{dim_key}");
            let Some(n) = val.as_u64() else {
                return Err(err_at(
                    &ptr,
                    format!("prototype '{dim_key}' must be an integer between {MIN_PROTOTYPE_DIMENSION} and {MAX_PROTOTYPE_DIMENSION}"),
                ));
            };
            if !(MIN_PROTOTYPE_DIMENSION..=MAX_PROTOTYPE_DIMENSION).contains(&n) {
                return Err(err_at(
                    &ptr,
                    format!("prototype '{dim_key}' must be between {MIN_PROTOTYPE_DIMENSION} and {MAX_PROTOTYPE_DIMENSION} (got {n})"),
                ));
            }
        }
    }

    for str_key in ["caption", "source", "projectId", "screenId", "variantLabel"] {
        check_optional_str(obj, str_key, &format!("{base}/{str_key}"))?;
    }
    check_optional_bool(obj, "allowExternalAssets", &format!("{base}/allowExternalAssets"))?;

    Ok(())
}

/// Strictly validates a Show Canvas view payload, returning `Ok(())` or an actionable
/// error prefixed with the exact JSON pointer of the first broken rule.
pub fn validate_view_input(input: &Value) -> Result<(), String> {
    if super::surface::is_unified_surface_payload(input) { return super::surface::events::validate_surface_input(input); }
    let Some(root) = input.as_object() else {
        return Err(err_at("/", "view input must be a JSON object with pane, title, and blocks"));
    };

    let pane = require_non_empty_str(root, "pane", "/pane", "provide a lowercase slug matching ^[a-z0-9][a-z0-9-]{0,39}$")?;
    if !is_valid_pane_slug(pane) {
        return Err(err_at("/pane", format!("invalid pane slug '{pane}'; expected lowercase alphanumeric/hyphen slug matching ^[a-z0-9][a-z0-9-]{{0,39}}$")));
    }

    let title = require_non_empty_str(
        root,
        "title",
        "/title",
        "provide a non-empty view title",
    )?;
    if title.chars().count() > 200 {
        return Err(err_at("/title", "title must be at most 200 characters"));
    }

    if let Some(placement) = check_optional_str(root, "placement", "/placement")? {
        if !matches!(
            placement.trim().to_ascii_lowercase().as_str(),
            "inline" | "right" | "down" | "zoomed" | "browser"
        ) {
            return Err(err_at(
                "/placement",
                format!(
                    "invalid placement '{placement}'; expected one of: inline, right, down, zoomed, browser"
                ),
            ));
        }
    }

    if let Some(url) = check_optional_str(root, "url", "/url")? {
        if !url.trim().is_empty() && !is_http_or_https_url(&url) {
            return Err(err_at(
                "/url",
                format!("url must start with http:// or https:// (got '{url}')"),
            ));
        }
    }

    if let Some(cwd) = check_optional_str(root, "cwd", "/cwd")? {
        if cwd.trim().is_empty() {
            return Err(err_at("/cwd", "cwd cannot be blank when provided"));
        }
    }

    if let Some(tid_val) = root.get("thread_id").or_else(|| root.get("threadId")) {
        if !tid_val.is_null() && !tid_val.is_string() {
            return Err(err_at("/thread_id", "expected a string thread identifier"));
        }
    }

    let Some(blocks) = root.get("blocks").and_then(Value::as_array) else {
        return Err(err_at(
            "/blocks",
            "view requires a non-empty 'blocks' array",
        ));
    };
    if blocks.is_empty() {
        return Err(err_at(
            "/blocks",
            "'blocks' must contain at least one block",
        ));
    }

    let mut blueprint_count = 0usize;
    for (idx, block) in blocks.iter().enumerate() {
        let block_ptr = format!("/blocks/{idx}");
        let Some(b_obj) = block.as_object() else {
            return Err(err_at(&block_ptr, "each block must be a JSON object with a 'type' field"));
        };
        let block_type = require_non_empty_str(
            b_obj,
            "type",
            &format!("{block_ptr}/type"),
            &format!("specify one of: {}", CORE_BLOCK_TYPES.join(", ")),
        )?;

        match block_type {
            "markdown" => {
                require_non_empty_str(
                    b_obj,
                    "text",
                    &format!("{block_ptr}/text"),
                    "markdown block requires non-empty 'text'",
                )?;
            }
            "stats" => validate_stats_block(b_obj, idx)?,
            "table" => validate_table_block(b_obj, idx)?,
            "chart" => validate_chart_block(b_obj, idx)?,
            "flow" => validate_flow_block(b_obj, idx)?,
            "sequence" => validate_sequence_block(b_obj, idx)?,
            "mermaid" => {
                require_non_empty_str(
                    b_obj,
                    "text",
                    &format!("{block_ptr}/text"),
                    "mermaid block requires non-empty 'text'",
                )?;
            }
            "blueprint" => {
                blueprint_count += 1;
                if blueprint_count > 1 {
                    return Err(err_at(
                        &block_ptr,
                        "only 1 blueprint block is allowed per view; place additional blueprints in another pane",
                    ));
                }
                let text = require_non_empty_str(
                    b_obj,
                    "text",
                    &format!("{block_ptr}/text"),
                    "blueprint block requires Mermaid flowchart/graph 'text'",
                )?;
                if !has_valid_blueprint_header(text) {
                    return Err(err_at(
                        &format!("{block_ptr}/text"),
                        "blueprint 'text' must start with 'flowchart' or 'graph' (after optional --- frontmatter and %% comments)",
                    ));
                }
            }
            "image" => validate_image_block(b_obj, idx)?,
            "compare" => validate_compare_block(b_obj, idx)?,
            "diff" => validate_diff_block(b_obj, idx)?,
            "log" => validate_log_block(b_obj, idx)?,
            "prototype" => validate_prototype_block(b_obj, idx)?,
            "choice" => validate_choice_block(b_obj, idx)?,
            "confirm" => validate_confirm_block(b_obj, idx)?,
            other => {
                return Err(err_at(
                    &format!("{block_ptr}/type"),
                    format!(
                        "unknown block type '{other}'; expected one of: {}",
                        CORE_BLOCK_TYPES.join(", ")
                    ),
                ));
            }
        }
    }

    Ok(())
}
