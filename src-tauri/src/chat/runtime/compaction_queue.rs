//! Compaction-safe turn queueing and single-owner post-compaction queue handoff.
//!
//! Prevents user prompts sent during active compaction (or the brief post-compaction
//! deterministic fallback window) from colliding with or cancelling compaction, and
//! ensures queued prompts auto-dispatch once compaction settles (success or failure)
//! even across thread switches.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use uuid::Uuid;

use super::context_pipeline::{active_compaction_run_id_for_thread, is_compaction_active_for_thread};
use super::prompt_cache_clock::idle_compaction_registry;
use super::state::{is_thread_runtime_active, live_turns, SendBinding};
use super::thread_compaction_ipc::{emit_thread_repaired_event, CompactionTrigger};
use crate::chat::threads::touch;
use crate::chat::utils::{chat_log, now_ms};
use crate::persist::{persist, threads};

const MAX_QUEUED_RUNS: usize = 32;

#[derive(Debug, Clone)]
struct QueuedDispatchMeta {
    display_text: String,
    prompt: String,
    display_prompt: Option<String>,
    profile_id: Option<String>,
    routine_id: Option<String>,
    binding: Option<SendBinding>,
}

#[derive(Debug, Clone)]
pub(crate) struct ClaimedQueuedRun {
    pub id: String,
    pub prompt: String,
    pub display_prompt: Option<String>,
    pub attachments: Vec<Value>,
    pub profile_id: Option<String>,
    pub routine_id: Option<String>,
    pub binding: Option<SendBinding>,
}

fn handoff_active_threads() -> &'static Mutex<HashSet<String>> {
    static ACTIVE: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    ACTIVE.get_or_init(|| Mutex::new(HashSet::new()))
}

fn queued_dispatch_meta() -> &'static Mutex<HashMap<String, QueuedDispatchMeta>> {
    static META: OnceLock<Mutex<HashMap<String, QueuedDispatchMeta>>> = OnceLock::new();
    META.get_or_init(|| Mutex::new(HashMap::new()))
}

#[cfg(test)]
type TestDispatchSink = Box<dyn Fn(&str, ClaimedQueuedRun) + Send + Sync>;

#[cfg(test)]
fn test_dispatch_hooks() -> &'static Mutex<HashMap<String, TestDispatchSink>> {
    static HOOKS: OnceLock<Mutex<HashMap<String, TestDispatchSink>>> = OnceLock::new();
    HOOKS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// RAII guard keeping `thread_id` marked as in post-compaction handoff until dropped.
pub(crate) struct CompactionHandoffGuard {
    thread_id: String,
    active: bool,
}

impl CompactionHandoffGuard {
    pub(crate) fn inactive() -> Self {
        Self {
            thread_id: String::new(),
            active: false,
        }
    }

    pub(crate) fn begin(thread_id: &str) -> Self {
        if thread_id.is_empty() {
            return Self::inactive();
        }
        if let Ok(mut set) = handoff_active_threads().lock() {
            set.insert(thread_id.to_string());
        }
        Self {
            thread_id: thread_id.to_string(),
            active: true,
        }
    }
}

impl Drop for CompactionHandoffGuard {
    fn drop(&mut self) {
        if self.active && !self.thread_id.is_empty() {
            if let Ok(mut set) = handoff_active_threads().lock() {
                set.remove(&self.thread_id);
            }
            self.active = false;
        }
    }
}

pub fn is_handoff_active(thread_id: &str) -> bool {
    handoff_active_threads()
        .lock()
        .ok()
        .is_some_and(|set| set.contains(thread_id))
}

pub fn is_compaction_or_handoff_active(thread_id: &str) -> bool {
    is_compaction_active_for_thread(thread_id) || is_handoff_active(thread_id)
}

fn binding_from_thread(thread: &Value) -> Option<SendBinding> {
    let connection_id = thread
        .get("connectionId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let supported_endpoint = thread
        .get("supportedEndpoint")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    if connection_id.is_none() && supported_endpoint.is_none() {
        None
    } else {
        Some(SendBinding {
            connection_id,
            supported_endpoint,
        })
    }
}

/// Guards `start_turn` against colliding with an active compaction run or post-compaction
/// fallback handoff. Non-compaction prompts are safely appended to `thread.queuedRuns`
/// while duplicate bare `/compact` commands return the active compaction run idempotently.
pub(crate) fn try_queue_behind_active_compaction(
    thread_id: &str,
    profile_id: Option<&str>,
    prompt: &str,
    display_prompt: Option<&str>,
    attachments: &[Value],
    routine_id: Option<&str>,
    binding: Option<&SendBinding>,
) -> Option<Value> {
    let active_run_id = active_compaction_run_id_for_thread(thread_id);
    let in_handoff = is_handoff_active(thread_id);
    if active_run_id.is_none() && !in_handoff {
        return None;
    }

    let returned_run_id = active_run_id.unwrap_or_else(|| {
        live_turns()
            .lock()
            .ok()
            .and_then(|live| live.by_thread.get(thread_id).cloned())
            .unwrap_or_default()
    });

    if attachments.is_empty() && super::compact_prompt::is_bare_compaction_command(prompt) {
        let snapshot = threads()
            .lock()
            .ok()
            .and_then(|store| {
                store
                    .iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                    .cloned()
            })
            .unwrap_or_else(|| json!({ "id": thread_id, "status": "running" }));
        chat_log(&format!(
            "compaction_queue: ignored duplicate compaction command on thread={thread_id}"
        ));
        return Some(json!({
            "schemaVersion": 1,
            "runId": returned_run_id,
            "compactionAlreadyActive": true,
            "thread": snapshot,
        }));
    }

    let visible_text = display_prompt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(prompt)
        .trim();
    if visible_text.is_empty() && attachments.is_empty() {
        return None;
    }

    let queued_id = format!("q-{}-{}", now_ms(), &Uuid::new_v4().simple().to_string()[..6]);
    let mut entry = json!({
        "id": queued_id,
        "text": visible_text,
        "createdAtUnixMs": now_ms(),
    });
    if !attachments.is_empty() {
        entry["attachments"] = Value::Array(attachments.to_vec());
    }

    if let Ok(mut meta) = queued_dispatch_meta().lock() {
        meta.insert(
            queued_id.clone(),
            QueuedDispatchMeta {
                display_text: visible_text.to_string(),
                prompt: prompt.to_string(),
                display_prompt: display_prompt.map(ToString::to_string),
                profile_id: profile_id.map(ToString::to_string),
                routine_id: routine_id.map(ToString::to_string),
                binding: binding.cloned(),
            },
        );
    }

    let thread_snap = {
        let mut store = threads().lock().unwrap();
        if let Some(thread) = store
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            let mut rows = thread
                .get("queuedRuns")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if rows.len() < MAX_QUEUED_RUNS {
                rows.push(entry);
            }
            thread["queuedRuns"] = Value::Array(rows);
            touch(thread);
            thread.clone()
        } else {
            return None;
        }
    };
    persist();
    chat_log(&format!(
        "compaction_queue: queued prompt id={queued_id} behind active compaction on thread={thread_id}"
    ));

    Some(json!({
        "schemaVersion": 1,
        "runId": returned_run_id,
        "queuedBehindCompaction": true,
        "queuedRunId": queued_id,
        "thread": thread_snap,
    }))
}

/// Atomically pops the first non-empty queued run from `thread["queuedRuns"]` under lock
/// and returns both the dispatch payload and the remaining `queuedRuns` JSON array.
pub(crate) fn claim_next_queued_run_locked(thread: &mut Value) -> Option<(ClaimedQueuedRun, Value)> {
    let fallback_profile = thread
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let fallback_binding = binding_from_thread(thread);

    loop {
        let row = {
            let queue = thread.get_mut("queuedRuns").and_then(Value::as_array_mut)?;
            if queue.is_empty() {
                return None;
            }
            queue.remove(0)
        };
        let remaining = thread
            .get("queuedRuns")
            .cloned()
            .unwrap_or_else(|| json!([]));

        let id = row
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("queued")
            .to_string();
        let text = row
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let attachments = crate::chat::parse_attachments(Some(&row));
        let meta = queued_dispatch_meta()
            .lock()
            .ok()
            .and_then(|mut map| map.remove(&id));

        let (prompt, display_prompt) = match meta.as_ref() {
            Some(m) if m.display_text == text => (m.prompt.clone(), m.display_prompt.clone()),
            _ => (text.clone(), None),
        };
        if prompt.trim().is_empty() && attachments.is_empty() {
            continue;
        }

        let claimed = ClaimedQueuedRun {
            id,
            prompt,
            display_prompt,
            attachments,
            profile_id: meta.as_ref().and_then(|m| m.profile_id.clone()).or(fallback_profile),
            routine_id: meta.as_ref().and_then(|m| m.routine_id.clone()),
            binding: meta.as_ref().and_then(|m| m.binding.clone()).or(fallback_binding),
        };
        return Some((claimed, remaining));
    }
}

fn dispatch_claimed_queued_run(thread_id: &str, claimed: ClaimedQueuedRun) {
    #[cfg(test)]
    if let Some(hook) = test_dispatch_hooks()
        .lock()
        .ok()
        .and_then(|mut hooks| hooks.remove(thread_id))
    {
        hook(thread_id, claimed);
        return;
    }

    let started = super::turn::start_turn_with_display_prompt_and_user_id(
        thread_id,
        claimed.profile_id.as_deref(),
        &claimed.prompt,
        claimed.display_prompt.as_deref(),
        claimed.attachments,
        claimed.routine_id.as_deref(),
        claimed.binding.as_ref(),
        None,
    );
    let rev = started
        .pointer("/thread/revision")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    emit_thread_repaired_event(thread_id, &rev, "queued_turn_started");
}

pub(crate) fn build_finished_event(
    ok: bool,
    stopped: bool,
    preserve_async_children: bool,
    was_compaction: bool,
    remaining_queued: Option<&Value>,
) -> Value {
    let mut ev = json!({
        "kind": "finished",
        "ok": ok && !stopped,
        "stoppedByBuilder": stopped && !preserve_async_children
    });
    if was_compaction {
        ev["wasCompaction"] = json!(true);
        if let Some(remaining) = remaining_queued {
            ev["compactionDrainingQueue"] = json!(true);
            ev["queuedRuns"] = remaining.clone();
        }
    }
    ev
}

pub(crate) fn spawn_delayed_auto_fallback(thread_id: String, before_hint: Option<u64>) {
    let _ = std::thread::Builder::new()
        .name("kite-auto-compact-fallback".to_string())
        .spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            if is_thread_runtime_active(&thread_id) {
                return;
            }
            if let Ok(res) = super::thread_compaction_ipc::compact_thread_context_with_trigger_and_engine(
                thread_id.clone(),
                None,
                CompactionTrigger::Auto,
                "native_fallback_kite_ctx",
            ) {
                let post = res
                    .get("tokensAfter")
                    .and_then(Value::as_u64)
                    .or(before_hint);
                idle_compaction_registry()
                    .record_compaction_completed(&thread_id, post, now_ms());
            }
        });
}

/// Runs any scheduled post-compaction deterministic fallback and then dispatches the
/// claimed queued prompt (or any prompt queued during the fallback window) after dropping
/// the handoff guard.
pub(crate) fn spawn_post_compaction_handoff(
    thread_id: String,
    needs_auto_fallback: bool,
    tokens_before_hint: Option<u64>,
    claimed: Option<ClaimedQueuedRun>,
    handoff_guard: CompactionHandoffGuard,
) {
    if !needs_auto_fallback && claimed.is_none() {
        drop(handoff_guard);
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-compaction-handoff".to_string())
        .spawn(move || {
            let mut next_to_dispatch = claimed;
            if needs_auto_fallback {
                if next_to_dispatch.is_some() || !is_thread_runtime_active(&thread_id) {
                    if let Ok(res) = super::thread_compaction_ipc::compact_thread_context_with_trigger_and_engine(
                        thread_id.clone(),
                        None,
                        CompactionTrigger::Auto,
                        "native_fallback_kite_ctx",
                    ) {
                        let post = res
                            .get("tokensAfter")
                            .and_then(Value::as_u64)
                            .or(tokens_before_hint);
                        idle_compaction_registry()
                            .record_compaction_completed(&thread_id, post, now_ms());
                    }
                }
                if next_to_dispatch.is_none() {
                    if let Ok(mut store) = threads().lock() {
                        if let Some(thread) = store
                            .iter_mut()
                            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
                        {
                            if let Some((late_claimed, _)) = claim_next_queued_run_locked(thread) {
                                touch(thread);
                                next_to_dispatch = Some(late_claimed);
                            }
                        }
                    }
                    if next_to_dispatch.is_some() {
                        persist();
                    }
                }
            }
            drop(handoff_guard);
            if let Some(queued) = next_to_dispatch {
                dispatch_claimed_queued_run(&thread_id, queued);
            }
        });
}

#[cfg(test)]
#[path = "compaction_queue_tests.rs"]
mod tests;
