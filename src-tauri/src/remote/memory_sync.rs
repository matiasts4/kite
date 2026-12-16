use kite_ctx::{
    handle_memory_mcp_request, redact_sensitive_memory_text, scan_and_sanitize_memory_text,
    ContextEngine, DeltaSyncBatch, SyncCursor,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::borrow::Cow;
use std::path::PathBuf;

pub const MAX_MEMORY_SYNC_BODY_BYTES: usize = 1024 * 1024;
pub const MAX_DELTA_BATCH_BYTES: usize = 512 * 1024;
pub const DEFAULT_DELTA_BATCH_BYTES: usize = 384_000;
pub const MAX_SYNC_PAGES_PER_DIRECTION: usize = 10;
pub const MEMORY_SYNC_DEBOUNCE_SECS: u64 = 2;
pub const MEMORY_SYNC_PERIODIC_PULL_SECS: u64 = 60;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySyncPushParams {
    #[serde(default)]
    pub peer_id: Option<String>,
    pub batch: DeltaSyncBatch,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemorySyncPushResult {
    pub ok: bool,
    pub applied_observations: usize,
    pub updated_observations: usize,
    pub skipped_observations: usize,
    pub conflict_observations: usize,
    pub blocked_observations: usize,
    pub applied_relations: usize,
    pub applied_sessions: usize,
    pub applied_prompts: usize,
    pub max_applied_seq: i64,
    pub current_seq: i64,
    pub server_node_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MemorySyncPullParams {
    #[serde(default)]
    pub peer_id: Option<String>,
    #[serde(default)]
    pub since_seq: i64,
    #[serde(default)]
    pub exclude_origin: Option<String>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemorySyncPullResult {
    pub ok: bool,
    pub batch: DeltaSyncBatch,
    pub has_more: bool,
    pub next_seq: i64,
    pub server_node_id: String,
    pub current_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteMemoryEndpointSnippet {
    pub endpoint_url: String,
    pub rest_base_url: String,
    pub transport: String,
    pub auth_header: String,
    pub mcp_config_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemorySyncStatusDto {
    pub node_id: String,
    pub current_seq: i64,
    pub cursors: Vec<SyncCursor>,
    pub pending_outbound_deltas: i64,
    pub unresolved_conflicts: usize,
    pub last_sync_at: Option<i64>,
    pub last_status: String,
    pub last_error: Option<String>,
    pub supports_memory_sync: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub remote_endpoint_snippet: Option<RemoteMemoryEndpointSnippet>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BidirectionalSyncReport {
    pub node_id: String,
    pub local_node_id: String,
    pub remote_node_id: Option<String>,
    pub supported: bool,
    pub pulled_observations: usize,
    pub pulled_updated_observations: usize,
    pub pulled_conflicts: usize,
    pub pulled_relations: usize,
    pub pulled_sessions: usize,
    pub pulled_prompts: usize,
    pub pushed_observations: usize,
    pub pushed_updated_observations: usize,
    pub pushed_conflicts: usize,
    pub pushed_relations: usize,
    pub pushed_sessions: usize,
    pub pushed_prompts: usize,
    pub pull_pages: usize,
    pub push_pages: usize,
    pub last_pulled_seq: i64,
    pub last_pushed_seq: i64,
    pub synced_at_unix_secs: i64,
    pub status: String,
    pub error: Option<String>,
}

/// Apply an incoming `DeltaSyncBatch` from `peer_id` into the local `ProjectMemoryStore`,
/// advancing the peer's inbound cursor and returning apply counts + current local sequence.
pub fn handle_push_deltas(
    engine: &ContextEngine,
    peer_id: &str,
    batch: DeltaSyncBatch,
) -> Result<MemorySyncPushResult, String> {
    let pm = engine.project_memory();
    let effective_peer = {
        let trimmed = peer_id.trim();
        if !trimmed.is_empty() {
            trimmed.to_string()
        } else if !batch.origin_node.trim().is_empty() {
            batch.origin_node.trim().to_string()
        } else {
            "peer".to_string()
        }
    };

    let report = pm.apply_deltas(batch).map_err(|e| e.to_string())?;
    let prev_seq = pm
        .get_sync_cursor(&effective_peer, "pull")
        .map_err(|e| e.to_string())?
        .map(|c| c.last_seq)
        .unwrap_or(0);
    let next_seq = prev_seq.max(report.max_applied_seq);
    pm.upsert_sync_cursor(&effective_peer, "pull", next_seq, None)
        .map_err(|e| e.to_string())?;

    let current_seq = pm.current_change_seq().map_err(|e| e.to_string())?;
    let server_node_id = pm.node_id().map_err(|e| e.to_string())?;

    Ok(MemorySyncPushResult {
        ok: true,
        applied_observations: report.applied_observations,
        updated_observations: report.updated_observations,
        skipped_observations: report.skipped_observations,
        conflict_observations: report.conflict_observations,
        blocked_observations: report.blocked_observations,
        applied_relations: report.applied_relations,
        applied_sessions: report.applied_sessions,
        applied_prompts: report.applied_prompts,
        max_applied_seq: report.max_applied_seq,
        current_seq,
        server_node_id,
    })
}

/// Extract deltas with `updated_seq > since_seq` (excluding `exclude_origin`), bounded to
/// at most `512 KiB`, and return pagination state + local server node identity.
pub fn handle_pull_deltas(
    engine: &ContextEngine,
    peer_id: &str,
    since_seq: i64,
    exclude_origin: Option<&str>,
    max_bytes: usize,
) -> Result<MemorySyncPullResult, String> {
    let pm = engine.project_memory();
    let effective_since = since_seq.max(0);
    let effective_max = if max_bytes == 0 {
        DEFAULT_DELTA_BATCH_BYTES
    } else {
        max_bytes.min(MAX_DELTA_BATCH_BYTES)
    };
    let seq_before = pm.current_change_seq().map_err(|e| e.to_string())?;
    let batch = pm
        .extract_deltas_since(effective_since, exclude_origin, effective_max)
        .map_err(|e| e.to_string())?;
    let has_more = batch.has_more;
    let next_seq = if !has_more {
        batch.max_seq.max(effective_since).max(seq_before)
    } else {
        batch.max_seq.max(effective_since)
    };

    let trimmed_peer = peer_id.trim();
    if !trimmed_peer.is_empty() {
        let prev_seq = pm
            .get_sync_cursor(trimmed_peer, "push")
            .map_err(|e| e.to_string())?
            .map(|c| c.last_seq)
            .unwrap_or(0);
        let _ = pm.upsert_sync_cursor(trimmed_peer, "push", prev_seq.max(next_seq), None);
    }

    let server_node_id = pm.node_id().map_err(|e| e.to_string())?;
    let current_seq = pm.current_change_seq().map_err(|e| e.to_string())?;

    Ok(MemorySyncPullResult {
        ok: true,
        batch,
        has_more,
        next_seq,
        server_node_id,
        current_seq,
    })
}

/// Return local memory sync status, cursors, pending outbound delta count, unresolved conflict
/// count, and last sync telemetry (optionally filtered to a single `peer_id`).
pub fn get_local_memory_sync_status(
    engine: &ContextEngine,
    peer_id: Option<&str>,
) -> Result<MemorySyncStatusDto, String> {
    let pm = engine.project_memory();
    let diag = pm.diagnose_memory(None).map_err(|e| e.to_string())?;
    let node_id = diag.node_id;
    let current_seq = diag.change_seq;
    let unresolved_conflicts = diag.pending_judgment_count;

    let filter_peer = peer_id.map(str::trim).filter(|s| !s.is_empty());
    let all_cursors = pm.list_sync_cursors().map_err(|e| e.to_string())?;
    let cursors: Vec<SyncCursor> = match filter_peer {
        Some(target) => all_cursors
            .into_iter()
            .filter(|c| c.peer_id == target)
            .collect(),
        None => all_cursors,
    };

    let pending_outbound_deltas = if filter_peer.is_some() {
        let pushed_seq = cursors
            .iter()
            .find(|c| c.direction == "push")
            .map(|c| c.last_seq)
            .unwrap_or(0);
        (current_seq - pushed_seq).max(0)
    } else {
        let min_push = cursors
            .iter()
            .filter(|c| c.direction == "push")
            .map(|c| c.last_seq)
            .min();
        match min_push {
            Some(seq) => (current_seq - seq).max(0),
            None => 0,
        }
    };

    let last_sync_at = cursors.iter().map(|c| c.last_synced_at).max();
    let last_error = cursors
        .iter()
        .filter(|c| c.last_error.as_deref().is_some_and(|e| !e.trim().is_empty()))
        .max_by_key(|c| c.last_synced_at)
        .and_then(|c| c.last_error.clone());
    let last_status = if last_error.is_some() {
        "error".to_string()
    } else if last_sync_at.is_some() {
        "ok".to_string()
    } else {
        "idle".to_string()
    };

    Ok(MemorySyncStatusDto {
        node_id,
        current_seq,
        cursors,
        pending_outbound_deltas,
        unresolved_conflicts,
        last_sync_at,
        last_status,
        last_error,
        supports_memory_sync: true,
        remote_endpoint_snippet: None,
    })
}

/// Produce a ready-to-copy Streamable-HTTP MCP config JSON snippet for external hosts pointing
/// to `<base_url>/mcp/memory`. Never embeds real tokens or URL credentials.
pub fn build_remote_mcp_snippet(base_url: &str) -> RemoteMemoryEndpointSnippet {
    let clean_base = sanitize_endpoint_base_url(base_url);
    let endpoint_url = format!("{clean_base}/mcp/memory");
    let rest_base_url = format!("{clean_base}/api/v1/memory");
    let auth_header = "Authorization: Bearer <YOUR_PAIRED_DEVICE_TOKEN>".to_string();
    let config_val = json!({
        "mcpServers": {
            "kite-memory-remote": {
                "type": "http",
                "url": endpoint_url,
                "headers": {
                    "Authorization": "Bearer <YOUR_PAIRED_DEVICE_TOKEN>"
                }
            }
        }
    });
    let mcp_config_json = serde_json::to_string_pretty(&config_val).unwrap_or_default();

    RemoteMemoryEndpointSnippet {
        endpoint_url,
        rest_base_url,
        transport: "streamable-http".to_string(),
        auth_header,
        mcp_config_json,
    }
}

fn sanitize_endpoint_base_url(raw: &str) -> String {
    let trimmed = raw.trim();
    let without_query = trimmed.split(['?', '#']).next().unwrap_or(trimmed).trim();
    let stripped_creds = if let Some(scheme_idx) = without_query.find("://") {
        let scheme = &without_query[..scheme_idx + 3];
        let rest = &without_query[scheme_idx + 3..];
        let authority_end = rest.find('/').unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        let path_tail = &rest[authority_end..];
        let clean_authority = authority.rsplit_once('@').map(|(_, h)| h).unwrap_or(authority);
        format!("{scheme}{clean_authority}{path_tail}")
    } else {
        without_query.to_string()
    };
    let clean = stripped_creds.trim_end_matches('/');
    if clean.is_empty() {
        "https://<your-remote-node>".to_string()
    } else {
        clean.to_string()
    }
}

/// Schedule a 2-second debounced bidirectional memory sync push across connected remote nodes
/// advertising `supports_memory_sync` (or falling back to context mirror sync for older nodes).
pub fn schedule_memory_sync_debounced() {
    crate::remote::client::schedule_memory_sync_debounced_inner();
}

/// Sanitize and validate a memory text field through both `memory_guard` and secret redaction.
pub(crate) fn guard_and_scrub_text(raw: &str, field_name: &str) -> Result<String, String> {
    let scan = scan_and_sanitize_memory_text(raw);
    if scan.blocked {
        return Err(format!(
            "{field_name} rejected by memory security scan (prompt injection or exfiltration pattern detected)"
        ));
    }
    Ok(redact_sensitive_memory_text(&scan.sanitized_text))
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result,
    })
}

fn jsonrpc_err(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into(),
        }
    })
}

fn is_mutating_remote_mcp_tool(tool_name: &str, args: &Value) -> bool {
    match tool_name {
        "mem_save"
        | "mem_update"
        | "mem_pin"
        | "mem_unpin"
        | "mem_judge"
        | "mem_judge_many"
        | "mem_compare"
        | "mem_consolidate"
        | "mem_capture_passive"
        | "mem_save_prompt"
        | "mem_session_start"
        | "mem_session_summary"
        | "mem_session_end"
        | "mem_session_finalize" => true,
        "mem_review" => {
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("list");
            !action.eq_ignore_ascii_case("list")
        }
        _ => false,
    }
}

/// JSON-RPC 2.0 Streamable-HTTP MCP dispatcher for `/mcp/memory` on remote nodes.
///
/// Delegates directly to `kite_ctx::handle_memory_mcp_request` for full 24-tool `mem_*`
/// parity while enforcing `Observe` (reads) vs `Steer` (`allow_writes == true`) scopes,
/// returning JSON-RPC error `-32003` before delegation when an `Observe`-only token
/// attempts a mutating call.
pub fn handle_remote_memory_http_mcp(
    engine: &ContextEngine,
    allow_writes: bool,
    body: &Value,
) -> Value {
    let Some(obj) = body.as_object() else {
        return jsonrpc_err(
            Value::Null,
            -32600,
            "Invalid JSON-RPC request: expected JSON object.",
        );
    };
    let id = obj.get("id").cloned().unwrap_or(Value::Null);
    let Some(raw_method) = obj.get("method").and_then(Value::as_str) else {
        return jsonrpc_err(id, -32600, "Invalid JSON-RPC request: missing 'method'.");
    };
    let method = raw_method.trim();
    if method.is_empty() {
        return jsonrpc_err(id, -32600, "Invalid JSON-RPC request: missing 'method'.");
    }

    let mut is_mutating_call = false;
    let mut default_cwd = std::env::current_dir().unwrap_or_default();

    if method == "tools/call" {
        let params = obj.get("params").unwrap_or(&Value::Null);
        let tool_name = params
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let args = params.get("arguments").unwrap_or(&Value::Null);

        if let Some(name) = tool_name {
            if is_mutating_remote_mcp_tool(name, args) {
                is_mutating_call = true;
                if !allow_writes {
                    return jsonrpc_err(
                        id,
                        -32003,
                        "Permission denied: Steer scope required for write memory tools.",
                    );
                }
            }
        }

        let has_explicit_project = args
            .get("project")
            .or_else(|| args.get("expected_project"))
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
        let has_explicit_cwd = args
            .get("cwd")
            .or_else(|| args.get("directory"))
            .and_then(Value::as_str)
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
        if has_explicit_project && !has_explicit_cwd {
            default_cwd = PathBuf::new();
        }
    }

    let normalized_body: Cow<'_, Value> = if raw_method != method {
        let mut cloned = body.clone();
        if let Some(map) = cloned.as_object_mut() {
            map.insert("method".to_string(), Value::String(method.to_string()));
        }
        Cow::Owned(cloned)
    } else {
        Cow::Borrowed(body)
    };

    match handle_memory_mcp_request(engine, &default_cwd, normalized_body.as_ref()) {
        Some(reply) => {
            if allow_writes
                && is_mutating_call
                && reply.get("error").is_none()
                && reply
                    .get("result")
                    .and_then(|r| r.get("isError"))
                    .and_then(Value::as_bool)
                    != Some(true)
            {
                schedule_memory_sync_debounced();
            }
            reply
        }
        None => jsonrpc_ok(id, json!({})),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kite_ctx::{compute_content_hash, SaveObservationInput, UpdateObservationInput};

    fn sample_save(project: &str, topic: Option<&str>, title: &str, content: &str) -> SaveObservationInput {
        SaveObservationInput {
            project_key: project.to_string(),
            scope: "project".to_string(),
            obs_type: "decision".to_string(),
            topic_key: topic.map(str::to_string),
            title: title.to_string(),
            content: content.to_string(),
            source_kind: "manual".to_string(),
            source_ref: "test".to_string(),
            source_agent: Some("backend".to_string()),
            session_id: None,
            pinned: false,
            status: Some("active".to_string()),
        }
    }

    /// Execute one full bidirectional pull-then-push round between `local` and `vps`
    /// using the exact `handle_pull_deltas` + `handle_push_deltas` protocol handlers.
    fn sync_local_with_vps(
        local: &ContextEngine,
        vps: &ContextEngine,
        peer_id: &str,
    ) -> (MemorySyncPullResult, Option<MemorySyncPushResult>) {
        let local_pm = local.project_memory();
        let local_node_id = local_pm.node_id().unwrap();
        let last_pulled = local_pm
            .get_sync_cursor(peer_id, "pull")
            .unwrap()
            .map(|c| c.last_seq)
            .unwrap_or(0);
        let last_pushed = local_pm
            .get_sync_cursor(peer_id, "push")
            .unwrap()
            .map(|c| c.last_seq)
            .unwrap_or(0);

        // PULL phase: Local pulls from VPS excluding Local's own origin
        let pull_res = handle_pull_deltas(
            vps,
            &local_node_id,
            last_pulled,
            Some(&local_node_id),
            DEFAULT_DELTA_BATCH_BYTES,
        )
        .unwrap();
        let remote_node_id = pull_res.server_node_id.clone();
        let _applied_local = local_pm.apply_deltas(pull_res.batch.clone()).unwrap();
        local_pm
            .upsert_sync_cursor(peer_id, "pull", pull_res.next_seq.max(last_pulled), None)
            .unwrap();

        // PUSH phase: Local extracts deltas excluding VPS's origin and pushes to VPS
        let seq_before = local_pm.current_change_seq().unwrap();
        let outbound = local_pm
            .extract_deltas_since(last_pushed, Some(&remote_node_id), DEFAULT_DELTA_BATCH_BYTES)
            .unwrap();
        let is_empty = outbound.observations.is_empty()
            && outbound.relations.is_empty()
            && outbound.sessions.is_empty()
            && outbound.prompts.is_empty();
        let next_push = if !outbound.has_more {
            outbound.max_seq.max(last_pushed).max(seq_before)
        } else {
            outbound.max_seq.max(last_pushed)
        };
        let push_res = if is_empty {
            None
        } else {
            Some(handle_push_deltas(vps, &local_node_id, outbound).unwrap())
        };
        local_pm
            .upsert_sync_cursor(peer_id, "push", next_push, None)
            .unwrap();

        (pull_res, push_res)
    }

    #[test]
    fn two_store_bidirectional_push_pull_converges_with_updated_cursors() {
        let local = ContextEngine::open_in_memory().unwrap();
        let vps = ContextEngine::open_in_memory().unwrap();
        assert_ne!(
            local.project_memory().node_id().unwrap(),
            vps.project_memory().node_id().unwrap()
        );

        // Local creates Observation A
        local
            .project_memory()
            .save_observation(sample_save(
                "kite",
                Some("arch/local-a"),
                "Observation A",
                "Created on desktop workstation",
            ))
            .unwrap();

        // VPS creates Observation B
        vps.project_memory()
            .save_observation(sample_save(
                "kite",
                Some("arch/vps-b"),
                "Observation B",
                "Discovered on remote Linux VPS",
            ))
            .unwrap();

        let (pull_res, push_res) = sync_local_with_vps(&local, &vps, "vps-node-1");
        assert_eq!(pull_res.batch.observations.len(), 1);
        let push_res = push_res.expect("local obs A must be pushed to VPS");
        assert_eq!(push_res.applied_observations, 1);

        // Both stores now contain both A and B
        let local_obs = local
            .project_memory()
            .search_observations("kite", None, None, None, false, 20)
            .unwrap();
        let vps_obs = vps
            .project_memory()
            .search_observations("kite", None, None, None, false, 20)
            .unwrap();
        assert_eq!(local_obs.len(), 2);
        assert_eq!(vps_obs.len(), 2);
        assert!(local_obs.iter().any(|o| o.title == "Observation A"));
        assert!(local_obs.iter().any(|o| o.title == "Observation B"));
        assert!(vps_obs.iter().any(|o| o.title == "Observation A"));
        assert!(vps_obs.iter().any(|o| o.title == "Observation B"));

        // Local cursors updated and pending outbound count is 0
        let local_status = get_local_memory_sync_status(&local, Some("vps-node-1")).unwrap();
        assert_eq!(local_status.last_status, "ok");
        assert_eq!(local_status.pending_outbound_deltas, 0);
        assert!(local_status.cursors.iter().any(|c| c.direction == "pull" && c.last_seq > 0));
        assert!(local_status.cursors.iter().any(|c| c.direction == "push" && c.last_seq > 0));

        // Second sync round is a clean no-op (no echo loop)
        let (pull_2, push_2) = sync_local_with_vps(&local, &vps, "vps-node-1");
        assert!(pull_2.batch.observations.is_empty());
        assert!(push_2.is_none());
    }

    #[test]
    fn lossless_concurrent_conflict_converges_and_preserves_losing_version() {
        let local = ContextEngine::open_in_memory().unwrap();
        let vps = ContextEngine::open_in_memory().unwrap();
        let local_node = local.project_memory().node_id().unwrap();
        let vps_node = vps.project_memory().node_id().unwrap();
        assert_ne!(local_node, vps_node);

        // Seed shared observation and sync so both stores have the same sync_id
        let seeded = local
            .project_memory()
            .save_observation(sample_save(
                "kite",
                Some("arch/shared-config"),
                "Shared Config",
                "Initial shared value",
            ))
            .unwrap()
            .observation;
        let _ = sync_local_with_vps(&local, &vps, "vps-conflict");

        let vps_row = vps
            .project_memory()
            .find_by_topic_key("kite", "arch/shared-config")
            .unwrap()
            .expect("synced observation must exist on VPS");
        assert_eq!(vps_row.sync_id, seeded.sync_id);

        // Both Local and VPS concurrently edit the same sync_id:
        // VPS edit happens at T+50 (losing edit), Local edit happens at T+200 (deterministic winner)
        vps.project_memory()
            .update_observation(UpdateObservationInput {
                id: vps_row.id,
                content: Some("VPS concurrent edit (older)".to_string()),
                ..Default::default()
            })
            .unwrap();
        let vps_ts = vps
            .project_memory()
            .get_observation(vps_row.id)
            .unwrap()
            .unwrap()
            .observation
            .updated_at;

        local
            .project_memory()
            .update_observation(UpdateObservationInput {
                id: seeded.id,
                content: Some("Local concurrent edit (newer winner)".to_string()),
                ..Default::default()
            })
            .unwrap();
        // Ensure Local has strictly higher updated_at so winner is deterministic regardless of clock tick
        let winner_ts = vps_ts + 200;
        let winner_hash = compute_content_hash("Shared Config", "Local concurrent edit (newer winner)");
        local
            .store()
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE pm_observations SET updated_at = ?1, content_hash = ?2 WHERE id = ?3",
                    rusqlite::params![winner_ts, winner_hash, seeded.id],
                )?;
                Ok(())
            })
            .unwrap();

        // Sync bidirectionally
        let (_pull_res, push_res) = sync_local_with_vps(&local, &vps, "vps-conflict");
        assert!(push_res.is_some());

        // Both Local and VPS converge on the exact same winning body
        let local_detail = local
            .project_memory()
            .get_observation(seeded.id)
            .unwrap()
            .unwrap();
        let vps_detail = vps
            .project_memory()
            .get_observation(vps_row.id)
            .unwrap()
            .unwrap();
        assert_eq!(
            local_detail.observation.content,
            "Local concurrent edit (newer winner)"
        );
        assert_eq!(
            vps_detail.observation.content,
            "Local concurrent edit (newer winner)"
        );

        // Losing VPS edit is preserved losslessly in pm_observation_versions on BOTH stores
        assert!(
            local_detail
                .versions
                .iter()
                .any(|v| v.content.contains("VPS concurrent edit (older)")),
            "local versions must archive losing VPS body: {:?}",
            local_detail.versions
        );
        assert!(
            vps_detail
                .versions
                .iter()
                .any(|v| v.content.contains("VPS concurrent edit (older)")),
            "vps versions must archive losing VPS body: {:?}",
            vps_detail.versions
        );
        assert!(
            local_detail
                .relations
                .iter()
                .any(|r| r.relation == "conflicts_with" && r.judgment_status == "proposed"),
            "concurrent divergence must emit proposed conflicts_with relation"
        );
    }

    #[test]
    fn remote_mcp_enforces_observe_vs_steer_scopes() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let seeded = engine
            .project_memory()
            .save_observation(sample_save(
                "kite",
                Some("arch/auth"),
                "Paired Device Auth",
                "All remote HTTP memory endpoints verify paired device bearer tokens.",
            ))
            .unwrap()
            .observation;

        // Initialize + notifications/initialized + tools/list allowed for Observe-only tokens
        let init = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        );
        assert!(init.get("error").is_none());
        assert_eq!(init["result"]["serverInfo"]["name"], "kite-memory");

        let notif = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({ "jsonrpc": "2.0", "method": "notifications/initialized", "params": {} }),
        );
        assert!(notif.get("error").is_none());
        assert_eq!(notif["result"], json!({}));

        let list = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
        );
        let tools = list["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 24);
        let tool_names: Vec<&str> = tools
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        for required_tool in [
            "mem_suggest_topic_key",
            "mem_consolidate",
            "mem_judge_many",
            "mem_capture_passive",
            "mem_save_prompt",
            "mem_search_prompts",
            "mem_session_start",
            "mem_session_end",
            "mem_session_finalize",
            "mem_compare",
        ] {
            assert!(
                tool_names.contains(&required_tool),
                "tools/list missing expected canonical tool '{required_tool}'"
            );
        }

        // Observe-only token can call read-only tools: mem_search, mem_context, mem_review(list),
        // mem_suggest_topic_key, mem_search_prompts
        let search = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({
                "jsonrpc": "2.0",
                "id": 3,
                "method": "tools/call",
                "params": {
                    "name": "mem_search",
                    "arguments": { "project": "kite", "query": "bearer" }
                }
            }),
        );
        assert!(search.get("error").is_none());
        assert_eq!(search["result"]["isError"], false);
        assert_eq!(search["result"]["structuredContent"]["count"], 1);

        let ctx = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "mem_context",
                    "arguments": { "project": "kite" }
                }
            }),
        );
        assert!(ctx.get("error").is_none());
        assert_eq!(ctx["result"]["isError"], false);
        assert!(ctx["result"]["structuredContent"]["markdown"]
            .as_str()
            .unwrap_or("")
            .contains("Paired Device Auth"));

        let allowed_review_list = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({
                "jsonrpc": "2.0",
                "id": 6,
                "method": "tools/call",
                "params": {
                    "name": "mem_review",
                    "arguments": { "action": "list", "project": "kite" }
                }
            }),
        );
        assert!(allowed_review_list.get("error").is_none());
        assert_eq!(allowed_review_list["result"]["isError"], false);

        let suggested = handle_remote_memory_http_mcp(
            &engine,
            false,
            &json!({
                "jsonrpc": "2.0",
                "id": 60,
                "method": "tools/call",
                "params": {
                    "name": "mem_suggest_topic_key",
                    "arguments": { "project": "kite", "title": "Paired Device Auth", "type": "architecture" }
                }
            }),
        );
        assert!(suggested.get("error").is_none());
        assert_eq!(suggested["result"]["isError"], false);

        // Observe-only token attempting mutating tools is rejected with JSON-RPC -32003
        for (req_id, tool_name, arguments) in [
            (
                5,
                "mem_save",
                json!({
                    "project": "kite",
                    "title": "Unauthorized Write",
                    "content": "Should be rejected"
                }),
            ),
            (
                51,
                "mem_consolidate",
                json!({
                    "project": "kite",
                    "ids_to_delete": [seeded.id, seeded.id + 1],
                    "new_title": "Consolidated",
                    "new_content": "Blocked under Observe"
                }),
            ),
            (
                7,
                "mem_review",
                json!({ "action": "mark_reviewed", "observation_id": seeded.id }),
            ),
            (
                52,
                "mem_judge_many",
                json!({ "verdicts": [] }),
            ),
            (
                53,
                "mem_compare",
                json!({ "memory_id_a": seeded.id, "memory_id_b": seeded.id + 1, "relation": "compatible" }),
            ),
            (
                54,
                "mem_capture_passive",
                json!({ "project": "kite", "content": "## Key Learnings:\n- Blocked" }),
            ),
            (
                55,
                "mem_save_prompt",
                json!({ "project": "kite", "content": "Blocked prompt" }),
            ),
            (
                56,
                "mem_session_start",
                json!({ "session_id": "s-blocked" }),
            ),
            (
                57,
                "mem_session_end",
                json!({ "session_id": "s-blocked" }),
            ),
            (
                58,
                "mem_session_finalize",
                json!({ "session_id": "s-blocked", "summary": "Blocked" }),
            ),
        ] {
            let denied = handle_remote_memory_http_mcp(
                &engine,
                false,
                &json!({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "method": "tools/call",
                    "params": {
                        "name": tool_name,
                        "arguments": arguments
                    }
                }),
            );
            assert_eq!(
                denied["error"]["code"], -32003,
                "expected Observe scope to block {tool_name} with -32003, got: {denied}"
            );
        }

        // Steer-enabled token succeeds on mem_save (scrubbing secrets) and mem_compare using
        // canonical memory_id_a / memory_id_b parameters
        let ok_save = handle_remote_memory_http_mcp(
            &engine,
            true,
            &json!({
                "jsonrpc": "2.0",
                "id": 8,
                "method": "tools/call",
                "params": {
                    "name": "mem_save",
                    "arguments": {
                        "project": "kite",
                        "title": "Authorized Write",
                        "content": "Saved with steer scope; secret sk-1234567890abcdef1234567890"
                    }
                }
            }),
        );
        assert!(ok_save.get("error").is_none());
        assert_eq!(ok_save["result"]["isError"], false);
        let saved_id = ok_save["result"]["structuredContent"]["observation"]["id"]
            .as_i64()
            .unwrap();
        let saved_content = ok_save["result"]["structuredContent"]["observation"]["content"]
            .as_str()
            .unwrap_or("");
        assert!(!saved_content.contains("sk-1234567890abcdef1234567890"));

        let ok_compare = handle_remote_memory_http_mcp(
            &engine,
            true,
            &json!({
                "jsonrpc": "2.0",
                "id": 9,
                "method": "tools/call",
                "params": {
                    "name": "mem_compare",
                    "arguments": {
                        "project": "kite",
                        "memory_id_a": saved_id,
                        "memory_id_b": seeded.id,
                        "relation": "compatible",
                        "confidence": 0.9,
                        "reasoning": "Both auth rules apply together"
                    }
                }
            }),
        );
        assert!(ok_compare.get("error").is_none(), "got: {ok_compare}");
        assert_eq!(ok_compare["result"]["isError"], false, "got: {ok_compare}");
        assert_eq!(
            ok_compare["result"]["structuredContent"]["relation"]["relation"],
            "compatible"
        );
    }

    #[test]
    fn remote_mcp_snippet_never_leaks_credentials_and_uses_placeholder() {
        let snippet = build_remote_mcp_snippet("https://user:secret@vps.example.ts.net:17420/?token=abc");
        assert_eq!(snippet.endpoint_url, "https://vps.example.ts.net:17420/mcp/memory");
        assert_eq!(snippet.rest_base_url, "https://vps.example.ts.net:17420/api/v1/memory");
        assert_eq!(snippet.transport, "streamable-http");
        assert!(snippet.mcp_config_json.contains("<YOUR_PAIRED_DEVICE_TOKEN>"));
        assert!(!snippet.mcp_config_json.contains("secret"));
        assert!(!snippet.mcp_config_json.contains("token=abc"));
    }
}
