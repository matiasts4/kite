//! Tauri IPC command and checkpoint-prefix helper for deterministic thread compaction.

use kite_ctx::thread_compactor::{
    compact_thread_items, CompactableItem, ThreadCompactionConfig,
};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::chat::session::invalidate_session_lockfree;
use crate::chat::thread_cache::invalidate_thread_projection_cache;
use crate::chat::threads::{touch, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::{persist, threads};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum CompactionTrigger {
    Manual,
    Idle,
    Auto,
}

fn is_skipped_item(item: &Value) -> bool {
    if item.get("hidden").and_then(Value::as_bool) == Some(true)
        || item.get("internalCompaction").and_then(Value::as_bool) == Some(true)
    {
        return true;
    }
    matches!(
        item.get("kind").and_then(Value::as_str).unwrap_or(""),
        "compaction" | "internal"
    )
}

fn is_failed_item(item: &Value) -> bool {
    if item.get("failed").and_then(Value::as_bool) == Some(true) {
        return true;
    }
    if let Some(status) = item.get("status").and_then(Value::as_str) {
        if status.eq_ignore_ascii_case("error") || status.eq_ignore_ascii_case("failed") {
            return true;
        }
    }
    item.get("exitCode")
        .and_then(Value::as_i64)
        .is_some_and(|code| code != 0)
}

/// Converts stored thread transcript items into `kite-ctx` compactable entries together
/// with each entry's original index in `thread.items`, omitting prior compaction dividers,
/// synthetic compaction commands, and internal hidden notes.
pub(crate) fn thread_items_to_compactable_with_indices(
    items: &[Value],
) -> (Vec<CompactableItem>, Vec<usize>) {
    let mut out = Vec::with_capacity(items.len());
    let mut raw_indices = Vec::with_capacity(items.len());
    for (raw_idx, item) in items.iter().enumerate() {
        if is_skipped_item(item) {
            continue;
        }
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let kind = item
            .get("kind")
            .and_then(Value::as_str)
            .unwrap_or("text")
            .to_string();
        let text = item
            .get("text")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string();
        let tool_name = item
            .get("toolName")
            .or_else(|| item.get("tool"))
            .and_then(Value::as_str)
            .map(ToString::to_string);
        out.push(CompactableItem {
            id,
            kind,
            text,
            tool_name,
            failed: is_failed_item(item),
        });
        raw_indices.push(raw_idx);
    }
    (out, raw_indices)
}

pub(crate) fn map_compactable_index_to_raw(
    kept_tail_from_index: usize,
    raw_indices: &[usize],
    raw_items_len: usize,
) -> usize {
    if kept_tail_from_index < raw_indices.len() {
        raw_indices[kept_tail_from_index]
    } else {
        raw_items_len
    }
}

/// Extracts only the currently active post-reset transcript items (`items[reset_idx..]`)
/// together with their absolute indices in `thread.items`, plus any prior checkpoint
/// markdown when compacting incrementally so repeated compactions never re-sum history
/// from index `0`.
pub(crate) fn extract_active_compactable_slice(
    thread: &Value,
) -> (Vec<CompactableItem>, Vec<usize>, usize, Option<String>) {
    let items = thread
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let reset_idx = thread
        .get("contextResetItemCount")
        .and_then(Value::as_u64)
        .map(|n| (n as usize).min(items.len()))
        .unwrap_or(0);
    let (entries, local_indices) = thread_items_to_compactable_with_indices(&items[reset_idx..]);
    let abs_indices = local_indices
        .into_iter()
        .map(|idx| idx.saturating_add(reset_idx))
        .collect();
    let prior_checkpoint = if reset_idx > 0 {
        thread
            .get("compactionCheckpoint")
            .and_then(|cp| cp.get("markdown"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
    } else {
        None
    };
    (entries, abs_indices, items.len(), prior_checkpoint)
}

/// Preserves the original initial objective from a previous checkpoint when incremental
/// compaction rolls forward a long-running thread.
fn carry_prior_objective_line(prior_checkpoint: Option<&str>, next_markdown: &str) -> String {
    let Some(prior) = prior_checkpoint else {
        return next_markdown.to_string();
    };
    let initial_line = prior
        .lines()
        .find(|line| line.trim_start().starts_with("- Initial ask:"))
        .map(str::trim);
    let Some(initial_line) = initial_line else {
        return next_markdown.to_string();
    };
    if next_markdown.contains(initial_line) {
        return next_markdown.to_string();
    }
    if next_markdown.trim().is_empty() {
        return format!("## Objective\n{initial_line}");
    }
    if let Some(rest) = next_markdown.strip_prefix("## Objective\n") {
        return format!("## Objective\n{initial_line}\n{rest}");
    }
    format!("## Objective\n{initial_line}\n\n{next_markdown}")
}

/// Builds the post-compaction `contextUsage` payload, recording an immediate `estimate`
/// from `tokens_after` whenever known so the UI ring reflects current post-compaction
/// occupancy instead of blanking out to `unknown`.
pub(crate) fn build_post_compaction_context_usage(
    preserved_window: Option<Value>,
    tokens_after: u64,
    captured_at: i64,
) -> Value {
    let mut usage = serde_json::Map::new();
    if let Some(window) = preserved_window {
        usage.insert("window".to_string(), window);
    }
    if tokens_after > 0 {
        usage.insert(
            "used".to_string(),
            json!({
                "kind": "estimate",
                "usage": {
                    "inputTokens": tokens_after,
                    "cacheCreationInputTokens": 0,
                    "cacheReadInputTokens": 0,
                    "outputTokens": 0,
                },
                "capturedAt": captured_at,
            }),
        );
    } else {
        usage.insert(
            "used".to_string(),
            json!({
                "kind": "unknown",
                "capturedAt": captured_at,
            }),
        );
    }
    Value::Object(usage)
}

pub(crate) fn emit_thread_repaired_event(thread_id: &str, revision: &str, reason: &str) {
    let payload = json!({
        "threadId": thread_id,
        "revision": revision,
        "reason": reason,
    });
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit("chat-thread-repaired", payload);
    } else {
        crate::core_daemon::broadcast_daemon_ui_event("chat-thread-repaired", payload);
    }
}

/// Formats the thread's persisted compaction checkpoint as a concise prompt prefix
/// for `assemble_thread_context`.
pub fn format_compaction_checkpoint_prefix(thread: &Value) -> Option<String> {
    let markdown = thread
        .get("compactionCheckpoint")
        .and_then(|cp| cp.get("markdown"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some(format!("[Compacted Thread State]\n{markdown}"))
}

/// Combines remote transfer context and any deterministic compaction checkpoint into one block.
pub fn merge_transfer_and_checkpoint(transfer: Option<String>, thread: &Value) -> Option<String> {
    match (transfer, format_compaction_checkpoint_prefix(thread)) {
        (Some(t), Some(c)) => Some(format!("{t}\n\n{c}")),
        (Some(t), None) => Some(t),
        (None, Some(c)) => Some(c),
        (None, None) => None,
    }
}

/// Non-destructively compacts older thread items via `kite-ctx`'s 4-layer deterministic
/// compactor, stores the checkpoint, invalidates the live provider session, and appends
/// a structured `compaction` divider item to the thread transcript.
#[tauri::command]
pub async fn compact_thread_context(
    thread_id: String,
    instructions: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        compact_thread_context_with_trigger(thread_id, instructions, CompactionTrigger::Manual)
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

pub(crate) fn compact_thread_context_with_trigger(
    thread_id: String,
    instructions: Option<String>,
    trigger: CompactionTrigger,
) -> Result<Value, String> {
    compact_thread_context_with_trigger_and_engine(thread_id, instructions, trigger, "kite_ctx")
}

pub(crate) fn compact_thread_context_with_trigger_and_engine(
    thread_id: String,
    instructions: Option<String>,
    trigger: CompactionTrigger,
    audit_engine: &str,
) -> Result<Value, String> {
    let started = std::time::Instant::now();
    let clean_id = thread_id.trim().to_string();
    if clean_id.is_empty() {
        return Err("thread_id is required".to_string());
    }

    let (compactable, raw_indices, raw_items_len, prior_checkpoint) = {
        let store = threads().lock().unwrap();
        let thread = store
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(clean_id.as_str()))
            .ok_or_else(|| format!("thread not found: {clean_id}"))?;
        extract_active_compactable_slice(thread)
    };

    let instructions_trimmed = instructions
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let engine = crate::context_monitor::shared_context_engine().ok();
    let mut res = compact_thread_items(
        &compactable,
        instructions_trimmed.as_deref(),
        &ThreadCompactionConfig::default(),
        engine.as_deref().map(|e| e.ccr()),
    );
    let prior_tokens = prior_checkpoint
        .as_deref()
        .map(|s| kite_ctx::tokens::estimate_tokens(s) as u64)
        .unwrap_or(0);
    if prior_tokens > 0 {
        res.tokens_before = res.tokens_before.saturating_add(prior_tokens);
        let carried = carry_prior_objective_line(prior_checkpoint.as_deref(), &res.checkpoint_markdown);
        let prev_cp_tokens = kite_ctx::tokens::estimate_tokens(&res.checkpoint_markdown) as u64;
        let next_cp_tokens = kite_ctx::tokens::estimate_tokens(&carried) as u64;
        res.tokens_after = res
            .tokens_after
            .saturating_sub(prev_cp_tokens)
            .saturating_add(next_cp_tokens);
        res.checkpoint_markdown = carried;
    }

    if !res.made_meaningful_reduction() {
        super::compaction_audit::record_thread_compaction_audit(
            &format!("cmp-skip-{}", Uuid::new_v4().simple()),
            &clean_id,
            trigger,
            audit_engine,
            "skipped",
            Some(res.tokens_before),
            Some(res.tokens_after),
            "deterministic",
            started.elapsed().as_millis() as u64,
            res.masked_tool_outputs as u64,
            res.dropped_reasoning_blocks as u64,
            Some("nothing_to_compact"),
        );
        return Ok(json!({
            "ok": true,
            "skipped": true,
            "reason": "nothing_to_compact",
            "threadId": clean_id,
            "tokensBefore": res.tokens_before,
            "tokensAfter": res.tokens_after,
            "maskedToolOutputs": res.masked_tool_outputs,
            "droppedReasoningBlocks": res.dropped_reasoning_blocks,
        }));
    }

    let raw_tail_index =
        map_compactable_index_to_raw(res.kept_tail_from_index, &raw_indices, raw_items_len);
    let now = now_ms();
    let is_idle = matches!(trigger, CompactionTrigger::Idle);
    let is_auto = matches!(trigger, CompactionTrigger::Auto);
    let label_text = match trigger {
        CompactionTrigger::Idle => "Compacted while idle",
        CompactionTrigger::Auto => "Auto-compacted",
        CompactionTrigger::Manual => "Context compacted",
    };
    let item_id = format!("cmp-{}", Uuid::new_v4().simple());
    let item = json!({
        "id": item_id,
        "kind": "compaction",
        "text": label_text,
        "streaming": false,
        "createdAtUnixMs": now,
        "compaction": {
            "tokensBefore": res.tokens_before,
            "tokensAfter": res.tokens_after,
            "mode": "deterministic",
            "idle": is_idle,
            "auto": is_auto,
            "state": "compacted",
            "maskedToolOutputs": res.masked_tool_outputs,
            "droppedReasoningBlocks": res.dropped_reasoning_blocks,
            "summary": res.checkpoint_markdown,
        }
    });

    let next_revision = {
        let mut store = threads().lock().unwrap();
        let thread = store
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(clean_id.as_str()))
            .ok_or_else(|| format!("thread not found: {clean_id}"))?;

        thread["compactionCheckpoint"] = json!({
            "markdown": res.checkpoint_markdown,
            "tokensBefore": res.tokens_before,
            "tokensAfter": res.tokens_after,
            "keptTailFromIndex": raw_tail_index,
            "maskedToolOutputs": res.masked_tool_outputs,
            "droppedReasoningBlocks": res.dropped_reasoning_blocks,
            "instructions": instructions_trimmed,
            "createdAtUnixMs": now,
        });
        thread["contextResetItemCount"] = json!(raw_tail_index);
        thread["providerSessionId"] = Value::Null;

        let preserved_window = thread
            .get("contextUsage")
            .and_then(|u| u.get("window"))
            .cloned();
        thread["contextUsage"] =
            build_post_compaction_context_usage(preserved_window, res.tokens_after, now);
        if res.tokens_after > 0 {
            if let Some(obj) = thread.get_mut("usage").and_then(Value::as_object_mut) {
                obj.insert("contextUsedTokens".to_string(), json!(res.tokens_after));
            }
        }

        upsert_item(thread, &item);
        touch(thread);
        thread
            .get("revision")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    };

    crate::chat::runtime::prompt_cache_clock::idle_compaction_registry()
        .record_compaction_completed(&clean_id, (res.tokens_after > 0).then_some(res.tokens_after), now);
    super::compaction_audit::record_thread_compaction_audit(
        &item_id,
        &clean_id,
        trigger,
        audit_engine,
        "compacted",
        Some(res.tokens_before),
        Some(res.tokens_after),
        "deterministic",
        started.elapsed().as_millis() as u64,
        res.masked_tool_outputs as u64,
        res.dropped_reasoning_blocks as u64,
        None,
    );
    invalidate_session_lockfree(super::state::session_manager(), &clean_id);
    invalidate_thread_projection_cache(&clean_id);
    persist();
    emit_thread_repaired_event(&clean_id, &next_revision, "compacted");

    Ok(json!({
        "ok": true,
        "skipped": false,
        "threadId": clean_id,
        "tokensBefore": res.tokens_before,
        "tokensAfter": res.tokens_after,
        "maskedToolOutputs": res.masked_tool_outputs,
        "droppedReasoningBlocks": res.dropped_reasoning_blocks,
        "keptTailFromIndex": raw_tail_index,
        "item": item,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn formats_checkpoint_prefix_only_when_non_empty() {
        let empty = json!({});
        assert_eq!(format_compaction_checkpoint_prefix(&empty), None);

        let blank = json!({
            "compactionCheckpoint": { "markdown": "   \n  " }
        });
        assert_eq!(format_compaction_checkpoint_prefix(&blank), None);

        let populated = json!({
            "compactionCheckpoint": { "markdown": "## Objective\n- Ship T3" }
        });
        assert_eq!(
            format_compaction_checkpoint_prefix(&populated),
            Some("[Compacted Thread State]\n## Objective\n- Ship T3".to_string())
        );
    }

    #[test]
    fn converts_items_skipping_compaction_dividers_and_hidden_notes() {
        let raw = vec![
            json!({ "id": "u1", "kind": "user", "text": "Hello" }),
            json!({ "id": "cmp1", "kind": "compaction", "text": "Context compacted" }),
            json!({ "id": "h1", "kind": "note", "text": "secret", "hidden": true }),
            json!({ "id": "ic1", "kind": "user", "text": "/compact", "internalCompaction": true }),
            json!({ "id": "i1", "kind": "internal", "text": "internal" }),
            json!({ "id": "t1", "kind": "tool", "toolName": "bash", "text": "err", "exitCode": 1 }),
        ];
        let (out, raw_indices) = thread_items_to_compactable_with_indices(&raw);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].id, "u1");
        assert!(!out[0].failed);
        assert_eq!(out[1].id, "t1");
        assert_eq!(out[1].tool_name.as_deref(), Some("bash"));
        assert!(out[1].failed);
        assert_eq!(raw_indices, vec![0, 5]);
        assert_eq!(map_compactable_index_to_raw(1, &raw_indices, raw.len()), 5);
        assert_eq!(map_compactable_index_to_raw(2, &raw_indices, raw.len()), 6);
    }

    #[test]
    fn incremental_slice_respects_reset_index_and_post_compaction_usage_records_estimate() {
        let thread = json!({
            "contextResetItemCount": 2,
            "compactionCheckpoint": {
                "markdown": "## Objective\n- Initial ask: Build context ring v2"
            },
            "items": [
                { "id": "old-u0", "kind": "user", "text": "Old compacted user turn" },
                { "id": "old-t0", "kind": "tool", "text": "Old huge tool output" },
                { "id": "cur-u1", "kind": "user", "text": "Current follow-up turn" },
                { "id": "cmp-1", "kind": "compaction", "text": "Compacted while idle" },
                { "id": "cur-a1", "kind": "assistant", "text": "Current answer" },
            ]
        });

        let (entries, abs_indices, total_len, prior_cp) = extract_active_compactable_slice(&thread);
        assert_eq!(total_len, 5);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].id, "cur-u1");
        assert_eq!(entries[1].id, "cur-a1");
        assert_eq!(abs_indices, vec![2, 4]);
        assert_eq!(map_compactable_index_to_raw(1, &abs_indices, total_len), 4);
        assert!(prior_cp.as_deref().unwrap().contains("Build context ring v2"));

        let merged_md = carry_prior_objective_line(prior_cp.as_deref(), "## Objective\n- Initial ask: Current follow-up turn");
        assert!(merged_md.contains("- Initial ask: Build context ring v2"));

        let window = json!({ "tokens": 1_048_576, "capturedAt": 100 });
        let post_est = build_post_compaction_context_usage(Some(window.clone()), 42_500, 999);
        assert_eq!(post_est["window"]["tokens"], 1_048_576);
        assert_eq!(post_est["used"]["kind"], "estimate");
        assert_eq!(post_est["used"]["usage"]["inputTokens"], 42_500);
        assert_eq!(post_est["used"]["capturedAt"], 999);

        let post_zero = build_post_compaction_context_usage(Some(window), 0, 1000);
        assert_eq!(post_zero["used"]["kind"], "unknown");
    }
}
