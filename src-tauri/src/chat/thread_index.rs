use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

#[derive(Debug, Clone)]
pub struct ThreadIndexEntry {
    pub id: String,
    pub title: String,
    pub title_lower: String,
    pub profile_id: Option<String>,
    pub workspace_id: Option<String>,
    pub provider: String,
    pub status: String,
    pub updated_at_unix_ms: i64,
    pub created_at_unix_ms: i64,
    pub archived: bool,
    pub item_count: usize,
}

impl ThreadIndexEntry {
    fn from_thread(thread: &Value) -> Option<Self> {
        let id = thread.get("id").and_then(Value::as_str)?.trim();
        if id.is_empty() {
            return None;
        }
        let title = thread
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("Chat")
            .to_string();
        let profile_id = thread
            .get("profileId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let workspace_id = thread
            .get("workspaceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let provider = thread
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or("antigravity")
            .to_string();
        let status = thread
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("idle")
            .to_string();
        let updated_at_unix_ms = thread
            .get("updatedAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let created_at_unix_ms = thread
            .get("createdAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let archived = thread
            .get("archivedAtUnixMs")
            .and_then(Value::as_i64)
            .is_some();
        let array_len = thread
            .get("items")
            .and_then(Value::as_array)
            .map_or(0, Vec::len);
        let stub_count = thread
            .get("itemCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize;
        let item_count = array_len.max(stub_count);
        let title_lower = title.to_lowercase();

        Some(Self {
            id: id.to_string(),
            title,
            title_lower,
            profile_id,
            workspace_id,
            provider,
            status,
            updated_at_unix_ms,
            created_at_unix_ms,
            archived,
            item_count,
        })
    }

    fn to_summary(&self) -> Value {
        json!({
            "id": self.id,
            "title": self.title,
            "profileId": self.profile_id,
            "workspaceId": self.workspace_id,
            "provider": self.provider,
            "status": self.status,
            "itemCount": self.item_count,
            "createdAtUnixMs": self.created_at_unix_ms,
            "updatedAtUnixMs": self.updated_at_unix_ms,
        })
    }
}

#[derive(Default)]
pub struct ThreadSearchIndex {
    entries: HashMap<String, ThreadIndexEntry>,
    seeded: bool,
}

static THREAD_INDEX: OnceLock<Mutex<ThreadSearchIndex>> = OnceLock::new();

fn index_lock() -> &'static Mutex<ThreadSearchIndex> {
    THREAD_INDEX.get_or_init(|| Mutex::new(ThreadSearchIndex::default()))
}

fn ensure_seeded() {
    let already_seeded = index_lock().lock().map(|idx| idx.seeded).unwrap_or(true);
    if already_seeded {
        return;
    }
    // Lock persist::threads() (or direct SQLite summaries in daemon) first and drop it
    // before locking THREAD_INDEX to preserve global lock ordering and avoid initializing
    // PersistStores in the daemon process.
    let snapshot: Vec<ThreadIndexEntry> = if crate::persist::is_daemon_process() {
        crate::persist::list_threads_direct_summaries()
            .iter()
            .filter_map(ThreadIndexEntry::from_thread)
            .collect()
    } else {
        crate::persist::threads()
            .lock()
            .map(|list| list.iter().filter_map(ThreadIndexEntry::from_thread).collect())
            .unwrap_or_default()
    };

    if let Ok(mut idx) = index_lock().lock() {
        if !idx.seeded {
            for entry in snapshot {
                idx.entries.entry(entry.id.clone()).or_insert(entry);
            }
            idx.seeded = true;
        }
    }
}

pub fn index_thread(thread: &Value) {
    let Some(entry) = ThreadIndexEntry::from_thread(thread) else {
        return;
    };
    if let Ok(mut idx) = index_lock().lock() {
        idx.entries.insert(entry.id.clone(), entry);
    }
}

pub fn remove_from_index(thread_id: &str) {
    let id = thread_id.trim();
    if id.is_empty() {
        return;
    }
    if let Ok(mut idx) = index_lock().lock() {
        idx.entries.remove(id);
    }
}

fn matches_scope(
    entry: &ThreadIndexEntry,
    workspace_id: Option<&str>,
    agent_id: Option<&str>,
) -> bool {
    if entry.archived {
        return false;
    }
    if let Some(ws) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        if entry.workspace_id.as_deref() != Some(ws) {
            return false;
        }
    }
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        if entry.profile_id.as_deref() != Some(aid) {
            return false;
        }
    }
    true
}

fn thread_items_contain_needle(thread: &Value, needle: &str) -> bool {
    let Some(items) = thread.get("items").and_then(Value::as_array) else {
        return false;
    };
    items.iter().any(|item| {
        item.get("text")
            .and_then(Value::as_str)
            .is_some_and(|text| text.to_lowercase().contains(needle))
    })
}

fn query_threads_internal(
    query: Option<&str>,
    workspace_id: Option<&str>,
    agent_id: Option<&str>,
    cursor: usize,
    limit: usize,
) -> Value {
    ensure_seeded();
    let trimmed_query = query.map(str::trim).filter(|q| !q.is_empty());
    let needle = trimmed_query.map(str::to_lowercase);
    let effective_limit = limit.clamp(1, 200);

    // Snapshot lightweight metadata matches and scope map, then drop THREAD_INDEX before
    // locking persist::threads() or SQLite.
    let (mut matched, entries_by_id, scope_by_id): (
        Vec<ThreadIndexEntry>,
        HashMap<String, ThreadIndexEntry>,
        HashMap<String, bool>,
    ) = index_lock()
        .lock()
        .map(|idx| {
            let mut scope_map = HashMap::with_capacity(idx.entries.len());
            let mut by_id = HashMap::new();
            let mut hits = Vec::new();
            for e in idx.entries.values() {
                let in_scope = matches_scope(e, workspace_id, agent_id);
                scope_map.insert(e.id.clone(), in_scope);
                if in_scope {
                    let hit = match needle.as_deref() {
                        Some(q) => e.title_lower.contains(q),
                        None => true,
                    };
                    if hit {
                        hits.push(e.clone());
                    } else if needle.is_some() {
                        by_id.insert(e.id.clone(), e.clone());
                    }
                }
            }
            (hits, by_id, scope_map)
        })
        .unwrap_or_default();

    if let (Some(raw_q), Some(q_lower)) = (trimmed_query, needle.as_deref()) {
        let mut seen_ids: HashSet<String> = matched.iter().map(|e| e.id.clone()).collect();

        // 1) Check currently hydrated (non-stub) threads in memory for unsaved/live transcripts
        // (at most MAX_HYDRATED_THREADS entries; never clones items into THREAD_INDEX).
        if !crate::persist::is_daemon_process() && crate::persist::stores_initialized() {
            if let Ok(list) = crate::persist::threads().lock() {
                for thread in list.iter() {
                    if crate::persist::is_thread_stub(thread) {
                        continue;
                    }
                    let Some(id) = thread.get("id").and_then(Value::as_str) else {
                        continue;
                    };
                    if seen_ids.contains(id) {
                        continue;
                    }
                    if scope_by_id.get(id) == Some(&false) {
                        continue;
                    }
                    if thread_items_contain_needle(thread, q_lower) {
                        if let Some(entry) = entries_by_id
                            .get(id)
                            .cloned()
                            .or_else(|| ThreadIndexEntry::from_thread(thread))
                        {
                            if matches_scope(&entry, workspace_id, agent_id) {
                                seen_ids.insert(entry.id.clone());
                                matched.push(entry);
                            }
                        }
                    }
                }
            }
        }

        // 2) Query SQLite FTS5 for persisted transcripts without loading full thread payloads.
        let fts_req = crate::chat::search_fts::ThreadSearchRequest {
            query: raw_q.to_string(),
            workspace_id: workspace_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            profile_id: agent_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            include_archived: false,
            limit: (cursor + effective_limit).clamp(1, 100),
        };
        if let Ok(conn) = crate::persist::db_connection().lock() {
            if let Ok(fts_hits) =
                crate::chat::search_fts::search_threads_fts_on_conn(&conn, &fts_req)
            {
                if let Ok(mut stmt) = conn.prepare(
                    "SELECT COALESCE(NULLIF(summary_json, ''), data) FROM threads WHERE id = ?1",
                ) {
                    for hit in fts_hits {
                        if seen_ids.contains(&hit.thread_id) {
                            continue;
                        }
                        if scope_by_id.get(&hit.thread_id) == Some(&false) {
                            continue;
                        }
                        if let Some(entry) = entries_by_id.get(&hit.thread_id) {
                            if matches_scope(entry, workspace_id, agent_id) {
                                seen_ids.insert(entry.id.clone());
                                matched.push(entry.clone());
                                continue;
                            }
                        }
                        let loaded_opt: Option<Value> = stmt
                            .query_row(rusqlite::params![&hit.thread_id], |row| {
                                row.get::<_, String>(0)
                            })
                            .ok()
                            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok());
                        if let Some(loaded) = loaded_opt {
                            if let Some(entry) = ThreadIndexEntry::from_thread(&loaded) {
                                if matches_scope(&entry, workspace_id, agent_id) {
                                    seen_ids.insert(entry.id.clone());
                                    matched.push(entry);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    matched.sort_by(|a, b| {
        b.updated_at_unix_ms
            .cmp(&a.updated_at_unix_ms)
            .then_with(|| a.id.cmp(&b.id))
    });

    let total = matched.len();
    let start = cursor.min(total);
    let end = (start + effective_limit).min(total);
    let page: Vec<Value> = matched[start..end].iter().map(ThreadIndexEntry::to_summary).collect();
    let next_cursor = if end < total { Some(end) } else { None };

    let mut out = json!({
        "threads": page,
        "nextCursor": next_cursor,
        "total": total,
    });
    if let Some(q) = query {
        out["query"] = json!(q);
    }
    out
}

pub fn list_threads_paged(
    workspace_id: Option<&str>,
    agent_id: Option<&str>,
    cursor: usize,
    limit: usize,
) -> Value {
    query_threads_internal(None, workspace_id, agent_id, cursor, limit)
}

pub fn search_threads(
    query: &str,
    workspace_id: Option<&str>,
    agent_id: Option<&str>,
    cursor: usize,
    limit: usize,
) -> Value {
    query_threads_internal(Some(query), workspace_id, agent_id, cursor, limit)
}

pub fn read_thread_items_paged(
    thread_id: &str,
    cursor: Option<usize>,
    limit: usize,
) -> Value {
    let id = thread_id.trim();
    let effective_limit = limit.clamp(1, 200);
    if id.is_empty() {
        return json!({
            "threadId": id,
            "found": false,
            "items": [],
            "nextCursor": Value::Null,
            "totalItems": 0,
        });
    }

    // Read directly from hydrated in-memory thread if present, otherwise on demand from SQLite
    // without caching a permanent duplicate copy inside THREAD_INDEX.
    let mut items_opt: Option<Vec<Value>> = None;
    if !crate::persist::is_daemon_process() && crate::persist::stores_initialized() {
        if let Ok(list) = crate::persist::threads().lock() {
            if let Some(found) = list
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(id))
            {
                if !crate::persist::is_thread_stub(found) {
                    items_opt = Some(
                        found
                            .get("items")
                            .and_then(Value::as_array)
                            .cloned()
                            .unwrap_or_default(),
                    );
                }
            }
        }
    }
    if items_opt.is_none() {
        if let Some(disk_thread) = crate::persist::find_thread_direct(id) {
            items_opt = Some(
                disk_thread
                    .get("items")
                    .and_then(Value::as_array)
                    .cloned()
                    .unwrap_or_default(),
            );
        }
    }

    let Some(items) = items_opt else {
        return json!({
            "threadId": id,
            "found": false,
            "items": [],
            "nextCursor": Value::Null,
            "totalItems": 0,
        });
    };

    let total_items = items.len();
    let start = cursor.unwrap_or(0).min(total_items);
    let end = (start + effective_limit).min(total_items);
    let page = items[start..end].to_vec();
    let next_cursor = if end < total_items { Some(end) } else { None };

    json!({
        "threadId": id,
        "found": true,
        "items": page,
        "nextCursor": next_cursor,
        "totalItems": total_items,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Cleanup(Vec<String>);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for id in &self.0 {
                remove_from_index(id);
                if crate::persist::stores_initialized() {
                    if let Ok(mut list) = crate::persist::threads().lock() {
                        list.retain(|t| t.get("id").and_then(Value::as_str) != Some(id.as_str()));
                    }
                }
            }
        }
    }

    #[test]
    fn thread_index_lists_searches_and_pages_items_incrementally() {
        let ws = format!("idx-ws-{}", uuid::Uuid::new_v4().simple());
        let agent = format!("idx-agent-{}", uuid::Uuid::new_v4().simple());
        let t1 = format!("idx-t1-{}", uuid::Uuid::new_v4().simple());
        let t2 = format!("idx-t2-{}", uuid::Uuid::new_v4().simple());
        let t3 = format!("idx-t3-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = Cleanup(vec![t1.clone(), t2.clone(), t3.clone()]);

        let th1 = json!({
            "id": t1,
            "title": "Auth Migration Plan",
            "profileId": agent,
            "workspaceId": ws,
            "provider": "claude",
            "status": "idle",
            "createdAtUnixMs": 1000,
            "updatedAtUnixMs": 2000,
            "items": [
                { "id": "i1", "kind": "user", "text": "Check oauth tokens" },
                { "id": "i2", "kind": "assistant", "text": "Rotating refresh token" },
                { "id": "i3", "kind": "assistant", "text": "Verified PKCE flow" }
            ]
        });
        let th2 = json!({
            "id": t2,
            "title": "UI Polish",
            "profileId": agent,
            "workspaceId": ws,
            "provider": "codex",
            "status": "idle",
            "createdAtUnixMs": 1500,
            "updatedAtUnixMs": 3000,
            "items": [
                { "id": "j1", "kind": "user", "text": "Fix button radius" }
            ]
        });
        let th3 = json!({
            "id": t3,
            "title": "Archived Thread",
            "profileId": agent,
            "workspaceId": ws,
            "provider": "claude",
            "status": "idle",
            "archivedAtUnixMs": 2500,
            "createdAtUnixMs": 1000,
            "updatedAtUnixMs": 4000,
            "items": []
        });

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.push(th1.clone());
            list.push(th2.clone());
            list.push(th3.clone());
        }
        index_thread(&th1);
        index_thread(&th2);
        index_thread(&th3);

        // ThreadIndexEntry holds scalar item_count only — never full item trees.
        assert_eq!(
            index_lock().lock().unwrap().entries.get(&t1).map(|e| e.item_count),
            Some(3)
        );

        // List page 1 (limit 1) -> t2 first (updatedAt 3000), archived t3 excluded
        let page1 = list_threads_paged(Some(&ws), Some(&agent), 0, 1);
        assert_eq!(page1["total"], 2);
        assert_eq!(page1["threads"][0]["id"], t2);
        assert_eq!(page1["nextCursor"], 1);

        let page2 = list_threads_paged(Some(&ws), Some(&agent), 1, 1);
        assert_eq!(page2["threads"][0]["id"], t1);
        assert_eq!(page2["nextCursor"], Value::Null);

        // Search matches hydrated item text ("PKCE") without storing searchable_text in THREAD_INDEX
        let search = search_threads("pkce", Some(&ws), Some(&agent), 0, 10);
        assert_eq!(search["total"], 1);
        assert_eq!(search["threads"][0]["id"], t1);

        // Paged items read streams from hydrated memory/SQLite without retaining copies in THREAD_INDEX
        let items_p1 = read_thread_items_paged(&t1, Some(0), 2);
        assert_eq!(items_p1["found"], true);
        assert_eq!(items_p1["totalItems"], 3);
        assert_eq!(items_p1["nextCursor"], 2);
        assert_eq!(items_p1["items"].as_array().map(|a| a.len()), Some(2));

        let items_p2 = read_thread_items_paged(&t1, Some(2), 2);
        assert_eq!(items_p2["nextCursor"], Value::Null);
        assert_eq!(items_p2["items"].as_array().map(|a| a.len()), Some(1));
        assert_eq!(items_p2["items"][0]["id"], "i3");
    }
}
