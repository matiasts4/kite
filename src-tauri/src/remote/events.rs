use crate::remote::auth::now_unix_ms;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::Duration;
use tokio::sync::{broadcast, oneshot, watch};

const EVENT_BUS_CAPACITY: usize = 512;
const WATCHER_POLL_INTERVAL_MS: u64 = 120;
const ACTIVITY_WATCHER_INTERVAL_MS: u64 = 1000;
pub const CONTEXT_UPDATED_THROTTLE_MS: i64 = 3_000;

pub const GOVERNANCE_EVENT_MAPPINGS: [(&str, &str); 3] = [
    ("kite:estop-changed", "estop_changed"),
    ("kite:agent-pending-writes-changed", "agent_pending_writes_changed"),
    ("kite:agent-learning-review-finished", "agent_learning_review_finished"),
];

pub fn map_governance_event_name(internal_event: &str) -> Option<&'static str> {
    GOVERNANCE_EVENT_MAPPINGS
        .iter()
        .find(|(tauri_ev, _)| *tauri_ev == internal_event)
        .map(|(_, mobile_ev)| *mobile_ev)
}

fn parse_tauri_event_payload(raw: &str) -> Value {
    serde_json::from_str::<Value>(raw).unwrap_or_else(|_| Value::String(raw.to_string()))
}

#[derive(Debug, Clone)]
pub struct RemotePushEvent {
    pub event: String,
    pub seq: u64,
    pub ts: i64,
    pub thread_id: Option<String>,
    pub payload: Value,
}

impl RemotePushEvent {
    pub fn to_wire_json(&self) -> String {
        json!({
            "type": "event",
            "event": self.event,
            "seq": self.seq,
            "ts": self.ts,
            "payload": self.payload,
        })
        .to_string()
    }
}

pub struct RemoteEventBus {
    tx: broadcast::Sender<RemotePushEvent>,
    seq: AtomicU64,
    next_conn_id: AtomicU64,
    connected_count: AtomicUsize,
    device_killers: Mutex<HashMap<String, Vec<(u64, watch::Sender<bool>)>>>,
    pending_argos: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    pending_proactive_resolves: Mutex<HashMap<String, oneshot::Sender<Value>>>,
    thread_subscribers: Mutex<HashMap<String, usize>>,
    active_watchers: Mutex<HashMap<String, bool>>,
    initial_cursors: Mutex<HashMap<String, (String, u64)>>,
    last_context_updated_ms: Mutex<HashMap<String, i64>>,
    governance_bridge_installed: AtomicBool,
    self_weak: OnceLock<Weak<Self>>,
    notified_approvals: Mutex<HashMap<String, String>>,
    notified_finished: Mutex<HashMap<String, (String, String)>>,
}

impl RemoteEventBus {
    pub fn new() -> Arc<Self> {
        let (tx, _) = broadcast::channel(EVENT_BUS_CAPACITY);
        let bus = Arc::new(Self {
            tx,
            seq: AtomicU64::new(1),
            next_conn_id: AtomicU64::new(1),
            connected_count: AtomicUsize::new(0),
            device_killers: Mutex::new(HashMap::new()),
            pending_argos: Mutex::new(HashMap::new()),
            pending_proactive_resolves: Mutex::new(HashMap::new()),
            thread_subscribers: Mutex::new(HashMap::new()),
            active_watchers: Mutex::new(HashMap::new()),
            initial_cursors: Mutex::new(HashMap::new()),
            last_context_updated_ms: Mutex::new(HashMap::new()),
            governance_bridge_installed: AtomicBool::new(false),
            self_weak: OnceLock::new(),
            notified_approvals: Mutex::new(HashMap::new()),
            notified_finished: Mutex::new(HashMap::new()),
        });
        let _ = bus.self_weak.set(Arc::downgrade(&bus));
        bus.ensure_governance_event_bridge();
        bus
    }

    pub fn ensure_governance_event_bridge(&self) {
        if self.governance_bridge_installed.swap(true, Ordering::SeqCst) {
            return;
        }
        let Some(app) = crate::get_app_handle() else {
            // Headless mode routes governance events directly via `forward_internal_governance_event`.
            return;
        };
        let Some(bus) = self.self_weak.get().and_then(Weak::upgrade) else {
            self.governance_bridge_installed.store(false, Ordering::SeqCst);
            return;
        };
        use tauri::Listener;
        for (tauri_event, mobile_event) in GOVERNANCE_EVENT_MAPPINGS {
            let bus_c = Arc::clone(&bus);
            let remote_event = mobile_event.to_string();
            let _id = app.listen(tauri_event, move |ev| {
                let payload = parse_tauri_event_payload(ev.payload());
                bus_c.publish(&remote_event, payload);
            });
        }
    }

    pub fn forward_internal_governance_event(&self, internal_event: &str, payload: Value) -> bool {
        let Some(remote_event) = map_governance_event_name(internal_event) else {
            return false;
        };
        self.publish(remote_event, payload);
        true
    }

    pub fn publish_estop_changed(&self, status: &crate::estop::EstopStatus) {
        let payload = serde_json::to_value(status)
            .unwrap_or_else(|_| json!({ "active": status.active }));
        self.publish("estop_changed", payload);
    }

    pub fn publish_agent_pending_writes_changed(&self, agent_id: &str, pending_count: usize) {
        self.publish(
            "agent_pending_writes_changed",
            json!({
                "agentId": agent_id,
                "pendingCount": pending_count,
            }),
        );
    }

    pub fn publish_agent_learning_review_finished(&self, payload: Value) {
        self.publish("agent_learning_review_finished", payload);
    }

    pub fn subscribe_events(&self) -> broadcast::Receiver<RemotePushEvent> {
        self.ensure_governance_event_bridge();
        self.tx.subscribe()
    }

    pub fn publish(&self, event: impl Into<String>, payload: Value) {
        self.emit_internal(None, event.into(), payload);
    }

    pub fn publish_for_thread(
        &self,
        thread_id: impl Into<String>,
        event: impl Into<String>,
        payload: Value,
    ) {
        self.emit_internal(Some(thread_id.into()), event.into(), payload);
    }

    pub fn publish_thread_summary_updated(&self, thread_id: &str, summary: Value) {
        self.publish_for_thread(
            thread_id,
            "thread.summary_updated",
            json!({
                "threadId": thread_id,
                "summary": summary,
            }),
        );
    }

    /// Broadcasts `thread.approval_required` to all connected clients (not only active thread
    /// subscribers) so background phone notifications fire for desktop-started runs, deduplicating
    /// repeated polls of the same approval key.
    pub fn publish_thread_approval(
        &self,
        thread_id: &str,
        title: &str,
        profile_id: Option<&str>,
        approval: &Value,
    ) {
        let key = approval_dedup_key(approval);
        {
            let mut guard = self.notified_approvals.lock().unwrap_or_else(|e| e.into_inner());
            if guard.get(thread_id).map(String::as_str) == Some(key.as_str()) {
                return;
            }
            guard.insert(thread_id.to_string(), key);
        }
        self.publish(
            "thread.approval_required",
            json!({
                "threadId": thread_id,
                "title": title,
                "profileId": profile_id,
                "approval": approval,
            }),
        );
    }

    pub fn publish_context_updated(&self, workspace_id: Option<&str>, payload: Value) -> bool {
        self.publish_context_updated_at(workspace_id, payload, now_unix_ms())
    }

    pub fn publish_context_updated_at(
        &self,
        workspace_id: Option<&str>,
        mut payload: Value,
        now_ms: i64,
    ) -> bool {
        let scope_key = workspace_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("__global__")
            .to_string();
        {
            let mut map = self
                .last_context_updated_ms
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(&last_ms) = map.get(&scope_key) {
                if now_ms.saturating_sub(last_ms) < CONTEXT_UPDATED_THROTTLE_MS {
                    return false;
                }
            }
            map.insert(scope_key, now_ms);
        }
        if let Some(obj) = payload.as_object_mut() {
            if let Some(ws) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
                obj.entry("workspaceId").or_insert_with(|| json!(ws));
            }
        }
        self.publish("context.updated", payload);
        true
    }

    pub fn clear_thread_approval_dedup(&self, thread_id: &str) {
        let mut guard = self.notified_approvals.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(thread_id);
    }

    /// Broadcasts `thread.finished` to all connected clients with optional thread metadata so
    /// mobile notifications can name the thread/agent without requiring prior thread subscription.
    pub fn publish_thread_finished(
        &self,
        thread_id: &str,
        run_id: &str,
        status: &str,
        title: &str,
        profile_id: Option<&str>,
    ) {
        let dedup = (run_id.to_string(), status.to_string());
        {
            let mut guard = self.notified_finished.lock().unwrap_or_else(|e| e.into_inner());
            if guard.get(thread_id) == Some(&dedup) {
                return;
            }
            guard.insert(thread_id.to_string(), dedup);
        }
        self.publish(
            "thread.finished",
            json!({
                "threadId": thread_id,
                "runId": run_id,
                "status": status,
                "title": title,
                "profileId": profile_id,
            }),
        );
    }

    pub fn has_active_watcher(&self, thread_id: &str) -> bool {
        self.active_watchers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(thread_id)
    }

    fn emit_internal(&self, thread_id: Option<String>, event: String, payload: Value) {
        let seq = self.seq.fetch_add(1, Ordering::Relaxed);
        let ts = now_unix_ms();
        let _ = self.tx.send(RemotePushEvent {
            event,
            seq,
            ts,
            thread_id,
            payload,
        });
    }

    pub fn next_seq_and_ts(&self) -> (u64, i64) {
        (self.seq.fetch_add(1, Ordering::Relaxed), now_unix_ms())
    }

    pub fn register_connection(&self, device_id: &str) -> (u64, watch::Receiver<bool>) {
        self.ensure_governance_event_bridge();
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed);
        let (kill_tx, kill_rx) = watch::channel(false);
        {
            let mut map = self.device_killers.lock().unwrap_or_else(|e| e.into_inner());
            map.entry(device_id.to_string())
                .or_default()
                .push((conn_id, kill_tx));
        }
        self.connected_count.fetch_add(1, Ordering::Relaxed);
        (conn_id, kill_rx)
    }

    pub fn unregister_connection(&self, device_id: &str, conn_id: u64) {
        let mut removed = false;
        {
            let mut map = self.device_killers.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(entries) = map.get_mut(device_id) {
                let before = entries.len();
                entries.retain(|(id, _)| *id != conn_id);
                removed = entries.len() != before;
                if entries.is_empty() {
                    map.remove(device_id);
                }
            }
        }
        if removed {
            let _ = self
                .connected_count
                .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |c| Some(c.saturating_sub(1)));
        }
    }

    pub fn connected_device_ids(&self) -> HashSet<String> {
        let map = self.device_killers.lock().unwrap_or_else(|e| e.into_inner());
        map.iter()
            .filter(|(_, conns)| !conns.is_empty())
            .map(|(id, _)| id.clone())
            .collect()
    }

    pub fn disconnect_device(&self, device_id: &str) {
        let killers = {
            let mut map = self.device_killers.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(device_id).unwrap_or_default()
        };
        let removed_count = killers.len();
        for (_, tx) in killers {
            let _ = tx.send(true);
        }
        if removed_count > 0 {
            let _ = self.connected_count.fetch_update(
                Ordering::Relaxed,
                Ordering::Relaxed,
                |c| Some(c.saturating_sub(removed_count)),
            );
        }
    }

    pub fn disconnect_all(&self) {
        let all = {
            let mut map = self.device_killers.lock().unwrap_or_else(|e| e.into_inner());
            std::mem::take(&mut *map)
        };
        for (_, entries) in all {
            for (_, tx) in entries {
                let _ = tx.send(true);
            }
        }
        self.connected_count.store(0, Ordering::Relaxed);
    }

    pub fn connected_clients(&self) -> usize {
        self.connected_count.load(Ordering::Relaxed)
    }

    pub fn register_argos_turn(&self, request_id: String) -> oneshot::Receiver<Value> {
        let (tx, rx) = oneshot::channel();
        let mut map = self.pending_argos.lock().unwrap_or_else(|e| e.into_inner());
        map.insert(request_id, tx);
        rx
    }

    pub fn resolve_argos_turn(&self, request_id: &str, payload: Value) -> bool {
        let sender = {
            let mut map = self.pending_argos.lock().unwrap_or_else(|e| e.into_inner());
            map.remove(request_id)
        };
        if let Some(tx) = sender {
            tx.send(payload).is_ok()
        } else {
            false
        }
    }

    pub fn cancel_argos_turn(&self, request_id: &str) {
        let mut map = self.pending_argos.lock().unwrap_or_else(|e| e.into_inner());
        map.remove(request_id);
    }

    pub fn register_proactive_resolve(&self, request_id: String) -> oneshot::Receiver<Value> {
        let (tx, rx) = oneshot::channel();
        let mut map = self
            .pending_proactive_resolves
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.insert(request_id, tx);
        rx
    }

    pub fn resolve_proactive_resolve(&self, request_id: &str, payload: Value) -> bool {
        let sender = {
            let mut map = self
                .pending_proactive_resolves
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.remove(request_id)
        };
        if let Some(tx) = sender {
            tx.send(payload).is_ok()
        } else {
            false
        }
    }

    pub fn cancel_proactive_resolve(&self, request_id: &str) {
        let mut map = self
            .pending_proactive_resolves
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.remove(request_id);
    }

    pub fn add_thread_subscriber(self: &Arc<Self>, thread_id: &str, initial_cursor: Option<(String, u64)>) {
        if let Some(cursor) = initial_cursor {
            let mut cursors = self.initial_cursors.lock().unwrap_or_else(|e| e.into_inner());
            cursors.entry(thread_id.to_string()).or_insert(cursor);
        }
        {
            let mut subs = self.thread_subscribers.lock().unwrap_or_else(|e| e.into_inner());
            let entry = subs.entry(thread_id.to_string()).or_insert(0);
            *entry += 1;
        }
        self.ensure_thread_watcher(thread_id.to_string());
    }

    pub fn remove_thread_subscriber(&self, thread_id: &str) {
        let mut subs = self.thread_subscribers.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(count) = subs.get_mut(thread_id) {
            if *count <= 1 {
                subs.remove(thread_id);
            } else {
                *count -= 1;
            }
        }
    }

    pub fn subscriber_count(&self, thread_id: &str) -> usize {
        self.thread_subscribers
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(thread_id)
            .copied()
            .unwrap_or(0)
    }

    pub fn ensure_thread_watcher(self: &Arc<Self>, thread_id: String) {
        if thread_id.trim().is_empty() {
            return;
        }
        {
            let mut watchers = self.active_watchers.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(recheck) = watchers.get_mut(&thread_id) {
                *recheck = true;
                return;
            }
            watchers.insert(thread_id.clone(), false);
        }
        let bus = Arc::clone(self);
        tokio::spawn(async move {
            run_thread_watcher(bus, thread_id).await;
        });
    }

    fn take_initial_cursor(&self, thread_id: &str) -> Option<(String, u64)> {
        self.initial_cursors
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(thread_id)
    }

    fn should_continue_or_remove_watcher(&self, thread_id: &str) -> bool {
        let mut watchers = self.active_watchers.lock().unwrap_or_else(|e| e.into_inner());
        if self.subscriber_count(thread_id) > 0 {
            if let Some(recheck) = watchers.get_mut(thread_id) {
                if *recheck {
                    *recheck = false;
                    return true;
                }
            }
        }
        watchers.remove(thread_id);
        false
    }
}

struct WatcherGuard {
    bus: Arc<RemoteEventBus>,
    thread_id: String,
    disarmed: bool,
}

impl Drop for WatcherGuard {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        let mut watchers = self.bus.active_watchers.lock().unwrap_or_else(|e| e.into_inner());
        watchers.remove(&self.thread_id);
    }
}

/// Captures a compact thread summary snapshot from persisted threads without mutating state.
pub fn thread_summary_snapshot(thread_id: &str) -> Option<Value> {
    let items = crate::persist::threads()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let thread = items
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))?;
    crate::chat::summary_of(thread)
}

/// Captures the current `(run_id, next_sequence)` for a thread without mutating `delivered_through`.
pub fn active_run_cursor(thread_id: &str) -> Option<(String, u64)> {
    let live = crate::chat::runtime::state::live_turns()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let run_id = live.by_thread.get(thread_id)?;
    let run = live.runs.get(run_id)?;
    Some((run_id.clone(), run.next_sequence))
}

/// Non-mutating snapshot reader over `live_turns()`.
/// Unlike `read_turn_updates()`, this never modifies `run.delivered_through` so Desktop
/// compaction cannot drop events before the Desktop UI consumes them.
pub fn snapshot_turn_updates_readonly(
    run_id: &str,
    after_sequence: u64,
) -> (Vec<Value>, u64, bool, bool, bool) {
    let live = crate::chat::runtime::state::live_turns()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    match live.runs.get(run_id) {
        Some(run) => {
            let first_seq = run
                .events
                .first()
                .and_then(|event| event.get("sequence"))
                .and_then(Value::as_u64);
            let resync_required = match first_seq {
                Some(first) => first > after_sequence.saturating_add(1),
                None => run.next_sequence > after_sequence,
            };
            let mut events: Vec<Value> = run
                .events
                .iter()
                .filter(|ev| ev.get("sequence").and_then(Value::as_u64).unwrap_or(0) > after_sequence)
                .take(33)
                .cloned()
                .collect();
            let has_more = events.len() > 32;
            if has_more {
                events.truncate(32);
            }
            let next_seq = events
                .last()
                .and_then(|ev| ev.get("sequence"))
                .and_then(Value::as_u64)
                .unwrap_or(if resync_required { run.next_sequence } else { after_sequence });
            (events, next_seq, has_more, run.finished && !has_more, resync_required)
        }
        None => (Vec::new(), after_sequence, false, true, true),
    }
}

/// Atomically pops the head `queuedRuns[0]` entry when `thread_id` is cleanly idle
/// (no active non-finished run, not stopped by builder, no pending approval/input/failure).
/// Returns `(profile_id, text, attachments, user_item_id)` if an item was popped.
pub(crate) fn pop_next_queued_run_if_eligible(
    thread_id: &str,
) -> Option<(Option<String>, String, Vec<Value>, Option<String>)> {
    {
        let live = crate::chat::runtime::state::live_turns()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(run_id) = live.by_thread.get(thread_id) {
            if live.runs.get(run_id).is_some_and(|r| !r.finished) {
                return None;
            }
        }
    }

    let mut items = crate::persist::threads()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let thread = items
        .iter_mut()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))?;

    if thread.get("status").and_then(Value::as_str) != Some("idle") {
        return None;
    }
    if thread
        .get("stoppedByBuilder")
        .and_then(Value::as_bool)
        .unwrap_or(false)
    {
        return None;
    }
    if thread.get("pendingApproval").is_some_and(|v| !v.is_null())
        || thread.get("pendingUserInput").is_some_and(|v| !v.is_null())
        || thread.get("turnFailure").is_some_and(|v| !v.is_null())
    {
        return None;
    }

    let queue = thread.get_mut("queuedRuns").and_then(Value::as_array_mut)?;
    if queue.is_empty() {
        return None;
    }

    let mut popped: Option<(String, Vec<Value>, Option<String>)> = None;
    while !queue.is_empty() {
        let head = queue.remove(0);
        let text = head
            .get("text")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("")
            .to_string();
        let attachments = crate::chat::parse_attachments(Some(&head));
        if text.is_empty() && attachments.is_empty() {
            continue;
        }
        let item_id = head
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|id| !id.is_empty() && *id != "queued")
            .map(str::to_string);
        popped = Some((text, attachments, item_id));
        break;
    }

    let (text, attachments, user_item_id) = popped?;
    let profile_id = thread
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some((profile_id, text, attachments, user_item_id))
}

fn try_pop_and_start_next_queued_run(thread_id: &str) -> Option<String> {
    let (profile_id, text, attachments, user_item_id) = pop_next_queued_run_if_eligible(thread_id)?;
    let res = crate::chat::runtime::turn::start_turn_with_display_prompt_and_user_id(
        thread_id,
        profile_id.as_deref(),
        &text,
        None,
        attachments,
        None,
        None,
        user_item_id.as_deref(),
    );
    res.get("runId").and_then(Value::as_str).map(str::to_string)
}

async fn emit_projected_snapshot(bus: &RemoteEventBus, thread_id: &str) -> Option<(String, bool)> {
    let tid = thread_id.to_string();
    let projected = tokio::task::spawn_blocking(move || {
        let raw = crate::chat::load_thread(&tid, None, "Chat Thread");
        crate::chat::subagents::project_thread_for_ipc(raw)
    })
    .await
    .ok()?;
    let st = projected
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("idle")
        .to_string();
    let waiting = projected.get("pendingApproval").is_some_and(|v| !v.is_null())
        || projected.get("pendingUserInput").is_some_and(|v| !v.is_null());
    bus.publish_for_thread(
        thread_id,
        "thread.snapshot",
        json!({ "threadId": thread_id, "thread": projected }),
    );
    Some((st, waiting))
}

async fn run_thread_watcher(bus: Arc<RemoteEventBus>, thread_id: String) {
    let mut guard = WatcherGuard {
        bus: Arc::clone(&bus),
        thread_id: thread_id.clone(),
        disarmed: false,
    };

    let mut active_run_id: Option<String> = None;
    let mut after_sequence: u64 = 0;
    let mut last_approval_key: Option<String> = None;
    let mut last_input_key: Option<String> = None;
    let mut last_summary_state_key: Option<String> = None;
    let mut idle_polls: u32 = 0;

    loop {
        if bus.subscriber_count(&thread_id) == 0 {
            break;
        }

        let live_snapshot: Option<(String, bool, u64)> = {
            let live = crate::chat::runtime::state::live_turns()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            live.by_thread.get(&thread_id).and_then(|run_id| {
                live.runs
                    .get(run_id)
                    .map(|run| (run_id.clone(), run.finished, run.next_sequence))
            })
        };

        let (
            thread_status,
            thread_title,
            thread_profile_id,
            thread_workspace_id,
            thread_unread,
            pending_approval,
            user_input_key,
        ) = {
            let items = crate::persist::threads()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if let Some(thread) = items
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
            {
                let st = thread.get("status").and_then(Value::as_str).unwrap_or("idle").to_string();
                let title = thread.get("title").and_then(Value::as_str).unwrap_or("Chat").to_string();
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
                let unread = thread.get("unread").and_then(Value::as_bool).unwrap_or(false);
                let approval = thread.get("pendingApproval").filter(|v| !v.is_null()).cloned();
                let u_key = thread
                    .get("pendingUserInput")
                    .filter(|v| !v.is_null())
                    .map(|u| {
                        u.get("requestId")
                            .or_else(|| u.get("request_id"))
                            .and_then(Value::as_str)
                            .map(str::to_string)
                            .unwrap_or_else(|| u.to_string())
                    });
                (st, title, profile_id, workspace_id, unread, approval, u_key)
            } else {
                ("idle".to_string(), "Chat".to_string(), None, None, false, None, None)
            }
        };

        let approval_state_key = pending_approval
            .as_ref()
            .and_then(|a| {
                a.get("requestId")
                    .or_else(|| a.get("id"))
                    .or_else(|| a.get("title"))
                    .and_then(Value::as_str)
            })
            .unwrap_or("");
        let summary_state_key = format!(
            "{}|{}|{}|{}",
            thread_status,
            thread_unread,
            approval_state_key,
            user_input_key.as_deref().unwrap_or("")
        );
        if last_summary_state_key
            .as_deref()
            .is_some_and(|prev| prev != summary_state_key)
        {
            if let Some(summary) = thread_summary_snapshot(&thread_id) {
                bus.publish_thread_summary_updated(&thread_id, summary);
            }
        }
        last_summary_state_key = Some(summary_state_key);

        if let Some(approval) = pending_approval.as_ref() {
            let key = approval_dedup_key(approval);
            if last_approval_key.as_deref() != Some(key.as_str()) {
                last_approval_key = Some(key);
                bus.publish_thread_approval(
                    &thread_id,
                    &thread_title,
                    thread_profile_id.as_deref(),
                    approval,
                );
            }
        } else {
            if last_approval_key.take().is_some() {
                bus.clear_thread_approval_dedup(&thread_id);
            }
        }

        if user_input_key != last_input_key {
            let appeared = user_input_key.is_some();
            last_input_key = user_input_key.clone();
            if appeared {
                let _ = emit_projected_snapshot(&bus, &thread_id).await;
            }
        }

        if let Some((run_id, run_finished, _)) = live_snapshot {
            idle_polls = 0;
            if active_run_id.as_deref() != Some(run_id.as_str()) {
                active_run_id = Some(run_id.clone());
                after_sequence = match bus.take_initial_cursor(&thread_id) {
                    Some((cursor_run, cursor_seq)) if cursor_run == run_id => cursor_seq,
                    _ => 0,
                };
            }

            let mut was_cancelled = false;
            let mut had_error = false;
            let mut settled = run_finished;

            loop {
                let (events, next_seq, has_more, finished_now, resync_required) =
                    snapshot_turn_updates_readonly(&run_id, after_sequence);

                if resync_required {
                    let _ = emit_projected_snapshot(&bus, &thread_id).await;
                    after_sequence = next_seq;
                    if finished_now {
                        settled = true;
                    }
                    break;
                }

                if !events.is_empty() {
                    for ev in &events {
                        if ev.get("kind").and_then(Value::as_str) == Some("finished")
                            && ev.get("stoppedByBuilder").and_then(Value::as_bool) == Some(true)
                        {
                            was_cancelled = true;
                        }
                        if ev.get("kind").and_then(Value::as_str) == Some("status")
                            && ev.get("status").and_then(Value::as_str) == Some("error")
                        {
                            had_error = true;
                        }
                    }
                    after_sequence = next_seq;
                    bus.publish_for_thread(
                        &thread_id,
                        "thread.delta",
                        json!({ "threadId": thread_id, "runId": run_id, "events": events, "nextSequence": next_seq }),
                    );
                }

                if finished_now {
                    settled = true;
                }
                if !has_more {
                    break;
                }
            }

            if settled {
                let mut settled_status = thread_status.clone();
                let mut settled_waiting = pending_approval.is_some() || user_input_key.is_some();
                if let Some((st, waiting)) = emit_projected_snapshot(&bus, &thread_id).await {
                    settled_status = st;
                    settled_waiting = waiting;
                }
                let final_status = if was_cancelled {
                    "cancelled"
                } else if settled_status == "waiting" || settled_waiting {
                    "waiting"
                } else if had_error || settled_status == "error" {
                    "error"
                } else {
                    "idle"
                };
                bus.publish_thread_finished(
                    &thread_id,
                    &run_id,
                    final_status,
                    &thread_title,
                    thread_profile_id.as_deref(),
                );
                if let Some(summary) = thread_summary_snapshot(&thread_id) {
                    bus.publish_thread_summary_updated(&thread_id, summary);
                }
                bus.publish_context_updated(
                    thread_workspace_id.as_deref(),
                    json!({ "threadId": thread_id, "reason": "thread_finished" }),
                );
                let mut started_next_queued = false;
                if final_status == "idle" {
                    let tid_drain = thread_id.clone();
                    if let Ok(Some(_next_run_id)) =
                        tokio::task::spawn_blocking(move || try_pop_and_start_next_queued_run(&tid_drain)).await
                    {
                        started_next_queued = true;
                        let _ = emit_projected_snapshot(&bus, &thread_id).await;
                    }
                }
                if started_next_queued {
                    active_run_id = None;
                    after_sequence = 0;
                    idle_polls = 0;
                    continue;
                }
                if !bus.should_continue_or_remove_watcher(&thread_id) {
                    guard.disarmed = true;
                    return;
                }
                active_run_id = None;
                continue;
            }
        } else {
            if let Some(run_id) = active_run_id.take() {
                let final_status = if thread_status == "waiting"
                    || pending_approval.is_some()
                    || user_input_key.is_some()
                {
                    "waiting"
                } else if thread_status == "error" {
                    "error"
                } else {
                    "idle"
                };
                let _ = emit_projected_snapshot(&bus, &thread_id).await;
                bus.publish_thread_finished(
                    &thread_id,
                    &run_id,
                    final_status,
                    &thread_title,
                    thread_profile_id.as_deref(),
                );
                if let Some(summary) = thread_summary_snapshot(&thread_id) {
                    bus.publish_thread_summary_updated(&thread_id, summary);
                }
                bus.publish_context_updated(
                    thread_workspace_id.as_deref(),
                    json!({ "threadId": thread_id, "reason": "thread_finished" }),
                );
                let mut started_next_queued = false;
                if final_status == "idle" {
                    let tid_drain = thread_id.clone();
                    if let Ok(Some(_next_run_id)) =
                        tokio::task::spawn_blocking(move || try_pop_and_start_next_queued_run(&tid_drain)).await
                    {
                        started_next_queued = true;
                        let _ = emit_projected_snapshot(&bus, &thread_id).await;
                    }
                }
                if started_next_queued {
                    after_sequence = 0;
                    idle_polls = 0;
                    continue;
                }
                if !bus.should_continue_or_remove_watcher(&thread_id) {
                    guard.disarmed = true;
                    return;
                }
                continue;
            }
            idle_polls += 1;
            if thread_status != "running" && idle_polls >= 2 {
                if !bus.should_continue_or_remove_watcher(&thread_id) {
                    guard.disarmed = true;
                    return;
                }
                idle_polls = 0;
                continue;
            }
        }

        tokio::time::sleep(Duration::from_millis(WATCHER_POLL_INTERVAL_MS)).await;
    }
}

fn approval_dedup_key(approval: &Value) -> String {
    approval
        .get("requestId")
        .or_else(|| approval.get("id"))
        .or_else(|| approval.get("title"))
        .and_then(Value::as_str)
        .unwrap_or("approval")
        .to_string()
}

/// Watches desktop-wide live runs and pending approvals while at least one remote client is
/// connected, broadcasting `thread.approval_required` and `thread.finished` for threads that
/// are not currently open/subscribed on the phone.
pub fn spawn_activity_watcher(
    bus: Arc<RemoteEventBus>,
    mut shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tracked_runs: HashMap<String, String> = HashMap::new();
        let mut tracked_approvals: HashSet<String> = HashSet::new();
        let mut ticker = tokio::time::interval(Duration::from_millis(ACTIVITY_WATCHER_INTERVAL_MS));
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ticker.tick().await;

        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    if bus.connected_clients() == 0 {
                        tracked_runs.clear();
                        tracked_approvals.clear();
                        continue;
                    }

                    let active_runs: HashMap<String, (String, bool)> = {
                        let live = crate::chat::runtime::state::live_turns()
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        live.by_thread
                            .iter()
                            .filter_map(|(tid, rid)| {
                                live.runs
                                    .get(rid)
                                    .map(|run| (tid.clone(), (rid.clone(), run.finished)))
                            })
                            .collect()
                    };

                    let thread_snapshots: HashMap<String, (String, String, Option<String>, Option<Value>, bool)> = {
                        let items = crate::persist::threads()
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        items
                            .iter()
                            .filter_map(|t| {
                                let id = t.get("id").and_then(Value::as_str)?.to_string();
                                let st = t.get("status").and_then(Value::as_str).unwrap_or("idle").to_string();
                                let title = t.get("title").and_then(Value::as_str).unwrap_or("Chat").to_string();
                                let profile_id = t
                                    .get("profileId")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(str::to_string);
                                let approval = t.get("pendingApproval").filter(|v| !v.is_null()).cloned();
                                let has_input = t.get("pendingUserInput").is_some_and(|v| !v.is_null());
                                Some((id, (st, title, profile_id, approval, has_input)))
                            })
                            .collect()
                    };

                    let mut current_approvals: HashSet<String> = HashSet::new();
                    for (tid, (_st, title, profile_id, approval, _has_input)) in &thread_snapshots {
                        if let Some(apr) = approval {
                            current_approvals.insert(tid.clone());
                            if !bus.has_active_watcher(tid) {
                                bus.publish_thread_approval(tid, title, profile_id.as_deref(), apr);
                            }
                        }
                    }
                    for prev_tid in tracked_approvals.difference(&current_approvals) {
                        if !bus.has_active_watcher(prev_tid) {
                            bus.clear_thread_approval_dedup(prev_tid);
                        }
                    }
                    tracked_approvals = current_approvals;

                    let mut finished_tids: Vec<(String, String)> = Vec::new();
                    for (tid, (rid, is_finished)) in &active_runs {
                        if *is_finished {
                            if !bus.has_active_watcher(tid) {
                                finished_tids.push((tid.clone(), rid.clone()));
                            }
                            tracked_runs.remove(tid);
                        } else {
                            tracked_runs.insert(tid.clone(), rid.clone());
                        }
                    }
                    let disappeared: Vec<(String, String)> = tracked_runs
                        .iter()
                        .filter(|(tid, _)| !active_runs.contains_key(*tid))
                        .map(|(tid, rid)| (tid.clone(), rid.clone()))
                        .collect();
                    for (tid, rid) in disappeared {
                        tracked_runs.remove(&tid);
                        if !bus.has_active_watcher(&tid) {
                            finished_tids.push((tid, rid));
                        }
                    }

                    for (tid, rid) in finished_tids {
                        let (st, title, profile_id, approval, has_input) = thread_snapshots
                            .get(&tid)
                            .cloned()
                            .unwrap_or_else(|| ("idle".to_string(), "Chat".to_string(), None, None, false));
                        let final_status = if st == "waiting" || approval.is_some() || has_input {
                            "waiting"
                        } else if st == "error" {
                            "error"
                        } else if st == "cancelled" {
                            "cancelled"
                        } else {
                            "idle"
                        };
                        bus.publish_thread_finished(
                            &tid,
                            &rid,
                            final_status,
                            &title,
                            profile_id.as_deref(),
                        );
                    }
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::RemoteEventBus;
    use serde_json::json;

    #[test]
    fn thread_approval_and_finished_broadcast_globally_and_deduplicate() {
        let bus = RemoteEventBus::new();
        let mut rx = bus.subscribe_events();

        let apr = json!({ "id": "apr-1", "title": "Run tests" });
        bus.publish_thread_approval("t-bg", "Refactor auth", Some("agent-arch"), &apr);
        // Duplicate with same approval key is suppressed
        bus.publish_thread_approval("t-bg", "Refactor auth", Some("agent-arch"), &apr);

        let ev1 = rx.try_recv().expect("approval event");
        assert!(ev1.thread_id.is_none(), "must broadcast globally to unsubscribed clients");
        assert_eq!(ev1.event, "thread.approval_required");
        assert_eq!(ev1.payload["threadId"], "t-bg");
        assert_eq!(ev1.payload["profileId"], "agent-arch");
        assert!(rx.try_recv().is_err(), "duplicate approval must be suppressed");

        // Clearing dedup allows re-notifying a later approval
        bus.clear_thread_approval_dedup("t-bg");
        bus.publish_thread_approval("t-bg", "Refactor auth", Some("agent-arch"), &apr);
        assert!(rx.try_recv().is_ok());

        bus.publish_thread_finished("t-bg", "run-1", "idle", "Refactor auth", Some("agent-arch"));
        bus.publish_thread_finished("t-bg", "run-1", "idle", "Refactor auth", Some("agent-arch"));
        let ev2 = rx.try_recv().expect("finished event");
        assert!(ev2.thread_id.is_none(), "must broadcast globally to unsubscribed clients");
        assert_eq!(ev2.event, "thread.finished");
        assert_eq!(ev2.payload["status"], "idle");
        assert_eq!(ev2.payload["title"], "Refactor auth");
        assert_eq!(ev2.payload["profileId"], "agent-arch");
        assert!(rx.try_recv().is_err(), "duplicate finished must be suppressed");
    }
}
