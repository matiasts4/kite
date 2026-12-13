use crate::logger::log_trace;
use crate::session_resolver::{
    canonical_agent_engine, choose_restore_provider_id, detect_child_agent_in_shell,
    is_generic_shell_engine, read_persisted_terminal_sessions,
    resolve_provider_session_id_with_context, restore_grok_provider_id,
    upsert_persisted_terminal_session, upsert_persisted_terminal_session_clearing_provider,
    write_persisted_terminal_sessions, PersistedTerminalSession,
};
use crate::terminal::{
    bench_record_activity_event, bench_record_pty_bytes, bench_record_vt_feed,
    capture_terminal_lifecycle, capture_terminal_output, extract_osc_cwd, get_session_resolve_lock,
    get_terminals, now_unix_ms, snapshot_scrollback_for_attach, write_scrollback_file,
    MAX_SCROLLBACK_BYTES, TerminalInstance,
};
use portable_pty::Child as PtyChild;
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub const PTY_EXHAUSTION_DEBOUNCE_MS: i64 = 10_000;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PtyQuotaHealth {
    pub remaining_percent: f64,
    pub has_exhausted_window: bool,
}

#[derive(Debug, Clone, Default)]
pub struct PtyExhaustionSessionTracker {
    pub last_triggered_ms: Option<i64>,
    pub last_probe_ms: Option<i64>,
    pub recent_error_frames_ms: Vec<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PtyExhaustionDecision {
    Debounced,
    NeedsCorrelationProbe,
    TriggerAutoSwitch { reason: String },
}

static PTY_EXHAUSTION_TRACKERS: OnceLock<Mutex<HashMap<String, PtyExhaustionSessionTracker>>> =
    OnceLock::new();

fn pty_exhaustion_trackers() -> &'static Mutex<HashMap<String, PtyExhaustionSessionTracker>> {
    PTY_EXHAUSTION_TRACKERS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn is_agy_engine_label(engine: &str) -> bool {
    matches!(canonical_agent_engine(engine).as_str(), "antigravity" | "agy")
}

#[cfg_attr(test, allow(dead_code))]
fn is_in_memory_agy_terminal(inst: &TerminalInstance) -> bool {
    if is_agy_engine_label(&inst.engine) {
        return true;
    }
    if let Ok(guard) = inst.detected_agent_engine.try_lock() {
        if let Some(ref detected) = *guard {
            return is_agy_engine_label(detected);
        }
    }
    false
}

fn bytes_contain_exhaustion_hint(raw: &[u8]) -> bool {
    const NEEDLES: &[&[u8]] = &[
        b"429",
        b"quota",
        b"exhaust",
        b"limit",
        b"credits",
        b"tokens",
    ];
    NEEDLES
        .iter()
        .any(|needle| raw.windows(needle.len()).any(|w| w.eq_ignore_ascii_case(needle)))
}

fn line_looks_like_non_error_text(trimmed: &str, lower: &str) -> bool {
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.starts_with('+')
        || trimmed.starts_with('-')
        || trimmed.starts_with("@@")
        || lower.starts_with("diff --git")
    {
        return true;
    }
    if trimmed.starts_with("//")
        || trimmed.starts_with("/*")
        || trimmed.starts_with('*')
        || trimmed.starts_with("# ")
        || lower.contains(" // ")
    {
        return true;
    }
    if trimmed.starts_with("$ ") || trimmed.starts_with("> ") || lower.contains("cargo test ") {
        return true;
    }
    if lower.starts_with("test ")
        && (lower.ends_with("... ok")
            || lower.ends_with("... failed")
            || lower.contains("::tests::"))
    {
        return true;
    }
    if lower.contains("assert!")
        || lower.contains("assert_eq!")
        || lower.contains("detect_quota_exhaustion(")
        || lower.starts_with("let ")
        || lower.starts_with("const ")
        || lower.starts_with("pub fn ")
        || lower.starts_with("fn ")
        || lower.contains("=>")
        || (trimmed.contains("= \"") && trimmed.ends_with(';'))
    {
        return true;
    }
    [".rs:", ".ts:", ".tsx:", ".js:", ".jsx:", ".py:", ".go:"]
        .iter()
        .any(|ext| lower.contains(ext))
}

/// Detects genuine Antigravity CLI/API quota exhaustion error frames in ANSI-stripped
/// line text while rejecting unified diffs, source code snippets, and test output.
pub fn detect_agy_pty_cli_exhaustion(ansi_stripped_chunk: &str) -> Option<String> {
    for raw_line in ansi_stripped_chunk.split(|c| c == '\n' || c == '\r') {
        let trimmed = raw_line.trim();
        let lower = trimmed.to_lowercase();
        if line_looks_like_non_error_text(trimmed, &lower) {
            continue;
        }
        if let Some(reason) = crate::handoff::detect_quota_exhaustion("agy", trimmed) {
            return Some(reason);
        }
        if lower.contains("api error") && lower.contains("429") {
            return Some("Antigravity: Límite de tasa (API Error 429) alcanzado".to_string());
        }
    }
    None
}

/// Fast byte-level Antigravity PTY exhaustion detector safe to invoke from `spawn_pty_reader`:
/// skips ANSI decoding entirely unless exhaustion keywords exist, and preserves line breaks
/// before running `normalize_terminal_text` so diff/code guards remain accurate.
pub fn detect_agy_pty_exhaustion_from_bytes(raw_bytes: &[u8]) -> Option<String> {
    if !bytes_contain_exhaustion_hint(raw_bytes) {
        return None;
    }
    for raw_line in raw_bytes.split(|b| *b == b'\n' || *b == b'\r') {
        if raw_line.is_empty() {
            continue;
        }
        let normalized = crate::session_resolver::normalize_terminal_text(raw_line);
        if let Some(reason) = detect_agy_pty_cli_exhaustion(&normalized) {
            return Some(reason);
        }
    }
    None
}

pub fn evaluate_pty_exhaustion_decision(
    tracker: &mut PtyExhaustionSessionTracker,
    reason: &str,
    cached_quota: Option<PtyQuotaHealth>,
    threshold_percent: f64,
    now_ms: i64,
) -> PtyExhaustionDecision {
    if let Some(last) = tracker.last_triggered_ms {
        if now_ms.saturating_sub(last) < PTY_EXHAUSTION_DEBOUNCE_MS {
            return PtyExhaustionDecision::Debounced;
        }
    }

    tracker
        .recent_error_frames_ms
        .retain(|ts| now_ms.saturating_sub(*ts) < PTY_EXHAUSTION_DEBOUNCE_MS);
    tracker.recent_error_frames_ms.push(now_ms);

    let quota_confirmed = match cached_quota {
        Some(q) => q.has_exhausted_window || q.remaining_percent <= threshold_percent,
        None => false,
    };

    if quota_confirmed || tracker.recent_error_frames_ms.len() >= 2 {
        tracker.last_triggered_ms = Some(now_ms);
        tracker.recent_error_frames_ms.clear();
        return PtyExhaustionDecision::TriggerAutoSwitch {
            reason: reason.to_string(),
        };
    }

    tracker.last_probe_ms = Some(now_ms);
    PtyExhaustionDecision::NeedsCorrelationProbe
}

#[cfg(not(test))]
fn maybe_handle_agy_pty_exhaustion(
    session_id: &str,
    inst: &TerminalInstance,
    raw_bytes: &[u8],
    now_ms: i64,
) {
    if !is_in_memory_agy_terminal(inst) {
        return;
    }
    let Some(reason) = detect_agy_pty_exhaustion_from_bytes(raw_bytes) else {
        return;
    };

    let policy = crate::account_switcher::get_auto_switch_policy_in(
        &crate::account_switcher::profiles_root(),
        "agy",
    );
    if !policy.enabled {
        return;
    }

    let cached_quota = crate::account_switcher::get_cached_live_quota("agy").map(|q| {
        let has_exhausted_window = q
            .windows
            .iter()
            .any(|w| w.is_exhausted || w.remaining_percent <= 0.0);
        PtyQuotaHealth {
            remaining_percent: q.percent,
            has_exhausted_window,
        }
    });

    let decision = {
        let mut map = pty_exhaustion_trackers().lock().unwrap();
        let tracker = map.entry(session_id.to_string()).or_default();
        evaluate_pty_exhaustion_decision(
            tracker,
            &reason,
            cached_quota,
            policy.trigger_threshold_percent,
            now_ms,
        )
    };

    match decision {
        PtyExhaustionDecision::Debounced => {}
        PtyExhaustionDecision::NeedsCorrelationProbe => {
            std::thread::spawn(|| {
                let _ = crate::quota::get_subscription_quotas_direct(
                    Some(serde_json::json!({ "providers": ["antigravity"] })),
                    Some(true),
                );
            });
        }
        PtyExhaustionDecision::TriggerAutoSwitch { .. } => {
            std::thread::spawn(move || {
                let req = crate::account_switcher::auto_switch::AutoSwitchTriggerRequest {
                    provider: "agy".to_string(),
                    trigger_source: "pty_error".to_string(),
                    requested_model: None,
                    thread_id: None,
                    current_remaining_percent: Some(0.0),
                    has_exhausted_window: true,
                    now_unix_ms: crate::account_switcher::now_ms(),
                };
                let _ = crate::account_switcher::auto_switch::evaluate_auto_switch(req);
            });
        }
    }
}

#[cfg(test)]
fn maybe_handle_agy_pty_exhaustion(
    _session_id: &str,
    _inst: &TerminalInstance,
    _raw_bytes: &[u8],
    _now_ms: i64,
) {
}

pub static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

pub fn emit_terminal_activity(session_id: &str, seq: u64, exited: bool, exit_code: Option<i64>) {
    bench_record_activity_event();
    crate::core_daemon::notify_daemon_activity();
    emit_terminal_activity_to_webview(session_id, seq, exited, exit_code);
}

/// Invoked by `CoreConnection`'s `core-reader` thread in the GUI process when
/// `kite-core --daemon` pushes a `SNAPSHOT_BIN` or `CLOSE` frame over a channel.
pub fn emit_terminal_activity_from_core(
    session_id: &str,
    seq: u64,
    exited: bool,
    exit_code: Option<i64>,
) {
    bench_record_activity_event();
    emit_terminal_activity_to_webview(session_id, seq, exited, exit_code);
}

pub fn emit_terminal_activity_to_webview(
    session_id: &str,
    seq: u64,
    exited: bool,
    exit_code: Option<i64>,
) {
    let Some(app) = crate::get_app_handle() else {
        return;
    };
    use tauri::Emitter;
    let _ = app.emit(
        "terminal://activity",
        serde_json::json!({
            "sessionId": session_id,
            "seq": seq,
            "exited": exited,
            "exitCode": exit_code,
        }),
    );
}

pub fn emit_terminal_ui_event(event: &str, payload: serde_json::Value) {
    crate::core_daemon::broadcast_daemon_ui_event(event, payload.clone());
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(event, payload);
    }
}

pub fn notify_terminal_exit(session_id: &str, inst: &TerminalInstance, code: i64) {
    if inst.exit_notified.swap(true, Ordering::Relaxed) {
        return;
    }
    if let Ok(mut map) = pty_exhaustion_trackers().lock() {
        map.remove(session_id);
    }
    inst.lifecycle_stop.store(true, Ordering::Relaxed);
    if inst.suppress_exit_event.load(Ordering::Relaxed) {
        return;
    }
    let seq = inst.vt_engine.lock().ok().map(|vt| vt.seq()).unwrap_or(0);
    emit_terminal_activity(session_id, seq, true, Some(code));
    crate::background_tasks::on_terminal_exited(session_id, code);
}

pub fn try_child_exit(inst: &TerminalInstance) -> Option<i64> {
    let mut child = inst.child.lock().ok()?;
    match child.try_wait() {
        Ok(Some(status)) => Some(status.exit_code() as i64),
        _ => None,
    }
}

pub fn get_globally_claimed_provider_ids(current_session_id: &str) -> HashSet<String> {
    let mut claimed = HashSet::new();
    if let Ok(map) = get_terminals().lock() {
        for (sid, inst) in map.iter() {
            if sid != current_session_id {
                if let Ok(p) = inst.provider_session_id.lock() {
                    if let Some(ref pid) = *p {
                        if !pid.is_empty() {
                            claimed.insert(pid.clone());
                        }
                    }
                }
            }
        }
    }

    let persisted_map = read_persisted_terminal_sessions();
    for (sid, session) in persisted_map {
        if sid != current_session_id {
            if let Some(ref pid) = session.provider_session_id {
                if !pid.is_empty() {
                    claimed.insert(pid.clone());
                }
            }
        }
    }

    claimed
}

pub fn try_bind_provider_session_id(session_id: &str, inst: &TerminalInstance) -> Option<String> {
    let _resolve_guard = get_session_resolve_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    inst.last_bind_attempt_ms
        .store(now_unix_ms() as u64, Ordering::Relaxed);

    let root_pid = inst.child.lock().ok().and_then(|c| c.process_id());
    let detected_child = if is_generic_shell_engine(&inst.engine) {
        let child = root_pid.and_then(detect_child_agent_in_shell);
        if let Some(ref c) = child {
            inst.had_user_activity.store(true, Ordering::Relaxed);
            if let Ok(mut det) = inst.detected_agent_engine.lock() {
                *det = Some(c.clone());
            }
        } else {
            // For a generic shell, if no child agent is running, don't allow a stale or
            // false-positive text detection to persist as an active agent engine.
            let has_bound_prov = inst
                .provider_session_id
                .lock()
                .ok()
                .and_then(|p| p.clone())
                .is_some();
            if !has_bound_prov {
                if let Ok(mut det) = inst.detected_agent_engine.lock() {
                    *det = None;
                }
            }
        }
        child
    } else {
        None
    };

    let engine = if is_generic_shell_engine(&inst.engine) {
        detected_child
            .or_else(|| {
                let has_bound = inst
                    .provider_session_id
                    .lock()
                    .ok()
                    .and_then(|p| p.clone())
                    .is_some();
                if has_bound {
                    inst.detected_agent_engine.lock().ok().and_then(|d| d.clone())
                } else {
                    None
                }
            })
            .unwrap_or_else(|| canonical_agent_engine(&inst.engine))
    } else {
        inst.detected_agent_engine
            .lock()
            .ok()
            .and_then(|d| d.clone())
            .unwrap_or_else(|| canonical_agent_engine(&inst.engine))
    };

    let cwd = inst
        .live_cwd
        .lock()
        .ok()
        .map(|c| c.clone())
        .filter(|c| !c.is_empty())
        .unwrap_or_else(|| inst.cwd.clone());

    let last_input = inst.last_user_input.lock().ok().and_then(|l| l.clone());
    let ws_id = inst.workspace_id.lock().ok().and_then(|w| w.clone());
    let p_id = inst.pane_id.lock().ok().and_then(|p| p.clone());
    let had_activity = inst.had_user_activity.load(Ordering::Relaxed);

    if is_generic_shell_engine(&engine) {
        if had_activity {
            upsert_persisted_terminal_session(PersistedTerminalSession {
                session_id: session_id.to_string(),
                workspace_id: ws_id,
                pane_id: p_id,
                base_engine: inst.engine.clone(),
                active_engine: engine,
                provider_session_id: None,
                cwd,
                had_user_activity: true,
                last_user_input: last_input,
                spawned_at_unix_ms: inst.spawned_at_unix_ms,
                saved_at_unix_ms: now_unix_ms(),
            });
        }
        return None;
    }

    // Flush any unread output into scrollback so transcript/scrollback matching has the latest bytes
    let _ = snapshot_scrollback_for_attach(session_id, inst, false);

    let existing_prov = inst.provider_session_id.lock().ok().and_then(|p| p.clone());
    if let Some(ref pid) = existing_prov {
        return Some(pid.clone());
    }

    let claimed_ids = get_globally_claimed_provider_ids(session_id);
    let resolved = resolve_provider_session_id_with_context(
        &engine,
        &cwd,
        session_id,
        existing_prov.as_deref(),
        inst.spawned_at_unix_ms,
        &claimed_ids,
        root_pid,
        last_input.as_deref(),
    );

    if let Some(ref pid) = resolved {
        if let Ok(mut p) = inst.provider_session_id.lock() {
            *p = Some(pid.clone());
        }
        log_trace(&format!(
            "try_bind_provider_session_id: bound session {} to provider id {}",
            session_id, pid
        ));
    }

    let final_prov = resolved.clone().or(existing_prov);
    if had_activity || final_prov.is_some() {
        upsert_persisted_terminal_session(PersistedTerminalSession {
            session_id: session_id.to_string(),
            workspace_id: ws_id,
            pane_id: p_id,
            base_engine: inst.engine.clone(),
            active_engine: engine,
            provider_session_id: final_prov.clone(),
            cwd,
            had_user_activity: had_activity || final_prov.is_some(),
            last_user_input: last_input,
            spawned_at_unix_ms: inst.spawned_at_unix_ms,
            saved_at_unix_ms: now_unix_ms(),
        });
    }

    final_prov
}

pub fn maybe_bind_provider_session(session_id: &str, inst: &Arc<TerminalInstance>) {
    let now = now_unix_ms();
    let needs_bind = inst
        .provider_session_id
        .lock()
        .ok()
        .and_then(|p| p.clone())
        .is_none();
    let is_shell = is_generic_shell_engine(&inst.engine);
    let shell_has_agent = is_shell
        && inst
            .detected_agent_engine
            .lock()
            .ok()
            .and_then(|d| d.clone())
            .is_some();
    if !(needs_bind && (!is_shell || shell_has_agent)) {
        return;
    }
    let attempts = inst.bind_attempts.load(Ordering::Relaxed);
    if attempts >= 4 {
        return;
    }
    let last_attempt = inst.last_bind_attempt_ms.load(Ordering::Relaxed) as i64;
    let required_gap_ms = match attempts {
        0 => 1_200,
        1 => 3_500,
        2 => 8_000,
        _ => 18_000,
    };
    if now.saturating_sub(last_attempt) < required_gap_ms {
        return;
    }
    inst.last_bind_attempt_ms
        .store(now as u64, Ordering::Relaxed);
    inst.bind_attempts.fetch_add(1, Ordering::Relaxed);
    let sid = session_id.to_string();
    let inst = Arc::clone(inst);
    std::thread::spawn(move || {
        let _ = try_bind_provider_session_id(&sid, &inst);
    });
}

struct PaintFlushTask {
    due: Instant,
    session_id: String,
    inst: Arc<TerminalInstance>,
}

struct PaintFlushScheduler {
    queue: Mutex<Vec<PaintFlushTask>>,
    cvar: Condvar,
}

fn paint_flush_scheduler() -> &'static Arc<PaintFlushScheduler> {
    static SCHEDULER: OnceLock<Arc<PaintFlushScheduler>> = OnceLock::new();
    SCHEDULER.get_or_init(|| {
        let sched = Arc::new(PaintFlushScheduler {
            queue: Mutex::new(Vec::new()),
            cvar: Condvar::new(),
        });
        let worker_sched = Arc::clone(&sched);
        std::thread::Builder::new()
            .name("kite-pty-paint-flush".to_string())
            .spawn(move || {
                let s = worker_sched;
                let mut guard = s.queue.lock().unwrap();
                loop {
                    if guard.is_empty() {
                        guard = s.cvar.wait(guard).unwrap();
                        continue;
                    }
                    let now = Instant::now();
                    let next_due = guard.iter().map(|t| t.due).min().unwrap();
                    if next_due > now {
                        let (next_guard, _) = s
                            .cvar
                            .wait_timeout(guard, next_due.saturating_duration_since(now))
                            .unwrap();
                        guard = next_guard;
                        continue;
                    }
                    let mut ready = Vec::new();
                    let mut remaining = Vec::with_capacity(guard.len());
                    for task in guard.drain(..) {
                        if task.due <= now {
                            ready.push(task);
                        } else {
                            remaining.push(task);
                        }
                    }
                    *guard = remaining;
                    drop(guard);

                    for task in ready {
                        task.inst.paint_flush_armed.store(false, Ordering::Relaxed);
                        if !task.inst.presentation_live.load(Ordering::Relaxed) {
                            continue;
                        }
                        task.inst
                            .last_paint_emit_ms
                            .store(now_unix_ms() as u64, Ordering::Relaxed);
                        let seq = task
                            .inst
                            .vt_engine
                            .lock()
                            .ok()
                            .map(|vt| vt.seq())
                            .unwrap_or(0);
                        emit_terminal_activity(&task.session_id, seq, false, None);
                    }

                    guard = s.queue.lock().unwrap();
                }
            })
            .expect("spawn kite-pty-paint-flush thread");
        sched
    })
}

pub fn schedule_paint_activity(session_id: &str, inst: &Arc<TerminalInstance>, seq: u64) {
    if !inst.presentation_live.load(Ordering::Relaxed) {
        return;
    }
    let now = now_unix_ms() as u64;
    let last = inst.last_paint_emit_ms.load(Ordering::Relaxed);
    if now.saturating_sub(last) >= 16 {
        inst.last_paint_emit_ms.store(now, Ordering::Relaxed);
        emit_terminal_activity(session_id, seq, false, None);
        return;
    }
    if inst
        .paint_flush_armed
        .compare_exchange(false, true, Ordering::Relaxed, Ordering::Relaxed)
        .is_err()
    {
        return;
    }
    let wait = 16u64.saturating_sub(now.saturating_sub(last)).max(1);
    let sched = paint_flush_scheduler();
    if let Ok(mut queue) = sched.queue.lock() {
        queue.push(PaintFlushTask {
            due: Instant::now() + Duration::from_millis(wait),
            session_id: session_id.to_string(),
            inst: Arc::clone(inst),
        });
        sched.cvar.notify_one();
    }
}

struct LifecycleMonitor {
    entries: Mutex<Vec<(String, Arc<TerminalInstance>)>>,
    cvar: Condvar,
}

fn lifecycle_monitor() -> &'static Arc<LifecycleMonitor> {
    static MONITOR: OnceLock<Arc<LifecycleMonitor>> = OnceLock::new();
    MONITOR.get_or_init(|| {
        let mon = Arc::new(LifecycleMonitor {
            entries: Mutex::new(Vec::new()),
            cvar: Condvar::new(),
        });
        let worker_mon = Arc::clone(&mon);
        std::thread::Builder::new()
            .name("kite-pty-lifecycle".to_string())
            .spawn(move || {
                let m = worker_mon;
                loop {
                    let snapshot = {
                        let mut guard = m.entries.lock().unwrap();
                        while guard.is_empty() && !SHUTTING_DOWN.load(Ordering::Relaxed) {
                            guard = m.cvar.wait(guard).unwrap();
                        }
                        if SHUTTING_DOWN.load(Ordering::Relaxed) {
                            break;
                        }
                        guard.retain(|(_, inst)| !inst.lifecycle_stop.load(Ordering::Relaxed));
                        if guard.is_empty() {
                            continue;
                        }
                        guard.clone()
                    };

                    let mut finished_ids = Vec::new();
                    for (session_id, inst) in snapshot {
                        if inst.lifecycle_stop.load(Ordering::Relaxed)
                            || SHUTTING_DOWN.load(Ordering::Relaxed)
                        {
                            finished_ids.push(session_id);
                            continue;
                        }
                        maybe_bind_provider_session(&session_id, &inst);
                        if let Some(code) = try_child_exit(&inst) {
                            notify_terminal_exit(&session_id, &inst, code);
                            finished_ids.push(session_id);
                        }
                    }

                    let mut guard = m.entries.lock().unwrap();
                    if !finished_ids.is_empty() {
                        guard.retain(|(sid, inst)| {
                            !inst.lifecycle_stop.load(Ordering::Relaxed)
                                && !finished_ids.iter().any(|done| done == sid)
                        });
                    }
                    if !guard.is_empty() && !SHUTTING_DOWN.load(Ordering::Relaxed) {
                        let _ = m.cvar.wait_timeout(guard, Duration::from_millis(400));
                    }
                }
            })
            .expect("spawn kite-pty-lifecycle thread");
        mon
    })
}

pub fn spawn_terminal_lifecycle(session_id: String, inst: Arc<TerminalInstance>) {
    let mon = lifecycle_monitor();
    if let Ok(mut entries) = mon.entries.lock() {
        entries.retain(|(sid, _)| sid != &session_id);
        entries.push((session_id, inst));
        mon.cvar.notify_one();
    }
}

pub fn spawn_pty_reader(
    mut reader: impl Read + Send + 'static,
    inst: Arc<TerminalInstance>,
    session_id: String,
) {
    std::thread::spawn(move || {
        let mut temp = [0u8; 32768];
        let mut dirty = false;
        let mut last_flush = std::time::Instant::now();
        while let Ok(n) = reader.read(&mut temp) {
            if n == 0 {
                break;
            }
            bench_record_pty_bytes(n as u64);
            let mut pending_replies = Vec::new();
            let mut wants_paint = false;
            let mut seq_after = 0u64;
            if let Ok(mut vt) = inst.vt_engine.lock() {
                let seq_before = vt.seq();
                let t_feed_start = std::time::Instant::now();
                vt.feed(&temp[..n]);
                bench_record_vt_feed(t_feed_start.elapsed().as_micros() as u64);
                wants_paint = vt.wants_paint() || vt.seq() != seq_before;
                seq_after = vt.seq();
                pending_replies = vt.take_replies();
            }
            if !pending_replies.is_empty() {
                if let Ok(mut w) = inst.writer.try_lock() {
                    let _ = w.write_all(&pending_replies);
                    let _ = w.flush();
                } else {
                    let w_clone = Arc::clone(&inst.writer);
                    let pending_replies = pending_replies.clone();
                    std::thread::spawn(move || {
                        if let Ok(mut w) = w_clone.lock() {
                            let _ = w.write_all(&pending_replies);
                            let _ = w.flush();
                        }
                    });
                }
            }
            if let Some(osc_dir) = extract_osc_cwd(&temp[..n]) {
                if let Ok(mut cwd_guard) = inst.live_cwd.lock() {
                    *cwd_guard = osc_dir;
                }
            }
            let now_ms = now_unix_ms();
            inst.last_output_ms.store(now_ms as u64, Ordering::Relaxed);
            crate::remote::terminal::on_pty_output(&session_id, &temp[..n]);
            let _ = capture_terminal_output(&session_id, &inst, &temp[..n], now_ms);
            maybe_handle_agy_pty_exhaustion(&session_id, &inst, &temp[..n], now_ms);
            {
                let mut b_guard = inst.buffer.lock().ok();
                let mut s_guard = inst.scrollback.lock().ok();
                if let Some(ref mut b) = b_guard {
                    b.extend_from_slice(&temp[..n]);
                    if b.len() > MAX_SCROLLBACK_BYTES {
                        let excess = b.len() - MAX_SCROLLBACK_BYTES;
                        b.drain(0..excess);
                    }
                }
                if let Some(ref mut s) = s_guard {
                    s.extend_from_slice(&temp[..n]);
                    if s.len() > MAX_SCROLLBACK_BYTES {
                        let excess = s.len() - MAX_SCROLLBACK_BYTES;
                        s.drain(0..excess);
                    }
                    dirty = true;
                }
            }
            if wants_paint {
                schedule_paint_activity(&session_id, &inst, seq_after);
            } else {
                crate::core_daemon::notify_daemon_activity();
            }
            if dirty && last_flush.elapsed() >= std::time::Duration::from_millis(2500) {
                let snapshot_bytes = inst.scrollback.lock().ok().map(|s| s.clone());
                if let Some(s) = snapshot_bytes {
                    write_scrollback_file(&session_id, &s);
                }
                dirty = false;
                last_flush = std::time::Instant::now();
            }
        }
        if dirty {
            let snapshot_bytes = inst.scrollback.lock().ok().map(|s| s.clone());
            if let Some(s) = snapshot_bytes {
                write_scrollback_file(&session_id, &s);
            }
        }
        let exit_code = try_child_exit(&inst);
        if let Some(code) = exit_code {
            notify_terminal_exit(&session_id, &inst, code);
        }
        crate::remote::terminal::on_pty_exit(&session_id, exit_code.map(i64::from));
    });
}

pub fn flush_all_terminal_scrollbacks() {
    let active_instances: Vec<(String, Arc<TerminalInstance>)> = {
        let Ok(map) = get_terminals().lock() else {
            return;
        };
        map.iter()
            .map(|(session_id, inst)| (session_id.clone(), Arc::clone(inst)))
            .collect()
    };
    if active_instances.is_empty() {
        return;
    }
    flush_and_persist_active_terminals(&active_instances, now_unix_ms());
}

/// Shared scrollback flush + session metadata persistence for a snapshot of live
/// instances. Returns the root PIDs the caller may terminate.
pub fn flush_and_persist_active_terminals(
    active_instances: &[(String, Arc<TerminalInstance>)],
    now: i64,
) -> Vec<u32> {
    let mut persisted_map = read_persisted_terminal_sessions();
    let mut claimed_provider_ids: HashSet<String> = HashSet::new();
    let mut pids_to_kill: Vec<u32> = Vec::new();

    for (session_id, inst) in active_instances.iter() {
        // 1. Flush any unread buffer into scrollback and write .scrollback to disk
        let _ = snapshot_scrollback_for_attach(session_id, inst, false);

        // 2. Inspect child process PID & detect if a manual agent CLI is running inside a shell
        let mut root_pid: Option<u32> = None;
        if let Ok(child) = inst.child.lock() {
            root_pid = child.process_id();
        }
        if let Some(pid) = root_pid {
            pids_to_kill.push(pid);
        }

        let child_agent = if is_generic_shell_engine(&inst.engine) {
            let running_child = root_pid.and_then(detect_child_agent_in_shell);
            if running_child.is_some() {
                running_child
            } else {
                // If no child agent process is currently running, only trust detected_agent_engine
                // if there is an already verified and bound provider_session_id.
                let has_bound_prov = inst
                    .provider_session_id
                    .lock()
                    .ok()
                    .and_then(|p| p.clone())
                    .is_some();
                if has_bound_prov {
                    inst.detected_agent_engine.lock().ok().and_then(|d| d.clone())
                } else {
                    None
                }
            }
        } else {
            None
        };

        let active_engine = child_agent
            .clone()
            .unwrap_or_else(|| canonical_agent_engine(&inst.engine));

        let cwd = inst
            .live_cwd
            .lock()
            .ok()
            .map(|c| c.clone())
            .filter(|c| !c.is_empty())
            .unwrap_or_else(|| inst.cwd.clone());

        let existing_prov = inst
            .provider_session_id
            .lock()
            .ok()
            .and_then(|p| p.clone())
            .or_else(|| {
                persisted_map
                    .get(session_id)
                    .and_then(|p| p.provider_session_id.clone())
            });

        let last_input = inst
            .last_user_input
            .lock()
            .ok()
            .and_then(|l| l.clone())
            .or_else(|| {
                persisted_map
                    .get(session_id)
                    .and_then(|p| p.last_user_input.clone())
            });

        let resolved_provider_id = if !is_generic_shell_engine(&active_engine) {
            resolve_provider_session_id_with_context(
                &active_engine,
                &cwd,
                session_id,
                existing_prov.as_deref(),
                inst.spawned_at_unix_ms,
                &claimed_provider_ids,
                root_pid,
                last_input.as_deref(),
            )
        } else {
            None
        };

        if let Some(ref pid) = resolved_provider_id {
            claimed_provider_ids.insert(pid.clone());
        }

        let ws_id = inst
            .workspace_id
            .lock()
            .ok()
            .and_then(|w| w.clone())
            .or_else(|| {
                persisted_map
                    .get(session_id)
                    .and_then(|p| p.workspace_id.clone())
            });
        let p_id = inst
            .pane_id
            .lock()
            .ok()
            .and_then(|p| p.clone())
            .or_else(|| {
                persisted_map
                    .get(session_id)
                    .and_then(|p| p.pane_id.clone())
            });

        let had_activity = inst.had_user_activity.load(Ordering::Relaxed)
            || child_agent.is_some()
            || resolved_provider_id.is_some();

        persisted_map.insert(
            session_id.clone(),
            PersistedTerminalSession {
                session_id: session_id.clone(),
                workspace_id: ws_id,
                pane_id: p_id,
                base_engine: inst.engine.clone(),
                active_engine,
                provider_session_id: resolved_provider_id,
                cwd,
                had_user_activity: had_activity,
                last_user_input: last_input,
                spawned_at_unix_ms: inst.spawned_at_unix_ms,
                saved_at_unix_ms: now,
            },
        );
    }

    // Atomically persist terminal-sessions.json before any caller kills children.
    write_persisted_terminal_sessions(&persisted_map);
    pids_to_kill
}

/// Synchronously flushes all terminal scrollbacks, captures live CWDs, child agent processes,
/// and provider session IDs into `terminal-sessions.json`, and terminates ConPTY processes
/// cleanly WITHOUT deleting `.scrollback` files.
pub fn snapshot_and_shutdown_all_terminals(reason: &str) {
    if SHUTTING_DOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    log_trace(&format!(
        "snapshot_and_shutdown_all_terminals invoked: reason={}",
        reason
    ));

    let active_instances: Vec<(String, Arc<TerminalInstance>)> = {
        let Ok(mut map) = get_terminals().lock() else {
            return;
        };
        map.drain().collect()
    };

    if active_instances.is_empty() {
        return;
    }

    let pids_to_kill = flush_and_persist_active_terminals(&active_instances, now_unix_ms());

    // Terminate child process trees so no orphaned ConPTY/node/agent processes remain
    #[cfg(windows)]
    if !pids_to_kill.is_empty() {
        let mut kill_args: Vec<String> = vec!["/F".into(), "/T".into()];
        for pid in &pids_to_kill {
            kill_args.push("/PID".into());
            kill_args.push(pid.to_string());
        }
        let kill_refs: Vec<&str> = kill_args.iter().map(|s| s.as_str()).collect();
        let _ = crate::hidden_exec::run(
            std::path::Path::new("taskkill.exe"),
            &kill_refs,
            std::time::Duration::from_secs(5),
        );
    }

    for (_session_id, inst) in active_instances {
        if let Ok(mut child) = inst.child.lock() {
            let _ = child.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detect_agy_pty_cli_exhaustion_accepts_real_cli_api_quota_errors() {
        assert!(detect_agy_pty_cli_exhaustion("Error: Request failed with RESOURCE_EXHAUSTED").is_some());
        assert!(detect_agy_pty_cli_exhaustion("API Error (429): Too Many Requests").is_some());
        assert!(detect_agy_pty_cli_exhaustion("API Error (429 Too Many Requests)").is_some());
        assert!(detect_agy_pty_cli_exhaustion("Rate limit exceeded for model gemini-2.5-pro").is_some());
        assert!(detect_agy_pty_cli_exhaustion("Quota exceeded for current billing project").is_some());
        assert!(detect_agy_pty_cli_exhaustion("You've hit your usage limit. Try again in 2h.").is_some());
        assert!(detect_agy_pty_cli_exhaustion("HTTP 429 Too Many Requests").is_some());

        let ansi_payload = b"\x1b[31mError: googleapi: Error 429: RESOURCE_EXHAUSTED\x1b[0m\r\n";
        assert!(detect_agy_pty_exhaustion_from_bytes(ansi_payload).is_some());
    }

    #[test]
    fn detect_agy_pty_cli_exhaustion_rejects_diffs_code_and_logs() {
        // Unified diff lines
        assert!(detect_agy_pty_cli_exhaustion("+ Error: RESOURCE_EXHAUSTED").is_none());
        assert!(detect_agy_pty_cli_exhaustion("- Quota exceeded").is_none());
        assert!(detect_agy_pty_cli_exhaustion("@@ -12,4 +12,5 @@ Error: RESOURCE_EXHAUSTED").is_none());
        assert!(
            detect_agy_pty_exhaustion_from_bytes(
                b"diff --git a/src/handoff.rs b/src/handoff.rs\n@@ -10,2 +10,3 @@\n+Error: RESOURCE_EXHAUSTED\n"
            )
            .is_none()
        );

        // Code snippets, assertions, file path line numbers, comments, test logs
        assert!(detect_agy_pty_cli_exhaustion(
            "assert!(detect_quota_exhaustion(\"agy\", \"Error: RESOURCE_EXHAUSTED\").is_some());"
        )
        .is_none());
        assert!(detect_agy_pty_cli_exhaustion("let err = \"\\\"RESOURCE_EXHAUSTED\\\"\";").is_none());
        assert!(detect_agy_pty_cli_exhaustion("const msg = \"RESOURCE_EXHAUSTED\";").is_none());
        assert!(detect_agy_pty_cli_exhaustion(
            "src-tauri/src/handoff.rs:55: Error: RESOURCE_EXHAUSTED"
        )
        .is_none());
        assert!(detect_agy_pty_cli_exhaustion(
            "src/components/QuotaBanner.test.ts:18: Quota exceeded"
        )
        .is_none());
        assert!(detect_agy_pty_cli_exhaustion("// Error: RESOURCE_EXHAUSTED").is_none());
        assert!(detect_agy_pty_cli_exhaustion("/* Rate limit exceeded */").is_none());
        assert!(detect_agy_pty_cli_exhaustion(
            "test handoff::tests::test_detect_quota_exhaustion_positive ... ok"
        )
        .is_none());
        assert!(detect_agy_pty_cli_exhaustion(
            "$ cargo test quota -- Rate limit exceeded"
        )
        .is_none());

        // Mixed chunk: diff line ignored, actual trailing CLI error frame detected
        let mixed = b"+ assert!(detect_quota_exhaustion(\"agy\", \"RESOURCE_EXHAUSTED\").is_some());\r\n\x1b[31mError: Request failed with status RESOURCE_EXHAUSTED\x1b[0m\r\n";
        assert!(detect_agy_pty_exhaustion_from_bytes(mixed).is_some());
    }

    #[test]
    fn evaluate_pty_exhaustion_decision_enforces_debounce_and_quota_correlation() {
        let mut tracker = PtyExhaustionSessionTracker::default();
        let healthy = Some(PtyQuotaHealth {
            remaining_percent: 95.0,
            has_exhausted_window: false,
        });

        // Single frame when live quota says 95% healthy -> requests correlation probe, no immediate switch
        assert_eq!(
            evaluate_pty_exhaustion_decision(
                &mut tracker,
                "Error: RESOURCE_EXHAUSTED",
                healthy,
                0.0,
                100_000,
            ),
            PtyExhaustionDecision::NeedsCorrelationProbe
        );

        // Second error frame confirms -> triggers switch
        assert!(matches!(
            evaluate_pty_exhaustion_decision(
                &mut tracker,
                "Error: RESOURCE_EXHAUSTED",
                healthy,
                0.0,
                102_000,
            ),
            PtyExhaustionDecision::TriggerAutoSwitch { .. }
        ));

        // Within 10s debounce window -> debounced even if quota is 0%
        let exhausted = Some(PtyQuotaHealth {
            remaining_percent: 0.0,
            has_exhausted_window: true,
        });
        assert_eq!(
            evaluate_pty_exhaustion_decision(
                &mut tracker,
                "Error: RESOURCE_EXHAUSTED",
                exhausted,
                0.0,
                102_000 + PTY_EXHAUSTION_DEBOUNCE_MS - 1,
            ),
            PtyExhaustionDecision::Debounced
        );

        // After >= 10s debounce when live quota is 0% -> triggers immediately on single frame
        assert!(matches!(
            evaluate_pty_exhaustion_decision(
                &mut tracker,
                "Error: RESOURCE_EXHAUSTED",
                exhausted,
                0.0,
                102_000 + PTY_EXHAUSTION_DEBOUNCE_MS,
            ),
            PtyExhaustionDecision::TriggerAutoSwitch { .. }
        ));
    }
}
