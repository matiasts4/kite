//! Persistent SQLite FTS5 full-text search index for chat threads and messages.

use rusqlite::{params, types::Value as SqlValue, Connection, Transaction};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub const FTS_SCHEMA_SQL: &str = "
CREATE VIRTUAL TABLE IF NOT EXISTS thread_search_fts USING fts5(
    thread_id UNINDEXED,
    workspace_id UNINDEXED,
    profile_id UNINDEXED,
    archived UNINDEXED,
    updated_at_unix_ms UNINDEXED,
    title,
    provider_model,
    body,
    tokenize = 'unicode61 remove_diacritics 2'
);
CREATE TABLE IF NOT EXISTS thread_search_fts_map (thread_id TEXT PRIMARY KEY, fts_rowid INTEGER NOT NULL);
";

const FTS_BACKFILL_STATE_KEY: &str = "thread_search_fts_v1";
const SNIPPET_MAX_CHARS: usize = 120;
const SNIPPET_LEAD_CHARS: usize = 40;

#[derive(Debug, Clone)]
pub struct ThreadSearchRequest {
    pub query: String,
    pub workspace_id: Option<String>,
    pub profile_id: Option<String>,
    pub include_archived: bool,
    pub limit: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ThreadSearchHit {
    pub thread_id: String,
    pub title: String,
    pub match_source: String,
    pub snippet: Option<String>,
    pub matched_item_id: Option<String>,
    pub matched_item_role: Option<String>,
    pub rank: f64,
}

#[derive(Debug, Clone)]
struct RamThreadMeta {
    title: String,
    provider_model: String,
    workspace_id: Option<String>,
    profile_id: Option<String>,
    archived: bool,
    updated_at_unix_ms: i64,
    is_stub: bool,
}

fn is_combining_mark(c: char) -> bool {
    matches!(
        c as u32,
        0x0300..=0x036F
            | 0x1AB0..=0x1AFF
            | 0x1DC0..=0x1DFF
            | 0x20D0..=0x20FF
            | 0xFE20..=0xFE2F
    )
}

fn fold_diacritic_char(c: char) -> char {
    match c {
        'á' | 'à' | 'â' | 'ä' | 'ã' | 'å' | 'ā' | 'ă' | 'ą' | 'Á' | 'À' | 'Â' | 'Ä' | 'Ã'
        | 'Å' | 'Ā' | 'Ă' | 'Ą' => 'a',
        'é' | 'è' | 'ê' | 'ë' | 'ē' | 'ĕ' | 'ė' | 'ę' | 'ě' | 'É' | 'È' | 'Ê' | 'Ë' | 'Ē'
        | 'Ĕ' | 'Ė' | 'Ę' | 'Ě' => 'e',
        'í' | 'ì' | 'î' | 'ï' | 'ĩ' | 'ī' | 'ĭ' | 'į' | 'ı' | 'Í' | 'Ì' | 'Î' | 'Ï' | 'Ĩ'
        | 'Ī' | 'Ĭ' | 'Į' | 'İ' => 'i',
        'ó' | 'ò' | 'ô' | 'ö' | 'õ' | 'ø' | 'ō' | 'ŏ' | 'ő' | 'Ó' | 'Ò' | 'Ô' | 'Ö' | 'Õ'
        | 'Ø' | 'Ō' | 'Ŏ' | 'Ő' => 'o',
        'ú' | 'ù' | 'û' | 'ü' | 'ũ' | 'ū' | 'ŭ' | 'ů' | 'ű' | 'ų' | 'Ú' | 'Ù' | 'Û' | 'Ü'
        | 'Ũ' | 'Ū' | 'Ŭ' | 'Ů' | 'Ű' | 'Ų' => 'u',
        'ñ' | 'ń' | 'ņ' | 'ň' | 'Ñ' | 'Ń' | 'Ņ' | 'Ň' => 'n',
        'ç' | 'ć' | 'ĉ' | 'ċ' | 'č' | 'Ç' | 'Ć' | 'Ĉ' | 'Ċ' | 'Č' => 'c',
        'ý' | 'ÿ' | 'ŷ' | 'Ý' | 'Ÿ' | 'Ŷ' => 'y',
        'ž' | 'ź' | 'ż' | 'Ž' | 'Ź' | 'Ż' => 'z',
        'ś' | 'ŝ' | 'ş' | 'š' | 'Ś' | 'Ŝ' | 'Ş' | 'Š' => 's',
        'ŕ' | 'ŗ' | 'ř' | 'Ŕ' | 'Ŗ' | 'Ř' => 'r',
        'ď' | 'đ' | 'Ď' | 'Đ' => 'd',
        'ť' | 'ţ' | 'ŧ' | 'Ť' | 'Ţ' | 'Ŧ' => 't',
        'ĺ' | 'ļ' | 'ľ' | 'ŀ' | 'ł' | 'Ĺ' | 'Ļ' | 'Ľ' | 'Ŀ' | 'Ł' => 'l',
        'ğ' | 'ĝ' | 'ġ' | 'ģ' | 'Ğ' | 'Ĝ' | 'Ġ' | 'Ģ' => 'g',
        'ĥ' | 'ħ' | 'Ĥ' | 'Ħ' => 'h',
        'ĵ' | 'Ĵ' => 'j',
        'ķ' | 'Ķ' => 'k',
        'ŵ' | 'Ŵ' => 'w',
        _ => c,
    }
}

pub(crate) fn fold_for_matching(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if is_combining_mark(ch) {
            continue;
        }
        let folded = fold_diacritic_char(ch);
        for lower in folded.to_lowercase() {
            out.push(lower);
        }
    }
    out
}

fn tokenize_raw(input: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut current = String::new();
    for ch in input.chars() {
        if is_combining_mark(ch) || ch.is_alphanumeric() {
            current.push(ch);
        } else if !current.is_empty() {
            tokens.push(std::mem::take(&mut current));
        }
    }
    if !current.is_empty() {
        tokens.push(current);
    }
    tokens
}

fn tokenize_folded(input: &str) -> Vec<String> {
    tokenize_raw(input)
        .into_iter()
        .map(|tok| fold_for_matching(&tok))
        .filter(|tok| !tok.is_empty())
        .collect()
}

fn token_matches_query(haystack_token: &str, query_token: &str) -> bool {
    if query_token.chars().count() >= 2 {
        haystack_token.starts_with(query_token)
    } else {
        haystack_token == query_token
    }
}

fn all_query_tokens_match(haystack: &str, query_tokens: &[String]) -> bool {
    if query_tokens.is_empty() {
        return false;
    }
    let words = tokenize_folded(haystack);
    query_tokens
        .iter()
        .all(|qt| words.iter().any(|w| token_matches_query(w, qt)))
}

fn is_thread_stub(thread: &Value) -> bool {
    thread.get("_kiteStub").and_then(Value::as_bool) == Some(true)
}

fn item_role(item: &Value) -> Option<&'static str> {
    if item.get("internalDispatch").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    let kind = item
        .get("kind")
        .or_else(|| item.get("role"))
        .and_then(Value::as_str)?;
    match kind {
        "user" => Some("user"),
        "assistant" => Some("assistant"),
        _ => None,
    }
}

fn extract_provider_model(thread: &Value) -> String {
    let provider = thread
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let model = thread
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    match (provider.is_empty(), model.is_empty()) {
        (false, false) => format!("{provider} {model}"),
        (false, true) => provider.to_string(),
        (true, false) => model.to_string(),
        (true, true) => String::new(),
    }
}

fn extract_body_text(thread: &Value) -> String {
    let Some(items) = thread.get("items").and_then(Value::as_array) else {
        return String::new();
    };
    let mut parts = Vec::new();
    for item in items {
        if item_role(item).is_none() {
            continue;
        }
        let Some(text) = item.get("text").and_then(Value::as_str) else {
            continue;
        };
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed);
        }
    }
    parts.join("\n")
}

pub fn ensure_fts_schema_and_backfill(conn: &Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(FTS_SCHEMA_SQL)?;

    let has_marker: bool = conn
        .query_row(
            "SELECT 1 FROM app_state WHERE key = ?1 AND value = '1'",
            params![FTS_BACKFILL_STATE_KEY],
            |_| Ok(true),
        )
        .unwrap_or(false);
    let fts_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread_search_fts", [], |row| row.get(0))
        .unwrap_or(0);
    let threads_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM threads", [], |row| row.get(0))
        .unwrap_or(0);

    if has_marker && !(fts_count == 0 && threads_count > 0) {
        return super::search_fts_map::ensure_fts_map_ready(conn);
    }

    let tx = conn.unchecked_transaction()?;
    super::search_fts_map::clear_fts_tables_in_tx(&tx)?;

    {
        let mut stmt = tx.prepare("SELECT id, data, updated_at_unix_ms FROM threads")?;
        let rows = stmt.query_map([], |row| {
            let id: String = row.get(0)?;
            let data: String = row.get(1)?;
            let updated: i64 = row.get(2)?;
            Ok((id, data, updated))
        })?;

        for row in rows {
            let (id, data, updated) = row?;
            let Ok(mut thread) = serde_json::from_str::<Value>(&data) else {
                continue;
            };
            crate::persist::hydrate_thread_blobs(&tx, &mut thread);
            if let Some(obj) = thread.as_object_mut() {
                if !obj.get("id").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty()) {
                    obj.insert("id".to_string(), json!(id));
                }
                if obj.get("updatedAtUnixMs").and_then(Value::as_i64).is_none() {
                    obj.insert("updatedAtUnixMs".to_string(), json!(updated));
                }
            }
            upsert_thread_fts_in_tx(&tx, &thread)?;
        }
    }

    tx.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, '1')
         ON CONFLICT(key) DO UPDATE SET value = '1'",
        params![FTS_BACKFILL_STATE_KEY],
    )?;
    tx.commit()?;
    Ok(())
}

pub fn upsert_thread_fts_in_tx(
    tx: &Transaction<'_>,
    thread: &Value,
) -> Result<(), rusqlite::Error> {
    if is_thread_stub(thread) {
        return Ok(());
    }
    let Some(thread_id) = thread
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(());
    };

    let workspace_id = thread
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let profile_id = thread
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let archived: i64 = if thread
        .get("archivedAtUnixMs")
        .and_then(Value::as_i64)
        .is_some()
    {
        1
    } else {
        0
    };
    let updated_at_unix_ms = thread
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64)
        .unwrap_or(0);
    let title = thread
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let provider_model = extract_provider_model(thread);
    let body = extract_body_text(thread);

    delete_thread_fts_in_tx(tx, thread_id)?;
    tx.execute(
        "INSERT INTO thread_search_fts (
             thread_id, workspace_id, profile_id, archived, updated_at_unix_ms,
             title, provider_model, body
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            thread_id,
            workspace_id,
            profile_id,
            archived,
            updated_at_unix_ms,
            title,
            provider_model,
            body
        ],
    )?;
    super::search_fts_map::record_thread_fts_rowid(tx, thread_id, tx.last_insert_rowid())?;
    Ok(())
}

pub fn delete_thread_fts_in_tx(tx: &Transaction<'_>, thread_id: &str) -> Result<(), rusqlite::Error> {
    super::search_fts_map::delete_thread_fts_indexed(tx, thread_id)
}

pub fn sanitize_fts_query(raw: &str) -> Option<String> {
    let tokens = tokenize_raw(raw);
    if tokens.is_empty() {
        return None;
    }
    let parts: Vec<String> = tokens
        .into_iter()
        .map(|tok| {
            let escaped = tok.replace('"', "");
            if escaped.chars().count() >= 2 {
                format!("\"{escaped}\"*")
            } else {
                format!("\"{escaped}\"")
            }
        })
        .collect();
    Some(parts.join(" "))
}

fn collapse_single_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn build_centered_snippet(clean_text: &str, preferred_tokens: &[String], all_tokens: &[String]) -> Option<String> {
    if clean_text.is_empty() {
        return None;
    }
    let chars: Vec<char> = clean_text.chars().collect();
    if chars.len() <= SNIPPET_MAX_CHARS {
        return Some(clean_text.to_string());
    }

    // Locate the char index of the first matching word in `clean_text`.
    let mut match_char_idx: Option<usize> = None;
    let mut fallback_char_idx: Option<usize> = None;

    let mut word_start_char: Option<usize> = None;
    let mut word_buf = String::new();
    for (idx, &ch) in chars.iter().enumerate() {
        if is_combining_mark(ch) || ch.is_alphanumeric() {
            if word_start_char.is_none() {
                word_start_char = Some(idx);
            }
            word_buf.push(ch);
        } else if let Some(start) = word_start_char.take() {
            let folded = fold_for_matching(&word_buf);
            word_buf.clear();
            if match_char_idx.is_none()
                && preferred_tokens.iter().any(|qt| token_matches_query(&folded, qt))
            {
                match_char_idx = Some(start);
                break;
            }
            if fallback_char_idx.is_none()
                && all_tokens.iter().any(|qt| token_matches_query(&folded, qt))
            {
                fallback_char_idx = Some(start);
            }
        }
    }
    if match_char_idx.is_none() {
        if let Some(start) = word_start_char.take() {
            let folded = fold_for_matching(&word_buf);
            if preferred_tokens.iter().any(|qt| token_matches_query(&folded, qt)) {
                match_char_idx = Some(start);
            } else if fallback_char_idx.is_none()
                && all_tokens.iter().any(|qt| token_matches_query(&folded, qt))
            {
                fallback_char_idx = Some(start);
            }
        }
    }

    let anchor = match_char_idx.or(fallback_char_idx).unwrap_or(0);
    let mut start = anchor.saturating_sub(SNIPPET_LEAD_CHARS);
    let mut end = (start + SNIPPET_MAX_CHARS).min(chars.len());
    if end == chars.len() {
        start = chars.len().saturating_sub(SNIPPET_MAX_CHARS);
    }

    // Snap window boundaries to spaces when nearby without clipping the matched token.
    if start > 0 {
        let max_snap = (start + 15).min(anchor);
        if let Some(rel_space) = (start..max_snap).find(|&i| chars[i] == ' ') {
            start = rel_space + 1;
        }
    }
    if end < chars.len() {
        let min_snap = end.saturating_sub(15).max(anchor + 1);
        if let Some(rel_space) = (min_snap..end).rev().find(|&i| chars[i] == ' ') {
            end = rel_space;
        }
    }

    let slice: String = chars[start..end].iter().collect();
    let trimmed = slice.trim();
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.push_str(trimmed);
    if end < chars.len() {
        out.push('…');
    }
    Some(out)
}

fn extract_content_match_from_thread(
    thread: &Value,
    query_tokens: &[String],
    title_header_tokens_matched: &[String],
) -> (Option<String>, Option<String>, Option<String>) {
    let Some(items) = thread.get("items").and_then(Value::as_array) else {
        return (None, None, None);
    };
    let preferred_tokens: Vec<String> = query_tokens
        .iter()
        .filter(|qt| !title_header_tokens_matched.contains(qt))
        .cloned()
        .collect();
    let focus_tokens = if preferred_tokens.is_empty() {
        query_tokens
    } else {
        &preferred_tokens
    };

    let mut best: Option<(usize, usize, String, String, String)> = None;
    for item in items {
        let Some(role) = item_role(item) else {
            continue;
        };
        let Some(raw_text) = item.get("text").and_then(Value::as_str) else {
            continue;
        };
        let clean_text = collapse_single_line(raw_text);
        if clean_text.is_empty() {
            continue;
        }
        let words = tokenize_folded(&clean_text);
        let focus_hits = focus_tokens
            .iter()
            .filter(|qt| words.iter().any(|w| token_matches_query(w, qt)))
            .count();
        let total_hits = query_tokens
            .iter()
            .filter(|qt| words.iter().any(|w| token_matches_query(w, qt)))
            .count();
        if total_hits == 0 {
            continue;
        }
        let item_id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let is_better = match &best {
            None => true,
            Some((best_focus, best_total, _, _, _)) => {
                (focus_hits, total_hits) > (*best_focus, *best_total)
            }
        };
        if is_better {
            best = Some((focus_hits, total_hits, item_id, role.to_string(), clean_text));
        }
    }

    let Some((_, _, item_id, role, clean_text)) = best else {
        return (None, None, None);
    };
    let snippet = build_centered_snippet(&clean_text, focus_tokens, query_tokens);
    let matched_id = if item_id.is_empty() {
        None
    } else {
        Some(item_id)
    };
    (snippet, matched_id, Some(role))
}

fn matched_tokens_in_text(haystack: &str, query_tokens: &[String]) -> Vec<String> {
    let words = tokenize_folded(haystack);
    query_tokens
        .iter()
        .filter(|qt| words.iter().any(|w| token_matches_query(w, qt)))
        .cloned()
        .collect()
}

pub fn search_threads_fts_on_conn(
    conn: &Connection,
    req: &ThreadSearchRequest,
) -> Result<Vec<ThreadSearchHit>, rusqlite::Error> {
    let Some(fts_query) = sanitize_fts_query(&req.query) else {
        return Ok(Vec::new());
    };
    let query_tokens = tokenize_folded(&req.query);
    let limit = req.limit.clamp(1, 100) as i64;

    let mut sql = String::from(
        "SELECT thread_id, title, provider_model,
                bm25(thread_search_fts, 0.0, 0.0, 0.0, 0.0, 0.0, 10.0, 4.0, 1.0) AS rank
         FROM thread_search_fts
         WHERE thread_search_fts MATCH ?1",
    );
    let mut sql_params: Vec<SqlValue> = vec![SqlValue::Text(fts_query)];

    if !req.include_archived {
        sql.push_str(" AND CAST(archived AS INTEGER) = 0");
    }
    if let Some(ws) = req
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql_params.push(SqlValue::Text(ws.to_string()));
        sql.push_str(&format!(" AND workspace_id = ?{}", sql_params.len()));
    }
    if let Some(pid) = req
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        sql_params.push(SqlValue::Text(pid.to_string()));
        sql.push_str(&format!(" AND profile_id = ?{}", sql_params.len()));
    }

    sql_params.push(SqlValue::Integer(limit));
    sql.push_str(&format!(
        " ORDER BY rank ASC, CAST(updated_at_unix_ms AS INTEGER) DESC LIMIT ?{}",
        sql_params.len()
    ));

    let mut raw_hits: Vec<(String, String, String, f64)> = Vec::new();
    {
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(sql_params.iter()), |row| {
            let thread_id: String = row.get(0)?;
            let title: String = row.get(1)?;
            let provider_model: String = row.get(2)?;
            let rank: f64 = row.get(3)?;
            Ok((thread_id, title, provider_model, rank))
        })?;
        for row in rows {
            raw_hits.push(row?);
        }
    }

    let mut thread_stmt = conn.prepare("SELECT data FROM threads WHERE id = ?1")?;
    let mut hits = Vec::with_capacity(raw_hits.len());

    for (thread_id, title, provider_model, rank) in raw_hits {
        let header_haystack = format!("{title} {provider_model}");
        let is_title_match = all_query_tokens_match(&header_haystack, &query_tokens);
        if is_title_match {
            hits.push(ThreadSearchHit {
                thread_id,
                title,
                match_source: "title".to_string(),
                snippet: None,
                matched_item_id: None,
                matched_item_role: None,
                rank,
            });
            continue;
        }

        let header_matched = matched_tokens_in_text(&header_haystack, &query_tokens);
        let thread_json: Option<Value> = thread_stmt
            .query_row(params![&thread_id], |row| row.get::<_, String>(0))
            .ok()
            .and_then(|data| serde_json::from_str::<Value>(&data).ok())
            .map(|mut thread| {
                crate::persist::hydrate_thread_blobs(conn, &mut thread);
                thread
            });

        let (snippet, matched_item_id, matched_item_role) = match thread_json.as_ref() {
            Some(thread) => extract_content_match_from_thread(thread, &query_tokens, &header_matched),
            None => (None, None, None),
        };

        hits.push(ThreadSearchHit {
            thread_id,
            title,
            match_source: "content".to_string(),
            snippet,
            matched_item_id,
            matched_item_role,
            rank,
        });
    }

    Ok(hits)
}

fn match_thread_value_in_memory(
    thread: &Value,
    req: &ThreadSearchRequest,
    query_tokens: &[String],
) -> Option<ThreadSearchHit> {
    if is_thread_stub(thread) || query_tokens.is_empty() {
        return None;
    }
    let thread_id = thread
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let archived = thread.get("archivedAtUnixMs").and_then(Value::as_i64).is_some();
    if !req.include_archived && archived {
        return None;
    }
    if let Some(ws) = req
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if thread.get("workspaceId").and_then(Value::as_str).map(str::trim) != Some(ws) {
            return None;
        }
    }
    if let Some(pid) = req
        .profile_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if thread.get("profileId").and_then(Value::as_str).map(str::trim) != Some(pid) {
            return None;
        }
    }

    let title = thread
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let provider_model = extract_provider_model(thread);
    let body = extract_body_text(thread);
    let combined = format!("{title}\n{provider_model}\n{body}");

    if !all_query_tokens_match(&combined, query_tokens) {
        return None;
    }

    let title_words = tokenize_folded(&title);
    let pm_words = tokenize_folded(&provider_model);
    let body_words = tokenize_folded(&body);

    let title_hits = query_tokens
        .iter()
        .filter(|qt| title_words.iter().any(|w| token_matches_query(w, qt)))
        .count() as f64;
    let pm_hits = query_tokens
        .iter()
        .filter(|qt| pm_words.iter().any(|w| token_matches_query(w, qt)))
        .count() as f64;
    let body_hits = query_tokens
        .iter()
        .filter(|qt| body_words.iter().any(|w| token_matches_query(w, qt)))
        .count() as f64;
    let rank = -(10.0 * title_hits + 4.0 * pm_hits + 1.0 * body_hits).max(0.1);

    let header_haystack = format!("{title} {provider_model}");
    if all_query_tokens_match(&header_haystack, query_tokens) {
        return Some(ThreadSearchHit {
            thread_id,
            title,
            match_source: "title".to_string(),
            snippet: None,
            matched_item_id: None,
            matched_item_role: None,
            rank,
        });
    }

    let header_matched = matched_tokens_in_text(&header_haystack, query_tokens);
    let (snippet, matched_item_id, matched_item_role) =
        extract_content_match_from_thread(thread, query_tokens, &header_matched);

    Some(ThreadSearchHit {
        thread_id,
        title,
        match_source: "content".to_string(),
        snippet,
        matched_item_id,
        matched_item_role,
        rank,
    })
}

fn snapshot_ram_threads() -> (HashSet<String>, HashMap<String, RamThreadMeta>, Vec<Value>) {
    let mut live_ids = HashSet::new();
    let mut meta_map = HashMap::new();
    let mut hydrated = Vec::new();
    if let Ok(guard) = crate::persist::threads().lock() {
        for thread in guard.iter() {
            let Some(id) = thread
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                continue;
            };
            live_ids.insert(id.to_string());
            let is_stub = is_thread_stub(thread);
            let meta = RamThreadMeta {
                title: thread
                    .get("title")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("")
                    .to_string(),
                provider_model: extract_provider_model(thread),
                workspace_id: thread
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                profile_id: thread
                    .get("profileId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string),
                archived: thread.get("archivedAtUnixMs").and_then(Value::as_i64).is_some(),
                updated_at_unix_ms: thread
                    .get("updatedAtUnixMs")
                    .and_then(Value::as_i64)
                    .unwrap_or(0),
                is_stub,
            };
            meta_map.insert(id.to_string(), meta);
            if !is_stub {
                hydrated.push(thread.clone());
            }
        }
    }
    (live_ids, meta_map, hydrated)
}

pub fn search_chat_threads_json(request: Option<Value>) -> Value {
    let req_val = request.unwrap_or(Value::Null);
    let payload = req_val.get("request").unwrap_or(&req_val);
    let raw_query = payload
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let workspace_id = payload
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let profile_id = payload
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let include_archived = payload
        .get("includeArchived")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let limit = payload
        .get("limit")
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(50)
        .clamp(1, 100);

    if sanitize_fts_query(&raw_query).is_none() {
        return json!({ "query": raw_query, "matches": [] });
    }

    let req = ThreadSearchRequest {
        query: raw_query.clone(),
        workspace_id,
        profile_id,
        include_archived,
        limit,
    };

    // Lock ordering: snapshot persist::threads() first and drop it BEFORE locking db_connection().
    let has_ram_stores = crate::persist::stores_initialized();
    let (ram_live_ids, ram_meta, ram_hydrated) = if has_ram_stores {
        snapshot_ram_threads()
    } else {
        (HashSet::new(), HashMap::new(), Vec::new())
    };

    let mut db_hits = if let Ok(conn) = crate::persist::db_connection().lock() {
        search_threads_fts_on_conn(&conn, &req).unwrap_or_default()
    } else {
        Vec::new()
    };

    if !has_ram_stores {
        return json!({ "query": raw_query, "matches": db_hits });
    }

    let query_tokens = tokenize_folded(&raw_query);
    let hydrated_ids: HashSet<String> = ram_hydrated
        .iter()
        .filter_map(|t| {
            t.get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .collect();

    // Filter out DB hits removed/archived/re-scoped in RAM or superseded by a hydrated RAM thread.
    db_hits.retain(|hit| {
        if hydrated_ids.contains(&hit.thread_id) {
            return false;
        }
        if !ram_live_ids.contains(&hit.thread_id) {
            return false;
        }
        let Some(meta) = ram_meta.get(&hit.thread_id) else {
            return false;
        };
        if !req.include_archived && meta.archived {
            return false;
        }
        if let Some(ws) = req.workspace_id.as_deref() {
            if meta.workspace_id.as_deref() != Some(ws) {
                return false;
            }
        }
        if let Some(pid) = req.profile_id.as_deref() {
            if meta.profile_id.as_deref() != Some(pid) {
                return false;
            }
        }
        true
    });

    for hit in &mut db_hits {
        if let Some(meta) = ram_meta.get(&hit.thread_id) {
            if meta.is_stub && !meta.title.is_empty() && meta.title != hit.title {
                hit.title = meta.title.clone();
                let header_haystack = format!("{} {}", hit.title, meta.provider_model);
                if all_query_tokens_match(&header_haystack, &query_tokens) {
                    hit.match_source = "title".to_string();
                    hit.snippet = None;
                    hit.matched_item_id = None;
                    hit.matched_item_role = None;
                }
            }
        }
    }

    let mut merged = db_hits;
    for thread in &ram_hydrated {
        if let Some(hit) = match_thread_value_in_memory(thread, &req, &query_tokens) {
            merged.push(hit);
        }
    }

    merged.sort_by(|a, b| {
        let a_ts = ram_meta
            .get(&a.thread_id)
            .map(|m| m.updated_at_unix_ms)
            .unwrap_or(0);
        let b_ts = ram_meta
            .get(&b.thread_id)
            .map(|m| m.updated_at_unix_ms)
            .unwrap_or(0);
        a.rank
            .total_cmp(&b.rank)
            .then_with(|| b_ts.cmp(&a_ts))
            .then_with(|| a.thread_id.cmp(&b.thread_id))
    });
    merged.truncate(req.limit);

    json!({
        "query": raw_query,
        "matches": merged,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS threads (
                id TEXT PRIMARY KEY,
                data TEXT NOT NULL,
                created_at_unix_ms INTEGER NOT NULL,
                updated_at_unix_ms INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS app_state (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
             );",
        )
        .unwrap();
        conn
    }

    fn insert_raw_thread(conn: &Connection, thread: &Value) {
        let id = thread["id"].as_str().unwrap();
        let created = thread["createdAtUnixMs"].as_i64().unwrap_or(0);
        let updated = thread["updatedAtUnixMs"].as_i64().unwrap_or(0);
        let data = serde_json::to_string(thread).unwrap();
        conn.execute(
            "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms)
             VALUES (?1, ?2, ?3, ?4)",
            params![id, data, created, updated],
        )
        .unwrap();
    }

    #[test]
    fn schema_creation_and_backfill_indexes_existing_threads() {
        let conn = setup_test_conn();
        let t1 = json!({
            "id": "th-backfill-1",
            "title": "Old Dehydrated Thread",
            "workspaceId": "ws-1",
            "profileId": "ag-1",
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "createdAtUnixMs": 100,
            "updatedAtUnixMs": 200,
            "items": [
                { "id": "u1", "kind": "user", "text": "Why does the webhook signature fail?" },
                { "id": "a1", "kind": "assistant", "text": "Check HMAC-SHA256 payload normalization." },
                { "id": "u-int", "kind": "user", "text": "SecretInternalWakeupToken", "internalDispatch": true }
            ]
        });
        insert_raw_thread(&conn, &t1);

        ensure_fts_schema_and_backfill(&conn).unwrap();

        let marker: String = conn
            .query_row(
                "SELECT value FROM app_state WHERE key = 'thread_search_fts_v1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(marker, "1");

        let hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "normalization".to_string(),
                workspace_id: Some("ws-1".to_string()),
                profile_id: None,
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].thread_id, "th-backfill-1");
        assert_eq!(hits[0].match_source, "content");
        assert_eq!(hits[0].matched_item_id.as_deref(), Some("a1"));
        assert_eq!(hits[0].matched_item_role.as_deref(), Some("assistant"));

        // Internal dispatch items must never be indexed.
        let internal_hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "SecretInternalWakeupToken".to_string(),
                workspace_id: None,
                profile_id: None,
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();
        assert!(internal_hits.is_empty());
    }

    #[test]
    fn spanish_accents_and_prefix_typeahead_work() {
        let mut conn = setup_test_conn();
        ensure_fts_schema_and_backfill(&conn).unwrap();

        let tx = conn.transaction().unwrap();
        upsert_thread_fts_in_tx(
            &tx,
            &json!({
                "id": "th-es",
                "title": "Búsqueda en Conversación",
                "workspaceId": "ws-es",
                "profileId": "ag-1",
                "provider": "claude",
                "model": "sonnet",
                "updatedAtUnixMs": 500,
                "items": [
                    { "id": "u1", "kind": "user", "text": "Necesitamos migración de SQLite con índice" }
                ]
            }),
        )
        .unwrap();
        tx.commit().unwrap();

        let accent_hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "busqueda conversacion".to_string(),
                workspace_id: None,
                profile_id: None,
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(accent_hits.len(), 1);
        assert_eq!(accent_hits[0].thread_id, "th-es");
        assert_eq!(accent_hits[0].match_source, "title");

        let prefix_hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "migra".to_string(),
                workspace_id: None,
                profile_id: None,
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(prefix_hits.len(), 1);
        assert_eq!(prefix_hits[0].thread_id, "th-es");
        assert_eq!(prefix_hits[0].match_source, "content");
    }

    #[test]
    fn sanitize_and_special_characters_never_cause_fts_syntax_errors() {
        assert_eq!(sanitize_fts_query("***"), None);
        assert_eq!(sanitize_fts_query("   ---   "), None);
        assert_eq!(
            sanitize_fts_query("src/App.tsx:42").as_deref(),
            Some("\"src\"* \"App\"* \"tsx\"* \"42\"*")
        );
        assert_eq!(
            sanitize_fts_query("AND OR NOT NEAR").as_deref(),
            Some("\"AND\"* \"OR\"* \"NOT\"* \"NEAR\"*")
        );

        let mut conn = setup_test_conn();
        ensure_fts_schema_and_backfill(&conn).unwrap();
        let tx = conn.transaction().unwrap();
        upsert_thread_fts_in_tx(
            &tx,
            &json!({
                "id": "th-code",
                "title": "Fix src/App.tsx:42",
                "workspaceId": "ws-1",
                "profileId": "ag-1",
                "updatedAtUnixMs": 100,
                "items": [
                    { "id": "u1", "kind": "user", "text": "Look at foo-bar and \"hello\" AND OR NOT NEAR" }
                ]
            }),
        )
        .unwrap();
        tx.commit().unwrap();

        for raw in [
            "src/App.tsx:42",
            "foo-bar",
            "\"hello\"",
            "AND OR NOT NEAR",
            "***",
            "(unclosed [brackets",
        ] {
            let res = search_threads_fts_on_conn(
                &conn,
                &ThreadSearchRequest {
                    query: raw.to_string(),
                    workspace_id: None,
                    profile_id: None,
                    include_archived: false,
                    limit: 10,
                },
            );
            assert!(res.is_ok(), "query `{raw}` failed: {:?}", res.err());
        }
    }

    #[test]
    fn bm25_ranks_title_match_above_body_only_match() {
        let mut conn = setup_test_conn();
        ensure_fts_schema_and_backfill(&conn).unwrap();

        let t_body = json!({
            "id": "th-body",
            "title": "General Notes",
            "workspaceId": "ws-1",
            "profileId": "ag-1",
            "updatedAtUnixMs": 9999,
            "items": [
                { "id": "u1", "kind": "user", "text": "oauth oauth oauth migration" }
            ]
        });
        let t_title = json!({
            "id": "th-title",
            "title": "OAuth Migration Plan",
            "workspaceId": "ws-1",
            "profileId": "ag-1",
            "updatedAtUnixMs": 1000,
            "items": [
                { "id": "u2", "kind": "user", "text": "Plan steps" }
            ]
        });

        insert_raw_thread(&conn, &t_body);
        insert_raw_thread(&conn, &t_title);

        let tx = conn.transaction().unwrap();
        upsert_thread_fts_in_tx(&tx, &t_body).unwrap();
        upsert_thread_fts_in_tx(&tx, &t_title).unwrap();
        tx.commit().unwrap();

        let hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "oauth".to_string(),
                workspace_id: None,
                profile_id: None,
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();

        assert_eq!(hits.len(), 2);
        assert_eq!(hits[0].thread_id, "th-title");
        assert_eq!(hits[0].match_source, "title");
        assert_eq!(hits[1].thread_id, "th-body");
        assert_eq!(hits[1].match_source, "content");
    }

    #[test]
    fn content_hit_returns_clean_single_line_centered_snippet() {
        let mut conn = setup_test_conn();
        ensure_fts_schema_and_backfill(&conn).unwrap();

        let long_text = format!(
            "{}\n{}\n{}",
            "Leading paragraph explaining context about server startup and initialization sequence in detail.",
            "Then we discovered the exact root cause: zebra_telemetry_token expired silently under load.",
            "Trailing paragraph discussing follow-up verification and regression tests across components."
        );
        let thread = json!({
            "id": "th-snip",
            "title": "Server Diagnostics",
            "workspaceId": "ws-1",
            "profileId": "ag-1",
            "updatedAtUnixMs": 200,
            "items": [
                { "id": "u1", "kind": "user", "text": "Investigate issue" },
                { "id": "a9", "kind": "assistant", "text": long_text }
            ]
        });
        insert_raw_thread(&conn, &thread);
        let tx = conn.transaction().unwrap();
        upsert_thread_fts_in_tx(&tx, &thread).unwrap();
        tx.commit().unwrap();

        let hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "zebra".to_string(),
                workspace_id: None,
                profile_id: None,
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();

        assert_eq!(hits.len(), 1);
        let hit = &hits[0];
        assert_eq!(hit.match_source, "content");
        assert_eq!(hit.matched_item_id.as_deref(), Some("a9"));
        assert_eq!(hit.matched_item_role.as_deref(), Some("assistant"));
        let snippet = hit.snippet.as_deref().expect("snippet missing");
        assert!(!snippet.contains('\n'));
        assert!(snippet.contains("zebra_telemetry_token"));
        assert!(snippet.chars().count() <= SNIPPET_MAX_CHARS + 4);
    }

    #[test]
    fn filters_workspace_profile_archived_and_deletion_cleanup() {
        let mut conn = setup_test_conn();
        ensure_fts_schema_and_backfill(&conn).unwrap();

        let t1 = json!({
            "id": "th-1",
            "title": "Deploy Check",
            "workspaceId": "ws-a",
            "profileId": "ag-1",
            "updatedAtUnixMs": 100,
            "items": [{ "id": "u1", "kind": "user", "text": "canary rollout" }]
        });
        let t2 = json!({
            "id": "th-2",
            "title": "Deploy Archived",
            "workspaceId": "ws-a",
            "profileId": "ag-1",
            "archivedAtUnixMs": 150,
            "updatedAtUnixMs": 200,
            "items": [{ "id": "u2", "kind": "user", "text": "canary archived" }]
        });
        let t3 = json!({
            "id": "th-3",
            "title": "Other Workspace",
            "workspaceId": "ws-b",
            "profileId": "ag-2",
            "updatedAtUnixMs": 300,
            "items": [{ "id": "u3", "kind": "user", "text": "canary other" }]
        });
        let stub = json!({
            "id": "th-stub",
            "title": "Stub Canary",
            "_kiteStub": true,
            "workspaceId": "ws-a",
            "profileId": "ag-1",
            "updatedAtUnixMs": 400,
            "items": []
        });

        let tx = conn.transaction().unwrap();
        upsert_thread_fts_in_tx(&tx, &t1).unwrap();
        upsert_thread_fts_in_tx(&tx, &t2).unwrap();
        upsert_thread_fts_in_tx(&tx, &t3).unwrap();
        upsert_thread_fts_in_tx(&tx, &stub).unwrap();
        tx.commit().unwrap();

        // Default excludes archived and stubs, filters workspace & profile
        let hits = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "canary".to_string(),
                workspace_id: Some("ws-a".to_string()),
                profile_id: Some("ag-1".to_string()),
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].thread_id, "th-1");

        // include_archived returns t2 too
        let with_arch = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "canary".to_string(),
                workspace_id: Some("ws-a".to_string()),
                profile_id: Some("ag-1".to_string()),
                include_archived: true,
                limit: 10,
            },
        )
        .unwrap();
        assert_eq!(with_arch.len(), 2);

        // Delete t1
        let tx2 = conn.transaction().unwrap();
        delete_thread_fts_in_tx(&tx2, "th-1").unwrap();
        tx2.commit().unwrap();

        let after_delete = search_threads_fts_on_conn(
            &conn,
            &ThreadSearchRequest {
                query: "canary".to_string(),
                workspace_id: Some("ws-a".to_string()),
                profile_id: Some("ag-1".to_string()),
                include_archived: false,
                limit: 10,
            },
        )
        .unwrap();
        assert!(after_delete.is_empty());
    }
}
