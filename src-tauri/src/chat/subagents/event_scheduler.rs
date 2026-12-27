use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::Value;

pub(super) const SUBAGENT_EVENT_COALESCE_MS: u64 = 75;
const MAX_SEEN_RUNS: usize = 512;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum EventChannel {
    Subagent,
    Swarm,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
enum CoalesceKey {
    Run {
        thread_id: String,
        subagent_id: String,
    },
    Steps {
        thread_id: String,
        subagent_id: String,
    },
    Swarm {
        thread_id: String,
    },
}

struct PendingEntry {
    channel: EventChannel,
    payload: Value,
    deadline: Instant,
    seq: u64,
}

#[derive(Default)]
struct SchedulerState {
    pending: HashMap<CoalesceKey, PendingEntry>,
    seen_runs: HashSet<String>,
    next_seq: u64,
    stopped: bool,
}

impl SchedulerState {
    fn mark_seen(&mut self, run_key: &str) {
        if run_key.is_empty() {
            return;
        }
        if self.seen_runs.len() >= MAX_SEEN_RUNS && !self.seen_runs.contains(run_key) {
            self.seen_runs.clear();
        }
        self.seen_runs.insert(run_key.to_string());
    }

    fn drain_for_run(&mut self, thread_id: &str, subagent_id: &str) -> Vec<(u64, EventChannel, Value)> {
        let mut drained = Vec::new();
        if subagent_id.is_empty() {
            return drained;
        }
        let run_key = CoalesceKey::Run {
            thread_id: thread_id.to_string(),
            subagent_id: subagent_id.to_string(),
        };
        if let Some(entry) = self.pending.remove(&run_key) {
            drained.push((entry.seq, entry.channel, entry.payload));
        }
        let steps_key = CoalesceKey::Steps {
            thread_id: thread_id.to_string(),
            subagent_id: subagent_id.to_string(),
        };
        if let Some(entry) = self.pending.remove(&steps_key) {
            drained.push((entry.seq, entry.channel, entry.payload));
        }
        drained.sort_by_key(|(seq, _, _)| *seq);
        drained
    }

    fn enqueue_coalesced(
        &mut self,
        key: CoalesceKey,
        channel: EventChannel,
        payload: Value,
        deadline: Instant,
        merge_steps: bool,
    ) -> bool {
        self.next_seq = self.next_seq.wrapping_add(1);
        let seq = self.next_seq;
        if let Some(existing) = self.pending.get_mut(&key) {
            if merge_steps {
                merge_steps_payload(&mut existing.payload, payload);
            } else {
                existing.payload = payload;
            }
            existing.seq = seq;
            // Preserve the original window deadline so continuous ticks flush
            // every SUBAGENT_EVENT_COALESCE_MS instead of starving indefinitely.
            return false;
        }
        let prev_min = self.pending.values().map(|e| e.deadline).min();
        self.pending.insert(
            key,
            PendingEntry {
                channel,
                payload,
                deadline,
                seq,
            },
        );
        prev_min.is_none_or(|min| deadline < min)
    }
}

pub(super) struct SubagentEventScheduler {
    shared: Arc<(Mutex<SchedulerState>, Condvar)>,
    window: Duration,
    emitter: Arc<dyn Fn(EventChannel, Value) + Send + Sync>,
}

impl SubagentEventScheduler {
    pub(super) fn new<F>(window: Duration, emitter: F) -> Self
    where
        F: Fn(EventChannel, Value) + Send + Sync + 'static,
    {
        Self {
            shared: Arc::new((Mutex::new(SchedulerState::default()), Condvar::new())),
            window,
            emitter: Arc::new(emitter),
        }
    }

    pub(super) fn spawn_worker(&self, name: &str) {
        let shared = Arc::clone(&self.shared);
        let emitter = Arc::clone(&self.emitter);
        let _ = std::thread::Builder::new()
            .name(name.to_string())
            .spawn(move || Self::run_loop(shared, emitter));
    }

    fn run_loop(
        shared: Arc<(Mutex<SchedulerState>, Condvar)>,
        emitter: Arc<dyn Fn(EventChannel, Value) + Send + Sync>,
    ) {
        let (lock, cvar) = &*shared;
        let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
        loop {
            let next_deadline = state.pending.values().map(|e| e.deadline).min();
            let Some(earliest) = next_deadline else {
                if state.stopped {
                    break;
                }
                state = cvar.wait(state).unwrap_or_else(|e| e.into_inner());
                continue;
            };
            let now = Instant::now();
            if earliest <= now {
                let due = drain_due_locked(&mut state, now);
                drop(state);
                for (_, channel, payload) in due {
                    emitter(channel, payload);
                }
                state = lock.lock().unwrap_or_else(|e| e.into_inner());
                if state.stopped && state.pending.is_empty() {
                    break;
                }
            } else {
                if state.stopped {
                    break;
                }
                let wait_for = earliest.saturating_duration_since(now);
                let (next_state, _) = cvar
                    .wait_timeout(state, wait_for)
                    .unwrap_or_else(|e| e.into_inner());
                state = next_state;
            }
        }
    }

    pub(super) fn enqueue(&self, channel: EventChannel, payload: Value) {
        self.enqueue_at(channel, payload, Instant::now());
    }

    pub(super) fn enqueue_at(&self, channel: EventChannel, payload: Value, now: Instant) {
        let kind = payload.get("kind").and_then(Value::as_str).unwrap_or("");
        let thread_id = payload
            .get("threadId")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        if thread_id.is_empty() {
            (self.emitter)(channel, payload);
            return;
        }

        let mut immediate: Vec<(EventChannel, Value)> = Vec::new();
        let mut should_notify = false;

        {
            let (lock, _) = &*self.shared;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());

            match kind {
                "subagentRunRemoved" => {
                    let subagent_id = extract_subagent_id(&payload);
                    if !subagent_id.is_empty() {
                        for (_, ch, p) in state.drain_for_run(&thread_id, &subagent_id) {
                            immediate.push((ch, p));
                        }
                        state.seen_runs.remove(&format!("{thread_id}:{subagent_id}"));
                    }
                    immediate.push((channel, payload));
                }
                "subagentItemUpserted" => {
                    let subagent_id = payload
                        .pointer("/item/subagentMeta/subagentId")
                        .and_then(Value::as_str)
                        .or_else(|| {
                            payload
                                .pointer("/item/subagentMeta/childThreadId")
                                .and_then(Value::as_str)
                        })
                        .unwrap_or("")
                        .to_string();
                    if !subagent_id.is_empty() {
                        for (_, ch, p) in state.drain_for_run(&thread_id, &subagent_id) {
                            immediate.push((ch, p));
                        }
                    }
                    immediate.push((channel, payload));
                }
                "subagentRunUpdated" => {
                    let subagent_id = extract_subagent_id(&payload);
                    let status = payload
                        .pointer("/run/status")
                        .and_then(Value::as_str)
                        .or_else(|| payload.get("status").and_then(Value::as_str));
                    let run_key = if subagent_id.is_empty() {
                        String::new()
                    } else {
                        format!("{thread_id}:{subagent_id}")
                    };

                    if is_terminal_status(status) {
                        state.mark_seen(&run_key);
                        for (_, ch, p) in state.drain_for_run(&thread_id, &subagent_id) {
                            immediate.push((ch, p));
                        }
                        immediate.push((channel, payload));
                    } else if subagent_id.is_empty() || !state.seen_runs.contains(&run_key) {
                        state.mark_seen(&run_key);
                        immediate.push((channel, payload));
                    } else {
                        should_notify = state.enqueue_coalesced(
                            CoalesceKey::Run {
                                thread_id,
                                subagent_id,
                            },
                            channel,
                            payload,
                            now + self.window,
                            false,
                        );
                    }
                }
                "subagentStepsUpdated" => {
                    let subagent_id = extract_subagent_id(&payload);
                    let status = payload.get("status").and_then(Value::as_str);
                    let run_key = if subagent_id.is_empty() {
                        String::new()
                    } else {
                        format!("{thread_id}:{subagent_id}")
                    };

                    if is_terminal_status(status) {
                        state.mark_seen(&run_key);
                        let run_ck = CoalesceKey::Run {
                            thread_id: thread_id.clone(),
                            subagent_id: subagent_id.clone(),
                        };
                        if let Some(entry) = state.pending.remove(&run_ck) {
                            immediate.push((entry.channel, entry.payload));
                        }
                        let steps_ck = CoalesceKey::Steps {
                            thread_id,
                            subagent_id,
                        };
                        if let Some(mut pending_steps) = state.pending.remove(&steps_ck) {
                            merge_steps_payload(&mut pending_steps.payload, payload);
                            immediate.push((pending_steps.channel, pending_steps.payload));
                        } else {
                            immediate.push((channel, payload));
                        }
                    } else if subagent_id.is_empty() || !state.seen_runs.contains(&run_key) {
                        state.mark_seen(&run_key);
                        immediate.push((channel, payload));
                    } else {
                        should_notify = state.enqueue_coalesced(
                            CoalesceKey::Steps {
                                thread_id,
                                subagent_id,
                            },
                            channel,
                            payload,
                            now + self.window,
                            true,
                        );
                    }
                }
                "swarmStateUpdated" => {
                    should_notify = state.enqueue_coalesced(
                        CoalesceKey::Swarm { thread_id },
                        channel,
                        payload,
                        now + self.window,
                        false,
                    );
                }
                _ => {
                    immediate.push((channel, payload));
                }
            }
        }

        if should_notify {
            let (_, cvar) = &*self.shared;
            cvar.notify_one();
        }
        for (ch, p) in immediate {
            (self.emitter)(ch, p);
        }
    }

    #[cfg(test)]
    pub(super) fn flush_due_at(&self, now: Instant) -> usize {
        let due = {
            let (lock, _) = &*self.shared;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            drain_due_locked(&mut state, now)
        };
        let count = due.len();
        for (_, ch, p) in due {
            (self.emitter)(ch, p);
        }
        count
    }

    #[cfg(test)]
    pub(super) fn flush_all(&self) -> usize {
        let due = {
            let (lock, _) = &*self.shared;
            let mut state = lock.lock().unwrap_or_else(|e| e.into_inner());
            let mut all: Vec<(u64, EventChannel, Value)> = state
                .pending
                .drain()
                .map(|(_, e)| (e.seq, e.channel, e.payload))
                .collect();
            all.sort_by_key(|(seq, _, _)| *seq);
            all
        };
        let count = due.len();
        for (_, ch, p) in due {
            (self.emitter)(ch, p);
        }
        count
    }
}

fn drain_due_locked(state: &mut SchedulerState, now: Instant) -> Vec<(u64, EventChannel, Value)> {
    let due_keys: Vec<CoalesceKey> = state
        .pending
        .iter()
        .filter(|(_, e)| e.deadline <= now)
        .map(|(k, _)| k.clone())
        .collect();
    let mut due = Vec::with_capacity(due_keys.len());
    for key in due_keys {
        if let Some(entry) = state.pending.remove(&key) {
            due.push((entry.seq, entry.channel, entry.payload));
        }
    }
    due.sort_by_key(|(seq, _, _)| *seq);
    due
}

fn extract_subagent_id(payload: &Value) -> String {
    payload
        .get("subagentId")
        .and_then(Value::as_str)
        .or_else(|| payload.pointer("/run/subagentId").and_then(Value::as_str))
        .or_else(|| payload.get("childThreadId").and_then(Value::as_str))
        .or_else(|| payload.pointer("/run/childThreadId").and_then(Value::as_str))
        .or_else(|| payload.get("parentToolCallId").and_then(Value::as_str))
        .or_else(|| payload.pointer("/run/parentToolCallId").and_then(Value::as_str))
        .unwrap_or("")
        .trim()
        .to_string()
}

pub(super) fn is_terminal_status(status: Option<&str>) -> bool {
    matches!(
        status,
        Some("completed" | "failed" | "killed" | "cancelled" | "error")
    )
}

pub(super) fn merge_steps_payload(existing: &mut Value, incoming: Value) {
    let (Some(ex_obj), Value::Object(in_obj)) = (existing.as_object_mut(), incoming) else {
        return;
    };

    for (key, value) in in_obj {
        match key.as_str() {
            "items" => {
                let incoming_items = match value {
                    Value::Array(arr) => arr,
                    _ => continue,
                };
                if incoming_items.is_empty() {
                    continue;
                }
                let ex_items = ex_obj
                    .entry("items".to_string())
                    .or_insert_with(|| Value::Array(Vec::new()));
                if let Value::Array(arr) = ex_items {
                    merge_item_list(arr, incoming_items);
                } else {
                    *ex_items = Value::Array(incoming_items);
                }
            }
            "stepCount" => {
                let prev = ex_obj.get("stepCount").and_then(Value::as_u64).unwrap_or(0);
                let next = value.as_u64().unwrap_or(0);
                ex_obj.insert(key, Value::from(prev.max(next)));
            }
            "recentSteps" => {
                if value.as_array().is_some_and(|a| !a.is_empty()) {
                    ex_obj.insert(key, value);
                }
            }
            _ => {
                if !value.is_null() {
                    ex_obj.insert(key, value);
                }
            }
        }
    }
}

fn merge_item_list(existing: &mut Vec<Value>, incoming: Vec<Value>) {
    let mut index_by_id: HashMap<String, usize> = HashMap::with_capacity(existing.len());
    for (idx, item) in existing.iter().enumerate() {
        if let Some(id) = item.get("id").and_then(Value::as_str) {
            index_by_id.insert(id.to_string(), idx);
        }
    }
    for (in_idx, item) in incoming.into_iter().enumerate() {
        let id = item
            .get("id")
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("#{in_idx}"));
        if let Some(&pos) = index_by_id.get(&id) {
            existing[pos] = item;
        } else {
            let pos = existing.len();
            index_by_id.insert(id, pos);
            existing.push(item);
        }
    }
}

/// Zero-allocation deterministic structural hash directly over `&serde_json::Value`.
pub(super) fn json_value_fingerprint(value: &Value) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    hash_json_value(value, &mut hasher);
    hasher.finish()
}

fn hash_json_value<H: Hasher>(value: &Value, hasher: &mut H) {
    match value {
        Value::Null => 0u8.hash(hasher),
        Value::Bool(b) => {
            1u8.hash(hasher);
            b.hash(hasher);
        }
        Value::Number(n) => {
            2u8.hash(hasher);
            if let Some(u) = n.as_u64() {
                0u8.hash(hasher);
                u.hash(hasher);
            } else if let Some(i) = n.as_i64() {
                1u8.hash(hasher);
                i.hash(hasher);
            } else if let Some(f) = n.as_f64() {
                2u8.hash(hasher);
                f.to_bits().hash(hasher);
            }
        }
        Value::String(s) => {
            3u8.hash(hasher);
            s.len().hash(hasher);
            s.as_bytes().hash(hasher);
        }
        Value::Array(arr) => {
            4u8.hash(hasher);
            arr.len().hash(hasher);
            for item in arr {
                hash_json_value(item, hasher);
            }
        }
        Value::Object(map) => {
            5u8.hash(hasher);
            map.len().hash(hasher);
            for (k, v) in map {
                k.len().hash(hasher);
                k.as_bytes().hash(hasher);
                hash_json_value(v, hasher);
            }
        }
    }
}

static GLOBAL_SCHEDULER: OnceLock<SubagentEventScheduler> = OnceLock::new();

fn global_scheduler() -> &'static SubagentEventScheduler {
    GLOBAL_SCHEDULER.get_or_init(|| {
        let scheduler = SubagentEventScheduler::new(
            Duration::from_millis(SUBAGENT_EVENT_COALESCE_MS),
            super::events::emit_raw_event,
        );
        scheduler.spawn_worker("kite-subagent-event-flush");
        scheduler
    })
}

pub(super) fn enqueue_event(channel: EventChannel, payload: Value) {
    global_scheduler().enqueue(channel, payload);
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn make_scheduler() -> (SubagentEventScheduler, Arc<Mutex<Vec<(EventChannel, Value)>>>) {
        let captured = Arc::new(Mutex::new(Vec::new()));
        let sink = Arc::clone(&captured);
        let scheduler = SubagentEventScheduler::new(
            Duration::from_millis(SUBAGENT_EVENT_COALESCE_MS),
            move |ch, payload| {
                sink.lock().unwrap().push((ch, payload));
            },
        );
        (scheduler, captured)
    }

    #[test]
    fn coalesces_20_progress_ticks_into_single_flush_per_window() {
        let (scheduler, captured) = make_scheduler();
        let t0 = Instant::now();

        // First-seen run creation bypasses immediately (0ms).
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunUpdated",
                "threadId": "t-1",
                "subagentId": "sub-1",
                "run": { "subagentId": "sub-1", "status": "running", "stepCount": 0 }
            }),
            t0,
        );
        assert_eq!(captured.lock().unwrap().len(), 1);

        // 20 rapid progress ticks within 50ms coalesce to 1 flush at 75ms.
        for i in 1..=20 {
            scheduler.enqueue_at(
                EventChannel::Subagent,
                json!({
                    "kind": "subagentRunUpdated",
                    "threadId": "t-1",
                    "subagentId": "sub-1",
                    "run": { "subagentId": "sub-1", "status": "running", "stepCount": i }
                }),
                t0 + Duration::from_millis(i),
            );
        }
        assert_eq!(captured.lock().unwrap().len(), 1);

        assert_eq!(scheduler.flush_due_at(t0 + Duration::from_millis(50)), 0);
        assert_eq!(scheduler.flush_due_at(t0 + Duration::from_millis(76)), 1);

        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 2, "21 ticks -> 1 creation + 1 coalesced (>=90% reduction)");
        assert_eq!(events[1].1["run"]["stepCount"], 20);
    }

    #[test]
    fn merges_step_deltas_deduped_by_item_id_preserving_order() {
        let (scheduler, captured) = make_scheduler();
        let t0 = Instant::now();

        // Register run as seen so subsequent step updates coalesce.
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunUpdated",
                "threadId": "t-1",
                "subagentId": "sub-steps",
                "run": { "subagentId": "sub-steps", "status": "running" }
            }),
            t0,
        );
        captured.lock().unwrap().clear();

        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentStepsUpdated",
                "threadId": "t-1",
                "subagentId": "sub-steps",
                "status": "running",
                "stepCount": 2,
                "items": [
                    { "id": "a", "text": "v1" },
                    { "id": "b", "text": "v1" }
                ]
            }),
            t0 + Duration::from_millis(10),
        );
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentStepsUpdated",
                "threadId": "t-1",
                "subagentId": "sub-steps",
                "status": "running",
                "stepCount": 3,
                "items": [
                    { "id": "b", "text": "v2" },
                    { "id": "c", "text": "v1" }
                ]
            }),
            t0 + Duration::from_millis(25),
        );

        assert_eq!(captured.lock().unwrap().len(), 0);
        assert_eq!(scheduler.flush_due_at(t0 + Duration::from_millis(90)), 1);

        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].1["stepCount"], 3);
        let items = events[0].1["items"].as_array().unwrap();
        assert_eq!(items.len(), 3);
        assert_eq!(items[0]["id"], "a");
        assert_eq!(items[1]["id"], "b");
        assert_eq!(items[1]["text"], "v2");
        assert_eq!(items[2]["id"], "c");
    }

    #[test]
    fn terminal_and_removal_bypass_immediately_and_preserve_ordering() {
        let (scheduler, captured) = make_scheduler();
        let t0 = Instant::now();

        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunUpdated",
                "threadId": "t-ord",
                "subagentId": "sub-ord",
                "run": { "subagentId": "sub-ord", "status": "running", "stepCount": 0 }
            }),
            t0,
        );
        captured.lock().unwrap().clear();

        // Queue coalesced progress + steps.
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunUpdated",
                "threadId": "t-ord",
                "subagentId": "sub-ord",
                "run": { "subagentId": "sub-ord", "status": "running", "stepCount": 4 }
            }),
            t0 + Duration::from_millis(5),
        );
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentStepsUpdated",
                "threadId": "t-ord",
                "subagentId": "sub-ord",
                "status": "running",
                "stepCount": 4,
                "items": [{ "id": "s4", "text": "done" }]
            }),
            t0 + Duration::from_millis(6),
        );
        assert_eq!(captured.lock().unwrap().len(), 0);

        // Terminal update flushes pending events first, then emits terminal immediately.
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunUpdated",
                "threadId": "t-ord",
                "subagentId": "sub-ord",
                "run": { "subagentId": "sub-ord", "status": "completed", "stepCount": 5 }
            }),
            t0 + Duration::from_millis(10),
        );

        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 3);
        assert_eq!(events[0].1["kind"], "subagentRunUpdated");
        assert_eq!(events[0].1["run"]["stepCount"], 4);
        assert_eq!(events[1].1["kind"], "subagentStepsUpdated");
        assert_eq!(events[2].1["kind"], "subagentRunUpdated");
        assert_eq!(events[2].1["run"]["status"], "completed");
        drop(events);

        // Queue another update and immediately remove -> flushes then emits removal.
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunUpdated",
                "threadId": "t-ord",
                "subagentId": "sub-ord",
                "run": { "subagentId": "sub-ord", "status": "running", "stepCount": 6 }
            }),
            t0 + Duration::from_millis(15),
        );
        scheduler.enqueue_at(
            EventChannel::Subagent,
            json!({
                "kind": "subagentRunRemoved",
                "threadId": "t-ord",
                "subagentId": "sub-ord"
            }),
            t0 + Duration::from_millis(16),
        );
        let events = captured.lock().unwrap();
        assert_eq!(events.last().unwrap().1["kind"], "subagentRunRemoved");
    }

    #[test]
    fn coalesces_swarm_state_updates_on_swarm_channel_only() {
        let (scheduler, captured) = make_scheduler();
        let t0 = Instant::now();

        for i in 0..10 {
            scheduler.enqueue_at(
                EventChannel::Swarm,
                json!({
                    "kind": "swarmStateUpdated",
                    "threadId": "t-swarm",
                    "swarmState": { "swarmId": "sw-1", "posts": i }
                }),
                t0 + Duration::from_millis(i * 3),
            );
        }
        assert_eq!(captured.lock().unwrap().len(), 0);
        assert_eq!(scheduler.flush_due_at(t0 + Duration::from_millis(76)), 1);

        let events = captured.lock().unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].0, EventChannel::Swarm);
        assert_eq!(events[0].1["swarmState"]["posts"], 9);
    }

    #[test]
    fn structural_fingerprint_is_deterministic_and_distinguishes_shapes() {
        let a = json!({ "id": "1", "nested": [true, 42, { "x": "ab", "y": "c" }] });
        let b = json!({ "nested": [true, 42, { "y": "c", "x": "ab" }], "id": "1" });
        let c = json!({ "id": "1", "nested": [true, 42, { "x": "a", "y": "bc" }] });
        let d = json!({ "id": "1", "nested": [true, 42.0, { "x": "ab", "y": "c" }] });

        assert_eq!(json_value_fingerprint(&a), json_value_fingerprint(&b));
        assert_ne!(json_value_fingerprint(&a), json_value_fingerprint(&c));
        assert_ne!(json_value_fingerprint(&a), json_value_fingerprint(&d));
    }
}
